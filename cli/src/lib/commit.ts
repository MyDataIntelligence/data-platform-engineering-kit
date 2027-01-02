import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { spawnSync, withoutShell } from "./proc.js";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Ctx } from "./context.js";
import { shortBranch } from "./ado.js";
import { sonarBeforePublish, stagedSecrets as sonarSecrets } from "./sonar.js";
import { DpekError } from "./errors.js";
import { canReuseGitObjects, currentBranch, freshBranchRef, freshRefSha, git, originDefaultBranch, originSha, repoRoot, workItemFromBranch } from "./git.js";
import { gitFolders } from "./gitFiles.js";
import { addedConflictMarkers, conflictsOfMerge, holdsConflictMarkers, isTextFile, mergeEnd, operationInProgress, operationNextStep } from "./gitOperation.js";
import { readSetFile } from "./setFile.js";
import { saveOutput } from "./dpekDir.js";
import { ensureOriginUpstream, gitAsync, gitRawAsync, pushPrSource } from "./parallel.js";
import { bindPrPushTarget, type PrPushTarget } from "./prPushTarget.js";
import { trace } from "./trace.js";
import { digestHookOutput, filesNamedBy, formatHookFailure } from "./hookDigest.js";
import { ARTIFACT_EXCLUDES, diffWithStatus, excludeDpekFiles, hasWorkToCommit, PLAIN_PATHS } from "./gitx.js";
import { filesLine, leaveOut, leftOutLine, looksLikeSecretFile, SKIP_LEFT_OUT, stagedSecrets, stagedTerraformArtifacts, terraformArtifactRefusal, workBesidesLeftOut, type LeftOut } from "./commitLeftOut.js";
import { branchTargetFor, defaultTargetFor, isProtected, loadTeam, protectedRefusal, readUtf8, teamOrStop } from "./team.js";
import { stripSignature } from "./noSignature.js";
import type { PrCreateReuse } from "./pr.js";
import { deploymentMessage } from "./deploy/push.js";

interface PrOptions {
  /** Optional inputs that must survive a retry after a failed commit hook. */
  draft?: boolean;
  anyway?: boolean;
  bodyFile?: string;
  summaryText?: string;
  target?: string;
}

export interface CommitOpts extends PrOptions {
  type?: string;
  scope?: string;
  subject?: string;
  story?: number;
  push?: boolean;
  noAdd?: boolean;
  /** Skip the repository's git hooks. Only when the user explicitly asked for it; the CLI never decides this. */
  noVerify?: boolean;
  /** Skip only these hook ids (the pre-commit framework reads them from SKIP). Only at the user's request. */
  skipHooks?: string[];
  json?: boolean;
  /** the call is dpek commit --pr: the command to run again says --pr */
  asPr?: boolean;
  /** Private hand-off to PR creation, including the exact commit used for a resumed push. */
  publication?: { branch: string; createOnly: boolean; head?: string; target?: PrPushTarget; prTarget?: string; sonar?: PrCreateReuse["sonar"] };
  /** run the tests of the changed files before the commit, with or without a test hook (dpek commit --pr) */
  testsFirst?: boolean;
}

/** Names of the git hooks that exist for these stages (respects core.hooksPath); `.sample` files do not count. */
export function activeHooks(root: string, stages: string[]): string[] {
  const dir = resolve(root, git(root, ["rev-parse", "--git-path", "hooks"], { allowFail: true }).trim() || ".git/hooks");
  // A non-directory hooksPath (for example a null device) has no hook entries.
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  const have = new Set(readdirSync(dir).filter((f) => !f.endsWith(".sample")));
  return stages.filter((s) => have.has(s));
}

export const COMMIT_HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"];
export const PUSH_HOOKS = ["pre-push"];
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export const DEFAULT_COMMIT_FORMAT = "{type}({scope}): {subject} (AB#{storyId})";

/** Fill a commit format; optional parts vanish cleanly when their value is unknown ("(scope)" and " (AB#id)"). */
export function formatCommit(format: string, v: { type?: string; scope?: string; subject: string; storyId?: number }): string {
  let out = format;
  out = v.scope ? out.replace(/\{scope\}/g, v.scope) : out.replace(/\(\{scope\}\)/g, "").replace(/\{scope\}/g, "");
  out = v.storyId ? out.replace(/\{storyId\}/g, String(v.storyId)) : out.replace(/\s*\(AB#\{storyId\}\)/g, "").replace(/\s*AB#\{storyId\}/g, "").replace(/\{storyId\}/g, "");
  out = out.replace(/\{type\}/g, v.type ?? "").replace(/\{subject\}/g, v.subject);
  return out.replace(/^:\s*/, "").replace(/\s+/g, " ").trim();
}

/** The most common top-level folder of the staged files (the scope), or undefined for root files. */
export function inferScope(files: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const f of files) {
    const i = f.indexOf("/");
    // dpek's own folders (a board `.dpek-jobs-<id>/`) never name the change
    if (i > 0 && !f.startsWith(".dpek")) counts.set(f.slice(0, i), (counts.get(f.slice(0, i)) ?? 0) + 1);
  }
  let best: string | undefined;
  let n = 0;
  for (const [k, c] of counts) if (c > n) (best = k), (n = c);
  // a folder like `.agents` or one with letters outside ASCII: no dash at the ends, and no scope when nothing is left
  return best?.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || undefined;
}

/** The command to run again after a hook failure: the same call, without hook flags. */
function againCommand(o: CommitOpts): string {
  const q = (s: string) => `"${s.replace(/"/g, '\\"')}"`;
  return ["dpek commit", o.type ? `--type ${o.type}` : "", o.scope ? `--scope ${o.scope}` : "", o.subject?.trim() ? `--subject ${q(o.subject.trim())}` : "", o.story ? `--story ${o.story}` : "", o.asPr ? "--pr" : o.push ? "--push" : "",
    o.asPr && o.draft ? "--draft" : "", o.asPr && o.anyway ? "--anyway" : "", o.asPr && o.bodyFile ? `--body-file ${q(o.bodyFile)}` : "",
    o.asPr && o.summaryText ? `--summary-text ${q(o.summaryText)}` : "", o.asPr && o.target ? `--target ${q(o.target)}` : "", o.noAdd ? "--no-add" : ""]
    .filter(Boolean)
    .join(" ");
}

/** Keeps the whole hook output next to the journal (never committed) and returns the path, or "" when it cannot be written. */
function saveHookOutput(root: string, text: string): string {
  try {
    const dir = resolve(root, git(root, ["rev-parse", "--git-common-dir"], { allowFail: true }).trim() || ".git", "dpek");
    mkdirSync(dir, { recursive: true });
    const file = resolve(dir, "last-hook-output.txt");
    writeFileSync(file, text, "utf8");
    return file;
  } catch {
    return "";
  }
}

/** The most list lines one commit answer shows; the rest goes to a file (a refactor once printed 50 KB of guideline lines). */
export const MAX_NOTE_LINES = 10;

/**
 * A list for the commit answer: at most MAX_NOTE_LINES of it, then one line "and N more: <file>" with the file that holds
 * the whole list (`<git common dir>/dpek/output/<name>`).
 */
export function capped(root: string, name: string, items: string[]): string[] {
  if (items.length <= MAX_NOTE_LINES) return items;
  const file = saveOutput(root, name, `${items.join("\n")}\n`);
  return [...items.slice(0, MAX_NOTE_LINES), `and ${items.length - MAX_NOTE_LINES} more: ${file || "the full list could not be written to a file; dpek guidelines check lists them"}`];
}

const firstLines = (text: string, n = 3) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, n)
    .join(" | ");
/** A hook failed in a linked worktree with git errors in its output: git's GIT_DIR / GIT_INDEX_FILE leaked into the hook's tests. */
export function worktreeGitEnv(root: string, output: string): boolean {
  if (!/GIT_DIR|GIT_INDEX_FILE|not a git repository|index\.lock|fatal: (bad object|ambiguous argument|unable to|could not)|worktree/i.test(output)) return false;
  const dir = git(root, ["rev-parse", "--absolute-git-dir"], { allowFail: true }).trim();
  const common = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { allowFail: true }).trim();
  return !!dir && !!common && resolve(dir) !== resolve(common);
}

/** A push the remote refused (not a hook): behind, no rights, no network. */
export const REMOTE_REFUSAL = /\[rejected\]|\[remote rejected\]|non-fast-forward|fetch first|Authentication failed|could not read (from remote|Username|Password)|terminal prompts disabled|Cannot prompt because|Could not resolve host|TF\d{6}/i;

/** A push refused because origin's branch has commits this checkout does not have (git's "(fetch first)", "(non-fast-forward)"). */
export const ORIGIN_MOVED = /\((fetch first|non-fast-forward)\)/;

