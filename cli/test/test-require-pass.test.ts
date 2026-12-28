import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/router.js";
import { recordLocalRun } from "../src/lib/localTests.js";
import { backgroundFile, readBackground } from "../src/lib/testBackground.js";
import { fakeDbt, manifestJson, PROJECT_FILES, put } from "./dbt-helpers.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const file = "tests/test_orders.py";
const green = "===== 3 passed in 0.02s =====";
const red = "FAILED tests/test_orders.py::test_total - assert -1 > 0\n===== 1 failed, 2 passed in 0.03s =====";

// Keep the runner's output and invocation log outside the checkout. A retry can get a different
// result on exactly the same tree, and the log shows whether dpek really ran the command.
function fixture(options: { whole?: boolean; slow?: boolean; pytest?: boolean; clean?: boolean; seed?: (dir: string) => void } = {}) {
  const { dir } = makeRepo();
  const command = options.pytest ? "node suite.cjs pytest" : "node suite.cjs";
  const whole = options.whole ? '  wholeSuite:\n    command: "node suite.cjs all"\n    beforePrTo: [main]\n' : "";
  write(dir, ".agents/skills/_shared/references/team.yaml", `repositories:
  - name: test-repo
    defaultTarget: main
tests:
  command: "${command} {tests}"
${whole}`);
  write(dir, "suite.cjs", `const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync("../starts", args.join(" ") + "\\n");
const name = args.includes("all") ? "whole" : args.includes("--continue-on-collection-errors") ? "partial" : "report";
const report = JSON.parse(fs.readFileSync("../" + name + ".json", "utf8"));
if (report.rewrite) fs.writeFileSync("src/orders.py", report.rewrite);
if (report.stdout) console.log(report.stdout);
console.error(report.output);
process.exitCode = report.exit;
`);
  write(dir, "src/orders.py", "def total(): return 1\n");
  write(dir, file, "from src.orders import total\n\ndef test_total(): assert total() > 0\n");
  options.seed?.(dir);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "order tests"]);
  sh(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  sh(dir, ["checkout", "-b", "feature/42-orders"]);
  if (!options.clean) write(dir, "src/orders.py", "def total(): return 2\n");
  if (options.slow) recordLocalRun(dir, {
    command: `${command} ${file}`, durationMs: 200_000, branch: "feature/41-prices", head: "0000000",
    exit: 0, passed: 5, files: [], at: "2026-01-02T03:04:05.000Z",
  });
  const report = (output: string, exit = 0, name = "report", extra: { rewrite?: string; stdout?: string } = {}) =>
    write(dirname(dir), name + ".json", JSON.stringify({ output, exit, ...extra }));
  report(green);
  write(dirname(dir), "starts", "");
  const starts = () => readFileSync(join(dirname(dir), "starts"), "utf8").split("\n").filter(Boolean);
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  const jobs: string[][] = [];
  ctx.spawnBackground = args => jobs.push(args);
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => { lines.push(String(chunk)); return true; });
  vi.spyOn(process.stderr, "write").mockImplementation(chunk => { errs.push(String(chunk)); return true; });
  async function cli(...args: string[]) {
    lines.length = errs.length = 0;
    return main(["test", ...args], ctx);
  }
  async function json(code: number, ...args: string[]) {
    const actual = await cli("changed", "--run", "--json", ...args);
    expect(actual, [...lines, ...errs].join("\n")).toBe(code);
    expect(lines).toHaveLength(1);
    const result = JSON.parse(lines[0]);
    if (code === 1) {
      expect(result.failed).toBe(true);
      expect(errs.join("\n")).toContain("dpek:");
    }
    return result;
  }
  const check = (code: number, ...args: string[]) => json(code, "--require-pass", ...args);
  return { dir, report, starts, ctx, jobs, cli, json, check, lines, errs };
}

afterEach(() => vi.restoreAllMocks());

