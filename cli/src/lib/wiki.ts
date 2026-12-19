import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { AdoClient } from "./ado.js";
import { merge3 } from "./browse/lineDiff.js";
import { configHome } from "./configHome.js";
import { type Ctx } from "./context.js";
import { devopsClient } from "./devops.js";
import { diffLines } from "./diff.js";
import { DpekError } from "./errors.js";
import { findSet } from "./setInfo.js";
import { readUtf8 } from "./team.js";

interface Wiki {
  id: string;
  name: string;
  type?: string;
  versions?: { version?: string }[];
}

export async function pickWiki(c: AdoClient, name?: string): Promise<Wiki> {
  const wikis = await c.list<Wiki>("wiki/wikis");
  if (!wikis.length) throw new DpekError(`project '${c.remote.project}' has no wiki (a wiki of another project: --wiki-project <project>, or pass the page's link from the browser)`);
  if (name) {
    const w = wikis.find((x) => x.name.toLowerCase() === name.toLowerCase() || x.id === name);
    if (!w) throw new DpekError(`wiki '${name}' not found in project '${c.remote.project}'; available: ${wikis.map((x) => x.name).join(", ")} (a wiki of another project: add --wiki-project <project>, or pass the page's link from the browser)`);
    return w;
  }
  return wikis.find((w) => w.type === "projectWiki") ?? wikis[0];
}

const normPath = (p: string) => "/" + undoMsysPath(p).replace(/\\/g, "/").replace(/^\/+/, "").replace(/\.md$/i, "").replace(/\/+$/, "");

/**
 * Git Bash on Windows turns an argument like `/Team/Home` into `C:/Program Files/Git/Team/Home` before dpek sees it: a
 * wiki path is never a file under Git's own folder, so that prefix goes again.
 * @example undoMsysPath("C:/Program Files/Git/Team/Home") // "/Team/Home"
 */
export function undoMsysPath(p: string): string {
  return p.replace(/^[A-Za-z]:[\\/](?:Program Files[\\/]Git|msys64|Git)(?=[\\/])/i, "");
}

/** What a wiki link in the browser names: `.../<project>/_wiki/wikis/<wiki>/<page id>/<title>` or `...?pagePath=/A/B`. */
export interface WikiLink {
  /** the organisation of the link (dev.azure.com/<org>/... or <org>.visualstudio.com) */
  org?: string;
  project: string;
  wiki?: string;
  pageId?: number;
  path?: string;
}

/** A part of a page path or link, decoded; as it is when it holds a % that encodes nothing (a title like "100% dekking"). */
export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function parseWikiLink(text: string): WikiLink | undefined {
  if (!/^https?:\/\//i.test(text.trim())) return undefined;
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return undefined;
  }
  const parts = u.pathname.split("/").filter(Boolean).map(safeDecode);
  const i = parts.findIndex((p) => p.toLowerCase() === "_wiki");
  if (i < 1) return undefined;
  const org = /(^|\.)dev\.azure\.com$/i.test(u.hostname) ? (i >= 2 ? parts[0] : undefined) : /\.visualstudio\.com$/i.test(u.hostname) ? u.hostname.split(".")[0] : undefined;
  const out: WikiLink = { ...(org ? { org } : {}), project: parts[i - 1] };
  if (parts[i + 1]?.toLowerCase() === "wikis" && parts[i + 2]) {
    out.wiki = parts[i + 2];
    if (/^\d+$/.test(parts[i + 3] ?? "")) out.pageId = Number(parts[i + 3]);
  }
  const pagePath = u.searchParams.get("pagePath");
  if (pagePath) out.path = normPath(pagePath);
  return out;
}

/** The path of a page by its id (the number in a wiki link): one call. */
export async function pagePathOfId(c: AdoClient, wiki: string, id: number): Promise<string> {
  try {
    const r = await c.request<{ path?: string }>("GET", `wiki/wikis/${encodeURIComponent(wiki)}/pages/${id}`);
    if (r.data.path) return r.data.path;
  } catch (e) {
    if (!(e instanceof DpekError) || !/\(404\)/.test(e.message)) throw e;
  }
  throw new DpekError(`page ${id} is not in wiki '${wiki}' of project '${c.remote.project}': list its pages with dpek wiki pages --wiki "${wiki}" --wiki-project "${c.remote.project}"`);
}

