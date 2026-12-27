import { isDeepStrictEqual } from "node:util";
import { parse as parseYaml } from "yaml";
import { trace } from "./trace.js";
import { AdoHttpError, type AdoClient } from "./ado.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { redact } from "./fabric-redact.js";
import { cut, day, emit, encode, guardStage, table, top, type Flags } from "./devops.js";
import { findGroup } from "./library.js";
import { ADO_PARALLEL, pool } from "./pool.js";
import { errorLines, GENERIC_ERROR, stepLog } from "./pipeline.js";

interface Build {
  id: number;
  buildNumber?: string;
  status?: string;
  result?: string;
  sourceBranch?: string;
  sourceVersion?: string;
  reason?: string;
  queueTime?: string;
  startTime?: string;
  finishTime?: string;
  parameters?: string;
  templateParameters?: Record<string, unknown>;
  definition?: { id: number; name: string };
  requestedFor?: { displayName?: string };
}

const getBuild = (c: AdoClient, id: number) => c.get<Build>(`build/builds/${id}`);

export function seconds(start?: string, finish?: string): number | undefined {
  if (!start) return undefined;
  const a = Date.parse(start);
  const b = finish ? Date.parse(finish) : NaN;
  return Number.isNaN(a) || Number.isNaN(b) ? undefined : Math.max(0, Math.round((b - a) / 1000));
}

