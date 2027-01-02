import { stripSignature } from "./noSignature.js";
import { prHasWorkItem } from "./prWorkItems.js";
import { withLiveReads } from "./adoCache.js";
import { withPrWriteLock } from "./prWriteLock.js";
import { checkPrSource, pushIfNeededAsync } from "./parallel.js";
import { bindPrPushTarget, type PrPushTarget } from "./prPushTarget.js";
import { AdoHttpError, AdoWriteUncertain, closedPrLine,
  type AdoClient,
  branchRef,
  findActivePr,
  getWorkItemPrIds,
  getWorkItemTitle,
  repoDefaultBranch,
  shortBranch,
  type PullRequest,
} from "./ado.js";
import { repoClient, type Ctx, type RepoClient } from "./context.js";
import { getRequestedPr, isBranchPr, matchesPrRepository, notHereError, prIdIn, prLinkOf, readPrPair, samePrRepositoryIds, uniqueActiveBranchPr, verifiedBranchPr } from "./prRef.js";
import { parallelOf } from "./pool.js";
import { DpekError, PrSelectionError } from "./errors.js";
import { sonarBeforePublish, type PublicationScan } from "./sonar.js";
import { trace } from "./trace.js";
import {
  commitsSince,
  currentBranch,
  freshBranchRef,
  mergeBase,
  workItemFromBranch,
  git,
  originSha,
  repoRoot,
  freshRefSha,
  canReuseGitObjects,
} from "./git.js";
import { refTemplateSource, resolvePrTemplate, type RefTemplateMemo } from "./prTemplate.js";
import { compose, DEFAULT_EMPTY, emptyFor, codeKindOf, LAST_MARK, LOOSE_TEXT, looseText, splitOverflow, editSection, editSectionInPlace, sameSectionInPlace, appendEvidenceInPlace, sectionInput, hasOverflowPointer, keepMarkedLast, markLast, headingsMatch, normHeading, resultKindOf, mergeSections, parseSections, removeSection, renderSections, resolveTemplate, templateSourceText, type CodeValues } from "./templates.js";
import { CRITERIA_PROPERTY, readPrProps, TITLE_NOTE_PROPERTY, TITLE_PROPERTY } from "./prTitleCurrent.js";
import { notesHeading, notesText, readNotes, unwovenNotes, weaveNotes, type Note } from "./notes.js";
import { isProtected, loadTeam, protectedRefusal, readUtf8, teamOrStop } from "./team.js";
import { prTitle } from "./prTitle.js";
import { checkActionSections } from "./prActions.js";
import { checkEvidenceText, checkNoise, FROM_COMMITS_MARK, isNoisyLine, noisyLines, shellSafeText } from "./prNoise.js";
import { readEvidenceText } from "./prTextFile.js";
import { evidenceFileRows } from "./prTestRows.js";
import { notRunLine, pendingFunctionalTest, pendingHint } from "./prPendingTest.js";
import { devOnlyUserActions } from "./prUserActions.js";
import { describePr, prBodyWithSummary } from "./prDescription.js";
import { prLanguage, teamLanguage } from "./language.js";
import { impactWarning } from "./prImpact.js";
import { cutElsewhereNote, derivedNote, targetFor } from "./baseBranch.js";
import { knownPrTarget, rememberPrTarget, sawActivePr } from "./prTarget.js";
import { fullDescription, lostRestLine, overflowNotVerified, postOverflow, requireYesComment, writeDescription } from "./prWrite.js";
import { hasWorkToCommit, PLAIN_PATHS } from "./gitx.js";
import { spawnSync } from "./proc.js";

export interface CreateOpts {
  title?: string;
  /** Short prose for the first template section (the summary/context), inline instead of a body file. */
  summaryText?: string;
  /** Commit subject used when neither an explicit summary nor the body supplies one. */
  summaryFallback?: string;
  /** the author's own sentence for the TL;DR on top (default: the first sentence of the summary, else the title) */
  tldr?: string;
  bodyFile?: string;
  /** A snapshot taken before any commit or set publication starts. */
  preparedBody?: string;
  target?: string;
  draft?: boolean;
  workItem?: number;
  dryRun?: boolean;
  noNotes?: boolean;
  /** skip the check of the sections that list actions for the reader */
  asIs?: boolean;
  /** create it although not every acceptance criterion of the story is proven */
  anyway?: boolean;
  /** on a branch that has a PR already: write every section anew (default: a section someone filled stays, lib/prKeep.ts) */
  overwriteSections?: boolean;
  json?: boolean;
  /** what the change is (fix, feat, docs): for the change type and release level of the template */
  kind?: string;
  /** filled here: `note:` lines the caller prints under the result (with --json the result carries them as `note`) */
  notes?: string[];
}

export { parsePrRef } from "./prRef.js";

/** The Changes section when the agent wrote none: the commit subjects in plain words (no `type(scope):`, no hash), marked as dpek's own. */
export function changesText(commits: { sha: string; subject: string }[], diff?: string): string | undefined {
  if (!commits.length) return undefined;
  const plain = [...new Set(commits.map((c) => plainSubject(c.subject)).filter(Boolean))].map((s) => `- ${s}`).join("\n");
  return `${FROM_COMMITS_MARK}\n${plain}${diff ? `\n\n${diff}` : ""}`;
}

