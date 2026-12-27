import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/router.js";
import { briefProgress } from "../src/lib/testChanged.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

// the test command prints what a runner prints; red.txt in the repository makes it fail
const SAID = [
  "const fs = require('fs');",
  "if (fs.existsSync('red.txt')) { console.log('FAILED tests/unit/test_other.py::test_total - assert 1 == 2'); console.log('===== 1 failed, 1 passed in 0.10s ====='); process.exit(1); }",
  "console.log('dbt build succeeded: 5 success, 6 pass, 1 no-op');",
].join("\n");

function repo() {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", 'repositories:\n  - name: test-repo\n    defaultTarget: main\ntests:\n  command: "node said.js {tests}"\n');
  write(dir, "said.js", SAID);
  write(dir, "src/orders/other.py", "def o(): return 1\n");
  write(dir, "tests/unit/test_other.py", "from src.orders import other\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "base"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", "feature/5-x"]);
  return dir;
}

/** What a caller of the CLI reads on stdout: dpek's own lines and whatever went to process.stdout directly, in order. */
function stdoutOf(dir: string) {
  const c = ctxFor(dir, fakeFetch([]).fn);
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    c.lines.push(`[direct] ${String(chunk).trim()}`);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    c.errs.push(`[direct] ${String(chunk).trim()}`);
    return true;
  });
  return c;
}

afterEach(() => vi.restoreAllMocks());

describe("test changed --run --brief", () => {
  it("only collapses complete pass lines, including CRLF, and keeps custom text, warnings and skips", () => {
    const success = " ✓ test/prices.spec.ts (24 tests) 512ms\ntests/test_prices.py::TestPrices::test_total PASSED  [ 90%]\r\n    --- PASS: TestTotal/zero (0.03s)\n";
    const other = " ✓ test/discounts.spec.ts (5 tests | 2 skipped) 614ms\ntests/test_prices.py::test_region SKIPPED [ 95%]\n" +
      "test_sale (tests.Shop.test_sale) ... ok WARNING verify the discount\n" +
      "    --- FAIL: TestTotal/max (0.03s)\n" +
      "custom_output\nOK\ntest_last (tests.Shop.test_last) ... ok";
    expect(briefProgress(success + other)).toBe("[3 passing lines omitted]\n" + other);
    expect(briefProgress(other)).toBe(other);
    expect(briefProgress("test (x) ... ok\n")).toBe("test (x) ... ok\n");
  });

  const verbose = [
    "for (let i=0;i<50;i++) console.error('test_total_' + i + ' (tests.test_orders.Orders.test_total_' + i + ') ... ok');",
    "console.error('test_special (tests.test_orders.Orders.test_special) ... skipped ' + 'requires another platform');",
    "console.log('test_total (tests.test_orders.Orders.test_total) ... ok WARNING keep this line');",
    "console.error('Ran 51 tests in 0.015s\\n\\nOK (skipped=1)');",
  ].join("\n");
  function runHere(extra = "") {
    const dir = repo();
    write(dir, "said.js", verbose + "\n" + extra);
    write(dir, "src/orders/other.py", "def o(): return 4\n");
    return stdoutOf(dir);
  }
  const args = ["test", "changed", "--run", "--foreground", "--brief"];

  it("keeps the selection, warnings, skips and result, and records the same run for later calls", async () => {
    const c = runHere();
    expect(await main(args, c.ctx)).toBe(0);
    const out = c.lines.join("\n"), err = c.errs.join("\n");
    expect(out).toContain("running: node said.js tests/unit/test_other.py");
    expect(out).toContain("WARNING keep this line");
    expect(out).toContain("changed tests passed");
    expect(err).toContain("50 passing lines");
    expect(err).toContain("requires another platform");
    expect(err).toContain("Ran 51 tests");
    expect(err).toContain("OK (skipped=1)");
    expect(err).not.toContain("test_total_49");
    c.lines.length = 0;
    expect(await main(args, c.ctx)).toBe(0);
    expect(c.lines.join("\n")).toContain("not run again");
    expect(c.lines.join("\n")).not.toContain("running:");
  });

  it("keeps both streams in full on failure", async () => {
    const c = runHere("console.log('A second suite failed'); process.exit(1);");
    expect(await main(args, c.ctx)).toBe(1);
    expect(c.lines.join("\n")).toContain("A second suite failed");
    const err = c.errs.join("\n");
    expect(err).toContain("test_total_49");
    expect(err).toContain("tests failed (exit 1)");
    expect(err).not.toContain("passing lines");
  });

  it("keeps the original output if the runner reports failures despite a zero exit", async () => {
    const c = runHere("console.error('===== 2 failed, 49 passed in 0.10s =====');");
    await main(args, c.ctx);
    expect(c.errs.join("\n")).toContain("test_total_49");
    expect(c.errs.join("\n")).toContain("2 failed");
    expect(c.lines.join("\n")).toContain("no verified pass for the changed tests");
  });

  it("does not suppress the runner in the ordinary text mode", async () => {
    const c = runHere();
    expect(await main(args.slice(0, -1), c.ctx)).toBe(0);
    expect(c.errs.join("\n")).toContain("test_total_49");
  });

  it("keeps the JSON interface intact when the caller requests both", async () => {
    const c = runHere();
    expect(await main([...args, "--json"], c.ctx)).toBe(0);
    expect(c.lines).toHaveLength(1);
    expect(JSON.parse(c.lines[0])).toMatchObject({ ran: true, runs: [{ exit: 0 }] });
    expect(c.errs.join("\n")).not.toContain("passing lines");
  });

  it("requires a run before doing any work", async () => {
    const c = runHere();
    expect(await main(["test", "changed", "--brief"], c.ctx)).toBe(1);
    expect(c.errs.join("\n")).toContain("--brief requires --run");
    expect(c.lines).toEqual([]);
  });
});

