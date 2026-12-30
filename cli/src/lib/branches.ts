import { DpekError } from "./errors.js";
import { mustGit, refSha, tryGit } from "./gitx.js";
import { workItemFromBranch } from "./git.js";
import type { Ctx } from "./context.js";
import { sonarBeforePublish } from "./sonar.js";

/** An existing local or origin branch that belongs to the story (prefers `preferred`). */
export function findStoryBranchName(dir: string, id: number, preferred?: string): string | undefined {
  return findStoryBranchNames(dir, id, preferred)[0];
}

export function findStoryBranchNames(dir: string, id: number, preferred?: string): string[] {
  const refs = tryGit(dir, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"]).out.split("\n").filter(Boolean);
  const names = new Set<string>();
  for (const r of refs) {
    const n = r.replace(/^refs\/heads\//, "").replace(/^refs\/remotes\/origin\//, "");
    if (n === "HEAD") continue;
    if (workItemFromBranch(n) === id) names.add(n);
  }
  const all = [...names];
  return preferred && names.has(preferred) ? [preferred, ...all.filter((n) => n !== preferred)] : all;
}

export interface EnsureResult {
  created: boolean;
  pushed: boolean;
  from: string;
}

/** Creates `branch` locally when it does not exist yet. Never touches the working tree. */
export function ensureLocalBranch(dir: string, branch: string, base: string) {
  const hasLocal = refSha(dir, `refs/heads/${branch}`) !== "";
  const hasRemote = refSha(dir, `refs/remotes/origin/${branch}`) !== "";
  let created = false;
  let from = "";
  if (!hasLocal) {
    if (hasRemote) {
      mustGit(dir, ["branch", "--track", branch, `origin/${branch}`]);
      from = `origin/${branch}`;
    } else {
      from = refSha(dir, `refs/remotes/origin/${base}`) ? `origin/${base}` : base;
      if (!refSha(dir, from)) throw new DpekError(`base branch '${base}' not found in ${dir}; pass --base <branch>`);
      mustGit(dir, ["branch", branch, from]);
      created = true;
    }
  }
  return { created, from, hasRemote };
}

/** A new branch at origin/<base> publishes no code. A reused local branch can have unpublished commits. */
export async function ensureBranch(ctx: Ctx, dir: string, branch: string, base: string): Promise<EnsureResult> {
  const { created, from, hasRemote } = ensureLocalBranch(dir, branch, base);
  if (hasRemote) return { created, pushed: false, from };
  const sourceRef = `refs/heads/${branch}`;
  if (from !== `origin/${base}` && refSha(dir, sourceRef) !== refSha(dir, `refs/remotes/origin/${base}`))
    await sonarBeforePublish(ctx, { root: dir, branch, target: base, sourceRef });
  mustGit(dir, ["push", "--set-upstream", "origin", `${sourceRef}:${sourceRef}`]);
  return { created, pushed: true, from };
}
