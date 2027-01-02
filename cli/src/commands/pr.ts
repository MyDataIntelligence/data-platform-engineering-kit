import { afterPrOffer } from "../lib/learnProfile.js";
import { parseArgs } from "node:util";
import { withCommentChoice, type Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { setHint } from "../lib/allRepos.js";
import { createPr, prSummaryAfterWrite, updatePr } from "../lib/pr.js";
import { parsePrRef } from "../lib/prRef.js";
import { begin, pushFlags, withRun } from "../lib/deploy/push.js";
import { freshRefSha, freshBranchRef, originSha } from "../lib/git.js";
import { run as runChanges } from "./pr-changes.js";

function parse(argv: string[], options: Record<string, { type: "string" | "boolean"; multiple?: boolean }>) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, tokens: true });
  } catch (e) {
    throw new DpekError(`${(e as Error).message}`);
  }
}

/**
 * PowerShell drops an empty `""` argument on the way to a program: `--replace-text ""` arrives as `--replace-text` with nothing
 * (or the next flag) after it, and the parser said "argument missing". The empty value is put back for these flags.
 */
export function withEmptyValues(argv: string[], flags: string[]): string[] {
  const out: string[] = [];
  argv.forEach((a, i) => {
    out.push(a);
    // Never turn an ambiguous value into permission to post a comment.
    if (flags.includes(a) && argv[i + 1] !== "--yes-comment" && (i + 1 === argv.length || /^--[a-z]/.test(argv[i + 1]))) out.push("");
  });
  return out;
}

