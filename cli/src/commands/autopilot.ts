import { num, parse } from "../lib/args.js";
import { getWorkItemFull, prLinksOf, type AdoClient } from "../lib/ado.js";
import { changeImpact, type ChangeImpact, type RepoImpact } from "../lib/changeImpact.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { noRepoStories } from "../lib/storyNoRepo.js";
import { prevention } from "../lib/prevent.js";
import { langOf, readCriteria, statusOf, type CriteriaStatus } from "../lib/e2e/workitem.js";
import { stateFile } from "../lib/e2e/state.js";
import { snapshot, validity, type Snapshot } from "../lib/e2e/freshness.js";
import { progress } from "../lib/e2e/run.js";
import { renderPrompt } from "../lib/e2e/prompts.js";
import { evaluations } from "../lib/policy.js";
import { runCommit, type Build } from "../lib/pipeline.js";

/**
 * dpek story plan|run|resume|proof --id N: the plan of a story (impact, order, local advice), the run the agent works
 * through, and the proof that it is ready for review. The CLI checks and keeps the progress; the agent does the work.
 */
export const STORY_AUTOPILOT_SUBS = ["plan", "run", "resume", "proof"];
export const STORY_AUTOPILOT_USAGE = STORY_AUTOPILOT_SUBS.map((action) => `dpek story ${action} --id N [--json]`);

type Lang = "nl" | "en";

const TEXT = {
  en: {
    usage: "--id is required: ",
    commitFirst: "Commit changes and check all story worktrees before recording proof.",
    noCriteria: "Define acceptance criteria.",
    criterion: (n: number, why: string) => `Criterion ${n}: ${why}`,
    noChange: "No changed repository verified.",
    snapshotDiffers: (repo: string) => `${repo}: snapshot differs from plan.`,
    needPr: (repo: string, head: string) => `${repo}: need a linked PR with a successful build at ${head}`,
    verifyPr: (pr: number) => `Verify linked PR !${pr} and its source commit.`,
    behindPr: (pr: number, repo: string) => `Linked PR !${pr} is not at the current commit of ${repo}: push, then wait for its build.`,
    outsidePr: (pr: number, repo: string) => `Linked PR !${pr} is in ${repo || "a repository"} outside this analysis: not checked.`,
    mergedPr: (pr: number) => `Linked PR !${pr} was completed at an earlier commit: not checked.`,
    otherBranchPr: (pr: number, branch: string) => `Linked PR !${pr} is of another branch (${branch}): not checked.`,
    unreadablePr: (pr: number) => `Could not verify linked PR !${pr} (it may be in another project, or it cannot be read): it does not count as proof.`,
    storyChanged: "Story changed while reading. Refresh the plan.",
    treeChanged: "Worktrees changed while checking.",
    impactNote: "Impact, for your judgement: ",
    noRun: (id: number) => `No story run to resume. Start with dpek story run --id ${id}`,
    waiting: (id: number, what: string) => `Story ${id}: the run waits for ${what}. Resolve that first (dpek story answer --id ${id}), then go on with dpek story resume --id ${id}.`,
    running: (id: number, step: number, label: string) =>
      `Story ${id} already has a run at step ${step}${label ? ` (${label})` : ""}. Go on with dpek story resume --id ${id}; to start over, end it first with dpek story progress --id ${id} --stop.`,
    waitingFor: { plan: "approval of its plan", input: "an answer to its question", approval: "an approval" },
    incomplete: "Story proof incomplete",
    steps: { impact: "Check impact and preventive suggestions", build: "Implement and test ", verify: "Verify criterion ", builds: "Check linked PR builds" },
    state: { ready: "review-ready", plan: "plan", pending: "pending" },
    risk: "Risk: ",
    advice: "Local advice only: ",
    builds: "builds",
    note: "Note: ",
  },
  nl: {
    usage: "--id is verplicht: ",
    commitFirst: "Commit de wijzigingen en controleer alle worktrees van de story voordat je bewijs vastlegt.",
    noCriteria: "Leg acceptatiecriteria vast.",
    criterion: (n: number, why: string) => `Criterium ${n}: ${why}`,
    noChange: "Geen gewijzigde repository gecontroleerd.",
    snapshotDiffers: (repo: string) => `${repo}: de stand wijkt af van het plan.`,
    needPr: (repo: string, head: string) => `${repo}: een gekoppelde PR met een geslaagde build op ${head} is nodig`,
    verifyPr: (pr: number) => `Controleer gekoppelde PR !${pr} en de broncommit ervan.`,
    behindPr: (pr: number, repo: string) => `Gekoppelde PR !${pr} staat niet op de huidige commit van ${repo}: push, en wacht dan op de build.`,
    outsidePr: (pr: number, repo: string) => `Gekoppelde PR !${pr} staat in ${repo || "een repository"} buiten deze analyse: niet gecontroleerd.`,
    mergedPr: (pr: number) => `Gekoppelde PR !${pr} is afgerond op een eerdere commit: niet gecontroleerd.`,
    otherBranchPr: (pr: number, branch: string) => `Gekoppelde PR !${pr} is van een andere branch (${branch}): niet gecontroleerd.`,
    unreadablePr: (pr: number) => `Gekoppelde PR !${pr} kon niet worden gecontroleerd (mogelijk een ander project, of niet leesbaar): telt niet als bewijs.`,
    storyChanged: "De story is gewijzigd tijdens het lezen. Vernieuw het plan.",
    treeChanged: "De worktrees zijn gewijzigd tijdens de controle.",
    impactNote: "Impact, ter beoordeling: ",
    noRun: (id: number) => `Geen run van de story om te hervatten. Begin met dpek story run --id ${id}`,
    waiting: (id: number, what: string) => `Story ${id}: de run wacht op ${what}. Handel dat eerst af (dpek story answer --id ${id}) en ga dan verder met dpek story resume --id ${id}.`,
    running: (id: number, step: number, label: string) =>
      `Story ${id} heeft al een run, bij stap ${step}${label ? ` (${label})` : ""}. Ga verder met dpek story resume --id ${id}; opnieuw beginnen kan nadat je hem stopt met dpek story progress --id ${id} --stop.`,
    waitingFor: { plan: "goedkeuring van het plan", input: "een antwoord op de vraag", approval: "een goedkeuring" },
    incomplete: "Bewijs van de story is onvolledig",
    steps: { impact: "Controleer impact en preventieve voorstellen", build: "Bouw en test ", verify: "Controleer criterium ", builds: "Controleer de builds van gekoppelde PR's" },
    state: { ready: "klaar voor review", plan: "plan", pending: "open" },
    risk: "Risico: ",
    advice: "Alleen lokaal advies: ",
    builds: "builds",
    note: "Let op: ",
  },
} as const;
type Words = (typeof TEXT)[Lang];