export function dur(s: number | undefined): string {
  if (s === undefined) return "";
  return s >= 3600 ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m` : s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

// ---- timeline ---------------------------------------------------------------------------------------------------

interface Rec {
  id: string;
  parentId?: string | null;
  type: string;
  name: string;
  state?: string;
  result?: string | null;
  startTime?: string;
  finishTime?: string;
  order?: number;
  attempt?: number;
  issues?: { type?: string; message?: string }[];
  previousAttempts?: { attempt?: number; timelineId?: string }[];
  log?: { id: number } | null;
}

export async function timeline(c: AdoClient, ctx: Ctx, v: Flags, run: number): Promise<void> {
  const b = await getBuild(c, run);
  const t = await c.get<{ records?: Rec[] }>(`build/builds/${run}/timeline`);
  const recs = t.records ?? [];
  const kids = new Map<string, Rec[]>();
  for (const r of recs) kids.set(r.parentId ?? "", [...(kids.get(r.parentId ?? "") ?? []), r]);
  for (const list of kids.values()) list.sort((a, b2) => (a.order ?? 0) - (b2.order ?? 0));
  const shown = (r: Rec) => (r.type === "Task" ? !!v.tasks || /failed|canceled|abandoned/i.test(r.result ?? "") || (r.issues ?? []).length > 0 : ["Stage", "Phase", "Job"].includes(r.type));
  const lines: string[] = [];
  const data: any[] = [];
  // failed tasks whose only error is "exited with code 1": the cause is in their log (read for at most two tasks, only with --failed)
  const vague: { at: number; depth: number; log: number }[] = [];
  const walk = (parent: string, depth: number) => {
    for (const r of kids.get(parent) ?? []) {
      if (r.type === "Checkpoint" || r.type.startsWith("Checkpoint.")) continue;
      const bad = /failed|canceled|abandoned/i.test(r.result ?? "");
      const next = r.type === "Phase" ? depth : depth + 1;
      if (shown(r) && !(v.failed && !bad && r.type === "Task") && r.type !== "Phase") {
        const d = dur(seconds(r.startTime, r.finishTime));
        const mark = r.result ? String(r.result) : String(r.state ?? "");
        const retry = (r.attempt ?? 1) > 1 || (r.previousAttempts ?? []).length ? ` (attempt ${r.attempt ?? 1}, ${(r.previousAttempts ?? []).length} earlier)` : "";
        lines.push(`${"  ".repeat(depth)}${r.type.toLowerCase()} ${r.name} ${mark}${d ? ` ${d}` : ""}${retry}`);
        const issues = (r.issues ?? []).filter((i) => i.type === "error" || v.warnings);
        for (const i of issues.slice(0, 5)) lines.push(`${"  ".repeat(depth + 1)}${i.type}: ${cut(i.message, 200)}`);
        const errs = (r.issues ?? []).filter((i) => i.type === "error");
        if (v.failed && bad && r.type === "Task" && r.log?.id && errs.every((i) => GENERIC_ERROR.test(i.message ?? ""))) vague.push({ at: lines.length, depth: depth + 1, log: r.log.id });
        data.push({ type: r.type, name: r.name, result: r.result ?? r.state, seconds: seconds(r.startTime, r.finishTime), attempt: r.attempt, issues: (r.issues ?? []).map((i) => ({ type: i.type, message: i.message })), log: r.log?.id });
      }
      walk(r.id, shown(r) && r.type !== "Phase" ? next : depth);
    }
  };
  walk("", 0);
  for (const x of vague.slice(0, 2).reverse()) {
    const found = errorLines((await stepLog(c, run, x.log)).join("\n"));
    if (found.length) lines.splice(x.at, 0, ...found.map((e) => `${"  ".repeat(x.depth)}log error: ${e}`));
  }
  const head = `run ${run} ${b.definition?.name ?? ""} ${b.buildNumber ?? ""}: ${b.result ?? b.status} ${dur(seconds(b.startTime ?? b.queueTime, b.finishTime))} on ${String(b.sourceBranch ?? "").replace("refs/heads/", "")}`;
  emit(ctx, v, { run, result: b.result ?? b.status, branch: b.sourceBranch, records: data }, [head, ...lines].join("\n"));
}

// ---- tests ---------------------------------------------------------------------------------------------------------

interface TestRun {
  id: number;
  name: string;
  state?: string;
  totalTests?: number;
  passedTests?: number;
  incompleteTests?: number;
  notApplicableTests?: number;
  unanalyzedTests?: number;
}

interface TestResult {
  id: number;
  testCaseTitle?: string;
  automatedTestName?: string;
  outcome?: string;
  errorMessage?: string;
  stackTrace?: string;
  durationInMs?: number;
}

interface UnreadTestResults {
  build: number;
  testRun?: number;
  reason: string;
}

const unreadReason = (e: unknown): string => e instanceof AdoHttpError ? `HTTP ${e.status}` : "response unavailable or invalid";

async function failedResults(c: AdoClient, build: number, limit: number): Promise<{ groups: { run: TestRun; results: TestResult[] }[]; unread: UnreadTestResults[] }> {
  const { value: runs } = await c.get<{ value?: TestRun[] }>("test/runs", { buildUri: `vstfs:///Build/Build/${build}`, "api-version": "7.1" });
  if (!Array.isArray(runs)) throw new DpekError(`test run list for build ${build} could not be verified`);
  const groups: { run: TestRun; results: TestResult[] }[] = [];
  const unread: UnreadTestResults[] = [];
  for (const r of runs) {
    try {
      const { value } = await c.get<{ value?: TestResult[] }>(`test/runs/${r.id}/results`, { outcomes: "Failed", $top: limit, detailsToInclude: "None", "api-version": "7.1" });
      if (!Array.isArray(value)) throw new DpekError("test result list could not be verified");
      groups.push({ run: r, results: value });
    } catch (e) {
      groups.push({ run: r, results: [] });
      unread.push({ build, testRun: r.id, reason: unreadReason(e) });
    }
  }
  return { groups, unread };
}

const nameOf = (r: TestResult) => r.automatedTestName ?? r.testCaseTitle ?? "";

