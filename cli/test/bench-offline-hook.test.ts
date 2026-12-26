import { describe, expect, it } from "vitest";
import { BRANCH, dispatch, initialState, OLD_MERGE } from "../scripts/bench-offline/fixture.mjs";
import { checkHookStep } from "../scripts/bench-offline/hook.mjs";

const head = "b".repeat(40);
const state = () => initialState("hook-watch", { current: head, main: "a".repeat(40) });
const success = `Pipeline for ${BRANCH} (commit bbbbbbb): Succeeded.`;
const request = (route: string, method = "GET") => ({ kind: "request", route, method, status: 200, start: 1, end: 2, pid: 1 });
const step = (label: string, status: number, events: ReturnType<typeof request>[], stderrBytes = 0) =>
  ({ label, status, events, stdoutBytes: 0, stderrBytes, wallMs: 42 });
const readRoutes = ["pr-list", "pr", "builds", "source-ref", "target-ref", "policies"];

describe("offline hook-watch benchmark", () => {
  it("requires the verified revision and merge reads for the positive case", () => {
    const before = state();
    const good = step("single-pr", 2, readRoutes.map(route => request(route)), success.length);
    const check = (probe = good, report = success, after = before, lease = false) =>
      checkHookStep(probe, head, report, before, after, lease);
    expect(Object.values(check()).every(Boolean)).toBe(true);
    expect(check(good, success.replace("bbbbbbb", "aaaaaaa")).correctReport).toBe(false);
    expect(check({ ...good, events: good.events.filter(e => e.route !== "target-ref") }).expectedReads).toBe(false);
    expect(check({ ...good, events: [...good.events, request("threads")] }).expectedReads).toBe(false);
    expect(check({ ...good, events: [...good.events, request("pr-patch", "PATCH")] }).readOnly).toBe(false);
    const replaced = structuredClone(before);
    replaced.prs[0].description = "Replaced without a trace";
    expect(check(good, success, replaced).readOnly).toBe(false);
    expect(check(good, success, before, true).readOnly).toBe(false);
  });

  it("requires one independent list observation for ambiguity and no reads on ignored commands", () => {
    const before = state();
    const check = (probe: ReturnType<typeof step>) => checkHookStep(probe, head, "", before, before, false);
    expect(Object.values(check(step("ambiguous-prs", 0, [request("pr-list")]))).every(Boolean)).toBe(true);
    expect(check(step("ambiguous-prs", 0, [])).expectedReads).toBe(false);
    expect(check(step("ambiguous-prs", 2, [request("pr-list"), request("builds")], success.length)))
      .toMatchObject({ expectedExit: false, correctReport: false, expectedReads: false });
    expect(check(step("other-branch", 0, [request("pr-list")])).expectedReads).toBe(false);
  });

  it("models opposite pipeline results tied to separate PR merge refs", () => {
    const before = state();
    before.prs.push({ ...before.prs[0], pullRequestId: 43, targetRefName: "refs/heads/release",
      lastMergeCommit: { commitId: OLD_MERGE } });
    const run = (id: number) => dispatch(before, "GET",
      `https://dev.azure.com/ferron-test/test-project/_apis/build/builds?branchName=refs/pull/${id}/merge`).body.value[0];
    expect(run(42)).toMatchObject({ sourceBranch: "refs/pull/42/merge", result: "succeeded" });
    expect(run(43)).toMatchObject({ sourceBranch: "refs/pull/43/merge", sourceVersion: OLD_MERGE, result: "failed" });
  });
});
