import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tmp, write } from "./helpers.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");
const scripts = (JSON.parse(readFileSync(join(cli, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
/** Where npm test writes its vitest JSON report, relative to the folder it runs in. */
const written = /--reporter=json --outputFile\.json=(\S+)/.exec(scripts.test)?.[1] ?? "";

/** A folder as npm test leaves it: a vitest JSON report with one file per entry, the status vitest gives the file and the status of each of its tests. */
function folder(files: Record<string, { status: string; tests: string[] }>): string {
  const dir = tmp();
  const testResults = Object.entries(files).map(([name, f]) => ({ name: join(dir, "test", name), status: f.status, assertionResults: f.tests.map((status, i) => ({ title: `test ${i}`, status })) }));
  write(dir, written, JSON.stringify({ numTotalTests: testResults.reduce((n, f) => n + f.assertionResults.length, 0), testResults }));
  return dir;
}
/** The check as npm runs it after npm test: in the folder of the package, without arguments. */
const check = (dir: string, ...args: string[]) => spawnSync(process.execPath, [join(cli, "scripts", "check-all-ran.mjs"), ...args], { cwd: dir, encoding: "utf8" });

describe("scripts/check-all-ran.mjs (npm test runs it after a green run)", () => {
  it("fails and names the files whose tests have no result, although vitest calls those files passed", () => {
    const r = check(folder({ "a.test.ts": { status: "passed", tests: ["passed", "passed"] }, "b.test.ts": { status: "passed", tests: ["passed", "pending", "pending"] } }));
    expect(r.status).toBe(1);
    // only what the report knows: which tests have no result, not why or where the file stopped
    expect(r.stderr).toContain("1 test file(s) have tests without a result, so this run tested less than it says:");
    expect(r.stderr).not.toContain("stopped");
    expect(r.stderr).toContain("test/b.test.ts: 2 of 3 tests have no result (vitest calls the file passed)");
    expect(r.stderr).toContain("npx vitest run <file>");
    expect(r.stderr).not.toContain("a.test.ts");
  });

  it("passes when every test has a result; a skipped test and a todo are not lost tests", () => {
    const r = check(folder({ "a.test.ts": { status: "passed", tests: ["passed", "skipped", "todo"] }, "b.test.ts": { status: "failed", tests: ["failed", "passed"] } }));
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("every test has a result: 3 ran, 2 skipped, in 2 file(s)");
    // a report saved with a byte order mark (an editor on Windows) is still read
    const bom = folder({ "a.test.ts": { status: "passed", tests: ["passed"] } });
    writeFileSync(join(bom, written), `﻿${readFileSync(join(bom, written), "utf8")}`);
    expect(check(bom).status).toBe(0);
  });

  it("a report that is not there or is no report is a failure, never 'every test ran'", () => {
    const missing = check(tmp());
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("could not be read (ENOENT): whether every test ran is not known");
    const other = tmp();
    write(other, written, JSON.stringify({ name: "x" }));
    expect(check(other).status).toBe(1);
    expect(check(other).stderr).toContain("is not a vitest JSON report");
  });

  it("reads only the report npm test writes: a file named on its command line is refused, not read", () => {
    const dir = folder({ "a.test.ts": { status: "passed", tests: ["passed"] } });
    const elsewhere = join(tmp(), "report.json");
    writeFileSync(elsewhere, readFileSync(join(dir, written), "utf8"));
    const r = check(dir, elsewhere);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(`usage: node scripts/check-all-ran.mjs (no arguments: it reads ${written}, which npm test writes)\n`);
  });

  it("npm test writes the report and checks that same file afterwards", () => {
    expect(written).toBeTruthy();
    expect(scripts.test).toContain("--reporter=default"); // the lines a person reads stay
    // posttest, not `&&`: npm gives the arguments after `--` (a test file) to the test script only
    expect(scripts.posttest).toBe("node scripts/check-all-ran.mjs");
    // the report the test script writes is the one the check reads: a folder with only that report passes
    expect(check(folder({ "a.test.ts": { status: "passed", tests: ["passed"] } })).status).toBe(0);
  });
});
