import { branchRef, findActivePr, getWorkItemTitle, type AdoClient, type PullRequest } from "./ado.js";
import type { Ctx } from "./context.js";
import { prLanguage } from "./language.js";
import { changesText, commitList, ensureStoryLink } from "./pr.js";
import { checkActionSections, VagueActionsError } from "./prActions.js";
import { describePr } from "./prDescription.js";
import { templateSpecs } from "./prFill.js";
import { fillOnCreate, titleOnWrite } from "./prFillRun.js";
import { checkNoise, NoisyTextError } from "./prNoise.js";
import { notRunLine } from "./prPendingTest.js";
import { refTemplateSource, resolvePrTemplate } from "./prTemplate.js";
import { prTitle } from "./prTitle.js";
import { overflowNotVerified, postOverflow, requireYesComment } from "./prWrite.js";
import type { TeamConfig } from "./team.js";
import { codeKindOf, emptyFor, headingsMatch, LOOSE_TEXT, splitOverflow, type CodeValues } from "./templates.js";

const AS_IS = "Only when the user says so: --as-is";

/** The way out of a refused text for a command without --as-is: the author changes the text. */
const changeText = (message: string, flags: string): string => {
  const end = message.trimEnd();
  const kept = end.endsWith(AS_IS) ? end.slice(0, -AS_IS.length).trimEnd() : message;
  return `${kept} Change the text in ${flags}`;
};

/**
 * The author's text checked before anything is picked or pushed, as pr create checks it before it writes: a text the PR
 * engine refuses after the push would fail the same way on every rerun. The error keeps its exit code.
 */
export function checkPrText(team: TeamConfig, summaryText: string | undefined, body: string | undefined, flags = "--summary-text or --body-file"): void {
  const text = [summaryText?.trim(), body?.trim()].filter(Boolean).join("\n\n");
  if (!text) return;
  try {
    checkNoise(text, "created");
    if (body?.trim()) checkActionSections({ description: body, configured: team.pullRequest?.actionSections, emptyText: emptyFor(team), verb: "created" });
  } catch (e) {
    if (e instanceof NoisyTextError || e instanceof VagueActionsError) e.message = `${changeText(e.message, flags)} and run the same command again; nothing was picked or pushed`;
    throw e;
  }
}

/** Why the pull request of a pushed branch was not made, with what makes it: a refused text is changed first, a failed call is only run again. */
export function notMade(e: unknown, rerun: string, flags = "--summary-text or --body-file"): string {
  const msg = (e as Error).message.split("\n")[0];
  if (e instanceof NoisyTextError || e instanceof VagueActionsError) return `${changeText(msg, flags)}, then ${rerun}`;
  return `${msg}; ${rerun} to make it`;
}

export interface BranchPrInput {
  ctx: Ctx;
  client: AdoClient;
  /** the clone whose templates and validation files count (the target's repository) */
  root: string;
  team: TeamConfig;
  /** pushed, not checked out */
  branch: string;
  target: string;
  commits: { sha: string; subject: string }[];
  /** the files the branch changes against the target (the template fields are derived from them) */
  files: string[];
  stories: number[];
  /** the title when the team has no title pattern, or one this pull request cannot fill */
  title: string;
  summaryText?: string;
  /** the author's text (a body file), and what the command adds to it */
  body?: string;
  extra?: string;
  linked?: string;
}

export interface BranchPr {
  id: number;
  url: string;
  /** the branch had this pull request already (a rerun) */
  reused?: boolean;
  /** what the answer says beside the link: fields filled, a story link added or missing, a comment that failed */
  notes?: string[];
}

/**
 * The pull request of a pushed branch that is not checked out (cherry-pick, port, release run). The branch's open pull
 * request to the target is reused (a rerun after a call that failed); else one is made the way pr create makes it: the
 * description by describePr (team template, author's text, commits, honest fallbacks), the required block fields filled,
 * the title by the team pattern with its release level, what does not fit in a PR comment, the story link made sure.
 * Nothing after the POST throws: the pull request exists, so a failure there is a note.
 */
