import type { AdoClient } from "../lib/ado.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { flags, requireFlag } from "../lib/devops.js";
import { wikiAttach, wikiCreate, wikiCreateWiki, wikiDelete, wikiHistory, wikiList, wikiMove, wikiPages, wikiRead } from "../lib/wikiAdmin.js";
import { pickWiki, undoMsysPath, wikiPathOf, wikiTarget, wikiUpdate, type WikiTarget } from "../lib/wiki.js";

/** One line per subcommand, each with what it does: `dpek wiki --help` and `dpek wiki <sub> --help` print from this. */
export const USAGE = `dpek wiki list   (the wikis of the project; another project: --wiki-project P)
dpek wiki pages [--path <link|/Parent>]   (the page tree below a page, or of the whole wiki)
dpek wiki read --page <link|/Path|page id> [--out <file>]   (the markdown of a page; --out writes it to a file as UTF-8 and prints one line)
dpek wiki create --parent <link|/Parent> --title "<title>" [--content-file f] [--parents]   (a new page below an existing page; --parents also makes the missing pages above it; or the whole path: create --page /Parent/Title --body-file f)
dpek wiki update --page <link|/Path|page id> --body-file f [--publish] [--confirmed]   (the diff of one page; with --publish the diff and the new version in one call; a page someone else changed meanwhile is retried once on the newest version; a page the user did not name is written only after their yes on its link: exit 3 asks, --confirmed after the yes)
dpek wiki move --page <link|/Path> --to /New/Path   (move or rename a page)
dpek wiki delete --page <link|/Path> --yes   (delete a page)
dpek wiki attach --file f [--name n] [--keep]   (upload an image or document; answers the markdown for the page; --keep: a file with this name that is there already is fine)
dpek wiki history --page <link|/Path>   (the commits that changed a page)
dpek wiki create-wiki --name n [--code --repo r --branch b --folder f]   (a new project wiki or code wiki)
dpek wiki browse <wikis|tree|page|templates|publish|create|move-plan|move|history|diff|search|attachment|upload|delete>   (the wiki browser, always JSON: dpek wiki browse --help)
dpek wiki update <start|read|write|diff|apply|discard|list>   (pages updated by an agent from source files, published only on apply: dpek wiki update --help)
dpek wiki links list|add|remove|match|share   (which page belongs to which files and words)
every subcommand: --wiki <name> [--wiki-project <project>] names the wiki; a link from the browser as --page names project, wiki and page (also of another project) and that wiki is used for later calls with only a path, for 12 hours in this folder`;

/** `dpek wiki --help` and `dpek wiki`: every subcommand with what it does, short enough for the help limit. */
export const WIKI_HELP = `dpek wiki <sub> [flags]   (--page: the page's link from the browser, its path or its id; a link also names project and wiki)
list: the wikis of the project
pages: the page tree
read: a page; --out <file> writes it as UTF-8
create: a new page below --parent, named --title
update: the diff of a page; --publish also publishes it
move, delete, attach, history, create-wiki
browse: every wiki of the organisation, as JSON
update start|read|write|diff|apply: pages kept from source files
links: which page belongs to which files
flags of one: dpek wiki <sub> --help`;

const SUBS = ["list", "pages", "read", "create", "update", "move", "delete", "attach", "history", "create-wiki"];

export const LINKS_USAGE =
  'dpek wiki links list [--json] | add --page <link|path> [--paths "a/**,b.py"] [--words "integratietest,scenario"] [--title t] | remove --page <link|path> | match [--files a,b] [--text "..."] [--json] | share   (wiki pages and what they are about: this PC at once, the team through share and a pull request)';

