import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { dpekHome } from "../configHome.js";
import { dpekDir, gitFolders, headBranch } from "../dpekDir.js";
import { alive, renameInPlace, withFileLock } from "../fileLock.js";
import { gitRaw } from "../git.js";
import { active, clean, eligible, fail, hash, inside, iso, localTarget, problem, uuid, type Run, type Target } from "./model.js";

export function atomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID();
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  renameInPlace(tmp, file);
}

export function read<T>(file: string): T | undefined {
  if (!existsSync(file)) return;
  if (!lstatSync(file).isFile()) fail("Deployment metadata is not a regular file.");
  try { return JSON.parse(readFileSync(file, "utf8")) as T; }
  catch { return fail("Incomplete deployment record. Check the last run before retrying."); }
}
export const base = (root: string) => inside(dirname(dpekDir(root)), "dpek", "deploy");
export const runDir = (root: string, id: string) => {
  if (!uuid.test(id)) fail("Invalid deployment run ID");
  return inside(base(root), "runs", id);
};
export const lastFile = (t: Target) => inside(base(t.root), "latest", t.key);
export const home = (env: NodeJS.ProcessEnv, ...path: string[]) => inside(dpekHome(env), "deploy", ...path);
export const runFile = (root: string, id: string) => inside(runDir(root, id), "run.json");
export const updated = (root: string) => inside(base(root), "updated");

export function save(root: string, r: Run): void {
  r.heartbeat = iso();
  atomic(runFile(root, r.id), r);
  atomic(updated(root), { id: r.id, at: r.heartbeat });
}
export function readRun(t: Target, id?: string): Run | undefined {
  const key = id ?? read<string>(lastFile(t));
  if (!key) return;
  const r = read<Run>(runFile(t.root, key));
  if (!r || r.id !== key || r.key !== t.key || r.workspace !== t.workspace || r.branch !== t.branch || r.repo !== t.repo) fail("No matching deployment in this repository and branch.");
  if (active(r.state) && ((r.pid && !alive(r.pid)) || Date.now() - Date.parse(r.heartbeat ?? r.started) > (r.pid ? 300_000 : 60_000))) {
    r.state = "interrupted";
    r.partial = r.partial || !!r.effectsStarted;
    r.finished = r.heartbeat;
    r.error = "Worker stopped or its heartbeat expired. Check external operations before retrying.";
  }
  return r;
}

export function history(t: Target): Run[] {
  const dir = inside(base(t.root), "runs");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(id => uuid.test(id)).flatMap(id => {
    try { return readRun(t, id) ?? []; } catch { return []; }
  }).sort((a, b) => b.started.localeCompare(a.started));
}

export function lines(t: Target, r: Run, tail = 200, step?: number): string[] {
  const selected = r.steps.find(s => s.index === step);
  if (step !== undefined && !selected) fail("Unknown deployment step. Check deploy status for the step number.");
  const key = r.mode === "online" ? selected?.logId : selected?.index;
  const file = inside(runDir(t.root, r.id), "output.log");
  if (!existsSync(file) || (selected && !key)) return [];
  return readFileSync(file, "utf8").split(/\r?\n/).flatMap(line => {
    const tag = /^\[log (\d+)\] /.exec(line);
    if (!line || (key && Number(tag?.[1]) !== key)) return [];
    return [tag ? line.slice(tag[0].length) : line];
  }).slice(-Math.max(1, Math.min(tail, 2500)));
}
export function logLine(root: string, id: string, text: string, key?: number): void {
  const file = inside(runDir(root, id), "output.log");
  const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size > 2_000_000) {
    const tail = readFileSync(file, "utf8").slice(-1_000_000);
    writeFileSync(file, tail.slice(tail.indexOf("\n") + 1), { mode: 0o600 });
  }
  const line = clean(text).replace(/[\n\r]+/g, " ");
  if (line) appendFileSync(file, `[log ${key ?? 0}] ${line}\n`, { mode: 0o600 });
}

/** A short mutex protects handing the workspace lease from the launcher to its worker.
 * A live owner is never evicted on age alone, including during a slow package installation. */
