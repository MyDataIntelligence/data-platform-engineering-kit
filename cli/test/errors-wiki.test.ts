import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Ctx } from "../src/lib/context.js";
import { repoClient } from "../src/lib/context.js";
import { attachToPr, PAGE_MARK, renderCategoryPage, renderSection, withSection, wikiPages } from "../src/lib/errorsWiki.js";
import { isEnvironmentError, readIndex, recordErrors, showRedacted, updateIndex, type TeamEntry } from "../src/lib/workErrors.js";
import { commands, main } from "../src/router.js";
import { fakeFetch, sh, type Route } from "./helpers.js";

// Synthetic team: an error fixed on a feature branch rides along with its PR; after the merge it goes to the team
// repository with the Bug of that PR, and the wiki gets a main page and a page per category.

const NOW = Date.parse("2026-12-07T10:00:00Z");
const HEAD = "a".repeat(40);
const bases: string[] = [];
afterEach(() => {
  for (const b of bases.splice(0)) rmSync(b, { recursive: true, force: true, maxRetries: 3 });
});

const WORK = "/test-project/_apis/git/repositories/test-repo";
const TEAM = "/_apis/git/repositories/team-knowledge";
const itemPath = (url: string) => decodeURIComponent(/[?&]path=([^&]+)/.exec(url)?.[1] ?? "").replace(/\+/g, " ");

interface Got {
  patches: any[];
  pushes: any[];
  prs: any[];
  puts: { path: string; content: string; ifMatch?: string }[];
}

