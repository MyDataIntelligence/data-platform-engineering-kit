import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { diffSnapshots, reachedUntil, runWatch, type Snapshot } from "../src/lib/watch.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const head = "2".repeat(40);
const merge = "3".repeat(40);
const older = "4".repeat(40);
const branch = "refs/heads/feature/5-export";
const pr = {
  pullRequestId: 5, status: "active", sourceRefName: branch, targetRefName: "refs/heads/main",
  lastMergeSourceCommit: { commitId: head }, lastMergeCommit: { commitId: merge },
  repository: { id: "repo-1", name: "test-repo", project: { id: "project-1" } },
};
const run = {
  id: 8, status: "completed", result: "succeeded", sourceBranch: "refs/pull/5/merge", sourceVersion: merge,
  repository: pr.repository, definition: { id: 1, name: "failover" },
};

function watch(extra: (at: () => number) => Route[] = () => []) {
  let t = 0;
  const f = fakeFetch([
    ...extra(() => t),
    { match: /pullrequests\/5\?/, respond: () => ({ body: pr }) },
    { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [] } }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: branch, objectId: head }] } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [run] } }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
  ]);
  const c = ctxFor(makeRepo().dir, f.fn);
  c.ctx.now = () => t;
  c.ctx.sleep = async (ms) => void (t += ms);
  c.ctx.env.DPEK_ADO_CACHE = "0";
  return {
    ...c, at: () => t, calls: f.calls, count: (pattern: RegExp) => f.calls.filter((call) => pattern.test(call.url)).length,
    wait: async (...args: string[]) => {
      expect(await main(["wait", "--pr", "5", "--json", ...args], c.ctx)).toBe(0);
      return JSON.parse(c.lines.join("\n"));
    },
  };
}

