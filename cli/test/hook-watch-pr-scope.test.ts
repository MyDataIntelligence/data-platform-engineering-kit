import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh } from "./helpers.js";

const head = "1".repeat(40), target = "2".repeat(40), merge = "3".repeat(40);
const branch = "refs/heads/topic";
const repo = { id: "own-id", name: "test-repo", project: { id: "own-project", name: "test-project" } };
function pr(id: number, targetRef = "main") {
  return {
    pullRequestId: id, title: "Proof", status: "active", repository: repo,
    sourceRefName: branch, targetRefName: `refs/heads/${targetRef}`,
    lastMergeSourceCommit: { commitId: head }, lastMergeTargetCommit: { commitId: target },
    lastMergeCommit: { commitId: merge },
    description: "<!-- dpek:tldr -->\n> **TL;DR** Old brief.\n> ✅ pipeline green\n\n## Summary\n\nRetain a rule once.",
  };
}

function world(mode: "one" | "two" | "pages") {
  const { dir } = makeRepo();
  sh(dir, ["switch", "-c", "topic"]);
  const f = fakeFetch([
    { match: /pullrequests\?/, respond: call => {
      const next = new URL(call.url).searchParams.has("continuationToken");
      return {
        body: { value: next ? [pr(43, "release")] : mode === "two" ? [pr(42), pr(43, "release")] : [pr(42)] },
        headers: mode === "pages" && !next ? { "x-ms-continuationtoken": "next" } : {},
      };
    } },
    { match: /pullrequests\/42\?/, respond: () => ({ body: pr(42) }) },
    { method: "PATCH", match: /pullrequests\/42\?/, respond: () => ({ body: pr(42) }) },
    { match: /pullrequests\/42\/threads/, respond: () => ({ body: { value: [] } }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
    { match: /\/refs\?/, respond: call => {
      const filter = new URL(call.url).searchParams.get("filter");
      return { body: { value: [{ name: `refs/${filter}`, objectId: filter === "heads/topic" ? head : target }] } };
    } },
    { match: /build\/builds\?/, respond: call => {
      const ref = new URL(call.url).searchParams.get("branchName");
      return { body: { value: [{
        id: 8, repository: repo, sourceVersion: ref === "refs/pull/42/merge" ? merge : head,
        sourceBranch: ref, status: "completed", result: "succeeded", definition: { id: 1, name: "CI" },
      }] } };
    } },
  ]);
  const c = ctxFor(dir, f.fn);
  c.ctx.env.DPEK_ADO_CACHE = "0";
  c.ctx.stdin = () => "{}";
  return { ...c, dir, f, run: () => main(["hook", "watch", "--command", "dpek commit --push"], c.ctx) };
}

it.each(["two", "pages"] as const)("automatic watch does not pick or refresh one of several PRs (%s)", async mode => {
  const w = world(mode);
  expect(await w.run()).toBe(0);
  expect(w.errs).toEqual([]);
  expect(w.f.calls.map(c => c.method)).toEqual(mode === "pages" ? ["GET", "GET"] : ["GET"]);
  expect(w.f.calls.every(c => c.url.includes("/pullrequests?"))).toBe(true);
});

it("still reports a verified result for a single PR with no automatic description edit", async () => {
  const w = world("one");
  expect(await w.run()).toBe(2);
  expect(w.errs.join("\n")).toContain("Succeeded.");
  expect(w.f.calls.every(c => c.method === "GET")).toBe(true);
  expect(w.f.calls.some(c => c.url.includes("/threads"))).toBe(false);
  expect(w.f.calls.some(c => decodeURIComponent(c.url).includes("refs/pull/42/merge"))).toBe(true);
});

it("does not start watching after the checkout switched to a different branch", async () => {
  const w = world("one");
  w.ctx.sleep = async () => { sh(w.dir, ["switch", "-c", "another"]); };
  expect(await main(["hook", "watch", "--command", "dpek commit --push", "--delay", "1"], w.ctx)).toBe(0);
  expect(w.errs).toEqual([]);
  expect(w.f.calls).toEqual([]);
});

it("ignores a different tool working directory before contacting the service", async () => {
  const w = world("one");
  w.ctx.stdin = () => JSON.stringify({ cwd: w.dir, tool_input: { command: "dpek commit --push", workdir: ".." } });
  expect(await main(["hook", "watch", "--client", "claude"], w.ctx)).toBe(0);
  expect(w.errs).toEqual([]);
  expect(w.f.calls).toEqual([]);
});