export async function tests(c: AdoClient, ctx: Ctx, v: Flags, run: number): Promise<void> {
  const b = await getBuild(c, run);
  const { groups, unread } = await failedResults(c, run, top(v, 50));
  const failed = groups.flatMap((g) => g.results);
  // flaky marker: the same test in the failed results of the previous runs of this pipeline
  const history = Math.max(0, Number(typeof v.history === "string" ? v.history : 5));
  const prior: Set<string>[] = [];
  if (history && b.definition?.id && failed.length) {
    try {
      const { value: prev } = await c.get<{ value?: Build[] }>("build/builds", { definitions: b.definition.id, $top: history + 1, queryOrder: "queueTimeDescending", statusFilter: "completed" });
      if (!Array.isArray(prev)) throw new DpekError("build history could not be verified");
      for (const p of prev.filter((x) => x.id !== run).slice(0, history)) {
        try {
          const earlier = await failedResults(c, p.id, 200);
          unread.push(...earlier.unread);
          prior.push(new Set(earlier.groups.flatMap((g) => g.results.map(nameOf))));
        } catch (e) {
          unread.push({ build: p.id, reason: unreadReason(e) });
        }
      }
    } catch (e) {
      unread.push({ build: run, reason: `history: ${unreadReason(e)}` });
    }
  }
  const totals = groups.reduce((a, g) => ({ total: a.total + (g.run.totalTests ?? 0), passed: a.passed + (g.run.passedTests ?? 0) }), { total: 0, passed: 0 });
  const rows = failed.map((r) => {
    const n = nameOf(r);
    const times = prior.filter((s) => s.has(n)).length;
    const flaky = unread.length || !prior.length ? undefined : times === 0 ? "new" : times === prior.length ? "failing in all previous runs" : `intermittent: failed in ${times} of ${prior.length} previous runs`;
    return { test: n, message: cut(r.errorMessage, 300), stack: (r.stackTrace ?? "").split("\n").slice(0, 3).join(" | ").slice(0, 300), flaky };
  });
  const failureText = unread.length ? `${failed.length} failure detail(s) available (incomplete)` : `${failed.length} failed`;
  const head = `run ${run}: ${groups.length} test run(s), ${totals.total} test(s), ${totals.passed} passed, ${failureText}`;
  emit(ctx, v, { run, testRuns: groups.length, total: totals.total, passed: totals.passed, failed: rows, ...(unread.length ? { complete: false, unread } : {}) },
    [head,
      ...rows.flatMap((r) => [`  FAILED ${r.test}${r.flaky ? `  [${r.flaky}]` : ""}`, ...(r.message ? [`    ${r.message}`] : []), ...(r.stack ? [`    at ${r.stack}`] : [])]),
      ...unread.map((x) => `  unread: build ${x.build}${x.testRun === undefined ? "" : `, test run ${x.testRun}`} (${x.reason})`),
    ].join("\n"));
  if (unread.length) throw new DpekError("pipeline test results are incomplete; see the unread test details or history above");
}

// ---- coverage, variables, compare ---------------------------------------------------------------------------------------

export async function coverage(c: AdoClient, ctx: Ctx, v: Flags, run: number): Promise<void> {
  const r = await c.get<{ coverageData?: { coverageStats?: { label?: string; covered?: number; total?: number }[] }[] }>("test/codecoverage", { buildId: run, "api-version": "7.1-preview.1" });
  const stats = (r.coverageData ?? []).flatMap((d) => d.coverageStats ?? []).map((s) => ({ label: s.label, covered: s.covered ?? 0, total: s.total ?? 0, percent: s.total ? Math.round((1000 * (s.covered ?? 0)) / s.total) / 10 : 0 }));
  emit(ctx, v, { run, coverage: stats }, stats.length ? table([["metric", "covered", "total", "%"], ...stats.map((s) => [s.label ?? "", String(s.covered), String(s.total), String(s.percent)])]) : `run ${run} published no code coverage`);
}

function queueParams(b: Build): Record<string, unknown> {
  let p: unknown;
  try {
    p = b.parameters ? JSON.parse(b.parameters) : undefined;
  } catch {
    p = undefined;
  }
  const entries = p && typeof p === "object" && !Array.isArray(p) ? Object.entries(p) : [];
  return {
    ...Object.fromEntries(entries.map(([k, x]) => [k, x !== null && typeof x === "object" ? x : String(x)])),
    ...b.templateParameters,
  };
}

