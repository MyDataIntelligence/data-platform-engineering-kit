import { AdoWriteUncertain, type AdoClient, type PullRequest } from "./ado.js";
import { setAdoCacheMode } from "./adoCache.js";
import { DpekError } from "./errors.js";

export interface PrCreateRequest {
  sourceRefName: string;
  targetRefName: string;
  title: string;
  description: string;
  isDraft: boolean;
  workItemRefs?: { id: string }[];
}

interface RepoIdentity {
  id?: string;
  name?: string;
  project?: { id?: string; name?: string };
}
type FullPr = PullRequest & { repository?: RepoIdentity; forkSource?: unknown };
const validId = (id: unknown): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0;
const validSha = (sha: unknown): sha is string => typeof sha === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha) && !/^0+$/.test(sha);
const same = (a: unknown, b: unknown): boolean => typeof a === "string" && a.length > 0 && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

/** List only this source, target and active state. Follow continuation tokens; an incomplete or malformed list cannot
 * prove uniqueness. Do not use findActivePr: its first result is useful for normal work, not for recovering a write. */
async function activeIds(client: AdoClient, expected: PrCreateRequest): Promise<number[]> {
  const ids = new Set<number>();
  const seen = new Set<string>();
  let token: string | undefined;
  for (let page = 0; page < 10; page++) {
    const { data, headers } = await client.request<{ value?: PullRequest[] }>("GET", `${client.repoPath()}/pullrequests`, { query: {
      "searchCriteria.sourceRefName": expected.sourceRefName,
      "searchCriteria.targetRefName": expected.targetRefName,
      "searchCriteria.status": "active",
      ...(token ? { continuationToken: token } : {}),
    } });
    if (!Array.isArray(data?.value)) throw new Error("the active pull request list was not complete");
    for (const pr of data.value) {
      // A server-side filter is useful, but a response still has to identify its actual source, target and status.
      if (!pr || typeof pr.sourceRefName !== "string" || typeof pr.targetRefName !== "string" || typeof pr.status !== "string") throw new Error("an active pull request list entry lacked its source, target or status");
      if (pr.sourceRefName !== expected.sourceRefName || pr.targetRefName !== expected.targetRefName || pr.status !== "active") continue;
      if (!validId(pr.pullRequestId)) throw new Error("an active pull request list entry lacked its id");
      ids.add(pr.pullRequestId);
      if (ids.size > 1) return [...ids]; // already disproven
    }
    token = headers.get("x-ms-continuationtoken") ?? undefined;
    if (!token) return [...ids];
    if (seen.has(token)) break;
    seen.add(token);
  }
  throw new Error("the active pull request list could not be read whole");
}

async function repositoryMatches(client: AdoClient, detail: FullPr): Promise<boolean> {
  const found = detail.repository;
  if (!found || detail.forkSource) return false;
  // The PR detail must belong to the canonical repository and project selected by the original request, rather than a
  // similarly named repository or different target. Names alone are insufficient when an id can be resolved.
  if (!found.id || !found.project?.id) return false;
  const wanted = await client.get<RepoIdentity>(client.repoPath());
  return same(found.id, wanted?.id) && same(found.project.id, wanted?.project?.id);
}