export async function branchPr(i: BranchPrInput): Promise<BranchPr> {
  const { client, team } = i;
  const url = (id: number) => client.prUrl(id);
  const links = async (pr: PullRequest) => (await Promise.all(i.stories.map((s) => ensureStoryLink(client, pr, s, i.ctx.sleep)))).filter((n): n is string => !!n);
  const open = await findActivePr(client, i.branch, i.target);
  if (open) {
    const notes = await links(open);
    return { id: open.pullRequestId, url: url(open.pullRequestId), reused: true, ...(notes.length ? { notes } : {}) };
  }

  const story = i.stories.length === 1 ? i.stories[0] : undefined;
  const storyTitle = story ? await getWorkItemTitle(client, story) : undefined;
  const nl = prLanguage(team) === "nl";
  const tpl = resolvePrTemplate(i.target, refTemplateSource(i.root), team);
  const short = i.commits.map((c) => ({ sha: c.sha.slice(0, 7), subject: c.subject }));
  const code: CodeValues = { story: i.stories.length ? i.stories.map((s) => `AB#${s}`).join(", ") : undefined, commits: short.length ? commitList(short) : undefined, linked: i.linked };
  const given = [i.body?.trim(), i.extra?.trim()].filter(Boolean).join("\n\n");
  const d = await describePr(i.ctx, client, team, {
    tpl,
    given,
    summaryText: i.summaryText,
    // the author's own words are checked for noise; the line the command adds (files outside a path map) is not theirs
    noiseText: [i.summaryText?.trim(), i.body?.trim()].filter(Boolean).join("\n\n"),
    code,
    fallback: { changes: changesText(short), tests: notRunLine(nl) },
    storyId: story,
    plainExtra: [code.commits && `## Commits\n\n${code.commits}`, i.linked && `## Related PRs\n\n${i.linked}`].filter(Boolean).join("\n\n"),
  });
  const notes = d.dropped.map((h) => (h === LOOSE_TEXT ? "the text without a heading was left out: the team template has no section for it" : `section "${h}" is not in the team template; left out`));
  let description = d.description;
  const summary = i.summaryText?.trim() ? (await import("./prFill.js")).summarySentence(`## s\n${i.summaryText}`, []) : undefined;
  // the team pattern when this pull request has what it names; else the command's own title
  const pattern = team.pullRequest?.title?.trim();
  const fits = !!pattern && !(/\{story(Id|Title)\}/.test(pattern) && !(story && storyTitle)) && !(/\{summary\}/.test(pattern) && !summary);
  let title = fits ? prTitle({ pattern, storyId: story, storyTitle, branch: i.branch, firstCommit: i.commits[0]?.subject, summary }) : i.title;
  // the branch name is dpek's, its prefix forced by the team's prefixes: the type the commits give weighs more (fix: -> bugfix)
  const kind = i.commits.map((c) => /^(\w+)(\([^)]*\))?!?:/.exec(c.subject)?.[1]?.toLowerCase()).find(Boolean);
  const facts = { branch: i.branch, commits: i.commits.map((c) => c.subject), files: i.files, storyId: story, storyTitle, prTitle: title, description, nl, emptyText: d.emptyText, ...(kind ? { kind } : {}) };
  const required = d.filled.filter((f) => f.by === "empty" && !codeKindOf(f.heading) && !/\b(optional|optioneel)\b/i.test(f.heading)).map((f) => f.heading);
  let stillEmpty = required;
  if (required.length && tpl) {
    const f = fillOnCreate(description, tpl, i.root, i.target, facts, required);
    description = f.description;
    stillEmpty = f.stillEmpty;
    if (f.note) notes.push(f.note);
  }
  if (team.pullRequest?.titleReleaseLevel?.enabled !== false) {
    const t = titleOnWrite(i.root, i.target, tpl, title, { ...facts, description });
    title = t.title;
    if (t.note) notes.push(t.note);
  }
  const lang = prLanguage(team);
  // Only the stored block is used here. The author verdict is the only consumer of target build policies.
  const tl = await import("./prTldr.js");
  description = tl.withFreshTldr(description, await tl.newPrFacts(i.ctx.env, client, team, {
    title, target: i.target, branch: i.branch, files: i.files, template: tpl?.content, build: null,
  }));
  const fit = splitOverflow(description, lang);
  if (fit.overflow) requireYesComment(i.ctx);
  description = (await import("./e2e/prSection.js")).withoutBrokenCriteria(fit.description);
  const created = await client.post<PullRequest>(`${client.repoPath()}/pullrequests`, {
    sourceRefName: branchRef(i.branch),
    targetRefName: branchRef(i.target),
    title: title.slice(0, 400),
    description,
    ...(i.stories.length ? { workItemRefs: i.stories.map((s) => ({ id: String(s) })) } : {}),
  });
  const id = created.pullRequestId;
  const { rememberTitle } = await import("./prTitleCurrent.js");
  const [linkNotes, , rest] = await Promise.all([
    links(created),
    // dpek's own title, so pr update and pr fill keep it in line later; a convenience that never fails the command
    rememberTitle(client, id, title).catch(() => undefined),
    fit.overflow
      ? postOverflow(client, id, fit.overflow, lang, i.ctx).then(
          (u) => `description over 4000 characters, the rest is in a PR comment: ${u}`,
          overflowNotVerified,
        )
      : undefined,
  ]);
  notes.push(...linkNotes, ...(rest ? [rest] : []));
  // pr fill only fills a section with fields; a prose section is written with pr update
  const fields = tpl ? templateSpecs(tpl.content, tpl.blockHeadings ?? []) : [];
  const how = (h: string) => (fields.some((s) => headingsMatch(h, s.heading)) ? `dpek pr fill --pr ${id} --section "${h}"` : `dpek pr update --pr ${id} --section "${h}" --replace-file <file>`);
  if (stillEmpty.length) notes.push(`required and empty: ${stillEmpty.map((h) => `${h} (fill with: ${how(h)})`).join(", ")}`);
  return { id, url: url(id), ...(notes.length ? { notes } : {}) };
}
