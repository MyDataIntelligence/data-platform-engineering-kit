import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Ctx } from "./lib/context.js";
import { withPresentation } from "./lib/personalOutput.js";
import { findSet } from "./lib/setInfo.js";
import { DpekError, PrChoiceRequired, WAIT_AGAIN_EXIT } from "./lib/errors.js";
import { prPositional } from "./lib/cliargs.js";
import { cliVersion } from "./lib/pack.js";
import { agentOf, setTrace } from "./lib/trace.js";
import { setAdoCacheMode } from "./lib/adoCache.js";
import { runAllRepos, wantsAllRepos } from "./lib/allRepos.js";
import { isInside } from "./lib/gitx.js";
import { appendJournal, isJournaled } from "./lib/journal.js";

export type CommandFn = (argv: string[], ctx: Ctx) => Promise<void>;

/** A command whose module is loaded when it runs: a call loads only what it needs (start-up ~0.15 s faster). */
const lazy =
  (load: () => Promise<{ run: CommandFn }>): CommandFn =>
  async (argv, ctx) =>
    (await load()).run(argv, ctx);

/** `dpek review show 42`: a PR number or link right after the subcommand is its --pr (lib/cliargs.ts prPositional). */
const prRefFirst =
  (fn: CommandFn, without: string[] = [], many?: string): CommandFn =>
  async (argv, ctx) =>
    fn(argv[0] && !without.includes(argv[0]) ? [argv[0], ...prPositional(argv.slice(1), argv[0] === many)] : argv, ctx);

/**
 * Command registry. To add a command: create src/commands/<name>.ts exporting
 * `run(argv, ctx)` and add one line here. Commands print through ctx.out and
 * throw DpekError for user-facing failures.
 */
