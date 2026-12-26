import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

it("reuses the final poll's policy explanation after reading the latest review", async () => {
  const repository = { id: "repo", name: "test-repo", project: { id: "project" } };
  const branch = "refs/heads/topic";
  const head = "1".repeat(40);
  let now = 0;
  let threadReads = 0;
  const f = fakeFetch([
    { match: /pullrequests\/5\?/, respond: () => ({ body: {
      pullRequestId: 5, repository, status: "active", sourceRefName: branch, targetRefName: "refs/heads/main",
      lastMergeSourceCommit: { commitId: head },
    } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: branch, objectId: head }] } }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [
      { status: "approved", configuration: { isBlocking: false, type: { displayName: "Build" } } },
    ] } }) },
    { match: /pullrequests\/5\/threads/, respond: () => {
      threadReads++;
      return { body: { value: threadReads === 2 ? [
        { id: 8, status: "active", comments: [{ id: 1, content: "Check retention", commentType: "text" }] },
      ] : [] } };
    } },
    { match: /git\/repositories\/[^/]+\?/, respond: () => ({ body: repository }) },
  ]);
  const { ctx, lines } = ctxFor(makeRepo().dir, f.fn);
  ctx.env.DPEK_ADO_CACHE = "0";
  ctx.now = () => now;
  ctx.sleep = async ms => { now += ms; };

  expect(await main(["wait", "--pr", "5", "--review", "--failed-log", "--json", "--max", "1s"], ctx)).toBe(0);
  expect(JSON.parse(lines.at(-1)!)).toMatchObject({
    done: false,
    state: expect.stringContaining("every build policy is approved already"),
    review: { pipeline: "no-current-run", open: 1, threads: [expect.objectContaining({ threadId: 8 })] },
  });
  expect(threadReads).toBe(2);
  expect(f.calls.filter(call => call.url.includes("/policy/evaluations"))).toHaveLength(2);
  expect(f.calls).toHaveLength(12);
  expect(f.calls.every(call => call.method === "GET")).toBe(true);
});
