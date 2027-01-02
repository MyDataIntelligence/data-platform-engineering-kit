import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { keywordsOf, scoreFile } from "../src/lib/storyContext.js";
import { ctxFor, fakeFetch, makeRepo, sh, write, type Route } from "./helpers.js";

describe("keywordsOf", () => {
  it("weighs the title, splits identifiers and drops stop words", () => {
    const k = keywordsOf("CSV export for invoices", "The user wants exportInvoices to produce a csv_file with the invoice total.");
    expect(k).toContain("export");
    expect(k).toContain("invoices");
    expect(k).toContain("invoice");
    expect(k).not.toContain("user");
    expect(k).not.toContain("with");
    expect(k[0]).toBe("export");
  });
});

describe("scoreFile", () => {
  it("ranks path matches over content matches, and history over both", () => {
    const kw = ["export", "invoice"];
    const path = scoreFile({ path: "src/export/invoice_csv.py", text: "", touchedBy: [] }, kw);
    const content = scoreFile({ path: "src/util.py", text: "def export_invoice(): pass", touchedBy: [] }, kw);
    const hist = scoreFile({ path: "src/other.py", text: "", touchedBy: ["PR !12"] }, kw);
    expect(path.score).toBe(10);
    expect(content.score).toBe(4);
    expect(hist.score).toBe(8);
    expect(path.reason).toBe("path matches export, invoice");
    expect(hist.reason).toBe("touched by PR !12");
  });
});

