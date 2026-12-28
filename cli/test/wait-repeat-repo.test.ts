import { describe, expect, it } from "vitest";
import { cachedFetch, newAdoCacheProcess } from "../src/lib/adoCache.js";
import { repoClient } from "../src/lib/context.js";
import { selectBuilds, summaryBuilds } from "../src/lib/pipeline.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const head = "1".repeat(40), merge = "2".repeat(40);
const branch = "refs/heads/topic";
const repo = { name: "test-repo", id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" };
const project = { name: "test-project", id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" };
const pr = {
  pullRequestId: 5, status: "active", sourceRefName: branch, targetRefName: "refs/heads/main",
  lastMergeSourceCommit: { commitId: head }, lastMergeCommit: { commitId: merge },
  repository: { name: repo.name },
};
const run = {
  id: 8, status: "completed", result: "succeeded", definition: { id: 1, name: "CI" },
  sourceBranch: "refs/pull/5/merge", sourceVersion: merge, repository: repo,
};
const policy = { status: "approved", context: { buildId: run.id }, configuration: { isBlocking: true, type: { displayName: "Build" } } };
const repoPath = /git\/repositories\/test-repo\?/;
const policyPath = /policy\/evaluations/;

function setup(extra: Route[] = [], delay = 0) {
  let now = 0;
  const f = fakeFetch([
    ...extra,
    { match: /pullrequests\/5\?/, respond: () => ({ body: pr }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [run] } }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: branch, objectId: head }] } }) },
    { match: repoPath, respond: () => ({ body: { ...repo, project } }) },
    { match: policyPath, respond: () => ({ body: { value: [policy] } }) },
    { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [
      { id: 9, status: "active", comments: [{ id: 1, content: "Check retention", commentType: "text" }] },
    ] } }) },
  ]);
  const { ctx, lines, errs } = ctxFor(makeRepo().dir, async (input, init) => {
    now += delay;
    return f.fn(input, init);
  });
  ctx.env.DPEK_ADO_CACHE = "0";
  ctx.now = () => now;
  ctx.sleep = async ms => { now += ms; };
  const wait = async () => {
    const code = await main(["wait", "--pr", "5", "--after-push", "--json", "--max", "1s"], ctx);
    const answer = JSON.parse(lines.at(-1)!);
    if (process.env.DPEK_TEST_TRACE === "1") console.log(JSON.stringify({
      delay, code, now, calls: f.calls.map(c => new URL(c.url).pathname), answer,
    }));
    expect(code).toBe(0);
    expect(f.calls.every(c => c.method === "GET")).toBe(true);
    return answer;
  };
  return {
    ctx, lines, errs,
    wait, calls: f.calls, repoGets: () => f.calls.filter(c => repoPath.test(c.url)),
    policies: () => f.calls.filter(c => policyPath.test(c.url)).map(c => new URL(c.url).searchParams.get("artifactId")),
  };
}