interface Lease { id: string; pid: number; key: string; since: number; }
export function lease(t: Target, env: NodeJS.ProcessEnv, run: Run, action: "claim" | "transfer" | "release", pid = process.pid) {
  const file = home(env, "claims", hash(t.workspace.toLowerCase()));
  return withFileLock(file + ".lock", "Deployment owner", () => {
    const other = read<Lease>(file);
    if (action === "release") {
      if (other?.id === run.id && other.key === t.key) rmSync(file);
      return;
    }
    if (action === "transfer") {
      if (other?.id !== run.id || other.key !== t.key) fail("Deployment lease lost. No further steps will start.");
    } else if (other && (alive(other.pid) || Date.now() - other.since < 1500)) {
      if (other.key === t.key && existsSync(runFile(t.root, other.id))) return other.id;
      fail(`${t.workspace} already has a deployment in another checkout. Wait for ${other.id}.`);
    }
    atomic(file, { id: run.id, key: t.key, pid, since: Date.now() });
  });
}

// Store intent before the first write. It must survive a killed worker, old log
// removal and another clone of this repository using the same DPEK home.
interface Publication { id: string; workspace: string; state: "pending" | "succeeded"; }
const publicationFile = (t: Target, env: NodeJS.ProcessEnv) => home(env, "publications", hash(t.workspace.toLowerCase()));
export function publication(t: Target, env: NodeJS.ProcessEnv) {
  const prior = read<Publication>(publicationFile(t, env));
  if (prior !== undefined && (!uuid.test(prior?.id) || prior.workspace !== t.workspace || !["pending", "succeeded"].includes(prior.state)))
    fail("Invalid publication history. Verify the last deployment before retrying.");
  return prior;
}

export function markPublication(t: Target, env: NodeJS.ProcessEnv, run: Run, state: Publication["state"]) {
  if (run.mode !== "local" || !run.effectsStarted || run.key !== t.key || run.workspace !== t.workspace ||
      (state === "succeeded" && (run.state !== "succeeded" || publication(t, env)?.id !== run.id)))
    fail("Cannot verify the completed publication. Check the target before retrying.");
  atomic(publicationFile(t, env), { id: run.id, workspace: t.workspace, state });
}

export function prune(t: Target): void {
  const rows = history(t);
  const latest = rows.find(r => r.mode === "local" && (r.effectsStarted || r.partial));
  for (const r of rows.filter(r => !active(r.state)).slice(19)) {
    if (r.id === latest?.id && latest.state !== "succeeded") continue;
    const path = runDir(t.root, r.id);
    // Only a directory made by this CLI, never an arbitrary path from the record.
    const marker = inside(path, "owned");
    if (relative(inside(base(t.root), "runs"), path) !== r.id || !existsSync(marker) ||
      !lstatSync(marker).isFile() || readFileSync(marker, "utf8") !== r.id) continue;
    if (r.snapshot !== r.head && /^[0-9a-f]{40}$/i.test(r.snapshot))
      gitRaw(t.root, ["update-ref", "-d", "refs/dpek/runs/" + r.id, r.snapshot], {});
    rmSync(path, { recursive: true, force: true });
  }
}

export function envelope(t: Target, run?: Run) {
  return { supported: true, repo: t.repo, branch: t.branch, workspace: t.workspace, snapshot: run?.snapshot ?? t.head, updated: updated(t.root), run };
}

/** Piggyback on an existing UI read. No checkout, network, template execution or directory scan. */
export function barDeployment(cwd: string) {
  const f = gitFolders(cwd);
  if (!f) return;
  const branch = headBranch(f.gitDir) ?? "";
  const standard = eligible(f.root, branch);
  if (!standard && (!branch.startsWith("feature/") || !existsSync(join(base(f.root), "updated")))) return;
  try {
    const t = localTarget(f.root);
    const run = readRun(t);
    if (!standard) return run ? { ...envelope(t, run), supported: false, issue: "No default deployment file. Choose another pipeline." } : undefined;
    return envelope(t, run);
  } catch (e) { return { supported: true, branch: headBranch(f.gitDir), issue: problem(e) }; }
}
