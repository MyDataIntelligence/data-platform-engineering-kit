import { spawnSync } from "./proc.js";
import { DpekError } from "./errors.js";
import { gitRaw } from "./git.js";
import { gitGate } from "./trace.js";
import { detachedText, operationAt, type GitOperation } from "./gitOperation.js";
import { gitErrorLine, gitStartError } from "./gitError.js";
import { listedWorktreePath } from "./worktreeHeal.js";
import { appendFileSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export interface GitResult {
  ok: boolean;
  out: string;
  err: string;
}

/** Runs git and reports success instead of throwing (the exit code matters for merge checks). */
export function tryGit(cwd: string, args: string[]): GitResult {
  if (gitGate(cwd, args)) return { ok: true, out: "", err: "" };
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new DpekError(gitStartError(cwd, r.error));
  return { ok: r.status === 0, out: r.stdout.replace(/\r\n/g, "\n").trimEnd(), err: (r.stderr || "").trim() };
}

export function mustGit(cwd: string, args: string[]): string {
  const r = tryGit(cwd, args);
  if (!r.ok) throw new DpekError(`git ${args.join(" ")} failed: ${gitErrorLine(r.err)}`);
  return r.out;
}

export const isDirty = (dir: string): boolean => mustGit(dir, ["status", "--porcelain"]) !== "";

/** Build output that is never work to commit, even in a repository without a .gitignore (pathspecs for `git add` and `git status`). */
export const ARTIFACT_EXCLUDES = [
  ":(exclude,glob)**/__pycache__/**",
  ":(exclude,glob)**/*.pyc",
  ":(exclude,glob)**/.pytest_cache/**",
  ":(exclude,glob)**/node_modules/**",
  ":(exclude,glob)**/.venv/**",
  ":(exclude,glob)**/.DS_Store",
  // Terraform's provider folder (binaries, and a copy of the backend config): never staged by `git add -A`
  ":(exclude,glob)**/.terraform/**",
  // dpek's own state in a set folder that is also the worktree (a set with one repository): set file, board, run state, handover
  ":(exclude,glob)**/.dpek-*",
  ":(exclude,glob)**/.dpek-*/**",
];

/** What `excludeDpekFiles` puts in `.git/info/exclude`: dpek's state files and the workspace file of a set (untracked files only). */
export const DPEK_INFO_EXCLUDE = ["# dpek: its own state files and the workspace file of a set; never part of a commit", ".dpek-*", "/*.code-workspace"];

/**
 * Keeps dpek's files out of git in this repository and all its worktrees (`info/exclude` is shared), without a global gitignore:
 * colleagues do not have one. Only untracked files are hidden, so a workspace file the team tracks still commits. Never throws.
 */
export function excludeDpekFiles(dir: string): void {
  try {
    const rel = tryGit(dir, ["rev-parse", "--git-path", "info/exclude"]).out.trim();
    if (!rel) return;
    const file = resolve(dir, rel);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const missing = DPEK_INFO_EXCLUDE.filter((l) => !have.has(l));
    if (!missing.length) return;
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`, "utf8");
  } catch {
    // a read-only .git: the pathspec excludes of the commit still keep the .dpek-* files out
  }
}

/** Is there anything to commit? Like isDirty, but ignores untracked build output (__pycache__, node_modules, ...). */
export const hasWorkToCommit = (dir: string): boolean => mustGit(dir, ["status", "--porcelain", "--", ".", ...ARTIFACT_EXCLUDES]) !== "";

export interface RepoState {
  /** Commit of the working tree at the same instant as its status. */
  head?: string;
  root: string;
  /** The common .git folder (shared by all worktrees). */
  commonDir: string;
  branch: string;
  /** Work to commit, like hasWorkToCommit. */
  dirty: boolean;
  /** How many changed and untracked entries `git status` names (one per file, an untracked folder counts once). */
  changed: number;
  /** Commits not on the remote: ahead of the upstream, or (no upstream yet) not on any remote branch, like unpushedCount. */
  unpushed: number;
  /** The comparison reported by Git, valid only for this exact upstream. */
  tracking?: { ref: string; ahead: number; behind: number };
  /** A merge, cherry-pick or revert that is under way here (a rebase has no branch: repoState says so itself). */
  operation?: GitOperation;
}

/**
 * What `dpek status` needs from git in two calls instead of six: `rev-parse --show-toplevel --git-common-dir` and one
 * `status --porcelain=v2 --branch` (branch, upstream, ahead, changes). Only a branch without an upstream needs a third
 * call (`rev-list`) for its unpushed commits.
 */
export function repoState(cwd: string): RepoState {
  const [root, common] = mustGit(cwd, ["rev-parse", "--show-toplevel", "--git-common-dir"]).split(/\r?\n/).map((s) => s.trim());
  const out = mustGit(root, ["status", "--porcelain=v2", "--branch", "--", ".", ...ARTIFACT_EXCLUDES]);
  let head: string | undefined;
  let branch = "";
  let upstream = "";
  let divergence: RegExpExecArray | null = null;
  let changed = 0;
  for (const line of out.split(/\r?\n/)) {
    if (!line) continue;
    if (/^# branch\.oid (?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(line)) head = line.slice(13);
    else if (line.startsWith("# branch.head ")) branch = line.slice(14).trim();
    else if (line.startsWith("# branch.upstream ")) upstream = line.slice(18).trim();
    else if (line.startsWith("# branch.ab ")) divergence = /\+(\d+) -(\d+)$/.exec(line);
    else if (!line.startsWith("#")) changed++;
  }
  if (!branch || branch === "(detached)") throw new DpekError(detachedText(root));
  const tracking = upstream && divergence ? { ref: upstream, ahead: Number(divergence[1]), behind: Number(divergence[2]) } : undefined;
  const unpushed = tracking?.ahead ?? unpushedCount(root);
  const operation = operationAt(root);
  return { root, head, commonDir: isAbsolute(common) ? common : resolve(cwd, common), branch, dirty: changed > 0, changed, unpushed, ...(tracking ? { tracking } : {}), ...(operation ? { operation } : {}) };
}

/** Changes to tracked files only: untracked files (build output, scratch files) never stop `git switch`, which refuses by itself when one would be overwritten. */
export const hasTrackedChanges = (dir: string): boolean => mustGit(dir, ["status", "--porcelain", "--untracked-files=no"]) !== "";

export const refSha = (dir: string, ref: string): string => {
  const r = tryGit(dir, ["rev-parse", "--verify", "--quiet", ref]);
  return r.ok ? r.out.trim() : "";
};

/**
 * In front of a git call whose output holds file names: git then prints a name with letters outside ASCII as it is, not as
 * `"donn\303\251es/x.py"` (a name no file check, `.py` test or scope understands). Per call: a git variable in the environment
 * would stop the reads from the `.git` files (gitFiles.ts).
 */
export const PLAIN_PATHS = ["-c", "core.quotepath=false"];

export interface DiffEntry {
  /** A, C, D, M, R, T (the first letter of git's status; R100 -> R). */
  status: string;
  /** The path after the change (the new name of a rename). */
  path: string;
}

/** Preserve the timestamp so Git still checks files changed in the same second as the index. */
export function copyIndex(dir: string, destination: string): void {
  const index = resolve(dir, mustGit(dir, ["rev-parse", "--git-path", "index"]));
  const st = statSync(index, { throwIfNoEntry: false });
  if (!st) return;
  copyFileSync(index, destination, constants.COPYFILE_FICLONE);
  utimesSync(destination, st.atime, st.mtime);
}

/** Git 2.43 refreshes the index even with optional locks off. Disabling diff.autoRefreshIndex
 * would report stat-only changes in --raw, so let Git refresh a private copy instead. */
function worktreeDiff(dir: string, args: string[]): string {
  const folder = mkdtempSync(resolve(tmpdir(), "dpek-diff-"));
  try {
    const index = join(folder, "index");
    copyIndex(dir, index);
    const r = gitRaw(dir, ["-c", "core.splitIndex=false", ...args], { GIT_INDEX_FILE: index });
    if (r.status !== 0) throw new DpekError(`git diff failed: ${gitErrorLine(r.stderr)}`);
    return r.stdout;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * One `git diff --raw -p -U0` against `range` (a commit, or `--cached`): the patch and the status of every file, where the
 * checks asked git separately for the names, the status and the lines (four or five processes for one diff).
 */
export function diffWithStatus(dir: string, range: string[]): { patch: string; files: DiffEntry[]; nameStatus: string } {
  const args = [...PLAIN_PATHS, "diff", "--no-color", "-U0", "--raw", "-p", ...range];
  const out = range.includes("--cached") || range.includes("--staged") ? tryGit(dir, args).out : worktreeDiff(dir, args);
  const files: DiffEntry[] = [];
  const nameStatus: string[] = [];
  for (const l of out.split("\n")) {
    if (!l.startsWith(":")) {
      if (l.startsWith("diff --git")) break; // the raw lines come first, the patch after them
      continue;
    }
    const [meta, ...paths] = l.split("\t");
    const status = meta.split(" ").pop() ?? "";
    files.push({ status: status.charAt(0), path: paths[paths.length - 1] ?? "" });
    nameStatus.push([status, ...paths].join("\t"));
  }
  const at = out.indexOf("diff --git");
  return { patch: at >= 0 ? out.slice(at) : "", files, nameStatus: nameStatus.join("\n") };
}

export const isAncestor = (dir: string, a: string, b: string): boolean => tryGit(dir, ["merge-base", "--is-ancestor", a, b]).ok;

export interface Worktree {
  path: string;
  head: string;
  branch?: string;
  main: boolean;
}

export function listWorktrees(dir: string): Worktree[] {
  const out = mustGit(dir, ["worktree", "list", "--porcelain"]);
  const res: Worktree[] = [];
  for (const block of out.split(/\n\n+/)) {
    const w: Worktree = { path: "", head: "", main: res.length === 0 };
    for (const l of block.split("\n")) {
      if (l.startsWith("worktree ")) w.path = listedWorktreePath(l.slice(9));
      else if (l.startsWith("HEAD ")) w.head = l.slice(5);
      else if (l.startsWith("branch ")) w.branch = l.slice(7).replace(/^refs\/heads\//, "");
    }
    if (w.path) res.push(w);
  }
  return res;
}

/** Commits of HEAD that no remote-tracking branch has (would be lost with the worktree). */
export const unpushedCount = (dir: string): number => {
  const r = tryGit(dir, ["rev-list", "--count", "HEAD", "--not", "--remotes"]);
  return r.ok ? Number(r.out) || 0 : 0;
};

export const samePath = (a: string, b: string): boolean =>
  a.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() === b.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** `dir` is `folder` or a folder inside it: on a separator, so `api-gateway` is not inside `api`. Slashes and case do not matter. */
export const isInside = (dir: string, folder: string): boolean => {
  const norm = (p: string) => resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const d = norm(dir);
  const f = norm(folder);
  return d === f || d.startsWith(`${f}/`);
};

/**
 * `git worktree prune`, but only when every registration that has lost its folder lost it for real: the parent folder
 * of the worktree exists. A worktree on a drive or share that is not there right now (USB disk, network path, OneDrive
 * offline) must keep its registration, or its folder no longer belongs to any repository when the drive is back.
 * Returns whether prune ran.
 */
export function pruneIfSafe(source: string): boolean {
  const stale = listWorktrees(source).filter((w) => !w.main && w.path && !existsSync(w.path));
  if (!stale.length || stale.some((w) => !existsSync(dirname(w.path)))) return false;
  return tryGit(source, ["worktree", "prune"]).ok;
}
