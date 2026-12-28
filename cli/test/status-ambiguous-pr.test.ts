import { afterEach, expect, it, vi } from "vitest";
import { commands, main } from "../src/router.js";
import * as reviewTodos from "../src/lib/reviewTodos.js";
import { getStatus } from "../src/lib/status.js";
import { ctxFor, fakeFetch, sh, tmp, write } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";

const branch = "feature/7-test";
const merge = "a".repeat(40);
const listed = (pullRequestId: number, target: string, status = "active") => ({
  pullRequestId, title: `Change for ${target}`, status, sourceRefName: `refs/heads/${branch}`,
  targetRefName: `refs/heads/${target}`, lastMergeCommit: { commitId: merge },
  lastMergeSourceCommit: { commitId: "b".repeat(40) }, repository: { project: { id: "project" } },
});

function setup(mode: "one" | "completed" | "same-page" | "two-pages", set = false, change = {}) {
  const parent = newParent();
  const a = makeNamedRepo(parent, "repo-a");
  const repos = [{ name: "repo-a", source: a.dir, path: a.dir }];
  if (set) {
    const b = makeNamedRepo(parent, "repo-b");
    repos.push({ name: "repo-b", source: b.dir, path: b.dir });
    write(parent, ".dpek-set.json", JSON.stringify({ story: 7, branch, repos }));
  }
  for (const repo of repos) sh(repo.path, ["checkout", "-b", branch]);
  const first = listed(41, "main");
  const second = listed(42, "staging");
  const http = fakeFetch([
    ...storyRoutes(7, { title: "Keep both targets", state: "Active" }),
    { match: /repositories\/repo-a\/pullrequests\?.*searchCriteria/, respond: ({ url }) => {
      if (new URL(url).searchParams.get("continuationToken") === "next") return { body: { value: [second] } };
      const value = mode === "completed" ? [listed(41, "main", "completed")] :
        mode === "same-page" ? [second, first] : [first];
      return { body: { value }, ...(mode === "two-pages" ? { headers: { "x-ms-continuationtoken": "next" } } : {}) };
    } },
    { match: /repositories\/repo-b\/pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [] } }) },
    { match: /pullrequests\/41\?/, respond: () => ({ body: { ...first, ...change } }) },
    { match: /pullrequests\/41\/threads/, respond: () => ({ body: { value: [] } }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: first.sourceRefName, objectId: first.lastMergeSourceCommit.commitId }] } }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [{ id: 9, sourceVersion: merge, status: "completed", result: "succeeded", definition: { id: 1, name: "ci" } }] } }) },
  ]);
  const { ctx, lines, errs } = ctxFor(a.dir, http.fn);
  const run = async (...argv: string[]) => {
    lines.length = 0;
    expect(await main(["status", ...argv], ctx, commands), errs.join("\n")).toBe(0);
    return lines.join("\n");
  };
  return { dir: a.dir, run, calls: http.calls, ctx, lines };
}

afterEach(() => vi.restoreAllMocks());

it.each([{ pullRequestId: 42 }, { status: undefined }, { repository: { name: "another-repo" } }])(
  "keeps a rejected PR detail out of publication and review callbacks (%o)", async change => {
    const sync = vi.spyOn(reviewTodos, "syncReviewTodos");
    const onActive = vi.fn();
    const { ctx } = setup("one", false, change);
    const result = await getStatus(ctx, { reviewTodos: true, onActive });
    expect(result.checks).not.toBe("green");
    expect(onActive).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });

it.each(["same-page", "two-pages"] as const)("reports ambiguity in text and JSON for %s", async (mode) => {
  const sync = vi.spyOn(reviewTodos, "syncReviewTodos");
  const { run, calls, dir } = setup(mode);
  write(dir, "pending.txt", "keep local status");
  const output = JSON.parse(await run("--json"));
  expect(output).toMatchObject({
    activePrIds: [41, 42], pr: null, checks: "none", pipeline: [], openThreads: 0, branch, dirty: true, changed: 1,
    warnings: [expect.stringContaining("pipeline and review threads")],
    story: { id: 7, title: "Keep both targets" },
    next: expect.stringContaining("dpek pr checks --pr <id>"),
  });
  const prCalls = calls.filter(({ url }) => /\/pullrequests/.test(url));
  expect(prCalls).toHaveLength(mode === "two-pages" ? 2 : 1);
  expect(prCalls.every(({ url }) => /searchCriteria/.test(url))).toBe(true);
  expect(calls.some(({ url }) => /build\/builds/.test(url))).toBe(false);
  expect(sync).not.toHaveBeenCalled();

  const text = await run();
  expect(text).toContain("PR: multiple active PRs (!41, !42)");
  expect(text).toContain("Working tree: uncommitted changes");
  expect(text).not.toMatch(/Open threads:|Pipeline:|green and no open threads|create the PR/i);
});

it("confirms the unique PR's live source and build policies before reporting green", async () => {
  const { run, calls } = setup("one");
  const output = JSON.parse(await run("--json"));
  expect(output).toMatchObject({ pr: { id: 41 }, checks: "green", openThreads: 0 });
  expect(output).not.toHaveProperty("activePrIds");
  expect(calls.map(c => new URL(c.url).pathname.split("/_apis/")[1]).sort()).toEqual([
    "build/builds", "git/repositories/repo-a/pullrequests", "git/repositories/repo-a/pullrequests/41",
    "git/repositories/repo-a/pullrequests/41/threads", "git/repositories/repo-a/refs", "policy/evaluations", "wit/workitems/7",
  ]);
});

it("marks the ambiguous set row and keeps resume local", async () => {
  const { run, calls } = setup("two-pages", true);
  const output = JSON.parse(await run("--all-repos", "--json"));
  expect(output.repos).toMatchObject([
    { repo: "repo-a", pr: "ambiguous", pipeline: "?", failed: false, status: { activePrIds: [41, 42], pr: null }, result: expect.stringContaining("dpek pr checks --pr <id>") },
    { repo: "repo-b", pr: "none", failed: false, status: { pr: null } },
  ]);
  expect(await run("--all-repos")).toContain("multiple active PRs (!41, !42)");
  calls.length = 0;
  expect(JSON.parse(await run("--all-repos", "--resume", "--json"))).toMatchObject({ mode: "resume" });
  expect(calls).toEqual([]);
});

it.each(["two-pages", "completed"] as const)("checks skipped publication with %s", async (mode) => {
  const { ctx, lines, calls, dir } = setup(mode, true);
  const proof = tmp("dpek-proof-");
  write(proof, "repo-a.md", "Functional check kept its expected result.");
  expect(sh(dir, ["rev-parse", "HEAD"])).toBe(sh(dir, ["rev-parse", "origin/main"]));
  const result = await main(["commit", "--pr", "--all-repos", "--target", "main", "--body-dir", proof, "--json"], ctx, commands);
  const [row] = JSON.parse(lines[0]).repos;
  if (mode === "two-pages") {
    expect(result).toBe(1);
    expect(row).toMatchObject({
      failed: true, result: "skipped: publication not confirmed",
      error: expect.stringMatching(/multiple active PRs \(!41, !42\).*dpek pr checks --pr <id>/),
    });
    expect(row.error).not.toMatch(/run dpek (?:commit|pr create)/);
  } else {
    expect(result).toBe(0);
    expect(row).toMatchObject({ failed: false, status: { pr: { id: 41, status: "completed" } } });
    expect(row.status).not.toHaveProperty("activePrIds");
  }
  expect(calls.every(({ method }) => method === "GET")).toBe(true);
});
