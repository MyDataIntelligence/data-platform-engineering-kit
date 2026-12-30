import { parseRemote, repoDefaultBranch } from "./ado.js";
import { repoClientAt, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { gitErrorLine } from "./gitError.js";
import { currentBranch, fetchBranch, freshBranchRef, freshRefSha, git, gitRaw, hasRef, originDefaultBranch, remoteUrl, repoRoot, withTempWorktree } from "./git.js";
import { sonarBeforePublish } from "./sonar.js";
import { isProtected, loadTeam, protectedRefusal, teamOrStop } from "./team.js";
import { targetFor } from "./baseBranch.js";
import { repoNameOf } from "./target.js";
import { knownPrTarget } from "./prTarget.js";
import { activeHooks, originCommits, PUSH_HOOKS, REMOTE_REFUSAL, rewrittenText } from "./commit.js";
import { digestHookOutput, formatHookFailure } from "./hookDigest.js";
import { operationAt, operationNextStep } from "./gitOperation.js";

export interface UpdateBranchOpts {
  branch?: string;
  target?: string;
  rebase?: boolean;
  /** merge or rebase here and leave the push to the user (the extension's buttons never publish by themselves) */
  noPush?: boolean;
  /** also push a branch that is not on origin yet (the user said "push") */
  push?: boolean;
  json?: boolean;
}

export interface UpdateResult {
  branch: string;
  target: string;
  result: "updated" | "up-to-date" | "conflict";
  detail: string;
  /** why this target: "given with --target", "from team.yaml", "the branch it was cut from", "origin's default branch", ... */
  targetReason?: string;
  /** a hint when the target may not be what was meant (origin/staging exists while another branch was chosen) */
  hint?: string;
  /** where the new commits came from when it was not the target: `origin/<branch>` */
  from?: string;
  /** what is left to do that the result itself does not say (rewritten commits not published with --no-push) */
  note?: string;
}

export { repoNameOf };

/** True when origin is an Azure DevOps remote (only then the remote default branch can be asked over its API). */
function isAdoRemote(root: string): boolean {
  try {
    parseRemote(remoteUrl(root));
    return true;
  } catch {
    return false;
  }
}

const REASON: Record<string, string> = {
  "team.yaml": "from team.yaml",
  "branch point": "the branch it was cut from",
  "default branch": "origin's default branch",
};

/**
 * The target of an update and why: --target; team.yaml; the branch it was cut from; origin's default branch (origin/HEAD,
 * local); the Azure DevOps default branch (only for an Azure DevOps remote); else main. Plain git for any remote.
 */
export async function chooseTarget(ctx: Ctx, root: string, branch: string, given?: string): Promise<{ target: string; reason: string }> {
  if (given) return { target: given, reason: "given with --target" };
  // the branch has its pull request: it is kept up to date with what that pull request goes to (as last seen here, no call)
  const pr = knownPrTarget(root, branch);
  if (pr && pr.target !== branch) return { target: pr.target, reason: `the target of its pull request !${pr.pr}` };
  const team = loadTeam(root);
  const t = targetFor(ctx, root, branch, team, repoNameOf(root));
  if (t) return { target: t.target, reason: REASON[t.how] ?? t.how };
  const def = originDefaultBranch(root);
  if (def) return { target: def, reason: "origin's default branch" };
  if (isAdoRemote(root)) {
    const ado = await repoDefaultBranch(repoClientAt(ctx, root).client).catch(() => undefined);
    if (ado) return { target: ado, reason: "the repository's default branch" };
  }
  return { target: "main", reason: "no other target found" };
}

/** One line under the result: origin/staging exists while another branch was chosen by itself (not given with --target). */
export function stagingHint(root: string, target: string, reason: string): string | undefined {
  if (target === "staging" || reason === "given with --target") return undefined;
  return hasRef(root, "origin/staging") ? `origin/staging exists; to update from it: dpek branch update --target staging` : undefined;
}

/** Bring a branch up to date with what others pushed to it and with its target (merge by default, --rebase to rebase); conflicts change nothing. */
export async function branchUpdate(ctx: Ctx, o: UpdateBranchOpts): Promise<string> {
  // plain git: fetch and merge (or rebase) work with any remote; only pull requests need Azure DevOps
  const root = repoRoot(ctx.cwd);
  const team = teamOrStop(root, "not updated", "target branches and protected branches");
  const checkedOut = currentBranchOrEmpty(root);
  // a merge or rebase stopped here: it ends first (during a rebase HEAD is on no branch; "pass --branch" would update a copy)
  const operation = operationAt(root);
  if (operation && (!o.branch || o.branch === checkedOut || o.branch === operation.branch)) throw new DpekError(`not updated: ${operationNextStep(operation, isProtected(team, operation.branch ?? checkedOut, root))}`);
  const branch = o.branch ?? checkedOut;
  if (!branch) throw new DpekError("detached HEAD; pass --branch <name>");
  const { target, reason } = await chooseTarget(ctx, root, branch, o.target);
  if (branch === target) throw new DpekError(`'${branch}' is the target itself; nothing to update`);
  // the way on of a commit (a new branch, then the same command) does not fit: there it would merge the target into a fresh branch
  if (isProtected(team, branch, root)) throw new DpekError(protectedRefusal(team, branch, "not updated", "git pull on it updates it; dpek branch update is for a feature or story branch"));
  if (!fetchBranch(root, target)) throw new DpekError(`target branch '${target}' not found on origin`);
  const remoteBranchKnown = fetchBranch(root, branch);

  const here = branch === checkedOut;
  let res: UpdateResult;
  if (here) {
    if (git(root, ["status", "--porcelain", "--untracked-files=no"]) !== "") throw new DpekError("uncommitted changes in this checkout; commit or stash them first");
    // a branch that is not on origin yet is published only when the user says push
    const unpublished = !remoteBranchKnown && !o.noPush && !o.push;
    // what another chat or a colleague pushed to this branch comes in first: without it every push of the branch is refused
    const before = git(root, ["rev-parse", "HEAD"]);
    const theirs = remoteBranchKnown ? takeInOrigin(root, branch, !!o.rebase) : { n: 0 };
    // only a push with a lease publishes rewritten commits; a merge of origin's old copies would bring them in twice
    if (theirs.rewritten && !o.rebase && !o.noPush) throw new DpekError(`not updated: ${rewrittenText(branch)}`);
    res = await doUpdate(ctx, root, branch, target, !!o.rebase, !!o.noPush || unpublished);
    if (theirs.rewritten) {
      if (o.noPush) res = { ...res, note: `origin/${branch} still holds this checkout's commits as they were before a rebase or an amend: publish them with dpek branch update --rebase` };
      // nothing new from the target, so doUpdate pushed nothing: the rewritten commits still go out (with the lease)
      else if (res.result === "up-to-date") {
        await publishRewritten(ctx, root, branch, target);
        res = { ...res, result: "updated", from: `origin/${branch}`, detail: `this checkout's rewritten commits replace their old copies on origin/${branch} (pushed with --force-with-lease); already contains ${target}` };
      }
    }
    // a conflict with the target changes nothing, also not the commits of origin taken in just before
    else if (theirs.n && res.result === "conflict") gitRaw(root, ["reset", "--keep", before]);
    else if (theirs.n) {
      const own = res.result === "up-to-date" ? Number(git(root, ["rev-list", "--count", `origin/${branch}..HEAD`], { allowFail: true })) || 0 : 0;
      const rest = res.result === "up-to-date" ? `already contains ${target}${own ? `; ${own} commit(s) of this checkout not pushed yet: dpek commit --push` : ""}` : res.detail;
      // only origin's commits came in: the line names where they came from, not the target
      res = { ...res, result: "updated", ...(res.result === "up-to-date" ? { from: `origin/${branch}` } : {}), detail: `${theirs.n} new commit(s) of origin/${branch} ${o.rebase ? "taken in (this checkout's commits rebased onto them)" : "merged in"}; ${rest}` };
    }
    if (unpublished && res.result === "updated") res = { ...res, detail: `${res.detail}; '${branch}' is not on origin yet: to publish it, run again with --push or use dpek commit --push` };
  } else {
    if (!remoteBranchKnown) throw new DpekError(`branch '${branch}' not found on origin`);
    res = await withTempWorktree(root, `origin/${branch}`, (wt) => doUpdate(ctx, wt, branch, target, !!o.rebase, !!o.noPush));
    if (o.noPush) throw new DpekError(`'${branch}' is not checked out here; without a push the update would be lost: check it out, or update without --no-push`);
  }
  res = { ...res, targetReason: reason, ...(stagingHint(root, target, reason) ? { hint: stagingHint(root, target, reason) } : {}) };
  if (o.json) return JSON.stringify(res);
  const head = res.result === "up-to-date" ? `${res.branch}: already up to date with ${res.target}` : `${res.branch} <- ${res.from ?? res.target}: ${res.result} (${res.detail})`;
  return [`${head} · target ${res.target} (${reason})`, ...(res.note ? [`note: ${res.note}`] : []), ...(res.hint ? [`hint: ${res.hint}`] : [])].join("\n");
}

function currentBranchOrEmpty(root: string): string {
  try {
    return currentBranch(root);
  } catch {
    return "";
  }
}

/**
 * The commits of origin/<branch> this checkout does not have: merged in (rebased onto with --rebase). `rewritten`: they are
 * this checkout's own commits as they were before a rebase or an amend here, so nothing is taken in. A conflict changes
 * nothing and stops with the way to take them in by hand: the push stays refused until they are here.
 */
function takeInOrigin(root: string, branch: string, rebase: boolean): { n: number; rewritten?: boolean } {
  const { theirs, same, merges } = originCommits(root, branch);
  const n = theirs.length + same + merges;
  if (!n) return { n };
  // a merge on origin of commits this checkout has (the target) adds nothing of its own
  if (same && !theirs.length) return { n, rewritten: true };
  // new commits of others next to old copies of this checkout's own: no command can tell which to keep
  if (same) throw new DpekError(`not updated: origin/${branch} has ${theirs.length} new commit(s), and this checkout's commits were rewritten (a rebase or an amend) after origin got them; nothing changed. Take them in by hand: git cherry-pick ${[...theirs].reverse().map((s) => s.slice(0, 10)).join(" ")}, then dpek branch update --rebase (it pushes with --force-with-lease)`);
  const r = gitRaw(root, rebase ? ["rebase", `origin/${branch}`] : ["merge", "--no-edit", `origin/${branch}`]);
  if (r.status === 0) return { n };
  const files = gitRaw(root, ["diff", "--name-only", "--diff-filter=U"]).stdout.split("\n").filter(Boolean);
  gitRaw(root, rebase ? ["rebase", "--abort"] : ["merge", "--abort"]);
  if (!files.length) throw new DpekError(`${rebase ? "rebase onto" : "merge of"} origin/${branch} failed: ${gitErrorLine(r.stderr)}`);
  const by = rebase ? `git rebase origin/${branch}, resolve the conflicts, git add them, git rebase --continue` : `git merge origin/${branch}, resolve the conflicts, dpek commit (it commits the merge)`;
  throw new DpekError(`not updated: ${n} new commit(s) of origin/${branch} conflict with this checkout's in ${files.join(", ")}; nothing changed. Take them in by hand: ${by}, then dpek commit --push`);
}

/** Push this checkout's rewritten commits over their old copies on origin, only while origin is where the fetch saw it (the lease). */
async function publishRewritten(ctx: Ctx, root: string, branch: string, target: string): Promise<void> {
  const expected = git(root, ["rev-parse", `origin/${branch}`]);
  await sonarBeforePublish(ctx, { root, branch, target });
  const t0 = Date.now();
  const push = gitRaw(root, ["push", "--quiet", `--force-with-lease=refs/heads/${branch}:${expected}`, "origin", `HEAD:refs/heads/${branch}`]);
  if (push.status === 0) return;
  const output = [push.stdout, push.stderr].filter(Boolean).join("\n");
  const hooks = activeHooks(root, PUSH_HOOKS);
  if (hooks.length && !REMOTE_REFUSAL.test(output)) {
    throw new DpekError(formatHookFailure({ what: "push", stages: hooks, digest: digestHookOutput(output), changedByHooks: [], seconds: `${((Date.now() - t0) / 1000).toFixed(1)} s`, again: `dpek branch update --target ${target} --rebase`, lead: `${branch}: nothing changed on origin` }));
  }
  const moved = /stale info|fetch first|non-fast-forward/i.test(output) ? `origin/${branch} moved meanwhile; run dpek branch update --rebase again` : gitErrorLine(push.stderr);
  throw new DpekError(`push of '${branch}' refused: ${moved}; nothing changed on origin`);
}

async function doUpdate(ctx: Ctx, dir: string, branch: string, target: string, rebase: boolean, noPush: boolean): Promise<UpdateResult> {
  const upstream = `origin/${target}`;
  const behind = Number(git(dir, ["rev-list", "--count", `HEAD..${upstream}`]));
  if (behind === 0) return { branch, target, result: "up-to-date", detail: `already contains ${target}` };
  const before = git(dir, ["rev-parse", "HEAD"]);
  const source = freshBranchRef(dir);
  const r = rebase ? gitRaw(dir, ["rebase", upstream]) : gitRaw(dir, ["merge", "--no-edit", upstream]);
  if (r.status !== 0) {
    const files = gitRaw(dir, ["diff", "--name-only", "--diff-filter=U"]).stdout.split("\n").filter(Boolean);
    gitRaw(dir, rebase ? ["rebase", "--abort"] : ["merge", "--abort"]);
    if (!files.length) throw new DpekError(`${rebase ? "rebase" : "merge"} failed: ${gitErrorLine(r.stderr)}`);
    return { branch, target, result: "conflict", detail: `conflict in ${files.join(", ")}; nothing changed or pushed` };
  }
  const made = git(dir, ["rev-parse", "HEAD"]);
  if (noPush) return { branch, target, result: "updated", detail: `${behind} commit(s) from ${target} ${rebase ? "rebased onto" : "merged into"} ${branch}, not pushed` };
  // Restore only the update we just made, keeping any edits saved in the meantime.
  const restore = () => {
    const stillMine = freshBranchRef(dir) === source && freshRefSha(dir, "HEAD") === made;
    const back = stillMine && gitRaw(dir, ["reset", "--keep", before]).status === 0;
    return back ? "local branch restored" : "the local branch was left as it is (it changed meanwhile)";
  };
  // A concurrent fetch while Sonar runs must never extend the lease.
  const expected = rebase ? git(dir, ["rev-parse", `origin/${branch}`], { allowFail: true }) || before : undefined;
  try {
    await sonarBeforePublish(ctx, { root: dir, branch, target, head: made });
  } catch (e) {
    if (e instanceof Error) e.message = `${branch} not pushed, ${restore()}. ${e.message}`;
    throw e;
  }
  const t0 = Date.now();
  const push = gitRaw(dir, [
    "push",
    "--quiet",
    ...(expected ? [`--force-with-lease=refs/heads/${branch}:${expected}`] : []),
    "origin",
    `HEAD:refs/heads/${branch}`,
  ]);
  if (push.status !== 0) {
    const restored = restore();
    const output = [push.stdout, push.stderr].filter(Boolean).join("\n");
    const hooks = activeHooks(dir, PUSH_HOOKS);
    // a pre-push hook stopped it: the same digest and choices as dpek commit --push, not a guess about other pushes
    if (hooks.length && !REMOTE_REFUSAL.test(output)) {
      const again = `dpek branch update --branch ${branch} --target ${target}${rebase ? " --rebase" : ""}`;
      throw new DpekError(formatHookFailure({ what: "push", stages: hooks, digest: digestHookOutput(output), changedByHooks: [], seconds: `${((Date.now() - t0) / 1000).toFixed(1)} s`, again, lead: `${branch} <- ${target}: ${restored}` }));
    }
    const why = /non-fast-forward|fetch first|stale info|\[rejected\]/i.test(output) ? "someone pushed meanwhile" : "git push failed";
    throw new DpekError(`push of '${branch}' rejected (${why}); ${restored}: ${output.trim().split("\n").pop()}`);
  }
  return { branch, target, result: "updated", detail: `${behind} commit(s) from ${target} ${rebase ? "rebased onto" : "merged into"} ${branch}, pushed` };
}
