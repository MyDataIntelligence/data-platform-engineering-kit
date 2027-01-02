import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { appendReleaseSummary, captureReleaseReport, releaseSummary } from "../scripts/release-summary.mjs";
import { verifyReports } from "../scripts/bench-reports.mjs";
import { tmp } from "./helpers.js";

const scenarios = ["combined", "split", "pr-set"];

describe("offline release job summary", () => {
  it("reports only known cases, booleans and bounded counters", () => {
    const bad = "\x1b[31m<details>https://example.invalid/";
    const markdown = releaseSummary(scenarios, { schema: 1, runs: [
      { case: "combined", ok: true, metrics: { cliCalls: 1, apiCalls: 3, gitCalls: 23, testCalls: 1 }, description: bad },
      { case: "split", ok: false, error: bad, metrics: { cliCalls: 2, apiCalls: bad, gitCalls: 1e9, testCalls: -1 } },
      { case: "pr-set", ok: true }, { case: "pr-set", ok: true },
      { case: bad, ok: true },
    ] }, false, "blocked");
    expect(markdown).toContain("1 passed, 1 failed, 1 unavailable");
    expect(markdown).toContain("| combined | Passed | 1 | 3 | 23 | 1 |");
    expect(markdown).toContain("| split | Failed | 2 | — | — | — |");
    expect(markdown).toContain("| pr-set | Unavailable | — | — | — | — |");
    expect(markdown).toContain("The CLI check failed before the assessment tests could run.");
    expect(markdown).not.toContain("https://");
    expect(markdown).not.toContain("<details>");
    expect(markdown).not.toContain("\x1b");
  });

  it("distinguishes a failed check from missing or invalid scenario metrics", () => {
    const report = { schema: 9, runs: [{ case: "combined", ok: true }] };
    const failed = releaseSummary(scenarios, report, false, "blocked");
    expect(failed).toContain("**The offline CLI check failed.**");
    expect(failed).toContain("0 passed, 0 failed, 3 unavailable");
    expect(releaseSummary(scenarios, undefined, true, "failed")).toContain("**The agent assessment tests failed.");
    expect(releaseSummary(scenarios, undefined, true, "platform")).toContain("The agent assessment tests run only on Linux.");
    const passed = releaseSummary(scenarios, undefined, true, "passed");
    expect(passed).toContain("Live comparisons with AI models run separately.");
    expect(passed).not.toContain("Published benchmarks");
    for (const status of ["blocked", "platform", "failed"]) {
      expect(releaseSummary(scenarios, undefined, true, status)).not.toContain("Verified the stored");
    }
  });

  it("recalculates the same published reports on demand and in releases", () => {
    const calls: string[][] = [];
    const checked = verifyReports((command: string, args: string[]) => {
      calls.push([command, ...args]);
      return 0;
    });
    expect(calls).toEqual([
      ["python3", "-IB", "../docs/benchmarks/round-15/verify.py", "--quiet"],
      ["python3", "-IB", "../docs/benchmarks/1.7.7/verify.py"],
      ["python3", "-IB", "../docs/benchmarks/1.8.1/verify.py", "--check-project"],
      ["python3", "-IB", "../docs/benchmarks/1.8.2/verify.py", "--check-project"],
      ["python3", "-IB", "../docs/benchmarks/cli-pairs/summary.py"],
      ["python3", "-IB", "../docs/benchmarks/cli-startup/run.py", "--verify"],
      ["python3", "-IB", "../docs/benchmarks/cli-checks/summary.py", "--check"],
      ["python3", "-IB", "../docs/benchmarks/pr-evidence/results.py", "--check"],
      ["python3", "-IB", "../docs/benchmarks/round-16/readme.py", "--quiet"],
      ["python3", "-IB", "../docs/benchmarks/round-16/skills.py", "--check-project"],
    ]);
    expect(checked.status).toBe(0);
    const passed = releaseSummary(scenarios, undefined, true, "passed", checked.results);
    expect(passed).toContain("Verified the stored round 15 tables and chart labels.");
    expect(passed).toContain("Verified the published CLI 1.7.7 tables.");
    expect(passed).toContain("Verified the published CLI 1.8.1 tables.");
    expect(passed).toContain("Verified the published CLI 1.8.2 tables.");
    expect(passed).toContain("Verified the four paired CLI workflow checks.");
    expect(passed).toContain("Verified the three CLI startup options.");
    expect(passed).toContain("Verified the two runs of 24 command comparisons and their timing table.");
    expect(passed).toContain("Verified the three ways to record PR evidence.");
    expect(passed).toContain("Verified the round 16 agent comparison and six average charts.");
    expect(passed).toContain("Verified the 41 tasks across three releases.");
    for (const state of ["failed", "blocked", "platform"])
      expect(releaseSummary(scenarios, undefined, true, state, checked.results)).not.toContain("Published benchmarks");
  });

  it.each(["round15", "cli177", "cli181", "cli182", "cliPairs", "cliStartup", "cliChecks", "prEvidence", "round16", "skills177"])("fails the release for a broken %s report", id => {
    let n = 0;
    const ids = ["round15", "cli177", "cli181", "cli182", "cliPairs", "cliStartup", "cliChecks", "prEvidence", "round16", "skills177"];
    const { status, results } = verifyReports(() => ids[n++] === id ? 2 : 0);
    expect(n).toBe(ids.length);
    expect(status).toBe(2);
    expect(results[id]).toBe(false);
    const failed = releaseSummary(scenarios, undefined, true, "passed", results);
    expect(failed).toContain("The agent assessment tests passed.");
    expect(failed.match(/Failed to verify the/g)).toHaveLength(1);
    expect(failed.match(/Verified the/g)).toHaveLength(ids.length - 1);
    if (id === "cliStartup") {
      expect(failed).toContain("Failed to verify the three CLI startup options.");
      expect(failed).not.toContain("Verified the three CLI startup options.");
    }
    if (id === "cliPairs") {
      expect(failed).toContain("Failed to verify the four paired CLI workflow checks.");
      expect(failed).not.toContain("Verified the four paired CLI workflow checks.");
    }
    for (const [check, version] of Object.entries({ cli177: "1.7.7", cli181: "1.8.1", cli182: "1.8.2" })) {
      if (id === check) {
        expect(failed).toContain(`Failed to verify the published CLI ${version} tables.`);
        expect(failed).not.toContain(`Verified the published CLI ${version} tables.`);
      } else {
        expect(failed).toContain(`Verified the published CLI ${version} tables.`);
      }
    }
  });

  it("treats a verifier that cannot start as a failure and ignores arbitrary report text", () => {
    const { status, results } = verifyReports(() => null);
    expect(status).toBe(1);
    const failed = releaseSummary(scenarios, undefined, true, "passed", { ...results, fake: "<details>" });
    expect(failed.match(/Failed to verify the/g)).toHaveLength(10);
    expect(failed).not.toContain("<details>");
    expect(failed).not.toContain("Verified the");
  });

  it("appends to the step summary and ignores a file write failure", () => {
    const dir = tmp(), target = join(dir, "summary.md");
    writeFileSync(target, "# Another step\n");
    appendReleaseSummary(target, "new contents\n");
    expect(readFileSync(target, "utf8")).toBe("# Another step\n\nnew contents\n");
    expect(() => appendReleaseSummary(dir, "unwritable directory")).not.toThrow();
    expect(existsSync(join(dir, "unwritable directory"))).toBe(false);
  });

  it("receives sidecar evidence from one subprocess and tolerates missing or corrupt evidence", () => {
    const dir = tmp();
    const marker = join(dir, "starts");
    const report = { schema: 1, ok: false };
    const command = `const fs = require("node:fs");
      fs.appendFileSync(process.argv[1], "once\\n");
      if (process.env.DPEK_RELEASE_CHECK_REPORT === "1") fs.writeFileSync(3, process.argv[2]);
      process.exitCode = 7;`;
    const capture = captureReleaseReport()!;
    const child = spawnSync(process.execPath, ["-e", command, marker, JSON.stringify(report)], capture.options);
    expect(child.status).toBe(7);
    expect(capture.finish()).toEqual(report);
    expect(readFileSync(marker, "utf8")).toBe("once\n");
    const broken = captureReleaseReport()!;
    expect(spawnSync(process.execPath, ["-e", command, marker, "partial {"], broken.options).status).toBe(7);
    expect(broken.finish()).toBeUndefined();
    expect(captureReleaseReport()!.finish()).toBeUndefined();
  });
});
