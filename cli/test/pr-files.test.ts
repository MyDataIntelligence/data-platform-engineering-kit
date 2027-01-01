import { existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { observeSpawns } from "../src/lib/proc.js";
import { TEAM_FILE } from "../src/lib/team.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const head = "b".repeat(40);
const last = "c".repeat(40);
const files = [
  { type: "edit", path: "/app/items.py" },
  { type: "add", path: "/tests/test_items.py" },
];

function setup(opts: {
  problem?: "repeat" | "error" | "incomplete"; source?: string; noHead?: boolean; empty?: boolean; parallel?: string;
  wrongPr?: boolean; blocked?: boolean; extra?: { path: string; type?: string }[];
} = {}) {
  const { dir, bare } = makeRepo();
  const source = opts.source === "HEAD" ? sh(dir, ["rev-parse", "HEAD"]) : opts.source ?? head;
  const skips: number[] = [];
  const f = fakeFetch([
    { match: /pullrequests\/7\?/, respond: () => ({ body: {
      pullRequestId: opts.wrongPr ? 8 : 7, title: "Export", status: "active", sourceRefName: "refs/heads/feature/export",
      targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: last },
    } }) },
    { match: /pullrequests\/7\/iterations\?/, respond: () => opts.blocked ? { status: 403, body: { message: "no iteration access" } } : ({ body: { value: opts.empty ? [] : [
      { id: 5, sourceRefCommit: opts.noHead ? undefined : { commitId: source } },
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
      return { body: { changeEntries: [
        { changeType: "add", item: { path: files[1].path } },
        ...(opts.extra ?? []).map(f => ({ changeType: f.type ?? "edit", item: { path: f.path } })),
      ], nextSkip: opts.problem === "repeat" ? 2 : 0 } };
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
  return { ...c, run, dir, bare, calls: f.calls, skips, peak: () => peak, pending: () => active };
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

describe("pr changes --tests", () => {
  it("uses the same paged GETs and one index listing, preserving dirty files and refs and never running team commands", async () => {
    const s = setup({ parallel: "2", extra: [{ path: "/app/rates.py" }, { path: "/tests/test_old.py", type: "delete" }] });
    write(s.dir, TEAM_FILE, "tests:\n  command: do-not-execute {tests}\n  setup: do-not-install\n  map:\n    - source: app/items.py\n      tests: qa/*.robot\n");
    write(s.dir, "qa/items.robot", "*** Test Cases ***\n");
    write(s.dir, "tests/test_items.py", "from app import items\nraise RuntimeError('private text')\n");
    write(s.dir, "tests/test_old.py", "from app import items, rates\n");
    write(s.dir, "tests/test_rates.py", "from app import rates\n");
    write(s.dir, "scripts/integration.py", "from app import items, rates\nassert items and rates\n");
    write(s.dir, "scripts/smoke.sh", "python app/items.py\n");
    write(s.dir, "scripts/unrelated.py", "from app import items, rates\n");
    sh(s.dir, ["add", "."]);
    write(s.dir, "dirty.txt", "work in progress");
    const snapshot = () => ["show-ref", "status --porcelain", "rev-parse HEAD"].map(cmd => sh(s.dir, cmd.split(" ")));
    const before = snapshot();
    const calls: string[] = [];
    observeSpawns((cmd, args) => calls.push([cmd, ...args].join(" ")));
    try {
      expect(await s.run("pr", "changes", "--tests", "--json"), s.errs.join("\n")).toBe(0);
    } finally { observeSpawns(undefined); }
    expect(snapshot()).toEqual(before);
    expect(existsSync(join(s.dir, ".git", "dpek", "pr-targets.json"))).toBe(false);
    expect(s.peak()).toBe(2);
    expect(s.skips).toEqual([0, 2]);
    expect(s.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "GET"]);
    expect(calls.filter(c => c.includes("ls-files"))).toHaveLength(1);
    expect(calls.every(c => /^git (?:rev-parse|config --get|-c core.fsmonitor=false ls-files) /.test(c))).toBe(true);
    expect(JSON.parse(s.lines[0])).toMatchObject({
      id: 7, iteration: 5, head, checkout: before[2], checkoutMatchesHead: false, changed: 4,
      tests: [
        { file: "qa/items.robot", reason: "team tests.map", for: ["app/items.py"] },
        { file: "tests/test_items.py", reason: "changed test" },
        { file: "scripts/integration.py", reason: "matches multiple changed files", for: ["app/items.py", "app/rates.py"] },
        { file: "scripts/smoke.sh", for: ["app/items.py"] },
        { file: "tests/test_rates.py", for: ["app/rates.py"] },
      ],
    });
    expect(s.lines[0]).toContain("Checkout differs");
    expect(s.lines[0]).not.toMatch(/do-not-|private text|commands|diff --git/);
  });

  it("finds a standalone check of two TS modules and distinguishes a matching commit from a clean checkout", async () => {
    const s = setup({ source: "HEAD", extra: [{ path: "/web/tax.ts" }, { path: "/web/total.ts" }] });
    const imports = "import { tax } from '../tax';\nimport { total } from '../total';\n";
    write(s.dir, "web/tests/helper.ts", imports);
    write(s.dir, "web/tests/purchase.ts", imports + "expect(total(tax())).toBe(5);\n");
    sh(s.dir, ["add", "."]);
    expect(await s.run("pr", "changes", "--tests", "--json")).toBe(0);
    const result = JSON.parse(s.lines[0]);
    expect(result.checkoutMatchesHead).toBe(true);
    expect(result.note).toContain("uncommitted edits");
    expect(result.tests).toEqual([{ file: "web/tests/purchase.ts", reason: "matches multiple changed files", for: ["web/tax.ts", "web/total.ts"] }]);
  });

  it("reports missing tests and an unknown revision without treating the previous merge source as the head", async () => {
    const s = setup({ noHead: true });
    expect(await s.run("pr", "changes", "--tests")).toBe(0);
    const text = s.lines.join("\n");
    expect(text).toContain("head unknown");
    expect(text).toContain("No local test identified");
    expect(text).toContain("tests/test_items.py");
    expect(text).not.toContain(last);
  });

  it("skips unsafe paths, a linked test folder and a linked team file without exposing their contents", async () => {
    const s = setup({ extra: [{ path: "/../outside/test_escape.py" }, { path: "/C:\\escape.py" }, { path: "/tests/test_x.py\nhidden" }] });
    write(s.dir, "../outside/test_items.py", "from app import items\n");
    write(s.dir, "../outside/test_escape.py", "from app import items\n");
    write(s.dir, "../outside/skills/_shared/references/team.yaml", "tests:\n  map:\n    - source: app/**\n      tests: README.md\n");
    for (const dir of ["tests", ".agents"]) symlinkSync(join(s.dir, "../outside"), join(s.dir, dir), process.platform === "win32" ? "junction" : "dir");
    expect(await s.run("pr", "changes", "--tests", "--json")).toBe(0);
    expect(JSON.parse(s.lines[0]).tests).toEqual([]);
    expect(s.lines[0]).toContain("Unsafe");
    expect(s.lines[0]).toContain("team.yaml");
    expect(s.lines[0]).not.toMatch(/escape|outside|hidden|README/);
  });

  it("bounds the list, omits oversized files and keeps matching when local mapping rules are malformed", async () => {
    const s = setup();
    write(s.dir, TEAM_FILE, "tests:\n  map: [{source: app/**, tests: [123]}]\n");
    write(s.dir, "tests/test_items.py", "x".repeat(70_000));
    for (let i = 0; i < 10; i++) write(s.dir, "tests/test_flow_" + i + ".py", "from app import items\n");
    sh(s.dir, ["add", "."]);
    expect(await s.run("pr", "changes", "--tests", "--json")).toBe(0);
    const data = JSON.parse(s.lines[0]);
    expect(data.tests).toHaveLength(8);
    expect(JSON.stringify(data.tests)).not.toContain("test_items.py");
    expect(data.unknown.join(" ")).toMatch(/tests\.map.*oversized.*limited selection/);
  });

  it("refuses a bare clone without making a checkout", async () => {
    const s = setup();
    const ctx = { ...s.ctx, cwd: s.bare };
    const refs = sh(s.bare, ["worktree", "list", "--porcelain"]);
    expect(await main(["--json", "pr", "changes", "--pr", "7", "--tests"], ctx)).not.toBe(0);
    expect(sh(s.bare, ["worktree", "list", "--porcelain"])).toBe(refs);
    expect(s.calls).toEqual([]);
  });

  it("does not return a partial selection when a later page is missing", async () => {
    const s = setup({ problem: "incomplete" });
    s.ctx.env.DPEK_REPEAT_FILE = join(s.dir, "repeat.json");
    expect(await s.run("pr", "changes", "--tests", "--json")).not.toBe(0);
    expect(s.skips).toEqual([0, 2]);
    expect(s.lines).toEqual([]);
    expect(existsSync(s.ctx.env.DPEK_REPEAT_FILE)).toBe(false);
  });

  it("rejects a missing PR or incompatible flags before any request", async () => {
    const s = setup();
    expect(await main(["pr", "changes", "--tests"], s.ctx)).not.toBe(0);
    for (const args of [["--files-only"], ["--page", "1"], ["--paths", "app/**"], ["--since-iteration", "1"]])
      expect(await s.run("pr", "changes", "--tests", ...args)).not.toBe(0);
    expect(s.calls).toEqual([]);
  });
});