/** `dpek wiki links`: which page belongs to which files and words; add only after the user confirmed the page. */
async function links(argv: string[], ctx: Ctx): Promise<void> {
  const [what, ...rest] = argv;
  const { parse } = await import("../lib/args.js");
  const v = parse(rest, { page: { type: "string" }, paths: { type: "string" }, words: { type: "string" }, title: { type: "string" }, files: { type: "string" }, text: { type: "string" }, json: { type: "boolean" } }).values;
  const L = await import("../lib/wikiLinks.js");
  const { basename } = await import("node:path");
  let root: string | undefined;
  try {
    root = (await import("../lib/git.js")).repoRoot(ctx.cwd);
  } catch {
    root = undefined;
  }
  const list = (s?: string) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (what === "add") {
    if (!v.page) throw new DpekError(LINKS_USAGE);
    const e = L.addLocalLink(ctx.env, { page: v.page, title: v.title, paths: list(v.paths), words: list(v.words), repo: list(v.paths).length && root ? basename(root) : undefined });
    return void ctx.out(`linked on this PC: "${e.title ?? L.titleOf(e.page)}" (${[...(e.paths ?? []), ...(e.words ?? []).map((w) => `"${w}"`)].join(", ") || "no files or words yet"}); for the team: dpek wiki links share`);
  }
  if (what === "remove") {
    if (!v.page) throw new DpekError(LINKS_USAGE);
    return void ctx.out(L.removeLocalLink(ctx.env, v.page) ? "removed from this PC" : "not linked on this PC (a team link goes out of team.yaml through a pull request)");
  }
  if (what === "share") {
    if (!root) throw new DpekError("dpek wiki links share runs in a clone of the repository that holds team.yaml");
    const r = L.shareLinks(ctx.env, root);
    return void ctx.out(r.added || r.extended ? `team.yaml: ${r.added} link(s) added, ${r.extended} extended (${r.file}); make the pull request: dpek commit --type docs --subject "wiki links" --pr` : "team.yaml has every link of this PC already");
  }
  const all = L.allLinks(ctx.env, root);
  if (what === "match") {
    let files = list(v.files);
    if (!files.length && !v.text && root) {
      // the files of this branch against its target
      const { git } = await import("../lib/git.js");
      const { targetHere } = await import("../lib/baseBranch.js");
      const target = targetHere(ctx, root).target;
      files = git(root, ["diff", "--name-only", `origin/${target}...HEAD`], { allowFail: true }).split("\n").map((x) => x.trim()).filter(Boolean);
    }
    const m = L.matchLinks(all, { files, text: v.text, repo: root ? basename(root) : undefined });
    return void ctx.out(v.json ? JSON.stringify({ matches: m }) : m.length ? m.map((x) => L.matchLine(x)).join("\n") : "no linked wiki page is touched");
  }
  if (what && what !== "list") throw new DpekError(LINKS_USAGE);
  if (v.json) return void ctx.out(JSON.stringify({ links: all }));
  ctx.out(all.length ? all.map((x) => `${x.from === "team" ? "team   " : "this PC"}  ${x.title ?? L.titleOf(x.page)}  ${x.page}${x.paths?.length ? `  files: ${x.paths.join(", ")}` : ""}${x.words?.length ? `  words: ${x.words.join(", ")}` : ""}`).join("\n") : 'no wiki links yet; after the user confirms a page: dpek wiki links add --page <link> --paths "<folders>" --words "<words>"');
}

