import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { trace } from "./trace.js";
import type { AdoClient } from "./ado.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { confirmDelete, cut, day, emit, encode, table, top, type Flags } from "./devops.js";
import { pickWiki, wikiPageUrl } from "./wiki.js";
import { readUtf8 } from "./team.js";
import { cleanUntrusted, hiddenNote } from "./untrusted.js";

interface WikiRef {
  id: string;
  name: string;
  type?: string;
  projectId?: string;
  repositoryId?: string;
  mappedPath?: string;
  versions?: { version?: string }[];
}

const normPath = (p: string) => "/" + p.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\.md$/i, "").replace(/\/+$/, "");

async function chosen(c: AdoClient, v: Flags): Promise<WikiRef> {
  return (await pickWiki(c, typeof v.wiki === "string" ? v.wiki : undefined)) as WikiRef;
}

const pagesBase = (w: WikiRef) => `wiki/wikis/${encode(w.id)}/pages`;

export async function wikiList(c: AdoClient, ctx: Ctx, v: Flags): Promise<void> {
  const all = await c.list<WikiRef>("wiki/wikis");
  emit(ctx, v, all.map((w) => ({ id: w.id, name: w.name, type: w.type })), all.length ? table([["wiki", "type", "id"], ...all.map((w) => [w.name, w.type ?? "", w.id])]) : "this project has no wiki");
}

interface PageNode {
  path: string;
  order?: number;
  isParentPage?: boolean;
  subPages?: PageNode[];
}

export async function wikiPages(c: AdoClient, ctx: Ctx, v: Flags): Promise<void> {
  const w = await chosen(c, v);
  const root = typeof v.path === "string" ? normPath(v.path) : "/";
  const r = await c.get<PageNode>(pagesBase(w), { path: root, recursionLevel: "full" });
  const flat: string[] = [];
  const walk = (n: PageNode, depth: number) => {
    if (n.path !== "/") flat.push(`${"  ".repeat(depth)}${n.path.split("/").pop()}${n.subPages?.length ? "/" : ""}`);
    (n.subPages ?? []).forEach((s) => walk(s, n.path === "/" ? depth : depth + 1));
  };
  walk(r, 0);
  const paths: string[] = [];
  const collect = (n: PageNode) => {
    if (n.path !== "/") paths.push(n.path);
    (n.subPages ?? []).forEach(collect);
  };
  collect(r);
  emit(ctx, v, { wiki: w.name, pages: paths }, flat.length ? flat.slice(0, top(v, 500)).join("\n") : `${w.name} has no pages under ${root}`);
}

export async function wikiRead(c: AdoClient, ctx: Ctx, v: Flags, page: string): Promise<void> {
  const w = await chosen(c, v);
  const path = normPath(page);
  const r = await c.request<{ content?: string; id?: number; path?: string }>("GET", pagesBase(w), { query: { path, includeContent: true } });
  const content = (r.data.content ?? "").replace(/\r\n/g, "\n");
  // --out: the page as a file, UTF-8 without a byte order mark (a shell redirect on Windows garbles the encoding)
  if (typeof v.out === "string" && v.out.trim()) {
    const file = resolve(ctx.cwd, v.out.trim());
    const lines = content === "" ? 0 : content.replace(/\n$/, "").split("\n").length;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content, "utf8");
    } catch (e) {
      throw new DpekError(`cannot write ${file}: ${(e as Error).message}`);
    }
    return emit(ctx, v, { wiki: w.name, path, id: r.data.id, url: wikiPageUrl(c, w.id, path), project: c.remote.project, wikiId: w.id, file, lines }, `written: ${file} (${lines} lines, UTF-8) from ${w.name}${path}`);
  }
  // shown to the agent: the hidden parts of the page out (--out above keeps the page as it is, for an update)
  const shown = cleanUntrusted(content);
  // --json keeps the page as it is (a tool may write it back); the text view has the hidden parts out and says how to edit
  const edit = shown.removed ? [`${hiddenNote(shown.removed)[0]}; to change this page, edit it from dpek wiki read --page "${path}" --out <file>, which keeps them`] : [];
  emit(ctx, v, { wiki: w.name, path, id: r.data.id, content, ...(shown.removed ? { hiddenParts: shown.removed } : {}) }, shown.removed ? [shown.text, ...edit].join("\n") : content);
}

