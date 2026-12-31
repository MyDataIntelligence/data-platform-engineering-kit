import { AdoWriteUncertain, getPr, type AdoClient } from "./ado.js";
import { prLanguage, teamLanguage } from "./language.js";
import { repoClient, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { FUNCTIONAL, functionalHeader, editSection, evidenceMarkup, headingsMatch, isEmptyText, overflowTitle, parseSections, splitOverflow, tableStarts } from "./templates.js";
import { atCommit, columnRole, testSectionOf, UNIT_OR_LINT, type Outcome, type Role } from "./prTestRows.js";
import { resolvePr, resolvePrForWrite } from "./pr.js";
import { withLiveReads } from "./adoCache.js";
import { commentPosition, samePosition } from "./prCommentPosition.js";
import { fullDescription, linkNotAdded, postOverflow, requireYesComment, threadUrl, writeDescription } from "./prWrite.js";
import { getThreads } from "./comments.js";
import { shellSafeText } from "./prNoise.js";
import { loadTeam, readUtf8 } from "./team.js";
import { stripSignature } from "./noSignature.js";
import { trace } from "./trace.js";

/**
 * The "gold standard" PR helpers: a requested detail comment optionally linked from a section (`dpek pr comment`), and an honest
 * row in the PR test table from a real run (`dpek pr tests add`).
 */

// ---- pr copy ---------------------------------------------------------------------------------------------------------------

/**
 * `dpek pr copy --from A --to B`: the work moved to a new PR (a new branch or set). B gets A's description (shortened, the
 * rest in one closed comment, as `pr update`) and every comment thread of A, also the resolved ones, as they are: the first
 * comment starts the thread, the others are its replies, with the thread's status. Copying again adds only what is new (a
 * thread whose first comment B has already).
 */
export async function prCopy(ctx: Ctx, o: { from: string; to: string; json?: boolean }): Promise<string> {
  const { root, client } = repoClient(ctx);
  const from = await resolvePr(ctx, client, root, o.from);
  const to = await resolvePr(ctx, client, root, o.to);
  if (from.pullRequestId === to.pullRequestId) throw new DpekError("--from and --to are the same pull request");
  const lang = prLanguage(loadTeam(root));
  // the whole description of A: what its overflow comment holds is put back, then split again for B
  // as it is, except a TL;DR on top (prTldr.ts): its test evidence must refer to B's commit, never A's verdict
  const tl = await import("./prTldr.js");
  const whole = await fullDescription(client, from.pullRequestId, from.description);
  const text = tl.hasTldr(whole) ? tl.withFreshTldr(whole, await tl.descriptionFacts(ctx.env, client, loadTeam(root), to, { root })) : whole;
  const overflow = await writeDescription(client, to.pullRequestId, { ...splitOverflow(text, lang), comment: ctx }, lang);
  const path = (id: number) => `${client.repoPath()}/pullrequests/${id}/threads`;
  const have = new Set((await client.list<{ comments?: { content?: string }[] }>(path(to.pullRequestId)).catch(() => [])).map((t) => (t.comments?.[0]?.content ?? "").trim()));
  const own = ["nl", "en"].map((l) => `**${overflowTitle(l)}**`);
  let copied = 0;
  let skipped = 0;
  for (const t of await getThreads(client, from.pullRequestId, undefined, true)) {
    const [first, ...replies] = t.comments;
    if (!first) continue;
    // dpek's own overflow comment of A never goes along: its text is in B's description, or in B's own overflow comment
    if (own.some((h) => first.text.startsWith(h))) continue;
    if (have.has(first.text)) {
      skipped++;
      continue;
    }
    const thread = await client.post<{ id: number }>(path(to.pullRequestId), { comments: [{ parentCommentId: 0, content: stripSignature(first.text), commentType: 1 }], status: t.status || "active" });
    for (const r of replies) await client.post(`${path(to.pullRequestId)}/${thread.id}/comments`, { parentCommentId: 1, content: stripSignature(r.text), commentType: 1 });
    copied++;
  }
  const url = client.prUrl(to.pullRequestId);
  if (o.json) return JSON.stringify({ from: from.pullRequestId, to: to.pullRequestId, url, threads: copied, alreadyThere: skipped, ...(overflow ? { overflow } : {}) });
  return `PR !${to.pullRequestId} has the description of PR !${from.pullRequestId} and ${copied} comment thread(s)${skipped ? ` (${skipped} were there already)` : ""}: ${url}${overflow ? `; the description was over 4000 characters, the rest is in a PR comment: ${overflow}` : ""}`;
}

// ---- pr comment --------------------------------------------------------------------------------------------------------

export interface CommentOpts {
  pr?: string;
  title?: string;
  text?: string;
  bodyFile?: string;
  closed?: boolean;
  file?: string;
  line?: string;
  linkSection?: string;
  json?: boolean;
}

export { postOverflow, threadUrl };

/** Only link a confirmed thread. A lost response can mean the comment is already there. */
async function postDetail(client: AdoClient, id: number, content: string, status: "active" | "closed", at?: Awaited<ReturnType<typeof commentPosition>>): Promise<number | undefined> {
  const path = `${client.repoPath()}/pullrequests/${id}/threads`;
  try {
    const thread = await client.post<Parameters<typeof samePosition>[0]>(path, { comments: [{ parentCommentId: 0, content, commentType: 1 }], status, ...at?.body });
    if (trace.dryRun) return undefined;
    if (!Number.isSafeInteger(thread?.id) || thread.id <= 0)
      throw new AdoWriteUncertain("Azure DevOps did not return the new thread id", "POST", path);
    if (at && !samePosition(thread, at.file, at.line))
      throw new AdoWriteUncertain(`Azure DevOps did not confirm the requested location of thread ${thread.id}`, "POST", path);
    return thread.id;
  } catch (e) {
    if (e instanceof AdoWriteUncertain)
      e.message = `PR !${id}: the comment may already be posted (${e.message}). Inspect the PR before retrying. No link was written.`;
    throw e;
  }
}

export async function prComment(ctx: Ctx, o: CommentOpts): Promise<string> {
  if (!o.title?.trim()) throw new DpekError('dpek pr comment needs --title "<what the detail is about>"');
  const body = o.bodyFile ? readUtf8(o.bodyFile) : (o.text ?? "");
  if (!body.trim()) throw new DpekError("dpek pr comment needs --text <markdown> or --body-file <file>");
  if (o.line !== undefined && o.file === undefined) throw new DpekError("--line needs --file");
  requireYesComment(ctx, "detail");
  const { root, client } = repoClient(ctx);
  const content = `**${o.title.trim()}**\n\n${stripSignature(body.trim())}`;
  const at = o.file === undefined ? undefined : await withLiveReads(async () =>
    commentPosition(client, await resolvePrForWrite(ctx, client, root, o.pr), o.file!, o.line, content));
  const pr = at?.current ?? await resolvePr(ctx, client, root, o.pr);
  const id = pr.pullRequestId;
  const status = o.closed ? "closed" : "active";
  const threadId = at?.existing ?? await postDetail(client, id, content, status, at);
  const where = at ? ` on ${at.file}${at.line ? ":" + at.line : ""}` : "";
  const position = at ? { file: at.file, line: at.line, existing: !!at.existing } : undefined;
  if (threadId !== undefined && trace.dryRun) {
    if (o.linkSection) trace.plan(`would check the link to thread ${threadId} in the '${o.linkSection}' section`);
    return o.json ? JSON.stringify({ dryRun: true, pr: id, threadId, wouldComment: false, linkSection: o.linkSection, ...position })
      : `PR !${id}: thread ${threadId} already present${where}. No changes.`;
  }
  if (threadId === undefined) {
    if (o.linkSection) trace.plan(`would link the new PR comment from the '${o.linkSection}' section`);
    return o.json ? JSON.stringify({ dryRun: true, pr: id, status, wouldComment: true, linkSection: o.linkSection, ...position })
      : `PR !${id}: would post a separate PR comment${where} (${status})`;
  }
  const url = threadUrl(client.prUrl(id), threadId);
  const answer = (linked?: string) =>
    o.json
      ? JSON.stringify({ pr: id, threadId, status: at?.existing ? undefined : status, url, linkedSection: linked, ...position })
      : `PR !${id}: ${o.closed && !at?.existing ? "closed " : ""}thread ${threadId} ${at?.existing ? "already present" : "posted"}${where}: ${url}${linked ? `\nlinked from the '${linked}' section` : ""}`;
  if (!o.linkSection) return answer();
  if (at?.existing && parseSections(pr.description ?? "").sections.some(s => headingsMatch(s.heading, o.linkSection!) && s.body.includes(url))) return answer(o.linkSection);
  const link = `Details: [${o.title.trim()}](${url})`;
  try {
    await (await import("./prTldr.js")).changeWithTldr(ctx.env, client, loadTeam(root), pr, (d) => editSection(d, o.linkSection!, { append: link }), root);
  } catch (e) {
    // the thread is there: a second run would post it again, so the answer names it and the one command that adds the link
    ctx.out(answer());
    const message = linkNotAdded(id, o.linkSection, link, e, parseSections(pr.description ?? "").sections.some((s) => headingsMatch(s.heading, o.linkSection!)));
    if (e instanceof DpekError) {
      e.message = message;
      throw e;
    }
    throw new DpekError(message);
  }
  return answer(o.linkSection);
}

// ---- pr tests add ---------------------------------------------------------------------------------------------------------

export type { Outcome };

export interface Evidence {
  name: string;
  autoName?: boolean;
  runResult?: Outcome;
  result: Outcome;
  link: string;
  durationMs?: number;
  /** short extra, e.g. "12/12 tests" */
  detail?: string;
  /** what the test checked, e.g. "rows of gold.orders for 2026-11-27, column customer_id not empty" */
  checked?: string;
  /** what should come out */
  expected?: string;
  /** what really came out: numbers, values, deviations */
  actual?: string;
  /** the acceptance criterion this proves (number or short text) */
  criterion?: string;
  /** link to the closed detail comment (query and outcome) */
  details?: string;
  /** the commit of the pull request this result is of: written hidden behind the link, so the TL;DR on top never calls a run of an older commit green */
  commit?: string;
}

// the evidence link of a row, with the commit it is of
const linked = (text: string, ev: Evidence): string => `[${text}](${ev.link})${ev.commit ? atCommit(ev.commit) : ""}`;

const WORDS: Record<string, Record<Outcome, string>> = {
  en: { pass: "pass", fail: "fail", partial: "partial" },
  nl: { pass: "geslaagd", fail: "mislukt", partial: "deels geslaagd" },
};

export function duration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "-";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\n/g, " ").trim();
const rowCells = (line: string): string[] => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim());
const isPlaceholderRow = (cells: string[]): boolean => cells.every((c) => isEmptyText(c));

