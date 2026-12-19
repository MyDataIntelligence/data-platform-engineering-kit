import { dirname, resolve } from "node:path";
import { gitFolders } from "./dpekDir.js";
import { mainCloneOf } from "./bareClone.js";
import { findCloneByIdentity, looseName } from "./findClone.js";
import { readLookIn } from "./machineScan.js";
import { findSet } from "./setInfo.js";

/**
 * `--repos "Repo Central",repo-b`: a repository name with spaces, quoted. Two things went wrong with it:
 * - PowerShell hands `"Repo Central",repo-b` to a program as two arguments (`Repo Central` and `repo-b`), so the value of
 *   `--repos` was only the first one, and without a comma in it repoList split it on its spaces: the clone of 'Repo' was
 *   looked for. The arguments that follow such a value and are no flag belong to the list: they are joined with commas.
 * - `--repos "Repo Central"` alone has no comma either. When the whole value is the name of a repository that is here (a
 *   clone next to this one, in the set, or in the folders to look in) it is one name: it gets the comma repoList asks for.
 * A value without spaces, with a comma or with a path is left as it is; so is everything when no `--repos`/`--repo` is given.
 * Files only (the `.git/config` of the folders next to this one), and only for a value with a space in it.
 * @example keepRepoNames(["start", "--repos", "Repo Central", "repo-b"], cwd) // ["start", "--repos", "Repo Central,repo-b"]
 */
export function keepRepoNames(args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const at = args.findIndex((a) => a === "--repos" || a === "--repo");
  if (at < 0 || at + 1 >= args.length) return args;
  let value = args[at + 1];
  if (!/\s/.test(value.trim()) || /[\\/]/.test(value)) return args;
  // what follows a quoted name and is no flag, number or link is the rest of the list the shell cut at its commas
  let end = at + 2;
  const parts = [value];
  while (end < args.length && isName(args[end])) parts.push(args[end++]);
  if (parts.length > 1) value = parts.map((p) => p.replace(/,+$/, "")).join(",");
  else if (!value.includes(",") && isRepoHere(value.trim(), cwd, env)) value = `${value.trim()},`;
  else return args;
  return [...args.slice(0, at + 1), value, ...args.slice(end)];
}

const isName = (a: string): boolean => !a.startsWith("-") && !/^(AB#|!)?\d+$/i.test(a) && !/^https?:\/\//i.test(a) && !/[\\/]/.test(a);

/** Is `name` (the whole value, spaces and all) a repository on this PC: of the set this folder is in, or a clone near it? */
function isRepoHere(name: string, cwd: string, env: NodeJS.ProcessEnv): boolean {
  try {
    const set = findSet(cwd, env);
    if (set?.repos.some((r) => looseName(r.name) === looseName(name))) return true;
    const root = gitFolders(cwd)?.root;
    const main = root ? mainCloneOf(root) : undefined;
    const sources = (set?.repos ?? []).map((r) => mainCloneOf(r.path)).filter((p): p is string => !!p);
    const roots = [...(root ? [dirname(root)] : []), ...(main ? [dirname(main)] : []), ...sources.map((s) => dirname(s)), ...(readLookIn(env) ?? [])].map((r) => resolve(r));
    return !!findCloneByIdentity(name, [...new Set(roots)], [], undefined, { partial: false });
  } catch {
    return false;
  }
}