function world(o: { prStatus?: () => string; teamYaml?: string; refusePush?: boolean; wikiPages?: Record<string, string>; noTeam?: boolean; wikiReadStatus?: (path: string) => number | undefined } = {}) {
  const base = mkdtempSync(join(tmpdir(), "dpek-errwiki-"));
  bases.push(base);
  const cwd = join(base, "work");
  mkdirSync(cwd);
  sh(cwd, ["init", "-b", "main"]);
  sh(cwd, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
  // noTeam: a repository without a team.yaml on a PC without a team repository (the default mode)
  if (o.noTeam) writeFileSync(join(cwd, "README.md"), "x\n", "utf8");
  else {
    mkdirSync(join(cwd, ".agents/skills/_shared/references"), { recursive: true });
    writeFileSync(join(cwd, ".agents/skills/_shared/references/team.yaml"), "language: nl\n", "utf8");
  }
  sh(cwd, ["add", "."]);
  sh(cwd, ["commit", "-m", "init"]);
  sh(cwd, ["checkout", "-b", "feature/12-orders"]);
  const got: Got = { patches: [], pushes: [], prs: [], puts: [] };
  let description = "## Samenvatting\n\nDe orders laden.\n";
  const files: Record<string, string> = { "/.agents/skills/_shared/references/team.yaml": o.teamYaml ?? "language: nl\n" };
  const wiki: Record<string, string> = { ...(o.wikiPages ?? {}) };
  const routes: Route[] = [
    // the work repository: the PR of the branch
    { method: "PATCH", match: new RegExp(`${WORK}/pullrequests/42\\?`), respond: (c) => (got.patches.push(c.body), (description = c.body.description ?? description), { body: {} }) },
    { match: new RegExp(`${WORK}/pullRequests/42/workitems`), respond: () => ({ body: { value: [{ id: "77" }] } }) },
    { match: new RegExp(`${WORK}/pullrequests/42\\?`), respond: () => ({ body: { pullRequestId: 42, status: o.prStatus?.() ?? "active", title: "Orders: eerst de kopieerjob", description, sourceRefName: "refs/heads/feature/12-orders", targetRefName: "refs/heads/staging" } }) },
    { match: new RegExp(`${WORK}/pullrequests\\?`), respond: () => ({ body: { value: [{ pullRequestId: 42, status: "active", description, sourceRefName: "refs/heads/feature/12-orders", targetRefName: "refs/heads/staging" }] } }) },
    { match: /_apis\/wit\/workitems\?/, respond: () => ({ body: { value: [{ id: 77, fields: { "System.WorkItemType": "Bug", "System.Title": "Notebook nb_orders faalt na deploy", "System.AreaPath": "test-project\\Fabric", "Microsoft.VSTS.TCM.ReproSteps": "<div>De default lakehouse wees naar DEV.</div>" } }] } }) },
    // the team repository: its files change with a push
    { match: new RegExp(`${TEAM}/refs\\?.*filter=heads%2Fmain`), respond: () => ({ body: { value: [{ name: "refs/heads/main", objectId: HEAD }] } }) },
    { match: new RegExp(`${TEAM}/refs\\?`), respond: () => ({ body: { value: [] } }) },
    { match: new RegExp(`${TEAM}/items\\?`), respond: (c) => (files[itemPath(c.url)] === undefined ? { status: 404, body: { message: "not found" } } : { body: { path: itemPath(c.url), content: files[itemPath(c.url)] } }) },
    {
      method: "POST",
      match: new RegExp(`${TEAM}/pushes\\?`),
      respond: (c) => {
        got.pushes.push(c.body);
        if (o.refusePush && c.body.refUpdates[0].name === "refs/heads/main") return { status: 403, body: { message: "TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch." } };
        if (c.body.refUpdates[0].name === "refs/heads/main") for (const ch of c.body.commits[0].changes) files[ch.item.path] = ch.newContent.content;
        return { body: { commits: [{ commitId: "c".repeat(40) }] } };
      },
    },
    { method: "POST", match: new RegExp(`${TEAM}/pullrequests\\?`), respond: (c) => (got.prs.push(c.body), { body: { pullRequestId: 31 } }) },
    { match: new RegExp(`${TEAM}\\?`), respond: () => ({ body: { id: "r1", defaultBranch: "refs/heads/main" } }) },
    // the wiki: pages are made when missing
    { match: /_apis\/wiki\/wikis\?/, respond: () => ({ body: { value: [{ id: "w1", name: "test-project.wiki", type: "projectWiki", projectId: "p1", repositoryId: "wr1" }] } }) },
    { match: /_apis\/projects\?/, respond: () => ({ body: { value: [{ id: "p1", name: "test-project" }] } }) },
    {
      method: "PUT",
      match: /wikis\/(w1|test-project\.wiki)\/pages\?/,
      respond: (c) => {
        const path = itemPath(c.url);
        got.puts.push({ path, content: c.body.content, ifMatch: c.headers?.["If-Match"] });
        wiki[path] = c.body.content;
        return { body: { path }, headers: { etag: '"e2"' } };
      },
    },
    { match: /wikis\/(w1|test-project\.wiki)\/pages\/52927/, respond: () => ({ body: { id: 52927, path: "/Fabric" } }) },
    {
      match: /wikis\/(w1|test-project\.wiki)\/pages\?/,
      respond: (c) => {
        const failed = o.wikiReadStatus?.(itemPath(c.url));
        if (failed) return { status: failed, body: { message: "the wiki did not answer" } };
        return wiki[itemPath(c.url)] === undefined ? { status: 404, body: { message: "page not found" } } : { body: { path: itemPath(c.url), content: wiki[itemPath(c.url)] }, headers: { etag: '"e1"' } };
      },
    },
  ];
  const f = fakeFetch(routes);
  const lines: string[] = [];
  const errs: string[] = [];
  const env: NodeJS.ProcessEnv = { DPEK_ADO_PAT: "synthetic-pat", DPEK_ADO_ORG: "ferron-org", DPEK_HOME: join(base, "home"), DPEK_CONFIG_HOME: join(base, "config"), DPEK_REPEAT_FILE: join(base, "repeat.json") };
  mkdirSync(env.DPEK_CONFIG_HOME!, { recursive: true });
  if (!o.noTeam) writeFileSync(join(env.DPEK_CONFIG_HOME!, "team-source.json"), JSON.stringify({ default: { project: "test-project", repo: "team-knowledge" } }), "utf8");
  let clock = NOW;
  const ctx: Ctx = { cwd, env, fetch: f.fn, out: (l) => lines.push(l), err: (l) => errs.push(l), sleep: async () => {}, now: () => clock };
  const run = async (...argv: string[]) => {
    lines.length = 0;
    errs.length = 0;
    const code = await main(argv, ctx, commands);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  return { cwd, env, ctx, run, got, files, wiki, calls: f.calls, description: () => description, later: (ms: number) => (clock += ms) };
}

const LEARN = ["errors", "learn", "--error", "KeyError: 'orders_20261207' in load_orders", "--source", "pipeline", "--title", "Tabel orders van vandaag ontbreekt", "--cause", "De laadjob leest de tabel voordat de kopieerjob hem maakte.", "--fix", "Draai eerst de kopieerjob."];

describe("a fix rides along with the PR of its branch", () => {
  it("errors learn puts a section in the open PR and says so; the section is replaced, never doubled", async () => {
    const w = world();
    let r = await w.run(...LEARN);
    expect(r.err).toBe("");
    expect(r.out).toContain("fix saved for error");
    expect(r.out).toContain("in PR !42 (section Fixed errors, 1 error(s)); after the merge dpek adds them to the team list and the wiki");
    expect(w.description()).toContain("## Fixed errors");
    expect(w.description()).toContain("| Tabel orders van vandaag ontbreekt | De laadjob leest de tabel voordat de kopieerjob hem maakte. | Draai eerst de kopieerjob. |");
    const e = Object.values(readIndex(w.env).entries)[0];
    expect(e.fixedIn).toEqual({ org: "ferron-org", project: "test-project", repo: "test-repo", pr: 42, url: "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42" });
    r = await w.run("errors", "learn", "--error", "ValueError: lakehouse lh_sales not found", "--source", "notebook", "--cause", "De notebook wees naar de DEV-lakehouse.", "--fix", "parameter.yml find_replace met $items.");
    expect(r.out).toContain("2 error(s)");
    expect(w.description().match(/## Fixed errors/g)).toHaveLength(1);
    expect(w.description()).toContain("De orders laden.");
  });

  it("the section in a description: put in, replaced, and taken out", () => {
    const one = renderSection([{ id: "a", source: "pipeline", message: "x", first: "", last: "", count: 1, status: "draft", cause: "c|d", fix: "f" }], false);
    expect(one).toContain("| x | c\\|d | f |");
    const d1 = withSection("## Summary\n\ntext\n", one);
    expect(withSection(d1, one)).toBe(d1);
    expect(withSection(d1, undefined)).toBe("## Summary\n\ntext\n");
  });
});

describe("what leaves this PC holds no credential and no person's folder", () => {
  const TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const LINE = `subprocess.CalledProcessError: Command 'git clone https://build:${TOKEN}@dev.azure.com/ferron-org/test-project/_git/packages' returned non-zero exit status 128 in C:\\Users\\test.user\\source\\repos\\dwh`;

  it("a new error line: the pull request, the team repository, the wiki and this PC's own log are without it", async () => {
    const w = world({ prStatus: () => "completed" });
    await w.run("errors", "learn", "--error", LINE, "--source", "pipeline", "--title", "Het pakket kan niet gekloond worden", "--cause", "De URL in packages.yml had een verlopen token.", "--fix", "Gebruik de URL zonder token.");
    await w.run("errors", "publish");
    const left = [JSON.stringify(w.got.patches), JSON.stringify(w.got.pushes), JSON.stringify(w.got.puts), readFileSync(join(w.env.DPEK_CONFIG_HOME!, "errors", "index.json"), "utf8")];
    expect(w.got.patches.length && w.got.pushes.length && w.got.puts.length).toBeTruthy();
    for (const text of left) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain("test.user");
    }
    expect(w.wiki["/Bekende fouten/CICD"]).toContain("https://build:<redacted>@dev.azure.com/ferron-org/test-project/_git/packages");
  });

  it("an entry an older version kept as it came: cleaned where it is written out", async () => {
    const w = world({ prStatus: () => "completed", noTeam: true });
    await w.run(...LEARN);
    updateIndex(w.env, (index) => {
      for (const e of Object.values(index.entries)) Object.assign(e, { message: LINE, title: undefined, cause: `Token ${TOKEN} was verlopen.` });
    });
    w.got.patches.length = 0;
    await attachToPr(repoClient(w.ctx).client, w.env, "feature/12-orders", true, undefined, false);
    await w.run("errors", "publish");
    expect(w.got.patches.length && w.got.puts.length).toBeTruthy();
    for (const text of [JSON.stringify(w.got.patches), JSON.stringify(w.got.puts)]) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain("test.user");
    }
  });

  it("a team entry an older version kept as it came: the team repository's index, INDEX.md and FAQ, and the FAQ on the wiki, are without it", async () => {
    const w = world({ prStatus: () => "completed", wikiPages: { "/FAQ": "oude tekst" } });
    const old: TeamEntry = { id: "0123456789", source: "pipeline", area: "cicd", slug: "pakket-kan-niet-gekloond-worden", title: `Pakket ${TOKEN}`, error: LINE, cause: `Token ${TOKEN} was verlopen.`, fix: "Vraag test.user@example.test om een nieuwe.", first: "2026-11-01", last: "2026-11-02", count: 2, approved: "2026-11-02" };
    w.files["/known-errors/index.json"] = JSON.stringify({ version: 1, entries: [old] });
    w.files["/FAQ.md"] = `# FAQ: bekende fouten\n\n### Pakket\n\n- Fout: \`${LINE}\`\n- Oorzaak: Token ${TOKEN} was verlopen.\n`;
    // the FAQ as an older version wrote it goes on the wiki cleaned
    expect((await w.run("errors", "publish", "--wiki", "/FAQ")).code).toBe(0);
    expect(w.got.puts.map((p) => p.path)).toEqual(["/FAQ"]);
    // the next publish writes the team repository's index, INDEX.md and FAQ again from every entry
    await w.run(...LEARN);
    await w.run("errors", "publish");
    expect(w.got.pushes).toHaveLength(1);
    const paths = w.got.pushes[0].commits[0].changes.map((c: { item: { path: string } }) => c.item.path);
    expect(paths).toEqual(expect.arrayContaining(["/known-errors/index.json", "/known-errors/cicd/INDEX.md", "/FAQ.md"]));
    for (const text of [JSON.stringify(w.got.pushes), JSON.stringify(w.got.puts), w.files["/known-errors/index.json"], w.files["/FAQ.md"]]) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain("test.user");
    }
    // its id and file name stay
    expect((JSON.parse(w.files["/known-errors/index.json"]).entries as TeamEntry[]).find((e) => e.id === old.id)).toMatchObject({ slug: old.slug, count: 2 });
  });

  it("the file of a team entry an older version kept as it came is written again without it, also when that entry is not approved again", async () => {
    const w = world({ prStatus: () => "completed" });
    const old: TeamEntry = { id: "0123456789", source: "pipeline", area: "cicd", slug: "pakket-kan-niet-gekloond-worden", title: "Pakket kan niet gekloond worden", error: LINE, cause: `Token ${TOKEN} was verlopen.`, fix: "Vraag test.user@example.test om een nieuwe.", first: "2026-11-01", last: "2026-11-02", count: 2, approved: "2026-11-02" };
    const clean: TeamEntry = { id: "9876543210", source: "pipeline", area: "dbt", slug: "model-faalt", title: "Model faalt", error: "Database Error in model orders", cause: "Een kolom ontbrak.", fix: "Voeg de kolom toe.", first: "2026-11-01", last: "2026-11-02", count: 1, approved: "2026-11-02" };
    const item = "/known-errors/cicd/pakket-kan-niet-gekloond-worden.md";
    w.files["/known-errors/index.json"] = JSON.stringify({ version: 1, entries: [old, clean] });
    w.files[item] = `# Pakket\n\n- Fout: \`${LINE}\`\n\n## Oorzaak\n\nToken ${TOKEN} was verlopen.\n`;
    w.files["/known-errors/dbt/model-faalt.md"] = "# Model faalt\n\nMet de hand bijgewerkt.\n";
    await w.run(...LEARN);
    await w.run("errors", "publish");
    const paths = w.got.pushes[0].commits[0].changes.map((c: { item: { path: string } }) => c.item.path);
    expect(paths).toContain(item);
    expect(w.files[item]).not.toContain(TOKEN);
    expect(w.files[item]).not.toContain("test.user");
    expect(w.files[item]).toContain("Token `<redacted>` was verlopen.");
    // the file of an entry that holds nothing to clean is left as the team keeps it
    expect(paths).not.toContain("/known-errors/dbt/model-faalt.md");
    expect(w.files["/known-errors/dbt/model-faalt.md"]).toBe("# Model faalt\n\nMet de hand bijgewerkt.\n");
  });

  it("a redacted value shows in the pull request, the team repository and the wiki: a code span, never a bare <redacted> tag", async () => {
    // outside a code span Azure DevOps takes "<redacted>" for an unknown tag and shows nothing
    const bare = (md: string) => md.replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, "").includes("<redacted>");
    // text already in a code span or block stays as it is, and a second pass changes nothing
    const md = "Set password=<redacted>, then `az login -p <redacted>`; ``a`<redacted>`` and\n```\nkey: <redacted>\n```\n";
    const shown = showRedacted(md);
    expect(shown).toBe("Set password=`<redacted>`, then `az login -p <redacted>`; ``a`<redacted>`` and\n```\nkey: <redacted>\n```\n");
    expect(showRedacted(shown)).toBe(shown);
    // a stray backtick opens no code span: not over the lines below it, nor over the next cell of a table row; the span on
    // its own line takes two backticks
    const stray = "Set `x in config <redacted>\n\n| a | password=<redacted> |\n`dpek errors learn <id>`\n| Login | ran `az login | Set password=<redacted>, then `dpek errors status` |";
    expect(showRedacted(stray)).toBe("Set `x in config ``<redacted>``\n\n| a | password=`<redacted>` |\n`dpek errors learn <id>`\n| Login | ran `az login | Set password=`<redacted>`, then `dpek errors status` |");
    expect(showRedacted(showRedacted(stray))).toBe(showRedacted(stray));
    const w = world({ prStatus: () => "completed", wikiPages: { "/FAQ": "oude tekst" } });
    await w.run("errors", "learn", "--error", "Login failed for user 'etl' (password=Synthetic-Pw-9)", "--source", "pipeline", "--title", "Login met password=Synthetic-Pw-9 faalt", "--cause", "De pipeline gaf password=Synthetic-Pw-9 mee.", "--fix", "Zet client_secret='Synthetic-Secret-9' in de variabele groep.");
    expect(w.description()).toContain("`<redacted>`");
    expect(bare(w.description())).toBe(false);
    await w.run("errors", "publish");
    const files = Object.entries(w.files).filter(([p]) => p.endsWith(".md"));
    expect(files.length).toBeGreaterThanOrEqual(3);
    for (const [path, text] of files) expect(bare(text), path).toBe(false);
    expect(w.got.puts.length).toBeGreaterThan(0);
    for (const p of w.got.puts) expect(bare(p.content), p.path).toBe(false);
    expect(w.got.puts.some((p) => p.content.includes("client_secret=`<redacted>`"))).toBe(true);
    expect((await w.run("errors", "publish", "--wiki", "/FAQ")).code).toBe(0);
    expect(bare(w.wiki["/FAQ"])).toBe(false);
    // the FAQ is cleaned again on its way to the wiki: the error line keeps the end of its code span
    expect(w.wiki["/FAQ"]).toContain("- Fout: `Login failed for user 'etl' (password=<redacted>`\n");
    for (const text of [JSON.stringify(w.got.pushes), JSON.stringify(w.got.puts), JSON.stringify(w.got.patches)]) expect(text).not.toContain("Synthetic-");
  });
});