describe("pipeline checks with a shortened PR response", () => {
  const projectPath = (id: string) => `vstfs:///CodeReview/CodeReviewId/${id}/5`;
  const nextProject = { ...project, id: "cccccccc-cccc-cccc-cccc-cccccccccccc" };
  const status = async (w: ReturnType<typeof setup>) => {
    expect(await main(["pipeline", "status", "--pr", "5", "--json"], w.ctx), w.errs.join("\n")).toBe(0);
    return JSON.parse(w.lines.at(-1)!);
  };

  it.each(["status", "follow", "summary"])("looks up the repository once for %s and checks the current policy", async kind => {
    const w = setup();
    if (kind === "summary") {
      const { client, root } = repoClient(w.ctx);
      const sel = await selectBuilds(client, root, { pr: "5" });
      expect(await summaryBuilds(client, sel)).toMatchObject({ uncertain: false, policy: { state: "ready" } });
    } else if (kind === "follow") {
      expect(await main(["pipeline", "follow", "--pr", "5", "--timeout", "1s"], w.ctx), w.errs.join("\n")).toBe(0);
      expect(w.lines.join("\n")).toContain("finished green");
    } else {
      expect(await status(w)).toMatchObject([{ id: run.id, state: "succeeded" }]);
    }
    expect(w.policies()).toEqual([projectPath(project.id)]);
    expect(w.repoGets()).toHaveLength(1);
    expect(w.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("uses a full PR without looking up the repository", async () => {
    const w = setup([{ match: /pullrequests\/5\?/, respond: () => ({ body: { ...pr, repository: { ...repo, project } } }) }]);
    expect(await status(w)).toMatchObject([{ id: run.id, state: "succeeded" }]);
    expect(w.policies()).toEqual([projectPath(project.id)]);
    expect(w.repoGets()).toHaveLength(0);
  });

  it("rechecks the project and its policies when the previous process has cached a different identity", async () => {
    let active = project;
    const w = setup([
      { match: repoPath, respond: () => ({ body: { ...repo, project: active } }) },
      { match: policyPath, respond: ({ url }) => ({ body: { value: [
        { ...policy, status: new URL(url).searchParams.get("artifactId") === projectPath(nextProject.id) ? "rejected" : "approved" },
      ] } }) },
    ]);
    delete w.ctx.env.DPEK_ADO_CACHE;
    w.ctx.fetch = cachedFetch(w.ctx.fetch, w.ctx.env);
    expect(await status(w)).toMatchObject([{ state: "succeeded" }]);
    active = nextProject;
    newAdoCacheProcess();
    const { client } = repoClient(w.ctx);
    const reads = w.repoGets().length;
    expect(await client.get(client.repoPath())).toMatchObject({ project });
    expect(w.repoGets()).toHaveLength(reads);
    expect(await status(w)).toMatchObject([{ state: "policyBlocked" }]);
    expect(w.policies()).toEqual([projectPath(project.id), projectPath(nextProject.id)]);
    expect(w.repoGets()).toHaveLength(2);
  });

  it("checks a new policy address after a pending observation in the same follow command", async () => {
    let polls = 0;
    const w = setup([
      { match: repoPath, respond: () => ({ body: { ...repo, project: polls ? nextProject : project } }) },
      { match: policyPath, respond: () => ({ body: { value: [++polls === 1 ?
        { ...policy, status: "running", context: { buildId: 99 } } : policy] } }) },
    ]);
    expect(await main(["pipeline", "follow", "--pr", "5", "--timeout", "45s"], w.ctx)).toBe(0);
    expect(w.policies()).toEqual([projectPath(project.id), projectPath(nextProject.id)]);
    expect(w.repoGets()).toHaveLength(2);
  });

  it("keeps the independent lookup for an incomplete identity", async () => {
    let reads = 0;
    const w = setup([{ match: repoPath, respond: () => ({ body: ++reads === 1 ? repo : { ...repo, project } }) }]);
    expect(await status(w)).toMatchObject([{ state: "succeeded" }]);
    expect(w.policies()).toEqual([projectPath(project.id)]);
    expect(w.repoGets()).toHaveLength(2);
  });

  it.each([false, true])("rejects a different repository at the same address (PR includes id: %s)", async includeId => {
    let reads = 0;
    const other = { ...repo, id: "dddddddd-dddd-dddd-dddd-dddddddddddd", project };
    const w = setup([
      { match: /pullrequests\/5\?/, respond: () => ({ body: includeId ? { ...pr, repository: repo } : pr }) },
      { match: repoPath, respond: () => ({ body: !includeId && ++reads === 1 ? repo : other }) },
      { match: policyPath, respond: () => ({ body: { value: [] } }) },
    ]);
    expect(await status(w)).toMatchObject([{ state: "policyUnknown", policyState: "unknown" }]);
    expect(w.policies()).toHaveLength(0);
    expect(w.repoGets()).toHaveLength(includeId ? 1 : 2);
  });

  it("does not use a partial PR's policy approval for a different observed project", async () => {
    const w = setup([
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...pr, repository: { name: repo.name, project } } }) },
      { match: repoPath, respond: () => ({ body: { ...repo, project: nextProject } }) },
      { match: policyPath, respond: ({ url }) => ({ body: { value: [
        { ...policy, status: new URL(url).searchParams.get("artifactId") === projectPath(nextProject.id) ? "rejected" : "approved" },
      ] } }) },
    ]);
    expect(await status(w)).toMatchObject([{ state: "policyUnknown", policyState: "unknown" }]);
    expect(w.policies()).toHaveLength(0);
    expect(w.repoGets()).toHaveLength(1);
  });

  it.each(["repository", "project"])("keeps conflicting project ids unconfirmed even with a changed %s name", async field => {
    const observed = field === "repository" ? { ...repo, name: "another-repository", project: nextProject }
      : { ...repo, project: { ...nextProject, name: "another-project" } };
    const w = setup([
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...pr, repository: { name: repo.name, project } } }) },
      { match: repoPath, respond: () => ({ body: observed }) },
      { match: policyPath, respond: () => ({ body: { value: [] } }) },
    ]);
    expect(await w.wait()).toMatchObject({ done: false, review: { pipeline: "unconfirmed", runs: [] } });
    expect(w.policies()).toHaveLength(0);
  });

  it("accepts the same repository and project regardless of UUID casing", async () => {
    const w = setup([
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...pr, repository: { name: repo.name, project } } }) },
      { match: repoPath, respond: () => ({ body: { ...repo, id: repo.id.toUpperCase(), project: { ...project, id: project.id.toUpperCase() } } }) },
    ]);
    expect(await status(w)).toMatchObject([{ state: "succeeded" }]);
    expect(w.policies()).toEqual([projectPath(project.id)]);
    expect(w.repoGets()).toHaveLength(1);
  });
});