/** The text of a new or changed page: --body-file or --content-file. `optional`: none gives an empty page. */
function body(v: Flags, optional = false): string {
  const file = typeof v["body-file"] === "string" ? v["body-file"] : typeof v["content-file"] === "string" ? v["content-file"] : undefined;
  if (file === undefined) {
    if (optional) return "";
    throw new DpekError("--body-file <markdown file> is required");
  }
  const text = readUtf8(file);
  if (!text.trim()) throw new DpekError("the body file is empty");
  return text;
}

const exists = (c: AdoClient, w: WikiRef, path: string): Promise<{ id?: number } | undefined> =>
  c.request<{ id?: number }>("GET", pagesBase(w), { query: { path } }).then(
    (r) => r.data ?? {},
    (e) => {
      if (e instanceof DpekError && /\(404\)/.test(e.message)) return undefined;
      throw e;
    },
  );

/**
 * A new page. Azure DevOps refuses a page whose parent is not there: the parent is checked first, so the answer names the
 * missing page; with `--parents` the missing pages above it are made as empty pages. A page that exists is never
 * overwritten: the answer gives its link. `emptyOk`: `--parent --title` without a file makes an empty page.
 */
export async function wikiCreate(c: AdoClient, ctx: Ctx, v: Flags, page: string, emptyOk = false): Promise<void> {
  const w = await chosen(c, v);
  const path = normPath(page);
  if (path === "/") throw new DpekError('which page? dpek wiki create --parent <link|/Parent> --title "<title>" (or --page /Parent/Title)');
  const content = body(v, emptyOk);
  const there = await exists(c, w, path);
  if (there) {
    const url = wikiPageUrl(c, w.name, path, there.id);
    throw new DpekError(`page ${path} already exists in ${w.name}: ${url} . Nothing was created; change it with: dpek wiki update --page "${url}" --body-file <file> --publish`);
  }
  const parts = path.split("/").filter(Boolean);
  const made: string[] = [];
  for (let i = v.parents ? 1 : parts.length - 1; i > 0 && i < parts.length; i++) {
    const p = `/${parts.slice(0, i).join("/")}`;
    if (await exists(c, w, p)) continue;
    if (!v.parents) throw new DpekError(`parent page ${p} does not exist in ${w.name}: nothing was created. Make the missing pages above it too with --parents, or check the path (dpek wiki pages --wiki "${w.name}")`);
    await c.request("PUT", pagesBase(w), { query: { path: p }, body: { content: "" } });
    made.push(p);
  }
  const r = await c.request<{ id?: number }>("PUT", pagesBase(w), { query: { path }, body: { content } });
  const url = wikiPageUrl(c, w.name, path, trace.dryRun ? undefined : r.data?.id);
  emit(
    ctx,
    v,
    { wiki: w.name, path, created: !trace.dryRun, url, ...(made.length ? { parents: made } : {}) },
    `${trace.dryRun ? "dry-run: would create" : "created"} ${w.name}${path} (${content.length} chars)${made.length ? `, with the empty page(s) above it: ${made.join(", ")}` : ""}: ${url}`,
  );
}

export async function wikiMove(c: AdoClient, ctx: Ctx, v: Flags, page: string, to: string): Promise<void> {
  const w = await chosen(c, v);
  await c.request("POST", `wiki/wikis/${encode(w.id)}/pagemoves`, { query: { "api-version": "7.1-preview.1" }, body: { path: normPath(page), newPath: normPath(to), newOrder: typeof v.order === "string" ? Number(v.order) : 0 } });
  emit(ctx, v, { wiki: w.name, from: normPath(page), to: normPath(to) }, `${trace.dryRun ? "dry-run: would move" : "moved"} ${normPath(page)} to ${normPath(to)}`);
}

export async function wikiDelete(c: AdoClient, ctx: Ctx, v: Flags, page: string): Promise<void> {
  confirmDelete(v, `wiki page '${page}'`);
  const w = await chosen(c, v);
  await c.request("DELETE", pagesBase(w), { query: { path: normPath(page) } });
  emit(ctx, v, { wiki: w.name, path: normPath(page), deleted: !trace.dryRun }, `${trace.dryRun ? "dry-run: would delete" : "deleted"} ${w.name}${normPath(page)}`);
}

/** The address of an attachment, for an <img> tag in a page: the wiki resolves `/.attachments/...` only in Markdown. */
const attachmentUrl = (c: AdoClient, w: WikiRef, ref: string): string => {
  const base = `${c.remote.orgUrl}/${w.projectId ?? encode(c.remote.project)}/_apis/git/repositories/${w.repositoryId ?? w.id}/Items`;
  const path = `${(w.mappedPath ?? "/").replace(/\/+$/, "")}${ref}`;
  return `${base}?path=${encodeURIComponent(path)}&download=false&resolveLfs=true&$format=octetStream&api-version=5.0-preview.1&sanitize=true&versionDescriptor.version=${encodeURIComponent(w.versions?.[0]?.version ?? "wikiMaster")}`;
};