describe("after the merge: team repository, the Bug of the PR, and the wiki per category", () => {
  it("nothing before the merge; after it one commit, the wiki pages made, and errors status tells it all", async () => {
    let status = "active";
    const w = world({ prStatus: () => status, teamYaml: "language: nl\nknownErrors:\n  wikiPage: /Bekende fouten\n" });
    await w.run(...LEARN);
    let r = await w.run("errors", "publish");
    expect(r.out).toContain("1 fix(es) wait for the merge of their pull request");
    expect(w.got.pushes).toHaveLength(0);
    expect((await w.run("errors", "status")).out).toContain("waiting for a merge: PR !42 (1)");

    status = "completed";
    r = await w.run("errors", "publish");
    expect(r.err).toBe("");
    expect(r.out).toContain("known errors: 1 error(s) + 1 bug(s) of PR !42 added to the team repository (team-knowledge, main)");
    expect(r.out).toMatch(/wiki updated: 3 page\(s\), 2 row\(s\)/);
    // one commit on main: the review was the PR of the fix
    expect(w.got.pushes).toHaveLength(1);
    expect(w.got.pushes[0].refUpdates[0].name).toBe("refs/heads/main");
    const index = JSON.parse(w.files["/known-errors/index.json"]).entries as TeamEntry[];
    expect(index.map((e) => `${e.area}:${e.title}`).sort()).toEqual(["cicd:Tabel orders van vandaag ontbreekt", "fabric:Notebook nb_orders faalt na deploy"]);
    expect(index.find((e) => e.area === "cicd")!.links).toContain("https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42");
    // the wiki: a main page and a page per category
    expect(w.got.puts.map((p) => p.path).sort()).toEqual(["/Bekende fouten", "/Bekende fouten/CICD", "/Bekende fouten/Fabric"]);
    expect(w.wiki["/Bekende fouten"]).toContain("| [CICD](/Bekende%20fouten/CICD) | 1 |");
    // a category page: dpek's mark, the title, a table of contents, then one section per error (no table)
    expect(w.wiki["/Bekende fouten/CICD"].split("\n").slice(0, 16)).toEqual([
      "<!-- dpek:known-errors: generated by dpek; changes here are overwritten -->",
      "# Bekende fouten: CICD",
      "",
      "[[_TOC_]]",
      "",
      "## Tabel orders van vandaag ontbreekt",
      "",
      "**Symptoom**: `KeyError: 'orders_20261207' in load_orders`",
      "",
      "**Oplossing**: De laadjob leest de tabel voordat de kopieerjob hem maakte. Draai eerst de kopieerjob.",
      "",
      "<sub>1 x gezien, laatst 2026-12-07 · [PR !42](https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42)</sub>",
      "",
      "---",
      "",
      "<sub>Bijgewerkt door dpek op 2026-12-07. Wijzig een fout in de teamrepository (`known-errors/`), niet hier: deze pagina wordt overschreven.</sub>",
    ]);
    expect(w.wiki["/Bekende fouten/CICD"]).not.toContain("| Fout |");
    expect(w.wiki["/Bekende fouten/Fabric"]).toContain("De default lakehouse wees naar DEV.");
    expect(w.wiki["/Bekende fouten/Fabric"]).toContain("[Bug 77](https://dev.azure.com/ferron-org/test-project/_workitems/edit/77)");

    const st = (await w.run("errors", "status")).out;
    expect(st).toContain("wiki page: /Bekende fouten (team.yaml)");
    expect(st).toContain("last wiki update: 2026-12-07 10:00");
    expect(st).toContain("2 row(s) on 3 page(s)");
    expect(st).toContain("waiting for a merge: nothing");
    expect(st).toContain("published 2026-12-07: 1 error(s) + 1 bug(s) of https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42");
    // published once: again changes nothing
    r = await w.run("errors", "publish");
    expect(w.got.pushes).toHaveLength(1);
  });

  it("a policy on the team repository: a pull request there instead; the wiki waits for its merge", async () => {
    const w = world({ prStatus: () => "completed", refusePush: true });
    await w.run(...LEARN);
    const r = await w.run("errors", "publish");
    expect(r.out).toContain("proposed in the team repository: https://dev.azure.com/ferron-org/test-project/_git/team-knowledge/pullrequest/31 (a branch policy refused a direct commit)");
    expect(w.got.prs[0].targetRefName).toBe("refs/heads/main");
    expect(w.got.puts).toHaveLength(0);
    expect((await w.run("errors", "status")).out).toContain("wiki page: /Bekende fouten (default");
  });

  it("the page of this PC (asked by the installer) is used when team.yaml has none; status runs from dpek status when due", async () => {
    const w = world({ prStatus: () => "completed" });
    expect((await w.run("errors", "wiki", "set", "/Fouten")).out).toContain("wiki page for the known errors on this PC, for every repository: /Fouten");
    expect((await w.run("errors", "wiki", "show")).out).toBe("/Fouten (this PC)");
    await w.run(...LEARN);
    const r = await w.run("status");
    expect(r.out).toContain("added to the team repository");
    expect(r.out).toContain("wiki updated:");
    expect(w.got.puts.map((p) => p.path)).toContain("/Fouten/CICD");
  });
});

