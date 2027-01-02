import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { CliError, INSTALL_COMMAND, readJson, type Runner } from "./cli";
import type { StatusItem, Tone } from "./model";
import { Scrubber } from "./perf/scrub";

export const defaultDeployYaml = "cicd/cd_pipeline.yaml";

/** The CLI owns the plan, credentials, worker and log. Keep a single display model for the panel and status bar. */
export interface DeployStep {
  index: number;
  name: string;
  status: string;
  file: string;
  script?: string;
  level: string;
  condition?: string;
  reason?: string;
  started?: string;
  finished?: string;
  sourcePath?: string;
  scriptPath?: string;
  diagnostic?: { path: string; line: number; message: string };
}

type PipelineKind = "ci" | "cd" | "template" | "pipeline";
const priority: Record<PipelineKind, number> = { ci: 0, cd: 1, pipeline: 2, template: 3 };
const isKind = (kind: unknown): kind is PipelineKind => typeof kind === "string" && Object.prototype.hasOwnProperty.call(priority, kind);
export interface PipelineRef {
  alias: string;
  name: string;
  ref: string;
  selected: string;
  source: string;
  commit?: string;
  actual?: string;
  actualCommit?: string;
}
interface Target {
  scopeStatus?: "estimate" | "verified";
  scopeFingerprint?: string;
  removals?: string[];
  branch: string;
  repo: string;
  workspace?: string;
  workspaceId?: string;
  snapshot?: string;
  baseline?: string;
  dependencies?: Record<string, string>;
  route?: string[];
  refs?: PipelineRef[];
  refFingerprint?: string;
  yaml?: string;
  kind?: PipelineKind;
  targetBranch?: string;
  remaining?: string[];
  pipeline?: { name: string; definition: number; yaml?: string };
}

export interface DeployRun extends Target {
  id: string;
  mode: "local" | "online" | "validate";
  state: string;
  source: "worktree" | "commit";
  started: string;
  finished?: string;
  current?: number;
  steps: DeployStep[];
  error?: string;
  url?: string;
  buildId?: number;
  pushed?: boolean;
  partial?: boolean;
  lines?: string[];
}

export interface DeployStatus extends Target {
  supported: boolean;
  run?: DeployRun;
  issue?: string;
}

export interface DeployPlan extends Target {
  supported: boolean;
  reviewRequired?: boolean;
  fingerprint?: string;
  overrides?: Record<string, string>;
  suggestions?: unknown[];
  steps: DeployStep[];
  issues: string[];
  notes: string[];
  changes: string[];
}

export interface PipelineChoice { name: string; definition: number; yaml: string }
export interface PipelineChoices { files: string[]; pipelines: PipelineChoice[]; kinds?: Record<string, PipelineKind>; issue?: string }

