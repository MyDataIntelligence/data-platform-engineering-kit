import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const head = "1".repeat(40), merge = "2".repeat(40);
const branch = "refs/heads/topic";
const repo = { name: "test-repo", id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" };
const project = { id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" };
const pr = {
  pullRequestId: 5, status: "active", sourceRefName: branch, targetRefName: "refs/heads/main",
  lastMergeSourceCommit: { commitId: head }, lastMergeCommit: { commitId: merge },
  repository: { name: repo.name },
};
const run = {
  id: 8, status: "completed", result: "succeeded", definition: { id: 1, name: "CI" },
  sourceBranch: "refs/pull/5/merge", sourceVersion: merge, repository: repo,
};
const detail = /pullrequests\/5\?/;
const repository = /git\/repositories\/test-repo\?/;
const evaluations = /policy\/evaluations/;

async function observe(extra: Route[], ref = "5", mode = "--after-push") {
  let now = 0;
  const f = fakeFetch([
    ...extra,
    { match: detail, respond: () => ({ body: pr }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [run] } }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: branch, objectId: head }] } }) },
    { match: repository, respond: () => ({ body: { ...repo, project } }) },
    { match: evaluations, respond: () => ({ body: { value: [] } }) },
    { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [] } }) },
    { match: /build\/builds\/8\/timeline/, respond: () => ({ body: { records: [] } }) },
  ]);
  const { ctx, lines, errs } = ctxFor(makeRepo().dir, f.fn);
  ctx.env.DPEK_ADO_CACHE = "0";
  ctx.now = () => now;
  ctx.sleep = async ms => { now += ms; };
  const code = await main(["wait", "--pr", ref, mode, "--json", "--max", "1s"], ctx);
  expect(f.calls.every(c => c.method === "GET")).toBe(true);
  if (code !== 0) {
    expect(code).toBe(1);
    expect(errs.join("\n")).toMatch(/PR|pull request|project|repository/i);
    expect(errs.join("\n")).not.toMatch(/unexpected error|no route/i);
  }
  return { code, calls: f.calls, answer: lines.length ? JSON.parse(lines.at(-1)!) : undefined };
}

describe("PR identity within a wait observation", () => {
  it.each([
    { ...repo, name: "other-repo", project },
    { ...repo, project: { ...project, name: "other-project" } },
    { ...repo, project: { id: "00000000-0000-0000-0000-000000000000" } },
    { ...repo, project: { id: "  " } },
  ])("rejects repeated conflicting repository details (%o)", async body => {
    const w = await observe([{ match: repository, respond: () => ({ body }) }]);
    expect(w.calls.some(c => evaluations.test(c.url))).toBe(false);
    if (!w.code) expect(w.answer).toMatchObject({ done: false, review: { pipeline: "unconfirmed" } });
  });

  it("does not accept an invalid project ID from the PR itself", async () => {
    const w = await observe([{ match: detail, respond: () => ({ body: {
      ...pr, repository: { ...repo, project: { id: "00000000-0000-0000-0000-000000000000" } },
    } }) }]);
    expect(w.calls.some(c => evaluations.test(c.url))).toBe(false);
    if (!w.code) expect(w.answer).toMatchObject({ done: false, review: { pipeline: "unconfirmed" } });
  });

  it.each(["00000000-0000-0000-0000-000000000000", "cccccccc-cccc-cccc-cccc-cccccccccccc"])(
    "never follows another project when repeated lookups disagree with the address %s", async id => {
      const link = `https://dev.azure.com/ferron-test/${id}/_git/test-repo/pullrequest/5`;
      const w = await observe([{ match: repository, respond: () => ({ body: { ...repo, project } }) }], link);
      expect(w.calls.some(c => evaluations.test(c.url))).toBe(false);
      if (!w.code) expect(w.answer).toMatchObject({ done: false, review: { pipeline: "unconfirmed" } });
    });

  it("does not use another project ID for an all-zero UUID address when names are missing", async () => {
    const zero = "00000000-0000-0000-0000-000000000000";
    const link = `https://dev.azure.com/ferron-test/${zero}/_git/test-repo/pullrequest/5`;
    let reads = 0;
    const w = await observe([{ match: repository, respond: () =>
      ++reads === 1 ? { body: { ...repo, project } } : { status: 403 } }], link);
    expect(w.calls.filter(c => evaluations.test(c.url))).toHaveLength(0);
    if (!w.code) expect(w.answer).toMatchObject({ done: false, review: { pipeline: "unconfirmed" } });
  });

  it("does not report PR 5 as completed when the first reply describes closed PR 6", async () => {
    let reads = 0;
    const w = await observe([
      { match: detail, respond: () => ({ body: ++reads === 1 ? { ...pr, pullRequestId: 6, status: "completed" } : pr }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [{ ...run, result: "failed" }] } }) },
    ], "5", "--review");
    expect(w.code).toBe(1);
    expect(w.answer).toMatchObject({ done: false, error: expect.stringContaining("PR !5") });
    expect(reads).toBe(1);
    expect(w.calls.some(c => /threads|timeline|evaluations/.test(c.url))).toBe(false);
  });

  it("does not carry a previous observation into the answer when the next PR is different", async () => {
    let reads = 0;
    const w = await observe([
      { match: detail, respond: () => ({ body: ++reads === 1 ? pr : { ...pr, pullRequestId: 7 } }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [{ ...run, status: "inProgress", result: undefined }] } }) },
    ]);
    expect(reads).toBe(2);
    expect(w.code).toBe(1);
    expect(w.answer.done).toBe(false);
    expect(w.answer.review).toBeUndefined();
    expect(w.calls.filter(c => /threads/.test(c.url))).toHaveLength(1);
  });

  it.each([{ status: "unexpected" }, { status: "" }, { status: null }, { pullRequestId: "5" },
    { repository: { name: "other-repo" } }, { repository: { ...repo, project: { name: "other-project" } } },
  ])("rejects a conflicting PR before reading feedback (%o)", async conflict => {
    const w = await observe([{ match: detail, respond: () => ({ body: { ...pr, ...conflict } }) }]);
    expect(w.code).toBe(1);
    expect(w.answer).toMatchObject({ done: false, error: expect.stringMatching(/PR !5/) });
    expect(w.calls.some(c => /threads|timeline|evaluations/.test(c.url))).toBe(false);
  });

  it.each(["abandoned", "completed"])("keeps a correctly identified %s PR terminal", async status => {
    const w = await observe([{ match: detail, respond: () => ({ body: { ...pr, status } }) }]);
    expect(w.code).toBe(0);
    expect(w.answer).toMatchObject({ done: true, review: { pr: 5, status, pipeline: "closed" } });
    expect(w.calls.some(c => /\/refs\?|timeline|evaluations/.test(c.url))).toBe(false);
    expect(w.calls.filter(c => detail.test(c.url))).toHaveLength(1);
  });

  it("cannot skip a blocking policy when PR status is absent", async () => {
    const rejected = { status: "rejected", context: { buildId: run.id },
      configuration: { isBlocking: true, type: { displayName: "Build" } } };
    const w = await observe([
      { match: detail, respond: () => ({ body: { ...pr, status: undefined } }) },
      { match: evaluations, respond: () => ({ body: { value: [rejected] } }) },
    ]);
    expect(w.code).toBe(1);
    expect(w.answer).toMatchObject({ done: false, error: expect.stringMatching(/status of PR !5/) });
  });
});