describe("test changed --run --require-pass", () => {
  it("requires --run and leaves the ordinary empty selection successful", async () => {
    const t = fixture({ clean: true });
    expect(await t.cli("changed", "--require-pass")).toBe(1);
    expect(t.errs.join("\n")).toContain("--run");
    expect(await t.json(0)).toMatchObject({ ran: false, tests: [] });
    expect(await t.check(1)).toMatchObject({ ran: false, tests: [] });
    expect(t.starts()).toEqual([]);
  });

  it.each([
    ["unittest", "Ran 4 tests in 0.003s\n\nOK (skipped=1)", 3, 1],
    ["pytest", "===== 2 passed, 1 skipped in 0.02s =====", 2, 1],
    ["Vitest", " Test Files  1 passed (1)\n      Tests  4 passed | 2 skipped (6)", 4, 2],
    ["dbt", "Done. PASS=5 WARN=0 ERROR=0 SKIP=1 TOTAL=6", 5, 1],
    ["dpek dbt", "dbt build succeeded: 3 success, 2 pass, 1 skipped", 5, 1],
  ] as const)("returns one JSON object with the %s test counts, even with --brief", async (_, output, passed, skipped) => {
    const t = fixture();
    t.report(output);
    expect(await t.check(0, "--brief")).toMatchObject({ ran: true, runs: [{ exit: 0, passed, skipped }] });
    expect(t.errs).toEqual([]);
  });

  it.each([
    ["no summary", "finished"],
    ["a counter in a log", "Preflight: 6 passed validation"],
    ["a bare number", "42"],
    ["zero tests", "Ran 0 tests in 0.000s\n\nOK"],
    ["only skips", "===== 3 skipped in 0.02s ====="],
    ["a failure despite exit zero", red],
  ])("blocks %s even when the runner exits successfully", async (_, output) => {
    const t = fixture();
    t.report(output);
    expect(await t.check(1)).toMatchObject({ ran: true, runs: [{ exit: 0 }] });
  });

  it("does not promote an ordinary unverified run to a pass on the same checkout", async () => {
    const t = fixture();
    t.report("Preflight: 6 passed validation");
    expect(await t.json(0)).toMatchObject({ ran: true });
    t.report(green);
    expect(await t.check(0)).toMatchObject({ ran: true, runs: [{ passed: 3 }] });
    expect(t.starts()).toEqual([file, file]);
  });

  it("reuses a verified result on the same commit but checks a different tree, even after a docs edit", async () => {
    const t = fixture();
    sh(t.dir, ["commit", "-am", "change order totals"]);
    expect((await t.check(0)).ran).toBe(true);
    expect((await t.check(0)).ran).toBe(false);
    expect(t.starts()).toEqual([file]);
    write(t.dir, "README.md", "# Orders\n");
    expect((await t.json(0, "--branch")).ran).toBe(false);
    t.report(red, 1);
    expect(await t.check(1)).toMatchObject({ ran: true, runs: [{ exit: 1, passed: 2, failed: 1 }], failing: [red.split("\n")[0]] });
    expect(t.errs.join("\n")).toContain("tests failed (exit 1)");
    t.report(green);
    expect((await t.check(0)).ran).toBe(true);
    expect(t.starts()).toEqual([file, file, file]);
  });

  it("requires fresh results for a wider selection even on the same tree", async () => {
    const t = fixture({ pytest: true });
    expect((await t.check(0)).ran).toBe(true);
    t.report(red, 1);
    expect((await t.check(1, "--wide")).ran).toBe(true);
    expect(t.starts()).toEqual([`pytest ${file}::test_total`, `pytest ${file}`]);
  });

  it("does not run a broad selection without an explicit --all", async () => {
    const t = fixture();
    for (let i = 0; i < 20; i++) write(t.dir, `tests/test_price_${i}.py`, "def test_price(): assert 1 > 0\n");
    expect(await t.check(1)).toMatchObject({ ran: false, tooBroad: true });
    expect(t.starts()).toEqual([]);
    expect((await t.check(0, "--all")).ran).toBe(true);
  });

  it("blocks an explicit local exclusion even if another selected file can pass", async () => {
    const t = fixture();
    write(t.dir, "tests/test_tax.py", "from src.orders import total\n\ndef test_tax(): assert total() > 0\n");
    expect(await t.cli("skip-here", "add", file, "--reason", "requires another runtime")).toBe(0);
    expect((await t.check(1)).notRunHere.join("\n")).toContain(file);
    expect(await t.cli("skip-here", "remove", file)).toBe(0);
    expect((await t.check(0)).ran).toBe(true);
    expect(t.starts().at(-1)).toBe(`${file} tests/test_tax.py`);
  });

  it("rejects a partial pytest collection even if the remaining test passed in an earlier run", async () => {
    const t = fixture({ pytest: true });
    write(t.dir, "tests/test_tax.py", "import tax_rates\n\ndef test_tax(): assert tax_rates.rate > 0\n");
    const error = "ERROR tests/test_tax.py - ModuleNotFoundError: No module named 'tax_rates'";
    t.report(error + "\n!!! Interrupted: 1 error during collection !!!", 2);
    t.report(error + "\n===== 1 passed, 1 error in 0.02s =====", 1, "partial");
    expect(await t.json(0)).toMatchObject({ ran: true, runs: [{ passed: 1, incomplete: true }] });
    const rejected = await t.check(1);
    expect([...(rejected.failing ?? []), ...(rejected.notRunHere ?? [])].join("\n")).toContain("tax_rates");
    t.report(green);
    expect((await t.check(0)).ran).toBe(true);
  });

  it("requires both the selected command and the team's mandatory suite to pass before reuse", async () => {
    const t = fixture({ whole: true });
    t.report("Ran 0 tests in 0.000s\n\nOK", 0, "whole");
    expect(await t.check(1)).toMatchObject({ ran: true, runs: [{ passed: 3 }, { exit: 0 }] });
    t.report(green, 0, "whole");
    expect((await t.check(0)).ran).toBe(true);
    expect((await t.check(0)).ran).toBe(false);
    expect(t.starts()).toEqual([file, "all", file, "all"]);
  });

  it("waits in the foreground for a slow selection and preserves the brief report", async () => {
    const t = fixture({ slow: true });
    t.report("test_one (tests.Orders.test_one) ... ok\ntest_two (tests.Orders.test_two) ... ok\nRan 3 tests in 0.02s\n\nOK (skipped=1)");
    expect(await t.cli("changed", "--run", "--require-pass", "--brief")).toBe(0);
    expect(t.starts()).toEqual([file]);
    expect(t.jobs).toEqual([]);
    expect(t.errs.join("\n")).toContain("2 passing lines omitted");
    expect(t.lines.join("\n")).toContain("2 passed, 1 skipped");
  });

  it("reuses a complete result after the original background job finishes", async () => {
    const t = fixture({ slow: true });
    expect(await t.json(0)).toMatchObject({ ran: false, background: { state: "running" } });
    expect(await t.check(1)).toMatchObject({ ran: false, background: { state: "running" } });
    expect(t.errs.join("\n")).toMatch(/dpek (wait --tests|test status)/);
    expect(t.jobs).toHaveLength(1);
    await main(t.jobs[0], t.ctx);
    expect((await t.check(0)).ran).toBe(false);
    expect(t.starts()).toEqual([file]);
  });

  it("never duplicates a pending background job or treats its failure as success", async () => {
    const t = fixture({ slow: true });
    t.report(red, 1);
    expect(await t.json(0)).toMatchObject({ ran: false, background: { state: "running" } });
    expect(await t.check(1, "--foreground")).toMatchObject({ ran: false, background: { state: "running" } });
    expect(t.starts()).toEqual([]);
    expect(t.jobs).toHaveLength(1);
    await main(t.jobs[0], t.ctx);
    expect(await t.check(1)).toMatchObject({ ran: false, background: { state: "failed" } });
    expect(t.starts()).toEqual([file]);
    expect(t.jobs).toHaveLength(1);
    write(t.dir, "src/orders.py", "def total(): return 3\n");
    t.report(green);
    expect((await t.check(0)).ran).toBe(true);
    expect(t.starts()).toEqual([file, file]);
  });
});