/**
 * What a push refused by ORIGIN_MOVED says, with the command that takes origin's commits in (the journal and resume key on
 * "Take them in:"). Only "(fetch first)" proves that someone else pushed: git had never seen origin's commits here.
 */
export const originMovedText = (branch: string, fetchFirst = true): string =>
  `not pushed: origin/${branch} has commits this checkout does not have${fetchFirst ? " (another chat or a colleague pushed)" : ""}. Take them in: dpek branch update`;

/** Origin has this checkout's commits as they were before a rebase or an amend here: merged in, they would come twice. */
export const rewrittenText = (branch: string): string =>
  `this checkout's commits were rewritten (a rebase or an amend) after origin/${branch} got them, so origin holds their old copies. Publish them: dpek branch update --rebase (it pushes with --force-with-lease)`;

/**
 * The commits of origin/<branch> this checkout does not have, compared by patch: `same` are this checkout's own commits as
 * they were before a rebase or an amend here, `theirs` came from elsewhere, `merges` only join history. One git process.
 */
export function originCommits(root: string, branch: string): { theirs: string[]; same: number; merges: number } {
  const marked = git(root, ["rev-list", "--right-only", "--cherry-mark", "--parents", `HEAD...origin/${branch}`], { allowFail: true }).split("\n").map((l) => l.trim().split(" "));
  const other = marked.filter((l) => l[0].startsWith("+"));
  return { theirs: other.filter((l) => l.length === 2).map((l) => l[0].slice(1)), same: marked.filter((l) => l[0].startsWith("=")).length, merges: other.filter((l) => l.length > 2).length };
}

/**
 * One call: stage everything (unless --no-add), build the commit message from the team's `commits.format` (story id from the branch name,
 * scope from the changed folder), commit, optionally push. The team decides the format in team.yaml; this code knows no team.
 * A hook that stops the commit or the push is reported in plain words (which check, its first lines, what the hook changed itself)
 * with the choices: fix and run again, skip that check, or skip all hooks. Hooks that only reformatted files get one second try.
 */
export async function commitChanges(ctx: Ctx, o: CommitOpts): Promise<string> {
  const said: { leftOut?: string } = {};
  try {
    return await commitWork(ctx, o, said);
  } catch (e) {
    // a commit that stops still says what it left out: the next call no longer sees those files
    if (said.leftOut && e instanceof DpekError) e.message = `${e.message}\n${said.leftOut}`;
    throw e;
  }
}

/**
 * A merge, rebase, cherry-pick or revert that stopped on a conflict is not committed: `git add -A` would mark every conflict
 * resolved and the markers would be in the commit. Checked before anything is staged, so the conflict stays as git left it.
 * A merge whose files hold no markers any more commits (and ends the merge). A file deleted on one side, or not text, has no
 * markers: it stays a conflict until the user chooses (git add, git rm). One git process, only in this state.
 */
function stopWhileUnresolved(root: string, onProtected: () => boolean): boolean {
  const folders = gitFolders(root, {});
  const operation = folders ? operationInProgress(folders.gitDir) : undefined;
  if (!folders || !operation) return false;
  if (operation.op !== "merge") throw new DpekError(`not committed: ${operationNextStep(operation)}; dpek commit is for the work after it`);
  // one entry per side git kept of a conflicted file: stage 1 the common base, 2 this branch, 3 the other branch
  const sides = new Map<string, Set<string>>();
  for (const e of git(root, ["ls-files", "-u", "-z"], { allowFail: true }).split("\0")) {
    const m = /^\d+ [0-9a-f]+ ([123])\t(.+)$/s.exec(e);
    if (m) sides.set(m[2], (sides.get(m[2]) ?? new Set<string>()).add(m[1]));
  }
  const named = (files: string[]) => `${files.slice(0, MAX_NOTE_LINES).join(", ")}${files.length > MAX_NOTE_LINES ? `, and ${files.length - MAX_NOTE_LINES} more` : ""}`;
  const marked = [...new Set([...sides.keys(), ...conflictsOfMerge(folders.gitDir)])].filter((f) => holdsConflictMarkers(join(root, f)));
  if (marked.length) throw new DpekError(`not committed: a merge is in progress and ${marked.length} file(s) still hold conflict markers (<<<<<<<, >>>>>>>): ${named(marked)}. Resolve them in the files, ${mergeEnd(onProtected(), "run the same command again (it commits the merge)")}`);
  const choose = [...sides].filter(([f, s]) => !s.has("2") || !s.has("3") || !isTextFile(join(root, f))).map(([f]) => f);
  if (choose.length) throw new DpekError(`not committed: a merge is in progress and ${choose.length} file(s) hold a conflict without markers (deleted on one side, or not text): ${named(choose)}. Choose for each: git add <file> keeps the one in the folder, git checkout --theirs <file> and then git add <file> takes the other branch's, git rm <file> deletes it; ${mergeEnd(onProtected(), "run the same command again (it commits the merge)")}`);
  return true;
}

/** Is the branch checked out here protected by the team? For a message only: a team file that cannot be read counts as no. */
function protectedHere(root: string): boolean {
  try {
    return isProtected(loadTeam(root), currentBranch(root), root);
  } catch {
    return false;
  }
}

/** Only this caller may commit in a detached worktree, using the checked source branch for team rules. */
export async function commitSelected(ctx: Ctx, o: CommitOpts, paths: string[]): Promise<string> {
  const { commitOnly } = await import("./commitOnly.js");
  return commitOnly(ctx, o, paths, (cwd, branch, before) =>
    commitWork({ ...ctx, cwd }, { ...o, push: false, noAdd: true, json: true }, {}, { branch, before }));
}