const SECRET_PARAM = /pass|secret|token|key|pwd|credential|connection[_-]?string|authorization|signature|client[_-]?assertion/i;

function displayParam(key: string, value: unknown, declaredSecrets?: ReadonlySet<string>): unknown {
  if (SECRET_PARAM.test(key) || declaredSecrets?.has(key.toLowerCase())) return "***";
  if (typeof value === "string") {
    if (/^\s*[{\[]/.test(value)) {
      try {
        const parsed: unknown = JSON.parse(value);
        const shown = displayParam("", parsed, declaredSecrets);
        if (!isDeepStrictEqual(parsed, shown)) return JSON.stringify(shown);
      } catch { /* an ordinary string: redact recognized credentials below */ }
    }
    return redact(value);
  }
  if (Array.isArray(value)) return value.map(item => displayParam("", item, declaredSecrets));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [redact(name), displayParam(name, item, declaredSecrets)]));
  return value;
}

const paramText = (value: unknown) => typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);

/** These reads can echo parameter values in service errors; preserve the diagnosis after redaction. */
const readParameterFacts = <T>(read: Promise<T>): Promise<T> => read.catch((e: unknown) => {
  if (e instanceof Error) e.message = redact(e.message);
  throw e;
});

export async function vars(c: AdoClient, ctx: Ctx, v: Flags, run: number): Promise<void> {
  const b = await readParameterFacts(getBuild(c, run));
  const def = await readParameterFacts(c.get<{ variables?: Record<string, { value?: string; isSecret?: boolean; allowOverride?: boolean }>; variableGroups?: { id: number; name?: string }[] }>(`build/definitions/${b.definition?.id}`));
  const declaredSecrets = new Set(Object.entries(def.variables ?? {}).filter(([, x]) => x.isSecret).map(([name]) => name.toLowerCase()));
  const defined = Object.entries(def.variables ?? {}).map(([k, x]) => ({
    name: redact(k), value: displayParam(k, x.value ?? "", declaredSecrets), secret: !!x.isSecret || SECRET_PARAM.test(k),
  }));
  const groups = (def.variableGroups ?? []).map((g) => g.name ?? String(g.id));
  const q = Object.fromEntries(Object.entries(queueParams(b)).map(([k, value]) => [redact(k), displayParam(k, value, declaredSecrets)]));
  const sys = { "Build.SourceBranch": b.sourceBranch, "Build.SourceVersion": b.sourceVersion, "Build.Reason": b.reason, "Build.BuildNumber": b.buildNumber, "Build.RequestedFor": b.requestedFor?.displayName };
  emit(ctx, v, { run, pipeline: b.definition?.name, variables: defined, variableGroups: groups, queueTimeParameters: q, system: sys }, [
    `run ${run} ${b.definition?.name ?? ""}`,
    ...Object.entries(sys).map(([k, x]) => `  ${k} = ${x ?? ""}`),
    ...(groups.length ? [`  variable groups: ${groups.join(", ")} (see: dpek library show --group <name>)`] : []),
    ...defined.map((d) => `  ${d.name} = ${d.value}${d.secret ? " (secret)" : ""}`),
    ...Object.entries(q).map(([k, x]) => `  queue-time ${k} = ${paramText(x)}`),
  ].join("\n"));
}

/** The two reads of a phase are independent. Wait for both before returning an error to the router. */
async function comparePair<T>(ids: readonly [number, number], read: (id: number) => Promise<T>): Promise<T[]> {
  if (ADO_PARALLEL === 1) return [await read(ids[0]), await read(ids[1])];
  const results = await Promise.allSettled(ids.map(read));
  return results.map(r => {
    if (r.status === "rejected") throw r.reason;
    return r.value;
  });
}

