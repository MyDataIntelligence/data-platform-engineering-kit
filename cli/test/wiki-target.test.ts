import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HELP_MAX_BYTES } from "../src/lib/help.js";
import { parseWikiLink } from "../src/lib/wiki.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

// A synthetic organisation with two projects. The repository of the tests is test-repo in test-project, whose wiki is
// test-project.wiki; the pages the user works on live in docs-project.wiki of ANOTHER project, named by a browser link.

const NL = String.fromCharCode(10);
const ORG = "https://dev.azure.com/ferron-org";
const LINK = `${ORG}/docs-project/_wiki/wikis/docs-project.wiki/41/Integration-tests`;
const NOW = Date.parse("2026-12-07T10:00:00Z");

interface Page {
  id: number;
  content: string;
  v: number;
}

function world(o: { onPut?: (project: string, path: string, pages: Record<string, Page>) => void } = {}) {
  const wikis: Record<string, { id: string; name: string }> = { "test-project": { id: "w-test", name: "test-project.wiki" }, "docs-project": { id: "w-docs", name: "docs-project.wiki" } };
  const pages: Record<string, Record<string, Page>> = {
    "test-project": { "/Home": { id: 1, content: "# Home" + NL, v: 1 } },
    "docs-project": {
      "/Handbook": { id: 40, content: "# Handbook" + NL, v: 1 },
      "/Handbook/Integration tests": { id: 41, content: ["# Integration tests", "", "Run them with the pipeline.", "", "## Scenarios", "", "One scenario.", ""].join(NL), v: 1 },
    },
  };
  const puts: { project: string; path: string; content: string; ifMatch?: string }[] = [];
  let nextId = 100;
  const projectOf = (url: string) => decodeURIComponent(/ferron-org\/([^/]+)\/_apis\//.exec(url)![1]);
  const pathOf = (url: string) => decodeURIComponent(/[?&]path=([^&]*)/.exec(url)?.[1] ?? "").replace(/\+/g, " ");
  const routes: Route[] = [
    // the organisation: every wiki and project (for "other wikis you can read")
    { match: /ferron-org\/_apis\/wiki\/wikis\?/, respond: () => ({ body: { value: Object.entries(wikis).map(([p, w]) => ({ ...w, type: "projectWiki", projectId: `id-${p}`, repositoryId: w.id })) } }) },
    { match: /ferron-org\/_apis\/projects\?/, respond: () => ({ body: { value: Object.keys(wikis).map((p) => ({ id: `id-${p}`, name: p })) } }) },
    // one project: its wiki
    { match: /ferron-org\/[^/]+\/_apis\/wiki\/wikis\?/, respond: (c) => ({ body: { value: [{ ...wikis[projectOf(c.url)], type: "projectWiki", repositoryId: wikis[projectOf(c.url)].id }] } }) },
    {
      match: /_apis\/wiki\/wikis\/[^/]+\/pages\/\d+\?/,
      respond: (c) => {
        const id = Number(/pages\/(\d+)\?/.exec(c.url)![1]);
        const hit = Object.entries(pages[projectOf(c.url)]).find(([, p]) => p.id === id);
        return hit ? { body: { id, path: hit[0] } } : { status: 404, body: { message: "page not found" } };
      },
    },
    {
      method: "PUT",
      match: /_apis\/wiki\/wikis\/[^/]+\/pages\?/,
      respond: (c) => {
        const project = projectOf(c.url);
        const path = pathOf(c.url);
        o.onPut?.(project, path, pages[project]);
        const now = pages[project][path];
        const ifMatch = c.headers["If-Match"];
        puts.push({ project, path, content: c.body.content, ifMatch });
        if (now && ifMatch !== `"v${now.v}"`) return { status: 412, body: { message: `The page '${path}' has already been updated by another client, so you cannot update it. Please try again.` } };
        pages[project][path] = { id: now?.id ?? nextId++, content: c.body.content, v: (now?.v ?? 0) + 1 };
        return { body: { id: pages[project][path].id, path }, headers: { etag: `"v${pages[project][path].v}"` } };
      },
    },
    {
      match: /_apis\/wiki\/wikis\/[^/]+\/pages\?/,
      respond: (c) => {
        const project = projectOf(c.url);
        const path = pathOf(c.url);
        const p = pages[project][path];
        if (!p && path !== "/") return { status: 404, body: { message: "page not found" } };
        if (/recursionLevel=full/.test(c.url)) {
          const below = Object.keys(pages[project]).filter((x) => x.startsWith(path === "/" ? "/" : `${path}/`));
          return { body: { path, subPages: below.map((x) => ({ path: x })) } };
        }
        return { body: { id: p.id, path, content: p.content }, headers: { etag: `"v${p.v}"` } };
      },
    },
    { method: "POST", match: /_apis\/wiki\/wikis\/[^/]+\/pagemoves\?/, respond: (c) => (puts.push({ project: projectOf(c.url), path: `${c.body.path} -> ${c.body.newPath}`, content: "" }), { body: {} }) },
  ];
  const f = fakeFetch(routes);
  const { dir } = makeRepo();
  let clock = NOW;
  const base = ctxFor(dir, f.fn);
  const ctx = { ...base.ctx, now: () => clock };
  const run = async (...argv: string[]) => {
    base.lines.length = 0;
    base.errs.length = 0;
    const code = await main(argv, ctx);
    return { code, out: base.lines.join(NL), err: base.errs.join(NL) };
  };
  const file = (name: string, text: string) => {
    const p = join(dir, name);
    writeFileSync(p, text, "utf8");
    return p;
  };
  return { dir, run, pages, puts, calls: f.calls, file, later: (ms: number) => (clock += ms) };
}

describe("a browser link names project, wiki and page for every wiki subcommand", () => {
  it("parses the organisation, the project, the wiki, the page id and ?pagePath", () => {
    expect(parseWikiLink(LINK)).toEqual({ org: "ferron-org", project: "docs-project", wiki: "docs-project.wiki", pageId: 41 });
    expect(parseWikiLink(`${ORG}/docs-project/_wiki/wikis/docs-project.wiki?pagePath=%2FHandbook%2FIntegration%20tests`)).toEqual({ org: "ferron-org", project: "docs-project", wiki: "docs-project.wiki", path: "/Handbook/Integration tests" });
    expect(parseWikiLink("https://ferron-org.visualstudio.com/docs-project/_wiki/wikis/docs-project.wiki/41/X")?.org).toBe("ferron-org");
    expect(parseWikiLink("/Handbook")).toBeUndefined();
  });

  it("read, pages and move go to the wiki of the link, in another project than the repository's", async () => {
    const w = world();
    let r = await w.run("wiki", "read", "--page", LINK);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Run them with the pipeline.");
    r = await w.run("wiki", "pages", "--path", `${ORG}/docs-project/_wiki/wikis/docs-project.wiki/40/Handbook`);
    expect(r.out).toContain("Integration tests");
    // a move: --page by its link, --to as a path
    r = await w.run("wiki", "move", "--page", LINK, "--to", "/Handbook/Tests", "--confirmed");
    expect(r.code).toBe(0);
    expect(w.puts.pop()).toMatchObject({ project: "docs-project", path: "/Handbook/Integration tests -> /Handbook/Tests" });
    // nothing was asked of the repository's own project
    expect(w.calls.filter((c) => c.url.includes("/test-project/_apis/wiki"))).toEqual([]);
  });

  it("a bare page id works as --page (with the wiki of the project, or of --wiki-project)", async () => {
    const w = world();
    let r = await w.run("wiki", "read", "--page", "1");
    expect(r.code).toBe(0);
    expect(r.out).toBe("# Home" + NL);
    r = await w.run("wiki", "read", "--page", "41", "--wiki", "docs-project.wiki", "--wiki-project", "docs-project");
    expect(r.code).toBe(0);
    expect(r.out).toContain("# Integration tests");
  });
});

describe("the wiki of the last link is remembered for this folder", () => {
  it("a later call with only a path uses that wiki and says so in one line; after 12 hours it is the default wiki again", async () => {
    const w = world();
    await w.run("wiki", "read", "--page", LINK);
    let r = await w.run("wiki", "read", "--page", "/Handbook");
    expect(r.code).toBe(0);
    expect(r.out).toBe("# Handbook" + NL);
    expect(r.err).toBe("dpek: wiki docs-project.wiki of project docs-project: the wiki of the link used earlier in this folder (another wiki: --wiki <name> --wiki-project <project>)");
    // a call that names the wiki or the project itself is never redirected
    r = await w.run("wiki", "read", "--page", "/Home", "--wiki", "test-project.wiki");
    expect(r.out).toBe("# Home" + NL);
    expect(r.err).toBe("");
    // the wikis of a project are about that project
    r = await w.run("wiki", "list");
    expect(r.out).toContain("test-project.wiki");
    expect(r.err).toBe("");
    w.later(13 * 3_600_000);
    r = await w.run("wiki", "read", "--page", "/Home");
    expect(r.code).toBe(0);
    expect(r.out).toBe("# Home" + NL);
    expect(r.err).toBe("");
  });

  it("a path that is not in the default wiki: the answer names the wiki it looked in and the other wikis with their flags", async () => {
    const w = world();
    const r = await w.run("wiki", "read", "--page", "/Handbook/Integration tests");
    expect(r.code).toBe(1);
    expect(r.err.split(NL)).toEqual([
      `dpek: page /Handbook/Integration tests not found in wiki test-project.wiki of project test-project (the default wiki of this repository's project). Check the path: dpek wiki pages --wiki "test-project.wiki" --wiki-project "test-project"; or pass the page's link from the browser as --page. Other wikis you can read (add these flags to look there):`,
      '  --wiki "docs-project.wiki" --wiki-project "docs-project"',
    ]);
    // with exactly those flags the page is found
    const ok = await w.run("wiki", "read", "--page", "/Handbook/Integration tests", "--wiki", "docs-project.wiki", "--wiki-project", "docs-project");
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("# Integration tests");
    // a wiki name of another project says where to look
    const named = await w.run("wiki", "read", "--page", "/Handbook", "--wiki", "docs-project.wiki");
    expect(named.err).toContain("wiki 'docs-project.wiki' not found in project 'test-project'; available: test-project.wiki (a wiki of another project: add --wiki-project <project>, or pass the page's link from the browser)");
  });
});

describe("dpek wiki create --parent <link|path> --title", () => {
  it("creates a child page below the page of a link; a page that exists is named by its link", async () => {
    const w = world();
    const body = w.file("child.md", "# Negative tests" + NL);
    let r = await w.run("wiki", "create", "--parent", LINK, "--title", "Negative tests", "--content-file", body, "--confirmed");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(w.puts).toEqual([{ project: "docs-project", path: "/Handbook/Integration tests/Negative tests", content: "# Negative tests" + NL, ifMatch: undefined }]);
    expect(r.out).toBe(`created docs-project.wiki/Handbook/Integration tests/Negative tests (17 chars): ${ORG}/docs-project/_wiki/wikis/docs-project.wiki/100/Negative-tests`);
    // again: it exists, and the answer gives its link (nothing is overwritten)
    r = await w.run("wiki", "create", "--parent", LINK, "--title", "Negative tests", "--content-file", body, "--confirmed");
    expect(r.code).toBe(1);
    expect(r.err).toContain(`page /Handbook/Integration tests/Negative tests already exists in docs-project.wiki: ${ORG}/docs-project/_wiki/wikis/docs-project.wiki/100/Negative-tests . Nothing was created`);
    expect(w.puts).toHaveLength(1);
    // the link of the child itself as --page: the same answer
    r = await w.run("wiki", "create", "--page", LINK, "--body-file", body, "--confirmed");
    expect(r.err).toContain(`page /Handbook/Integration tests already exists in docs-project.wiki: ${LINK}`);
  });

  it("a parent that is not there: named, nothing created; --parents makes the missing pages as empty pages", async () => {
    const w = world();
    let r = await w.run("wiki", "create", "--parent", "/Runbooks/Fabric", "--title", "Restore", "--wiki", "docs-project.wiki", "--wiki-project", "docs-project", "--confirmed");
    expect(r.code).toBe(1);
    expect(r.err).toContain("parent page /Runbooks/Fabric does not exist in docs-project.wiki: nothing was created. Make the missing pages above it too with --parents");
    expect(w.puts).toEqual([]);
    r = await w.run("wiki", "create", "--parent", "/Runbooks/Fabric", "--title", "Restore", "--parents", "--wiki", "docs-project.wiki", "--wiki-project", "docs-project", "--confirmed");
    expect(r.code).toBe(0);
    expect(w.puts.map((p) => [p.path, p.content])).toEqual([["/Runbooks", ""], ["/Runbooks/Fabric", ""], ["/Runbooks/Fabric/Restore", ""]]);
    expect(r.out).toContain("with the empty page(s) above it: /Runbooks, /Runbooks/Fabric");
    // --title is a name, --parent needs it
    expect((await w.run("wiki", "create", "--parent", "/Runbooks", "--title", "A/B")).err).toContain("--title is the name of the page, without a slash");
    expect((await w.run("wiki", "create", "--parent", "/Runbooks")).err).toContain('dpek wiki create --parent needs the name of the new page: --title "<title>"');
  });
});

describe("dpek wiki read --out", () => {
  it("writes the page as UTF-8 without a byte order mark and prints one line", async () => {
    const w = world();
    w.pages["docs-project"]["/Handbook"].content = ["# Handbook", "", "één café, 2 × per dag", ""].join(NL);
    const out = join(w.dir, "sub", "handbook.md");
    const r = await w.run("wiki", "read", "--page", `${ORG}/docs-project/_wiki/wikis/docs-project.wiki/40/Handbook`, "--out", out);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`written: ${out} (3 lines, UTF-8) from docs-project.wiki/Handbook`);
    const bytes = readFileSync(out);
    expect([bytes[0], bytes[1], bytes[2]]).not.toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes.toString("utf8")).toBe(["# Handbook", "", "één café, 2 × per dag", ""].join(NL));
  });
});