export const commands: Record<string, CommandFn> = {
  pr: prRefFirst(async (argv, ctx) => {
    const sub = argv[0];
    const prAdmin = await import("./commands/pr-admin.js");
    if (prAdmin.PR_ADMIN_SUBS.includes(sub)) return prAdmin.run(argv, ctx);
    const prList = await import("./commands/pr-list.js");
    if (prList.PR_LIST_SUBS.includes(sub)) return prList.run(argv, ctx);
    const prPolicy = await import("./commands/pr-policy.js");
    if (prPolicy.PR_POLICY_SUBS.includes(sub)) return prPolicy.run(argv, ctx);
    const review = await import("./commands/review.js");
    if (review.PR_EXTRA_SUBS.includes(sub)) return review.runPrExtra(argv, ctx);
    return (await import("./commands/pr.js")).run(argv, ctx);
  }, ["create", "list", "impact", "copy"]),
  comments: prRefFirst(lazy(() => import("./commands/comments.js")), [], "threads"),
  init: lazy(() => import("./commands/init.js")),
  skills: lazy(() => import("./commands/skills.js")),
  doctor: lazy(() => import("./commands/doctor.js")),
  report: lazy(() => import("./commands/report.js")),
  speed: lazy(() => import("./commands/speed.js")),
  fabric: lazy(() => import("./commands/fabric.js")),
  dbt: lazy(() => import("./commands/dbt.js")),
  robot: lazy(() => import("./commands/robot.js")),
  "cherry-pick": lazy(() => import("./commands/cherry-pick.js")),
  branch: lazy(() => import("./commands/branch.js")),
  pipeline: lazy(() => import("./commands/pipeline.js")),
  batch: lazy(() => import("./commands/batch.js")),
  work: lazy(() => import("./commands/work.js")),
  story: async (argv, ctx) => {
    const sub = argv[0];
    // named here, not read from the module: the other story commands must not load the impact analysis
    if (["plan", "proof", "run", "resume"].includes(sub)) return (await import("./commands/autopilot.js")).run(argv, ctx);
    const storyContext = await import("./commands/story-context.js");
    if (storyContext.STORY_CONTEXT_SUBS.includes(sub)) return storyContext.run(argv, ctx);
    const storyMemory = await import("./commands/story-memory.js");
    if (storyMemory.STORY_MEMORY_SUBS.includes(sub)) return storyMemory.run(argv, ctx);
    const storyBranches = await import("./commands/story-branches.js");
    if (storyBranches.STORY_BRANCHES_SUBS.includes(sub)) return storyBranches.run(argv, ctx);
    const storyE2e = await import("./commands/e2e.js");
    if (storyE2e.STORY_E2E_SUBS.includes(sub)) return storyE2e.runStoryE2e(argv, ctx);
    const storyFlow = await import("./commands/story-flow.js");
    if (storyFlow.STORY_FLOW_SUBS.includes(sub)) return storyFlow.run(argv, ctx);
    return (await import("./commands/story.js")).run(argv, ctx);
  },
  worktree: lazy(() => import("./commands/worktree.js")),
  recent: lazy(() => import("./commands/recent.js")),
  review: prRefFirst(lazy(() => import("./commands/review.js"))),
  wiki: lazy(() => import("./commands/wiki.js")),
  release: lazy(() => import("./commands/release.js")),
  workitem: lazy(() => import("./commands/workitem.js")),
  evidence: prRefFirst(lazy(() => import("./commands/evidence.js"))),
  port: lazy(() => import("./commands/port.js")),
  crossrepo: lazy(() => import("./commands/crossrepo.js")),
  note: lazy(() => import("./commands/note.js")),
  guidelines: lazy(() => import("./commands/guidelines.js")),
  status: lazy(() => import("./commands/status.js")),
  bar: lazy(() => import("./commands/bar.js")),
  token: lazy(() => import("./commands/token.js")),
  goal: lazy(() => import("./commands/goal.js")),
  wait: lazy(() => import("./commands/wait.js")),
  hook: lazy(() => import("./commands/hook.js")),
  hooks: lazy(() => import("./commands/hooks.js")),
  sidebar: lazy(() => import("./commands/sidebar.js")),
  session: lazy(() => import("./commands/session.js")),
  task: lazy(() => import("./commands/task.js")),
  watch: lazy(() => import("./commands/watch.js")),
  update: lazy(() => import("./commands/update.js")),
  explain: lazy(() => import("./commands/explain.js")),
  repos: lazy(() => import("./commands/repos.js")),
  browse: lazy(() => import("./commands/browse.js")),
  stories: lazy(() => import("./commands/stories.js")),
  prompt: async (argv, ctx) => (await import("./commands/e2e.js")).runPrompt(argv, ctx),
  criteria: async (argv, ctx) => (await import("./commands/e2e.js")).runCriteria(argv, ctx),
  open: lazy(() => import("./commands/open.js")),
  commit: lazy(() => import("./commands/commit.js")),
  boards: lazy(() => import("./commands/boards.js")),
  testplan: lazy(() => import("./commands/testplan.js")),
  artifacts: lazy(() => import("./commands/artifacts.js")),
  devops: lazy(() => import("./commands/devops.js")),
  search: lazy(() => import("./commands/search.js")),
  repo: lazy(() => import("./commands/repo.js")),
  policy: lazy(() => import("./commands/policy.js")),
  library: lazy(() => import("./commands/library.js")),
  test: lazy(() => import("./commands/test.js")),
  deploy: lazy(() => import("./commands/deploy.js")),
  preflight: lazy(() => import("./commands/preflight.js")),
  legacy: lazy(() => import("./commands/legacy.js")),
  fix: lazy(() => import("./commands/fix.js")),
  errors: lazy(() => import("./commands/errors.js")),
  team: lazy(() => import("./commands/team.js")),
  probe: lazy(() => import("./commands/probe.js")),
  research: lazy(() => import("./commands/research.js")),
  impact: lazy(() => import("./commands/impact.js")),
  prevent: lazy(() => import("./commands/prevent.js")),
  data: lazy(() => import("./commands/data.js")),
  learn: lazy(() => import("./commands/learn.js")),
  workshop: lazy(() => import("./commands/workshop.js")),
  demo: lazy(() => import("./commands/demo.js")),
  standup: lazy(() => import("./commands/standup.js")),
  handoff: lazy(() => import("./commands/handoff.js")),
  resume: lazy(() => import("./commands/resume.js")),
  budget: lazy(() => import("./commands/budget.js")),
  jobs: lazy(() => import("./commands/jobs.js")),
  chat: lazy(() => import("./commands/chat.js")),
  chats: lazy(() => import("./commands/chats.js")),
  todo: lazy(() => import("./commands/todo.js")),
  insights: lazy(() => import("./commands/insights.js")),
  prefs: lazy(() => import("./commands/prefs.js")),
  wish: lazy(() => import("./commands/wish.js")),
  sonar: lazy(() => import("./commands/sonar.js")),
  refine: lazy(() => import("./commands/refine.js")),
  tf: lazy(() => import("./commands/tf.js")),
};

