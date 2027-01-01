import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const head = "b".repeat(40);
const last = "c".repeat(40);
const files = [
  { type: "edit", path: "/app/items.py" },
  { type: "add", path: "/tests/test_items.py" },
];

function setup(opts: { problem?: "repeat" | "error" | "incomplete"; source?: string; noHead?: boolean; empty?: boolean; parallel?: string; wrongPr?: boolean; blocked?: boolean } = {}) {
  const { dir } = makeRepo();
  const skips: number[] = [];
  const f = fakeFetch([
    { match: /pullrequests\/7\?/, respond: () => ({ body: {
      pullRequestId: opts.wrongPr ? 8 : 7, title: "Export", status: "active", sourceRefName: "refs/heads/feature/export",
      targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: last },
    } }) },
    { match: /pullrequests\/7\/iterations\?/, respond: () => opts.blocked ? { status: 403, body: { message: "no iteration access" } } : ({ body: { value: opts.empty ? [] : [
      { id: 5, sourceRefCommit: opts.noHead ? undefined : { commitId: opts.source ?? head } },
      { id: 1, sourceRefCommit: { commitId: last } },
    ] } }) },
    { match: /pullrequests\/7\/iterations\/5\/changes\?/, respond: call => {
      const skip = Number(new URL(call.url).searchParams.get("$skip"));
      skips.push(skip);
      if (!skip) return { body: { changeEntries: [
        { changeType: "edit, encoding", item: { path: files[0].path } },
        { item: { path: "/app", isFolder: true } },
      ], nextSkip: 2 } };
      if (opts.problem === "incomplete") return { body: {} };
      if (opts.problem === "error") return { status: 403, body: { message: "no second page" } };
      return { body: { changeEntries: [{ changeType: "add", item: { path: files[1].path } }], nextSkip: opts.problem === "repeat" ? 2 : 0 } };
    } },
    { match: /pullrequests\/7\/threads\?/, respond: () => ({ body: { value: [] } }) },
  ]);
  let active = 0, peak = 0;
  const c = ctxFor(dir, async (input, init) => {
    peak = Math.max(peak, ++active);
    try {
      await new Promise(resolve => setImmediate(resolve));
      return await f.fn(input, init);
    } finally { active--; }
  });
  if (opts.parallel) c.ctx.env.DPEK_PARALLEL = opts.parallel;
  const run = (...args: string[]) => main([...args, "--pr", "7"], c.ctx);
  return { ...c, run, dir, calls: f.calls, skips, peak: () => peak, pending: () => active };
}

describe("the files of a PR across pages", () => {
  it("includes the test on the second page of the latest iteration, ignoring folders", async () => {
    const s = setup();
    expect(await s.run("review", "show", "--no-diff", "--json"), s.errs.join("\n")).toBe(0);
    expect(JSON.parse(s.lines[0]).changes).toEqual(files);
    expect(s.skips).toEqual([0, 2]);
  });

  it.each(["error", "repeat", "incomplete"] as const)("never publishes a partial review list on a second-page %s", async problem => {
    const s = setup({ problem });
    expect(await s.run("review", "show", "--no-diff", "--json")).not.toBe(0);
    expect(s.skips).toEqual([0, 2]);
    expect(s.lines.join("\n")).not.toContain(files[0].path);
  });
});

