import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { fieldFor, fieldsToSections, htmlToMd, isGap, mdToHtml, replaceHtmlSection, sectionsToFields, sectionWrites } from "../src/lib/story.js";
import { parseSections } from "../src/lib/templates.js";
import { DEFAULT_LAYOUT } from "../src/lib/fieldLayout.js";
import { ctxFor, fakeFetch, makeRepo, write } from "./helpers.js";

const TEAM = `workItems:
  storyType: User Story
  emptySection: "Niet van toepassing"
  areaPath: test-project\\Team
  tags: [dpek]
`;

function setup() {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", TEAM);
  return dir;
}

/** A table as dpek writes one from markdown: visible lines and a header row. */
const mdTable = (rows: string[][]) => `<table border="1" cellpadding="6" style="border-collapse:collapse">${rows.map((r, k) => `<tr>${r.map((c) => (k === 0 ? `<th align="left" valign="top">${c}</th>` : `<td valign="top">${c}</td>`)).join("")}</tr>`).join("")}</table>`;

describe("story html conversion", () => {
  it("round trips headings and lists", () => {
    const md = "Intro <b>\n\n## Notes\n\n- a & b\n- c";
    expect(htmlToMd(mdToHtml(md))).toBe("Intro <b>\n\n## Notes\n\n- a & b\n- c");
    expect(isGap("<observable result 1>", "n.v.t.")).toBe(true);
    expect(isGap("- [ ] <observable result 1>", "n.v.t.")).toBe(true);
    expect(isGap("Niet van toepassing", "Niet van toepassing")).toBe(true);
    expect(isGap("- [ ] CSV has a header", "n.v.t.")).toBe(false);
  });

  it("a table goes through markdown and back as a table: the editor's first row is the header, a | in a cell stays text", () => {
    const html = '<table><tbody><tr><td><b>Column</b></td><td>Type</td></tr><tr><td>order_id</td><td><p>int</p><p>not null</p></td></tr><tr><td>note</td><td>a | b &amp; <a href="https://example.test/x">x</a></td></tr></tbody></table>';
    const md = "| Column | Type |\n| --- | --- |\n| order_id | int not null |\n| note | a \\| b & [x](https://example.test/x) |";
    expect(htmlToMd(`<p>Intro</p>${html}<p>After</p>`)).toBe(`Intro\n\n${md}\n\nAfter`);
    expect(htmlToMd(mdToHtml(`Intro\n\n${md}\n\nAfter`))).toBe(`Intro\n\n${md}\n\nAfter`);
    // a row with fewer cells, and lines with a | that are no table (no separator row below the first)
    expect(htmlToMd("<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>")).toBe("| a | b |\n| --- | --- |\n| c |  |");
    expect(mdToHtml("a | b\nc | d")).toBe("<p>a | b<br>c | d</p>");
  });
});