describe("one setting for every repository, on by default", () => {
  it("nothing set: the tables go to /Bekende fouten of the project wiki", async () => {
    const w = world({ prStatus: () => "completed" });
    expect((await w.run("errors", "wiki", "show")).out).toContain("/Bekende fouten (default: another page for all repositories: dpek errors wiki set <link of the page>)");
    await w.run(...LEARN);
    const r = await w.run("errors", "publish");
    expect(r.out).toContain("wiki updated:");
    expect(w.got.puts.map((p) => p.path).sort()).toEqual(["/Bekende fouten", "/Bekende fouten/CICD", "/Bekende fouten/Fabric"]);
    expect(w.wiki["/Bekende fouten"]).toMatch(/^<!-- dpek:known-errors/);
  });

  it("the link of an existing page (the team's Fabric page): that page is never overwritten, the tables go below it", async () => {
    const FABRIC = "# Fabric\n\nDe uitleg van het team.\n";
    const w = world({ prStatus: () => "completed", wikiPages: { "/Fabric": FABRIC } });
    const set = await w.run("errors", "wiki", "set", "https://dev.azure.com/ferron-org/test-project/_wiki/wikis/test-project.wiki/52927/Fabric");
    expect(set.out).toContain("for every repository: page 52927 (Fabric) of test-project.wiki");
    await w.run(...LEARN);
    await w.run("errors", "publish");
    expect(w.wiki["/Fabric"]).toBe(FABRIC);
    expect(w.got.puts.map((p) => p.path).sort()).toEqual(["/Fabric/Bekende fouten", "/Fabric/Bekende fouten/CICD", "/Fabric/Bekende fouten/Fabric"]);
    // the next run writes the same pages again (they carry dpek's mark)
    expect((await w.run("errors", "status")).out).toContain("page 52927 of test-project.wiki (ferron-org/test-project) (this PC)");
  });

  it("a page a colleague wrote one level down is not overwritten either: nothing is written and the answer names it", async () => {
    const FABRIC = "# Fabric\n\nDe uitleg van het team.\n";
    const HAND = "# Bekende fouten\n\nDe lijst die het team zelf bijhoudt.\n";
    const w = world({ prStatus: () => "completed", wikiPages: { "/Fabric": FABRIC, "/Fabric/Bekende fouten": HAND } });
    await w.run("errors", "wiki", "set", "https://dev.azure.com/ferron-org/test-project/_wiki/wikis/test-project.wiki/52927/Fabric");
    await w.run(...LEARN);
    const r = await w.run("errors", "publish");
    expect(w.got.puts).toEqual([]);
    expect(w.wiki["/Fabric/Bekende fouten"]).toBe(HAND);
    // the run failed: it says so as its error and ends with exit 1, never as a success
    expect(r.code).toBe(1);
    expect(r.err).toContain("known errors not published: nothing written to the wiki: page '/Fabric/Bekende fouten' was not made by dpek");
    expect(r.err).toContain("dpek errors wiki set <link of the page>");
    expect((await w.run("errors", "status")).out).toContain("last failure:");
  });

  it("a category page a colleague wrote under dpek's own page stops the run before the first write", async () => {
    const HAND = "# CICD\n\nMet de hand geschreven.\n";
    const w = world({ prStatus: () => "completed", wikiPages: { "/Bekende fouten": `${PAGE_MARK}\n# Bekende fouten\n`, "/Bekende fouten/CICD": HAND } });
    await w.run(...LEARN);
    const r = await w.run("errors", "publish");
    expect(w.got.puts).toEqual([]);
    expect(w.wiki["/Bekende fouten/CICD"]).toBe(HAND);
    expect(r.code).toBe(1);
    expect(r.err).toContain("known errors not published: nothing written to the wiki: page '/Bekende fouten/CICD' was not made by dpek");
  });

  it("pages aihub (Data Platform Engineering Kit's old name) generated are Data Platform Engineering Kit's own: they are overwritten in place, with Data Platform Engineering Kit's mark", async () => {
    const OLD = "<!-- aihub:known-errors: generated by aihub; changes here are overwritten -->";
    const w = world({ prStatus: () => "completed", wikiPages: { "/Bekende fouten": `${OLD}\n# Bekende fouten\n`, "/Bekende fouten/CICD": `${OLD}\n# CICD\n` } });
    await w.run(...LEARN);
    const r = await w.run("errors", "publish");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(w.got.puts.map((p) => p.path)).toContain("/Bekende fouten");
    expect(w.got.puts.map((p) => p.path)).toContain("/Bekende fouten/CICD");
    for (const put of w.got.puts) {
      expect(put.content).toContain(PAGE_MARK);
      expect(put.content).not.toContain("aihub");
    }
  });

  it("a page that could not be read is not taken for a missing one: nothing is written", async () => {
    const HAND = "# Bekende fouten\n\nDe lijst die het team zelf bijhoudt.\n";
    let failed = 0;
    const w = world({ prStatus: () => "completed", wikiPages: { "/Bekende fouten": HAND }, wikiReadStatus: (path) => (path === "/Bekende fouten" && !failed++ ? 500 : undefined) });
    await w.run(...LEARN);
    const r = await w.run("errors", "publish");
    expect(failed).toBeGreaterThan(0);
    expect(w.got.puts).toEqual([]);
    expect(w.wiki["/Bekende fouten"]).toBe(HAND);
    expect(r.code).toBe(1);
    expect(r.err).toContain("known errors not published:");
    expect(r.out).not.toContain("wiki updated");
    // with --json: the outcome as JSON, and exit 1 as well
    failed = 0;
    const j = await w.run("errors", "publish", "--json");
    expect(j.code).toBe(1);
    expect(JSON.parse(j.out).lines.join("\n")).toContain("known errors not published:");
  });

  it("a page is written on the version that was read, and not again when only the date would change", async () => {
    const w = world({ prStatus: () => "completed" });
    await w.run(...LEARN);
    await w.run("errors", "publish");
    // new pages are made without If-Match: a page that appeared meanwhile is refused by the wiki, never replaced
    expect(w.got.puts.map((p) => p.ifMatch)).toEqual([undefined, undefined, undefined]);
    w.got.puts.length = 0;
    let r = await w.run("errors", "publish");
    expect(w.got.puts).toEqual([]);
    expect(r.out).toContain("wiki already up to date: 3 page(s), 2 row(s): https://dev.azure.com/ferron-org/test-project/_wiki/wikis/w1?pagePath=%2FBekende%20fouten");
    w.later(24 * 3_600_000);
    r = await w.run("errors", "publish");
    expect(w.got.puts).toEqual([]);
    // a changed page: only that one, on the version just read
    w.wiki["/Bekende fouten/CICD"] = w.wiki["/Bekende fouten/CICD"].replace("Draai eerst de kopieerjob.", "Iets anders.");
    r = await w.run("errors", "publish");
    expect(w.got.puts.map((p) => [p.path, p.ifMatch])).toEqual([["/Bekende fouten/CICD", '"e1"']]);
    expect(r.out).toContain("wiki updated: 1 of 3 page(s) changed, 2 row(s)");
  });

  it("in Git Bash, errors wiki set \"/Bekende fouten\" keeps the page the user typed; a file path is never stored as a page", async () => {
    const w = world({ prStatus: () => "completed" });
    Object.assign(w.env, { MSYSTEM: "MINGW64", EXEPATH: "C:\\Program Files\\Git\\bin" });
    const set = await w.run("errors", "wiki", "set", "C:/Program Files/Git/Bekende fouten");
    expect(set.out).toContain("for every repository: /Bekende fouten ");
    expect(JSON.parse(readFileSync(join(w.env.DPEK_CONFIG_HOME!, "errors", "wiki.json"), "utf8")).page).toBe("/Bekende fouten");
    // the shell did not say it is Git Bash: refused, nothing stored
    delete w.env.MSYSTEM;
    const bad = await w.run("errors", "wiki", "set", "C:/Tools/Git/Fouten");
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("'C:/Tools/Git/Fouten' is a file path, not a wiki page");
    expect(JSON.parse(readFileSync(join(w.env.DPEK_CONFIG_HOME!, "errors", "wiki.json"), "utf8")).page).toBe("/Bekende fouten");
  });

  it("a damaged wiki.json is not taken for 'nothing set': nothing is written to the default page, and the answer names the file", async () => {
    const w = world({ prStatus: () => "completed" });
    await w.run("errors", "wiki", "set", "off");
    const file = join(w.env.DPEK_CONFIG_HOME!, "errors", "wiki.json");
    writeFileSync(file, '{"off": tr', "utf8");
    await w.run(...LEARN);
    const r = await w.run("errors", "publish");
    expect(w.got.puts).toEqual([]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`known errors not published: ${file} cannot be read`);
    expect(r.err).toContain("dpek errors wiki set");
    // the status still answers, as text and as JSON: the wiki part names the file, the rest is there
    const text = await w.run("errors", "status");
    expect(text.code).toBe(0);
    expect(text.out).toContain(`wiki page: not known: ${file} cannot be read`);
    const json = await w.run("errors", "status", "--json");
    expect(json.code).toBe(0);
    const status = JSON.parse(json.out);
    expect(status.mode).toBe("team repository");
    expect(status.wiki.from).toBe("this PC");
    expect(status.wiki.problem).toContain(`${file} cannot be read (damaged)`);
    expect(status.lastError.message).toContain(`${file} cannot be read`);
    // set again: the file is whole and the setting counts
    expect((await w.run("errors", "wiki", "set", "/Fouten")).code).toBe(0);
    expect((await w.run("errors", "wiki", "show")).out).toBe("/Fouten (this PC)");
    // after a run that wrote the wiki, a damaged file is still said: the page of that run does not stand in for the setting
    expect((await w.run("errors", "publish")).out).toContain("wiki updated");
    writeFileSync(file, '{"page": "/Fou', "utf8");
    const after = JSON.parse((await w.run("errors", "status", "--json")).out);
    expect(after.wiki.problem).toContain(`${file} cannot be read (damaged)`);
    expect(after.lastRunWiki.page).toBe("/Fouten");
  });

  it("team set outside a repository is this PC's setting; off keeps the tables off the wiki", async () => {
    const w = world({ prStatus: () => "completed" });
    const home = join(w.cwd, "..");
    const r = await main(["team", "set", "knownErrors.wikiPage", "/Fouten"], { ...w.ctx, cwd: home }, commands);
    expect(r).toBe(0);
    expect((await w.run("errors", "wiki", "show")).out).toBe("/Fouten (this PC)");
    expect((await w.run("errors", "wiki", "set", "off")).out).toContain("off: the known errors stay off the wiki on this PC");
    await w.run(...LEARN);
    const p = await w.run("errors", "publish");
    expect(p.out).toContain("added to the team repository");
    expect(w.got.puts).toHaveLength(0);
    expect((await w.run("errors", "wiki", "set", "default")).out).toContain("the default");
    expect((await w.run("errors", "wiki", "show")).out).toContain("/Bekende fouten (default");
  });
});