/** The project wiki: read, list, search (dpek search wiki), create, update, move, delete, attach, history. */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub === "browse") return (await import("./wiki-browse.js")).runWikiBrowse(rest, ctx);
  if (sub === "links") return links(rest, ctx);
  // `wiki update start|read|write|diff|apply|discard|list` is the agent flow; `wiki update --page` stays the one-page update
  if (sub === "update" && /^(start|read|write|diff|apply|discard|list)$/.test(rest[0] ?? "")) return (await import("./wiki-update.js")).runWikiUpdate(rest, ctx);
  const v = flags(rest, {
    page: { type: "string" },
    "body-file": { type: "string" },
    "content-file": { type: "string" },
    wiki: { type: "string" },
    "wiki-project": { type: "string" },
    publish: { type: "boolean" },
    path: { type: "string" },
    parent: { type: "string" },
    title: { type: "string" },
    parents: { type: "boolean" },
    out: { type: "string" },
    to: { type: "string" },
    order: { type: "string" },
    file: { type: "string" },
    name: { type: "string" },
    keep: { type: "boolean" },
    code: { type: "boolean" },
    repo: { type: "string" },
    branch: { type: "string" },
    folder: { type: "string" },
    confirmed: { type: "boolean" },
  });
  // Git Bash turns /Team/Home into C:/Program Files/Git/Team/Home: a wiki path gets its own form back
  for (const k of ["page", "path", "to", "parent"]) if (typeof v[k] === "string") v[k] = undoMsysPath(v[k] as string);
  // what the call said, before a link becomes a path: the user may have pasted exactly this
  const rawFlags: Record<string, string | undefined> = { page: v.page as string | undefined, path: v.path as string | undefined, parent: v.parent as string | undefined };
  if (!sub || !SUBS.includes(sub)) throw new DpekError(`usage: ${USAGE}`);
  if (sub === "create" && typeof v.parent === "string" && typeof v.page === "string") throw new DpekError('dpek wiki create takes --parent <link|path> with --title "<title>", or --page <path>: not both');
  // which project, wiki and page: a link from the browser names all three (--page, --path or --parent), also in another
  // project than the repository's; a bare path uses the wiki of the link used earlier in this folder, and says so
  const pageFlag = (["page", "path", "parent"] as const).find((k) => typeof v[k] === "string");
  const rawPage = typeof v.page === "string" ? v.page : undefined;
  const t = await wikiTarget(ctx, {
    page: pageFlag ? (v[pageFlag] as string) : undefined,
    wiki: v.wiki as string | undefined,
    project: (v["wiki-project"] ?? v.project) as string | undefined,
    org: v.org as string | undefined,
    // the wikis of a project and a new wiki are about the project named, never about an earlier link
    useLast: sub !== "list" && sub !== "create-wiki",
  });
  const client = t.client;
  if (t.wiki) v.wiki = t.wiki;
  if (pageFlag) {
    if (t.path) v[pageFlag] = t.path;
    else delete v[pageFlag];
  }
  if (t.note && !v.json) ctx.err(`dpek: ${t.note}`);
  // a page the agent picked itself is written only after the user's yes on its link (the user's own link or path needs none)
  const confirmWrite = async (kind: "update" | "create" | "move" | "delete", path: string, found?: string) => {
    const C = await import("../lib/wikiConfirm.js");
    const project = t.client.remote.project;
    const wiki = found ?? t.wiki ?? `${project}.wiki`;
    const shown = kind === "create" ? path.replace(/\/[^/]*$/, "") || "/" : path;
    C.confirmPage({
      kind,
      page: { org: t.client.remote.org, project, wiki, path, url: C.pageUrlOf(t.client.remote.orgUrl, project, wiki, shown) },
      raw: pageFlag ? rawFlags[pageFlag] : undefined,
      asks: (await import("../lib/todo.js")).userAsks(ctx),
      confirmed: !!v.confirmed,
      again: C.againLine(["wiki", ...argv]),
      env: ctx.env,
      now: (ctx.now ?? Date.now)(),
    });
  };
  if (sub === "update") {
    const bodyFile = (v["body-file"] ?? v["content-file"]) as string | undefined;
    if (!v.page || !bodyFile) throw new DpekError("dpek wiki update needs --page <link|path|page id> and --body-file <file> (--publish: the diff and the new version in one call)");
    // asked once the wiki of the page is known (dpek may find it in another wiki than the first): never a guessed link
    ctx.out(await wikiUpdate(ctx, { page: v.page as string, bodyFile, publish: !!v.publish, json: !!v.json, showDiff: true, target: t, beforePublish: (wiki, path, isNew) => confirmWrite(isNew ? "create" : "update", path, wiki) }));
    // a page that is not linked yet: once the user says it is the right one, link it, so the next time finds it at once
    if (!v.json) {
      const { allLinks } = await import("../lib/wikiLinks.js");
      let root: string | undefined;
      try {
        root = (await import("../lib/git.js")).repoRoot(ctx.cwd);
      } catch {
        root = undefined;
      }
      if (!allLinks(ctx.env, root).some((x) => x.page === rawPage || x.page === v.page))
        ctx.out(`not linked yet: when the user confirms this is the right page, dpek wiki links add --page "${rawPage}" --paths "<folders of this change>" --words "<words of the topic>" (next time it is found at once; for the team: dpek wiki links share)`);
    }
    return;
  }
  const page = () => requireFlag(v, "page", "the page: its link from the browser, its path or its id");
  try {
    switch (sub) {
      case "list":
        return await wikiList(client, ctx, v);
      case "pages":
        return await wikiPages(client, ctx, v);
      case "read":
        return await wikiRead(client, ctx, v, page());
      case "create": {
        // a child of an existing page: --parent <link|path> --title "T"; or the whole path with --page
        if (typeof v.title === "string" && v.title.trim()) {
          if (/[\\/]/.test(v.title)) throw new DpekError('--title is the name of the page, without a slash (the page above it goes in --parent <link|path>)');
          if (typeof v.page === "string") throw new DpekError('dpek wiki create takes --parent <link|path> with --title "<title>", or --page <path>: not both');
          const path = `${typeof v.parent === "string" ? v.parent.replace(/\/+$/, "") : ""}/${v.title.trim()}`;
          await confirmWrite("create", path);
          return await wikiCreate(client, ctx, v, path, true);
        }
        if (typeof v.parent === "string") throw new DpekError('dpek wiki create --parent needs the name of the new page: --title "<title>"');
        await confirmWrite("create", page());
        return await wikiCreate(client, ctx, v, page());
      }
      case "move":
        await confirmWrite("move", page());
        return await wikiMove(client, ctx, v, page(), (await wikiPathOf(client, t.wiki, undoMsysPath(requireFlag(v, "to", "the new path")))) ?? requireFlag(v, "to", "the new path"));
      case "delete":
        await confirmWrite("delete", page());
        return await wikiDelete(client, ctx, v, page());
      case "attach":
        return await wikiAttach(client, ctx, v);
      case "history":
        return await wikiHistory(client, ctx, v, page());
      case "create-wiki":
        return await wikiCreateWiki(client, ctx, v);
    }
  } catch (e) {
    // a path that is not in the wiki it was looked for in: say which wiki that was, and which other wikis there are
    if (e instanceof DpekError && /\(404\)/.test(e.message) && !t.fromLink && pageFlag && typeof v[pageFlag] === "string") throw new DpekError(await notHere(ctx, client, v[pageFlag] as string, t));
    throw e;
  }
  throw new DpekError(`usage: ${USAGE}`);
}

