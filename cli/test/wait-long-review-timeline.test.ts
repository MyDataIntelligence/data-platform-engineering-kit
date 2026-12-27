import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const head = "1".repeat(40), merge = "2".repeat(40), target = "3".repeat(40), later = "4".repeat(40);
const source = "refs/heads/topic";
const repo = { id: "repo-1", name: "test-repo", project: { id: "project-1" } };

function world(o: { restart?: boolean; newRun?: boolean; lateFailure?: boolean; moved?: boolean; until?: "comment" | "vote" | "done"; log?: boolean; timeout?: boolean; mixed?: "settled" | "running" | "canceled"; noLog?: boolean; text?: boolean } = {}) {
  let now = 0, polls = 0;
  const observed: string[] = [];
  const f = fakeFetch([
    { match: /pullrequests\/5\?/, respond: () => {
      polls++;
      return { body: {
        pullRequestId: 5, sourceRefName: source, targetRefName: "refs/heads/main", status: "active",
        repository: repo, lastMergeSourceCommit: { commitId: head }, lastMergeTargetCommit: { commitId: target },
        lastMergeCommit: { commitId: merge },
        reviewers: [{ displayName: "Reviewer", vote: !o.timeout && o.until === "vote" && polls >= 4 ? 10 : 0 }],
      } };
    } },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [
      { id: o.newRun && polls >= 3 ? 9 : 8, repository: repo, definition: { id: 1, name: "CI" }, sourceBranch: "refs/pull/5/merge", sourceVersion: merge,
        status: o.restart && polls === 2 ? "inProgress" : "completed", result: "failed" },
      ...(o.mixed ? [{
        id: 10, repository: repo, definition: { id: 2, name: "Package" }, sourceBranch: "refs/pull/5/merge", sourceVersion: merge,
        status: o.mixed === "settled" || o.mixed === "canceled" || !o.timeout && polls >= 4 ? "completed" : "inProgress",
        result: o.mixed === "settled" ? "failed" : o.mixed === "canceled" ? "canceled" : polls < 4 ? undefined : "succeeded",
      }] : []),
    ] } }) },
    { match: /\/refs\?/, respond: c => ({ body: { value: new URL(c.url).searchParams.get("filter") === "heads/main"
      ? [{ name: "refs/heads/main", objectId: target }] : [{ name: source, objectId: o.moved && polls >= 4 ? later : head }] } }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
    { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: !o.timeout && o.until !== "vote" && polls >= 4 ? [
      { id: 7, status: "active", comments: [{ id: 1, content: "Check retry behavior", author: { displayName: "Reviewer" } }] },
    ] : [] } }) },
    { match: /build\/builds\/(?:8|9|10)\/timeline\?/, respond: c => {
      const packageRun = c.url.includes("/10/");
      observed.push(`timeline:${polls}${packageRun ? ":package" : ""}`);
      if (o.lateFailure && polls < 4) return { status: 404 };
      return { body: { records: [{ id: "job", type: "Stage", name: "Build" },
        { id: "step", parentId: "job", type: "Task", name: packageRun ? "Package step" : polls < 4 ? "Retry step" : "Current step", result: "failed", log: { id: polls < 4 ? 2 : 3 } }]
      } };
    } },
    { match: /build\/builds\/[89]\/logs\/[23]\?/, respond: c => {
      observed.push(`log:${polls}:${new URL(c.url).pathname.split("/").at(-1)}`);
      return { text: "ERROR synthetic current failure\n" };
    } },
  ]);
  const c = ctxFor(makeRepo().dir, f.fn);
  c.ctx.now = () => now;
  c.ctx.sleep = async ms => { now += ms; };
  c.ctx.env.DPEK_ADO_CACHE = "0";
  const run = async () => {
    const exit = await main(["wait", "--pr", "5", "--review", "--until", o.until ?? "comment", "--max", "35s", "--interval", "10s",
      ...(o.text ? [] : ["--json"]), ...(o.log && !o.noLog ? ["--failed-log"] : [])], c.ctx);
    const count = (path: RegExp) => f.calls.filter(call => path.test(call.url)).length;
    const writes = f.calls.filter(call => call.method !== "GET").length;
    const required = [count(/pullrequests\/5\?/), count(/\/threads\?/), count(/build\/builds\?/), count(/\/refs\?/), count(/policy\/evaluations/)];
    if (process.env[o.mixed ? "DPEK_T21_COUNTS" : "DPEK_T14_COUNTS"] === "1") console.log((o.mixed ? "T21 " : "T14 ") + JSON.stringify({
      scenario: o, polls, pr: required[0], threads: required[1], builds: required[2], refs: required[3], policy: required[4],
      timelines: observed.filter(s => s.startsWith("timeline:")).length, logs: observed.filter(s => s.startsWith("log:")).length, writes, exit,
      resultHash: createHash("sha256").update(c.lines.at(-1) ?? "").digest("hex"),
      ...(o.mixed ? { allOutputHash: createHash("sha256").update(JSON.stringify([c.lines, c.errs])).digest("hex") } : {}),
    }));
    return { info: o.text ? undefined : JSON.parse(c.lines.at(-1)!), lines: c.lines, polls, observed, writes, required };
  };
  return { run };
}

