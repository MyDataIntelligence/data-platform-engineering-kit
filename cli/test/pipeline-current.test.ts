import { describe, expect, it } from "vitest";
import { main, commands } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";
import { repoClient } from "../src/lib/context.js";
import { getPr } from "../src/lib/ado.js";
import { selectBuilds, runCommit, type PipelinePr } from "../src/lib/pipeline.js";

const HEAD = "2".repeat(40);
const BEFORE = "1".repeat(40);
const MERGE = "3".repeat(40);
const OLD_MERGE = "4".repeat(40);
const BRANCH = "refs/heads/feature/5-export";
const PR_REF = "refs/pull/5/merge";
const PR = {
  pullRequestId: 5, status: "active", sourceRefName: BRANCH, targetRefName: "refs/heads/main",
  lastMergeSourceCommit: { commitId: HEAD }, lastMergeCommit: { commitId: MERGE },
  repository: { id: "repo-1", name: "test-repo", project: { id: "project-1" } },
};
function build(id: number, version: string, extra: object = {}) {
  return { id, status: "completed", result: "succeeded", sourceBranch: PR_REF, sourceVersion: version,
    repository: { id: "repo-1", name: "test-repo" }, definition: { id: 1, name: "CI" }, ...extra };
}
function world(seq: object[][], policies: object[] = [], extra: Route[] = []) {
  let polls = 0;
  let now = 0;
  const f = fakeFetch([
    ...extra,
    { match: /pullrequests\/5\?/, respond: () => ({ body: PR }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: BRANCH, objectId: HEAD }] } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: seq[Math.min(polls++, seq.length - 1)] } }) },
    { match: new RegExp("commits/" + OLD_MERGE), respond: () => ({ body: { parents: ["a".repeat(40), BEFORE] } }) },
    { match: new RegExp("commits/" + MERGE), respond: () => ({ body: { parents: ["b".repeat(40), HEAD] } }) },
    { match: /repositories\/test-repo\?/, respond: () => ({ body: PR.repository }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: policies } }) },
    { match: /build\/builds\/\d+\/timeline/, respond: () => ({ body: { records: [] } }) },
  ]);
  const c = ctxFor(makeRepo().dir, f.fn);
  c.ctx.now = () => now;
  c.ctx.sleep = async ms => { now += ms; };
  c.ctx.env.DPEK_ADO_CACHE = "0";
  return { ...c, f, polls: () => polls };
}
const policy = (status: string, buildId?: number, extra: object = {}) => ({ evaluationId: "e1", status, configuration: { isBlocking: true, type: { displayName: "Build" }, settings: { displayName: "CI" } }, context: { buildId, ...extra } });
const status = (w: ReturnType<typeof world>) => main(["pipeline", "status", "--pr", "5", "--json"], w.ctx, commands);
const follow = (w: ReturnType<typeof world>) => main(["pipeline", "follow", "--pr", "5", "--timeout", "2m"], w.ctx, commands);

