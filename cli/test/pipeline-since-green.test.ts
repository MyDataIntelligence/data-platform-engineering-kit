import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { compareSinceGreen, errorWords, formatSinceGreen, namedIn, runDifferences } from "../src/lib/pipelineSinceGreen.js";
import { readFlagged } from "../src/lib/pipelineFlagged.js";
import { repoClient } from "../src/lib/context.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const sha = (c: string) => c.padEnd(40, "0");
const G_SELF = sha("aaa1111");
const R_SELF = sha("bbb2222");
const G_DEV = sha("ccc3333");
const R_DEV = sha("ddd4444");
const get = (re: RegExp, body: unknown): Route => ({ match: re, respond: () => ({ body }) });
const post = (re: RegExp, body: unknown): Route => ({ method: "POST", match: re, respond: () => ({ body }) });
const definition = /build\/definitions\/9\?/;
const publicVariables = get(definition, { id: 9, variables: {} });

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
const resources = (self: string, dev: string) => ({ resources: { repositories: { self: { repository: { id: "central-id" }, version: self }, developers: { repository: { id: "dev-id", fullName: "GIT Dataplatform/cdp_developers" }, version: dev, refName: "refs/heads/staging" } } } });

/** Run 49 is the fallback. Only 45 passed the failing test, and only its run response marks Lane secret. */
function parameterReport(metadata: Route, proofRevision = 4) {
  const input = (id: number) => ({
    ...build(id, id === 50 ? "failed" : "succeeded", "staging", R_SELF),
    definition: { id: 9, name: "integration_test", revision: id === 45 ? proofRevision : 4 },
    templateParameters: {
      workspace: `public-${id}`, RefCode: `private-code-${id}`, Lane: `private-lane-${id}`,
      options: [{ ReGiOn: `private-region-${id}`, label: "ordinary" }],
      settings: JSON.stringify({ region: `private-setting-${id}` }),
    },
  });
  const f = fakeFetch([
    metadata,
    get(/build\/builds\/50\?/, input(50)),
    get(/build\/builds\/50\/timeline/, { records: [] }),
    get(/build\/builds\?.*branchName=/, { value: [input(49)] }),
    get(/build\/builds\?/, { value: [input(45)] }),
    get(/pipelines\/9\/runs\/45\?/, { ...resources(R_SELF, R_DEV), variables: { lane: { isSecret: true } } }),
    get(/pipelines\/9\/runs\/\d+\?/, resources(R_SELF, R_DEV)),
    get(/test\/runs\?.*Build%2F50/, { value: [{ id: 500 }] }),
    get(/test\/runs\?.*Build%2F49/, { value: [] }),
    get(/test\/runs\?.*Build%2F45/, { value: [{ id: 450 }] }),
    get(/test\/runs\/500\/results/, { value: [{ automatedTestName: "orders", outcome: "Failed" }] }),
    get(/test\/runs\/450\/results/, { value: [{ automatedTestName: "orders", outcome: "Passed" }] }),
  ]);
  return { ...ctxFor(makeRepo().dir, f.fn), calls: f.calls };
}

