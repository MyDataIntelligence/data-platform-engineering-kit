import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { mdToHtml } from "../src/lib/story.js";
import { parseCriteriaResults } from "../src/lib/e2e/workitem.js";
import { optionTable } from "../src/lib/commandTable.js";
import { sh, tmp } from "./helpers.js";
import { setup } from "./storiesWorld.js";

function world() {
  const t = setup();
  const set = join(t.empty, "101-export");
  const repo = join(set, "repo-a");
  mkdirSync(repo, { recursive: true });
  sh(repo, ["init", "-q"]);
  sh(repo, ["commit", "--allow-empty", "-m", "baseline"]);
  writeFileSync(join(set, ".dpek-set.json"), JSON.stringify({ story: 101, branch: "feature/101-export", repos: [{ name: "repo-a", source: "x", path: repo }] }));
  t.ctx.cwd = set;
  t.items[101].fields["System.TeamProject"] = "test-project-agile";
  t.items[101].fields["Microsoft.VSTS.Common.AcceptanceCriteria"] = mdToHtml("1. Export has a header\n\n2. Export includes orders\n\n3. Export uses UTF-8");
  // The shared world models the project-only GET. Here we also model the full item read on the organisation endpoint.
  t.routes.unshift({
    match: /^https:\/\/dev\.azure\.com\/ferron-test\/_apis\/wit\/workitems\/101\?/,
    respond: () => ({ body: { id: 101, ...t.items[101] } }),
  });
  const resultFile = join(tmp(), "results.yaml");
  const stateFile = join(set, ".dpek-criteria-101.json");
  const run = async (rows: unknown, flags: string[] = ["--json"]) => {
    writeFileSync(resultFile, typeof rows === "string" ? rows : JSON.stringify(rows));
    return main(["criteria", "record", "--id", "101", "--results-file", resultFile, ...flags], t.ctx);
  };
  const state = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const itemReads = () => t.calls.filter((c) => c.method === "GET" && /\/_apis\/wit\/workitems\/101\?/.test(c.url));
  return { ...t, repo, resultFile, stateFile, run, state, itemReads };
}

describe("criteria plan", () => {
  it("only CD means one deployment check; CI, unknown methods and the integration suite remain visible", async () => {
    const t = world();
    t.items[101].fields["Microsoft.VSTS.Common.AcceptanceCriteria"] = mdToHtml([
      "1. Orders are published\n   How tested: CD: deploy to the feature workspace\n   Proof: order count in the target",
      "2. An invalid order fails\n   How tested: CI: open a temporary PR\n   Proof: failed validation",
      "3. The next job sees the orders\n   How tested: Integration test: run the chain",
      "4. Correct total in Fabric",
    ].join("\n\n"));
    expect(await main(["criteria", "plan", "--id", "101", "--only", "cd", "--json"], t.ctx), t.errs.join()).toBe(0);
    const plan = JSON.parse(t.lines[0]);
    expect(plan).toMatchObject({
      id: 101, total: 4, proven: 0, selected: [1], scope: "cd",
      revisions: [{ repo: "repo-a", commit: sh(t.repo, ["rev-parse", "HEAD"]).trim(), branch: sh(t.repo, ["branch", "--show-current"]).trim() }],
      criteria: [
        { route: "cd", action: "check", proof: "order count in the target" },
        { route: "ci", action: "outside" },
        { route: "integration", action: "outside" },
        { route: null, action: "clarify" },
      ],
    });
    expect(t.itemReads()).toHaveLength(1);
    expect(t.calls.every(c => c.method === "GET")).toBe(true);
    expect(existsSync(t.stateFile)).toBe(false);
  });

  it("does not retest current evidence or treat stale evidence as passed", async () => {
    const t = world();
    t.items[101].fields["Microsoft.VSTS.Common.AcceptanceCriteria"] = mdToHtml("1. Header present\n   How tested: Unit-test: test_header\n   Proof: CSV header");
    expect(await t.run([{ criterion: 1, result: "pass", evidence: "test_header" }])).toBe(0);
    t.lines.length = 0;
    const args = ["criteria", "plan", "--id", "101"];
    expect(await main([...args, "--json"], t.ctx)).toBe(0);
    expect(JSON.parse(t.lines[0])).toMatchObject({ selected: [], criteria: [{ route: "local", action: "proven" }] });
    writeFileSync(join(t.repo, "local.txt"), "pending edits");
    t.lines.length = 0;
    expect(await main([...args, "--json"], t.ctx)).toBe(0);
    expect(JSON.parse(t.lines[0])).toMatchObject({ revisions: null, selected: [1], criteria: [{ action: "check", recheck: "dirty", result: "notrun" }] });
    t.lines.length = 0;
    expect(await main(args, t.ctx)).toBe(0);
    expect(t.lines.join()).toContain("CSV header");
    expect(t.lines.join()).toContain("test_header");
    expect(t.lines.join()).toContain("dirty");
  });

  it("rejects unknown scopes and never records from the plan", async () => {
    const t = world();
    for (const extra of [["--only", "all"], ["--result", "pass"], ["--criterion", "2"], ["--only", ""]]) {
      expect(await main(["criteria", "plan", "--id", "101", ...extra], t.ctx)).not.toBe(0);
    }
    expect(existsSync(t.stateFile)).toBe(false);
  });
});