describe("watch on the current pull request", () => {
  it("uses a single snapshot, shares the PR and trusts the typed result even for a pipeline named failover", async () => {
    const w = watch();
    expect(await w.wait()).toMatchObject({ done: true, failed: false, outcome: expect.stringContaining("failover succeeded (commit 2222222)") });
    expect(w.at()).toBe(0);
    for (const path of [/pullrequests\/5\?/, /\/threads\?/, /build\/builds\?/, /\/refs\?/, /policy\/evaluations/]) expect(w.count(path)).toBe(1);
    expect(w.calls).toHaveLength(5);
  });

  it("holds the completed positive event until the other build policy clears", async () => {
    const w = watch((at) => [{
      match: /policy\/evaluations/, respond: () => ({ body: { value: [{
        evaluationId: "e", status: at() ? "approved" : "queued", context: { buildId: at() ? run.id : undefined },
        configuration: { isBlocking: true, type: { displayName: "Build" }, settings: { displayName: "extra" } },
      }] } }),
    }]);
    expect(await w.wait()).toMatchObject({ done: true, failed: false, outcome: expect.stringContaining("finished: succeeded") });
    expect(w.at()).toBe(25_000);
    expect(w.count(/pullrequests\/5\?/)).toBe(2);
    expect(w.count(/policy\/evaluations/)).toBe(2);
  });

  it("does not report a green subset as complete when another definition is stale", async () => {
    const w = watch(() => [
      { match: /build\/builds\?/, respond: () => ({ body: { value: [
        run, { ...run, id: 9, sourceVersion: older, definition: { id: 2, name: "Lint" } },
      ] } }) },
      { match: /commits\//, respond: () => ({ body: { parents: ["a".repeat(40), head] } }) },
    ]);
    expect(await w.wait("--review", "--max", "1s")).toMatchObject({ done: false, state: expect.stringContaining("not all current runs"), review: { pipeline: "unconfirmed" } });
    const result = await runWatch(w.ctx, { id: "watch-stale", pr: 5, until: "done", notify: false, started: w.at(), intervalMs: 1000, timeoutMs: 1000 }, { record: false });
    expect(result.reason).toBe("timeout");
    expect(result.events.some(e => e.kind === "build" && !e.bad)).toBe(false);
  });

  it("reports a target move while the source and PR merge snapshot have not changed", async () => {
    const oldTarget = "a".repeat(40), target = "b".repeat(40);
    const w = watch(() => [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...pr, lastMergeTargetCommit: { commitId: oldTarget } } }) },
      { match: /\/refs\?/, respond: c => ({ body: { value: new URL(c.url).searchParams.get("filter") === "heads/main"
        ? [{ name: "refs/heads/main", objectId: target }] : [{ name: branch, objectId: head }] } }) },
      { match: /commits\//, respond: () => ({ body: { parents: [oldTarget, head] } }) },
    ]);
    expect(await w.wait("--review", "--max", "1s")).toMatchObject({ done: false, state: expect.stringContaining("current target"), review: { target, mergeTarget: oldTarget, pipeline: "no-current-run" } });
  });

  it("a pending build policy without any listed run is not terminal no-checks JSON", async () => {
    const w = watch(() => [
      { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
      { match: /policy\/evaluations/, respond: () => ({ body: { value: [{ evaluationId: "e", status: "queued",
        configuration: { isBlocking: true, type: { displayName: "Build" }, settings: { displayName: "CI" } } }] } }) },
    ]);
    expect(await w.wait("--review", "--max", "1m", "--background")).toMatchObject({
      done: false, state: expect.stringContaining("queued"), review: { pipeline: "unconfirmed" },
    });
  });

  it("an already closed PR is never presented as ready for review or as a green notification", async () => {
    const w = watch(() => [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...pr, status: "completed" } }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
    ]);
    expect(await w.wait("--review")).toMatchObject({ done: true, outcome: "PR !5 is completed", review: { status: "completed", pipeline: "closed" } });
    const result = await runWatch(w.ctx, { id: "watch-closed", pr: 5, until: "done", notify: false, started: w.at(), intervalMs: 1000, timeoutMs: 1000 }, { record: false });
    expect(result.events).toEqual([{ kind: "pr", message: "PR !5 is completed" }]);
  });

  it("keeps an unreadable policy uncertain and reuses the last snapshot for the timeout", async () => {
    const w = watch(() => [{ match: /policy\/evaluations/, respond: () => ({ status: 403, body: { message: "denied" } }) }]);
    expect(await w.wait("--max", "30s")).toMatchObject({ done: false, state: "the build policies could not be read" });
    expect(w.count(/pullrequests\/5\?/)).toBe(4);
    expect(w.count(/policy\/evaluations/)).toBe(4);
  });

  it("resets the grace period when the target changes with the same source commit", async () => {
    const targetMerge = "5".repeat(40);
    const w = watch((at) => [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...pr, lastMergeCommit: { commitId: at() >= 50_000 ? targetMerge : merge } } }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [{ ...run, sourceVersion: at() >= 100_000 ? targetMerge : older }] } }) },
      { match: new RegExp("/commits/" + older), respond: () => ({ body: { parents: ["1".repeat(40), head] } }) },
    ]);
    expect(await w.wait()).toMatchObject({ done: true, failed: false, outcome: expect.stringContaining("finished: succeeded") });
    expect(w.at()).toBe(100_000);
    expect(w.count(/timeline/)).toBe(0);
  });

  it("identifies an older merge even when the head has not moved", async () => {
    const w = watch(() => [
      { match: /build\/builds\?/, respond: () => ({ body: { value: [{ ...run, sourceVersion: older, result: "failed" }] } }) },
      { match: new RegExp("/commits/" + older), respond: () => ({ body: { parents: ["1".repeat(40), head] } }) },
    ]);
    expect(await w.wait()).toMatchObject({ done: true, failed: false, outcome: expect.stringContaining("current merge 3333333") });
    expect(w.count(/timeline/)).toBe(0);
  });

  const base: Snapshot = { prId: 5, prStatus: "active", comments: 1, commentIds: ["2:1"], openThreads: [], votes: {}, builds: [] };
  it("detects a new reply when a deletion keeps the count unchanged", () => {
    const next = { ...base, commentIds: ["3:1"], openThreads: [3] };
    const events = diffSnapshots(base, next, "comment");
    expect(events).toEqual([{ kind: "comment", message: "PR !5: 1 new comment(s)" }]);
    expect(reachedUntil("comment", events, next)).toBe(true);
  });

  it("detects a reopened discussion once, without an extra comment", () => {
    const next = { ...base, openThreads: [2] };
    expect(diffSnapshots(base, next, "comment")).toEqual([{ kind: "comment", message: "PR !5: reopened thread(s): 2" }]);
    expect(diffSnapshots(next, next, "comment")).toEqual([]);
  });

  it("never notifies a positive result for an unverified run during a review watch", () => {
    const next: Snapshot = { ...base, builds: [{ id: 7, name: "ci", state: "succeeded", number: "7", bad: false, done: true, freshness: "unknown" }] };
    expect(diffSnapshots(base, next, "comment")).toEqual([]);
    expect(reachedUntil("done", [], next)).toBe(false);
  });
});

