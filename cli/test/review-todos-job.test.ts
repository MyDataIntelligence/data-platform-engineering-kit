import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

describe("review follow-up on PR update", () => {
  it.each([
    { job: "  worker-1  ", status: 200, review: false },
    { job: "worker-1", status: 403, review: false },
    { job: " ", status: 200, review: true },
    { job: "", status: 403, review: false },
  ])("keeps the PR result with job '$job' and thread access $status", async ({ job, status, review }) => {
    const { dir } = makeRepo();
    const pr = { pullRequestId: 5, title: "Initial title", status: "active", sourceRefName: "refs/heads/feature/7-csv", targetRefName: "refs/heads/main", description: "" };
    const f = fakeFetch([
      { match: /pullrequests\/5\?/, respond: () => ({ body: pr }) },
      { method: "PATCH", match: /pullrequests\/5\?/, respond: c => ({ body: { pullRequestId: pr.pullRequestId, ...c.body } }) },
      { match: /pullrequests\/5\/threads\?/, respond: () => ({ status, body: { value: [
        { id: 11, status: "active", comments: [{ id: 1, content: "Check the header", author: { displayName: "Reviewer" } }] },
      ] } }) },
    ]);
    const { ctx, lines, errs } = ctxFor(dir, f.fn);
    ctx.env.DPEK_JOB = job;
    ctx.env.DPEK_ADO_CACHE = "0";
    expect(await main(["pr", "update", "--pr", "5", "--title", "Updated title", "--json"], ctx), errs.join("\n")).toBe(0);
    const calls = f.calls.map(c => [c.method, new URL(c.url).pathname.split("/pullrequests/")[1], c.body ?? null]);
    const result = JSON.parse(lines[0]);
    expect(result.id).toBe(5);
    expect(result.changed).toEqual(["title"]);
    if (review) expect(result.review).toContain("thread 11");
    else expect(result).not.toHaveProperty("review");
    expect(calls).toEqual([
      ["GET", "5", null],
      ["PATCH", "5", { title: "Updated title" }],
      ...(!job.trim() ? [["GET", "5/threads", null]] : []),
    ]);
  });
});
