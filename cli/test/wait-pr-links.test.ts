import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { boardFor, readJob, resetHeartbeat } from "../src/lib/jobs.js";
import { ctxFor, fakeFetch, makeRepo, tmp, type Route } from "./helpers.js";

const FOREIGN = "https://dev.azure.com/other-org/other-project/_git/other-repo/pullrequest/5";
const LOCAL = "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/5";
const HEAD = "1".repeat(40), MERGE = "2".repeat(40), TARGET = "3".repeat(40);
const branch = "refs/heads/feature/5-export";
const other = (url: string) => url.includes("/other-org/other-project/_apis/");
const remote = (url: string) => other(url) ? { id: "other-id", name: "other-repo", project: { id: "other-project-id" } } : { id: "own-id", name: "test-repo", project: { id: "own-project-id" } };

function world(cwd: string, runningFirst = false, foreignDenied = false) {
  let time = 0, polls = 0;
  const routes: Route[] = [
    { match: /pullrequests\/5\?/, respond: c => foreignDenied && other(c.url) ? { status: 403, body: { message: "no access" } } : ({ body: { pullRequestId: 5, status: "active", isDraft: false, description: "Existing description", sourceRefName: branch,
      targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: HEAD }, lastMergeCommit: { commitId: MERGE }, lastMergeTargetCommit: { commitId: TARGET },
      repository: remote(c.url) } }) },
    { match: /build\/builds\?/, respond: c => ({ body: { value: [{ id: other(c.url) ? 81 : 91, definition: { id: 1, name: "CI" },
      status: runningFirst && polls++ === 0 ? "inProgress" : "completed", result: "succeeded", sourceBranch: "refs/pull/5/merge", sourceVersion: MERGE,
      repository: remote(c.url) }] } }) },
    { match: /\/refs\?/, respond: c => ({ body: { value: new URL(c.url).searchParams.get("filter") === "heads/main" ? [{ name: "refs/heads/main", objectId: TARGET }] : [{ name: branch, objectId: HEAD }] } }) },
    { match: /policy\/evaluations/, respond: c => ({ body: { value: [{ evaluationId: "e1", status: "approved", configuration: { isBlocking: true, type: { displayName: "Build" } }, context: { buildId: other(c.url) ? 81 : 91 } }] } }) },
    { match: /pullrequests\/5\/threads/, respond: c => ({ body: { value: [{ id: 3, status: "active", comments: [{ id: 1, content: "Review context" },
      { id: 2, content: other(c.url) ? "Foreign feedback" : "Own feedback" }] }] } }) },
  ];
  const f = fakeFetch(routes);
  const c = ctxFor(cwd, f.fn);
  c.ctx.now = () => time;
  c.ctx.sleep = async ms => { time += ms; };
  c.ctx.env.DPEK_ADO_CACHE = "0";
  const run = (args: string[]) => main(["wait", ...args], c.ctx);
  return { ...c, f, run };
}

describe("wait uses the complete pull request identity", () => {
  it("reads only a linked foreign project from a folder without a clone, including another actual poll", async () => {
    const w = world(tmp("no-repo-"), true);
    expect(await w.run(["--pr", FOREIGN, "--review", "--json", "--max", "20s"])).toBe(0);
    const result = JSON.parse(w.lines.at(-1)!);
    expect(result).toMatchObject({ done: true, failed: false, review: { pr: 5, url: FOREIGN, pipeline: "succeeded",
      runs: [{ id: 81, state: "succeeded" }], threads: [{ threadId: 3, text: "Foreign feedback" }], more: `dpek comments get --pr "${FOREIGN}"` } });
    expect(w.f.calls.filter(c => /build\/builds\?/.test(c.url))).toHaveLength(2);
    expect(w.f.calls.every(c => c.method === "GET" && other(c.url))).toBe(true);
    expect(w.f.calls.filter(c => c.url.includes("/git/repositories/")).every(c => c.url.includes("/git/repositories/other-repo/"))).toBe(true);
  });

  it("does not collapse equal PR numbers across projects", async () => {
    const w = world(makeRepo().dir);
    expect(await w.run(["--pr", "5", "--pr", FOREIGN, "--review", "--json"])).toBe(0);
    const rows = w.lines.map(l => JSON.parse(l));
    expect(rows).toHaveLength(2);
    expect(rows.map(r => r.review.runs[0].id).sort()).toEqual([81, 91]);
    expect(rows.find(r => r.review.url === FOREIGN)?.review.threads[0].text).toBe("Foreign feedback");
    expect(rows.find(r => !r.review.url)?.review.threads[0].text).toBe("Own feedback");
    expect(w.f.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("keeps local numeric behavior from a subfolder and deduplicates a link to the same repository", async () => {
    const root = makeRepo().dir;
    const sub = join(root, "sub");
    mkdirSync(sub);
    const w = world(sub);
    expect(await w.run(["--pr", "5", "--pr", LOCAL, "--review", "--json"])).toBe(0);
    expect(w.lines).toHaveLength(1);
    expect(JSON.parse(w.lines[0]).review).toMatchObject({ runs: [{ id: 91, state: "succeeded" }], threads: [{ text: "Own feedback" }] });
    expect(w.f.calls.every(c => !other(c.url))).toBe(true);
    expect(w.f.calls.filter(c => /build\/builds\?/.test(c.url))).toHaveLength(1);
  });

  it("a linked foreign PR remains read-only without --review and does not update the current job", async () => {
    const w = world(makeRepo().dir, true);
    expect(await main(["jobs", "add", "--board", "foreign-wait", "--task", "local job", "--json"], w.ctx)).toBe(0);
    expect(await main(["jobs", "start", "--board", "foreign-wait", "--job", "T1", "--json"], w.ctx)).toBe(0);
    w.ctx.env.DPEK_BOARD = "foreign-wait";
    w.ctx.env.DPEK_JOB = "T1";
    w.ctx.env.OPENCODE_SESSION_ID = "fixture-local-session";
    resetHeartbeat();
    const board = boardFor(w.ctx, { board: "foreign-wait" });
    const before = readJob(board, "T1");
    w.lines.length = 0;
    expect(await w.run(["--pr", FOREIGN, "--json", "--max", "20s"])).toBe(0);
    expect(JSON.parse(w.lines.at(-1)!).what).toContain(FOREIGN);
    expect(readJob(board, "T1")).toEqual(before);
    expect(w.f.calls.every(c => c.method === "GET" && other(c.url))).toBe(true);
  });

  it("does not turn a failed explicitly linked PR read into a successful --all result", async () => {
    const w = world(makeRepo().dir, false, true);
    expect(await w.run(["--pr", "5", "--pr", FOREIGN, "--review", "--json"])).toBe(1);
    expect(w.lines.map(l => JSON.parse(l)).some(r => r.done === false && r.what.includes(FOREIGN) && r.error)).toBe(true);
    expect(w.f.calls.some(c => other(c.url))).toBe(true);
    expect(w.f.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("rejects foreign or truncated non-Azure links without any REST request", async () => {
    const w = world(makeRepo().dir);
    for (const link of ["https://example.invalid/x/_git/y/pullrequest/5", FOREIGN + "bad", FOREIGN + "bad?x=/pullrequest/5"]) {
      expect(await w.run(["--pr", link, "--review", "--json"])).toBe(1);
    }
    expect(w.f.calls).toEqual([]);
  });
});