describe("current branch / PR pipeline monitoring", () => {
  it.each(["runs", "status", "follow"])("reads %s in the linked project, never changes that PR", async (operation) => {
    const w = world([[build(2, MERGE)]], [policy("approved", 2)]);
    const link = "https://dev.azure.com/ferron-test/test-project-two/_git/test-repo/pullrequest/5?view=files";
    expect(await main(["pipeline", operation, "--pr", link], w.ctx, commands)).toBe(0);
    expect(w.f.calls.length).toBeGreaterThan(1);
    expect(w.f.calls.every(c => c.method === "GET" && c.url.includes("/test-project-two/"))).toBe(true);
    expect(w.f.calls.some(c => c.url.includes("/repositories/test-repo/pullrequests/5?"))).toBe(true);
  });

  it("never falls back to the local repository for a link without a repository", async () => {
    const w = world([[build(2, MERGE)]]);
    const incomplete = "https://dev.azure.com/ferron-test/test-project/pullrequest/5";
    expect(await main(["pipeline", "status", "--pr", incomplete], w.ctx, commands)).not.toBe(0);
    expect(w.f.calls).toHaveLength(0);
  });

  it("never reports success for stale PR merge SHA", async () => {
    const w = world([[build(1, OLD_MERGE)]]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).not.toMatchObject({ state: "succeeded" });
    w.lines.length = 0;
    expect(await follow(w)).not.toBe(0);
    expect(w.lines.join("\n")).not.toContain("finished green");
  });

  it("does not end green when a second build policy is queued without a listed run", async () => {
    const w = world([[build(2, MERGE)]], [policy("queued")]);
    expect(await follow(w)).not.toBe(0);
    expect(w.lines.join("\n")).not.toContain("finished green");
  });

  it("excludes other repository rows from a project-scoped branch listing", async () => {
    const foreign = build(8, HEAD, { sourceBranch: BRANCH, repository: { id: "other", name: "other-repo" } });
    const w = world([[foreign]], [], [{ match: /build\/builds\?/, respond: () => ({ body: { value: [foreign] } }) }]);
    await main(["pipeline", "status", "--branch", BRANCH, "--json"], w.ctx, commands);
    expect(JSON.parse(w.lines.join("\n")).some((b: { state: string }) => b.state === "succeeded")).toBe(false);
  });

  it("accepts a current completed merge SHA even if policy lags for exactly its completed build id", async () => {
    const w = world([[build(2, MERGE)]], [policy("running", 2)]);
    expect(await follow(w)).toBe(0);
    expect(w.lines.join("\n")).toContain("finished green");
  });
  it("does not mistake an older merge against a different target for the current merge when the source SHA is identical", async () => {
    const w = world([[build(1, OLD_MERGE)]], [], [
      { match: new RegExp("commits/" + OLD_MERGE), respond: () => ({ body: { parents: ["a".repeat(40), HEAD] } }) },
    ]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "stale", runState: "succeeded", freshness: "earlier", commit: HEAD, head: HEAD, merge: OLD_MERGE, prMerge: MERGE });
    expect(await follow(w)).toBe(1);
    expect(w.lines.join("\n")).not.toContain("finished green");
  });

  it("verifies the target parent when the PR only supplies source and target commits", async () => {
    const w = world([[build(1, OLD_MERGE)]], [], [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...PR, lastMergeCommit: undefined, lastMergeTargetCommit: { commitId: "b".repeat(40) } } }) },
      { match: /\/refs\?/, respond: c => ({ body: { value: new URL(c.url).searchParams.get("filter") === "heads/main" ? [{ name: "refs/heads/main", objectId: "b".repeat(40) }] : [{ name: BRANCH, objectId: HEAD }] } }) },
      { match: new RegExp("commits/" + OLD_MERGE), respond: () => ({ body: { parents: ["a".repeat(40), HEAD] } }) },
    ]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "stale", freshness: "earlier" });
    expect(w.f.calls.filter(c => c.url.includes("/commits/"))).toHaveLength(1);
  });

  it("does not accept an exact old PR merge when its target ref has already moved", async () => {
    const oldTarget = "a".repeat(40), target = "b".repeat(40);
    const w = world([[build(2, MERGE)]], [policy("approved", 2)], [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...PR, lastMergeTargetCommit: { commitId: oldTarget } } }) },
      { match: /\/refs\?/, respond: c => ({ body: { value: new URL(c.url).searchParams.get("filter") === "heads/main"
        ? [{ name: "refs/heads/main", objectId: target }] : [{ name: BRANCH, objectId: HEAD }] } }) },
    ]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "stale", target, mergeTarget: oldTarget });
    expect(w.f.calls.filter(c => /\/refs\?/.test(c.url)).map(c => new URL(c.url).searchParams.get("filter")).sort())
      .toEqual(["heads/feature/5-export", "heads/main"]);
    expect(await follow(w)).not.toBe(0);
    expect(w.lines.join("\n")).not.toContain("finished green");
  });

  it("checks both exact refs when source and target are current without another merge-parent request", async () => {
    const target = "b".repeat(40);
    const w = world([[build(2, MERGE)]], [policy("approved", 2)], [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...PR, lastMergeTargetCommit: { commitId: target } } }) },
      { match: /\/refs\?/, respond: c => ({ body: { value: new URL(c.url).searchParams.get("filter") === "heads/main"
        ? [{ name: "refs/heads/main", objectId: target }] : [{ name: BRANCH, objectId: HEAD }] } }) },
    ]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "succeeded", target, mergeTarget: target });
    expect(w.f.calls.filter(c => /\/refs\?/.test(c.url))).toHaveLength(2);
    expect(w.f.calls.filter(c => c.url.includes("/commits/"))).toHaveLength(0);
  });

  it("does not issue the target ref request if the source ref cannot be verified", async () => {
    const w = world([[build(2, MERGE)]], [], [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...PR, lastMergeTargetCommit: { commitId: "b".repeat(40) } } }) },
      { match: /\/refs\?/, respond: () => ({ status: 404 }) },
    ]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "unknown" });
    expect(w.f.calls.filter(c => /\/refs\?/.test(c.url))).toHaveLength(1);
  });

  it("a closed PR is not a current green pipeline target", async () => {
    const w = world([[build(2, MERGE)]], [], [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...PR, status: "completed" } }) },
    ]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "closed", prStatus: "completed", runState: "succeeded" });
    expect(await follow(w)).not.toBe(0);
    expect(w.lines.join("\n")).not.toContain("finished green");
    expect(w.f.calls.filter(c => /\/refs\?/.test(c.url))).toHaveLength(0);
  });

  it("does not treat invalid ref and source SHA strings as a verified branch result", async () => {
    const malformed = "not-a-commit";
    const w = world([[build(2, malformed, { sourceBranch: BRANCH })]], [], [
      { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: BRANCH, objectId: malformed }] } }) },
    ]);
    await main(["pipeline", "status", "--branch", BRANCH, "--json"], w.ctx, commands);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "unknown", runState: "succeeded" });
  });

  it("does not let a trigger override a conflicting source on the exact PR merge", async () => {
    const w = world([[build(2, MERGE, { triggerInfo: { "pr.sourceSha": HEAD } })]], [], [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...PR, lastMergeSourceCommit: { commitId: BEFORE } } }) },
    ]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "stale", commit: BEFORE, head: HEAD });
    expect(await follow(w)).not.toBe(0);
    expect(w.lines.join("\n")).not.toContain("finished green");
  });

  it("verifies the source parent as well as the target when the trigger contradicts the actual merge", async () => {
    const target = "a".repeat(40);
    const w = world([[build(2, OLD_MERGE, { triggerInfo: { "pr.sourceSha": HEAD } })]], [], [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...PR, lastMergeCommit: undefined, lastMergeTargetCommit: { commitId: target } } }) },
      { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: BRANCH, objectId: HEAD }, { name: "refs/heads/main", objectId: target }] } }) },
    ]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "stale", commit: BEFORE });
    expect(w.f.calls.filter(c => c.url.includes("/commits/"))).toHaveLength(1);
  });

  it("checks a branch build's repository id even when the name matches, once across definitions", async () => {
    const rows = [1, 2].map(id => build(id, HEAD, {
      sourceBranch: BRANCH, definition: { id, name: "CI-" + id },
      repository: { id: "another-repository", name: PR.repository.name },
    }));
    const w = world([rows]);
    await main(["pipeline", "status", "--branch", BRANCH, "--json"], w.ctx, commands);
    expect(JSON.parse(w.lines.join("\n")).some((b: { state: string }) => b.state === "succeeded")).toBe(false);
    expect(w.f.calls.filter(c => /repositories\/test-repo\?/.test(c.url))).toHaveLength(1);
  });

  it("makes a failed repository lookup inconclusive even when the name and commit match", async () => {
    const w = world([[build(2, HEAD, { sourceBranch: BRANCH })]], [], [
      { match: /repositories\/test-repo\?/, respond: () => ({ status: 403, body: { message: "no read" } }) },
    ]);
    await main(["pipeline", "status", "--branch", BRANCH, "--json"], w.ctx, commands);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "unknown", runState: "succeeded" });
  });

  it("does not let another passing build stand for a required approval without a run id", async () => {
    const w = world([[build(2, MERGE)]], [policy("approved", 2), { ...policy("approved"), evaluationId: "e2" }]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "policyPending", policyState: "pending" });
    expect(await follow(w)).toBe(6);
    expect(w.lines.join("\n")).not.toContain("finished green");
    expect(w.lines.join("\n")).not.toContain("run undefined");
  });

  it("an optional approval or a non-applicable policy needs no verified run", async () => {
    const optional = policy("approved");
    optional.configuration.isBlocking = false;
    const w = world([[build(2, MERGE)]], [policy("approved", 2), optional, policy("notApplicable")]);
    expect(await follow(w)).toBe(0);
  });

  it("an approved required policy for another unverified build is not current green", async () => {
    const w = world([[build(2, MERGE)]], [policy("approved", 99)]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "policyPending", policyState: "pending" });
    expect(await follow(w)).toBe(6);
    expect(w.lines.join("\n")).not.toContain("finished green");
  });

  it("an unreadable branch ref cannot prove that the PR's previous observed head is still current", async () => {
    const w = world([[build(2, MERGE)]], [], [{ match: /\/refs\?/, respond: () => ({ status: 403, body: { message: "no read" } }) }]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "unknown", runState: "succeeded" });
    expect(await follow(w)).not.toBe(0);
  });

  it("waits for the new pending run of the current commit, and reports only its eventual red failure", async () => {
    const old = build(1, OLD_MERGE);
    const pending = build(2, MERGE, { status: "notStarted", result: undefined });
    const red = build(2, MERGE, { status: "completed", result: "failed" });
    const w = world([[old], [pending,old], [red,old]]);
    expect(await follow(w)).toBe(1);
    const out = w.lines.join("\n");
    expect(out).toContain("notStarted");
    expect(out).not.toContain("finished green");
    expect(w.errs.join("\n")).toContain("1 of 1 pipeline run(s) did not succeed");
    expect(w.f.calls.filter(c => /builds\/\d+\/timeline/.test(c.url)).map(c => c.url)).toEqual([expect.stringContaining("/builds/2/timeline")]);
  });

  it("keeps a second stale definition from being hidden by a current green run", async () => {
    const old = build(1, OLD_MERGE, { definition: { id: 2, name: "Lint" } });
    const w = world([[build(2, MERGE), old]], [policy("running", 9)]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))).toEqual([
      expect.objectContaining({ id: 2, state: "policyPending", freshness: "current", runState: "succeeded" }),
      expect.objectContaining({ id: 1, state: "stale", freshness: "earlier" }),
    ]);
    expect(await follow(w)).toBe(6);
    expect(w.lines.join("\n")).not.toContain("finished green");
  });

  it("selects the current build even if a newer manually rerun historical build precedes it", async () => {
    const w = world([[build(3, OLD_MERGE), build(2, MERGE)]]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))).toEqual([{ id: 2, name: "CI", state: "succeeded" }]);
  });

  it("does not silently select an older green build when a newer build's commit is unknown", async () => {
    const w = world([[build(3, "", { sourceVersion: undefined }), build(2, MERGE)]]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ id: 3, state: "unknown" });
  });

  it("recognises an annotated tag by its peeled commit and the repository identity", async () => {
    const tag = "refs/tags/v1";
    const tagBuild = build(8, HEAD, { sourceBranch: tag });
    const w = world([[tagBuild]], [], [
      { match: /\/refs\?/, respond: c => {
        const q = new URL(c.url).searchParams;
        expect(q.get("filter")).toBe("tags/v1");
        expect(q.get("peelTags")).toBe("true");
        return { body: { value: [{ name: tag, objectId: OLD_MERGE, peeledObjectId: HEAD }] } };
      } },
    ]);
    expect(await main(["pipeline", "status", "--branch", tag, "--json"], w.ctx, commands)).toBe(0);
    expect(JSON.parse(w.lines.join("\n"))).toEqual([{ id: 8, name: "CI", state: "succeeded" }]);
    expect(w.f.calls.some(c => /policy\/evaluations/.test(c.url))).toBe(false);
  });

  it("explicit --run is historical and needs no branch or PR policy reads", async () => {
    const w = world([], [], [{ match: /builds\/1\?/, respond: () => ({ body: build(1, OLD_MERGE) }) }]);
    expect(await main(["pipeline", "status", "--run", "1", "--json"], w.ctx, commands)).toBe(0);
    expect(JSON.parse(w.lines.join("\n"))).toEqual([{ id: 1, name: "CI", state: "succeeded" }]);
    expect(await main(["pipeline", "follow", "--run", "1"], w.ctx, commands)).toBe(0);
    expect(w.lines.join("\n")).toContain("finished green");
    expect(w.f.calls.every(c => /builds\/1\?/.test(c.url))).toBe(true);
  });

  it("an expired policy does not become green just because it names the completed run", async () => {
    const w = world([[build(2, MERGE)]], [policy("running", 2, { isExpired: true })]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ state: "policyBlocked", runState: "succeeded" });
    expect(await follow(w)).toBe(1);
  });

  it("a manual build already running is pending, while an optional unrequested manual policy is not", async () => {
    const manual = (status: string, blocking: boolean, buildId?: number) => ({
      ...policy(status, buildId), configuration: { isBlocking: blocking, type: { displayName: "Build" }, settings: { displayName: "manual", manualQueueOnly: true } },
    });
    const running = world([[build(2, MERGE)]], [manual("running", true, 9)]);
    expect(await follow(running)).toBe(6);
    const optional = world([[build(2, MERGE)]], [manual("queued", false)]);
    expect(await follow(optional)).toBe(0);
  });

  it("shares the already started PR promise and does not resolve an exact current merge's immutable parents", async () => {
    const w = world([[build(2, MERGE)]]);
    const { client, root } = repoClient(w.ctx);
    const pr = getPr(client, 5) as Promise<PipelinePr>;
    const [full, selected] = await Promise.all([pr, selectBuilds(client, root, { pr: "5" }, pr)]);
    expect(selected.pr).toEqual(full);
    expect(w.f.calls.filter(c => /pullrequests\/5\?/.test(c.url))).toHaveLength(1);
    expect(await follow(w)).toBe(0);
    expect(w.f.calls.filter(c => c.url.includes("/commits/"))).toHaveLength(0);
  });

  it("does not permanently cache a missing merge parent, but shares concurrent immutable successful reads", async () => {
    const retryMerge = "9".repeat(40);
    let attempts = 0;
    const w = world([], [], [
      { match: new RegExp("commits/" + retryMerge), respond: () => ++attempts === 1 ? { status: 404 } : { body: { parents: ["b".repeat(40), HEAD] } } },
    ]);
    const { client } = repoClient(w.ctx);
    const b = build(9, retryMerge);
    expect(await runCommit(client, b)).toBeUndefined();
    expect(await Promise.all([runCommit(client, b), runCommit(client, b)])).toEqual([HEAD, HEAD]);
    expect(await runCommit(client,b)).toBe(HEAD);
    expect(attempts).toBe(2);
  });

  it("reads only one immutable parent for a history of known older merge SHAs", async () => {
    const history = [build(20, OLD_MERGE), ...Array.from({ length: 10 }, (_, n) => build(19 - n, (100 + n).toString(16).padStart(40, "0")))];
    const w = world([history]);
    await status(w);
    expect(JSON.parse(w.lines.join("\n"))[0]).toMatchObject({ id: 20, state: "stale" });
    expect(w.f.calls.filter(c => c.url.includes("/commits/"))).toHaveLength(1);
  });

  it("explains a draft's absent build immediately, even when the head is not yet readable", async () => {
    const w = world([[]], [policy("queued")], [
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...PR, isDraft: true, lastMergeSourceCommit: undefined, lastMergeCommit: undefined } }) },
      { match: /\/refs\?/, respond: () => ({ status: 404 }) },
    ]);
    expect(await follow(w)).toBe(1);
    expect(w.errs.join("\n")).toContain("no pipeline run: the PR is a draft: build validation (Build (CI)) waits until it is published; next: dpek pr update --pr 5 --draft false");
    expect(w.ctx.now?.()).toBe(0);
  });

});