describe("story create", () => {
  it("says the project and area the story landed in, and how to move it when the project was only the repository's", async () => {
    const dir = setup();
    write(dir, "body.md", "## Description\nAls gebruiker wil ik CSV.\n");
    const made = { id: 501, fields: { "System.TeamProject": "test-project", "System.AreaPath": "test-project\\Team" } };
    const f = fakeFetch([{ method: "POST", match: /workitems\/\$User%20Story\?/, respond: () => ({ body: made }) }]);
    const a = ctxFor(dir, f.fn);
    expect(await main(["story", "create", "--title", "CSV-export", "--body-file", `${dir}/body.md`], a.ctx, commands)).toBe(0);
    const [, where, hint] = a.lines[0].split("\n");
    expect(where).toBe("project test-project, area test-project\\Team");
    expect(hint).toContain('dpek workitem move --id 501 --to "<project>"');
    expect(hint).toContain("dpek team set workItems.project");
    const b = ctxFor(dir, f.fn);
    expect(await main(["story", "create", "--title", "CSV-export", "--body-file", `${dir}/body.md`, "--json"], b.ctx, commands)).toBe(0);
    expect(JSON.parse(b.lines[0])).toMatchObject({ id: 501, project: "test-project", areaPath: "test-project\\Team", projectFrom: "repository" });
  });

  it("a new story goes to the project of the user's saved stories board when team.yaml names none", async () => {
    const dir = setup();
    write(dir, "body.md", "## Description\nAls gebruiker wil ik CSV.\n");
    const f = fakeFetch([{ method: "POST", match: /workitems\/\$/, respond: () => ({ body: { id: 502 } }) }]);
    const { ctx } = ctxFor(dir, f.fn);
    const { saveSettings } = await import("../src/lib/stories/core.js");
    saveSettings(ctx.env, "ferron-org", { project: "boards-project" });
    await main(["story", "create", "--title", "CSV-export", "--body-file", `${dir}/body.md`], ctx, commands);
    // every call for the new story asks the saved project; nothing is created in the repository's
    expect(f.calls.some((c) => c.url.includes("/boards-project/"))).toBe(true);
    expect(f.calls.some((c) => c.method === "POST" && c.url.includes("/test-project/"))).toBe(false);
    // the same project as the repository's is no other project: the repository's path is used
    saveSettings(ctx.env, "ferron-org", { project: "Test-Project" });
    f.calls.length = 0;
    await main(["story", "create", "--title", "CSV-export", "--body-file", `${dir}/body.md`], ctx, commands);
    expect(f.calls.some((c) => c.method === "POST" && c.url.includes("/test-project/_apis/wit/workitems/$"))).toBe(true);
  });

  it("maps template sections to ADO fields, fills missing ones with emptySection, adds parent", async () => {
    const dir = setup();
    write(dir, "body.md", "## Description\nAls gebruiker wil ik CSV.\n\n## Acceptance criteria\n- [ ] Header aanwezig\n");
    const f = fakeFetch([
      { match: /\/wit\/templates\?/, respond: () => ({ body: { value: [] } }) },
      { method: "POST", match: /workitems\/\$User%20Story\?/, respond: () => ({ body: { id: 501 } }) },
    ]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    const code = await main(["story", "create", "--title", "CSV-export", "--body-file", `${dir}/body.md`, "--parent", "90"], ctx, commands);
    expect(code).toBe(0);
    expect(lines[0].split("\n")[0]).toBe("Story 501 created: https://dev.azure.com/ferron-org/test-project/_workitems/edit/501 (Niet van toepassing: Technical notes, Out of scope); template: built-in (no team template found; add .agents/skills/_shared/assets/story-template.md to use your own; added one in Azure DevOps? run again with --refresh-template)");
    const call = f.calls.find((c) => c.method === "POST")!;
    expect(String(call.headers["Content-Type"])).toContain("application/json-patch+json");
    const ops = call.body as { op: string; path: string; value: any }[];
    const val = (p: string) => ops.find((o) => o.path === p)?.value;
    expect(val("/fields/System.Title")).toBe("CSV-export");
    expect(val("/fields/Microsoft.VSTS.Common.AcceptanceCriteria")).toContain("<li>[ ] Header aanwezig</li>");
    expect(val("/fields/System.Description")).toContain("Als gebruiker wil ik CSV.");
    expect(val("/fields/System.Description")).toContain("<h2>Technical notes</h2>");
    expect(val("/fields/System.AreaPath")).toBe("test-project\\Team");
    expect(val("/fields/System.Tags")).toBe("dpek");
    expect(ops.find((o) => o.path === "/relations/-")?.value.url).toMatch(/_apis\/wit\/workItems\/90$/);
  });
});

describe("a story written with the headings of the other shipped language", () => {
  it("create: Dutch headings fill the English template's sections, no empty section above them and none named as empty", async () => {
    const { dir } = makeRepo(); // no team.yaml: the built-in English template
    write(dir, "body.md", "## Beschrijving\nAls planner wil ik een export.\n\n## Acceptatiecriteria\n- Het bestand heeft een kopregel\n- Testorders staan er niet in\n");
    const f = fakeFetch([{ method: "POST", match: /workitems\/\$User%20Story\?/, respond: () => ({ body: { id: 504 } }) }]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "create", "--title", "Export", "--body-file", `${dir}/body.md`], ctx, commands)).toBe(0);
    expect(lines[0]).toContain("Story 504 created");
    expect(lines[0]).toContain("(-: Technical notes, Out of scope)");
    const ops = f.calls.find((c) => c.method === "POST")!.body as { path: string; value: string }[];
    const val = (p: string) => ops.find((o) => o.path === p)?.value ?? "";
    expect(val("/fields/Microsoft.VSTS.Common.AcceptanceCriteria")).toBe("<ul><li>Het bestand heeft een kopregel</li><li>Testorders staan er niet in</li></ul>");
    expect(val("/fields/System.Description")).toMatch(/^<p>Als planner wil ik een export\.<\/p>/);
    expect(val("/fields/System.Description")).not.toMatch(/Beschrijving|Acceptatiecriteria/);
  });

  it("create: English headings fill the Dutch shipped template's sections", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/assets/story-template.md", "## Beschrijving\nAls <rol> wil ik <doel>.\n\n## Acceptatiecriteria\n- [ ] <resultaat>\n\n## Technische notities\n<notities>\n\n## Buiten scope\n<niet>\n");
    write(dir, "body.md", "## Description\nAs a planner I want an export.\n\n## Out of scope\nNo PDF.\n");
    const f = fakeFetch([{ method: "POST", match: /workitems\/\$User%20Story\?/, respond: () => ({ body: { id: 505 } }) }]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "create", "--title", "Export", "--body-file", `${dir}/body.md`], ctx, commands)).toBe(0);
    expect(lines[0]).toContain("(-: Acceptatiecriteria, Technische notities)");
    const desc = (f.calls.find((c) => c.method === "POST")!.body as { path: string; value: string }[]).find((o) => o.path === "/fields/System.Description")!.value;
    expect(desc).toContain("<h2>Beschrijving</h2><p>As a planner I want an export.</p>");
    expect(desc).toContain("<h2>Buiten scope</h2><p>No PDF.</p>");
    expect(desc).not.toMatch(/<h2>(Description|Out of scope)<\/h2>/);
  });

  it("create: a body that has the template's heading and the other language's one keeps both, nothing is merged or lost", async () => {
    const { dir } = makeRepo();
    write(dir, "body.md", "## Description\nEnglish text.\n\n## Beschrijving\nNederlandse tekst.\n");
    const f = fakeFetch([{ method: "POST", match: /workitems\/\$User%20Story\?/, respond: () => ({ body: { id: 506 } }) }]);
    const { ctx } = ctxFor(dir, f.fn);
    expect(await main(["story", "create", "--title", "Export", "--body-file", `${dir}/body.md`], ctx, commands)).toBe(0);
    const desc = (f.calls.find((c) => c.method === "POST")!.body as { path: string; value: string }[]).find((o) => o.path === "/fields/System.Description")!.value;
    expect(desc).toContain("English text.");
    expect(desc).toContain("<h2>Beschrijving</h2><p>Nederlandse tekst.</p>");
  });

  it("maps Dutch criteria to their own field, reads legacy stored criteria and preserves both languages", () => {
    const field = "Microsoft.VSTS.Common.AcceptanceCriteria";
    expect(fieldFor({}, "Acceptatiecriteria")).toBe(field);
    expect(fieldFor({ workItems: { sectionFields: { "Acceptance criteria": "Custom.Criteria" } } }, "Acceptatiecriteria")).toBe("Custom.Criteria");
    expect(fieldFor({ workItems: { sectionFields: { "Acceptance criteria": "Custom.English", Acceptatiecriteria: "Custom.Dutch" } } }, "Acceptatiecriteria")).toBe("Custom.Dutch");
    const sections = sectionsToFields({}, [
      { heading: "Acceptatiecriteria", body: "- Eerste criterium" },
      { heading: "Acceptance criteria", body: "- Second criterion" },
    ]);
    expect(sections[field]).toContain("<li>Eerste criterium</li>");
    expect(sections[field]).toContain("<li>Second criterion</li>");
    expect(sections["System.Description"]).toBeUndefined();
    const legacy = { "System.Description": "<h2>Acceptatiecriteria</h2><p>Oud criterium</p>", [field]: "" };
    expect(fieldsToSections({}, legacy, ["Acceptatiecriteria"])).toEqual([{ heading: "Acceptatiecriteria", body: "Oud criterium" }]);
    expect(fieldsToSections({}, { ...legacy, [field]: "<p>Nieuw criterium</p>" }, ["Acceptatiecriteria"])).toEqual([{ heading: "Acceptatiecriteria", body: "Nieuw criterium" }]);
  });

  it("refines legacy Dutch criteria in the original Description field without creating a conflicting second field", () => {
    const field = "Microsoft.VSTS.Common.AcceptanceCriteria";
    const original = "<p>Intro.</p><h2>Acceptatiecriteria</h2><p>Oud criterium</p><h2>Technical notes</h2><p>Ongewijzigd.</p>";
    const stored = { "System.Description": original, [field]: "" };
    const heads = ["Description", "Acceptatiecriteria", "Technical notes"];
    const patch = [{ heading: "Acceptatiecriteria", body: "Nieuw criterium" }];
    expect(sectionWrites({}, stored, heads, DEFAULT_LAYOUT, patch).fields).toEqual({
      "System.Description": original.replace("Oud criterium", "Nieuw criterium"),
    });
    const merged = { ...stored, ...sectionWrites({}, stored, heads, DEFAULT_LAYOUT, patch).fields };
    expect(fieldsToSections({}, merged, heads)).toContainEqual({ heading: "Acceptatiecriteria", body: "Nieuw criterium" });
  });

  it("story refine sends the legacy Dutch Description edit to Azure and does not create a dedicated duplicate", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/assets/story-template.md", "## Description\n\n## Acceptatiecriteria\n\n## Technical notes\n");
    write(dir, "refined.md", "## Acceptatiecriteria\n- Nieuw criterium\n");
    const field = "Microsoft.VSTS.Common.AcceptanceCriteria";
    const original = "<p>Intro.</p><h2>Acceptatiecriteria</h2><p>Oud criterium</p><h2>Technical notes</h2><p>Ongewijzigd.</p>";
    const f = fakeFetch([
      { match: /wit\/workitems\/55\?/, respond: () => ({ body: { ...WI, fields: {
        ...WI.fields, "System.Description": original, [field]: "",
      } } }) },
      { method: "PATCH", match: /wit\/workitems\/55\?/, respond: () => ({ body: { id: 55 } }) },
    ]);
    const { ctx } = ctxFor(dir, f.fn);
    expect(await main(["story", "refine", "--id", "55", "--body-file", `${dir}/refined.md`], ctx, commands)).toBe(0);
    const ops = f.calls.find((c) => c.method === "PATCH")!.body as { path: string; value: string }[];
    expect(ops.map((o) => o.path)).toEqual(["/fields/System.Description", "/fields/System.History"]);
    expect(ops[0].value).toBe(original.replace("<p>Oud criterium</p>", "<ul><li>Nieuw criterium</li></ul>"));
  });

  it("updates both visible storage locations when a Dutch template has old embedded criteria and a populated dedicated field", () => {
    const field = "Microsoft.VSTS.Common.AcceptanceCriteria";
    const original = '<p>Intro.</p><h2>Acceptatiecriteria</h2><p>Stale legacy</p><img src="https://example.invalid/a.png"><h2>Technical notes</h2><p>Ongewijzigd.</p>';
    const stored = { "System.Description": original, [field]: "<p>Current criterion</p>" };
    const heads = ["Description", "Acceptatiecriteria", "Technical notes"];
    const patch = [{ heading: "Acceptatiecriteria", body: "New criterion" }];
    const { fields } = sectionWrites({}, stored, heads, DEFAULT_LAYOUT, patch);
    expect(fields[field]).toBe("<p>New criterion</p>");
    expect(fields["System.Description"]).toContain("<h2>Acceptatiecriteria</h2><p>New criterion</p>");
    expect(fields["System.Description"]).not.toContain("Stale legacy");
    expect(fields["System.Description"]).toContain("https://example.invalid/a.png");
    expect(fields["System.Description"]).toContain("<h2>Technical notes</h2><p>Ongewijzigd.</p>");
  });

  it("keeps legacy Dutch storage when only English has an explicit mapping, but honours an exact Dutch mapping", () => {
    const stored = { "System.Description": "<h2>Acceptatiecriteria</h2><p>Oud criterium</p>", "Custom.Criteria": "" };
    const patch = [{ heading: "Acceptatiecriteria", body: "Nieuw criterium" }];
    const team = { workItems: { sectionFields: { "Acceptance criteria": "Custom.Criteria" } } };
    expect(fieldsToSections(team, stored, ["Acceptatiecriteria"])).toEqual([{ heading: "Acceptatiecriteria", body: "Oud criterium" }]);
    expect(sectionWrites(team, stored, ["Acceptatiecriteria"], DEFAULT_LAYOUT, patch).fields).toEqual({
      "System.Description": "<h2>Acceptatiecriteria</h2><p>Nieuw criterium</p>",
    });
    const exact = { workItems: { sectionFields: { Acceptatiecriteria: "Custom.Criteria" } } };
    expect(sectionWrites(exact, stored, ["Acceptatiecriteria"], DEFAULT_LAYOUT, patch).fields).toEqual({
      "Custom.Criteria": "<p>Nieuw criterium</p>",
    });
  });

  it("refines both criteria languages without losing a body, whether shared or stored separately", () => {
    const field = "Microsoft.VSTS.Common.AcceptanceCriteria";
    const heads = ["Acceptance criteria", "Acceptatiecriteria"];
    const patch = [
      { heading: "Acceptance criteria", body: "English new" },
      { heading: "Acceptatiecriteria", body: "Dutch new" },
    ];
    const shared = { "System.Description": "<p>Intro.</p>", [field]: "<p>Old</p>" };
    expect(sectionWrites({}, shared, heads, DEFAULT_LAYOUT, patch).fields).toEqual({
      [field]: "<p>English new</p><p>Dutch new</p>",
    });
    const separate = { "System.Description": "<h2>Acceptatiecriteria</h2><p>Dutch old</p>", [field]: "<p>English old</p>" };
    expect(fieldsToSections({}, separate, heads)).toEqual([
      { heading: "Acceptance criteria", body: "English old" }, { heading: "Acceptatiecriteria", body: "Dutch old" },
    ]);
    const result = sectionWrites({}, separate, heads, DEFAULT_LAYOUT, patch);
    expect(result.fields).toEqual({
      [field]: "<p>English new</p>", "System.Description": "<h2>Acceptatiecriteria</h2><p>Dutch new</p>",
    });
    expect(fieldsToSections({}, { ...separate, ...result.fields }, heads)).toEqual(patch);
  });

  it("refine: a Dutch heading replaces the English template section instead of adding a second one", async () => {
    const { dir } = makeRepo();
    write(dir, "refined.md", "## Acceptatiecriteria\n- Zoekresultaat binnen 1s\n");
    const f = fakeFetch([
      { match: /wit\/workitems\/55\?/, respond: () => ({ body: WI }) },
      { method: "PATCH", match: /wit\/workitems\/55\?/, respond: () => ({ body: { id: 55 } }) },
    ]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "refine", "--id", "55", "--body-file", `${dir}/refined.md`], ctx, commands)).toBe(0);
    expect(lines[0]).toContain("(Acceptance criteria)");
    const ops = f.calls.find((c) => c.method === "PATCH")!.body as { path: string; value: string }[];
    expect(ops.find((o) => o.path === "/fields/Microsoft.VSTS.Common.AcceptanceCriteria")?.value).toBe("<ul><li>Zoekresultaat binnen 1s</li></ul>");
    expect(ops.find((o) => o.path === "/fields/System.Description")?.value ?? "").not.toContain("Acceptatiecriteria");
  });
});

