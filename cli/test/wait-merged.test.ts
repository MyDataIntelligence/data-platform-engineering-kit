import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp } from "./helpers.js";

const LOCAL = "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/5";
const REMOTE = "https://dev.azure.com/other-org/other-project/_git/other-repo/pullrequest/5";

function world(response: (n: number, foreign: boolean) => Record<string, unknown>, cwd = makeRepo().dir) {
  const polls = [0, 0];
  const api = fakeFetch([{ match: /pullrequests\/5\?/, respond: ({ url }) => {
    const foreign = url.includes("/other-org/");
    const part = foreign ? "other" : "test";
    const result = response(++polls[Number(foreign)], foreign);
    if (result.http) return { status: Number(result.http), body: { message: "no access" } };
    return { body: { pullRequestId: 5, repository: { id: part, name: part + "-repo", project: { id: part + "-id", name: part + "-project" } },
      sourceRefName: "refs/heads/feature/5-export", targetRefName: "refs/heads/main", ...result } };
  } }]);
  const w = ctxFor(cwd, api.fn);
  let time = 0;
  const delays: number[] = [];
  w.ctx.now = () => time;
  w.ctx.sleep = async ms => { delays.push(ms); time += ms; };
  const wait = (...args: string[]) => main(["wait", "--until", "merged", "--json", ...args], w.ctx);
  const rows = () => w.lines.map(line => JSON.parse(line));
  return { ...w, api, delays, wait, rows, polls };
}

describe("wait --until merged", () => {
  it("observes only the requested PR, even through successful checks and a changing source revision", async () => {
    const w = world(n => ({ status: n < 3 ? "active" : "completed", mergeStatus: "succeeded", lastMergeSourceCommit: { commitId: String(n).repeat(40) } }));
    expect(await w.wait("--pr", "5", "--pr", LOCAL, "--background", "--max", "8h")).toBe(0);
    expect(w.delays).toEqual([300000, 300000]);
    expect(w.rows()).toEqual([expect.objectContaining({ done: true, failed: false, merged: true, what: "PR !5", outcome: expect.stringContaining("main") })]);
    expect(w.api.calls).toHaveLength(3);
    expect(w.api.calls.every(c => c.method === "GET" && /pullrequests\/5\?/.test(c.url))).toBe(true);
  });

  it("keeps projects with the same PR number distinct and reports abandonment as a failed outcome", async () => {
    const w = world((_, foreign) => ({ status: foreign ? "abandoned" : "completed" }));
    expect(await w.wait("--pr", "5", "--pr", REMOTE, "--all")).toBe(0);
    expect(w.rows()).toContainEqual(expect.objectContaining({ failed: true, done: true, merged: false, what: expect.stringContaining(REMOTE), outcome: expect.stringContaining("abandoned") }));
    expect(w.rows()).toContainEqual(expect.objectContaining({ failed: false, merged: true, what: "PR !5" }));
    expect(w.api.calls).toHaveLength(2);
  });

  it("respects the deadline and gives a repeatable command when the PR remains active in another project", async () => {
    const w = world(() => ({ status: "active", isDraft: true }), tmp("no-clone-"));
    expect(await w.wait("--pr", REMOTE, "--max", "37s", "--interval", "20s", "--background")).toBe(0);
    expect(w.delays).toEqual([20000, 17000]);
    const [row] = w.rows();
    expect(row).toMatchObject({ done: false, waitedSeconds: 37, state: expect.stringContaining("draft") });
    expect(row.next).toContain("--until merged");
    expect(row.next).toContain(REMOTE);
    expect(row.merged).toBeUndefined();
    expect(w.api.calls.every(c => c.method === "GET" && c.url.includes("/other-org/other-project/"))).toBe(true);
  });

  it.each([
    { status: "unknown" }, { status: "completed", pullRequestId: 6 },
    { status: "completed", repository: { name: "test-repo", project: { name: "other-project" } } },
    { status: "completed", repository: undefined }, { status: "completed", targetRefName: "refs/heads/other" },
    { status: "completed", mergeStatus: "failed" }, { http: 403 },
  ])("returns an explicit error on an unverifiable result %j", async (bad) => {
    const w = world(n => n === 1 ? { status: "active" } : bad);
    expect(await w.wait("--pr", "5", "--max", "30s")).toBe(1);
    expect(w.rows()[0]).toMatchObject({ done: false, error: expect.any(String) });
    expect(w.api.calls).toHaveLength(2);
  });

  it("never quietly skips a PR that cannot be read in a set", async () => {
    const w = world((_, foreign) => foreign ? { status: "active" } : { http: 404 });
    expect(await w.wait("--pr", "5", "--pr", REMOTE, "--all", "--max", "8h", "--background")).toBe(1);
    expect(w.rows()).toContainEqual(expect.objectContaining({ done: false, error: expect.stringContaining("PR !5") }));
    expect(w.api.calls.length).toBeLessThan(5);
  });

  it("stops a long watch at the first terminal outcome and never runs a model", async () => {
    const w = world((n, other) => ({ status: !other && n === 2 ? "completed" : "active" }));
    expect(await w.wait("--pr", "5", "--pr", REMOTE, "--first", "--max", "8h", "--background")).toBe(0);
    expect(w.rows()).toHaveLength(1);
    expect(w.rows()[0].merged).toBe(true);
    expect(w.api.calls.length).toBeLessThan(7);
  });

  it("refuses other targets or build and review flags before making a request", async () => {
    const w = world(() => ({ status: "active" }));
    for (const flags of [["--branch", "feature/test"], ["--pr", "5", "--tests"], ["--pr", "5", "--review"], ["--pr", "5", "--run", "1"], ["--pr", "5", "--after-push"]])
      expect(await w.wait(...flags)).toBe(1);
    expect(w.api.calls).toHaveLength(0);
  });
});
