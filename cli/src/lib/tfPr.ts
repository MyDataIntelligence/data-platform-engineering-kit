// `dpek tf plan --pr <id>`: the plan the pull request's build already made, read from its step logs through the Azure
// DevOps code dpek has (no login of its own, no terraform). Every log goes through redact() first; what comes out is the
// safe summary of lib/tfPlan.ts, never a line of the log. `dpek tf explain` reads the last summary kept here.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { dpekDir } from "./dpekDir.js";
import { repoClient, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { latestPerDefinition, repositoryBuilds, runCommit, selectBuilds, sha7, type Build } from "./pipeline.js";
import { explainRow, formatSection, readPlanLog, safeRows, terraformLine, totalsOf, type NoPlan, type ParsedPlan, type PlanTotals, type SafeRow } from "./tfPlan.js";

interface Rec {
  id: string;
  parentId?: string | null;
  type: string;
  name: string;
  state?: string;
  result?: string | null;
  order?: number;
  log?: { id: number } | null;
}

/** A step whose name says it may print a plan; when no step says so, every step with a log is read (at most MAX_LOGS). */
const PLAN_STEP = /terraform|tofu|terragrunt|\bplan\b|tf[\s_-]?plan/i;
/** A Terraform step that prints no plan by its name (install, init, validate, fmt, lint): never read, never counted. */
const NOT_PLAN = /\b(install(er)?|init|validate|fmt|format|lint|tflint|checkov|tfsec|trivy|docs?|output)\b/i;
const MAX_LOGS = 12;
const MAX_BUILDS = 6;

export interface PlanSection {
  env: string;
  /** the pipeline (definition) the plan comes from, when the PR has more than one with a plan */
  pipeline?: string;
  step: string;
  ok: boolean;
  /** why there is no summary (ok false) */
  reason?: string;
  rows: SafeRow[];
  terraform?: PlanTotals;
  counted: PlanTotals;
  drift: number;
  /** the summary lines (ok true) */
  lines: string[];
}

export interface PlanPrResult {
  pr: number;
  run?: number;
  buildNumber?: string;
  pipeline?: string;
  /** "ja", "nee" (VEROUDERD) or "onbekend" */
  sameCommit: "ja" | "nee" | "onbekend";
  buildCommit?: string;
  prHead?: string;
  sections: PlanSection[];
  /** every build a plan was read from: pipeline, run */
  runs?: { pipeline?: string; run: number; buildNumber?: string }[];
  /** what was not read, one line each: a failed or skipped plan step, a step past the cap, a build still running */
  unread?: string[];
  /** no summary at all: why */
  none?: string;
}

/** The stage a record runs in (its Stage ancestor), and its job. */
function placeOf(r: Rec, byId: Map<string, Rec>): { stage: string; job: string } {
  let stage = "";
  let job = "";
  let p = r.parentId ? byId.get(r.parentId) : undefined;
  while (p) {
    if (p.type === "Stage" && !stage) stage = p.name;
    if (p.type === "Job" && !job) job = p.name;
    p = p.parentId ? byId.get(p.parentId) : undefined;
  }
  return { stage, job };
}

const isDefault = (name: string) => !name || /^__default$/i.test(name);

/**
 * The plan steps of one build: each finished step whose (redacted) log holds a plan, labelled by its stage, and by its job when
 * stages repeat or there is no stage of its own. A plan step that failed, was skipped or is not done is named in `unread`,
 * as is every step past the cap: nothing is left out silently.
 */
async function planSteps(client: import("./ado.js").AdoClient, build: Build): Promise<{ steps: { env: string; step: string; parsed: ParsedPlan | NoPlan }[]; unread: string[] }> {
  const t = await client.get<{ records?: Rec[] }>(`build/builds/${build.id}/timeline`);
  const recs = t.records ?? [];
  const byId = new Map(recs.map((r) => [r.id, r]));
  // in the order of the run: stage, then job, then step
  const rank = (r: Rec): number[] => {
    const out: number[] = [];
    for (let p: Rec | undefined = r; p; p = p.parentId ? byId.get(p.parentId) : undefined) out.unshift(p.order ?? 0);
    return out;
  };
  const before = (a: Rec, b: Rec) => {
    const x = rank(a);
    const y = rank(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
    return 0;
  };
  const where = (r: Rec) => {
    const { stage, job } = placeOf(r, byId);
    return [isDefault(stage) ? "" : stage, isDefault(job) ? "" : job].filter(Boolean).join(" / ") || "(geen stage)";
  };
  const unread: string[] = [];
  const all = recs.filter((r) => r.type === "Task").sort(before);
  const isPlanName = (r: Rec) => PLAN_STEP.test(r.name) && (!NOT_PLAN.test(r.name) || /plan/i.test(r.name));
  const named = all.filter(isPlanName);
  // a plan step that did not finish well: said, never dropped
  for (const r of named) {
    if (r.result === "skipped") unread.push(`${where(r)}: stap ${r.name} (overgeslagen)`);
    else if (r.state !== "completed") unread.push(`${where(r)}: stap ${r.name} (nog niet klaar)`);
    else if (!r.log?.id) unread.push(`${where(r)}: stap ${r.name} (geen log)`);
  }
  const readable = (named.length ? named : all).filter((r) => r.state === "completed" && r.log?.id && r.result !== "skipped");
  // the steps that say plan first, so the cap never pushes a plan out for an apply or a show
  const pick = [...readable.filter((r) => /plan/i.test(r.name)), ...readable.filter((r) => !/plan/i.test(r.name))];
  for (const r of pick.slice(MAX_LOGS)) unread.push(`${where(r)}: stap ${r.name} (meer dan ${MAX_LOGS} stappen; deze niet gelezen)`);
  const chosen = new Set(pick.slice(0, MAX_LOGS));
  const raw: { r: Rec; stage: string; job: string; parsed: ParsedPlan | NoPlan }[] = [];
  for (const r of readable.filter((x) => chosen.has(x))) {
    // redact first: nothing of the log is used before its secrets are out (readPlanLog)
    const parsed = readPlanLog(await client.getText(`build/builds/${build.id}/logs/${r.log!.id}`));
    if (!parsed) {
      if (named.length && /plan/i.test(r.name) && (r.result === "failed" || r.result === "canceled")) unread.push(`${where(r)}: stap ${r.name} (mislukt, zonder plan in het log)`);
      continue;
    }
    const { stage, job } = placeOf(r, byId);
    raw.push({ r, stage: isDefault(stage) ? "" : stage, job: isDefault(job) ? "" : job, parsed });
  }
  // the label: the stage; the job too when a stage holds more than one plan or there is no stage; the step when even that repeats
  const count = (k: (x: (typeof raw)[number]) => string) => {
    const m = new Map<string, number>();
    for (const x of raw) m.set(k(x), (m.get(k(x)) ?? 0) + 1);
    return m;
  };
  const byStage = count((x) => x.stage);
  const label = (x: (typeof raw)[number]) => (x.stage && (byStage.get(x.stage) ?? 0) === 1 ? x.stage : [x.stage, x.job].filter(Boolean).join(" / ") || "(geen stage)");
  const byLabel = count(label);
  const steps = raw.map((x) => ({ env: (byLabel.get(label(x)) ?? 0) > 1 ? `${label(x)} / ${x.r.name}` : label(x), step: x.r.name, parsed: x.parsed }));
  const seen = new Map<string, number>();
  for (const s of steps) {
    const n = (seen.get(s.env) ?? 0) + 1;
    seen.set(s.env, n);
    if (n > 1) s.env = `${s.env} (${n})`;
  }
  return { steps, unread };
}

const lastFile = (root: string) => dpekDir(root, "tf", "last-plan.json");

/**
 * The plan of the pull request's builds: every pipeline of the PR with a plan step (one per definition, the latest), each checked
 * against the PR's head commit, summarised per environment. A pipeline still running or a plan step not read is named.
 */
export async function readPrPlan(ctx: Ctx, o: { pr: string }): Promise<PlanPrResult> {
  const { client, root } = repoClient(ctx);
  const sel = await selectBuilds(client, root, { pr: o.pr });
  const pr = sel.prId ?? Number(o.pr);
  const scoped = await repositoryBuilds(client, sel);
  const latest = latestPerDefinition(scoped.builds);
  if (scoped.uncertain || (sel.builds.length && !latest.length))
    return { pr, sameCommit: "onbekend", sections: [], none: `Geen build bevestigd voor de repository van PR !${pr}. Controleer de build voordat je het plan beoordeelt.` };
  const builds = latest.slice(0, MAX_BUILDS);
  if (!builds.length) return { pr, sameCommit: "onbekend", sections: [], none: `PR !${pr} heeft nog geen build. Zonder build met een plan-stap is er niets te lezen.` };
  const unread: string[] = latest.slice(MAX_BUILDS).map((b) => `pipeline ${b.definition?.name ?? "?"} (run ${b.id}): meer dan ${MAX_BUILDS} pipelines; niet gelezen`);
  const head = sel.prHead;
  const read: { b: Build; steps: Awaited<ReturnType<typeof planSteps>>["steps"]; commit?: string; same: "ja" | "nee" | "onbekend" }[] = [];
  for (const b of builds) {
    const merge = sel.pr?.lastMergeCommit?.commitId;
    if (merge && b.sourceBranch === `refs/pull/${pr}/merge` && b.sourceVersion?.toLowerCase() !== merge.toLowerCase())
      return { pr, sameCommit: "onbekend", sections: [], none: `Run ${b.id} bevestigt de huidige merge van PR !${pr} niet. Wacht op de nieuwe build en vraag het dan opnieuw.` };
    const { steps, unread: u } = await planSteps(client, b);
    const name = b.definition?.name ?? `run ${b.id}`;
    unread.push(...u.map((x) => (builds.length > 1 ? `${name}: ${x}` : x)));
    if (!steps.length) {
      if (b.status !== "completed") unread.push(`pipeline ${name} (run ${b.id}) loopt nog; een plan daarin is nog niet gelezen`);
      continue;
    }
    const commit = await runCommit(client, b).catch(() => undefined);
    const same = commit && head ? (commit.toLowerCase() === head.toLowerCase() ? "ja" : "nee") : "onbekend";
    read.push({ b, steps, commit, same });
  }
  if (!read.length) {
    const running = builds.some((b) => b.status !== "completed");
    return {
      pr,
      sameCommit: "onbekend",
      sections: [],
      none: running
        ? `De PR-build (run ${builds[0].id}) loopt nog en heeft nog geen afgeronde plan-stap. Kijk later opnieuw: dpek tf plan --pr ${pr}`
        : `Geen plan-stap gevonden in de PR-build (run ${builds[0].id}). Vraag je team om een plan-stap in de PR-build; zonder die stap werkt dpek tf plan --pr niet.${unread.length ? `\nNiet gelezen:\n${unread.map((x) => `- ${x}`).join("\n")}` : ""}`,
    };
  }
  const first = read[0];
  // a plan of another commit is not the plan of this PR: no summary at all, also not of the other pipelines (the PR moved on)
  const stale = read.find((x) => x.same === "nee");
  if (stale) return { pr, run: stale.b.id, buildNumber: stale.b.buildNumber, pipeline: stale.b.definition?.name, sameCommit: "nee", buildCommit: stale.commit, prHead: head, sections: [] };
  const several = read.length > 1;
  const sections: PlanSection[] = read.flatMap(({ b, steps }) =>
    steps.map((s) => {
      const pipeline = several ? b.definition?.name : undefined;
      return s.parsed.ok
        ? { env: s.env, ...(pipeline ? { pipeline } : {}), step: s.step, ok: true, rows: safeRows(s.parsed), terraform: s.parsed.terraform, counted: totalsOf(s.parsed.changes), drift: s.parsed.drift, lines: formatSection(s.parsed) }
        : { env: s.env, ...(pipeline ? { pipeline } : {}), step: s.step, ok: false, reason: s.parsed.reason, rows: [], counted: { add: 0, change: 0, destroy: 0 }, drift: 0, lines: [] };
    }),
  );
  const result: PlanPrResult = {
    pr,
    run: first.b.id,
    buildNumber: first.b.buildNumber,
    pipeline: first.b.definition?.name,
    sameCommit: read.every((x) => x.same === "ja") ? "ja" : "onbekend",
    buildCommit: first.commit,
    prHead: head,
    sections,
    ...(several ? { runs: read.map((x) => ({ pipeline: x.b.definition?.name, run: x.b.id, buildNumber: x.b.buildNumber })) } : {}),
    ...(unread.length ? { unread } : {}),
  };
  keepLast(root, result);
  return result;
}

function keepLast(root: string, r: PlanPrResult): void {
  try {
    const f = lastFile(root);
    mkdirSync(dirname(f), { recursive: true });
    // only the safe summary: rows of addresses, actions, reasons, attribute names and allow-listed values
    writeFileSync(f, JSON.stringify({ ...r, sections: r.sections.map(({ lines: _lines, ...s }) => s), at: new Date().toISOString() }), { mode: 0o600 });
  } catch {
    /* tf explain then says there is no summary yet */
  }
}

/** The answer of `dpek tf plan --pr`, in Dutch: as section 6A of the design. */
export function formatPrPlan(r: PlanPrResult): string {
  if (r.none) return r.none;
  if (r.sameCommit === "nee")
    return [
      `Plan uit de PR-build is VEROUDERD: build is van commit ${sha7(r.buildCommit ?? "?")},`,
      `de PR staat op ${sha7(r.prHead ?? "?")}. Wacht op de nieuwe build en vraag het dan opnieuw: dpek tf plan --pr ${r.pr}`,
    ].join("\n");
  const l: string[] = [];
  const several = r.sections.length > 1;
  if (r.runs && r.runs.length > 1) l.push(`Plan uit de PR-builds (${r.runs.map((x) => `${x.pipeline ?? "?"} run ${x.buildNumber ?? x.run}`).join(", ")}; ${r.sections.length} plannen)`);
  else l.push(`Plan uit de PR-build (run ${r.buildNumber ?? r.run}${several ? `, ${r.sections.length} plannen` : `, stage ${r.sections[0].env}`})`);
  l.push("Gepland door: de pipeline (zijn service connection), niet door jou");
  l.push(`Build is van dezelfde commit als de PR: ${r.sameCommit === "ja" ? "ja" : "niet vast te stellen (lees het plan met die twijfel)"}`);
  for (const s of r.sections) {
    l.push("");
    if (several) l.push(`== ${s.pipeline ? `${s.pipeline}: ` : ""}${s.env} (stap ${s.step}) ==`);
    if (!s.ok) l.push(`Geen samenvatting: ${s.reason}. Lees dit plan in de pipeline zelf.`);
    else l.push(...s.lines);
  }
  // what was not read comes before the closing lines: the reader must not take this for the whole plan
  if (r.unread?.length) l.push("", "Niet gelezen (dit plan is dus mogelijk niet compleet):", ...r.unread.map((x) => `- ${x}`));
  l.push("", "Na merge plant de pipeline opnieuw; het kan dan anders zijn.");
  l.push("Waarden alleen voor naam, locatie, sku, rol, scope, object-id en type; geheimen nooit. Toepassen gebeurt alleen in de pipeline, na goedkeuring.");
  l.push(`Eén regel uitgelegd: dpek tf explain <adres>`);
  return l.join("\n");
}

export async function tfPlanPr(ctx: Ctx, o: { pr: string; json?: boolean }): Promise<string> {
  const r = await readPrPlan(ctx, o);
  if (o.json) return JSON.stringify({ ...r, sections: r.sections.map(({ lines: _lines, ...s }) => ({ ...s, terraformLine: s.terraform ? terraformLine(s.terraform) : undefined })) });
  return formatPrPlan(r);
}

/** `dpek tf explain <address>`: one line of the last safe summary; without an address the lines under LET OP. */
export function tfExplain(ctx: Ctx, address: string | undefined): string {
  const { root } = repoClient(ctx);
  const f = lastFile(root);
  if (!existsSync(f)) throw new DpekError("nog geen plan gelezen in deze repo: eerst dpek tf plan --pr <id>");
  const last = JSON.parse(readFileSync(f, "utf8")) as PlanPrResult & { at?: string };
  const rows = last.sections.flatMap((s) => s.rows.map((r) => ({ env: s.pipeline ? `${s.pipeline}: ${s.env}` : s.env, r })));
  const head = `Uit het plan van PR !${last.pr} (run ${last.buildNumber ?? last.run}${last.at ? `, gelezen ${last.at.slice(0, 16).replace("T", " ")}` : ""})`;
  if (!address) {
    const att = rows.filter((x) => x.r.attention);
    return [head, att.length ? "Onder LET OP (dpek tf explain <adres> legt er één uit):" : "Niets onder LET OP.", ...att.map((x) => `${x.r.symbol} ${x.r.address}${last.sections.length > 1 ? `  [${x.env}]` : ""}`)].join("\n");
  }
  const want = address.trim();
  let hits = rows.filter((x) => x.r.address === want);
  if (!hits.length) hits = rows.filter((x) => x.r.address.endsWith(want) || x.r.address.includes(want));
  if (!hits.length) throw new DpekError(`'${want}' staat niet in het laatst gelezen plan (PR !${last.pr}); de adressen: dpek tf explain`);
  if (new Set(hits.map((x) => x.r.address)).size > 1) throw new DpekError(`'${want}' past op meer adressen: ${[...new Set(hits.map((x) => x.r.address))].slice(0, 6).join(", ")}; geef het hele adres`);
  return [head, ...hits.map((x) => `${last.sections.length > 1 ? `[${x.env}] ` : ""}${explainRow(x.r)}`)].join("\n\n");
}
