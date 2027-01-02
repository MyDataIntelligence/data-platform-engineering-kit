import { expect, it } from "vitest";
import { ADO_PARALLEL } from "../src/lib/pool.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const get = (match: RegExp, body: unknown): Route => ({ match, respond: () => ({ body }) });
const deny = (match: RegExp): Route => ({ match, respond: () => ({ status: 403, body: { message: "Synthetic refusal" } }) });

async function run(routes: Route[], ...args: string[]) {
  const { dir } = makeRepo();
  const f = fakeFetch(routes);
  const c = ctxFor(dir, f.fn);
  c.ctx.env.HOME = c.ctx.env.USERPROFILE = c.ctx.env.DPEK_HOME;
  const code = await main(["pipeline", ...args], c.ctx);
  expect(f.calls.every(c => c.method === "GET")).toBe(true);
  return { code, text: c.lines.join("\n"), error: c.errs.join("\n"), calls: f.calls };
}

const build = get(/build\/builds\/12\?/, { id: 12, status: "completed", definition: { id: 3, name: "test-ci" } });
const current = (value: unknown[]) => get(/test\/runs\?.*Build%2F12/, { value });

it.each([false, true])("tests keeps readable failures and identifies the unreadable run (json %s)", async json => {
  const result = await run([
    build, current([{ id: 7, totalTests: 2, passedTests: 1 }, { id: 8, totalTests: 3, passedTests: 2 }]),
    deny(/test\/runs\/7\/results\?/),
    get(/test\/runs\/8\/results\?/, { value: [{ id: 4, testCaseTitle: "Schema check", errorMessage: "Synthetic detail" }] }),
  ], "tests", "--run", "12", "--history", "0", ...(json ? ["--json"] : []));
  expect(result).toMatchObject({ code: 1, error: expect.stringContaining("incomplete") });
  expect(result.calls).toHaveLength(4);
  if (json) expect(JSON.parse(result.text)).toMatchObject({
    complete: false, total: 5, passed: 3, failed: [expect.objectContaining({ test: "Schema check" })],
    unread: [expect.objectContaining({ build: 12, testRun: 7, reason: expect.stringContaining("403") })],
  });
  else {
    expect(result.text).toContain("5 test(s), 3 passed");
    expect(result.text).toContain("1 failure detail(s) available");
    expect(result.text).toContain("test run 7");
    expect(result.text).toContain("FAILED Schema check");
  }
});

it("tests retains current failures and suppresses history conclusions if a previous run is unreadable", async () => {
  const result = await run([
    build, current([{ id: 7, totalTests: 1, passedTests: 0 }]),
    get(/test\/runs\/7\/results\?/, { value: [{ id: 4, testCaseTitle: "Schema check" }] }),
    get(/build\/builds\?/, { value: [{ id: 11 }] }),
    get(/test\/runs\?.*Build%2F11/, { value: [{ id: 6 }] }),
    deny(/test\/runs\/6\/results\?/),
  ], "tests", "--run", "12", "--json");
  expect(result.code).toBe(1);
  const data = JSON.parse(result.text);
  expect(data).toMatchObject({
    complete: false, failed: [expect.objectContaining({ test: "Schema check" })],
    unread: [expect.objectContaining({ build: 11, testRun: 6 })],
  });
  expect(data.failed[0]).not.toHaveProperty("flaky");
});

it.each([undefined, "2026-12-01T10:00:00Z"])("tests only classifies the failure against older builds (queue time %s)", async queueTime => {
  const result = await run([
    get(/build\/builds\/12\?/, { id: 12, status: "completed", definition: { id: 3 }, queueTime }),
    current([{ id: 7, totalTests: 1, passedTests: 0 }]),
    get(/test\/runs\/7\/results\?/, { value: [{ id: 4, testCaseTitle: "Schema check" }] }),
    get(/build\/builds\?/, { value: [14, 13, 12, 11].map(id => ({ id })) }),
    get(/test\/runs\?.*Build%2F11/, { value: [{ id: 6 }] }),
    get(/test\/runs\/6\/results\?/, { value: [] }),
  ], "tests", "--run", "12", "--history", "3", "--json");
  expect(result.code, result.error).toBe(0);
  expect(JSON.parse(result.text).failed).toEqual([expect.objectContaining({ test: "Schema check", flaky: "new" })]);
  const history = result.calls.find(c => /build\/builds\?/.test(c.url))!;
  expect(new URL(history.url).searchParams.get("maxTime")).toBe(queueTime ?? null);
  expect(result.calls).toHaveLength(6);
});

