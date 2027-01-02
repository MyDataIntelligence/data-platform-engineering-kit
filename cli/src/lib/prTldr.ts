import { dpekMarks } from "./aihubMarks.js";
import { getPr, shortBranch, type AdoClient, type PullRequest } from "./ado.js";
import { readUserSettings } from "./configHome.js";
import type { Ctx } from "./context.js";
import { countLineOf, criteriaCount, criteriaHeading } from "./e2e/prSection.js";
import { DpekError } from "./errors.js";
import { prLanguage } from "./language.js";
import { isNothing } from "./prActions.js";
import { FROM_COMMITS_MARK, NOT_PORTED } from "./prNoise.js";
import { pendingFunctionalTest } from "./prPendingTest.js";
import type { BuildStart, PolicyView } from "./policy.js";
import { recordedTests, type RecordedTest } from "./prTestRows.js";
import { changeDescription } from "./prWrite.js";
import type { TeamConfig } from "./team.js";
import { codeKindOf, emptyFor, isEmptyText, LAST_MARK, hasOverflowPointer, parseSections, resultKindOf } from "./templates.js";

/**
 * The TL;DR on top of every pull request description dpek writes (the user: "nobody really reads my PRs"): one sentence
 * with the result, and below it whether it was tested, as far as dpek has a fact for that at that moment:
 *
 *   > **TL;DR** The Fabric base URL now lives in one place (config/fabric.py); behaviour is the same.
 *   > ✅ integration test (run 8841) · ✅ 3 of 3 criteria proven
 *
 * It is written for the reader of the pull request (the user: "die moeten weten wat het functioneel inhoudt, of het getest
 * is; niet die CI-pipeline, dat is meer van mezelf"): no "Ready to merge" and no pipeline state in the block. Both are
 * still worked out, for the answer of the commands (tldrLine).
 *
 * Where each fact comes from: the integration test from the rows `dpek pr tests add` wrote into the test table
 * (prTestRows.ts), the criteria from the table dpek wrote from the story (e2e/prSection.ts), the pipeline from the build
 * policies of the pull request (policy.ts), read at the moment of writing. A check that does not exist for this pull
 * request is left out; a state that could not be read is never green. Unit tests, lint and format checks are never named
 * here ("that is what the CI always does"); the Tests section keeps them out as well.
 *
 * The block is dpek's own: it starts with TLDR_MARK and is the line with the label and the line of checks below it, so
 * it is found and replaced exactly, and nothing else of the description is touched (a quote the author adds under it, or
 * a TL;DR of their own, is theirs). Every write of a description makes it fresh (`withFreshTldr`),
 * and so do the commands that learn the outcome of the pipeline later (`refreshTldr`: dpek wait, watch, pr checks).
 * Off for a team or a PC: `pullRequest.tldr: false` in team.yaml or settings.json.
 */

export const TLDR_MARK = "<!-- dpek:tldr -->";
/** ... with a sentence the author gave (--tldr, `dpek pr tldr --text`): it stays, the summary's first sentence does not replace it */
export const TLDR_OWN_MARK = "<!-- dpek:tldr own -->";
const LABEL = "**TL;DR**";

export type CheckState = "green" | "waiting" | "failed";
export type CheckKind = "integration" | "pipeline" | "criteria";

export interface TldrCheck {
  kind: CheckKind;
  state: CheckState;
  text: string;
}

export type Verdict = "ready" | "notReady";

/** The pipeline of a pull request: `notRun` is a build that waits (a draft, an expired run) while nothing runs. */
export type PipelineState = "green" | "running" | "notRun" | "failed";

/** A run of the pull request the caller saw end (dpek wait, watch, pipeline follow): the policy may still say it runs. */
export interface FinishedRun {
  id: number;
  ok: boolean;
}

const SIGN: Record<CheckState, string> = { green: "✅", waiting: "⏳", failed: "❌" };

const W = {
  en: {
    ready: "Ready to merge.",
    notReady: "Not ready to merge yet.",
    test: "integration test",
    testNotRun: "integration test not run",
    testOld: "integration test not run on the newest commit",
    testCommitUnknown: "integration test commit unknown",
    testHeadUnknown: "integration test not verified against the newest commit",
    testUnknown: "integration test result unknown",
    testFailed: "integration test failed",
    testPartial: "integration test partly passed",
    run: "run",
    runs: "runs",
    pipeline: { green: "pipeline green", running: "pipeline running", notRun: "pipeline not run", failed: "pipeline failed" },
    criteria: (p: number, t: number) => `${p} of ${t} ${t === 1 ? "criterion" : "criteria"} proven`,
  },
  nl: {
    ready: "Klaar om te mergen.",
    notReady: "Nog niet klaar om te mergen.",
    test: "integratietest",
    testNotRun: "integratietest niet gedraaid",
    testOld: "integratietest niet gedraaid op de nieuwste commit",
    testCommitUnknown: "integratietest op onbekende commit",
    testHeadUnknown: "integratietest niet geverifieerd voor de nieuwste commit",
    testUnknown: "integratietest uitslag onbekend",
    testFailed: "integratietest mislukt",
    testPartial: "integratietest deels geslaagd",
    run: "run",
    runs: "runs",
    pipeline: { green: "pipeline groen", running: "pipeline loopt", notRun: "pipeline niet gedraaid", failed: "pipeline rood" },
    criteria: (p: number, t: number) => `${p} van ${t} ${t === 1 ? "criterium" : "criteria"} bewezen`,
  },
} as const;