const wiBody = {
  id: 7,
  fields: {
    "System.WorkItemType": "User Story",
    "System.State": "Active",
    "System.Title": "CSV export for invoices",
    "System.Description": "<p>As an accountant I want an invoice export.</p><h2>Acceptance criteria</h2><ul><li>[ ] CSV has a total column</li></ul>",
    "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>[ ] CSV has a total column</li></ul>",
  },
  relations: [
    { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/proj%2Frepo%2F12" },
    { rel: "ArtifactLink", url: "vstfs:///Git/Ref/proj%2Frepo%2FGBfeature%2F7-csv" },
  ],
};

describe("dpek story context", () => {
  it("reads criteria for local work without starting a branch or writing to the story", async () => {
    const { dir, bare } = makeRepo();
    sh(dir, ["checkout", "-b", "feature/local"]);
    write(dir, "pending.txt", "staged\n");
    sh(dir, ["add", "pending.txt"]);
    write(dir, "pending.txt", "another edit\n");
    const state = () => ({
      branch: sh(dir, ["branch", "--show-current"]),
      local: sh(dir, ["for-each-ref"]),
      remote: sh(bare, ["for-each-ref"]),
      staged: sh(dir, ["diff", "--cached"]),
      work: sh(dir, ["diff"]),
    });
    const before = state();
    const api = fakeFetch([{
      match: /_apis\/wit\/workitems\/7\?/,
      respond: () => ({ body: { ...wiBody, fields: { ...wiBody.fields, "System.State": "New" }, relations: [] } }),
    }]);
    const { ctx, lines, errs } = ctxFor(dir, api.fn);
    ctx.env.DPEK_AGENT = "opencode";
    expect(await main(["story", "context", "--id", "7"], ctx)).toBe(0);
    expect(errs).toEqual([]);
    expect(lines.join("\n")).toContain("CSV has a total column");
    expect(api.calls.map(call => call.method)).toEqual(["GET"]);
    expect(state()).toEqual(before);
  });

  it("prints the story, linked items and at most 15 relevant files without bodies", async () => {
    const { dir } = makeRepo();
    write(dir, "src/export/invoice_csv.py", "def build_csv(total): return total\n");
    write(dir, "src/billing/totals.py", "def invoice_total(): pass\n");
    write(dir, "src/unrelated/weather.py", "sunny = True\n");
    write(dir, "src/legacy/old.py", "x = 1\n");
    write(dir, "node_modules/pkg/export.js", "export const invoice = 1;\n");
    for (let i = 0; i < 20; i++) write(dir, `src/export/extra_${i}.py`, "x = 1\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "feat: files"]);
    const routes: Route[] = [
      { match: /pullrequests\/12\/iterations\/1\/changes/, respond: () => ({ body: { changeEntries: [{ item: { path: "/src/legacy/old.py" } }, { item: { path: "/src", isFolder: true } }] } }) },
      { match: /pullrequests\/12\/iterations\?/, respond: () => ({ body: { value: [{ id: 1 }] } }) },
      { match: /pullrequests\/12\?/, respond: () => ({ body: { pullRequestId: 12, title: "First CSV try", status: "completed", sourceRefName: "refs/heads/feature/7-csv", targetRefName: "refs/heads/main" } }) },
      { match: /_apis\/wit\/workitems\/7\?/, respond: () => ({ body: wiBody }) },
    ];
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes).fn);
    expect(await main(["story", "context", "--id", "7"], ctx)).toBe(0);
    expect(errs).toEqual([]);
    const out = lines.join("\n");
    expect(out).toContain("Story 7 [User Story, Active] CSV export for invoices");
    expect(out).toContain("CSV has a total column");
    expect(out).toContain("Story text: As an accountant I want an invoice export.");
    expect(out).toContain("PR language: en");
    expect(out).toContain("- !12 [completed] First CSV try");
    expect(out).toContain("- feature/7-csv");
    const files = out.split("Most relevant files")[1].split("\n").filter((l) => /^\s*\d+\. /.test(l));
    expect(files.length).toBeLessThanOrEqual(15);
    expect(files[0]).toContain("src/export/invoice_csv.py");
    expect(files[0]).toContain("path matches");
    expect(out).toContain("src/legacy/old.py  (touched by PR !12)");
    expect(out).toContain("src/billing/totals.py");
    expect(out).not.toContain("weather");
    expect(out).not.toContain("node_modules");
    expect(out).not.toContain("def build_csv");
    expect(out).not.toContain("--prevent");

    lines.length = 0;
    expect(await main(["story", "context", "--id", "7", "--top", "2", "--json"], ctx)).toBe(0);
    const j = JSON.parse(lines[0]);
    expect(j.files).toHaveLength(2);
    expect(j.prs).toEqual([{ id: 12, title: "First CSV try", status: "completed" }]);
    expect(j.keywords).toContain("export");
  });

  it("suggests one combined lookup for local work and keeps the private answers out of the story", async () => {
    const { dir } = makeRepo();
    const f = fakeFetch([{ match: /_apis\/wit\/workitems\/7\?/, respond: () => ({ body: { ...wiBody, relations: [] } }) }]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    for (const name of ["first", "second"])
      write(ctx.env.DPEK_CONFIG_HOME!, `insights/private-notes/${name}.md`, `Invoices ${name}\nFix: internal receipt ${name}\nVerified: sample passed`);
    const args = ["story", "context", "--id", "7"];
    expect(await main(args, ctx)).toBe(0);
    expect(lines.join("\n")).toContain('2 local matches together with dpek guidelines show --paths <files> --prevent "invoices"');
    expect(lines.join("\n")).not.toMatch(/internal receipt|insights prevent|Implement locally/);
    lines.length = 0;
    expect(await main([...args, "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines[0]).prevention).toEqual({ count: 2, matched: ["invoices"] });
    expect(lines[0]).not.toContain("internal receipt");
    expect(f.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("the keywords are the story's own words: no template heading, empty-section text or template hint", async () => {
    const { dir } = makeRepo();
    const body = { ...wiBody, relations: [], fields: { ...wiBody.fields, "System.Title": "Export the orders report", "System.Description": "<p>One line about the planner.</p>", "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>[ ] The file has a header</li></ul>" } };
    const { ctx, lines } = ctxFor(dir, fakeFetch([{ match: /_apis\/wit\/workitems\/7\?/, respond: () => ({ body }) }]).fn);
    expect(await main(["story", "context", "--id", "7", "--json"], ctx)).toBe(0);
    const k = JSON.parse(lines[0]).keywords as string[];
    expect(k).toEqual(expect.arrayContaining(["export", "orders", "report", "planner", "header"]));
    for (const heading of ["description", "acceptance", "criteria", "technical", "notes", "scope"]) expect(k).not.toContain(heading);
  });

  const benchmarkTemplate = "## Context\n<!-- Waarom is dit nodig? Voor wie? -->\n\n## Gebruikersverhaal\nAls <rol> wil ik <doel>, zodat <reden>.\n\n## Acceptatiecriteria\n- <!-- Een controleerbaar criterium per bullet. -->\n\n## Buiten scope\n<!-- Wat doen we bewust niet? -->\n";
  const criteriaField = "Microsoft.VSTS.Common.AcceptanceCriteria";
  const benchmarkCriteria = "<ul><li>[ ] CSV has an amount column.</li><li>[ ] Invoice IDs with commas are quoted.</li></ul>";
  const expectedCriteria = "- [ ] CSV has an amount column.\n- [ ] Invoice IDs with commas are quoted.";
  it.each([
    { name: "Dutch benchmark template", template: benchmarkTemplate, team: "", fields: { [criteriaField]: benchmarkCriteria }, expected: expectedCriteria },
    { name: "English local template", template: "## Description\n## Acceptance criteria\n", team: "", fields: { [criteriaField]: benchmarkCriteria }, expected: expectedCriteria },
    { name: "template without a criteria heading", template: "## Context\n<why>\n", team: "", fields: { [criteriaField]: benchmarkCriteria }, expected: expectedCriteria },
    { name: "custom heading mapped to the ADO field", template: "## Context\n## Klaar als\n", team: "workItems:\n  sectionFields:\n    Klaar als: Microsoft.VSTS.Common.AcceptanceCriteria\n", fields: { [criteriaField]: benchmarkCriteria }, expected: expectedCriteria },
    { name: "Dutch heading and team mapping in English", template: benchmarkTemplate, team: "workItems:\n  sectionFields:\n    Acceptance criteria: Custom.Criteria\n", fields: { [criteriaField]: "<p>Stale criteria</p>", "Custom.Criteria": benchmarkCriteria }, expected: expectedCriteria },
    { name: "explicit team mapping to description", template: benchmarkTemplate, team: "workItems:\n  sectionFields:\n    Acceptatiecriteria: System.Description\n", fields: { [criteriaField]: "<p>Stale criteria</p>", "System.Description": "<h2>Acceptatiecriteria</h2>" + benchmarkCriteria }, expected: expectedCriteria },
    { name: "legacy Dutch criteria in description", template: benchmarkTemplate, team: "", fields: { [criteriaField]: "", "System.Description": "<h2>Acceptatiecriteria</h2>" + benchmarkCriteria }, expected: expectedCriteria },
    { name: "empty Dutch criteria", template: benchmarkTemplate, team: "language: nl\nworkItems:\n  emptySection: Niet van toepassing\n", fields: { [criteriaField]: "<p>Niet van toepassing</p>" }, expected: "" },
    { name: "empty custom field takes precedence over stale standard field", template: benchmarkTemplate, team: "workItems:\n  sectionFields:\n    Acceptatiecriteria: Custom.Criteria\n", fields: { [criteriaField]: "<p>Stale criteria</p>", "Custom.Criteria": "" }, expected: "" },
  ])("returns real criteria for $name and uses them to rank files", async ({ template, team, fields, expected }) => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/assets/story-template.md", template);
    if (team) write(dir, ".agents/skills/_shared/references/team.yaml", team);
    write(dir, "src/export/invoice_csv.py", "def export(): pass\n");
    write(dir, "src/billing/amounts.py", "def total_amount(): pass\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "feat: export files"]);
    const body = {
      ...wiBody, relations: [],
      fields: { ...wiBody.fields, "System.Description": "<p>As an accountant I want an invoice export.</p>", ...fields },
    };
    const f = fakeFetch([{ match: /_apis\/wit\/workitems\/7\?/, respond: () => ({ body }) }]);
    const { ctx, lines, errs } = ctxFor(dir, f.fn);
    expect(await main(["story", "context", "--id", "7", "--json"], ctx)).toBe(0);
    expect(errs).toEqual([]);
    const j = JSON.parse(lines[0]);
    expect(j.acceptanceCriteria).toBe(expected);
    if (expected) {
      expect(j.keywords).toEqual(expect.arrayContaining(["amount", "commas", "quoted"]));
      expect(j.files.map((file: { path: string }) => file.path)).toContain("src/billing/amounts.py");
    } else {
      expect(j.keywords).not.toContain("stale");
      expect(j.keywords).not.toContain("toepassing");
    }
    lines.length = 0;
    expect(await main(["story", "context", "--id", "7"], ctx)).toBe(0);
    expect(lines[0]).toContain("Acceptance criteria:\n" + (expected || "(none written)"));
    expect(f.calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("--project: a story of another project than the repository is read there", async () => {
    const { dir } = makeRepo();
    const f = fakeFetch([
      { match: /\/stories-project\/_apis\/wit\/workitems\/7\?/, respond: () => ({ body: { ...wiBody, relations: [] } }) },
    ]);
    const { ctx, lines, errs } = ctxFor(dir, f.fn);
    const code = await main(["story", "context", "--id", "7", "--project", "stories-project"], ctx);
    expect(errs).toEqual([]);
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain("Story 7 [User Story, Active] CSV export for invoices");
    expect(f.calls.filter((c) => c.url.includes("wit/workitems/7")).every((c) => c.url.includes("/stories-project/_apis/"))).toBe(true);
  });

  it("adds the files of a story branch that exists locally", async () => {
    const { dir } = makeRepo();
    sh(dir, ["checkout", "-b", "feature/7-csv"]);
    write(dir, "src/pipeline/render.py", "x = 1\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "feat: render"]);
    sh(dir, ["push", "origin", "feature/7-csv"]);
    const routes: Route[] = [{ match: /_apis\/wit\/workitems\/7\?/, respond: () => ({ body: { ...wiBody, relations: [] } }) }];
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes).fn);
    await main(["story", "context", "--id", "7"], ctx);
    expect(lines.join("\n")).toContain("src/pipeline/render.py  (touched by branch feature/7-csv)");
  });
});

describe("pipeline work in story context", () => {
  const cases: [string, boolean][] = [
    ["Azure Pipelines · groepeer deployments", true],
    ["CI/CD voor een featurebranch", true],
    ["Wijzig de pipeline refs in delivery.yml", true],
    ["Pas de YAML-pipeline aan", true],
    ["Pipeline aanpassingen voor staging", true],
    ["Pas een Fabric data pipeline aan", false],
    ["Facturen exporteren als YAML", false],
  ];
  it.each(cases)("recognises the scope of %s without another API request", async (title, advise) => {
    const { dir } = makeRepo();
    write(dir, "delivery.yml", [
      "trigger: none", "stages:", "- stage: Ship", "  jobs:",
      "  - deployment: Prepare", "    environment: sample",
      "  - deployment: Send", "    environment: sample", "    variables: {CONFIG: private-value}",
    ].join("\n"));
    write(dir, "cicd/other.yml", "trigger: none\nsteps: []\n");
    sh(dir, ["add", "delivery.yml", "cicd/other.yml"]);
    const routes: Route[] = [{ match: /_apis\/wit\/workitems\/7\?/, respond: () => ({ body: {
      ...wiBody, fields: { ...wiBody.fields, "System.Title": title + " (delivery.yml)" }, relations: [],
    } }) }];
    const api = fakeFetch(routes);
    const { ctx, lines } = ctxFor(dir, api.fn);
    expect(await main(["story", "context", "--id", "7", "--json"], ctx)).toBe(0);
    const r = JSON.parse(lines[0]);
    expect(lines[0]).not.toContain("private-value");
    expect(api.calls.map(call => call.method)).toEqual(["GET"]);
    if (advise) {
      expect(r.pipelineReview).toContain("dpek pipeline refs");
      expect(r.pipelineReview).toContain("dpek pipeline advise");
      expect(r.pipelineAdvice).toEqual([expect.objectContaining({ file: "delivery.yml", rule: "group-deployments", line: 5 })]);
      const other = ctxFor(dir, fakeFetch(routes).fn);
      expect(await main(["story", "context", "--id", "7"], other.ctx)).toBe(0);
      expect(other.lines.join("\n")).toContain("delivery.yml:5");
    } else {
      expect(r).not.toHaveProperty("pipelineReview");
      expect(r).not.toHaveProperty("pipelineAdvice");
    }
  });
});
