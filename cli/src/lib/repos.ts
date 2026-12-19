import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { AdoClient, parseRemote } from "./ado.js";
import { makeAuth } from "./auth.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { remoteUrl } from "./git.js";
import { mustGit, refSha, tryGit } from "./gitx.js";
import type { TeamConfig } from "./team.js";
import { findStoryBranchName } from "./branches.js";
import { samePath } from "./cloneChoice.js";
import { readLookIn, remoteOf, remoteOfFolder } from "./machineScan.js";
import { repoNameOfUrl } from "./repoName.js";
import { readPreferredClones } from "./repoPicker.js";
import { cloneNotFoundMessage, cloneRepoName, findCloneByIdentity, looseName } from "./findClone.js";
import { isCloneDir, mainCloneOf, mainGitDir } from "./bareClone.js";
import { clientReadsFor } from "./prTarget.js";

export interface RepoDir {
  name: string;
  dir: string;
}

export function clientForDir(ctx: Ctx, dir: string): AdoClient {
  const remote = parseRemote(remoteUrl(dir));
  const client = new AdoClient(remote, makeAuth({ env: ctx.env, exec: ctx.exec, cacheFile: ctx.tokenCache }), ctx.fetch);
  // the open pull request of a branch read through this client is remembered in that clone (prTarget.ts)
  clientReadsFor(client, dir);
  return client;
}

/**
 * Finds the local clones of `names`: sibling folders of the current repository, or folders under `roots`.
 * A name may be a repository name, a folder name or an alias from team.yaml. A folder (absolute path of a clone) is used as given and
 * named by its remote. When a clone was preferred (`dpek repos prefer`), a name resolves to that clone: the same rule as the extension's list.
 */
export function resolveRepoDirs(names: string[], currentRoot: string, team: TeamConfig, roots: string[] = [], env: NodeJS.ProcessEnv = process.env): RepoDir[] {
  const prefer = readPreferredClones(env);
  // a worktree (of a bare clone, in its own folder) counts with its main clone: that one and its siblings are searched too
  const main = mainCloneOf(currentRoot);
  const searchRoots = [...roots.map((r) => resolve(r)), dirname(currentRoot), ...(main ? [dirname(main)] : [])];
  const aliasOf = (n: string): string[] => {
    // a name or alias of team.yaml, compared loosely (case, spaces, - and _ do not count)
    const hit = (team.repositories ?? []).find((r) => looseName(r.name ?? "") === looseName(n) || (r as { aliases?: string[] }).aliases?.some((a) => looseName(a) === looseName(n)));
    return hit?.name ? [n, hit.name] : [n];
  };
  const out: RepoDir[] = [];
  for (const n of names) {
    if (isAbsolute(n) || /^[A-Za-z]:[\\/]/.test(n)) {
      if (!isCloneDir(n)) throw new DpekError(`${n} is not a git clone`);
      out.push({ name: repoNameOfUrl(remoteOf(mainGitDir(resolve(n))?.gitDir ?? join(resolve(n), ".git"))) ?? basename(n), dir: resolve(n) });
      continue;
    }
    const pref = Object.keys(prefer).find((p) => p.toLowerCase() === n.toLowerCase());
    if (pref && isCloneDir(prefer[pref]) && !samePath(prefer[pref], currentRoot)) {
      out.push({ name: n, dir: resolve(prefer[pref]) });
      continue;
    }
    if (basename(currentRoot).toLowerCase() === n.toLowerCase() || (main && looseName(repoNameOfUrl(remoteOfFolder(currentRoot)) ?? "") === looseName(n))) {
      out.push({ name: n, dir: currentRoot });
      continue;
    }
    let found: string | undefined;
    // team.yaml repositories[].path (absolute or relative to this repository) wins over the sibling search
    for (const cand of aliasOf(n)) {
      const hit = (team.repositories ?? []).find((r) => r.name?.toLowerCase() === cand.toLowerCase()) as { path?: string } | undefined;
      const d = hit?.path ? resolve(currentRoot, hit.path) : undefined;
      if (d && isCloneDir(d)) {
        found = d;
        break;
      }
    }
    for (const cand of found ? [] : aliasOf(n)) {
      for (const r of searchRoots) {
        const d = join(r, cand);
        if (isCloneDir(d)) {
          found = d;
          break;
        }
      }
      if (found) break;
    }
    // no folder with exactly that name: the clone whose remote is that repository, then a loose folder-name match (Repo X = repo_x)
    if (!found) {
      const names = aliasOf(n);
      const lookIn = (readLookIn(env) ?? []).map((r) => resolve(r));
      const known = [currentRoot, ...(main ? [main] : []), ...Object.values(prefer)];
      for (const cand of names) {
        found = findCloneByIdentity(cand, [...searchRoots, ...lookIn], known);
        if (found) break;
      }
    }
    if (!found) throw new DpekError(cloneNotFoundMessage(n, currentRoot));
    out.push({ name: nameOfFound(n, found), dir: found });
  }
  return out;
}

/**
 * The name a found clone goes by: what was typed when that is the clone's folder name or its repository's name (case, spaces,
 * `-` and `_` do not count); typed only in part ("repocentral" for the repository repo_central_platform): the repository's
 * real name, so a set, a worktree folder and team.yaml do not get a name that is no repository.
 */
function nameOfFound(typed: string, found: string): string {
  const repo = cloneRepoName(mainCloneOf(found) ?? found);
  const folder = basename(mainCloneOf(found) ?? found);
  const same = (a: string | undefined) => !!a && looseName(a) === looseName(typed);
  return same(folder) || same(basename(found)) || same(repo) ? typed : (repo ?? folder);
}

export function fetchOrigin(dir: string): void {
  tryGit(dir, ["fetch", "--quiet", "--prune", "origin"]);
}

export { findStoryBranchName, mustGit, refSha };
