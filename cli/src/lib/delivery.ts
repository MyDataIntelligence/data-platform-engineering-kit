import { branchRef, getPr, shortBranch, type AdoClient, type PullRequest } from "./ado.js";
import { withLiveReads } from "./adoCache.js";
import type { Ctx } from "./context.js";
import { criteriaCount, countLineOf } from "./e2e/prSection.js";
import { DpekError } from "./errors.js";
import { freshBranchRef, freshRefSha } from "./git.js";
import type { RepoState } from "./gitx.js";
import { parallelRepos, perRepository } from "./parallel.js";
import { headCommit } from "./pipeline.js";
import { afterMergeChecks } from "./prActions.js";
import { loadTeam } from "./team.js";
import { reviewersOf } from "./prList.js";
import { isBranchPr, samePrRepositoryIds } from "./prRef.js";
import type { SetInfo } from "./setInfo.js";
import { getStatus } from "./status.js";

/** Only facts from this status read. An unread PR list is different from an empty one. */
export interface DeliverySnapshot {
  client: AdoClient;
  read: boolean;
  listed?: PullRequest;
  detail?: PullRequest;
  sourceHead?: string;
  checksRead: boolean;
  threadsRead: boolean;
}

async function verifiedDetail(s: DeliverySnapshot, branch: string) {
  const p = s.listed;
  if (!p || (p.status !== "active" && p.status !== "completed")) return;
  const pr = s.detail ?? await getPr(s.client, p.pullRequestId).catch(() => undefined);
  if (!pr || p.pullRequestId !== pr.pullRequestId || !isBranchPr(s.client, pr, branchRef(branch), p.status)
      || (p.sourceRefName && p.sourceRefName !== pr.sourceRefName) || (p.targetRefName && p.targetRefName !== pr.targetRefName)
      || !samePrRepositoryIds(p, pr, true)) return;
  return pr;
}

/** One actionable next check from this read. It never grants permission to push, approve or complete a PR. */
export function deliveryNext(r: {
  changed: number; remote: string; prState: string; checks: string | null; openThreads: number | null;
  pr: { matchesHead: boolean | null; summaryMismatch: boolean; criteria: { proven: number; total: number } | null } | null;
}, reviewers?: { vote: number; required: boolean }[]) {
  const author = (action: string) => ({ who: "author", action });
  const unknown = (action: string) => ({ who: "unknown", action });
  if (r.changed) return author("check local changes");
  if (r.prState === "ambiguous" || r.prState === "unknown") return unknown("verify the PR for this branch");
  if (r.prState === "completed" && r.pr?.matchesHead) return { who: "owner", action: "check deployment and acceptance after merge" };
  if (r.remote === "unknown") return unknown("verify the remote branch");
  if (r.remote === "different") return author("compare local and remote commits");
  if (r.prState === "none") return author("check whether a PR was requested");
  if (!r.pr?.matchesHead) return unknown("verify the source commit");
  if (r.checks === "red" || r.checks === "partial") return author("inspect failed or partial checks");
  if (r.openThreads) return author("review open threads");
  if (reviewers?.some(v => v.vote < 0)) return author("review requested changes");
  if (r.openThreads === null) return unknown("check unread review threads");
  const criteria = r.pr.criteria;
  if (r.pr.summaryMismatch || (criteria && criteria.proven < criteria.total)) return author("check missing or inconsistent PR evidence");
  if (r.checks === "running") return { who: "pipeline", action: "wait for checks" };
  if (r.checks !== "green") return unknown("verify the run for this revision");
  if (r.prState === "draft") return author("check whether the draft is ready");
  if (!reviewers) return unknown("check required reviewer votes");
  if (reviewers.some(v => v.required && v.vote === 0)) return { who: "reviewer", action: "await required review" };
  return { who: "owner", action: "confirm remaining policies and merge decision" };
}

