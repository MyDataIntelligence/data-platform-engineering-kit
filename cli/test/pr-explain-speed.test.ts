import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const PR = {
  pullRequestId: 42, title: "CSV export", status: "active", isDraft: true,
  description: "## Summary\n\nOne row per invoice.",
  sourceRefName: "refs/heads/feature/1234-csv", targetRefName: "refs/heads/main",
  createdBy: { displayName: "Test Author" }, workItemRefs: [{ id: "1234" }],
  repository: { id: "ours" }, lastMergeCommit: { commitId: "a".repeat(40) }, lastMergeSourceCommit: { commitId: "b".repeat(40) },
  reviewers: [{ displayName: "Test Reviewer", vote: 5 }], mergeStatus: "succeeded",
};
const files = Array.from({ length: 42 }, (_, i) => ({ changeType: i % 2 ? "add" : "edit", item: { path: `/src/file-${i}.py` } }));
const builds = [
  { definition: { id: 1, name: "CI" }, sourceVersion: PR.lastMergeCommit.commitId, status: "completed", result: "succeeded" },
  { definition: { id: 1, name: "CI" }, sourceVersion: PR.lastMergeCommit.commitId, status: "completed", result: "failed" },
  { definition: { id: 2, name: "Lint" }, sourceVersion: PR.lastMergeCommit.commitId, status: "inProgress" },
];
const threads = [
  { id: 1, status: "active", comments: [{ id: 1, content: "Check the CSV header." }] },
  { id: 2, status: "pending", comments: [{ id: 1, content: "Check quoting." }] },
  { id: 3, status: "fixed", comments: [{ id: 1, content: "Done." }] },
  { id: 4, status: "active", comments: [{ id: 1, commentType: "system", content: "System comment." }] },
  { id: 5, status: "active", isDeleted: true, comments: [{ id: 1, content: "Deleted." }] },
];

const KEYS = ["pr", "iterations", "changes", "story", "builds", "threads"] as const;
type Key = typeof KEYS[number];

const routes = (overrides: Partial<Record<Key, Route["respond"]>> = {}): Route[] => [
  { match: /\/pullrequests\/42\?/, respond: overrides.pr ?? (() => ({ body: PR })) },
  { match: /\/pullrequests\/42\/iterations\?/, respond: overrides.iterations ?? (() => ({ body: { value: [{ id: 1 }, { id: 3 }, { id: 2 }] } })) },
  { match: /\/pullrequests\/42\/iterations\/3\/changes\?/, respond: overrides.changes ?? (() => ({ body: { changeEntries: [...files, { changeType: "add", item: { path: "/src", isFolder: true } }, {}] } })) },
  { match: /\/wit\/workitems\/1234\?/, respond: overrides.story ?? (() => ({ body: { fields: { "System.Title": "Invoice export", "System.State": "Active" } } })) },
  { match: /\/build\/builds\?/, respond: overrides.builds ?? (() => ({ body: { value: builds } })) },
  { match: /\/pullrequests\/42\/threads\?/, respond: overrides.threads ?? (() => ({ body: { value: threads } })) },
  { match: /\/refs\?/, respond: ({ url }) => ({ body: { value: [{
    name: "refs/" + new URL(url).searchParams.get("filter"), objectId: PR.lastMergeSourceCommit.commitId,
  }] } }) },
];

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** A timeout is only a deadlock guard for a regression, never the condition for a passing concurrency proof. */
async function reached(promise: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("request barrier not reached")), 10_000); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function controlled(overrides: Partial<Record<Key, Route["respond"]>> = {}) {
  const selected = routes(overrides);
  const f = fakeFetch(selected);
  const gates = Object.fromEntries(KEYS.map((key) => [key, { started: deferred(), release: deferred(), bodyRead: deferred() }])) as Record<Key, { started: ReturnType<typeof deferred>; release: ReturnType<typeof deferred>; bodyRead: ReturnType<typeof deferred> }>;
  const starts: Key[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const index = selected.findIndex((route) => route.match.test(String(input)));
    if (index >= 0 && index < KEYS.length) {
      const key = KEYS[index];
      starts.push(key);
      gates[key].started.resolve();
      await gates[key].release.promise;
      const response = await f.fn(input, init);
      const text = response.text.bind(response);
      response.text = async () => {
        const body = await text();
        gates[key].bodyRead.resolve();
        return body;
      };
      return response;
    }
    return f.fn(input, init);
  };
  const { dir } = makeRepo();
  const result = ctxFor(dir, fetchFn);
  result.ctx.env.DPEK_ADO_CACHE = "0";
  return { ...result, f, starts, gates, releaseAll: () => { for (const key of KEYS) gates[key].release.resolve(); } };
}