describe("long waits on a failed build", () => {
  it.each(["comment", "vote"] as const)("reads the failed timeline only to show the final log on a new %s", async until => {
    const w = await world({ log: true, until }).run();
    expect(w.info).toMatchObject({ done: true, failed: false, review: { pipeline: "failed", failedLog: { run: 8, log: 3 } } });
    expect(w.polls).toBe(4);
    expect(w.required).toEqual([4, 4, 4, 8, 0]);
    expect(w.writes).toBe(0);
    expect(w.observed).toEqual(["timeline:4", "log:4:3"]);
  });

  it("does not fetch unshown failure details or logs for a timeout", async () => {
    const w = await world({ timeout: true, log: true }).run();
    expect(w.info).toMatchObject({ done: false, review: { pipeline: "failed" } });
    expect(w.polls).toBeGreaterThanOrEqual(4);
    expect(w.required.slice(0, 3)).toEqual([w.polls, w.polls, w.polls]);
    expect(w.observed).toEqual([]);
  });

  it("reads a rerun of the same build id when it fails, then reads changed timeline evidence for the final review", async () => {
    const w = await world({ restart: true, log: true }).run();
    expect(w.info.outcome).toContain("finished: failed in Build / Retry step");
    expect(w.info.review.failedLog).toMatchObject({ run: 8, log: 3 });
    expect(w.observed).toEqual(["timeline:3", "timeline:4", "log:4:3"]);
  });

  it("fetches a new failed run when it first appears, without fetching the previous one", async () => {
    const w = await world({ newRun: true }).run();
    expect(w.info.outcome).toContain("CI #9 finished: failed in Build / Retry step");
    expect(w.info.review.runs).toEqual([{ id: 9, state: "failed" }]);
    expect(w.info.review.failedLog).toBeUndefined();
    expect(w.observed).toEqual(["timeline:3"]);
  });

  it("does not read the stable failure timeline when a new comment needs no log", async () => {
    const w = await world().run();
    expect(w.info).toMatchObject({ done: true, review: { pipeline: "failed", open: 1 } });
    expect(w.info.review.failedLog).toBeUndefined();
    expect(w.observed).toEqual([]);
  });

  it("does not cache a failed timeline read across polls", async () => {
    const w = await world({ restart: true, lateFailure: true, log: true }).run();
    expect(w.info.outcome).toContain("finished: failed");
    expect(w.info.outcome).not.toContain("Retry step");
    expect(w.info.review.failedLog).toMatchObject({ run: 8, log: 3 });
    expect(w.observed).toEqual(["timeline:3", "timeline:4", "log:4:3"]);
  });

  it("does not let previous failure evidence stand for an updated source", async () => {
    const w = await world({ moved: true, log: true }).run();
    expect(w.info).toMatchObject({ done: true, review: { head: later, pipeline: "no-current-run" } });
    expect(w.info.review.failedLog).toBeUndefined();
    expect(w.observed).toEqual([]);
  });
});

describe("wait for a PR with several current builds", () => {
  it.each([false, true])("reads the final failure once and includes late review (text=%s)", async text => {
    const w = await world({ until: "done", log: true, mixed: "running", text }).run();
    expect(w.polls).toBe(4);
    expect(w.required).toEqual([4, 4, 4, 8, 0]);
    expect(w.writes).toBe(0);
    if (text) {
      expect(w.lines.join("\n")).toContain("Check retry behavior");
      expect(w.lines.join("\n")).toContain("ERROR synthetic current failure");
    } else {
      expect(w.info).toMatchObject({ done: true, failed: true, review: { open: 1, failedLog: { run: 8, log: 3 } } });
    }
    expect(w.observed).toEqual(["timeline:4", "log:4:3"]);
  });

  it.each(["settled", "canceled"] as const)("keeps every failure detail in the initial terminal summary (%s)", async mixed => {
    const w = await world({ until: "done", log: true, mixed }).run();
    expect(w.info.outcome).toContain("CI failed in Build / Retry step");
    expect(w.info.outcome).toContain(`Package ${mixed === "settled" ? "failed" : "canceled"} in Build / Package step`);
    expect(w.observed).toEqual(["timeline:1", "timeline:1:package", "log:1:2"]);
  });

  it("reports a changed failure immediately, then fetches the latest final log", async () => {
    const w = await world({ until: "done", log: true, mixed: "running", restart: true }).run();
    expect(w.info.outcome).toContain("CI #8 finished: failed in Build / Retry step");
    expect(w.info.review.failedLog).toMatchObject({ run: 8, log: 3 });
    expect(w.observed).toEqual(["timeline:3", "timeline:4", "log:4:3"]);
  });

  it("skips unshown failure details when another current run is still running at timeout", async () => {
    const w = await world({ until: "done", log: true, mixed: "running", timeout: true }).run();
    expect(w.info).toMatchObject({ done: false, review: { pipeline: "failed" } });
    expect(w.info.review.failedLog).toBeUndefined();
    expect(w.observed).toEqual([]);
  });

  it("does not reuse a red timeline after the PR source moves", async () => {
    const w = await world({ until: "done", log: true, mixed: "running", moved: true }).run();
    expect(w.info).toMatchObject({ done: false, review: { head: later, pipeline: "no-current-run" } });
    expect(w.info.review.failedLog).toBeUndefined();
    expect(w.observed).toEqual([]);
  });
});
