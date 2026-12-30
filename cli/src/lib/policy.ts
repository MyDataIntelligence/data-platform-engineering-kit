import { getPr, type AdoClient, type PullRequest } from "./ado.js";
import { getThreads } from "./comments.js";
import { repoClient, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { parsePrRef, projectIdOf } from "./pr.js";
import { getPrIn, prClient, verifiedBranchPr, verifiedImplicitBranchPr } from "./prRef.js";
import { repoInfo } from "./workitems.js";

/** The policy evaluation endpoints are preview-only. */
const PREVIEW = { "api-version": "7.1-preview.1" };

interface RawEvaluation {
  evaluationId: string;
  status: string; // queued | running | approved | rejected | notApplicable | broken
  configuration?: {
    id?: number;
    isBlocking?: boolean;
    isEnabled?: boolean;
    type?: { displayName?: string };
    settings?: { displayName?: string; minimumApproverCount?: number; manualQueueOnly?: boolean };
  };
  /** a build policy: the run it last counted and whether that one is too old to count (the target branch moved on) */
  context?: { isExpired?: boolean; buildId?: number };
}

export interface PolicyView {
  evaluationId: string;
  name: string;
  kind: "build" | "reviewers" | "comments" | "workitems" | "other";
  status: string;
  blocking: boolean;
  /** true when this evaluation currently stops the completion. */
  blocks: boolean;
  /** a build policy the team set to a manual trigger: dpek never queues it unless it is named (pr requeue --policy) */
  manual?: boolean;
  /** a build policy whose last run is too old to count (Azure DevOps: expired): it runs again only when it is requeued */
  expired?: boolean;
  /** a build policy: the run it counted last (dpek pipeline timeline --run N) */
  buildId?: number;
}

const OK = new Set(["approved", "notApplicable"]);

/**
 * Why no build runs on a pull request, in one line that ends with the next command: the PR is a draft (build validation
 * waits until it is published), the build is queued (no agent yet, or a manual trigger), it expired, it failed, or the
 * target branch has no build policy. Undefined when a build policy runs.
 * @example noBuildReason({ id: 5, draft: true }, [{ kind: "build", name: "Build (ci)", status: "queued", ... }])
 * // "the PR is a draft: build validation (Build (ci)) waits until it is published; next: dpek pr update --pr 5 --draft false"
 */
export function noBuildReason(pr: { id: number; draft?: boolean; target?: string }, policies: PolicyView[]): string | undefined {
  const builds = policies.filter((p) => p.kind === "build");
  if (builds.some((p) => p.status === "running")) return undefined;
  if (!builds.length) return `no build policy on the target branch${pr.target ? ` ${pr.target}` : ""}: nothing starts by itself; next: dpek pipeline run --name "<pipeline>" (dpek pr checks --pr ${pr.id} shows what blocks)`;
  const names = (list: PolicyView[]) => list.map((p) => p.name).join(", ");
  const waiting = builds.filter((p) => !OK.has(p.status));
  if (pr.draft && waiting.length) return `the PR is a draft: build validation (${names(waiting)}) waits until it is published; next: dpek pr update --pr ${pr.id} --draft false`;
  const expired = builds.filter((p) => p.expired);
  if (expired.length) return `${names(expired)} expired (the target branch moved on); next: dpek pr requeue --pr ${pr.id}`;
  const failed = builds.filter((p) => p.status === "rejected" || p.status === "broken");
  if (failed.length) return `${names(failed)} failed and nothing runs now; next: dpek pipeline logs --failed, fix it, then dpek pr requeue --pr ${pr.id}`;
  const manual = waiting.filter((p) => p.manual);
  if (manual.length && manual.length === waiting.length) return `${names(manual)} has a manual trigger: it starts only when it is asked for; next: dpek pr requeue --pr ${pr.id} --policy "${manual[0].name}"`;
  if (waiting.length) return `${names(waiting)} is queued: waiting for an agent, no run started yet; next: dpek wait --pr ${pr.id}`;
  return `every build policy is approved already (${names(builds)}): nothing runs; next: dpek pr checks --pr ${pr.id}`;
}

/** Reads the pull request and its policy evaluations for `noBuildReason`; undefined when they cannot be read. */
export async function whyNoBuild(client: AdoClient, prId: number): Promise<string | undefined> {
  try {
    const [pr, policies] = await Promise.all([getPr(client, prId).catch(() => undefined), evaluations(client, prId)]);
    return noBuildReason({ id: prId, draft: !!pr?.isDraft, target: pr?.targetRefName?.replace(/^refs\/heads\//, "") }, policies);
  } catch {
    return undefined;
  }
}

export function kindOf(typeName: string): PolicyView["kind"] {
  const t = typeName.toLowerCase();
  if (t.includes("build")) return "build";
  if (t.includes("reviewer") || t.includes("approver")) return "reviewers";
  if (t.includes("comment")) return "comments";
  if (t.includes("work item")) return "workitems";
  return "other";
}

export function viewOf(e: RawEvaluation): PolicyView | undefined {
  const c = e.configuration;
  if (c?.isEnabled === false) return undefined;
  const type = c?.type?.displayName ?? "Policy";
  const extra = c?.settings?.displayName;
  const blocking = c?.isBlocking !== false;
  return {
    evaluationId: e.evaluationId,
    name: extra && extra !== type ? `${type} (${extra})` : type,
    kind: kindOf(type),
    status: e.status,
    blocking,
    blocks: blocking && !OK.has(e.status),
    ...(c?.settings?.manualQueueOnly ? { manual: true } : {}),
    ...(e.context?.isExpired ? { expired: true } : {}),
    ...(e.context?.buildId ? { buildId: e.context.buildId } : {}),
  };
}

/** `projectId`: the PR's own (pr.repository.project.id) when the caller has it, which saves the read of the repository. */
export async function evaluations(client: AdoClient, prId: number, knownProjectId?: string): Promise<PolicyView[]> {
  const projectId = knownProjectId ?? (await repoInfo(client)).projectId;
  const raw = await client.list<RawEvaluation>("policy/evaluations", {
    artifactId: `vstfs:///CodeReview/CodeReviewId/${projectId}/${prId}`,
    ...PREVIEW,
  });
  return raw.map(viewOf).filter((v): v is PolicyView => !!v);
}

const HINT: Record<PolicyView["kind"], (id: number) => string> = {
  build: (id) => `follow it with 'dpek pipeline follow --pr ${id}', fix it (skill pipeline) or re-run it with 'dpek pr requeue --pr ${id} --policy build'`,
  reviewers: () => "needs approvals: ask the reviewers; never bypass",
  comments: (id) => `resolve the open threads: 'dpek comments get --pr ${id}' (skill review)`,
  workitems: () => "link a work item to the PR: 'dpek story link --id N'",
  other: () => "see the policy in Azure DevOps",
};

export interface Checks {
  pr: number;
  status: string;
  draft: boolean;
  conflicts: boolean;
  openThreads: number;
  policies: PolicyView[];
  blockers: string[];
  canComplete: boolean;
}

/** A passive view must never edit a PR description. Reuse the open threads read for the checks. */
export async function readPrChecks(ctx: Ctx, o: { pr?: string }) {
  // a full link: the PR of the repository it names (any project of the organisation); a number: of this repository
  const place = prClient(ctx, o.pr);
  const { client } = place;
  const pr = (o.pr !== undefined ? await getPrIn(place, parsePrRef(o.pr)) :
    await verifiedImplicitBranchPr(client, place.root ?? ctx.cwd)) as PullRequest & { mergeStatus?: string };
  const id = pr.pullRequestId;
  const [policies, threads] = await Promise.all([
    evaluations(client, id, projectIdOf(pr)),
    pr.status === "active" ? getThreads(client, id, undefined, false) : [],
  ]);
  const blockers: string[] = [];
  if (pr.status !== "active") blockers.push(`PR is ${pr.status}`);
  if (pr.isDraft) blockers.push("PR is a draft: dpek pr update --draft false");
  if (pr.mergeStatus === "conflicts") blockers.push("merge conflicts: resolve them with your own git (dpek branch update)");
  for (const p of policies.filter((x) => x.blocks)) blockers.push(`${p.name} is ${p.status}: ${HINT[p.kind](id)}`);
  const result: Checks = {
    pr: id,
    status: pr.status,
    draft: !!pr.isDraft,
    conflicts: pr.mergeStatus === "conflicts",
    openThreads: threads.length,
    policies,
    blockers,
    canComplete: blockers.length === 0,
  };
  return { place, pr, result, threads };
}

export async function prChecks(ctx: Ctx, o: { pr?: string; json?: boolean }): Promise<string> {
  const { place, pr, result, threads } = await readPrChecks(ctx, o);
  const { client } = place;
  const { pr: id, policies, blockers } = result;
  // the TL;DR on top of the description is made fresh here (also for the editor, which asks with --json). It says nothing
  // of these checks: what can change is the commit its integration test ran on, and a block of an older dpek loses its
  // verdict and pipeline state. Only a block that is there, only a PR of this repository, written only when it changed;
  // no read beyond the two above while the PR has build policies (prTldr.ts)
  const tl = !place.linked && place.root && pr.status === "active" ? await import("./prTldr.js") : undefined;
  const fresh = tl ? tl.refreshedLine(id, await tl.refreshTldr(ctx, client, id, { root: place.root, pr, policies })) : "";
  if (o.json) return JSON.stringify(result);
  const L = [`PR !${id} [${pr.status}${pr.isDraft ? ", draft" : ""}]: ${policies.length} polic${policies.length === 1 ? "y" : "ies"}, ${threads.length} open thread(s)`];
  for (const p of policies) L.push(`  ${p.blocks ? "BLOCKS" : OK.has(p.status) ? "ok    " : "info  "} ${p.name}: ${p.status}${p.blocking ? "" : " (optional)"}`);
  L.push(blockers.length ? `Blocks completion (${blockers.length}):` : "Nothing blocks completion.", ...blockers.map((b) => `  - ${b}`));
  // template fields without a value (also a TODO or the template's own text): a PR validation fails on them. Only in the text
  // answer and only for a PR of this repository: the editor polls --json, and the template is read from the clone.
  if (!place.linked && place.root && pr.status === "active") {
    const open = await (await import("./prFillRun.js")).openTemplateFields(place.root, pr).catch(() => []);
    if (open.length) L.push(`Template fields still empty (${open.length}): ${open.join("; ")}. Fill them: dpek pr fill --pr ${id}`);
  }
  if (fresh) L.push(fresh);
  return L.join("\n");
}

export async function prRequeue(ctx: Ctx, o: { pr?: string; policy?: string; json?: boolean }): Promise<string> {
  const place = prClient(ctx, o.pr);
  const { client } = place;
  const explicit = o.pr === undefined ? undefined : parsePrRef(o.pr);
  const selected = explicit === undefined ? await verifiedImplicitBranchPr(client, place.root ?? ctx.cwd) : undefined;
  const id = explicit ?? selected!.pullRequestId;
  const all = await evaluations(client, id, selected && projectIdOf(selected));
  // no policy at all for a bare number: the PR may be in another repository (the read says so, with what to pass)
  if (!all.length && !place.linked && !selected) await getPrIn(place, id);
  const needle = o.policy?.toLowerCase();
  // without --policy only the failed ones, and never a build the team set to a manual trigger (an integration test): that one runs when it is named
  // an expired build counts as failed: it runs again only when it is requeued (its status may read queued)
  const pick = all.filter((p) => (needle ? p.name.toLowerCase().includes(needle) || p.kind === needle : (p.status === "rejected" || p.status === "broken" || !!p.expired) && !p.manual) && (p.status !== "queued" || !!p.expired) && p.status !== "running");
  if (!pick.length) {
    const manual = all.filter((p) => p.manual && (p.status === "rejected" || p.status === "broken"));
    throw new DpekError(needle ? `PR !${id}: no idle policy matches '${o.policy}' (see dpek pr checks --pr ${id})` : `PR !${id}: no failed policy to requeue${manual.length ? ` (${manual.map((p) => p.name).join(", ")}: a manual trigger, only on request: dpek pr requeue --pr ${id} --policy "<name>")` : ""}`);
  }
  for (const p of pick) await client.patch(`policy/evaluations/${p.evaluationId}`, {}, PREVIEW);
  // a build that runs again is not green any more: a TL;DR of an older dpek that still says so loses it (prTldr.ts)
  if (!place.linked && place.root) {
    const tl = await import("./prTldr.js");
    if (!selected) await tl.refreshTldr(ctx, client, id, { root: place.root, takeBackGreen: true });
    else if (tl.readTldr(selected.description ?? "").block?.checks.some(c => c.kind === "pipeline" && c.state === "green")) {
      // A legacy block may need a write of its own. Do not write from a description read before the requeue.
      const current = await verifiedBranchPr(client, selected, selected.sourceRefName).catch(() => undefined);
      if (current) await tl.refreshTldr(ctx, client, id, { root: place.root, pr: current, takeBackGreen: true });
    }
  }
  return o.json ? JSON.stringify({ pr: id, requeued: pick.map((p) => p.name) }) : `PR !${id}: requeued ${pick.map((p) => p.name).join(", ")}; follow with dpek pipeline follow --pr ${id}`;
}

interface PolicyConfig {
  isEnabled?: boolean;
  isBlocking?: boolean;
  type?: { displayName?: string };
  settings?: { manualQueueOnly?: boolean; scope?: { repositoryId?: string | null; refName?: string; matchKind?: string }[] };
}

/** The enabled branch policies that hold for this target branch (of this repository or of every repository of the project). */
async function policiesOn(client: AdoClient, targetRef: string): Promise<PolicyConfig[]> {
  // side by side: neither read needs the other
  const [{ id: repoId }, cfgs] = await Promise.all([repoInfo(client), client.list<PolicyConfig>("policy/configurations")]);
  return cfgs.filter((c) => {
    if (c.isEnabled === false) return false;
    return (c.settings?.scope ?? []).some((s) => {
      if (s.repositoryId && s.repositoryId.toLowerCase() !== repoId.toLowerCase()) return false;
      if (!s.refName) return true;
      return s.matchKind?.toLowerCase() === "prefix" ? targetRef.startsWith(s.refName) : s.refName === targetRef;
    });
  });
}

/** Does the target branch have an enabled, blocking branch policy (for this repository or every repository of the project)? */
export async function hasBlockingPolicy(client: AdoClient, targetRef: string): Promise<boolean> {
  return (await policiesOn(client, targetRef)).some((c) => c.isBlocking !== false);
}

/** true: a build starts with the pull request; "onRequest": only a required build that someone must ask for; false: none. */
export type BuildStart = boolean | "onRequest";

/**
 * Does a pull request to this branch start a build by itself: a build policy on the target that is not a manual one? Known
 * before the pull request exists, so its TL;DR (prTldr.ts) never says ready while that first run has yet to end. A required
 * build with a manual trigger does not start, and the pull request cannot be completed until it ran: "onRequest".
 */
export async function startsBuild(client: AdoClient, targetRef: string): Promise<BuildStart> {
  const builds = (await policiesOn(client, targetRef)).filter((c) => kindOf(c.type?.displayName ?? "") === "build");
  if (builds.some((c) => !c.settings?.manualQueueOnly)) return true;
  return builds.some((c) => c.isBlocking !== false) ? "onRequest" : false;
}
