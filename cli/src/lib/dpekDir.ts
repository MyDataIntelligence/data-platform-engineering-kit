import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { dpekHome } from "./configHome.js";
import { git } from "./git.js";
import { gitFolders } from "./gitFiles.js";

/** `<git common dir>/dpek`: local state that is never committed (notes, watches, event log). Shared by all worktrees. */
const knownCommon = new Map<string, string>();

/** A caller that already asked git for the common dir (dpek status) saves the extra git call. */
export function rememberCommonDir(root: string, commonDir: string): void {
  knownCommon.set(root, commonDir);
}

export function dpekDir(root: string, ...parts: string[]): string {
  let common = knownCommon.get(root);
  if (common === undefined) {
    common = resolve(root, gitFolders(root)?.commonDir ?? git(root, ["rev-parse", "--git-common-dir"]).trim());
    knownCommon.set(root, common);
  }
  return join(common, "dpek", ...parts);
}

export { gitFolders, headBranch, type GitFolders } from "./gitFiles.js";

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Above this many characters a command's answer is a summary plus the file that holds all of it (it stays in the agent's context otherwise). */
export const LONG_OUTPUT = 4000;

/**
 * The whole text of a long answer in `<git common dir>/dpek/output/<name>` (outside a repository: the dpek home), so the
 * agent reads or searches only the part it needs. Returns the path, or "" when nothing could be written.
 */
export function saveOutput(cwd: string, name: string, text: string): string {
  let dir: string;
  try {
    dir = dpekDir(cwd, "output");
  } catch {
    dir = join(dpekHome(process.env), "output");
  }
  try {
    const file = join(ensureDir(dir), name);
    writeFileSync(file, text, "utf8");
    return file;
  } catch {
    return "";
  }
}
