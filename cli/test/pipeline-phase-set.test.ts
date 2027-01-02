import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { applySets, phaseOf, treeOf, type Rec } from "../src/lib/pipelineView.js";
import { flaggedIn, reuseWarnings } from "../src/lib/pipelineFlagged.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const NOW = Date.parse("2026-12-07T10:00:00Z");
const sha = (c: string) => c.padEnd(40, "0");

const build = (id: number, extra: object = {}) => ({
  id,
  buildNumber: `20261207.${id}`,
  status: "inProgress",
  queueTime: "2026-12-07T09:50:00Z",
  startTime: "2026-12-07T09:51:00Z",
  sourceBranch: "refs/heads/feature/12-export",
  sourceVersion: sha("3f9a2c1"),
  reason: "manual",
  definition: { id: 9, name: "integration_test" },
  repository: { id: "repo-a-id", name: "repo-a", type: "TfsGit" },
  ...extra,
});

/** A run with one stage: checkout, install, the test step and the publish step after it. */
const timeline = (o: { stage: string; install: [string, string?]; tests: [string, string?]; publish?: [string, string?]; log?: number }): Rec[] => [
  { id: "s", type: "Stage", name: "Integration", identifier: "Integration", state: o.stage, result: o.stage === "completed" ? (o.install[1] === "failed" || o.tests[1] === "failed" ? "failed" : "succeeded") : undefined, order: 1 },
  { id: "p", parentId: "s", type: "Phase", name: "run", state: o.stage, order: 1 },
  { id: "j", parentId: "p", type: "Job", name: "Job run", state: o.stage, result: o.stage === "completed" ? (o.install[1] === "failed" || o.tests[1] === "failed" ? "failed" : "succeeded") : undefined, order: 1, workerName: "agent-1" },
  { id: "t0", parentId: "j", type: "Task", name: "Checkout repo-a", state: "completed", result: "succeeded", order: 1 },
  { id: "t1", parentId: "j", type: "Task", name: "Install requirements", state: o.install[0], result: o.install[1], order: 2, ...(o.install[1] === "failed" ? { log: { id: 4 } } : {}) },
  { id: "t2", parentId: "j", type: "Task", name: "Run integration tests", state: o.tests[0], result: o.tests[1], order: 3, ...(o.log ? { log: { id: o.log } } : {}) },
  { id: "t3", parentId: "j", type: "Task", name: "Publish test results", state: o.publish?.[0] ?? "pending", result: o.publish?.[1], order: 4 },
] as Rec[];

function world(routes: Route[]) {
  const { dir } = makeRepo();
  const f = fakeFetch(routes);
  const c = ctxFor(dir, f.fn);
  c.ctx.now = () => NOW;
  return { ...c, f, dir };
}