export const VERSION = cliVersion();

/** "--target main" as one word: an option and its value (PowerShell passes a variable so), never text that may be dropped. */
const OPTION_AND_VALUE = /^--[A-Za-z][\w-]*\s/;

/** A token that starts with a dash and holds white space is text (a markdown bullet, "-x ..."), never an option. */
const dashText = (t: string): boolean => t.startsWith("-") && /\s/.test(t) && !/^--[^\s=]+=/.test(t) && !OPTION_AND_VALUE.test(t);

/**
 * "--append-text - a bullet" is a value, not an option: Node's parser refuses a value that starts with a dash, but markdown bullets do.
 * Dash text after a long option is joined as --option=value; elsewhere it goes after "--" (where an option follows it, at the end).
 */
export function mergeDashValues(args: string[]): string[] {
  const out: string[] = [];
  const text: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const next = args[i + 1];
    if (a === "--") return [...out, "--", ...text, ...args.slice(i + 1)];
    if (a.startsWith("--") && !a.includes("=") && !dashText(a) && next !== undefined && dashText(next)) {
      out.push(`${a}=${next}`);
      i++;
    } else if (dashText(a)) {
      const later = args.slice(i + 1);
      // only text follows: "--" here keeps every word in its place
      if (!later.some((t) => t.startsWith("-") && !dashText(t))) return [...out, "--", ...text, a, ...later];
      text.push(a);
    } else out.push(a);
  }
  return text.length ? [...out, "--", ...text] : out;
}

/**
 * Autopilot (an active goal or DPEK_AUTOPILOT=1): a stop that asks the user and has a reversible default is answered with that
 * default, once, with a `chose:` line. Each of these stops comes before anything was written, so the second call is safe.
 * Criteria not all proven on `pr create`: a draft PR. An existing worktree: reuse it where it is (nothing moves or is removed).
 * No clear base branch: the repository's default branch. A missing team setting, sign-in or a conflict still stops.
 */
async function runWithAutopilot(name: string, args: string[], ctx: Ctx, fn: CommandFn): Promise<void> {
  let current = args;
  for (let round = 0; ; round++) {
    try {
      return await withPresentation(ctx, name, current, () => fn(current, ctx));
    } catch (e) {
      if (round >= 2 || !(e instanceof DpekError)) throw e;
      const { autopilotOn } = await import("./lib/goal.js");
      const next = await autopilotChoice(name, current, e, ctx);
      if (!next || !autopilotOn(ctx)) throw e;
      ctx.out(`chose: ${next.what}`);
      current = next.args;
    }
  }
}

