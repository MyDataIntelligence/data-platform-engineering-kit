import { dpekMarks } from "./aihubMarks.js";
import { DpekError, PrSelectionError } from "./errors.js";
import { isRestWrite, summarizeBody, trace } from "./trace.js";
import { ADO_PARALLEL, limiter, type Limiter } from "./pool.js";
import { sawActivePr } from "./prTarget.js";
import { NOT_SIGNED_IN, tenantOfRefusal, type AuthProvider } from "./auth.js";

export type FetchFn = typeof fetch;

export interface AdoRemote {
  org: string;
  project: string;
  repo: string;
  /** e.g. https://dev.azure.com/ferron-org */
  orgUrl: string;
  /** an https remote on <org>.visualstudio.com: that host, under which git keeps its credential */
  host?: string;
}

export const uuidAddress = (s: string): boolean => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s);
export const validAzureId = (id: unknown): id is string =>
  typeof id === "string" && uuidAddress(id) && id !== "00000000-0000-0000-0000-000000000000";

/** Project-scoped reads may omit names. Never interpret a mismatched UUID as a display name. */
export function matchesAddress(address: string, id: string, ...names: (string | undefined)[]): boolean {
  if (typeof id !== "string" || !id || id !== id.trim() || !address || address !== address.trim()) return false;
  if (uuidAddress(id) && !validAzureId(id)) return false;
  if (uuidAddress(address)) return id.toLowerCase() === address.toLowerCase();
  return names.every(name => name === undefined || typeof name === "string" && name.toLowerCase() === address.toLowerCase());
}

