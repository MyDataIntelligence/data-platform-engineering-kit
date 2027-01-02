import { parse } from "../lib/args.js";
import { parsePrArgs, singleEvidenceOptions } from "../lib/prArgs.js";
import { withCommentChoice, type Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { fabricRunner, prDataDiff } from "../lib/dataDiff.js";
import { prComment, prCopy, prTestsAdd } from "../lib/prGold.js";
import { prList, prShow } from "../lib/prList.js";
import { prRefOrBranch } from "../lib/prRef.js";
import { run as fabricRun } from "./fabric.js";

export const PR_LIST_SUBS = ["list", "show", "data-diff", "comment", "tests", "copy"];

export const PR_LIST_USAGE =
  "dpek pr list [--mine|--reviewer] [--branch <b>] [--status active|completed|abandoned|all] [--repo <r>] [--builds] [--json]\n" +
  "dpek pr show [--pr <n|url> | --id <n|url>] [--after-merge] [--json]   (no --pr: the open PR of the current branch. --after-merge reads checks in the PR description)\n" +
  "dpek pr comment [--pr <n|url>] --title \"<what>\" (--text <markdown>|--body-file f) [--file <path> [--line <n>]] [--closed] [--link-section <section>] [--yes-comment] [--json]\n" +
  "    Posts a new thread, active by default or closed with --closed. An agent adds --yes-comment only when the user explicitly requested this separate comment.\n" +
  "dpek pr tests add [--pr <n|url>] (--from-run <build> | --from-robot <build> | --from-fabric-job <ws>/<item>/<job> | --link <url> --name <test>) [--result pass|fail|partial] --checked \"<what>\" --actual \"<real outcome>\" [--expected \"<what should>\"] [--criterion <n>] [--details-file q.md] [--name <n>] [--as-is] [--unit] [--yes-comment] [--json]\n" +
  "    Adds a functional scenario, observed result and evidence. Use --result for a verified scenario verdict that differs from the overall run. --details-file posts a separate closed comment. An agent adds --yes-comment only if the user explicitly requested that comment.\n" +
  "dpek pr copy --from <n|url> --to <n|url> [--yes-comment] [--json]   (e.g. dpek pr copy --from 41 --to 57: the description and every comment thread of PR 41 onto PR 57, as they are)\n" +
  "dpek pr data-diff [--pr <n|url>] [--write] [--baseline <workspace>] [--feature <workspace>] [--yes-comment] [--json]\n" +
  "    list: pull requests of the team.yaml repositories (or --repo); show: title, description head, branches, reviewers with votes, policies, threads.";

/** dpek pr list | pr show */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub === "tests") return addTests(rest, ctx);
  const v = parse(rest, {
    ...(sub === "show" ? { "after-merge": { type: "boolean" as const } } : {}),
    mine: { type: "boolean" },
    builds: { type: "boolean" },
    reviewer: { type: "boolean" },
    branch: { type: "string" },
    status: { type: "string" },
    repo: { type: "string" },
    pr: { type: "string" },
    write: { type: "boolean" },
    baseline: { type: "string" },
    feature: { type: "string" },
    title: { type: "string" },
    text: { type: "string" },
    "body-file": { type: "string" },
    ...(sub === "comment" ? { file: { type: "string" as const }, line: { type: "string" as const } } : {}),
    closed: { type: "boolean" },
    "link-section": { type: "string" },
    "yes-comment": { type: "boolean" },
    from: { type: "string" },
    to: { type: "string" },
    json: { type: "boolean" },
  }, true).values;
  if (sub === "list") return void ctx.out(await prList(ctx, { mine: v.mine, reviewer: v.reviewer, branch: v.branch, status: v.status, repo: v.repo, json: v.json, builds: v.builds }));
  if (sub === "show") return void ctx.out(await prShow(ctx, { pr: await prRefOrBranch(ctx, v.pr), json: v.json, afterMerge: v["after-merge"] === true }));
  ctx = withCommentChoice(ctx, v);
  if (sub === "copy") {
    if (!v.from || !v.to) throw new DpekError("usage: dpek pr copy --from <n|url> --to <n|url> (e.g. --from 41 --to 57)");
    return void ctx.out(await prCopy(ctx, { from: v.from, to: v.to, json: v.json }));
  }
  if (sub === "comment") return void ctx.out(await prComment(ctx, { pr: v.pr, title: v.title, file: v.file as string | undefined, line: v.line as string | undefined, text: v.text, bodyFile: v["body-file"], closed: v.closed, linkSection: v["link-section"], json: v.json }));
  if (sub === "data-diff") return void ctx.out(await prDataDiff(ctx, { pr: v.pr, write: v.write, baseline: v.baseline, feature: v.feature, json: v.json }, fabricRunner(ctx, fabricRun)));
  throw new DpekError(`usage: ${PR_LIST_USAGE}`);
}

/** Only accept the flags this write actually uses. A list filter must never select the current PR by accident. */
async function addTests(rest: string[], ctx: Ctx): Promise<void> {
  if (rest[0] !== "add") throw new DpekError(`usage: ${PR_LIST_USAGE.split("\n").find((l) => l.startsWith("dpek pr tests add"))}`);
  const { values: v, positionals, tokens } = parsePrArgs(rest, {
    pr: { type: "string" },
    "from-run": { type: "string" },
    "from-robot": { type: "string" },
    "from-fabric-job": { type: "string" },
    name: { type: "string" },
    link: { type: "string" },
    result: { type: "string" },
    checked: { type: "string" },
    expected: { type: "string" },
    actual: { type: "string" },
    criterion: { type: "string" },
    "details-file": { type: "string" },
    "yes-comment": { type: "boolean" },
    "as-is": { type: "boolean" },
    unit: { type: "boolean" },
    json: { type: "boolean" },
  });
  if (positionals.length !== 1) throw new DpekError("unexpected argument to pr tests add. Use --pr for the pull request.");
  singleEvidenceOptions(tokens, [
    "pr", "from-run", "from-robot", "from-fabric-job", "link", "details-file", "name", "result", "checked", "expected", "actual", "criterion",
  ]);
  for (const key of ["pr", "from-run", "from-robot", "from-fabric-job", "link", "details-file"] as const) {
    if (v[key] !== undefined && !v[key].trim()) throw new DpekError(`empty --${key} for pr tests add. Nothing written.`);
  }
  ctx.out(await prTestsAdd(withCommentChoice(ctx, v), {
    pr: v.pr, fromRun: v["from-run"], fromRobot: v["from-robot"], fromFabricJob: v["from-fabric-job"],
    link: v.link, result: v.result, name: v.name, checked: v.checked, expected: v.expected, actual: v.actual,
    criterion: v.criterion, detailsFile: v["details-file"], asIs: v["as-is"], unit: v.unit, json: v.json,
  }));
}
