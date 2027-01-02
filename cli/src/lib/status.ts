import { branchRef, type AdoClient, type PullRequest } from "./ado.js";
import { refreshDecision } from "./adoCache.js";
import { NOT_SIGNED_IN_PREFIX } from "./auth.js";
import { reviewersOf, type Reviewer } from "./prList.js";
import { matchesPrRepository } from "./prRef.js";
import { getThreads } from "./comments.js";
import { isOpenThread, reviewLine, reviewScope, syncReviewTodos } from "./reviewTodos.js";
import { repoClientAt, type Ctx } from "./context.js";
import { rememberCommonDir } from "./dpekDir.js";
import { workItemFromBranch } from "./git.js";
import { repoState, type RepoState } from "./gitx.js";
import { operationNextStep, type GitOperation } from "./gitOperation.js";
import { readNotes } from "./notes.js";
import { ago, lastStep, pushWayOut } from "./resume.js";
import { latestPerDefinition, selectBuilds, summaryBuilds, summaryWarning, type Build } from "./pipeline.js";
import { findSet } from "./setInfo.js";
import { isProtected, loadTeam } from "./team.js";
import { getWorkItem, isNeverStoryBranch } from "./workitems.js";

export type Checks = "none" | "running" | "green" | "red" | "partial";

export interface Status {
  repo: string;
  branch: string;
  /** false: no credential, so story, PR, pipeline and threads were not read (one warning says how to sign in). */
  signedIn: boolean;
  /** false: Azure DevOps could not be reached (offline, VPN, a stuck proxy): story, PR and pipeline are unknown, not "none". Left out when it answered. */
  reachable?: false;
  story: { id: number; title: string; state: string } | null;
  pr: { id: number; title: string; status: string; draft: boolean; url: string; reviewers: Reviewer[] } | null;
  /** Multiple active PRs share this branch. No single PR, pipeline or review state was selected. */
  activePrIds?: number[];
  pipeline: { name: string; state: string }[];
  checks: Checks;
  openThreads: number;
  /** the open review threads that just became (or again are) to-do points, in one line (dpek status only) */
  review?: string;
  dirty: boolean;
  /** changed and untracked entries in the working tree (git status) */
  changed: number;
  unpushed: number;
  notes: number;
  /** The last dpek step on this branch from the local journal (what status --resume shows), and the latest private note. */
  last?: { command: string; status: "ok" | "failed"; result: string; at: string; ago: string };
  note?: string;
  done: string[];
  next: string;
  warnings: string[];
  /** watch --mine is set to start at logon but does not run now: that, and how to start it. */
  watch?: string;
  /** The worktree set this checkout belongs to (dpek worktree create): commit, pr create, pipeline follow and status take --all-repos there. */
  set?: { story: number; branch: string; group?: string; total: number; repos: string[]; /** a repository whose own branch is not the set's branch */ branches?: Record<string, string>; /** each repository's folder: the agent uses these paths as they are */ paths: Record<string, string> };
}

const stateOf = (b: Build) => (b.status === "completed" ? (b.result ?? "completed") : (b.status ?? "unknown"));

export function checksOf(builds: Build[]): Checks {
  if (!builds.length) return "none";
  if (builds.some((b) => b.status !== "completed")) return "running";
  if (builds.some(b => b.result !== "succeeded" && b.result !== "partiallySucceeded")) return "red";
  return builds.some(b => b.result === "partiallySucceeded") ? "partial" : "green";
}

/** The next step of the story-run flow for a state; the order is the flow's order. */
export interface StepInput {
  branch: string;
  story: Status["story"];
  pr: { id: number; draft: boolean } | null;
  prListUnavailable?: boolean;
  checks: Checks;
  openThreads: number;
  dirty: boolean;
  unpushed: number;
  /** never a story branch (workitems.ts isNeverStoryBranch): main, develop, a release branch, a protected one */
  protectedBranch: boolean;
  /** dpek commit refuses this branch (team.ts isProtected); default: protectedBranch */
  commitRefused?: boolean;
  prCompleted: boolean;
  /** a merge, cherry-pick or revert that is under way: it ends before anything else */
  operation?: GitOperation;
  /** the last push was refused because origin's branch and this checkout went apart: the way out it named (resume.ts pushWayOut) */
  pushWayOut?: string;
}