async function compareSecrets(c: AdoClient, builds: Build[]): Promise<Set<string> | undefined> {
  const ids = [...new Set(builds.map(b => b.definition?.id))];
  if (ids.some(id => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)) return undefined;
  const lists = await pool(ids, Math.min(2, ADO_PARALLEL), async id => {
    try {
      const d = await c.get<{ id?: number; variables?: Record<string, { isSecret?: boolean }> }>(`build/definitions/${id}`);
      if (d?.id !== undefined && d.id !== id) return undefined;
      const vars = d?.variables;
      if (!vars || typeof vars !== "object" || Array.isArray(vars)) return undefined;
      const entries = Object.entries(vars);
      if (entries.some(([, v]) => !v || typeof v !== "object" || Array.isArray(v) ||
        (v.isSecret !== undefined && typeof v.isSecret !== "boolean"))) return undefined;
      return entries.filter(([, v]) => v.isSecret).map(([name]) => name.toLowerCase());
    } catch { return undefined; }
  });
  return lists.every(list => list !== undefined) ? new Set(lists.flat()) : undefined;
}

export async function compare(c: AdoClient, ctx: Ctx, v: Flags, a: number, b2: number): Promise<void> {
  const ids = [a, b2] as const;
  const [A, B] = await comparePair(ids, id => readParameterFacts(getBuild(c, id)));
  const [ta, tb] = await comparePair(ids, id => readParameterFacts(c.get<{ records?: Rec[] }>(`build/builds/${id}/timeline`)));
  const stages = (t: { records?: Rec[] }) => Object.fromEntries((t.records ?? []).filter((r) => r.type === "Stage").map((r) => [r.name, { result: r.result ?? r.state, seconds: seconds(r.startTime, r.finishTime) }]));
  const [sa, sb] = [stages(ta), stages(tb)];
  const names = [...new Set([...Object.keys(sa), ...Object.keys(sb)])];
  const stageRows = names.map((n) => ({ stage: n, a: sa[n], b: sb[n] }));
  const [pa, pb] = [queueParams(A), queueParams(B)];
  const paramNames = [...new Set([...Object.keys(pa), ...Object.keys(pb)])].filter((k) => !isDeepStrictEqual(pa[k], pb[k]));
  let commits: string[] = [];
  if (A.sourceVersion && B.sourceVersion && A.sourceVersion !== B.sourceVersion) {
    const r = await c.get<{ value?: { commitId: string; comment?: string }[] }>(`${c.repoPath()}/commits`, { "searchCriteria.fromCommitId": A.sourceVersion, "searchCriteria.toCommitId": B.sourceVersion, "searchCriteria.$top": 30 }).catch(() => ({ value: [] as { commitId: string; comment?: string }[] }));
    commits = (r.value ?? []).map((x) => `${x.commitId.slice(0, 8)} ${cut(x.comment, 70)}`);
  }
  const paramChanges = paramNames.map(redact);
  const data = { a: { run: a, result: A.result, commit: A.sourceVersion }, b: { run: b2, result: B.result, commit: B.sourceVersion }, commits, parameterChanges: paramChanges, stages: stageRows };
  if (v.json) return void ctx.out(JSON.stringify(data));
  const declaredSecrets = paramNames.some(k => !SECRET_PARAM.test(k)) ? await compareSecrets(c, [A, B]) : new Set<string>();
  const parameters = !paramNames.length ? "none" : declaredSecrets === undefined
    ? `${paramChanges.join(", ")} (values hidden: pipeline variables could not be verified)`
    : paramNames.map((k) => `${redact(k)}: ${paramText(displayParam(k, pa[k], declaredSecrets) ?? "-")} -> ${paramText(displayParam(k, pb[k], declaredSecrets) ?? "-")}`).join("; ");
  const text = [
    `run ${a}: ${A.result ?? A.status} on ${String(A.sourceBranch).replace("refs/heads/", "")} @ ${String(A.sourceVersion).slice(0, 8)}`,
    `run ${b2}: ${B.result ?? B.status} on ${String(B.sourceBranch).replace("refs/heads/", "")} @ ${String(B.sourceVersion).slice(0, 8)}`,
    `commits between: ${commits.length ? "\n  " + commits.join("\n  ") : A.sourceVersion === B.sourceVersion ? "none (same commit)" : "not available (different branches or history)"}`,
    `parameters that differ: ${parameters}`,
    table([["stage", `#${a}`, `#${b2}`, "duration change"], ...stageRows.map((r) => [r.stage, `${r.a?.result ?? "-"} ${dur(r.a?.seconds)}`.trim(), `${r.b?.result ?? "-"} ${dur(r.b?.seconds)}`.trim(), r.a?.seconds !== undefined && r.b?.seconds !== undefined ? `${r.b.seconds - r.a.seconds >= 0 ? "+" : ""}${r.b.seconds - r.a.seconds}s` : ""])]),
  ].join("\n");
  ctx.out(text);
}

