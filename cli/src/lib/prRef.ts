import { AdoClient, findActivePr, getPr, parseRemote, shortBranch, type AdoRemote, type PullRequest } from "./ado.js";
import { makeAuth } from "./auth.js";
import { repoClient, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { currentBranch, repoRoot } from "./git.js";

/**
 * Which repository a pull request reference means. A bare number is a PR of the repository of the current folder. A full link
 * names its own organisation, project and repository: the client is built from the link, so `dpek pr show|explain|checks|
 * abandon|requeue --pr <link>` and `dpek comments get|reply --pr <link>` work for a PR of any repository, from any folder
 * (`pr abandon --pr N` gave a 404 for a PR of another repository, and the agent went to `az`).
 */

/** The exact repository and positive number of a full Azure DevOps PR link. */
export function prLinkOf(ref: string | undefined): { remote: AdoRemote; id: number } | undefined {
  const value = ref?.trim();
  if (!value || !/^https?:\/\//i.test(value)) return undefined;
  try {
    const url = new URL(value);
    const m = /^(.*\/_git\/[^/]+)\/pullrequest\/(\d+)\/?$/i.exec(url.pathname);
    if (!m) return undefined;
    const id = Number(m[2]);
    if (Number.isSafeInteger(id) && id > 0) return { remote: parseRemote(url.origin + m[1]), id };
  } catch { /* malformed or unsupported Azure DevOps URL */ }
  return undefined;
}

/** Monitoring also requires the exact linked repository and PR number. */
export const monitoringPrLink = prLinkOf;

export function parsePrRef(ref: string): number {
  const link = prLinkOf(ref);
  if (link) return link.id;
  const number = /^!?(\d+)$/.exec(ref.trim());
  const id = Number(number?.[1]);
  if (Number.isSafeInteger(id) && id > 0) return id;
  throw new DpekError("pass a pull request number or a full Azure DevOps pull request URL");
}

/** These commands use the checkout for rules, review files or other local state. */
export function prIdIn(client: AdoClient, ref: string): number {
  const link = prLinkOf(ref);
  if (!link) return parsePrRef(ref);
  const own = client.remote;
  const different = (["org", "project", "repo"] as const).some((key) => link.remote[key].toLowerCase() !== own[key].toLowerCase());
  if (different) {
    const { remote, id } = link;
    const label = (name: string) => name.replace(/[\u0000-\u001f\u007f]/g, " ");
    const repo = label(remote.repo);
    const org = remote.org.toLowerCase() === own.org.toLowerCase() ? "" : `, organisation ${label(remote.org)}`;
    const canonical = `${remote.orgUrl}/${encodeURIComponent(remote.project)}/_git/${encodeURIComponent(remote.repo)}/pullrequest/${id}`;
    throw new DpekError(`PR !${id} is in repository '${repo}' (project ${label(remote.project)}${org}), not in '${label(own.repo)}' of this folder: run this command in a clone of '${repo}' (to read it from here: dpek pr show --pr ${canonical})`);
  }
  return link.id;
}

/** Keep a mismatched detail response from silently replacing the requested number. */
export async function getRequestedPr(client: AdoClient, id: number, rawDescription = false): Promise<PullRequest> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new DpekError("expected a positive pull request number");
  const pr = await getPr(client, id, rawDescription);
  if (pr?.pullRequestId !== id) throw new DpekError(`Azure DevOps did not return PR !${id}: nothing changed`);
  return pr;
}

/** Compare only like identifiers. Verification needs a positive match even if the service omits names. */
export function matchesPrRepository(client: AdoClient, pr: PullRequest, requireMatch = false): boolean {
  const matches = (value: string, metadata?: { id?: string; name?: string }): boolean => {
    const byId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
    const known = byId ? metadata?.id : metadata?.name;
    return typeof known === "string" && known ? known.toLowerCase() === value.toLowerCase() : !requireMatch;
  };
  return matches(client.remote.repo, pr.repository) && matches(client.remote.project, pr.repository?.project);
}

const isForkPr = (pr: PullRequest) => !!(pr as PullRequest & { forkSource?: unknown }).forkSource;
const unverifiedBranchPr = (source: string) =>
  new DpekError(`cannot verify the active PR for '${shortBranch(source)}'; pass --pr <number|url>: nothing written`);

/** A branch alone identifies a PR only when the complete active list has exactly one match. */
export async function uniqueActiveBranchPr(client: AdoClient, source: string): Promise<PullRequest | undefined> {
  const branch = shortBranch(source);
  let selected: PullRequest | undefined;
  let token: string | null = null;
  const seen = new Set<string>();
  for (let page = 0; page < 10; page++) {
    const { data, headers }: { data: { value?: PullRequest[] }; headers: Headers } = await client.request("GET", `${client.repoPath()}/pullrequests`, { query: {
      "searchCriteria.sourceRefName": source, "searchCriteria.status": "active",
      ...(token ? { continuationToken: token } : {}),
    } });
    if (!Array.isArray(data?.value)) throw unverifiedBranchPr(source);
    for (const pr of data.value) {
      if (!pr || !Number.isSafeInteger(pr.pullRequestId) || pr.pullRequestId <= 0 ||
          pr.status !== "active" || pr.sourceRefName !== source || typeof pr.targetRefName !== "string" ||
          !pr.targetRefName.startsWith("refs/heads/") || pr.targetRefName.length <= "refs/heads/".length ||
          isForkPr(pr) || !matchesPrRepository(client, pr)) throw unverifiedBranchPr(source);
      if (selected) throw new DpekError(`more than one active pull request for '${branch}'; pass --pr <number|url>: nothing written`);
      selected = pr;
    }
    token = headers.get("x-ms-continuationtoken");
    if (!token) break;
    if (seen.has(token)) throw unverifiedBranchPr(source);
    seen.add(token);
  }
  if (token) throw unverifiedBranchPr(source);
  return selected;
}

/** Check the detail against the selection before taking an implicit action on behalf of this branch. */
export async function verifiedBranchPr(client: AdoClient, selected: PullRequest, source: string, rawDescription = false): Promise<PullRequest> {
  const pr = await getRequestedPr(client, selected.pullRequestId, rawDescription);
  if (pr.status !== "active" || pr.sourceRefName !== source || pr.targetRefName !== selected.targetRefName)
    throw new DpekError(`PR !${pr.pullRequestId} changed state or branches; inspect it and pass --pr <number|url>: nothing written`);
  const changedId = (listed?: string, detailed?: string) =>
    listed && detailed && listed.toLowerCase() !== detailed.toLowerCase();
  if (isForkPr(pr) || changedId(selected.repository?.id, pr.repository?.id) ||
      changedId(selected.repository?.project?.id, pr.repository?.project?.id) || !matchesPrRepository(client, pr)) throw unverifiedBranchPr(source);
  return pr;
}

export interface PrPlace {
  client: AdoClient;
  /** the repository of the current folder; undefined outside a repository (only possible with a link) */
  root?: string;
  /** the reference was a full link: the client is the link's repository */
  linked: boolean;
}

/** The client for a pull request reference: the link's repository, else the repository of the current folder. */
export function prClient(ctx: Ctx, ref?: string): PrPlace {
  const link = prLinkOf(ref);
  if (!link) return { ...repoClient(ctx), linked: false };
  let root: string | undefined;
  try {
    root = repoRoot(ctx.cwd);
  } catch {
    root = undefined; // a link needs no repository here
  }
  const auth = makeAuth({ env: ctx.env, exec: ctx.exec, cacheFile: ctx.tokenCache });
  return { client: new AdoClient(link.remote, auth, ctx.fetch), root, linked: true };
}

const notFound = (e: unknown): boolean => /\(404\)/.test((e as Error)?.message ?? "");

/** A 404 for a bare number: the PR is not in this repository, and the message says how to name one that is elsewhere. */
export function notHereError(client: AdoClient, id: number): DpekError {
  return new DpekError(`PR !${id} is not in repository '${client.remote.repo}' (project ${client.remote.project}): pass the PR's link when it is in another repository (--pr <the full pull request link>)`);
}

/** Runs a read or write of one PR; a 404 on a bare number becomes the message above (a link's 404 stays as it is). */
export async function inPlace<T>(place: Pick<PrPlace, "client" | "linked">, id: number, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!place.linked && notFound(e)) throw notHereError(place.client, id);
    throw e;
  }
}

/** The reference given, else the open pull request of the current branch (its number), as `pr explain` and `pr update` find it. */
export async function prRefOrBranch(ctx: Ctx, ref: string | undefined): Promise<string> {
  if (ref) return ref;
  const { root, client } = repoClient(ctx);
  const branch = currentBranch(root);
  const pr = await findActivePr(client, branch);
  if (!pr) throw new DpekError(`no open pull request for branch '${branch}': pass --pr <number or link>`);
  return String(pr.pullRequestId);
}

/** The pull request of a reference, read from the place the reference means. */
export const getPrIn = (place: Pick<PrPlace, "client" | "linked">, id: number): Promise<PullRequest> => inPlace(place, id, () => getRequestedPr(place.client, id));
