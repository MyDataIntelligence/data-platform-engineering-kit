import { describe, expect, it } from "vitest";
import { cachedFetch, newAdoCacheProcess } from "../src/lib/adoCache.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, type Route } from "./helpers.js";

const branch = "feature/12-topic";
const ref = `refs/heads/${branch}`;
const head = "a".repeat(40);
const target = "b".repeat(40);
const merge = "c".repeat(40);
const moved = "d".repeat(40);
const repo = { name: "test-repo", id: "11111111-1111-4111-8111-111111111111", project: { id: "22222222-2222-4222-8222-222222222222" } };
const pr = {
  pullRequestId: 42, status: "active", title: "Export", isDraft: false, description: "Test", repository: repo,
  sourceRefName: ref, targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: head },
  lastMergeCommit: { commitId: merge }, lastMergeTargetCommit: { commitId: target },
};
type Scenario = "ok" | "source" | "target" | "missing" | "policy" | "denied" | "partial" | "red" | "threads" | "retargeted" | "closed" | "switched" | "wrong-source" | "missing-owner" | "other-owner" | "owner-denied" | "fork";
function fixture(mode: Scenario) {
  const { dir } = makeRepo();
  sh(dir, ["checkout", "-b", branch]);
  let multiple = false;
  let liveHead = mode === "source" || mode === "fork" ? moved : head;
  const fork = "33333333-3333-4333-8333-333333333333";
  const needsLookup = ["missing-owner", "other-owner", "owner-denied"].includes(mode);
  const detail = needsLookup ? { ...pr, repository: { name: repo.name, project: repo.project } } : pr;
  const result = mode === "partial" ? "partiallySucceeded" : mode === "red" ? "failed" : "succeeded";
  const run = { id: 72, sourceVersion: merge, sourceBranch: "refs/pull/42/merge", repository: repo,
    definition: { id: 8, name: "CI" }, status: "completed", result };
  const routes: Route[] = [
    { match: /wit\/workitems\/12\?/, respond: () => ({ body: { id: 12, fields: { "System.Title": "Export", "System.State": "Active" } } }) },
    { match: /pullrequests\?/, respond: () => ({ body: { value: multiple ? [pr, { ...pr, pullRequestId: 43, targetRefName: "refs/heads/release" }]
      : mode === "wrong-source" ? [{ ...pr, sourceRefName: "refs/heads/another" }] : [pr] } }) },
    { match: /pullrequests\/42\?/, respond: () => ({ body:
      mode === "fork" ? { ...pr, forkSource: { name: ref, repository: { id: fork } } } :
      mode === "closed" ? { ...pr, status: "completed" } :
      mode === "retargeted" ? { ...pr, targetRefName: "refs/heads/release" } :
      mode === "switched" ? { ...pr, sourceRefName: "refs/heads/another" } : detail }) },
    { match: /git\/repositories\/test-repo\?/, respond: () => mode === "owner-denied" ? { status: 403, body: {} }
      : { body: mode === "other-owner" ? { ...repo, id: "another-repository" } : repo } },
    { match: /pullrequests\/42\/threads/, respond: () => mode === "threads" ? { status: 403, body: {} } : { body: { value: [] } } },
    { match: /pullrequests\/42\/iterations/, respond: () => ({ body: { value: [] } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [run] } }) },
    { match: /\/refs\?/, respond: ({ url }) => {
      const name = "refs/" + new URL(url).searchParams.get("filter");
      const source = name === ref;
      const objectId = source ? url.includes(fork) ? head : liveHead : mode === "target" ? moved : target;
      return { body: { value: mode === "missing" ? [] : [{ name, objectId }] } };
    } },
    { match: /policy\/evaluations/, respond: () => mode === "denied" ? { status: 403, body: {} } :
      { body: { value: mode === "policy" ? [{ evaluationId: "other", status: "queued", context: { buildId: 73 },
        configuration: { isEnabled: true, isBlocking: true, type: { displayName: "Build" } } }] : [] } } },
  ];
  const f = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(dir, f.fn);
  ctx.fetch = cachedFetch(f.fn, ctx.env);
  const read = async (command: string) => {
    lines.length = errs.length = 0;
    expect(await main([...command.split(" "), "--json"], ctx), errs.join("\n")).toBe(0);
    expect(f.calls.every(c => c.method === "GET")).toBe(true);
    return JSON.parse(lines.join("\n"));
  };
  return { read, calls: f.calls, addPr() { multiple = true; }, push() { liveHead = moved; } };
}

