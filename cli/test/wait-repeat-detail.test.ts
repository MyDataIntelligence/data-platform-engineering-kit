import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const head = "1".repeat(40), merge = "2".repeat(40), target = "3".repeat(40), later = "4".repeat(40);
const source = "refs/heads/topic";
const repository = { id: "repo-1", name: "test-repo", project: { id: "project-1" } };

async function wait(o: {
  delay?: number; text?: boolean; log?: boolean; background?: boolean; timeout?: boolean;
  restart?: boolean; newRun?: boolean; newMerge?: boolean; unreadable?: boolean; duplicate?: boolean;
} = {}) {
  let now = 0, polls = 0, slept = 0;
  const observed: string[] = [];
  const revision = () => o.newMerge && polls >= 3 ? later : merge;
  const f = fakeFetch([
    { match: /pullrequests\/5\?/, respond: () => {
      polls++;
      return { body: {
        pullRequestId: 5, status: "active", repository, sourceRefName: source, targetRefName: "refs/heads/main",
        lastMergeSourceCommit: { commitId: head }, lastMergeTargetCommit: { commitId: target }, lastMergeCommit: { commitId: revision() },
      } };
    } },
    { match: /build\/builds\?/, respond: () => {
      const failed = polls >= 2 && !(o.restart && polls === 3);
      const finished = !o.timeout && polls >= (o.restart ? 4 : 3);
      const run = { repository, sourceBranch: "refs/pull/5/merge", sourceVersion: revision() };
      return { body: { value: [
        ...(o.duplicate && polls === 2 ? [{ ...run, id: 8, definition: { id: 3, name: "Other" }, status: "inProgress" }] : []),
        { ...run, id: o.newRun && polls >= 3 ? 9 : 8, definition: { id: 1, name: "CI" },
          status: failed ? "completed" : "inProgress", result: failed ? "failed" : undefined },
        { ...run, id: 10, definition: { id: 2, name: "Package" },
          status: finished ? "completed" : "inProgress", result: finished ? "succeeded" : undefined },
      ] } };
    } },
    { match: /\/refs\?/, respond: c => ({ body: { value: new URL(c.url).searchParams.get("filter") === "heads/main"
      ? [{ name: "refs/heads/main", objectId: target }] : [{ name: source, objectId: head }] } }) },
    { match: /build\/builds\/[89]\/timeline\?/, respond: c => {
      observed.push(`timeline:${polls}:${new URL(c.url).pathname.split("/").at(-2)}`);
      if (o.unreadable && polls === 2) return { status: 404 };
      return { body: { records: [
        { id: "stage", type: "Stage", name: "Build" },
        { id: "step", parentId: "stage", type: "Task", result: "failed", name: `Step ${polls}`, log: { id: polls } },
      ] } };
    } },
    { match: /pullrequests\/5\/threads/, respond: () => {
      observed.push(`threads:${polls}`);
      return { body: { value: polls < 3 ? [] : [
        { id: 7, status: "active", comments: [{ id: 1, content: "Check retry behavior", author: { displayName: "Reviewer" } }] },
      ] } };
    } },
    { match: /build\/builds\/8\/logs\/3\?/, respond: () => ({ text: "ERROR final log\n" }) },
  ]);
  const { ctx, lines, errs } = ctxFor(makeRepo().dir, async (input, init) => {
    now += o.delay ?? 0;
    return f.fn(input, init);
  });
  ctx.env.DPEK_ADO_CACHE = "0";
  ctx.now = () => now;
  ctx.sleep = async ms => { now += ms; slept += ms; };
  const exit = await main(["wait", "--pr", "5", "--review", "--max", "30s", "--interval", "10s",
    ...(o.log ? ["--failed-log"] : []), ...(o.background ? ["--background"] : []), ...(o.text ? [] : ["--json"])], ctx);
  const count = (path: RegExp) => f.calls.filter(c => path.test(c.url)).length;
  const counts = {
    requests: f.calls.length, pr: count(/pullrequests\/5\?/), builds: count(/build\/builds\?/), refs: count(/\/refs\?/),
    timelines: count(/\/timeline\?/), threads: count(/\/threads\?/), logs: count(/\/logs\//), writes: f.calls.filter(c => c.method !== "GET").length,
  };
  if (process.env.DPEK_WAIT_COUNTS === "1") console.log("wait " + JSON.stringify({
    scenario: o, ...counts, exit, slept, now, observed,
    allOutputHash: createHash("sha256").update(JSON.stringify([lines, errs])).digest("hex"),
  }));
  expect(exit).toBe(0);
  expect(counts.writes).toBe(0);
  expect([counts.pr, counts.builds, counts.refs, counts.threads]).toEqual([polls, polls, 2 * polls, polls]);
  return { counts, observed, text: lines.join("\n"), info: o.text ? undefined : JSON.parse(lines.at(-1)!) };
}

describe("wait --review while another build is running", () => {
  it.each([0, 25])("keeps the first failure and the final feedback with %i ms per request", async delay => {
    const w = await wait({ delay });
    expect(w.info).toMatchObject({
      done: true, failed: true, outcome: "PR !5: CI #8 finished: failed in Build / Step 2 (commit 1111111); " +
        "PR !5: Package #10 finished: succeeded (commit 1111111); PR !5: 1 new comment(s)",
      review: { head, merge, pipeline: "failed", open: 1, threads: [{ threadId: 7, text: "Check retry behavior" }],
        runs: [{ id: 8, state: "failed" }, { id: 10, state: "succeeded" }] },
    });
    expect(w.info.review.failedLog).toBeUndefined();
    expect(w.counts).toEqual({ requests: 16, pr: 3, builds: 3, refs: 6, timelines: 1, threads: 3, logs: 0, writes: 0 });
    expect(w.observed).toEqual(["threads:1", "timeline:2:8", "threads:2", "threads:3"]);
  });

  it("preserves the visible failure step and late feedback in text", async () => {
    const w = await wait({ text: true });
    expect(w.text).toContain("finished: failed in Build / Step 2");
    expect(w.text).toContain("Check retry behavior");
    expect(w.text).toContain("pipeline failed");
    expect(w.counts.timelines).toBe(1);
  });

  it("keeps polling for feedback and reports the unfinished build at timeout", async () => {
    const w = await wait({ timeout: true });
    expect(w.info).toMatchObject({ done: false, state: "Package run 10 inProgress", review: { pipeline: "failed", open: 1 } });
    expect(w.observed).toEqual(["threads:1", "timeline:2:8", "threads:2", "threads:3", "threads:4"]);
  });

  it("checks a new attempt of the same run and a replacement run", async () => {
    const restart = await wait({ restart: true });
    expect(restart.info.outcome).toContain("CI #8 finished: failed in Build / Step 4");
    const next = await wait({ newRun: true });
    expect(next.info.outcome).toContain("CI #9 finished: failed in Build / Step 3");
  });

  it.each([{ newMerge: true }, { unreadable: true }, { background: true }, { duplicate: true }])("still checks details with %j", async o => {
    const w = await wait(o);
    expect(w.observed).toEqual(["threads:1", "timeline:2:8", "threads:2", "timeline:3:8", "threads:3"]);
    expect(w.info).toMatchObject({ done: true, failed: true, review: { pipeline: "failed", merge: o.newMerge ? later : merge } });
    if (o.unreadable) expect(w.info.outcome).not.toContain("Step");
    if (o.duplicate) expect(w.info.outcome).toContain("CI #8 finished: failed in Build / Step 3");
  });

  it("uses the last timeline for an explicitly requested failed log", async () => {
    const w = await wait({ log: true });
    expect(w.info.outcome).toContain("CI #8 finished: failed in Build / Step 2");
    expect(w.info.review.failedLog).toMatchObject({ run: 8, log: 3, text: expect.stringContaining("ERROR final log") });
    expect(w.counts).toMatchObject({ timelines: 2, logs: 1 });
  });
});