// ---- triggers and schedules (read from the YAML of the pipeline) -------------------------------------------------------------

interface Def {
  id: number;
  name: string;
  process?: { yamlFilename?: string; type?: number };
  repository?: { id?: string; name?: string; type?: string; defaultBranch?: string };
  triggers?: { triggerType?: string; branchFilters?: string[]; schedules?: unknown[] }[];
}

const defOf = async (c: AdoClient, ref: string): Promise<Def> => (await import("./pipelineAdmin.js")).resolveDefinition<Def>(c, ref);

async function yamlOf(c: AdoClient, d: Def, branch?: string): Promise<any> {
  if (!d.process?.yamlFilename || d.repository?.type !== "TfsGit" || !d.repository.id) return undefined;
  const text = await c.getText(`git/repositories/${d.repository.id}/items`, { path: d.process.yamlFilename, "versionDescriptor.version": branch ?? String(d.repository.defaultBranch ?? "main").replace("refs/heads/", ""), "versionDescriptor.versionType": "branch", $format: "text" });
  return parseYaml(text);
}

const list = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : x && typeof x === "object" ? Object.entries(x as Record<string, unknown>).flatMap(([k, y]) => (Array.isArray(y) ? y.map((z) => `${k}:${String(z)}`) : [])) : x === "none" ? ["none"] : []);

export async function triggerShow(c: AdoClient, ctx: Ctx, v: Flags, ref: string): Promise<void> {
  const d = await defOf(c, ref);
  let missing = "";
  const y = await yamlOf(c, d, typeof v.branch === "string" ? v.branch : undefined).catch((e) => {
    if (e instanceof DpekError && /\(404\)/.test(e.message)) {
      missing = `${d.process?.yamlFilename} does not exist on ${typeof v.branch === "string" ? v.branch : "the default branch"}`;
      return undefined;
    }
    throw e;
  });
  const trig = y?.trigger;
  const ci = trig === "none" || trig === false ? { disabled: true } : Array.isArray(trig) ? { branches: { include: trig } } : trig ?? (y ? { default: "every push to every branch" } : undefined);
  const pr = y?.pr === "none" ? { disabled: true } : Array.isArray(y?.pr) ? { branches: { include: y.pr } } : y?.pr;
  const res = y?.resources ?? {};
  const data = {
    pipeline: d.name,
    yaml: d.process?.yamlFilename,
    ci,
    pr,
    schedules: (y?.schedules ?? []).map((s: any) => ({ cron: s.cron, displayName: s.displayName, branches: list(s.branches?.include), always: !!s.always })),
    resources: { repositories: (res.repositories ?? []).map((r: any) => r.repository), pipelines: (res.pipelines ?? []).map((p: any) => `${p.pipeline}${p.source ? ` (${p.source})` : ""}${p.trigger ? " [trigger]" : ""}`), containers: (res.containers ?? []).map((x: any) => x.container) },
    parameters: (y?.parameters ?? []).map((p: any) => `${p.name}${p.default !== undefined ? ` = ${JSON.stringify(p.default)}` : ""}`),
    classicTriggers: (d.triggers ?? []).map((t) => t.triggerType),
  };
  const lines = [
    `${d.name} (${d.process?.yamlFilename ?? "classic"})${missing ? `  NOTE: ${missing}` : ""}`,
    `  ci trigger: ${data.ci ? JSON.stringify(data.ci) : "none in YAML"}`,
    `  pr trigger: ${data.pr ? JSON.stringify(data.pr) : "none in YAML (branch policies may still build it)"}`,
    `  schedules: ${data.schedules.length ? data.schedules.map((s: any) => `${s.cron}${s.branches.length ? ` on ${s.branches.join(",")}` : ""}${s.always ? " (always)" : ""}`).join("; ") : "none"}`,
    `  resources: repos ${data.resources.repositories.join(", ") || "-"}; pipelines ${data.resources.pipelines.join(", ") || "-"}; containers ${data.resources.containers.join(", ") || "-"}`,
    `  parameters: ${data.parameters.join(", ") || "none"}`,
  ];
  emit(ctx, v, data, lines.join("\n"));
}