const NOT_RUN = /^(not run( yet)?|nog niet uitgevoerd)\.?$/i;

/** The columns of the "Functionele tests" table of the PR gold standard. */
export const GOLD_HEADER: Record<"nl" | "en", string[]> = {
  nl: ["Test", "Wat gecontroleerd", "Verwacht", "Werkelijk", "Bewijs"],
  en: ["Test", "What was checked", "Expected", "Actual", "Evidence"],
};

interface ResultTable {
  first: number;
  last: number;
  header: string[];
  roles: Role[];
}

/** Find a table of results, not just the first Markdown table in the section. */
function resultTable(lines: string[], statusOnly: boolean): ResultTable | undefined {
  const markup = evidenceMarkup(lines);
  if (markup.unfinished) throw new DpekError("test evidence needs closed code blocks and comments: nothing written");
  for (let first = 0; first < lines.length; first++) {
    if (markup.protectedLines.has(first) || markup.protectedLines.has(first + 1) || !tableStarts(lines[first], lines[first + 1])) continue;
    const header = rowCells(lines[first]);
    const roles = header.map(columnRole);
    let last = first + 1;
    // The existing rows may carry an inline commit marker, but a row
    // inside a multi-line code block or comment is never a real result.
    while (last + 1 < lines.length && !markup.insideLines.has(last + 1) && lines[last + 1].trim().startsWith("|") && !tableStarts(lines[last + 1], lines[last + 2])) last++;
    const criteria = header.some((h) => /^(?:criterion|criteria|criterium|criteria's|acceptance criteria)$/i.test(h));
    const namedTest = header.some((h) => /^(?:test(?:s|naam| name| case)?|naam|name|scenario|check)$/i.test(h));
    const result = roles.includes("result") || (!statusOnly && roles.includes("actual"));
    const wellFormed = !markup.insideLines.has(last + 1) && lines.slice(first + 1, last + 1).every((line) => rowCells(line).length === header.length);
    if (result && (roles.includes("name") || roles.includes("link")) && (!criteria || namedTest) && wellFormed) {
      return { first, last, header, roles };
    }
    first = last;
  }
  return undefined;
}

const rowText = (cells: string[]): string => `| ${cells.join(" | ")} |`;
const normalized = (text: string): string => text.replace(/<!--[^\n]*?-->/g, "").replace(/\\\|/g, "|").replace(/\s+/g, " ").trim().toLowerCase();
const displayName = (text: string): string => normalized(text.replace(/^\[([^\]]*)\]\([^)]*\)/, "$1"));

