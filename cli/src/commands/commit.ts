import { parsePrArgs } from "../lib/prArgs.js";
import { commitChanges, commitSelected, commitToPr } from "../lib/commit.js";
import { withCommentChoice, type Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { setHint } from "../lib/allRepos.js";
import { otherChatsLine } from "../lib/otherChats.js";
import { begin, pushFlags, singlePushOptions, withRun } from "../lib/deploy/push.js";

export const COMMIT_USAGE =
  "dpek commit --preview [--json]   local file and identifier changes against HEAD, for a specific commit subject. No stage, commit or push.\n" +
  'dpek commit --type <type> --subject "<what changed>" [--scope s] [--story id] [--push] [--deploy local|online|cancel] [--confirm-workspace ws] [--marker-commit] [--definition N] [--only <file> ... | [--all-repos] [--no-add] [--skip-hooks ids] [--no-verify]]\n' +
  "    Choose once per feature push, including --pr and --only. Local adds [skip ci] and may suppress normal CI. Online follows the triggered CD. --marker-commit permits an extra empty commit for unpublished changes only.\n" +
  "    Repeat --only for each changed or new regular file, relative to the repository root. Tests and hooks run in isolation. Keep other work staged or unstaged. Requires a verified test pass. Push only this commit to an existing matching origin branch.\n" +
  "    Before --push or --pr, dpek runs the Sonar check on the whole change against the target when the SonarQube CLI is available. Findings stop publication (exit 51). The staged secret check still runs before the commit.\n" +
  'dpek commit --pr --subject "<what changed>" [--summary-text "<1-2 sentences, functional>"] [--type t] [--target b] [--draft | --anyway] [--body-file <file> | --all-repos [--body-dir <folder>]] [--yes-comment]\n' +
  "    For an agent, --yes-comment conveys the user's explicit approval for a separate PR comment if the description exceeds 4000 characters.\n" +
  "    Save PR text outside all repositories. Use --body-file for one repo or --body-dir with one <repository>.md per changed repo, each with its own test evidence.\n" +
  "    Unproven acceptance criteria (exit 5): test first, or repeat with the user's explicit choice of --draft or --anyway. Neither option skips tests or hooks.\n" +
  "    The fast path from a fix to a PR in one call: on a target or protected branch it first makes feature/<subject>; Ruff and only the tests of the changed files before the commit; commit, push; creates the PR (or updates the open one) with the team template filled (and the release level in the title of a release PR); one line back: PR link, tested, not tested.\n" +
  "    Without --only: stages everything (a new file named like a local secret, .env or a key, or like text written for a dpek command, add.md, pr.md, replies.yaml, is left out and named, a secret also ignored from then on; --skip-hooks left-out takes them, only when the user says so; with --no-add a text file staged by name commits and a staged secret stops), never while a merge, rebase, cherry-pick or revert waits on a conflict, nor with conflict markers in the lines of the commit; builds the message from the team's commits.format in team.yaml (story id from the branch name, scope from the changed folder), commits, optionally pushes (dpek commit --push alone pushes the commits that are there); the answer names the files of the commit, new ones first. Prints a line before the repository's git hooks run and how long they took; A hook that stops the commit or the push is reported with the failed check, its first lines and the choices: fix and run again (a run with nothing new to commit only pushes), --skip-hooks <ids> (pre-commit hook ids) or --no-verify (all hooks); the last two only when the user says so. Hooks that only reformatted files get one automatic second try. Before the commit it checks the guidelines on the lines of this commit (the team's linters and the rules with a check): a violation stops it with the lines to fix (--skip-hooks guidelines only when the user says so); so no separate dpek guidelines check after every step. A commit or push hook that runs the test suite (pre-commit framework; also one named like unit-tests with its own script): dpek first runs only the tests of the changed files and then skips just that hook (SKIP); the other hooks run, the whole suite runs in CI.";

export function parseCommitArgs(argv: string[]) {
  const { tokens, ...parsed } = parsePrArgs(argv, {
    ...pushFlags,
    preview: { type: "boolean" },
    type: { type: "string" },
    scope: { type: "string" },
    subject: { type: "string" },
    story: { type: "string" },
    push: { type: "boolean" },
    only: { type: "string", multiple: true },
    "no-add": { type: "boolean" },
    "no-verify": { type: "boolean" },
    "skip-hooks": { type: "string" },
    pr: { type: "boolean" },
    draft: { type: "boolean" },
    anyway: { type: "boolean" },
    "yes-comment": { type: "boolean" },
    "body-file": { type: "string" },
    "summary-text": { type: "string" },
    target: { type: "string" },
    json: { type: "boolean" },
  });
  if (parsed.values.pr && parsed.positionals.length) {
    // A positional subject is allowed. A negated choice must not turn into a subject and grant permission.
    for (let i = 0; i + 1 < argv.length && argv[i] !== "--"; i++) {
      if (["--pr", "--push", "--draft", "--anyway", "--yes-comment"].includes(argv[i]) && /^(?:false|off|no|0)$/i.test(argv[i + 1].trim()))
        throw new DpekError(`${argv[i]} takes no value. Omit it to leave it off. Use --subject for a literal message.`);
    }
    if (parsed.values.subject !== undefined) throw new DpekError("unexpected argument after --subject. Give the subject only once.");
    // Both set-wide planning and the eventual commit must derive the same feature branch.
    parsed.values.subject = parsed.positionals.join(" ");
  }
  singlePushOptions(tokens);
  return parsed;
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  if (argv.includes("--help") || argv[0] === "help") {
    ctx.out(COMMIT_USAGE);
    return;
  }
  const parsed = parseCommitArgs(argv);
  const v = parsed.values;
  if (v.only && (v.pr || v.preview || v["no-add"] || v["no-verify"] || v["skip-hooks"] !== undefined || ctx.allRepos))
    throw new DpekError("--only requires one repository and all checks. It cannot be combined with --pr, --preview, --all-repos, --no-add, --no-verify or --skip-hooks.");
  if (v.preview) {
    if (parsed.positionals.length || Object.keys(v).some((key) => key !== "preview" && key !== "json"))
      throw new DpekError("--preview accepts only --json and never changes the repository");
    const { commitPreview } = await import("../lib/learnVisual.js");
    return void ctx.out(commitPreview(ctx, !!v.json));
  }
  // dpek commit --pr "<what changed>": the subject may come without --subject
  const subject = v.subject;
  if (parsed.positionals.length && !v.pr) throw new DpekError(`unexpected argument '${parsed.positionals[0]}': pass the message as --subject "<what changed>"`);
  const story = v.story === undefined ? undefined : Number(String(v.story).replace(/^AB#/i, ""));
  if (story !== undefined && (!Number.isInteger(story) || story <= 0)) throw new DpekError("--story must be a number");
  // another chat commits to this branch from another copy: say so before this commit (stderr, the --json answer stays clean)
  const others = otherChatsLine(ctx.env, ctx.cwd, (ctx.now ?? Date.now)());
  if (others) ctx.err(others);
  const skipHooks = v["skip-hooks"] ? String(v["skip-hooks"]).split(",").map((x) => x.trim()).filter(Boolean) : undefined;
  if (!v.pr && (v.draft || v.anyway || v["body-file"] !== undefined)) throw new DpekError("--draft, --anyway and --body-file belong to dpek commit --pr");
  if (v.draft && v.anyway) throw new DpekError("choose either --draft or --anyway");
  if (v["yes-comment"] && !v.pr) throw new DpekError("--yes-comment belongs to dpek commit --pr");
  ctx = withCommentChoice(ctx, v);
  if (v.pr || v.push) {
    const planned = v.pr ? await (await import("../lib/commit.js")).plannedFeature(ctx.cwd, subject) : undefined;
    const chosen = await begin(ctx, { ...v, subject }, !subject && !v.type, planned);
    if (!chosen) return;
    ctx = chosen;
  } else if (Object.keys(pushFlags).some(k => Object.hasOwn(v, k))) throw new DpekError("Deployment flags require --push or --pr.");
  const report = (text: string) => ctx.out(withRun(ctx, text, v.json));
  if (v.pr) return void report(await commitToPr(ctx, { type: v.type, scope: v.scope, subject, story, noAdd: v["no-add"], noVerify: v["no-verify"], skipHooks, json: v.json, summaryText: v["summary-text"], target: v.target, draft: v.draft, anyway: v.anyway, bodyFile: v["body-file"] }));
  if (v["summary-text"] || v.target) throw new DpekError("--summary-text and --target belong to dpek commit --pr");
  if (v.only) return void report(await commitSelected(ctx, { type: v.type, scope: v.scope, subject, story, push: v.push, json: v.json }, v.only));
  const text = await commitChanges(ctx, { type: v.type, scope: v.scope, subject: v.subject, story, push: v.push, noAdd: v["no-add"], noVerify: v["no-verify"], skipHooks, json: v.json });
  report(text);
  const hint = v.json ? "" : setHint(ctx, "commit");
  if (hint) ctx.out(hint);
}