// ---- the wiki of the last link (this folder, 12 hours) ---------------------------------------------------------------------

export interface LastWiki {
  org?: string;
  project: string;
  wiki: string;
  at: number;
}

export const LAST_WIKI_MS = 12 * 3_600_000;
const lastFile = (env: NodeJS.ProcessEnv) => join(configHome(env), "wiki-last.json");

/** The folder a remembered wiki belongs to: the worktree set, else the repository, else the folder itself. */
function folderKey(ctx: Ctx): string {
  const set = findSet(ctx.cwd, ctx.env)?.folder;
  if (set) return resolve(set).toLowerCase();
  for (let d = resolve(ctx.cwd), i = 0; i < 40; i++) {
    if (existsSync(join(d, ".git"))) return d.toLowerCase();
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return resolve(ctx.cwd).toLowerCase();
}

const readLastFile = (env: NodeJS.ProcessEnv): Record<string, LastWiki> => {
  try {
    return JSON.parse(readFileSync(lastFile(env), "utf8")) as Record<string, LastWiki>;
  } catch {
    return {};
  }
};

/**
 * The wiki of the link used last in this folder, for at most 12 hours: a later call that names only a path means that
 * wiki, not the default wiki of the repository's project (seen: eight 404s in a row after one call with the link).
 */
export function lastWiki(ctx: Ctx): LastWiki | undefined {
  const l = readLastFile(ctx.env)[folderKey(ctx)];
  return l && l.project && l.wiki && (ctx.now ?? Date.now)() - l.at < LAST_WIKI_MS ? l : undefined;
}

/** Remembers the wiki of a link. A note only: a disk that refuses the write never breaks the command. */
export function rememberWiki(ctx: Ctx, w: { org?: string; project: string; wiki: string }): void {
  try {
    const now = (ctx.now ?? Date.now)();
    const all = readLastFile(ctx.env);
    for (const [k, v] of Object.entries(all)) if (now - v.at >= LAST_WIKI_MS) delete all[k];
    all[folderKey(ctx)] = { ...(w.org ? { org: w.org } : {}), project: w.project, wiki: w.wiki, at: now };
    mkdirSync(dirname(lastFile(ctx.env)), { recursive: true });
    writeFileSync(lastFile(ctx.env), JSON.stringify(all, null, 1), "utf8");
  } catch {
    /* the next call names the wiki itself */
  }
}

// ---- which project, wiki and page a call means -----------------------------------------------------------------------------

export interface WikiTarget {
  client: AdoClient;
  /** the wiki named by --wiki, the link or the remembered link; undefined: the project's own */
  wiki?: string;
  /** the page path, when the call named a page */
  path?: string;
  /** the call named the page by its link from the browser */
  fromLink: boolean;
  /** one line when the wiki of an earlier link was used */
  note?: string;
}

const sameText = (a: string | undefined, b: string | undefined) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

/** The organisation of the repository in this folder; undefined outside a clone. */
function orgHere(ctx: Ctx): string | undefined {
  try {
    return devopsClient(ctx, {}).client.remote.org;
  } catch {
    return undefined;
  }
}

/** One page argument as a path: a link names it (its path or its id), a bare number is a page id, else it is the path. */
export async function wikiPathOf(c: AdoClient, wiki: string | undefined, text: string): Promise<string | undefined> {
  const link = parseWikiLink(text);
  if (link) return link.path ?? (link.pageId !== undefined && (link.wiki ?? wiki) ? pagePathOfId(c, (link.wiki ?? wiki)!, link.pageId) : undefined);
  if (/^\d+$/.test(text.trim())) {
    // a page id; a page that is really named "2024" is still found by its path
    try {
      return await pagePathOfId(c, wiki ?? (await pickWiki(c)).id, Number(text.trim()));
    } catch (e) {
      if (!(e instanceof DpekError) || !/is not in wiki/.test(e.message)) throw e;
    }
  }
  return normPath(text);
}

/**
 * The project, wiki and page of a wiki call. A link from the browser names all three, also for a wiki in another project
 * (or organisation) than the repository's, and its wiki is remembered for this folder. A call that names only a path (no
 * link, no --wiki, no project) uses that remembered wiki and says so in one line; without one: the project's own wiki.
 */
export async function wikiTarget(ctx: Ctx, o: { page?: string; wiki?: string; project?: string; org?: string; useLast?: boolean }): Promise<WikiTarget> {
  const link = o.page ? parseWikiLink(o.page) : undefined;
  const last = !link && !o.wiki && !o.project && !o.org && o.useLast !== false ? lastWiki(ctx) : undefined;
  const project = link?.project ?? o.project ?? last?.project;
  const org = link?.org ?? o.org ?? last?.org;
  const here = orgHere(ctx);
  const client = devopsClient(ctx, { ...(project ? { project } : {}), ...(org && !sameText(org, here) ? { org } : {}) }).client;
  const wiki = o.wiki ?? link?.wiki ?? last?.wiki;
  const path = o.page ? await wikiPathOf(client, wiki, o.page) : undefined;
  if (link?.wiki) rememberWiki(ctx, { org: link.org, project: link.project, wiki: link.wiki });
  return {
    client,
    wiki,
    path,
    fromLink: !!link,
    ...(last ? { note: `wiki ${last.wiki} of project ${last.project}: the wiki of the link used earlier in this folder (another wiki: --wiki <name> --wiki-project <project>)` } : {}),
  };
}

/** The page's address for the browser: with its id when known (the form Azure DevOps shows), else by its path. */
export function wikiPageUrl(c: AdoClient, wiki: string, path: string, id?: number): string {
  const base = `${c.remote.orgUrl}/${encodeURIComponent(c.remote.project)}/_wiki/wikis/${encodeURIComponent(wiki)}`;
  return id ? `${base}/${id}/${encodeURIComponent((path.split("/").pop() ?? "").replace(/ /g, "-"))}` : `${base}?pagePath=${encodeURIComponent(path)}`;
}

/** A code wiki is read and written at its published branch. */
const versionOf = (w: Wiki): Record<string, string> => (w.type === "codeWiki" && w.versions?.[0]?.version ? { "versionDescriptor.version": w.versions[0].version } : {});

interface Found {
  wiki: Wiki;
  old?: string;
  etag?: string;
}

async function readPage(c: AdoClient, wiki: Wiki, path: string): Promise<Found> {
  try {
    const r = await c.request<{ content?: string }>("GET", `wiki/wikis/${encodeURIComponent(wiki.id)}/pages`, { query: { path, includeContent: true, ...versionOf(wiki) } });
    return { wiki, old: (r.data.content ?? "").replace(/\r\n/g, "\n"), etag: r.headers.get("etag") ?? undefined };
  } catch (e) {
    if (!(e instanceof DpekError) || !/\(404\)/.test(e.message)) throw e;
    return { wiki };
  }
}

/**
 * The wiki of a page: the one named (--wiki or the link), else the only wiki, else the one wiki that has the page. A page in
 * several wikis, or a new page while the project has several, is not guessed: the answer lists them (project or code wiki).
 */
async function wikiOfPage(c: AdoClient, path: string, name?: string): Promise<Found> {
  if (name) return readPage(c, await pickWiki(c, name), path);
  const wikis = await c.list<Wiki>("wiki/wikis");
  if (!wikis.length) throw new DpekError(`project '${c.remote.project}' has no wiki (a wiki of another project: --wiki-project <project>, or pass the page's link from the browser)`);
  if (wikis.length === 1) return readPage(c, wikis[0], path);
  const found = await Promise.all(wikis.map((w) => readPage(c, w, path)));
  const has = found.filter((f) => f.old !== undefined);
  if (has.length === 1) return has[0];
  const list = wikis.map((w) => `${w.name} (${w.type === "codeWiki" ? "code wiki" : "project wiki"})`).join(", ");
  throw new DpekError(`${has.length ? `page ${path} is in ${has.length} wikis` : `page ${path} is in none of the wikis`} of this project: ${list}; pass --wiki <name> (or the page's link from the browser)`);
}

export interface WikiUpdateOpts {
  /** a page path, the page's link from the browser (with its page id), or a page id */
  page: string;
  bodyFile: string;
  wiki?: string;
  /** the project of the wiki, when it is not the repository's (a link names it itself) */
  project?: string;
  publish?: boolean;
  json?: boolean;
  /** with --publish: print the diff too (one call shows what changed and publishes it) */
  showDiff?: boolean;
  /** the target the caller already resolved (so its note is printed once) */
  target?: WikiTarget;
  /** called with the wiki the page was found in, right before publishing (the user's yes on the page: lib/wikiConfirm.ts) */
  beforePublish?: (wiki: string, path: string, isNew: boolean) => void | Promise<void>;
}

/** The page changed since it was read: Azure DevOps answers 409/412, "has already been updated by another client". */
const isStale = (e: unknown) => /\((409|412)\)|precondition|updated by another client|has been modified|version.*(conflict|mismatch)|WikiPageHasConflicts|out of date/i.test(String((e as Error)?.message ?? e));

export async function wikiUpdate(ctx: Ctx, o: WikiUpdateOpts): Promise<string> {
  const content = readUtf8(o.bodyFile);
  if (!content.trim()) throw new DpekError("the body file is empty");
  // a caller that is not the wiki command (a handoff, a research note) means the project's own wiki, never an earlier link's
  const t = o.target ?? (await wikiTarget(ctx, { page: o.page, wiki: o.wiki, project: o.project, useLast: false }));
  const client = t.client;
  if (!t.path) throw new DpekError("the link names no page: pass the page's own link, or --page /Parent/Page");
  const path = t.path;
  const { wiki, old, etag } = await wikiOfPage(client, path, t.wiki);
  const d = diffLines(old ?? "", content, 200);
  const head = `${wiki.name}${path}: ${old === undefined ? "new page" : `+${d.added} -${d.removed}`}`;
  if (old !== undefined && d.added === 0 && d.removed === 0) return `${head} (no change)`;
  if (!o.publish) {
    return o.json ? JSON.stringify({ wiki: wiki.name, path, published: false, added: d.added, removed: d.removed, diff: d.text }) : `${head} (not published, pass --publish)\n${d.text}`;
  }
  await o.beforePublish?.(wiki.name, path, old === undefined);
  const put = (text: string, tag: string | undefined) => client.request("PUT", `wiki/wikis/${encodeURIComponent(wiki.id)}/pages`, { query: { path, ...versionOf(wiki) }, body: { content: text }, headers: tag ? { "If-Match": tag } : {} });
  let retried = "";
  try {
    await put(content, etag);
  } catch (e) {
    if (!isStale(e)) throw e;
    // someone published meanwhile (or another publish of this chat ran at the same time): once more, on the newest version
    const again = `${wiki.name}${path} was changed by someone else while you worked, in the same lines: nothing was published. Read it again (dpek wiki read --page "${path}" --wiki "${wiki.name}" --out <file>), put your change in that text, then publish again`;
    const now = await readPage(client, wiki, path);
    let text: string | undefined;
    if (now.old === undefined || now.old === old) text = content;
    else if (old !== undefined) {
      const m = merge3(old, content, now.old);
      text = m.overlap ? undefined : m.merged;
    }
    if (text === undefined) throw new DpekError(again);
    try {
      await put(text, now.etag);
    } catch (e2) {
      if (!isStale(e2)) throw e2;
      throw new DpekError(`${wiki.name}${path} changed again while publishing: nothing was published. Publish one page at a time, then run the same command again (it reads the newest version first)`);
    }
    retried = now.old === undefined || now.old === old ? " (retried once: the wiki had a newer version, this page was unchanged)" : " (retried once on the newest version: someone else changed other lines of this page meanwhile, both changes are in)";
  }
  if (o.json) return JSON.stringify({ wiki: wiki.name, path, published: true, added: d.added, removed: d.removed, ...(o.showDiff ? { diff: d.text } : {}), ...(retried ? { retried: true } : {}) });
  return `${head} published${retried}${o.showDiff ? `\n${d.text}` : ""}`;
}
