import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { appendReleaseSummary, captureReleaseReport, releaseSummary } from "../scripts/release-summary.mjs";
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
    expect(passed).toContain("Verified the stored round 15 tables and chart labels.");
    for (const status of ["blocked", "platform", "failed"]) {
      expect(releaseSummary(scenarios, undefined, true, status)).not.toContain("Verified the stored");
    }
  });

  it("reports stored CLI numbers separately from the live CLI checks and agent scoring tests", () => {
    const passed = releaseSummary(scenarios, undefined, true, "passed", true);
    expect(passed).toContain("Verified the published CLI 1.7.7 tables");
    const failed = releaseSummary(scenarios, undefined, true, "passed", false);
    expect(failed).toContain("The published CLI 1.7.7 tables failed verification");
    expect(failed).toContain("The agent assessment tests passed.");
    expect(failed).not.toContain("Verified the published CLI");
    for (const state of ["failed", "blocked", "platform"])
      expect(releaseSummary(scenarios, undefined, true, state)).not.toContain("CLI 1.7.7 tables");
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
