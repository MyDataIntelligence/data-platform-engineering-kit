import { snapshot } from "./freshness.js";
import type { AdoClient, WorkItemFull } from "../ado.js";
import type { Ctx } from "../context.js";
import type { TeamConfig } from "../team.js";
import { DpekError } from "../errors.js";
import { headingsMatch, parseSections } from "../templates.js";
import { howKind, parseCriteria, type Lang } from "./criteria.js";
import { stateFile } from "./state.js";
import { emptyTextOf, plainCriteria, statusOf, type CriteriaStatus } from "./workitem.js";

/**
 * The required section of a pull request: the acceptance criteria of its story with how each was tested, the outcome
 * and the link to the proof, or honestly "not run yet". Made by the CLI from the criteria and their recorded status
 * (the agent writes no outcome), and "N/M proven" on top. Not all proven: `pr create` stops with the choices.
 */

export const CRITERIA_NOT_PROVEN_EXIT = 5;

export class CriteriaNotProven extends DpekError {
  readonly exitCode = CRITERIA_NOT_PROVEN_EXIT;
  readonly kind = "criteriaNotProven";
  constructor(
    message: string,
    readonly proven: number,
    readonly total: number,
  ) {
    super(message);
  }
}

const W = {
  nl: { heading: "Acceptatiecriteria", crit: "Criterium", how: "Hoe getest", out: "Uitkomst", link: "Link", pass: "Geslaagd", fail: "Gefaald", notrun: "Nog niet uitgevoerd", proven: "bewezen" },
  en: { heading: "Acceptance criteria", crit: "Criterion", how: "How tested", out: "Outcome", link: "Link", pass: "Passed", fail: "Failed", notrun: "Not run yet", proven: "proven" },
} as const;