async function autopilotChoice(name: string, args: string[], e: DpekError, ctx: Ctx): Promise<{ args: string[]; what: string } | undefined> {
  const code = (e as { exitCode?: number }).exitCode;
  if (code === 5 && name === "pr" && args[0] === "create" && !args.includes("--draft") && !args.includes("--anyway")) {
    const m = /^(\d+) of (\d+) acceptance criteria/.exec(e.message);
    return { args: [...args, "--draft"], what: `--draft (a draft pull request${m ? `: ${Number(m[2]) - Number(m[1])} of ${m[2]} criteria proven` : ""}; the open criteria say "not yet run")` };
  }
  const reuse = (e as { choices?: { choice: string; command: string }[] }).choices?.find((c) => c.choice === "reuse");
  if (e.name === "WorktreeExists" && reuse?.command.startsWith(`dpek ${name} `) && !args.includes("--existing")) return { args: [...args, "--existing", "reuse"], what: "--existing reuse (the worktree stays where it is; nothing is moved or removed)" };
  if (e.name === "MissingTeamSetting" && (e as { key?: string }).key === "repositories[0].defaultTarget" && !args.includes("--target")) {
    try {
      const { originDefaultBranch, repoRoot } = await import("./lib/git.js");
      const { fallbackTarget } = await import("./lib/target.js");
      const root = repoRoot(ctx.cwd);
      // staging when origin has it (a team with a staging branch works feature -> staging), else the default branch
      const target = fallbackTarget(root);
      if (target === "staging" || originDefaultBranch(root)) return { args: [...args, "--target", target], what: `--target ${target} (${target === "staging" && originDefaultBranch(root) !== "staging" ? "origin has a staging branch" : "the repository's default branch"})` };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** After a finished step: one suggestion to go on in a new chat when this one is big (never a failure, never a stop). */
async function suggestNewChat(name: string, args: string[], ctx: Ctx): Promise<void> {
  // the to-do list is local only (no reading of the chat's budget, no suggestion): it is called often
  if (name === "budget" || name === "todo" || name === "chats" || args.includes("--help")) return;
  // after every finished step (a natural point, or any command that changes something): the budget of the chat; after a
  // natural point also the new-chat suggestion. A read only takes a chat budget's first reading (nothing when no budget is set).
  // Never extra lines after --json: a program reads that output.
  let natural = false;
  try {
    natural = ["commit", "pr", "comments", "story", "goal", "pipeline", "jobs"].includes(name) && (await import("./lib/newChat.js")).isNaturalPoint(name, args);
    const step = natural || (isJournaled(name, args) && !args.includes("--json"));
    const b = await import("./lib/budget.js");
    if (!step) return void (await b.budgetBaseline(ctx));
    for (const l of await b.budgetHint(ctx)) ctx.out(l);
  } catch {
    /* the budget is a convenience */
  }
  if (!natural) return;
  try {
    // the user switched dpek off for this chat: no suggestion
    if ((await import("./lib/chatMode.js")).callerMode(ctx)) return;
    const m = await import("./lib/newChat.js");
    for (const l of m.newChatHint(ctx)) ctx.out(l);
  } catch {
    /* the suggestion is a convenience */
  }
}

/** A correction the user gave in two chats: one line, once, to make it a standing rule (lib/prefs.ts). Never a failure. */
async function preferenceNotice(ctx: Ctx, name: string, args: string[]): Promise<void> {
  if (ctx.poll || args.includes("--json") || ["prefs", "hook", "bar", "sidebar", "token", "stories", "browse"].includes(name)) return;
  if (["log", "logs", "export", "template", "diff"].includes(args[0])) return;
  try {
    // Leave piped command output alone. Human-readable guidelines include this question inline.
    const print = name === "guidelines" ? ctx.out : ctx.err;
    for (const l of (await import("./lib/prefs.js")).prefsNotice(ctx.env)) print(l);
  } catch {
    /* a convenience */
  }
}

/** These PR operations inspect the caller's checkout, even with global flags before the command. */
function checkoutPrOption(argv: string[]): string | undefined {
  if (!argv.includes("pr") && !argv.includes("comments")) return;
  const [name, sub] = argv.filter(a => !LEADING_GLOBALS.includes(a));
  if (name === "comments" && sub === "reply")
    return argv.find(a => /^--(?:evidence-file|evidence-for|verify-head|tested-commit)(?:=|$)/.test(a))?.split("=")[0];
  if (name !== "pr") return;
  if (sub === "changes" && argv.includes("--tests")) return "--tests";
  if (sub === "update") return argv.find(a => a === "--verify-head" || a === "--tested-commit" || a.startsWith("--tested-commit="))?.split("=")[0];
}

/** Returns the process exit code. */
export async function main(argv0: string[], ctx: Ctx, registry: Record<string, CommandFn> = commands): Promise<number> {
  // Git Bash turned "/Team/Home" into a path under its own folder: every command gets what the user typed (lib/msysPath.ts)
  const argv = ctx.env.MSYSTEM ? (await import("./lib/msysPath.js")).undoMsysArgs(argv0, ctx.env) : argv0;
  const localPr = checkoutPrOption(argv);
  // Like a poll, a local test selection must not record failures or consume a preferences notice.
  if (localPr === "--tests") ctx = { ...ctx, poll: true };
  // a worktree whose link to its clone is gone ("not a git repository"): linked again first, files untouched, one line
  if (argv[0] !== "worktree" && argv[0] !== "--version" && argv[0] !== "-v") {
    const { brokenWorktree, healHere } = await import("./lib/worktreeHeal.js");
    if (localPr && brokenWorktree(ctx.cwd)) {
      ctx.err(`dpek: ${localPr} needs a working checkout. The worktree link is broken.`);
      return 1;
    }
    const healed = localPr ? undefined : healHere(ctx.cwd);
    if (healed) ctx.err(`dpek: ${healed.line}`);
  }
  // one answer per git read while the command runs (gitMemo.ts): the parts of a command asked git the same things again
  const endMemo = (await import("./lib/gitMemo.js")).beginGitMemo();
  try {
    return await runCommand(argv, ctx, registry, localPr);
  } finally {
    endMemo();
  }
}

/** Flags of every command that git, gh and az users write before it: `dpek --json status` runs as `dpek status --json`. */
const LEADING_GLOBALS = ["--json", "--verbose", "--dry-run", "--fresh"];

async function runCommand(argv0: string[], ctx: Ctx, registry: Record<string, CommandFn>, localPr?: string): Promise<number> {
  const prTests = localPr === "--tests";
  let argv = argv0;
  const lead = argv.findIndex((a) => !a.startsWith("-"));
  if (argv[0]?.startsWith("--") && !["--help", "--version"].includes(argv[0])) {
    const flags = lead < 0 ? argv : argv.slice(0, lead);
    if (lead < 0 || !registry[argv[lead]] || flags.some((f) => !LEADING_GLOBALS.includes(f))) {
      // `dpek --org ferron-test pr list`: the same call with the command first
      const at = argv.findIndex((a) => Object.prototype.hasOwnProperty.call(registry, a));
      const call = at > 0 ? [...argv.slice(at), ...argv.slice(0, at)].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ") : `<command> ${flags.join(" ")}`;
      ctx.err(`dpek: options go after the command: dpek ${call}${at > 0 ? "" : " (dpek --help lists the commands)"}`);
      return 2;
    }
    argv = [...argv.slice(lead), ...flags];
  }
  // `dpek help pr update` is `dpek pr update --help`
  if (argv[0] === "help" && argv[1]) argv = [...argv.slice(1), "--help"];
  const [name, ...rest] = argv;
  if (!name || name === "--help" || name === "-h" || name === "help") {
    ctx.out(`dpek ${VERSION}: Azure DevOps team workflows in one call. Commands: ${Object.keys(registry).join(", ")}. Usage of one: dpek <command> --help.`);
    return 0;
  }
  if (name === "--version" || name === "-v") {
    ctx.out(VERSION);
    return 0;
  }
  // --help and -h work for every command and subcommand (fabric prints its own); short: the usage lines and one example,
  // --full: every line
  if (name !== "fabric" && registry[name] && (rest.includes("--help") || rest.includes("-h") || rest[0] === "help")) {
    const words = rest[0] === "help" ? rest.slice(1) : rest;
    const text = await (await import("./lib/help.js")).helpFor(name, words[0], words[1], rest.includes("--full"));
    if (text) {
      ctx.out(text);
      return 0;
    }
  }
  const fn = registry[name];
  if (!fn) {
    const near = (await import("./lib/help.js")).suggest(name, Object.keys(registry));
    ctx.err(`dpek: unknown command '${name}'${near.length ? `; did you mean: ${near.join(", ")}?` : ""} (dpek --help lists them all)`);
    return 2;
  }
  // `--repos "Name With Spaces",other`: the quoted name stays one name (lib/repoArgs.ts); only looked at when a value has a space
  const reposAt = rest.findIndex((a) => a === "--repos" || a === "--repo");
  if (reposAt >= 0 && /\S\s+\S/.test(rest[reposAt + 1] ?? "")) rest.splice(0, rest.length, ...(await import("./lib/repoArgs.js")).keepRepoNames(rest, ctx.cwd, ctx.env));
  // File selections and verified evidence belong to this checkout. Never create or select another one.
  if (localPr && !prTests && (await import("./lib/repoHere.js")).placeOf(ctx.cwd).kind !== "worktree") {
    ctx.err(`dpek: run ${localPr} in the checkout you tested and pushed. Nothing written.`);
    return 1;
  }
  const checkoutOnly = !!localPr || (name === "commit" && rest.some(a => a === "--only" || a.startsWith("--only=")));
  if (!checkoutOnly) ctx = setFolderCtx(name, rest, ctx);
  // a bare clone, or a story link outside any repository: dpek finds (or makes) the work tree itself
  if (!checkoutOnly) try {
    const rh = await import("./lib/repoHere.js");
    // A read-only alias, resolved before looking up the project of a PR number outside a clone.
    if (name === "pr" && rest[0] === "show" && rest.some(a => /^--id(?:=|$)/.test(a))) {
      if (rest.filter(a => /^--(?:pr|id)(?:=|$)/.test(a)).length !== 1 || !rest[1]?.startsWith("-"))
        throw new DpekError("give one PR number or link with --pr or --id");
      const at = rest.findIndex(a => /^--id(?:=|$)/.test(a));
      rest[at] = rest[at].replace(/^--id/, "--pr");
    }
    ctx = rh.readOutsideRepo(name, rest, ctx);
    // a bare number and clones in several projects: dpek looks up where the pull request or run is
    ctx = await rh.findOutsideRepo(name, rest, ctx);
    const here = await rh.repoHere(name, rest, ctx);
    ctx = here.ctx;
    rest.splice(0, rest.length, ...here.args);
  } catch (e) {
    if (!(e instanceof DpekError)) throw e;
    ctx.err(`dpek: ${e.message}`);
    return 1;
  }
  // global flags: --verbose logs the real git/REST calls; --dry-run prints the writes it would do and skips them
  // `chats close-idle --dry-run` ends no process itself: the global dry run only skips REST and git writes
  const ownDryRun = name === "deploy" || name === "fabric" || name === "dbt" || name === "preflight" || name === "legacy" || name === "doctor" || name === "speed" || name === "chats" || (name === "pr" && rest[0] === "create") || (name === "story" && (await import("./commands/story-flow.js")).STORY_FLOW_SUBS.includes(rest[0]));
  const verbose = rest.includes("--verbose");
  const dryRun = rest.includes("--dry-run");
  // --fresh: read Azure DevOps live, skip the short cache of repeated reads (adoCache.ts)
  const args = mergeDashValues(rest.filter((a) => a !== "--verbose" && a !== "--fresh" && (ownDryRun || a !== "--dry-run")));
  let planned = 0;
  // --json: stdout holds the command's JSON and nothing else, so what the dry run itself says goes to stderr
  const json = args.includes("--json");
  const dryNote = json ? ctx.err : ctx.out;
  setTrace({
    dryRun,
    verbose,
    agent: agentOf(ctx.env),
    log: (l) => ctx.err(l),
    plan: (l) => {
      planned++;
      dryNote(`dry-run: ${l}`);
    },
  });
  const outLines: string[] = [];
  // a dry run marks every line of the answer as simulated
  const simulated = (l: string) => l.split("\n").map((x) => (x.trim() ? `  (simulated) ${x}` : x)).join("\n");
  const base: Ctx = dryRun && !ownDryRun && !json ? { ...ctx, out: (l) => ctx.out(simulated(l)) } : ctx;
  const run: Ctx = { ...base, out: (l) => (outLines.push(l), base.out(l)) };
  const journal = name !== "deploy" && !ctx.poll && isJournaled(name, args) && !wantsAllRepos(name, args);
  const exactRefs = name === "pipeline" && (args[0] === "refs" || args[0] === "run" && args.some(a => /^--(?:expect-refs|repo-ref)(?:=|$)/.test(a)));
  setAdoCacheMode(name === "deploy" || exactRefs || args.some(a => /^--deploy(?:=|$)/.test(a)) || prTests || rest.includes("--fresh") ? "off" : isJournaled(name, args) ? "stable" : "all");
  // --fresh also asks az again when it gave no token a moment ago (that answer is otherwise remembered for 10 minutes)
  if (rest.includes("--fresh")) (await import("./lib/auth.js")).forgetAzFailures();
  const keep = (ok: boolean, err = "") => {
    if (journal) appendJournal(ctx.cwd, name, args, ok, name === "pipeline" && args[0] === "follow" ? [...outLines].reverse() : outLines, err, (ctx.now ?? Date.now)());
  };
  try {
    if (wantsAllRepos(name, args)) await runAllRepos(name, args, run, registry);
    else {
      try {
        await runWithAutopilot(name, args, run, fn);
      } catch (e) {
        // started in the folder of a worktree set (no repository itself): the command runs for the set's repository, with one
        // note line, instead of "needs a repository ... this folder is none". Any command, not only the reads of SET_READS
        const repo = !checkoutOnly && NEEDS_REPO.test((e as Error).message) ? setRepoFor(args, ctx) : undefined;
        if (!repo) throw e;
        await runWithAutopilot(name, args, { ...run, cwd: repo }, fn);
      }
    }
    keep(true);
    if (!dryRun && !prTests) await suggestNewChat(name, args, ctx);
    // "zonder dpek" in this chat: one line that this command should be one the user asked for, and no other notice
    const off = dryRun ? undefined : (await import("./lib/chatMode.js")).offNote(ctx, name, args);
    if (off) ctx.err(off);
    if (!dryRun && !off) await preferenceNotice(ctx, name, args);
    if (dryRun && name !== "deploy" && name !== "fabric" && name !== "dbt" && name !== "doctor" && name !== "speed" && name !== "preflight" && name !== "chats") dryNote(`dry-run: ${planned} planned write(s), nothing was changed`);
    return 0;
  } catch (e) {
    if (dryRun && planned > 0) {
      dryNote(`dry-run: stopped after the planned writes above, because the later steps need the real results (${(e as Error).message})`);
      // exit 0 with --json is one JSON document on stdout, also when the command printed nothing before it stopped
      if (json && !outLines.length) ctx.out(JSON.stringify({ dryRun: true, planned, stopped: (e as Error).message }));
      return 0;
    }
    keep(false, (e as Error).message);
    // outside every repository a read that needs one says what to pass, not git's "not a git repository"
    if (!prTests && /not a git repository/i.test((e as Error).message)) {
      const rh = await import("./lib/repoHere.js");
      if (rh.placeOf(ctx.cwd).kind === "none") (e as Error).message = rh.noRepoLine(name, args, ctx);
    }
    if (e instanceof DpekError) {
      // a hook's report (dpek hook watch): its own text, never shortened or counted as a repeated error
      const quiet = (e as { quiet?: boolean }).quiet === true;
      const short = name === "fabric" || quiet ? e.message : await (await import("./lib/help.js")).shortenUsageError(name, args, e.message);
      // "-x" alone may be text as well as a mistyped option (text with a space after the dash is taken as text already);
      // "--target main" as one word is an option with its value (mergeDashValues leaves it an error, never drops it)
      // one white-space character, then the rest: no two quantifiers that can take the same spaces (no backtracking)
      const pair = /^Unknown option '(--[A-Za-z][\w-]*)\s([^']*)'/.exec(short);
      const msg = pair
        ? short.replace(/^Unknown option '[^']*'/, (m) => `${m} (an option and its value as one word: give them as two words, or as "${pair[1]}=${pair[2].trimStart()}"; text that starts with a dash: put -- before it)`)
        : /^Unknown option '-[^-][^']*'(?!\. To specify)/.test(short)
          ? short.replace(/^Unknown option '[^']*'/, "$& (text that starts with a dash: put -- before it)")
          : short;
      // "still running" (exit 6) is an answer the agent acts on by waiting again: never "the same answer, change the cause"
      const waiting = (e as { exitCode?: number }).exitCode === WAIT_AGAIN_EXIT;
      ctx.err(`dpek: ${waiting || quiet || ctx.poll ? msg : (await import("./lib/errors.js")).repeatedError(ctx.cwd, [name, args[0] && !args[0].startsWith("-") ? args[0] : ""].join(" ").trim(), msg, (ctx.now ?? Date.now)(), ctx.env.DPEK_REPEAT_FILE, outLines)}`);
    }
    else ctx.err(`dpek: unexpected error: ${(e as Error).message}`);
    // a failed command is a natural point too: the proposal does not wait for the next command that works
    if (!(e instanceof PrChoiceRequired) && !dryRun && !ctx.poll && !json && !(await import("./lib/chatMode.js")).callerMode(ctx)) await preferenceNotice(ctx, name, args);
    // 3: one team setting is unclear (MissingTeamSetting); the agent asks the user and runs the `dpek team set` it names
    return (e as { exitCode?: number }).exitCode ?? 1;
  } finally {
    setTrace({});
    setAdoCacheMode("all");
  }
}

