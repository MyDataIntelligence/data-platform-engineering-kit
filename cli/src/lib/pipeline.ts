import { presentation } from "./personalOutput.js";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { GENERIC_ERROR } from "./errorSignature.js";
import { clampLines, errorExcerptRows, WINDOW_BYTES } from "./fabric-digest.js";
import { redactLogEvidence } from "./fabric-redact.js";
import { parse } from "yaml";
import { branchRef, findActivePr, getPr, matchesAddress, shortBranch, validAzureId, type AdoClient, type PullRequest } from "./ado.js";
import { withLiveReads } from "./adoCache.js";
import { repoClient, type Ctx } from "./context.js";
import { DpekError, WaitAgain } from "./errors.js";
import { currentBranch, git } from "./git.js";
import { prClient, monitoringPrLink, prIdIn } from "./prRef.js";
import { readUtf8, refuseNeverTouchPipelineAt } from "./team.js";
import { trace } from "./trace.js";
import { ADO_PARALLEL, pool } from "./pool.js";
import type { RunPlace } from "./pipelineView.js";
import { repoInfo, type RepoInfo } from "./workitems.js";

export interface Build {
  id: number;
  buildNumber?: string;
  status?: string; // notStarted | inProgress | completed | cancelling | postponed
  result?: string; // succeeded | failed | partiallySucceeded | canceled
  sourceBranch?: string;
  reason?: string;
  queueTime?: string;
  finishTime?: string;
  definition?: { id: number; name: string };
  sourceVersion?: string;
  templateParameters?: Record<string, unknown>;
  /** a pull request run of a GitHub repository: `pr.sourceSha`; Azure Repos sends only `pr.number` and the like (runCommit) */
  triggerInfo?: Record<string, string>;
  repository?: { id?: string; name?: string };
}

interface TimelineRecord {
  id: string;
  parentId?: string | null;
  type: string;
  name: string;
  identifier?: string;
  result?: string | null;
  state?: string;
  order?: number;
  attempt?: number;
  log?: { id: number } | null;
}

export interface SelectOpts {
  pr?: string;
  branch?: string;
  run?: number;
  runPlace?: RunPlace;
  definition?: string;
  top?: number;
}

const stateOf = (b: Build) => (b.status === "completed" ? (b.result ?? "completed") : (b.status ?? "unknown"));
const defName = (b: Build) => b.definition?.name ?? "pipeline";
const stamp = (t?: string) => (t ? t.slice(0, 16).replace("T", " ") : "-");

/** A pipeline by id, name or YAML path: the same resolver as `pipeline def` (a name used twice is never picked silently). */
async function definitionId(client: AdoClient, name: string): Promise<number> {
  const ref = name.trim();
  if (/^\d+$/.test(ref)) return Number(ref);
  if (!/\.ya?ml$/i.test(ref)) {
    const defs = await client.list<{ id: number; name: string }>("build/definitions", { name: ref });
    const hit = defs.filter((d) => d.name.toLowerCase() === ref.toLowerCase());
    if (hit.length === 1) return hit[0].id;
    if (!hit.length && defs.length === 1) return defs[0].id;
  }
  // a YAML path, a name used twice (its ids) or none: the resolver of pipeline def says which
  return (await (await import("./pipelineAdmin.js")).resolveDefinition(client, ref)).id;
}

/** Narrow the server page when the repository id is already known. Still check the returned rows. */
export function repoBuildFilter(repositoryId?: string) {
  return typeof repositoryId === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(repositoryId)
    ? { repositoryId, repositoryType: "TfsGit" }
    : {};
}

async function buildsFor(client: AdoClient, branchName: string | undefined, def: number | undefined, top: number, repositoryId?: string): Promise<Build[]> {
  const r = await client.get<{ value?: Build[] }>("build/builds", {
    ...(branchName ? { branchName } : {}),
    ...(def ? { definitions: def } : {}),
    ...repoBuildFilter(repositoryId),
    queryOrder: "queueTimeDescending",
    $top: top,
  });
  return r.value ?? [];
}

/** The runs of a selection, with the branch they are of (`source`) and the pull request's own head, for `headCommit`. */
export type PipelinePr = PullRequest & {
  lastMergeCommit?: { commitId: string };
  lastMergeTargetCommit?: { commitId: string };
  repository?: { id?: string; name?: string; project?: { id?: string } };
  forkSource?: unknown;
};

export interface Selection {
  builds: Build[];
  label: string;
  source?: string;
  prHead?: string;
  prId?: number;
  pr?: PipelinePr;
  /** The exact branch filter of this list, including a PR merge ref or its source-branch fallback. */
  queriedBranch?: string;
}

/** Builds for the selection (newest first). Without flags: the current branch, through its active PR when there is one. */
export async function selectBuilds(client: AdoClient, root: string, o: SelectOpts, knownPr?: PipelinePr | Promise<PipelinePr>): Promise<Selection> {
  const top = o.top ?? 20;
  if (o.run) return { builds: [await client.get<Build>(`build/builds/${o.run}`)], label: `run ${o.run}` };
  const def = o.definition ? await definitionId(client, o.definition) : undefined;
  let branch = o.branch;
  let prId: number | undefined;
  if (o.pr) prId = prIdIn(client, o.pr);
  else if (!branch) {
    branch = currentBranch(root);
    const active = await findActivePr(client, branch);
    if (active) prId = active.pullRequestId;
  }
  if (prId) return selectPrBuilds(client, prId, def, top, knownPr);
  const queriedBranch = branchRef(branch!);
  return { builds: await buildsFor(client, queriedBranch, def, top), label: `branch ${branch}`, source: shortBranch(branch!), queriedBranch };
}

async function selectPrBuilds(client: AdoClient, prId: number, def: number | undefined, top: number, knownPr?: PipelinePr | Promise<PipelinePr>): Promise<Selection> {
  let queriedBranch = `refs/pull/${prId}/merge`;
  // A caller which already read the complete PR (watch) can share that snapshot.
  const [pr, mergeBuilds] = await Promise.all([
    knownPr ? Promise.resolve(knownPr).then((pr) => pr.pullRequestId === prId ? pr : getPr(client, prId) as Promise<PipelinePr>) : getPr(client, prId) as Promise<PipelinePr>,
    buildsFor(client, queriedBranch, def, top),
  ]);
  // Only definite mismatches count as an empty page. Never substitute a source run for a
  // merge run whose owner is still unknown. No extra reads on an ordinary merge page.
  const owner = identity(pr.repository?.id);
  const allForeign = owner && mergeBuilds.every(b => {
    const id = identity(b.repository?.id);
    return id && id !== owner;
  });
  let builds = allForeign ? [] : mergeBuilds;
  if (!builds.length && !hasFork(pr) && typeof pr.sourceRefName === "string") {
    queriedBranch = branchRef(shortBranch(pr.sourceRefName));
    builds = await buildsFor(client, queriedBranch, def, top, pr.repository?.id);
  }
  // a pull request from a fork: its branch is not in this repository
  return { builds, label: `PR !${prId}`, source: hasFork(pr) || typeof pr.sourceRefName !== "string" ? undefined : shortBranch(pr.sourceRefName), prHead: pr.lastMergeSourceCommit?.commitId, prId, pr, queriedBranch };
}

const mergeRef = (ref: unknown): boolean => typeof ref === "string" && ref.startsWith("refs/pull/");
const hasFork = (pr?: PipelinePr): boolean => pr?.forkSource !== undefined && pr.forkSource !== null;
const identity = (value: unknown): string | undefined => typeof value === "string" && value.length > 0 && value.trim() === value ? value.toLowerCase() : undefined;
const malformedIdentity = (value: unknown): boolean => value !== undefined && !identity(value);

/**
 * The commit of the branch a run was started for, as far as the run itself says: a branch run the commit it built, a pull
 * request run of GitHub its `pr.sourceSha`. An Azure Repos pull request run names only its merge commit: see runCommit.
 */
export const commitOf = (b: Build): string | undefined => {
  const sha = mergeRef(b.sourceBranch) ? b.triggerInfo?.["pr.sourceSha"] : b.sourceVersion;
  return typeof sha === "string" ? sha || undefined : undefined;
};

/** Merge commit parents are immutable. Reuse successful reads and in-flight reads within this client, but not missing
 * results: a merge commit that was briefly not readable may become available on the next poll. */
const mergeParents = new WeakMap<AdoClient, Map<string, Promise<string[] | undefined>>>();
async function runMergeParents(client: AdoClient, b: Build): Promise<string[] | undefined> {
  const merge = b.sourceVersion;
  if (typeof merge !== "string" || !merge || !mergeRef(b.sourceBranch) || malformedIdentity(b.repository?.id)) return undefined;
  const repo = b.repository?.id ? `git/repositories/${encodeURIComponent(b.repository.id)}` : client.repoPath();
  const key = `${repo}|${merge}`.toLowerCase();
  let cache = mergeParents.get(client);
  if (!cache) mergeParents.set(client, (cache = new Map()));
  let pending = cache.get(key);
  if (!pending) {
    pending = client.get<{ parents?: string[] }>(`${repo}/commits/${merge}`).then(
      (c) => c.parents?.length === 2 ? c.parents : undefined,
      (e) => {
        if (!/\((403|404)\)/.test((e as Error)?.message ?? "")) throw e;
        return undefined;
      },
    );
    cache.set(key, pending);
  }
  try {
    const parents = await pending;
    if (!parents && cache.get(key) === pending) cache.delete(key);
    return parents;
  } catch (e) {
    if (cache.get(key) === pending) cache.delete(key);
    throw e;
  }
}

/** commitOf, or the second parent of the merge commit an Azure Repos pull request run built. */
export async function runCommit(client: AdoClient, b: Build): Promise<string | undefined> {
  return commitOf(b) ?? (await runMergeParents(client, b))?.[1];
}

/**
 * Whether a build policy of the pull request still has a run to start or runs one (queued, running): then a run of the
 * pushed commit is coming. Undefined when the policies cannot be read.
 */
export async function policyRunPending(client: AdoClient, prId: number, projectId?: string): Promise<boolean | undefined> {
  try {
    const { evaluations } = await import("./policy.js");
    return (await evaluations(client, prId, projectId)).some((p) => p.kind === "build" && (p.status === "queued" || p.status === "running"));
  } catch {
    return undefined;
  }
}

/** How long after a push the CI trigger may take to list a run of the pushed commit. */
export const NO_RUN_FOR_HEAD_MS = 60_000;

/** A commit in a line: its first seven characters. */
export const sha7 = (c: string): string => c.slice(0, 7);

export const validSha = (value: string | undefined): value is string =>
  typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value) && !/^0+$/.test(value);

