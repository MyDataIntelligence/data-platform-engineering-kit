import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freshBranchRef, freshRefSha } from "./git.js";
import { ARTIFACT_EXCLUDES, copyIndex } from "./gitx.js";
import { spawnSync } from "./proc.js";

/** Keep the same temporary index for selection and the final check. The runner never receives it. */
export function withTestIndex<T>(run: (file: string) => T): T {
  // unique per call: test workers share one process id and can start in the same millisecond
  const idx = join(tmpdir(), `dpek-tree-${process.pid}-${randomUUID()}.idx`);
  try {
    return run(idx);
  } finally {
    rmSync(idx, { force: true });
  }
}

/**
 * The git tree of the work as it is now (committed, staged, unstaged and new files; build output left out like dpek commit
 * does): a copy of the index takes the changes, so only changed files are hashed. Equal trees mean equal work. "" on error.
 */
export function workTree(root: string, idx?: string): string {
  if (!idx) return withTestIndex(path => workTree(root, path));
  try {
    copyIndex(root, idx);
    const env = { ...process.env, GIT_INDEX_FILE: idx };
    const g = (args: string[]) => spawnSync("git", args, { cwd: root, env, encoding: "utf8" });
    if (!existsSync(idx) && g(["read-tree", "HEAD"]).status !== 0) return "";
    if (g(["add", "-A", "--", ".", ...ARTIFACT_EXCLUDES]).status !== 0) return "";
    const r = g(["write-tree"]);
    return r.status === 0 ? r.stdout.trim() : "";
  } catch {
    return "";
  }
}

/** A deferred start or a completed run can only attest to the checkout that was selected. */
export function sameTestTree(root: string, expected: { tree: string; head: string; branch: string }, index?: string): boolean {
  try {
    if (!expected.tree || freshRefSha(root, "HEAD") !== expected.head ||
        freshBranchRef(root) !== (expected.branch ? `refs/heads/${expected.branch}` : undefined)) return false;
    // The foreground index contains every selected change. Look for edits, deletions and new files
    // against it in one process. A detached job has no such index. Rehash on uncertainty (e.g. a touch).
    if (index && existsSync(index)) {
      const check = spawnSync("git", ["ls-files", "-z", "--modified", "--deleted", "--others", "--exclude-standard",
        "--", ".", ...ARTIFACT_EXCLUDES], { cwd: root, env: { ...process.env, GIT_INDEX_FILE: index }, encoding: "utf8" });
      if (check.status === 0 && check.stdout === "") return true;
    }
    return workTree(root) === expected.tree;
  } catch {
    return false;
  }
}