function testedScope(text: string): { checked: string; criterion: string } {
  const match = /\s*\((?:criterion|criterium)\s+([^)]*)\)\s*$/i.exec(text);
  return { checked: normalized(match ? text.slice(0, match.index) : text), criterion: normalized(match?.[1] ?? "") };
}

/** Same evidence source is not sufficient: a run can prove more than one test or criterion. */
function sameResult(cells: string[], roles: Role[], ev: Evidence): boolean {
  const by = (role: Role): string => cells[roles.indexOf(role)] ?? "";
  const name = by("name");
  const linkCell = by("link");
  const source = /\]\(([^)]+)\)/.exec(linkCell)?.[1] ?? /\]\(([^)]+)\)/.exec(name)?.[1];
  if (source !== ev.link) return false;
  if (name && !isEmptyText(name) && displayName(name) !== normalized(ev.name)) return false;
  const actual = testedScope(by("checked"));
  const criterion = normalized(ev.criterion ?? "");
  if (actual.criterion !== criterion) return false;
  // Legacy status-only rows have no checked scope. Promote an unambiguous row
  // of the same name/link; two explicit, different scopes must remain separate.
  const checked = normalized(ev.checked ?? "");
  return isEmptyText(actual.checked) || isEmptyText(checked) || actual.checked === checked;
}

