import { closeSync, existsSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activeHooks, hookEnv, PUSH_HOOKS, type CommitOpts } from "./commit.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { freshBranchRef, freshRefSha, gitRaw, repoRoot, withTempWorktree } from "./git.js";
import { gitFolders } from "./gitFiles.js";
import { REPOSITORY_VARIABLES } from "./gitEnv.js";
import { operationInProgress } from "./gitOperation.js";
import { completePass, outcomeOf, type LocalRun } from "./localTests.js";
import { gitRawAsync } from "./parallel.js";
import { bindOrigin, checkPrPushTarget, type PrPushTarget } from "./prPushTarget.js";
import { isProtected, teamOrStop } from "./team.js";
import { quietRunner, testChanged, type TestPlan } from "./testChanged.js";
import { sameTestTree, withTestIndex } from "./testTree.js";
import { trace } from "./trace.js";
import { targetHere } from "./baseBranch.js";
import { sonarBeforePublish } from "./sonar.js";

const env = { GIT_NO_REPLACE_OBJECTS: "1", GIT_LITERAL_PATHSPECS: "1", GIT_OPTIONAL_LOCKS: "0" };

function checked(root: string, args: string[], index?: string): string {
  const r = gitRaw(root, args, index ? { ...env, GIT_INDEX_FILE: index } : env);
  if (r.status !== 0) throw new DpekError(`Cannot verify the selection (git ${args[0]}). Check the paths, index and checkout. Nothing pushed.`);
  return r.stdout;
}

function checkPaths(root: string, paths: string[]) {
  if (!paths.length) throw new DpekError("Give at least one file with --only.");
  for (const path of paths) {
    const parts = path.split("/");
    if (/[\\:*\x00-\x1f\x7f?\[\]]/.test(path) || parts.some(p => !p || p === "." || p === ".." || /^\.git[ .]*$/i.test(p)))
      throw new DpekError("--only takes literal files relative to the repository root, using forward slashes.");
    let dir = root;
    for (const [i, part] of parts.entries()) {
      dir = join(dir, part);
      const s = lstatSync(dir, { throwIfNoEntry: false });
      if (!s || (i === parts.length - 1 ? !s.isFile() : !s.isDirectory()))
        throw new DpekError(`--only needs a regular file without symbolic links: ${path}`);
    }
  }
}

function checkout(root: string, ref: string, head: string): string {
  const folders = gitFolders(root, {});
  if (!folders || operationInProgress(folders.gitDir) || ["rebase-apply", "sequencer", "BISECT_START"].some(p => existsSync(join(folders.gitDir, p)))
    || freshBranchRef(root) !== ref || freshRefSha(root, "HEAD") !== head)
    throw new DpekError("The branch or HEAD changed, or a Git operation is in progress. Nothing pushed.");
  const branch = ref.slice("refs/heads/".length);
  if (isProtected(teamOrStop(root, "not committed"), branch, root)) throw new DpekError(`'${branch}' is protected. Use a feature branch.`);
  const index = join(folders.gitDir, "index");
  if (!lstatSync(index, { throwIfNoEntry: false })?.isFile())
    throw new DpekError("Check the Git index and resolve conflicts before using --only.");
  return index;
}

const names = (s: string) => s.split("\0").filter(Boolean);

/** Start from the commit, never from a copy of the user's staged changes. */
function snapshot(root: string, base: string, paths: string[]): string {
  checkPaths(root, paths);
  return withTestIndex(index => {
    checked(root, ["read-tree", base], index);
    checked(root, ["add", "--", ...paths], index);
    return checked(root, ["write-tree"], index);
  });
}

/** Check the scope once. Later observations must match this exact tree and the expected index. */
function selection(root: string, base: string, paths: string[]): string {
  const tree = snapshot(root, base, paths);
  const changed = names(checked(root, ["diff-tree", "--name-only", "--no-renames", "-r", "-z", base, tree, "--"]));
  if (changed.length !== paths.length || changed.some(p => !paths.includes(p)))
    throw new DpekError("Select exactly the files that changed. Check spelling and case. Nothing committed.");
  const staged = (version: string) => names(checked(root, ["diff", "--cached", "--no-renames", "--name-only", "-z", version, "--", ...paths]));
  const other = new Set(staged(base));
  if (other.size && staged(tree).some(p => other.has(p)))
    throw new DpekError("A selected file has a different staged version. Preserve or resolve that version before using --only.");
  return tree;
}

/** An unselected local test change must never supply evidence for the commit. */
function verifyTemp(dir: string, head: string, tree: string) {
  const folders = gitFolders(dir, {});
  const index = folders && join(folders.gitDir, "index");
  if (!index || checked(dir, ["write-tree"]) !== tree || !sameTestTree(dir, { head, branch: "", tree }, index))
    throw new DpekError("The isolated checkout changed during tests or hooks. Nothing committed on the source branch.");
}