describe("dpek wiki update --publish in one call", () => {
  const NEW = ["# Integration tests", "", "Run them with the pipeline.", "", "## Scenarios", "", "One scenario.", "A second scenario.", ""].join(NL);

  it("without --publish: the diff only; with --publish: the diff and the new version, one call", async () => {
    const w = world();
    const body = w.file("page.md", NEW);
    let r = await w.run("wiki", "update", "--page", LINK, "--body-file", body);
    expect(r.out).toContain("docs-project.wiki/Handbook/Integration tests: +1 -0 (not published, pass --publish)");
    expect(w.puts).toEqual([]);
    r = await w.run("wiki", "update", "--page", LINK, "--body-file", body, "--publish", "--confirmed");
    expect(r.code).toBe(0);
    const lines = r.out.split(NL);
    expect(lines[0]).toBe("docs-project.wiki/Handbook/Integration tests: +1 -0 published");
    expect(r.out).toMatch(/^\+\s+8 A second scenario\.$/m);
    expect(w.puts).toEqual([{ project: "docs-project", path: "/Handbook/Integration tests", content: NEW, ifMatch: '"v1"' }]);
    expect(w.pages["docs-project"]["/Handbook/Integration tests"].content).toBe(NEW);
  });

  it("a page someone else changed meanwhile (other lines): retried once on the newest version, both changes are in", async () => {
    let first = true;
    const w = world({
      onPut: (project, path, pages) => {
        if (!first) return;
        first = false;
        // another client publishes between the read and the write: a new first paragraph
        pages[path] = { ...pages[path], content: pages[path].content.replace("Run them with the pipeline.", "Run them with the nightly pipeline."), v: pages[path].v + 1 };
      },
    });
    const r = await w.run("wiki", "update", "--page", LINK, "--body-file", w.file("page.md", NEW), "--publish", "--confirmed");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out.split(NL)[0]).toBe("docs-project.wiki/Handbook/Integration tests: +1 -0 published (retried once on the newest version: someone else changed other lines of this page meanwhile, both changes are in)");
    expect(w.puts.map((p) => p.ifMatch)).toEqual(['"v1"', '"v2"']);
    const now = w.pages["docs-project"]["/Handbook/Integration tests"].content;
    expect(now).toContain("Run them with the nightly pipeline.");
    expect(now).toContain("A second scenario.");
  });

  it("the same lines were changed: nothing is published and the message says to read again", async () => {
    let first = true;
    const w = world({
      onPut: (project, path, pages) => {
        if (!first) return;
        first = false;
        pages[path] = { ...pages[path], content: pages[path].content.replace("One scenario.", "Two scenarios."), v: pages[path].v + 1 };
      },
    });
    const r = await w.run("wiki", "update", "--page", LINK, "--body-file", w.file("page.md", NEW), "--publish", "--confirmed");
    expect(r.code).toBe(1);
    expect(r.err).toContain("docs-project.wiki/Handbook/Integration tests was changed by someone else while you worked, in the same lines: nothing was published. Read it again (dpek wiki read --page \"/Handbook/Integration tests\" --wiki \"docs-project.wiki\" --out <file>)");
    expect(w.puts).toHaveLength(1);
    expect(w.pages["docs-project"]["/Handbook/Integration tests"].content).toContain("Two scenarios.");
  });
});