/** Reads that need one repository only for the organisation, the project or the story branch: in a set folder they run in a repository of the set. */
const SET_READS: Record<string, string[] | "all"> = {
  story: ["context", "recall", "search", "show", "refine", "template", "check", "related"],
  pipeline: ["logs", "status", "runs", "def", "trigger", "follow", "show", "log", "poll"],
  pr: ["explain"],
  repos: ["list"],
  robot: ["logs"],
  wait: "all",
};

/**
 * The folder of a worktree set is no repository ("not a git repository"): a read from SET_READS runs in the first repository
 * of the set and says so in one line. Only set files are read, no process; writes never move.
 */
function setFolderCtx(name: string, args: string[], ctx: Ctx): Ctx {
  const subs = SET_READS[name];
  if (!subs || (subs !== "all" && !subs.includes(args[0] ?? ""))) return ctx;
  // robot logs --file reads a file on this PC: no repository needed (the same rule as readsAFile in lib/repoHere.ts)
  if (name === "robot" && args.some((a) => a === "--file" || a.startsWith("--file="))) return ctx;
  if (existsSync(join(ctx.cwd, ".git"))) return ctx;
  const set = findSet(ctx.cwd);
  if (!set?.repos.length || set.repos.some((r) => isInside(ctx.cwd, r.path))) return ctx;
  const repo = set.repos[0];
  ctx.err(setFolderNote(repo.name, set.repos.map((r) => r.name)));
  return { ...ctx, cwd: repo.path };
}