/**
 * "page /X not found in wiki W of project P", with the other wikis of the organisation and the exact flags for each: a
 * path looked for in the wrong wiki gave a bare 404 eight times in a row before the page's link was used.
 */
async function notHere(ctx: Ctx, client: AdoClient, path: string, t: WikiTarget): Promise<string> {
  const project = client.remote.project;
  let wiki = t.wiki;
  try {
    wiki = (await pickWiki(client, t.wiki)).name;
  } catch {
    /* the wiki itself is not there: the list below says which are */
  }
  const head = `page ${path} not found in wiki ${wiki ?? "?"} of project ${project} (${t.note ? "the wiki of the link used earlier in this folder" : t.wiki ? "the wiki named" : "the default wiki of this repository's project"}). Check the path: dpek wiki pages --wiki "${wiki ?? "<wiki>"}" --wiki-project "${project}"; or pass the page's link from the browser as --page`;
  try {
    const { browseOf } = await import("../lib/browse/core.js");
    const { wikiList: allWikis } = await import("../lib/wiki/core.js");
    const others = (await allWikis(browseOf(ctx, { org: client.remote.org }))).wikis.filter((w) => !(w.project.toLowerCase() === project.toLowerCase() && w.name.toLowerCase() === (wiki ?? "").toLowerCase()));
    if (!others.length) return head;
    return [`${head}. Other wikis you can read (add these flags to look there):`, ...others.slice(0, 12).map((w) => `  --wiki "${w.name}" --wiki-project "${w.project}"`), ...(others.length > 12 ? [`  and ${others.length - 12} more: dpek wiki browse wikis`] : [])].join("\n");
  } catch {
    return head;
  }
}