describe("dpek wiki help is a list of subcommands, each with one line", () => {
  const bytes = (s: string) => Buffer.byteLength(s, "utf8");

  it("dpek wiki --help and dpek wiki: every subcommand with what it does, within the help limit", async () => {
    const w = world();
    const h = await w.run("wiki", "--help");
    expect(h.code).toBe(0);
    for (const line of ["list: the wikis of the project", "read: a page; --out <file> writes it as UTF-8", "create: a new page below --parent, named --title", "update: the diff of a page; --publish also publishes it", "browse: every wiki of the organisation, as JSON", "flags of one: dpek wiki <sub> --help"]) expect(h.out.split(NL)).toContain(line);
    expect(bytes(h.out)).toBeLessThanOrEqual(HELP_MAX_BYTES);
    const none = await w.run("wiki");
    expect(none.err).toContain("read: a page; --out <file> writes it as UTF-8");
    // one subcommand: its own line with its flags
    const one = await w.run("wiki", "create", "--help");
    expect(one.out).toContain('dpek wiki create --parent <link|/Parent> --title "<title>" [--content-file f] [--parents]');
    expect((await w.run("wiki", "read", "--help")).out).toContain("dpek wiki read --page <link|/Path|page id> [--out <file>]");
  });

  it("dpek wiki browse and dpek wiki browse --help list the subcommands; browse <sub> --help gives the flags of that one", async () => {
    const w = world();
    const bare = await w.run("wiki", "browse");
    expect(bare.code).toBe(0);
    const help = await w.run("wiki", "browse", "--help");
    expect(help.out).toBe(bare.out);
    for (const line of ["wikis: every wiki you can read", "page: markdown, ETag, last change", "publish: a new version of a page (needs its ETag)", "delete: a page and its subpages", "flags of one: dpek wiki browse <sub> --help"]) expect(help.out.split(NL)).toContain(line);
    expect(bytes(help.out)).toBeLessThanOrEqual(HELP_MAX_BYTES);
    const page = await w.run("wiki", "browse", "page", "--help");
    expect(page.out).toMatch(/^dpek wiki browse page --project P --wiki W --path \/Page \[--version SHA\]/);
    const wrong = await w.run("wiki", "browse", "pagez");
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain("unknown subcommand 'pagez' of dpek wiki browse");
    expect(wrong.err).toContain("page: markdown, ETag, last change");
  });
});

