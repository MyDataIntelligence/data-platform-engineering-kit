import { snapshot, validity, type Snapshot } from "./freshness.js";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { WorkItemFull } from "../ado.js";
import { BrowseError } from "../browse/core.js";
import { configHome } from "../configHome.js";
import { ACCEPTANCE_FIELD, DESCRIPTION } from "../fieldLayout.js";
import { emptyFor, parseSections } from "../templates.js";
import type { Ctx } from "../context.js";
import { fieldsToSections, htmlToMd } from "../story.js";
import { F, storiesOf, type Stories } from "../stories/core.js";
import { partOf, templateOf } from "../stories/template.js";
import { storyEdit, type Conflict, type Saved } from "../stories/write.js";
import { criterionKey, parseCriteria, renderCriteria, vagueness, type Criterion, type Lang } from "./criteria.js";
import { readState, stateFile, withStateLock, writeState, type CriteriaState, type Result } from "./state.js";

export const isBug = (type: string) => /^bug$/i.test(type.trim());
/** How the refusal of a Bug reads (readCriteria): `criteria status` answers it with what proves a bug instead. */
export const BUG_NO_CRITERIA = /bugs have no acceptance criteria/;

/** What an empty section of this team's work items says: such a line is never a criterion. */
export const emptyTextOf = (team: { language?: unknown; pullRequest?: { emptySection?: string }; workItems?: { emptySection?: string } } | undefined): string => emptyFor(team ?? {}, team?.workItems?.emptySection);

export const langOf = (s: Pick<Stories, "teamCfg">): Lang => (String((s.teamCfg as { language?: string }).language ?? "en").toLowerCase().startsWith("nl") ? "nl" : "en");

export interface ItemCriteria {
  id: number;
  rev: number;
  type: string;
  title: string;
  /** the template heading the criteria live under ("Acceptance criteria"), or the field when the template has no heading for them */
  heading: string;
  field: string;
  markdown: string;
  criteria: Criterion[];
}

/**
 * The criteria as the pull request check reads them, without a template: the standard Acceptance Criteria field, else the
 * criteria section of the description. One rule for `criteria status` (as its fallback) and the gate of `pr create`/`change push --pr`.
 * A field that holds only the empty-section text (`empty`, a lone dash) has no criteria: the description's section is read.
 */
export function plainCriteria(fields: Record<string, unknown> | undefined, empty?: string): string {
  const ac = htmlToMd(String(fields?.[ACCEPTANCE_FIELD] ?? ""));
  if (parseCriteria(ac, empty).length) return ac;
  const fromDesc = parseSections(htmlToMd(String(fields?.[DESCRIPTION] ?? ""))).sections.find((x) => partOf(x.heading) === "criteria")?.body ?? "";
  return parseCriteria(fromDesc, empty).length ? fromDesc : ac;
}

type WorkItem = { id: number; rev: number; fields: Record<string, any> };

/** The criteria of a work item: the template section whose heading is the criteria, else the type's criteria field. */
export async function readCriteria(s: Stories, id: number): Promise<ItemCriteria> {
  return itemCriteria(s, id, await s.c.get<WorkItem>(`wit/workitems/${id}`));
}

/** One organisation-level read supplies both the owning project and the actual criteria. */
export async function criteriaById(ctx: Ctx, s: Stories, id: number) {
  const { data: w } = await s.b.client.request<WorkItem>("GET", `wit/workitems/${id}`, { orgLevel: true });
  const project = String(w.fields[F.project] ?? "");
  if (!project && !s.project) throw new BrowseError("needsSetting", `work item ${id} has no project that can be read; pass --project <project>`);
  if (project && project.toLowerCase() !== s.project.toLowerCase()) s = storiesOf(ctx, { org: s.b.org, project, refresh: s.b.refresh });
  return { stories: s, criteria: await itemCriteria(s, id, w) };
}

