import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp, write } from "./helpers.js";

const head = "b".repeat(40);
const file = "/src/orders.py";
const content = "**Order total**\n\nCalculation moved here.";
const pos = { line: 2, offset: 1 };
const place = { filePath: file, rightFileStart: pos, rightFileEnd: pos };
function world(o: { status?: string; skip?: boolean; other?: boolean; deleted?: boolean; lost?: boolean; moved?: boolean; previous?: unknown[]; badHead?: boolean; pushed?: boolean; fork?: boolean } = {}) {
  const { dir } = makeRepo();
  const temp = tmp();
  write(temp, "note.md", "Calculation moved here.\n");
  let reads = 0;
  const api = fakeFetch([
    { match: /\/pullrequests\/7\?/, respond: () => ({ body: {
      pullRequestId: 7, status: o.status ?? "active", sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main",
      ...(o.fork ? { forkSource: { name: "refs/heads/f" } } : {}),
      lastMergeSourceCommit: { commitId: ++reads > 1 && o.moved ? "e".repeat(40) : head },
    } }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: "refs/heads/f", objectId: o.pushed ? "d".repeat(40) : head }] } }) },
    { match: /\/pullrequests\/7\/iterations\?/, respond: () => ({ body: { value: [{ id: 2, sourceRefCommit: { commitId: o.badHead ? "c".repeat(40) : head } }] } }) },
    { match: /\/iterations\/2\/changes\?/, respond: c => ({ body: o.skip && new URL(c.url).searchParams.get("$skip") === "0" ? { changeEntries: [], nextSkip: 1 } : { changeEntries: [{ changeTrackingId: 4, item: { path: file }, changeType: o.deleted ? "delete" : "edit" }] } }) },
    { match: /\/items\?/, respond: () => ({ text: "def total():\r\n    return 3\r\n" }) },
    { match: /\/pullrequests\/7\/threads\?/, respond: () => ({ body: { value: o.previous ?? [] } }) },
    { method: "POST", match: /\/pullrequests\/7\/threads\?/, respond: c => ({ body: { id: 31, threadContext: o.lost ? null : o.other ? { filePath: "/src/other.py" } : c.body.threadContext } }) },
  ]);
  const w = ctxFor(dir, api.fn);
  w.ctx.env.DPEK_AGENT = "opencode";
  const run = (...args: string[]) => main(["pr", "comment", "--pr", "7", "--body-file", join(temp, "note.md"), "--title", "Order total", "--json", ...args], w.ctx);
  return { ...w, run, calls: api.calls, posts: () => api.calls.filter(c => c.method === "POST") };
}

describe("pr comment at the requested destination", () => {
  it("finds the exact path in a paginated diff and checks the requested line at the PR head", async () => {
    const w = world({ skip: true });
    expect(await w.run("--file", "src\\orders.py", "--line", "2", "--yes-comment", "--closed"), w.errs.join()).toBe(0);
    expect(w.posts()).toHaveLength(1);
    expect(w.posts()[0].body).toMatchObject({
      comments: [{ content }], status: "closed", threadContext: place,
      pullRequestThreadContext: { changeTrackingId: 4, iterationContext: { firstComparingIteration: 2, secondComparingIteration: 2 } },
    });
    const q = new URL(w.calls.find(c => /\/items\?/.test(c.url))!.url).searchParams;
    expect(q.get("versionDescriptor.version")).toBe(head);
    expect(q.get("path")).toBe(file);
    expect(JSON.parse(w.lines[0])).toMatchObject({ file, line: 2, threadId: 31, url: expect.stringContaining("discussionId=31") });
  });

  it("a comment about the file as a whole does not pretend line 1 was requested", async () => {
    const w = world();
    expect(await w.run("--file", file, "--yes-comment"), w.errs.join()).toBe(0);
    expect(w.posts()[0].body.threadContext).toEqual({ filePath: file });
    expect(w.calls.some(c => /\/items\?/.test(c.url))).toBe(false);
  });

  it.each([
    ["--line", "2"], ["--file", "../orders.py"], ["--file", "C:\\src\\orders.py"], ["--file", "/src/other.py"],
    ["--file", file, "--line", "0"], ["--file", file, "--line", "1.5"], ["--file", file, "--line", "3"],
  ])("never falls back to general discussion for %j", async (...args) => {
    const w = world();
    expect(await w.run(...args, "--yes-comment")).not.toBe(0);
    expect(w.posts()).toHaveLength(0);
  });

  it.each([{ status: "completed" }, { moved: true }, { badHead: true }, { deleted: true }, { pushed: true }, { fork: true }])("refuses a stale or removed target %j", async o => {
    const w = world(o);
    expect(await w.run("--file", file, "--yes-comment")).not.toBe(0);
    expect(w.posts()).toHaveLength(0);
  });

  it("reuses the exact thread on retry and distinguishes file, general and line comments", async () => {
    const previous = [{ id: 13, comments: [{ content }] }, { id: 14, threadContext: place, comments: [{ content }] }];
    const w = world({ previous });
    expect(await w.run("--file", file, "--line", "2", "--yes-comment")).toBe(0);
    expect(JSON.parse(w.lines[0])).toMatchObject({ threadId: 14, existing: true });
    expect(w.posts()).toHaveLength(0);
    const f = world({ previous });
    expect(await f.run("--file", file, "--yes-comment")).toBe(0);
    expect(f.posts()).toHaveLength(1);
  });

  it("does not claim to have linked an existing thread in a dry run", async () => {
    const w = world({ previous: [{ id: 14, threadContext: place, comments: [{ content }] }] });
    expect(await w.run("--file", file, "--line", "2", "--dry-run", "--link-section", "Result"), w.errs.join()).toBe(0);
    expect(JSON.parse(w.lines[0])).toMatchObject({ dryRun: true, wouldComment: false, threadId: 14, linkSection: "Result" });
    expect(w.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("requires agent consent and previews the destination with no post", async () => {
    const w = world();
    expect(await w.run("--file", file)).not.toBe(0);
    expect(w.posts()).toHaveLength(0);
    const dry = world();
    expect(await dry.run("--file", file, "--line", "2", "--dry-run"), dry.errs.join()).toBe(0);
    expect(JSON.parse(dry.lines[0])).toMatchObject({ dryRun: true, file, line: 2 });
    expect(dry.posts()).toHaveLength(0);
  });

  it.each([{ lost: true }, { other: true }])("reports an unconfirmed placement once, without retry or link %j", async o => {
    const w = world(o);
    expect(await w.run("--file", file, "--yes-comment", "--link-section", "Result")).not.toBe(0);
    expect(w.posts()).toHaveLength(1);
    expect(w.errs.join(" ")).toMatch(/inspect the PR before retrying/i);
    expect(w.calls.some(c => c.method === "PATCH")).toBe(false);
  });
});