describe("a page the agent picked is written only after the user's yes on its link", () => {
  const NEW = ["# Integration tests", "", "A new line.", ""].join(NL);

  it("asks with the page's link (exit 3, nothing written); --confirmed writes; the yes is remembered for that page", async () => {
    const w = world();
    const body = w.file("page.md", NEW);
    let r = await w.run("wiki", "update", "--page", "/Handbook/Integration tests", "--wiki", "docs-project.wiki", "--wiki-project", "docs-project", "--body-file", body, "--publish");
    expect(r.code).toBe(3);
    expect(r.err).toContain("nothing was written: page /Handbook/Integration tests would be changed (wiki docs-project.wiki, project docs-project), and the user has not named this page");
    expect(r.err).toContain(`"Is dit de pagina die je bedoelt? ${ORG}/docs-project/_wiki/wikis/docs-project.wiki?pagePath=%2FHandbook%2FIntegration%20tests"`);
    expect(r.err).toContain('After their yes: dpek wiki update --page "/Handbook/Integration tests" --wiki docs-project.wiki --wiki-project docs-project --body-file');
    expect(w.puts).toEqual([]);
    r = await w.run("wiki", "update", "--page", "/Handbook/Integration tests", "--wiki", "docs-project.wiki", "--wiki-project", "docs-project", "--body-file", body, "--publish", "--confirmed");
    expect(r.code).toBe(0);
    expect(w.puts.length).toBe(1);
    // the next change of the same page in this chat: no second question
    const body2 = w.file("page2.md", NEW + "More." + NL);
    r = await w.run("wiki", "update", "--page", "/Handbook/Integration tests", "--wiki", "docs-project.wiki", "--wiki-project", "docs-project", "--body-file", body2, "--publish");
    expect(r.code).toBe(0);
    expect(w.puts.length).toBe(2);
  });

  it("a move asks every time; a new page shows the link of the page it goes under", async () => {
    const w = world();
    let r = await w.run("wiki", "create", "--parent", LINK, "--title", "Negative tests", "--content-file", w.file("n.md", "# N" + NL));
    expect(r.code).toBe(3);
    expect(r.err).toContain("a new page /Handbook/Integration tests/Negative tests would be made under this page");
    expect(r.err).toContain("pagePath=%2FHandbook%2FIntegration%20tests\"");
    r = await w.run("wiki", "move", "--page", LINK, "--to", "/Handbook/Tests");
    expect(r.code).toBe(3);
    expect(r.err).toContain("page /Handbook/Integration tests would be moved");
  });
});