describe("the wiki pages", () => {
  it("older entries in area pipeline are CICD; most seen first; the overview stays a table (a bar in a cell is escaped)", () => {
    const e = (id: string, area: string, title: string, count: number): TeamEntry => ({ id, source: "pipeline", area, slug: id, title, error: `${title} | err`, cause: "c", fix: "f", first: "2026-11-01", last: "2026-11-20", count, approved: "2026-11-21" });
    const pages = wikiPages("/Errors", [e("a", "pipeline", "Old | one", 2), e("b", "cicd", "New one", 5)], false, { folder: "known-errors", today: "2026-12-07" });
    expect(Object.keys(pages)).toEqual(["/Errors", "/Errors/CICD"]);
    const cicd = pages["/Errors/CICD"];
    expect(cicd.indexOf("## New one")).toBeLessThan(cicd.indexOf("## Old | one"));
    // the error line is a code span: nothing to escape there
    expect(cicd).toContain("**Symptom**: `Old | one | err`");
    expect(pages["/Errors"]).toContain("| [CICD](/Errors/CICD) | 2 | New one (5x) | 2026-11-20 |");
    const first = wikiPages("/Errors", [e("a", "cicd", "Old | one", 9)], false, { folder: "known-errors", today: "2026-12-07" })["/Errors"];
    expect(first).toContain("| [CICD](/Errors/CICD) | 1 | Old \\| one (9x) | 2026-11-20 |");
  });

  it("a category page: mark, title, [[_TOC_]], then per error title, symptom, when (only when known), fix with the cause first, one small line", () => {
    const base = { source: "notebook" as const, area: "fabric", first: "2026-11-01", approved: "2026-11-21" };
    const entries: TeamEntry[] = [
      { ...base, id: "a", slug: "a", title: "Lakehouse niet gevonden", error: "ValueError: lakehouse `lh_sales` not found", when: "Na een deploy naar een nieuwe workspace.", cause: "De notebook wees naar de DEV-lakehouse", fix: "Zet de lakehouse in parameter.yml.\nDeploy opnieuw.", last: "2026-12-01", count: 4, links: ["https://dev.azure.com/ferron-org/test-project/_workitems/edit/77"] },
      { ...base, id: "b", slug: "b", title: "Tabel ontbreekt", error: "KeyError: 'orders'", cause: "", fix: "Draai eerst de kopieerjob.", last: "2026-12-05", count: 9 },
    ];
    const nl = renderCategoryPage("Bekende fouten", "fabric", entries, true, { folder: "known-errors", today: "2026-12-07", teamRepoUrl: "https://dev.azure.com/ferron-org/test-project/_git/team-knowledge" });
    expect(nl.split("\n")).toEqual([
      PAGE_MARK,
      "# Bekende fouten: Fabric",
      "",
      "[[_TOC_]]",
      "",
      // most seen first; no cause: the fix alone; no "Wanneer" when it is not known; the source: the file in the team repository
      "## Tabel ontbreekt",
      "",
      "**Symptoom**: `KeyError: 'orders'`",
      "",
      "**Oplossing**: Draai eerst de kopieerjob.",
      "",
      "<sub>9 x gezien, laatst 2026-12-05 · [b](https://dev.azure.com/ferron-org/test-project/_git/team-knowledge?path=%2Fknown-errors%2Ffabric%2Fb.md)</sub>",
      "",
      "## Lakehouse niet gevonden",
      "",
      "**Symptoom**: `ValueError: lakehouse 'lh_sales' not found`",
      "",
      "**Wanneer**: Na een deploy naar een nieuwe workspace.",
      "",
      // the cause first, as one sentence; a fix of several lines keeps its lines
      "**Oplossing**: De notebook wees naar de DEV-lakehouse.  ",
      "Zet de lakehouse in parameter.yml.  ",
      "Deploy opnieuw.",
      "",
      "<sub>4 x gezien, laatst 2026-12-01 · [Bug 77](https://dev.azure.com/ferron-org/test-project/_workitems/edit/77)</sub>",
      "",
      "---",
      "",
      "<sub>Bijgewerkt door dpek op 2026-12-07. Wijzig een fout in de teamrepository (`known-errors/`), niet hier: deze pagina wordt overschreven.</sub>",
      "",
    ]);
    // an English team gets English words; without a team repository the page says how an error is changed
    const en = renderCategoryPage("Known errors", "fabric", entries, false, { folder: "", today: "2026-12-07", local: true });
    expect(en).toContain("**Symptom**: `KeyError: 'orders'`");
    expect(en).toContain("**When**: Na een deploy naar een nieuwe workspace.");
    expect(en).toContain("**Fix**: Draai eerst de kopieerjob.");
    expect(en).toContain("<sub>seen 9 x, last 2026-12-05</sub>");
    expect(en).toContain("Change an error with `dpek errors learn <id>`, then `dpek errors publish`, not here: this page is overwritten.");
  });
});