const runRoutes = (id: number, b: object, records: Rec[], more: Route[] = []): Route[] => [
  ...more,
  { match: /_apis\/connectionData/, respond: () => ({ body: { authenticatedUser: { id: "me", providerDisplayName: "Test User" } } }) },
  { match: new RegExp(`build/builds/${id}/timeline`), respond: () => ({ body: { records } }) },
  { match: new RegExp(`build/builds/${id}\\?`), respond: () => ({ body: b }) },
  { match: /build\/definitions\/9\?/, respond: () => ({ body: { id: 9, variables: { debugLogging: { value: "false", allowOverride: true }, locked: { value: "x" } } } }) },
  { match: /git\/repositories\/repo-a-id\/commits\?/, respond: () => ({ body: { value: [{ commitId: sha("8b1d7e0"), comment: "Fix the filter" }, { commitId: sha("3f9a2c1"), comment: "Guard" }] } }) },
  { match: /git\/repositories\/repo-a-id\/commits\//, respond: () => ({ body: { comment: "Guard" } }) },
  { match: /git\/repositories\/repo-a-id\/pullrequests\?/, respond: () => ({ body: { value: [] } }) },
  { match: /test\/runs\?/, respond: () => ({ body: { value: [] } }) },
];

const phase = (state: Parameters<typeof phaseOf>[0], recs: Rec[], named?: string) => {
  const tree = treeOf(recs, () => "", undefined, NOW);
  const cur = recs.find((r) => r.type === "Task" && r.state === "inProgress");
  const failed = tree.flatMap((s) => s.jobs.flatMap((j) => j.steps.map((step) => ({ stage: s, job: j, step })))).find((x) => x.step.state === "failed");
  return phaseOf(state, tree, { stage: recs.some((r) => r.type === "Stage" && r.state === "inProgress") ? "Integration" : null, step: cur?.name ?? null }, failed, named);
};

describe("pipeline show: whether the tests really started (the phase, first in the answer)", () => {
  it("queued, preparing, tests running, failed before the tests, tests ran", () => {
    expect(phase("queued", [])).toBe("queued: waiting for an agent, nothing runs yet (tests not started)");
    expect(phase("running", timeline({ stage: "inProgress", install: ["inProgress"], tests: ["pending"] }))).toBe("preparing: tests not started yet (now: stage Integration, step Install requirements)");
    expect(phase("running", timeline({ stage: "inProgress", install: ["completed", "succeeded"], tests: ["inProgress"] }))).toBe("tests running: Run integration tests");
    // the publish step runs after a failed install too: it is not "the test"
    expect(phase("failed", timeline({ stage: "completed", install: ["completed", "failed"], tests: ["completed", "skipped"], publish: ["completed", "succeeded"] }))).toBe("failed in Install requirements before the tests: no test ran");
    expect(phase("failed", timeline({ stage: "completed", install: ["completed", "succeeded"], tests: ["completed", "failed"], publish: ["completed", "succeeded"] }))).toBe("the tests ran: Run integration tests failed; run failed");
    expect(phase("succeeded", timeline({ stage: "completed", install: ["completed", "succeeded"], tests: ["completed", "succeeded"], publish: ["completed", "succeeded"] }))).toBe("the tests ran: all ended; run succeeded");
  });

  it("--step names the step or job that is the test; a job counts as started only when a step of its own ran", () => {
    const recs = timeline({ stage: "inProgress", install: ["inProgress"], tests: ["pending"] });
    expect(phase("running", recs, "install")).toBe("'install' running: Install requirements");
    expect(phase("running", recs, "nope")).toBe("running: stage Integration, step Install requirements; no step or job named 'nope' in this run yet");
    // a job named like the test, whose steps have other names: checkout and install are not the test
    const job = (install: string, load: string): Rec[] =>
      [
        { id: "s", type: "Stage", name: "Run", state: "inProgress", order: 1 },
        { id: "p", parentId: "s", type: "Phase", name: "p", state: "inProgress", order: 1 },
        { id: "j", parentId: "p", type: "Job", name: "Integration test", state: "inProgress", order: 1 },
        { id: "a", parentId: "j", type: "Task", name: "Initialize job", state: "completed", result: "succeeded", order: 1 },
        { id: "b", parentId: "j", type: "Task", name: "Install packages", state: install, result: install === "completed" ? "succeeded" : undefined, order: 2 },
        { id: "c", parentId: "j", type: "Task", name: "Load and compare orders", state: load, order: 3 },
      ] as Rec[];
    expect(phase("running", job("inProgress", "pending"))).toMatch(/^preparing: tests not started yet/);
    expect(phase("running", job("completed", "inProgress"))).toBe("tests running: Integration test");
  });

  it("dpek pipeline show --run: `phase` is the first field, so a queued or preparing run is not reported as 'the test runs'", async () => {
    const queued = world(runRoutes(77, build(77, { status: "notStarted", startTime: undefined }), []));
    expect(await main(["pipeline", "show", "--run", "77"], queued.ctx, commands)).toBe(0);
    expect(queued.lines[0].startsWith('{"phase":"queued: waiting for an agent, nothing runs yet (tests not started)"')).toBe(true);
    const prep = world(runRoutes(77, build(77), timeline({ stage: "inProgress", install: ["inProgress"], tests: ["pending"] })));
    expect(await main(["pipeline", "show", "--run", "77"], prep.ctx, commands)).toBe(0);
    const r = JSON.parse(prep.lines[0]);
    expect(Object.keys(r)[0]).toBe("phase");
    expect(r.phase).toBe("preparing: tests not started yet (now: stage Integration, step Install requirements)");
    expect(r.run.state).toBe("running");
  });
});

describe("pipeline log --step on a step that has not ended", () => {
  it("no log yet: no lines and a note that says why and what to run; with lines: the lines and how many so far", async () => {
    const recs = timeline({ stage: "inProgress", install: ["completed", "succeeded"], tests: ["inProgress"] });
    const none = world(runRoutes(77, build(77), recs));
    expect(await main(["pipeline", "log", "--run", "77", "--step", "Run integration tests"], none.ctx, commands)).toBe(0);
    expect(JSON.parse(none.lines[0])).toMatchObject({ final: false, totalLines: 0, note: "the step is still running: Azure DevOps gives its log when it ends (0 lines so far); wait for the run: dpek wait --run 77, then read the log again" });

    const some = world(runRoutes(77, build(77), timeline({ stage: "inProgress", install: ["completed", "succeeded"], tests: ["inProgress"], log: 6 }), [{ match: /build\/builds\/77\/logs\/6/, respond: () => ({ text: "2026-12-07T09:55:00.0000000Z collected 12 items\n2026-12-07T09:55:02.0000000Z test_orders PASSED\n" }) }]));
    expect(await main(["pipeline", "log", "--run", "77", "--step", "Run integration tests"], some.ctx, commands)).toBe(0);
    const r = JSON.parse(some.lines[0]);
    expect(r.lines.map((l: { text: string }) => l.text)).toEqual(["collected 12 items", "test_orders PASSED"]);
    expect(r.note).toMatch(/^the step is still running: Azure DevOps gives its log when it ends \(2 lines so far\)/);

    // a log id that Azure DevOps does not serve yet is no error either
    const gone = world(runRoutes(77, build(77), timeline({ stage: "inProgress", install: ["completed", "succeeded"], tests: ["inProgress"], log: 6 })));
    expect(await main(["pipeline", "log", "--run", "77", "--step", "Run integration tests"], gone.ctx, commands)).toBe(0);
    expect(JSON.parse(gone.lines[0])).toMatchObject({ final: false, totalLines: 0 });

    // a step that waits for its turn
    const pending = world(runRoutes(77, build(77), timeline({ stage: "inProgress", install: ["inProgress"], tests: ["pending"] })));
    expect(await main(["pipeline", "log", "--run", "77", "--step", "Run integration tests"], pending.ctx, commands)).toBe(0);
    expect(JSON.parse(pending.lines[0]).note).toBe("the step has not started yet (Run integration tests): there is no log; wait for the run: dpek wait --run 77");
  });

  it("a step that ended has no note", async () => {
    const w = world(runRoutes(77, build(77, { status: "completed", result: "failed" }), timeline({ stage: "completed", install: ["completed", "failed"], tests: ["completed", "skipped"] }), [{ match: /build\/builds\/77\/logs\/4/, respond: () => ({ text: "2026-12-07T09:52:00.0000000Z ##[error]No matching distribution found\n" }) }]));
    expect(await main(["pipeline", "log", "--run", "77"], w.ctx, commands)).toBe(0);
    const r = JSON.parse(w.lines[0]);
    expect(r.final).toBe(true);
    expect(r.note).toBeUndefined();
  });
});

describe("pipeline run-again --set name=value", () => {
  const failed = () => build(50, { status: "completed", result: "failed", templateParameters: { workspace: "integration_test", environment: "dev" } });
  const queue: Route = { method: "POST", match: /pipelines\/9\/runs\?/, respond: () => ({ body: { id: 51, name: "20261207.51" } }) };

  it("overrides a parameter and a settable variable of the copied run; the rest is copied", async () => {
    const w = world(runRoutes(50, failed(), [], [queue]));
    expect(await main(["pipeline", "run-again", "--run", "50", "--commit", "latest", "--set", "workspace=feature_12", "--set", "debugLogging=true"], w.ctx, commands)).toBe(0);
    const r = JSON.parse(w.lines[0]);
    expect(r).toMatchObject({ id: 51, commit: sha("8b1d7e0"), changed: { parameters: ["workspace"], variables: ["debugLogging"] } });
    expect(w.f.calls.find((c) => c.method === "POST")!.body).toMatchObject({
      resources: { repositories: { self: { version: sha("8b1d7e0") } } },
      templateParameters: { workspace: "feature_12", environment: "dev" },
      variables: { debugLogging: { value: "true" } },
    });
    expect(w.errs).toEqual([]);
  });

  it("an unknown name is refused with the run's parameters, and nothing is started; a value may hold '='", async () => {
    const w = world(runRoutes(50, failed(), [], [queue]));
    expect(await main(["pipeline", "run-again", "--run", "50", "--set", "workspce=feature_12"], w.ctx, commands)).toBe(1);
    expect(w.errs.join("\n")).toContain("run 50 has no parameter 'workspce': nothing started. Its parameters: workspace=integration_test, environment=dev; variables that may be set: debugLogging");
    expect(await main(["pipeline", "run-again", "--run", "50", "--set", "workspace"], w.ctx, commands)).toBe(1);
    expect(w.errs.join("\n")).toContain("--set needs name=value, not 'workspace' (parameters of run 50: workspace, environment)");
    // a variable that is not settable when queuing is not a name to set
    expect(await main(["pipeline", "run-again", "--run", "50", "--set", "locked=y"], w.ctx, commands)).toBe(1);
    expect(w.f.calls.some((c) => c.method === "POST")).toBe(false);
    const plan = { run: { id: 50 }, parameters: [{ name: "filter", value: "a" }], variables: [] } as never;
    expect(applySets(plan, ["FILTER=x=1"], {}).parameters).toEqual({ filter: "x=1" });
  });
});

describe("a parameter since-green flagged, reused unchanged by run-again", () => {
  const get = (re: RegExp, body: unknown): Route => ({ match: re, respond: () => ({ body }) });
  const red = (id: number, result: string, workspace: string) => ({
    id,
    status: "completed",
    result,
    sourceBranch: "refs/heads/feature/12-export",
    sourceVersion: sha(result === "failed" ? "bbb2222" : "aaa1111"),
    finishTime: "2026-12-07T06:00:00Z",
    definition: { id: 9, name: "integration_test" },
    repository: { id: "repo-a-id", name: "repo-a" },
    templateParameters: { workspace, environment: "dev" },
  });
  /** `dpek pipeline since-green --run 50`: the only green run used another workspace. */
  const sinceGreen = (): Route[] => [
    get(/build\/builds\/50\/timeline/, { records: [{ id: "t", type: "Task", name: "Robot", result: "failed", order: 1, log: { id: 2 } }] }),
    { match: /build\/builds\/50\/logs\/2/, respond: () => ({ text: "2026-12-07T07:00:00.0000000Z ##[error]Table 'orders' not found\n" }) },
    get(/build\/builds\/50\?/, red(50, "failed", "integration_test")),
    { match: /build\/builds\?.*branchName=refs%2Fheads%2Ffeature%2F12-export/, respond: () => ({ body: { value: [red(48, "succeeded", "feature_12")] } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
    get(/pipelines\/9\/runs\/50\?/, { resources: { repositories: { self: { repository: { id: "repo-a-id" }, version: sha("bbb2222") } } } }),
    get(/pipelines\/9\/runs\/48\?/, { resources: { repositories: { self: { repository: { id: "repo-a-id" }, version: sha("aaa1111") } } } }),
    get(/repositories\/repo-a-id\/commits\?/, { value: [{ commitId: sha("bbb2222"), comment: "Rename the table" }] }),
    get(/commits\/bbb2222\w*\/changes/, { changes: [{ item: { path: "/models/orders.sql" } }] }),
    { method: "POST", match: /pullrequestquery/, respond: () => ({ body: { results: [] } }) },
    get(/build\/definitions\/9\?/, { id: 9, variables: {} }),
    get(/test\/runs\?/, { value: [] }),
  ];
  const queue: Route = { method: "POST", match: /pipelines\/9\/runs\?/, respond: () => ({ body: { id: 51 } }) };

  it("the lines of since-green give the flagged parameters; one that gets the red run's value again is a warning", () => {
    const flagged = flaggedIn(["parameter workspace: integration_test in the red run, feature_12 in the green run", "repo-b branch: staging in the red run, main in the green run"]);
    expect(flagged).toEqual({ workspace: { red: "integration_test", green: "feature_12" } });
    expect(reuseWarnings(50, flagged, { workspace: "integration_test" }, [])).toEqual([
      "parameter workspace=integration_test is reused unchanged: dpek pipeline since-green --run 50 flagged it (the green run had feature_12); if it is the cause, the new run fails the same way. Override it: --set workspace=<value>",
    ]);
    expect(reuseWarnings(50, flagged, { workspace: "feature_12" }, ["workspace"])).toEqual([]);
  });

  it("since-green on run 50, then run-again --run 50: one warning line names the parameter; with --set there is none", async () => {
    const w = world([queue, ...sinceGreen()]);
    expect(await main(["pipeline", "since-green", "--run", "50"], w.ctx, commands)).toBe(0);
    expect(w.lines.join("\n")).toContain("parameter workspace: integration_test in the red run, feature_12 in the green run");
    w.lines.length = 0;
    expect(await main(["pipeline", "run-again", "--run", "50", "--commit", "latest"], w.ctx, commands)).toBe(0);
    expect(w.errs).toEqual(["warning: parameter workspace=integration_test is reused unchanged: dpek pipeline since-green --run 50 flagged it (the green run had feature_12); if it is the cause, the new run fails the same way. Override it: --set workspace=<value>"]);
    expect(JSON.parse(w.lines[0]).warnings).toHaveLength(1);
    w.lines.length = 0;
    w.errs.length = 0;
    expect(await main(["pipeline", "run-again", "--run", "50", "--commit", "latest", "--set", "workspace=feature_12"], w.ctx, commands)).toBe(0);
    expect(w.errs).toEqual([]);
    expect(JSON.parse(w.lines[0]).warnings).toBeUndefined();
    expect(w.f.calls.filter((c) => c.method === "POST" && /pipelines\/9\/runs/.test(c.url)).at(-1)!.body.templateParameters).toEqual({ workspace: "feature_12", environment: "dev" });
  });

  it("a run since-green did not flag: no warning", async () => {
    const w = world([queue, ...sinceGreen()]);
    expect(await main(["pipeline", "run-again", "--run", "50"], w.ctx, commands)).toBe(0);
    expect(w.errs).toEqual([]);
  });
});
