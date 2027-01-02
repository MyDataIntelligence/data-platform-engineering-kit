import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { writeLookIn } from "../src/lib/machineScan.js";
import { ctxFor, fakeFetch, makeRepo, tmp } from "./helpers.js";

const LINK = "https://dev.azure.com/other-org/other-project/_build/results?buildId=42";
const LOCAL = "/ferron-org/test-project/_apis/build/builds/42";
const REMOTE = "/other-org/other-project/_apis/build/builds/42";
const VIEWS = ["follow", "status", "runs"] as const;

function setup(dir = makeRepo().dir) {
  const f = fakeFetch([
    { match: /build\/builds\/42\?/, respond: c => ({
      body: { id: 42, status: "completed", result: "succeeded", definition: {
        id: 3, name: new URL(c.url).pathname === REMOTE ? "Remote CI" : "Local CI",
      } },
    }) },
  ]);
  const t = ctxFor(dir, f.fn);
  writeLookIn(t.ctx.env, [dir]);
  return { ...t, calls: f.calls, paths: () => f.calls.map(c => new URL(c.url).pathname) };
}

describe("the pipeline run address in follow, status and runs", () => {
  it.each(VIEWS)("keeps the URL project for %s inside a different checkout", async sub => {
    const t = setup();
    expect(await main(["pipeline", sub, "--run", LINK + "&view=logs#step", "--json"], t.ctx, commands), t.errs.join("\n")).toBe(0);
    expect(t.paths()).toEqual([REMOTE]);
    expect(t.lines.join("\n")).toContain("Remote CI");
  });

  it.each(VIEWS)("keeps the checkout for a numeric %s", async sub => {
    const t = setup();
    expect(await main(["pipeline", sub, "--run", "42", "--json"], t.ctx, commands), t.errs.join("\n")).toBe(0);
    expect(t.paths()).toEqual([LOCAL]);
    expect(t.lines.join("\n")).toContain("Local CI");
  });

  it("uses a legacy Azure DevOps URL even outside Git", async () => {
    const t = setup(tmp());
    const ref = "https://other-org.visualstudio.com/other-project/_build/results?buildId=42";
    expect(await main(["pipeline", "status", "--run", ref, "--json"], t.ctx, commands), t.errs.join("\n")).toBe(0);
    expect(t.paths()).toEqual([REMOTE]);
    expect(JSON.parse(t.lines[0])).toMatchObject([{ id: 42, name: "Remote CI" }]);
  });

  it.each([
    "https://example.invalid/_build/results?buildId=42",
    "https://dev.azure.com/other-org/other-project/wiki?buildId=42",
    "https://dev.azure.com/other-org/other-project/_build/results?buildId=42tail",
    LINK + "&buildId=43",
    LINK + "&BUILDID=43",
    LINK.replace("other-project", "other%2Fproject"),
    LINK.replace("dev.azure.com", "synthetic@dev.azure.com"),
    "9007199254740993",
  ])("rejects an invalid or ambiguous run reference %s before an HTTP request", async ref => {
    const t = setup();
    expect(await main(["pipeline", "status", "--run", ref, "--json"], t.ctx, commands)).toBe(1);
    expect(t.calls).toEqual([]);
  });

  it.each([
    ["--project", "test-project"], ["--org", "ferron-org"], ["--repo-dir", "."],
    ["--pr", "41"], ["--branch", "feature/7-csv"], ["--definition", "other"],
  ])("rejects a conflicting %s before reading the run", async (flag, value) => {
    const t = setup();
    expect(await main(["pipeline", "runs", "--run", LINK, flag, value, "--json"], t.ctx, commands)).toBe(1);
    expect(t.calls).toEqual([]);
  });
});

