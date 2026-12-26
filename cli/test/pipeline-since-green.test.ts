import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { compareSinceGreen, errorWords, namedIn, runDifferences } from "../src/lib/pipelineSinceGreen.js";
import { repoClient } from "../src/lib/context.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const sha = (c: string) => c.padEnd(40, "0");
const G_SELF = sha("aaa1111");
const R_SELF = sha("bbb2222");
const G_DEV = sha("ccc3333");
const R_DEV = sha("ddd4444");
const get = (re: RegExp, body: unknown): Route => ({ match: re, respond: () => ({ body }) });
const post = (re: RegExp, body: unknown): Route => ({ method: "POST", match: re, respond: () => ({ body }) });

const build = (id: number, result: string, branch: string, commit: string, workspace = "integration_test") => ({
  id,
  status: "completed",
  result,
  sourceBranch: `refs/heads/${branch}`,
  sourceVersion: commit,
  finishTime: "2026-12-03T06:00:00Z",
  definition: { id: 9, name: "integration_test" },
  repository: { id: "central-id", name: "cdp_central_repo" },
  templateParameters: { workspace },
});
const resources = (self: string, dev: string) => ({ resources: { repositories: { self: { repository: { id: "central-id" }, version: self }, developers: { repository: { id: "dev-id", fullName: "GIT Dataplatform/cdp_developers" }, version: dev } } } });

function ado(o: { greenOnBranch: boolean; branchWorkspace?: string; stagingWorkspace?: string }): Route[] {
  return [
    get(/build\/builds\/50\/timeline/, { records: [{ id: "t", type: "Task", name: "Robot", result: "failed", order: 1, log: { id: 2 } }] }),
    { match: /build\/builds\/50\/logs\/2/, respond: () => ({ text: "2026-12-03T07:00:00.0000000Z ##[error]Table 'dim_customer' not found in load_customers.sql\n" }) },
    get(/build\/builds\/50\?/, build(50, "failed", "feature/7-x", R_SELF)),
    // succeeded runs per branch
    { match: /build\/builds\?.*branchName=refs%2Fheads%2Ffeature%2F7-x/, respond: () => ({ body: { value: o.greenOnBranch ? [build(48, "succeeded", "feature/7-x", G_SELF, o.branchWorkspace)] : [] } }) },
    { match: /build\/builds\?.*branchName=refs%2Fheads%2Fstaging/, respond: () => ({ body: { value: [build(40, "succeeded", "staging", G_SELF, o.stagingWorkspace)] } }) },
    get(/pipelines\/9\/runs\/50\?/, resources(R_SELF, R_DEV)),
    get(/pipelines\/9\/runs\/(48|40)\?/, resources(G_SELF, G_DEV)),
    get(/git\/repositories\/dev-id\?/, { name: "cdp_developers" }),
    // commits per repository
    get(/repositories\/central-id\/commits\?/, { value: [{ commitId: R_SELF, comment: "Rename customer table" }, { commitId: sha("eee5555"), comment: "Docs" }] }),
    get(/repositories\/dev-id\/commits\?/, { value: [{ commitId: R_DEV, comment: "New test" }] }),
    get(new RegExp(`commits/${R_SELF}/changes`), { changes: [{ item: { path: "/models/load_customers.sql" } }] }),
    get(/commits\/eee5555\w*\/changes/, { changes: [{ item: { path: "/README.md" } }] }),
    get(new RegExp(`commits/${R_DEV}/changes`), { changes: [{ item: { path: "/tests/test_x.robot" } }] }),
    post(/pullrequestquery/, { results: [{ [R_SELF]: [{ pullRequestId: 5454 }] }] }),
    get(/pullrequests\/5454\?/, { pullRequestId: 5454, title: "Rename customer table" }),
    get(/pullrequests\/5454\/workitems/, { value: [] }),
  ];
}

async function go(routes: Route[]): Promise<{ code: number; out: string; errs: string[] }> {
  const { dir } = makeRepo();
  const f = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(dir, f.fn);
  const code = await main(["pipeline", "since-green", "--run", "50"], ctx, commands);
  return { code, out: lines.join("\n"), errs };
}

