import { describe, expect, it } from "vitest";
import { repoClient } from "../src/lib/context.js";
import { pipelineOf } from "../src/lib/prTldr.js";
import { pipelineFailed, pipelineRerun, pipelineRuns, type Build } from "../src/lib/pipeline.js";
import { getStatus } from "../src/lib/status.js";
import { readPrPlan } from "../src/lib/tfPr.js";
import { work } from "../src/lib/work.js";
import { ctxFor, fakeFetch, makeRepo, sh, type Route } from "./helpers.js";

const branch = "feature/7-check";
const ref = `refs/heads/${branch}`;
const own = { name: "test-repo", id: "11111111-1111-1111-1111-111111111111" };
const other = { name: "other-repo", id: "22222222-2222-2222-2222-222222222222" };
const definition = { id: 11, name: "ci" };
function build(id: number, repository: Build["repository"], result = "succeeded", sourceBranch = ref): Build {
  return { id, repository, status: "completed", result, sourceBranch, definition, sourceVersion: "a".repeat(40) };
}

function fixture(builds: Build[], options: { noPr?: boolean; merge?: Build[]; fork?: boolean; run?: Build; mergeSha?: string } = {}) {
  const { dir } = makeRepo();
  sh(dir, ["checkout", "-b", branch]);
  const pr = {
    pullRequestId: 5, status: "active", title: "Check routes",
    repository: { ...own, project: { id: "project" } }, targetRefName: "refs/heads/main", sourceRefName: ref,
    lastMergeSourceCommit: { commitId: "a".repeat(40) },
    ...(options.mergeSha ? { lastMergeCommit: { commitId: options.mergeSha } } : {}),
    ...(options.fork ? { forkSource: { name: ref, repository: other } } : {}),
  };
  const routes: Route[] = [
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: ref, objectId: pr.lastMergeSourceCommit.commitId }] } }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
    { match: /connectionData/, respond: () => ({ body: { authenticatedUser: { id: "user" } } }) },
    { method: "POST", match: /wit\/wiql/, respond: () => ({ body: { workItems: [] } }) },
    { match: /wit\/workitems\/7\?/, respond: () => ({ body: { id: 7, fields: {
      "System.Title": "Check routes", "System.State": "Active", "System.WorkItemType": "User Story",
    } } }) },
    { match: /wit\/workitemtypes/, respond: () => ({ body: { value: [{ name: "User Story" }] } }) },
    { match: /repositories\/test-repo\?/, respond: () => ({ body: own }) },
    { match: /pullrequests\?/i, respond: () => ({ body: { value: options.noPr ? [] : [pr] } }) },
    { match: /pullrequests\/5\/threads/i, respond: () => ({ body: { value: [] } }) },
    { match: /pullrequests\/5\?/i, respond: () => ({ body: pr }) },
    { match: /build\/builds\?/, respond: c => ({ body: { value:
      new URL(c.url).searchParams.get("branchName") === "refs/pull/5/merge" ? options.merge ?? [] : builds,
    } }) },
    { match: /build\/builds\/22\?/, respond: () => ({ body: options.run ?? builds[0] }) },
    { match: /build\/builds\/\d+\/timeline/, respond: () => ({ body: { records: [] } }) },
    { method: "POST", match: /build\/builds\?/, respond: () => ({ body: { id: 55 } }) },
  ];
  const f = fakeFetch(routes);
  const { ctx } = ctxFor(dir, f.fn);
  return { ctx, pr, calls: f.calls, repoGets: () => f.calls.filter(c => /repositories\/test-repo\?/.test(c.url)) };
}