describe("current build in a PR summary", () => {
  it("uses one live source read per delivery observation, including the next push", async () => {
    const { read, calls, push } = fixture("ok");
    const status = "status --delivery";
    expect((await read(status)).repos[0]).toMatchObject({ remoteHead: head, checks: "green", openThreads: 0 });
    push();
    expect((await read(status)).repos[0]).toMatchObject({ remoteHead: moved, checks: "none" });
    const refs = calls.filter(c => /\/refs\?/.test(c.url)).map(c => new URL(c.url).searchParams.get("filter"));
    expect(refs).toEqual(["heads/" + branch, "heads/main", "heads/" + branch]);
    expect(calls.filter(c => /\/threads\?/.test(c.url))).toHaveLength(2);
    expect(calls.filter(c => /policy\/evaluations/.test(c.url))).toHaveLength(1);
  });

  it.each([
    ["fork", moved, null, 3], ["red", head, "red", 1], ["missing", null, "none", 2], ["target", head, "none", 2],
  ] as const)("keeps delivery scoped to the checkout when checking %s", async (mode, remoteHead, checks, count) => {
    const { read, calls } = fixture(mode);
    const row = (await read("status --delivery")).repos[0];
    expect(row).toMatchObject({ remoteHead, checks });
    if (mode === "fork") expect(row.prState).toBe("unknown");
    if (mode === "missing") expect(row.remote).toBe("unknown");
    expect(calls.filter(c => /\/refs\?/.test(c.url))).toHaveLength(count);
  });

  it.each(["retargeted", "closed", "switched", "wrong-source"] as const)("withholds a positive verdict if the selected PR does not match (%s)", async mode => {
    const { read, calls } = fixture(mode);
    const status = await read("status");
    expect(status.checks).not.toBe("green");
    expect(status.pipeline).toEqual([]);
    expect(status.warnings.join(" ")).toMatch(/revision/);
    expect(status.next).not.toMatch(/green/);
    expect(calls.some(c => /\/refs\?|policy\/evaluations/.test(c.url))).toBe(false);
  });

  it.each(["source", "target", "missing"] as const)("withholds a successful merge after a change or an unverifiable ref (%s)", async mode => {
    const { read, calls } = fixture(mode);
    const status = await read("status");
    expect(status.checks).not.toBe("green");
    expect(status.pipeline).toEqual([]);
    expect(status.warnings.join(" ")).toMatch(/revision/);
    expect(status.next).not.toMatch(/green/);
    const facts = await read("pr explain --pr 42");
    expect(facts.pipelines).toEqual([]);
    expect(facts.pipelineWarning).toMatch(/revision/);
    expect(calls.filter(c => /policy\/evaluations/.test(c.url))).toHaveLength(0);
    expect(calls.filter(c => /\/refs\?/.test(c.url))).toHaveLength(mode === "target" ? 4 : 2);
    expect(calls.some(c => /\/commits\//.test(c.url))).toBe(false);
  });

  it.each(["policy", "denied"] as const)("does not announce success when the policy is %s", async mode => {
    const { read } = fixture(mode);
    const status = await read("status");
    expect(status.checks).not.toBe("green");
    expect(status.warnings.join(" ")).toMatch(/policy|policies/);
    expect(status.done).not.toContain("pipeline green");
    expect(status.next).not.toMatch(/green/);
    expect((await read("pr explain --pr 42")).pipelineWarning).toMatch(/policy|policies/);
  });

  it("reports a partial run without claiming that the pipeline is green", async () => {
    const { read } = fixture("partial");
    const s = await read("status");
    expect(s.pipeline).toEqual([{ name: "CI", state: "partiallySucceeded" }]);
    expect(s.checks).toBe("partial");
    expect(s.next).toMatch(/partial/);
    expect(s.done).not.toContain("pipeline green");
  });

  it("never reports that there are no open threads after a failed thread read", async () => {
    const s = await fixture("threads").read("status");
    expect(s.next).not.toContain("no open threads");
    expect(s.warnings.join(" ")).toMatch(/threads/);
  });

  it("keeps the short path for a failure visible in the PR snapshot", async () => {
    const { read, calls } = fixture("red");
    expect((await read("status")).checks).toBe("red");
    expect((await read("pr explain --pr 42")).pipelines).toEqual([{ name: "CI", state: "failed" }]);
    expect(calls.some(c => /\/refs\?|policy\/evaluations/.test(c.url))).toBe(false);
  });

  it("verifies the two live refs and build policy once before advising that the PR is green", async () => {
    const { read, calls } = fixture("ok");
    expect((await read("status")).checks).toBe("green");
    expect(calls.filter(c => /\/refs\?/.test(c.url))).toHaveLength(2);
    expect(calls.filter(c => /policy\/evaluations/.test(c.url))).toHaveLength(1);
    expect((await read("pr explain --pr 42")).pipelines).toEqual([{ name: "CI", state: "succeeded" }]);
  });

  it.each(["status", "pr explain --pr 42"])("looks up an omitted PR repository id once while verifying %s", async command => {
    const { read, calls } = fixture("missing-owner");
    const result = await read(command);
    if (command === "status") expect(result.checks).toBe("green");
    else expect(result.pipelines).toEqual([{ name: "CI", state: "succeeded" }]);
    expect(calls.filter(c => /git\/repositories\/test-repo\?/.test(c.url))).toHaveLength(1);
    expect(calls.filter(c => /\/refs\?/.test(c.url))).toHaveLength(2);
    expect(calls.filter(c => /policy\/evaluations/.test(c.url))).toHaveLength(1);
  });

  it.each(["other-owner", "owner-denied"] as const)("never accepts green after a failed ownership check (%s)", async mode => {
    const { read, calls } = fixture(mode);
    const result = await read("status");
    expect(result.checks).not.toBe("green");
    expect(result.pipeline).toEqual([]);
    expect(calls.filter(c => /git\/repositories\/test-repo\?/.test(c.url))).toHaveLength(1);
    expect(calls.some(c => /\/refs\?|policy\/evaluations/.test(c.url))).toBe(false);
  });

  it("detects the newly opened second PR in a fresh process sharing the same cache", async () => {
    const { read, addPr, calls } = fixture("ok");
    expect((await read("status")).checks).toBe("green");
    const first = calls.length;
    newAdoCacheProcess();
    addPr();
    expect((await read("status")).activePrIds).toEqual([42, 43]);
    expect(calls.slice(first)).toHaveLength(1);
    expect(calls[first].url).toMatch(/pullrequests\?/);
  });
});