async function itemCriteria(s: Stories, id: number, w: WorkItemFull): Promise<ItemCriteria> {
  if (!w.fields) throw new BrowseError("failed", `work item ${id} did not return its fields`);
  const type = String(w.fields[F.type] ?? "");
  // a bug has no acceptance criteria: it is proven by its Repro Steps (Reproduce, Fix End to End)
  if (isBug(type)) throw new BrowseError("badInput", `${id} is a ${type}: bugs have no acceptance criteria; use Reproduce or Fix End to End`);
  const tpl = await templateOf(s, type);
  const secs = fieldsToSections(s.teamCfg, w.fields, tpl.headings, tpl.layout);
  const sec = secs.find((x) => partOf(x.heading) === "criteria");
  const empty = emptyTextOf(s.teamCfg);
  let markdown = sec ? sec.body : tpl.layout.acceptance !== tpl.layout.primary ? htmlToMd(String(w.fields[tpl.layout.acceptance] ?? "")) : "";
  let field = tpl.layout.acceptance;
  // without a team template the layout keeps everything in the description; criteria already in the standard criteria field
  // still count (the same list the pull request check reads), and are written back there
  // (the same list the pull request check reads: plainCriteria), so `criteria status` never shows none where the gate counts some
  const standard = htmlToMd(String(w.fields[ACCEPTANCE_FIELD] ?? ""));
  if (!parseCriteria(markdown, empty).length && parseCriteria(standard, empty).length) [markdown, field] = [standard, ACCEPTANCE_FIELD];
  else if (!parseCriteria(markdown, empty).length && parseCriteria(plainCriteria(w.fields, empty), empty).length) markdown = plainCriteria(w.fields, empty);
  return { id, rev: Number(w.rev), type, title: String(w.fields[F.title] ?? ""), // without a section the criteria go to the type's criteria field, which the heading "Acceptance criteria" maps to
    heading: sec?.heading ?? "Acceptance criteria", field, markdown, criteria: parseCriteria(markdown, empty) };
}

/** Writes the criteria (with their how-tested and proof lines) into the criteria field, with the revision test. */
export async function writeCriteria(s: Stories, id: number, rev: number, list: Pick<Criterion, "text" | "how" | "proof">[]): Promise<Saved | Conflict> {
  const cur = await readCriteria(s, id);
  return saveCriteria(s, id, rev, cur.heading, list);
}

const saveCriteria = (s: Stories, id: number, rev: number, heading: string, list: Pick<Criterion, "text" | "how" | "proof">[]) =>
  storyEdit(s, { id, rev, sections: `## ${heading}\n\n${renderCriteria(list, langOf(s))}\n` });

// ---- the proposal of /story-criteria ---------------------------------------------------------------------------------

const safe = (x: string) => x.replace(/[^A-Za-z0-9._-]+/g, "-");
export const criteriaProposalFile = (s: Stories, id: number) => join(configHome(s.b.env), "stories", "proposals", `${safe(s.b.org)}-${safe(s.project)}-${id}-criteria.md`);

function readProposal(s: Stories, id: number): { file: string; proposed: Criterion[] } {
  const file = criteriaProposalFile(s, id);
  if (!existsSync(file)) throw new BrowseError("notFound", `no criteria proposal yet for ${id}: run /story-criteria ${id} in opencode first`);
  return { file, proposed: parseCriteria(readFileSync(file, "utf8")) };
}

export interface ProposalRow {
  n: number;
  current?: string;
  proposed: string;
  how?: string;
  proof?: string;
  /** why the proposed criterion is not testable yet (then it is not ticked by default) */
  vague?: string;
  isNew: boolean;
  changed: boolean;
}

export function proposalFileFor(s: Stories, id: number): string {
  const f = criteriaProposalFile(s, id);
  mkdirSync(dirname(f), { recursive: true });
  return f;
}

/** The proposal next to the current criteria: a proposed criterion replaces the current one with the same number. */
export async function criteriaProposal(s: Stories, id: number): Promise<{ id: number; rev: number; proposalFile: string; rows: ProposalRow[] }> {
  const { file, proposed } = readProposal(s, id);
  const cur = await readCriteria(s, id);
  const lang = langOf(s);
  const rows: ProposalRow[] = proposed.map((p, i) => {
    const old = cur.criteria[i];
    return {
      n: i + 1,
      ...(old ? { current: old.text } : {}),
      proposed: p.text,
      ...(p.how ? { how: p.how } : {}),
      ...(p.proof ? { proof: p.proof } : {}),
      ...(vagueness(p, lang) ? { vague: vagueness(p, lang) } : {}),
      isNew: !old,
      changed: !old || old.text !== p.text || old.how !== p.how || old.proof !== p.proof,
    };
  });
  return { id, rev: cur.rev, proposalFile: file, rows };
}

