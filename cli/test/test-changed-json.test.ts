import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/router.js";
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
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  return c;
}

afterEach(() => vi.restoreAllMocks());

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
