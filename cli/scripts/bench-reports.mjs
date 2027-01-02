// Recompute the published numbers from local observations. No model, network or installation.
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const cli = fileURLToPath(new URL("../", import.meta.url));
const checks = [
  ["round15", "stored round 15 tables and chart labels", "round-15/verify.py", "--quiet"],
  ["cli177", "published CLI 1.7.7 tables", "1.7.7/verify.py"],
  ["cli181", "published CLI 1.8.1 tables", "1.8.1/verify.py", "--check-project"],
  ["cli182", "published CLI 1.8.2 tables", "1.8.2/verify.py", "--check-project"],
  ["cliPairs", "four paired CLI workflow checks", "cli-pairs/summary.py"],
  ["cliStartup", "three CLI startup options", "cli-startup/run.py", "--verify"],
  ["cliChecks", "two runs of 24 command comparisons and their timing table", "cli-checks/summary.py", "--check"],
  ["prEvidence", "three ways to record PR evidence", "pr-evidence/results.py", "--check"],
  ["round16", "round 16 agent comparison and six average charts", "round-16/readme.py", "--quiet"],
  ["skills177", "41 tasks across three releases", "round-16/skills.py", "--check-project"],
];

export function verifyReports(check = (command, args) =>
  spawnSync(command, args, { cwd: cli, stdio: "inherit", timeout: 240_000 }).status) {
  const results = {};
  let status = 0;
  for (const [id, , script, ...options] of checks) {
    const code = check("python3", ["-IB", "../docs/benchmarks/" + script, ...options]);
    results[id] = code === 0;
    if (code !== 0) status ||= code || 1;
  }
  return { status, results };
}

export function reportLines(results = {}) {
  return checks.flatMap(([id, label]) => {
    if (results[id] === true) return ["Verified the " + label + "."];
    if (results[id] === false) return ["**Failed to verify the " + label + ".** See the check log."];
    return [];
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { status, results } = verifyReports();
  for (const line of reportLines(results)) console.log(line);
  process.exitCode = status;
}
