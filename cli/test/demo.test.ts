import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { reader } from "../src/commands/demo.js";
import { runner } from "../src/commands/workshop.js";
import * as D from "../src/lib/demo.js";
import { writePng } from "../src/lib/png.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp, type Route } from "./helpers.js";

const real = { dpek: runner.dpek, changeOf: reader.changeOf };
afterEach(() => {
  runner.dpek = real.dpek;
  reader.changeOf = real.changeOf;
});

const WS = "11111111-1111-1111-1111-111111111111";
const STORY = [
  "**Als** planner **wil ik** elke klant één keer zien, **zodat** de aantallen in het overzicht kloppen.",
  "",
  "| Nu | Straks |",
  "| --- | --- |",
  "| Een klant staat er soms 2 keer in. | Elke klant staat er 1 keer in. |",
  "",
  "**Omvang:** 1 plek",
].join("\n");
const pr = (id: number, status = "completed") => ({ repo: "repo-a", id, title: "Customers once", status, url: `https://dev.azure.com/ferron-test/test-project/_git/repo-a/pullrequest/${id}` });
const item = (id: number, o: { title?: string; cat?: string; prs?: object[]; md?: string } = {}) => ({
  id,
  title: o.title ?? "Dubbele klanten verdwijnen",
  state: "Closed",
  stateCategory: o.cat ?? "Completed",
  url: `https://dev.azure.com/ferron-test/test-project/_workitems/edit/${id}`,
  sections: [{ heading: "Beschrijving", markdown: o.md ?? STORY }],
  development: { prs: o.prs ?? [pr(55)], builds: [{ id: 900, url: "https://dev.azure.com/ferron-test/test-project/_build/results?buildId=900" }] },
});
const FILES: Record<string, string[]> = {
  "55": ["fabric/pl_klant.DataPipeline/pipeline-content.json", "fabric/nb_klant.Notebook/notebook-content.py", "fabric/nb_klant.Notebook/.platform", "fabric/nb_weg.Notebook/notebook-content.py", "dbt/models/silver/dim_klant.sql"],
  "56": ["azure-pipelines.yml", "tests/test_x.py"],
};