describe("story create in the project where the team's stories live", () => {
  it("team.yaml workItems.project: the team template of the repo, the story in that project, an area path of another project left out", async () => {
    const dir = setup();
    write(dir, ".agents/skills/_shared/references/team.yaml", `${TEAM}  project: test-project-agile\n`);
    write(dir, "body.md", "## Description\nAls gebruiker wil ik CSV.\n");
    const f = fakeFetch([{ method: "POST", match: /test-project-agile\/_apis\/wit\/workitems\/\$User%20Story\?/, respond: () => ({ body: { id: 502 } }) }]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "create", "--title", "CSV-export", "--body-file", `${dir}/body.md`], ctx, commands)).toBe(0);
    expect(lines[0]).toContain("Story 502 created: https://dev.azure.com/ferron-org/test-project-agile/_workitems/edit/502");
    const ops = f.calls.find((c) => c.method === "POST")!.body as { path: string; value: any }[];
    expect(ops.find((o) => o.path === "/fields/System.AreaPath")).toBeUndefined();
    expect(ops.find((o) => o.path === "/fields/System.Tags")?.value).toBe("dpek");
  });

  it("--project wins over team.yaml", async () => {
    const dir = setup();
    write(dir, "body.md", "## Description\nx\n");
    const f = fakeFetch([{ method: "POST", match: /other-project\/_apis\/wit\/workitems\//, respond: () => ({ body: { id: 503 } }) }]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "create", "--title", "x", "--body-file", `${dir}/body.md`, "--project", "other-project"], ctx, commands)).toBe(0);
    expect(lines[0]).toContain("/other-project/_workitems/edit/503");
  });
});

const WI = {
  id: 55,
  fields: {
    "System.WorkItemType": "User Story",
    "System.State": "Active",
    "System.Title": "Zoeken",
    "System.Description": "<p>Als gebruiker zoek ik.</p><h2>Technical notes</h2><p>Gebruik index.</p>",
    "Microsoft.VSTS.Common.AcceptanceCriteria": "",
  },
  relations: [{ rel: "System.LinkTypes.Hierarchy-Reverse", url: "https://dev.azure.com/ferron-org/_apis/wit/workItems/12" }],
};

describe("story show and refine", () => {
  it("shows the story as template sections", async () => {
    const dir = setup();
    const { ctx, lines } = ctxFor(dir, fakeFetch([{ match: /wit\/workitems\/55\?/, respond: () => ({ body: WI }) }]).fn);
    expect(await main(["story", "show", "--id", "55"], ctx, commands)).toBe(0);
    const out = lines.join("\n");
    expect(out).toContain("Story 55 [User Story, Active] Zoeken");
    expect(out).toContain("parent: 12");
    expect(out).toContain("## Description\n\nAls gebruiker zoek ik.");
    expect(out).toContain("## Acceptance criteria\n\n(empty)");
    expect(out).toContain("## Technical notes\n\nGebruik index.");
  });

  it("returns an external refinement path and the template sections with a single story read", async () => {
    const dir = setup();
    const api = fakeFetch([{ match: /wit\/workitems\/55\?/, respond: () => ({ body: WI }) }]);
    const { ctx, lines } = ctxFor(dir, api.fn);
    expect(await main(["story", "show", "--id", "55", "--draft-file", "--json"], ctx, commands)).toBe(0);
    const shown = JSON.parse(lines.join("\n"));
    expect(shown.sections).toContainEqual({ heading: "Description", body: "Als gebruiker zoek ik." });
    expect(shown.draftFile.startsWith(dir)).toBe(false);
    expect(shown.draftFile).toMatch(/refine-55-[a-f0-9-]+\.md$/);
    expect(api.calls.filter(c => /workitems\/55\?/.test(c.url))).toHaveLength(1);
  });

  it("shows a hand-written description that is not in template form instead of hiding it behind (empty) sections", async () => {
    const dir = setup();
    write(dir, "skills/_shared/assets/story-template.md", "## Context\n<why>\n\n## Gebruikersverhaal\n<als ...>\n\n## Acceptatiecriteria\n- [ ] <resultaat>\n");
    const vague = { ...WI, fields: { ...WI.fields, "System.Description": "<div>Export naar CSV. Zie gesprek met de planning.</div>" } };
    const f = fakeFetch([{ match: /wit\/workitems\/55\?/, respond: () => ({ body: vague }) }]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "show", "55"], ctx, commands)).toBe(0);
    const out = lines.join("\n");
    expect(out).toContain("Current text (not in template form");
    expect(out).toContain("Export naar CSV. Zie gesprek met de planning.");
    expect(out).toContain("## Context\n\n(empty)");
    const j = ctxFor(dir, f.fn);
    await main(["story", "show", "--id", "55", "--json"], j.ctx, commands);
    expect(JSON.parse(j.lines[0]).currentText).toBe("Export naar CSV. Zie gesprek met de planning.");
  });

  it("refine without a body reports gaps and writes nothing; positional id works", async () => {
    const dir = setup();
    const f = fakeFetch([{ match: /wit\/workitems\/55\?/, respond: () => ({ body: WI }) }]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "refine", "55"], ctx, commands)).toBe(0);
    expect(lines[0]).toContain("2 gap(s): Acceptance criteria, Out of scope");
    expect(f.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("refine with a body updates only the given sections and keeps the rest", async () => {
    const dir = setup();
    write(dir, "refined.md", "## Acceptance criteria\n- [ ] Zoekresultaat binnen 1s\n");
    const f = fakeFetch([
      { match: /wit\/workitems\/55\?/, respond: () => ({ body: WI }) },
      { method: "PATCH", match: /wit\/workitems\/55\?/, respond: () => ({ body: { id: 55 } }) },
    ]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "refine", "--id", "55", "--body-file", `${dir}/refined.md`], ctx, commands)).toBe(0);
    expect(lines[0]).toContain("Story 55 refined");
    const patch = f.calls.find((c) => c.method === "PATCH")!;
    const ops = patch.body as { path: string; value: string }[];
    expect(ops.find((o) => o.path === "/fields/Microsoft.VSTS.Common.AcceptanceCriteria")?.value).toContain("Zoekresultaat binnen 1s");
    expect(ops.find((o) => o.path === "/fields/System.History")?.value).toContain("Acceptance criteria");
    // the description holds no section of the body file: it is not sent at all
    expect(ops.map((o) => o.path)).toEqual(["/fields/Microsoft.VSTS.Common.AcceptanceCriteria", "/fields/System.History"]);
  });
});

