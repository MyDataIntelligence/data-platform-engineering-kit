import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { headBranchOf } from "../../cli/src/lib/machineScan";
import { headSha } from "./bar/behind";
import { browseArgs, browseErrorOf, type RepoArg } from "./bar/browse";
import { gitRun } from "./bar/ownWindow";
import { readJson, type Runner } from "./cli";
import { defaultDeployYaml as entry, deployError, deployRead, deployStatus, display, type DeployStatus } from "./deployModel";

export type PushFlags = (path: string) => string[];
export type PushDecision = "local" | "online" | "cancel";

/** The remote editor has no local clone for preflight, skip checks or tracking a worker. */
export async function requireLocalPush(run: Runner, cwd: string, a: RepoArg & { branch: string; baseCommit: string }, files: string[]) {
  if (!/^(?:refs\/heads\/)?feature\//.test(a.branch)) return;
  const reason = "This feature pipeline needs a deployment choice. Open the branch in a local working copy and use dpek commit --push.";
  if (files.some(file => file.replace(/^\/+/, "") === entry)) throw new Error(reason);
  try {
    await run(browseArgs.file({ ...a, ref: `commit:${a.baseCommit}`, path: "/" + entry, refresh: true, maxBytes: 1 }), cwd);
  } catch (e) {
    if (browseErrorOf(e).error.kind === "notFound") return;
    throw e;
  }
  throw new Error(reason);
}

/** Older CLIs cannot decide for a feature pipeline. Preserve existing actions in unrelated repositories. */
export async function pushTarget(run: Runner, path: string, branch: string) {
  if (!branch.startsWith("feature/")) return;
  try { await lstat(join(path, entry)); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    // A push of existing commits can publish HEAD's pipeline even after the working copy lost it.
    if (headSha(path) && (await gitRun(path, ["ls-tree", "--name-only", "HEAD", "--", entry])).trim()) {
      throw new Error("The deployment pipeline is missing on disk but present in HEAD. Restore it or review this branch with dpek commit --push.");
    }
    return;
  }
  try {
    const status = deployStatus(await deployRead(run, path, ["status"]));
    if (status.branch !== branch) throw new Error("The current branch changed. Choose how to push again.");
    if (!status.supported) throw new Error(status.issue || "Could not verify the feature deployment pipeline. Review this branch before pushing.");
    return status;
  } catch (e) {
    throw new Error(deployError(e));
  }
}

/** Collect the whole set's decisions before staging even the first file. Never cache or infer consent across pushes. */
export async function planPushes(
  run: Runner,
  paths: { path: string; branch?: string }[],
  existing: boolean,
  choose: (status: DeployStatus) => Promise<PushDecision>,
  remote = "origin",
): Promise<PushFlags | undefined> {
  const plans = new Map<string, { branch: string; sha?: string; flags: string[] }>();
  for (const { path, branch: expected } of paths) {
    const branch = headBranchOf(path);
    const sha = headSha(path);
    if (expected && expected !== branch) throw new Error(`The checkout moved from ${display(expected)}. Check the set and try again.`);
    const target = await pushTarget(run, path, branch);
    const flags: string[] = [];
    if (target) {
      if (remote !== "origin") throw new Error("Deploy requires the verified origin. Check the worktree set's remote.");
      const mode = await choose(target);
      if (mode !== "online" && mode !== "local") return;
      flags.push("--deploy", mode);
      if (mode === "local") {
        if (!target.workspace?.trim() || display(target.workspace) !== target.workspace) throw new Error("Check the deployment workspace first.");
        flags.push("--confirm-workspace", target.workspace);
        if (existing) flags.push("--marker-commit");
      }
    }
    plans.set(path, { branch, sha, flags });
  }
  return path => {
    const plan = plans.get(path);
    if (!plan || plan.branch !== headBranchOf(path) || plan.sha !== headSha(path)) throw new Error("The checkout changed since the push choice. Review the branch and choose again.");
    return plan.flags;
  };
}

export const confirmedPush = (result: { pushed?: boolean; sha?: string }) =>
  result?.pushed === true && typeof result.sha === "string" && /^[a-f0-9]{4,64}$/i.test(result.sha);

/** A push with an explicit deployment decision always uses the CLI's guards and remote SHA check. */
export async function pushWithDeploy(run: Runner, path: string, flags: string[]): Promise<string> {
  const out = await readJson<{ pushed?: boolean; sha?: string }>(run, ["commit", "--push", ...flags], path);
  if (confirmedPush(out)) return `Pushed ${display(out.sha)}. Check deployment status.`;
  if (out?.pushed === false && !out.sha) return "Nothing to push.";
  throw new Error("No push confirmation. Check the remote and deployment history before retrying.");
}