describe("pipeline since-green: what changed since the last green integration test", () => {
  it("overlaps independent reads under a shared limit without reading extra candidates or changing the report", async () => {
    const { dir } = makeRepo();
    async function compare(width: number) {
      const f = fakeFetch(ado({ greenOnBranch: true }));
      const pending: string[] = [];
      const overlaps: string[] = [];
      let peak = 0;
      const traced = (async (input, init) => {
        const url = String(input);
        pending.push(url);
        peak = Math.max(peak, pending.length);
        overlaps.push(pending.join(" "));
        // Keep a read open to the next event-loop turn, without a wall-time threshold.
        await new Promise<void>((ready) => setImmediate(ready));
        pending.splice(pending.indexOf(url), 1);
        return f.fn(input, init);
      }) as typeof fetch;
      const { ctx } = ctxFor(dir, traced);
      ctx.env.DPEK_ADO_CACHE = "0";
      const red = build(50, "failed", "feature/7-x", R_SELF);
      const data = await compareSinceGreen(ctx, repoClient(ctx).client.limited(width), red, undefined);
      return { data, overlaps, peak, urls: f.calls.map((c) => c.url).sort() };
    }

    const sequential = await compare(1);
    const parallel = await compare(3);
    expect(sequential.peak).toBe(1);
    expect(parallel.peak).toBe(3);
    expect(parallel.overlaps.some((x) => x.includes("/timeline") && x.includes("pipelines/9/runs/50") && x.includes("build/builds?"))).toBe(true);
    expect(parallel.overlaps.some((x) => x.includes("/commits?") && x.includes("test/runs?"))).toBe(true);
    expect(parallel.urls).toEqual(sequential.urls);
    expect(parallel.urls.filter((url) => url.includes("build/builds?"))).toHaveLength(1);
    expect(parallel.data).toEqual(sequential.data);
  });

  it("finishes the concurrent reads before returning a failed history lookup", async () => {
    const { dir } = makeRepo();
    const history: Route = { match: /build\/builds\?/, respond: () => ({ status: 404, body: { message: "history missing" } }) };
    const f = fakeFetch([history, ...ado({ greenOnBranch: true })]);
    const events: string[] = [];
    const traced = (async (input, init) => {
      if (String(input).includes("/timeline")) await new Promise<void>((ready) => setImmediate(ready));
      const response = await f.fn(input, init);
      if (String(input).includes("/logs/2")) events.push("log");
      return response;
    }) as typeof fetch;
    const { ctx } = ctxFor(dir, traced);
    ctx.env.DPEK_ADO_CACHE = "0";
    const red = build(50, "failed", "feature/7-x", R_SELF);
    const result = compareSinceGreen(ctx, repoClient(ctx).client.limited(3), red, undefined);
    await expect(result).rejects.toThrow(/history missing/);
    events.push("returned");
    await new Promise<void>((ready) => setImmediate(ready));
    expect(events).toEqual(["log", "returned"]);
  });

  it("the last green run on the same branch, every repository the run checked out, the change named in the error first", async () => {
    const r = await go(ado({ greenOnBranch: true }));
    expect(r.errs).toEqual([]);
    expect(r.out).toContain("compared with run 48 on feature/7-x");
    expect(r.out).toContain("last like-for-like green run on feature/7-x");
    expect(r.out).toMatch(/cdp_central_repo: aaa1111 -> bbb2222, 2 change\(s\)/);
    expect(r.out).toMatch(/cdp_developers: ccc3333 -> ddd4444, 1 change\(s\)/);
    const central = r.out.split("\n");
    const pr = central.findIndex((l) => l.includes('PR 5454 "Rename customer table"'));
    const docs = central.findIndex((l) => l.includes('"Docs"'));
    expect(pr).toBeGreaterThan(-1);
    expect(pr).toBeLessThan(docs);
    expect(central[pr]).toContain("named in the error: models/load_customers.sql");
  });

  it("no green run on the branch: the last green run on staging", async () => {
    const r = await go(ado({ greenOnBranch: false }));
    expect(r.out).toContain("compared with run 40 on staging");
    expect(r.out).toContain("last like-for-like green run on staging");
  });

  it("like for like first: a green run in another workspace is passed over for one with the same parameters", async () => {
    const r = await go(ado({ greenOnBranch: true, branchWorkspace: "feature_7" }));
    expect(r.out).toContain("compared with run 40 on staging");
    expect(r.out).toContain("last like-for-like green run on staging (same parameters and repository branches)");
    expect(r.out).not.toContain("NOT like for like");
  });

  it("a green run with a smaller test set proves nothing for the failing tests: the last green run where they passed is compared too", async () => {
    const tests = (id: number, results: [string, string][]): Route[] => [
      get(new RegExp(`test/runs\\?.*Build%2F${id}(&|$)`), { value: [{ id: id * 10, name: "Robot" }] }),
      get(new RegExp(`test/runs/${id * 10}/results`), { value: results.map(([automatedTestName, outcome]) => ({ automatedTestName, outcome })) }),
    ];
    const nine: [string, string][] = Array.from({ length: 9 }, (_, i) => [`scenario ${i + 1}`, "Passed"]);
    const routes = [
      ...tests(50, [...nine, ["dbt load customers", "Failed"], ["dbt scd2", "Failed"], ["dbt snapshot", "Passed"], ["dbt seed", "Passed"]]),
      ...tests(40, nine),
      ...tests(45, [["dbt load customers", "Passed"], ["dbt scd2", "Passed"]]),
      ...ado({ greenOnBranch: false }),
      // every green run of the pipeline, any branch: 45 ran the dbt scenarios in its own workspace
      get(/build\/builds\?(?!.*branchName)/, { value: [build(45, "succeeded", "feature/9-dbt", G_SELF, "ws_feature_9"), build(40, "succeeded", "staging", G_SELF)] }),
      get(/pipelines\/9\/runs\/45\?/, resources(G_SELF, G_DEV)),
    ];
    const r = await go(routes);
    expect(r.errs).toEqual([]);
    expect(r.out).toContain("compared with run 40 on staging");
    expect(r.out).toContain("tests: 13 in the red run (2 failed: dbt load customers, dbt scd2), 9 in run 40; not passed in run 40 (not in its test set, or not run): dbt load customers, dbt scd2, so it proves nothing for them");
    expect(r.out).toContain("the failing tests passed in run 45 on feature/9-dbt");
    expect(r.out).toContain("  NOT like for like, besides the code: parameter workspace: integration_test in the red run, ws_feature_9 in the green run");
    expect(r.out).toMatch(/\n {2}cdp_central_repo: aaa1111 -> bbb2222/);
  });

  it("no like-for-like green run: the newest one, and what differs is said first", async () => {
    const r = await go(ado({ greenOnBranch: true, branchWorkspace: "feature_7", stagingWorkspace: "staging_ws" }));
    expect(r.out).toContain("compared with run 48 on feature/7-x");
    expect(r.out).toContain("NOT like for like, besides the code: parameter workspace: integration_test in the red run, feature_7 in the green run");
  });

  it("logs --failed of an integration test shows the comparison right away, by default", async () => {
    const { dir } = makeRepo();
    const f = fakeFetch(ado({ greenOnBranch: true }));
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["pipeline", "logs", "--failed", "--run", "50"], ctx, commands)).toBe(0);
    const out = lines.join("\n");
    expect(out).toContain("since the last green run (dpek pipeline since-green --run 50):");
    expect(out).toContain("compared with run 48 on feature/7-x");
    expect(out).toContain("named in the error: models/load_customers.sql");
    for (const route of [/build\/builds\/50\?/, /build\/builds\/50\/timeline/, /build\/builds\/50\/logs\/2\?/]) {
      expect(f.calls.filter((c) => route.test(c.url))).toHaveLength(1);
    }
  });

  it("reuses the log while keeping since-green's default error window when --tail is shorter", async () => {
    const { dir } = makeRepo();
    const log: Route = { match: /build\/builds\/50\/logs\/2/, respond: () => ({ text: "##[error]Table 'dim_customer' not found in load_customers.sql\n##[error]Bash exited with code 1\n" }) };
    const f = fakeFetch([log, ...ado({ greenOnBranch: true })]);
    const { ctx, lines } = ctxFor(dir, f.fn);
    expect(await main(["pipeline", "logs", "--failed", "--run", "50", "--json", "--tail", "1"], ctx, commands)).toBe(0);
    const json = JSON.parse(lines.join("\n"));
    expect(json.errors).toEqual([]);
    expect(json.sinceGreen.errors).toEqual(["Table 'dim_customer' not found in load_customers.sql"]);
    expect(f.calls.filter((c) => /build\/builds\/50\/logs\/2\?/.test(c.url))).toHaveLength(1);
  });

  it("still compares against green when only the optional unfiltered branch history is missing", async () => {
    const { dir } = makeRepo();
    const history: Route = { match: /build\/builds\?(?!.*resultFilter=)/, respond: () => ({ status: 404, body: { message: "unfiltered branch history missing" } }) };
    const f = fakeFetch([history, ...ado({ greenOnBranch: true })]);
    const { ctx, lines, errs } = ctxFor(dir, f.fn);
    expect(await main(["pipeline", "logs", "--failed", "--run", "50", "--json"], ctx, commands)).toBe(0);
    expect(errs).toEqual([]);
    const json = JSON.parse(lines.join("\n"));
    expect(json).toMatchObject({ run: 50, red: null, errors: ["Table 'dim_customer' not found in load_customers.sql"], sinceGreen: { green: { id: 48 } } });
    expect(json.warnings).toEqual([expect.stringContaining("unfiltered branch history missing")]);
    for (const route of [/build\/builds\/50\?/, /build\/builds\/50\/timeline/, /build\/builds\/50\/logs\/2\?/, /build\/builds\?(?!.*resultFilter=)/]) {
      expect(f.calls.filter((c) => route.test(c.url))).toHaveLength(1);
    }
  });

  it("includes the failed optional comparison in JSON when the history and green lookup are both unavailable", async () => {
    const { dir } = makeRepo();
    const history: Route = { match: /build\/builds\?/, respond: () => ({ status: 404, body: { message: "history missing" } }) };
    const f = fakeFetch([history, ...ado({ greenOnBranch: true })]);
    const { ctx, lines, errs } = ctxFor(dir, f.fn);
    expect(await main(["pipeline", "logs", "--failed", "--run", "50", "--json"], ctx, commands)).toBe(0);
    expect(errs).toEqual([]);
    const json = JSON.parse(lines.join("\n"));
    expect(json.red).toBeNull();
    expect(json.logs).toContain("dim_customer");
    expect(json.sinceGreen).toBeUndefined();
    expect(json.warnings).toEqual([expect.stringContaining("branch history not read"), expect.stringContaining("not read now")]);
    for (const route of [/build\/builds\/50\?/, /build\/builds\/50\/timeline/, /build\/builds\/50\/logs\/2\?/]) {
      expect(f.calls.filter((c) => route.test(c.url))).toHaveLength(1);
    }
    expect(f.calls.filter((c) => /build\/builds\?/.test(c.url))).toHaveLength(2);
  });

  it("another repository on another branch, or another workspace, is not like for like; the run's own branch is what is compared", () => {
    const red = [{ name: "cdp_central_repo", ref: "refs/heads/staging" }, { name: "cdp_developers", ref: "refs/heads/feature/integration_test" }];
    const green = [{ name: "cdp_central_repo", ref: "refs/heads/feature/7" }, { name: "cdp_developers", ref: "refs/heads/staging" }];
    expect(runDifferences({ workspace: "integration_test" }, { workspace: "ws_feature_7" }, red, green)).toEqual([
      "parameter workspace: integration_test in the red run, ws_feature_7 in the green run",
      "cdp_developers branch: feature/integration_test in the red run, staging in the green run",
    ]);
    expect(runDifferences({ workspace: "x" }, { workspace: "x" }, red, [red[0], red[1]])).toEqual([]);
  });

  it("the words of an error and the files they name", () => {
    const w = errorWords(["Table 'dim_customer' not found in load_customers.sql"]);
    expect(w).toContain("load_customers.sql");
    expect(namedIn(["models/load_customers.sql", "README.md", "models/dim_customer.sql"], w)).toEqual(["models/load_customers.sql", "models/dim_customer.sql"]);
  });
});