export function nextStep(s: StepInput): { done: string[]; next: string } {
  const done: string[] = [];
  if (s.story) done.push(`story ${s.story.id} started on branch ${s.branch}`);
  if (s.prCompleted) {
    done.push("pull request completed");
    return { done, next: "story-finish: clean up the branch and close the story (dpek story finish --id N)" };
  }
  if (s.operation) return { done, next: operationNextStep(s.operation, s.commitRefused ?? s.protectedBranch) };
  if (s.protectedBranch || !s.story) {
    return {
      done,
      next: s.protectedBranch
        ? `on '${s.branch}', no feature branch: start a story (dpek story start --id N) or switch to the story branch`
        : "no story id in the branch name: link it (dpek story link --id N) or start the story (dpek story start --id N)",
    };
  }
  if (s.dirty) return { done, next: 'commit the open changes: dpek commit --type <type> --subject "..." (add --push to publish), then continue (implement)' };
  // what the journal knows, not what origin has now (no fetch here): said as the advice of that refusal
  if (s.unpushed > 0 && s.pushWayOut) return { done, next: `the last push was refused (origin's branch and this checkout had gone apart): ${s.pushWayOut}` };
  if (s.prListUnavailable && !s.pr) return { done, next: "PR list could not be read. Check access and run dpek status again." };
  if (s.unpushed > 0 && !s.pr) return { done, next: "push the branch and create the PR (dpek pr create)" };
  if (!s.pr) {
    return { done, next: "implement the story, then create the PR (dpek pr create)" };
  }
  done.push(`PR !${s.pr.id} open${s.pr.draft ? " (draft)" : ""}`);
  if (s.unpushed > 0) return { done, next: "push the new commits: dpek commit --push (with nothing new to commit it only pushes), then watch the pipeline (dpek pipeline follow)" };
  if (s.checks === "running") return { done, next: "wait for the pipeline: dpek pipeline follow" };
  if (s.checks === "partial") return { done, next: "inspect the partially successful build: dpek pipeline status" };
  if (s.checks === "red") return { done, next: "fix the failing pipeline: dpek pipeline follow shows the failed step (skill pipeline)" };
  if (s.checks === "green") done.push("pipeline green");
  if (s.openThreads > 0) return { done, next: `${s.openThreads} open review thread(s) (dpek comments get). ${reviewScope}` };
  if (s.checks === "none") return { done, next: "no pipeline run found yet: check dpek pipeline status, or ask for review" };
  return { done, next: "green and no open threads: report to the user; completing the PR is story-finish and their call" };
}

/** Read all branch PRs once. Report multiple active PRs or select the sole active PR, falling back to the last completed one. */
async function branchPrs(client: AdoClient, branch: string): Promise<{ active?: PullRequest; completed?: PullRequest; activePrIds?: number[] }> {
  const prs = await client.list<PullRequest>(`${client.repoPath()}/pullrequests`, {
    "searchCriteria.sourceRefName": branchRef(branch),
    "searchCriteria.status": "all",
  });
  const active = prs.filter((p) => p.status === "active");
  const activePrIds = [...new Set(active.map((p) => p.pullRequestId))];
  if (activePrIds.length > 1) return { activePrIds: activePrIds.sort((a, b) => a - b) };
  return { active: active[0], completed: prs.find((p) => p.status === "completed") };
}

