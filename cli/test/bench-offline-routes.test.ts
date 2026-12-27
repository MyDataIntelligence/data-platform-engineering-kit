import { describe, expect, it } from "vitest";
import { checkReport, runRoutes, summarizeRoutes } from "../scripts/bench-offline/routes.mjs";

describe("CLI calls observed in tests", () => {
  it("counts returned calls, thrown errors and dry runs separately and keeps unused words", () => {
    const result = summarizeRoutes({ story: ["show", "refine"], fabric: ["items", "run"], doctor: [] }, [
      ["story", "show", "returned", 3], ["story", "show", "returned", 1], ["story", "show", "threw", 90],
      ["story", "refine", "dryRun", 44], ["fabric", "items", "threw", 1], ["doctor", "", "dryRun", 1],
    ]);
    expect(result.top).toEqual({ total: 3, returned: 1, threw: 2, both: 1, neither: 1 });
    expect(result.sub).toEqual({ total: 4, returned: 1, threw: 2, both: 1, neither: 2 });
    expect(result.commands.story.children.show).toEqual({ returned: 2, threw: 1, dryRun: 0, returnedMs: { median: 2, max: 3 } });
    expect(result.commands.story.calls.returnedMs).toEqual({ median: 2, max: 3 });
    expect(result.commands.fabric.children.run).toEqual({ returned: 0, threw: 0, dryRun: 0 });
  });
  it("refuses an empty observation or unregistered command arguments", () => {
    for (const events of [[], [["outside", "", "threw", 1]], [["pr", "extra", "returned", 1]], [["pr", "show", "bad", 1]],
      [["pr", "show", "returned", "--flag"]], [["pr", "__proto__", "returned", 1]], [["pr", "", "threw", -1]],
      [["pr", "", "returned", 1, "raw"]], [["pr", "", "returned", Infinity]]]) {
      expect(() => summarizeRoutes({ pr: ["show"] }, events)).toThrow();
    }
    expect(() => summarizeRoutes({ pr: ["show", "show"] }, [["pr", "show", "returned", 1]])).toThrow();
  });
  it("only reports the upper percentile once enough observations are available", () => {
    const calls = Array.from({ length: 20 }, (_, i) => ["pr", "show", "returned", i + 1]);
    expect(summarizeRoutes({ pr: ["show"] }, calls).commands.pr.calls.returnedMs).toEqual({ median: 10.5, max: 20, p95: 19 });
  });
  it("refuses a green summary with missing or unaccounted test results", () => {
    const report = (status: string) => ({ success: true, numPassedTests: 1, numFailedTests: 0,
      testResults: [{ assertionResults: [{ status: "passed" }, { status }] }] });
    expect(checkReport(report("skipped"))).toEqual({ passedTests: 1, skippedTests: 1 });
    for (const status of ["pending", "failed", "passed", "unknown"])
      expect(() => checkReport(report(status))).toThrow();
  });
  it("refuses single-case or mixed timing requests", () => {
    for (const args of [["--routes", "--matrix"], ["--routes", "--case", "combined"], ["--routes", "--routes"]]) {
      expect(() => runRoutes(".", args)).toThrow("Usage");
    }
  });
});