export function parseRemote(url: string): AdoRemote {
  const u = url.trim();
  const dec = (s: string) => decodeURIComponent(s);
  const make = (org: string, project: string, repo: string, host?: string): AdoRemote => ({
    org: dec(org),
    project: dec(project),
    repo: dec(repo),
    orgUrl: `https://dev.azure.com/${encodeURIComponent(dec(org))}`,
    ...(host ? { host } : {}),
  });
  let m: RegExpExecArray | null;
  // SSH: git@ssh.dev.azure.com:v3/org/project/repo  |  org@vs-ssh.visualstudio.com:v3/org/project/repo
  if ((m = /^(?:ssh:\/\/)?[^@\s]+@(?:ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)[:/](?:v3\/)?([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(u))) {
    return make(m[1], m[2], m[3]);
  }
  // HTTPS dev.azure.com/org/project/_git/repo (optional user@)
  if ((m = /^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/?#]+?)(?:\.git)?\/?(?:[?#].*)?$/.exec(u))) {
    return make(m[1], m[2], m[3]);
  }
  // HTTPS org.visualstudio.com/[DefaultCollection/]project/_git/repo
  if ((m = /^https?:\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/?#]+?)(?:\.git)?\/?(?:[?#].*)?$/.exec(u))) {
    return make(m[1], m[2], m[3], `${m[1].toLowerCase()}.visualstudio.com`);
  }
  throw new DpekError(`remote '${u}' is not an Azure DevOps remote (dev.azure.com or visualstudio.com)`);
}

export const API_VERSION = "7.1";

export type { AuthProvider } from "./auth.js";
export type DevOpsService = "almsearch" | "feeds" | "vssps" | "vsrm" | "vsaex";
type Query = Record<string, string | number | boolean | undefined>;

/** Times a throttled request is tried again. */
const RETRIES = 3;

/** The time limit of one request: 30 s for a read, 120 s for a write, 10 minutes for a download (DPEK_HTTP_TIMEOUT_MS overrides all). */
const READ_MS = 30_000;
const WRITE_MS = 120_000;
const DOWNLOAD_MS = 600_000;
const limitFor = (method: string, fallback = method === "GET" ? READ_MS : WRITE_MS): number => {
  const v = Number(process.env.DPEK_HTTP_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const timedOut = (e: unknown): boolean => ["TimeoutError", "AbortError"].includes((e as Error)?.name);

/**
 * A request that got no answer, in one line that names the cause: the time limit, or why the host could not be reached
 * (fetch only says "fetch failed"; the reason is in its cause). Other errors pass as they are.
 */
function reachError(e: unknown, method: string, path: string, url: string, limitMs: number): Error {
  if (e instanceof DpekError) return e;
  const err = e as Error & { code?: string; cause?: { code?: string; message?: string } };
  const host = ((u) => { try { return new URL(u).host; } catch { return "Azure DevOps"; } })(url);
  const read = method === "GET";
  if (timedOut(e)) return new DpekError(`${host} did not answer within ${limitMs < 1000 ? `${limitMs} ms` : `${Math.round(limitMs / 1000)} s`} (${method} ${path.split("?")[0]}): network, VPN or proxy?${read ? " Nothing was changed" : " It is not known whether the change was made: check before running this again"}`);
  const code = err?.cause?.code ?? err?.code;
  const text = String(err?.message ?? e);
  if (code || /fetch failed|getaddrinfo|ENOTFOUND|ECONNRE|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(text)) {
    const why = code ?? (text === "fetch failed" ? err?.cause?.message ?? text : text);
    return new DpekError(`cannot reach ${host} (${why}): no network, VPN or proxy?${read ? " Nothing was changed" : ""}`);
  }
  return err instanceof Error ? err : new Error(text);
}

/** HTTP status from the response, independent of the service's free-form error body. */
export class AdoHttpError extends DpekError {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A reader may still use earlier, independent details when a later collection is partial. */
export class AdoIncompleteResponse extends DpekError {}

/**
 * A write was attempted, but the service's answer does not establish whether it took effect.
 * A caller may verify the effect by reading. This never authorizes sending the write again.
 */
export class AdoWriteUncertain extends DpekError {
  constructor(message: string, readonly method: string, readonly path: string, readonly status?: number) {
    super(message); // preserve the normal HTTP and transport diagnostic for callers without a recovery path
    this.name = "AdoWriteUncertain";
  }
}

const uncertainStatus = (status: number | undefined): boolean => status === undefined || status === 408 || status >= 500 || (status >= 200 && status < 300 && status !== 203);

/** The auth provider already succeeded before this boundary. Do not mark an explicit refusal (including 4xx input or
 * credentials) or a known read-only REST query as an uncertain mutation. */
function responseError(error: Error, method: string, path: string, status?: number): Error {
  return isRestWrite(method, path) && uncertainStatus(status) ? new AdoWriteUncertain(error.message, method, path, status) : error;
}

/** An error body for one line: the title of an HTML page (a proxy, a 500 page) instead of its markup. */
const plainBody = (body: string): string => (/<(!doctype|html|head|body)\b/i.test(body) ? (/<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1] ?? "an HTML page instead of an answer") : body).replace(/\s+/g, " ").trim();

export class AdoClient {
  /** The wait between throttled attempts (replaced in tests). */
  static sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

  constructor(
    readonly remote: AdoRemote,
    private readonly auth: AuthProvider,
    private readonly fetchFn: FetchFn = fetch,
    /** Other Azure DevOps hosts: https://<service>.dev.azure.com/<org>/... (search, feeds, identities). */
    private readonly service?: DevOpsService,
    /** A team of the project (work/ APIs live under <project>/<team>/_apis). */
    private readonly team?: string,
    /** Shared by the clients made from a limited one: at most that many requests at the same time. */
    private readonly gate?: Limiter,
  ) {}

  /** The same client, with at most `n` requests at the same time (shared by every client made from it): reads that run side by side stay polite. */
  limited(n = ADO_PARALLEL): AdoClient {
    return new AdoClient(this.remote, this.auth, this.fetchFn, this.service, this.team, limiter(n));
  }

  /** The same client in the context of a team (iterations, capacity, boards, backlogs). */
  forTeam(team: string): AdoClient {
    return new AdoClient(this.remote, this.auth, this.fetchFn, this.service, team, this.gate);
  }

  /** The same client against another Azure DevOps host (almsearch, feeds, vssps, ...). */
  forService(service: DevOpsService): AdoClient {
    return new AdoClient(this.remote, this.auth, this.fetchFn, service, this.team, this.gate);
  }

  /** The same client for another repository of the project (--repo). */
  forRepo(repo: string): AdoClient {
    return new AdoClient({ ...this.remote, repo }, this.auth, this.fetchFn, this.service, this.team, this.gate);
  }

  /** The same client for another project of the organisation (--project). */
  forProject(project: string): AdoClient {
    return new AdoClient({ ...this.remote, project }, this.auth, this.fetchFn, this.service, this.team, this.gate);
  }

  /** Resolves when a credential is available (PAT, az or git credential); throws the sign-in message otherwise. Makes no request. */
  async signIn(): Promise<void> {
    this.auth.org?.(this.remote.org, this.remote);
    await this.auth();
  }

  repoPath(): string {
    return `git/repositories/${encodeURIComponent(this.remote.repo)}`;
  }

  prUrl(id: number): string {
    const r = this.remote;
    return `${r.orgUrl}/${encodeURIComponent(r.project)}/_git/${encodeURIComponent(r.repo)}/pullrequest/${id}`;
  }

  private url(path: string, query: Query = {}, orgLevel = false): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined) q.set(k, String(v));
    if (!q.has("api-version")) q.set("api-version", API_VERSION); // preview endpoints pass their own, e.g. 7.1-preview.1
    const base = this.service ? this.remote.orgUrl.replace("https://dev.azure.com/", `https://${this.service}.dev.azure.com/`) : this.remote.orgUrl;
    return `${base}/${orgLevel ? "" : `${encodeURIComponent(this.remote.project)}/${this.team ? `${encodeURIComponent(this.team)}/` : ""}`}_apis/${path}?${q.toString()}`;
  }

  async request<T = any>(
    method: string,
    path: string,
    opts: { query?: Query; body?: unknown; raw?: boolean; orgLevel?: boolean; contentType?: string; rawBody?: Uint8Array; headers?: Record<string, string>; cache?: "no-store"; requireComplete?: boolean | "page"; omitRawErrors?: boolean } = {},
  ): Promise<{ data: T; headers: Headers }> {
    const fullUrl = this.url(path, opts.query, opts.orgLevel);
    const bodyText = opts.rawBody !== undefined ? `${opts.rawBody.length} bytes` : summarizeBody(opts.body);
    if (trace.dryRun && isRestWrite(method, path)) {
      trace.plan(`would ${method} ${fullUrl}${bodyText ? `   body ${bodyText}` : ""}`);
      return { data: {} as T, headers: new Headers() };
    }
    if (trace.verbose) trace.log(`+ ${method} ${fullUrl}${bodyText ? `   body ${bodyText}` : ""}`);
    this.auth.org?.(this.remote.org, this.remote);
    let auth = await this.auth();
    const limit = limitFor(method);
    // A caller-side serialization failure happens before fetch, so it is not an uncertain write.
    const requestBody = opts.rawBody !== undefined ? (opts.rawBody as unknown as BodyInit) : opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const sendOnce = () => this.fetchFn(fullUrl, {
      signal: AbortSignal.timeout(limit),
      method,
      ...(opts.cache ? { cache: opts.cache } : {}),
      headers: {
        Authorization: auth,
        Accept: opts.raw ? "text/plain" : "application/json",
        ...(opts.body !== undefined || opts.rawBody !== undefined
          ? { "Content-Type": opts.contentType ?? "application/json; charset=utf-8" }
          : {}),
        ...(opts.headers ?? {}),
      },
      body: requestBody,
    });
    // no answer within the time limit: a read is tried once more (a write is not: it may have arrived); then, and when
    // the host cannot be reached at all, one line that names the cause instead of "fetch failed" or a silent wait
    const send = async (): Promise<Response> => {
      try {
        return await sendOnce();
      } catch (e) {
        if (!(method === "GET" && timedOut(e))) throw responseError(reachError(e, method, path, fullUrl, limit), method, path);
        if (trace.verbose) trace.log("  -> no answer in time, again");
        return sendOnce().catch((e2) => {
          throw reachError(e2, method, path, fullUrl, limit);
        });
      }
    };
    // throttled (429, or 503 on a read): wait as Retry-After says (else 1, 2, 4 s; at most 30 s) and try again, three times
    const go = this.gate ?? ((fn: () => Promise<Response>) => fn());
    let res = await go(send);
    for (let attempt = 0; attempt < RETRIES && (res.status === 429 || (res.status === 503 && method === "GET")); attempt++) {
      const after = Number(res.headers.get("retry-after"));
      await AdoClient.sleep(Math.min(30_000, Number.isFinite(after) && after > 0 ? after * 1000 : 1000 * 2 ** attempt));
      if (trace.verbose) trace.log(`  -> ${res.status}, again`);
      res = await go(send);
    }
    // refused, and the organisation names an Entra tenant that az's default sign-in is not of: a new token of the same
    // sign-in cannot help; az's sign-in of that tenant (another account, or the same one as a guest there), once
    let switched = false;
    if (res.status === 401 || res.status === 203) {
      const tenant = tenantOfRefusal(res.headers);
      if (tenant && this.auth.tenant?.(tenant)) {
        if (trace.verbose) trace.log(`  -> ${res.status}, the az sign-in of tenant ${tenant}, again`);
        switched = true;
        auth = await this.auth();
        res = await go(send);
        if (res.status !== 401 && res.status !== 203) this.auth.accepted?.();
      }
    }
    // 401 in the middle of a long command (pipeline follow, wait): the az token ended or was revoked; a new one, once.
    // Azure DevOps answers an ended az token with 203 and its sign-in page (seen live), not only with 401.
    if (!switched && (res.status === 401 || res.status === 203) && this.auth.renew?.(auth)) {
      if (trace.verbose) trace.log(`  -> ${res.status}, a new token, again`);
      auth = await this.auth();
      res = await go(send);
    }
    const text = await res.text().catch((e) => {
      throw responseError(reachError(e, method, path, fullUrl, limit), method, path, res.status);
    });
    if (trace.verbose) trace.log(`  -> ${res.status}`);
    const ctype = res.headers.get("content-type") ?? "";
    // Azure DevOps answers a bad/missing credential with 203 + an HTML sign-in page.
    // A 200 HTML sign-in is a refusal when the page really says so. For an attempted write an unrelated gateway or
    // malformed HTML response is not evidence that the mutation failed; the JSON parser below marks it uncertain.
    const html = res.ok && !opts.raw && ctype.includes("text/html");
    if (res.status === 401 || res.status === 203 || (html && (!isRestWrite(method, path) || /sign[ -]?in|login\.microsoftonline\.com|_signin/i.test(text)))) {
      throw new DpekError(this.auth.advice?.() ?? NOT_SIGNED_IN);
    }
    // The paged reader consumes continuation tokens. Single-response evidence must be complete.
    // Multipart responses can omit Content-Range. Keep the HTTP status even when a log fragment is unsafe to quote.
    const partial = opts.requireComplete && (res.headers.has("content-range") ||
      (opts.requireComplete !== "page" && res.headers.has("x-ms-continuationtoken")) || /^multipart\//i.test(ctype));
    if (!res.ok) {
      const body = partial && opts.omitRawErrors ? "" : text;
      throw responseError(new AdoHttpError(httpMessage(res.status, body, method, path, opts.omitRawErrors), res.status), method, path, res.status);
    }
    if (opts.requireComplete && (res.status !== 200 || partial))
      throw new AdoIncompleteResponse("Azure DevOps did not return a complete response");
    if (opts.raw) return { data: text as unknown as T, headers: res.headers };
    if (!text) return { data: {} as T, headers: res.headers };
    try {
      return { data: JSON.parse(text) as T, headers: res.headers };
    } catch {
      // a proxy or sign-in page with status 200, or an answer cut off half-way
      if (opts.omitRawErrors) throw new DpekError("Azure DevOps did not return complete JSON");
      throw responseError(new DpekError(`Azure DevOps answered ${method} ${path.split("?")[0]} with something that is not JSON (${res.status}): ${plainBody(text).slice(0, 120)}`), method, path, res.status);
    }
  }

  get<T = any>(path: string, query?: Query): Promise<T> {
    return this.request<T>("GET", path, { query }).then((r) => r.data);
  }

  /** GET an organization-level endpoint (not under the project), such as connectionData (a preview API). */
  getOrg<T = any>(path: string, query?: Query): Promise<T> {
    return this.request<T>("GET", path, { query: { "api-version": "7.1-preview.1", ...query }, orgLevel: true }).then((r) => r.data);
  }

  /** GET a collection, following x-ms-continuationtoken. Callers that need to distinguish a partial
   * result can opt into onComplete, fired only for complete pages ending without a token. */
  async list<T = any>(path: string, query: Query = {}, onComplete?: () => void): Promise<T[]> {
    const out: T[] = [];
    const seen = onComplete && new Set<string>();
    let complete = true;
    let token: string | null = null;
    for (let i = 0; i < 100; i++) {
      const r: { data: { value?: T[]; count?: number; continuationToken?: string }; headers: Headers } = await this.request("GET", path, {
        query: { ...query, ...(token ? { continuationToken: token } : {}) },
        requireComplete: onComplete ? "page" : undefined,
      });
      if (seen && !Array.isArray(r.data?.value)) return out;
      if (seen && (r.data.continuationToken ||
          (r.data.count !== undefined && r.data.count !== r.data.value?.length))) complete = false;
      out.push(...(r.data.value ?? []));
      token = r.headers.get("x-ms-continuationtoken");
      if (!token || seen?.has(token)) break;
      seen?.add(token);
    }
    if (complete && token === null) onComplete?.();
    return out;
  }

  put<T = any>(path: string, body: unknown, query?: Query): Promise<T> {
    return this.request<T>("PUT", path, { body, query }).then((r) => r.data);
  }

  del<T = any>(path: string, query?: Query): Promise<T> {
    return this.request<T>("DELETE", path, { query }).then((r) => r.data);
  }

  post<T = any>(path: string, body: unknown, query?: Query): Promise<T> {
    return this.request<T>("POST", path, { body, query }).then((r) => r.data);
  }

  patch<T = any>(path: string, body: unknown, query?: Query): Promise<T> {
    return this.request<T>("PATCH", path, { body, query }).then((r) => r.data);
  }

  /** Work item writes need the JSON Patch media type. */
  jsonPatch<T = any>(method: "POST" | "PATCH", path: string, ops: unknown[], query?: Query): Promise<T> {
    return this.request<T>(method, path, { body: ops, query, contentType: "application/json-patch+json" }).then((r) => r.data);
  }

  workItemUrl(id: number): string {
    return `${this.remote.orgUrl}/${encodeURIComponent(this.remote.project)}/_workitems/edit/${id}`;
  }

  /** PUT/POST raw bytes (attachments). */
  sendBytes<T = any>(method: "PUT" | "POST", path: string, bytes: Uint8Array, query?: Query): Promise<T> {
    return this.request<T>(method, path, { rawBody: bytes, contentType: "application/octet-stream", query }).then((r) => r.data);
  }

  /** Download bytes from an absolute Azure DevOps URL (artifact zips); the same sign-in, capped at maxBytes. */
  async fetchBytes(fullUrl: string, maxBytes = 200 * 1024 * 1024): Promise<Uint8Array> {
    if (!/^https:\/\/([a-z0-9-]+\.)*(dev\.azure\.com|visualstudio\.com)\//i.test(fullUrl)) throw new DpekError(`refusing to download from ${fullUrl}: not an Azure DevOps address`);
    this.auth.org?.(this.remote.org, this.remote);
    const limit = limitFor("GET", DOWNLOAD_MS);
    const failed = (e: unknown): never => {
      throw reachError(e, "GET", new URL(fullUrl).pathname, fullUrl, limit);
    };
    const res = await this.fetchFn(fullUrl, { headers: { Authorization: await this.auth() }, signal: AbortSignal.timeout(limit) }).catch(failed);
    if (!res.ok) throw new DpekError(`download failed (${res.status})`);
    const buf = new Uint8Array(await res.arrayBuffer().catch(failed));
    if (buf.length > maxBytes) throw new DpekError(`the download is ${Math.round(buf.length / 1048576)} MB, more than the ${Math.round(maxBytes / 1048576)} MB limit`);
    return buf;
  }

  getText(path: string, query?: Query): Promise<string> {
    return this.request<string>("GET", path, { query, raw: true }).then((r) => r.data);
  }
}

function httpMessage(status: number, body: string, method: string, path: string, omitRaw = false): string {
  let detail = "";
  try {
    const j = JSON.parse(body) as { message?: string; customProperties?: { ValidationResults?: { result?: string; message?: string }[] } };
    detail = j.message ?? "";
    // e.g. queueing a build on a missing branch: the reason sits in customProperties, not in message.
    const why = (j.customProperties?.ValidationResults ?? []).map((v) => v.message).filter(Boolean).join("; ");
    if (why) detail = `${detail} ${why}`;
  } catch {
    if (!omitRaw) detail = plainBody(body).slice(0, 200);
  }
  detail = detail.replace(/\s+/g, " ").trim();
  const p = path.split("?")[0];
  if (status === 403) return `Azure DevOps denied access (403): your account needs access to this repository${detail ? ` (${detail})` : ""}`;
  if (status === 404) return `Azure DevOps: not found (404) for ${method} ${p}${detail ? `: ${detail}` : ""}`;
  return `Azure DevOps ${method} ${p} failed (${status})${detail ? `: ${detail}` : ""}`;
}

// ---- typed helpers -------------------------------------------------------

export interface PullRequest {
  pullRequestId: number;
  title: string;
  description?: string;
  status: string;
  isDraft?: boolean;
  sourceRefName: string;
  targetRefName: string;
  lastMergeSourceCommit?: { commitId: string };
  repository?: { id?: string; name?: string; project?: { id?: string; name?: string } };
}

export const branchRef = (b: string) => (b.startsWith("refs/") ? b : `refs/heads/${b}`);
export const shortBranch = (r: string) => r.replace(/^refs\/heads\//, "");

// Creation needs the complete list even with --target. A PR to a different target must
// still trigger the existing retargeting check when there is no exact match.
type BranchPrQuery = string | { preferTarget?: string; verify: (pr: PullRequest) => boolean };

/** A branch query must finish before the result can identify a single PR. In particular an
 * incomplete page is not evidence that the branch has no PR and it is safe to create one. */
export async function singleBranchPr(c: AdoClient, source: string, status: "active" | "abandoned", query?: BranchPrQuery): Promise<PullRequest | undefined> {
  const branch = shortBranch(source);
  const target = typeof query === "string" ? query : undefined;
  const creation = typeof query === "object" ? query : undefined;
  const preferred = creation?.preferTarget && branchRef(creation.preferTarget);
  const fail = (reason = `cannot verify the ${status} PR for '${branch}'`): never => {
    if (status === "active") sawActivePr(c, branch, undefined);
    throw new PrSelectionError(reason, creation
      ? "; inspect the branch PRs and select one unique --target or use dpek pr update --pr <number>"
      : "; pass --pr <number|url>");
  };
  const ambiguous = () => fail(`more than one ${status} pull request for '${branch}'`);
  let selected: PullRequest | undefined;
  let first: PullRequest | undefined;
  let count = 0;
  let token: string | null = null;
  const seen = new Set<string>();
  for (let page = 0; page < 10; page++) {
    const { data, headers }: { data: { value?: PullRequest[] }; headers: Headers } = await c.request("GET", `${c.repoPath()}/pullrequests`, { query: {
      "searchCriteria.sourceRefName": branchRef(source), "searchCriteria.status": status,
      ...(target ? { "searchCriteria.targetRefName": branchRef(target) } : {}),
      ...(token ? { continuationToken: token } : {}),
    } });
    if (!Array.isArray(data?.value)) return fail();
    for (const pr of data.value) {
      if (!pr || !Number.isSafeInteger(pr.pullRequestId) || pr.pullRequestId <= 0) return fail();
      if (creation && !creation.verify(pr)) return fail();
      first ??= pr;
      count++;
      if (preferred && preferred !== pr.targetRefName) continue;
      if (selected) return ambiguous();
      selected = pr;
    }
    token = headers.get("x-ms-continuationtoken");
    if (!token) return selected ?? (count > 1 ? ambiguous() : first);
    if (seen.has(token)) return fail();
    seen.add(token);
  }
  return fail();
}

export async function findActivePr(c: AdoClient, source: string, target?: BranchPrQuery): Promise<PullRequest | undefined> {
  const pr = await singleBranchPr(c, source, "active", target);
  // where this branch's pull request goes is remembered for the commands that work without a call (prTarget.ts); a search
  // narrowed to one target says nothing about a pull request to another target
  if (!target || typeof target === "object" || pr) sawActivePr(c, source, pr);
  return pr ? ownMarks(pr) : undefined;
}

export const getPr = (c: AdoClient, id: number, rawDescription = false) => c.get<PullRequest>(`${c.repoPath()}/pullrequests/${id}`).then((pr) => rawDescription ? pr : ownMarks(pr));

/** A pull request opened with aihub (Data Platform Engineering Kit's old name): its hidden markers are read as Data Platform Engineering Kit's own (aihubMarks.ts). */
const ownMarks = <T extends { description?: string }>(pr: T): T => (pr && typeof pr.description === "string" && pr.description.includes("aihub:") ? { ...pr, description: dpekMarks(pr.description) } : pr);

export async function repoDefaultBranch(c: AdoClient): Promise<string | undefined> {
  const r = await c.get<{ defaultBranch?: string }>(c.repoPath());
  return r.defaultBranch ? shortBranch(r.defaultBranch) : undefined;
}

/**
 * The work item with all fields and its links, read once per client and phase: `pr create` needed its title, its linked pull requests and
 * its acceptance criteria, and read it three times. A failed read is not kept.
 */
const fullItems = new WeakMap<AdoClient, Map<number, Promise<WorkItemFull>>>();

/** End one observation without changing the repository or credentials bound to the client. */
export function forgetWorkItem(c: AdoClient, id: number): void {
  fullItems.get(c)?.delete(id);
}

export interface WorkItemFull {
  rev?: number;
  fields?: Record<string, unknown>;
  relations?: { rel: string; url: string }[];
}
export function getWorkItemFull(c: AdoClient, id: number): Promise<WorkItemFull> {
  let items = fullItems.get(c);
  if (!items) fullItems.set(c, (items = new Map()));
  let p = items.get(id);
  if (!p) {
    p = c.get<WorkItemFull>(`wit/workitems/${id}`, { $expand: "relations" });
    items.set(id, p);
    p.catch(() => items!.delete(id));
  }
  return p;
}

export async function getWorkItemTitle(c: AdoClient, id: number): Promise<string | undefined> {
  try {
    const t = (await getWorkItemFull(c, id)).fields?.["System.Title"];
    return typeof t === "string" ? t : undefined;
  } catch {
    return undefined;
  }
}

/** PR ids in a work item's relations: its artifact links (vstfs:///Git/PullRequestId/<project>%2F<repo>%2F<id>). */
export function prIdsOf(relations: { rel: string; url: string }[] | undefined): number[] {
  const ids: number[] = [];
  for (const rel of relations ?? []) {
    if (rel.rel !== "ArtifactLink") continue;
    const m = /PullRequestId\/.*?(\d+)$/i.exec(decodeURIComponent(rel.url));
    if (m) ids.push(Number(m[1]));
  }
  return ids;
}

/**
 * The pull requests in a work item's relations with the project and repository their link names. A story can link a
 * pull request of another project: that one is read through its own project, not the story's.
 */
export function prLinksOf(relations: { rel: string; url: string }[] | undefined): { id: number; projectId?: string; repoId?: string }[] {
  const links: { id: number; projectId?: string; repoId?: string }[] = [];
  for (const rel of relations ?? []) {
    if (rel.rel !== "ArtifactLink") continue;
    const m = /PullRequestId\/(?:([^/]+)\/([^/]+)\/)?(\d+)$/i.exec(decodeURIComponent(rel.url));
    if (m) links.push({ id: Number(m[3]), ...(m[1] ? { projectId: m[1], repoId: m[2] } : {}) });
  }
  return links;
}

/** PR ids linked to a work item (prIdsOf); none when the work item cannot be read. */
export async function getWorkItemPrIds(c: AdoClient, id: number): Promise<number[]> {
  try {
    return prIdsOf((await getWorkItemFull(c, id)).relations);
  } catch {
    return [];
  }
}

/** A completed PR can no longer be edited (Azure DevOps refuses it); an abandoned one only after reactivation. */
export function closedPrLine(id: number, status: string | undefined): string | undefined {
  if (status === "completed") return `completed: Azure DevOps no longer lets its title or description change; a correction goes in a new PR (dpek pr create), nothing to confirm`;
  if (status === "abandoned") return `abandoned: reactivate it first to change it (dpek pr reactivate --pr ${id})`;
  return undefined;
}