describe("criteria record --results-file", () => {
  it("uses one work item GET, the item's own project, and one state revision; keeps earlier and replaces selected results", async () => {
    const t = world();
    expect(await main(["criteria", "record", "--id", "101", "--criterion", "1", "--result", "pass", "--evidence", "test_header"], t.ctx)).toBe(0);
    expect(t.state().rev).toBe(1);
    const previous = t.state();
    t.calls.length = 0;
    t.lines.length = 0;
    expect(await t.run([
      { criterion: 2, result: "pass", evidence: " test_orders " },
      { criterion: 3, result: "fail", reason: "Wrong encoding" },
    ])).toBe(0);
    expect(t.itemReads()).toHaveLength(1);
    expect(t.itemReads()[0].url).not.toContain("fields=");
    expect(t.calls.filter((c) => /\/wit\/workitemtypes/.test(c.url)).every((c) => c.url.includes("/test-project-agile/"))).toBe(true);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
    expect(t.state().rev).toBe(2);
    for (const [k, v] of Object.entries(previous.records)) expect(t.state().records[k]).toEqual(v);
    const status = JSON.parse(t.lines[0]);
    expect(status).toMatchObject({ id: 101, total: 3, proven: 2, stateFile: t.stateFile });
    expect(status.criteria.map((c: any) => [c.result, c.evidence, c.reason])).toEqual([
      ["pass", "test_header", undefined], ["pass", "test_orders", undefined], ["fail", undefined, "Wrong encoding"],
    ]);
    const snapshots = Object.values(t.state().records).map((r: any) => r.snapshot);
    expect(snapshots.every((snapshot) => JSON.stringify(snapshot) === JSON.stringify(snapshots[0]))).toBe(true);
    t.lines.length = 0;
    expect(await t.run("- criterion: 2\n  result: notrun\n", [])).toBe(0);
    expect(t.lines).toEqual(["story 101: recorded 1 result; 1/3 proven"]);
    expect(t.state().rev).toBe(3);
    const rows = Object.values(t.state().records) as any[];
    expect(rows.find((r) => r.n === 2)).toMatchObject({ result: "notrun" });
    expect(rows.find((r) => r.n === 2)).not.toHaveProperty("evidence");
  });

  it("uses the current item's project on a cold lookup and keeps pass freshness", async () => {
    const t = world();
    expect(await t.run([{ criterion: 1, result: "pass", evidence: "test_header" }])).toBe(0);
    expect(t.itemReads()).toHaveLength(1);
    const templateReads = t.calls.filter((c) => /\/wit\/workitemtypes/.test(c.url));
    expect(templateReads.length).toBeGreaterThan(0);
    expect(templateReads.every((c) => c.url.includes("/test-project-agile/"))).toBe(true);
    sh(t.repo, ["commit", "--allow-empty", "-m", "next code"]);
    t.lines.length = 0;
    expect(await main(["criteria", "status", "--id", "101", "--json"], t.ctx)).toBe(0);
    expect(JSON.parse(t.lines[0]).criteria[0]).toMatchObject({ result: "notrun", recheck: "commit" });
  });

  it("refuses a bug and an unavailable work item without leaving any evidence", async () => {
    const t = world();
    t.items[101].fields["System.WorkItemType"] = "Bug";
    expect(await t.run([{ criterion: 1, result: "pass", evidence: "test_header" }])).not.toBe(0);
    expect(t.errs.join("\n")).toContain("bugs have no acceptance criteria");
    expect(existsSync(t.stateFile)).toBe(false);
    t.routes.unshift({
      match: /^https:\/\/dev\.azure\.com\/ferron-test\/_apis\/wit\/workitems\/101\?/,
      respond: () => ({ status: 403, body: { message: "no permission" } }),
    });
    t.calls.length = 0;
    expect(await t.run([{ criterion: 1, result: "pass", evidence: "test_header" }])).not.toBe(0);
    expect(t.itemReads()).toHaveLength(1);
    expect(existsSync(t.stateFile)).toBe(false);
  });

  it.each([
    [[], "non-empty list"],
    ["[{criterion: 1", "invalid results file"],
    ["- criterion: 2\n  criterion: 1\n  result: pass\n", "Map keys must be unique"],
    [[null], "expected an object"],
    [[{ criterion: 0, result: "notrun" }], "positive integer"],
    [[{ criterion: 1.5, result: "notrun" }], "positive integer"],
    [[{ criterion: 2, result: "pass", evidence: true }], "must be text"],
    [[{ criterion: 2, result: "pass", evidence: "   " }], "needs --evidence"],
    [[{ criterion: 2, result: "fail" }], "needs --reason"],
    [[{ criterion: 2, result: "skipped" }], "pass, fail or notrun"],
    [[{ criterion: 2, result: "notrun", test: "ignored" }], "unknown key"],
    [[{ criterion: 1, result: "notrun" }, { criterion: 1, result: "notrun" }], "duplicate criterion"],
  ] as const)("refuses malformed rows before fetching or writing (%j)", async (rows, message) => {
    const t = world();
    expect(await t.run(rows)).not.toBe(0);
    expect(t.errs.join("\n")).toContain(message);
    expect(existsSync(t.stateFile)).toBe(false);
    expect(t.itemReads()).toHaveLength(0);
  });

  it("rejects the whole batch when a later row is out of bounds, preserving state byte for byte", async () => {
    const t = world();
    expect(await t.run([{ criterion: 1, result: "pass", evidence: "test_header" }])).toBe(0);
    const before = readFileSync(t.stateFile, "utf8");
    t.calls.length = 0;
    expect(await t.run([{ criterion: 2, result: "pass", evidence: "test_orders" }, { criterion: 4, result: "fail", reason: "Not UTF-8" }])).not.toBe(0);
    expect(t.errs.join("\n")).toContain("there is no criterion 4");
    expect(readFileSync(t.stateFile, "utf8")).toBe(before);
    expect(t.itemReads()).toHaveLength(1);
  });

  it("refuses a mixed fail/pass batch on dirty code, without even the fail being stored", async () => {
    const t = world();
    writeFileSync(join(t.repo, "changed.txt"), "not committed");
    expect(await t.run([{ criterion: 1, result: "fail", reason: "Missing header" }, { criterion: 2, result: "pass", evidence: "test_orders" }])).not.toBe(0);
    expect(t.errs.join("\n")).toContain("commit first");
    expect(existsSync(t.stateFile)).toBe(false);
    expect(await t.run([{ criterion: 1, result: "fail", reason: "Missing header" }, { criterion: 2, result: "notrun" }])).toBe(0);
    expect(t.state().rev).toBe(1);
  });

  it("rejects ambiguous repeated criterion texts, even if only one is named", async () => {
    const t = world();
    t.items[101].fields["Microsoft.VSTS.Common.AcceptanceCriteria"] = mdToHtml("1. Export has a header\n\n2. Export has a header");
    expect(await t.run([{ criterion: 1, result: "pass", evidence: "test_header" }])).not.toBe(0);
    expect(t.errs.join("\n")).toContain("duplicate text");
    expect(existsSync(t.stateFile)).toBe(false);
  });

  it("rejects mixing modes and rejects batch for free tasks", async () => {
    const t = world();
    expect(await t.run([{ criterion: 1, result: "notrun" }], ["--criterion", "2"])).not.toBe(0);
    expect(t.errs.join("\n")).toContain("use --results-file or --criterion");
    expect(await main(["criteria", "record", "--id", "task-export", "--results-file", t.resultFile], t.ctx)).not.toBe(0);
    expect(t.errs.join("\n")).toContain("for a free task use --criterion");
    expect(t.itemReads()).toHaveLength(0);
    expect(existsSync(t.stateFile)).toBe(false);
  });

  it("describes the batch file in the record help and command table", async () => {
    const t = world();
    expect(await main(["criteria", "record", "--help"], t.ctx)).toBe(0);
    expect(t.lines.join("\n")).toContain("--results-file");
    expect(t.lines.join("\n")).toContain("YAML list or JSON array");
    expect((await optionTable()).options.criteria.record.has("--results-file")).toBe(true);
    expect(parseCriteriaResults("- criterion: 3\n  result: fail\n  reason: |\n    Expected a header\n")).toMatchObject([{ criterion: 3, result: "fail", reason: "Expected a header\n" }]);
  });
});