/** `reviewTodos`: the open review threads go on the chat's to-do list when the user asked for one, and Sonar findings are named (dpek status; the threads are read anyway). */
export async function getStatus(ctx: Ctx, o: {
  reviewTodos?: boolean;
  onLocal?: (git: RepoState) => void;
  onDelivery?: (snapshot: import("./delivery.js").DeliverySnapshot) => void;
  onActive?: (pr: PullRequest) => void;
  omitStoryDetails?: boolean;
} = {}): Promise<Status> {
  // root, branch, changes and unpushed commits in two git calls (status --porcelain=v2 --branch)
  const git = repoState(ctx.cwd);
  o.onLocal?.(git);
  const { root, branch } = git;
  rememberCommonDir(root, git.commonDir);
  const { client } = repoClientAt(ctx, root);
  const team = loadTeam(root);
  const warnings: string[] = [];

  // without a credential every remote read would fail the same way: say so once and only read the local state
  let signedIn = await client.signIn().then(
    () => true,
    (e: Error) => (warnings.push(`sign-in: ${e.message}`), false),
  );
  // a credential that Azure DevOps refuses (expired PAT) also stops the remaining reads after the first answer
  // Azure DevOps cannot be reached: said once, and the reads that follow are not tried (each would wait for its time limit)
  let reachable = true;
  const remote = async <T>(what: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (!signedIn || !reachable) return undefined;
    try {
      return await fn();
    } catch (e) {
      const message = (e as Error).message;
      if (/^(?:cannot reach \S|\S+ did not answer within )/.test(message)) {
        if (reachable) warnings.push(`${what}: ${message}`);
        reachable = false;
        return undefined;
      }
      // reads that ran side by side and were refused the same way: only the first says so
      if (!message.includes(NOT_SIGNED_IN_PREFIX)) warnings.push(`${what}: ${message}`);
      else if (signedIn) {
        signedIn = false;
        warnings.push(`${what}: ${message}`);
      }
      return undefined;
    }
  };

  const branchStory = workItemFromBranch(branch);
  const storyId = o.omitStoryDetails ? undefined : branchStory;
  // The PR list, details, builds and threads must describe the same decision.
  // Confirm a potentially successful cached snapshot before syncing any to-dos.
  const [wi, { active, activePrIds, done, sel, threads, read }] = await Promise.all([
    storyId ? remote("story", () => getWorkItem(client, storyId)) : undefined,
    refreshDecision(async () => {
      const prs = await remote("pull request", () => branchPrs(client, branch));
      const active = prs?.active;
      const activePrIds = prs?.activePrIds;
      // Reuse a PR just opened by this repository only. Recovered PRs may be forks.
      const created = ctx.allRepos?.createdPr;
      const knownPr = active && created && created.url === client.prUrl(active.pullRequestId)
        && created.sourceRef === active.sourceRefName && created.sourceRef === branchRef(branch) ? active : undefined;
      const [sel, threads] = await Promise.all([
        active ? remote("pipeline", () => selectBuilds(client, root, { pr: String(active.pullRequestId) }, knownPr)) : branchStory && !activePrIds ? remote("pipeline", () => selectBuilds(client, root, { branch })) : undefined,
        active ? remote("threads", () => getThreads(client, active.pullRequestId, undefined, true)) : undefined,
      ]);
      return { read: prs !== undefined, active, activePrIds, done: !active ? prs?.completed : undefined, sel, threads };
    }, ({ sel }) => !!sel?.builds.some(b => b.status === "completed" && b.result === "succeeded")),
  ]);
  // Lists can omit the refs. In that case the detail must still match this checkout.
  const changedPr = active && sel?.pr && (active.pullRequestId !== sel.pr.pullRequestId ||
    sel.pr.sourceRefName !== branchRef(branch) || (active.sourceRefName != null && active.sourceRefName !== sel.pr.sourceRefName) ||
    (active.targetRefName != null && sel.pr.targetRefName !== active.targetRefName) || sel.pr.status !== "active" ||
    !matchesPrRepository(client, active) || !matchesPrRepository(client, sel.pr));
  if (active && !changedPr) o.onActive?.(active);
  if (activePrIds) warnings.push("pipeline and review threads: multiple active PRs share this branch");
  // the work item could not be read (not signed in, no access): the title the set file keeps, else "(unknown)"
  const setTitle = storyId && !wi?.title ? findSet(ctx.cwd)?.storyTitle : undefined;
  // The next step depends on the branch ID even when the caller omits story details.
  const story = branchStory ? { id: branchStory, title: wi?.title ?? (setTitle || "(unknown)"), state: wi?.state ?? "?" } : null;

  const pr = active ?? done;
  const verified = sel && (changedPr ? { builds: [], uncertain: true } : await summaryBuilds(client, sel));
  o.onDelivery?.({
    client, read, listed: pr, detail: active ? sel?.pr : undefined, checksRead: !!sel && !changedPr, threadsRead: !!threads && !changedPr,
    sourceHead: sel?.source === branch ? verified?.sourceHead : undefined,
  });
  const latest = latestPerDefinition(verified?.builds ?? []);
  const result = checksOf(latest);
  const warning = verified && summaryWarning(verified);
  const checks = warning && result === "green" ? (verified?.policy?.state === "pending" ? "running" : "none") : result;
  if (warning) warnings.push(`pipeline: ${warning}`);

  const openThreads = threads?.filter(isOpenThread).length ?? 0;
  let review: string | undefined;
  if (o.reviewTodos && active && threads && !changedPr) {
    try {
      const sync = syncReviewTodos(ctx, active.pullRequestId, threads);
      // without a to-do list the status's own next step names the reviewers' threads: only the Sonar lines are extra
      review = (sync.off ? reviewLine(sync).split("\n").filter((l) => l.startsWith("sonar:")).join("\n") : reviewLine(sync)) || undefined;
    } catch {
      /* the to-do list is a convenience; the status is the answer */
    }
  }
  const { dirty, changed, unpushed } = git;
  const branchNotes = readNotes(root, branch);
  const notes = branchNotes.length;
  const note = branchNotes[branchNotes.length - 1]?.text.replace(/\s+/g, " ").slice(0, 200);
  const step0 = lastStep(root, branch, branchStory);
  const last = step0 ? { command: step0.command, status: step0.status, result: step0.result, at: step0.at, ago: ago(step0.at, (ctx.now ?? Date.now)(), false) } : undefined;
  const prCompleted = !!done;
  let watch: string | undefined;
  try {
    watch = (await import("./watchMine.js")).logonWatchIdle(ctx.env, root, client.remote, (ctx.now ?? Date.now)());
    // Teams paused after failures: said here too (one small file read)
    const teams = (await import("./teams.js")).readTeams(ctx.env);
    if (teams.webhook && teams.paused) watch = [watch, `Teams messages paused (${teams.paused.reason}): dpek watch teams --test`].filter(Boolean).join("; ");
  } catch {
    /* a line about the background watch never stands in the way of the status */
  }

  const step = nextStep({
    branch,
    story,
    pr: active ? { id: active.pullRequestId, draft: !!active.isDraft } : null,
    prListUnavailable: !read,
    checks,
    openThreads,
    dirty,
    unpushed,
    protectedBranch: isNeverStoryBranch(team, branch),
    // how a merge ends follows the rule dpek commit applies; asked only while one is under way
    ...(git.operation ? { commitRefused: isProtected(team, branch, root) } : {}),
    prCompleted,
    operation: git.operation,
    pushWayOut: pushWayOut(step0),
  });
  if (activePrIds)
    step.next = `multiple active PRs (${activePrIds.map((id) => `!${id}`).join(", ")}); pick one and run dpek pr checks --pr <id>`;
  if (warning && checks === "none" && !dirty && !unpushed && active && !openThreads && !git.operation)
    step.next = `check the current build with dpek pipeline status --pr ${active.pullRequestId} before requesting review`;
  if (active && !threads && checks === "green" && !dirty && !unpushed && !git.operation)
    step.next = `check the unread review threads with dpek comments get --pr ${active.pullRequestId}`;

  return {
    repo: client.remote.repo,
    branch,
    signedIn,
    ...(reachable ? {} : { reachable: false as const }),
    story,
    pr: pr ? { id: pr.pullRequestId, title: pr.title, status: pr.status, draft: !!pr.isDraft, url: client.prUrl(pr.pullRequestId), reviewers: reviewersOf(pr as { reviewers?: { displayName?: string; vote?: number; isRequired?: boolean }[] }) } : null,
    ...(activePrIds ? { activePrIds } : {}),
    pipeline: latest.map((b) => ({ name: b.definition?.name ?? "pipeline", state: stateOf(b) })),
    checks,
    openThreads,
    ...(review ? { review } : {}),
    dirty,
    changed,
    unpushed,
    notes,
    ...(last ? { last } : {}),
    ...(note ? { note } : {}),
    done: step.done,
    // the organisation named its tenant: the next step is the sign-in for that tenant, not a plain az login
    // not reached: "PR: none, create the PR" would be a guess the agent then acts on
    next: !reachable ? "Azure DevOps could not be reached: check the network or VPN, then run dpek status again (the local state above is right)" : signedIn ? step.next : `sign in to Azure DevOps (${/az login --tenant [0-9a-f-]{36} --allow-no-subscriptions/.exec(warnings.join("\n"))?.[0] ?? "az login"}, or set DPEK_ADO_PAT), then run dpek status again`,
    warnings,
    ...(watch ? { watch } : {}),
    set: ((x) => (x ? { story: x.story, branch: x.branch, group: x.group, total: x.total, repos: x.repos.map((r) => r.name), paths: Object.fromEntries(x.repos.map((r) => [r.name, r.path])), ...(((b) => (Object.keys(b).length ? { branches: b } : {}))(Object.fromEntries(x.repos.filter((r) => r.branch !== x.branch).map((r) => [r.name, r.branch])))) } : undefined))(findSet(root)),
  };
}