export async function scheduleList(c: AdoClient, ctx: Ctx, v: Flags): Promise<void> {
  const defs = await c.list<Def>("build/definitions", { $top: top(v, 100), includeAllProperties: true });
  const rows: { pipeline: string; id: number; source: string; schedule: string }[] = [];
  const unread: { pipeline: string; id: number; reason: string }[] = [];
  const f = typeof v.filter === "string" ? v.filter.toLowerCase() : "";
  for (const d of defs) {
    if (f && !d.name.toLowerCase().includes(f)) continue;
    for (const t of d.triggers ?? []) if (t.triggerType === "schedule") for (const s of t.schedules ?? []) rows.push({ pipeline: d.name, id: d.id, source: "classic", schedule: JSON.stringify(s) });
    if (d.process?.yamlFilename && d.repository?.type === "TfsGit") {
      try {
        if (!d.repository.id) throw new DpekError("pipeline repository could not be verified");
        const y = await yamlOf(c, d);
        const schedules = y?.schedules ?? [];
        if (!Array.isArray(schedules)) throw new DpekError("pipeline schedules are not a list");
        for (const s of schedules) rows.push({ pipeline: d.name, id: d.id, source: "yaml", schedule: `${s.cron}${s.branches?.include ? ` on ${list(s.branches.include).join(",")}` : ""}${s.always ? " (always)" : ""}` });
      } catch (e) {
        unread.push({ pipeline: d.name, id: d.id, reason: unreadReason(e) });
      }
    }
  }
  const lines = rows.length ? [table([["id", "pipeline", "source", "schedule"], ...rows.map((r) => [String(r.id), r.pipeline, r.source, r.schedule])])] : [];
  if (unread.length) {
    lines.push(...unread.map((d) => `  unread YAML: pipeline ${d.id} ${d.pipeline} (${d.reason})`));
    emit(ctx, v, { complete: false, schedules: rows, unread }, lines.join("\n"));
    throw new DpekError("pipeline schedule list is incomplete; see the unread YAML above");
  }
  emit(ctx, v, rows, lines[0] ?? "no scheduled pipelines");
}

// ---- pipeline permissions (authorize a pipeline to use a resource) ---------------------------------------------------------