describe("pr changes --files-only", () => {
  it.each([["1", 1], ["2", 2], ["12", 2]] as const)("limits concurrent PR and iteration reads with DPEK_PARALLEL=%s", async (parallel, peak) => {
    const s = setup({ parallel });
    expect(await s.run("pr", "changes", "--files-only", "--json"), s.errs.join("\n")).toBe(0);
    expect(s.peak()).toBe(peak);
    expect(s.skips).toEqual([0, 2]);
    expect(JSON.parse(s.lines[0]).files).toEqual(files);
  });

  it("rejects a link outside the checkout before any request", async () => {
    const s = setup();
    expect(await main(["pr", "changes", "--files-only", "--pr", "https://dev.azure.com/ferron-test/test-project/_git/other/pullrequest/7"], s.ctx)).not.toBe(0);
    expect(s.calls).toEqual([]);
  });

  it("finishes both reads and reports the wrong PR first, without requesting any changes", async () => {
    const s = setup({ parallel: "2", wrongPr: true, blocked: true });
    expect(await s.run("pr", "changes", "--files-only")).not.toBe(0);
    expect(s.pending()).toBe(0);
    expect(s.calls).toHaveLength(2);
    expect(s.errs.join("\n")).toContain("did not return PR !7");
    expect(s.skips).toEqual([]);
  });

  it("stops at a wrong PR without reading iterations when sequential", async () => {
    const s = setup({ parallel: "1", wrongPr: true });
    expect(await s.run("pr", "changes", "--files-only")).not.toBe(0);
    expect(s.calls).toHaveLength(1);
    expect(s.skips).toEqual([]);
  });

  it("reports an unavailable iteration without falling back to a Git fetch", async () => {
    const s = setup({ blocked: true });
    expect(await s.run("pr", "changes", "--files-only")).not.toBe(0);
    expect(s.pending()).toBe(0);
    expect(s.calls).toHaveLength(2);
    expect(s.errs.join("\n")).toContain("403");
    expect(s.skips).toEqual([]);
  });

  it("reports the iteration commit, local HEAD and paths without fetching or touching a dirty checkout", async () => {
    const s = setup();
    write(s.dir, "local.txt", "work in progress\n");
    const snapshot = () => ["show-ref", "status --porcelain", "rev-parse HEAD"].map(cmd => sh(s.dir, cmd.split(" ")));
    const before = snapshot();
    expect(await s.run("pr", "changes", "--files-only", "--json"), s.errs.join("\n")).toBe(0);
    expect(JSON.parse(s.lines[0])).toEqual({
      id: 7, source: "feature/export", target: "main", iteration: 5, head, checkout: before[2], files,
    });
    expect(snapshot()).toEqual(before);
    expect(s.skips).toEqual([0, 2]);
    expect(s.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "GET"]);
  });

  it("keeps the text list compact and distinct from a patch", async () => {
    const s = setup();
    expect(await s.run("pr", "changes", "--files-only")).toBe(0);
    const text = s.lines.join("\n");
    expect(text).toContain("PR !7 feature/export -> main");
    expect(text).toContain("iteration 5");
    expect(text).toContain("head " + head);
    expect(text).toContain("checkout " + sh(s.dir, ["rev-parse", "HEAD"]));
    expect(text).toContain("edit /app/items.py\nadd /tests/test_items.py");
    expect(text).not.toContain("--- diff");
  });

  it("never substitutes a previous merge source for an unknown iteration head", async () => {
    const s = setup({ noHead: true });
    expect(await s.run("pr", "changes", "--files-only", "--json")).toBe(0);
    expect(JSON.parse(s.lines[0])).toMatchObject({ head: null, lastMergeSource: last, files });
    s.lines.length = 0;
    expect(await s.run("pr", "changes", "--files-only")).toBe(0);
    const text = s.lines.join("\n");
    expect(text).toContain("head unknown");
    expect(text).toContain("last merge source " + last);
  });

  it.each(["bad-id", "0".repeat(40)])("rejects an invalid iteration commit as evidence (%s)", async source => {
    const s = setup({ source });
    expect(await s.run("pr", "changes", "--files-only", "--json")).toBe(0);
    expect(JSON.parse(s.lines[0])).toMatchObject({ head: null, lastMergeSource: last });
  });

  it("does not invent an empty list when the PR has no iteration", async () => {
    const s = setup({ empty: true });
    expect(await s.run("pr", "changes", "--files-only")).not.toBe(0);
    expect(s.errs.join("\n")).toContain("no iteration");
    expect(s.skips).toEqual([]);
  });

  it.each(["error", "repeat", "incomplete"] as const)("returns no file list on a second-page %s", async problem => {
    const s = setup({ problem });
    expect(await s.run("pr", "changes", "--files-only", "--json")).not.toBe(0);
    expect(s.skips).toEqual([0, 2]);
    expect(s.lines.join("\n")).not.toContain(files[0].path);
  });

  it.each(["--page", "--since-iteration", "--paths"])("rejects %s before looking up the PR", async flag => {
    const s = setup();
    expect(await s.run("pr", "changes", "--files-only", flag, "1")).not.toBe(0);
    expect(s.errs.join("\n")).toContain("--files-only cannot");
    expect(s.calls).toEqual([]);
  });
});
