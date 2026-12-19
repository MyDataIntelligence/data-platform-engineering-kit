import { num, parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { browseOf, BrowseError, errorJson } from "../lib/browse/core.js";
import { readText } from "../lib/browse/push.js";

export const WIKI_BROWSE_USAGE = `usage: dpek wiki browse <sub> [--org O] [--refresh]   (always JSON; a failure is {"error":{"kind","message"}} and exit 1)
  publish, create, move and delete write only after the user's yes: --confirmed (a click in an editor is that yes); without it exit 3 and {"error":{"kind":"needsConfirm","page","url"}}
  wikis                                                        every project wiki and code wiki you can read
  tree       --project P --wiki W [--path /Parent]             one level of the page tree, in the order of Azure DevOps
  page       --project P --wiki W --path /Page [--version SHA] markdown, ETag, last change, attachments (code wiki: the file for dpek browse push)
  templates                                                    the templates of a new page (empty, runbook, decision)
  publish    --project P --wiki W --path /Page --content-file F --etag E [--comment-file C] [--force] [--confirmed]   project wiki: a new version (stale ETag: status conflict)
  create     --project P --wiki W [--parent /P] --name N [--template empty|runbook|decision] [--content-file F] [--comment-file C] [--confirmed]
  move-plan  --project P --wiki W --path /Page --to /New/Path   what a move changes (pages, links), changes nothing
  move       --project P --wiki W --path /Page --to /New/Path [--no-links] [--order N] [--comment-file C] [--confirmed]
  history    --project P --wiki W --path /Page [--top 50]      the versions of a page, newest first
  diff       --project P --wiki W --path /Page --to SHA [--from SHA]   the change between two versions (from: the version before)
  search     --text T [--project P] [--wiki W] [--top 50] [--skip 0]   Azure DevOps wiki search
  attachment --project P --wiki W --ref /.attachments/x.png [--page /Page]   download for a preview (a cached file)
  upload     --project P --wiki W --file F [--name N]          project wiki: add an attachment, answers the markdown
  delete     --project P --wiki W --path /Page [--comment-file C] [--confirmed]   project wiki: the page and its subpages`;

/** `dpek wiki browse` and `dpek wiki browse --help`: every subcommand with what it does, short enough for the help limit. */
export const WIKI_BROWSE_HELP = `dpek wiki browse <sub> [--org O] [--refresh]   (always JSON)
wikis: every wiki you can read
tree: one level of the page tree
page: markdown, ETag, last change
templates: the templates of a new page
publish: a new version of a page (needs its ETag)
create: a new page
move-plan: what a move would change
move: move a page and update the links to it
history: the versions of a page
diff: the change between two versions
search: search the wikis
attachment: download an attachment
upload: add an attachment
delete: a page and its subpages
flags of one: dpek wiki browse <sub> --help`;

const SUBS = ["wikis", "tree", "page", "templates", "publish", "create", "move-plan", "move", "history", "diff", "search", "attachment", "upload", "delete"];

type V = Record<string, string | boolean | undefined>;

const need = (v: V, flag: string): string => {
  const x = v[flag];
  if (typeof x !== "string" || !x.trim()) throw new BrowseError("badInput", `dpek wiki browse needs --${flag} (dpek wiki browse --help)`);
  return x;
};
const str = (v: V, flag: string) => (typeof v[flag] === "string" ? (v[flag] as string) : undefined);
const file = (v: V, flag: string) => (str(v, flag) ? readText(str(v, flag)!) : undefined);

export async function runWikiBrowse(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  // no subcommand: the list of subcommands, one line each (a question, not a failure)
  if (!sub) return void ctx.out(WIKI_BROWSE_HELP);
  // an unknown one: the same list under the message (never shortened to the one usage line of `dpek wiki browse`)
  if (!SUBS.includes(sub)) throw new DpekError(`unknown subcommand '${sub}' of dpek wiki browse; the subcommands:\n${WIKI_BROWSE_HELP}`);
  const v = parse(rest, {
    org: { type: "string" },
    project: { type: "string" },
    wiki: { type: "string" },
    path: { type: "string" },
    parent: { type: "string" },
    name: { type: "string" },
    template: { type: "string" },
    version: { type: "string" },
    "content-file": { type: "string" },
    "comment-file": { type: "string" },
    etag: { type: "string" },
    force: { type: "boolean" },
    to: { type: "string" },
    from: { type: "string" },
    "no-links": { type: "boolean" },
    order: { type: "string" },
    top: { type: "string" },
    skip: { type: "string" },
    text: { type: "string" },
    ref: { type: "string" },
    page: { type: "string" },
    file: { type: "string" },
    refresh: { type: "boolean" },
    json: { type: "boolean" },
    confirmed: { type: "boolean" },
  }).values as V;
  try {
    ctx.out(JSON.stringify(await answer(sub, v, ctx, ["wiki", "browse", ...argv])));
  } catch (e) {
    ctx.out(JSON.stringify((await import("../lib/wikiConfirm.js")).confirmJson(e) ?? errorJson(e)));
    throw e instanceof DpekError ? e : new DpekError((e as Error).message);
  }
}

async function answer(sub: string, v: V, ctx: Ctx, words: string[] = []): Promise<unknown> {
  if (sub === "templates") return { templates: (await import("../lib/wiki/templates.js")).WIKI_TEMPLATES };
  const b = browseOf(ctx, { org: str(v, "org"), refresh: !!v.refresh });
  const at = () => ({ project: need(v, "project"), wiki: need(v, "wiki") });
  switch (sub) {
    case "wikis":
      return (await import("../lib/wiki/core.js")).wikiList(b);
    case "tree":
      return (await import("../lib/wiki/read.js")).wikiTree(b, { ...at(), path: str(v, "path") });
    case "page":
      return (await import("../lib/wiki/read.js")).wikiPage(b, { ...at(), path: need(v, "path"), version: str(v, "version") });
    case "history":
      return (await import("../lib/wiki/read.js")).wikiHistory(b, { ...at(), path: need(v, "path"), top: num(str(v, "top"), "--top") });
    case "diff":
      return (await import("../lib/wiki/read.js")).wikiRevisionDiff(b, { ...at(), path: need(v, "path"), to: need(v, "to"), from: str(v, "from") });
    case "attachment":
      return (await import("../lib/wiki/read.js")).wikiAttachment(b, { ...at(), ref: need(v, "ref"), pagePath: str(v, "page") });
    case "search":
      return (await import("../lib/wiki/search.js")).wikiSearch(b, { text: need(v, "text"), project: str(v, "project"), wiki: str(v, "wiki"), top: num(str(v, "top"), "--top"), skip: str(v, "skip") === "0" ? 0 : num(str(v, "skip"), "--skip") });
    case "publish":
      await confirmBrowse(ctx, b, at(), "update", need(v, "path"), !!v.confirmed, words);
      return (await import("../lib/wiki/write.js")).wikiPublish(b, { ...at(), path: need(v, "path"), content: readText(need(v, "content-file")), etag: str(v, "etag"), comment: file(v, "comment-file"), force: !!v.force });
    case "create":
      await confirmBrowse(ctx, b, at(), "create", `${(str(v, "parent") ?? "").replace(/\/+$/, "")}/${need(v, "name")}`, !!v.confirmed, words);
      return (await import("../lib/wiki/write.js")).wikiCreate(b, { ...at(), parent: str(v, "parent"), name: need(v, "name"), template: str(v, "template"), content: file(v, "content-file"), comment: file(v, "comment-file") });
    case "move-plan":
      return (await import("../lib/wiki/write.js")).wikiMovePlan(b, { ...at(), path: need(v, "path"), to: need(v, "to") });
    case "move":
      await confirmBrowse(ctx, b, at(), "move", need(v, "path"), !!v.confirmed, words);
      return (await import("../lib/wiki/write.js")).wikiMove(b, { ...at(), path: need(v, "path"), to: need(v, "to"), updateLinks: !v["no-links"], order: str(v, "order") === "0" ? 0 : num(str(v, "order"), "--order"), comment: file(v, "comment-file") });
    case "delete":
      await confirmBrowse(ctx, b, at(), "delete", need(v, "path"), !!v.confirmed, words);
      return (await import("../lib/wiki/write.js")).wikiDeletePage(b, { ...at(), path: need(v, "path"), comment: file(v, "comment-file") });
    case "upload":
      return (await import("../lib/wiki/write.js")).wikiUpload(b, { ...at(), file: need(v, "file"), name: str(v, "name") });
  }
  throw new DpekError(WIKI_BROWSE_USAGE);
}

/** A page the agent picked is written only after the user's yes on its link (lib/wikiConfirm.ts). */
async function confirmBrowse(ctx: Ctx, b: { client: { remote: { org: string; orgUrl: string } } }, w: { project: string; wiki: string }, kind: "update" | "create" | "move" | "delete", path: string, confirmed: boolean, words: string[]): Promise<void> {
  const C = await import("../lib/wikiConfirm.js");
  const shown = kind === "create" ? path.replace(/\/[^/]*$/, "") || "/" : path;
  C.confirmPage({
    kind,
    page: { org: b.client.remote.org, project: w.project, wiki: w.wiki, path, url: C.pageUrlOf(b.client.remote.orgUrl, w.project, w.wiki, shown) },
    raw: path,
    asks: (await import("../lib/todo.js")).userAsks(ctx),
    confirmed,
    again: C.againLine(words),
    another: `ask the user which one and run the command with its --project, --wiki and ${kind === "create" ? "--parent" : "--path"}`,
    env: ctx.env,
    now: (ctx.now ?? Date.now)(),
  });
}
