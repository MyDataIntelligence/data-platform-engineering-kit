import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { passingSummary, provenRun, withProof } from "../src/lib/testPass.js";
import { countsOf, recordLocalRun, type LocalRun } from "../src/lib/localTests.js";
import { backgroundFile } from "../src/lib/testBackground.js";
import { testChanged } from "../src/lib/testChanged.js";
import { sameTestTree, withTestIndex, workTree } from "../src/lib/testTree.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

describe("test changed --require-pass evidence", () => {
  it.each([
    "Ran 4 tests in 0.02s\r\n\r\nOK (skipped=1)\r\n",
    "=== 3 passed, 1 skipped, 2 warnings in 0.01s ===",
    "Tests  \x1b[32m3 passed\x1b[0m | 1 skipped (4)\nDuration 0.50s",
    "Tests: 1 skipped, 3 passed, 4 total",
    "# tests 4\n# suites 0\n# pass 3\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 12.34",
    "12:04:59  Done. PASS=3 WARN=0 ERROR=0 SKIP=1 NO-OP=1 TOTAL=5",
    "dbt build succeeded: 1 success, 2 pass, 1 skipped, 1 no-op",
  ])("recognizes totals and keeps runner skips in %s", (text) => {
    expect(passingSummary(text)).toEqual({ passed: 3, skipped: 1 });
  });

  it("keeps Vitest totals when the known Vite CJS deprecation warning follows on stderr", () => {
    const warning = "The CJS build of Vite's Node API is deprecated. See https://vite.dev/guide/troubleshooting.html#vite-cjs-node-api-deprecated for more details.";
    const output = `Test Files  10 passed (10)\n      Tests  136 passed (136)\n   Start at  16:56:28\n   Duration  2.97s\n\n${warning}\n`;
    expect(passingSummary(output, warning)).toEqual({ passed: 136, skipped: 0 });
  });

  it.each([
    "", "0", "7 passed", "preflight: 3 passed in 1.0s", "Tests 3 passed (4)",
    "Ran 2 tests in 0.04s\n\nOK (skipped=2)", "Ran 2 tests in 0.04s\n\nOK (skipped=3)",
    "1 failed in 0.3s\n2 passed in 0.01s", "ERROR tests/test_a.py\n1 passed in 1s",
    "Tests 3 passed (3)\nNo tests ran", "Tests 3 passed (3)\n1 skipped in 0.3s",
    "Tests 3 passed | 2 skipped (3)", "1 passed, 2 passed in 0.4s",
    "Done. PASS=2 WARN=0 ERROR=1 SKIP=0 TOTAL=3", "dbt build succeeded: 3 pass, 1 error",
    "Done. PASS=2 WARN=0 ERROR=0 SKIP=0 TOTAL=3", "dbt build succeeded: 1 no-op",
    "PASS=0 WARN=0 ERROR=0 SKIP=1 TOTAL=1\nPASS=1 WARN=0 ERROR=0 SKIP=0 TOTAL=1",
    "1 passed in 0.1s\nPASS=1 WARN=0 ERROR=0 SKIP=0 TOTAL=1",
    "dbt build succeeded: 1 pass, 3 pass",
    "Ran 0 tests in 0.1s\n\nOK\n" + ".".repeat(9000) + "\n2 passed in 1.0s",
    "2 passed in 1.0s\n" + ".".repeat(9000) + "\n3 passed in 1.0s",
    "Tests: 2 passed, 2 total\nSnapshots: 1 failed, 1 total",
  ])("does not certify incomplete or contradictory output %s", (text) => {
    expect(passingSummary(text)).toBeUndefined();
  });

  it("does not treat display counts or another selection as proof", () => {
    const output = "3 passed in 0.01s";
    const run: LocalRun = { command: "pytest tests/test_a.py", exit: 0, ...countsOf(output), durationMs: 1,
      at: "2026-01-01T10:00:00Z", head: "a".repeat(40), branch: "feature/tests", files: ["a.py"] };
    const good = withProof(run, output, "selected");
    expect(provenRun(good, "selected")).toMatchObject({ passed: 3, skipped: 0 });
    expect(provenRun(run, "selected")).toBeUndefined();
    expect(provenRun(good, "other")).toBeUndefined();
    expect(provenRun({ ...good, incomplete: true }, "selected")).toBeUndefined();
    expect(provenRun({ ...good, exit: 1 }, "selected")).toBeUndefined();
  });
});