async function commitWork(ctx: Ctx, o: CommitOpts, said: { leftOut?: string }, isolated?: { branch: string; before: () => void }): Promise<string> {
  const root = repoRoot(ctx.cwd);
  const merging = stopWhileUnresolved(root, () => protectedHere(root));
  const branch = isolated?.branch ?? currentBranch(root);
  const deploy = ctx.deployment;
  const checkBranch = () => {
    if (deploy && !isolated) deploy.guard(deploy.target.head);
    if (isolated && freshBranchRef(root)) throw new DpekError("The isolated checkout changed branches before the commit.");
    if (o.publication && (o.publication.branch !== branch || freshBranchRef(root) !== `refs/heads/${branch}`))
      throw new DpekError("not committed or pushed: the checkout changed branches before the commit");
  };
  checkBranch();
  const team = teamOrStop(root, "not committed");
  if (isProtected(team, branch, root)) throw new DpekError(merging ? `not committed: '${branch}' is a protected branch and a merge is in progress on it: git commit --no-edit ends it (dpek commit does not commit on a protected branch), or git merge --abort to go back` : protectedRefusal(team, branch, "not committed"));
  const subject = (o.subject ?? "").trim();
  const format = team.commits?.format || (o.type ? DEFAULT_COMMIT_FORMAT : "{subject} (AB#{storyId})");
  const types = team.commits?.types ?? [];
  const messageGiven = () => {
    if (!subject) throw new DpekError('--subject "<what changed>" is required');
    if (o.type && types.length && !types.includes(o.type)) throw new DpekError(`--type must be one of: ${types.join(", ")}`);
    if (/\{type\}/.test(format) && !o.type) throw new DpekError(`--type is required (${types.length ? types.join(", ") : "for example feat, fix"})`);
  };
  // dpek commit --push alone pushes the commits that are there: a message is asked for only when there is something to
  // commit (a merge always needs its commit)
  const pushOnly = !!o.push && !subject && !o.type;
  if (!pushOnly || merging) messageGiven();
  // pre-commit (the framework) skips the hook ids in SKIP; other hook runners ignore it
  const skip = (o.skipHooks ?? []).filter(Boolean);
  const env = hookEnv(root, isolated ? { SKIP: "" } : skip.length ? { SKIP: skip.join(",") } : {});
  // the CLI cannot know who asked: it says what was skipped and that the user must hear it (an agent once skipped ruff on
  // its own three times, and the line then said "at the user's request")
  const skipNote = o.noVerify ? " (all hooks skipped with --no-verify: tell the user; only theirs to ask for)" : skip.length ? ` (skipped: ${skip.join(", ")}: tell the user; only theirs to ask for)` : "";

  const here = relative(root, resolve(ctx.cwd)).replace(/\\/g, "/");
  const keepAll = skip.includes(SKIP_LEFT_OUT);
  // the command that commits a left-out file all the same needs a message, also after dpek commit --push alone
  const keepCommand = `${againCommand(subject ? o : { ...o, subject: "<what changed>", type: o.type ?? (/\{type\}/.test(format) ? "<type>" : undefined) })} --skip-hooks ${SKIP_LEFT_OUT}`;
  if (!o.noAdd) {
    // a set made before dpek wrote info/exclude still has its workspace file untracked in the worktree
    excludeDpekFiles(root);
    // dpek commit --push alone: work that needs a message is said before anything is staged
    if (pushOnly && (keepAll ? hasWorkToCommit(root) : workBesidesLeftOut(root, here, ARTIFACT_EXCLUDES))) messageGiven();
    git(root, ["add", "-A", "--", ".", ...ARTIFACT_EXCLUDES]);
  }
  // the staged names and the lines the test check reads come from one diff (one git process instead of two)
  let stagedDiff = diffWithStatus(root, ["--cached"]);
  const fresh = stagedDiff.files.filter((f) => f.status === "A").map((f) => f.path);
  let left: LeftOut | undefined;
  // staged by name or with left-out kept: Terraform state or a plan file stops at once (no skip says otherwise)
  if (o.noAdd || keepAll) {
    const tf = stagedTerraformArtifacts(stagedDiff.files, root);
    if (tf.length) throw new DpekError(terraformArtifactRefusal(tf));
  }
  if (o.noAdd && !keepAll) {
    // the caller staged the files by name: a text file is theirs to commit; a secret stops the commit, nothing is unstaged
    // In a selected commit the user's uncommitted ignore rules can differ from this checkout.
    // No implicit exception for what looks like a forced "git add" in the isolated copy.
    const secrets = isolated ? fresh.filter(f => looksLikeSecretFile(f, root)) : stagedSecrets(root, fresh);
    const quoted = secrets.map((f) => (/\s/.test(f) ? `"${f}"` : f)).join(" ");
    if (secrets.length) throw new DpekError(`not committed: ${secrets.join(", ")} ${secrets.length === 1 ? "is" : "are"} new, staged and named like a local secret. Unstage: git restore --staged -- ${quoted}, then run the same command again; to commit ${secrets.length === 1 ? "it" : "them"} (only when the user says so): ${againCommand(o)} --skip-hooks ${SKIP_LEFT_OUT}`);
  } else if (!o.noAdd && !keepAll) {
    // a new file that is no work (named like a local secret, or like text written for a dpek command) goes out of the
    // staged set again; the answer says so in one line
    left = leaveOut(root, fresh, here);
    if (left) {
      said.leftOut = leftOutLine(left, keepCommand);
      stagedDiff = diffWithStatus(root, ["--cached"]);
    }
  }
  // Terraform state, a plan file, .terraform/ or crash.log still staged (tracked, forced, or --skip-hooks left-out): never committed
  const tfArtifacts = stagedTerraformArtifacts(stagedDiff.files, root);
  if (tfArtifacts.length) throw new DpekError(terraformArtifactRefusal(tfArtifacts));
  if (pushOnly && stagedDiff.files.length) messageGiven();
  // a conflict nobody resolved outside a merge (git stash pop): its markers are in the lines of this commit. In a merge the
  // other branch's lines are in the diff too, and the conflicted files were read above
  const markers = merging || o.noVerify || skip.includes("conflict-markers") ? [] : addedConflictMarkers(stagedDiff.patch);
  if (markers.length) {
    const again = againCommand(o);
    throw new DpekError(`not committed: ${markers.length} file(s) hold conflict markers (<<<<<<<, >>>>>>>) in the lines of this commit: ${markers.slice(0, MAX_NOTE_LINES).join(", ")}${markers.length > MAX_NOTE_LINES ? `, and ${markers.length - MAX_NOTE_LINES} more` : ""}. Resolve them and run the same command again: ${again}; the markers belong in the file (only when the user says so): ${again} --skip-hooks conflict-markers`);
  }
  // Ruff on only the changed Python files (where the repository uses Ruff): formatted and fixed, staged again in this round
  let ruff: ReturnType<typeof ruffBeforeCommit>;
  if (stagedDiff.files.length && !o.noVerify && !skip.includes("ruff")) {
    ruff = ruffBeforeCommit(root, stagedDiff.files.filter((f) => "ACMR".includes(f.status)).map((f) => f.path), env);
    if (ruff && !o.json) ctx.out(ruff.line);
    if (ruff?.problems.length) {
      const again = againCommand(o);
      throw new DpekError([`not committed: ruff found ${ruff.problems.length} problem(s) it cannot fix in the changed Python files (the pipeline would stop on them):`, ...ruff.problems.slice(0, 20).map((l) => `- ${l}`), `Fix them and run the same command again: ${again}; to commit anyway (only when the user says so): ${again} --skip-hooks ruff`].join("\n"));
    }
    if (ruff?.restaged && isolated)
      throw new DpekError(`Ruff changed the temporary copy. Format the selected Python files in your checkout first: ${stagedDiff.files.filter(f => f.path.endsWith(".py")).map(f => f.path).join(", ")}`);
    if (ruff?.restaged) stagedDiff = diffWithStatus(root, ["--cached"]);
  }
  const staged = stagedDiff.files.map((f) => f.path).filter(Boolean);
  const added = stagedDiff.files.filter((f) => f.status === "A").map((f) => f.path);
  const deleted = stagedDiff.files.filter((f) => f.status === "D").map((f) => f.path);
  const pushHooks = o.push && !o.noVerify ? activeHooks(root, PUSH_HOOKS) : [];
  // a test switched off to get green: said before the commit (a fact; the commit goes on)
  if (staged.length) {
    const { switchedOffInDiff, switchedOffNote } = await import("./testGuard.js");
    const off = switchedOffNote(switchedOffInDiff(stagedDiff));
    if (off) (isolated ? ctx.err : ctx.out)(off);
    // the user's own rule against comments: the comment lines this commit adds, in one note (the commit goes on); once per
    // rule per branch, so an old rule is not quoted again on every commit
    const comments = o.json ? undefined : (await import("./commentNote.js")).commentNoteOnce(root, branch, ctx.env, stagedDiff, (ctx.now ?? Date.now)());
    if (comments) ctx.out(comments);
  }
  // the guidelines on the lines of this commit: the safety net after writing, so no separate guidelines check after every step
  if (staged.length && !o.noVerify && !skip.includes("guidelines")) {
    const { commitGuidelines } = await import("./guidelines.js");
    const g = commitGuidelines(root, team, stagedDiff);
    const item = (f: { source: string; file: string; line?: number; message: string }) => `- ${f.source}: ${f.file}${f.line ? `:${f.line}` : ""}: ${f.message}`;
    if (g.violations.length) {
      const again = againCommand(o);
      throw new DpekError(
        [`not committed: ${g.violations.length} guideline violation(s) on the lines of this commit:`, ...capped(root, "commit-guideline-violations.txt", g.violations.map(item)), `Fix them and run the same command again: ${again}; to commit anyway (only when the user says so): ${again} --skip-hooks guidelines`].join("\n"),
      );
    }
    if (!o.json) {
      // facts about the lines this commit added or changed, never about the rest of a touched file; no order to commit again
      if (g.notes.length) ctx.out([`${g.notes.length} guideline note(s) on lines this commit added or changed (the commit goes on; no extra commit for them: name them in your report, the user decides):`, ...capped(root, "commit-guideline-notes.txt", g.notes.map(item))].join("\n"));
      for (const s of g.skipped) ctx.out(`guidelines: skipped ${s.name}: ${s.why}`);
    }
  }

  // a secret in the staged files, found by the SonarQube CLI when it is on this PC (no process without it): never committed
  const checkSonar = !o.noVerify && !skip.includes("sonar") && !trace.dryRun;
  if (staged.length && checkSonar && (team as { sonar?: { secretsOnCommit?: boolean } }).sonar?.secretsOnCommit !== false) {
    const found = sonarSecrets(root, staged, ctx.env);
    if (found.length) {
      const again = againCommand(o);
      throw new DpekError([`not committed: Sonar found ${found.length} secret(s) in the staged files:`, ...found.map((l) => `- ${l}`), `Take them out, stage again and run the same command: ${again}; a false alarm (only when the user says so): ${again} --skip-hooks sonar`].join("\n"));
    }
  }

  /** Push when the remote branch is not at HEAD yet; a hook that stops it is reported with the choices. */
  const push = async (lead: string, sha: string, checked?: string): Promise<{ pushed: boolean; ms: number; head: string }> => {
    // origin's branch as git last saw it (push or fetch): no network call before the push; a branch another chat moved
    // meanwhile makes the push say "fetch first"
    const head = freshRefSha(root, "HEAD");
    if (!head || !head.startsWith(sha) || freshBranchRef(root) !== `refs/heads/${branch}`)
      throw new DpekError(`${lead}; not pushed: the branch or commit changed. Check the checkout before retrying.`);
    if (o.publication) {
      o.publication.head = head;
      if (!checkSonar) o.publication.sonar = false;
    }
    if (originSha(root, branch) === head) return { pushed: false, ms: 0, head };
    // a push hook that runs the test suite: dpek runs only the tests of the changed files, then the push skips just those
    // test hooks (lint, secrets and format hooks still run); the whole suite runs in CI
    let tested: { ids: string[]; line: string } | undefined;
    if (pushHooks.length) {
      const tc = await import("./testChanged.js");
      try {
        tested = tc.testsBeforePush(ctx, root, branch);
      } catch (e) {
        const msg = (e as Error).message;
        if (!/^tests failed/.test(msg)) throw e;
        const again = againCommand({ ...o, push: true });
        throw new DpekError(`${lead}; not pushed: the tests of the changed files failed before the push (${msg}); the push hook was not started. Fix the code and run again: ${again}; to push anyway (only when the user says so): ${again} --no-verify`);
      }
      const script = tested ? undefined : tc.testsInPushScript(root);
      if (script && !o.json) ctx.out(`note: the pre-push hook (${script}) runs tests itself; to run only the tests of the changed files there, see "Tests on push" in the dpek docs (docs/team-yaml.md)`);
    }
    if (tested && !o.json) ctx.out(tested.line);
    if (checkSonar) {
      try {
        const scan = await sonarBeforePublish(ctx, { root, team, branch, head, target: o.publication?.prTarget });
        if (o.publication) o.publication.sonar = scan;
      } catch (e) {
        if (e instanceof Error) e.message = `${lead}. Not pushed: ${e.message}`;
        throw e;
      }
    }
    if (deploy) await deploy.check(head);
    const pushEnv = tested ? hookEnv(root, { SKIP: [...skip, ...tested.ids].join(",") }) : env;
    if (pushHooks.length && !o.json) ctx.out(`git hooks running on push: ${pushHooks.join(", ")}`);
    const t1 = Date.now();
    const r = o.publication
      ? await pushPrSource(root, branch, head, !!o.noVerify, o.publication.createOnly, o.publication.target, pushEnv)
      : await gitRawAsync(root, ["push", ...(o.noVerify ? ["--no-verify"] : []), "--set-upstream", "origin", `${deploy ? head : "HEAD"}:refs/heads/${branch}`], pushEnv, () => {
          deploy?.guard(head);
          if (freshRefSha(root, "HEAD") !== head || freshBranchRef(root) !== `refs/heads/${branch}`)
            throw new DpekError(`${lead}. Not pushed: the branch or commit changed during checks.`);
        });
    const ms = Date.now() - t1;
    if (deploy && await deploy.confirm(head, r.status === 0)) {
      // A pinned SHA refspec does not identify a local branch to --set-upstream.
      // A local tracking issue must not obscure the verified push and its run.
      if (!o.publication) {
        try { await ensureOriginUpstream(root, branch); }
        catch { ctx.err(`Push confirmed. Check the upstream configuration for ${branch}. Do not repeat the push.`); }
      }
      return { pushed: true, ms, head };
    }
    if (r.status === 0) return { pushed: "pushed" in r ? !!r.pushed : true, ms, head };
    const output = [r.stdout, r.stderr].filter(Boolean).join("\n");
    if (o.publication?.createOnly && /stale info/i.test(output))
      throw new DpekError(`${lead}; not pushed: the remote branch already exists. Fetch origin and check its active PRs before retrying.`);
    // no sign-in for the remote is no hook failure: say so, with the same command to run after signing in
    const signIn = /could not read (Username|Password)|terminal prompts disabled|Cannot prompt because|Authentication failed/i.test(output) ? `; git has no sign-in for origin here: sign in once (a git push in a terminal, or az login), then run again: ${againCommand({ ...o, push: true })}` : "";
    // origin's branch moved on: the same push is refused again until its commits are here, so the way to take them in is the answer
    if (ORIGIN_MOVED.test(output) && !/\[remote rejected\]/.test(output)) {
      const fetchFirst = /\(fetch first\)/.test(output);
      // "(non-fast-forward)" is also this checkout's own commits rewritten after the push: taking origin's in would double them
      const mine = fetchFirst ? undefined : originCommits(root, branch);
      if (mine?.same && !mine.theirs.length) throw new DpekError(`${lead}; not pushed: ${rewrittenText(branch)}${o.asPr ? `, then run again: ${againCommand({ ...o, push: true })}` : ""}`);
      throw new DpekError(`${lead}; ${originMovedText(branch, fetchFirst)}, then run again: ${againCommand({ ...o, push: true })}`);
    }
    // A definitive server rejection left this commit local. Keep all hooks
    // and options. A lost response cannot be treated as a rejected push.
    if (!signIn && /\[remote rejected\]/i.test(output)) {
      const action = o.asPr ? "dpek commit --pr" : "dpek commit --push";
      const where = ctx.allRepos ? "in this repository only, without --all-repos, keeping the other options" : "with all original options";
      const evidence = o.asPr && checked ? `\nLocal checks before the commit: ${checked}` : "";
      throw new DpekError(`${lead}; not pushed: ${firstLines(output)}${evidence}\nIf temporary and retry is authorized: verify HEAD and a clean worktree, then repeat the same ${action} command once ${where}. It resumes the push without a new commit. Keep all hooks.`);
    }
    if (!pushHooks.length || REMOTE_REFUSAL.test(output)) throw new DpekError(`${lead}; not pushed: ${firstLines(output) || "git push failed"}${signIn}`);
    const digest = digestHookOutput(output);
    throw new DpekError(
      formatHookFailure({ what: "push", stages: pushHooks, digest, changedByHooks: [], seconds: secs(ms), again: againCommand({ ...o, push: true }), fullOutputFile: saveHookOutput(root, output), lead, worktreeGitEnv: worktreeGitEnv(root, output), inherited: inheritedFailure(root, digest) }),
    );
  };

  // a merge whose result equals this branch still has its commit to make: that ends the merge
  const marker = !!(o.push && !staged.length && !merging && deploy?.marker(deploy.target.head));
  if (staged.length === 0 && !merging && !marker) {
    // the commit is already there and only the push is left (a pre-push hook stopped it last time)
    if (o.push) {
      const sha = git(root, ["rev-parse", "--short", "HEAD"]);
      const p = await push(`nothing new to commit, ${sha} on ${branch}`, sha);
      if (p.pushed) {
        const tested = o.asPr && !o.noVerify ? (await import("./testChanged.js")).resumedPushTests(root, branch, p.head) : undefined;
        return o.json
          ? JSON.stringify({ sha, branch, pushed: true, files: 0, ...(left ? { leftOut: left } : {}), pushHooks, pushMs: p.ms, noVerify: !!o.noVerify, tested })
          : `pushed ${sha} on ${branch} (nothing new to commit)${skipNote}${pushHooks.length ? ` (push hooks took ${secs(p.ms)})` : ""}${left ? `\n${leftOutLine(left, keepCommand)}` : ""}`;
      }
    }
    throw new DpekError("nothing to commit: no staged or changed files");
  }

  const storyId = o.story ?? workItemFromBranch(branch);
  const scope = o.scope ?? team.commits?.scope ?? inferScope(staged);
  const message = deploymentMessage(formatCommit(format, { type: o.type ?? (marker ? types[0] ?? "chore" : undefined), scope,
    subject: marker ? "Run local feature deployment" : subject, storyId }), deploy?.mode);
  // The repository's hooks may run a long test suite: say so before, and how long it took after, instead of leaving a silent wait.
  const hooks = o.noVerify ? [] : activeHooks(root, COMMIT_HOOKS);
  // a commit hook that runs the test suite (pre-commit framework): only the tests of the changed files run first, then the
  // commit skips just that hook (SKIP), like the push does; the whole suite runs in CI
  let commitEnv = env;
  let tested: { ids: string[]; line: string; what: string } | undefined;
  if (isolated) isolated.before();
  else if (hooks.includes("pre-commit") || (o.testsFirst && !o.noVerify)) {
    const tc = await import("./testChanged.js");
    try {
      tested = tc.testsBeforePush(ctx, root, branch, undefined, "commit", o.testsFirst);
    } catch (e) {
      const msg = (e as Error).message;
      if (!/^tests failed/.test(msg)) throw e;
      const again = againCommand(o);
      throw new DpekError(`not committed: the tests of the changed files failed before the commit (${msg}); the commit hook was not started. Fix the code and run again: ${again}; to commit anyway (only when the user says so): ${again} --no-verify`);
    }
    if (tested) {
      if (!o.json) ctx.out(tested.line);
      commitEnv = hookEnv(root, { SKIP: [...skip, ...tested.ids].join(",") });
    }
  }
  if (hooks.length && !o.json) ctx.out(`git hooks running: ${hooks.join(", ")} (this repository's own hooks; if they run the full test suite it can take minutes)`);
  // not -q: git's own summary line "[<branch> <short sha>] <subject>" names the commit, so no rev-parse --short afterwards
  const commitArgs = ["commit", ...(marker ? ["--allow-empty"] : []), ...(o.noVerify ? ["--no-verify"] : []), "-m", stripSignature(message)];
  checkBranch();
  const t0 = Date.now();
  let r = await gitRawAsync(root, commitArgs, commitEnv);
  let secondTry = 0;
  if (r.status !== 0) {
    checkBranch();
    let output = [r.stdout, r.stderr].filter(Boolean).join("\n");
    if (!hooks.length) throw new DpekError(`git commit failed: ${firstLines(output) || "no message from git"}`);
    // what the hooks changed in the files that were being committed (a formatter rewrote them)
    const changedByHooks = () => {
      const dirty = new Set(git(root, [...PLAIN_PATHS, "diff", "--name-only"], { allowFail: true }).split("\n").filter(Boolean));
      return staged.filter((f) => dirty.has(f));
    };
    let changed = changedByHooks();
    let digest = digestHookOutput(output);
    if (!isolated && digest.onlyFixers) {
      // the hooks only fixed files (format, line endings): take their version and try once more; git may not see a
      // line-ending fix as a change (autocrlf), so the staged files are staged again
      const again = changed.length ? changed : staged.filter((f) => existsSync(join(root, f)));
      if (again.length) git(root, ["add", "--", ...again]);
      secondTry = again.length;
      checkBranch();
      r = await gitRawAsync(root, commitArgs, commitEnv);
      if (r.status !== 0) {
        checkBranch();
        output = [r.stdout, r.stderr].filter(Boolean).join("\n");
        digest = digestHookOutput(output);
        changed = changedByHooks();
      }
    }
    if (r.status !== 0) {
      // keep what the hooks fixed, so the next attempt starts from it
      if (changed.length) git(root, ["add", "--", ...changed], { allowFail: true });
      throw new DpekError(formatHookFailure({ what: "commit", stages: hooks, digest, changedByHooks: changed, seconds: secs(Date.now() - t0), again: againCommand(o), fullOutputFile: saveHookOutput(root, output), worktreeGitEnv: worktreeGitEnv(root, output) }));
    }
  }
  const commitMs = Date.now() - t0;
  const sha = /^\[[^\]\n]*? ([0-9a-f]{4,64})\] /m.exec(r.stdout)?.[1] ?? git(root, ["rev-parse", "--short", "HEAD"]);
  let pushed = false;
  let pushMs = 0;
  if (o.push) {
    const p = await push(`committed ${sha} on ${branch}`, sha, tested?.what);
    pushed = p.pushed;
    pushMs = p.ms;
  }
  const timing = [hooks.length ? `commit hooks took ${secs(commitMs)}` : "", pushHooks.length ? `push hooks took ${secs(pushMs)}` : ""].filter(Boolean).join(", ");
  const retried = secondTry ? ` (the hooks reformatted ${secondTry} file(s); committed on the second try)` : "";
  return o.json
    ? JSON.stringify({ sha, message, branch, pushed, files: staged.length, paths: staged, added, deleted, ...(left ? { leftOut: left } : {}), hooks, pushHooks, commitMs, pushMs, noVerify: !!o.noVerify, skippedHooks: skip, reformattedByHooks: secondTry, ...(tested ? { tested: tested.what } : {}), ...(ruff ? { ruff: ruff.line } : {}) })
    : `committed ${sha} on ${branch}${pushed ? " and pushed" : ""}: ${message}${skipNote}${retried}${timing ? ` (${timing})` : ""}\n${staged.length ? filesLine(staged, added, deleted) : "files (0): none differ from this branch; the commit ends the merge"}${left ? `\n${leftOutLine(left, keepCommand)}` : ""}${[...(await wikiNotes(ctx.env, root, staged)), ...(await errorNotes(ctx, branch))].map((l) => `