/** Why a criterion with a recorded pass reads "not run": said in the table, so the reviewer does not take it for never tested. */
const RECHECK = {
  nl: { commit: "opnieuw uitvoeren, nieuwe commit", dirty: "opnieuw uitvoeren, niet-gecommitte wijzigingen", definition: "opnieuw uitvoeren, test of bewijs gewijzigd", unversioned: "opnieuw uitvoeren, resultaat hoort niet bij een commit" },
  en: { commit: "run again, new commit", dirty: "run again, uncommitted changes", definition: "run again, test or proof changed", unversioned: "run again, result is not tied to a commit" },
} as const;

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ").trim();
/** A short label for the proof: "run 812" for a build, "PR !5" for a pull request, else the last part of the address. */
function linkOf(e: string | undefined): string {
  const v = (e ?? "").trim();
  if (!v) return "—";
  if (!/^https?:\/\//i.test(v)) return cell(v);
  const label = /buildId=(\d+)/i.exec(v)?.[1] ? `run ${/buildId=(\d+)/i.exec(v)![1]}` : /pullrequest\/(\d+)/i.exec(v) ? `PR !${/pullrequest\/(\d+)/i.exec(v)![1]}` : (v.replace(/[?#].*$/, "").split("/").filter(Boolean).pop() ?? "link").slice(0, 30);
  return `[${label}](${v})`;
}

export function criteriaTable(st: CriteriaStatus, lang: Lang): string {
  const L = W[lang];
  const rows = st.criteria.map((c) => {
    const why = c.recheck ? RECHECK[lang][c.recheck] : c.reason;
    const out = c.result === "pass" ? `${L.pass}${why ? `: ${why}` : ""}` : c.result === "fail" ? `${L.fail}: ${why ?? ""}` : `${L.notrun}${why ? `: ${why}` : ""}`;
    return `| ${cell(c.text)} | ${cell(howKind(c.how) || "—")} | ${cell(out)} | ${c.result === "pass" ? linkOf(c.evidence) : "—"} |`;
  });
  return [`| ${L.crit} | ${L.how} | ${L.out} | ${L.link} |`, "|---|---|---|---|", ...rows].join("\n");
}

/**
 * The line on top of the PR: one neutral count, "2/3 acceptatiecriteria bewezen", proven or not. Which criteria are open and
 * what to do about them is for the author (the CLI's answer names them), never a warning in the text the reviewer reads: the
 * old "Note: N criteria not proven ... This pull request stays a draft" is gone (the user: not in the PR).
 */
export function provenLine(st: CriteriaStatus, lang: Lang, _how: { draft?: boolean; anyway?: boolean } = {}): string {
  const L = W[lang];
  return `**${st.proven}/${st.total} ${L.heading.toLowerCase()} ${L.proven}**`;
}

/** "not proven: 1, 3 (record one: dpek criteria record ...)" for the CLI's answer; "" when all are proven. */
export function openCriteriaNote(st: CriteriaStatus, story: number): string {
  const open = st.criteria.filter((c) => c.result !== "pass").map((c) => String(c.n));
  return open.length ? `criteria not proven yet: ${open.join(", ")} (said here only, not in the PR text; record one: dpek criteria record --id ${story} --criterion <n> --result pass --evidence "<link>")` : "";
}

/**
 * Does the team want a pull request stopped (exit 5: test first, --draft or --anyway) while criteria of its story are not
 * proven? Only when team.yaml asks: `pullRequest.draftUntilCriteriaProven: true`. Without it dpek never holds a PR back or
 * makes it a draft for that; the count is in the answer.
 */
export const criteriaGateOn = (team: { pullRequest?: { draftUntilCriteriaProven?: boolean } } | undefined): boolean => team?.pullRequest?.draftUntilCriteriaProven === true;

/**
 * Puts the line on top and the section after the first section (or replaces the section of the team template). Without a
 * criterion there is nothing to show: no line, and no section (a header without rows is broken markdown).
 */
export function withCriteria(description: string, st: CriteriaStatus, lang: Lang, how: { draft?: boolean; anyway?: boolean } = {}): string {
  if (!st.criteria.length) return withoutCriteria(description).description;
  const L = W[lang];
  const table = criteriaTable(st, lang);
  const parsed = parseSections(description);
  const has = parsed.sections.findIndex((s) => headingsMatch(s.heading, L.heading) || headingsMatch(s.heading, W.en.heading) || headingsMatch(s.heading, W.nl.heading));
  const sections = parsed.sections.map((s) => ({ ...s }));
  if (has >= 0) sections[has].body = table;
  else sections.splice(Math.min(1, sections.length), 0, { heading: L.heading, body: table });
  const pre = parsed.preamble.trim().replace(BANNER, "").trim();
  return [provenLine(st, lang, how), pre, ...sections.map((s) => `## ${s.heading}\n\n${s.body.trim()}`)].filter(Boolean).join("\n\n") + "\n";
}

/**
 * A criteria table that lost its rows (cut where the description was shortened, or edited by hand) leaves "| Criterion |" in
 * the PR: no table at all. A table is a header, its `|---|` line and at least one row; a criteria section of dpek that has
 * less goes out, with the count line that belongs to it. Everything else stays as it is.
 */
export function withoutBrokenCriteria(description: string): string {
  const broken = parseSections(description).sections.some((s) => {
    if (!isCriteriaHeading(s.heading) || !isOwnTable(s.body)) return false;
    const rows = s.body.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("|"));
    return rows.length < 3 || !/^\|[\s:|-]+\|$/.test(rows[1]);
  });
  return broken ? withoutCriteria(description).description : description;
}

const BANNER = /^(\*\*\d+\/\d+ [^*]+\*\*|> \*\*(?:Let op|Note):[^\n]*)\s*/m;
const isCriteriaHeading = (h: string) => headingsMatch(h, W.en.heading) || headingsMatch(h, W.nl.heading);
const isOwnTable = (body: string) => new RegExp(`^\\|\\s*(${W.en.crit}|${W.nl.crit})\\s*\\|`, "m").test(body);

/** Is this heading the acceptance-criteria section dpek writes (in either language)? */
export const criteriaHeading = isCriteriaHeading;

/**
 * What the criteria table dpek wrote into a description says: how many criteria, how many passed and how many failed. The
 * TL;DR on top (prTldr.ts) counts from it, so the line on top never says more than the table below it. Undefined without
 * such a table (no story, no criteria, or kept out of the description).
 */
export function criteriaCount(description: string): { proven: number; total: number; failed: number } | undefined {
  const sec = parseSections(description).sections.find((s) => isCriteriaHeading(s.heading) && isOwnTable(s.body));
  const rows = (sec?.body ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("|")).slice(2);
  if (!rows.length) return undefined;
  // the outcome is the third cell: "Passed", "Failed: <why>", "Not run yet" (criteriaTable)
  const outcome = (r: string) => (r.replace(/^\|/, "").split(/(?<!\\)\|/)[2] ?? "").trim();
  const starts = (r: string, w: string[]) => w.some((x) => outcome(r).toLowerCase().startsWith(x.toLowerCase()));
  return { total: rows.length, proven: rows.filter((r) => starts(r, [W.en.pass, W.nl.pass])).length, failed: rows.filter((r) => starts(r, [W.en.fail, W.nl.fail])).length };
}

/** Text above the sections without the count line `withCriteria` puts on top (written anew on every run), and that line. */
export function countLineOf(text: string): { line: string; rest: string } {
  const m = BANNER.exec(text);
  return m ? { line: m[0].trim(), rest: (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trim() } : { line: "", rest: text.trim() };
}

/**
 * The description without the criteria block and the line on top ("N criteria not proven ... stays a draft"). Only the table
 * dpek wrote goes, unless `anyBody` (the user named this PR: `pr update --no-criteria`). The gate of `pr create` is another
 * matter and stays: this is about what the reviewer reads.
 */
export function withoutCriteria(description: string, anyBody = false): { description: string; removed: boolean } {
  const parsed = parseSections(description);
  const sections = parsed.sections.filter((s) => !(isCriteriaHeading(s.heading) && (anyBody || isOwnTable(s.body))));
  const pre = parsed.preamble.replace(BANNER, "").trim();
  if (sections.length === parsed.sections.length && pre === parsed.preamble.trim()) return { description, removed: false };
  return { description: [pre, ...sections.map((s) => `## ${s.heading}\n\n${s.body.trim()}`.trimEnd())].filter(Boolean).join("\n\n") + "\n", removed: true };
}

/**
 * Does the team want the criteria table in the pull request description? Default yes; `pullRequest.criteriaInDescription: false`
 * in team.yaml (the team) or in the user's settings.json (this PC) keeps it out. One PR: the property CRITERIA_PROPERTY.
 */
export function criteriaInDescription(team: { pullRequest?: { criteriaInDescription?: boolean } } | undefined, settings: Record<string, unknown> = {}): boolean {
  const own = (settings.pullRequest as { criteriaInDescription?: unknown } | undefined)?.criteriaInDescription ?? settings["pullRequest.criteriaInDescription"];
  return team?.pullRequest?.criteriaInDescription !== false && own !== false;
}

/**
 * The criteria and their status of the story of a PR; undefined when the story has none (then nothing changes). Cheap on
 * purpose (it runs in every `pr create` with a story): one read of the work item, no git process, no template lookup.
 */
export async function prCriteria(ctx: Ctx, client: AdoClient, story: number, language?: string, team?: Parameters<typeof emptyTextOf>[0]): Promise<{ status: CriteriaStatus; lang: Lang } | undefined> {
  const w = await (await import("../ado.js")).getWorkItemFull(client, story); // all fields (a type without the criteria field would refuse a named list); read once per client
  return criteriaOf(ctx, w, story, language, team);
}

/** When the team requires proof, an unavailable work item is not a story with no criteria. */
export async function requiredPrCriteria(ctx: Ctx, client: AdoClient, story: number, team: TeamConfig): ReturnType<typeof prCriteria> {
  const w = await (await import("../ado.js")).getWorkItemFull(client, story).catch(() => undefined);
  const language = team.language as string | undefined;
  const type = w?.fields?.["System.WorkItemType"];
  if (!w || typeof type !== "string" || !type.trim()) {
    throw new DpekError(String(language).toLowerCase().startsWith("nl")
      ? `Kan de acceptatiecriteria van story ${story} niet controleren. Controleer de toegang tot de story en probeer het opnieuw.`
      : `Could not verify the acceptance criteria of story ${story}. Check access to the story and try again.`);
  }
  return criteriaOf(ctx, w, story, language, team);
}

function criteriaOf(ctx: Ctx, w: WorkItemFull, story: number, language?: string, team?: Parameters<typeof emptyTextOf>[0]): { status: CriteriaStatus; lang: Lang } | undefined {
  if (/^bug$/i.test(String(w.fields?.["System.WorkItemType"] ?? "").trim())) return undefined; // bugs have no acceptance criteria
  // the same rule as the fallback of `criteria status`; a field with only the empty-section text has no criterion to count
  const empty = emptyTextOf(team ?? { language });
  const criteria = parseCriteria(plainCriteria(w.fields, empty), empty);
  if (!criteria.length) return undefined;
  const lang: Lang = String(language ?? "en").toLowerCase().startsWith("nl") ? "nl" : "en";
  return { status: statusOf(stateFile(ctx, story, "criteria"), story, criteria, snapshot(ctx, story)), lang };
}

export function notProvenError(st: CriteriaStatus, story: number, lang: Lang, stage: "write" | "push" | "pr" = "write"): CriteriaNotProven {
  const open = st.criteria.filter((c) => c.result !== "pass").map((c) => `${c.n}. ${c.text.replace(/[.\s]+$/, "")}${c.result === "fail" ? ` (${lang === "nl" ? "gefaald" : "failed"})` : ""}`);
  const n = st.total - st.proven;
  const missing = open.join("\n");
  if (lang === "nl") {
    const action = { write: "Er is niets geschreven.", push: "Er is niets gepusht.", pr: "Er is geen PR aangemaakt." }[stage];
    return new CriteriaNotProven(
      `Bij story ${story} ontbreekt bewijs voor ${n} van de ${st.total} acceptatiecriteria.\n${missing}\n` +
      `Stel de vraag in de chat en wacht op een expliciete keuze. Annuleren of geen antwoord geeft geen toestemming.\n` +
      `${action} Wil je eerst testen (/story-tests ${story}, bij Fabric /story-test-fabric ${story}), een concept maken (--draft) of toch publiceren (--anyway)?`,
      st.proven, st.total);
  }
  const action = { write: "Nothing was written.", push: "Nothing was pushed.", pr: "No pull request was created." }[stage];
  return new CriteriaNotProven(
    `Story ${story} lacks proof for ${n} of ${st.total} acceptance criteria.\n${missing}\n` +
    `End the turn with the question in chat and wait for an explicit choice. Cancellation or silence gives no permission.\n` +
    `${action} Do you want to test first (/story-tests ${story}, for Fabric /story-test-fabric ${story}), create a draft (--draft) or publish anyway (--anyway)?`,
    st.proven, st.total);
}
