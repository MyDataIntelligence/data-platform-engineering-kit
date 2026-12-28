import { spawnSync } from "./proc.js";
import { healOnce } from "./worktreeHeal.js";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DpekError } from "./errors.js";
import { gitGate } from "./trace.js";
import { detachedText } from "./gitOperation.js";
import { answerFromFiles, gitFolders } from "./gitFiles.js";
import { gitErrorLine, gitStartError } from "./gitError.js";

/** Runs git; throws with the cause in git's error output (gitErrorLine) unless `allowFail`. Fixed answers are remembered per command (gitMemo.ts). */
export function git(cwd: string, args: string[], opts: { allowFail?: boolean } = {}): string {
  if (gitGate(cwd, args)) return "";
  let r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new DpekError(gitStartError(cwd, r.error));
  // a worktree whose link to its clone is gone: made again (files untouched), then the same call once more
  if (r.status !== 0 && /not a git repository/i.test(r.stderr || "") && healOnce(cwd)) r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    if (opts.allowFail) return "";
    throw new DpekError(`git ${args.join(" ")} failed: ${gitErrorLine(r.stderr || "")}${bareHint(cwd, r.stderr || "")}`);
  }
  return r.stdout.replace(/\r\n/g, "\n").trimEnd();
}

export function remoteUrl(cwd: string, remote = "origin"): string {
  // raw config value: `git remote get-url` would expand insteadOf rewrites
  const url = git(cwd, ["config", "--get", `remote.${remote}.url`], { allowFail: true }).trim();
  if (!url) throw new DpekError(`no git remote '${remote}' here; run inside a clone of the Azure DevOps repository`);
  return url;
}

export function currentBranch(cwd: string): string {
  const b = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (b === "HEAD") throw new DpekError(detachedText(cwd));
  return b;
}

export function repoRoot(cwd: string): string {
  return git(cwd, ["rev-parse", "--show-toplevel"]).trim();
}

/** origin's default branch name from origin/HEAD, or "" when unknown. */
export function originDefaultBranch(cwd: string): string {
  const ref = git(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { allowFail: true }).trim();
  return ref.replace(/^origin\//, "");
}

export function hasRef(cwd: string, ref: string): boolean {
  return git(cwd, ["rev-parse", "--verify", "--quiet", ref], { allowFail: true }).trim() !== "";
}

/** Resolve an object id now, bypassing the command's volatile memo. A normal loose/packed ref takes no child process. */
export function freshRefSha(cwd: string, ref: string): string | undefined {
  const args = ["rev-parse", "--verify", "--quiet", ref];
  const local = process.env.DPEK_GIT_FROM_FILES === "0" ? undefined : answerFromFiles(cwd, args, process.env, true);
  // An explicit environment prevents proc.ts from serving a remembered answer when Git itself is needed.
  const result = local ?? spawnSync("git", args, { cwd, encoding: "utf8", env: process.env });
  if ("error" in result && result.error) throw new DpekError(gitStartError(cwd, result.error));
  const sha = result.status === 0 ? result.stdout.trim() : "";
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha) ? sha : undefined;
}

/** Full local source for a write. --abbrev-ref HEAD can return heads/topic when a tag has the same name.
 * Bypass the volatile command cache, just like freshRefSha, both before and after a network read. */
export function freshBranchRef(cwd: string): string | undefined {
  const local = process.env.DPEK_GIT_FROM_FILES === "0" ? undefined :
    answerFromFiles(cwd, ["branch", "--show-current"], process.env, true);
  if (local?.status === 0) {
    const branch = local.stdout.trimEnd();
    return branch ? `refs/heads/${branch}` : undefined;
  }
  const ref = gitRaw(cwd, ["symbolic-ref", "--quiet", "HEAD"], {});
  return ref.status === 0 && ref.stdout.startsWith("refs/heads/") ? ref.stdout : undefined;
}

/** Object reads may be shared across phases only in a normal complete repository. A shallow boundary, graft or
 * replacement ref can change a tree or ancestry even when HEAD and the target object ids have not moved. */
export function canReuseGitObjects(cwd: string): boolean {
  const folders = gitFolders(cwd);
  if (!folders || process.env.GIT_REPLACE_REF_BASE || process.env.GIT_GRAFT_FILE || process.env.GIT_SHALLOW_FILE
    || answerFromFiles(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"], process.env, true)?.status !== 0) return false;
  const { commonDir, gitDir } = folders;
  if (existsSync(join(commonDir, "shallow")) || existsSync(join(gitDir, "shallow"))
    || existsSync(join(commonDir, "info", "grafts")) || existsSync(join(commonDir, "refs", "replace"))) return false;
  try {
    return !/ refs\/replace\//.test(readFileSync(join(commonDir, "packed-refs"), "utf8"));
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT";
  }
}

export function mergeBase(cwd: string, target: string): string {
  const ref = hasRef(cwd, `origin/${target}`) ? `origin/${target}` : target;
  return git(cwd, ["merge-base", "HEAD", ref], { allowFail: true }).trim();
}

export interface CommitInfo {
  sha: string;
  subject: string;
}

/** Commits on HEAD since the merge-base with the target, oldest first. */
export function commitsSince(cwd: string, base: string): CommitInfo[] {
  if (!base) return [];
  const out = git(cwd, ["log", "--reverse", "--format=%h%x09%s", `${base}..HEAD`], { allowFail: true });
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, ...rest] = l.split("\t");
      return { sha, subject: rest.join("\t") };
    });
}

