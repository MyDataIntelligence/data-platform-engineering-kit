import { existsSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { chooseClone, samePath, usedAt as lastUsedOf } from "./cloneChoice.js";
import { remoteOf } from "./machineScan.js";
import { repoNameOfUrl } from "./repoName.js";
import { isCloneDir, mainCloneOf, mainGitDir } from "./bareClone.js";

/** "Repo X", "repo_x" and "repo-x" are the same name: case, spaces, `_` and `-` do not count. */
export const looseName = (s: string): string => s.toLowerCase().replace(/[\s_-]+/g, "");

/** The repository a clone folder belongs to, from its own `.git/config` (a file read, no git process); undefined for a linked worktree or no remote. */
export const cloneRepoName = (dir: string): string | undefined => {
  const hit = memo.get(dir);
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.name;
  const name = repoNameOfUrl(remoteOf(mainGitDir(dir)?.gitDir ?? join(dir, ".git")));
  memo.set(dir, { at: Date.now(), name });
  return name;
};
// one story view asks for many repositories in a row: read each sibling's config once per few seconds, not once per question
const MEMO_MS = 5_000;
const memo = new Map<string, { at: number; name: string | undefined }>();

/** True when `dir` is a git clone whose remote points to the repository `name` (compared loosely). */
export const cloneIsOf = (dir: string, name: string): boolean => {
  const r = cloneRepoName(dir);
  return !!r && looseName(r) === looseName(name);
};

const childDirs = (root: string): string[] => {
  try {
    return readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules").map((e) => join(root, e.name));
  } catch {
    return [];
  }
};

/**
 * Finds the clone of the repository `name` when no folder has exactly that name. THE shared rule of `resolveRepoDirs` and the story branches.
 * Looks in `roots` (the folders next to the current repository, then the folders to look in; each root itself and its direct children) and in
 * `known` (clones already known, such as preferred ones). First by identity (the remote points to the repository `name`), then by a loose
 * comparison of the folder name. Several candidates: the rule of `chooseClone` (preferred, last used, first root, shortest path).
 * Nothing with that whole name: the only repository whose name holds it (partialClone).
 */
export function findCloneByIdentity(name: string, roots: string[], known: string[] = [], preferred?: string, o: { /** false: only the whole name, never a part of it */ partial?: boolean } = {}): string | undefined {
  const cands: { path: string; lastUsed: number; rank: number; byRemote: boolean }[] = [];
  const seen = new Set<string>();
  const seenDirs = new Set<string>();
  const add = (dir: string, rank: number) => {
    const key = resolve(dir).toLowerCase();
    if (seen.has(key) || !isCloneDir(dir)) return;
    seen.add(key);
    seenDirs.add(dir);
    const byRemote = cloneIsOf(dir, name);
    const byFolder = looseName(basename(dir) ?? "") === looseName(name);
    if (byRemote || byFolder) cands.push({ path: resolve(dir), lastUsed: lastUsedOf(dir), rank, byRemote });
  };
  roots.forEach((r, i) => {
    add(r, i);
    for (const d of childDirs(r)) add(d, i);
  });
  known.forEach((d) => add(d, roots.length));
  const tier = cands.some((c) => c.byRemote) ? cands.filter((c) => c.byRemote) : cands;
  if (!tier.length) return o.partial === false ? undefined : partialClone(name, [...seenDirs]);
  return chooseClone(tier, preferred && tier.some((c) => samePath(c.path, preferred)) ? preferred : undefined);
}

/**
 * A name that is only a part of the repository's name ("repocentral" for the repository "Repo Central Platform", whose clone
 * is the folder repo_central_platform): the clone whose repository name or folder name holds it, compared loosely. Only when
 * exactly ONE repository fits (its clone and its worktrees count as one); two that fit is no answer, never a guess.
 * A part shorter than 4 characters fits too much and is not tried.
 */
function partialClone(name: string, dirs: string[]): string | undefined {
  const part = looseName(name);
  if (part.length < 4) return undefined;
  const byRepo = new Map<string, string>();
  for (const dir of dirs) {
    const main = mainCloneOf(dir) ?? dir;
    const names = [cloneRepoName(main) ?? "", basename(main), basename(dir)].map(looseName);
    if (names.some((n) => n.includes(part))) byRepo.set(resolve(main).toLowerCase(), isCloneDir(main) ? resolve(main) : resolve(dir));
  }
  return byRepo.size === 1 ? [...byRepo.values()][0] : undefined;
}

/**
 * One of `items` by a name the user typed: the same name ignoring case, spaces, `-` and `_`; else the only item whose name
 * holds what was typed (at least 4 characters). undefined: nothing fits, or more than one does.
 * @example matchLoosely([{ n: "repo_central_platform" }, { n: "repo-b" }], "Repo Central", (x) => [x.n]) // the first
 */
export function matchLoosely<T>(items: T[], name: string, namesOf: (item: T) => string[]): T | undefined {
  const want = looseName(name);
  if (!want) return undefined;
  const same = items.filter((i) => namesOf(i).some((n) => looseName(n) === want));
  if (same.length) return same.length === 1 ? same[0] : undefined;
  const part = want.length >= 4 ? items.filter((i) => namesOf(i).some((n) => looseName(n).includes(want))) : [];
  return part.length === 1 ? part[0] : undefined;
}

/** The sentence when no clone is found: what to do, with the exact command (it is remembered). */
export const cloneNotFoundMessage = (name: string, where: string): string =>
  `can't find the clone of '${name}' next to ${where}; point dpek to its folder once with: dpek repos prefer "${name}" <folder> (dpek remembers it), or set repositories[].path in team.yaml`;