/** A story a person wrote in the Azure DevOps editor: a picture, a table, bold text and a numbered list. */
const IMG = '<img src="https://dev.azure.com/ferron-org/_apis/wit/attachments/1?fileName=a.png" alt="scherm">';
const RICH = {
  ...WI,
  fields: {
    ...WI.fields,
    "System.Description": `<div>Intro <b>x</b></div><div>${IMG}</div><table><tr><td>Column</td><td>Type</td></tr><tr><td>order_id</td><td>int</td></tr></table><h2>Technical notes</h2><p>keep <code>this</code></p><h3>Risks</h3><ol><li>one</li></ol>`,
    "Microsoft.VSTS.Common.AcceptanceCriteria": `<ol><li><b>Given</b> an order, <a href="https://example.test/spec">the spec</a> holds</li></ol><div>${IMG}</div>`,
  },
};

describe("story refine writes only the sections of the body file", () => {
  const run = async (body: string, args: string[] = []) => {
    const dir = setup();
    write(dir, "refined.md", body);
    const f = fakeFetch([
      { match: /wit\/workitems\/55\?/, respond: () => ({ body: RICH }) },
      { method: "PATCH", match: /wit\/workitems\/55\?/, respond: () => ({ body: { id: 55 } }) },
    ]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "refine", "--id", "55", "--body-file", `${dir}/refined.md`, ...args], ctx, commands)).toBe(0);
    const ops = f.calls.find((c) => c.method === "PATCH")!.body as { path: string; value: string }[];
    return { lines, ops, val: (field: string) => ops.find((o) => o.path === `/fields/${field}`)?.value };
  };

  it("a new section: the criteria field is not sent, and the picture, the table, the bold text and the sub-heading of the description stay as they are", async () => {
    const { lines, ops, val } = await run("## Out of scope\nNo PDF.\n");
    expect(lines[0]).toContain("Story 55 refined");
    expect(lines[0]).toContain("(Out of scope)");
    expect(ops.map((o) => o.path)).toEqual(["/fields/System.Description", "/fields/System.History"]);
    expect(val("System.Description")).toBe(`${RICH.fields["System.Description"]}<h2>Out of scope</h2><p>No PDF.</p>`);
  });

  it("an existing section: only the text between its heading and the next one is replaced", async () => {
    const { val } = await run("## Technical notes\nUse the index.\n");
    expect(val("System.Description")).toBe(`<div>Intro <b>x</b></div><div>${IMG}</div><table><tr><td>Column</td><td>Type</td></tr><tr><td>order_id</td><td>int</td></tr></table><h2>Technical notes</h2><p>Use the index.</p><h3>Risks</h3><ol><li>one</li></ol>`);
  });

  it("the description itself is the text before the first heading; the sections below it stay, its picture and table stay below the new text", async () => {
    const { val, ops, lines } = await run("## Description\nAs a planner I want an export.\n");
    expect(val("System.Description")).toBe(`<p>As a planner I want an export.</p><div>${IMG}</div><table><tr><td>Column</td><td>Type</td></tr><tr><td>order_id</td><td>int</td></tr></table><h2>Technical notes</h2><p>keep <code>this</code></p><h3>Risks</h3><ol><li>one</li></ol>`);
    expect(ops.some((o) => o.path.endsWith("AcceptanceCriteria"))).toBe(false);
    expect(lines[0]).toContain("(Description); the old Description held picture a.png and a table: kept below the new text; template:");
  });

  it("the criteria field: its picture stays below the new criteria and is named; --json has it under notes", async () => {
    const { val, lines } = await run("## Acceptance criteria\n- The file has a header\n", ["--json"]);
    expect(val("Microsoft.VSTS.Common.AcceptanceCriteria")).toBe(`<ul><li>The file has a header</li></ul><div>${IMG}</div>`);
    expect(JSON.parse(lines[0]).notes).toEqual(["the old Acceptance criteria held picture a.png: kept below the new text"]);
  });

  it("a table whose text the new text has (dpek read it as a table and wrote it back) is not kept a second time", async () => {
    const { val } = await run("## Description\n| Column | Type |\n| --- | --- |\n| order_id | int |\n");
    expect(val("System.Description")).toBe(`${mdTable([["Column", "Type"], ["order_id", "int"]])}<div>${IMG}</div><h2>Technical notes</h2><p>keep <code>this</code></p><h3>Risks</h3><ol><li>one</li></ol>`);
  });

  it("story show shows a table as a table: a row per line and a cell per column, never glued text", async () => {
    const dir = setup();
    const f = fakeFetch([{ match: /wit\/workitems\/55\?/, respond: () => ({ body: RICH }) }]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "show", "--id", "55"], ctx, commands)).toBe(0);
    const text = lines.join("\n");
    expect(text).toContain("| Column | Type |\n| --- | --- |\n| order_id | int |");
    expect(text).not.toContain("order_idint");
  });

  it("a section that is new goes where the template has it, before the sections that come later", async () => {
    const dir = setup();
    write(dir, "refined.md", "## Technical notes\nUse the index.\n");
    const item = { ...WI, fields: { ...WI.fields, "System.Description": `<div>${IMG}</div><h2>Out of scope</h2><p>No PDF.</p>` } };
    const f = fakeFetch([
      { match: /wit\/workitems\/55\?/, respond: () => ({ body: item }) },
      { method: "PATCH", match: /wit\/workitems\/55\?/, respond: () => ({ body: { id: 55 } }) },
    ]);
    const { ctx } = ctxFor(dir, f.fn);
    expect(await main(["story", "refine", "--id", "55", "--body-file", `${dir}/refined.md`], ctx, commands)).toBe(0);
    const ops = f.calls.find((c) => c.method === "PATCH")!.body as { path: string; value: string }[];
    expect(ops.find((o) => o.path === "/fields/System.Description")?.value).toBe(`<div>${IMG}</div><h2>Technical notes</h2><p>Use the index.</p><h2>Out of scope</h2><p>No PDF.</p>`);
  });

  it("--json names the sections and the fields that were written", async () => {
    const { lines } = await run("## Out of scope\nNo PDF.\n\n## Acceptance criteria\n- [ ] The file has a header\n", ["--json"]);
    const j = JSON.parse(lines[0]);
    expect(j.changed).toEqual(["Out of scope", "Acceptance criteria"]);
    expect(j.fields).toEqual(["System.Description", "Microsoft.VSTS.Common.AcceptanceCriteria"]);
  });
});