export const RESOURCE_KINDS = ["environment", "variablegroup", "endpoint", "securefile", "queue", "repository"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** The id Azure DevOps uses for a pipeline resource of one kind (a repository is `<projectId>.<repoId>`). */
export async function resourceId(c: AdoClient, kind: ResourceKind, name: string): Promise<string> {
  const same = (x: { name: string }) => x.name.toLowerCase() === name.toLowerCase();
  if (kind === "variablegroup") return String((await findGroup(c, name)).id);
  if (kind === "environment") {
    const e = (await c.list<{ id: number; name: string }>("pipelines/environments", { name, "api-version": "7.1-preview.1" })).find(same);
    if (!e) throw new DpekError(`environment '${name}' not found`);
    return String(e.id);
  }
  if (kind === "endpoint") {
    const e = (await c.list<{ id: string; name: string }>("serviceendpoint/endpoints", { endpointNames: name, "api-version": "7.1" })).find(same);
    if (!e) throw new DpekError(`service connection '${name}' not found`);
    return e.id;
  }
  if (kind === "securefile") {
    const r = await c.get<{ value?: { id: string; name: string }[] }>("distributedtask/securefiles", { "api-version": "7.1-preview.1" });
    const e = (r.value ?? []).find(same);
    if (!e) throw new DpekError(`secure file '${name}' not found`);
    return e.id;
  }
  if (kind === "queue") {
    if (/^\d+$/.test(name)) return name;
    const e = (await c.list<{ id: number; name: string }>("distributedtask/queues", { queueNames: name, "api-version": "7.1-preview.1" })).find(same);
    if (!e) throw new DpekError(`agent pool '${name}' not found in this project`);
    return String(e.id);
  }
  const r = await c.get<{ id: string; project?: { id?: string } }>(`git/repositories/${encode(name)}`);
  return `${r.project?.id}.${r.id}`;
}

export function parseResource(spec: string): { kind: ResourceKind; name: string } {
  const m = /^(environment|variablegroup|endpoint|securefile|queue|repository):(.+)$/.exec(spec);
  if (!m) throw new DpekError("--resource <environment|variablegroup|endpoint|securefile|queue|repository>:<name>, for example environment:dev or variablegroup:vg-dev");
  return { kind: m[1] as ResourceKind, name: m[2] };
}

/** Whether a pipeline may use a resource: authorized for all pipelines, for this one, or not. */
export async function resourceAuthorization(c: AdoClient, kind: ResourceKind, rid: string, pipelineId: number): Promise<{ authorized: boolean; via: "all pipelines" | "this pipeline" | "" }> {
  const r = await c.get<{ allPipelines?: { authorized?: boolean }; pipelines?: { id: number; authorized?: boolean }[] }>(`pipelines/pipelinePermissions/${kind}/${encode(rid)}`, { "api-version": "7.1-preview.1" });
  if (r.allPipelines?.authorized) return { authorized: true, via: "all pipelines" };
  if ((r.pipelines ?? []).some((p) => p.id === pipelineId && p.authorized)) return { authorized: true, via: "this pipeline" };
  return { authorized: false, via: "" };
}

export async function setResourceAuthorization(c: AdoClient, kind: ResourceKind, rid: string, pipelineId: number, authorized: boolean): Promise<void> {
  await c.patch(`pipelines/pipelinePermissions/${kind}/${encode(rid)}`, { pipelines: [{ id: pipelineId, authorized }] }, { "api-version": "7.1-preview.1" });
}

export async function authorize(c: AdoClient, ctx: Ctx, v: Flags): Promise<void> {
  const spec = typeof v.resource === "string" ? v.resource : "";
  const { kind, name } = parseResource(spec);
  guardStage(name, v, `${kind}`);
  const defs = await c.list<{ id: number; name: string }>("build/definitions", { name: String(v.pipeline ?? "") });
  const pipe = defs.find((d) => d.name.toLowerCase() === String(v.pipeline ?? "").toLowerCase() || String(d.id) === v.pipeline);
  if (!pipe) throw new DpekError(`pipeline '${v.pipeline ?? ""}' not found; see: dpek pipeline def list`);
  await setResourceAuthorization(c, kind, await resourceId(c, kind, name), pipe.id, !v.revoke);
  emit(ctx, v, { pipeline: pipe.name, resource: spec, authorized: !v.revoke }, `${trace.dryRun ? "dry-run: would " : ""}${v.revoke ? "revoke" : "authorize"} pipeline '${pipe.name}' for ${spec}`);
}

export { day };