describe("pipeline ownership on project-wide branch queries", () => {
  it.each([other, { ...other, name: own.name }, undefined, { id: " " }])("never reports success for an unrelated or unidentified source run (%o)", async repository => {
    const t = fixture([build(22, repository)]);
    const status = await getStatus(t.ctx);
    expect(status.checks).toBe("none");
    expect(status.pipeline).toEqual([]);
    expect(status.next).not.toContain("green");
    expect(t.repoGets()).toHaveLength(0);
  });

  it("filters before choosing the latest run per definition, retaining the older local red run", async () => {
    const t = fixture([build(22, other), build(21, own, "failed")]);
    const status = await getStatus(t.ctx);
    expect(status.checks).toBe("red");
    expect(status.pipeline).toEqual([{ name: "ci", state: "failed" }]);
    expect(t.repoGets()).toHaveLength(0);
    const fallback = t.calls.map(c => new URL(c.url)).find(u => u.searchParams.get("branchName") === ref);
    expect(fallback?.searchParams.get("repositoryId")).toBe(own.id);
    expect(fallback?.searchParams.get("repositoryType")).toBe("TfsGit");
    const runs = JSON.parse(await pipelineRuns(t.ctx, { pr: "5", json: true }));
    expect(runs.map((r: Build) => r.id)).toEqual([21]);
  });

  it("uses at most one lookup for all id-only results of a branch without a PR", async () => {
    const t = fixture([build(22, { id: other.id }), build(21, { id: own.id }, "failed")], { noPr: true });
    const status = await getStatus(t.ctx);
    expect(status.checks).toBe("red");
    expect(t.repoGets()).toHaveLength(1);
  });

  it("ignores another branch despite a matching repository", async () => {
    const { ctx } = fixture([build(22, own, "succeeded", "refs/heads/other")]);
    expect((await getStatus(ctx)).checks).toBe("none");
  });

  it.each([
    ["completed", "succeeded", "none"],
    ["completed", "failed", "red"],
    ["inProgress", undefined, "running"],
  ] as const)("keeps %s %s visible without claiming an incomplete set of checks is green", async (status, result, aggregate) => {
    const merge = "refs/pull/5/merge";
    const good = { ...build(18, own, result, merge), status, result };
    const stale = { ...build(17, own, "failed", merge), definition: { id: 12, name: "integration" }, sourceVersion: "b".repeat(40) };
    const t = fixture([], { merge: [good, stale], mergeSha: "a".repeat(40) });
    const s = await getStatus(t.ctx);
    expect(s.pipeline).toHaveLength(1);
    expect(s.checks).toBe(aggregate);
    expect(s.warnings.join(" ")).toContain("PR revision");
    expect(s.done).not.toContain("pipeline green");
    expect(s.next).not.toContain("green");
    const row = JSON.parse(await work(t.ctx, { json: true })).prs[0];
    expect(row.pipelines).toHaveLength(1);
    expect(row.pipelineWarning).toContain("PR revision");
  });

  it("does not suppress the current result when the same definition also has older runs", async () => {
    const older = { ...build(20, own, "failed"), sourceVersion: "b".repeat(40) };
    for (const list of [[build(21, own), older], [older, build(21, own)]]) {
      const s = await getStatus(fixture(list).ctx);
      expect(s.checks).toBe("green");
      expect(s.warnings.join(" ")).not.toContain("PR revision");
    }
  });

  it("does not fall back to a green result behind an unidentified newer build", async () => {
    const s = await getStatus(fixture([build(22, undefined), build(21, own)]).ctx);
    expect(s.checks).toBe("none");
    expect(s.pipeline).toEqual([]);
    expect(s.warnings.join(" ")).toContain("PR revision");
  });

  it("does not turn a previous PR source or merge into the status of the latest change", async () => {
    const source = fixture([{ ...build(21, own), sourceVersion: "b".repeat(40) }]);
    const status = await getStatus(source.ctx);
    expect(status.checks).toBe("none");
    expect(status.next).toContain("dpek pipeline status --pr 5");
    expect(status.warnings.join(" ")).toContain("PR revision");
    const old = { ...build(21, own, "succeeded", "refs/pull/5/merge"),
      triggerInfo: { "pr.sourceSha": "a".repeat(40) }, sourceVersion: "b".repeat(40) };
    const merged = fixture([], { merge: [old], mergeSha: "c".repeat(40) });
    expect((await getStatus(merged.ctx)).checks).toBe("none");
    const plan = await readPrPlan(merged.ctx, { pr: "5" });
    expect(plan.sameCommit).not.toBe("ja");
    expect(plan.sections).toEqual([]);
    expect(merged.calls.filter(c => /timeline|\/logs/.test(c.url))).toHaveLength(0);
  });

  it("does not borrow a matching SHA in the no-policy PR summary", async () => {
    for (const repository of [other, { ...other, name: own.name }, undefined]) {
      const { ctx, pr } = fixture([build(22, repository)]);
      expect(await pipelineOf(repoClient(ctx).client, pr, { policies: [] })).not.toBe("green");
    }
    const { ctx, pr } = fixture([build(22, own)]);
    expect(await pipelineOf(repoClient(ctx).client, pr, { policies: [] })).toBe("green");
    const mixed = fixture([build(23, own), { ...build(21, own), definition: { id: 12, name: "integration" }, sourceVersion: "b".repeat(40) }]);
    expect(await pipelineOf(repoClient(mixed.ctx).client, mixed.pr, { policies: [] })).toBe("unknown");
  });

  it("does not use a target checkout's branch as a proxy for a PR from a fork", async () => {
    const t = fixture([build(22, own)], { fork: true });
    expect(await pipelineOf(repoClient(t.ctx).client, t.pr, { policies: [] })).not.toBe("green");
    expect(JSON.parse(await work(t.ctx, { json: true })).prs[0].pipelines).toEqual([]);
    const reads = t.calls.filter(c => /build\/builds\?/.test(c.url));
    expect(reads.map(c => new URL(c.url).searchParams.get("branchName"))).toEqual(["refs/pull/5/merge"]);
  });

  it("anchors the count of consecutive failures to the requested run's own repository", async () => {
    const selected = build(22, other, "failed");
    const t = fixture([selected, build(21, own, "failed"), build(20, other)], { run: selected });
    const result = JSON.parse(await pipelineFailed(t.ctx, { run: "22", json: true }));
    expect(result).toMatchObject({ run: 22, red: 1 });
    expect(t.calls.filter(c => /timeline/.test(c.url))).toHaveLength(1);
  });

  it("keeps the PR-specific merge response and does not fall back to a fork's source branch", async () => {
    const good = fixture([], { merge: [build(22, undefined, "succeeded", "refs/pull/5/merge")], mergeSha: "a".repeat(40) });
    expect((await getStatus(good.ctx)).checks).toBe("green");
    const fork = fixture([build(23, own)], { fork: true });
    expect((await getStatus(fork.ctx)).checks).toBe("none");
    expect(fork.calls.filter(c => /build\/builds\?/.test(c.url))).toHaveLength(1);
  });

  it("does not claim green for an anonymous merge without a revision", async () => {
    const t = fixture([], { merge: [{ id: 32, status: "completed", result: "succeeded", definition }] });
    const s = await getStatus(t.ctx);
    expect(s.checks).toBe("none");
    expect(s.pipeline).toEqual([]);
    expect(s.warnings.join(" ")).toContain("PR revision");
  });

  it("still finds the local red source build when the merge list contains only another repository", async () => {
    const t = fixture([build(26, own, "failed")], { merge: [build(28, other, "succeeded", "refs/pull/5/merge")] });
    expect((await getStatus(t.ctx)).checks).toBe("red");
  });

  it("does not read plan logs or implicitly select the failure of a neighbouring repository", async () => {
    const t = fixture([build(22, other, "failed")]);
    expect((await readPrPlan(t.ctx, { pr: "5" })).sections).toEqual([]);
    expect(await pipelineFailed(t.ctx, { json: true })).toContain("no failed run");
    expect(t.calls.filter(c => /timeline|\/logs/.test(c.url))).toHaveLength(0);
  });

  it("reports inconclusive ownership instead of saying the branch has no failures", async () => {
    const t = fixture([build(22, undefined, "failed")]);
    await expect(pipelineFailed(t.ctx, { json: true })).rejects.toThrow(/repository/);
    expect(t.calls.filter(c => /timeline|\/logs/.test(c.url))).toHaveLength(0);
  });

  it.each([false, true])("distinguishes unverified history from an empty branch (json %s)", async json => {
    const t = fixture([build(22, undefined, "failed")], { noPr: true });
    await expect(pipelineRuns(t.ctx, { branch, json })).rejects.toThrow(/repository.*--run/);
    expect(t.calls.filter(c => /timeline|\/logs/.test(c.url))).toHaveLength(0);
    expect(t.repoGets()).toHaveLength(0);
  });

  it("keeps a confirmed run visible but labels partial history in text and JSON", async () => {
    const history = [build(22, undefined, "failed"), build(21, own)];
    const t = fixture(history, { noPr: true });
    const text = await pipelineRuns(t.ctx, { branch });
    expect(text).toMatch(/incomplete.*repository/i);
    expect(text).toContain("succeeded");
    expect(text).not.toContain("22");
    const json = JSON.parse(await pipelineRuns(t.ctx, { branch, json: true }));
    expect(json).toEqual([{ id: 21, result: "succeeded", branch, pipeline: "ci", incomplete: true }]);
    expect(t.calls.filter(c => /timeline|\/logs/.test(c.url))).toHaveLength(0);
  });

  it("keeps the existing empty and complete history formats for known ownership", async () => {
    for (const history of [[], [build(22, other)]]) {
      const { ctx } = fixture(history, { noPr: true });
      expect(await pipelineRuns(ctx, { branch })).toContain("no pipeline runs found");
      expect(await pipelineRuns(ctx, { branch, json: true })).toBe("[]");
    }
    const { ctx } = fixture([build(22, other), build(21, own)], { noPr: true });
    expect(JSON.parse(await pipelineRuns(ctx, { branch, json: true }))).toEqual([
      { id: 21, result: "succeeded", branch, pipeline: "ci" },
    ]);
  });

  it("uses only the verified failure and leaves its consecutive failure count unknown for partial history", async () => {
    const t = fixture([build(22, undefined, "failed"), build(21, own, "failed")], { noPr: true });
    const info = JSON.parse(await pipelineFailed(t.ctx, { json: true }));
    expect(info).toMatchObject({ run: 21, red: null, warnings: [expect.stringMatching(/incomplete.*repository/i)] });
    expect(t.calls.some(c => /builds\/22\//.test(c.url))).toBe(false);
    expect(t.calls.filter(c => /builds\/21\/timeline/.test(c.url))).toHaveLength(1);
    const text = await pipelineFailed(t.ctx, {});
    expect(text).toContain("red runs in a row: unknown");
    expect(text).toMatch(/warning: .*incomplete.*repository/i);
  });

  it("reuses a verified run despite an unrelated old definition with missing metadata", async () => {
    const selected = build(22, own, "failed");
    const started = build(23, own);
    const unrelated = { ...build(18, undefined, "failed"), definition: { id: 8, name: "unrelated" } };
    const t = fixture([started, unrelated], { run: selected });
    started.sourceVersion = sh(t.ctx.cwd, ["rev-parse", "HEAD"]);
    expect(await pipelineRerun(t.ctx, { run: "22" })).toMatchObject({ id: 23, queued: false });
    expect(t.calls[0].url).toMatch(/build\/builds\/22\?/);
    expect(t.repoGets()).toHaveLength(1);
    expect(t.calls.some(c => c.method === "POST")).toBe(false);
  });

  it.each([
    "https://dev.azure.com/another/test-project/_build/results?buildId=22",
    "https://dev.azure.com/ferron-org/other/_build/results?buildId=22",
    "https://dev.azure.com/ferron-org/test-project/_build/results?buildId=22&buildId=23",
  ])("refuses ambiguous or unrelated rerun links before looking up a local run (%s)", async run => {
    const t = fixture([build(22, own, "failed")]);
    await expect(pipelineRerun(t.ctx, { run })).rejects.toThrow(/project|link/);
    expect(t.calls).toEqual([]);
  });

  it("uses the PR's repository in the work overview", async () => {
    const t = fixture([build(22, other), build(21, own, "failed")]);
    const rows = JSON.parse(await work(t.ctx, { json: true }));
    expect(rows.prs[0].pipelines.map((p: { state: string }) => p.state)).toEqual(["failed"]);
    expect(t.repoGets()).toHaveLength(0);
  });

  it.each([other, undefined])("never queues an implicitly selected failed run without confirmed ownership (%o)", async repository => {
    const t = fixture([build(22, repository, "failed")]);
    await expect(pipelineRerun(t.ctx, {})).rejects.toThrow(/failed run|repository/);
    expect(t.calls.some(c => c.method === "POST")).toBe(false);
  });

  it("does not reuse or queue a foreign run for the checked-out branch even if its number was supplied", async () => {
    const t = fixture([build(22, other, "failed")]);
    await expect(pipelineRerun(t.ctx, { run: "22" })).rejects.toThrow(/repository/);
    expect(t.calls.some(c => c.method === "POST")).toBe(false);
  });

  it("does not queue a duplicate when the repository of a possible new CI run is unknown", async () => {
    const possible = { ...build(23, undefined), status: "inProgress" };
    const t = fixture([possible, build(22, own, "failed")]);
    possible.sourceVersion = sh(t.ctx.cwd, ["rev-parse", "HEAD"]);
    await expect(pipelineRerun(t.ctx, {})).rejects.toThrow(/repository/);
    expect(t.calls.some(c => c.method === "POST")).toBe(false);
  });
});