/** "feat(pr): Shorter text (#12)" -> "Shorter text": the subject without the conventional-commit prefix and trailing PR refs. */
export function plainSubject(subject: string): string {
  const s = subject.replace(/^\w+(?:\([^)]*\))?!?:\s*/, "").replace(/(?:\s*\(#\d+\))+\s*$/, "").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

export function commitList(commits: { sha: string; subject: string }[]): string {
  return commits.map((c) => `- ${c.subject} (${c.sha})`).join("\n");
}

/** Updating the contents of an existing PR never changes its target; retarget explicitly first. */
export function checkExistingPrTarget(pr: PullRequest | undefined, target?: string): void {
  if (!pr || !target || branchRef(target) === pr.targetRefName) return;
  const current = pr.targetRefName ? shortBranch(pr.targetRefName) : "(unknown)";
  throw new DpekError(`PR !${pr.pullRequestId} targets '${current}', not '${shortBranch(branchRef(target))}'. To change its target, use dpek pr update --pr ${pr.pullRequestId} --target "${shortBranch(branchRef(target))}" first; then run the original command again. Nothing changed in the PR.`);
}

/** Internal hand-off from commit --pr. No metadata is added to the public PR result. */
export interface PrCreateReuse {
  templates: RefTemplateMemo;
  explicitTarget?: string;
  client?: AdoClient;
  /** commit --pr prints its own text and consumes only selected fields of the internal JSON. */
  textCommit?: boolean;
  /** Only the controlled story link message belongs on the commit line. Other afterCreate notes may contain service text. */
  linkNote?: string;
  before?: { branch: string; pr?: PullRequest };
  source?: { branch: string; head: string };
  /** The push already checked this change, or the user explicitly skipped the hook. */
  sonar?: PublicationScan | false;
  pushed?: boolean;
  comparison?: { root: string; target: string; head: string; targetSha: string; base: string; files: string[] };
}

/** A template default cannot choose between PRs. Only a target the caller supplied can. */
export async function prForCreation(client: AdoClient, branch: string, target?: string, reuse?: PrCreateReuse): Promise<PullRequest | undefined> {
  const before = reuse?.before;
  const pr = await findActivePr(client, branch, {
    preferTarget: reuse ? reuse.explicitTarget : target,
    verify: p => isBranchPr(client, p, branchRef(branch)),
  });
  if (before && (before.branch !== branch || before.pr?.pullRequestId !== pr?.pullRequestId ||
      before.pr?.targetRefName !== pr?.targetRefName || before.pr?.isDraft !== pr?.isDraft))
    throw new PrSelectionError(`the active PR for '${branch}' changed during the commit or push`, ". Check its target and state before trying again");
  checkExistingPrTarget(pr, target);
  return pr;
}

/** Local guideline summaries must not make an already successful publication fail. */
export async function prSummaryAfterWrite(ctx: Ctx, applies?: () => Promise<boolean>): Promise<string[]> {
  try {
    if (applies && !await applies()) return [];
    return await (await import("./guidelinesKeep.js")).prSummary(ctx);
  } catch {
    return [];
  }
}

export async function createPr(ctx: Ctx, o: CreateOpts, reuse?: PrCreateReuse): Promise<string> {
  // A combined publication keeps the same API repository after local hooks.
  const { root, client } = reuse?.client ? { root: repoRoot(ctx.cwd), client: reuse.client } : repoClient(ctx);
  const branch = reuse?.source?.branch ?? currentBranch(root);
  const expectedHead = reuse?.source?.head ?? (o.dryRun ? undefined : freshRefSha(root, "HEAD"));
  if (!o.dryRun) checkPrSource(root, branch, expectedHead ?? "", reuse?.pushed);
  // Capture before the REST reads. An update of an existing PR can still
  // proceed without a valid push route, as that path never pushes.
  let pushTarget: PrPushTarget | undefined;
  let pushTargetError: unknown;
  if (!o.dryRun && !trace.dryRun && !reuse?.source && originSha(root, branch) !== expectedHead) {
    try { pushTarget = bindPrPushTarget(root, client.remote); }
    catch (error) { pushTargetError = error; }
  }
  const team = teamOrStop(root, "no pull request made or changed", "pull request targets and template");

  // --target, else team.yaml (the branches.targets rule for this branch, then defaultTarget), else the branch this one was
  // cut from (local git; unsure = one question before anything is made)
  let derived: ReturnType<typeof targetFor> = undefined;
  let unclear: unknown;
  try {
    derived = o.target ? undefined : targetFor(ctx, root, branch, team, client.remote.repo);
  } catch (e) {
    // an unclear branch point is no question when the branch has its pull request already: that one names the target
    if (o.dryRun && !knownPrTarget(root, branch)) throw e;
    unclear = e;
  }
  if ((o.target ?? derived?.target) === branch) throw new DpekError(`you are on the target branch '${branch}'; check out a feature branch first`);

  const wi = o.workItem ?? workItemFromBranch(branch);
  // the story and the branch's open pull request side by side (two round trips became one)
  const selectionFailed = (error: unknown): never => {
    if (reuse?.pushed) throw new DpekError(`commits pushed to '${branch}', PR not changed: ${(error as Error).message}`);
    throw error;
  };
  const existingP = o.dryRun ? Promise.resolve(undefined) : prForCreation(client, branch, o.target, reuse).catch(selectionFailed);
  existingP.catch(() => undefined); // awaited below, after the work item: its failure still stops the command there
  if (o.target && !o.dryRun) await existingP;
  // Only the author's verdict uses the build state. Start that read beside the story and PR reads
  // when the caller uses the summary. A failed overflow comment can still expose it below.
  const tl = await import("./prTldr.js");
  const summaryHidden = reuse?.textCommit && o.json && !ctx.allRepos && !o.dryRun && !trace.dryRun;
  const readVerdict = !summaryHidden && tl.tldrOn(team, (await import("./configHome.js")).readUserSettings(ctx.env));
  const earlyTarget = o.target ?? derived?.target;
  const buildP = readVerdict && earlyTarget && !knownPrTarget(root, branch) ? tl.startsBuildQuietly(client, earlyTarget) : undefined;
  // an unclear branch point: only an open pull request can still name the target; none (or it cannot be read): the question
  if (unclear && !o.dryRun && !(await existingP.catch((e) => {
    if (e instanceof PrSelectionError || reuse?.pushed) throw e;
    return undefined;
  }))?.targetRefName) throw unclear;
  const wiTitle = wi ? await getWorkItemTitle(client, wi) : undefined;
  // the branch's open pull request goes where it goes: its own target, before the branch point (the user: "moet in staging":
  // a pull request to staging was "updated" with main's template and compared with main). A dry run asks nothing: what
  // dpek last saw of it on this PC. An explicit different --target requires pr update --target first.
  const open = o.dryRun ? undefined : await existingP;
  const ofPr = o.target ? undefined : open?.targetRefName ? shortBranch(open.targetRefName) : o.dryRun ? knownPrTarget(root, branch)?.target : undefined;
  if (unclear && !ofPr) throw unclear;
  // the note "cut from X, the rule sends it to Y" stays while the pull request goes where the rule says
  if (ofPr && ofPr !== derived?.target) derived = undefined;
  const target = o.target ?? ofPr ?? derived?.target ?? (await repoDefaultBranch(client)) ?? "main";
  if (target === branch) throw new DpekError(`you are on the target branch '${branch}'; check out a feature branch first`);
  // a rule chose the target while the branch was cut from another branch: one note, the pull request is made all the same
  const elsewhere = cutElsewhereNote(ctx, root, branch, team, derived);
  if (elsewhere && !o.json) o.notes?.push(`note: ${elsewhere}`);
  // the branch point once: the commits, the changed files and the impact warning all start from it
  // The combined command will need this comparison after the PR operation. Pin both objects before using it, and
  // only reuse a unique merge-base (Git's three-dot diff may choose another base in a criss-cross history).
  const share = reuse && canReuseGitObjects(root);
  const headSha = share ? freshRefSha(root, "HEAD") : undefined;
  const targetSha = share ? freshRefSha(root, `origin/${target}`) : undefined;
  const bases = headSha && targetSha
    ? git(root, ["merge-base", "--all", headSha, targetSha], { allowFail: true }).split("\n").filter(Boolean)
    : [];
  const base = bases.length === 1 ? bases[0] : mergeBase(root, target);
  const commits = commitsSince(root, base);
  // the summary's first sentence names what the PR does: the title when there is no story (and for a {summary} pattern)
  const tpl = resolvePrTemplate(target, refTemplateSource(root, reuse?.templates), team);
  const tplHeadings = tpl ? parseSections(tpl.content).sections.map((s) => s.heading) : [];
  // A body file copied from the PR holds dpek's own TL;DR block; it is written anew below.
  const bodyInput = tl.withoutTldr(o.preparedBody ?? (o.bodyFile ? readUtf8(o.bodyFile) : ""));
  const prepared = prBodyWithSummary(bodyInput, tplHeadings, emptyFor(team), o.summaryText, o.summaryFallback);
  const summaryLine = (o.summaryText || o.summaryFallback) && prepared.summary ? (await import("./prFill.js")).summarySentence(`## s\n${prepared.summary}`, []) : undefined;
  let title = prTitle({ given: o.title, pattern: team?.pullRequest?.title, storyId: wi, storyTitle: wiTitle, branch, firstCommit: commits[0]?.subject, summary: summaryLine });

  const existing = await existingP;
  // A new PR publishes commits only. No known base is different from a verified empty range.
  if (!existing && !o.dryRun && !trace.dryRun && !reuse?.source && expectedHead && base === expectedHead && hasWorkToCommit(root))
    throw new DpekError(`no commits ahead of '${target}' locally. A PR would omit your local changes. Check the target and refresh its ref if stale. For tested edits all in scope, use dpek commit --pr --subject "<what>" only if authorized. Nothing pushed or created.`);
  // A retry that leaves an existing draft alone does not publish it. Explicitly making it ready still checks the gate.
  const staysDraft = o.draft ?? existing?.isDraft;
  // what dpek remembers on the existing PR (one read, beside the story's links): the criteria block taken out of this PR stays out
  const propsP = existing ? (await import("./prTitleCurrent.js")).dpekPropsOf(client, existing.pullRequestId) : Promise.resolve({} as Record<string, string>);
  const policiesP = existing && readVerdict ? tl.policiesQuietly(client, existing) : undefined;
  // its whole description (the list above gives only the first 400 characters; what was over 4000 is in its overflow
  // comment): what is filled there stays. `noRest`: sections that were shortened while no comment holds their rest
  const noRest: string[] = [];
  // Verify the identity on the same read. Overwriting text still requires a verified PR.
  const detailP = existing
    ? verifiedBranchPr(client, existing, branchRef(branch)).then(p => {
        if (p.isDraft !== existing.isDraft) throw new DpekError(`PR !${p.pullRequestId} changed draft state. Check it before retrying.`);
        return p;
      }).catch(selectionFailed)
    : Promise.resolve(undefined);
  const oldTextP = detailP.then(p => p && !o.overwriteSections
    ? fullDescription(client, p.pullRequestId, p.description ?? "", noRest)
    : undefined);
  oldTextP.catch(() => undefined); // awaited below: a comment that cannot be read still stops the command there
  const linkedIds = wi ? (await getWorkItemPrIds(client, wi)).filter((id) => id !== existing?.pullRequestId) : [];
  const criteriaOff = (await propsP)[CRITERIA_PROPERTY] === "off";
  const code: CodeValues = {
    story: wi ? `AB#${wi}` : undefined,
    commits: commits.length ? commitList(commits) : undefined,
    linked: linkedIds.length ? linkedIds.map((i) => `- !${i}`).join("\n") : undefined,
  };

  const tplSource = templateSourceText(tpl, target);
  // Private branch notes (dpek note add) are woven into the context section as plain prose.
  const notesRead = o.noNotes ? [] : readNotes(root, branch);
  const { notes, dropped: noteNoise } = withoutNoise(notesRead);
  const given = shellSafeText(prepared.given, "created", o.asIs);
  const body = weaveNotes(given, tplHeadings, notes);
  // an empty test section names the functional test this branch still needs (Robot suite, integration pipeline, the story)
  const nlTeam = prLanguage(team) === "nl";
  const compared = reuse && headSha && targetSha && bases.length === 1
    ? spawnSync("git", [...PLAIN_PATHS, "diff", "--name-only", base, headSha], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    : undefined;
  const files = compared?.status === 0 ? compared.stdout.replace(/\r\n/g, "\n").trimEnd().split("\n").filter(Boolean) : changedSince(root, base);
  if (reuse && headSha && targetSha && compared?.status === 0) reuse.comparison = { root, target, head: headSha, targetSha, base, files };
  // one rule for every PR description (also a PR made without a clone): prDescription.ts
  const d = await describePr(ctx, client, team, {
    tpl,
    given: body,
    noiseText: given,
    code,
    // the test section holds only functional tests the team really did (pipeline, Robot, Fabric, a check by hand): never a
    // local unit-test or lint run (the user: "NOOIT unit tests erin"); without one it says so honestly
    // no diff size: numbers of files are not for the reviewer (the user: "geen aantallen bestanden")
    checkout: { root, files, branch, nl: nlTeam },
    fallback: { changes: changesText(commits) },
    asIs: o.asIs,
    storyId: wi,
    draft: staysDraft,
    anyway: o.anyway,
    checkCriteria: !o.dryRun,
    ...(criteriaOff ? { criteriaInDescription: false } : {}),
    plainExtra: [code.story, code.commits && `## Commits\n\n${code.commits}`].filter(Boolean).join("\n\n"),
  });
  for (const h of d.dropped) ctx.err(h === LOOSE_TEXT ? "warning: the text without a heading was left out: the team template has no section for it; put it under a ## heading of the template" : `warning: section "${h}" is not in the team template; left out`);
  let description = d.description;
  const emptyText = d.emptyText;
  const filled = d.filled;
  // the branch has a PR already: a section someone filled there stays; only empty ones are filled (--overwrite-sections: all anew)
  let kept: string[] = [];
  let keptOpen: string[] = [];
  let lostRest: string[] = [];
  // without its TL;DR block: that is dpek's, not text someone wrote above the sections. What the block said is kept
  // apart: the author's own sentence stays through this write, like through every other
  const oldWhole = await oldTextP;
  const oldBlock = tl.readTldr(oldWhole ?? (await detailP)?.description ?? "").block;
  const oldText = oldWhole === undefined ? oldWhole : tl.withoutTldr(oldWhole);
  if (existing && oldText !== undefined) {
    const { keepFilled } = await import("./prKeep.js");
    const { templateSpecs, emptyFields } = await import("./prFill.js");
    const specs = tpl ? templateSpecs(tpl.content, tpl.blockHeadings ?? []) : [];
    // a shortened section whose rest is in no comment is not whole: the text this call brings for it is written
    const again = noRest.filter((h) => d.filled.some((f) => f.by === "body" && headingsMatch(f.heading, h)));
    lostRest = noRest.filter((h) => !again.includes(h));
    const k = keepFilled(oldText, description, { template: tpl?.content, specs, emptyText, incomplete: again });
    description = tpl?.blockHeadings?.length ? markLast(k.description, tpl.blockHeadings) : keepMarkedLast(k.description);
    kept = k.kept;
    // a kept block with a field that is still empty (a TODO, the template's own text) is filled below like an empty section
    keptOpen = kept.filter((h) => emptyFields(description, specs.filter((s) => headingsMatch(s.heading, h)), emptyText).length > 0);
  }
  const by = (k: string) => d.filled.filter((f) => f.by === k && !kept.some((h) => normHeading(h) === normHeading(f.heading))).map((f) => f.heading);
  // text given in this call for a section that was filled already is not written: said with the command that does replace it
  const bodyOf = (text: string, h: string) => (parseSections(text).sections.find((s) => normHeading(s.heading) === normHeading(h))?.body ?? "").replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ").trim();
  const notReplaced = d.filled.filter((f) => f.by === "body" && kept.some((h) => normHeading(h) === normHeading(f.heading)) && bodyOf(d.description, f.heading) !== bodyOf(description, f.heading)).map((f) => f.heading);
  let summary = tpl
    ? [
        by("body").length ? `body: ${by("body").join(", ")}` : "",
        by("code").length ? `code: ${by("code").join(", ")}` : "",
        by("empty").length ? `${emptyText}: ${by("empty").join(", ")}` : "",
        by("extra").length ? `extra: ${by("extra").join(", ")}` : "",
        kept.length ? `kept (already filled in the PR): ${kept.join(", ")}` : "",
        notReplaced.length ? `your new text for ${notReplaced.map((h) => `"${h}"`).join(", ")} was NOT written, the PR's own text stays (replace one: dpek pr update --section "${notReplaced[0]}" --replace-file <file>; all: dpek pr create --overwrite-sections)` : "",
        d.dropped.length ? `left out (not in the team template): ${d.dropped.join(", ")}` : "",
      ]
        .filter(Boolean)
        .concat(tplSource)
        .join("; ")
    : tplSource;
  // the same for the text above the sections (a template without ## sections): a body file without headings replaces it
  if (kept.length && existing) {
    const { ABOVE_SECTIONS, textAbove } = await import("./prKeep.js");
    if (kept.includes(ABOVE_SECTIONS) && textAbove(parseSections(d.description).preamble, tpl?.content))
      summary = [summary, `your new text above the sections was NOT written, the PR's own text stays (replace it: dpek pr update --body-file <file without "## " headings>; all: dpek pr create --overwrite-sections)`].join("; ");
  }
  // a template section nobody filled that is not optional and not filled by code (the release metadata of a branch template):
  // said with the command that fills it, so the PR is not reported as ready while it is empty
  let requiredEmpty = [...by("empty"), ...keptOpen].filter((h) => !codeKindOf(h) && !/\b(optional|optioneel)\b/i.test(h));
  // its fields (Change type, Release summary, Required user actions) are filled at once from the branch, commits, files, story
  // and the summary, only with allowed values (template + PR validation); what cannot be derived stays required and empty
  if (requiredEmpty.length && tpl) {
    const { fillOnCreate } = await import("./prFillRun.js");
    const f = fillOnCreate(description, tpl, root, target, { branch, commits: commits.map((c) => c.subject), files, storyId: wi, storyTitle: wiTitle, prTitle: title, description, nl: nlTeam, emptyText, ...(o.kind ? { kind: o.kind } : {}) }, requiredEmpty);
    description = f.description;
    requiredEmpty = f.stillEmpty;
    if (f.note) summary = [summary, f.note].filter(Boolean).join("; ");
  }
  // team.yaml pullRequest.titleReleaseLevel: the release level in the title ("[Release minor] ..."), from the change type;
  // a level the title already has stays (a mismatch is one line)
  if (team?.pullRequest?.titleReleaseLevel?.enabled !== false) {
    const { titleOnWrite } = await import("./prFillRun.js");
    const t = titleOnWrite(root, target, tpl, title, { branch, commits: commits.map((c) => c.subject), files, storyId: wi, storyTitle: wiTitle, prTitle: title, description, nl: nlTeam, emptyText, ...(o.kind ? { kind: o.kind } : {}) });
    title = t.title;
    if (t.note) summary = [summary, t.note].filter(Boolean).join("; ");
  }
  for (const h of lostRest) summary = [summary, lostRestLine(h)].filter(Boolean).join("; ");
  if (requiredEmpty.length) summary = [summary, `required and empty: ${requiredEmpty.map((h) => `${h} (fill with: dpek pr fill --section "${h}"; a value: --set "<field>=<value>"; prose: dpek pr update --section "${h}" --replace-file <file>)`).join(", ")}`].filter(Boolean).join("; ");
  // The team proof check already ran in describePr, before any write.
  const crit = d.criteria;
  if (crit) {
    summary = [summary, `criteria ${crit.status.proven}/${crit.status.total} proven`].filter(Boolean).join("; ");
    const ps = await import("./e2e/prSection.js");
    // which ones are open is said here, to the author; the PR text carries only the neutral count
    const open = ps.openCriteriaNote(crit.status, wi!);
    if (open) summary = [summary, open].join("; ");
  }
  // The reader's block keeps the author's sentence, test evidence and criteria in both output modes.
  if (o.tldr?.trim() && !o.asIs) checkNoise(o.tldr, "created");
  const block = { files, sentence: o.tldr, template: tpl?.content };
  const newPr = { ...block, title, target, branch, draft: o.draft };
  let tlFacts: import("./prTldr.js").TldrFacts;
  if (existing) {
    const pr = { ...existing, description, title: o.title ?? existing.title ?? title, ...(o.draft !== undefined ? { isDraft: o.draft } : {}) };
    const opts = { ...block, old: oldBlock };
    tlFacts = summaryHidden
      ? await tl.descriptionFacts(ctx.env, client, team, pr, opts)
      : await tl.tldrFacts(ctx.env, client, team, pr, { ...opts, ...(policiesP ? { policies: await policiesP } : {}) });
  } else {
    const build = summaryHidden ? null : buildP && earlyTarget === target ? await buildP : undefined;
    tlFacts = await tl.newPrFacts(ctx.env, client, team, { ...newPr, build });
  }
  description = tl.withFreshTldr(description, tlFacts);
  const lang = prLanguage(team);
  const fit = splitOverflow(description, lang);
  // If posting the remainder fails after creation, ctx.out prints the complete response, including
  // the verdict. Read the target policy before the POST and use the full, unshortened description.
  let authorFacts = summaryHidden ? undefined : tlFacts;
  if (summaryHidden && !existing && fit.overflow && tlFacts.on)
    authorFacts = await tl.newPrFacts(ctx.env, client, team, newPr);
  const tlLine = authorFacts?.on ? tl.tldrLine(tl.tldrOf(description, authorFacts)) : "";
  if (tlLine) summary = [summary, tlLine].filter(Boolean).join("; ");
  if (noteNoise.length) summary = [summary, `left out of the branch notes (technical detail, not for the reviewer): ${noteNoise.length} line(s)`].filter(Boolean).join("; ");
  const testsPending = d.pending && testsNotRun(description) ? d.pending : undefined;
  if (testsPending) summary = [summary, pendingHint(testsPending)].filter(Boolean).join("; ");
  const devOnly = o.asIs ? undefined : devOnlyUserActions(description, files, emptyText);
  if (devOnly) summary = [summary, devOnly].filter(Boolean).join("; ");
  const note = derivedNote(derived);
  if (note) summary = [summary, note].filter(Boolean).join("; ");
  const warn = impactWarning(root, base, team, description);
  if (warn) summary = [summary, warn].filter(Boolean).join("; ");
  // a criteria table the shortening cut down to its header is no table: the section goes (the full text is in the comment)
  description = (await import("./e2e/prSection.js")).withoutBrokenCriteria(fit.description);
  const inComment = (url: string) => `description over 4000 characters, the rest is in a PR comment: ${url}`;
  if (fit.overflow && o.dryRun) summary = [summary, "description over 4000 characters: the rest would go to a PR comment"].join("; ");

  // a new pull request pushes the branch first: refused when that push would move a protected branch (main without
  // team.yaml, with commits of its own). A release pull request (staging -> main) has nothing to push and still goes
  if (!existing && isProtected(team, branch, root) && originSha(root, branch) !== git(root, ["rev-parse", "HEAD"]).trim()) throw new DpekError(protectedRefusal(team, branch, "no pull request"));

  if (o.dryRun) {
    return o.json
      ? JSON.stringify({ dryRun: true, ...(fit.overflow ? { wouldComment: true } : {}), title, target, source: branch, workItem: wi, workItemTitle: wiTitle, template: tpl?.path, templateSource: tpl?.source, description, filled, emptyText, requiredEmpty, commits: commits.length, ...(elsewhere ? { note: elsewhere } : {}) })
      : `dry-run: '${title}' ${branch} -> ${target} (${summary})\n${description}`;
  }

  checkPrSource(root, branch, expectedHead ?? "", reuse?.pushed);
  if (existing) {
    const upd: Record<string, unknown> = {};
    if (o.title) upd.title = o.title;
    if (o.draft !== undefined) upd.isDraft = o.draft;
    const rest = await writeDescription(client, existing.pullRequestId, { description, overflow: fit.overflow, comment: ctx }, lang, upd);
    if (rest) summary = [summary, inComment(rest)].join("; ");
    // the fixes written down on this branch (dpek errors learn): their section again, the description was written anew
    const fixed = o.dryRun ? "" : await (await import("./errorsWiki.js")).attachToPr(client, ctx.env, branch, nlTeam, existing.pullRequestId);
    if (fixed) summary = [summary, `fixed errors: ${fixed}`].join("; ");
    return line(o, { id: existing.pullRequestId, url: client.prUrl(existing.pullRequestId), action: "updated", target: shortBranch(existing.targetRefName ?? target), summary, ...(testsPending ? { testsPending } : {}), requiredEmpty, ...(kept.length ? { kept } : {}), ...(elsewhere ? { note: elsewhere } : {}) }, `PR !${existing.pullRequestId} updated`, client, summary);
  }

  const recovery = await import("./prRecover.js");
  const head = trace.dryRun ? undefined : expectedHead;
  // The combined route already completed its push. Never push a different HEAD on the way to the POST.
  if (pushTargetError) throw pushTargetError;
  if (fit.overflow) requireYesComment(ctx);
  const scan = head && await sonarBeforePublish(ctx, { root, team, branch, head, target, previous: reuse?.sonar });
  if (head) checkPrSource(root, branch, head, reuse?.pushed);
  if (!reuse?.source && head && ctx.deployment) await ctx.deployment.check(head);
  const pushed = reuse?.source ? reuse.pushed : await pushIfNeededAsync(root, branch, false, head, pushTarget);
  if (!reuse?.source && pushed && head) await ctx.deployment?.confirm(head, true);
  checkPrSource(root, branch, expectedHead ?? "", pushed);
  // A standalone PR can run a long push hook between its first scan and the POST.
  if (head && scan && freshRefSha(root, scan.base) !== scan.targetSha) {
    try {
      await sonarBeforePublish(ctx, { root, team, branch, head, target });
    } catch (e) {
      if (pushed && e instanceof Error) e.message = `commits pushed to '${branch}'. PR step: ${e.message}`;
      throw e;
    }
    checkPrSource(root, branch, head, pushed);
  }
  const request = {
    sourceRefName: branchRef(branch),
    targetRefName: branchRef(target),
    title,
    description,
    isDraft: !!o.draft,
    ...(wi ? { workItemRefs: [{ id: String(wi) }] } : {}),
  };
  let created: PullRequest;
  try {
    created = await client.post<PullRequest>(`${client.repoPath()}/pullrequests`, request);
    // A successful HTTP status with a missing id also leaves the write outcome unconfirmed.
    if (!trace.dryRun && (!created || !Number.isSafeInteger(created.pullRequestId) || created.pullRequestId <= 0)) throw new AdoWriteUncertain("Azure DevOps did not return the new pull request id", "POST", `${client.repoPath()}/pullrequests`);
  } catch (e) {
    if (trace.dryRun || !(e instanceof AdoWriteUncertain)) throw e;
    // Even successful recovery only verifies the original request. The batch must not amend its description.
    if (ctx.allRepos) ctx.allRepos.uncertainCreate = true;
    const verified = await recovery.recoverCreatedPr(client, e, request, head);
    const pending = [
      ...(fit.overflow ? ["inspect and restore the remainder of the description from the original text. Use --yes-comment only with the user's approval for a separate PR comment"] : []),
      ...(team.pullRequest?.afterCreate?.storyState && wi ? [`check the configured story state for AB#${wi} with dpek workitem get --id ${wi} --fresh --json. Only if required and authorized use dpek workitem state --id ${wi} --to <state>`] : []),
      ...(team.pullRequest?.afterCreate?.autoComplete ? [`configured auto-completion has not been requested (dpek pr checks --pr ${verified.pullRequestId} first)`] : []),
    ];
    try {
      if ((await import("./errorsWiki.js")).fixedOnBranch(ctx.env, branch).length) pending.push("the fixed-error section has not been attached");
    } catch {
      pending.push("the fixed-error section could not be checked");
    }
    if (pending.length) throw recovery.incompleteRecoveredPr(client, verified.pullRequestId, pending);
    const recoveryNote = "creation verified after the uncertain response; no create request or additional PR write was sent after that response" + (o.title ? "" : "; automatic title ownership metadata was not recorded (best effort)");
    const note = [elsewhere, recoveryNote].filter(Boolean).join("; ");
    const result = [summary, recoveryNote].filter(Boolean).join("; ");
    return line(o, { id: verified.pullRequestId, url: client.prUrl(verified.pullRequestId), action: "recovered", target, summary: result, ...(testsPending ? { testsPending } : {}), requiredEmpty, note }, `PR !${verified.pullRequestId} recovered`, client, result);
  }
  // side by side on the new PR: the story link (Azure DevOps can drop it when several PRs link the same story at once,
  // --all-repos; checked, else added), dpek's own title (not --title: remembered, so pr update/fill keep it in line with the
  // PR later) and the overflow comment
  rememberPrTarget(root, branch, target, created.pullRequestId);
  const { rememberTitle } = await import("./prTitleCurrent.js");
  // a comment that fails never hides the new PR: the answer names it, says what is missing and ends as a failure
  let restFailed: string | undefined;
  const postRest = fit.overflow ? postOverflow(client, created.pullRequestId, fit.overflow, lang, ctx).then(inComment, (e) => (restFailed = overflowNotVerified(e))) : undefined;
  const [linkNote, , rest] = await Promise.all([wi ? ensureStoryLink(client, created, wi, ctx.sleep) : undefined, o.title ? undefined : rememberTitle(client, created.pullRequestId, title), postRest]);
  if (reuse?.textCommit) reuse.linkNote = linkNote;
  // the fixed errors wait for that rerun: it writes them with the rest, on a description that is whole again
  const fixed = restFailed === undefined ? await (await import("./errorsWiki.js")).attachToPr(client, ctx.env, branch, nlTeam, created.pullRequestId) : "";
  const after = [...(linkNote ? [linkNote] : []), ...(rest ? [rest] : []), ...(fixed ? [`fixed errors: ${fixed}`] : []), ...(await runAfterCreate(ctx, team, created.pullRequestId, wi, target))];
  // the size of the diff and its whitespace-only lines, so the agent takes those out (commit --pr says it in its own line)
  const { diffSize, diffSizeLine } = await import("./diffSize.js");
  const size = o.json ? "" : `; ${diffSizeLine(diffSize(root, base))}`;
  const answer = line(o, { id: created.pullRequestId, url: client.prUrl(created.pullRequestId), action: "created", target, summary, ...(testsPending ? { testsPending } : {}), afterCreate: after, requiredEmpty, ...(elsewhere ? { note: elsewhere } : {}) }, `PR !${created.pullRequestId} created`, client, summary + (after.length ? `; after create: ${after.join("; ")}` : "") + size);
  if (restFailed === undefined) {
    // Only the combined commit path knows it just created an ordinary PR in this repository.
    if (reuse && ctx.allRepos && !trace.dryRun && created.sourceRefName === request.sourceRefName)
      ctx.allRepos.createdPr = { url: client.prUrl(created.pullRequestId), sourceRef: request.sourceRefName };
    return answer;
  }
  ctx.out(answer);
  throw new DpekError(`PR !${created.pullRequestId} is created, but ${restFailed} After checking the existing comment, run dpek pr create again with the same text if repair is needed.`);
}

/**
 * Azure DevOps sometimes drops workItemRefs when several PRs link the same story. Only a complete, live list can
 * justify a repair. Retry a conflict after a new check, never replay a write that succeeded or may have succeeded.
 */
export async function ensureStoryLink(client: AdoClient, pr: PullRequest, story: number, sleep?: (ms: number) => Promise<void>): Promise<string | undefined> {
  const wait = sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const id = pr.pullRequestId;
  if (!Number.isSafeInteger(id) || id <= 0) return `story AB#${story} link unconfirmed. Check the existing PR's work items in Azure DevOps.`;
  const unknown = (reason: string, e: unknown) => {
    const status = e instanceof AdoHttpError || e instanceof AdoWriteUncertain ? e.status : undefined;
    return `story AB#${story} link to PR !${id} unconfirmed. ${reason}${status ? ` (HTTP ${status})` : ""}. Before changing links, check in the PR repository with dpek pr workitems list --pr ${id} --fresh`;
  };
  const linked = () => prHasWorkItem(client, id, story);
  let sent = false;
  let uncertain: AdoWriteUncertain | undefined;
  for (let attempt = 0; attempt <= 3; attempt++) {
    try {
      if (attempt) await wait(500 * attempt);
      if (await withLiveReads(linked)) return attempt ? `story AB#${story} linked (again)` : undefined;
    } catch (e) {
      return unknown("Could not verify the PR work items", e);
    }
    if (uncertain) return unknown("The link request may have succeeded", uncertain);
    if (attempt === 3) break;
    if (sent) continue; // allow for delayed visibility by reading only
    const repo = pr.repository;
    if (!repo?.id || !repo.project?.id) return `story AB#${story} not linked: the pull request has no repository id`;
    try {
      await client.jsonPatch("PATCH", `wit/workitems/${story}`, [
        { op: "add", path: "/relations/-", value: { rel: "ArtifactLink", url: `vstfs:///Git/PullRequestId/${repo.project.id}%2F${repo.id}%2F${pr.pullRequestId}`, attributes: { name: "Pull Request" } } },
      ]);
      sent = true;
    } catch (e) {
      if (e instanceof AdoHttpError && (e.status === 409 || e.status === 412)) continue;
      if (!(e instanceof AdoWriteUncertain)) return unknown("The link request failed", e);
      uncertain = e;
    }
  }
  if (sent) return unknown("The link request was accepted but the link is not visible yet", undefined);
  return `story AB#${story} not linked after 3 tries; link it with dpek story link --id ${story}`;
}

function line(o: { json?: boolean }, j: { id: number; url: string; action: string; /** the branch the pull request goes to */ target?: string; summary: string; testsPending?: ReturnType<typeof pendingFunctionalTest>; afterCreate?: string[]; requiredEmpty?: string[]; kept?: string[]; note?: string }, text: string, c: AdoClient, summary: string): string {
  return o.json ? JSON.stringify(j) : `${text}: ${c.prUrl(j.id)} (${summary})`;
}

/**
 * team.yaml pullRequest.afterCreate: set the story state and ask for auto-complete once a NEW pull request exists. A failure never undoes the PR;
 * it is reported in the result. Auto-complete is only requested when the target branch has a blocking policy (policies stay required: without
 * one Azure DevOps would merge the PR at once), and it never bypasses a policy.
 */
async function runAfterCreate(ctx: Ctx, team: ReturnType<typeof loadTeam>, id: number, story: number | undefined, target: string): Promise<string[]> {
  const cfg = team.pullRequest?.afterCreate;
  if (!cfg) return [];
  const notes: string[] = [];
  const { client } = repoClient(ctx);
  if (cfg.storyState) {
    if (!story) notes.push(`story state '${cfg.storyState}' skipped: no story linked`);
    else {
      try {
        const { setWorkItemState } = await import("./workitems.js");
        await setWorkItemState(client, story, cfg.storyState);
        notes.push(`story AB#${story} -> ${cfg.storyState}`);
      } catch (e) {
        notes.push(`story state not set: ${(e as Error).message.split("\n")[0]}`);
      }
    }
  }
  if (cfg.autoComplete) {
    try {
      const { hasBlockingPolicy } = await import("./policy.js");
      if (!(await hasBlockingPolicy(client, branchRef(target)))) notes.push(`auto-complete not requested: '${target}' has no blocking policy, it would merge at once (complete it yourself when it is ready)`);
      else {
        const { prComplete } = await import("./review.js");
        notes.push((await prComplete(ctx, { pr: String(id), auto: true })).replace(/ \(https?:[^)]*\)$/, "").replace(/^PR !\d+: /, ""));
      }
    } catch (e) {
      notes.push(`auto-complete not set: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  return notes;
}

export interface UpdateOpts {
  pr?: string;
  bodyFile?: string;
  evidenceFile?: string;
  verifyHead?: boolean;
  testedCommit?: string;
  evidenceFor?: string;
  section?: string;
  keepRest?: boolean;
  appendFile?: string;
  appendText?: string;
  replaceFile?: string;
  replaceText?: string;
  title?: string;
  draft?: boolean;
  target?: string;
  noNotes?: boolean;
  asIs?: boolean;
  json?: boolean;
  /** headings of sections to take out of the description */
  removeSection?: string[];
  /** take the acceptance-criteria block and its "not proven" line out of this PR and keep them out (remembered on the PR) */
  noCriteria?: boolean;
  /** undo --no-criteria for this PR */
  criteria?: boolean;
}

export async function resolvePr(ctx: Ctx, client: AdoClient, root: string, ref?: string, rawDescription = false): Promise<PullRequest> {
  if (ref) {
    const id = prIdIn(client, ref);
    try {
      return await getRequestedPr(client, id, rawDescription);
    } catch (e) {
      if (/\(404\)/.test((e as Error).message) && !prLinkOf(ref)) throw notHereError(client, id);
      throw e;
    }
  }
  const branch = currentBranch(root);
  const pr = await findActivePr(client, branch);
  if (!pr) throw new DpekError(`no active pull request for branch '${branch}'; pass --pr <number|url> or run 'dpek pr create'`);
  return getRequestedPr(client, pr.pullRequestId, rawDescription);
}

/** An implicit write requires the sole active PR of the current branch, including across pages. */
async function implicitSelection(client: AdoClient, root: string) {
  const source = freshBranchRef(root);
  if (!source) throw new DpekError("cannot identify the current branch for a PR update. Pass --pr <number|url>: nothing written");
  const branch = shortBranch(source);
  const selected = await uniqueActiveBranchPr(client, source);
  if (!selected) {
    sawActivePr(client, branch, undefined);
    throw new DpekError(`no active pull request for branch '${branch}'; pass --pr <number|url> or run 'dpek pr create'`);
  }
  return { source, selected };
}

async function resolveImplicitPrForWrite(client: AdoClient, root: string, rawDescription: boolean, selection?: Awaited<ReturnType<typeof implicitSelection>>): Promise<PullRequest> {
  const { source, selected } = selection ?? await implicitSelection(client, root);
  const pr = await verifiedBranchPr(client, selected, source, rawDescription);
  if (freshBranchRef(root) !== source)
    throw new DpekError(`PR !${pr.pullRequestId} changed state or branches; inspect it and pass --pr <number|url>: nothing written`);
  sawActivePr(client, shortBranch(source), pr);
  return pr;
}

/** A read may omit linked context on conflicting metadata. A change must stop. */
export async function resolvePrForWrite(ctx: Ctx, client: AdoClient, root: string, ref?: string, rawDescription = false): Promise<PullRequest> {
  if (!ref) return resolveImplicitPrForWrite(client, root, rawDescription);
  const pr = await resolvePr(ctx, client, root, ref, rawDescription);
  if (!matchesPrRepository(client, pr)) throw new DpekError(`PR !${pr.pullRequestId} returned a different project or repository: nothing changed`);
  return pr;
}

/** A branch needs a list before we know which PR to lock. Read the actual details under the lock. */
async function prToLock(ctx: Ctx, { root, client }: RepoClient, ref: string | undefined, rawDescription: boolean) {
  const implicit = ref ? undefined : await withLiveReads(() => implicitSelection(client, root));
  const id = implicit ? implicit.selected.pullRequestId : prIdIn(client, ref!);
  const detail = async (c: AdoClient, waited: boolean) => {
    if (!implicit) return resolvePrForWrite(ctx, c, root, ref, rawDescription);
    // The original PR can still be active even if a second one opened while waiting.
    if (waited) {
      const current = await uniqueActiveBranchPr(c, implicit.source);
      if (!current || current.pullRequestId !== id || current.targetRefName !== implicit.selected.targetRefName ||
          !samePrRepositoryIds(implicit.selected, current))
        throw new DpekError(`The PR selection changed while waiting for !${id}. Inspect the branch and pass --pr <number|url>. Nothing written.`);
    }
    return resolveImplicitPrForWrite(c, root, rawDescription, implicit);
  };
  return { id, detail };
}

/** Standalone replies with reviewed references share the PR lock with combined evidence updates. */
export async function withReviewedPr<T>(ctx: Ctx, repo: RepoClient, ref: string | undefined, reply: (pr: PullRequest) => Promise<T>): Promise<T> {
  const { id, detail } = await prToLock(ctx, repo, ref, false);
  return withPrWriteLock(ctx.env, repo, id, async waited => reply(await withLiveReads(() => detail(repo.client, waited))));
}

const testAlias = (heading: string): string | undefined => {
  const name = heading.trim().toLowerCase();
  return name === "tests" ? "testen" : name === "testen" ? "tests" : undefined;
};

/** The optional marker describes whether a section is needed, not a kind of test. Other qualifications stay distinct. */
const generalTestHeading = (heading: string): boolean =>
  !!testAlias(heading.trim().replace(/\s*\((?:optional|optioneel)\)$/i, ""));

/** A bare Tests/Testen request prefers the actual PR heading, then the target template. No prefix or same-kind guesses. */
function testUpdateHeading(request: string, existing: string[], template: string[]): string | undefined {
  const key = request.trim().toLowerCase();
  for (const headings of [existing, template]) {
    const direct = headings.filter((h) => h.trim().toLowerCase() === key);
    let matches = direct.length ? direct : headings.filter(generalTestHeading);
    // The old normalised match for an optional heading was safe only when it was unique. A qualified test heading
    // such as "Tests (integration)" is never an alias, but it does make that normalised fallback ambiguous.
    if (matches.length === 1 && !testAlias(matches[0]))
      matches = headings.filter((h) => !!testAlias(normHeading(h)));
    if (matches.length > 1) throw new DpekError(`section "${request}" is ambiguous: ${matches.map((h) => `"${h}"`).join(", ")}; specify the section uniquely`);
    if (matches.length === 1) return matches[0];
  }
  return undefined;
}

/** Keep the same PR lock from the first thread read through the last reply or status write. */
export interface EvidenceReview {
  preflight(client: AdoClient, id: number): Promise<unknown>;
  reply(evidence: string, verify: () => Promise<{ client: AdoClient; pr: PullRequest; checkCheckout: () => void }>): Promise<string>;
}

/** A push can go to a different remote. Check the actual source on the PR server, including on a retry.
 * The description may also change while checking the source. Refresh it before composing the write.
 * Neither check locks the branch or the PR. */
async function verifiedEvidencePr(client: AdoClient, root: string, pr: PullRequest, source: string, head: string) {
  const stop = (why: string) => new DpekError(`PR !${pr.pullRequestId}: ${why}. Check the PR and pushed commit before retrying the evidence update. Nothing written.`);
  const sameCommit = (sha: unknown) => typeof sha === "string" && sha.toLowerCase() === head;
  const mismatch = (current: PullRequest, partial = false): string | undefined => {
    // A PATCH receipt can omit fields. A fresh PR read must independently confirm the selection.
    const detail = partial ? { ...pr, ...current } : current;
    if (detail.pullRequestId !== pr.pullRequestId || !isBranchPr(client, detail, source) ||
        (!partial && !matchesPrRepository(client, current, true)) || !samePrRepositoryIds(pr, current, partial))
      return "could not verify an active PR for this branch, project and repository";
    if (detail.targetRefName !== pr.targetRefName) return "the PR target changed";
    if (detail.lastMergeSourceCommit != null && !sameCommit(detail.lastMergeSourceCommit.commitId))
      return "the PR identifies another commit or is still catching up";
  };
  const check = (current: PullRequest) => {
    const why = mismatch(current);
    if (why) throw stop(why);
  };
  check(pr);
  const { data, headers } = await client.request<{ value?: { name?: string; objectId?: string }[] }>(
    "GET", `${client.repoPath()}/refs`, { query: { filter: source.slice("refs/".length) } },
  );
  if (!Array.isArray(data?.value) || headers.get("x-ms-continuationtoken")) throw stop("the source ref list is incomplete");
  const exact = data.value.filter(ref => ref?.name === source);
  if (exact.length !== 1 || !sameCommit(exact[0].objectId)) throw stop("the live PR source does not match HEAD");
  const latest = await withLiveReads(() => getRequestedPr(client, pr.pullRequestId, true));
  check(latest);
  const sameCheckout = () => freshBranchRef(root) === source && freshRefSha(root, "HEAD") === head;
  if (!sameCheckout())
    throw stop("the local branch or HEAD changed during verification");
  let confirmed = latest;
  const confirm = (current: PullRequest | undefined, partial: boolean) => {
    const why = current ? mismatch(current, partial) : "could not confirm the update";
    if (!current || why) throw new DpekError(`PR !${pr.pullRequestId}: ${why}. The evidence may already be saved. Check the source commit and test section before retrying.`);
    confirmed = current;
  };
  const forReply = async () => {
    // A short receipt confirms a description, but cannot select a PR for a separate action.
    const complete = confirmed.repository?.id && confirmed.repository.project?.id &&
      !mismatch(confirmed) && sameCommit(confirmed.lastMergeSourceCommit?.commitId);
    const current = complete || trace.dryRun ? confirmed : await withLiveReads(() => getRequestedPr(client, pr.pullRequestId, true));
    if (mismatch(current) || current.description !== confirmed.description || (latest.lastMergeSourceCommit && !current.lastMergeSourceCommit) ||
        !sameCheckout())
      throw new DpekError("The PR, evidence or checkout changed. Inspect it before replying. No replies sent.");
    const checkCheckout = () => {
      if (!sameCheckout()) throw new DpekError("The local branch or HEAD changed. Inspect the checkout and discussion before continuing.");
    };
    return { client, pr: current, checkCheckout };
  };
  return { latest, confirm, forReply };
}

export async function updatePr(ctx: Ctx, o: UpdateOpts, review?: EvidenceReview): Promise<string> {
  const verifyHead = o.verifyHead || o.testedCommit !== undefined;
  if (review && !verifyHead) throw new DpekError("replies with evidence require --verify-head or --tested-commit");
  if (verifyHead && (!o.pr?.trim() || o.evidenceFile === undefined))
    throw new DpekError(`${o.testedCommit !== undefined ? "--tested-commit" : "--verify-head"} requires --pr and --evidence-file: nothing written`);
  if (o.testedCommit !== undefined && !(await import("./pipeline.js")).validSha(o.testedCommit))
    throw new DpekError("--tested-commit requires a full, nonzero commit SHA (40 or 64 hexadecimal digits): nothing written");
  if (o.evidenceFor !== undefined && o.evidenceFile === undefined) throw new DpekError("--evidence-for requires --evidence-file: nothing written");
  let evidence: string | undefined;
  if (o.evidenceFile !== undefined) {
    if (!o.evidenceFile.trim() || [o.section, o.bodyFile, o.appendFile, o.appendText, o.replaceFile, o.replaceText, o.title, o.draft, o.target, o.removeSection].some((v) => v !== undefined) || o.keepRest || o.asIs || o.noCriteria || o.criteria || o.noNotes)
      throw new DpekError("--evidence-file needs a file and cannot be combined with other update options; pass --pr and optionally --json");
    evidence = checkEvidenceText(readEvidenceText(o.evidenceFile), "updated");
  }
  if (o.keepRest) {
    const edits = [o.appendFile, o.appendText, o.replaceFile, o.replaceText].filter((v) => v !== undefined);
    if (!o.section || edits.length !== 1 || o.bodyFile !== undefined || o.draft !== undefined || o.title !== undefined || o.target !== undefined || o.removeSection || o.noCriteria || o.criteria || o.asIs)
      throw new DpekError("--keep-rest needs --section with one append or replace option and no other PR changes");
  }
  const repo = repoClient(ctx);
  const { root, client } = repo;
  const source = verifyHead ? freshBranchRef(root) : undefined;
  const head = verifyHead ? freshRefSha(root, "HEAD") : undefined;
  if (verifyHead && (!source || !head || /^0+$/.test(head))) throw new DpekError("cannot verify local branch and HEAD: nothing written");
  // Both the checkout and the PR may already have advanced since the test.
  if (o.testedCommit !== undefined && o.testedCommit.toLowerCase() !== head)
    throw new DpekError("local HEAD differs from --tested-commit. Check the tested revision or rerun the test on HEAD. Nothing written.");

  const { id, detail } = await prToLock(ctx, repo, o.pr, true);
  const update = async (waited: boolean) => {
    const pr = await withLiveReads(() => review
      ? readPrPair(client, parallelOf(ctx.env.DPEK_PARALLEL), c => detail(c, waited), c => review.preflight(c, id)).then(([current]) => current)
      : detail(client, waited));
    const closed = closedPrLine(pr.pullRequestId, pr.status);
    if (closed) throw new DpekError(`PR !${pr.pullRequestId} is ${closed}`);
    return updateSelectedPr(ctx, o, repo, pr, evidence === undefined ? undefined : { text: evidence, source, head, review });
  };
  return trace.dryRun ? update(false) : withPrWriteLock(ctx.env, repo, id, update);
}

async function updateSelectedPr(ctx: Ctx, o: UpdateOpts, { root, client }: RepoClient, pr: PullRequest, evidence?: { text: string; source?: string; head?: string; review?: EvidenceReview }): Promise<string> {
  if (evidence) {
    const { text, source, head } = evidence;
    const url = client.prUrl(pr.pullRequestId);
    const prepare = (description: string) => {
      const edit = appendEvidenceInPlace(description, text, [notRunLine(false), notRunLine(true)], o.evidenceFor,
        lines => evidenceFileRows(lines, url, o.testedCommit));
      if (stripSignature(edit.description) !== edit.description) throw new DpekError("--evidence-file cannot remove an author signature: nothing written");
      return edit;
    };
    const original = pr.description ?? "";
    const initial = prepare(original);
    const verifiedPr = source && head ? await verifiedEvidencePr(client, root, pr, source, head) : undefined;
    const finish = (output: string) => evidence.review && verifiedPr ? evidence.review.reply(output, verifiedPr.forReply) : output;
    const before = (verifiedPr?.latest ?? pr).description ?? "";
    const changedText = before !== original;
    const result = changedText ? prepare(before) : initial;
    const removed = (initial.description === original && result.description !== before) ||
      initial.present?.some(row => !result.present?.includes(row));
    if (changedText && (o.evidenceFor !== undefined || result.heading !== initial.heading || removed))
      throw new DpekError(`PR !${pr.pullRequestId} changed during source verification. Review the current test section before retrying. Nothing written.`);
    const verified = head ? ` (verified HEAD ${head.slice(0, 12)})` : "";
    // This write owns the test section alone. An existing summary can still show the previous outcome.
    const note = /<!-- (?:dpek|aihub):tldr\b/i.test(before) && (await import("./prTldr.js")).hasTldr(before)
      ? `PR summary unchanged. To refresh test status, use dpek pr tldr --pr ${pr.pullRequestId}.` : undefined;
    const suffix = note ? "\n" + note : "";
    if (result.description === before) return finish(o.json ? JSON.stringify({ id: pr.pullRequestId, url, changed: [], notes: ["evidence already present", ...(note ? [note] : [])], verifiedHead: head }) : `PR !${pr.pullRequestId}: evidence already present in '${result.heading}'${verified}${suffix}`);
    const team = loadTeam(root);
    checkActionSections({ description: result.description, only: [result.heading], configured: team.pullRequest?.actionSections, emptyText: emptyFor(team), verb: "updated" });
    await writeDescription(client, pr.pullRequestId, { description: result.description, confirm: verifiedPr?.confirm }, prLanguage(team));
    const changed = [`section ${result.heading}`];
    return finish(o.json ? JSON.stringify({ id: pr.pullRequestId, url, changed, verifiedHead: head, ...(note ? { notes: [note] } : {}) }) : `PR !${pr.pullRequestId} updated: ${url} (${changed.join(", ")})${verified}${suffix}`);
  }
  // the whole text: what an earlier write moved to the overflow comment is put back before anything changes
  const noRest: string[] = [];
  const original = pr.description ?? "";
  if (o.keepRest && hasOverflowPointer(original)) throw new DpekError("--keep-rest cannot change a description split over a PR comment: nothing written");
  const before = o.keepRest ? original : await withLiveReads(() => fullDescription(client, pr.pullRequestId, original, noRest));
  let description = before;
  let scopedEdit: ((current: string) => string) | undefined;
  const changed: string[] = [];
  // the headings the team template of the target has, plus those the PR already has: nothing else is added (no own headings)
  const tplOfTarget = resolvePrTemplate(shortBranch(pr.targetRefName), refTemplateSource(root), loadTeam(root));
  const templateHeadings = tplOfTarget ? parseSections(tplOfTarget.content).sections.map((s) => s.heading) : [];
  const knownHeadings = [...parseSections(description).sections.map((s) => s.heading), ...templateHeadings];
  // the team's own heading for a section of the same kind ("Functionele tests" -> the template's "Testen"), else the heading itself
  const teamHeading = (h: string) => knownHeadings.find((k) => headingsMatch(k, h)) ?? (resultKindOf(h) ? knownHeadings.find((k) => resultKindOf(k) === resultKindOf(h)) : undefined);
  const known = (h: string) => teamHeading(h) !== undefined;
  // each text read once, from the option or its file; a text a shell changed (PowerShell backticks) is put back or refused first
  const given = (t: string | undefined) => (t === undefined ? undefined : shellSafeText(t, "updated", o.asIs));
  const appendText = given(o.appendText ?? (o.appendFile ? readUtf8(o.appendFile) : undefined));
  const replaceText = given(o.replaceText ?? (o.replaceFile ? readUtf8(o.replaceFile) : undefined));
  const tl = await import("./prTldr.js");
  // what the block on top said before this call: a body that takes the place of the text above the sections (or of the
  // whole description) takes the block with it, and the author's own sentence must stay
  const oldBlock = tl.readTldr(before).block;
  // a body file copied from the PR holds dpek's own TL;DR block: never taken for text above the sections
  const bodyText = given(o.bodyFile ? tl.withoutTldr(readUtf8(o.bodyFile)) : undefined);
  let leftOut = 0;
  if (!o.asIs) for (const t of [bodyText, appendText, replaceText]) if (t) checkNoise(t, "updated");
  if (bodyText !== undefined) {
    let patch = bodyText;
    const parsed = parseSections(bodyText);
    // a body without a ## section would take the place of the whole description: only right when the PR has no sections itself
    const sections = parseSections(description).sections;
    if (!o.asIs && !parsed.sections.length && bodyText.trim() && sections.length) {
      const { isCodeWritten } = await import("./prKeep.js");
      const own = sections.filter((s) => !isCodeWritten(s.heading, s.body)).map((s) => s.heading);
      if (own.length)
        throw new DpekError(
          `the body file has no "## <heading>" section, so it would replace the whole description of PR !${pr.pullRequestId} (its sections: ${own.join(", ")}): nothing written. One section: dpek pr update --section "${own[0]}" --replace-file <file> (or --append-file); several: start each part of the file with "## <heading>"; the whole description on purpose: --as-is`,
        );
      // only sections dpek writes (a template without ## sections): the body is the text above them, they stay
      const { countLineOf } = await import("./e2e/prSection.js");
      description = `${[countLineOf(parseSections(description).preamble).line, bodyText.trim()].filter(Boolean).join("\n\n")}\n\n${renderSections(sections)}`;
      changed.push("text above the sections");
      patch = "";
    }
    if (parsed.sections.length) {
      let secs = parsed.sections;
      if (!o.asIs) {
        // a same-kind section ("Functionele tests") takes the team heading only when the body has no section of that heading itself
        const own = new Set(parsed.sections.filter((s) => knownHeadings.some((k) => headingsMatch(k, s.heading))).map((s) => normHeading(knownHeadings.find((k) => headingsMatch(k, s.heading))!)));
        const kept = parsed.sections.filter((s) => {
          if (knownHeadings.some((k) => headingsMatch(k, s.heading))) return true;
          const t = teamHeading(s.heading);
          return !!t && !own.has(normHeading(t));
        });
        for (const s of parsed.sections.filter((x) => !kept.includes(x))) ctx.err(`warning: section "${s.heading}" is not in the team template; left out`);
        leftOut = parsed.sections.length - kept.length;
        secs = kept.map((s) => ({ ...s, heading: teamHeading(s.heading) ?? s.heading }));
      }
      // the text above the first heading goes where pr create puts it: on top of the first section of the body an author
      // writes, in the PR's order (never Tests, a section dpek writes or the block that stays last); else said, never lost
      const loose = looseText(parsed.preamble);
      if (loose) {
        const { criteriaHeading } = await import("./e2e/prSection.js");
        const at = (h: string) => ((i) => (i < 0 ? knownHeadings.length : i))(knownHeadings.findIndex((k) => headingsMatch(k, h)));
        const block = (h: string) => !!tplOfTarget?.blockHeadings?.some((b) => headingsMatch(b, h));
        const first = secs.filter((s) => !codeKindOf(s.heading) && !criteriaHeading(s.heading) && resultKindOf(s.heading) !== "tests" && !block(s.heading)).sort((a, b) => at(a.heading) - at(b.heading))[0];
        if (first) secs = secs.map((s) => (s === first ? { ...s, body: [loose, s.body.trim()].filter(Boolean).join("\n\n") } : s));
        else ctx.err('warning: the text above the first "## " heading of the body file belongs to no section and was not written; put it under a heading');
      }
      patch = renderSections(secs);
    }
    if (patch.trim()) {
      description = mergeSections(description, patch);
      changed.push("body");
    }
  }
  if (!o.noNotes && !o.keepRest && (o.bodyFile || o.section)) {
    // private branch notes join the context section as plain prose, once
    const fresh = unwovenNotes(description, withoutNoise(readNotes(root, shortBranch(pr.sourceRefName))).notes);
    if (fresh.length) {
      // where pr create puts them: never in a section dpek writes, nor in the block that stays last
      const { isCodeWritten } = await import("./prKeep.js");
      const own = parseSections(description).sections.filter((s) => !isCodeWritten(s.heading, s.body) && !s.body.includes(LAST_MARK));
      const heading = notesHeading(own.map((s) => s.heading)) ?? "Context";
      description = editSection(description, heading, { append: notesText(fresh) });
      changed.push("context");
    }
  }
  let updatedSection: string | undefined;
  const exactTestHeading = !!o.section && !o.asIs && !!testAlias(o.section);
  if (o.section) {
    const heading = exactTestHeading
      ? testUpdateHeading(o.section, parseSections(description).sections.map((s) => s.heading), templateHeadings)
      : o.section;
    if (!o.asIs && (!heading || (!exactTestHeading && !known(o.section))))
      throw new DpekError(`section "${o.section}" is not in the team template or in this PR; use one of its headings (or --as-is)`);
    if (appendText === undefined && replaceText === undefined) throw new DpekError("--section needs --append-text, --append-file, --replace-text or --replace-file");
    updatedSection = heading!;
    // --replace-text "": the section is emptied, so it gets the team's empty-section text (take it out: --remove-section)
    const input = replaceText ?? appendText!;
    const content = o.asIs ? input : sectionInput(input, o.section, updatedSection);
    const change = replaceText !== undefined ? { replace: content.trim() ? content : emptyFor(loadTeam(root)) } : { append: content };
    if (o.keepRest) {
      scopedEdit = current => {
        const next = editSectionInPlace(current, heading!, change);
        if (stripSignature(next) !== next) throw new DpekError("--keep-rest cannot remove an author signature: nothing written");
        return next;
      };
      description = scopedEdit(description);
    } else {
      description = editSection(description, updatedSection, { ...change, exactHeading: exactTestHeading });
    }
    changed.push(`section ${updatedSection}`);
  } else if (appendText !== undefined || replaceText !== undefined) {
    throw new DpekError("--append-*/--replace-* need --section <heading>");
  }
  // sections taken out (--remove-section) and the criteria block with its line on top (--no-criteria, or the team's/user's
  // setting): `said` holds lines for the answer that change nothing, `remember` what is stored on the PR
  const said: string[] = [];
  const remember: Record<string, string> = {};
  // a section that was shortened while no comment holds its rest, and that this call does not write anew: said with the way out
  const rewritten = (h: string) => (!!updatedSection && replaceText !== undefined && (exactTestHeading ? updatedSection === h : headingsMatch(updatedSection, h))) || (bodyText !== undefined && (!h || parseSections(bodyText).sections.some((s) => headingsMatch(s.heading, h))));
  for (const h of noRest) if (!rewritten(h)) said.push(lostRestLine(h));
  const ps = await import("./e2e/prSection.js");
  let noCriteria = !!o.noCriteria;
  for (const h of o.removeSection ?? []) {
    // the criteria section comes back with the next pr create unless that is remembered: the same as --no-criteria
    if (ps.criteriaHeading(h)) {
      noCriteria = true;
      continue;
    }
    const r = removeSection(description, h);
    if (r.removed.length) (description = r.description), changed.push(`removed section ${r.removed.join(", ")}`);
    else said.push(`section "${h}" is not in PR !${pr.pullRequestId}: nothing removed (its sections: ${parseSections(description).sections.map((s) => s.heading).join(", ") || "none"})`);
  }
  if (noCriteria) {
    const w = ps.withoutCriteria(description, true);
    description = w.description;
    remember[CRITERIA_PROPERTY] = "off";
    if (w.removed) changed.push("criteria block removed (it stays out of this PR; back: dpek pr update --criteria)");
    else said.push("no criteria block in this PR's description; it stays out from now on (back: dpek pr update --criteria)");
  } else if (o.criteria) {
    remember[CRITERIA_PROPERTY] = "on";
    said.push("the criteria block is allowed in this PR again: dpek pr create writes it");
  } else if (!o.keepRest && changed.length && !ps.criteriaInDescription(loadTeam(root), (await import("./configHome.js")).readUserSettings(ctx.env))) {
    const w = ps.withoutCriteria(description);
    if (w.removed) (description = w.description), changed.push("criteria block removed (pullRequest.criteriaInDescription: false)");
  }

  if (!o.asIs && changed.length) {
    const team = loadTeam(root);
    const touched = [...(updatedSection ? [updatedSection] : []), ...(bodyText !== undefined ? parseSections(bodyText).sections.map((s) => s.heading) : [])];
    checkActionSections({ description, only: touched, configured: team.pullRequest?.actionSections, emptyText: emptyFor(team), verb: "updated" });
  }
  const patch: Record<string, unknown> = {};
  if (!o.keepRest && changed.length) {
    // the block of the target's branch template stays last, also in a PR made before this rule (it gets its marker now)
    description = tplOfTarget?.blockHeadings?.length ? markLast(description, tplOfTarget.blockHeadings) : keepMarkedLast(description);
  }
  // what this call changes in the text itself: the title follows that, not a TL;DR that was made fresh
  const edited = changed.length > 0;
  // A scoped edit cannot change other PR fields. Compare the validated output byte for byte with the live detail.
  const unchangedSection = !!o.keepRest && description === before;
  // the TL;DR on top follows every write of the description (prTldr.ts); a PR that has the block also when only its title,
  // draft state or target changes
  const wantsTldr = edited || ((!!o.title || o.draft !== undefined || !!o.target) && tl.hasTldr(description));
  // Overlap the policy read with the title reads for a known description edit.
  // A metadata change only needs that read if refreshing the TL;DR changes the description.
  const policiesP = edited && !unchangedSection ? tl.policiesQuietly(client, pr) : undefined;
  // over the Azure DevOps cap: shortened, the rest goes to one PR comment (written before the description)
  const lang = prLanguage(loadTeam(root));
  let fit: { description: string; overflow?: string } = changed.length ? splitOverflow(description, lang) : { description };
  // a criteria table without rows (cut, or left by an older version) is no table: that section goes
  if (changed.length && !unchangedSection) patch.description = o.keepRest ? fit.description : ps.withoutBrokenCriteria(fit.description);
  if (o.title) (patch.title = o.title), changed.push("title");
  // the title follows what the PR does now: dpek's own title is written again (team pattern, story, summary, release
  // level); a title written by hand keeps its words (only the level is added, and dpek says what it would give)
  let ownTitle: string | undefined;
  let stored: Record<string, string> | undefined;
  if (!o.keepRest && !o.asIs && edited && !o.title) try {
    const source = shortBranch(pr.sourceRefName);
    const storyId = workItemFromBranch(source);
    // three reads side by side: the PR's commits from Azure DevOps (one HTTP call, oldest first: no extra git process per
    // update, pr-update-speed), the story's title and the title dpek stored on the PR
    // Load the title formatter alongside those reads. A cold import must not delay them until after the policy response.
    const [commitList, storyTitle, snapshot, { titleForPr }] = await Promise.all([
      client.list<{ comment?: string }>(`${client.repoPath()}/pullRequests/${pr.pullRequestId}/commits`).catch(() => []),
      storyId ? getWorkItemTitle(client, storyId).catch(() => undefined) : undefined,
      readPrProps(client, pr.pullRequestId),
      import("./prFillRun.js"),
    ]);
    stored = snapshot.stored;
    const commits = commitList.map((c) => String(c.comment ?? "").split("\n")[0]).filter(Boolean).reverse();
    const local = { commits, files: [] as string[] };
    const team = loadTeam(root);
    const t = await titleForPr(client, root, { pr, tpl: tplOfTarget, target: shortBranch(pr.targetRefName), oldDescription: before, props: snapshot.values, facts: { branch: source, ...local, storyId, storyTitle, prTitle: pr.title, description: String(patch.description ?? description), nl: lang === "nl", emptyText: emptyFor(team) } });
    if (t.changed) patch.title = t.title;
    if (t.note) changed.push(t.note);
    if (t.owned) ownTitle = t.title;
    // "title written by hand, kept": said once per PR, remembered on the PR
    if (t.handNote) remember[TITLE_NOTE_PROPERTY] = "said";
  } catch (e) {
    // the title is a convenience: a clone without a checkout or commits never stops the update
    if (e instanceof Error && /is not allowed for/.test(e.message)) throw e;
  }
  if (o.draft !== undefined) (patch.isDraft = o.draft), changed.push(o.draft ? "draft" : "ready");
  if (o.target) (patch.targetRefName = branchRef(o.target)), changed.push(`target ${shortBranch(branchRef(o.target))}`);
  // the block itself, last: with the title and the draft state as this call leaves them
  if (wantsTldr && !o.keepRest) {
    const facts = await tl.descriptionFacts(ctx.env, client, loadTeam(root), { ...pr, description, title: String(patch.title ?? pr.title), ...(o.draft !== undefined ? { isDraft: o.draft } : {}) }, { template: tplOfTarget?.content, old: oldBlock });
    const topped = tl.withFreshTldr(description, facts);
    if (topped.trim() !== description.trim()) {
      description = topped;
      changed.push(facts.on ? "TL;DR" : "TL;DR block removed (pullRequest.tldr: false)");
      fit = splitOverflow(description, lang);
      patch.description = ps.withoutBrokenCriteria(fit.description);
    }
  }
  const { rememberProps } = await import("./prTitleCurrent.js");
  // nothing to write to the PR itself, but something to say or to remember (a section that was not there, --no-criteria): no error
  if (!changed.length && (said.length || Object.keys(remember).length)) {
    await rememberProps(client, pr.pullRequestId, remember);
    return o.json ? JSON.stringify({ id: pr.pullRequestId, url: client.prUrl(pr.pullRequestId), changed: [], notes: said }) : `PR !${pr.pullRequestId}: ${said.join("; ")}`;
  }
  if (!changed.length && leftOut) throw new DpekError("nothing updated: every section of the body is not in the team template (see the warnings)");
  if (!changed.length) throw new DpekError("nothing to update: pass --body-file, --section, --remove-section, --no-criteria, --title, --draft or --target");

  // the overflow comment first, then the PR: a comment that fails leaves the description as it was
  const { description: shortened, ...fields } = patch as { description?: string };
  const policiesBeforeWrite = shortened !== undefined ? await (policiesP ?? tl.policiesQuietly(client, pr)) : undefined;
  let overflow: string | undefined;
  if (!unchangedSection) {
    if (shortened === undefined) {
      const confirms = (current?: PullRequest) => current?.pullRequestId === pr.pullRequestId &&
        matchesPrRepository(client, current) && samePrRepositoryIds(pr, current, true) &&
        Object.entries(fields).every(([key, value]) => current[key as keyof PullRequest] === value);
      let receipt: PullRequest | undefined;
      try {
        receipt = await client.patch<PullRequest>(`${client.repoPath()}/pullrequests/${pr.pullRequestId}`, patch);
      } catch (e) {
        if (!(e instanceof AdoWriteUncertain)) throw e;
      }
      if (!trace.dryRun && !confirms(receipt)) {
        const current = await withLiveReads(() => getRequestedPr(client, pr.pullRequestId, true)).catch(() => undefined);
        if (!confirms(current))
          throw new DpekError(`PR !${pr.pullRequestId}: the requested fields could not be verified. Inspect the PR before retrying.`);
      }
    } else {
      overflow = await writeDescription(client, pr.pullRequestId, { description: shortened, overflow: fit.overflow, comment: ctx }, lang, fields, {
        ...(hasOverflowPointer(original) ? { previousWhole: before } : {}),
        prepare: current => {
          const conflict = (part: string) => new DpekError(`PR !${pr.pullRequestId}: ${part} changed while preparing this update. Inspect the current PR before retrying. Nothing written.`);
          if (!matchesPrRepository(client, current) || current.status !== pr.status ||
              current.sourceRefName !== pr.sourceRefName || current.targetRefName !== pr.targetRefName ||
              current.lastMergeSourceCommit?.commitId !== pr.lastMergeSourceCommit?.commitId ||
              !samePrRepositoryIds(pr, current))
            throw conflict("its identity, state or revision");
          if (!scopedEdit && (current.title !== pr.title || current.isDraft !== pr.isDraft))
            throw conflict("its title or draft state");
          const latest = current.description ?? "";
          if (latest === original) return undefined;
          if (!scopedEdit || hasOverflowPointer(latest)) throw conflict("the description");
          try {
            if (sameSectionInPlace(original, latest, updatedSection!)) return String(patch.description = scopedEdit(latest));
          } catch { /* a changed or malformed section cannot be rebased */ }
          throw conflict("the requested section");
        },
      });
    }
  } else {
    changed.length = 0;
    said.push(`section ${updatedSection} already up to date`);
  }
  // after the write, side by side: what dpek remembers on the PR, the checks and the review threads
  const rememberP = rememberProps(client, pr.pullRequestId, { ...(ownTitle ? { [TITLE_PROPERTY]: ownTitle } : {}), ...remember }, stored);
  const url = client.prUrl(pr.pullRequestId);
  // a check that failed on the old description (a PR-validation pipeline reads it) does not run again by itself
  // (the policies as they stood before the write: the write does not change them, and they were read above)
  const rerunP = (async (): Promise<string[]> => {
    if (patch.description === undefined) return [];
    // not read: the checks are a convenience
    return (policiesBeforeWrite ?? []).filter((p) => p.status === "rejected" || p.status === "broken").map((p) => p.name);
  })();
  // new review threads become to-do points (one read of the threads)
  const reviewP = (async () => (await import("./reviewTodos.js")).reviewTodosFor(ctx, client, pr.pullRequestId))();
  await rememberP;
  if (overflow) changed.push(`description over 4000 characters, the rest is in a PR comment: ${overflow}`);
  const [rerun, review] = await Promise.all([rerunP, reviewP]);
  // facts, no stop: noise that was already in the PR (an older text) and a test section that is still empty are said, once
  const final = String(patch.description ?? description);
  const noise = o.asIs ? [] : noisySections(final);
  let pending: ReturnType<typeof pendingFunctionalTest>;
  let devOnly: string | undefined;
  if (!o.asIs) {
    // the changed files of the branch, when it is checked out here (else nothing is said about them)
    const team = loadTeam(root);
    let files: string[] = [];
    try {
      if (currentBranch(root) === shortBranch(pr.sourceRefName)) files = changedSince(root, mergeBase(root, shortBranch(pr.targetRefName)));
    } catch {
      /* no checkout of the branch (an empty clone, a detached HEAD): nothing to say about its files */
    }
    if (testsNotRun(final)) {
      const storyId = workItemFromBranch(shortBranch(pr.sourceRefName));
      const criteria = storyId ? (await ps.prCriteria(ctx, client, storyId, team.language as string | undefined, team).catch(() => undefined))?.status.total : undefined;
      pending = pendingFunctionalTest(root, team, { files, branch: shortBranch(pr.sourceRefName), storyId, nl: lang === "nl", criteria });
    }
    devOnly = devOnlyUserActions(final, files, emptyFor(team));
  }
  if (o.json) return JSON.stringify({ id: pr.pullRequestId, url, changed, ...(said.length ? { notes: said } : {}), ...(review ? { review } : {}), ...(rerun.length ? { failedBeforeUpdate: rerun } : {}), ...(noise.length ? { noise } : {}), ...(pending ? { testsPending: pending } : {}), ...(devOnly ? { userActions: devOnly } : {}) });
  const again = rerun.length ? `\n${rerun.join(", ")} failed on the old description: run it again with 'dpek pr requeue --pr ${pr.pullRequestId}'` : "";
  const noiseLine = noise.length ? `\n${noiseText(noise, pr.pullRequestId)}` : "";
  const pendingLine = pending ? `\n${pendingHint(pending)}` : "";
  const devLine = devOnly ? `\n${devOnly}` : "";
  const result = unchangedSection ? `unchanged: ${url}` : `updated: ${url} (${changed.join(", ")})`;
  return `PR !${pr.pullRequestId} ${result}${said.map((s) => `\n${s}`).join("")}${again}${noiseLine}${pendingLine}${devLine}${review ? `\n${review}` : ""}`;
}

/** Branch notes without the lines a reviewer does not need (counts, lint, files, refs): those stay private, the rest is woven in. */
export function withoutNoise(notes: Note[]): { notes: Note[]; dropped: string[] } {
  const dropped: string[] = [];
  const kept = notes
    .map((n) => {
      const lines = n.text.split("\n").filter((l) => {
        const bad = l.trim() !== "" && isNoisyLine(l.trim());
        if (bad) dropped.push(l.trim());
        return !bad;
      });
      return { ...n, text: lines.join("\n").trim() };
    })
    .filter((n) => n.text);
  return { notes: kept, dropped };
}

/** The project id of the PR's repository, from the PR itself (Azure DevOps returns it): no read of the repository. */
export const projectIdOf = (pr: PullRequest): string | undefined => (pr as { repository?: { project?: { id?: string } } }).repository?.project?.id || undefined;

/** The files this branch changed since the merge base (one git process; none without a base). */
export function changedSince(root: string, base: string): string[] {
  if (!base) return [];
  return git(root, ["diff", "--name-only", base, "HEAD"], { allowFail: true }).split("\n").map((s) => s.trim()).filter(Boolean);
}

/** Per section of a description the lines a reviewer does not need (the CLI's own code sections are not checked). */
export function noisySections(description: string): { section: string; lines: string[] }[] {
  return parseSections(description)
    .sections.map((s) => ({ section: s.heading, lines: noisyLines(`## ${s.heading}\n${s.body}\n`) }))
    .filter((s) => s.lines.length);
}

/** One message: which section holds what, and the command that rewrites it; the agent fixes it before it gives the PR link. */
export function noiseText(noise: { section: string; lines: string[] }[], pr: number): string {
  const n = noise.reduce((a, s) => a + s.lines.length, 0);
  const cut = (l: string) => `"${l.length > 70 ? l.slice(0, 67) + "..." : l}"`;
  const per = noise.map((s) => `${s.section}: ${s.lines.slice(0, 2).map(cut).join("; ")}`).join(" | ");
  return `technical detail still in the PR (${n} line(s); not for the reviewer): ${per}. Rewrite in plain language what changes for the user, before you give the link: dpek pr update --pr ${pr} --section "${noise[0].section}" --replace-file s.md`;
}

/** The test section holds nothing but the honest not-run line (or nothing): a functional test is still to be done. */
export function testsNotRun(description: string): boolean {
  const t = parseSections(description).sections.find((s) => resultKindOf(s.heading) === "tests" && !/acceptatiecriteria|acceptance criteria/i.test(s.heading));
  if (!t) return false;
  const body = t.body.replace(/<!--[\s\S]*?-->/g, "").trim();
  return !body || (/^(not run yet|nog niet uitgevoerd)\b/i.test(body) && !body.includes("|"));
}

export { git };