describe("dpek test changed --run --json: one JSON object on stdout, green or red", () => {
  it("a green run: only the object, with the counts of dpek's own dbt line", async () => {
    const dir = repo();
    write(dir, "src/orders/other.py", "def o(): return 2\n");
    const c = stdoutOf(dir);
    expect(await main(["test", "changed", "--run", "--json", "--foreground"], c.ctx)).toBe(0);
    expect(c.lines).toHaveLength(1);
    const j = JSON.parse(c.lines[0]);
    expect(j.ran).toBe(true);
    expect(j.runs).toHaveLength(1);
    expect(j.runs[0]).toMatchObject({ command: "node said.js tests/unit/test_other.py", exit: 0, passed: 11 });
  });

  it("a red run: the object says failed and names the failing tests; the error line goes to stderr, exit 1", async () => {
    const dir = repo();
    write(dir, "src/orders/other.py", "def o(): return 3\n");
    write(dir, "red.txt", "x\n");
    const c = stdoutOf(dir);
    expect(await main(["test", "changed", "--run", "--json", "--foreground"], c.ctx)).toBe(1);
    expect(c.lines).toHaveLength(1);
    const j = JSON.parse(c.lines[0]);
    expect(j).toMatchObject({ ran: true, failed: true, failing: ["FAILED tests/unit/test_other.py::test_total - assert 1 == 2"] });
    expect(j.runs[0]).toMatchObject({ exit: 1, passed: 1, failed: 1 });
    expect(c.errs.join("\n")).toContain("tests failed (exit 1): node said.js tests/unit/test_other.py");
  });

  it("without --json the line 'running: <command>' comes before that command's output", async () => {
    const dir = repo();
    write(dir, "src/orders/other.py", "def o(): return 4\n");
    const c = stdoutOf(dir);
    expect(await main(["test", "changed", "--run", "--foreground"], c.ctx)).toBe(0);
    const running = c.lines.findIndex((l) => l.startsWith("running: node said.js"));
    const output = c.lines.findIndex((l) => l.includes("dbt build succeeded"));
    expect(running).toBeGreaterThanOrEqual(0);
    expect(running).toBeLessThan(output);
    expect(c.lines.join("\n")).toContain("changed tests passed (11 passed)");
  });
});