describe("story refine of a description whose headings are typed as text, not as heading elements", () => {
  const refine = async (description: string, body: string) => {
    const dir = setup();
    write(dir, "refined.md", body);
    const item = { ...WI, fields: { ...WI.fields, "System.Description": description } };
    const f = fakeFetch([
      { match: /wit\/workitems\/55\?/, respond: () => ({ body: item }) },
      { method: "PATCH", match: /wit\/workitems\/55\?/, respond: () => ({ body: { id: 55 } }) },
    ]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "refine", "--id", "55", "--body-file", `${dir}/refined.md`], ctx, commands)).toBe(0);
    const value = (f.calls.find((c) => c.method === "PATCH")!.body as { path: string; value: string }[]).find((o) => o.path === "/fields/System.Description")!.value;
    // read back the way story show reads it
    const read = parseSections(htmlToMd(value));
    return { value, lines, opening: read.preamble, sections: read.sections.map((s) => [s.heading, s.body]) };
  };
  const SHAPES = {
    "a heading and its text in one paragraph": "<p>Intro</p><p>## Technical notes<br>old notes</p><p>## Out of scope<br>none</p>",
    "plain text": "Intro\n\n## Technical notes\n\nold notes\n\n## Out of scope\n\nnone",
    "a heading line that ends in a line break": "<div>Intro</div><div>## Technical notes<br></div><div>old notes</div><h2>Out of scope</h2><p>none</p>",
    "a heading line in bold": "<div>Intro</div><div><b>## Technical notes</b></div><div>old notes</div><h2>Out of scope</h2><p>none</p>",
    // as Azure DevOps stores it: a space before each closing tag, a table right above the heading line
    "a heading line right below a table": "<div>Intro </div><table><tr><td>order_id </td><td>int </td></tr></table><div>## Technical notes<br> </div><div>old notes </div><h2>Out of scope </h2><p>none </p>",
  };

  for (const [shape, description] of Object.entries(SHAPES)) {
    it(`${shape}: a Description refine keeps every section, and a section refine replaces that section once`, async () => {
      const d = await refine(description, "## Description\nNew intro.\n");
      expect(d.opening.split("\n")[0]).toBe("New intro."); // a table of the old opening follows it
      expect(d.sections).toEqual([["Technical notes", "old notes"], ["Out of scope", "none"]]);
      const t = await refine(description, "## Technical notes\nnew notes\n");
      expect(t.opening.split("\n")[0]).toBe("Intro");
      expect(t.sections).toEqual([["Technical notes", "new notes"], ["Out of scope", "none"]]);
    });
  }

  it("a heading line in bold or ending in a line break is found in the HTML: the rest stays byte for byte", async () => {
    const d = await refine(SHAPES["a heading line in bold"], "## Description\nNew intro.\n");
    expect(d.value).toBe("<p>New intro.</p><div><b>## Technical notes</b></div><div>old notes</div><h2>Out of scope</h2><p>none</p>");
    expect(d.lines[0]).not.toContain("written anew");
    const t = await refine(SHAPES["a heading line right below a table"], "## Technical notes\nnew notes\n");
    expect(t.value).toBe("<div>Intro </div><table><tr><td>order_id </td><td>int </td></tr></table><div>## Technical notes<br> </div><p>new notes</p><h2>Out of scope </h2><p>none </p>");
    expect(t.lines[0]).not.toContain("written anew");
  });

  it("headings inside a paragraph: the field is written anew from its text and the answer says so; its picture stays", async () => {
    const IMG2 = '<img src="https://dev.azure.com/ferron-test/_apis/wit/attachments/2?fileName=b.png">';
    const d = await refine(`<p>Intro</p><div>${IMG2}</div><p>## Technical notes<br>old notes</p>`, "## Technical notes\nnew notes\n");
    expect(d.sections).toEqual([["Technical notes", "new notes"]]);
    expect(d.value).toContain(IMG2);
    expect(d.lines[0]).toContain("System.Description was written anew from its text, since its headings are typed as text, not set as headings: the text of every section stays, its formatting does not; picture b.png kept at its end");
  });

  it("written anew: a table stays in its own section, in its place; only the pictures go to the end", async () => {
    const IMG2 = '<img src="https://dev.azure.com/ferron-test/_apis/wit/attachments/2?fileName=b.png">';
    const TABLE = "<table><tr><td>Column</td><td>Type</td></tr><tr><td>order_id</td><td>int</td></tr></table>";
    const d = await refine(`<p>Intro</p>${TABLE}<div>${IMG2}</div><p>## Technical notes<br>old notes</p>`, "## Technical notes\nnew notes\n");
    // the field is written anew from its text: the table comes back as dpek writes one
    expect(d.value).toBe(`<p>Intro</p>${mdTable([["Column", "Type"], ["order_id", "int"]])}<h2>Technical notes</h2><p>new notes</p><div>${IMG2}</div>`);
    expect(d.lines[0]).toContain("its formatting does not; picture b.png kept at its end");
    // the table of the section that is replaced is kept below, and named
    const t = await refine(`<p>Intro</p><p>## Technical notes<br>old notes</p>${TABLE}`, "## Technical notes\nnew notes\n");
    expect(t.value).toBe(`<p>Intro</p><h2>Technical notes</h2><p>new notes</p>${TABLE}`);
    expect(t.lines[0]).toContain("; a table kept at its end");
    // ... also when its words are in another section: only the same table elsewhere in the field counts
    const w = await refine(`<p>Intro: the Column order_id has Type int.</p><p>## Technical notes<br>old notes</p>${TABLE}`, "## Technical notes\nnew notes\n");
    expect(w.value).toBe(`<p>Intro: the Column order_id has Type int.</p><h2>Technical notes</h2><p>new notes</p>${TABLE}`);
    expect(w.lines[0]).toContain("; a table kept at its end");
  });

  it("written anew: a table with a picture in a cell stays once, in its place; only its picture goes to the end", async () => {
    const IMG3 = '<img src="https://dev.azure.com/ferron-test/_apis/wit/attachments/3?fileName=p.png">';
    const d = await refine(`<p>Intro</p><table><tr><td>Screen</td><td>Shot</td></tr><tr><td>login</td><td>${IMG3}</td></tr></table><p>## Technical notes<br>old notes</p>`, "## Technical notes\nnew notes\n");
    expect(d.value).toBe(`<p>Intro</p>${mdTable([["Screen", "Shot"], ["login", ""]])}<h2>Technical notes</h2><p>new notes</p><div>${IMG3}</div>`);
    expect(d.lines[0]).toContain("its formatting does not; picture p.png kept at its end");
    // a section with a heading of its own, written back with that table: the picture goes below it, the table once
    const h = await refine(`<p>Intro</p><h2>Technical notes</h2><table><tr><td>Screen</td><td>Shot</td></tr><tr><td>login</td><td>${IMG3}</td></tr></table>`, "## Technical notes\n| Screen | Shot |\n| --- | --- |\n| login |  |\n");
    expect(h.value).toBe(`<p>Intro</p><h2>Technical notes</h2>${mdTable([["Screen", "Shot"], ["login", ""]])}<div>${IMG3}</div>`);
    expect(h.lines[0]).toContain("the old Technical notes held picture p.png: kept below the new text");
  });

  it("pictures as Azure DevOps stores them (an attribute without quotes) stay below the new description and are named", async () => {
    const d = await refine('<div>Intro </div><div><img src="https://example.test/a.png" alt=a> </div><div><img src=https://example.test/b.png> </div><h2>Technical notes </h2><p>keep </p>', "## Description\nNew intro.\n");
    expect(d.value).toBe('<p>New intro.</p><div><img src="https://example.test/a.png" alt=a></div><div><img src=https://example.test/b.png></div><h2>Technical notes </h2><p>keep </p>');
    expect(d.lines[0]).toContain("the old Description held picture a.png and picture b.png: kept below the new text");
  });

  it("a description written under its own '## Description' heading: story show shows it, and a refine replaces it there", async () => {
    const description = "<h2>Description</h2><p>old intro</p><h2>Technical notes</h2><p>keep</p>";
    const dir = setup();
    const f = fakeFetch([{ match: /wit\/workitems\/55\?/, respond: () => ({ body: { ...WI, fields: { ...WI.fields, "System.Description": description } } }) }]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["story", "show", "--id", "55"], ctx, commands)).toBe(0);
    expect(lines.join("\n")).toContain("## Description\n\nold intro\n\n## Acceptance criteria");
    const d = await refine(description, "## Description\nnew intro\n");
    expect(d.value).toBe("<h2>Description</h2><p>new intro</p><h2>Technical notes</h2><p>keep</p>");
  });

  it("a heading line with more white space after ## is found; a long run of spaces in a paragraph that is no heading is quick", () => {
    for (const gap of [" ", "   ", "\t", "\n", " \t\n "]) {
      const html = `<div>Intro</div><div>##${gap}Technical notes <br> </div><div>old</div><h2>Out of scope</h2><p>none</p>`;
      expect(replaceHtmlSection(html, "Technical notes", "<p>new</p>")).toBe(`<div>Intro</div><div>##${gap}Technical notes <br> </div><p>new</p><h2>Out of scope</h2><p>none</p>`);
    }
    // "##" and no white space is no heading line: the section is added at the end
    expect(replaceHtmlSection("<div>##Technical notes</div>", "Technical notes", "<p>new</p>")).toBe("<div>##Technical notes</div><h2>Technical notes</h2><p>new</p>");
    // no end before the next paragraph, so no heading; `##\s+` would try every split of the spaces here (seconds)
    const long = `<p>## ${" ".repeat(100_000)}<div>old</div>`;
    const t = Date.now();
    expect(replaceHtmlSection(long, "Technical notes", "<p>new</p>")).toBe(`${long}<h2>Technical notes</h2><p>new</p>`);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

describe("dpek story template", () => {
  it("makes the configured language clear without changing template headings or JSON", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\nworkItems:\n  storyTemplate: .agents/skills/_shared/assets/story-template.md\n");
    const template = "## User story\n\n## Acceptance criteria\n";
    write(dir, ".agents/skills/_shared/assets/story-template.md", template);
    const text = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["story", "template"], text.ctx)).toBe(0);
    expect(text.lines.join("\n")).toContain("Write the title and content in nl. Keep these headings unchanged.");
    expect(text.lines.join("\n")).toContain(template.trimEnd());
    const json = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["story", "template", "--json"], json.ctx)).toBe(0);
    const view = JSON.parse(json.lines.join("\n"));
    expect(Object.keys(view).sort()).toEqual(["kind", "template", "text"]);
    expect(view.text.trimEnd()).toBe(template.trimEnd());
  });

  it("prints the team story template of the repo (headings and hints) so a body can use them", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "workItems:\n  storyTemplate: .agents/skills/_shared/assets/story-template.md\n");
    write(dir, ".agents/skills/_shared/assets/story-template.md", "## Context\n\n## User story\nAs a <role> I want <goal> so that <reason>.\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["story", "template"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("## User story");
    expect(lines.join("\n")).toContain("As a <role>");
  });
});