${l}`).join("")}`;
}

/** Errors of this branch without a saved fix (dpek errors): one line each, so the fix of this commit is kept. */
async function errorNotes(ctx: Ctx, branch: string): Promise<string[]> {
  try {
    const open = (await import("./workErrors.js")).openErrorLines(ctx.env, branch, (ctx.now ?? Date.now)());
    return [...open, ...(await (await import("./errorsWiki.js")).maybePublish(ctx))];
  } catch {
    return [];
  }
}

/** The linked wiki pages these files touch (dpek wiki links): one line each, the command that updates the page. */
async function wikiNotes(env: NodeJS.ProcessEnv, root: string, files: string[]): Promise<string[]> {
  try {
    const { allLinks, matchLinks, matchLine } = await import("./wikiLinks.js");
    const { basename } = await import("node:path");
    return matchLinks(allLinks(env, root), { files, repo: basename(root) }).map((m) => matchLine(m));
  } catch {
    return [];
  }
}

/**
 * Does this repository lint (and format) Python with Ruff? Its own settings say so: pyproject.toml [tool.ruff], ruff.toml,
 * the pre-commit config, or a pipeline file at the top. Format only where the repository formats with Ruff, so a commit never
 * rewrites a whole file in a repository that does not.
 */
export function ruffUse(root: string): { check: boolean; format: boolean } {
  const read = (f: string) => {
    try {
      return readFileSync(join(root, f), "utf8");
    } catch {
      return "";
    }
  };
  let top: string[] = [];
  try {
    top = readdirSync(root).filter((f) => /\.ya?ml$/i.test(f));
  } catch {
    /* unreadable folder: only the known files */
  }
  const texts = ["pyproject.toml", "ruff.toml", ".ruff.toml", ".pre-commit-config.yaml", ...top].map(read).join("\n");
  const ownFile = [".ruff.toml", "ruff.toml"].find((f) => existsSync(join(root, f)));
  const check = !!ownFile || /\[tool\.ruff|\bruff\b/.test(texts);
  // the pipeline step "ruff on the changed files" checks the format too: a repository with Ruff settings gets both
  const format = check;
  return { check, format };
}

/**
 * Ruff on only the changed Python files, before the commit: format (where the repository formats with Ruff) and `check --fix`,
 * the fixed files staged again in the same round; what Ruff cannot fix stops the commit with its lines. The project's .venv
 * first on PATH. Ruff not installed: one line, the commit goes on (the pipeline lints).
 */
export function ruffBeforeCommit(root: string, files: string[], env: NodeJS.ProcessEnv | Record<string, string> | undefined): { line: string; problems: string[]; restaged: number } | undefined {
  const py = files.filter((f) => /\.py$/i.test(f) && existsSync(join(root, f)));
  if (!py.length) return undefined;
  const use = ruffUse(root);
  if (!use.check) return undefined;
  const before = new Map(py.map((f) => [f, readFileSync(join(root, f), "utf8")]));
  const opts = { cwd: root, env: { ...process.env, ...(env ?? {}) }, encoding: "utf8" as const, windowsHide: true, timeout: 120_000 };
  // ruff.exe (or bin/ruff) started directly; a ruff.cmd shim or an unsure path goes through the shell
  const exe = withoutShell("ruff", root, opts.env)?.cmd;
  const quote = (p: string) => (/[\s"']/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p);
  const run = (args: string[]) => (exe ? spawnSync(exe, [...args, ...py], opts) : spawnSync(["ruff", ...args, ...py.map(quote)].join(" "), { ...opts, shell: true }));
  const missing = (r: { error?: Error; status: number | null; stderr?: string }) => !!r.error || r.status === 127 || /not recognized as an internal or external command|command not found/i.test(r.stderr ?? "");
  const notRun = { line: `ruff: not installed in the project's .venv or on PATH; not run on ${py.length} changed Python file(s) (the pipeline lints them)`, problems: [], restaged: 0 };
  let formatted = 0;
  if (use.format) {
    const f = run(["format", "--no-cache"]);
    if (missing(f)) return notRun;
    formatted = Number(/(\d+) files? reformatted/.exec(`${f.stdout}\n${f.stderr}`)?.[1] ?? 0);
  }
  const c = run(["check", "--fix", "--no-cache", "--output-format=concise"]);
  if (missing(c)) return notRun;
  const changed = py.filter((f) => readFileSync(join(root, f), "utf8") !== before.get(f));
  if (changed.length) git(root, ["add", "--", ...changed]);
  const said = `${c.stdout ?? ""}`
    .split("\n")
    .map((l) => l.trim().replace(/\\/g, "/"))
    .filter(Boolean);
  // Ruff itself failed (its settings, an internal error): said, never "clean"; the commit goes on, the pipeline lints
  if (c.status !== 0 && c.status !== 1) {
    const why = `${c.stderr ?? ""}`.split("\n").map((l) => l.trim()).find(Boolean);
    return { line: `ruff could not check the ${py.length} changed Python file(s) (exit ${c.status ?? c.signal}${why ? `: ${why}` : ""}); not linted here (the pipeline lints them)`, problems: [], restaged: changed.length };
  }
  // `path:line:col: CODE text`; the path may hold spaces (a Fabric item folder is "<Display Name>.Notebook")
  let problems = said.filter((l) => /^.+\.py:\d+:\d+: /.test(l));
  // Ruff says there are problems in lines of another form: its own lines, without the summary
  if (c.status === 1 && !problems.length) problems = said.filter((l) => !/^(Found \d+ errors?|\[\*\] |No fixes available|All checks passed)/.test(l));
  if (c.status === 1 && !problems.length) problems = ["ruff ended with problems and named none: run ruff check on the changed files"];
  const fixed = Number(/Fixed (\d+) error/.exec(`${c.stdout}\n${c.stderr}`)?.[1] ?? 0);
  const done = [use.format ? `${formatted} reformatted` : "", fixed ? `${fixed} fixed` : "", problems.length ? `${problems.length} problem(s) left` : "clean"].filter(Boolean).join(", ");
  return { line: `ruff on ${py.length} changed Python file(s)${use.format ? " (check and format)" : " (check)"}: ${done}${changed.length ? `; ${changed.length} file(s) staged again` : ""}`, problems, restaged: changed.length };
}

/**
 * dpek test changed: Ruff on the changed Python files (against origin's default branch and uncommitted), check and format check,
 * nothing changed; one line. "" when the repository does not use Ruff or nothing Python changed.
 */
export function ruffReport(cwd: string): string {
  let root: string;
  try {
    root = repoRoot(cwd);
  } catch {
    return "";
  }
  if (!ruffUse(root).check) return "";
  const files = git(root, [...PLAIN_PATHS, "status", "--porcelain", "--untracked-files=all"], { allowFail: true })
    .split("\n")
    .map((l) => l.slice(3).trim().replace(/^"|"$/g, ""))
    .filter((f) => /\.py$/i.test(f) && existsSync(join(root, f)));
  if (!files.length) return "";
  const env = { ...process.env, ...(hookEnv(root, {}) ?? {}) };
  const exe = withoutShell("ruff", root, env)?.cmd;
  const run = (args: string[]) => (exe ? spawnSync(exe, [...args, ...files], { cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 120_000 }) : spawnSync(["ruff", ...args, ...files.map((f) => `"${f}"`)].join(" "), { cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 120_000, shell: true }));
  const c = run(["check", "--no-cache", "--output-format=concise"]);
  if (c.error || c.status === 127 || /not recognized as an internal|command not found/i.test(c.stderr ?? "")) return `ruff: not installed in the project's .venv or on PATH; the pipeline lints the ${files.length} changed Python file(s)`;
  const f = run(["format", "--check", "--no-cache"]);
  const problems = `${c.stdout ?? ""}`.split("\n").filter((l) => /\.py:\d+:\d+: /.test(l)).length;
  const unformatted = `${f.stdout ?? ""}`.split("\n").filter((l) => /^Would reformat/.test(l)).length;
  // only an exit 0 is clean: problems in lines of another form, or a Ruff that failed, are said as such
  const checked = problems ? `${problems} problem(s)` : c.status === 0 ? "check clean" : c.status === 1 ? "check found problems" : `check could not run (exit ${c.status ?? c.signal})`;
  return `ruff on ${files.length} uncommitted Python file(s): ${checked}, ${unformatted ? `${unformatted} file(s) not formatted` : "format clean"}${problems || unformatted ? " (dpek commit fixes what Ruff can and stops on the rest)" : ""}`;
}

/** The files a failed pre-push hook names, when none of them changed in the commits being pushed: the failure is inherited. */
function inheritedFailure(root: string, digest: ReturnType<typeof digestHookOutput>): string[] | undefined {
  const named = filesNamedBy(digest);
  if (!named.length) return undefined;
  const own = new Set(git(root, [...PLAIN_PATHS, "log", "--name-only", "--format=", "HEAD", "--not", "--remotes=origin"], { allowFail: true }).split("\n").map((f) => f.trim()).filter(Boolean));
  return own.size && named.every((f) => !own.has(f)) ? named : undefined;
}

/**
 * The environment of the commit and push hooks: the project's own virtual environment (`.venv`, `venv`; uv makes `.venv`)
 * first on PATH, so a hook runs the project's Python, ruff or pre-commit and not whatever the shell found first.
 */
export function hookEnv(root: string, extra: Record<string, string>, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Record<string, string> | undefined {
  const bin = platform === "win32" ? "Scripts" : "bin";
  const venv = projectVenv(root, platform)?.venv;
  if (!venv) return Object.keys(extra).length ? extra : undefined;
  // Windows keeps "Path": set the key the process already has, never a second one
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  return { ...extra, VIRTUAL_ENV: venv, [key]: [join(venv, bin), env[key]].filter(Boolean).join(delimiter) };
}

/**
 * The folders whose `.venv` or `venv` counts for `root`, in order: the folder itself, the main checkout of a linked worktree
 * (the parent of git's common dir) and, in a worktree set, the source clone of this repository (the set file names it: the
 * clone the user installed the packages in can be another one than the checkout git links the worktree to). Files only.
 */
export function venvFolders(root: string): string[] {
  const out = [resolve(root)];
  const add = (d: string | undefined) => {
    if (d && !out.some((x) => x.toLowerCase() === resolve(d).toLowerCase())) out.push(resolve(d));
  };
  const g = gitFolders(root, {});
  if (g && g.commonDir !== g.gitDir && basename(g.commonDir) === ".git") add(dirname(g.commonDir));
  // the set file is in the folder above the repository (or one more up)
  for (const dir of [dirname(resolve(root)), dirname(dirname(resolve(root)))]) {
    const set = readSetFile(dir);
    if (!set) continue;
    const mine = [set.top, ...(set.top.others ?? [])].flatMap((s) => s.repos ?? []).find((r) => resolve(r.path).toLowerCase() === resolve(root).toLowerCase());
    add(mine?.source);
    break;
  }
  return out;
}

/**
 * The project's virtual environment: the one in `root`, else the one of the main checkout of this worktree, else the one of
 * the set's source clone (venvFolders; a worktree is made without one, and the shell's own Python seldom has the project's
 * packages). Files only, no process.
 */
export function projectVenv(root: string, platform: NodeJS.Platform = process.platform): { venv: string; borrowedFrom?: string } | undefined {
  const bin = platform === "win32" ? "Scripts" : "bin";
  const venvIn = (dir: string) => [".venv", "venv"].map((v) => join(dir, v)).find((v) => existsSync(join(v, bin)));
  const own = venvIn(root);
  if (own) return { venv: own };
  for (const dir of venvFolders(root).slice(1)) {
    const theirs = venvIn(dir);
    if (theirs) return { venv: theirs, borrowedFrom: dir };
  }
  return undefined;
}

/** Is a program of this name in one of the PATH folders (files only, no process)? */
function onPath(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  return (env[key] ?? "").split(delimiter).filter(Boolean).some((dir) => exts.some((e) => existsSync(join(dir, name + e))));
}

/** A test or lint command that starts a Python tool: these get `uv run` in front when uv supplies the environment. */
const PYTHON_TOOL = /^\s*(python[\d.]*|py|pytest|ruff|robot)(\.exe)?(\s|$)/i;

export interface TestEnv {
  /** variables for the child process (the virtual environment first on PATH, VIRTUAL_ENV, PYTHONPATH for a borrowed one) */
  env: Record<string, string>;
  /** the one line that says which Python the run uses */
  note?: string;
  /** no virtual environment but uv.lock and uv: what goes in front of a Python command (`uv run --project "<root>"`) */
  uvRun?: string;
}

/**
 * The environment of a test run: the project's virtual environment (projectVenv) first on PATH, for every run. With a
 * borrowed one this worktree's own code comes first on PYTHONPATH: the main checkout may be installed there as an editable
 * package, and the tests must import the code of this worktree, not that one. No virtual environment, but a `uv.lock` in
 * the repository and `uv` on the PATH: uv supplies it (`uvRun`). `note` says in one line which Python is used. Undefined:
 * the Python on the PATH, as before (noVenvHint says where was looked).
 */
export function testEnv(root: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): TestEnv | undefined {
  const base = hookEnv(root, {}, env, platform);
  const found = base ? projectVenv(root, platform) : undefined;
  if (base && found) {
    const python = join(found.venv, platform === "win32" ? "Scripts" : "bin", platform === "win32" ? "python.exe" : "python");
    if (!found.borrowedFrom) return { env: base, note: `python: ${python} (this folder's own ${basename(found.venv)})` };
    const own = [root, join(root, "src")].filter((d) => existsSync(d));
    return {
      env: { ...base, PYTHONPATH: [...own, env.PYTHONPATH].filter(Boolean).join(delimiter) },
      note: `python: ${python} (the venv of ${found.borrowedFrom}; this worktree has none, its own code comes first)`,
    };
  }
  if (existsSync(join(root, "uv.lock")) && onPath("uv", env, platform)) {
    return { env: {}, uvRun: `uv run --project "${root}"`, note: `python: uv run --project ${root} (uv.lock; no .venv or venv in ${venvFolders(root).join(", ")})` };
  }
  return undefined;
}

/** The command as the run starts it: a Python tool goes through `uv run` when uv supplies the environment (testEnv.uvRun). */
export function withTestEnv(command: string, py: TestEnv | undefined): string {
  return py?.uvRun && PYTHON_TOOL.test(command) ? `${py.uvRun} ${command.trim()}` : command;
}

/**
 * For a run that found no virtual environment and then missed a module: where dpek looked and how to give the repository
 * one. One sentence for the "not run here" line.
 */
export function noVenvHint(root: string): string {
  const folders = venvFolders(root);
  const home = folders[1] ?? folders[0];
  return `no virtual environment was found (looked for .venv and venv in ${folders.join(", ")}; no uv.lock with uv on the PATH), so the Python on the PATH ran the tests. Fix: create one in ${home} (python -m venv .venv, then install the project's packages there) or run 'uv sync' there, then run dpek test changed --run again`;
}

export type CommitToPrOpts = CommitOpts;

/** Read the author's file exactly once, before creating a branch, staging, running hooks or pushing. */
function preparePrBody(root: string, cwd: string, path: string): string {
  const full = resolve(cwd, path);
  const outside = (base: string, file: string) => {
    const rel = relative(base, file);
    return rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel);
  };
  if (!existsSync(full) || !lstatSync(full).isFile()) throw new DpekError("--body-file must name a readable text file. Write a regular file outside the repository first, then pass its path.");
  // A file in the checkout could be swept up by git add -A, including when a retry keeps left-out files.
  if (!outside(root, full) || !outside(realpathSync(root), realpathSync(full)))
    throw new DpekError("save --body-file outside this repository so it cannot be committed together with the code");
  const body = readUtf8(full);
  if (!body.trim() || body.includes("\0")) throw new DpekError("--body-file must contain non-empty pull request text");
  return body;
}

/** Select once before staging. The PR command checks again after the tests, hooks and push. */
async function beforeCommitPr(ctx: Ctx, root: string, branch: string, reuse: PrCreateReuse) {
  if (!reuse.before) {
    const { repoClientAt } = await import("./context.js");
    const { prForCreation } = await import("./pr.js");
    const pr = await prForCreation(reuse.client ?? repoClientAt(ctx, root).client, branch, reuse.explicitTarget);
    reuse.before = { branch, pr };
  }
  return reuse.before.pr;
}

/** Check predictable refusals before staging anything. The PR command still checks the final text and
 * the current policy after the tests and hooks. */
async function checkPrBeforeCommit(ctx: Ctx, root: string, team: ReturnType<typeof loadTeam>, branch: string, o: CommitToPrOpts, reuse: PrCreateReuse, body?: string, target?: string): Promise<void> {
  const { shellSafeText, checkNoise } = await import("./prNoise.js");
  const { withoutTldr } = await import("./prTldr.js");
  if (body === undefined) {
    checkNoise(shellSafeText(o.summaryText ?? o.subject ?? "", "created"), "created");
  } else {
    const { prBodyWithSummary, checkedPrDescription } = await import("./prDescription.js");
    const { refTemplateSource, resolvePrTemplate } = await import("./prTemplate.js");
    const { emptyFor, parseSections } = await import("./templates.js");
    const { targetHere } = await import("./baseBranch.js");
    const { VagueActionsError, isActionHeading, isVagueActions } = await import("./prActions.js");
    const authorBody = withoutTldr(body);
    const check = (branchTarget: string) => {
      const tpl = resolvePrTemplate(branchTarget, refTemplateSource(root, reuse.templates), team);
      const headings = tpl ? parseSections(tpl.content).sections.map((s) => s.heading) : [];
      const prepared = prBodyWithSummary(authorBody, headings, emptyFor(team), o.summaryText, o.subject);
      const given = shellSafeText(prepared.given, "created");
      checkedPrDescription(team, { tpl, given, code: {}, fallback: {} });
    };
    const candidate = target ?? targetHere(ctx, root, { branch, team }).target;
    const actualTarget = async () => {
      const open = await beforeCommitPr(ctx, root, branch, reuse);
      return open?.targetRefName ? shortBranch(open.targetRefName) : candidate;
    };
    // A filled body may name an action that the inferred template omits. If it looks vague, use the actual PR target
    // first so we do not miss it or refuse a section that would be dropped. Valid ordinary evidence needs no extra GET.
    const actionLooksVague = parseSections(authorBody).sections.some((s) => isActionHeading(s.heading, team.pullRequest?.actionSections) && isVagueActions(s.body, emptyFor(team)));
    if (!target && actionLooksVague) {
      check(await actualTarget());
    } else {
      try {
        check(candidate);
      } catch (e) {
        // A body heading may also map to a configured action section. Verify a different actual target before refusing.
        if (target || !(e instanceof VagueActionsError)) throw e;
        const actual = await actualTarget();
        if (actual === candidate) throw e;
        check(actual);
      }
    }
  }
  const story = o.story ?? workItemFromBranch(branch);
  if (!story || o.draft || o.anyway || !team.pullRequest?.draftUntilCriteriaProven) return;
  const { repoClientAt } = await import("./context.js");
  const client = reuse.client ?? repoClientAt(ctx, root).client;
  const { requiredPrCriteria, notProvenError } = await import("./e2e/prSection.js");
  const blocked = await requiredPrCriteria(ctx, client, story, team).then(
    (c) => c && c.status.proven < c.status.total ? notProvenError(c.status, story, c.lang, "push") : undefined,
    (e: Error) => e,
  );
  // Tests, hooks and the push can outlive this snapshot. Let PR creation read
  // current criteria once, even when it uses this same pinned client.
  (await import("./ado.js")).forgetWorkItem(client, story);
  if (!blocked) return;
  // A retry can leave a draft open without publishing it, even when --draft was omitted.
  if (o.draft === undefined && (await beforeCommitPr(ctx, root, branch, reuse))?.isDraft) return;
  throw blocked;
}

/** Branches that are a target, never the place for a fix: protected ones, origin's default branch and the usual names. */
function isTargetBranch(root: string, team: ReturnType<typeof loadTeam>, branch: string): boolean {
  return isProtected(team, branch, root) || ["main", "master", "staging", "develop", "development", originDefaultBranch(root)].includes(branch);
}

async function unusedFeature(root: string, subject?: string) {
  const { slugify } = await import("./slug.js");
  const base = `feature/${slugify(subject ?? "fix", 40)}`;
  let name = base;
  for (let i = 2; git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], { allowFail: true }).trim(); i++) name = `${base}-${i}`;
  return name;
}

export async function plannedFeature(cwd: string, subject?: string) {
  const root = gitFolders(cwd)?.root;
  if (!root || !existsSync(join(root, "cicd/cd_pipeline.yaml"))) return;
  if (isTargetBranch(root, teamOrStop(root, "not committed"), currentBranch(root))) return unusedFeature(root, subject);
}

/**
 * dpek commit --pr: the fast path from a fix to a pull request in one call. On a target or protected branch a feature/<subject>
 * branch is made first (the changes come along); Ruff and only the tests of the changed files run before the commit; commit
 * and push; the PR is created, or the open one updated, with the team template filled (and the release level in the title of a release PR).
 * Ends with one line: the PR link, what was tested and what not.
 */
export async function commitToPr(ctx: Ctx, o: CommitToPrOpts): Promise<string> {
  if (!o.subject?.trim()) throw new DpekError('what changed is required: dpek commit --pr --subject "<what changed>" [--summary-text "<functional, 1-2 sentences for the PR>"]');
  const root = repoRoot(ctx.cwd);
  const body = ctx.allRepos?.body;
  const preparedBody = body && body.file === o.bodyFile ? body.text
    : o.bodyFile !== undefined ? preparePrBody(root, ctx.cwd, o.bodyFile) : undefined;
  const team = teamOrStop(root, "not committed");
  let branch = currentBranch(root);
  let target = o.target;
  const said: string[] = [];
  let note = "";
  const fromTarget = isTargetBranch(root, team, branch);
  if (fromTarget) {
    // nothing changed on the target: no branch is made for nothing
    if (!git(root, ["status", "--porcelain", "--untracked-files=normal"], { allowFail: true }).trim()) throw new DpekError(`nothing to commit on ${branch}: make the fix first, then dpek commit --pr`);
    // the fix starts on the target itself: a feature branch from here, the uncommitted changes come along
    const { repoNameOf } = await import("./branch.js");
    const name = await unusedFeature(root, o.subject);
    if (ctx.deployment && ctx.deployment.target.branch !== name) throw new DpekError("The proposed feature branch changed. Choose the deployment again.");
    // --target, else team.yaml (the branches.targets rule for the new branch, then defaultTarget), else the branch the fix was made on
    const rule = target ? undefined : branchTargetFor(team, name);
    target ??= rule?.target ?? defaultTargetFor(team, repoNameOf(root)) ?? branch;
    said.push(`on ${branch}: made ${name} for this fix (PR to ${target})`);
    // the rule sends the new branch somewhere else than where the fix was made: said once, the PR is made all the same
    if (rule && rule.target !== branch) {
      const { cutElsewhereText } = await import("./baseBranch.js");
      note = cutElsewhereText(name, branch, rule.pattern, rule.target);
      said.push(`note: ${note}`);
    }
    branch = name;
  }
  if (target === branch) throw new DpekError(`you are on the target branch '${branch}'; check out a feature branch first`);
  const { repoClientAt } = await import("./context.js");
  const { client } = repoClientAt(ctx, root);
  const reuse: PrCreateReuse = { templates: new Map(), explicitTarget: o.target, client, textCommit: !o.json };
  const publication: NonNullable<CommitOpts["publication"]> = {
    branch, createOnly: !originSha(root, branch), target: trace.dryRun ? undefined : bindPrPushTarget(root, client.remote),
  };
  await checkPrBeforeCommit(ctx, root, team, branch, o, reuse, preparedBody, target);
  if (!publication.createOnly || o.target) {
    const open = await beforeCommitPr(ctx, root, branch, reuse);
    if (target && !o.target) (await import("./pr.js")).checkExistingPrTarget(open, target);
  }
  const activeTarget = reuse.before?.pr?.targetRefName;
  publication.prTarget = target ?? (activeTarget ? shortBranch(activeTarget) : undefined);
  if (fromTarget) git(root, ["switch", "-q", "-c", branch]);
  for (const l of said) if (!o.json) ctx.out(l);
  // a commit format with {type} and no --type: a fix (or the team's first type)
  const types = team.commits?.types ?? [];
  const type = o.type ?? (/\{type\}/.test(team.commits?.format || DEFAULT_COMMIT_FORMAT) ? (types.includes("fix") || !types.length ? "fix" : types[0]) : undefined);
  let committed: { sha?: string; tested?: string; ruff?: string; pushed?: boolean; files?: number; paths?: string[]; added?: string[]; deleted?: string[]; leftOut?: LeftOut } = {};
  try {
    committed = JSON.parse(await commitChanges(ctx, { ...o, type, push: true, asPr: true, publication, testsFirst: true, json: true }));
    reuse.pushed = committed.pushed;
  } catch (e) {
    // the commit is there already and pushed (commitChanges pushes an unpushed one itself): only the PR is left
    if (!/^nothing to commit/.test((e as Error).message)) throw e;
    committed = { tested: "nothing new since the last push" };
  }
  if (!publication.head) throw new DpekError("could not verify the commit to publish, PR not changed");
  reuse.source = { branch, head: publication.head };
  reuse.sonar = publication.sonar;
  if (!o.json) {
    if (committed.ruff) ctx.out(committed.ruff);
    if (committed.tested && committed.files !== 0) ctx.out(`tests before the commit: ${committed.tested}`);
    if (committed.sha) ctx.out(committed.files
      ? `committed ${committed.sha} on ${branch}${committed.pushed ? " and pushed" : " (already on origin)"}`
      : `pushed ${committed.sha} on ${branch} (nothing new to commit)`);
    if (committed.paths?.length) ctx.out(filesLine(committed.paths, committed.added ?? [], committed.deleted ?? []));
    if (committed.leftOut) ctx.out(leftOutLine(committed.leftOut, `${againCommand({ ...o, type, asPr: true })} --skip-hooks ${SKIP_LEFT_OUT}`));
  }
  const { createPr, prSummaryAfterWrite } = await import("./pr.js");
  const pr = JSON.parse(await createPr(ctx, { summaryText: o.summaryText, summaryFallback: o.subject, preparedBody, target, draft: o.draft, anyway: o.anyway, workItem: o.story, json: true, ...(type ? { kind: type } : {}) }, reuse).catch((e) => {
    // Retain the original gate or uncertain-write error and its recovery advice.
    if (committed.pushed && e instanceof Error && !/^(?:commits )?pushed to /.test(e.message))
      e.message = `commits pushed to '${branch}'. PR step: ${e.message}`;
    throw e;
  })) as { id: number; url: string; action: string; target?: string; testsPending?: import("./prPendingTest.js").PendingTest; requiredEmpty?: string[]; note?: string };
  if (ctx.allRepos) ctx.allRepos.prId = pr.id;
  // on a branch that was there already: createPr says when its branches.targets rule and its branch point differ
  if (pr.note && !note && !o.json) ctx.out(`note: ${pr.note}`);
  note ||= pr.note ?? "";
  const tested = committed.tested ?? "none: the tests were skipped (tell the user)";
  // the team's integration test for this branch (Robot or a functional pipeline in team.yaml): the agent offers it after the PR
  const { pendingFunctionalTest, pendingHint } = await import("./prPendingTest.js");
  // what the PR is compared with: the target of this call, else the PR's, else the branch's target as every command names it
  const { targetHere } = await import("./baseBranch.js");
  const versus = target ?? pr.target ?? targetHere(ctx, root, { branch, team }).target;
  const comparison = reuse.comparison;
  // Recheck the refs after the PR operation; a hook, push or concurrent fetch may have changed either one.
  const same = comparison && comparison.root === root && comparison.target === versus && canReuseGitObjects(root)
    && comparison.head === freshRefSha(root, "HEAD") && comparison.targetSha === freshRefSha(root, `origin/${versus}`);
  const files = same ? comparison.files : git(root, [...PLAIN_PATHS, "diff", "--name-only", `origin/${versus}...HEAD`], { allowFail: true }).split("\n").filter(Boolean);
  // the size of the PR's diff and its whitespace-only lines: the agent takes those out, the reviewer reads less
  const { diffSize, diffSizeLine } = await import("./diffSize.js");
  const mb = same ? comparison.base : git(root, ["merge-base", `origin/${versus}`, "HEAD"], { allowFail: true }).trim();
  const size = mb ? diffSize(root, mb, same ? comparison.head : undefined) : undefined;
  const integration = pendingFunctionalTest(root, team, { files, branch, nl: team.language === "nl" });
  const notTested = [ctx.deployment?.mode === "local" ? "the whole suite ([skip ci] may suppress CI)" : "the whole suite (CI runs it)", ...(integration ? [integration.what] : []), ...(pr.requiredEmpty?.length ? [`template still empty: ${pr.requiredEmpty.join(", ")} (dpek pr fill)`] : [])].join("; ");
  const integrationPart = integration?.command ? `integration test: ${integration.command}` : "integration test: none set for this repository (team.yaml robot or pipelines)";
  if (o.json) return JSON.stringify({ ...pr, ...(note ? { note } : {}), branch, sha: committed.sha, ...(committed.paths ? { paths: committed.paths, added: committed.added ?? [] } : {}), ...(committed.leftOut ? { leftOut: committed.leftOut } : {}), tested, ruff: committed.ruff, notTested, ...(integration ? { integration } : {}), ...(size ? { diff: size } : {}) });
  const rules = await prSummaryAfterWrite(ctx);
  const wiki = [...(await wikiNotes(ctx.env, root, files)), ...(await errorNotes(ctx, branch))];
  return `PR !${pr.id} ${pr.action}: ${pr.url} | tested: ${tested}${committed.ruff ? `; ${committed.ruff}` : ""} | not tested: ${notTested} | ${integrationPart}${pr.testsPending && !pr.testsPending.command ? ` | ${pendingHint(pr.testsPending)}` : ""}${size ? ` | ${diffSizeLine(size)}` : ""}${reuse.linkNote ? ` | ${reuse.linkNote}` : ""}${wiki.map((l) => ` | ${l}`).join("")}${rules.map((l) => `\n${l}`).join("")}`;
}