/** Writes the ticked rows of the proposal; the current criteria that were not ticked stay as they are. */
export async function criteriaApply(s: Stories, o: { id: number; rev: number; take: number[] }): Promise<(Saved & { criteria: number }) | Conflict> {
  if (!o.take.length) throw new BrowseError("badInput", "--take names the proposed criteria to apply (1,2,3)");
  const { proposed } = readProposal(s, o.id);
  const invalid = o.take.find((i) => !Number.isSafeInteger(i) || i < 1 || i > proposed.length);
  if (invalid !== undefined) throw new BrowseError("badInput", `criterion ${invalid} is not in the proposal (${proposed.length} rows); check dpek criteria proposal --id ${o.id} and pass only its row numbers to --take`);
  const cur = await readCriteria(s, o.id);
  const out: Pick<Criterion, "text" | "how" | "proof">[] = [];
  const n = Math.max(proposed.length, cur.criteria.length);
  for (let i = 0; i < n; i++) {
    if (o.take.includes(i + 1) && proposed[i]) out.push(proposed[i]);
    else if (cur.criteria[i]) out.push(cur.criteria[i]);
  }
  const r = await saveCriteria(s, o.id, o.rev, cur.heading, out);
  return r.status === "saved" ? { ...r, criteria: out.length } : r;
}

// ---- test status -----------------------------------------------------------------------------------------------------

/** Why a recorded pass no longer counts: the code moved on (a commit, or changes not committed), the test changed, or the record names no commit. */
export type Recheck = "commit" | "dirty" | "definition" | "unversioned";

export const RECHECK_REASON: Record<Recheck, string> = {
  commit: "Run again: new commit since the recorded result",
  dirty: "Run again: the worktrees have uncommitted changes or one is missing",
  definition: "Run again: how tested or the proof changed since the recorded result",
  unversioned: "Run again: the recorded result is not tied to a commit",
};

export interface CriterionStatus extends Criterion {
  validity?: ReturnType<typeof validity>;
  /** Set when a recorded pass does not count for the current code; `result` is then "notrun". */
  recheck?: Recheck;
  result: Result;
  evidence?: string;
  reason?: string;
  at?: string;
}

export interface CriteriaStatus {
  id: number;
  total: number;
  proven: number;
  criteria: CriterionStatus[];
  stateFile: string;
}

export function statusOf(file: string, id: number, criteria: Criterion[], now?: Snapshot): CriteriaStatus {
  const st = readState<CriteriaState>(file, { schema: 1, id, records: {} });
  const list: CriterionStatus[] = criteria.map((c) => {
    const r = st.records[criterionKey(c.text)];
    const changed = r?.definition !== undefined && r.definition !== JSON.stringify([c.how,c.proof]);
    const freshness = changed ? "stale" : validity(r?.snapshot,now);
    const passed = r?.result === "pass";
    // a pass counts for one version of the code and of the test: the commits and the definition it was recorded with
    const recheck: Recheck | undefined = !passed ? undefined
      : changed ? "definition"
      : !r.snapshot || !Object.keys(r.snapshot).length || !r.definition || !r.evidence?.trim() ? "unversioned"
      : freshness === "unknown" ? "dirty"
      : freshness === "stale" ? "commit"
      : undefined;
    // the reason of the old pass ("1.204 of 1.204 orders") would read as the reason it was not run: the recheck replaces it
    const reason = recheck ? RECHECK_REASON[recheck] : r?.reason;
    return {
      ...c,
      ...(passed ? { validity: freshness } : {}),
      result: recheck ? "notrun" as const : r?.result ?? "notrun",
      ...(recheck ? { recheck } : {}),
      ...(r?.evidence ? { evidence: r.evidence } : {}),
      ...(reason ? { reason } : {}),
      ...(r?.at ? { at: r.at } : {}),
    };
  });
  return { id, total: list.length, proven: list.filter((x) => x.result === "pass").length, criteria: list, stateFile: file };
}

export async function criteriaStatus(ctx: Ctx, s: Stories, id: number, item?: WorkItemFull): Promise<CriteriaStatus> {
  const cur = item ? await itemCriteria(s, id, item) : await readCriteria(s, id);
  return statusOf(stateFile(ctx, id, "criteria"), id, cur.criteria, snapshot(ctx,id));
}

const NO_SNAPSHOT = {
  nl: "commit eerst: een geslaagd criterium telt voor de commit waarop het is getest. Commit de wijzigingen in elke repository van de story (geen niet-gecommitte bestanden, elke worktree van de set aanwezig) en leg het resultaat daarna vast",
  en: "commit first: a passed criterion counts for the commit it was tested on. Commit the changes in every repository of the story (no uncommitted files, every worktree of the set present), then record the result",
} as const;

export interface CriterionResult {
  criterion: number;
  result: Result;
  evidence?: string;
  reason?: string;
}

