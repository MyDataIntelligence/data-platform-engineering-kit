import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh } from "./helpers.js";

const head = "2".repeat(40);
const old = "1".repeat(40);
const repo = { id: "repo-1", name: "test-repo" };
const ref = "refs/heads/feature/12-review";
const command = ["hook", "watch", "--client", "opencode", "--command", "dpek commit --push"];

function build(id: number, result?: string, commit = head, name = "ci", definition = 1) {
  return { id, sourceBranch: ref, sourceVersion: commit, repository: repo,
    status: result === "running" ? "inProgress" : "completed", result, definition: { id: definition, name } };
}

function world(pages: ReturnType<typeof build>[][], heads = [head]) {
  const { dir } = makeRepo();
  sh(dir, ["switch", "-c", ref.replace("refs/heads/", "")]);
  let polls = 0;
  let time = 0;
  const f = fakeFetch([
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: ref, objectId: heads[Math.min(Math.max(0, polls - 1), heads.length - 1)] }] } }) },
    { match: /pullrequests\?/, respond: () => ({ body: { value: [] } }) },
    { match: /repositories\/test-repo\?/, respond: () => ({ body: repo }) },
    { match: /build\/builds\/\d+\/timeline/, respond: () => ({ body: { records: [
      { id: "stage", type: "Stage", name: "Build" },
      { id: "step", parentId: "stage", type: "Task", name: "Validate", result: "failed" },
    ] } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: pages[Math.min(polls++, pages.length - 1)] } }) },
  ]);
  const c = ctxFor(dir, f.fn);
  c.ctx.stdin = () => ""; // OpenCode passes the command in argv and closes stdin.
  c.ctx.now = () => time;
  c.ctx.sleep = async (ms) => { time += ms; };
  c.ctx.env.DPEK_ADO_CACHE = "0";
  return { ...c, f, polls: () => polls, timelines: () => f.calls.filter(call => call.url.includes("/timeline")).length };
}

describe("hook watch uses the last verified branch outcome", () => {
  it.each([
    ["succeeded", "Succeeded.", true],
    ["partiallySucceeded", "Partially succeeded.", false],
    ["canceled", "Canceled.", false],
    [undefined, "No verified result.", false],
    ["failed", "Failed.", false],
  ] as const)("classifies %s independently of its name", async (result, verdict, continueGoal) => {
    const w = world([[build(77, result, head, "red error")]]);
    expect(await main(command, w.ctx)).toBe(2);
    expect(w.errs.join("\n")).toContain(verdict);
    expect(w.errs.join("\n").includes("dpek goal check")).toBe(continueGoal);
    if (result === "failed") expect(w.errs.join("\n")).toContain("--run 77");
    expect(w.f.calls.every((call) => call.method === "GET")).toBe(true);
    expect(w.polls()).toBe(1);
    expect(w.timelines()).toBe(0);
  });

  it("reports the failed run without inspecting steps while another definition finishes", async () => {
    const failed = build(77, "failed");
    const pending = build(80, "running", head, "second", 2);
    const w = world([[failed, pending], [failed, pending], [failed, build(80, "succeeded", head, "second", 2)]]);
    expect(await main(command, w.ctx)).toBe(2);
    expect(w.errs.join("\n")).toContain("(commit 2222222): Failed. Inspect the failure with dpek pipeline since-green --run 77.");
    expect(w.polls()).toBe(3);
    expect(w.timelines()).toBe(0);
    expect(w.f.calls.every(call => call.method === "GET")).toBe(true);
  });

  it("still names the failed step for a user's own wait, even with --background", async () => {
    const w = world([[build(77, "failed")]]);
    expect(await main(["wait", "--branch", ref.slice("refs/heads/".length), "--background"], w.ctx)).toBe(0);
    expect(w.lines.join("\n")).toContain("Build / Validate");
    expect(w.timelines()).toBe(1);
  });

  it.each([[[]], [[build(77, "succeeded", old)]], [[build(77, "running")]]])(
    "does not wake the chat without a current terminal observation (%j)", async (builds) => {
      const w = world([builds]);
      expect(await main(command, w.ctx)).toBe(0);
      expect(w.lines).toEqual([]);
      expect(w.errs).toEqual([]);
    },
  );

  it("reports the new pushed commit independently of an earlier red event", async () => {
    const w = world([
      [build(77, "running", old), build(80, "running", old, "second", 2)],
      [build(77, "failed", old), build(80, "running", old, "second", 2)],
      [build(78, "succeeded")],
    ], [old, old, head]);
    expect(await main(command, w.ctx)).toBe(2);
    expect(w.errs.join("\n")).toContain("(commit 2222222): Succeeded.");
    expect(w.errs.join("\n")).not.toContain("1111111");
    expect(w.polls()).toBe(3);
    expect(w.timelines()).toBe(0);
  });

  it("waits for the newest listed retry of the same commit", async () => {
    const w = world([[build(78, "running"), build(77, "succeeded")], [build(78, "failed"), build(77, "succeeded")]]);
    expect(await main(command, w.ctx)).toBe(2);
    expect(w.errs.join("\n")).toContain("Failed. Inspect the failure with dpek pipeline since-green --run 78.");
    expect(w.polls()).toBe(2);
    expect(w.timelines()).toBe(0);
  });

  it.each([
    ["failed", "Failed."],
    ["partiallySucceeded", "Partially succeeded."],
    ["canceled", "Canceled."],
    [undefined, "No verified result."],
  ] as const)("does not announce success when the second definition reports %s", async (result, verdict) => {
    const w = world([[build(77, "succeeded"), build(80, result, head, "success", 2)]]);
    expect(await main(command, w.ctx)).toBe(2);
    const text = w.errs.join("\n");
    expect(text).toContain(verdict);
    expect(text).not.toContain("goal check");
    if (result === "failed") expect(text).toContain("--run 80");
    expect(w.polls()).toBe(1);
  });
});