/** Upload a file the page can reference as `![alt](/.attachments/<name>)`. */
export async function wikiAttach(c: AdoClient, ctx: Ctx, v: Flags): Promise<void> {
  const w = await chosen(c, v);
  if (typeof v.file !== "string") throw new DpekError("--file <image or document> is required");
  let bytes: Buffer;
  try {
    bytes = readFileSync(v.file);
  } catch (e) {
    throw new DpekError(`cannot read ${v.file}: ${(e as Error).message}`);
  }
  if (bytes.length > 19 * 1024 * 1024) throw new DpekError("an attachment may be at most 19 MB");
  const name = typeof v.name === "string" ? v.name : basename(v.file);
  let data: { name?: string; path?: string } = {};
  let kept = false;
  try {
    data = (await c.request<{ name?: string; path?: string }>("PUT", `wiki/wikis/${encode(w.id)}/attachments`, { query: { name }, rawBody: new TextEncoder().encode(bytes.toString("base64")), contentType: "application/octet-stream" })).data;
  } catch (e) {
    // --keep: the name says which version it is, so a file that is there already is the same one
    if (!v.keep || !/already exists/i.test((e as Error).message)) throw e;
    kept = true;
  }
  const ref = `/.attachments/${data.name ?? name}`;
  emit(ctx, v, { wiki: w.name, name, path: data.path ?? ref, url: attachmentUrl(c, w, ref) }, `${trace.dryRun ? "dry-run: would attach" : kept ? "there already:" : "attached"} ${name} (${bytes.length} bytes); in a page: ![${name}](${ref})`);
}

/** Commits that touched a page: a wiki is a git repository, the page is a file. */
export async function wikiHistory(c: AdoClient, ctx: Ctx, v: Flags, page: string): Promise<void> {
  const w = await chosen(c, v);
  if (!w.repositoryId) throw new DpekError(`wiki '${w.name}' has no repository to read history from`);
  const file = `${w.mappedPath && w.mappedPath !== "/" ? w.mappedPath.replace(/\/$/, "") : ""}${normPath(page).replace(/ /g, "-")}.md`;
  const r = await c
    .get<{ value?: any[] }>(`git/repositories/${w.repositoryId}/commits`, { "searchCriteria.itemPath": file, "searchCriteria.$top": top(v, 20), ...(w.versions?.[0]?.version ? { "searchCriteria.itemVersion.version": w.versions[0].version } : {}) })
    .catch((e) => {
      if (e instanceof DpekError && /\(404\)/.test(e.message)) return { value: [] };
      throw e;
    });
  const rows = (r.value ?? []).map((x) => ({ commit: String(x.commitId).slice(0, 8), date: day(x.author?.date), author: x.author?.name, comment: x.comment }));
  emit(ctx, v, rows, rows.length ? rows.map((x) => `${x.commit} ${x.date} ${cut(x.author, 20)} ${cut(x.comment, 60)}`).join("\n") : `no history for ${file}`);
}

export async function wikiCreateWiki(c: AdoClient, ctx: Ctx, v: Flags): Promise<void> {
  const name = typeof v.name === "string" ? v.name : "";
  if (!name) throw new DpekError("--name <wiki name> is required");
  const project = await c.request<{ id: string }>("GET", `projects/${encode(c.remote.project)}`, { orgLevel: true, query: { "api-version": "7.1" } }).then((r) => r.data);
  let payload: any;
  if (v.code) {
    const repo = await c.get<{ id: string }>(typeof v.repo === "string" ? `git/repositories/${encode(v.repo)}` : c.repoPath());
    payload = { name, type: "codeWiki", projectId: project.id, repositoryId: repo.id, mappedPath: typeof v.folder === "string" ? normPath(v.folder) : "/", version: { version: typeof v.branch === "string" ? v.branch : "main" } };
  } else payload = { name, type: "projectWiki", projectId: project.id };
  const made = await c.post<{ id?: string }>("wiki/wikis", payload);
  emit(ctx, v, { name, type: payload.type, id: made.id }, `${trace.dryRun ? "dry-run: would create" : "created"} ${v.code ? "code wiki" : "project wiki"} '${name}'`);
}