interface LinkedPr {
  status: string;
  repository?: { name: string; id: string; project?: { id: string } };
  lastMergeSourceCommit?: { commitId: string };
  sourceRefName?: string;
}

export interface PrCheck {
  pr: number;
  status: string;
  repo: string;
  /** The source branch, without refs/heads/. */
  branch: string;
  head: string;
  builds: number[];
  verified: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The build policies of the pull request that count; undefined when one of them has no current, approved run. */
async function approvedBuildPolicies(client: AdoClient, pr: number, projectId?: string) {
  const policies = (await evaluations(client, pr, projectId)).filter((p) => p.kind === "build" && p.status !== "notApplicable");
  // an expired policy counted a run of an older target: it has to run again before it says anything
  if (policies.some((p) => p.expired || p.status !== "approved" || !p.buildId)) return undefined;
  return policies;
}

/** Without build policies: the latest run per pipeline among the last 100 runs of the pull request. */
async function latestPrBuilds(client: AdoClient, pr: number, repoId: string): Promise<Build[]> {
  const runs = await client.get<{ value: Build[] }>("build/builds", {
    branchName: "refs/pull/" + pr + "/merge",
    repositoryId: repoId,
    repositoryType: "TfsGit",
    queryOrder: "queueTimeDescending",
    $top: 100,
  });
  const seen = new Set<number>();
  return runs.value.filter((build) => {
    if (!build.definition) return true;
    if (seen.has(build.definition.id)) return false;
    seen.add(build.definition.id);
    return true;
  });
}

/**
 * A linked pull request with its builds. A run for an earlier source commit can never satisfy it: every build must be
 * of the pull request's repository, succeeded, and of its current source commit. Undefined for an abandoned one.
 * `projectId`: the project the story's link names, when that may be another one than the client's.
 */
export async function inspectPr(c: AdoClient, pr: number, projectId?: string): Promise<PrCheck | undefined> {
  const client = projectId ? c.forProject(projectId) : c;
  const item = await client.get<LinkedPr>("git/pullrequests/" + pr);
  if (item.status === "abandoned") return undefined;
  const repo = item.repository;
  const head = item.lastMergeSourceCommit?.commitId ?? "";
  const check: PrCheck = {
    pr,
    status: item.status,
    repo: repo?.name ?? "",
    branch: (item.sourceRefName ?? "").replace(/^refs\/heads\//, ""),
    head,
    builds: [],
    verified: false,
  };
  if (!repo?.id || !head || !["active", "completed"].includes(item.status)) return check;
  const policies = await approvedBuildPolicies(client, pr, repo.project?.id);
  if (!policies) return check;
  const builds = policies.length
    ? await Promise.all(policies.map((p) => client.get<Build>("build/builds/" + p.buildId)))
    : await latestPrBuilds(client, pr, repo.id);
  for (const build of builds) {
    check.builds.push(build.id);
    const green = build.repository?.id === repo.id && build.status === "completed" && build.result === "succeeded";
    if (!green || (await runCommit(client, build)) !== head) return check;
  }
  check.verified = check.builds.length > 0;
  return check;
}

/**
 * What a linked pull request means for the proof. A story collects pull requests over time (an earlier merged one, a
 * cherry-pick to a release branch, one of a repository in another clone): only one about the code that is analysed here
 * can block; the others are named.
 */
function judgePr(check: PrCheck, repos: RepoImpact[], T: Words): { blocker?: string; note?: string } {
  const repo = repos.find((r) => same(r.name, check.repo));
  if (!repo) return { note: T.outsidePr(check.pr, check.repo) };
  if (check.head === repo.head) return check.verified ? {} : { blocker: T.verifyPr(check.pr) };
  if (check.status === "completed") return { note: T.mergedPr(check.pr) };
  if (check.branch && repo.branch && check.branch !== repo.branch) return { note: T.otherBranchPr(check.pr, check.branch) };
  return { blocker: T.behindPr(check.pr, repo.name) };
}

/**
 * What still stands between the story and a review (`missing`), and what the reader should know but does not block
 * (`notes`): advice of the impact analysis and linked pull requests that are not about this code.
 */
export function assess(impact: ChangeImpact, st: CriteriaStatus, tree: Snapshot | undefined, checks: PrCheck[], lang: Lang = "en") {
  const T: Words = TEXT[lang];
  const missing = [...impact.blocking];
  const notes = impact.unknown.filter((u) => !impact.blocking.includes(u)).map((u) => T.impactNote + u);
  if (!tree) missing.push(T.commitFirst);
  if (!st.total) missing.push(T.noCriteria);
  for (const c of st.criteria) {
    if (c.result !== "pass" || c.validity !== "current") missing.push(T.criterion(c.n, c.reason ?? c.validity ?? c.result));
  }
  const changed = impact.repos.filter((r) => r.files.length || r.deleted.length);
  if (!changed.length) missing.push(T.noChange);
  for (const repo of changed) {
    if ((tree?.[repo.name] ?? tree?.["."]) !== repo.head) missing.push(T.snapshotDiffers(repo.name));
    const proven = checks.some((p) => same(p.repo, repo.name) && p.head === repo.head && p.verified);
    if (!proven) missing.push(T.needPr(repo.name, repo.head));
  }
  for (const check of checks) {
    const { blocker, note } = judgePr(check, impact.repos, T);
    if (blocker) missing.push(blocker);
    if (note) notes.push(note);
  }
  return { missing, notes };
}

/** The pull requests linked to the story, each read through its own project. One that cannot be read is named, not counted. */
async function linkedPrs(c: AdoClient, id: number, rev: number | undefined, T: Words) {
  const checks: PrCheck[] = [];
  const missing: string[] = [];
  const notes: string[] = [];
  const item = await getWorkItemFull(c, id);
  if (item.rev !== rev) missing.push(T.storyChanged);
  for (const link of prLinksOf(item.relations)) {
    try {
      const check = await inspectPr(c, link.id, link.projectId);
      if (check) checks.push(check);
    } catch {
      // the repository it belongs to still needs a verified pull request (assess), so this never proves anything by itself
      notes.push(T.unreadablePr(link.id));
    }
  }
  return { checks, missing, notes };
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [action, ...args] = argv;
  const { values } = parse(args, { id: { type: "string" }, json: { type: "boolean" } });
  const id = num(values.id, "--id");
  if (!id) throw new DpekError(TEXT.en.usage + STORY_AUTOPILOT_USAGE.join(" | "));
  const s = await noRepoStories(ctx, {}, id);
  const lang = langOf(s);
  const T: Words = TEXT[lang];
  const story = await readCriteria(s, id);
  const tree = snapshot(ctx, id);
  const impact = changeImpact(ctx, { story: id });
  const status = statusOf(stateFile(ctx, id, "criteria"), id, story.criteria, tree);

  // the plan is made before there is anything to prove: it reads no pull request
  const linked = action === "plan" ? { checks: [], missing: [], notes: [] } : await linkedPrs(s.c, id, story.rev, T);
  const verdict = assess(impact, status, tree, linked.checks, lang);
  const missing = [...linked.missing, ...verdict.missing];
  const notes = [...verdict.notes, ...linked.notes];
  if (tree && validity(tree, snapshot(ctx, id)) !== "current") missing.push(T.treeChanged);
  const ready = action !== "plan" && !missing.length;

  const advice = action === "proof" ? undefined : prevention(ctx, {
    story: id,
    title: story.title,
    lang,
    // each path with its repository: the same file name in two repositories is two files
    repos: impact.repos.map((r) => ({ name: r.name, root: r.root, paths: r.files })),
  });
  const steps = [
    T.steps.impact,
    ...impact.order.map((repo) => T.steps.build + repo),
    ...story.criteria.map((c) => T.steps.verify + c.n),
    T.steps.builds,
  ];

  let instructions: string | undefined;
  let state = progress(ctx, { id });
  if (action === "run" || action === "resume") {
    const resume = action === "resume";
    if (resume && state.action !== "story-run") throw new DpekError(T.noRun(id));
    if (ready) {
      if (state.running) state = progress(ctx, { id, done: true });
    } else {
      // writing progress means "the run goes on": it would wipe a pending plan, question or approval
      if (state.action === "story-run" && state.waiting) throw new DpekError(T.waiting(id, T.waitingFor[state.waitingFor ?? "approval"]));
      if (!resume && state.action === "story-run" && state.running) throw new DpekError(T.running(id, state.step, state.label));
      instructions = (await renderPrompt(ctx, s, "story-run", id)).text;
      const step = resume ? Math.max(1, Math.min(state.step, steps.length)) : 1;
      state = progress(ctx, {
        id,
        action: "story-run",
        steps,
        total: steps.length,
        step,
        label: steps[step - 1],
        options: resume ? state.options : undefined,
      });
    }
  }

  const report = {
    id, action, revision: story.rev, title: story.title, ready, missing, notes, steps, impact, advice, tree,
    criteria: status.criteria, checks: linked.checks, progress: { step: state.step, label: state.label }, instructions,
  };
  if (values.json) ctx.out(JSON.stringify(report));
  else ctx.out(textReport(report, T));
  if (action === "proof" && !ready) throw new DpekError(T.incomplete);
}

function textReport(
  r: { id: number; action: string; title: string; ready: boolean; missing: string[]; notes: string[]; steps: string[]; impact: ChangeImpact;
    advice?: ReturnType<typeof prevention>; criteria: CriteriaStatus["criteria"]; checks: PrCheck[]; instructions?: string },
  T: Words,
): string {
  const state = r.ready ? T.state.ready : r.action === "plan" ? T.state.plan : T.state.pending;
  return [
    `#${r.id} ${r.title} - ${state}`,
    T.risk + r.impact.risk,
    ...r.steps.map((step, i) => `${i + 1}. ${step}`),
    ...r.impact.tests,
    ...(r.advice?.warnings ?? []),
    ...(r.advice?.suggestions.map((x) => T.advice + x.prevention + " / " + x.regression) ?? []),
    ...r.criteria.map((c) => `${c.n}. ${c.text} [${c.result}] ${c.evidence ?? ""}`),
    ...r.checks.map((c) => `!${c.pr} ${c.repo} ${c.head} ${T.builds} ${c.builds.join(", ")}`),
    ...r.missing.map((m) => "- " + m),
    ...r.notes.map((n) => T.note + n),
    r.instructions ?? "",
  ].join("\n");
}