describe("rechecking the index used to select tests", () => {
  it.each(["new file", "delete", "edit", "stage"])("detects a later %s without replacing the real index", what => {
    const { dir } = makeRepo();
    write(dir, "file.txt", "a\n");
    sh(dir, ["add", "file.txt"]);
    write(dir, "file.txt", "b\n");
    const branch = sh(dir, ["branch", "--show-current"]);
    const head = sh(dir, ["rev-parse", "HEAD"]);
    let path = "";
    withTestIndex(index => {
      path = index;
      const expected = { branch, head, tree: workTree(dir, index) };
      expect(sameTestTree(dir, expected, index)).toBe(true);
      expect(sh(dir, ["show", ":file.txt"])).toBe("a");
      if (what === "new file") write(dir, "new file.txt", "z\n");
      else if (what === "delete") rmSync(join(dir, "file.txt"));
      else write(dir, "file.txt", "c\n");
      if (what === "stage") sh(dir, ["add", "file.txt"]);
      expect(sameTestTree(dir, expected, index)).toBe(false);
      expect(sh(dir, ["show", ":file.txt"])).toBe(what === "stage" ? "c" : "a");
    });
    expect(existsSync(path)).toBe(false);
  });

  it("cleans up the temporary index on failure too", () => {
    const { dir } = makeRepo();
    let path = "";
    expect(() => withTestIndex(index => {
      path = index;
      expect(workTree(dir, index)).not.toBe("");
      throw new Error("runner stopped");
    })).toThrow("runner stopped");
    expect(existsSync(path)).toBe(false);
  });
});

describe("a required whole suite without any other selected commands", () => {
  const opts = { run: true, base: "main", json: true, requirePass: true };
  function fixture() {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", 'tests:\n  wholeSuite:\n    command: "pytest"\n    beforePrTo: [main]\n');
    sh(dir, ["checkout", "-b", "feature/7-check"]);
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const runner = vi.fn(() => ({ code: 0, output: "3 passed in 0.01s" }));
    return { dir, ctx, runner };
  }

  it("reuses a verified suite once per commit even on identical trees", () => {
    const { dir, ctx, runner } = fixture();
    const check = () => JSON.parse(testChanged(ctx, opts, runner));
    const first = check();
    expect(first).toMatchObject({ ran: true, commands: [], runs: [{ command: "pytest", passed: 3 }] });
    expect(check()).toMatchObject({ ran: false, runs: [{ command: "pytest", passed: 3 }] });
    sh(dir, ["commit", "--allow-empty", "-m", "New commit with the same tree"]);
    const next = check();
    expect(next.ran).toBe(true);
    expect(next.runs[0].tree).toBe(first.runs[0].tree);
    expect(next.runs[0].head).not.toBe(first.runs[0].head);
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it.each(["files", "commit", "branch"])("rejects a green report after %s change during the run", (what) => {
    const { dir, ctx, runner } = fixture();
    const moving = () => {
      if (what === "files") write(dir, "side-effect.py", "different = True\n");
      if (what === "commit") sh(dir, ["commit", "--allow-empty", "-m", "New revision"]);
      if (what === "branch") sh(dir, ["checkout", "-b", "feature/8-other"]);
      return runner();
    };
    expect(() => testChanged(ctx, opts, moving)).toThrow(/working tree changed/i);
    if (what === "branch") sh(dir, ["checkout", "feature/7-check"]);
    expect(JSON.parse(testChanged(ctx, opts, runner))).toMatchObject({ ran: true });
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("requires a complete pass newer than a failed background job", () => {
    const { dir, ctx, runner } = fixture();
    let time = Date.UTC(2026, 0, 1);
    ctx.now = () => time;
    const first: LocalRun = JSON.parse(testChanged(ctx, opts, runner)).runs[0];
    const endedAt = new Date(time + 1000).toISOString();
    writeFileSync(backgroundFile(dir), JSON.stringify({ state: "failed", commands: [first.command], head: first.head, tree: first.tree, endedAt }));
    expect(() => testChanged(ctx, opts, runner)).toThrow(/failed in the background/);
    recordLocalRun(dir, { ...first, exit: 1, at: endedAt });
    time += 2000;
    testChanged(ctx, { ...opts, requirePass: false }, runner);
    expect(JSON.parse(testChanged(ctx, opts, runner))).toMatchObject({ ran: false, runs: [{ command: "pytest", passed: 3 }] });
    expect(runner).toHaveBeenCalledTimes(2);
  });
});
