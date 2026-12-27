import { describe, expect, it, vi } from "vitest";
import { main } from "../src/router.js";
import { withLocalRuns } from "../src/lib/prDescription.js";
import { localRuns } from "../src/lib/localTests.js";
import { testChanged, testsBeforePush } from "../src/lib/testChanged.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const branch = "feature/5-review";
const opts = { run: true, branch: true, json: true } as const;

function fixture(options = "") {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", `repositories:
  - name: test-repo
    defaultTarget: main
${options}`);
  write(dir, "src/parse.py", "def parse(): return 1\n");
  write(dir, "tests/test_parse.py", "from src.parse import parse\n\ndef test_parse(): assert parse() > 0\n");
  write(dir, "src/report.js", "export const total = 1;\n");
  write(dir, "src/report.test.js", 'import test from "node:test";\nimport { total } from "./report.js";\ntest("total", () => { if (!total) throw Error("zero"); });\n');
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "initial local fixture"]);
  sh(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  sh(dir, ["checkout", "-b", branch]);
  const { ctx } = ctxFor(dir, fakeFetch([]).fn);
  return { dir, ctx };
}

function changeBoth(dir: string) {
  write(dir, "src/parse.py", "def parse(): return 2\n");
  write(dir, "src/report.js", "export const total = 0;\n");
  sh(dir, ["commit", "-am", "change Python and JS together"]);
}

const missingImport = "ERROR tests/test_optional.py - ModuleNotFoundError: No module named 'unavailable_fixture'\n";

describe("reusing results from a local test selection", () => {
  it("does not advance the implicit base while a second selected command is still running", () => {
    const { dir, ctx } = fixture();
    changeBoth(dir);
    const nestedRunner = vi.fn(() => 0);
    let nested: { changed?: string[]; ran?: boolean } = {};
    let count = 0;
    expect(() => testChanged(ctx, opts, () => {
      if (++count === 1) return 0;
      nested = JSON.parse(testChanged(ctx, { run: true, json: true }, nestedRunner));
      return 9;
    })).toThrow("exit 9");
    expect(count).toBe(2);
    expect({ starts: nestedRunner.mock.calls.length, ran: nested.ran, changed: nested.changed }).toMatchObject({
      starts: 2, ran: true, changed: ["src/parse.py", "src/report.js"],
    });
  });

  it("retains a failed second command after the first command passed", () => {
    const { dir, ctx } = fixture();
    changeBoth(dir);
    expect(() => testChanged(ctx, opts, vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(9))).toThrow("exit 9");
    const rerun = vi.fn(() => 0);
    testChanged(ctx, opts, rerun);
    expect(rerun).toHaveBeenCalledTimes(2);
  });

  it("does not present a skipped-only run as a cached pass", () => {
    const { dir, ctx } = fixture();
    write(dir, "tests/test_parse.py", "import pytest\n\n@pytest.mark.skip(reason='fixture')\ndef test_parse(): pass\n");
    sh(dir, ["commit", "-am", "skip the only touched test"]);
    const runner = vi.fn(() => ({ code: 0, output: "============================== 1 skipped in 0.02s ==============================\n" }));
    testChanged(ctx, opts, runner);
    const first = runner.mock.calls.length;
    const result = JSON.parse(testChanged(ctx, opts, runner));
    expect({ additionalStarts: runner.mock.calls.length - first, reused: Boolean(result.skipped) }).toEqual({ additionalStarts: first, reused: false });
  });

  it("does not certify a mandatory whole suite when only a subset ran", () => {
    const { dir, ctx } = fixture('tests:\n  wholeSuite:\n    command: "python -m pytest"\n    beforePrTo: [main]\n');
    write(dir, "src/parse.py", "def parse(): return 2\n");
    write(dir, "tests/test_optional.py", "import unavailable_fixture\n");
    const runner = vi.fn((command: string) => {
      if (command.includes("--continue-on-collection-errors")) return { code: 1, output: missingImport + "===== 1 passed, 1 error in 0.02s =====\n" };
      return { code: 2, output: missingImport };
    });
    expect(() => testsBeforePush(ctx, dir, branch, runner, "commit", true)).toThrow(/tests failed/);
    expect(localRuns(dir, branch).filter(run => run.command === "python -m pytest" && run.incomplete)).toHaveLength(1);
  });

  it("does not turn a partial local run into passing PR criteria evidence", () => {
    const { dir, ctx } = fixture();
    write(dir, "src/parse.py", "def parse(): return 2\n");
    write(dir, "tests/test_optional.py", "import unavailable_fixture\n");
    testChanged(ctx, { ...opts, criterion: 1 }, (command) => command.includes("--continue-on-collection-errors")
      ? { code: 1, output: missingImport + "===== 1 passed, 1 error in 0.02s =====\n" }
      : { code: 2, output: missingImport });
    const runs = localRuns(dir, branch);
    expect(runs.map(run => run.incomplete)).toEqual([true]);
    const original = { id: 5, total: 1, proven: 0, stateFile: "", criteria: [
      { n: 1, text: "Check both fixtures", result: "notrun" as const },
    ] };
    expect(withLocalRuns(original, runs, false).proven).toBe(0);
  });
});

describe("existing dirty work with test fixture data", () => {
  it.each([false, true])("does not reuse green after changing fixture data (explicit map=%s)", async (mapped) => {
    const { dir, ctx, lines } = ctxForFixture(mapped);
    const args = ["test", "changed", "--run", "--branch", "--foreground", "--json"];
    expect(await main(args, ctx)).toBe(0);
    expect(JSON.parse(lines.at(-1)!).ran).toBe(true);
    write(dir, "src/fixtures/report.txt", "bad\n");
    const code = await main(args, ctx);
    const reported = JSON.parse(lines.at(-1)!);
    expect({ code, ran: reported.ran, skipped: reported.skipped }).toEqual({ code: 1, ran: true, skipped: undefined });
  });

  function ctxForFixture(mapped: boolean) {
    const { dir } = fixture(mapped ? 'tests:\n  map:\n    - source: src/fixtures/report.txt\n      tests: src/report.test.js\n' : "");
    write(dir, "src/fixtures/report.txt", "ok\n");
    write(dir, "src/report.test.js", `import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { total } from "./report.js";
test("valid fixture data", () => {
  assert.equal(readFileSync(new URL("./fixtures/report.txt", import.meta.url), "utf8").trim(), "ok");
  assert(total > 0);
});
`);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "add test input fixture"]);
    sh(dir, ["branch", "-f", "main", "HEAD"]);
    sh(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    write(dir, "src/report.js", "export const total = 2;\n");
    return { dir, ...ctxFor(dir, fakeFetch([]).fn) };
  }
});