function testSelection(ctx: Ctx, base: string, tree: string): string {
  verifyTemp(ctx.cwd, base, tree);
  const plan: TestPlan & { ran: boolean; runs?: LocalRun[]; switchedOff?: unknown[] } =
    JSON.parse(testChanged(ctx, { run: true, base, requirePass: true, json: true }, quietRunner));
  if (!plan.ran || !plan.runs?.length || !plan.runs.every(completePass) || plan.unmapped.length || plan.switchedOff?.length || plan.base !== base.slice(0, 7))
    throw new DpekError("No complete test pass for the selected changes. Check the test mapping and disabled tests.");
  verifyTemp(ctx.cwd, base, tree);
  return plan.runs.map(r => outcomeOf(r, false)).join(", ");
}

interface Source {
  root: string;
  ref: string;
  base: string;
  paths: string[];
  tree: string;
  index: string;
  staged: string;
  target?: PrPushTarget;
}

function checkSource(s: Source, head: string) {
  if (checkout(s.root, s.ref, head) !== s.index || snapshot(s.root, s.base, s.paths) !== s.tree || entries(s.root) !== s.staged)
    throw new DpekError("The chosen source changed during checks. Inspect the selected files before retrying.");
  if (s.target && bindOrigin(s.root).push !== s.target.push)
    throw new DpekError("The destination changed during checks. Nothing pushed.");
}

function entries(root: string, index?: string) {
  const list = checked(root, ["ls-files", "--stage", "-z"], index);
  if (names(list).some(line => !/^\d+ [a-f0-9]+ 0\t/.test(line)))
    throw new DpekError("Resolve index conflicts before using --only.");
  return list;
}

/** Use Git's index lock for the short installation step only. Tests and hooks run without the lock. */
function install(s: Source, head: string) {
  const { root, index, staged, paths, ref, base } = s;
  const lock = index + ".lock";
  let fd: number;
  try {
    fd = openSync(lock, "wx", lstatSync(index).mode & 0o777);
  } catch {
    throw new DpekError("Cannot lock the source index. Check for another Git operation. Nothing committed on the branch.");
  }
  let installed = false;
  try {
    try { writeFileSync(fd, readFileSync(index)); } finally { closeSync(fd); }
    const others = (list: string) => names(list).filter(e => !paths.includes(e.slice(e.indexOf("\t") + 1))).join("\0");
    checked(root, ["restore", "--source", head, "--staged", "--", ...paths], lock);
    checked(root, ["diff", "--cached", "--quiet", head, "--", ...paths], lock);
    const updated = entries(root, lock);
    if (others(staged) !== others(updated))
      throw new DpekError("The staged work changed during checks. Inspect the index before retrying.");
    checkSource(s, base);
    checked(root, ["update-ref", "--no-deref", "-m", "dpek commit --only", ref, head, base]);
    try {
      renameSync(lock, index);
      installed = true;
      s.staged = updated;
    } catch {
      const undo = gitRaw(root, ["update-ref", "--no-deref", ref, base, head], env);
      throw new DpekError(undo.status === 0 ? "Could not install the index. The branch was restored. Nothing pushed."
        : `Could not install the index after committing ${head}. Inspect the local branch and staged changes. Nothing pushed.`);
    }
  } finally {
    if (!installed) rmSync(lock, { force: true });
  }
}

async function remoteAt(root: string, ref: string, head: string, expected?: PrPushTarget): Promise<PrPushTarget | undefined> {
  let target: PrPushTarget | undefined;
  const result = await gitRawAsync(root, ["ls-remote", "--refs", "--exit-code", "origin", ref], env, () => {
    target = bindOrigin(root);
    if (expected && target.push !== expected.push) throw new DpekError("The origin destination changed.");
  });
  return result.status === 0 && result.stdout === `${head}\t${ref}` ? target : undefined;
}

/** The lease may only advance the verified parent by its single tested child. Never create or rewind a branch.
 * Run the pre-push hook on the tested files, away from staged and unstaged work in the user's checkout. */
async function publish(s: Source, dir: string, head: string, target: PrPushTarget) {
  const { ref, base, root } = s;
  const pushEnv = hookEnv(dir, { SKIP: "", GIT_NO_REPLACE_OBJECTS: "1" });
  const result = await gitRawAsync(dir, ["-c", "remote.origin.mirror=false", "-c", "push.pushOption=", "push", "--porcelain",
    "--no-follow-tags", "--recurse-submodules=no", `--force-with-lease=${ref}:${base}`, "origin", `${head}:${ref}`], pushEnv, () => {
    verifyTemp(dir, head, s.tree);
    checkSource(s, head);
    checkPrPushTarget(dir, target, pushEnv);
  });
  if (result.status === 0 && /^[ =]\t/m.test(result.stdout)) return;
  if (await remoteAt(root, ref, head, target).catch(() => false)) return;
  throw new DpekError("Push not confirmed. Check the remote tip and the push hook before retrying. Do not repeat the commit.");
}