function ado(o: { greenOnBranch: boolean; branchWorkspace?: string; stagingWorkspace?: string }): Route[] {
  return [
    publicVariables,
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

  it.each([false, true])("reads only the fallback and parameter matches among the first eight per branch (late match %s)", async late => {
    const { dir } = makeRepo();
    const red = { ...build(50, "failed", "feature/7-x", R_SELF), templateParameters: { workspace: "integration_test", optional: "" } };
    // The ninth build on each branch would match. An empty parameter and an absent one compare equal.
    const candidates = (branch: string, newest: number) => Array.from({ length: 9 }, (_, i) =>
      build(newest - i, "succeeded", branch, R_SELF, i === 8 || (late && branch === "staging" && i >= 6) ? "integration_test" : "other"));
    const f = fakeFetch([
      publicVariables,
      get(/build\/builds\?.*branchName=refs%2Fheads%2Ffeature%2F7-x/, { value: candidates("feature/7-x", 49) }),
      get(/build\/builds\?.*branchName=refs%2Fheads%2Fstaging/, { value: candidates("staging", 40) }),
      // The fallback and the first parameter match lack the other repository.
      get(/pipelines\/9\/runs\/(49|34)\?/, { resources: { repositories: {} } }),
      get(/pipelines\/9\/runs\/\d+\?/, resources(R_SELF, R_DEV)),
      get(/test\/runs\?/, { value: [] }),
    ]);
    const { ctx } = ctxFor(dir, f.fn);
    ctx.env.DPEK_ADO_CACHE = "0";
    const data = await compareSinceGreen(ctx, repoClient(ctx).client.limited(), red, [], "staging");
    const reads = f.calls.flatMap(c => c.url.match(/pipelines\/9\/runs\/(\d+)/)?.slice(1) ?? []);
    expect(reads).toEqual(late ? ["50", "49", "34", "33"] : ["50", "49"]);
    expect(f.calls.filter(c => definition.test(c.url))).toHaveLength(late ? 0 : 1);
    expect(f.calls).toHaveLength(late ? 7 : 6);
    if (late) {
      expect(data.green).toMatchObject({ id: 33, branch: "staging", differs: [] });
      expect(formatSinceGreen(data)).toContain("no repository changed");
    } else {
      expect(data.green).toMatchObject({ id: 49, branch: "feature/7-x", repositoriesIncomplete: true, differs: [
        "parameter workspace: integration_test in the red run, other in the green run",
        "cdp_developers: not checked out in the green run",
      ] });
      expect(formatSinceGreen(data)).not.toContain("outside the code");
    }
  });

  it.each([50, 49])("keeps the first comparison without claiming equivalent checkouts when run %s is unreadable", async denied => {
    const f = fakeFetch([
      get(/build\/builds\?/, { value: [build(49, "succeeded", "staging", R_SELF)] }),
      { match: new RegExp(`pipelines/9/runs/${denied}\\?`), respond: () => ({ status: 403, body: { message: "Synthetic refusal" } }) },
      get(/pipelines\/9\/runs\/\d+\?/, resources(R_SELF, R_DEV)),
      get(/test\/runs\?/, { value: [] }),
    ]);
    const { ctx } = ctxFor(makeRepo().dir, f.fn);
    const data = await compareSinceGreen(ctx, repoClient(ctx).client.limited(), build(50, "failed", "staging", R_SELF), [], "staging");
    expect(data.green).toMatchObject({ id: 49, repositoriesIncomplete: true });
    const text = formatSinceGreen(data);
    expect(text).toContain(`repository checkouts could not be verified for the ${denied === 50 ? "red" : "green"} run`);
    expect(text).not.toMatch(/last like-for-like|outside the code|not checked out|not in the green run|Synthetic refusal/);
    expect(f.calls).toHaveLength(4);
  });

  it("compares typed inputs and masks only the displayed values", () => {
    const diff = (a: unknown, b: unknown) => runDifferences({ setting: a }, { setting: b }, [], []);
    expect(diff(false, "false")).toEqual(['parameter setting: false in the red run, "false" in the green run']);
    expect(diff({ x: 1, y: [true] }, { y: [true], x: 1 })).toEqual([]);
    expect(diff("", undefined)).toEqual([]);
    expect(diff("(none)", undefined)).toHaveLength(1);
    expect(runDifferences({ apiKey: "left" }, { apiKey: "right" }, [], []))
      .toEqual(["parameter apiKey: *** in the red run, *** in the green run"]);
  });

  it("skips a second secret mismatch and requires verified repository branches before choosing a match", async () => {
    const input = (id: number) => ({
      ...build(id, id === 50 ? "failed" : "succeeded", "staging", R_SELF),
      templateParameters: {
        apiKey: id === 49 || id === 48 ? "other" : "same",
        options: id === 50 ? { x: 1, y: true } : { y: true, x: 1 },
      },
    });
    const missingBranch = resources(R_SELF, R_DEV);
    missingBranch.resources.repositories.developers.refName = "";
    const replaced = resources(R_SELF, R_DEV);
    replaced.resources.repositories.developers.repository.id = "different-id";
    const f = fakeFetch([
      get(/build\/builds\?/, { value: [49, 48, 47, 46, 45].map(input) }),
      get(/pipelines\/9\/runs\/47\?/, missingBranch),
      get(/pipelines\/9\/runs\/46\?/, replaced),
      get(/pipelines\/9\/runs\/\d+\?/, resources(R_SELF, R_DEV)),
      get(/test\/runs\?/, { value: [] }),
    ]);
    const { ctx } = ctxFor(makeRepo().dir, f.fn);
    const data = await compareSinceGreen(ctx, repoClient(ctx).client.limited(), input(50), [], "staging");
    expect(data.green).toMatchObject({ id: 45, differs: [] });
    expect(f.calls.flatMap(c => c.url.match(/pipelines\/9\/runs\/(\d+)/)?.slice(1) ?? [])).toEqual(["50", "49", "47", "46", "45"]);
  });

  it.each([false, true])("protects changed credentials in the fallback and saved rerun hints (json %s)", async json => {
    const input = (id: number) => ({
      ...build(id, id === 50 ? "failed" : "succeeded", "staging", R_SELF),
      parameters: id === 50 ? JSON.stringify({ Route: null }) : undefined,
      templateParameters: {
        workspace: id === 50 ? "dev" : "test", apiKey: `synthetic-secret-${id}`, region: `synthetic-region-${id}`,
        route: `synthetic-route-${id}`,
        config: { profiles: [{ token: `synthetic-nested-${id}`, label: "ordinary" }] },
        settings: JSON.stringify({ password: `synthetic-password-${id}` }),
      },
    });
    const f = fakeFetch([
      get(/build\/builds\/50\?/, input(50)),
      get(/build\/builds\/50\/timeline/, { records: [] }),
      get(/build\/builds\?/, { value: [input(49), input(48)] }),
      publicVariables,
      get(/pipelines\/9\/runs\/50\?/, resources(R_SELF, R_DEV)),
      get(/pipelines\/9\/runs\/49\?/, { ...resources(R_SELF, R_DEV), variables: { ReGiOn: { isSecret: true } } }),
      get(/test\/runs\?/, { value: [] }),
    ]);
    const { ctx, lines, errs } = ctxFor(makeRepo().dir, f.fn);
    expect(await main(["pipeline", "since-green", "--run", "50", "--target", "staging", ...(json ? ["--json"] : [])], ctx)).toBe(0);
    const output = lines.join("\n");
    const text = json ? JSON.parse(output).green.differs.join("\n") : output;
    expect(text).toContain("parameter apiKey: *** in the red run, *** in the green run");
    expect(text).toContain("parameter region: *** in the red run, *** in the green run");
    expect(text).toContain("parameter route: *** in the red run, *** in the green run");
    expect(text).toContain('"token":"***","label":"ordinary"');
    expect(text).toContain('"password":"***"');
    const saved = readFlagged(ctx.env, 50, "integration_test");
    expect(saved.workspace).toEqual({ red: "dev", green: "test" });
    expect([output, ...errs, JSON.stringify(saved)].join("\n")).not.toContain("synthetic-");
    expect(f.calls.filter(c => c.url.includes("pipelines/9/runs/"))).toHaveLength(2);
  });

  it.each(["text", "json", "logs"])("shares one live definition across the comparison and proof in %s", async mode => {
    const w = parameterReport(get(definition, { id: 9, revision: 4, variables: {
      rEfCoDe: { isSecret: true }, region: { isSecret: true },
    } }));
    const file = join(w.ctx.cwd, "comparison.txt");
    const args = mode === "logs" ? ["logs", "--failed", "--out", file] : ["since-green"];
    expect(await main(["pipeline", ...args, "--run", "50", ...(mode === "text" ? [] : ["--json"])], w.ctx), w.errs.join("\n")).toBe(0);
    const output = w.lines.join("\n");
    const data = mode === "text" ? undefined : JSON.parse(output);
    const report = data?.sinceGreen ?? data;
    const text = report ? [...report.green.differs, ...report.proof.differs].join("\n") : output;
    expect(text.match(/parameter RefCode: \*\*\* in the red run, \*\*\* in the green run/g)).toHaveLength(2);
    expect(text.match(/parameter Lane: \*\*\*/g)).toHaveLength(2);
    expect(text).toContain('"ReGiOn":"***","label":"ordinary"');
    expect(text).toContain('"region":"***"');
    expect(text).toContain("public-49");
    expect(text).toContain("public-45");
    const saved = readFlagged(w.ctx.env, 50, "integration_test");
    if (mode !== "logs") expect(saved.workspace).toEqual({ red: "public-50", green: "public-45" });
    const whole = mode === "logs" ? readFileSync(file, "utf8") : "";
    if (mode === "logs") expect(whole).toContain("public-45");
    expect([output, whole, JSON.stringify(saved), ...w.errs].join("\n")).not.toContain("private-");
    expect(w.calls.filter(c => definition.test(c.url))).toHaveLength(1);
  });

  it.each([
    ["denied", { status: 403, body: { message: "private-refusal" } }],
    ["missing variables", { body: { id: 9, revision: 4 } }],
    ["missing definition id", { body: { revision: 4, variables: {} } }],
    ["invalid flag", { body: { id: 9, revision: 4, variables: { region: { isSecret: "false" } } } }],
    ["foreign definition", { body: { id: 10, revision: 4, variables: {} } }],
    ["missing revision", { body: { id: 9, variables: {} } }],
    ["changed revision", { body: { id: 9, revision: 5, variables: {} } }],
    ["different proof revision", { body: { id: 9, revision: 4, variables: {} } }],
  ] as const)("keeps the differences and test evidence without exposing values when metadata is %s", async (mode, reply) => {
    const conflict = mode === "different proof revision";
    const w = parameterReport({ match: definition, respond: () => reply }, conflict ? 3 : 4);
    expect(await main(["pipeline", "since-green", "--run", "50", "--json"], w.ctx)).toBe(0);
    const data = JSON.parse(w.lines[0]);
    expect(data.green.id).toBe(49);
    expect(data.proof).toMatchObject({ id: 45, passed: ["orders"] });
    for (const comparison of [data.green, data.proof]) {
      expect(comparison.differs).toContain("parameter workspace changed (values hidden)");
      expect(comparison.differs).toContain("parameter RefCode changed (values hidden)");
    }
    expect(data.repos).toHaveLength(2);
    expect(readFlagged(w.ctx.env, 50, "integration_test")).toEqual({});
    expect([...w.lines, ...w.errs, formatSinceGreen(data)].join("\n")).not.toMatch(/private-|public-/);
    expect(w.calls.filter(c => definition.test(c.url))).toHaveLength(conflict ? 0 : 1);
  });

  it("skips the definition when all differences are already masked by name or by run flags", async () => {
    const input = (id: number) => ({
      ...build(id, id === 50 ? "failed" : "succeeded", "staging", R_SELF),
      variables: { Zone: { isSecret: true } }, templateParameters: { apiKey: `private-${id}`, zone: `private-zone-${id}` },
    });
    const f = fakeFetch([
      get(/build\/builds\?/, { value: [input(49)] }),
      get(/pipelines\/9\/runs\/\d+\?/, resources(R_SELF, R_DEV)),
      get(/test\/runs\?/, { value: [] }),
    ]);
    const { ctx } = ctxFor(makeRepo().dir, f.fn);
    const data = await compareSinceGreen(ctx, repoClient(ctx).client.limited(), input(50), [], "staging");
    expect(data.green?.differs).toHaveLength(2);
    expect(JSON.stringify(data)).not.toContain("private-");
    expect(f.calls).toHaveLength(4);
  });

  it("a green run with a smaller test set proves nothing for the failing tests: the last green run where they passed is compared too", async () => {
    const tests = (id: number, results: [string, string][]): Route[] => [
      get(new RegExp(`test/runs\\?.*Build%2F${id}(&|$)`), { value: [{ id: id * 10, name: "Robot" }] }),
      get(new RegExp(`test/runs/${id * 10}/results`), { value: results.map(([automatedTestName, outcome]) => ({ automatedTestName, outcome })) }),
    ];
    const nine: [string, string][] = Array.from({ length: 9 }, (_, i) => [`scenario ${i + 1}`, "Passed"]);
    const proof = { ...build(45, "succeeded", "feature/9-dbt", G_SELF),
      templateParameters: { workspace: "ws_feature_9", zToken: "synthetic-proof-value" } };
    let proofReads = 0;
    const routes = [
      ...tests(50, [...nine, ["dbt load customers", "Failed"], ["dbt scd2", "Failed"], ["dbt snapshot", "Passed"], ["dbt seed", "Passed"]]),
      ...tests(40, nine),
      ...tests(45, [["dbt load customers", "Passed"], ["dbt scd2", "Passed"]]),
      get(/build\/builds\/50\?/, build(50, "failed", "feature/9-dbt", R_SELF)),
      get(/build\/builds\?.*branchName=refs%2Fheads%2Ffeature%2F9-dbt/, { value: [build(48, "succeeded", "feature/9-dbt", G_SELF, "other"), proof] }),
      ...ado({ greenOnBranch: false }),
      // Skipped during the branch comparison, 45 still supplies independent proof for the failing tests.
      get(/build\/builds\?(?!.*branchName)/, { value: [proof, build(40, "succeeded", "staging", G_SELF)] }),
      { match: /pipelines\/9\/runs\/45\?/, respond: () => { proofReads++; return { body: resources(G_SELF, G_DEV) }; } },
    ];
    const r = await go(routes);
    expect(r.errs).toEqual([]);
    expect(proofReads).toBe(1);
    expect(r.out).toContain("compared with run 40 on staging");
    expect(r.out).toContain("tests: 13 in the red run (2 failed: dbt load customers, dbt scd2), 9 in run 40; not passed in run 40 (not in its test set, or not run): dbt load customers, dbt scd2, so it proves nothing for them");
    expect(r.out).toContain("the failing tests passed in run 45 on feature/9-dbt");
    expect(r.out).toContain("  NOT like for like, besides the code: parameter workspace: integration_test in the red run, ws_feature_9 in the green run");
    expect(r.out).toContain("parameter zToken: *** in the red run, *** in the green run");
    expect(r.out).not.toContain("synthetic-proof-value");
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