describe("wait --after-push with a shortened PR response", () => {
  it.each([0, 25])("shares one repository read and keeps the live policy before the review (%i ms per request)", async delay => {
    const w = setup([], delay);
    expect(await w.wait()).toMatchObject({
      done: true, failed: false, outcome: expect.stringContaining("CI succeeded (commit 1111111)"),
      review: { pr: 5, head, merge, pipeline: "succeeded", runs: [{ id: 8, state: "succeeded" }],
        open: 1, threads: [{ threadId: 9, text: "Check retention" }] },
    });
    expect(w.policies()).toEqual(["vstfs:///CodeReview/CodeReviewId/" + project.id + "/5"]);
    expect(w.calls.at(-2)?.url).toMatch(policyPath);
    expect(w.calls.at(-1)?.url).toContain("/threads?");
    expect(w.repoGets()).toHaveLength(1);
    expect(w.calls).toHaveLength(6);
  });

  it("uses a full PR without a repository read", async () => {
    const w = setup([{ match: /pullrequests\/5\?/, respond: () => ({ body: { ...pr, repository: { ...repo, project } } }) }]);
    expect(await w.wait()).toMatchObject({ done: true, failed: false, review: { pipeline: "succeeded" } });
    expect(w.policies()).toHaveLength(1);
    expect(w.repoGets()).toHaveLength(0);
  });

  it("reads policies again after a temporary failure and sees a newly blocked validation", async () => {
    let attempts = 0;
    const w = setup([{ match: policyPath, respond: () => ++attempts === 1 ? { status: 403 } :
      { body: { value: [{ ...policy, status: "rejected" }] } } }]);
    expect(await w.wait()).toMatchObject({ done: true, failed: true, review: { pipeline: "blocked", open: 1 } });
    expect(w.policies()).toHaveLength(2);
    expect(w.repoGets()).toHaveLength(2);
  });

  it("resolves the project again in the next command even with the same repository name and PR number", async () => {
    let active = project;
    const w = setup([{ match: repoPath, respond: () => ({ body: { ...repo, project: active } }) }]);
    expect(await w.wait()).toMatchObject({ done: true, failed: false, review: { pipeline: "succeeded" } });
    active = { ...project, id: "cccccccc-cccc-cccc-cccc-cccccccccccc" };
    expect(await w.wait()).toMatchObject({ done: true, failed: false, review: { pipeline: "succeeded" } });
    expect(w.policies()).toEqual([project, active].map(p => "vstfs:///CodeReview/CodeReviewId/" + p.id + "/5"));
    expect(w.repoGets()).toHaveLength(2);
  });

  it("does not use a same-name build with a different repository id to address policy checks", async () => {
    const other = { ...repo, id: "dddddddd-dddd-dddd-dddd-dddddddddddd" };
    const w = setup([
      { match: /build\/builds\?/, respond: () => ({ body: { value: [{ ...run, repository: other }] } }) },
      { match: policyPath, respond: () => ({ body: { value: [] } }) },
    ]);
    expect(await w.wait()).toMatchObject({ done: true, review: { pipeline: "no-current-run", runs: [] } });
    expect(w.policies()).toHaveLength(1);
    expect(w.repoGets()).toHaveLength(2);
  });

  it("does not mistake an older merge for the current one", async () => {
    const w = setup([
      { match: /build\/builds\?/, respond: () => ({ body: { value: [{ ...run, sourceVersion: "3".repeat(40) }] } }) },
      { match: /\/commits\//, respond: () => ({ body: { parents: ["4".repeat(40), head] } }) },
    ]);
    expect(await w.wait()).toMatchObject({ done: false, review: { pipeline: "no-current-run", runs: [] } });
    expect(w.policies()).toHaveLength(0);
  });

  it("keeps ownership uncertain when the repository cannot be read", async () => {
    const w = setup([{ match: repoPath, respond: () => ({ status: 403 }) }]);
    expect(await w.wait()).toMatchObject({ done: false, review: { pipeline: "unconfirmed", runs: [] } });
    expect(w.repoGets()).toHaveLength(2);
    expect(w.policies()).toHaveLength(0);
  });

  it.each([
    { ...repo },
    { ...repo, project: { id: " " } },
    { ...repo, project: { id: "00000000-0000-0000-0000-000000000000" } },
    { ...repo, project: { ...project, name: "another-project" } },
    { ...repo, name: "another-repo", project },
  ])("falls back to a fresh repository read for incomplete or conflicting data (%o)", async first => {
    let reads = 0;
    const w = setup([{ match: repoPath, respond: () => ({ body: ++reads === 1 ? first : { ...repo, project } }) }]);
    expect(await w.wait()).toMatchObject({ done: true, failed: false, review: { pipeline: "succeeded" } });
    expect(w.policies()).toEqual(["vstfs:///CodeReview/CodeReviewId/" + project.id + "/5"]);
    expect(w.repoGets()).toHaveLength(2);
  });
});