const wordsOf = (lang: string | undefined) => (String(lang ?? "").toLowerCase().startsWith("nl") ? W.nl : W.en);
// a team can change its language: the verdict of either language is dpek's own
const VERDICTS = [W.en.ready, W.en.notReady, W.nl.ready, W.nl.notReady];

/**
 * Does the team want the TL;DR on top? On by default; `pullRequest.tldr: false` in team.yaml (the team) or in the user's
 * settings.json (this PC) keeps it out, and takes an older block out with the next write.
 */
export function tldrOn(team: { pullRequest?: { tldr?: boolean } } | undefined, settings: Record<string, unknown> = {}): boolean {
  const own = (settings.pullRequest as { tldr?: unknown } | undefined)?.tldr ?? settings["pullRequest.tldr"];
  return team?.pullRequest?.tldr !== false && own !== false;
}

// ---- the block in a description ----------------------------------------------------------------------------------------

// the block is these lines and no other: the marker, the line with the label, and one line of checks. A quote line an
// author puts under it, a quote of their own that starts with the label, or the block shown as an example in a code fence
// is their text
const MARK_LINE = /^<!-- dpek:tldr( own)? -->[ \t]*$/;
const LABEL_LINE = /^>\s*\*\*TL;DR\*\*(?:\s|$)/;
const CHECK_LINE = /^>\s*(?:✅|⏳|❌)\s/u;
const FENCE = /^\s*(```|~~~)/;

export interface TldrBlock {
  /** the sentence is the author's own (TLDR_OWN_MARK) */
  own: boolean;
  /** line 1 without the label and the verdict */
  sentence: string;
  checks: TldrCheck[];
}

const kindOfText = (text: string): CheckKind | undefined => (/^(integration test|integratietest)/i.test(text) ? "integration" : /^pipeline\b/i.test(text) ? "pipeline" : /criteri/i.test(text) ? "criteria" : undefined);
const stateOfSign = (sign: string): CheckState => (sign === SIGN.green ? "green" : sign === SIGN.failed ? "failed" : "waiting");
const unquote = (line: string) => line.replace(/^>\s?/, "").trim();
const endsWithVerdict = (line: string) => VERDICTS.some((v) => line.trimEnd().endsWith(v));

function blockOf(label: string, checkLine: string | undefined, own: boolean): TldrBlock {
  const head = unquote(label).replace(/^\*\*TL;DR\*\*\s*/, "");
  const verdict = VERDICTS.find((v) => head.endsWith(v));
  const checks = (checkLine ? unquote(checkLine).split(" · ") : [])
    .map((item): TldrCheck | undefined => {
      const hit = /^(✅|⏳|❌)\s+(.+)$/u.exec(item.trim());
      const kind = hit ? kindOfText(hit[2]) : undefined;
      return hit && kind ? { kind, state: stateOfSign(hit[1]), text: hit[2].trim() } : undefined;
    })
    .filter((c): c is TldrCheck => !!c);
  return { own, sentence: (verdict ? head.slice(0, -verdict.length) : head).trim(), checks };
}

/**
 * The block of a description and the description without it (`rest`); no block: `rest` is the description itself. The
 * block is found by its marker, outside code fences. Without the marker (taken out by hand) only at the very top, and only
 * when it is plainly dpek's: a line of checks below it, or one of dpek's verdicts at its end.
 */
export function readTldr(description: string): { block?: TldrBlock; rest: string } {
  const lines = dpekMarks(description).replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let block: TldrBlock | undefined;
  let found = false;
  let fence: string | undefined;
  let top = true;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = FENCE.exec(l)?.[1];
    if (f && (!fence || fence === f)) fence = fence ? undefined : f;
    else if (!fence) {
      const mark = MARK_LINE.exec(l);
      const labelAt = mark ? i + 1 : i;
      const label = LABEL_LINE.test(lines[labelAt] ?? "");
      const checks = label && CHECK_LINE.test(lines[labelAt + 1] ?? "");
      const bare = !mark && top && label && (checks || endsWithVerdict(lines[labelAt]));
      if (mark || bare) {
        if (!block && label) block = blockOf(lines[labelAt], checks ? lines[labelAt + 1] : undefined, !!mark?.[1]);
        found = true;
        i = (label ? labelAt + (checks ? 1 : 0) : i);
        // one empty line between what stood above the block and what follows it
        while (out.length && !out[out.length - 1].trim()) out.pop();
        while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
        if (out.length && i + 1 < lines.length) out.push("");
        continue;
      }
    }
    if (l.trim()) top = false;
    out.push(l);
  }
  return found ? { ...(block ? { block } : {}), rest: out.join("\n") } : { rest: description };
}

/** The description without dpek's block: the text an author gives back (a body file copied from the PR), or a team that switched it off. */
export const withoutTldr = (description: string): string => readTldr(description).rest;

export const hasTldr = (description: string | undefined): boolean => !!readTldr(description ?? "").block;

/** The two lines as they stand in the description, with their marker. */
export function renderTldr(sentence: string, checks: TldrCheck[], lang: string | undefined, o: { own?: boolean; verdict?: Verdict } = {}): string {
  void lang;
  // for the people who read the pull request: what it does and whether it was tested. Whether it may merge and what the
  // pipeline says are the author's own concern and already stand in the pull request's checks, so neither is written here
  // (the verdict and the pipeline check stay in the answer of the commands: tldrLine)
  const shown = checks.filter((c) => c.kind !== "pipeline");
  const lines = [`> ${[LABEL, sentence].filter(Boolean).join(" ")}`];
  if (shown.length) lines.push(`> ${shown.map((c) => `${SIGN[c.state]} ${c.text}`).join(" · ")}`);
  return [o.own ? TLDR_OWN_MARK : TLDR_MARK, ...lines].join("\n");
}

// ---- the sentence --------------------------------------------------------------------------------------------------------

const MAX_SENTENCE = 200;
// a dot after one of these goes on in the same sentence ("o.a. de kopregel", "e.g. the header"); "etc." mostly ends one
const ABBREVIATION = /(?:^|[\s(])(?:o\.a|b\.v|bv|bijv|d\.w\.z|i\.p\.v|i\.v\.m|t\.o\.v|t\.a\.v|m\.b\.t|m\.u\.v|n\.a\.v|o\.b\.v|a\.k\.a|e\.g|i\.e|vs|nr|ca|max|min|par|art|incl|excl|resp|evt|approx)\.$/i;

/** Without markup the cut left open (inline code, bold, a link): what follows on the line would be drawn inside it. */
function withoutOpenMarkup(text: string): string {
  let s = text;
  for (let n = 0; n < 8; n++) {
    const odd = (mark: string) => (s.split(mark).length - 1) % 2 === 1;
    const link = s.lastIndexOf("[");
    const at = odd("`") ? s.lastIndexOf("`") : odd("**") ? s.lastIndexOf("**") : odd("__") ? s.lastIndexOf("__") : link >= 0 && !/^\[[^\]]*\](?:\([^)]*\)|(?!\())/.test(s.slice(link)) ? link : -1;
    if (at < 0) break;
    s = s.slice(0, at);
  }
  return s;
}

/** One sentence: the first of the text, cut at a word when it is very long, with a full stop. Inline code and names stay as written. */
export function oneSentence(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  let s = t;
  const ends = /[.!?](?=\s|$)/g;
  for (let m = ends.exec(t); m; m = ends.exec(t)) {
    const upTo = t.slice(0, m.index + 1);
    if (upTo.length < 12 || ABBREVIATION.test(upTo)) continue;
    // "max. 5 tabellen", "ca. 30 seconden", "par. 3 of the design": after a dot a new sentence does not start with a small
    // letter or a number
    if (m[0] === "." && /^[\p{Ll}\d]/u.test(t.slice(m.index + 1).trimStart())) continue;
    s = upTo;
    break;
  }
  if (s.length > MAX_SENTENCE) {
    s = s.slice(0, s.lastIndexOf(" ", MAX_SENTENCE - 1) > 40 ? s.lastIndexOf(" ", MAX_SENTENCE - 1) : MAX_SENTENCE - 1);
    // never a cut inside inline code, bold or a link: the open markup would swallow the verdict
    s = withoutOpenMarkup(s);
    return `${s.replace(/[\s,;:(–—-]+$/, "")}…`;
  }
  s = s.replace(/[\s,;:]+$/, "");
  return /[.!?…]$/.test(s) ? s : `${s}.`;
}

const stripComments = (s: string) => s.replace(/<!--[\s\S]*?-->/g, "");
const ITEM = /^(?:[-*+]|\d+[.)])\s+(.*)$/;
// "- Change type: Fixed": a field of a template block, not a sentence
const FIELD = /^(?:\*\*|__)?[\p{L}][^:.!?]{1,38}:(?:\*\*|__)?(?:\s|$)/u;

/** The first prose of a text as one line: no heading, table, quote, check box, field line, story link or empty-section text. */
function proseOf(text: string, emptyText?: string): string | undefined {
  const out: string[] = [];
  let fence = false;
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (/^(```|~~~)/.test(l)) {
      if (out.length) break;
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const item = ITEM.exec(l);
    const noProse =
      !l ||
      /^#{1,6}\s/.test(l) ||
      /^[|>]/.test(l) ||
      /^!\[/.test(l) ||
      /^AB#\d+(?:\s*,\s*AB#\d+)*$/i.test(l) ||
      /^(\*\*|__)[^*_\n]+(\*\*|__):?$/.test(l) ||
      /^(not run yet|nog niet uitgevoerd)\b/i.test(l) ||
      // a line a command adds below the author's text (dpek port): what was left out is not the result
      l.startsWith(NOT_PORTED) ||
      (item ? /^\[[ xX]?\]/.test(item[1]) || FIELD.test(item[1]) : false) ||
      isNothing(item ? item[1] : l, emptyText) ||
      isEmptyText(l, emptyText);
    if (noProse) {
      if (out.length) break;
      continue;
    }
    // a list item is a sentence of its own; lines of one paragraph are one text
    if (item) {
      if (!out.length) out.push(item[1]);
      break;
    }
    out.push(l);
  }
  return out.join(" ").replace(/\s+/g, " ").trim() || undefined;
}

