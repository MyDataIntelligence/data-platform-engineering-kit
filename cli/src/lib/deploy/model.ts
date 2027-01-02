import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseRemote, type AdoRemote } from "../ado.js";
import { DpekError } from "../errors.js";
import { redact } from "../fabric-redact.js";
import { inferEnv } from "../fabric.js";
import { freshBranchRef, freshRefSha, remoteUrl, repoRoot } from "../git.js";
import { gitFolders, headBranch } from "../gitFiles.js";
import { refuseNeverTouch } from "../never-touch.js";
import { globMatch, isProtected, teamOrStop, type TeamConfig } from "../team.js";
import { cleanUntrusted } from "../untrusted.js";
import type { PipelineKind, Recommendation } from "../pipelineAdvice.js";

export type Mode = "local" | "validate" | "online";
export type State = "queued" | "checking" | "running" | "waiting" | "succeeded" | "failed" | "cancelled" | "partial" | "interrupted" | "unknown" | "stopped";
export type StepState = "pending" | "running" | "succeeded" | "skipped" | "failed" | "blocked" | "cancelled" | "partial";
export interface Step {
  index: number;
  name: string;
  status: StepState;
  level: "local" | "read" | "apply" | "adapter" | "unknown" | "online";
  file: string;
  script?: string;
  condition?: string;
  reason?: string;
  started?: string;
  finished?: string;
  sourcePath?: string;
  scriptPath?: string;
  diagnostic?: { path: string; line: number; message: string };
  logId?: number;
  fingerprint?: string;
}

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

export interface Plan {
  refs?: PipelineRef[];
  overrides?: Record<string, string>;
  refFingerprint?: string;
  supported: boolean;
  kind?: PipelineKind;
  targetBranch?: string;
  remaining?: string[];
  suggestions?: Recommendation[];
  yaml?: string;
  repo: string;
  branch: string;
  workspace: string;
  skipLakehouses?: string[];
  workspaceId?: string;
  snapshot: string;
  baseline?: string;
  scopeStatus?: "estimate" | "verified";
  scopeFingerprint?: string;
  removals?: string[];
  dependencies: Record<string, string>;
  changes: string[];
  steps: Step[];
  notes: string[];
  route?: string[];
  pipeline?: Pipeline;
  issues: string[];
  reviewRequired?: boolean;
  fingerprint?: string;
}
export interface Pipeline {
  definition: number;
  revision?: number;
  name: string;
  yaml: string;
  repositoryId: string;
  projectId: string;
}
export interface Run extends Plan {
  id: string;
  key: string;
  mode: Mode;
  state: State;
  source: "worktree" | "commit";
  head: string;
  tree: string;
  user: string;
  started: string;
  finished?: string;
  current?: number;
  error?: string;
  url?: string;
  buildId?: number;
  afterBuild?: number;
  monitor?: boolean;
  partial?: boolean;
  pushed?: boolean;
  retryOf?: string;
  pid?: number;
  heartbeat?: string;
  log: string;
  logOffsets?: Record<string, number>;
  attemptedQueue?: boolean;
  expectedRefs?: string;
  expectedScope?: string;
  acknowledged?: boolean;
  noFetch?: boolean;
  definition?: number;
  expected?: { dependencies: Record<string, string>; baseline?: string; fingerprint?: string; workspaceId?: string; lastOnline?: number };
  previousRun?: string;
  effectsStarted?: boolean;
  lines?: string[];
}
export interface Target {
  root: string;
  remote: AdoRemote;
  repo: string;
  branch: string;
  head: string;
  workspace: string;
  team: TeamConfig;
  key: string;
}
export const entry = "cicd/cd_pipeline.yaml";
export function yamlPath(file = entry): string {
  if (!/^[\p{L}\d_ .\/-]+\.ya?ml$/iu.test(file) || file.split("/").some(part => !part || /^\.\.?$|^\.git$|[. ]$/i.test(part)))
    fail("Choose a repository-relative .yaml or .yml file.");
  return file;
}
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const active = (state: State) => ["queued", "checking", "running", "waiting"].includes(state);
export const iso = () => new Date().toISOString();
export const sha = /^[a-f0-9]{40}$/i;
export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function fail(message: string): never { throw new DpekError(message); }