it("reads test history within the configured limit and reports partial results in build and test-run order", async () => {
  const { dir } = makeRepo();
  const f = fakeFetch([
    build, current([{ id: 7, totalTests: 1, passedTests: 0 }]),
    get(/test\/runs\/7\/results\?/, { value: [{ id: 4, testCaseTitle: "Schema check" }] }),
    get(/build\/builds\?/, { value: [12, 11, 10, 9, 8].map(id => ({ id })) }),
    get(/test\/runs\?.*Build%2F11/, { value: [{ id: 6 }, { id: 5 }] }),
    deny(/test\/runs\/6\/results\?/),
    get(/test\/runs\/5\/results\?/, {}),
    deny(/test\/runs\?.*Build%2F10/),
    get(/test\/runs\?.*Build%2F9/, { value: [{ id: 4 }] }),
    get(/test\/runs\/4\/results\?/, { value: [{ id: 3, testCaseTitle: "Schema check" }] }),
  ]);
  let active = 0, peak = 0;
  const finished: number[] = [];
  const { ctx, lines, errs } = ctxFor(dir, async (...args) => {
    const id = Number(String(args[0]).match(/test\/runs\?.*Build%2F(\d+)/)?.[1]);
    if (!id || id === 12) return f.fn(...args);
    peak = Math.max(peak, ++active);
    // Let the later refusal finish first whenever concurrent reads are enabled.
    await new Promise<void>(resolve => setImmediate(resolve));
    if (id === 11) await new Promise<void>(resolve => setImmediate(resolve));
    const reply = await f.fn(...args);
    finished.push(id);
    active--;
    return reply;
  });
  ctx.env.HOME = ctx.env.USERPROFILE = ctx.env.DPEK_HOME;
  ctx.env.DPEK_ADO_CACHE = "0";
  expect(await main(["pipeline", "tests", "--run", "12", "--history", "3", "--json"], ctx)).toBe(1);
  expect(errs.join("\n")).toContain("incomplete");
  expect(peak).toBe(Math.min(ADO_PARALLEL, 3));
  expect(finished[0]).toBe(ADO_PARALLEL === 1 ? 11 : 10);
  expect([...finished].sort((a, b) => b - a)).toEqual([11, 10, 9]);
  expect(f.calls.every(c => c.method === "GET")).toBe(true);
  expect(f.calls).toHaveLength(10);
  const data = JSON.parse(lines.join("\n"));
  expect(data).toMatchObject({
    complete: false, failed: [{ test: "Schema check" }],
    unread: [
      { build: 11, testRun: 6, reason: "HTTP 403" },
      { build: 11, testRun: 5, reason: "response unavailable or invalid" },
      { build: 10, reason: "HTTP 403" },
    ],
  });
  expect(data.failed[0]).not.toHaveProperty("flaky");
});

const def = (id: number, name: string) => ({
  id, name, repository: { id: "test-repo", type: "TfsGit" }, process: { yamlFilename: `/ci-${id}.yml` },
});
const schedules = get(/build\/definitions\?/, { value: [def(3, "missing"), def(4, "good"), def(5, "invalid")] });

it.each([false, true])("schedule list distinguishes denied or broken YAML from no schedule (json %s)", async json => {
  const result = await run([
    schedules,
    deny(/repositories\/test-repo\/items\?.*ci-3/),
    { match: /repositories\/test-repo\/items\?.*ci-4/, respond: () => ({ text: "schedules:\n- cron: '0 3 * * *'\n" }) },
    { match: /repositories\/test-repo\/items\?.*ci-5/, respond: () => ({ text: "schedules: [" }) },
  ], "schedule", "list", ...(json ? ["--json"] : []));
  expect(result).toMatchObject({ code: 1, error: expect.stringContaining("incomplete") });
  expect(result.calls).toHaveLength(4);
  if (json) expect(JSON.parse(result.text)).toMatchObject({
    complete: false,
    schedules: [{ id: 4, pipeline: "good", source: "yaml", schedule: "0 3 * * *" }],
    unread: [expect.objectContaining({ id: 3, reason: expect.stringContaining("403") }), expect.objectContaining({ id: 5 })],
  });
  else {
    expect(result.text).toContain("0 3 * * *");
    expect(result.text).toContain("missing");
    expect(result.text).toContain("invalid");
    expect(result.text).not.toContain("no scheduled pipelines");
  }
});

it("keeps the existing successful empty schedule shape for a fully readable scope", async () => {
  const result = await run([
    get(/build\/definitions\?/, { value: [def(4, "good")] }),
    { match: /repositories\/test-repo\/items\?/, respond: () => ({ text: "trigger: none\n" }) },
  ], "schedule", "list", "--json");
  expect(result).toMatchObject({ code: 0, text: "[]", error: "" });
});

it("reports a missing results collection as unknown rather than no failed details", async () => {
  const result = await run([
    build, current([{ id: 7, totalTests: 2, passedTests: 1 }]),
    get(/test\/runs\/7\/results\?/, {}),
  ], "tests", "--run", "12", "--json");
  expect(result).toMatchObject({ code: 1, error: expect.stringContaining("incomplete") });
  expect(JSON.parse(result.text)).toMatchObject({
    complete: false, total: 2, passed: 1, failed: [], unread: [{ build: 12, testRun: 7, reason: "response unavailable or invalid" }],
  });
});

it("retains a known classic schedule for a pipeline whose YAML is unreadable", async () => {
  const result = await run([
    get(/build\/definitions\?/, { value: [
      { ...def(3, "missing"), triggers: [{ triggerType: "schedule", schedules: [{ daysToBuild: "Monday" }] }] },
      def(4, "different"),
    ] }),
    deny(/repositories\/test-repo\/items\?.*ci-3/),
  ], "schedule", "list", "--filter", "missing", "--json");
  expect(result.code).toBe(1);
  expect(result.calls).toHaveLength(2);
  expect(JSON.parse(result.text)).toMatchObject({
    complete: false, schedules: [{ id: 3, source: "classic", schedule: '{"daysToBuild":"Monday"}' }],
    unread: [expect.objectContaining({ id: 3, reason: "HTTP 403" })],
  });
});