type MakeCommit = (cwd: string, branch: string, before: () => void) => Promise<string>;

export async function commitOnly(ctx: Ctx, o: CommitOpts, files: string[], makeCommit: MakeCommit): Promise<string> {
  if (ctx.allRepos || o.asPr || o.publication || o.noAdd || o.noVerify || o.skipHooks)
    throw new DpekError("--only requires one branch and all checks.");
  if (!o.subject?.trim()) throw new DpekError('--only requires --subject "<what changed>"');
  if (REPOSITORY_VARIABLES.some(k => !["GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_CEILING_DIRECTORIES", "GIT_PREFIX"].includes(k)
    && (process.env[k] || ctx.env[k])))
    throw new DpekError("Use --only in a regular checkout without Git environment overrides.");
  const root = repoRoot(ctx.cwd);
  const ref = freshBranchRef(root);
  const base = freshRefSha(root, "HEAD");
  if (!ref || !base) throw new DpekError("--only requires an existing local branch.");
  const branch = ref.slice("refs/heads/".length);
  const index = checkout(root, ref, base);
  const paths = [...new Set(files)];
  if (trace.dryRun) {
    checkPaths(root, paths);
    trace.plan(`would test and commit ${paths.join(", ")} on ${branch}${o.push ? " and push that commit" : ""}`);
    return o.json ? JSON.stringify({ dryRun: true, branch, paths, pushed: false }) : "Selected files only. No tests, commit or push.";
  }
  if (existsSync(index + ".lock")) throw new DpekError("The source index is locked. Check for another Git operation.");
  const staged = entries(root);
  const tree = selection(root, base, paths);
  const target = o.push ? await remoteAt(root, ref, base) : undefined;
  if (o.push && !target)
    throw new DpekError("Origin must already have this branch at the same commit. Check for unpublished work or a changed remote. Nothing committed.");
  const source: Source = { root, ref, base, paths, index, staged, tree, target };
  return withTempWorktree(root, base, async dir => {
    verifyTemp(dir, base, checked(root, ["rev-parse", `${base}^{tree}`]));
    checked(dir, ["read-tree", "--reset", "-u", tree]);
    let tested: string | undefined;
    let summary;
    try {
      summary = JSON.parse(await makeCommit(dir, branch, () => { tested = testSelection({ ...ctx, cwd: dir }, base, tree); }));
    } catch (e) {
      // Generic hook diagnostics can suggest staging a wider set or skipping checks. Neither is safe here.
      const problem = (e as Error).message.split(/\n|;|\. (?:Run|Fix|Retry|Use|Check) |dpek commit/)[0];
      throw new DpekError(`--only stopped before updating the branch: ${problem}. Keep the same file selection and all checks.`);
    }
    const head = freshRefSha(dir, "HEAD");
    if (!head || !tested || !head.startsWith(summary.sha) ||
        !checked(dir, ["cat-file", "commit", head]).startsWith(`tree ${tree}\nparent ${base}\nauthor `))
      throw new DpekError("The commit does not match the tested tree and its one parent. Nothing published.");
    verifyTemp(dir, head, tree);
    if (target) {
      // The branch point is known in the original checkout. Only the tested selection goes to Sonar.
      const team = teamOrStop(dir, "not published");
      const compareTo = targetHere(ctx, root, { branch, team }).target;
      await sonarBeforePublish(ctx, { root: dir, team, branch, head, target: compareTo });
      verifyTemp(dir, head, tree);
    }
    install(source, head);
    const start = Date.now();
    if (target) {
      summary.pushHooks = activeHooks(dir, PUSH_HOOKS);
      await ctx.deployment?.check(head);
      try { await publish(source, dir, head, target); }
      catch (e) { throw new DpekError(`Committed ${head} locally on ${branch}. ${(e as Error).message}`); }
      try {
        verifyTemp(dir, head, tree);
        checkSource(source, head);
        checkPrPushTarget(dir, target, env);
      } catch {
        throw new DpekError(`Pushed ${head} on ${branch}. The checkout or destination changed during the push. Review the current state and do not repeat the commit or push.`);
      }
      await ctx.deployment?.confirm(head, true);
    }
    return o.json ? JSON.stringify({ ...summary, sha: head, tested, pushed: !!target, pushMs: target ? Date.now() - start : 0 })
      : `committed ${head.slice(0, 10)} on ${branch}${target ? " and pushed" : ""}: ${summary.message}\nonly: ${paths.join(", ")}\ntested: ${tested}`;
  }, false);
}
