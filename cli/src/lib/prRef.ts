import { AdoClient, findActivePr, getPr, parseRemote, type AdoRemote, type PullRequest } from "./ado.js";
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

/** The repository and number a full pull request link names; undefined for a bare number (or a link without a repository). */
export function prLinkOf(ref: string | undefined): { remote: AdoRemote; id: number } | undefined {
  const m = /^(https?:\/\/.+?\/_git\/[^/?#]+)\/pullrequest\/(\d+)/i.exec(String(ref ?? "").trim());
  if (!m) return undefined;
  try {
    return { remote: parseRemote(m[1]), id: Number(m[2]) };
  } catch {
    return undefined;
  }
}

/** A monitoring target must name the exact PR path. Never reduce a malformed link to a local number. */
export function monitoringPrLink(ref: string) {
  const link = prLinkOf(ref);
  if (!link || !Number.isSafeInteger(link.id) || link.id <= 0) return undefined;
  try {
    if (/\/pullrequest\/\d+\/?$/i.test(new URL(ref.trim()).pathname)) return link;
  } catch { /* malformed URL */ }
  return undefined;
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
export const getPrIn = (place: Pick<PrPlace, "client" | "linked">, id: number): Promise<PullRequest> => inPlace(place, id, () => getPr(place.client, id));