/** Azure DevOps's ref filter is a single prefix. The exact requested ref is selected from that bounded response. */
async function refCommit(client: AdoClient, ref: string, forkRepoId?: string): Promise<string | undefined> {
  if (typeof ref !== "string" || !/^refs\/(?:heads|tags)\/.+/.test(ref)) return undefined;
  const tag = ref.startsWith("refs/tags/");
  try {
    type Refs = { value?: { name?: string; objectId?: string; peeledObjectId?: string }[] };
    const query = { filter: ref.replace(/^refs\//, ""), $top: 100, ...(tag ? { peelTags: true } : {}) };
    // Azure supports repository UUIDs at organization scope, including a fork in another project.
    const refs = forkRepoId
      ? (await client.request<Refs>("GET", `git/repositories/${forkRepoId}/refs`, { query, orgLevel: true })).data
      : await client.get<Refs>(`${client.repoPath()}/refs`, query);
    const hits = (refs.value ?? []).filter((r) => r.name === ref);
    const hit = hits.length === 1 ? hits[0] : undefined;
    // An annotated tag refers to a tag object; the build sourceVersion is the commit it peels to.
    const sha = (tag ? hit?.peeledObjectId : undefined) || hit?.objectId;
    return validSha(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

/** The live branch or tag. LastMergeSourceCommit records the last PR merge, including for forks, so it cannot
 * substitute for a live fork ref. Use only a repository UUID in the trusted organization's own refs API. */
export async function headCommit(client: AdoClient, sel: Pick<Selection, "source" | "prHead" | "pr">): Promise<string | undefined> {
  if (hasFork(sel.pr)) {
    const fork = sel.pr?.forkSource as { name?: unknown; repository?: { id?: unknown } };
    const id = fork?.repository?.id;
    const source = sel.pr?.sourceRefName;
    if (!validAzureId(id) || typeof source !== "string" ||
      !source.startsWith("refs/heads/") || fork.name !== source ||
      identity(id) === identity(sel.pr?.repository?.id)) return undefined;
    return refCommit(client, source, id);
  }
  if (!sel.source) return sel.pr ? undefined : validSha(sel.prHead) ? sel.prHead : undefined;
  return refCommit(client, branchRef(sel.source));
}

/**
 * A run of an earlier commit than `head`: right after a push it is still the newest run in the list, and it says nothing
 * about what was pushed. Only when both commits are known and the run is of this repository (the runs of a branch name are of
 * every repository of the project that has that branch).
 */
export function isEarlierRun(b: Build, head: string | undefined, repo: string, c: string | undefined = commitOf(b)): boolean {
  if (!head || !c) return false;
  if (b.repository?.name && b.repository.name.toLowerCase() !== repo.toLowerCase()) return false;
  return c.toLowerCase() !== head.toLowerCase();
}

export function latestPerDefinition(builds: Build[]): Build[] {
  const seen = new Set<number>();
  const out: Build[] = [];
  for (const b of builds) {
    const k = b.definition?.id ?? 0;
    if (!seen.has(k)) (seen.add(k), out.push(b));
  }
  return out;
}

export type RunFreshness = "current" | "earlier" | "unknown" | "foreign";
export interface CurrentRun {
  build: Build;
  freshness: RunFreshness;
  /** The source-branch commit, when known. A PR merge SHA is verified separately. */
  commit?: string;
}
export interface BuildPolicyState {
  state: "ready" | "pending" | "blocked" | "unknown";
  summary?: string;
  /** False only when the policy evaluation confirms there are no build policies. */
  hasBuildPolicies?: boolean;
}
export interface CurrentSelection {
  head?: string;
  /** From this selection's repository lookup only. Never carried into the next poll. */
  policyProjectId?: string;
  /** Current target ref when a PR merge supplied a target commit to verify. */
  target?: string;
  runs: CurrentRun[];
  policy?: BuildPolicyState;
}

const equalSha = (a: string | undefined, b: string | undefined): boolean => validSha(a) && validSha(b) && a.toLowerCase() === b.toLowerCase();

/** Policy states are read only when a caller could otherwise conclude that the current runs are finished. A policy which
 * still names the very run already observed finished may be a little behind that run; a different or unnamed run is not. */
export async function currentBuildPolicy(client: AdoClient, sel: { prId?: number; pr?: Pick<PipelinePr, "isDraft" | "targetRefName" | "repository"> }, runs: CurrentRun[], fallbackProjectId?: string): Promise<BuildPolicyState> {
  if (!sel.prId) return { state: "ready" };
  try {
    const { evaluations, noBuildReason } = await import("./policy.js");
    const repository = sel.pr?.repository;
    const stated = repository?.project?.id;
    if (stated && fallbackProjectId && identity(stated) !== identity(fallbackProjectId))
      return { state: "unknown", summary: "the PR and the build repository disagree on the policy project" };
    let project = stated ?? fallbackProjectId;
    if (project === undefined) {
      // The address can be a name. An intervening replacement at the same
      // address must never vouch for a run verified against the first id.
      const live = await withLiveReads(() => repoInfo(client, true));
      const conflicts = (id?: string) => validAzureId(id) && identity(id) !== identity(live.id);
      if (conflicts(repository?.id) || runs.some(r => r.freshness === "current" && conflicts(r.build.repository?.id)))
        return { state: "unknown", summary: "the repository id changed before the build policy check" };
      project = live.projectId;
    }
    if (!matchesAddress(client.remote.project, project, repository?.project?.name)) throw new DpekError("cannot verify the project for the build policy check");
    const policies = await evaluations(client, sel.prId, project);
    const builds = policies.filter((p) => p.kind === "build");
    const finished = new Set(runs.filter((r) => r.freshness === "current" && r.build.status === "completed").map((r) => r.build.id));
    const pending = builds.filter((p) => !p.expired && (p.status === "running" || (p.status === "queued" && (!!p.buildId || !p.manual && !sel.pr?.isDraft))) && (!p.buildId || !finished.has(p.buildId)));
    if (pending.length) return { state: "pending", hasBuildPolicies: true, summary: noBuildReason({ id: sel.prId, draft: sel.pr?.isDraft }, policies) ?? pending.map((p) => `${p.name} is ${p.status}`).join("; ") };
    const blocked = builds.filter((p) => p.expired || p.status === "rejected" || p.status === "broken" || (p.blocking && p.status !== "approved" && p.status !== "notApplicable" && (!p.buildId || !finished.has(p.buildId))));
    if (blocked.length) return { state: "blocked", hasBuildPolicies: true, summary: noBuildReason({ id: sel.prId, draft: sel.pr?.isDraft }, policies) ?? blocked.map((p) => `${p.name} is ${p.expired ? "expired" : p.status}`).join("; ") };
    // An approved required policy may still name the build of an older merge.
    // An absent or different completed run does not prove the current commit.
    // An approval without an id cannot vouch for a different finished validation. With no
    // current result to mistake for it, report the missing run instead of polling indefinitely.
    const unverified = builds.filter((p) => p.blocking && p.status === "approved" && (p.buildId ? !finished.has(p.buildId) : finished.size > 0));
    if (unverified.length) return { state: "pending", hasBuildPolicies: true, summary: unverified.map((p) => p.buildId
      ? `${p.name} approved run ${p.buildId}, not yet verified for the current commit`
      : `${p.name} approved without a run id to verify for the current commit`).join("; ") };
    const summary = runs.some((r) => r.freshness === "current") ? undefined : noBuildReason({ id: sel.prId, draft: sel.pr?.isDraft, target: sel.pr?.targetRefName && shortBranch(sel.pr.targetRefName) }, policies);
    return { state: "ready", hasBuildPolicies: builds.length > 0, ...(summary ? { summary } : {}) };
  } catch {
    return { state: "unknown", summary: "the build policies could not be read" };
  }
}

/** Share the repository lookup across every definition in this one response. */
function repositoryMatcher(client: AdoClient, sel: Pick<Selection, "pr" | "queriedBranch" | "prId">, observed?: Partial<RepoInfo>) {
  const fork = hasFork(sel.pr);
  const ownName = client.remote.repo.toLowerCase();
  const ownId = identity(sel.pr?.repository?.id);
  let resolvedId: Promise<string | undefined> | undefined;
  return async (b: Build): Promise<boolean | undefined> => {
    // A project-scoped branch query may also return the branch of another repository. A fork's source branch cannot
    // be substituted by a same-named branch in the target repository if its PR merge has no runs.
    if (malformedIdentity(b.sourceBranch)) return undefined;
    if (sel.queriedBranch && b.sourceBranch && b.sourceBranch !== sel.queriedBranch) return false;
    if (fork && !mergeRef(b.sourceBranch)) return false;
    if (malformedIdentity(sel.pr?.repository?.id) || malformedIdentity(b.repository?.id) || malformedIdentity(b.repository?.name)) return undefined;
    const name = identity(b.repository?.name);
    const id = identity(b.repository?.id);
    if (fork && (!ownId || !id)) return undefined;
    if (ownId && id) return ownId === id;
    if (id === ownName) return true;
    if (name && name !== ownName) return false;
    // A branch name may occur across repositories. If the run names a repository id, a matching
    // display name alone cannot vouch for it. Share the id lookup across build definitions.
    if (!id) {
      if (name || (sel.prId && b.sourceBranch === `refs/pull/${sel.prId}/merge`)) return true;
      return undefined;
    }
    const read = () => client.get<PullRequest["repository"]>(client.repoPath());
    resolvedId ??= (observed && sel.prId ? withLiveReads(read) : read()).then((r) => {
      // An id alone can still prove ownership. Only a complete, consistent pair can also address a policy.
      if (observed && sel.prId && sel.pr?.pullRequestId === sel.prId && validAzureId(r?.id) && validAzureId(r.project?.id) &&
        matchesAddress(client.remote.repo, r.id, r.name, sel.pr.repository?.name) &&
        matchesAddress(client.remote.project, r.project.id, r.project.name, sel.pr.repository?.project?.name)) {
        observed.id = identity(r.id);
        observed.projectId = r.project.id;
      } else if (sel.prId && sel.pr?.repository?.project?.id && validAzureId(r?.project?.id)
        && identity(sel.pr.repository.project.id) !== identity(r.project.id)) {
        // A contradictory id still matters if a name mismatch prevented reuse of this response.
        // Otherwise the old project's approval could validate a run in the replacement project.
        return undefined;
      }
      return identity(r?.id);
    }, () => undefined);
    const actual = await resolvedId;
    return actual ? id === actual : undefined;
  };
}

function currentProject(observed: Partial<RepoInfo>, runs: CurrentRun[]): string | undefined {
  if (observed.projectId && runs.some(r => r.freshness === "current" && identity(r.build.repository?.id) === observed.id))
    return observed.projectId;
  return undefined;
}

/** Build lists are project-wide. Check ownership before selecting a run, reading logs or choosing a definition.
 * Summary views can reject a known old PR snapshot without doing a live poll. The watcher still checks both refs. */
export async function repositoryBuilds(client: AdoClient, sel: Selection, snapshot = false, belongs = repositoryMatcher(client, sel)) {
  const builds: Build[] = [];
  const decided = new Set<number | string>();
  const stale = new Set<number | string>();
  let uncertain = false;
  const mismatchedPr = sel.pr && sel.prId !== undefined && sel.pr.pullRequestId !== sel.prId;
  if (mismatchedPr) return { builds, uncertain: true };
  for (const row of sel.builds) {
    // Newest first. Ignore older history after a decision for this definition. A stale
    // revision can be superseded by a matching run, an unknown owner cannot.
    const key = row.definition?.id ?? `run:${row.id}`;
    if (snapshot && decided.has(key)) continue;
    const build = row.sourceBranch === undefined && sel.queriedBranch ? { ...row, sourceBranch: sel.queriedBranch } : row;
    const own = await belongs(build);
    if (own === false) continue;
    if (own === undefined) {
      uncertain = true;
      if (snapshot) decided.add(key);
      continue;
    }
    if (snapshot && sel.pr) {
      const expected = mergeRef(build.sourceBranch) ? sel.pr.lastMergeCommit?.commitId : sel.prHead;
      const source = commitOf(build);
      if ((expected && !equalSha(expected, build.sourceVersion)) || (sel.prHead && source && !equalSha(source, sel.prHead))) {
        stale.add(key);
        continue;
      }
      // A filtered branch name is not revision evidence. A shortened PR response might
      // omit the merge SHA. In that case the source must be verifiable on both sides.
      if (!equalSha(expected, build.sourceVersion) && !equalSha(sel.prHead, source)) {
        uncertain = true;
        if (build.status === "completed" && (build.result === "succeeded" || build.result === "partiallySucceeded")) {
          decided.add(key);
          continue;
        }
      }
    }
    builds.push(build);
    if (snapshot) {
      decided.add(key);
      stale.delete(key);
    }
  }
  return { builds, uncertain: uncertain || stale.size > 0 };
}

export const INCOMPLETE_BUILDS = "one or more builds could not be verified for this repository and PR revision";

/** A PR detail can lag a push to either branch. Before presenting a successful
 * validation as current, use the same live revision checks as the watcher.
 * Failed and running snapshots need no extra reads. Closed PRs are historical. */
export async function summaryBuilds(client: AdoClient, sel: Selection): Promise<{
  builds: Build[]; uncertain: boolean; policy?: BuildPolicyState;
  /** Live source ref of this repository, never a fork or the PR's last merge source. */
  sourceHead?: string;
}> {
  // Both phases classify rows from the same observation. Share just the
  // fallback identity lookup, while refs and policy are still checked live.
  const observed: Partial<RepoInfo> = {};
  const belongs = repositoryMatcher(client, sel, observed);
  const scoped = await repositoryBuilds(client, sel, true, belongs);
  if (sel.pr?.status && sel.pr.status !== "active") return scoped;
  const success = (b: Build) => b.status === "completed" && b.result === "succeeded";
  const candidates = scoped.builds.filter(success);
  if (!candidates.length) return scoped;

  return withLiveReads(async () => {
    const snapshot = await currentBuildSelection(client, { ...sel, builds: candidates }, { summary: true }, belongs);
    const current = new Set(snapshot.runs.filter(r => r.freshness === "current").map(r => r.build));
    const builds = scoped.builds.filter(b => !success(b) || current.has(b));
    const uncertain = scoped.uncertain || builds.length !== scoped.builds.length;
    const sourceHead = sel.source && !hasFork(sel.pr) ? snapshot.head : undefined;
    if (uncertain || builds.length !== candidates.length || !sel.prId) return { builds, uncertain, sourceHead };
    const policy = await currentBuildPolicy(client, sel, snapshot.runs, currentProject(observed, snapshot.runs));
    return { builds, uncertain, sourceHead, policy };
  });
}

export function summaryWarning(s: { uncertain: boolean; policy?: BuildPolicyState }): string | undefined {
  if (s.uncertain) return INCOMPLETE_BUILDS;
  if (s.policy && s.policy.state !== "ready") return `build policy ${s.policy.state}${s.policy.summary ? `: ${s.policy.summary}` : ""}`;
  return undefined;
}

/** A PR already returned by work or crossrepo. No second PR read and no source fallback for a fork. */
export async function prBuilds(client: AdoClient, pr: PipelinePr) {
  const sel = await selectPrBuilds(client, pr.pullRequestId, undefined, 10, pr);
  return repositoryBuilds(client, sel, true);
}

/** Resolve a current selection without allowing a newer historical run (or another repository's matching branch name)
 * to masquerade as the latest run of the pushed commit. Exact PR merge SHA is preferred: an unchanged source SHA does
 * not make an older merge against a different target current. A newest unknown run must remain unknown until verified. */
export async function currentBuildSelection(
  client: AdoClient, sel: Selection, o: { explicitRun?: boolean; checkPolicy?: boolean; summary?: boolean } = {},
  belongs?: ReturnType<typeof repositoryMatcher>,
): Promise<CurrentSelection> {
  if (o.explicitRun) return { runs: sel.builds.map((build) => ({ build, freshness: "current", commit: commitOf(build) })) };
  const expectedTarget = sel.pr?.lastMergeTargetCommit?.commitId;
  const fork = hasFork(sel.pr);
  const verifyTarget = (fork || !!sel.pr?.lastMergeTargetCommit) && sel.builds.some((b) =>
    mergeRef(b.sourceBranch ?? sel.queriedBranch));
  // A move on either branch invalidates an old merge. Use exact, bounded
  // ref reads rather than a repository-wide list; when the source cannot be
  // verified, an additional target read cannot prove this result anyway.
  const head = await headCommit(client, sel);
  // A summary needs a verdict, not a historical commit for diagnostics. A missing
  // source or a stale PR cannot be fixed by reading the target or merge parents.
  if (o.summary && (!head || (sel.pr && !equalSha(sel.prHead, head))))
    return { head, runs: sel.builds.map(build => ({ build, freshness: "unknown" })) };
  const target = head && verifyTarget && sel.pr?.targetRefName ? await refCommit(client, sel.pr.targetRefName) : undefined;
  if (!sel.builds.length) return { head, runs: [], ...(o.checkPolicy ? { policy: await currentBuildPolicy(client, sel, []) } : {}) };
  const observed: Partial<RepoInfo> = {};
  const matches = belongs ?? repositoryMatcher(client, sel, observed);
  const classify = async (row: Build): Promise<CurrentRun> => {
    // The branch filter itself identifies the response when an abbreviated build omits sourceBranch.
    const build = row.sourceBranch === undefined && sel.queriedBranch ? { ...row, sourceBranch: sel.queriedBranch } : row;
    const own = await matches(build);
    if (own === false) return { build, freshness: "foreign" };
    if (own === undefined) return { build, freshness: "unknown", commit: commitOf(build) };
    const mergeRun = mergeRef(build.sourceBranch);
    const merge = sel.pr?.lastMergeCommit?.commitId;
    if ((sel.pr?.pullRequestId !== undefined && sel.prId !== undefined && sel.pr.pullRequestId !== sel.prId) ||
      (fork && (!validSha(head) || !validSha(sel.prHead) || !validSha(merge) || !validSha(expectedTarget)))) {
      return { build, freshness: "unknown", commit: commitOf(build) };
    }
    if (mergeRun && verifyTarget) {
      // The PR snapshot can lag a target push even when its source and
      // lastMergeCommit still match a successful old validation.
      if (!validSha(target) || !validSha(expectedTarget)) return { build, freshness: "unknown", commit: commitOf(build) };
      if (!equalSha(target, expectedTarget)) return { build, freshness: "earlier", commit: commitOf(build) };
    }
    if (mergeRun && ((merge && !validSha(merge)) || !validSha(build.sourceVersion))) return { build, freshness: "unknown", commit: commitOf(build) };
    // The full PR's merge SHA represents both target and source. If it differs, the run cannot prove this merge.
    if (mergeRun && merge && build.sourceVersion) {
      if (!equalSha(merge, build.sourceVersion)) return { build, freshness: "earlier", commit: commitOf(build) };
      // The merge snapshot still names the previous push. A trigger hint for a later source
      // commit must never turn this particular merge into a validation of that push.
      if (head && sel.prHead && !equalSha(head, sel.prHead))
        return { build, freshness: validSha(sel.prHead) ? "earlier" : "unknown", commit: sel.prHead };
      if (head && equalSha(head, sel.prHead)) {
        const said = commitOf(build);
        return { build, freshness: said && !equalSha(said, head) ? "unknown" : "current", commit: said ?? sel.prHead };
      }
    }
    const commit = await runCommit(client, build);
    if (!validSha(head) || !validSha(commit)) return { build, freshness: "unknown", commit };
    if (!equalSha(head, commit)) return { build, freshness: "earlier", commit };
    // Some PR responses omit lastMergeCommit but carry the expected target SHA. Verify the other parent too.
    if (mergeRun && !merge && sel.pr?.lastMergeTargetCommit?.commitId) {
      const parents = await runMergeParents(client, build);
      if (!parents) return { build, freshness: "unknown", commit };
      if (!validSha(parents[0]) || !validSha(parents[1])) return { build, freshness: "unknown", commit };
      if (!equalSha(sel.pr.lastMergeTargetCommit.commitId, parents[0]) || !equalSha(head, parents[1]))
        return { build, freshness: "earlier", commit: parents[1] };
    }
    return { build, freshness: "current", commit };
  };
  const groups = new Map<number | string, Build[]>();
  for (const build of sel.builds) {
    const definition = build.definition?.id ?? `run:${build.id}`;
    const rows = groups.get(definition);
    if (rows) rows.push(build);
    else groups.set(definition, [build]);
  }
  const picked = await pool([...groups.values()], ADO_PARALLEL, async (group) => {
    let firstEarlier: CurrentRun | undefined;
    let firstForeign: CurrentRun | undefined;
    for (const build of group) {
      const row = await classify(build);
      if (row.freshness === "current" || row.freshness === "unknown") return row;
      if (row.freshness === "earlier") firstEarlier ??= row;
      else firstForeign ??= row;
    }
    // Every different merge SHA is already known stale. Read only the representative's immutable parent for the
    // diagnostic line, not all older merge commits in the history.
    if (firstEarlier && o.summary) return firstEarlier;
    if (firstEarlier) return { ...firstEarlier, commit: firstEarlier.commit ?? await runCommit(client, firstEarlier.build).catch(() => undefined) };
    return firstForeign!;
  });
  const result: CurrentSelection = { head, ...(verifyTarget ? { target } : {}), runs: picked };
  const project = currentProject(observed, picked);
  if (project) result.policyProjectId = project;
  if (o.checkPolicy) result.policy = await currentBuildPolicy(client, sel, picked, result.policyProjectId);
  return result;
}

// ---- timeline and logs ------------------------------------------------------

export async function failedSteps(client: AdoClient, buildId: number): Promise<{ stage: string; step: string; logId?: number }[]> {
  return (await failedTimeline(client, buildId)).steps;
}

/** Task labels and service messages can contain credentials. Keep raw responses off disk. */
async function logRead<T>(client: AdoClient, path: string, raw = false) {
  try {
    return await client.request<T>("GET", path, { cache: "no-store", requireComplete: true, omitRawErrors: true, raw });
  } catch (e) {
    if (e instanceof Error) e.message = redactLogEvidence(e.message) ?? "Could not safely read the pipeline log";
    throw e;
  }
}

async function logTimeline(client: AdoClient, run: number) {
  if (!Number.isSafeInteger(run) || run <= 0) throw new DpekError("Invalid run ID");
  const { data } = await logRead<{ records?: TimelineRecord[] }>(client, `build/builds/${run}/timeline`);
  if (!Array.isArray(data?.records)) throw new DpekError("Azure DevOps did not return a task timeline");
  const records = data.records.map(r => ({
    ...r, name: typeof r.name === "string" ? redactLogEvidence(r.name)?.replace(/\s+/g, " ").trim() ?? "" : "",
  }));
  const byId = new Map<string, TimelineRecord | undefined>();
  const owners = new Map<number, TimelineRecord | undefined>();
  for (const r of records) {
    if (r.id) byId.set(r.id, byId.has(r.id) ? undefined : r);
    if (r.type === "Task" && r.log?.id != null) {
      const id = Number(r.log.id);
      owners.set(id, owners.has(id) || id !== r.log.id ? undefined : r);
    }
  }
  const uniqueLog = (id: number) => {
    const owner = owners.get(id);
    return !!owner && byId.get(owner.id) === owner;
  };
  return { records, byId, uniqueLog };
}

/** Successful and canceled tasks also count when checking which task owns a log. */
export async function failedTimeline(client: AdoClient, buildId: number) {
  const { records, byId, uniqueLog } = await logTimeline(client, buildId);
  const stageOf = (r: TimelineRecord): string => {
    let p = r.parentId ? byId.get(r.parentId) : undefined;
    let name = "";
    const seen = new Set([r.id]);
    while (p && !seen.has(p.id)) {
      seen.add(p.id);
      if (p.type === "Stage") return p.name;
      if (!name && p.type === "Job") name = p.name;
      p = p.parentId ? byId.get(p.parentId) : undefined;
    }
    return name;
  };
  const steps = records
    .filter((r) => r.type === "Task" && r.result === "failed")
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((r) => ({ stage: stageOf(r), step: r.name, logId: r.log?.id }));
  return { steps, uniqueLog };
}

const ERROR_RE = /##\[error\]|\berror\b|\bfailed\b|exception|traceback/i;

export function cleanLog(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, ""));
}

/** Last `n` lines, with error lines marked `>> `. */
export function excerpt(lines: string[], n: number): string[] {
  const tail = lines.filter((l, i, a) => l !== "" || i < a.length - 1).slice(-n);
  return tail.map((l) => (ERROR_RE.test(l) ? `>> ${l}` : `   ${l}`));
}

export async function stepLog(client: AdoClient, buildId: number, logId: number): Promise<string[]> {
  return cleanLog(await client.getText(`build/builds/${buildId}/logs/${logId}`));
}

/** Wait and its follow-up searches must use the same complete, redacted source. */
async function logEvidence(client: AdoClient, run: number, log: number) {
  if (!Number.isSafeInteger(run) || run <= 0 || !Number.isSafeInteger(log) || log <= 0) throw new DpekError("Invalid run or log ID");
  const { data, headers } = await logRead<string>(client, `build/builds/${run}/logs/${log}`, true);
  if (!/^text\/plain(?:\s*;|$)/i.test(headers.get("content-type") ?? "")) throw new DpekError("Azure DevOps did not return a plain text log");
  const clean = redactLogEvidence(data);
  if (clean === undefined) throw new DpekError("This log cannot be displayed safely");
  const lines = cleanLog(clean);
  // Cleanup can remove line breaks. A bare carriage return can overwrite a line.
  let count = 1;
  for (let i = data.indexOf("\n"); i >= 0; i = data.indexOf("\n", i + 1)) count++;
  return { lines, numbered: count === lines.length && !/\r(?!\n)/.test(data) };
}

/** One foreground log read from the verified timeline. Redact and clean the whole input before selecting a bounded
 * passage. The raw log never becomes part of a watch snapshot, persisted event or returned JSON. */
export async function failedLogExcerpt(client: AdoClient, run: number, log: number, lineNumbers?: (number | null)[]): Promise<string | undefined> {
  try {
    const { lines, numbered } = await logEvidence(client, run, log);
    if (!lines.some((line) => line.trim())) return undefined;
    const rows = errorExcerptRows(lines, 12);
    if (!rows.length) {
      // Azure's error marker is sometimes well before cleanup output. Never locate a line by its text alone.
      let marker = lines.length - 1;
      while (marker >= 0 && !/##\[error\]/i.test(lines[marker])) marker--;
      // Keep original text for quotations. The CLI's tail markers are not part of a source line.
      let end = marker < 0 ? lines.length : Math.min(lines.length, marker + 10);
      while (end && !lines[end - 1].trim()) end--;
      const start = Math.max(0, marker < 0 ? end - 12 : marker - 2);
      for (let index = start; index < end; index++) rows.push({ text: lines[index], index });
    }
    const passage = rows.map(({ text }) => text.length > 200 ? text.slice(0, 199) + "…" : text);
    // Reserve room for the truncation notice so output is below 3 KB even for wide Unicode and huge individual lines.
    const shown = clampLines(passage, 2_800, "inspect the run's full log if needed");
    if (lineNumbers && numbered) shown.forEach((text, i) => {
      const row = rows[i];
      lineNumbers.push(row.index !== undefined && text === row.text ? row.index + 1 : null);
    });
    return shown.join("\n");
  } catch {
    // Diagnostic data is optional. Do not copy an exception body, which can include a raw log or authorization details.
    return undefined;
  }
}

// ---- commands -----------------------------------------------------------------

/** "90s", "30m", "1h". A bare number means minutes, unless `unitRequired` (then it is refused with a hint). */
export function parseDuration(s: string | undefined, fallbackMs: number, opt: { flag?: string; unitRequired?: boolean } = {}): number {
  const flag = opt.flag ?? "--timeout";
  if (!s) return fallbackMs;
  const m = /^(\d+)\s*(s|m|h)?$/i.exec(s.trim());
  if (!m) throw new DpekError(`${flag} '${s}' is not a duration (use 90s, 30m or 1h)`);
  if (!m[2] && opt.unitRequired) throw new DpekError(`${flag} '${s}' needs a unit: ${s}s, ${s}m or ${s}h`);
  return Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[(m[2] ?? "m").toLowerCase() as "s" | "m" | "h"];
}

const line = (b: Build) => `${defName(b)} #${b.buildNumber ?? b.id} (run ${b.id}): ${stateOf(b)}`;
const isDone = (b: Build) => b.status === "completed";
const isBad = (b: Build) => isDone(b) && b.result !== "succeeded" && b.result !== "partiallySucceeded";

async function failureReport(client: AdoClient, b: Build, tail = 30): Promise<string[]> {
  const out: string[] = [];
  const steps = await failedSteps(client, b.id);
  if (!steps.length) return [`  no failed step in the timeline of run ${b.id}`];
  for (const s of steps) {
    out.push(`  failed: ${s.stage ? `${s.stage} / ` : ""}${s.step}`);
  }
  const first = steps.find((s) => s.logId);
  if (first?.logId) out.push(...excerpt(await stepLog(client, b.id, first.logId), tail).map((l) => `  ${l}`));
  return out;
}

/** The number in a PR link is meaningful only in the linked repository. A remote read
 * neither needs a local clone nor gives permission to refresh its PR description. */
async function pipelinePlace(ctx: Ctx, o: SelectOpts) {
  if (o.run && (o.runPlace?.project || o.runPlace?.repoDir)) {
    const { runClient } = await import("./pipelineView.js");
    return { client: await runClient(ctx, o.runPlace), root: ctx.cwd, linked: true };
  }
  if (!o.pr || /^!?\d+$/.test(o.pr.trim())) return { ...repoClient(ctx), linked: false };
  if (o.run) throw new DpekError("choose a pull request or a pipeline run");
  if (!monitoringPrLink(o.pr)) throw new DpekError("pass a PR number or a full pull request link with its repository");
  const { client } = prClient(ctx, o.pr);
  return { client, root: ctx.cwd, linked: true };
}

export async function pipelineStatus(ctx: Ctx, o: SelectOpts & { json?: boolean }): Promise<string> {
  const { root, client } = await pipelinePlace(ctx, o);
  // A one-shot status must describe the state now, not a recently cached result before the push.
  (await import("./adoCache.js")).readLiveState();
  const sel = await selectBuilds(client, root, o);
  const { label } = sel;
  const closed = !o.run && sel.pr?.status && sel.pr.status !== "active";
  const snapshot: CurrentSelection = closed ? { runs: sel.builds.map((build): CurrentRun => ({ build, freshness: "unknown", commit: commitOf(build) })) } : await currentBuildSelection(client, sel, { explicitRun: !!o.run });
  const rows = snapshot.runs.filter((r) => r.freshness !== "foreign");
  const latest = rows.map((r) => r.build);
  const policy = !closed && !o.run && !o.definition && rows.every((r) => isDone(r.build))
    ? await currentBuildPolicy(client, sel, rows, snapshot.policyProjectId)
    : undefined;
  const shownState = (r: CurrentRun): string => {
    if (closed) return "closed";
    if (r.freshness === "earlier") return "stale";
    if (r.freshness === "unknown") return "unknown";
    if (policy && policy.state !== "ready" && isDone(r.build) && !isBad(r.build)) return `policy${policy.state[0].toUpperCase()}${policy.state.slice(1)}`;
    return stateOf(r.build);
  };
  if (o.json) return JSON.stringify(rows.map((r) => {
    const b = r.build;
    const state = shownState(r);
    return {
      id: b.id, name: defName(b), number: b.buildNumber, state,
      ...(closed ? { prStatus: sel.pr?.status } : {}),
      ...(r.freshness !== "current" || state !== stateOf(b) ? { runState: stateOf(b), freshness: r.freshness, ...(r.commit ? { commit: r.commit } : {}), ...(snapshot.head ? { head: snapshot.head } : {}), ...(mergeRef(b.sourceBranch) && b.sourceVersion && sel.pr?.lastMergeCommit?.commitId ? { merge: b.sourceVersion, prMerge: sel.pr.lastMergeCommit.commitId } : {}) } : {}),
      ...(snapshot.target ? { target: snapshot.target, ...(sel.pr?.lastMergeTargetCommit?.commitId ? { mergeTarget: sel.pr.lastMergeTargetCommit.commitId } : {}) } : {}),
      ...(policy && policy.state !== "ready" ? { policyState: policy.state, ...(policy.summary ? { policySummary: policy.summary } : {}) } : {}),
    };
  }));
  if (closed) return `${label} is ${sel.pr?.status}: no active current pipeline result; inspect an historical run explicitly with dpek pipeline status --run <id>`;
  const policyLine = policy && policy.state !== "ready" ? `Build policies: ${policy.state}${policy.summary ? ` — ${policy.summary}` : ""}` : undefined;
  if (!latest.length) return [`${label}: no pipeline runs found`, ...(policyLine ? [policyLine] : [])].join("\n");
  const out = [label];
  const steps = await pool(rows, ADO_PARALLEL, async (r) => (r.freshness === "current" && isBad(r.build) ? (await failedSteps(client, r.build.id)).slice(0, 3) : []));
  const style = presentation(ctx, "pipeline");
  const targetMoved = snapshot.target && sel.pr?.lastMergeTargetCommit?.commitId && !equalSha(snapshot.target, sel.pr.lastMergeTargetCommit.commitId);
  const describe = (r: CurrentRun): string => r.freshness === "earlier"
    ? `stale (run: ${stateOf(r.build)}, ${targetMoved ? `PR merge target ${sha7(sel.pr!.lastMergeTargetCommit!.commitId)}, current target ${sha7(snapshot.target!)}` : equalSha(snapshot.head, r.commit) && r.build.sourceVersion && sel.pr?.lastMergeCommit?.commitId ? `merge ${sha7(r.build.sourceVersion)}, current PR merge ${sha7(sel.pr.lastMergeCommit.commitId)}` : `${r.commit ? `commit ${sha7(r.commit)}, ` : ""}pushed commit ${snapshot.head ? sha7(snapshot.head) : "unknown"}`})`
    : r.freshness === "unknown" ? `unknown current commit (run: ${stateOf(r.build)})${hasFork(sel.pr) && !snapshot.head ? "; check read access to the exact fork source ref and try again" : ""}`
      : stateOf(r.build);
  if (style.format) {
    const tableRows = rows.map((r, i) => [defName(r.build), String(r.build.buildNumber ?? r.build.id), String(r.build.id), describe(r), steps[i].map((l) => [l.stage, l.step].filter(Boolean).join(" / ")).join(", ") || "-"]);
    return [label, style.table(["Pipeline", "Build", "Run", "Status", "Failed"], tableRows, ""), ...(policyLine ? [policyLine] : [])].join("\n");
  }
  rows.forEach((r, i) => {
    const b = r.build;
    out.push(`  ${defName(b)} #${b.buildNumber ?? b.id} (run ${b.id}): ${describe(r)}`);
    for (const l of steps[i]) out.push(`    failed: ${l.stage ? `${l.stage} / ` : ""}${l.step}`);
  });
  if (policyLine) out.push(policyLine);
  return out.join("\n");
}

/**
 * How long `pipeline follow` waits without --timeout: just under the 90 minutes the skills name for a wait in the
 * background. It was 30 minutes, and an integration test of one to two hours then woke the agent with a timeout several
 * times per run.
 */
const FOLLOW_DEFAULT = "85m";
const FOLLOW_DEFAULT_MS = 85 * 60_000;

export async function pipelineFollow(ctx: Ctx, o: SelectOpts & { timeout?: string; interval?: number }): Promise<void> {
  const { root, client, linked } = await pipelinePlace(ctx, o);
  (await import("./adoCache.js")).readLiveState();
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = ctx.now ?? Date.now;
  const timeout = parseDuration(o.timeout, FOLLOW_DEFAULT_MS);
  const selectionOpts = !o.run && o.definition ? { ...o, definition: String(await definitionId(client, o.definition)) } : o;
  const interval = o.interval ?? 15_000;
  const start = now();
  const shown = new Map<number, string>();
  let quietSince: number | undefined;
  let previousGeneration: string | undefined;
  for (;;) {
    const sel = await selectBuilds(client, root, selectionOpts);
    const { builds, label } = sel;
    if (!o.run && sel.pr?.status && sel.pr.status !== "active")
      throw new DpekError(`${label} is ${sel.pr.status}: no active pull request to follow; use --run for an historical build`);
    const snapshot = await currentBuildSelection(client, sel, { explicitRun: !!o.run });
    const head = snapshot.head;
    const generation = [head, sel.pr?.lastMergeCommit?.commitId, snapshot.target ?? sel.pr?.lastMergeTargetCommit?.commitId].join("|");
    const targetMoved = snapshot.target && sel.pr?.lastMergeTargetCommit?.commitId && !equalSha(snapshot.target, sel.pr.lastMergeTargetCommit.commitId);
    if (generation !== previousGeneration) quietSince = undefined;
    previousGeneration = generation;
    const rows = snapshot.runs.filter((r) => r.freshness !== "foreign");
    const current = rows.filter((r) => r.freshness === "current");
    const earlier = rows.filter((r) => r.freshness === "earlier");
    const unknown = rows.filter((r) => r.freshness === "unknown");
    const latest = current.map((r) => r.build);
    for (const r of rows) {
      const b = r.build;
      const st = stateOf(b);
      const signature = `${r.freshness}:${st}:${generation}`;
      if (shown.get(b.id) === signature) continue;
      shown.set(b.id, signature);
      const detail = r.freshness === "earlier"
        ? targetMoved ? ` is for the previous target ${sha7(sel.pr!.lastMergeTargetCommit!.commitId)}, not the current target ${sha7(snapshot.target!)}: waiting for a current merge run` : ` is the run of ${r.commit ? `commit ${sha7(r.commit)}` : `merge ${sha7(b.sourceVersion ?? "")}`}, not of the ${head && equalSha(head, r.commit) ? "current PR merge" : `pushed commit ${head ? sha7(head) : "unknown"}`}: waiting for a current run${head ? ` of ${sha7(head)}` : ""}`
        : r.freshness === "unknown" ? ` (cannot verify the current commit${hasFork(sel.pr) && !head ? "; check read access to the exact fork source ref" : ""})` : "";
      ctx.out(`[${stamp(new Date(now()).toISOString()).slice(11)}] ${line(b)}${detail}`);
    }

    const done = latest.length > 0 && latest.every(isDone);
    const bad = done ? latest.filter(isBad) : [];
    const allVerified = rows.length > 0 && earlier.length === 0 && unknown.length === 0;
    const active = latest.some((b) => !isDone(b)) || unknown.some((r) => !isDone(r.build));
    quietSince = active ? undefined : (quietSince ?? now());
    const grace = quietSince !== undefined && now() - quietSince >= NO_RUN_FOR_HEAD_MS;
    // A concrete red result is actionable even when another build policy has yet to start. A green result can only close
    // the whole selection when every relevant run is verified and no separate PR build policy is still pending.
    let policy: BuildPolicyState | undefined;
    const draftWithoutRun = !!sel.pr?.isDraft && rows.length === 0;
    if (!bad.length && !o.run && !o.definition && (done && allVerified || grace || draftWithoutRun))
      policy = await currentBuildPolicy(client, sel, rows, snapshot.policyProjectId);
    const verifiedGreen = done && allVerified && (!policy || policy.state === "ready");
    if (bad.length || verifiedGreen) {
      if (sel.prId && !linked) await (await import("./prTldr.js")).refreshTldr(ctx, client, sel.prId, {
        root, observed: sel.pr, runs: latest.map((b) => ({ id: b.id, ok: !isBad(b) })),
      });
      for (const b of bad) {
        ctx.out(line(b));
        const report = await failureReport(client, b);
        for (const l of report) ctx.out(l);
        const rounds = o.pr ? builds.filter((x) => x.definition?.id === b.definition?.id && isBad(x)).length : 0;
        if (rounds >= 2) ctx.out(`note: red round ${rounds} of ${defName(b)} on this pull request: prove the cause with the cheapest check (one scenario, an existing test) before the next full run`);
        const seen = errorLines(report.join("\n")).map((message) => ({ source: "pipeline" as const, message, repo: client.remote.repo || undefined, branch: b.sourceBranch ? shortBranch(b.sourceBranch) : undefined, ref: `run ${b.id}` }));
        if (!linked && seen.length) for (const l of await (await import("./workErrors.js")).noteWorkErrors(ctx, seen)) ctx.out(l);
      }
      const named = new Set(current.map((r) => r.commit?.toLowerCase()));
      const one = named.size === 1 && !named.has(undefined) ? sha7([...named][0]!) : undefined;
      const of = one ? ` (commit ${one})` : "";
      if (bad.length) throw new DpekError(`${bad.length} of ${latest.length} pipeline run(s) did not succeed${of}`);
      ctx.out(`${label}: all ${latest.length} pipeline run(s) finished green${of}`);
      return;
    }
    const missing = [...earlier, ...unknown].map((r) => `${line(r.build)}${r.commit ? ` (commit ${sha7(r.commit)})` : ""}`).join("; ");
    if (!active && (grace || (done && allVerified || draftWithoutRun) && policy?.state === "blocked")) {
      const observed = latest.length ? `current runs: ${latest.map(line).join("; ")}; not all required runs are verified` : head ? `no verified pipeline result for commit ${sha7(head)}` : "no verified current pipeline result";
      const detail = !rows.length && policy?.summary
        ? `${label}: no pipeline run${head ? ` for commit ${sha7(head)}` : ""}: ${policy.summary}`
        : `${label}: ${observed}${missing ? ` (the newest: ${missing})` : ""}${policy?.summary ? `; ${policy.summary}` : ""}`;
      if (policy?.state === "pending" || policy?.state === "unknown") throw new WaitAgain(`${detail}; no failure: run the same dpek pipeline follow again`);
      // A terminal no-run/blocked answer names the absence explicitly; an older green or red outcome is not today's result.
      throw new DpekError(`${detail}; no current run result to report`);
    }
    if (now() - start >= timeout) {
      const open = rows.filter((r) => r.freshness !== "earlier" && !isDone(r.build)).map((r) => line(r.build));
      throw new WaitAgain(`still running after ${o.timeout ?? FOLLOW_DEFAULT}: ${open.join("; ") || policy?.summary || (head ? `no verified run of commit ${sha7(head)} yet` : "no verified run yet")}; no failure: run the same dpek pipeline follow again`);
    }
    if (!linked) (await import("./jobs.js")).heartbeat(ctx, `pipeline follow: ${label}`);
    await sleep(interval);
  }
}

const INCOMPLETE_HISTORY = "incomplete history because the repository of some runs could not be verified";

export async function pipelineRuns(ctx: Ctx, o: SelectOpts & { json?: boolean }): Promise<string> {
  const { root, client } = await pipelinePlace(ctx, o);
  const sel = await selectBuilds(client, root, { ...o, top: o.top ?? 10 });
  const { builds, uncertain } = o.run ? { builds: sel.builds, uncertain: false } : await repositoryBuilds(client, sel);
  // An unidentified run may be newer than the first confirmed result. Never present that subset as a full history.
  if (uncertain && !builds.length) throw new DpekError(`${INCOMPLETE_HISTORY}. Check the pipeline and pass --run <id>.`);
  const label = uncertain ? `${sel.label} (${INCOMPLETE_HISTORY})` : sel.label;
  const rows = builds.slice(0, o.top ?? 10);
  if (o.json) return JSON.stringify(rows.map((b) => ({
    id: b.id, result: stateOf(b), branch: b.sourceBranch && shortBranch(b.sourceBranch), time: b.queueTime,
    reason: b.reason, pipeline: defName(b), ...(uncertain ? { incomplete: true } : {}),
  })));
  if (!rows.length) return `${label}: no pipeline runs found`;
  const style = presentation(ctx, "pipeline");
  if (style.format) return `${label}: ${rows.length} run(s)\n` + style.table(
    ["Run", "Status", "Branch", "Time", "Reason", "Pipeline"],
    rows.map((b) => [String(b.id), stateOf(b), shortBranch(b.sourceBranch ?? ""), stamp(b.queueTime), b.reason ?? "", defName(b)]), "");
  return [
    `${label}: ${rows.length} run(s)`,
    ...rows.map((b) => `${String(b.id).padEnd(7)} ${stateOf(b).padEnd(18)} ${(b.sourceBranch ?? "").replace(/^refs\/(heads\/)?/, "").padEnd(28)} ${stamp(b.queueTime)}  ${b.reason ?? ""}  ${defName(b)}`),
  ].join("\n");
}

/**
 * What `dpek pipeline logs` prints by default: half a Fabric log window. An agent's shell tool cuts output at about 50 KB and
 * reads every byte again each round; a handful of calls in one shell command stay under that. Never a wall: `--out <file>`
 * writes everything, an explicit `--tail N` prints what it asks for.
 */
export const LOGS_BYTES = WINDOW_BYTES / 2;
/** Lines (or, with --search, matches) per step when `--tail` is not given. */
const LOGS_TAIL = 40;

/** The retry numbers of the task and its actual containing job and stage, when the timeline says them. */
interface StepLocation {
  stage?: { name: string; attempt?: number };
  job?: { name: string; attempt?: number };
  taskAttempt?: number;
}

/** One step of a run with its whole log. */
export interface StepLog {
  step: string;
  result: string;
  location?: StepLocation;
  lines: string[];
}

/** The matches of one `--search` text, per step. */
export interface LogSearch {
  pattern: string;
  matches: number;
  steps: { step: string; result: string; location?: StepLocation; matches: number; lines: { n: number; text: string; match: boolean }[] }[];
}

const attemptOf = (r: TimelineRecord): number | undefined =>
  typeof r.attempt === "number" && Number.isInteger(r.attempt) && r.attempt > 0 ? r.attempt : undefined;

function stepLocation(task: TimelineRecord, byId: Map<string, TimelineRecord | undefined>): StepLocation | undefined {
  const location: StepLocation = { taskAttempt: attemptOf(task) };
  const seen = new Set([task.id]);
  let parent = task.parentId ? byId.get(task.parentId) : undefined;
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    if (parent.type === "Job" && !location.job) location.job = { name: parent.name, attempt: attemptOf(parent) };
    if (parent.type === "Stage") {
      location.stage = { name: parent.name, attempt: attemptOf(parent) };
      break;
    }
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  // Old timelines with no attempt information keep their compact output. Never assume that an omitted attempt is 1.
  return location.stage?.attempt || location.job?.attempt || location.taskAttempt ? location : undefined;
}

function stepHead(s: Pick<StepLog, "step" | "result" | "location">): string {
  const { stage, job, taskAttempt } = s.location ?? {};
  const where = [
    stage ? `stage ${stage.name}${stage.attempt ? ` attempt ${stage.attempt}` : ""}` : "",
    job ? `job ${job.name}${job.attempt ? ` attempt ${job.attempt}` : ""}` : "",
    taskAttempt ? `task attempt ${taskAttempt}` : "",
  ].filter(Boolean).join(", ");
  return `== ${s.step} [${s.result}]${where ? ` (${where})` : ""}`;
}

const bytesOf = (lines: string[]) => lines.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0);

/** The bytes each part gets when together they are over `bytes`: the small ones whole, the others share what is left. */
function shares(sizes: number[], bytes: number): number[] {
  const out = sizes.map(() => 0);
  let left = bytes;
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[a] - sizes[b]);
  order.forEach((i, k) => {
    out[i] = Math.min(sizes[i], Math.floor(left / (order.length - k)));
    left -= out[i];
  });
  return out;
}

/** The steps of a run whose logs are asked for, failed ones first, with their logs; `none` says why there are none. */
async function readSteps(client: AdoClient, o: { run: number; step?: string; all?: boolean }): Promise<{ steps: StepLog[]; none?: string }> {
  const log = o.step?.startsWith("log:") ? Number(o.step.slice(4)) : undefined;
  if (log !== undefined && (!Number.isSafeInteger(log) || log <= 0 || o.step !== `log:${log}`))
    throw new DpekError("Use --step log:<positive log id> for a failed step");
  const { records, byId, uniqueLog } = await logTimeline(client, o.run);
  const tasks = records.filter((r) => r.type === "Task" && r.log?.id);
  const rank = (r: TimelineRecord) => (r.result === "failed" ? 0 : r.result === "canceled" ? 1 : 2);
  let sel = tasks.sort((a, b) => rank(a) - rank(b) || (a.order ?? 0) - (b.order ?? 0));
  if (log !== undefined) {
    // A follow-up must not fall through to a similarly named step or the log of a successful retry.
    sel = sel.filter(r => r.log?.id === log && r.result === "failed");
    if (!uniqueLog(log) || sel.length !== 1) throw new DpekError(`run ${o.run}: cannot verify a unique failed task for log ${log}`);
  } else if (o.step) sel = sel.filter((r) => r.name.toLowerCase().includes(o.step!.toLowerCase()));
  else if (!o.all) sel = sel.filter((r) => r.result === "failed");
  if (!sel.length) return { steps: [], none: o.step ? `run ${o.run}: no step matches '${o.step}'` : `run ${o.run}: no failed steps (use --step or --search)` };
  // the logs of the steps ADO_PARALLEL at a time; the output keeps the order of the steps
  const steps = await pool(sel, ADO_PARALLEL, async r => {
    const { lines, numbered } = await logEvidence(client, o.run, r.log!.id);
    if (o.all && !numbered) throw new DpekError("Cannot verify source line numbers for this log search");
    if (lines.at(-1) === "") lines.pop();
    const known = uniqueLog(r.log!.id);
    return { step: known && r.name ? r.name : "unknown task", result: r.result ?? r.state ?? "",
      location: known ? stepLocation(r, byId) : undefined, lines };
  });
  return { steps };
}

/**
 * The last `tail` lines of each step, error lines marked. With `budget` (bytes) a step that does not fit keeps its last
 * lines (the error of a step is at its end) and one closing line says how many were left out and how to get them.
 */
export function tailLogs(steps: StepLog[], tail: number, budget?: number): string[] {
  const blocks = steps.map((s) => excerpt(s.lines, tail));
  const room = budget === undefined ? undefined : shares(blocks.map(bytesOf), budget);
  let cut = 0;
  const out = steps.flatMap((s, i) => {
    let body = blocks[i];
    if (room && bytesOf(body) > room[i]) {
      let keep = 1;
      for (let used = Buffer.byteLength(body[body.length - 1]) + 1; keep < body.length; keep++) {
        used += Buffer.byteLength(body[body.length - 1 - keep]) + 1;
        if (used > room[i]) break;
      }
      cut += body.length - keep;
      body = body.slice(-keep);
      return [`${stepHead(s)} last ${keep} lines`, ...body];
    }
    return [`${stepHead(s)} last ${Math.min(tail, s.lines.length)} lines`, ...body];
  });
  return cut ? [...out, `... ${cut} earlier line(s) left out to stay under ${Math.round(budget! / 1000)} KB; all of it: add --out <file> (or --tail N)`] : out;
}

/**
 * The lines of a step log that contain `pattern` (any case; text, not a regex), the first `max` of them, each with `context`
 * lines before and after it. Windows that overlap or touch are one block.
 */
export function searchLog(lines: string[], pattern: string, context = 0, max = Infinity): { matches: number; lines: { n: number; text: string; match: boolean }[] } {
  const needle = pattern.toLowerCase();
  const hits = lines.flatMap((l, i) => (l.toLowerCase().includes(needle) ? [i] : []));
  const hit = new Set(hits);
  const show = new Set<number>();
  for (const i of hits.slice(0, max)) for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) show.add(k);
  return { matches: hits.length, lines: [...show].sort((a, b) => a - b).map((k) => ({ n: k + 1, text: lines[k], match: hit.has(k) })) };
}

/** Every `--search` text over the same step logs: one read of the run for all of them. */
export function searchLogs(steps: StepLog[], patterns: string[], context = 0, max = Infinity): LogSearch[] {
  return patterns.map((pattern) => {
    const found = steps.map((s) => ({ step: s.step, result: s.result, ...(s.location ? { location: s.location } : {}), ...searchLog(s.lines, pattern, context, max) })).filter((s) => s.matches);
    return { pattern, matches: found.reduce((n, s) => n + s.matches, 0), steps: found };
  });
}

/** One line per search text: how often it was found, or that it was not. */
const searchHead = (s: LogSearch) => (s.matches ? `'${s.pattern}': ${s.matches} match(es) in ${s.steps.length} step(s)` : `'${s.pattern}': no log line contains it`);

/** The lines of one search: per step its matches as `line: text`, context lines as `line- text`, `--` between blocks. */
function searchLines(s: LogSearch, context: number): string[] {
  return s.steps.flatMap((st) => {
    const shown = st.lines.filter((l) => l.match).length;
    const out = [`${stepHead(st)} ${st.matches} match(es)${shown < st.matches ? `, first ${shown} shown` : ""}`];
    let prev = 0;
    for (const l of st.lines) {
      if (context && prev && l.n > prev + 1) out.push("   --");
      out.push(`${String(l.n).padStart(5)}${l.match ? ":" : "-"} ${l.text}`);
      prev = l.n;
    }
    return out;
  });
}

/** Writes the whole result to `--out` and says where it is. */
function writeWhole(out: string, lines: string[]): { file: string; lines: number; bytes: number; line: string } {
  const file = resolve(out);
  const text = `${lines.join("\n")}\n`;
  writeFileSync(file, text, "utf8");
  const bytes = Buffer.byteLength(text);
  const count = text.split("\n").length - 1;
  return { file, lines: count, bytes, line: `whole result: ${file} (${count} lines, ${Math.max(1, Math.round(bytes / 1024))} KB)` };
}

export interface LogsOptions {
  run: number;
  step?: string;
  /** one text, or several: one section per text */
  search?: string | string[];
  /** lines before and after each match */
  context?: number;
  /** lines per step (with search: matches per step); given, it is printed as asked, whatever the size */
  tail?: number;
  json?: boolean;
  /** write the whole result (every line of the steps, every match) to this file and print the summary and the path */
  out?: string;
  /** bytes of text to print at most when neither `tail` nor `out` is given; without it everything is printed */
  budget?: number;
  project?: string;
  org?: string;
}

/**
 * `dpek pipeline logs --run N`: the failed steps (or `--step`) with their last lines, or `--search` (may repeat): the lines
 * that contain a text, in every step, one section per text. All texts are searched in one read of the run.
 */
export async function pipelineLogs(ctx: Ctx, o: LogsOptions): Promise<string> {
  const { client } = await runClientFor(ctx, o);
  return pipelineLogsWithClient(client, o);
}

/** For callers that already resolved the run's project (such as since-green). */
export async function pipelineLogsWithClient(client: AdoClient, o: LogsOptions): Promise<string> {
  const patterns = [o.search ?? []].flat().filter((p) => p !== "");
  const { steps, none } = await readSteps(client, { ...o, all: patterns.length > 0 });
  if (none) return o.json ? JSON.stringify({ run: o.run, steps: [], note: none }) : none;
  const cap = o.tail ?? (o.out ? Infinity : LOGS_TAIL);
  const budget = o.tail === undefined && !o.out ? o.budget : undefined;
  if (!patterns.length) {
    const whole = o.out ? writeWhole(o.out, tailLogs(steps, cap)) : undefined;
    if (o.json) return JSON.stringify({ run: o.run, steps: steps.map((s) => ({ step: s.step, result: s.result, ...(s.location ? { location: s.location } : {}), totalLines: s.lines.length, ...(whole ? {} : { lines: s.lines.slice(-cap) }) })), ...(whole ? { out: { file: whole.file, lines: whole.lines, bytes: whole.bytes } } : {}) });
    if (whole) return [...steps.map((s) => `${stepHead(s)} ${s.lines.length} lines`), ...errorLines(steps.flatMap((s) => s.lines).join("\n")).map((e) => `error: ${e}`), whole.line].join("\n");
    return tailLogs(steps, cap, budget).join("\n");
  }
  const context = o.context ?? 0;
  const found = searchLogs(steps, patterns, context, cap);
  // one text: as it always was (no line of its own); several: each starts with its line, also when nothing matched
  const one = found.length === 1;
  const sections = found.map((s) => (one ? (s.matches ? searchLines(s, context) : [`run ${o.run}: no log line contains '${s.pattern}'`]) : [searchHead(s), ...searchLines(s, context)]));
  const whole = o.out ? writeWhole(o.out, sections.flat()) : undefined;
  if (o.json) return JSON.stringify({ run: o.run, searches: whole ? found.map((s) => ({ ...s, steps: s.steps.map((st) => ({ step: st.step, result: st.result, ...(st.location ? { location: st.location } : {}), matches: st.matches })) })) : found, ...(whole ? { out: { file: whole.file, lines: whole.lines, bytes: whole.bytes } } : {}) });
  if (whole) return [...found.map(searchHead), whole.line].join("\n");
  if (budget === undefined) return sections.flat().join("\n");
  const room = shares(sections.map(bytesOf), budget);
  return sections.flatMap((s, i) => clampLines(s, Math.max(room[i], 1), "narrow the search (--step, another text) or add --out <file> for all of it")).join("\n");
}

/** A run id from a number or a build link (`...?buildId=123`, `.../results?buildId=123&view=logs`). */
/** Organisation and project of a run link (dev.azure.com/<org>/<project>/_build/... or <org>.visualstudio.com/<project>/_build/...); empty for an id. */
export function runLinkPlace(s: string): { org?: string; project?: string } {
  return parseRunAddress(s).place;
}

/**
 * The client for one run: its own project (a run link from another project, or --project) without a repository; else the
 * repository of this folder. Outside a repository without either: what to pass instead of "not a git repository".
 */
export async function runClientFor(ctx: Ctx, o: RunPlace): Promise<{ client: AdoClient; root?: string }> {
  if (o.repoDir) return repoClient({ ...ctx, cwd: o.repoDir });
  if (o.project) return { client: await (await import("./pipelineView.js")).runClient(ctx, { project: o.project, org: o.org }) };
  try {
    return repoClient(ctx);
  } catch (e) {
    if (!/not a git repository/i.test((e as Error).message)) throw e;
    throw new DpekError("this folder is no repository: pass the run link (it names the project) or --project <name> [--org <org>], or run it in the repository");
  }
}

export function parseRunRef(s: string): number {
  return parseRunAddress(s).run;
}

/** The option parser otherwise keeps only the last occurrence, including on writes. */
export function singleRunFlags(argv: string[]): void {
  const seen = new Set<string>();
  for (const arg of argv) {
    const key = /^--(run|with|org|project|repo-dir)(?:=|$)/.exec(arg)?.[1];
    if (!key) continue;
    if (seen.has(key)) throw new DpekError(`pass --${key} only once for a single pipeline run`);
    seen.add(key);
  }
}

/** Parse a single run without losing the organisation and project attached to an Azure DevOps URL. */
export function parseRunAddress(s: string, place: RunPlace = {}): { run: number; place: RunPlace } {
  const ref = s.trim();
  if ([place.repoDir, place.org, place.project].some(value => value !== undefined && !value.trim()))
    throw new DpekError("pass a non-empty --repo-dir, --org or --project");
  const number = (value: string): number => {
    const id = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id <= 0)
      throw new DpekError("pass one positive run number or an Azure DevOps build link with one numeric buildId");
    return id;
  };
  if (/^\d+$/.test(ref)) {
    if (place.repoDir && (place.org || place.project)) throw new DpekError("choose --repo-dir or --project [--org] for a run number");
    if (place.org && !place.project) throw new DpekError("--org needs --project for a run number");
    return { run: number(ref), place };
  }

  let link: URL;
  let org: string;
  let project: string;
  try {
    link = new URL(ref);
    if (!["https:", "http:"].includes(link.protocol) || link.username || link.password || link.port ||
        /[\\\x00-\x1f\x7f]/.test(ref) || ref.split(/[?#]/, 1)[0].split("/").some(part => /^(?:\.|%2e){1,2}$/i.test(part)))
      throw new Error();
    const modern = link.hostname === "dev.azure.com" && /^\/([^/]+)\/([^/]+)\/_build(?:\/results)?\/?$/i.exec(link.pathname);
    const legacy = /^([a-z0-9][a-z0-9-]*)\.visualstudio\.com$/i.exec(link.hostname);
    const legacyPath = legacy && /^\/([^/]+)\/_build(?:\/results)?\/?$/i.exec(link.pathname);
    if (!modern && !legacyPath) throw new Error();
    org = modern ? decodeURIComponent(modern[1]) : legacy![1];
    project = decodeURIComponent(modern ? modern[2] : legacyPath![1]);
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(org) || project.trim() !== project || !project || /^\.{1,2}$/.test(project) ||
        /[\/\\\x00-\x1f\x7f]/.test(project)) throw new Error();
  } catch {
    throw new DpekError("not a run id or a full Azure DevOps build link");
  }
  const ids = [...link.searchParams].filter(([key]) => key.toLowerCase() === "buildid").map(([, value]) => value);
  const run = number(ids.length === 1 ? ids[0] : "");
  if (place.repoDir !== undefined) throw new DpekError("a build link names its project; omit --repo-dir");
  if ((place.org !== undefined && place.org.toLowerCase() !== org.toLowerCase()) ||
      (place.project !== undefined && place.project.toLowerCase() !== project.toLowerCase()))
    throw new DpekError("the build link conflicts with --org or --project");
  return { run, place: { org, project } };
}

const PROTECTED_DEFAULT = ["main", "master", "develop", "staging", "release/*"];
const isProtectedBranch = (patterns: string[], branch: string) =>
  patterns.some((p) => new RegExp("^" + p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$").test(branch));

export { GENERIC_ERROR };

/** The real error lines of a log ("##[error] ..."), the generic "exited with code 1" left out, at most `max`. */
export function errorLines(log: string, max = 3): string[] {
  const out: string[] = [];
  for (const raw of log.split("\n")) {
    const m = /##\[error\]\s*(.*)$/.exec(raw);
    const text = (m ? m[1] : "").trim();
    if (!text || GENERIC_ERROR.test(text) || out.includes(text)) continue;
    out.push(text.length > 300 ? `${text.slice(0, 297)}...` : text);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * `dpek pipeline logs --failed`: the failing steps of a run (a link, an id, or the newest failed run of this branch), led by
 * the branch, whether it is protected and how many runs in a row are red. These are facts for the reader, never an order to
 * stop: the user decides whether the work goes on.
 */
export async function pipelineFailed(ctx: Ctx, o: { run?: string; tail?: number; json?: boolean; out?: string; budget?: number; project?: string; org?: string }, protectedPatterns: string[] = []): Promise<string> {
  const { client, root } = o.run ? await runClientFor(ctx, o) : repoClient(ctx);
  let build: Build | undefined;
  let selection: Selection | undefined;
  let incompleteHistory = false;
  if (o.run) {
    const id = parseRunRef(o.run);
    build = await client.get<Build>(`build/builds/${id}`);
    if (build?.id !== id) throw new DpekError(`Azure DevOps did not return run ${id}`);
  } else {
    selection = await selectBuilds(client, root!, {});
    const scoped = await repositoryBuilds(client, selection);
    incompleteHistory = scoped.uncertain;
    selection.builds = scoped.builds;
    build = selection.builds.find((b) => b.status === "completed" && b.result === "failed");
    if (!build && scoped.uncertain)
      throw new DpekError("cannot confirm the repository of every run. Check supplied local build records, timeline and logs. Search the full log for ##[error] (case-insensitive). Quote the first underlying error with its code and source, redacting secrets. For a confirmed run use dpek pipeline logs --failed --run <id>.");
    if (!build) return "no failed run on this branch";
  }
  const branch = shortBranch(build.sourceBranch ?? "");
  const isProt = !!branch && isProtectedBranch([...PROTECTED_DEFAULT, ...protectedPatterns], branch);
  const warnings: string[] = [];
  let history: Build[] | undefined = [];
  if (incompleteHistory) {
    history = undefined;
    warnings.push(INCOMPLETE_HISTORY);
  } else if (build.sourceBranch && !build.sourceBranch.startsWith("refs/pull/")) {
    try {
      if (selection?.queriedBranch === build.sourceBranch) {
        history = selection.builds.slice(0, 10);
      } else {
        // An explicit run can be in another repository. Its own identity anchors the optional history.
        const selected = build;
        const list = await buildsFor(client, build.sourceBranch, undefined, 10, selected.repository?.id);
        history = list.filter(b => {
          if (b.sourceBranch !== undefined && b.sourceBranch !== selected.sourceBranch) return false;
          if (b.id === selected.id) return true;
          const a = selected.repository, r = b.repository;
          if (malformedIdentity(a?.id) || malformedIdentity(r?.id)) return false;
          if (a?.id && r?.id) return identity(a.id) === identity(r.id);
          return !!identity(a?.name) && identity(a?.name) === identity(r?.name);
        });
      }
    } catch (e) {
      // An explicit run and its actual logs can be available even when the optional branch list is absent.
      // AdoClient emits this exact DpekError for a 404 on this endpoint; do not mask sign-in, access or other failures.
      if (!o.run || !(e instanceof DpekError) || !/^Azure DevOps: not found \(404\) for GET build\/builds(?::|$)/.test(e.message)) throw e;
      history = undefined;
      warnings.push(`branch history not read: ${e.message}`);
    }
  }
  let red = 0;
  for (const b of history ?? []) {
    if (b.status !== "completed") continue;
    if (b.result === "failed") red++;
    else break;
  }
  // An absent optional history is unknown. A successfully read empty history or a PR merge ref keeps the established
  // fallback of one for the explicitly selected failed run, whose result is already known.
  const rounds = history === undefined ? null : red || 1;
  const head = `run ${build.id} ${stateOf(build)} on ${branch || "(unknown branch)"}; protected: ${isProt ? "yes" : "no"}; red runs in a row: ${rounds ?? "unknown"}`;
  const note = isProt ? "note: protected branch; a fix goes through a pull request from a topic branch." : "";
  const { steps, none } = await readSteps(client, { run: build.id });
  const logs = none ?? tailLogs(steps, o.tail ?? LOGS_TAIL).join("\n");
  // the cause in the words of the log, first: quote it, do not paraphrase it
  const errors = errorLines(logs);
  // the work error log: seen before? then its known cause and fix come right under the error
  const failedRun = `run ${build.id}`;
  const known = errors.length ? await (await import("./workErrors.js")).noteWorkErrors(ctx, errors.map((message) => ({ source: "pipeline" as const, message, repo: client.remote.repo || undefined, branch: branch || undefined, ref: failedRun }))) : [];
  // the first step of a fix: what changed since the last green run (an integration test: read now; another pipeline: the command)
  const sinceGreen = await sinceGreenPart(ctx, client, build, steps);
  const cause = errors.length ? `error (quote it as is): ${errors.join(" | ")}` : "";
  const top = [head, cause, ...known, note, ...warnings.map((w) => `warning: ${w}`), sinceGreen.text].filter(Boolean);
  const { runTips } = await import("./pipelineHints.js");
  const { adviceSection, adviceField } = await import("./pipelineAdvice.js");
  const tips = runTips(failedRun, steps.filter(s => /failed/i.test(s.result)));
  if (tips.length) top.push(adviceSection(tips).trim());
  if (sinceGreen.warning) warnings.push(sinceGreen.warning);
  // --out: the facts and every line of the failed steps (or the last --tail N) go to the file
  const whole = o.out ? writeWhole(o.out, [...top, ...(none ? [none] : tailLogs(steps, o.tail ?? Infinity))]) : undefined;
  if (o.json) return JSON.stringify({ run: build.id, branch, protected: isProt, red: rounds, note: note || undefined, ...(warnings.length ? { warnings } : {}), errors, ...(known.length ? { known } : {}), ...(sinceGreen.data ? { sinceGreen: sinceGreen.data } : {}), logs, ...adviceField(tips), ...(whole ? { out: { file: whole.file, lines: whole.lines, bytes: whole.bytes } } : {}) });
  if (whole) return [...top, whole.line].join("\n");
  // the facts are always whole; the step logs get the rest of the budget, at least a quarter of it
  const fits = none || o.budget === undefined || o.tail !== undefined;
  return [...top, fits ? logs : tailLogs(steps, LOGS_TAIL, Math.max(o.budget! / 4, o.budget! - bytesOf(top))).join("\n")].join("\n");
}

/** A pipeline whose name says it is an integration test (Robot, e2e, acceptance, regression). */
export const INTEGRATION_TEST = /robot|integrati|e2e|end[-_ ]?to[-_ ]?end|acceptance|regressi/i;

/** For `logs --failed`: the diff since the last green run of an integration test, or the command for another pipeline. */
async function sinceGreenPart(ctx: Ctx, client: AdoClient, build: Build, steps: StepLog[]): Promise<{ text: string; data?: unknown; warning?: string }> {
  const cmd = `dpek pipeline since-green --run ${build.id}`;
  if (!INTEGRATION_TEST.test(build.definition?.name ?? "")) return { text: `what changed since the last green run: ${cmd}` };
  try {
    const { compareSinceGreen, formatSinceGreen } = await import("./pipelineSinceGreen.js");
    // Match standalone since-green's default error window, even when logs --failed was given an explicit --tail.
    const errors = errorLines(tailLogs(steps, LOGS_TAIL).join("\n"), 5);
    const d = await compareSinceGreen(ctx, client.limited(), build, errors);
    // its first line and the error repeat the head: from the comparison on
    const text = formatSinceGreen(d)
      .split("\n")
      .filter((l) => !/^run \d+ of |^error \(quote/.test(l));
    return { text: [`since the last green run (${cmd}):`, ...text.map((l) => `  ${l}`)].join("\n"), data: d };
  } catch (e) {
    const warning = `what changed since the last green run: ${cmd} (not read now: ${String((e as Error).message).split("\n")[0]})`;
    return { text: warning, warning };
  }
}

/** A rerun writes in this checkout's project. Do not reinterpret a different project's build id here. */
function rerunId(client: AdoClient, input: string): number {
  const { run, place } = parseRunAddress(input);
  if (place.project && (identity(place.org) !== identity(client.remote.org) || identity(place.project) !== identity(client.remote.project)))
    throw new DpekError("use a run number or a build link from the current project");
  return run;
}

/**
 * After a fix is pushed: the run of the failed pipeline for the pushed commit. When the push started one (a CI trigger)
 * that run is returned; otherwise the pipeline of the failed run is queued again on this branch. One command instead of
 * runs + run --name + watch.
 */
export async function pipelineRerun(ctx: Ctx, o: { run?: string; allowApply?: boolean }): Promise<{ id: number; pipeline: string; branch: string; queued: boolean }> {
  const { client, root } = repoClient(ctx);
  const branch = currentBranch(root);
  const head = git(root, ["rev-parse", "HEAD"]).trim();
  const ref = branchRef(branch);
  const belongs = repositoryMatcher(client, {});
  const unknown = () => new DpekError("cannot verify the repository of a run on this branch. Check pipeline status before queuing another run.");
  const recent = async (build?: Build) =>
    (await buildsFor(client, ref, build?.definition?.id, 20, build?.repository?.id))
      .filter(b => b.sourceBranch === undefined || b.sourceBranch === ref);
  let failed: Build | undefined;
  let builds: Build[] | undefined;
  if (o.run) {
    const id = rerunId(client, o.run);
    failed = await client.get<Build>(`build/builds/${id}`);
    if (failed.id !== id || !(await belongs(failed))) throw unknown();
  } else {
    builds = await recent();
    for (const b of builds) {
      if (b.status !== "completed" || b.result !== "failed") continue;
      const owner = await belongs(b);
      if (owner === undefined) throw unknown();
      if (owner) {
        failed = b;
        break;
      }
    }
  }
  if (!failed?.definition) throw new DpekError(`no failed run on ${branch} to run again; pass --run <id>`);
  if (!Number.isSafeInteger(failed.definition.id) || failed.definition.id <= 0) throw new DpekError("the run has no valid pipeline definition id");
  const pipeline = failed.definition.name;
  refuseNeverTouchPipelineAt(ctx.cwd, "starts", pipeline, failed.definition.id);
  const original = failed;
  const ownOf = async (list: Build[]) => {
    let ambiguous = false;
    for (const b of list) {
      if (b.id === original.id || b.definition?.id !== original.definition!.id || b.sourceVersion !== head ||
        !isDeepStrictEqual(b.templateParameters ?? {}, original.templateParameters ?? {})) continue;
      const owner = await belongs(b);
      if (owner) return b;
      if (owner === undefined) ambiguous = true;
    }
    if (ambiguous) throw unknown();
  };
  let own = await ownOf(builds ?? await recent(failed));
  // a CI trigger needs a few seconds after the push to create its run: look twice more before queuing a second one
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; !own && i < 2; i++) {
    await sleep(5000);
    own = await ownOf(await recent(failed));
  }
  if (own) return { id: own.id, pipeline, branch, queued: false };
  // A definition can be pointed at another repository after the original run. Check the
  // live id before writing. A matching display name on its own cannot authorize a queue.
  const { displaySecrets, parameterDefinition, rejectMaskedInput } = await import("./pipelineParameters.js");
  const checked = await parameterDefinition(client, failed.definition.id);
  const owner = identity(checked?.repository?.id);
  if (checked?.id !== failed.definition.id || !owner || !repoBuildFilter(owner).repositoryId ||
      (checked.repository?.type !== undefined && identity(checked.repository.type) !== "tfsgit") ||
      (failed.repository?.id && owner !== identity(failed.repository.id)) ||
      !(await belongs({ id: failed.id, repository: { id: owner } })))
    throw new DpekError("cannot confirm the current pipeline definition belongs to this repository. No run queued.");
  if (checked.name && checked.name !== pipeline) refuseNeverTouchPipelineAt(ctx.cwd, "starts", checked.name, checked.id);
  if (failed.templateParameters) {
    const secrets = displaySecrets(failed, checked);
    for (const [name, value] of Object.entries(failed.templateParameters)) rejectMaskedInput(name, value, secrets);
  }
  // an agent: no parameters copied into a Terraform pipeline, and an apply pipeline only after the user's yes (--allow-apply)
  await (await import("./tfGuard.js")).guardTfPipeline(ctx, client, root, checked, { what: "opnieuw gestart", params: Object.keys(failed.templateParameters ?? {}).length > 0, allowApply: o.allowApply, checked });
  const b = await client.post<Build>("build/builds", {
    definition: { id: failed.definition.id },
    sourceBranch: branchRef(branch),
    sourceVersion: head,
    ...(failed.templateParameters ? { templateParameters: failed.templateParameters } : {}),
  });
  return { id: b.id, pipeline, branch, queued: true };
}

export async function pipelineRun(ctx: Ctx, o: { name?: string; branch?: string; paramsFile?: string; json?: boolean; allowApply?: boolean; refs?: string[]; expectedRefs?: string }): Promise<string> {
  if (!o.name) throw new DpekError("dpek pipeline run needs --name <pipeline>");
  const { root, client } = repoClient(ctx);
  refuseNeverTouchPipelineAt(ctx.cwd, "starts", o.name);
  const id = await definitionId(client, o.name);
  refuseNeverTouchPipelineAt(ctx.cwd, "starts", id);
  const branch = o.branch ?? currentBranch(root);
  if (o.refs || o.expectedRefs !== undefined) {
    if (o.paramsFile || o.allowApply) throw new DpekError("Use a separate run for pipeline parameters.");
    await (await import("./tfGuard.js")).guardTfPipeline(ctx, client, root, { id, name: o.name }, { what: "gestart", params: true });
    const { runWithRefs } = await import("./pipelineRefs.js");
    const r = await runWithRefs(ctx, client, id, branch, o.refs ?? [], o.expectedRefs ?? "");
    return o.json ? JSON.stringify(r) : `queued ${o.name} on ${branch} · verify with dpek pipeline refs --run ${r.id}`;
  }
  let templateParameters: Record<string, string> | undefined;
  if (o.paramsFile) {
    const p = parse(readUtf8(o.paramsFile)) as Record<string, unknown> | null;
    if (!p || typeof p !== "object") throw new DpekError("--params-file must hold key: value pairs");
    templateParameters = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)]));
  }
  await (await import("./tfGuard.js")).guardTfPipeline(ctx, client, root, { id, name: o.name }, { what: "gestart", params: !!templateParameters && Object.keys(templateParameters).length > 0, allowApply: o.allowApply });
  const b = await client.post<Build>("build/builds", {
    definition: { id },
    sourceBranch: branchRef(branch),
    ...(templateParameters ? { templateParameters } : {}),
  });
  return o.json ? JSON.stringify({ id: b.id, pipeline: o.name, branch }) : `queued ${o.name} on ${branch}: run ${b.id}`;
}

/** Pipelines queued in one `dpek pipeline run --name A --name B`: enough to try hypotheses side by side, few enough for the agents' pool. */
export const MAX_RUNS_AT_ONCE = 6;

/**
 * `dpek pipeline run --name A --name B [--branch b]`: several pipelines queued side by side on one branch, for diagnosis. Only dev and
 * test: a pipeline or branch that reads as ACC or PRD is refused before anything is queued, and at most MAX_RUNS_AT_ONCE at a time.
 * Follow them with `dpek wait --run <id> --run <id> --first` (the first that ends answers).
 */
export async function pipelineRunMany(ctx: Ctx, o: { names: string[]; branch?: string; paramsFile?: string; json?: boolean; allowApply?: boolean }): Promise<string> {
  const names = [...new Set(o.names.map((n) => n.trim()).filter(Boolean))];
  if (names.length > MAX_RUNS_AT_ONCE) throw new DpekError(`at most ${MAX_RUNS_AT_ONCE} pipelines at once; you gave ${names.length}`);
  const { root } = repoClient(ctx);
  const branch = o.branch ?? currentBranch(root);
  const { inferEnv } = await import("./fabric.js");
  const guarded = [...names, branch].filter((n) => inferEnv(n) !== "dev");
  if (guarded.length) throw new DpekError(`only dev and test runs are started side by side: ${guarded.map((n) => `'${n}' reads as ${inferEnv(n).toUpperCase()}`).join(", ")}; start that one alone if the developer asked for it`);
  const runs = await pool(names, ADO_PARALLEL, async (name) => {
    try {
      return { name, ...(JSON.parse(await pipelineRun(ctx, { name, branch, paramsFile: o.paramsFile, json: true, allowApply: o.allowApply })) as { id: number }) };
    } catch (e) {
      return { name, error: (e as Error).message };
    }
  });
  if (o.json) return JSON.stringify({ branch, runs });
  const ok = runs.filter((r): r is { name: string; id: number } => "id" in r);
  return [
    ...runs.map((r) => ("id" in r ? `queued ${r.name} on ${branch}: run ${r.id}` : `not queued ${r.name}: ${r.error}`)),
    ...(ok.length > 1 ? [`follow them: dpek wait ${ok.map((r) => `--run ${r.id}`).join(" ")} --first`] : []),
  ].join("\n");
}

/** Re-runs the failed stage(s) of a finished run (or the named one); a run without stages is queued again as a new run. */
export async function pipelineRetry(ctx: Ctx, o: { run: number; stage?: string; json?: boolean; allowApply?: boolean } & RunPlace): Promise<string> {
  const { client, root } = await runClientFor(ctx, o);
  if (trace.agent) {
    const run = await client.get<Build>(`build/builds/${o.run}`);
    refuseNeverTouchPipelineAt(root ?? ctx.cwd, "retries", run.definition?.name, run.definition?.id);
    // a retried stage of a Terraform pipeline can be its apply: only after the user's yes (--allow-apply)
    await (await import("./tfGuard.js")).guardTfPipeline(ctx, client, root, { id: run.definition?.id, name: run.definition?.name }, { what: "opnieuw geprobeerd", allowApply: o.allowApply });
  }
  const t = await client.get<{ records?: (TimelineRecord & { identifier?: string })[] }>(`build/builds/${o.run}/timeline`);
  const stages = (t.records ?? []).filter((r) => r.type === "Stage");
  if (!stages.length) {
    const b = await client.get<Build>(`build/builds/${o.run}`);
    if (!b.definition?.id) throw new DpekError(`run ${o.run} has no pipeline definition`);
    const again = await client.post<Build>("build/builds", { definition: { id: b.definition.id }, sourceBranch: b.sourceBranch });
    return o.json ? JSON.stringify({ run: again.id, requeuedFrom: o.run }) : `run ${o.run} has no stages: queued ${defName(b)} again as run ${again.id}`;
  }
  const needle = o.stage?.toLowerCase();
  const pick = needle
    ? stages.filter((s) => s.name.toLowerCase() === needle || (s.identifier ?? "").toLowerCase() === needle)
    : stages.filter((s) => s.result === "failed" || s.result === "canceled");
  if (!pick.length) {
    throw new DpekError(
      needle
        ? `run ${o.run}: no stage '${o.stage}' (stages: ${stages.map((s) => s.name).join(", ")})`
        : `run ${o.run}: no failed stage to retry (stages: ${stages.map((s) => `${s.name} ${s.result ?? s.state}`).join(", ")}); pass --stage <name>`,
    );
  }
  for (const s of pick) {
    await client.patch(`build/builds/${o.run}/stages/${encodeURIComponent(s.identifier ?? s.name)}`, { state: "retry", forceRetryAllJobs: false }, { "api-version": "7.1-preview.1" });
  }
  return o.json
    ? JSON.stringify({ run: o.run, retried: pick.map((s) => s.name), webUrl: `${client.remote.orgUrl}/${encodeURIComponent(client.remote.project)}/_build/results?buildId=${o.run}` })
    : `run ${o.run}: retrying stage ${pick.map((s) => s.name).join(", ")}; follow with dpek pipeline follow --run ${o.run}`;
}