const setFolderNote = (ran: string, all: string[]): string => `note: set folder: ran in ${ran}${all.length > 1 ? ` (of ${all.join(", ")}; another: cd into it)` : ""}`;

/** What a command says when it was started in a folder that is no repository (git itself, or dpek's own check). */
const NEEDS_REPO = /not a git repository|run (this |it )?inside a clone/i;

/**
 * A command that needs a repository, started in the folder of a worktree set (the parent of the set's repositories): the
 * repository it runs for, with the one note line. The repository `--repo`/`--repos` names when it is one of the set, else
 * the first of the set that is on disk. undefined: no set here, or the folder is inside a repository (then the error is real).
 */
function setRepoFor(args: string[], ctx: Ctx): string | undefined {
  if (existsSync(join(ctx.cwd, ".git"))) return undefined;
  const set = findSet(ctx.cwd, ctx.env);
  if (!set?.repos.length || set.repos.some((r) => isInside(ctx.cwd, r.path))) return undefined;
  const at = args.findIndex((a) => a === "--repo" || a === "--repos");
  const named = at >= 0 ? (args[at + 1] ?? "").split(",")[0].trim().toLowerCase() : "";
  const repo = (named ? set.repos.find((r) => r.name.toLowerCase() === named) : undefined) ?? set.repos[0];
  ctx.err(setFolderNote(repo.name, set.repos.map((r) => r.name)));
  return repo.path;
}