async function runImmediate(overrides: Partial<Record<Key, Route["respond"]>> = {}, json = true) {
  const f = fakeFetch(routes(overrides));
  const { dir } = makeRepo();
  const { ctx, lines, errs } = ctxFor(dir, f.fn);
  ctx.env.DPEK_ADO_CACHE = "0";
  const code = await main(["pr", "explain", "--pr", "42", ...(json ? ["--json"] : [])], ctx);
  return { code, lines, errs, calls: f.calls };
}

describe("pr explain reads its independent facts beside the iteration chain", () => {
  it("chooses the reported PR revision and repository even when the first success belongs elsewhere", async () => {
    const success = builds[0];
    const r = await runImmediate({ builds: () => ({ body: { value: [
      { ...success, repository: { id: "elsewhere" } },
      { ...success, sourceBranch: "refs/pull/41/merge" },
      { ...success, sourceVersion: "c".repeat(40) },
      { ...success, triggerInfo: { "pr.sourceSha": "d".repeat(40) } },
      { ...builds[1], repository: { id: "ours" } },
    ] } }) });
    expect(r.code).toBe(0);
    expect(r.calls).toHaveLength(6);
    const facts = JSON.parse(r.lines.join("\n"));
    expect(facts.pipelines).toEqual([{ name: "CI", state: "failed" }]);
    expect(facts).not.toHaveProperty("pipelineWarning");
  });

  it.each(["stale", "missing", "unknown owner"])("withholds a green result when the build is %s", async (why) => {
    const row = { ...builds[0], ...(why === "unknown owner" ? { repository: { id: "" } }
      : { sourceVersion: why === "stale" ? "f".repeat(40) : undefined }) };
    const opts = { builds: () => ({ body: { value: [row] } }) };
    const r = await runImmediate(opts);
    expect(r.code).toBe(0);
    expect(r.calls).toHaveLength(6);
    expect(JSON.parse(r.lines.join("\n"))).toMatchObject({
      pipelines: [], pipelineWarning: expect.stringContaining("could not be verified"), files: 42, threads: { open: 2 },
    });
    const text = await runImmediate(opts, false);
    expect(text.lines.join("\n")).not.toContain("CI succeeded");
    expect(text.lines.join("\n")).toContain("could not be verified");
  });

  it("distinguishes an empty list from an unavailable build service", async () => {
    const missing = await runImmediate({ builds: () => ({ status: 403, body: { message: "private details" } }) });
    const empty = await runImmediate({ builds: () => ({ body: { value: [] } }) });
    expect(JSON.parse(missing.lines.join("\n"))).toMatchObject({ pipelines: [], pipelineWarning: "build list unavailable" });
    expect(missing.lines.join("\n")).not.toContain("private details");
    expect(JSON.parse(empty.lines.join("\n"))).not.toHaveProperty("pipelineWarning");
    expect(empty.calls).toHaveLength(6);
  });

  it("starts four independent reads only after the PR resolves; changes wait for the newest iteration", async () => {
    const c = controlled();
    const done = main(["pr", "explain", "--pr", "42", "--json"], c.ctx);
    try {
      await reached(c.gates.pr.started.promise);
      expect(c.starts).toEqual(["pr"]);
      c.gates.pr.release.resolve();
      // All of these must reach the fetch barrier while the iteration is held.
      // A serial implementation cannot reach this assertion.
      await reached(Promise.all(["iterations", "story", "builds", "threads"].map((key) => c.gates[key as Key].started.promise)));
      expect(new Set(c.starts)).toEqual(new Set(["pr", "iterations", "story", "builds", "threads"]));
      expect(c.starts).not.toContain("changes");
      // The next changes request also starts while the other facts are held.
      c.gates.iterations.release.resolve();
      await reached(c.gates.changes.started.promise);
      // Return the independent facts in a different order from the report.
      c.gates.threads.release.resolve();
      c.gates.builds.release.resolve();
      c.gates.story.release.resolve();
      c.gates.changes.release.resolve();
      expect(await done).toBe(0);
      expect(c.errs).toEqual([]);
      expect(c.f.calls).toHaveLength(7);
      expect(c.f.calls.filter(call => call.url.includes("/refs?"))).toHaveLength(1);
      expect(c.f.calls.every((call) => call.method === "GET")).toBe(true);
      const buildUrl = new URL(c.f.calls.find((call) => call.url.includes("/build/builds?"))!.url);
      expect(Object.fromEntries(buildUrl.searchParams)).toEqual({ branchName: "refs/pull/42/merge", queryOrder: "queueTimeDescending", $top: "5", "api-version": "7.1" });
      const storyUrl = new URL(c.f.calls.find((call) => call.url.includes("/wit/workitems/1234?"))!.url);
      expect(storyUrl.searchParams.get("fields")).toBe("System.Title,System.State");
      expect(JSON.parse(c.lines.join("\n"))).toMatchObject({
        pr: 42, title: PR.title, status: "active", draft: true, author: "Test Author",
        source: "feature/1234-csv", target: "main", story: "AB#1234 Invoice export (Active)", description: PR.description,
        files: 42, changeTypes: { edit: 21, add: 21 }, changedFiles: files.slice(0, 40).map((file) => `${file.changeType} ${file.item.path}`),
        pipelines: [{ name: "CI", state: "succeeded" }, { name: "Lint", state: "inProgress" }],
        threads: { total: 3, open: 2 }, reviewers: ["Test Reviewer: approved with suggestions"], mergeStatus: "succeeded",
      });
      // The order of completion is deliberately independent of the order of the JSON facts.
      const keys = Object.keys(JSON.parse(c.lines.join("\n")));
      expect(keys).toEqual(["pr", "title", "status", "draft", "author", "source", "target", "story", "description", "files", "changeTypes", "changedFiles", "pipelines", "threads", "reviewers", "mergeStatus", "emptyTemplateFields"]);
    } finally {
      c.releaseAll();
      await done.catch(() => undefined);
    }
  });

  it("retains text order, story/build fallbacks and the absence of changes without an iteration", async () => {
    const r = await runImmediate({
      iterations: () => ({ body: { value: [] } }),
      story: () => ({ status: 404, body: { message: "story unavailable" } }),
      builds: () => ({ status: 404, body: { message: "builds unavailable" } }),
    }, false);
    expect(r.code).toBe(0);
    expect(r.errs).toEqual([]);
    expect(r.calls).toHaveLength(5);
    expect(r.calls.some((call) => call.url.includes("/changes?"))).toBe(false);
    const out = r.lines.join("\n");
    const ordered = ["Story: AB#1234", "Description", "Files: 0", "Pipelines: unconfirmed", "build list unavailable", "Threads: 3 (2 open)", "Reviewers: Test Reviewer"];
    for (const text of ordered) expect(out).toContain(text);
    expect(ordered.map((text) => out.indexOf(text))).toEqual(ordered.map((text) => out.indexOf(text)).sort((a, b) => a - b));
  });

  it("does not ask for independent facts if the PR cannot be read, or a story if none is linked", async () => {
    const absent = await runImmediate({ pr: () => ({ status: 404, body: { message: "not found" } }) });
    expect(absent.code).toBe(1);
    expect(absent.calls).toHaveLength(1);
    expect(absent.errs.join("\n")).toContain("PR !42 is not in repository");
    const noStory = await runImmediate({ pr: () => ({ body: { ...PR, workItemRefs: [], sourceRefName: "refs/heads/feature/csv" } }) });
    expect(noStory.code).toBe(0);
    expect(noStory.calls).toHaveLength(6);
    expect(noStory.calls.some((call) => call.url.includes("/wit/workitems/"))).toBe(false);
    expect(JSON.parse(noStory.lines.join("\n"))).not.toHaveProperty("story");
  });

  it("preserves mandatory failure order if threads fail while changes are still outstanding", async () => {
    const c = controlled({
      changes: () => ({ status: 400, body: { message: "changes failed" } }),
      threads: () => ({ status: 400, body: { message: "threads failed" } }),
    });
    const done = main(["pr", "explain", "--pr", "42"], c.ctx);
    try {
      c.gates.pr.release.resolve();
      await reached(Promise.all([c.gates.iterations.started.promise, c.gates.threads.started.promise]));
      c.gates.iterations.release.resolve();
      await reached(c.gates.changes.started.promise);
      c.gates.threads.release.resolve();
      c.gates.story.release.resolve();
      c.gates.builds.release.resolve();
      // The error response is consumed, then its microtasks have a turn to
      // reject the thread read, while changes still remains gated.
      await reached(c.gates.threads.bodyRead.promise);
      await new Promise<void>((resolve) => setImmediate(resolve));
      c.gates.changes.release.resolve();
      expect(await done).toBe(1);
      expect(c.errs.join("\n")).toContain("changes failed");
      expect(c.errs.join("\n")).not.toContain("threads failed");
      expect(c.lines).toEqual([]);
    } finally {
      c.releaseAll();
      await done.catch(() => undefined);
    }
  });

  it("still fails on a threads-only error or an iteration error, without a changes read after the latter", async () => {
    const thread = await runImmediate({ threads: () => ({ status: 400, body: { message: "threads failed" } }) });
    expect(thread.code).toBe(1);
    expect(thread.errs.join("\n")).toContain("threads failed");
    const iteration = await runImmediate({ iterations: () => ({ status: 400, body: { message: "iteration failed" } }) });
    expect(iteration.code).toBe(1);
    expect(iteration.errs.join("\n")).toContain("iteration failed");
    expect(iteration.calls.some((call) => call.url.includes("/changes?"))).toBe(false);
  });
});
