import { spawnSync } from "./proc.js";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { findSet } from "./setInfo.js";
import { gitErrorLine } from "./gitError.js";

/**
 * A worktree whose link is gone: its `.git` file names `<clone>/.git/worktrees/<name>`, and that folder is no longer there
 * (pruned, a clone that was moved or cleaned). git then says "not a git repository" for a folder full of work. dpek makes
 * the link again instead of giving up: the user's files are never moved or overwritten, local changes stay changes.
 */

export interface BrokenWorktree {
  /** the worktree folder (where the `.git` file is) */
  root: string;
  /** the folder the `.git` file names, gone */
  gitDir: string;
  /** the clone it belongs to (its `.git` folder exists) */
  source: string;
}

const run = (cwd: string, args: string[]) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: r.status === 0 && !r.error, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};

/** A link folder that holds only dpek's own files (its journal, written after the link was lost) is no link of git. */
function onlyDpekFiles(dir: string): boolean {
  try {
    return readdirSync(dir).every((f) => f === "dpek");
  } catch {
    return false;
  }
}

/** The broken worktree `cwd` is in, or undefined (a healthy one, a normal clone, no repository, a clone that is gone too). */
export function brokenWorktree(cwd: string): BrokenWorktree | undefined {
  for (let d = resolve(cwd), i = 0; i < 40; i++, d = dirname(d)) {
    const dot = join(d, ".git");
    if (existsSync(dot)) {
      let text: string;
      try {
        text = readFileSync(dot, "utf8");
      } catch {
        return undefined; // a .git folder: a normal clone
      }
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(text);
      if (!m) return undefined;
      const gitDir = resolve(d, m[1]);
      if (existsSync(gitDir) && !onlyDpekFiles(gitDir)) return undefined;
      const w = /^(.*[\\/]\.git)[\\/]worktrees[\\/][^\\/]+$/.exec(gitDir);
      if (!w || !existsSync(join(w[1], "HEAD"))) return undefined;
      return { root: d, gitDir, source: dirname(w[1]) };
    }
    if (dirname(d) === d) return undefined;
  }
  return undefined;
}

/** The branch the worktree was on: the set file says it; else the one branch of the clone whose name ends in the folder's name. */
function branchOf(b: BrokenWorktree, setBranch?: string): string | undefined {
  if (setBranch) return setBranch;
  const name = basename(b.root).replace(/--.*$/, "");
  const refs = run(b.source, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"]).out.split(/\r?\n/).filter(Boolean);
  const names = [...new Set(refs.map((r) => r.replace(/^refs\/heads\//, "").replace(/^refs\/remotes\/origin\//, "")).filter((n) => n !== "HEAD" && (n === name || n.endsWith(`/${name}`))))];
  return names.length === 1 ? names[0] : undefined;
}

/** A worktree's registration in its clone as git writes it: forward slashes (git strips only a trailing "/.git" from it). */
const registration = (root: string): string => `${join(root, ".git").replace(/\\/g, "/")}\n`;

/**
 * A path from `git worktree list`. One an earlier repair registered with backslashes is listed as `<folder>\.git`, and git can
 * then neither remove nor repair it: the folder is returned and the registration written again in git's form.
 */
export function listedWorktreePath(listed: string): string {
  const folder = /^(.+)\\\.git$/.exec(listed)?.[1];
  if (!folder) return listed;
  try {
    const admin = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(folder, ".git"), "utf8"))?.[1];
    const file = admin ? join(resolve(folder, admin), "gitdir") : "";
    if (file && readFileSync(file, "utf8").trim() === listed) writeFileSync(file, registration(folder), "utf8");
  } catch {
    /* the worktree or its registration cannot be read: listed as its folder all the same */
  }
  return folder;
}

export interface HealResult {
  ok: boolean;
  line: string;
}

/**
 * Makes the link again. First `git worktree repair` (a moved clone or folder); else a new link on the same branch with
 * `worktree add --no-checkout` next to it, its `.git` file put in place and the index set to the branch (`git reset`): the
 * files in the folder are untouched, so local changes show as changes. Never throws.
 */
export function healWorktree(cwd: string, setBranch?: string): HealResult | undefined {
  const b = brokenWorktree(cwd);
  if (!b) return undefined;
  try {
    // dpek's own files where the link was: git would take that folder for the link (repair writes into it, prune keeps it)
    if (existsSync(b.gitDir)) rmSync(b.gitDir, { recursive: true, force: true });
    run(b.source, ["worktree", "repair", b.root]);
    if (run(b.root, ["rev-parse", "--git-dir"]).ok) return { ok: true, line: `worktree link repaired: ${b.root} (git worktree repair; your files were not touched)` };
    const branch = branchOf(b, setBranch);
    if (!branch) return { ok: false, line: `the worktree ${b.root} lost its link to ${b.source} and its branch is not clear; open it again: dpek worktree open --repos ${basename(b.source)} --branch <branch> (your files stay where they are)` };
    run(b.source, ["worktree", "prune"]);
    const tmp = `${b.root}.dpek-relink`;
    if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true });
    const add = run(b.source, ["worktree", "add", "--no-checkout", tmp, branch]);
    if (!add.ok) return { ok: false, line: `the worktree ${b.root} lost its link to ${b.source}; making it again on ${branch} failed: ${gitErrorLine(add.err)} (your files were not touched)` };
    const tmpGit = readFileSync(join(tmp, ".git"), "utf8");
    const admin = resolve(tmp, /^gitdir:\s*(.+?)\s*$/m.exec(tmpGit)![1]);
    // Windows refuses to overwrite a hidden file (git hides .git): remove it, then write it
    rmSync(join(b.root, ".git"), { force: true });
    writeFileSync(join(b.root, ".git"), `gitdir: ${admin}\n`, "utf8");
    writeFileSync(join(admin, "gitdir"), registration(b.root), "utf8");
    rmSync(tmp, { recursive: true, force: true });
    // the index from the branch; the working files stay as they are (local changes stay changes)
    run(b.root, ["reset", "--quiet"]);
    const ok = run(b.root, ["rev-parse", "--git-dir"]).ok;
    const changed = ok ? run(b.root, ["status", "--porcelain"]).out.split(/\r?\n/).filter(Boolean).length : 0;
    return ok
      ? { ok: true, line: `worktree link repaired: ${b.root} is on ${branch} again (its link to ${b.source} was gone; your files were not touched${changed ? `, ${changed} local change(s) kept` : ""})` }
      : { ok: false, line: `the worktree ${b.root} lost its link to ${b.source}; repairing it did not work (your files were not touched)` };
  } catch (e) {
    return { ok: false, line: `the worktree ${b.root} lost its link to ${b.source}; repairing it failed: ${(e as Error).message.split("\n")[0]} (your files were not touched)` };
  }
}

/** The repair of the worktree `cwd` is in, with the branch its set file names; undefined when nothing is broken. */
export function healHere(cwd: string): HealResult | undefined {
  const b = brokenWorktree(cwd);
  if (!b) return undefined;
  // the branch of this folder in its set file, when dpek made the set
  let setBranch: string | undefined;
  try {
    setBranch = findSet(b.root)?.repos.find((r) => resolve(r.path).toLowerCase() === b.root.toLowerCase())?.branch;
  } catch {
    setBranch = undefined;
  }
  return healWorktree(cwd, setBranch);
}

/** Once per process: the heal line goes to stderr (an agent reads it), the command goes on. */
let told = false;
export function healOnce(cwd: string): boolean {
  const r = healHere(cwd);
  if (!r) return false;
  if (!told) process.stderr.write(`dpek: ${r.line}\n`);
  told = true;
  return r.ok;
}
