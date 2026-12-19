import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { gitFolders } from "./gitFiles.js";

/**
 * A git operation that is under way in a work tree (a merge, rebase, cherry-pick or revert that stopped on a conflict), read
 * from the files git keeps for it: no process. dpek's own flows abort on a conflict, so this state comes from a plain
 * `git merge`, `git pull`, `git rebase` or an editor's sync.
 */
export interface GitOperation {
  op: "merge" | "rebase" | "cherry-pick" | "revert";
  /** the branch a rebase is moving (HEAD is on no branch meanwhile) */
  branch?: string;
}

/** The operation under way in the work tree whose own git folder is `gitDir`; undefined when none. */
export function operationInProgress(gitDir: string): GitOperation | undefined {
  for (const dir of ["rebase-merge", "rebase-apply"]) {
    // rebase-apply with `applying` is `git am`, not a rebase
    if (!existsSync(join(gitDir, dir)) || existsSync(join(gitDir, dir, "applying"))) continue;
    let branch = "";
    try {
      branch = readFileSync(join(gitDir, dir, "head-name"), "utf8").trim();
    } catch {
      /* the name is only for the message */
    }
    return { op: "rebase", ...(branch.startsWith("refs/heads/") ? { branch: branch.slice("refs/heads/".length) } : {}) };
  }
  if (existsSync(join(gitDir, "MERGE_HEAD"))) return { op: "merge" };
  if (existsSync(join(gitDir, "CHERRY_PICK_HEAD"))) return { op: "cherry-pick" };
  if (existsSync(join(gitDir, "REVERT_HEAD"))) return { op: "revert" };
  return undefined;
}

/** The operation under way in the work tree `cwd` is in. */
export function operationAt(cwd: string): GitOperation | undefined {
  const f = gitFolders(cwd, {});
  return f ? operationInProgress(f.gitDir) : undefined;
}

/** How a merge ends once its conflicts are resolved: `commit` (dpek commit), on a protected branch git's own commit (dpek commit refuses there). */
export function mergeEnd(onProtected: boolean, commit = "dpek commit (it commits the merge)"): string {
  return onProtected ? "then git commit --no-edit (dpek commit does not commit on a protected branch), or git merge --abort to go back" : `then ${commit}, or git merge --abort to go back`;
}

/** How the operation ends: the next step for the user or the agent, in one sentence. */
export function operationNextStep(o: GitOperation, onProtected = false): string {
  const what = `a ${o.op}${o.branch ? ` of ${o.branch}` : ""} is in progress: resolve any conflicts (git status names them)`;
  return o.op === "merge" ? `${what}, ${mergeEnd(onProtected)}` : `${what}, git add them, then git ${o.op} --continue, or git ${o.op} --abort to go back`;
}

/** Why HEAD is on no branch: a rebase under way (and how it ends), else a detached checkout. */
export function detachedText(cwd: string): string {
  const o = operationAt(cwd);
  return o?.op === "rebase" ? operationNextStep(o) : "detached HEAD; check out a branch first";
}

/** The files git named as conflicted when the merge stopped (the `Conflicts:` list in MERGE_MSG); they stay listed after `git add`. */
export function conflictsOfMerge(gitDir: string): string[] {
  let text = "";
  try {
    text = readFileSync(join(gitDir, "MERGE_MSG"), "utf8");
  } catch {
    return [];
  }
  const at = text.search(/^#? ?Conflicts:\s*$/m);
  if (at < 0) return [];
  return text
    .slice(at)
    .split(/\r?\n/)
    .slice(1)
    .map((l) => /^#?\t(.+)$/.exec(l)?.[1].trim() ?? "")
    .filter(Boolean);
}

/** Is the file there and text (no NUL byte in its first 8 KB, as git decides)? A conflict in any other file has no markers. */
export function isTextFile(file: string): boolean {
  try {
    const fd = openSync(file, "r");
    try {
      const head = Buffer.alloc(8000);
      return !head.subarray(0, readSync(fd, head, 0, head.length, 0)).includes(0);
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** Does the file still hold the markers of a conflict (a `<<<<<<< ` line and a `>>>>>>> ` line)? A missing or huge file: no. */
export function holdsConflictMarkers(file: string): boolean {
  try {
    if (statSync(file).size > 8 * 1024 * 1024) return false;
    const text = readFileSync(file, "utf8");
    return /^<{7} /m.test(text) && /^>{7} /m.test(text);
  } catch {
    return false;
  }
}

/** The files of a staged diff whose added lines hold both markers: a conflict nobody resolved (git stash pop, git checkout -m). */
export function addedConflictMarkers(patch: string): string[] {
  const out: string[] = [];
  for (const block of patch.split(/^diff --git /m).slice(1)) {
    if (/^\+<{7} /m.test(block) && /^\+>{7} /m.test(block)) out.push(/^\+\+\+ b\/(.+?)\t?$/m.exec(block)?.[1] ?? block.split("\n")[0]);
  }
  return out;
}
