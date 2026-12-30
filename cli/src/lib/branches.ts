import { DpekError } from "./errors.js";
import { mustGit, refSha, tryGit } from "./gitx.js";
import { freshRefSha, trackOrigin, workItemFromBranch } from "./git.js";
import { bindOrigin, checkPrPushTarget } from "./prPushTarget.js";
import { trace } from "./trace.js";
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
export function ensureLocalBranch(dir: string, branch: string, base: string, options?: { baseOnly?: boolean }) {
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
      if (options?.baseOnly && from === base) {
        throw new DpekError(`No published base 'origin/${base}' found. Check the target before starting from local work.`);
      }
      if (!refSha(dir, from)) throw new DpekError(`base branch '${base}' not found in ${dir}; pass --base <branch>`);
      mustGit(dir, ["branch", branch, from]);
      created = true;
    }
  }
  return { created, from, hasRemote };
}

/** A new branch at origin/<base> publishes no code. A reused local branch can have unpublished commits. */
export async function ensureBranch(ctx: Ctx, dir: string, branch: string, base: string, options?: { baseOnly?: boolean }): Promise<EnsureResult> {
  const { created, from, hasRemote } = ensureLocalBranch(dir, branch, base, options);
  if (hasRemote) return { created, pushed: false, from };
  const sourceRef = `refs/heads/${branch}`;
  // Another checkout can advance the branch between inspection and transport.
  // Give Git the checked object itself, as we do for a pull request.
  const tip = freshRefSha(dir, `refs/remotes/origin/${base}`);
  const head = created && trace.dryRun ? tip : freshRefSha(dir, sourceRef);
  if (options?.baseOnly && (!tip || head !== tip))
    throw new DpekError(`Not pushed: '${branch}' may contain local work. Check it first. To publish, confirm and use --branch explicitly.`);
  if (!head && !trace.dryRun) throw new DpekError(`Cannot verify the commit of '${branch}'. Nothing pushed.`);
  const target = trace.dryRun ? undefined : bindOrigin(dir);
  if (head !== tip) {
    await sonarBeforePublish(ctx, { root: dir, branch, target: base, sourceRef, head });
    if (target) checkPrPushTarget(dir, target);
  }
  // This is a new remote branch. Reject even a fast-forward of an unseen one.
  mustGit(dir, ["push", `--force-with-lease=${sourceRef}:`, "origin", `${head ?? sourceRef}:${sourceRef}`]);
  if (!trace.dryRun) {
    if (freshRefSha(dir, sourceRef) !== head)
      throw new DpekError(`Pushed the checked commit of '${branch}', but the local branch changed. Inspect it before resuming.`);
    try {
      mustGit(dir, trackOrigin(branch));
    } catch {
      throw new DpekError(`Pushed '${branch}', but could not set its upstream. Check the remote tracking configuration before resuming.`);
    }
  }
  return { created, pushed: true, from };
}
