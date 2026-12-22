import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import { expect, it } from "vitest";
import * as D from "../src/lib/demo.js";
import { writePng } from "../src/lib/png.js";
import { main } from "../src/router.js";
import { makeRepo, sh, tmp, write } from "./helpers.js";
import { setup } from "./storiesWorld.js";

/**
 * The whole way of /demo and /wens with the real commands: only the network is replaced (Azure DevOps, Fabric, the wiki), so
 * this shows whether `stories show`, `criteria`, `boards sprint`, `fabric` and `wiki` give what these commands read.
 */
const WS = "11111111-1111-1111-1111-111111111111";
const PL = "22222222-2222-2222-2222-222222222222";
const LH = "33333333-3333-3333-3333-333333333333";

function world() {
  const w = setup();
  const { dir } = makeRepo();
  sh(dir, ["remote", "set-url", "origin", "https://dev.azure.com/ferron-test/test-project/_git/repo-a"]);
  write(dir, ".agents/skills/_shared/references/team.yaml", `language: nl\nfabric:\n  environments:\n    ACC:\n      workspace: Sales ACC\n`);
  w.ctx.cwd = dir;
  const home = tmp("dpek-home-");
  mkdirSync(join(home, ".claude"));
  Object.assign(w.ctx.env, { HOME: home, DPEK_FABRIC_TOKEN: "ft", DPEK_POLL_MS: "0" });
  const f = w.items[101].fields;
  f["System.Title"] = "Dubbele klanten verdwijnen";
  f["System.State"] = "Closed";
  f["System.Description"] =
    "<p><b>Als</b> planner <b>wil ik</b> elke klant een keer zien, <b>zodat</b> de aantallen in het overzicht kloppen.</p><table><tr><th>Nu</th><th>Straks</th></tr><tr><td>Een klant staat er soms 2 keer in.</td><td>Elke klant staat er 1 keer in.</td></tr></table>";
  f["Microsoft.VSTS.Common.AcceptanceCriteria"] = "<ol><li>Elke klant staat er 1 keer in</li></ol>";
  const pages: Record<string, { content: string; etag: string }> = {};
  let n = 0;
  const at = (url: string) => new URL(url).searchParams.get("path") ?? "";
  const wiki = { id: "w1", name: "team.wiki", type: "projectWiki", projectId: "p1", repositoryId: "w1", mappedPath: "/", versions: [{ version: "wikiMaster" }] };
  // before the world's own routes: its broad ones would answer these too
  w.routes.unshift(
    { match: /work\/teamsettings\/iterations\/i3\/workitems/, respond: () => ({ body: { workItemRelations: [101, 201, 301].map((id) => ({ target: { id } })) } }) },
    { match: /git\/repositories\/repo-a\/pullrequests\/55\?/, respond: () => ({ body: { status: "completed", sourceRefName: "refs/heads/feature/101", targetRefName: "refs/heads/main" } }) },
    { match: /pullrequests\/55\/iterations\?/, respond: () => ({ body: { value: [{ id: 1 }] } }) },
    { match: /pullrequests\/55\/iterations\/1\/changes/, respond: () => ({ body: { changeEntries: [{ item: { path: "/fabric/pl_klant.DataPipeline/pipeline-content.json" } }, { item: { path: "/dbt/models/dim_klant.sql" } }] } }) },
    { match: /git\/pullrequests\/55\?/, respond: () => ({ body: { pullRequestId: 55, title: "Klanten een keer", status: "completed", repository: { name: "repo-a" } } }) },
    { match: /fabric\.microsoft\.com\/v1\/workspaces(\?|$)/, respond: () => ({ body: { value: [{ id: WS, displayName: "Sales ACC", type: "Workspace" }] } }) },
    { match: new RegExp(`workspaces/${WS}(\\?|$)`), respond: () => ({ body: { id: WS, displayName: "Sales ACC", type: "Workspace" } }) },
    { match: new RegExp(`workspaces/${WS}/items/${PL}/jobs/instances`), respond: () => ({ body: { value: [{ id: "j1", itemId: PL, status: "Completed", startTimeUtc: "2026-11-26T02:10:00", endTimeUtc: "2026-11-26T02:14:00" }] } }) },
    { match: new RegExp(`workspaces/${WS}/items/${PL}(\\?|$)`), respond: () => ({ body: { id: PL, displayName: "pl_klant", type: "DataPipeline" } }) },
    { match: new RegExp(`workspaces/${WS}/items(\\?|$)`), respond: () => ({ body: { value: [{ id: PL, displayName: "pl_klant", type: "DataPipeline" }, { id: LH, displayName: "silver", type: "Lakehouse" }] } }) },
    { match: /_apis\/wiki\/wikis(\?|\/w1\?|\/team\.wiki\?)/, respond: (c) => ({ body: /wikis\?/.test(c.url) ? { value: [wiki] } : wiki }) },
    { match: /wikis\/w1\/pages\?/, respond: (c) => (pages[at(c.url)] ? { body: { id: 7, path: at(c.url), content: pages[at(c.url)].content }, headers: { etag: `"${pages[at(c.url)].etag}"` } } : { status: 404, body: { message: "Wiki page could not be found (404)" } }) },
    {
      method: "PUT",
      match: /wikis\/w1\/pages\?/,
      respond: (c) => {
        const cur = pages[at(c.url)];
        if (cur && (c.headers as Record<string, string>)["If-Match"] !== `"${cur.etag}"`) return { status: 412, body: { message: "The page has been modified" } };
        pages[at(c.url)] = { content: c.body.content, etag: String(++n) };
        return { body: { path: at(c.url) }, headers: { etag: `"${n}"` } };
      },
    },
  );
  const go = async (...argv: string[]) => {
    w.lines.length = w.errs.length = 0;
    const code = await main(argv, w.ctx);
    return { code, out: w.lines.join("\n"), err: w.errs.join("\n") };
  };
  return { ...w, go, pages, home };
}

