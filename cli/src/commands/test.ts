import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { repoRoot } from "../lib/git.js";
import { gitFolders } from "../lib/dpekDir.js";
import { briefRunner, quietRunner, testChanged, TestsFailed } from "../lib/testChanged.js";

export const TEST_USAGE =
  "dpek test changed [--base <branch>] [--branch] [--wide] [--run [--criterion <n>] [--all] [--foreground] [--brief] [--require-pass]] [--json] | status [--json] | skip-here add <module|test path or glob> --reason \"<why>\" | skip-here list | skip-here remove <pattern>\n" +
  "    skip-here: tests that cannot run on this PC (a package that needs another Python version, e.g. fabric_cicd) are left out of dpek's local runs, with one line; the pipeline runs them. Only on this PC.\n" +
  "    Lists the tests that belong to the files this branch changed (vs the merge base with the target) and with --run runs only those. Python with pytest: only the test functions that touch the changed functions (file::test); a change at module level keeps the whole file. Only what changed since the last green run here; the whole branch: --branch. Whole test files: --wide. Ruff (check, format check) on the changed Python files where the repository uses Ruff.\n" +
  "    A branch with another feature's commits: only this work's own changes count. Not run: a selection of more than half of the suite (--all only when the user asks), or the same work that passed already.\n" +
  "    --brief shortens repeated passing lines from unittest, pytest, Vitest and Go in foreground text output. Failed commands retain their full output. JSON and background logs are unchanged.\n" +
  "    --require-pass for a shell chain (&&) implies --foreground and --branch, respecting --base. Exit 0 requires a nonempty selection with a positive test summary for every command on this exact tree. Local exclusions, unknown results and active jobs stop the chain.\n" +
  "    Use a standard summary from unittest, pytest, Vitest, Jest, node --test or dbt. Skipped tests are counted. Each command must report at least one pass.\n" +
  "    A run that took longer than 90 s here last time starts in the background (output in a file, a job on the board) and answers at once; the outcome: dpek wait --tests or dpek test status (on a failure only the failing tests and the end of the stack trace). --foreground waits for it. A long run uses the runner's own workers (pytest -n with pytest-xdist in the project's .venv, vitest/jest --maxWorkers), at most cores - 1, fewer on a busy machine.\n" +
  "    The team sets tests.command (for example \"pytest {tests}\") and optional tests.map in team.yaml; never run the whole suite locally, the pipeline does.";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (!sub || sub === "--help" || sub === "help") return void ctx.out(TEST_USAGE);
  if (sub === "background-run") {
    // the detached process a long run starts (dpek test changed --run); never typed by hand
    const state = parse(rest, { state: { type: "string" } }).values.state;
    if (!state) throw new DpekError("dpek test background-run --state <file> is started by dpek test changed --run");
    return void (await import("../lib/testBackground.js")).runBackground(ctx, state);
  }
  if (sub === "skip-here") {
    const [what, ...more] = rest;
    const p = parse(more, { reason: { type: "string" }, json: { type: "boolean" } }, true);
    const pattern = p.positionals.join(" ").trim();
    const { addSkipHere, readSkipHere, removeSkipHere } = await import("../lib/testSkipHere.js");
    let list = readSkipHere(ctx.env);
    if (what === "add") {
      if (!pattern) throw new DpekError('usage: dpek test skip-here add <module or test path/glob> --reason "<why it cannot run here>"');
      list = addSkipHere(ctx.env, { pattern, reason: (p.values.reason as string | undefined)?.trim() ?? "" });
    } else if (what === "remove") {
      if (!pattern) throw new DpekError("usage: dpek test skip-here remove <module or test path/glob>");
      list = removeSkipHere(ctx.env, pattern);
    } else if (what && what !== "list") throw new DpekError("usage: dpek test skip-here add|list|remove");
    if (p.values.json) return void ctx.out(JSON.stringify({ skipHere: list }));
    return void ctx.out(list.length ? ["skipped in dpek's local test runs on this PC (the pipeline runs them):", ...list.map((x) => `  ${x.pattern}${x.reason ? `  (${x.reason})` : ""}`)].join("\n") : "nothing is skipped on this PC");
  }
  if (sub === "status") {
    const json = parse(rest, { json: { type: "boolean" } }).values.json;
    const root = gitFolders(ctx.cwd)?.root ?? repoRoot(ctx.cwd);
    const st = (await import("../lib/testBackground.js")).backgroundStatus(root, (ctx.now ?? Date.now)());
    if (json) return void ctx.out(JSON.stringify(st ? { state: st.state, text: st.text, outcome: st.run.outcome, exit: st.run.exit, log: st.run.log, run: st.run.run } : { state: "none" }));
    return void ctx.out(st?.text ?? "no background test run in this folder (dpek test changed --run starts one when a run takes long)");
  }
  if (sub !== "changed") throw new DpekError(`usage: ${TEST_USAGE}`);
  const v = parse(rest, { base: { type: "string" }, run: { type: "boolean" }, criterion: { type: "string" }, all: { type: "boolean" }, foreground: { type: "boolean" }, brief: { type: "boolean" }, "require-pass": { type: "boolean" }, json: { type: "boolean" }, branch: { type: "boolean" }, wide: { type: "boolean" } }).values;
  if (v.brief && !v.run) throw new DpekError("--brief requires --run");
  const criterion = v.criterion ? Number(v.criterion) : undefined;
  if (criterion !== undefined && (!Number.isInteger(criterion) || criterion < 1)) throw new DpekError("--criterion is the number of the acceptance criterion (1, 2, ...)");
  let answer: string;
  try {
    // --json: the test output stays out of stdout, which holds only the object
    answer = testChanged(ctx, { base: v.base, run: v.run, json: v.json, criterion, all: v.all, background: !v.foreground, branch: v.branch, wide: v.wide, requirePass: v["require-pass"] }, v.json ? quietRunner : v.brief ? briefRunner : undefined);
  } catch (e) {
    if (v.json && e instanceof TestsFailed) ctx.out(e.json);
    throw e;
  }
  ctx.out(answer);
  // Ruff on the changed Python files, where the repository uses it: check and format check, a report (dpek commit fixes)
  if (!v.json) {
    const { ruffReport } = await import("../lib/commit.js");
    const line = ruffReport(ctx.cwd);
    if (line) ctx.out(line);
  }
}