/** Never include raw validator input, environment dumps, command payloads or credentials in the event stream. */
export function clean(text: string): string {
  const line = text.replace(/\x1b\[[\d;]*[a-z]/gi, "").split(/##vso\[task\.setvariable|\{['"]type['"]:|['"]input['"]\s*:|input_value=/i)[0];
  return cleanUntrusted(redact(line).replace(/\b(?:https?|ssh):\/\/[^/\s@]+@/gi, "https://")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "<email>")
    .replace(/\b[a-z0-9_-]*(?:secret|token|password|api[-_]?key|authorization|access[-_]?key|connectionstring|pat)\b["']?\s*[:=]\s*.+/gi, "<redacted>"))
    .text.slice(0, 2048);
}
export const problem = (e: unknown): string => clean(e instanceof Error ? e.message : String(e)) || "Deployment check failed";

export function safeName(s: string): string {
  if (typeof s !== "string" || !/^[\p{L}\d_][\p{L}\d_ .-]{0,150}$/u.test(s) || /[. ]$/.test(s) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) fail("Unsafe repository, project or checkout name");
  return s;
}

/** All existing path components must be real directories/files, including dangling links and Windows junctions. */
export function inside(root: string, ...parts: string[]): string {
  const path = resolve(root, ...parts);
  const rel = relative(root, path);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || /[\0-\x1f:]/.test(rel)) fail("Path outside deployment directory");
  let next = root;
  for (const component of rel.split(sep)) {
    next = join(next, component);
    if (lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) fail("A deployment path contains a symbolic link");
  }
  return path;
}

export function eligible(root: string, branch: string): boolean {
  return /^feature\/.+/.test(branch) && existsSync(join(root, entry));
}
function getFeatureWorkspaceName(repo: string, branch: string): string {
  return `${repo} ${branch.split("/").at(-1)!}`;
}
export function localTarget(cwd: string, plannedBranch?: string): Target {
  const folders = gitFolders(cwd);
  const root = folders?.root ?? repoRoot(cwd);
  const branch = plannedBranch || folders && headBranch(folders.gitDir) || freshBranchRef(root)?.slice(11) || "HEAD";
  if (!/^feature\/.+/.test(branch)) fail("Select a feature branch for deployment. Shared and detached branches require the authorised online pipeline.");
  const team = teamOrStop(root, "Cannot verify the deployment target");
  if (isProtected(team, branch, root)) fail(`${branch} is protected. Use the authorised online pipeline.`);
  let remote: AdoRemote;
  try { remote = parseRemote(remoteUrl(root)); } catch { return fail("The deployment needs one Azure Repos origin."); }
  const repo = safeName(remote.repo);
  safeName(remote.project);
  safeName(remote.org);
  const workspace = getFeatureWorkspaceName(repo, branch);
  const head = freshRefSha(root, "HEAD");
  if (!head || !sha.test(head)) fail("A deployment requires a committed Git base.");
  return { root: realpathSync(root), repo, remote, branch, head, team, workspace,
    key: hash(JSON.stringify([remote.org.toLowerCase(), remote.project.toLowerCase(), repo.toLowerCase(), branch, workspace])) };
}

export function guardTarget(t: Target): void {
  const label = t.branch.split("/").at(-1)!;
  if (!/^feature\/.+/.test(t.branch) || !/^[\p{L}\d_][\p{L}\d_.-]*$/u.test(label) || /^(?:tst|test|test-cd|staging|stage|main|master|dev|shared|release|hotfix)$/i.test(label) ||
    t.workspace !== getFeatureWorkspaceName(t.repo, t.branch) || inferEnv(t.workspace) !== "dev" || isProtected(t.team, t.branch, t.root))
    fail(`Refusing ${t.workspace}. Choose your own feature branch.`);
  refuseNeverTouch(t.workspace);
  const excluded = (t.team.preflight as { apply?: { refuseWorkspaces?: string[] } } | undefined)?.apply?.refuseWorkspaces;
  if (excluded?.some((pattern) => globMatch(pattern.toLowerCase(), t.workspace.toLowerCase()))) fail(`${t.workspace} is excluded by preflight.apply.refuseWorkspaces.`);
}