/** The repositories of a set with their folders: a path the agent typed itself went outside the set and stopped a run (kern6). */
export function setFoldersLine(paths: Record<string, string>): string {
  return `Repository folders (use these paths as they are, never type or change one): ${Object.entries(paths).map(([n, p]) => `${n} = ${p}`).join("; ")}`;
}

/** No result means no PR only when the branch query succeeded. */
export function prListRead(s: Status): boolean {
  return s.signedIn && s.reachable !== false && !s.warnings.some(w => w.startsWith("pull request:"));
}

export function formatStatus(s: Status): string {
  const L: string[] = [];
  L.push(`${s.repo} @ ${s.branch}`);
  if (s.set) L.push(`Set: ${s.set.story ? `story-${s.set.story}` : (s.set.group ?? s.set.branch)} with ${s.set.repos.map((n) => (s.set!.branches?.[n] ? `${n} (${s.set!.branches[n]})` : n)).join(", ")}: use --all-repos with commit, pr create, pr update, pipeline follow and status to do every repository at once${s.set.total > s.set.repos.length ? `; ${s.set.total - s.set.repos.length} repository(ies) in the set file have no worktree: dpek worktree repair` : ""}`);
  if (s.set) L.push(setFoldersLine(s.set.paths));
  L.push(s.story ? `Story: ${s.story.id} ${s.story.title} [${s.story.state}]` : "Story: none linked");
  L.push(s.pr ? `PR: !${s.pr.id} ${s.pr.title} [${s.pr.status}${s.pr.draft ? ", draft" : ""}] ${s.pr.url}` : s.activePrIds ? `PR: multiple active PRs (${s.activePrIds.map((id) => `!${id}`).join(", ")})` : s.reachable === false ? "PR: unknown (Azure DevOps was not reached)" : prListRead(s) ? "PR: none" : "PR: unknown");
  if (s.pipeline.length) L.push(`Pipeline: ${s.pipeline.map((p) => `${p.name} ${p.state}`).join("; ")}`);
  if (s.pr) L.push(`Open threads: ${s.openThreads}`);
  if (s.review) L.push(s.review);
  L.push(`Working tree: ${s.dirty ? "uncommitted changes" : "clean"}${s.unpushed ? `, ${s.unpushed} unpushed commit(s)` : ""}${s.notes ? `, ${s.notes} private note(s)` : ""}`);
  if (s.last) L.push(`Last time: ${s.last.command} -> ${s.last.status === "ok" ? "" : "FAILED: "}${s.last.result} (${s.last.ago})`);
  if (s.note) L.push(`Note: ${s.note}`);
  if (s.done.length) L.push(`Done: ${s.done.join("; ")}`);
  L.push(`Next step: ${s.next}`);
  if (s.watch) L.push(`Watch: ${s.watch}`);
  for (const w of s.warnings) L.push(`(could not read ${w})`);
  return L.join("\n");
}