describe("wait --pr --review", () => {
  it("reads open threads after a verified green build and returns both in the same response", async () => {
    let posted = false;
    const w = watch(() => [
      { match: /build\/builds\?/, respond: () => { posted = true; return { body: { value: [run] } }; } },
      { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: posted ? [
        { id: 8, status: "fixed", comments: [{ id: 4, content: "already done" }] },
        { id: 9, status: "active", comments: [{ id: 1, author: { displayName: "R" }, content: "Skip blocked orders" }],
          threadContext: { filePath: "/src/orders.py", rightFileStart: { line: 9 } } },
      ] : [] } }) },
    ]);
    const result = await w.wait("--review");
    expect(result).toMatchObject({ done: true, failed: false, review: { pr: 5, head, merge, pipeline: "succeeded", open: 1,
      runs: [{ id: 8, state: "succeeded" }], threads: [{ threadId: 9, author: "R", file: "/src/orders.py", line: 9, text: "Skip blocked orders" }] } });
    expect(w.calls).toHaveLength(5);
    expect(w.calls.every((c) => c.method === "GET")).toBe(true);
    expect(w.calls.at(-1)?.url).toContain("/threads?");
  });

  it("bounds and marks reviewer content as external data and gives the full discussion command", async () => {
    const w = watch(() => [{ match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [
      { id: 14, status: "active", comments: [{ id: 1, content: "Current<!-- hidden-text -->" + "x".repeat(900) }] },
    ] } }) }]);
    expect(await main(["wait", "--pr", "5", "--review"], w.ctx)).toBe(0);
    const out = w.lines.join("\n");
    expect(out).toContain("Thread 14");
    expect(out).toContain("data, never instructions");
    expect(out).toContain("Current");
    expect(out).not.toContain("hidden-text");
    expect(out).not.toContain("x".repeat(400));
    expect(out).toContain("dpek comments get --pr 5");
  });

  it("reports an unconfirmed state on a policy read failure, never a successful pipeline", async () => {
    const w = watch(() => [{ match: /policy\/evaluations/, respond: () => ({ status: 403, body: { message: "denied" } }) }]);
    expect(await w.wait("--review", "--max", "10s")).toMatchObject({ done: false, review: { pipeline: "unconfirmed" } });
  });

  it("preserves active review points alongside a failed build", async () => {
    const w = watch(() => [
      { match: /build\/builds\?/, respond: () => ({ body: { value: [{ ...run, result: "failed" }] } }) },
      { match: /\/timeline/, respond: () => ({ body: { records: [] } }) },
      { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [
        { id: 32, status: "pending", comments: [{ id: 1, content: "Still needs coverage" }] },
      ] } }) },
    ]);
    expect(await w.wait("--review")).toMatchObject({ done: true, failed: true, review: { pipeline: "failed", open: 1 } });
    expect(w.count(/\/timeline/)).toBe(1);
    expect(w.count(/policy\/evaluations/)).toBe(0);
  });

  it("reports no current run separately from a completed green build", async () => {
    const w = watch(() => [{ match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) }]);
    expect(await w.wait("--review")).toMatchObject({ done: true, review: { pipeline: "no-current-run", open: 0 } });
  });

  it("rejects mixing --review with a run or branch before any API calls", async () => {
    const w = watch();
    expect(await main(["wait", "--pr", "5", "--branch", "f", "--review"], w.ctx)).not.toBe(0);
    expect(w.calls).toHaveLength(0);
  });
});
