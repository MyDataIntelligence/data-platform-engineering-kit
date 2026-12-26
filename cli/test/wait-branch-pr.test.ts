import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { knownPrTarget } from "../src/lib/prTarget.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const head = "2".repeat(40);
const target = "3".repeat(40);
const merge = "4".repeat(40);
const branch = "refs/heads/topic";
const repo = { id: "repo-1", name: "test-repo", project: { id: "project-1", name: "test-project" } };
const legacy = "<!-- dpek:tldr -->\n> **TL;DR** Old result. Ready to merge.\n> ✅ pipeline green\n\n## Summary\nRetain this example.";
const legacyWithoutGreen = "<!-- dpek:tldr -->\n> **TL;DR** Outdated summary.\n\n## Summary\nRetain this example.";
const command = ["wait", "--branch", "topic", "--json"];

function world(o: {
  list?: (at: number) => number[];
  later?: boolean;
  status?: (at: number) => string;
  detail?: (read: number) => object;
  description?: string;
} = {}) {
  const { dir } = makeRepo();
  let time = 0;
  let details = 0;
  let description = o.description ?? "";
  const pr = (id: number) => ({
    pullRequestId: id, title: "Test proof", status: "active", sourceRefName: branch, repository: repo,
    targetRefName: id === 42 ? "refs/heads/main" : "refs/heads/staging",
    lastMergeSourceCommit: { commitId: head }, lastMergeTargetCommit: { commitId: target },
    lastMergeCommit: { commitId: merge }, description,
  });
  const list: Route = { match: /\/pullrequests\?/, respond: (req) => {
    if (o.later) {
      if (new URL(req.url).searchParams.has("continuationToken")) return { body: { value: [pr(43)] } };
      return { body: { value: [pr(42)] }, headers: { "x-ms-continuationtoken": "two" } };
    }
    return { body: { value: (o.list?.(time) ?? [42]).map(pr) } };
  } };
  const f = fakeFetch([
    list,
    { match: /\/pullrequests\/42\?/, respond: () => ({ body: { ...pr(42), ...o.detail?.(++details) } }) },
    { match: /\/pullrequests\/42\/threads/, respond: () => ({ body: { value: [] } }) },
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: branch, objectId: head }, { name: "refs/heads/main", objectId: target }] } }) },
    { match: /\/builds\?/, respond: ({ url }) => {
      const status = o.status?.(time) ?? "completed";
      return { body: { value: [{
        id: 8, definition: { id: 4, name: "ci" }, repository: repo,
        status, result: status === "completed" ? "succeeded" : undefined,
        sourceVersion: merge, sourceBranch: new URL(url).searchParams.get("branchName"),
      }] } };
    } },
    { match: /\/policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
    { method: "PATCH", match: /\/pullrequests\/42\?/, respond: ({ body }) => {
      description = body.description;
      return { body: pr(42) };
    } },
  ]);
  const c = ctxFor(dir, f.fn);
  c.ctx.now = () => time;
  c.ctx.sleep = async ms => { time += ms; };
  c.ctx.env.DPEK_ADO_CACHE = "0";
  return { ...c, dir, f, description: () => description };
}

describe("explicit branch wait binds PR identity before acting", () => {
  it.each([false,true])("refuses two targets, including pagination (%s), before reading or editing either PR", async later => {
    const w = world({ list: () => [42,43], later, description: legacy });
    expect(await main(command, w.ctx)).toBe(1);
    expect(JSON.parse(w.lines[0])).toMatchObject({ done: false, error: expect.stringContaining("more than one active pull request") });
    expect(w.errs.join("\n")).toContain("pass --pr <number|url>");
    expect(w.errs.join("\n")).not.toContain("next: dpek wait --branch");
    expect(w.f.calls).toHaveLength(later ? 2 : 1);
    expect(w.f.calls.every(c => c.method === "GET" && /\/pullrequests\?/.test(c.url))).toBe(true);
    expect(w.description()).toBe(legacy);
    expect(knownPrTarget(w.dir, "topic")).toBeUndefined();
  });

  it("refuses a second active target that appears during polling", async () => {
    const w = world({ list: at => at ? [42,43] : [42], status: at => at ? "completed" : "inProgress" });
    expect(await main(command, w.ctx)).toBe(1);
    expect(JSON.parse(w.lines[0])).toMatchObject({ done: false, error: expect.stringContaining("more than one active pull request") });
    expect(w.f.calls.filter(c => /\/builds\?/.test(c.url))).toHaveLength(1);
    expect(w.f.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("does not retarget a branch watch to a different unique PR during polling", async () => {
    const w = world({ list: at => at ? [43] : [42], status: () => "inProgress" });
    expect(await main(command, w.ctx)).toBe(1);
    expect(JSON.parse(w.lines[0])).toMatchObject({ done: false, error: expect.stringContaining("active pull request for this branch changed") });
    expect(w.f.calls.some(c => /pullrequests\/43\?/.test(c.url))).toBe(false);
    expect(w.f.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("keeps the legacy summary refresh on the uniquely verified PR", async () => {
    const w = world({ description: legacy });
    expect(await main(command, w.ctx)).toBe(0);
    expect(JSON.parse(w.lines[0])).toMatchObject({ done: true, failed: false, outcome: expect.stringContaining("succeeded") });
    expect(w.f.calls.filter(c => /\/pullrequests\?/.test(c.url))).toHaveLength(1);
    expect(w.f.calls.filter(c => /\/threads\?/.test(c.url))).toHaveLength(1);
    expect(w.f.calls.filter(c => c.method === "PATCH")).toHaveLength(1);
    expect(w.description()).not.toContain("pipeline green");
    expect(w.description()).toContain("Retain this example.");
    expect(knownPrTarget(w.dir, "topic")).toMatchObject({ pr: 42, target: "main" });
  });

  it.each([
    { targetRefName: "refs/heads/staging" },
    { lastMergeSourceCommit: { commitId: "5".repeat(40) } },
    { lastMergeTargetCommit: { commitId: "5".repeat(40) } },
    { lastMergeCommit: { commitId: "5".repeat(40) } },
  ])("prevents a final write and a stale success if the PR changed (%j)", async change => {
    const w = world({ description: legacyWithoutGreen, detail: read => read === 1 ? {} : change });
    expect(await main(command, w.ctx)).toBe(1);
    expect(JSON.parse(w.lines[0])).toMatchObject({ done: false, error: expect.stringContaining("pass --pr") });
    expect(w.f.calls.filter(c => /\/pullrequests\/42\?/.test(c.url))).toHaveLength(2);
    expect(w.f.calls.every(c => c.method === "GET")).toBe(true);
    expect(w.description()).toBe(legacyWithoutGreen);
  });

  it("keeps a number explicitly scoped even when the branch has two PRs", async () => {
    const w = world({ list: () => [42,43] });
    expect(await main(["wait", "--pr", "42", "--json"], w.ctx)).toBe(0);
    expect(JSON.parse(w.lines[0])).toMatchObject({ done: true, what: "PR !42", failed: false });
    expect(w.f.calls.some(c => /\/pullrequests\?/.test(c.url))).toBe(false);
  });
});
