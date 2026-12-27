import type { AdoClient } from "./ado.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { cut, day, emit, encode, requireFlag, table, top, type Flags } from "./devops.js";

/** `dpek artifacts feeds|packages|versions`: Azure Artifacts feeds, read only (publishing belongs to the pipeline that builds the package). */
export const ARTIFACTS_USAGE = "dpek artifacts feeds | packages --feed F [--filter text] [--type npm|nuget|pypi|maven|upack] | versions --feed F --package NAME [--type T]";

interface Feed {
  id: string;
  name: string;
  project?: { name?: string };
  upstreamEnabled?: boolean;
}

/** Feeds live on feeds.dev.azure.com; project feeds under the project, organisation feeds without it. */
const host = (c: AdoClient) => c.forService("feeds");

interface FeedScope {
  feeds: Feed[];
  error?: string;
}

async function allFeeds(c: AdoClient): Promise<[FeedScope, FeedScope]> {
  const client = host(c);
  const scope = async (orgLevel: boolean): Promise<FeedScope> => {
    const feeds: Feed[] = [];
    const seen = new Set<string>();
    let token: string | null = null;
    try {
      for (let page = 0; page < 100; page++) {
        const { data, headers }: { data: { value?: Feed[] }; headers: Headers } = await client.request("GET", "packaging/feeds", {
          orgLevel, query: token ? { continuationToken: token } : undefined,
        });
        if (!Array.isArray(data.value) || data.value.some((f) => typeof f?.id !== "string" || typeof f?.name !== "string"))
          throw new DpekError("the feed list is incomplete");
        feeds.push(...data.value);
        token = headers.get("x-ms-continuationtoken");
        if (!token) return { feeds };
        if (seen.has(token)) break;
        seen.add(token);
      }
      throw new DpekError("the feed list is incomplete");
    } catch (e) {
      return { feeds: [], error: `could not read ${orgLevel ? "organisation" : "project"} feeds: ${(e as Error).message}` };
    }
  };
  return Promise.all([scope(true), scope(false)]);
}

export async function feeds(c: AdoClient, ctx: Ctx, v: Flags): Promise<void> {
  const [org, project] = await allFeeds(c);
  const byId = new Map<string, Feed>();
  [...org.feeds, ...project.feeds].forEach((f) => byId.set(f.id, f));
  const f = typeof v.filter === "string" ? v.filter.toLowerCase() : "";
  const rows = [...byId.values()].filter((x) => !f || x.name.toLowerCase().includes(f)).slice(0, top(v, 50));
  emit(
    ctx,
    v,
    rows.map((x) => ({ id: x.id, name: x.name, scope: x.project?.name ? "project" : "organisation", upstream: !!x.upstreamEnabled })),
    rows.length ? table([["feed", "scope", "upstream", "id"], ...rows.map((x) => [x.name, x.project?.name ? "project" : "organisation", x.upstreamEnabled ? "yes" : "", x.id])]) : "no feeds",
  );
  const error = [org.error, project.error].filter(Boolean).join("; ");
  if (error) throw new DpekError(error);
}

interface Pkg {
  id: string;
  name: string;
  protocolType?: string;
  versions?: { version?: string; isLatest?: boolean }[];
}

async function feedRef(c: AdoClient, v: Flags): Promise<{ id: string; name: string; org: boolean }> {
  const ref = requireFlag(v, "feed", "feed name or id");
  const [org, project] = await allFeeds(c);
  const exactId = (s: FeedScope) => s.feeds.find((f) => f.id.toLowerCase() === ref.toLowerCase());
  const byName = (s: FeedScope) => s.feeds.find((f) => f.name.toLowerCase() === ref.toLowerCase());
  const projectId = exactId(project);
  if (projectId) return { id: projectId.id, name: projectId.name, org: false };
  const orgId = exactId(org);
  if (orgId) {
    // The organisation listing can include a project-scoped feed. Never query it as an organisation feed.
    if (!orgId.project?.name) return { id: orgId.id, name: orgId.name, org: true };
  }
  const projectError = project.error && `${project.error}; use a verified feed id or retry once access is restored`;
  if (projectError) throw new DpekError(projectError);
  const projectName = byName(project);
  if (projectName) return { id: projectName.id, name: projectName.name, org: false };
  if (org.error) throw new DpekError(org.error);
  const orgName = byName(org);
  if (orgName && !orgName.project?.name) return { id: orgName.id, name: orgName.name, org: true };
  throw new DpekError(`feed '${ref}' not found (dpek artifacts feeds)`);
}

export async function packages(c: AdoClient, ctx: Ctx, v: Flags): Promise<void> {
  const feed = await feedRef(c, v);
  const query: Record<string, string | number | boolean> = { includeAllVersions: false, $top: top(v, 50) };
  if (typeof v.filter === "string") query.packageNameQuery = v.filter;
  if (typeof v.type === "string") query.protocolType = v.type;
  const r = await host(c).request<{ value?: Pkg[] }>("GET", `packaging/feeds/${encode(feed.id)}/packages`, { query, orgLevel: feed.org });
  const rows = (r.data.value ?? []).map((p) => ({ id: p.id, name: p.name, type: p.protocolType ?? "", latest: p.versions?.find((x) => x.isLatest)?.version ?? p.versions?.[0]?.version ?? "" }));
  emit(ctx, v, { feed: feed.name, packages: rows }, rows.length ? table([["package", "type", "latest"], ...rows.map((p) => [cut(p.name, 60), p.type, p.latest])]) : `feed ${feed.name} has no matching packages`);
}

export async function versions(c: AdoClient, ctx: Ctx, v: Flags): Promise<void> {
  const feed = await feedRef(c, v);
  const name = requireFlag(v, "package", "package name");
  const find = await host(c).request<{ value?: Pkg[] }>("GET", `packaging/feeds/${encode(feed.id)}/packages`, { query: { packageNameQuery: name, ...(typeof v.type === "string" ? { protocolType: v.type } : {}) }, orgLevel: feed.org });
  const pkg = (find.data.value ?? []).find((p) => p.name.toLowerCase() === name.toLowerCase());
  if (!pkg) throw new DpekError(`package '${name}' not found in feed ${feed.name}`);
  const r = await host(c).request<{ value?: { version?: string; isLatest?: boolean; isListed?: boolean; publishDate?: string; views?: { name?: string }[] }[] }>("GET", `packaging/Feeds/${encode(feed.id)}/Packages/${encode(pkg.id)}/versions`, { orgLevel: feed.org });
  const rows = (r.data.value ?? []).map((x) => ({ version: x.version ?? "", latest: !!x.isLatest, listed: x.isListed !== false, published: day(x.publishDate), views: (x.views ?? []).map((w) => w.name).filter(Boolean) as string[] }));
  emit(ctx, v, { feed: feed.name, package: pkg.name, versions: rows }, rows.length ? table([["version", "published", "views", ""], ...rows.slice(0, top(v, 30)).map((x) => [x.version, x.published, x.views.join(","), x.latest ? "latest" : x.listed ? "" : "unlisted"])]) : `${pkg.name} has no versions`);
}