function world(stories: ReturnType<typeof item>[], o: { branch?: string; run?: string } = {}) {
  const dir = tmp("dpek-demo-");
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  const calls: string[] = [];
  reader.changeOf = async (_c, url) => ({ files: FILES[url.split("/").pop()!] ?? [], branch: "main" });
  runner.dpek = async (_c, a) => {
    calls.push(a.join(" "));
    const ok = (j: unknown) => ({ code: 0, out: JSON.stringify(j), err: "" });
    if (a[0] === "stories") return ok(stories.find((s) => String(s.id) === a[3]));
    if (a[0] === "boards") return ok({ sprint: "Sprint 24", items: [...stories.map((s) => ({ id: s.id, type: "User Story" })), { id: 9, type: "Task" }] });
    if (a[0] === "criteria") return ok({ criteria: [{ text: "Elke klant 1 keer", result: "pass", evidence: "312 klanten" }, { text: "Aantal klopt", result: "notrun" }] });
    if (a[1] === "branch-workspace") return ok({ result: { status: o.branch ?? "found", id: WS, name: "DEV feature" } });
    if (a[1] === "workspaces") return ok({ result: [{ id: WS, displayName: "DEV" }] });
    if (a[1] === "items") return ok({ result: [{ id: "n1", displayName: "nb_klant", type: "Notebook" }, { id: "p1", displayName: "pl_klant", type: "DataPipeline" }, { id: "l1", displayName: "silver", type: "Lakehouse" }, { id: "s1", displayName: "silver", type: "SQLEndpoint" }] });
    if (a[1] === "jobs") return ok({ result: [{ id: "j1", status: o.run ?? "Completed", startTimeUtc: "2026-12-20T02:10:00", endTimeUtc: "2026-12-20T02:14:10" }] });
    return { code: 1, out: "", err: `not faked: ${a.join(" ")}` };
  };
  const go = async (...argv: string[]) => {
    lines.length = errs.length = 0;
    const code = await main(["demo", ...argv], ctx);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  const edit = (slug: string, f: (d: D.Demo) => void) => {
    const d = D.readDemo(ctx.env, slug);
    f(d);
    D.writeDemo(ctx.env, d);
  };
  /** a screenshot for every step, each its own image */
  const shots = (slug: string) => {
    const d = D.readDemo(ctx.env, slug);
    const folder = D.demoFolder(ctx.env, slug);
    d.stories.flatMap((x) => x.show).forEach((x, i) => writeFileSync(join(folder, D.shotFile(x)), writePng({ width: 240, height: 120, data: Buffer.alloc(240 * 120 * 4, 100 + i) })));
  };
  return { ctx, go, calls, edit, shots };
}
const fill = (s: D.DemoStory) => {
  Object.assign(s, { todo: "Niets", live: "Vanaf 12 januari 2027", how: "De laatste wijziging van een klant wint", question: "Ook voor leveranciers?" });
  s.show.push({ shot: `${s.id}-9`, kind: "item", item: "silver", point: "tabel dim_klant", slide: true, caption: "Elke klant staat er één keer in" });
  for (const x of s.show) Object.assign(x, { point: x.point || `kijk naar ${x.kind}`, caption: x.caption || (x.slide ? "Klanten worden elke nacht bijgewerkt" : "") });
};
const slidesOf = async (file: string) => {
  const zip = await JSZip.loadAsync(readFileSync(file));
  const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
  return { zip, xml: await Promise.all(names.map((n) => zip.file(n)!.async("string"))) };
};

describe("dpek demo start", () => {
  it("fills in what the story says, and links the Fabric items its pull request changed", async () => {
    const w = world([item(123)]);
    const r = await w.go("start", "--story", "123", "--lang", "nl");
    expect(r.code, r.err).toBe(0);
    const d = D.readDemo(w.ctx.env, "story-123");
    expect(d.stories[0]).toMatchObject({ users: true, now: "Een klant staat er soms 2 keer in.", later: "Elke klant staat er 1 keer in.", benefit: "De aantallen in het overzicht kloppen", todo: "", live: "", noPicture: "" });
    // how it looks, how it ran, the build and the place in the repository, each a step with a screenshot of its own
    expect(d.stories[0].show.map((x) => [x.shot, x.kind, x.item ?? "", x.slide])).toEqual([
      ["123-1", "item", "pl_klant.DataPipeline", true],
      ["123-2", "run", "pl_klant.DataPipeline", true],
      ["123-3", "item", "nb_klant.Notebook", false],
      ["123-4", "build", "", false],
      ["123-5", "repo", "", false],
    ]);
    expect(d.stories[0].show[4].url).toBe("https://dev.azure.com/ferron-test/test-project/_git/repo-a?path=%2Ffabric%2Fpl_klant.DataPipeline&version=GBmain");
    expect(d.stories[0].facts.runs).toEqual([{ item: "pl_klant.DataPipeline", status: "Completed", start: "2026-12-20T02:10:00", end: "2026-12-20T02:14:10" }]);
    expect(d.stories[0].facts.tables).toEqual(["dim_klant"]);
    expect(r.out).toContain(`https://app.fabric.microsoft.com/groups/${WS}/synapsenotebooks/n1`);
    expect(r.out).toContain("not in this workspace: nb_weg (Notebook)");
  });

  it("a sprint: finished stories only, open ones named; a change only the team notices is marked", async () => {
    const w = world([item(123), item(124, { title: "Bouwstraat sneller", prs: [pr(56)] }), item(125, { title: "Nog bezig", cat: "InProgress" })]);
    const r = await w.go("start", "--sprint", "current", "--env", "DEV");
    expect(r.code).toBe(1); // no such environment in team.yaml: said, never guessed
    const ok = await w.go("start", "--sprint", "current", "--workspace", "DEV");
    expect(ok.code, ok.err).toBe(0);
    const d = D.readDemo(w.ctx.env, "sprint-24");
    expect(d.stories.map((s) => [s.id, s.users])).toEqual([[123, true], [124, false]]);
    expect(ok.out).toContain("125 Nog bezig");
    expect(w.calls.some((c) => c.includes("--id 9"))).toBe(false);
  });

  it("again: new facts, the written words stay; without a workspace the rest still works", async () => {
    const w = world([item(123)], { branch: "none" });
    expect((await w.go("start", "--story", "123")).out).toContain("no Fabric links yet");
    expect(D.readDemo(w.ctx.env, "story-123").stories[0].show.map((x) => x.kind)).toEqual(["build", "repo"]);
    w.edit("story-123", (d) => ((d.stories[0].todo = "Niets"), (d.stories[0].show = [])));
    expect((await w.go("start", "--story", "123", "--workspace", "dev")).code).toBe(0);
    const d = D.readDemo(w.ctx.env, "story-123");
    expect(d.workspace?.name).toBe("DEV");
    expect(d.stories[0].todo).toBe("Niets");
    expect(d.stories[0].show).toHaveLength(5);
    // the language of the demo stays too
    w.edit("story-123", (x) => (x.lang = "en"));
    await w.go("start", "--story", "123");
    expect(D.readDemo(w.ctx.env, "story-123").lang).toBe("en");
  });
});

describe("the check per audience", () => {
  const ready = async () => {
    const w = world([item(123)]);
    await w.go("start", "--story", "123", "--lang", "nl");
    w.edit("story-123", (d) => fill(d.stories[0]));
    w.shots("story-123");
    return w;
  };
  it.each<[string, (s: D.DemoStory) => void, RegExp]>([
    ["technology", (s) => (s.later = "De notebook ontdubbelt klanten"), /technical word: notebook/],
    ["a code name", (s) => (s.later = "dim_klant klopt"), /code name/],
    ["a number without a source", (s) => (s.benefit = "Bespaart 40 procent tijd"), /number 40/],
    ["the words of the story", (s) => (s.benefit = "Ik zie elke klant"), /words of the story/],
    ["a sentence that is too long", (s) => (s.todo = "woord ".repeat(17)), /17 words, at most 16/],
    ["an empty field", (s) => (s.todo = ""), /todo is empty/],
    ["live while the pull request is open", (s) => ((s.live = "Nu beschikbaar"), (s.facts.prs[0].status = "active")), /!55 is not merged/],
    ["a slide without its screenshot", (s) => (s.show[0].shot = "123-77"), /screenshot 123-77 is not made/],
    ["no screenshot at all", (s) => s.show.forEach((x) => (x.slide = false)), /no screenshot for users/],
    ["more than three", (s) => s.show.forEach((x) => ((x.slide = true), (x.caption = "Klanten"))), /at most 3/],
    ["a caption for builders", (s) => (s.show[0].caption = "De pipeline draait"), /caption of 123-1 has a technical word: pipeline/],
  ])("slides refuse %s", async (_n, change, says) => {
    const w = await ready();
    expect((await w.go("check", "--id", "story-123")).code).toBe(0);
    w.edit("story-123", (d) => change(d.stories[0]));
    const r = await w.go("slides", "--id", "story-123");
    expect(r.code).toBe(1);
    expect(r.err).toMatch(says);
  });
  it("the team may see technology; a step must lead somewhere", async () => {
    const w = await ready();
    w.edit("story-123", (d) => (d.stories[0].later = "De notebook ontdubbelt"));
    expect((await w.go("check", "--id", "story-123", "--for", "live")).code).toBe(0);
    w.edit("story-123", (d) => (d.stories[0].show = [{ ...d.stories[0].show[0], item: "nb_bestaat_niet" }, { ...d.stories[0].show[4], url: "javascript:alert(1)" }]));
    const r = await w.go("live", "--id", "story-123");
    expect(r.err).toContain("'nb_bestaat_niet' is not in the workspace");
    expect(r.err).toContain("not a web link");
  });
  it("one image under two names is refused; a last run that failed is said", async () => {
    const w = world([item(123)], { run: "Failed" });
    await w.go("start", "--story", "123", "--lang", "nl");
    w.edit("story-123", (d) => fill(d.stories[0]));
    w.shots("story-123");
    expect((await w.go("check", "--id", "story-123")).out).toContain("the last run of pl_klant.DataPipeline is 'Failed'");
    const folder = D.demoFolder(w.ctx.env, "story-123");
    writeFileSync(join(folder, "images/123-2.png"), readFileSync(join(folder, "images/123-1.png")));
    expect((await w.go("check", "--id", "story-123")).out).toContain("123-1 and 123-2 are the same image");
  });
  it("a word the users know, and a number with its source, pass", async () => {
    const w = await ready();
    w.edit("story-123", (d) => {
      d.stories[0].later = "De notebook telt 1.204 klanten";
      d.allowWords = ["notebook"];
      d.numbers = [{ value: "1204", source: "SELECT COUNT(*) FROM dim_klant" }];
    });
    expect((await w.go("check", "--id", "story-123")).err).toBe("");
  });
});

describe("the two results", () => {
  it("sprint review: the change, its screenshots and what it means; one slide for the rest, the Fabric link, and story and pull request only in the notes", async () => {
    const w = world([item(123), item(126, { title: "Rapport opent sneller" }), item(124, { title: "Bouwstraat sneller", prs: [pr(56)] })]);
    await w.go("start", "--sprint", "current", "--lang", "nl");
    w.edit("sprint-24", (d) => d.stories.filter((s) => s.users).forEach(fill));
    w.shots("sprint-24");
    const r = await w.go("slides", "--id", "sprint-24", "--json");
    expect(r.code, r.err).toBe(0);
    const { zip, xml } = await slidesOf(JSON.parse(r.out).file);
    expect(xml).toHaveLength(1 + 1 + 2 * (1 + 3 + 1) + 1 + 1);
    expect(xml[2]).toContain("Elke klant staat er 1 keer in.");
    expect(xml[5]).toContain("Elke klant staat er één keer in");
    expect(xml[6]).toContain("Vanaf 12 januari 2027");
    expect(xml[12]).toContain("Bouwstraat sneller");
    expect(xml.join("")).not.toMatch(/PR 55|Story 123|kijk naar/);
    expect(await zip.file("ppt/slides/_rels/slide4.xml.rels")!.async("string")).toContain("pipelines/p1");
  });
  it("team review: the Fabric links in order, to click in the chat and on the page; text is escaped", async () => {
    const w = world([item(123)]);
    await w.go("start", "--story", "123", "--lang", "nl");
    w.edit("story-123", (d) => {
      fill(d.stories[0]);
      d.stories[0].question = "<script>x</script>?";
    });
    w.shots("story-123");
    const r = await w.go("live", "--id", "story-123");
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain(`2. Open [pl_klant (DataPipeline)](https://app.fabric.microsoft.com/groups/${WS}/pipelines/p1?experience=data-engineering) (link nog niet geprobeerd: klik hem vooraf aan). Wijs aan: kijk naar item`);
    expect(r.out).toContain("3. Open [de runs van pl_klant]");
    expect(r.out).toContain("Laatste run: Completed, 20-12 02:10 UTC, 4 min");
    expect(r.out).toContain("[de build](https://dev.azure.com/");
    expect(r.out).toContain("[de map in de repo](https://dev.azure.com/");
    expect(r.out).toContain("Getest: 1 van 2 criteria bewezen");
    const file = join(D.demoFolder(w.ctx.env, "story-123"), "teamreview.html");
    const html = readFileSync(file, "utf8");
    expect(html.indexOf("pipelines/p1")).toBeLessThan(html.indexOf("lakehouses/l1"));
    expect(html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('src="images/123-1.png"');
    expect(html).not.toContain("<script>");
  });
  it("shots names each screenshot to take, with its link and what to capture; mark covers and keeps the original", async () => {
    const w = world([item(123)]);
    await w.go("start", "--story", "123");
    const todo = await w.go("shots", "--id", "story-123");
    expect(todo.out).toContain("0 of 5 screenshots");
    expect(todo.out).toContain("capture the canvas with the activities; save as ");
    expect(todo.out).toContain("its recent runs");
    w.shots("story-123");
    expect((await w.go("shots", "--id", "story-123")).out).toContain("5 of 5");
    expect((await w.go("mark", "--id", "story-123", "--shot", "123-1", "--mask", "0,0,50,20", "--crop", "0,0,100,60")).out).toContain("100×60");
    expect(existsSync(join(D.demoFolder(w.ctx.env, "story-123"), "images", "123-1.orig.png"))).toBe(true);
    expect((await w.go("mark", "--id", "story-123", "--shot", "9", "--crop", "0,0,4,4")).code).toBe(1);
  });
});

it("the files of a pull request in another repository come from its last iteration, the branch from its state", async () => {
  const routes: Route[] = [
    { match: /repo-b\/pullrequests\/7(\?|$)/, respond: () => ({ body: { status: "completed", sourceRefName: "refs/heads/feature/x", targetRefName: "refs/heads/main" } }) },
    { match: /other%20project\/_apis\/git\/repositories\/repo-b\/pullrequests\/7\/iterations\?/, respond: () => ({ body: { value: [{ id: 1 }, { id: 2 }] } }) },
    { match: /repo-b\/pullrequests\/7\/iterations\/2\/changes/, respond: () => ({ body: { changeEntries: [{ item: { path: "/a/nb.Notebook/x.py" } }, { item: { path: "/a", isFolder: true } }] } }) },
  ];
  const { ctx } = ctxFor(tmp(), fakeFetch(routes).fn);
  ctx.env.DPEK_ADO_ORG = "ferron-test";
  expect(await reader.changeOf(ctx, "https://dev.azure.com/ferron-test/other%20project/_git/repo-b/pullrequest/7")).toEqual({ files: ["a/nb.Notebook/x.py"], branch: "main" });
});