/** Like replies files, results files are YAML lists (JSON arrays are valid YAML too). */
export function parseCriteriaResults(text: string): CriterionResult[] {
  let list: unknown;
  try {
    list = parseYaml(text);
  } catch (e) {
    throw new BrowseError("badInput", `invalid results file: ${(e as Error).message}`);
  }
  if (!Array.isArray(list) || !list.length) throw new BrowseError("badInput", "results file must be a non-empty list of {criterion, result, evidence?, reason?}");
  return list.map((row: unknown, i) => {
    const at = `results[${i + 1}]`;
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new BrowseError("badInput", `${at}: expected an object`);
    const r = row as Record<string, unknown>;
    const stray = Object.keys(r).find((key) => !["criterion", "result", "evidence", "reason"].includes(key));
    if (stray) throw new BrowseError("badInput", `${at}: unknown key '${stray}'`);
    if (typeof r.criterion !== "number" || !Number.isSafeInteger(r.criterion) || r.criterion <= 0) throw new BrowseError("badInput", `${at}: criterion must be a positive integer`);
    for (const key of ["evidence", "reason"]) {
      if (r[key] !== undefined && typeof r[key] !== "string") throw new BrowseError("badInput", `${at}: ${key} must be text`);
    }
    return { criterion: r.criterion, result: r.result as Result, evidence: r.evidence as string | undefined, reason: r.reason as string | undefined };
  });
}

function validateResult(o: CriterionResult): void {
  if (!["pass", "fail", "notrun"].includes(o.result)) throw new BrowseError("badInput", "--result is pass, fail or notrun");
  if (o.result === "pass" && !o.evidence?.trim()) throw new BrowseError("badInput", "a passed criterion needs --evidence (a run link, a query and its outcome, a test name)");
  if (o.result === "fail" && !o.reason?.trim()) throw new BrowseError("badInput", "a failed criterion needs --reason");
}

export async function criteriaRecord(ctx: Ctx, s: Stories, o: { id: number } & CriterionResult): Promise<CriteriaStatus> {
  validateResult(o);
  return storeResults(ctx, s, await readCriteria(s, o.id), [o]);
}

/** One full item read, including its project: the same item determines the template and every recorded criterion. */
export async function criteriaRecordBatch(ctx: Ctx, s: Stories, id: number, results: CriterionResult[]): Promise<CriteriaStatus> {
  if (!results.length) throw new BrowseError("badInput", "results file must contain at least one result");
  const seen = new Set<number>();
  for (const r of results) {
    try {
      if (!Number.isSafeInteger(r.criterion) || r.criterion <= 0) throw new BrowseError("badInput", "criterion must be a positive integer");
      if (seen.has(r.criterion)) throw new BrowseError("badInput", "duplicate criterion");
      validateResult(r);
      seen.add(r.criterion);
    } catch (e) {
      throw new BrowseError("badInput", `criterion ${r.criterion}: ${(e as Error).message}`);
    }
  }
  const { stories, criteria: cur } = await criteriaById(ctx, s, id);
  // Results are keyed by normalised criterion text. A repeated criterion text cannot have two independent proofs.
  const keys = cur.criteria.map((c) => criterionKey(c.text));
  for (const r of results) {
    const key = keys[r.criterion - 1];
    if (key !== undefined && keys.indexOf(key) !== keys.lastIndexOf(key)) throw new BrowseError("badInput", `criterion ${r.criterion} has duplicate text; make the acceptance criteria distinct before recording results`);
  }
  return storeResults(ctx, stories, cur, results);
}

function storeResults(ctx: Ctx, s: Stories, cur: ItemCriteria, results: CriterionResult[]): CriteriaStatus {
  const id = cur.id;
  const rows = results.map((o) => {
    const c = cur.criteria[o.criterion - 1];
    if (!c) throw new BrowseError("badInput", `story ${id} has ${cur.criteria.length} criteria; there is no criterion ${o.criterion}`);
    return { o, c };
  });
  const file = stateFile(ctx, id, "criteria");
  const current = snapshot(ctx,id);
  // a pass counts for the commits it was tested on: without them (uncommitted changes, a missing worktree) it would be
  // stored and never count, without a word
  if (results.some((o) => o.result === "pass") && !current) throw new BrowseError("badInput", NO_SNAPSHOT[langOf(s)]);
  withStateLock(file, () => {
    const st = readState<CriteriaState>(file, { schema: 1, id, records: {} });
    const at = new Date((ctx.now ?? Date.now)()).toISOString();
    for (const { o, c } of rows) {
      st.records[criterionKey(c.text)] = { snapshot: current, definition: JSON.stringify([c.how,c.proof]), n: c.n, text: c.text, result: o.result, ...(o.evidence ? { evidence: o.evidence.trim() } : {}), ...(o.reason ? { reason: o.reason.trim() } : {}), at };
    }
    writeState(file, st);
  });
  return statusOf(file, id, cur.criteria, current);
}