/**
 * The author's summary: the text above the sections (a description without a template), else the first section an author
 * writes. Not the Changes or Tests section, a list dpek made from the commits or a block of fields: without a summary the
 * sentence comes from the title. The team template's own text above its sections (a template without `## ` sections is
 * used as it is: "Describe what changed and why.") is not the author's.
 */
export function summaryOf(description: string, emptyText?: string, template?: string): string | undefined {
  const parsed = parseSections(description);
  const flat = (l: string) => l.replace(/\s+/g, " ").trim().toLowerCase();
  const ofTemplate = new Set(template ? stripComments(parseSections(template).preamble).split("\n").map(flat).filter(Boolean) : []);
  const written = countLineOf(stripComments(parsed.preamble)).rest.split("\n").filter((l) => !ofTemplate.has(flat(l))).join("\n");
  const above = proseOf(written, emptyText);
  if (above) return above;
  const first = parsed.sections.find((s) => !codeKindOf(s.heading) && !criteriaHeading(s.heading) && !s.body.includes(LAST_MARK));
  if (!first || resultKindOf(first.heading) || first.body.includes(FROM_COMMITS_MARK)) return undefined;
  return proseOf(stripComments(first.body), emptyText);
}

/** "[Release minor] 123: feat(export): daily export (#12)" -> "Daily export.": the title as a sentence, without what dpek puts around it. */
export function titleSentence(title: string | undefined): string | undefined {
  const t = (title ?? "")
    .trim()
    .replace(/^(?:\[[^\]]*\]\s*)+/, "")
    .replace(/^(?:AB#|#)?\d+\s*[:–—-]\s+/i, "")
    .replace(/^(?:feat|fix|docs|test|chore|refactor|perf|build|ci|style|revert)(?:\([^)]*\))?!?:\s+/i, "")
    .replace(/(?:\s*\(#\d+\))+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return undefined;
  const s = t[0].toUpperCase() + t.slice(1);
  return s.length > MAX_SENTENCE ? oneSentence(s) : /[.!?…]$/.test(s) ? s : `${s}.`;
}

// ---- the checks -----------------------------------------------------------------------------------------------------------

function latestTests(description: string): RecordedTest[] {
  // "Robot nightly #20261218.3" and "#20261218.7" are the same test: the row below is the newer one
  const newest = new Map<string, RecordedTest>();
  for (const r of recordedTests(description).filter((r) => !r.unit)) newest.set(r.name.replace(/\s*#\S+\s*$/, "").trim().toLowerCase() || r.link, r);
  return [...newest.values()];
}

function olderTest(r: RecordedTest, head?: string | null): boolean {
  const at = head?.toLowerCase();
  return !!at && !!r.commit && !at.startsWith(r.commit) && !r.commit.startsWith(at);
}

/**
 * The integration test: the runs recorded in the test table (a pipeline or Robot run, a Fabric job, a check with its
 * evidence link), never a unit-test or lint row. Nothing recorded: "not run" only when the team has such a test for this
 * branch (`expected`), else no item at all. Of a test that ran more than once only the newest row counts (a rerun that
 * passed takes the place of the run that failed). New evidence without a verified commit cannot make the check green.
 * Older and handwritten rows without a marker keep their recorded result.
 */
export function integrationCheck(description: string, expected: boolean, lang?: string, head?: string | null): TldrCheck | undefined {
  const L = wordsOf(lang);
  const rows = latestTests(description);
  if (!rows.length) return expected ? { kind: "integration", state: "waiting", text: L.testNotRun } : undefined;
  const current = rows.filter((r) => !olderTest(r, head));
  const bad = current.filter((r) => r.result === "fail" || r.result === "partial");
  const shown = bad.length ? bad : rows;
  const ids = [...new Set(shown.map((r) => r.run).filter((n): n is number => n !== undefined))];
  const of = ids.length === 1 ? ` (${L.run} ${ids[0]})` : ids.length > 1 && ids.length <= 3 ? ` (${L.runs} ${ids.join(", ")})` : ids.length > 3 ? ` (${ids.length} ${L.runs})` : "";
  if (bad.length) return { kind: "integration", state: "failed", text: `${bad.some((r) => r.result === "fail") ? L.testFailed : L.testPartial}${of}` };
  if (current.length < rows.length) return { kind: "integration", state: "waiting", text: L.testOld };
  if (rows.some((r) => r.commit === null)) return { kind: "integration", state: "waiting", text: L.testCommitUnknown };
  if (head === null && rows.some(r => r.commit)) return { kind: "integration", state: "waiting", text: L.testHeadUnknown };
  if (rows.some((r) => r.result !== "pass")) return { kind: "integration", state: "waiting", text: L.testUnknown };
  return { kind: "integration", state: "green", text: `${L.test}${of}` };
}

/** The story's criteria as the table in the description says them: "3 of 3 criteria proven". No table: no item. */
export function criteriaCheck(description: string, lang?: string): TldrCheck | undefined {
  const c = criteriaCount(description);
  if (!c) return undefined;
  return { kind: "criteria", state: c.proven === c.total ? "green" : c.failed ? "failed" : "waiting", text: wordsOf(lang).criteria(c.proven, c.total) };
}

export function pipelineCheck(state: PipelineState | undefined, lang?: string): TldrCheck | undefined {
  if (!state) return undefined;
  return { kind: "pipeline", state: state === "green" ? "green" : state === "failed" ? "failed" : "waiting", text: wordsOf(lang).pipeline[state] };
}

/**
 * The build policies of a pull request as one state. An optional build with a manual trigger that never ran is run on
 * request (an integration test: its result comes in with `dpek pr tests add`), so it is no pipeline that still has to end.
 * A required one that never ran stops the completion: "not run". A run the caller saw end counts with its own result
 * while the policy has not caught up. Undefined: no build policy.
 */
export function pipelineFromPolicies(policies: PolicyView[], o: { draft?: boolean; runs?: FinishedRun[] } = {}): PipelineState | undefined {
  const waitsForRequest = (p: PolicyView) => !!p.manual && p.status === "queued";
  const builds = policies.filter((p) => p.kind === "build" && p.status !== "notApplicable" && !(waitsForRequest(p) && !p.blocking));
  if (!builds.length) return undefined;
  const seen = builds.map((p) => {
    const run = p.status === "queued" || p.status === "running" ? o.runs?.find((r) => r.id === p.buildId) : undefined;
    return run ? { status: run.ok ? "approved" : "rejected", expired: false } : { status: p.status, expired: !!p.expired };
  });
  if (seen.some((p) => p.status === "rejected" || p.status === "broken")) return "failed";
  // an expired run counts for nothing until it is requeued: nothing runs, and it is not green
  if (seen.some((p) => p.expired)) return "notRun";
  if (seen.some((p) => p.status === "running")) return "running";
  // a required build that starts only when someone asks for it, and nobody did
  if (builds.some((p) => waitsForRequest(p) && !o.runs?.some((r) => r.id === p.buildId))) return "notRun";
  // queued: it starts by itself, except on a draft (build validation waits until the pull request is published)
  if (seen.some((p) => p.status === "queued")) return o.draft ? "notRun" : "running";
  return seen.every((p) => p.status === "approved") ? "green" : "notRun";
}

/**
 * Without a build policy: the runs of exactly the commit the pull request is at, the newest per pipeline. The branch has
 * runs but none of that commit (right after a push, or a path filter): the pipeline did not run on it, which is never the
 * green of the commit before. No run of this branch at all: no pipeline dpek knows of, no item.
 */
async function headRuns(client: AdoClient, pr: PullRequest): Promise<PipelineState | undefined | "unknown"> {
  const head = pr.lastMergeSourceCommit?.commitId?.toLowerCase();
  if (!head) return undefined;
  if ("forkSource" in pr && pr.forkSource != null) return "unknown";
  if (!pr.sourceRefName) return "unknown";
  const { repoBuildFilter, repositoryBuilds } = await import("./pipeline.js");
  const r = await client.get<{ value?: import("./pipeline.js").Build[] }>("build/builds", {
    branchName: pr.sourceRefName, ...repoBuildFilter(pr.repository?.id), queryOrder: "queueTimeDescending", $top: 20,
  });
  const { builds: here, uncertain } = await repositoryBuilds(client, {
    builds: r.value ?? [], label: `PR !${pr.pullRequestId}`, pr, prId: pr.pullRequestId, queriedBranch: pr.sourceRefName,
  });
  if (uncertain) return "unknown";
  if (!here.length) return undefined;
  const seen = new Set<number | string>();
  const runs = here.filter((b) => {
    const key = b.definition?.id ?? `run:${b.id}`;
    if (typeof b.sourceVersion !== "string" || b.sourceVersion.toLowerCase() !== head || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!runs.length) return "notRun";
  if (runs.some((b) => b.status === "completed" && b.result !== "succeeded" && b.result !== "partiallySucceeded")) return "failed";
  if (runs.some(b => b.status !== "completed")) return "running";
  if (runs.some(b => b.result === "partiallySucceeded")) return "unknown";
  return here.every(b => seen.has(b.definition?.id ?? `run:${b.id}`)) ? "green" : "unknown";
}

/**
 * The pipeline of a pull request that exists, at this moment: its build policies, else the runs of its newest commit.
 * Undefined: it has none dpek knows of (the item is left out); "unknown": it could not be read (never green).
 */
export async function pipelineOf(client: AdoClient, pr: PullRequest, o: { policies?: PolicyView[] | null; runs?: FinishedRun[] } = {}): Promise<PipelineState | undefined | "unknown"> {
  if (o.policies === null) return "unknown";
  try {
    const policies = o.policies ?? (await (await import("./policy.js")).evaluations(client, pr.pullRequestId, projectIdOf(pr)));
    const byPolicy = pipelineFromPolicies(policies, { draft: pr.isDraft, runs: o.runs });
    if (byPolicy) return byPolicy;
    if (o.runs?.length) return o.runs.every((r) => r.ok) ? "green" : "failed";
    return await headRuns(client, pr);
  } catch {
    return "unknown";
  }
}

const projectIdOf = (pr: PullRequest): string | undefined => (pr as { repository?: { project?: { id?: string } } }).repository?.project?.id || undefined;

/**
 * The build policies of a pull request for a caller that reads them side by side with its other reads (no round trip of
 * their own); null: they could not be read. Never rejects.
 */
export const policiesQuietly = (client: AdoClient, pr: PullRequest): Promise<PolicyView[] | null> =>
  import("./policy.js").then((p) => p.evaluations(client, pr.pullRequestId, projectIdOf(pr))).then(
    (v) => v,
    () => null,
  );

/** Whether a pull request to `target` starts a build by itself (policy.ts startsBuild), read the same way; null: not readable. */
export const startsBuildQuietly = (client: AdoClient, target: string): Promise<BuildStart | null> =>
  import("./policy.js").then((p) => p.startsBuild(client, `refs/heads/${target}`)).then(
    (v) => v,
    () => null,
  );

/**
 * Does this branch wait for an integration test of the team: the Robot suites of the flows it changed, or a pipeline whose
 * purpose says it is a functional test (prPendingTest.ts, without a story: the criteria are an item of their own).
 */
export const integrationExpected = (team: TeamConfig, o: { files?: string[]; branch: string }): boolean => !!pendingFunctionalTest("", team, { files: o.files ?? [], branch: o.branch, nl: false });

// ---- the description with its block ----------------------------------------------------------------------------------------

/** What the block needs that the description does not hold, read once before the write. */
export interface TldrFacts {
  /** pullRequest.tldr of the team and of this PC */
  on: boolean;
  lang: string;
  /** a pull request that is closed: its block says how it stood, and stays */
  frozen?: boolean;
  /** the PR title: the sentence when the description has no summary */
  title?: string;
  /** the author's own sentence, given now; "": an earlier own sentence goes, the summary's first sentence is used again */
  sentence?: string;
  pipeline?: PipelineState | "unknown";
  integrationExpected?: boolean;
  emptyText?: string;
  /** The source revision for recorded tests. Null when the current commit could not be verified. */
  head?: string | null;
  /** the team template of the target: its own text above the sections is not the author's summary */
  template?: string;
  /** the block the pull request had, when the description was built anew without it (pr create on a branch that has one) */
  old?: TldrBlock;
}

export interface Tldr {
  sentence: string;
  own: boolean;
  checks: TldrCheck[];
  verdict?: Verdict;
  /** the block as written */
  text: string;
}

/**
 * The block for this description: the sentence (the author's own, else the first sentence of the summary, else the
 * title) and the checks. `checks` and `verdict` hold the pipeline too, for the answer of the commands; `text`, what is
 * written, leaves both out (renderTldr). The verdict is "ready" only when every check is green and nothing was
 * unreadable; no check at all: no verdict. Undefined: there is nothing to say (no summary and no title).
 */
export function tldrOf(description: string, f: TldrFacts): Tldr | undefined {
  const read = readTldr(description);
  const old = read.block ?? f.old;
  const rest = read.rest;
  const given = f.sentence?.trim() ? oneSentence(f.sentence.replace(/[*_`]*\bTL;DR\b[*_`:]*\s*/i, "")) : undefined;
  const kept = f.sentence === undefined && old?.own ? old.sentence : undefined;
  const summary = summaryOf(rest, f.emptyText, f.template);
  const sentence = given ?? kept ?? (summary ? oneSentence(summary) : undefined) ?? titleSentence(f.title) ?? old?.sentence;
  if (!sentence) return undefined;
  const was = (kind: CheckKind) => old?.checks.find((c) => c.kind === kind);
  // the pipeline could not be read: an unknown state is never green. What the block said of it stays only when that was
  // not green (waiting or failed is no worse than before); a green goes, and nothing is called ready
  const unread = f.pipeline === "unknown";
  const pipeline = f.pipeline === "unknown" ? ((p) => (p && p.state !== "green" ? p : undefined))(was("pipeline")) : pipelineCheck(f.pipeline, f.lang);
  const checks = [integrationCheck(rest, !!f.integrationExpected || !!was("integration"), f.lang, f.head), pipeline, criteriaCheck(rest, f.lang)].filter((c): c is TldrCheck => !!c);
  const verdict: Verdict | undefined = !checks.length ? undefined : checks.every((c) => c.state === "green") ? (unread ? undefined : "ready") : "notReady";
  const own = !!(given ?? kept);
  return { sentence, own, checks, verdict, text: renderTldr(sentence, checks, f.lang, { own, verdict }) };
}

/**
 * The description with its block made fresh on top: the last step of every description dpek writes. Rewriting is
 * idempotent (the old block is replaced, never a second one), and the text below it is left as it is. A team that
 * switched the block off: an older one goes with this write.
 */
export function withFreshTldr(description: string, f: TldrFacts): string {
  if (!f.on) return withoutTldr(description);
  if (f.frozen) return description;
  const t = tldrOf(description, f);
  if (!t) return description;
  const rest = readTldr(description).rest.replace(/^\s+/, "");
  return rest ? `${t.text}\n\n${rest}` : `${t.text}\n`;
}

/**
 * The verdict for the author, in the answer of a command and never in the block (the block is for the reader): "ready to
 * merge", or "not ready to merge yet" with what is open (the pipeline included). "" without a check to go by.
 */
export function ownVerdict(t: Tldr | undefined): string {
  if (t?.verdict === "ready") return "ready to merge";
  if (t?.verdict !== "notReady") return "";
  return `not ready to merge yet (${t.checks.filter((c) => c.state !== "green").map((c) => c.text).join(", ")})`;
}

/**
 * One part for the answer of pr create: the verdict for the author (ownVerdict), and while it is not ready that the block
 * on top does not carry it. "" when there is no verdict (no check to go by).
 */
export function tldrLine(t: Tldr | undefined): string {
  const said = ownVerdict(t);
  if (!said) return "";
  return t?.verdict === "ready" ? `tldr: ${said}` : `tldr: ${said}; for you, not in the block on top: that names the tests and criteria only (fresh with every dpek pr update, by hand: dpek pr tldr)`;
}

// ---- the facts of a pull request -------------------------------------------------------------------------------------------

export interface FactsOpts {
  /** the files this branch changed, when the caller knows them (the Robot suites they belong to) */
  files?: string[];
  sentence?: string;
  /** the build policies, read by the caller already (policiesQuietly); null: they could not be read, the pipeline is unknown */
  policies?: PolicyView[] | null;
  runs?: FinishedRun[];
  /** the team template of the target, when the caller resolved it already */
  template?: string;
  /** the clone: the template is looked up there when it matters (a description with text above its sections) */
  root?: string;
  /** the block the pull request had before the caller built its description anew */
  old?: TldrBlock;
}

/** The team template of a target branch, from the clone; undefined when there is none or it cannot be read. */
async function templateAt(root: string | undefined, target: string, team: TeamConfig): Promise<string | undefined> {
  if (!root) return undefined;
  try {
    const { refTemplateSource, resolvePrTemplate } = await import("./prTemplate.js");
    return resolvePrTemplate(target, refTemplateSource(root), team)?.content;
  } catch {
    return undefined;
  }
}

/** The last PR merge may lag a push. Verify only a passing, commit-bound result that could still turn green.
 * A shortened description can have its test rows in the overflow comment. */
async function integrationHead(client: AdoClient, pr: PullRequest): Promise<string | null> {
  const text = pr.description ?? "";
  const overflow = hasOverflowPointer(text) && readTldr(text).block?.checks.some(c => c.kind === "integration");
  if (!overflow && !/<!-- (?:dpek|aihub):at [a-f0-9]/i.test(text)) return null;
  const snapshot = pr.lastMergeSourceCommit?.commitId;
  const head = typeof snapshot === "string" ? snapshot : null;
  const rows = latestTests(text);
  if (!overflow && (!rows.some(r => r.commit) || rows.some(r => r.result !== "pass" || r.commit === null || olderTest(r, head)))) return head;
  if (typeof pr.sourceRefName !== "string" || !pr.sourceRefName.startsWith("refs/heads/") || ("forkSource" in pr && pr.forkSource != null)) return null;
  const { headCommit } = await import("./pipeline.js");
  return await headCommit(client, { source: pr.sourceRefName, pr }) ?? null;
}

/** The facts for the block of a pull request that exists: one read of its build policies (none when the block is off or the PR is closed). */
export async function tldrFacts(env: NodeJS.ProcessEnv, client: AdoClient, team: TeamConfig, pr: PullRequest, o: FactsOpts = {}): Promise<TldrFacts> {
  const lang = prLanguage(team);
  if (!tldrOn(team, readUserSettings(env))) return { on: false, lang };
  if (pr.status && pr.status !== "active") return { on: true, lang, frozen: true };
  // the template only matters for text above the sections (a template without sections): looked up then, not on every look
  const loose = !!summaryOf(`${parseSections(readTldr(pr.description ?? "").rest).preamble}\n`, emptyFor(team));
  const template = o.template ?? (loose ? await templateAt(o.root, shortBranch(pr.targetRefName ?? ""), team) : undefined);
  const head = await integrationHead(client, pr);
  return {
    on: true,
    lang,
    title: pr.title,
    emptyText: emptyFor(team),
    head,
    ...(template ? { template } : {}),
    ...(o.old ? { old: o.old } : {}),
    ...(o.sentence !== undefined ? { sentence: o.sentence } : {}),
    pipeline: await pipelineOf(client, pr, o),
    integrationExpected: integrationExpected(team, { files: o.files, branch: shortBranch(pr.sourceRefName ?? "") }),
  };
}

/**
 * The facts for a pull request that is about to be made: no pipeline has run, but a build policy on the target starts one
 * the moment it exists (on a draft: when it is published), so the block never says ready before that run ended.
 */
export async function newPrFacts(
  env: NodeJS.ProcessEnv,
  client: AdoClient,
  team: TeamConfig,
  o: { title: string; target: string; branch: string; draft?: boolean; files?: string[]; sentence?: string; template?: string; /** read by the caller already (startsBuildQuietly) */ build?: BuildStart | null },
): Promise<TldrFacts> {
  const lang = prLanguage(team);
  if (!tldrOn(team, readUserSettings(env))) return { on: false, lang };
  const build = o.build !== undefined ? o.build : await startsBuildQuietly(client, o.target);
  // "onRequest": a required build that starts only when someone asks for it has not run
  const pipeline: TldrFacts["pipeline"] = build === null ? "unknown" : build === "onRequest" ? "notRun" : build ? (o.draft ? "notRun" : "running") : undefined;
  return { on: true, lang, title: o.title, head: null, emptyText: emptyFor(team), ...(o.template ? { template: o.template } : {}), ...(o.sentence !== undefined ? { sentence: o.sentence } : {}), pipeline, integrationExpected: integrationExpected(team, { files: o.files, branch: o.branch }) };
}

/** Facts for persisted description text only. The reader's block excludes the pipeline and author verdict.
 * Do not read their state here; callers that display a verdict or monitor a build use tldrFacts instead. */
export function descriptionFacts(env: NodeJS.ProcessEnv, client: AdoClient, team: TeamConfig, pr: PullRequest, o: Omit<FactsOpts, "policies" | "runs"> = {}): Promise<TldrFacts> {
  return tldrFacts(env, client, team, pr, { ...o, policies: null });
}

/** `changeDescription` (prWrite.ts) with the block made fresh after the edit: one edit of a pull request that exists. */
export async function changeWithTldr(env: NodeJS.ProcessEnv, client: AdoClient, team: TeamConfig, pr: PullRequest, edit: (whole: string) => string, root?: string, yesComment?: boolean): Promise<{ written: boolean; overflow?: string }> {
  return changeDescription(client, pr.pullRequestId, pr.description, async whole => {
    const next = edit(whole);
    if (next.trim() === whole.trim()) return whole;
    // The edit itself can introduce a passing row. Verify the source for the rows we are about to write.
    const facts = await descriptionFacts(env, client, team, { ...pr, description: next }, { root });
    return withFreshTldr(next, facts);
  }, prLanguage(team), { env, yesComment });
}

/**
 * The block of a pull request made fresh where dpek learns the outcome later (dpek wait, watch, pr checks, pr requeue,
 * pipeline follow): the pull request is read, and written only when the block changed. A block that is not there is not
 * added here (`add` does: the explicit `dpek pr tldr`): a command that only looks never writes into a pull request made by
 * hand. The block says nothing of the pipeline (it is for the reader), so a pipeline that changes state alone writes
 * nothing; what can change it here is the commit the integration test ran on, and a block of an older dpek, which still
 * holds a verdict and the pipeline and loses both with this write. `takeBackGreen`: only such an older block that calls
 * the pipeline green is looked at (before a wait, after a requeue): no read at all for any other. Never throws and never
 * stops the command it runs in: undefined when nothing was written.
 */
export async function refreshTldr(ctx: Ctx, client: AdoClient, prId: number, o: FactsOpts & {
  pr?: PullRequest;
  /** Full detail from the last poll. It can rule out work, but never supplies the text for a write. */
  observed?: PullRequest;
  team?: TeamConfig;
  takeBackGreen?: boolean;
} = {}): Promise<Tldr | undefined> {
  try {
    const root = o.root ?? (await import("./git.js")).repoRoot(ctx.cwd);
    const team = o.team ?? (await import("./team.js")).loadTeam(root);
    if (!tldrOn(team, readUserSettings(ctx.env))) return undefined;
    const pending = async (pr: PullRequest) => {
      const shown = readTldr(pr.description ?? "").block;
      if (pr.status !== "active" || !shown) return undefined;
      if (o.takeBackGreen && !shown.checks.some((c) => c.kind === "pipeline" && c.state === "green")) return undefined;
      const facts = await descriptionFacts(ctx.env, client, team, pr, { ...o, root });
      // The stored block excludes pipeline state. Compare the same normalized text as changeDescription.
      const description = dpekMarks(pr.description ?? "");
      if (!hasOverflowPointer(description) && withFreshTldr(description, facts).trim() === description.trim()) return undefined;
      return facts;
    };
    // Never use a list's truncated description or carry a poll's body across a possible edit.
    if (!o.pr && o.observed?.pullRequestId === prId && o.observed.status === "active" &&
        typeof o.observed.description === "string" && !await pending(o.observed)) return undefined;
    const pr = o.pr ?? (await getPr(client, prId));
    const facts = await pending(pr);
    if (!facts) return undefined;
    if (facts.on && !facts.frozen) facts.pipeline = await pipelineOf(client, pr, o);
    let after: Tldr | undefined;
    const { written } = await changeDescription(
      client,
      prId,
      pr.description,
      (whole) => {
        after = tldrOf(whole, facts);
        return withFreshTldr(whole, facts);
      },
      facts.lang,
      { env: ctx.env },
    );
    return written ? after : undefined;
  } catch {
    return undefined;
  }
}

/** One line under the answer of a command that made the block fresh, with the verdict for the author; "" when it was fresh already. */
export const refreshedLine = (prId: number, t: Tldr | undefined): string => (t ? `PR !${prId}: TL;DR on top updated${ownVerdict(t) ? `; for you, not in the block: ${ownVerdict(t)}` : ""}` : "");

// ---- dpek pr tldr ----------------------------------------------------------------------------------------------------------

export interface TldrOpts {
  pr?: string;
  /** the author's own sentence; "": back to the first sentence of the summary */
  text?: string;
  json?: boolean;
}

/**
 * `dpek pr tldr [--pr N] [--text "<one sentence>"]`: the block made fresh by hand (the pipeline ended and no dpek command
 * looked since), or written into a pull request that has none yet. With --text the sentence is the author's own from then on.
 */
export async function prTldr(ctx: Ctx, o: TldrOpts): Promise<string> {
  const { repoClient } = await import("./context.js");
  const { root, client } = repoClient(ctx);
  const { changedSince, resolvePr } = await import("./pr.js");
  const team = (await import("./team.js")).loadTeam(root);
  if (!tldrOn(team, readUserSettings(ctx.env))) throw new DpekError("the TL;DR block is switched off (pullRequest.tldr: false in team.yaml or in your settings.json): nothing written");
  const pr = await resolvePr(ctx, client, root, o.pr);
  if (pr.status !== "active") throw new DpekError(`PR !${pr.pullRequestId} is ${pr.status}: its description is not changed any more`);
  let sentence = o.text;
  if (sentence?.trim()) {
    const { checkNoise, shellSafeText } = await import("./prNoise.js");
    sentence = shellSafeText(sentence, "updated");
    checkNoise(sentence, "updated");
  }
  // the changed files of the branch, when it is checked out here: the Robot suites they belong to
  let files: string[] | undefined;
  try {
    const { currentBranch, mergeBase } = await import("./git.js");
    if (currentBranch(root) === shortBranch(pr.sourceRefName)) files = changedSince(root, mergeBase(root, shortBranch(pr.targetRefName)));
  } catch {
    files = undefined;
  }
  const facts = await tldrFacts(ctx.env, client, team, pr, { files, root, ...(sentence !== undefined ? { sentence } : {}) });
  let after: Tldr | undefined;
  const r = await changeDescription(
    client,
    pr.pullRequestId,
    pr.description,
    (whole) => {
      after = tldrOf(whole, facts);
      return withFreshTldr(whole, facts);
    },
    facts.lang,
    ctx,
  );
  const url = client.prUrl(pr.pullRequestId);
  if (!after) throw new DpekError(`PR !${pr.pullRequestId} has no summary and no title to make the sentence from: pass --text "<one sentence>"`);
  if (o.json) return JSON.stringify({ pr: pr.pullRequestId, url, changed: r.written, sentence: after.sentence, own: after.own, verdict: after.verdict ?? null, checks: after.checks });
  const shown = after.text.split("\n").slice(1).map((l) => `  ${l.replace(/^>\s?/, "")}`);
  const own = ownVerdict(after);
  return [
    `PR !${pr.pullRequestId}: TL;DR ${r.written ? "updated" : "is up to date"}: ${url}`,
    ...shown,
    ...(own ? [`  for you, not in the block: ${own}`] : []),
    ...(facts.pipeline === "unknown" ? ["  the pipeline of the pull request could not be read now: nothing is called ready; run dpek pr tldr again"] : []),
  ].join("\n");
}