describe("an error of this PC's setup is no fix of the pull request", () => {
  // seen in a real pull request: "No module named ..." of a worktree without a virtual environment, listed as a fixed error
  const SETUP = ["errors", "learn", "--error", "E ModuleNotFoundError: No module named 'orders_tools'", "--source", "pytest", "--cause", "The test runner used system Python because the current worktree has no virtual environment", "--fix", "Install project test dependencies in the repository virtual environment."];

  it("it stays in the local list: not in the PR section, not in the team repository, not on the wiki; the answer says so", async () => {
    let status = "active";
    const w = world({ prStatus: () => status });
    let r = await w.run(...SETUP);
    expect(r.code).toBe(0);
    expect(r.out).toContain("fix saved for error");
    expect(r.out).toContain("an error of this PC's setup (environment), not a fix of the work: kept in this PC's list only, not in the pull request and not on the wiki.");
    expect(w.got.patches).toEqual([]);
    expect(w.description()).not.toContain("Fixed errors");
    const e = Object.values(readIndex(w.env).entries)[0];
    expect(e).toMatchObject({ area: "environment", status: "draft", fix: "Install project test dependencies in the repository virtual environment." });
    expect(e.fixedOn).toBeUndefined();
    expect(e.fixedIn).toBeUndefined();
    // a real fix of the branch goes in; the setup error stays out of the section
    r = await w.run(...LEARN);
    expect(r.out).toContain("in PR !42 (section Fixed errors, 1 error(s))");
    expect(w.description()).toContain("Tabel orders van vandaag ontbreekt");
    expect(w.description()).not.toContain("orders_tools");
    status = "completed";
    r = await w.run("errors", "publish");
    expect(r.out).toContain("known errors: 1 error(s) + 1 bug(s) of PR !42 added to the team repository");
    expect(JSON.stringify(w.got.pushes)).not.toContain("orders_tools");
    expect(Object.values(w.wiki).join("\n")).not.toContain("orders_tools");
    // still found on this PC, and never proposed to the team
    expect((await w.run("errors", "search", "orders_tools")).out).toContain("Install project test dependencies");
    const a = await w.run("errors", "approve", e.id);
    expect(a.code).toBe(1);
    expect(a.err).toContain("is one of this PC's setup");
  });

  it("without a team repository it stays off the wiki too; one that an earlier version put in the PR is taken out again", async () => {
    const w = world({ noTeam: true });
    await w.run(...SETUP);
    let r = await w.run("errors", "publish");
    expect(r.out).toContain("nothing to put on the wiki yet");
    expect(w.got.puts).toEqual([]);
    // as an earlier version left it: on the branch and in the section of the pull request
    const client = repoClient(w.ctx).client;
    await client.patch(`${client.repoPath()}/pullrequests/42`, { description: withSection(w.description(), renderSection(Object.values(readIndex(w.env).entries), false)) });
    expect(w.description()).toContain("orders_tools");
    updateIndex(w.env, (i) => {
      for (const e of Object.values(i.entries)) {
        delete e.area;
        Object.assign(e, { fixedOn: "feature/12-orders", fixedIn: { project: "test-project", repo: "test-repo", pr: 42, url: "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42" } });
      }
    });
    expect(await attachToPr(client, w.env, "feature/12-orders", false, 42)).toBe("taken out of PR !42: 1 error(s) of this PC's setup (they stay in this PC's list; a pull request lists only the errors it fixes)");
    expect(w.description()).not.toContain("orders_tools");
    expect(w.description()).toContain("De orders laden.");
    expect(Object.values(readIndex(w.env).entries)[0]).toMatchObject({ area: "environment" });
    expect(Object.values(readIndex(w.env).entries)[0].fixedIn).toBeUndefined();
    r = await w.run("errors", "status");
    expect(r.out).toContain("waiting for a merge: nothing");
  });

  it("what counts as this PC's setup: local sources and setup words; a pipeline's missing module is the work; --area decides", () => {
    const is = (source: "pytest" | "pipeline" | "notebook" | "test", message: string, cause = "", fix = "", area?: string) => isEnvironmentError({ source, message, cause, fix, area });
    expect(is("pytest", "ModuleNotFoundError: No module named 'orders_tools'")).toBe(true);
    expect(is("test", "ruff : The term 'ruff' is not recognized as the name of a cmdlet")).toBe(true);
    expect(is("pipeline", "ModuleNotFoundError: No module named 'orders_tools'", "requirements.txt missed the package", "Add orders_tools to requirements.txt")).toBe(false);
    expect(is("pipeline", "KeyError: 'orders'", "Not signed in on this PC", "Run az login")).toBe(true);
    expect(is("notebook", "ValueError: lakehouse lh_sales not found", "The notebook pointed at DEV", "Set the lakehouse in parameter.yml")).toBe(false);
    expect(is("pytest", "ModuleNotFoundError: No module named 'orders_tools'", "", "", "tests")).toBe(false);
    expect(is("pipeline", "KeyError: 'orders'", "", "", "environment")).toBe(true);
    // the word "path" is no PATH; a step that installs something in a pipeline file is a fix of the work
    expect(is("notebook", "AnalysisException: [PATH_NOT_FOUND] Path does not exist", "the notebook reads the wrong path of the lakehouse table", "use the table path from the config")).toBe(false);
    expect(is("pipeline", "sqlfluff: command not found", "the lint job has no sqlfluff", "add a step 'pip install sqlfluff' in azure-pipelines.yml")).toBe(false);
    expect(is("pipeline", "npm ERR! missing script: build", "the job ran npm install in the wrong folder; the agent's runner timed out after that", "run npm ci in cli/")).toBe(false);
    expect(is("pytest", "KeyError: 'orders'", "the fixture reads the wrong path", "use tmp_path")).toBe(false);
    expect(is("pytest", "ruff failed", "ruff is not on the PATH", "add it to PATH")).toBe(true);
    expect(is("test", "dbt: command not found here", "dbt is not on %PATH% in this shell", "open a new terminal")).toBe(true);
    expect(is("pytest", "ImportError: cannot import name 'x'", "the venv of the worktree was stale", "pip install -e . in the venv")).toBe(true);
    expect(is("pipeline", "TF401019: repository not found", "I was not signed in locally", "sign in again")).toBe(true);
  });

  it("errors learn: a Fabric fix that names a path, and a pipeline fix that adds an install step, go with the pull request", async () => {
    const w = world();
    let r = await w.run("errors", "learn", "--error", "AnalysisException: [PATH_NOT_FOUND] Path does not exist: Tables/orders", "--source", "notebook", "--cause", "the notebook reads the wrong path of the lakehouse table", "--fix", "use the table path from the config");
    expect(r.out).not.toContain("this PC's setup");
    expect(r.out).toContain("in PR !42");
    r = await w.run("errors", "learn", "--error", "sqlfluff: command not found in the lint job", "--source", "pipeline", "--cause", "the lint job has no sqlfluff", "--fix", "add a step 'pip install sqlfluff' in azure-pipelines.yml");
    expect(r.out).not.toContain("this PC's setup");
    expect(Object.values(readIndex(w.env).entries).map((e) => e.area)).toEqual([undefined, undefined]);
  });
});