/** "5 files changed, +71 -0" for the changes since `base`; undefined when there are none. */
export function diffSummary(cwd: string, base: string): string | undefined {
  if (!base) return undefined;
  const out = git(cwd, ["diff", "--numstat", base, "HEAD"], { allowFail: true }).split("\n").filter(Boolean);
  if (!out.length) return undefined;
  let add = 0;
  let del = 0;
  for (const l of out) {
    const [a, d] = l.split("\t");
    add += Number(a) || 0;
    del += Number(d) || 0;
  }
  return `${out.length} file${out.length === 1 ? "" : "s"} changed, +${add} -${del}`;
}

/** File content at origin/<branch> (falls back to local branch), or undefined. */
export function showFile(cwd: string, branch: string, path: string): string | undefined {
  for (const ref of [`origin/${branch}`, branch]) {
    if (!hasRef(cwd, ref)) continue;
    const r = spawnSync("git", ["show", `${ref}:${path}`], { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (r.status === 0) return r.stdout.replace(/^﻿/, "");
  }
  return undefined;
}

/** All file paths at origin/<branch> (falls back to the local branch), or undefined when neither exists. One git process. */
export function listRefFiles(cwd: string, branch: string): string[] | undefined {
  for (const ref of [`origin/${branch}`, branch]) {
    if (!hasRef(cwd, ref)) continue;
    const r = spawnSync("git", ["ls-tree", "-r", "--name-only", ref], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (r.status === 0) return r.stdout.split("\n").filter(Boolean);
  }
  return undefined;
}

/**
 * Where origin's branch was at the last push or fetch: `refs/remotes/origin/<branch>`, which git keeps itself. Asking origin
 * (`git ls-remote`) for it was a network call before every push: on the work laptop about 30 processes with the credential
 * manager. When origin moved since, the push says so (rejected, fetch first), as it would after a stale ls-remote.
 */
export const originSha = (cwd: string, branch: string): string => git(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], { allowFail: true }).trim();

/** Align a local branch with an existing tracking ref. No transport or pre-push hook is needed. */
export const trackOrigin = (branch: string): string[] => ["branch", `--set-upstream-to=refs/remotes/origin/${branch}`, "--", branch];

/** Push the branch when origin does not have it or is behind. Returns true if a push happened. */
export function pushIfNeeded(cwd: string, branch: string, noVerify = false): boolean {
  const remoteSha = originSha(cwd, branch);
  const local = git(cwd, ["rev-parse", "HEAD"]).trim();
  if (remoteSha === local) {
    // already on origin (a push before, from another tool): still make origin/<branch> the upstream, or the branch keeps
    // tracking its base (origin/main) and every editor shows its commits as "1 to push" after the pull request is made
    const upstream = git(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], { allowFail: true }).trim();
    if (upstream !== `origin/${branch}`) git(cwd, trackOrigin(branch));
    return false;
  }
  git(cwd, ["push", ...(noVerify ? ["--no-verify"] : []), "--set-upstream", "origin", `HEAD:refs/heads/${branch}`]);
  return true;
}

/** Work item id from branch names like feature/1234-slug, bugfix/1234_x, 1234-x. */
export function workItemFromBranch(branch: string): number | undefined {
  const m = /(?:^|\/)(\d{1,9})(?=[-_/]|$)/.exec(branch);
  return m ? Number(m[1]) : undefined;
}

export interface GitResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** Run git and return the exit status instead of throwing. */
export function gitRaw(cwd: string, args: string[], env?: Record<string, string>): GitResult {
  if (gitGate(cwd, args)) return { status: 0, stdout: "", stderr: "" };
  const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: env ? { ...process.env, ...env } : undefined });
  if (r.error) throw new DpekError(gitStartError(cwd, r.error));
  const stderr = (r.stderr || "").trim();
  return { status: r.status ?? 1, stdout: r.stdout.split("\r\n").join("\n").trimEnd(), stderr: r.status ? stderr + bareHint(cwd, stderr) : stderr };
}

export const NOT_A_WORK_TREE = "must be run in a work tree";

/**
 * Said after "must be run in a work tree" when the folder is a normal clone (own `.git` folder with an index) whose shared
 * config says `core.bare = true`: a git process that inherited GIT_DIR from a hook of a linked worktree wrote it. dpek does
 * not repair it by itself; the sentence names the one command that does.
 */
export function bareHint(cwd: string, stderr: string): string {
  if (!stderr.includes(NOT_A_WORK_TREE)) return "";
  try {
    const dotGit = join(cwd, ".git");
    if (!existsSync(join(dotGit, "index")) || !existsSync(join(dotGit, "config"))) return "";
    const r = spawnSync("git", ["-C", cwd, "config", "core.bare"], { encoding: "utf8" });
    if (r.status !== 0 || String(r.stdout).trim() !== "true") return "";
    return ` (this clone has work files but its config says core.bare = true, usually written by a git process that ran inside a worktree hook; repair it with: git -C "${cwd}" config core.bare false)`;
  } catch {
    return "";
  }
}

/** Run `fn` inside a throw-away detached worktree at `ref`; the user's checkout is never touched. */
export async function withTempWorktree<T>(root: string, ref: string, fn: (dir: string) => Promise<T> | T, prune = true): Promise<T> {
  const dir = join(mkdtempSync(join(tmpdir(), "dpek-wt-")), "wt");
  try {
    git(root, ["worktree", "add", "--detach", dir, ref]);
    return await fn(dir);
  } finally {
    gitRaw(root, ["worktree", "remove", "--force", dir]);
    try {
      rmSync(join(dir, ".."), { recursive: true, force: true });
    } catch {
      /* best effort */
    }
    if (prune) gitRaw(root, ["worktree", "prune"]);
  }
}

/** Fetch one branch of origin into refs/remotes/origin/<branch>. Returns false when origin has no such branch. */
export function fetchBranch(root: string, branch: string): boolean {
  return gitRaw(root, ["fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]).status === 0;
}
