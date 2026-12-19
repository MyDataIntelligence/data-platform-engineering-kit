import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { hasRef, originDefaultBranch, remoteUrl } from "./git.js";
import { repoNameOfUrl } from "./repoName.js";
import { loadTeam, teamTargetFor, type TeamConfig } from "./team.js";

/**
 * THE rule for "where does this repository's branch go": the branch a new branch starts from, the target of its pull
 * request, the branch it is compared with and kept up to date with. The same order as the VS Code bar (targetInfo in
 * vscode/src/bar/repoStatus.ts), so the bar and the CLI never name two targets:
 *
 * 1. the flag of this call (--target, --from, --base);
 * 2. team.yaml: the `branches.targets` rule for the branch name, then the repository's `defaultTarget` (the repository's
 *    own file first, then the team's);
 * 3. the target the other repositories of the set go to, when this repository has that branch;
 * 4. the base the set file records for this repository (`repos[].base`, else the set's `base`);
 * 5. `staging` when origin has it: a team that has a staging branch works feature -> staging, whatever origin/HEAD says;
 * 6. origin's default branch (origin/HEAD);
 * 7. `main`.
 *
 * A pull request that exists already wins over all of this (its own target, see prTarget.ts), and for a branch that exists
 * the branch point is looked at between 4 and 5 (baseBranch.ts deriveTarget: a hotfix cut from main goes to main).
 * Local git only, never a fetch.
 */
export type TargetHow = "flag" | "team.yaml" | "set" | "set base" | "staging" | "default branch" | "fallback";

export interface TargetAnswer {
  target: string;
  how: TargetHow;
}

export interface TargetOpts {
  /** --target / --from / --base of this call */
  flag?: string;
  /** the repository's name as team.yaml names it (default: none, only an unnamed single entry of team.yaml fits) */
  repo?: string;
  /** the branch that is made or asked about: a `branches.targets` rule is matched against it */
  branch?: string;
  /** the team file of the place the command runs in, when the repository has none of its own */
  team?: TeamConfig;
  /** the targets the other repositories of the set go to (siblingTargets) */
  siblings?: (string | undefined)[];
  /** the folder of the set this repository is in: its set file may record a base */
  setFolder?: string;
}

const has = (dir: string, branch: string): boolean => hasRef(dir, `refs/remotes/origin/${branch}`) || hasRef(dir, `refs/heads/${branch}`);

/**
 * The repository's name as team.yaml names it: its name on origin (read from .git/config, no process), else the folder's
 * name. The folder of a clone or worktree can be called anything; looked up by it, team.yaml's own entry is missed.
 */
export function repoNameOf(root: string): string {
  let url: string | undefined;
  try {
    url = remoteUrl(root);
  } catch {
    url = undefined;
  }
  return repoNameOfUrl(url) ?? basename(root);
}

/**
 * Steps 5-7: `staging` when origin has that branch, else origin's default branch, else `main`. For every place that has no
 * team.yaml target: a repository whose team works feature -> staging is never measured against main.
 * @example fallbackTarget(dir) // "staging" (origin/staging exists, origin/HEAD is main)
 */
export function fallbackTarget(dir: string): string {
  return fallback(dir).target;
}

function fallback(dir: string): TargetAnswer {
  try {
    if (hasRef(dir, "refs/remotes/origin/staging")) return { target: "staging", how: "staging" };
    const def = originDefaultBranch(dir);
    if (def) return { target: def, how: "default branch" };
  } catch {
    /* no repository here: the plain word */
  }
  return { target: "main", how: "fallback" };
}

/** The base the set file names for a repository (the extension's `.worktree-set.json` or `.dpek-set.json`: `repos[].base`, else the set's `base`). */
export function setBaseOf(setFolder: string | undefined, name: string | undefined): string | undefined {
  if (!setFolder) return undefined;
  for (const file of [".dpek-set.json", ".worktree-set.json"]) {
    try {
      const j = JSON.parse(readFileSync(join(setFolder, file), "utf8").replace(/^﻿/, "")) as { base?: unknown; repos?: { name?: unknown; base?: unknown }[] };
      const own = name ? j.repos?.find((r) => typeof r.name === "string" && r.name.toLowerCase() === name.toLowerCase())?.base : undefined;
      const v = typeof own === "string" && own ? own : typeof j.base === "string" && j.base ? j.base : undefined;
      if (v) return v.replace(/^origin\//, "");
    } catch {
      /* no such set file, or not readable: the next one */
    }
  }
  return undefined;
}

/** The team.yaml target of a repository's branch: its own file first, then the team file of the caller. Never throws. */
export function teamTargetOf(dir: string | undefined, name: string, branch: string | undefined, team: TeamConfig = {}): string | undefined {
  let own: string | undefined;
  try {
    own = dir ? teamTargetFor(loadTeam(dir), name, branch) : undefined;
  } catch {
    own = undefined;
  }
  return own ?? teamTargetFor(team, name, branch);
}

/** The targets the repositories of a set have by team.yaml (their own file, else the team's), for a repository without one. */
export function siblingTargets(dirs: { name: string; dir?: string }[], branchOf: (name: string) => string, team: TeamConfig): string[] {
  const out: string[] = [];
  for (const d of dirs) {
    const t = teamTargetOf(d.dir, d.name, branchOf(d.name), team);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

/**
 * The target of a repository (see the order at the top of this file).
 * @example targetOf(dir, { repo: "repo-b", branch: "feature/1-x" }) // { target: "staging", how: "staging" }
 */
export function targetOf(dir: string, o: TargetOpts = {}): TargetAnswer {
  if (o.flag) return { target: o.flag, how: "flag" };
  const own = teamTargetOf(dir, o.repo ?? "", o.branch, o.team);
  if (own) return { target: own, how: "team.yaml" };
  // a borrowed target only when this repository has that branch
  for (const t of o.siblings ?? []) if (t && has(dir, t)) return { target: t, how: "set" };
  const base = setBaseOf(o.setFolder, o.repo);
  if (base && has(dir, base)) return { target: base, how: "set base" };
  return fallback(dir);
}