describe("no team repository (the default): nothing asks for one, the wiki is written from this PC's errors", () => {
  const NO_TEAM = "no team repository: the wiki is written from this PC's known errors (a team list: dpek team init --team-repo <project>/<repo>)";
  const teamCalls = (w: ReturnType<typeof world>) => w.calls.filter((c) => /team-knowledge|\/pushes|\/items\?/.test(c.url));

  it("errors publish writes the wiki from the errors with a cause and a fix; no team repository is called or asked for", async () => {
    const w = world({ noTeam: true });
    await w.run("errors", "wiki", "set", "/Bekende fouten");
    let r = await w.run(...LEARN);
    expect(r.out).toContain("in PR !42 (section Fixed errors, 1 error(s)); after the merge dpek adds them to the wiki");
    expect(w.description()).toContain("After the merge dpek puts these on the wiki (dpek errors status).");
    // an error without a fix stays off the wiki
    recordErrors(w.env, [{ source: "pipeline", message: "TimeoutError: the agent pool test-pool did not answer", ref: "run 9" }], NOW);
    r = await w.run("errors", "publish");
    expect(r.err).toBe("");
    expect(r.out.split("\n")).toEqual([NO_TEAM, "wiki updated: 2 page(s), 1 row(s): https://dev.azure.com/ferron-org/test-project/_wiki/wikis/w1?pagePath=%2FBekende%20fouten", "1 fix(es) wait for the merge of their pull request"]);
    expect(teamCalls(w)).toEqual([]);
    expect(w.got.pushes).toHaveLength(0);
    expect(w.got.puts.map((p) => p.path).sort()).toEqual(["/Bekende fouten", "/Bekende fouten/CICD"]);
    // the page is named in Dutch, so its words are Dutch (no team.yaml says a language)
    const page = w.wiki["/Bekende fouten/CICD"];
    expect(page).toContain("[[_TOC_]]");
    expect(page).toContain("## Tabel orders van vandaag ontbreekt");
    expect(page).toContain("**Symptoom**: `KeyError: 'orders_20261207' in load_orders`");
    expect(page).toContain("**Oplossing**: De laadjob leest de tabel voordat de kopieerjob hem maakte. Draai eerst de kopieerjob.");
    expect(page).toContain("<sub>1 x gezien, laatst 2026-12-07 · [PR !42](https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42)</sub>");
    expect(page).toContain("Wijzig een fout met `dpek errors learn <id>` en daarna `dpek errors publish`, niet hier");
    expect(page).not.toContain("TimeoutError");
    expect(w.wiki["/Bekende fouten"]).toContain("| [CICD](/Bekende%20fouten/CICD) | 1 |");

    const st = (await w.run("errors", "status")).out;
    expect(st.split("\n")[0]).toBe(`mode: ${NO_TEAM}`);
    expect(st).toContain("wiki page: /Bekende fouten (this PC)");
    expect(st).toContain("1 row(s) on 2 page(s)");
    expect(st).not.toMatch(/approve/);
  });

  it("after the merge dpek status writes the wiki by itself and says which mode it was; commit and status never nag", async () => {
    let status = "active";
    const w = world({ noTeam: true, prStatus: () => status });
    await w.run(...LEARN);
    // the pull request is open: nothing is written, and no line about a team repository
    let r = await w.run("status");
    expect(r.out + r.err).not.toMatch(/team repository|known errors not published/);
    expect(w.got.puts).toHaveLength(0);
    status = "completed";
    w.later(3_700_000);
    r = await w.run("status");
    expect(r.out).toContain(NO_TEAM);
    expect(r.out).toMatch(/wiki updated: 2 page\(s\), 1 row\(s\)/);
    expect(r.out + r.err).not.toContain("which team repository");
    // nothing set: the default page of an English team, English words
    expect(w.got.puts.map((p) => p.path).sort()).toEqual(["/Known errors", "/Known errors/CICD"]);
    expect(w.wiki["/Known errors/CICD"]).toContain("**Symptom**: `KeyError: 'orders_20261207' in load_orders`");
    expect(teamCalls(w)).toEqual([]);
    expect(Object.values(readIndex(w.env).entries)[0].published).toBe("2026-12-07");
    const st = (await w.run("errors", "status")).out;
    expect(st).toContain("waiting for a merge: nothing");
    expect(st).toContain("published 2026-12-07: 1 error(s) of https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/42 (on the wiki, no team repository)");
    // nothing waits any more: the next status makes no call for the known errors
    const n = w.got.puts.length;
    w.later(3_700_000);
    await w.run("status");
    expect(w.got.puts).toHaveLength(n);
  });

  it("errors approve says it is not needed; sync says there is no team list; neither asks which repository", async () => {
    const w = world({ noTeam: true });
    await w.run(...LEARN);
    const id = Object.keys(readIndex(w.env).entries)[0];
    const calls = w.calls.length;
    const a = await w.run("errors", "approve", id);
    expect(a.code).toBe(0);
    expect(a.out).toContain("no team repository: approve is not needed, nothing was proposed.");
    expect(a.out).toContain("dpek errors publish (a team list: dpek team init --team-repo <project>/<repo>)");
    expect(w.calls.length).toBe(calls);
    const s = await w.run("errors", "sync");
    expect(s.code).toBe(1);
    expect(s.err).toContain("no team repository is set on this PC, and dpek errors sync reads the team's list: nothing to do.");
    expect(a.out + s.err).not.toContain("which team repository");
    expect((await w.run("errors", "show", id)).out).toContain("kept on this PC; on the wiki after the merge of its pull request, or now: dpek errors publish");
  });

  it("errors wiki set checks the page: found, a new path (made at the first publish with its parent), a link that does not resolve, offline", async () => {
    const w = world({ noTeam: true, wikiPages: { "/Fabric": "# Fabric\n" } });
    let r = await w.run("errors", "wiki", "set", "/Fabric");
    expect(r.out.split("\n")[1]).toBe("page found in wiki test-project.wiki of project test-project");
    r = await w.run("errors", "wiki", "set", "/Team/Bekende fouten");
    expect(r.code).toBe(0);
    expect(r.out.split("\n")[1]).toBe("page not found in wiki test-project.wiki of project test-project: it is created at the first publish");
    // a link whose page id is in no wiki: refused, the setting stays
    r = await w.run("errors", "wiki", "set", "https://dev.azure.com/ferron-org/test-project/_wiki/wikis/test-project.wiki/999/Weg");
    expect(r.code).toBe(1);
    expect(r.err).toContain("page 999 is not in wiki test-project.wiki of project test-project: nothing was set.");
    expect((await w.run("errors", "wiki", "show")).out).toBe("/Team/Bekende fouten (this PC)");
    // a link that resolves is taken
    r = await w.run("errors", "wiki", "set", "https://dev.azure.com/ferron-org/test-project/_wiki/wikis/test-project.wiki/52927/Fabric");
    expect(r.out).toContain("page found in wiki test-project.wiki of project test-project");
    // offline: accepted, with a note
    const lines: string[] = [];
    const offline: Ctx = { ...w.ctx, out: (l) => lines.push(l), fetch: (async () => Promise.reject(new TypeError("fetch failed"))) as unknown as typeof fetch };
    expect(await main(["errors", "wiki", "set", "/Team/Bekende fouten"], offline, commands)).toBe(0);
    expect(lines[1]).toBe("not checked (offline): the page is used as given");
    expect((await w.run("errors", "wiki", "show")).out).toBe("/Team/Bekende fouten (this PC)");

    // the first publish makes the page and the missing page above it
    await w.run(...LEARN);
    r = await w.run("errors", "publish");
    expect(r.out).toContain("wiki updated: 2 page(s), 1 row(s)");
    expect(w.got.puts.map((p) => p.path)).toEqual(["/Team", "/Team/Bekende fouten", "/Team/Bekende fouten/CICD"]);
    expect(w.got.puts[0].content).toBe("");
  });
});
