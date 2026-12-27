import { appendFileSync, closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A private sidecar preserves the ordinary benchmark logs and process status.
export function captureReleaseReport() {
  let directory;
  try {
    directory = mkdtempSync(join(tmpdir(), "dpek-release-check-"));
    const file = join(directory, "report.json");
    const fd = openSync(file, "wx", 0o600);
    return {
      options: { stdio: ["inherit", "inherit", "inherit", fd], env: { ...process.env, DPEK_RELEASE_CHECK_REPORT: "1" } },
      finish() {
        try {
          closeSync(fd);
          if (statSync(file).size <= 1024 * 1024) return JSON.parse(readFileSync(file, "utf8"));
        } catch { /* Missing or incomplete data cannot change a check result. */ }
        finally { cleanup(directory); }
      },
    };
  } catch {
    cleanup(directory);
  }
}

function cleanup(directory) {
  try {
    if (directory) rmSync(directory, { recursive: true, force: true });
  } catch { /* Reporting is best effort. */ }
}

const limitedCount = value => Number.isSafeInteger(value) && value >= 0 && value <= 10_000 ? value : "—";

export function releaseSummary(scenarios, report, cliPassed, scorer) {
  const scorerText = {
    passed: "Passed.",
    failed: "Failed. See the check log.",
    platform: "Not run on this platform. The assessment tests run on Linux.",
    blocked: "Not run because the offline CLI check failed.",
  };
  const expected = new Set(scenarios);
  const runs = new Map();
  if (report?.schema === 1 && Array.isArray(report.runs)) {
    for (const row of report.runs) {
      if (!expected.has(row?.case)) continue;
      // Duplicate rows cannot establish a scenario result.
      runs.set(row.case, runs.has(row.case) ? undefined : row);
    }
  }
  let passed = 0, failed = 0;
  const rows = scenarios.map(name => {
    const row = runs.get(name);
    if (row?.ok === true) passed++;
    if (row?.ok === false) failed++;
    const outcome = row?.ok === true ? "Passed" : row?.ok === false ? "Failed" : "Unavailable";
    const m = row?.metrics;
    const counts = [m?.cliCalls, m?.apiCalls, m?.gitCalls, m?.testCalls].map(limitedCount);
    return `| ${name} | ${outcome} | ${counts.join(" | ")} |`;
  });
  return [
    "## Offline release checks",
    "",
    `**Offline CLI check:** ${cliPassed ? "Passed." : "Failed. See the check log."} ${passed} passed, ${failed} failed, ${scenarios.length - passed - failed} unavailable.`,
    "",
    "| CLI scenario | Result | CLI invocations | API requests | Git invocations | Test invocations |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...rows,
    "",
    `**Agent assessment tests:** ${scorerText[scorer]}`,
    "",
    "These checks use local fixtures and simulate API requests. This step does not run live agent conversations or call a model provider.",
    "",
  ].join("\n");
}

export function appendReleaseSummary(file, markdown) {
  try {
    appendFileSync(file, "\n" + markdown, "utf8");
  } catch { /* Reporting must never affect the release check status. */ }
}