describe("the pipeline run address for writes", () => {
  function writes(definition: { id?: number } = { id: 3 }) {
    const { dir } = makeRepo();
    const f = fakeFetch([
      { match: /build\/builds\/42\?/, respond: () => ({ body: {
        id: 42, status: "inProgress", definition: { id: 3, name: "Synthetic CI" },
        sourceBranch: "refs/heads/feature/7-csv",
      } }) },
      { match: /build\/definitions\/3\?/, respond: () => ({ body: definition }) },
      { match: /build\/builds\/42\/timeline\?/, respond: () => ({ body: { records: [
        { id: "stage", type: "Stage", name: "Test", identifier: "Test", result: "failed" },
      ] } }) },
      { method: "PATCH", match: /build\/builds\/42(?:\/stages\/Test)?\?/, respond: () => ({ body: {} }) },
      { method: "POST", match: /pipelines\/3\/runs\?/, respond: () => ({ body: { id: 43 } }) },
    ]);
    const t = ctxFor(dir, f.fn);
    return {
      ...t, calls: f.calls, mutations: () => f.calls.filter(c => c.method !== "GET").map(c => [
        c.method, new URL(c.url).pathname, c.body,
      ]),
    };
  }

  it.each([
    ["cancel", "PATCH", "/build/builds/42", { status: "cancelling" }],
    ["retry", "PATCH", "/build/builds/42/stages/Test", { state: "retry", forceRetryAllJobs: false }],
    ["run-again", "POST", "/pipelines/3/runs", { resources: { repositories: { self: { refName: "refs/heads/feature/7-csv" } } } }],
  ] as const)("uses the linked project for %s", async (sub, verb, path, body) => {
    const t = writes();
    expect(await main(["pipeline", sub, "--run", LINK, "--json"], t.ctx, commands), t.errs.join("\n")).toBe(0);
    expect(t.mutations()).toEqual([[verb, "/other-org/other-project/_apis" + path, body]]);
    expect(t.calls.every(c => new URL(c.url).pathname.startsWith("/other-org/other-project/_apis/"))).toBe(true);
  });

  it.each([{}, { id: 4 }])("refuses an unconfirmed definition in the linked project (%j)", async definition => {
    const t = writes(definition);
    expect(await main(["pipeline", "run-again", "--run", LINK, "--json"], t.ctx, commands)).toBe(1);
    expect(t.errs.join("\n")).toContain("invalid pipeline definition");
    expect(t.calls.every(c => new URL(c.url).pathname.startsWith("/other-org/other-project/_apis/"))).toBe(true);
    expect(t.mutations()).toEqual([]);
  });

  it("still cancels a numeric run in the current project", async () => {
    const t = writes();
    expect(await main(["pipeline", "cancel", "--run", "42", "--json"], t.ctx, commands)).toBe(0);
    expect(t.mutations()).toEqual([["PATCH", LOCAL, { status: "cancelling" }]]);
  });

  it.each([
    ["cancel", LINK, "--org", "ferron-org"],
    ["cancel", LINK + "&buildId=43"],
    ["cancel", LINK, "--run=43"],
    ["retry", LINK, "--org", "local-org", "--org=other-org"],
    ["run-again", LINK, "--project=local-project", "--project", "other-project"],
    ["cancel", "https://example.invalid/_build/results?buildId=42"],
    ["retry", LINK, "--project", "test-project"],
    ["retry", LINK, "--repo-dir", "."],
    ["retry", LINK.replace("buildId=42", "buildId=42x")],
    ["run-again", LINK, "--repo-dir", "."],
    ["run-again", LINK, "--org", "ferron-org"],
    ["run-again", LINK.replace("/_build/results", "/wiki")],
    ["rerun", LINK],
    ["rerun", LINK.replace("other-org/other-project", "ferron-org/test-project").replace("/_build/results", "/_building")],
  ])("rejects an unsafe %s address before any request", async (sub, ref, ...place) => {
    const t = writes();
    expect(await main(["pipeline", sub, "--run", ref, ...place, "--json"], t.ctx, commands)).toBe(1);
    expect(t.calls).toEqual([]);
  });
});

describe("one pipeline address across run details", () => {
  it.each(["vars", "timeline", "coverage", "tests", "artifacts"])("reads %s in the linked project", async sub => {
    const f = fakeFetch([
      { match: /build\/builds\/42\?/, respond: () => ({ body: { id: 42, definition: { id: 3 } } }) },
      { match: /_apis\//, respond: () => ({ body: { records: [], value: [] } }) },
    ]);
    const { ctx, errs } = ctxFor(makeRepo().dir, f.fn);
    expect(await main(["pipeline", sub, "--run", LINK, "--json"], ctx, commands), errs.join("\n")).toBe(0);
    expect(f.calls.length).toBeGreaterThan(0);
    for (const call of f.calls) expect(new URL(call.url).pathname).toContain("/other-org/other-project/_apis/");
  });

  it.each(["show", "poll", "log", "logs", "since-green", "coverage", "artifacts"])("rejects a conflicting project before reading %s", async sub => {
    const t = setup();
    expect(await main(["pipeline", sub, "--run", LINK, "--project", "test-project"], t.ctx, commands)).toBe(1);
    expect(t.calls).toEqual([]);
    expect(t.errs.join("\n")).toContain("--project");
  });

  it("compares builds in one project and rejects two different projects before reading either run", async () => {
    const f = fakeFetch([
      { match: /build\/builds\/4[23]\/timeline/, respond: () => ({ body: { records: [] } }) },
      { match: /build\/builds\/4[23]\?/, respond: () => ({ body: { definition: { id: 3 } } }) },
    ]);
    const { ctx, errs } = ctxFor(makeRepo().dir, f.fn);
    const compare = (other: string) => main(["pipeline", "compare", "--run", LINK, "--with", other, "--json"], ctx, commands);
    expect(await compare(LINK.replace("other-project", "elsewhere"))).toBe(1);
    expect(f.calls).toEqual([]);
    expect(await compare("43"), errs.join("\n")).toBe(0);
    expect(f.calls).toHaveLength(4);
    for (const call of f.calls) expect(new URL(call.url).pathname).toContain("/other-org/other-project/_apis/build/builds/");
  });
});