function inspectActive(client: AdoClient, expected: PrCreateRequest): string {
  const { repo } = client.remote;
  const { sourceRefName, targetRefName } = expected;
  // Unknown branch text must not become executable shell syntax. Give a
  // manual inspection route when a value cannot be copied across shells.
  const simple = (value: string) => /^[\p{L}\p{N}._][\p{L}\p{N}._/@+ #()-]*$/u.test(value);
  const lookup = [repo, sourceRefName, targetRefName].every(simple)
    ? `In the original checkout inspect dpek pr list --status active --repo "${repo}" --branch "${sourceRefName}" --fresh --json and check the target ${targetRefName}`
    : "In Azure DevOps inspect the original repository, source and target branches";
  return lookup + ". An empty list does not prove that the create failed";
}

function recoveryFailure(client: AdoClient, expected: PrCreateRequest, reason: string, status?: number, id?: number): DpekError {
  const inspect = id ? `PR !${id}: ${client.prUrl(id)}; inspect with dpek pr show --pr ${id} --json --fresh` : inspectActive(client, expected);
  return new DpekError(`PR create response was uncertain${status ? ` (HTTP ${status})` : ""}; ${reason}. ${inspect}. No further create request was sent after the uncertain response. Check the existing server state before repeating a creation or changing anything.`);
}

/**
 * After a new PR POST got an ambiguous response, check the exact requested state, exclusively with GETs. A missing
 * response alone does not mean the PR was created. Even its existence is insufficient without matching detail, source
 * commit and required story links. The caller deliberately does not run any post-create writes after recovery.
 */
export async function recoverCreatedPr(client: AdoClient, error: AdoWriteUncertain, expected: PrCreateRequest, head: string | undefined): Promise<PullRequest> {
  if (error.method !== "POST" || error.path !== `${client.repoPath()}/pullrequests`) throw error;
  // The recovery proves what exists now, including canonical repository identity. The CLI resets its read-cache mode
  // when this exceptional command completes.
  setAdoCacheMode("off");
  let ids: number[];
  try { ids = await activeIds(client, expected); }
  catch {
    throw recoveryFailure(client, expected, "the active pull requests could not be verified", error.status);
  }
  if (ids.length !== 1) throw recoveryFailure(client, expected, ids.length ? "more than one active pull request has the requested source and target" : "no matching active pull request is visible yet", error.status);
  const id = ids[0];
  const fail = (reason: string): never => { throw recoveryFailure(client, expected, reason, error.status, id); };
  let detail: FullPr;
  try { detail = await client.get<FullPr>(`${client.repoPath()}/pullrequests/${id}`); }
  catch { return fail("the pull request detail could not be read"); }
  if (!detail || detail.pullRequestId !== id || detail.status !== "active" || detail.sourceRefName !== expected.sourceRefName || detail.targetRefName !== expected.targetRefName) return fail("the active pull request's id, status or branches do not match");
  let rightRepo: boolean;
  try { rightRepo = await repositoryMatches(client, detail); }
  catch { return fail("the repository identity could not be verified"); }
  if (!rightRepo) return fail("the pull request's repository or project does not match");
  if (detail.title !== expected.title || detail.description !== expected.description || detail.isDraft !== expected.isDraft) return fail("the pull request title, description or draft state does not match");
  if (!validSha(head)) return fail("the commit intended for publication could not be established");
  if (detail.lastMergeSourceCommit && !same(detail.lastMergeSourceCommit.commitId, head)) return fail("the pull request identifies a different source commit");
  if (expected.workItemRefs?.length) {
    let linked: { id?: string | number }[];
    try { linked = await client.list<{ id?: string | number }>(`${client.repoPath()}/pullRequests/${id}/workitems`); }
    catch { return fail("the required story links could not be read"); }
    const ids = new Set(linked.filter((r) => typeof r?.id === "string" || validId(r?.id)).map((r) => String(r.id)));
    const missing = expected.workItemRefs.filter((r) => !ids.has(r.id)).map((r) => r.id);
    if (missing.length) return fail(`the required story link is missing (after verifying PR !${id}, link AB#${missing.join(", AB#")} to that PR)`);
  }
  // The PR source is a ref, and a newly created PR may not have computed lastMergeSourceCommit yet. Verify that
  // exact ref in the server repository last; the remote branch must still be at the intended commit.
  let refs: { name?: string; objectId?: string }[];
  try {
    refs = await client.list<{ name?: string; objectId?: string }>(`${client.repoPath()}/refs`, { filter: expected.sourceRefName.replace(/^refs\//, "") });
  } catch { return fail("the pushed source ref could not be read"); }
  const exact = refs.filter((r) => r?.name === expected.sourceRefName);
  if (exact.length !== 1 || !same(exact[0].objectId, head)) return fail("the pushed source ref does not equal the intended commit");
  return detail;
}

/** State the verified PR and what cannot have been completed, without turning a partial effect into success. */
export function incompleteRecoveredPr(client: AdoClient, id: number, pending: string[]): DpekError {
  return new DpekError(`PR !${id} exists with the requested fields and commit: ${client.prUrl(id)}. Still open: ${pending.join("; ")}. No additional write was sent after the uncertain create response. Inspect dpek pr show --pr ${id} --json --fresh and finish only the missing steps.`);
}
