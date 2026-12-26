import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const run = 77;
const runPath = `/build/builds/${run}`;
const detail = new RegExp(`${runPath}\\?`);
const timeline = new RegExp(`${runPath}/timeline`);
const records = [
  { id: "job", type: "Job", name: "Checks", state: "inProgress" },
  { id: "test", type: "Task", name: "Unit tests", state: "inProgress", parentId: "job" },
];

function setup(initial: string, foreign: boolean, last?: "terminal" | "network" | "wrong-id") {
  const { dir } = makeRepo();
  let t = 0;
  let status = initial;
  const calls: { route: "detail" | "timeline"; at: number }[] = [];
  const f = fakeFetch([
    { match: timeline, respond: () => (calls.push({ route: "timeline", at: t }), { body: { records } }) },
    { match: detail, respond: () => {
      const finalPoll = t === 60_000 && !calls.some((c) => c.route === "detail" && c.at === t);
      calls.push({ route: "detail", at: t });
      if (finalPoll && last === "network") throw new TypeError("fetch failed", { cause: Object.assign(new Error("synthetic outage"), { code: "ENOTFOUND" }) });
      const observed = finalPoll && last === "terminal" ? "completed" : status;
      return { body: { id: finalPoll && last === "wrong-id" ? run + 1 : run, status: observed, result: observed === "completed" ? "succeeded" : undefined, definition: { name: "ci" } } };
    } },
  ]);
  const c = ctxFor(dir, f.fn);
  c.ctx.now = () => t;
  c.ctx.sleep = async (ms) => void (t += ms);
  const ref = foreign ? `https://dev.azure.com/another-org/other-project/_build/results?buildId=${run}` : String(run);
  return { ...c, f, calls, ref, setStatus: (value: string) => (status = value) };
}

describe("explicit run wait timeout uses its last poll for the phase", () => {
  it.each([
    { name: "queued", status: "notStarted", foreign: false, state: "queued: waiting for an agent, nothing runs yet (tests not started)", timelines: 0 },
    { name: "running", status: "inProgress", foreign: false, state: "tests running: Unit tests", timelines: 1 },
    { name: "foreign project", status: "inProgress", foreign: true, state: "tests running: Unit tests", timelines: 1 },
  ])("$name: one detail observation per poll, with the same phase", async ({ name, status, foreign, state, timelines }) => {
    const s = setup(status, foreign);
    const args = ["wait", "--run", s.ref, "--max", "1m", "--json"];
    const code = await main(args, s.ctx);
    const answer = JSON.parse(s.lines[0]);
    if (process.env.DPEK_TEST_TRACE === "1") console.log(JSON.stringify({ name, code, calls: s.calls, answer }));
    expect(code).toBe(0);
    expect(answer).toMatchObject({ what: `run ${run}`, done: false, state });
    expect(s.errs).toEqual([]);
    expect(s.f.calls.map((c) => c.method)).toEqual(s.calls.map(() => "GET"));
    if (foreign) expect(s.f.calls.every((c) => c.url.includes("another-org/other-project/_apis"))).toBe(true);
    expect(s.calls.filter((c) => c.route === "timeline")).toHaveLength(timelines);
    expect(s.calls.filter((c) => c.route === "detail").map((c) => c.at)).toEqual([0, 15_000, 30_000, 45_000, 60_000]);
    // The following CLI command makes a new live read and can show a terminal result.
    s.setStatus("completed");
    s.calls.length = 0;
    s.lines.length = 0;
    expect(await main(args, s.ctx)).toBe(0);
    expect(JSON.parse(s.lines[0])).toMatchObject({ done: true, failed: false });
    expect(s.calls).toEqual([{ route: "detail", at: 60_000 }]);
  });

  it.each(["terminal", "network", "wrong-id"] as const)("the final poll preserves %s semantics", async (name) => {
    const s = setup("inProgress", false, name);
    const code = await main(["wait", "--run", s.ref, "--max", "1m", "--json"], s.ctx);
    const answer = JSON.parse(s.lines[0]);
    if (process.env.DPEK_TEST_TRACE === "1") console.log(JSON.stringify({ name, code, calls: s.calls, answer }));
    expect(code).toBe(0);
    if (name === "terminal") expect(answer).toMatchObject({ done: true, failed: false });
    if (name === "network") expect(answer).toMatchObject({ done: false, state: expect.stringContaining("not read at the last look") });
    if (name === "wrong-id") expect(answer).toMatchObject({ done: false, state: "tests running: Unit tests" });
    expect(s.calls.filter((c) => c.route === "detail" && c.at === 60_000)).toHaveLength(name === "wrong-id" ? 2 : 1);
    expect(s.calls.filter((c) => c.route === "timeline")).toHaveLength(name === "wrong-id" ? 1 : 0);
  });
});