function num(v: unknown, flag: string): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(String(v).replace(/^AB#/i, ""));
  if (!Number.isInteger(n) || n <= 0) throw new DpekError(`${flag} must be a number`);
  return n;
}

export const PR_USAGE = [
  "dpek pr create [--summary-text \"<1-2 sentences>\"] [--body-file f.md] [--title t] [--target b] [--draft | --anyway] [--work-item n] [--dry-run] [--as-is] [--overwrite-sections] [--tldr \"<one sentence>\"] [--yes-comment] [--deploy local|online|cancel] [--confirm-workspace name] [--definition id]",
  "    Over 4000 characters, shorten the description. An agent uses --yes-comment only when the user explicitly approved posting the rest as a separate PR comment.",
  "    For an already committed set use --all-repos --body-dir <folder> with a separate <repository>.md per ahead branch. Keep these files outside Git.",
  "    One call: pushes the branch, fills the team template (story link, commits, empty sections) and opens the PR.",
  "    Before a new PR, dpek checks the committed change against the PR target with the SonarQube CLI when available, even on a branch already pushed. Findings stop publication (exit 51).",
  "    The branch has a PR already: every section someone filled there stays, only empty ones (nothing, the empty-section text, a TODO, the template's own text) are filled; --overwrite-sections writes all sections anew.",
  "    A vague section for the reader's actions (user actions, migration, ...) is refused: name files, fields old -> new, how to check. --as-is skips that check.",
  "    The story's acceptance criteria become the section Acceptatiecriteria with \"N/M bewezen\" on top (a neutral count; the answer names the open ones). Only when team.yaml says pullRequest.draftUntilCriteriaProven: true: not all proven is exit 5 with the choices (test first, --draft, --anyway).",
  "    On top comes the TL;DR: the first sentence of the summary (else the title; --tldr gives your own) for the reader of the pull request, and below it whether it was tested, as far as dpek has a fact for that: the integration test recorded with pr tests add and the story's criteria. Never unit tests or lint, never the pipeline or \"ready to merge\": the pull request's own checks show those, and the answer of this command says them to you. Off: pullRequest.tldr: false in team.yaml or settings.json.",
  "dpek pr update [--pr <url|N>] --section h (--append-text t | --append-file f | --replace-text t | --replace-file f) [--keep-rest]",
  "    Avoid concurrent edits.",
  "    --keep-rest keeps the title, other sections and TL;DR verbatim, without automatic notes or overflow. Pass only the section content.",
  "    Changes ONE section and keeps the rest. Use a file for long text. --replace-text \"\" uses the team's empty-section text.",
  "dpek pr update [--pr <url|N>] --evidence-file f.md [--evidence-for <label>] [--verify-head] [--tested-commit <sha>] [--json]  (label e.g. AC-12)",
  "    Input/result, no heading. --all-repos: shared edits, no PR ref.",
  "    --verify-head requires --pr. After a push it checks the live source branch and commit against this checkout and rereads the PR.",
  "    --tested-commit implies --verify-head and requires HEAD to match the full commit SHA recorded at test time.",
  "    This does not lock the description. An edit between the last read and save can be overwritten.",
  "    Append one observation to the sole test section of one PR. No other update options. Shared --all-repos updates cannot use --pr or --evidence-file.",
  "    --evidence-for \"AC-12\" appends one line of evidence to the line with a unique label (e.g. - AC-12: check order total). A full criterion must match the existing line exactly.",
  "dpek pr update [--pr <url|N>] --remove-section \"QA\"... | --no-criteria | --criteria",
  "    --remove-section does nothing if the section is absent. --no-criteria removes the table and count and keeps them out of this PR. --criteria allows them again. For all PRs: pullRequest.criteriaInDescription: false in team.yaml or settings.json.",
  "dpek pr update [--pr <url|N>] [--body-file f] [--title t] [--draft true|false] [--target b] [--yes-comment]   (--body-file merges ## sections. A file without headings: use --section if the PR has author sections, else it replaces the text above the sections.)",
  "    An agent passes --yes-comment only with the user's explicit approval for a separate PR comment. --keep-rest and --evidence-file never move text into a comment.",
  "dpek pr tldr [--pr <url|N>] [--text \"<one sentence>\"] [--yes-comment] [--json]",
  "    Adds or refreshes the TL;DR at the top of the description using the recorded integration test and criteria table. The live pipeline verdict stays in the CLI output. dpek pr update, pr fill, pr tests add, pr checks, pr requeue, dpek wait and dpek watch refresh the block automatically. Use --text to set your own sentence or --text \"\" to use the first sentence of the summary again.",
  "dpek pr template [--pr <url|N>] [--section \"<heading>\"] [--json]",
  "    The template of the PR's target: per field (Change type, Release summary, ...) the allowed values (template text, comments, option lists and the PR-validation script), the value now and a suggestion with why and the alternatives.",
  "dpek pr fill [--pr <url|N>] [--section \"<heading>\"] [--set \"<field>=<value>\"]... [--overwrite] [--dry-run] [--no-requeue] [--yes-comment] [--json]",
  "    Fills the empty fields of the required template sections (the release metadata of a branch template) in one call, only with allowed values; shows before -> after, writes the PR and requeues a PR validation that failed on the old text.",
  "    Empty is also: a value that starts with TODO, or the template's own text. A field that has a value changes only when --set names it (--overwrite replaces no other field).",
  "dpek pr show|explain|checks|requeue|abandon|reactivate|publish|draft ... [--pr] <N | full link>   (pr status = pr explain)",
  "    A number is a PR of this repository; a full link works for a PR of any repository or project of that organisation, from any folder. Without one: the open PR of the current branch (pr complete needs it named).",
  "dpek pr impact [--target b] [--json]",
  "    What changed in the platform contract (team.yaml pullRequest.userImpact) and which user files still use removed keys: the facts for the user-actions section.",
  "dpek pr changes [--pr <url|N>] [--since-iteration N] [--paths <glob>] [--page N] [--json]",
  "dpek pr changes [--pr <url|N>] --files-only [--json]",
  "    --files-only lists the latest iteration, files and checkout commit without a patch or git fetch. Check local edits before testing.",
  "dpek pr changes --pr <url|N> --tests [--json]",
  "    Suggest local tests for the latest iteration, with reasons and both commits. No fetch, test run or PR update. Check local edits before testing.",
  "dpek pr threads --todo [--pr <url|N>] [--json]",
  "    The open review threads and what happened to each: they are to-do points (status, pr update and wait put them there); a reply closes or parks the point.",
].join("\n");

export function parseCreateArgs(rest: string[]) {
  const { values: v, positionals } = parse(rest, {
    ...pushFlags,
    title: { type: "string" },
    "summary-text": { type: "string" },
    "body-file": { type: "string" },
    target: { type: "string" },
    draft: { type: "boolean" },
    "work-item": { type: "string" },
    "dry-run": { type: "boolean" },
    "no-notes": { type: "boolean" },
    "as-is": { type: "boolean" },
    anyway: { type: "boolean" },
    "yes-comment": { type: "boolean" },
    "overwrite-sections": { type: "boolean" },
    tldr: { type: "string" },
    json: { type: "boolean" },
  });
  if (positionals.length) throw new DpekError("unexpected argument to pr create. Use --title for a title and omit a flag to leave it off");
  if (v.draft && v.anyway) throw new DpekError("choose either --draft or --anyway");
  return v;
}

function singlePr(named: string | undefined, positionals: string[]): string | undefined {
  if (positionals.length > 1 || (named !== undefined && positionals.length)) throw new DpekError("give at most one PR reference");
  const ref = named ?? positionals[0];
  if (ref !== undefined && !ref.trim()) throw new DpekError("empty PR reference");
  return ref;
}

function parseUpdateArgs(argv: string[]) {
  const parsed = parse(withEmptyValues(argv, ["--replace-text"]), {
    pr: { type: "string" },
    "body-file": { type: "string" },
    "remove-section": { type: "string", multiple: true },
    "no-criteria": { type: "boolean" },
    criteria: { type: "boolean" },
    section: { type: "string" },
    "keep-rest": { type: "boolean" },
    "yes-comment": { type: "boolean" },
    "evidence-file": { type: "string" },
    "evidence-for": { type: "string", multiple: true },
    "verify-head": { type: "boolean" },
    "tested-commit": { type: "string" },
    "append-file": { type: "string" },
    "append-text": { type: "string" },
    "replace-file": { type: "string" },
    "replace-text": { type: "string" },
    title: { type: "string" },
    draft: { type: "string" },
    target: { type: "string" },
    "no-notes": { type: "boolean" },
    "as-is": { type: "boolean" },
    json: { type: "boolean" },
  });
  if (parsed.values["evidence-file"] !== undefined || parsed.values["verify-head"] || parsed.values["tested-commit"] !== undefined) {
    // parseArgs normally keeps the last value. Proof must not be silently redirected.
    for (const name of ["pr", "evidence-file", "tested-commit"]) {
      if (parsed.tokens.filter(t => t.kind === "option" && t.name === name).length > 1)
        throw new DpekError(`pass --${name} just once for a PR evidence update: nothing written`);
    }
    if (parsed.values.pr === "") throw new DpekError("empty --pr for an evidence update: nothing written");
  }
  return parsed;
}

/** A set update can apply a shared edit to each branch's PR, but cannot broadcast a single PR or its own proof. */
export function validateSetPrUpdate(argv: string[]): void {
  const { values, positionals } = parseUpdateArgs(argv);
  if (values.pr !== undefined || positionals.length)
    throw new DpekError("pr update --all-repos does not accept --pr or a positional PR reference. Run the update in the intended repository without --all-repos.");
  if (values["evidence-file"] !== undefined || values["evidence-for"] !== undefined || values["verify-head"] || values["tested-commit"] !== undefined)
    throw new DpekError("pr update --all-repos does not accept --evidence-file, --evidence-for, --verify-head or --tested-commit. Update each PR in its own repository with its own evidence.");
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (!sub || sub === "--help" || sub === "help" || rest.includes("--help")) {
    ctx.out(PR_USAGE);
    return;
  }
  if (sub === "changes") return runChanges(rest, ctx);
  if (sub === "template" || sub === "fill") {
    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          pr: { type: "string" },
          section: { type: "string" },
          set: { type: "string", multiple: true },
          overwrite: { type: "boolean" },
          "dry-run": { type: "boolean" },
          "no-requeue": { type: "boolean" },
          "yes-comment": { type: "boolean" },
          json: { type: "boolean" },
        },
      });
    } catch (e) {
      throw new DpekError((e as Error).message);
    }
    const v = parsed.values;
    const run = await import("../lib/prFillRun.js");
    const pr = singlePr(v.pr, parsed.positionals);
    if (sub === "template") return void ctx.out(await run.prTemplateInfo(ctx, { pr, section: v.section, json: v.json }));
    ctx.out(await run.prFill(withCommentChoice(ctx, v), { pr, section: v.section, set: v.set, overwrite: v.overwrite, dryRun: v["dry-run"], noRequeue: v["no-requeue"], json: v.json }));
    return;
  }
  if (sub === "tldr") {
    const parsed = parse(withEmptyValues(rest, ["--text"]), { pr: { type: "string" }, text: { type: "string" }, "yes-comment": { type: "boolean" }, json: { type: "boolean" } });
    const v = parsed.values;
    ctx = withCommentChoice(ctx, v);
    ctx.out(await (await import("../lib/prTldr.js")).prTldr(ctx, { pr: singlePr(v.pr as string | undefined, parsed.positionals), text: v.text as string | undefined, json: v.json as boolean | undefined }));
    return;
  }
  if (sub === "impact") {
    const v = parse(rest, { target: { type: "string" }, json: { type: "boolean" } }).values;
    ctx.out(await (await import("../lib/prImpact.js")).prImpact(ctx, { target: v.target as string | undefined, json: v.json as boolean | undefined }));
    return;
  }
  if (sub === "create") {
    const v = parseCreateArgs(rest);
    // The dedicated PR preview never pushes. Do not start a deployment check or replace the PR preview.
    const branch = v["dry-run"] ? undefined : freshBranchRef(ctx.cwd)?.slice(11);
    if (v.deploy === "cancel" || (branch?.startsWith("feature/") && originSha(ctx.cwd, branch) !== freshRefSha(ctx.cwd, "HEAD"))) {
      const chosen = await begin(ctx, v, true);
      if (!chosen) return;
      ctx = chosen;
    }
    const notes: string[] = [];
    const created = await createPr(withCommentChoice(ctx, v), {
        notes,
        summaryText: v["summary-text"] as string | undefined,
        tldr: v.tldr as string | undefined,
        title: v.title as string | undefined,
        bodyFile: v["body-file"] as string | undefined,
        preparedBody: ctx.allRepos?.body?.text,
        target: v.target as string | undefined,
        draft: v.draft as boolean | undefined,
        workItem: num(v["work-item"], "--work-item"),
        dryRun: v["dry-run"] as boolean | undefined,
        noNotes: v["no-notes"] as boolean | undefined,
        asIs: v["as-is"] as boolean | undefined,
        anyway: v.anyway as boolean | undefined,
        overwriteSections: v["overwrite-sections"] as boolean | undefined,
        json: v.json as boolean | undefined,
      });
    ctx.out(withRun(ctx, created, !!v.json));
    for (const n of notes) ctx.out(n);
    const hint = v.json || v["dry-run"] ? "" : setHint(ctx, "pr create");
    if (hint) ctx.out(hint);
    const offer = v.json || v["dry-run"] ? "" : afterPrOffer(ctx);
    if (offer) ctx.out(offer);
    if (!v.json && !v["dry-run"]) for (const l of await prSummaryAfterWrite(ctx)) ctx.out(l);
    return;
  }
  if (sub === "update") {
    const parsed = parseUpdateArgs(rest);
    const v = parsed.values;
    const evidenceFor = v["evidence-for"] as string[] | undefined;
    if (evidenceFor && evidenceFor.length !== 1) throw new DpekError("--evidence-for takes one label: nothing written");
    let draft: boolean | undefined;
    if (v.draft !== undefined) {
      if (v.draft !== "true" && v.draft !== "false") throw new DpekError("--draft must be true or false");
      draft = v.draft === "true";
    }
    const given = singlePr(v.pr as string | undefined, parsed.positionals);
    ctx.out(
      await updatePr(withCommentChoice(ctx, v), {
        pr: given,
        bodyFile: v["body-file"] as string | undefined,
        section: v.section as string | undefined,
        keepRest: v["keep-rest"] as boolean | undefined,
        evidenceFile: v["evidence-file"] as string | undefined,
        evidenceFor: evidenceFor?.[0],
        verifyHead: v["verify-head"] as boolean | undefined,
        testedCommit: v["tested-commit"] as string | undefined,
        appendFile: v["append-file"] as string | undefined,
        appendText: v["append-text"] as string | undefined,
        replaceFile: v["replace-file"] as string | undefined,
        replaceText: v["replace-text"] as string | undefined,
        title: v.title as string | undefined,
        draft,
        target: v.target as string | undefined,
        noNotes: v["no-notes"] as boolean | undefined,
        asIs: v["as-is"] as boolean | undefined,
        json: v.json as boolean | undefined,
        removeSection: v["remove-section"] as string[] | undefined,
        noCriteria: v["no-criteria"] as boolean | undefined,
        criteria: v.criteria as boolean | undefined,
      }),
    );
    if (!v.json && v["evidence-file"] === undefined) {
      for (const line of await prSummaryAfterWrite(ctx, async () => !given || parsePrRef(given) === await ownPr(ctx)))
        ctx.out(line);
    }
    return;
  }
  throw new DpekError("usage: dpek pr create|update [flags] (see README)");
}

/** The pull request this branch made, from dpek's own journal (local). */
async function ownPr(ctx: Ctx): Promise<number | undefined> {
  try {
    const { repoRoot, currentBranch } = await import("../lib/git.js");
    const { readJournal } = await import("../lib/journal.js");
    const root = repoRoot(ctx.cwd);
    const branch = currentBranch(root);
    const made = readJournal(root).filter((e) => e.branch === branch && e.status === "ok" && /^dpek (pr create|commit .*--pr)/.test(e.command)).pop();
    return Number(/pullrequest\/(\d+)/i.exec(made?.result ?? "")?.[1]) || undefined;
  } catch {
    return undefined;
  }
}