/** Refresh the run marker but retain additional evidence links or handwritten notes. */
function evidenceCell(ev: Evidence, prior = ""): string {
  const marker = `](${ev.link})`;
  const end = prior.indexOf(marker);
  let value = linked("run", ev);
  if (end >= 0) {
    const after = end + marker.length;
    value = ev.commit ? prior.slice(0, after) + atCommit(ev.commit)
      + prior.slice(after).replace(/^<!-- dpek:at [a-f0-9]{7,40} -->/i, "") : prior;
  }
  if (ev.details && !value.includes(`](${ev.details})`)) value += ` · [details](${ev.details})`;
  if (ev.durationMs !== undefined) {
    const elapsed = duration(ev.durationMs);
    value = / · (?:\d+h \d+m|\d+m \d+s|\d+s|-)$/.test(value)
      ? value.replace(/ · (?:\d+h \d+m|\d+m \d+s|\d+s|-)$/, ` · ${elapsed}`) : `${value} · ${elapsed}`;
  }
  return value;
}

function withoutNotRun(lines: string[]): string[] {
  const { protectedLines } = evidenceMarkup(lines);
  return lines.filter((line, i) => protectedLines.has(i) || !NOT_RUN.test(line.trim()));
}

/** One scenario can pass in a failed build. Keep the observation and the run verdict distinct. */
function functionalRow(lines: string[], old: ResultTable | undefined, ev: Evidence, lang: "nl" | "en") {
  const nl = lang === "nl";
  const run = /[?&]buildId=(\d+)\b/i.exec(ev.link)?.[1];
  const check = ev.checked!.trim();
  const title = ev.autoName || normalized(ev.name) === normalized(check) ? check : `${ev.name} · ${check}`;
  const name = cell(title + (ev.criterion ? ` (${nl ? "criterium" : "criterion"} ${ev.criterion})` : ""));
  const icon = { pass: "✅", fail: "❌", partial: "⚠️" }[ev.result];
  const expected = ev.expected && normalized(ev.expected) !== normalized(ev.actual!)
    ? `${nl ? "Verwacht" : "Expected"} ${ev.expected}. ` : "";
  const result = cell(`${icon} ${expected}${ev.actual}`);
  const scope = ev.runResult && ev.runResult !== ev.result ? ` · ${nl ? "Hele run" : "Full run"} (${WORDS[lang][ev.runResult]})` : "";
  const match = old ? lines.slice(old.first + 2, old.last + 1).flatMap((line, i) => {
    const cells = rowCells(line);
    return normalized(cells[0]) === normalized(name) && cells[2].includes(`](${ev.link})`) ? [old.first + 2 + i] : [];
  }) : [];
  const index = match.length === 1 ? match[0] : -1;
  const prior = index >= 0 ? rowCells(lines[index])[2] : "";
  const label = run ? `Run ${run}` : nl ? "Bron" : "Source";
  let links = evidenceCell({ ...ev, durationMs: undefined }, prior || linked(label, ev));
  if (run && /\/_build\/results\?/i.test(ev.link) && !/[?&]view=|#/.test(ev.link) && !links.includes("view=logs"))
    links += ` · [Logs](${ev.link}&view=logs)`;
  const row = rowText([name, result + scope, links]);
  if (index >= 0) lines[index] = row;
  else if (old) lines.splice(old.last + 1, 0, row);
  else lines.push("", rowText(FUNCTIONAL[lang]), "|---|---|---|", row);
  return { body: withoutNotRun(lines).join("\n").trim(), replaced: index >= 0 };
}

/**
 * Adds or refreshes one fact row in the team's test section. An older result
 * table gets the gold columns, retaining extra columns and the surrounding text.
 */
export function addResultRow(description: string, ev: Evidence, lang: string | undefined): { description: string; heading: string; replaced: boolean } {
  const L = lang === "nl" ? "nl" : "en";
  const w = WORDS[L];
  const sec = testSectionOf(parseSections(description).sections);
  const heading = sec?.heading ?? "Tests";
  const lines = (sec?.body ?? "").split("\n");
  const old = resultTable(lines, false);
  if (ev.checked && ev.actual && (!old || functionalHeader(old.header))) {
    const row = functionalRow(lines, old, ev, L);
    return { description: editSection(description, heading, { replace: row.body }), heading, replaced: row.replaced };
  }
  const oldHeader = old?.header ?? [];
  const oldRoles = old?.roles ?? [];
  const want: Role[] = ["name", "checked", "expected", "actual", "link"];
  const indices = want.map((role) => oldRoles.indexOf(role));
  const legacyResult = indices[3] < 0 ? oldRoles.indexOf("result") : -1;
  const extras = oldHeader.map((_, i) => i).filter((i) => !indices.includes(i) && i !== legacyResult);
  const header = [...indices.map((i, j) => i >= 0 ? oldHeader[i] : GOLD_HEADER[L][j]), ...extras.map((i) => oldHeader[i])];
  const sameLayout = !!old && indices.every((i, position) => i === position) && extras.every((i, position) => i === want.length + position);
  const outcome = ev.result === "pass" ? "" : ` (${w[ev.result]})`;
  const checked = `${ev.checked ?? "-"}${ev.criterion ? ` (${L === "nl" ? "criterium" : "criterion"} ${ev.criterion})` : ""}`;
  const make = (prior: string[] = []): string => {
    const oldCell = (i: number): string => prior[indices[i]] ?? "-";
    return rowText([
      cell(ev.name), ev.checked || ev.criterion ? cell(checked) : oldCell(1),
      ev.expected !== undefined ? cell(ev.expected) : oldCell(2),
      cell(`${ev.actual ?? (ev.detail ?? w[ev.result])}${ev.actual ? outcome : ""}`), evidenceCell(ev, oldCell(4)),
      ...extras.map((i) => {
        const role = oldRoles[i];
        if (oldRoles.indexOf(role) === i) {
          if (role === "duration" && ev.durationMs !== undefined) return duration(ev.durationMs);
          if (role === "result") return cell(w[ev.result]);
        }
        return prior[i] ?? "-";
      }),
    ]);
  };
  const priorRows = old ? lines.slice(old.first + 2, old.last + 1) : [];
  const matches = priorRows.map(rowCells).map((cells) => sameResult(cells, oldRoles, ev));
  // If legacy data already has ambiguous duplicate identities, preserve them
  // instead of replacing all with the same new result.
  const refresh = matches.filter(Boolean).length === 1 ? matches.indexOf(true) : -1;
  const rows: string[] = [];
  for (const [i, line] of priorRows.entries()) {
    const cells = rowCells(line);
    if (isPlaceholderRow(cells)) continue;
    if (i === refresh) rows.push(make(cells));
    else if (sameLayout) rows.push(line);
    else rows.push(rowText([...indices.map((index, role) => index >= 0 ? cells[index] : role === 3 && legacyResult >= 0 ? cells[legacyResult] : "-"), ...extras.map((index) => cells[index])]));
  }
  if (refresh < 0) rows.push(make());
  const oldRule = old ? rowCells(lines[old.first + 1]) : [];
  const rule = [...indices.map((i) => oldRule[i] ?? "---"), ...extras.map((i) => oldRule[i] ?? "---")];
  const table = [...(sameLayout && old ? lines.slice(old.first, old.first + 2) : [rowText(header), `|${rule.join("|")}|`]), ...rows];
  const before = withoutNotRun(old ? lines.slice(0, old.first) : lines);
  const after = old ? lines.slice(old.last + 1) : [];
  const body = [...before, ...(!old && before.at(-1)?.trim() ? [""] : []), ...table, ...after].join("\n").trim();
  return { description: editSection(description, heading, { replace: body }), heading, replaced: refresh >= 0 };
}

/** Adds or refreshes one evidence row in the test table of the description. */
export function addTestRow(description: string, ev: Evidence, lang: string | undefined): { description: string; heading: string; replaced: boolean } {
  if (ev.checked || ev.actual || ev.criterion) return addResultRow(description, ev, lang);
  const w = WORDS[lang === "nl" ? "nl" : "en"];
  const nl = lang === "nl";
  const sec = testSectionOf(parseSections(description).sections);
  const heading = sec?.heading ?? "Tests";
  const result = `${w[ev.result]}${ev.detail ? ` (${ev.detail})` : ""}`;
  const body = sec?.body ?? "";
  const lines = body.split("\n");
  const old = resultTable(lines, true);
  const linkText = linked(cell(ev.name), ev);
  if (!old) {
    const kept = withoutNotRun(lines).join("\n").trimEnd();
    const table = [`| Test | ${nl ? "Resultaat" : "Result"} | ${nl ? "Duur" : "Duration"} |`, "|---|---|---|", `| ${linkText} | ${cell(result)} | ${duration(ev.durationMs)} |`];
    return { description: editSection(description, heading, { replace: [...(kept ? [kept, ""] : []), ...table].join("\n") }), heading, replaced: false };
  }
  const { first, last, roles } = old;
  const hasLinkCol = roles.includes("link");
  const make = (prior: string[] = []): string => {
    const cells = roles.map((r, i) => {
      if (roles.indexOf(r) !== i) return prior[i] ?? "-";
      if (r === "name") return hasLinkCol ? cell(ev.name) : linkText;
      if (r === "result") return cell(result);
      if (r === "link") return evidenceCell({ ...ev, durationMs: undefined, details: undefined }, prior[i]);
      if (r === "duration" && ev.durationMs !== undefined) return duration(ev.durationMs);
      return prior[i] ?? "-";
    });
    if (!roles.includes("name")) cells[0] = linkText;
    return rowText(cells);
  };
  const body2 = lines.slice(first + 2, last + 1);
  const matches = body2.map(rowCells).map((cells) => sameResult(cells, roles, ev));
  const refresh = matches.filter(Boolean).length === 1 ? matches.indexOf(true) : -1;
  const out = lines.slice(first, first + 2);
  for (const [i, line] of body2.entries()) {
    const cells = rowCells(line);
    if (isPlaceholderRow(cells)) continue;
    out.push(i === refresh ? make(cells) : line);
  }
  if (refresh < 0) out.push(make());
  const before = withoutNotRun(lines.slice(0, first));
  const after = lines.slice(last + 1);
  return { description: editSection(description, heading, { replace: [...before, ...out, ...after].join("\n").trim() }), heading, replaced: refresh >= 0 };
}

// ---- evidence sources --------------------------------------------------------------------------------------------------------

export async function evidenceFromBuild(client: AdoClient, id: number, label: string, ofBranch?: string): Promise<Evidence> {
  const b = await client.get<{ id: number; buildNumber?: string; status?: string; result?: string; startTime?: string; finishTime?: string; sourceBranch?: string; sourceVersion?: string; repository?: { name?: string }; definition?: { name?: string }; _links?: { web?: { href?: string } } }>(`build/builds/${id}`);
  if (b.status !== "completed") throw new DpekError(`run ${id} is still ${b.status ?? "unknown"}: only a finished run can be recorded as a test result (dpek pipeline follow --run ${id})`);
  const result: Outcome = b.result === "succeeded" ? "pass" : b.result === "partiallySucceeded" ? "partial" : "fail";
  const url = b._links?.web?.href ?? `${client.remote.orgUrl}/${encodeURIComponent(client.remote.project)}/_build/results?buildId=${id}`;
  const ms = b.startTime && b.finishTime ? Date.parse(b.finishTime) - Date.parse(b.startTime) : undefined;
  let detail: string | undefined;
  try {
    const runs = await client.get<{ value?: { totalTests?: number; passedTests?: number }[] }>("test/runs", { buildUri: `vstfs:///Build/Build/${id}` });
    const total = (runs.value ?? []).reduce((a, r) => a + (r.totalTests ?? 0), 0);
    const passed = (runs.value ?? []).reduce((a, r) => a + (r.passedTests ?? 0), 0);
    if (total > 0) detail = `${passed}/${total} tests`;
  } catch {
    /* no test run data: the build result stands alone */
  }
  // a run of the pull request's own branch in this repository says itself which commit it tested
  const own = !!ofBranch && b.sourceBranch === ofBranch && b.repository?.name?.toLowerCase() === client.remote.repo.toLowerCase() && /^[0-9a-f]{7,40}$/i.test(b.sourceVersion ?? "");
  return { name: `${label ? `${label} ` : ""}${b.definition?.name ?? "pipeline"} #${b.buildNumber ?? id}`.trim(), result, link: url, durationMs: ms, detail, ...(own ? { commit: b.sourceVersion } : {}) };
}

export async function evidenceFromFabricJob(ctx: Ctx, ref: string): Promise<Evidence> {
  const [wsName, itemName, jobId] = ref.split("/");
  if (!wsName || !itemName || !jobId) throw new DpekError("--from-fabric-job takes <workspace>/<item>/<job id>");
  const { makeClient } = await import("../commands/fabric.js");
  const client = makeClient(ctx, {});
  const ws = (await client.workspaces()).find((w) => w.displayName.toLowerCase() === wsName.toLowerCase() || w.id.toLowerCase() === wsName.toLowerCase());
  if (!ws) throw new DpekError(`workspace '${wsName}' not found`);
  const item = await client.resolveItem(ws.id, itemName);
  const job = await client.jobStatus(ws.id, item.id, jobId);
  const st = String(job.status ?? "").toLowerCase();
  if (!["completed", "failed", "cancelled", "deduped"].includes(st)) throw new DpekError(`job ${jobId} is still ${job.status ?? "unknown"}: only a finished job can be recorded as a test result`);
  const ms = job.startTimeUtc && job.endTimeUtc ? Date.parse(`${job.endTimeUtc.replace(/Z?$/, "Z")}`) - Date.parse(`${job.startTimeUtc.replace(/Z?$/, "Z")}`) : undefined;
  return {
    name: `Fabric ${item.type ?? "job"} ${item.displayName}`,
    result: st === "completed" ? "pass" : "fail",
    link: `https://app.fabric.microsoft.com/groups/${ws.id}/list?experience=data-engineering`,
    durationMs: ms,
    detail: `${ws.displayName}, job ${jobId.slice(0, 8)}${st !== "completed" ? `, ${job.failureReason?.errorCode ?? st}` : ""}`,
  };
}

export interface TestsAddOpts {
  pr?: string;
  fromRun?: string;
  fromRobot?: string;
  fromFabricJob?: string;
  /** a test without a run in Azure DevOps or Fabric: its evidence link (a query result, a screenshot, a report) */
  link?: string;
  /** The observed scenario verdict. With a build, retain a different overall run verdict. */
  result?: string;
  name?: string;
  /** what the test checked */
  checked?: string;
  expected?: string;
  /** the real outcome: numbers, values, deviations */
  actual?: string;
  criterion?: string;
  /** the query and its outcome: posted as a closed comment, linked from the row */
  detailsFile?: string;
  /** a status and a link without what was checked and what came out (only when the user wants it) */
  asIs?: boolean;
  /** a unit-test or lint row, only when the user asks for it */
  unit?: boolean;
  json?: boolean;
}

/** A test result needs what was checked and what really came out; a status and a link alone are not enough (PR gold standard). */
export const NEEDS_FACTS =
  'a test result says what was checked and what really came out: add --checked "<what>" --actual "<real numbers or values>" (and --expected "<what should>"). A status and a link alone are not a test result; --as-is only when the user wants that.';

export { UNIT_OR_LINT };

export async function prTestsAdd(ctx: Ctx, o: TestsAddOpts): Promise<string> {
  const said = [o.name, o.checked].filter(Boolean).join(" ");
  if (!o.unit && UNIT_OR_LINT.test(said))
    throw new DpekError(
      `"${said.slice(0, 80)}" is a unit-test or lint run: the PR's test table holds only functional tests the team really did (a pipeline or Robot run, a Fabric job, a query or check by hand, with its evidence). Leave it out; no functional test yet: the table says "not run yet". Only when the user asks for this row: --unit.`,
    );
  const given = [o.fromRun, o.fromRobot, o.fromFabricJob, o.link].filter(Boolean);
  if (given.length !== 1) throw new DpekError("pass exactly one of --from-run <build id>, --from-robot <build id>, --from-fabric-job <workspace>/<item>/<job> or --link <url> --name <test>");
  if (o.link && !o.name?.trim()) throw new DpekError("--link needs --name \"<test>\"");
  if (!o.asIs && !(o.checked?.trim() && o.actual?.trim())) throw new DpekError(NEEDS_FACTS);
  if (!o.asIs && /^(?:[✅❌⚠️]\s*)?(?:pass(?:ed)?|success(?:ful)?|succeeded|ok|all green|green|geslaagd|groen|fail(?:ed)?|mislukt|not (?:run|tested)(?: yet)?|pending|niet (?:getest|uitgevoerd)|n\/a|unknown|-+)[.!]?$/i.test(o.actual!.trim()))
    throw new DpekError(NEEDS_FACTS);
  const details = o.detailsFile ? readUtf8(o.detailsFile).trim() : "";
  if (details) requireYesComment(ctx, "detail");
  // inline text through a PowerShell string: lost backticks are put back or refused before anything is written
  o = { ...o, ...Object.fromEntries((["checked", "expected", "actual"] as const).filter((k) => o[k]).map((k) => [k, shellSafeText(o[k]!, "updated", o.asIs)])) };
  const { root, client } = repoClient(ctx);
  const team = loadTeam(root);
  const pr = await resolvePr(ctx, client, root, o.pr);
  let ev: Evidence;
  if (o.link) {
    const r = (o.result ?? "pass").toLowerCase();
    if (!["pass", "fail", "partial"].includes(r)) throw new DpekError("--result must be pass, fail or partial");
    ev = { name: o.name!.trim(), result: r as Outcome, link: o.link.trim() };
  } else if (o.fromFabricJob) ev = await evidenceFromFabricJob(ctx, o.fromFabricJob);
  else {
    const id = Number(o.fromRun ?? o.fromRobot);
    if (!Number.isInteger(id) || id <= 0) throw new DpekError("the run id must be a number (see dpek pipeline runs)");
    ev = await evidenceFromBuild(client, id, o.fromRobot ? "Robot" : "", pr.sourceRefName);
  }
  if (o.name) ev.name = o.name;
  else ev.autoName = true;
  if (!o.link && o.result && !o.asIs) {
    const verdict = o.result.toLowerCase();
    if (!["pass", "fail", "partial"].includes(verdict)) throw new DpekError("--result must be pass, fail or partial");
    ev.runResult = ev.result;
    ev.result = verdict as Outcome;
  }
  if (o.checked?.trim()) ev.checked = o.checked.trim();
  if (o.expected?.trim()) ev.expected = o.expected.trim();
  if (o.actual?.trim()) ev.actual = o.actual.trim();
  if (o.criterion?.trim()) ev.criterion = o.criterion.trim();
  // the detail (query and outcome) as a closed thread; the row links to it
  if (details) {
    const threadId = await postDetail(client, pr.pullRequestId, `**Test: ${ev.name}**\n\n${details}`, "closed");
    if (threadId !== undefined) ev.details = threadUrl(client.prUrl(pr.pullRequestId), threadId);
  }
  try {
    const lang = prLanguage(team);
    // the PR as it is now (a detail comment was just posted): the TL;DR on top says what this row proves at once (prTldr.ts)
    const now = await getPr(client, pr.pullRequestId);
    const tl = await import("./prTldr.js");
    // the commit this result is of: the run's own when it ran on this branch, else the one the pull request is at now. A push
    // after it makes the row a result of an older commit, and the block on top says so
    const head = now.lastMergeSourceCommit?.commitId;
    if (!ev.commit && head) ev.commit = head;
    const out = addTestRow(await fullDescription(client, pr.pullRequestId, now.description), ev, lang);
    const fit = splitOverflow(tl.withFreshTldr(out.description, await tl.descriptionFacts(ctx.env, client, team, now, { root })), lang);
    // Permission for the detail does not extend to a second comment about the description.
    const comment = o.detailsFile === undefined ? ctx : { env: ctx.env };
    const overflow = await writeDescription(client, pr.pullRequestId, { ...fit, comment }, lang);
    return o.json
      ? JSON.stringify({ pr: pr.pullRequestId, section: out.heading, replaced: out.replaced, evidence: ev, ...(overflow ? { overflow } : {}) })
      : `PR !${pr.pullRequestId}: test row ${out.replaced ? "refreshed" : "added"} in '${out.heading}': ${ev.name}: ${ev.actual ? `${ev.checked} -> ${ev.actual}` : ev.result}${ev.detail ? ` (${ev.detail})` : ""}, ${duration(ev.durationMs)}, ${ev.link}${ev.details ? `; details: ${ev.details}` : ""}${overflow ? `; description over 4000 characters, the rest is in a PR comment: ${overflow}` : ""}`;
  } catch (e) {
    if (ev.details && e instanceof Error)
      e.message = `PR !${pr.pullRequestId}: details already posted at ${ev.details}. Check the row before retrying without --details-file. ${e.message}`;
    throw e;
  }
}