it("demo: from the sprint to the slides and the page with links", async () => {
  const w = world();
  const s = await w.go("demo", "start", "--sprint", "current", "--env", "ACC");
  expect(s.code, s.err).toBe(0);
  const d = D.readDemo(w.ctx.env, "sprint-3");
  expect(s.out).toContain("not finished, left out (--all takes them too): 301");
  expect(d).toMatchObject({ title: "Sprint 3", lang: "nl", workspace: { id: WS, name: "Sales ACC" } });
  expect(d.stories).toHaveLength(1);
  expect(d.stories[0]).toMatchObject({ id: 101, now: "Een klant staat er soms 2 keer in.", later: "Elke klant staat er 1 keer in.", benefit: "De aantallen in het overzicht kloppen" });
  expect(d.stories[0].facts).toMatchObject({ done: true, tables: ["dim_klant"], runs: [{ item: "pl_klant.DataPipeline", status: "Completed" }], criteria: [{ text: "Elke klant staat er 1 keer in", result: "notrun" }] });
  expect(d.stories[0].show.map((x) => x.kind)).toEqual(["item", "run", "build", "repo"]);

  Object.assign(d.stories[0], { todo: "Niets", live: "Vanaf 12 januari", how: "De laatste wijziging wint" });
  d.stories[0].show.forEach((x, i) => {
    Object.assign(x, { point: "kijk hier", caption: x.slide ? "Klanten elke nacht bijgewerkt" : "" });
    writeFileSync(join(D.demoFolder(w.ctx.env, "sprint-3"), D.shotFile(x)), writePng({ width: 200, height: 100, data: Buffer.alloc(80_000, 50 + i) }));
  });
  D.writeDemo(w.ctx.env, d);
  const slides = await w.go("demo", "slides", "--id", "sprint-3", "--json");
  expect(slides.code, slides.err).toBe(0);
  const zip = await JSZip.loadAsync(readFileSync(JSON.parse(slides.out).file));
  expect(Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f))).toHaveLength(6);
  const live = await w.go("demo", "live", "--id", "sprint-3");
  expect(live.code, live.err).toBe(0);
  expect(live.out).toContain(`https://app.fabric.microsoft.com/groups/${WS}/pipelines/${PL}`);
  expect(live.out).toContain("Laatste run: Completed, 26-11 02:10 UTC, 4 min");
});

it("wens: said, built in, on the team's wiki after a yes, handed over, done", async () => {
  const w = world();
  expect((await w.go("skills", "install", "--client", "claude", "--no-agents")).code).toBe(0);
  await w.go("wish", "add", "leg uit met een voorbeeld", "--for", "kit", "--about", "explain");
  await w.go("wish", "build", "1", "--skill", "explain", "--text", "Geef altijd een voorbeeld.");
  const skill = () => readFileSync(join(w.home, ".claude", "skills", "explain", "SKILL.md"), "utf8");
  expect(skill()).toContain("Geef altijd een voorbeeld. (wish 1)");
  const no = await w.go("wish", "share");
  expect(no.code, no.out).not.toBe(0);
  expect(no.err).toContain("dpek wish share --confirmed");
  expect(Object.keys(w.pages)).toEqual([]);
  const yes = await w.go("wish", "share", "--confirmed");
  expect(yes.code, yes.err).toBe(0);
  expect(w.pages["/Wensen voor dpek"].content).toContain("· Test User: leg uit met een voorbeeld");
  expect((await w.go("wish", "team")).out).toContain("1  1 person  explain: leg uit met een voorbeeld");
  const file = JSON.parse((await w.go("wish", "export", "--team", "--pick", "1", "--json")).out).file;
  expect(readFileSync(file, "utf8")).toContain("Geef altijd een voorbeeld.");
  const done = await w.go("wish", "done", "1", "--team", "--result", "1.0.7", "--confirmed");
  expect(done.code, done.err).toBe(0);
  expect(w.pages["/Wensen voor dpek"].content).toContain("**Zit in dpek sinds:** 1.0.7");
  expect(skill()).not.toContain("Geef altijd een voorbeeld.");
});