describe("test changed --require-pass across local changes", () => {
  it.each(["background", "foreground"])("does not certify restored files after an ordinary %s run on changed contents", async mode => {
    const t = fixture({ slow: mode === "background" });
    const source = "src/orders.py";
    const original = readFileSync(join(t.dir, source), "utf8");
    const changed = "def total(): return 2500\n";
    if (mode === "background") {
      expect(await t.json(0)).toMatchObject({ background: { state: "running" } });
      write(t.dir, source, changed);
      await main(t.jobs[0], t.ctx);
      expect(readBackground(t.dir)?.state).not.toBe("running");
    } else {
      t.report(green, 0, "report", { rewrite: changed });
      expect((await t.json(0, "--foreground")).ran).toBe(true);
      expect(readFileSync(join(t.dir, source), "utf8")).toBe(changed);
    }
    write(t.dir, source, original);
    t.report(red, 1);
    await t.check(1);
  });

  it("does not reuse a pass older than an interrupted job on the same work", async () => {
    const t = fixture({ slow: true });
    let now = Date.UTC(2026, 0, 3);
    t.ctx.now = () => now;
    await t.json(0);
    const job = readBackground(t.dir)!;
    await main(t.jobs[0], t.ctx);
    expect((await t.check(0)).ran).toBe(false);
    now += 1_000;
    writeFileSync(backgroundFile(t.dir), JSON.stringify({ ...job, pid: 2_147_483_647, startedAt: new Date(now).toISOString() }));
    expect(await t.cli("status", "--json")).toBe(0);
    expect(JSON.parse(t.lines[0]).state).toBe("stopped");
    t.report(red, 1);
    await t.check(1);
  });

  it("runs the same selection on another branch despite a failed job on identical contents", async () => {
    const t = fixture({ slow: true });
    t.report(red, 1);
    await t.json(0);
    await main(t.jobs[0], t.ctx);
    const job = readBackground(t.dir)!;
    expect(job.state).toBe("failed");
    sh(t.dir, ["checkout", "-b", "feature/43-retry"]);
    t.report(green);
    expect(await t.check(0)).toMatchObject({ ran: true, runs: [{ tree: job.tree, branch: "feature/43-retry" }] });
  });

  it("does not let a passing Python test cover a project-wide dbt change with no selector", async () => {
    const t = fixture({ clean: true, seed(dir) {
      for (const [path, content] of Object.entries(PROJECT_FILES)) write(dir, `dbt/${path}`, content);
    } });
    t.ctx.spawn = fakeDbt(t.dir).ctx.spawn;
    write(t.dir, file, "from src.orders import total\n\ndef test_total(): assert total() == 1\n");
    write(t.dir, "dbt/dbt_project.yml", PROJECT_FILES["dbt_project.yml"] + "vars:\n  currency: EUR\n");
    put(t.dir, "dbt/target/manifest.json", JSON.stringify(manifestJson()));
    const result = await t.check(1);
    expect(result).toMatchObject({ tests: [{ file }], dbt: [{ project: "dbt", changed: [], selector: [] }] });
    expect(result.dbt[0].notes.join("\n")).toContain("dbt_project.yml");
  });

  it("blocks a partial selection when tests of a shared configuration are deferred to CI", async () => {
    const t = fixture({ seed(dir) {
      write(dir, "config/prices.json", '{"rate": 1}\n');
      for (let i = 0; i < 4; i++) write(dir, `tests/test_price_${i}.py`, 'def test_price(): assert open("config/prices.json").read()\n');
    } });
    write(t.dir, "config/prices.json", '{"rate": 2}\n');
    expect(await t.check(1)).toMatchObject({ tests: [{ file }], wide: [{ file: "config/prices.json", tests: 4 }] });
  });

  const warning = "src/orders.py:1: DeprecationWarning: use the new pricing API";
  it.each([
    ["a deprecation warning", warning, 0],
    ["a warning followed by an error", warning + "\nERROR tests/test_orders.py::test_total - fixture failed", 1],
  ] as const)("checks pytest totals on stdout with %s on stderr", async (_, stderr, code) => {
    const t = fixture({ pytest: true });
    t.report(stderr, 0, "report", { stdout: green });
    expect(await t.check(code)).toMatchObject({ ran: true, runs: [{ exit: 0, passed: 3 }] });
  });
});
