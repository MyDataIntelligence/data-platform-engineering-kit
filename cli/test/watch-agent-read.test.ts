import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as policy from "../src/lib/notifyPolicy.js";
import { listEvents } from "../src/lib/open.js";
import { eventsLog, readSpecs, runDetached, startWatch, type StartOpts, type WatchSpec } from "../src/lib/watch.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const head = "2".repeat(40);
const merge = "3".repeat(40);
const legacy = "<!-- dpek:tldr -->\n> **TL;DR** Old result. Ready to merge.\n> ✅ pipeline green\n\n## Summary\n\nKeep this example.";

afterEach(() => vi.restoreAllMocks());

async function watch(parent: NodeJS.ProcessEnv, child: NodeJS.ProcessEnv, options: StartOpts) {
  const { dir } = makeRepo();
  const pr = {
    pullRequestId: 5, status: "active", description: legacy, sourceRefName: "refs/heads/topic", targetRefName: "refs/heads/main",
    lastMergeSourceCommit: { commitId: head }, lastMergeCommit: { commitId: merge },
    repository: { id: "repo-1", name: "test-repo", project: { id: "project-1" } },
  };
  const build = {
    id: 8, definition: { id: 1, name: "ci" }, repository: pr.repository, sourceBranch: "refs/pull/5/merge",
    sourceVersion: merge, status: "completed", result: "succeeded",
  };
  const { fn, calls } = fakeFetch([
    { match: /\/pullrequests\?/, respond: () => ({ body: { value: [pr] } }) },
    { match: /\/pullrequests\/5\?/, respond: () => ({ body: pr }) },
    { match: /\/pullrequests\/5\/threads/, respond: () => ({ body: { value: [] } }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: pr.sourceRefName, objectId: head }] } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [build] } }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
    { method: "PATCH", match: /\/pullrequests\/5\?/, respond: ({ body }) => {
      pr.description = body.description;
      return { body: pr };
    } },
  ]);
  const { ctx } = ctxFor(dir, fn);
  ctx.env.DPEK_ADO_CACHE = "0";
  ctx.sleep = async () => { throw new Error("unexpected second poll"); };
  const deliver = vi.spyOn(policy, "deliver").mockResolvedValue({ shown: [], held: 0, skipped: 0, failed: [] });
  let atSpawn: WatchSpec | undefined;
  const { id } = JSON.parse(startWatch({ ...ctx, env: { ...ctx.env, ...parent } }, { ...options, notify: true, json: true }, root => {
    [atSpawn] = readSpecs(root);
    return process.pid;
  }));
  // The child can read the initial file before its parent records the pid.
  expect(readSpecs(dir)).toEqual([{ ...atSpawn, pid: process.pid }]);
  await runDetached({ ...ctx, env: { ...ctx.env, ...child } }, id);
  expect(readSpecs(dir)).toEqual([]);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(listEvents(ctx.env)).toMatchObject([{ message: expect.stringContaining("ci succeeded") }]);
  expect(readFileSync(eventsLog(dir), "utf8")).toContain("ci succeeded");
  return { calls, pr };
}

describe("detached PR and branch watches", () => {
  it.each([
    { parent: { DPEK_AGENT: "custom" }, child: {}, options: { pr: "5" } },
    { parent: { OPENCODE: "1" }, child: {}, options: { branch: "topic" } },
    { parent: {}, child: { CODEX_SANDBOX: "1" }, options: { pr: "5" } },
    { parent: {}, child: {}, options: { branch: "topic", client: "Copilot" } },
  ])("only reads the snapshot when an agent requests or runs the watch (%j)", async ({ parent, child, options }) => {
    const { calls, pr } = await watch(parent, child, options);
    expect(pr.description).toBe(legacy);
    expect(calls.every(c => c.method === "GET")).toBe(true);
    expect(calls.filter(c => /\/pullrequests\/5\?/.test(c.url))).toHaveLength(1);
    expect(calls).toHaveLength(options.branch ? 6 : 5);
  });

  it.each([{}, { TERM_PROGRAM: "vscode" }, { CODEX_HOME: "configured" }])("keeps the terminal refresh with ambient settings %j", async env => {
    const { calls, pr } = await watch(env, env, { pr: "5" });
    expect(calls.filter(c => c.method === "PATCH")).toHaveLength(1);
    expect(pr.description).not.toContain("pipeline green");
    expect(pr.description).toContain("Keep this example.");
  });

  it("warns an agent when reusing an existing terminal watch without changing or duplicating it", () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const spawn = vi.fn(() => process.pid);
    const opts = { pr: "5", notify: true };
    const { id } = JSON.parse(startWatch(ctx, { ...opts, json: true }, spawn));
    const before = readSpecs(dir);
    ctx.env.DPEK_AGENT = "custom";
    const out = JSON.parse(startWatch(ctx, { ...opts, json: true }, spawn));
    expect(out).toMatchObject({ id, existing: true, note: expect.stringContaining("may update the PR description") });
    expect(startWatch(ctx, opts, spawn)).toContain(out.note);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(readSpecs(dir)).toEqual(before);
  });
});