const scrub = new Scrubber();
const clean = (s: string) => s.replace(/\x1b\[[\d;]*[a-z]/gi, "").replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, " ").trim();
/** The worker masks secrets first. Also strip escapes, VS Code icons and common credentials at the display boundary. */
export const display = (s: unknown) => typeof s === "string" ? scrub.text(clean(s)).replace(/\$\(/g, "$ (") : "";
export function supportDraft(prompt: unknown) {
  if (typeof prompt !== "string") return "";
  const text = prompt.split(/\r?\n/).map(line =>
    display(line.replace(/\b[\w-]*(?:secret|token|password|api[-_]?key|authorization|access[-_]?key|connectionstring|pat)\b["']?\s*[:=]\s*.+/gi, "<redacted>"))
  ).join(" ").trim();
  // Keep the CLI's instructions at the end even when an unusually long log needs trimming.
  return text.length <= 4000 ? text : `${text.slice(0, 3100)} … [excerpt shortened] … ${text.slice(-840)}`;
}

const validId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id);
const strings = (a: unknown): a is string[] => Array.isArray(a) && a.every(x => typeof x === "string");
export const isPipelineRef = (r: PipelineRef) => !!r && strings([r.alias, r.name, r.ref, r.selected, r.source]) &&
  [r.commit, r.actual, r.actualCommit].every(v => v === undefined || typeof v === "string");
const validRoute = (t: Target) => (t.route === undefined || strings(t.route)) && (t.yaml === undefined || typeof t.yaml === "string") &&
  (t.removals === undefined || strings(t.removals)) &&
  (t.scopeStatus === "verified" ? strings(t.removals) && typeof t.scopeFingerprint === "string" && /^[0-9a-f]{64}$/.test(t.scopeFingerprint)
    : (t.scopeStatus === undefined || t.scopeStatus === "estimate") && t.scopeFingerprint === undefined) &&
  (t.refs === undefined || Array.isArray(t.refs) && t.refs.every(isPipelineRef)) &&
  (t.refFingerprint === undefined || typeof t.refFingerprint === "string" && /^[0-9a-f]{64}$/.test(t.refFingerprint)) &&
  (t.kind === undefined || isKind(t.kind)) && (t.remaining === undefined || strings(t.remaining)) &&
  (t.targetBranch === undefined || typeof t.targetBranch === "string") &&
  (t.pipeline === undefined || !!t.pipeline && typeof t.pipeline.name === "string" && Number.isSafeInteger(t.pipeline.definition) && t.pipeline.definition > 0 &&
    (t.pipeline.yaml === undefined || typeof t.pipeline.yaml === "string"));
const steps = (a: unknown): a is DeployStep[] => Array.isArray(a) && a.every(s => s && Number.isSafeInteger(s.index) && s.index >= 1 && typeof s.name === "string" && typeof s.status === "string" && typeof s.file === "string");

export const isDeployRun = (r?: DeployRun): r is DeployRun => !!r && validId(r.id) && ["local", "online", "validate"].includes(r.mode) &&
  typeof r.branch === "string" && typeof r.repo === "string" && typeof r.started === "string" && typeof r.state === "string" && steps(r.steps) &&
  ["worktree", "commit"].includes(r.source) && validRoute(r) && (r.workspace === undefined || typeof r.workspace === "string");

/** A foreign (previous branch) or partial response must not expose another run's actions. */
export function deployStatus(value: unknown): DeployStatus {
  const d = value as DeployStatus;
  if (typeof d?.supported !== "boolean" || typeof d.branch !== "string" || typeof d.repo !== "string" || !validRoute(d) ||
      d.workspace !== undefined && typeof d.workspace !== "string" ||
      d.run && (!isDeployRun(d.run) || d.run.branch !== d.branch || d.run.repo !== d.repo || d.workspace && d.run.workspace && d.workspace !== d.run.workspace)) {
    throw new Error("Cannot identify the deployment from this response. Refresh the deployment status.");
  }
  return d;
}

export function deployPlan(value: unknown): DeployPlan {
  const plan = value as DeployPlan;
  deployStatus(plan);
  if (!steps(plan.steps) || !strings(plan.issues) || !strings(plan.notes) || !strings(plan.changes) ||
      plan.reviewRequired !== undefined && (typeof plan.reviewRequired !== "boolean" || plan.reviewRequired && !plan.issues.length)) {
    throw new Error("Incomplete deployment preview. Run the deployment doctor.");
  }
  return plan;
}

export function deployError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  if (e instanceof CliError && e.kind === "old" || /unknown command.*deploy|usage: dpek <command>/i.test(raw)) return `Deploy needs DPEK CLI 1.8.0 or newer. Run ${INSTALL_COMMAND}`;
  if (e instanceof CliError && e.kind === "timeout") return "DPEK took too long to respond. Check deployment history before starting again.";
  try {
    const { error } = JSON.parse(raw.slice(raw.indexOf("{")));
    if (error) return display(error.message ?? error) || "Deployment failed. Check deployment history.";
  } catch { /* a plain error */ }
  return display(raw.replace(/--confirm-workspace\s+.*?(?=\s+--|$)/g, "--confirm-workspace <text>"));
}

export async function deployRead<T>(run: Runner, cwd: string, args: string[]): Promise<T> {
  const json = await readJson<T & { error?: { message?: string } | string }>(run, ["deploy", ...args], cwd);
  if (json?.error) throw new Error(display(typeof json.error === "string" ? json.error : json.error.message));
  return json;
}

export const inProgress = (run?: DeployRun) => !!run && !run.finished && ["queued", "checking", "running", "waiting"].includes(run.state);
export const shortSha = (s?: string) => s && /^[0-9a-f]{7,64}$/i.test(s) ? s.slice(0, 10) : "";
export const targetTitle = (d: Target) => [d.repo, d.branch, d.workspace, shortSha(d.snapshot)].map(display).filter(Boolean).join(" · ");
export const pipelineLabel = (t: Target) => t.pipeline ? `Azure DevOps #${t.pipeline.definition} · ${display(t.pipeline.name)}` : "";
export const ciTarget = (t: Target) => t.kind === "ci" ? ["CI", display(t.targetBranch)].filter(Boolean).join(" → ") : "";
export const onlineChecks = (t: Target) => [...new Set(t.remaining?.map(display).filter(Boolean))];
export const pendingChecks = (t: Target) => {
  const n = onlineChecks(t).length;
  return n === 0 ? "" : n === 1 ? "1 online check remains" : `${n} online checks remain`;
};
export function pipelineRoute(t: Target) {
  const route = [pipelineLabel(t), ...(t.route?.map(display) ?? [])];
  const yaml = display(t.yaml ?? t.pipeline?.yaml);
  if (yaml && !route.some(line => line.includes(yaml))) route.push(yaml);
  return [...new Set(route.filter(Boolean))];
}
export function branchDetails(r: PipelineRef) {
  return [
    `${display(r.alias)} · ${display(r.name)}`,
    r.alias !== "self" && r.ref && `Declared · ${display(r.ref)}`,
    `Selected · ${display(r.selected) || "unknown"} · ${display(r.source)}`, display(r.commit),
    (r.actual || r.actualCommit) && `Observed · ${display(r.actual) || "unknown"}`, display(r.actualCommit),
  ].filter(Boolean).join("\n");
}

/** Never suggest a server start for a file with no matching definition. Keep choices local to this one command. */
export function pipelineChoices(value: unknown): PipelineChoices {
  const data = value as PipelineChoices;
  const invalid = "Could not verify the deployment pipeline list.";
  if (!strings(data?.files) || !Array.isArray(data.pipelines)) throw new Error(invalid);
  const files = [...new Set(data.files)].filter(file => /^[\p{L}\d_ ./-]+\.ya?ml$/iu.test(file) && !file.startsWith("-") && display(file) === file &&
    !file.split("/").some(part => !part || /^\.\.?$|^\.git$|[. ]$/i.test(part)));
  if (data.files.length && !files.length) throw new Error(invalid);
  const kinds = data.kinds;
  if (kinds !== undefined) {
    if (!kinds || typeof kinds !== "object" || Array.isArray(kinds) || !Object.values(kinds).every(isKind)) throw new Error(invalid);
    files.sort((a, b) => priority[kinds[a] ?? "pipeline"] - priority[kinds[b] ?? "pipeline"]);
  }
  const byId = new Map<number, PipelineChoice>();
  for (const p of data.pipelines) {
    if (typeof p?.name !== "string" || typeof p.yaml !== "string" || !Number.isSafeInteger(p.definition) || p.definition <= 0) throw new Error(invalid);
    const yaml = p.yaml.replace(/^\//, "");
    const before = byId.get(p.definition);
    if (before && (before.yaml !== yaml || before.name !== p.name)) throw new Error(invalid);
    byId.set(p.definition, { ...p, yaml });
  }
  return { files, kinds, pipelines: [...byId.values()].filter(p => files.includes(p.yaml) && kinds?.[p.yaml] !== "template"), issue: display(data.issue) };
}
export function modeName(run: DeployRun) {
  if (run.kind === "ci") return run.mode === "online" ? "Online CI" : "Local CI";
  return run.mode === "online" ? "Online" : run.mode === "validate" ? "Validate" : "Deploy";
}
/** The plan can contain plain names or Git name-status lines. Keep the original lines in the complete list. */
export function impactCount(changes: string[], selected: string) {
  const matches = (file: string) => !selected || file === selected || file.startsWith(selected + "/");
  return changes.filter(line => matches(line) || line.replace(/^[ADMTUCR]\d*\s/, "").replace(/ \(parent\)$/, "").split("\t").some(matches)).length;
}
/** A choice returned by the CLI can only narrow a fresh preview to one numeric pipeline ID. */
export function definitionChoices(issues: string[]) {
  for (const issue of issues) {
    const choice = /\bChoose the CD definition with --definition ([1-9]\d*(?: or [1-9]\d*)+)\./.exec(issue);
    if (!choice) continue;
    const ids = [...new Set(choice[1].split(" or ").map(Number))];
    if (ids.length > 1 && ids.every(Number.isSafeInteger)) return ids;
  }
  return [];
}
export const runHeading = (run: DeployRun) => [modeName(run), display(run.state), run.current && run.steps.length ? `${run.current}/${run.steps.length}` : ""].filter(Boolean).join(" · ");
export const runSummary = (run: DeployRun) => [runHeading(run), pendingChecks(run), shortSha(run.snapshot)].filter(Boolean).join(" · ");
export const stepTime = (step: Pick<DeployStep, "started" | "finished">, now = Date.now()) => {
  const seconds = Math.round(((step.finished ? Date.parse(step.finished) : now) - Date.parse(step.started ?? "")) / 1000);
  return Number.isFinite(seconds) && seconds >= 0 ? (seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`) : "";
};

export interface DeployBadge { label: string; title: string; tone: Tone; icon: string; details?: string[] }

export function deployBadge(status?: DeployStatus): DeployBadge | undefined {
  if (!status?.supported && !status?.run) return;
  const r = status.run;
  const issue = display(status.issue);
  const target = targetTitle(r ?? status);
  if (!r) return { label: issue ? "Deploy · check" : "Deploy", title: [issue, target, display(status.yaml ?? defaultDeployYaml)].filter(Boolean).join("\n"), tone: issue ? "warn" : "muted", icon: issue ? "warning" : "rocket" };
  const step = r.steps.find(s => s.index === r.current) ?? r.steps.find(s => ["failed", "partial"].includes(s.status));
  const active = inProgress(r);
  const ok = r.state === "succeeded" && !r.partial && !pendingChecks(r);
  const failed = ["failed", "partial"].includes(r.state) || r.partial;
  const detail = r.state === "running" && step ? `${step.index}/${r.steps.length}` :
    r.kind === "ci" && r.mode === "validate" && r.state === "succeeded" ? "passed" : display(r.state);
  const details = (compact: boolean) => {
    const source = [display(step?.name), failed && display(step?.file)].filter(Boolean).join(" · ");
    const message = display(r.error ?? step?.reason);
    const pipeline = [pipelineLabel(r), (!failed || r.yaml !== step?.file) && display(r.yaml)].filter(Boolean).join(" · ");
    const meta = [r.source === "worktree" ? "Working tree" : "Commit", stepTime(r), compact ? `#${r.id.slice(0, 8)}` : r.id].filter(Boolean).join(" · ");
    const checks = [ciTarget(r), pendingChecks(r)].filter(Boolean).join(" · ");
    const lines = failed ? [source || "Pipeline needs attention", message || "Check the deployment log.", r.pushed ? "Push succeeded. Deployment failed." : "", target, checks] : [target, checks, source, message];
    if (!compact) lines.push(...onlineChecks(r));
    if (!compact) lines.push(display(r.state));
    lines.push(issue, pipeline, meta);
    if (failed && r.baseline) lines.push(`Baseline ${compact ? shortSha(r.baseline) || display(r.baseline) : display(r.baseline)}`);
    return [...new Set(lines.filter(Boolean))];
  };
  return {
    label: `${modeName(r)} · ${detail}`, title: details(false).join("\n"), details: details(true),
    tone: active ? "run" : failed ? "bad" : ok && !issue ? "ok" : "warn",
    icon: active ? "sync" : failed ? "error" : ok && !issue ? "check" : "warning",
  };
}

export const deployItem = (badge: DeployBadge): StatusItem => ({
  id: "deploy", text: `$(${badge.icon}${badge.tone === "run" ? "~spin" : ""}) ${badge.label}`, tooltip: badge.title, tone: badge.tone, command: "dpek.deploy",
});

/** Only open the build this worker identified, and strip all other query parameters. */
export function buildUrl(run: DeployRun): string | undefined {
  if (!run.url || !Number.isSafeInteger(run.buildId) || !run.buildId || run.buildId < 1) return;
  try {
    const u = new URL(run.url);
    if (u.protocol !== "https:" || u.username || u.password || u.port || !/^(dev\.azure\.com|[a-z0-9-]+\.visualstudio\.com)$/.test(u.hostname) ||
        !/\/_build\/results\/?$/i.test(u.pathname) || u.searchParams.get("buildId") !== String(run.buildId)) return;
    return `${u.origin}${u.pathname}?buildId=${run.buildId}`;
  } catch { return; }
}

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return !!rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
};

/** Snapshots may have expired. Never silently point to a different file in the user's working tree. */
export async function snapshotFile(deployDir: string, id: string, path?: string): Promise<string | undefined> {
  if (!validId(id) || typeof path !== "string" || !isAbsolute(path)) return;
  const base = join(deployDir, "runs", id);
  if (!inside(base, path)) return;
  try {
    const [root, file] = await Promise.all([realpath(base), realpath(path)]);
    if (!inside(root, file) || !(await stat(file)).isFile()) return;
    let dir = dirname(dirname(deployDir));
    for (const component of relative(dir, path).split(sep)) {
      dir = join(dir, component);
      if ((await lstat(dir)).isSymbolicLink()) return;
    }
    return file;
  } catch { return; }
}

/** Bind the operation to the preview the user confirmed. */
export function expectedSnapshot(plan: DeployPlan): string[] {
  if (plan.kind === "template") throw new Error("A template is for preview only. Choose a CI or CD pipeline to run.");
  if (!plan.supported || plan.reviewRequired || plan.issues.length || !plan.snapshot || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(plan.snapshot)) {
    throw new Error(display(plan.issues[0]) || "The target or snapshot is unconfirmed. Check the deployment preview.");
  }
  return ["--expect-snapshot", plan.snapshot];
}

export function startArgs(plan: DeployPlan, online: boolean): string[] {
  if (!online && plan.scopeStatus === "estimate") throw new Error("Verify the deployment range first.");
  if (!online && plan.kind === "ci") throw new Error("Use Validate locally to test CI without writing to Fabric.");
  if (!online && (typeof plan.workspace !== "string" || !plan.workspace.trim() || display(plan.workspace) !== plan.workspace)) {
    throw new Error("Check the deployment workspace first.");
  }
  return [...(online ? ["--remote"] : ["--confirm-workspace", plan.workspace!]), ...expectedSnapshot(plan),
    ...(!online && plan.scopeFingerprint ? ["--expect-scope", plan.scopeFingerprint] : []),
    ...(plan.pipeline ? ["--definition", String(plan.pipeline.definition)] : [])];
}