/** One live snapshot per checkout. A clean working tree, a pushed commit and a PR with that commit are separate facts. */
async function delivery(ctx: Ctx, expected?: string) {
  let local!: RepoState;
  let snap!: DeliverySnapshot;
  const status = await getStatus(ctx, { omitStoryDetails: true, onLocal: git => { local = git; }, onDelivery: s => { snap = s; } });
  const { branch, repo, changed, activePrIds } = status;
  if (expected && shortBranch(expected) !== branch) throw new DpekError(`expected branch ${expected}, found ${branch}`);
  const online = status.signedIn && status.reachable !== false;
  const [detail, origin] = await Promise.all([
    online ? verifiedDetail(snap, branch) : undefined,
    online ? snap.sourceHead ?? headCommit(snap.client, { source: branch }) : undefined,
  ]);
  const head = local.head;
  if (freshBranchRef(local.root) !== branchRef(branch) || head !== freshRefSha(local.root, "HEAD"))
    throw new DpekError("the checkout moved during the read. Run status again");
  const remote = !origin || !head ? "unknown" : origin === head ? "matches" : "different";
  const prState = activePrIds ? "ambiguous" : detail ? detail.status === "completed" ? "completed" : detail.isDraft ? "draft" : "active"
    : !snap.read || snap.listed ? "unknown" : "none";
  const source = detail?.lastMergeSourceCommit?.commitId;
  const description = detail?.description ?? "";
  const criteria = criteriaCount(description) ?? null;
  const summary = /^\*\*(\d+)\/(\d+) (?:acceptance criteria proven|acceptatiecriteria bewezen)\*\*$/i.exec(countLineOf(description).line);
  const summaryMismatch = !!(criteria && summary && (Number(summary[1]) !== criteria.proven || Number(summary[2]) !== criteria.total));
  const pr = detail ? {
    id: detail.pullRequestId, target: shortBranch(detail.targetRefName), url: snap.client.prUrl(detail.pullRequestId),
    source: source ?? null, matchesHead: head && source ? head === source : null,
    criteria, summaryMismatch, afterMergeOpen: afterMergeChecks(description, loadTeam(ctx.cwd)).open,
  } : null;
  const active = prState === "active" || prState === "draft";
  const openThreads = active && snap.threadsRead ? status.openThreads : null;
  const checks = active && snap.checksRead ? status.checks : null;
  const remaining = [
    ...(changed ? [`${changed} uncommitted`] : []),
    ...(remote === "matches" ? [] : [remote === "different" ? "remote branch differs" : "remote branch unverified"]),
    ...(prState === "unknown" ? ["PR unverified"] : activePrIds ? [`multiple PRs (${activePrIds.map(id => "!" + id).join(", ")})`] : []),
    ...(pr && !pr.matchesHead ? [pr.matchesHead === false ? "PR source differs from local HEAD" : "PR source unverified"] : []),
    ...(summaryMismatch ? [`PR summary ${summary![1]}/${summary![2]} differs from table ${criteria!.proven}/${criteria!.total}`] : []),
    ...(active && criteria && criteria.proven < criteria.total ? [`${criteria.total - criteria.proven} not proven in PR table`] : []),
    ...(active && openThreads !== 0 ? [openThreads === null ? "threads unverified" : `${openThreads} open thread(s)`] : []),
    ...(active && !checks ? ["checks unverified"] : []),
  ];
  const row = { repo, branch, head: head ?? null, changed, remote, remoteHead: origin ?? null, prState, pr, activePrIds, checks, openThreads, remaining };
  const votes = detail && "reviewers" in detail && Array.isArray(detail.reviewers) ? reviewersOf({ reviewers: detail.reviewers }) : undefined;
  return { ...row, next: deliveryNext(row, votes) };
}

function formatDelivery(r: Awaited<ReturnType<typeof delivery>>) {
  const pr = r.pr;
  const evidence = pr?.criteria;
  return [
    `${r.repo} @ ${r.branch} ${r.head?.slice(0, 8) ?? "?"}`,
    `remote ${r.remote}`,
    pr ? `!${pr.id} ${r.prState} -> ${pr.target}` : `PR ${r.prState}`,
    ...(r.checks ? [`CI ${r.checks}`] : []),
    ...(pr ? [evidence ? `PR table ${evidence.proven}/${evidence.total} proven` : "PR table unknown"] : []),
    ...(pr && pr.afterMergeOpen !== null ? [`${pr.afterMergeOpen} open in post-merge list (dpek pr show --pr ${pr.id} --after-merge)`] : []),
    ...r.remaining,
    `next: ${r.next.who} · ${r.next.action}`,
    ...(pr ? [pr.url] : []),
  ].join(" | ");
}

export async function showDelivery(ctx: Ctx, json: boolean, dirs: { name: string; dir: string }[], set?: SetInfo, story?: number) {
  const repos = await perRepository(dirs, d => d.dir, parallelRepos(ctx.env), async (d, i) => {
    try {
      return await withLiveReads(() => delivery({ ...ctx, cwd: d.dir, allRepos: {} }, set?.repos[i]?.branch));
    } catch (e) {
      // A Git diagnostic can contain credentials. Only name the checkout and known scope failures.
      const msg = (e as Error).message;
      return { repo: d.name, error: /^(expected branch |the checkout moved )/.test(msg) ? msg : "could not read this checkout. Check git status and the Azure DevOps remote" };
    }
  });
  const notes = set && set.total !== dirs.length ? [`Missing ${set.total - dirs.length} checkout(s). Check dpek worktree list.`] : [];
  if (json) ctx.out(JSON.stringify({ command: "status", mode: "delivery", story, repos, notes }));
  else {
    for (const r of repos) ctx.out("error" in r ? `${r.repo}: ${r.error}` : formatDelivery(r));
    for (const note of notes) ctx.out(note);
  }
  if (notes.length || !repos.length || repos.some(r => "error" in r)) throw new DpekError("incomplete delivery overview. Check the per-repository results");
}
