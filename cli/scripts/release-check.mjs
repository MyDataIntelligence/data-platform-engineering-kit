// Mandatory, deterministic release checks. These entry points cannot ask a model.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { appendReleaseSummary, captureReleaseReport, releaseSummary } from "./release-summary.mjs";

const cli = fileURLToPath(new URL("../", import.meta.url));
const scenarios = "combined,split,late-proof,scoped,test-stop,lost-pr,lost-pr-wrong-head,wait-review,hook-watch,pr-set";

function check(command, args, cwd = cli, options) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", timeout: 240_000, ...options });
  if (result.status !== 0) console.error(`release check failed: ${command} ${args.join(" ")}`);
  return result.status === 0 ? 0 : result.status || 1;
}

const summaryFile = process.env.GITHUB_STEP_SUMMARY;
const capture = summaryFile ? captureReleaseReport() : undefined;
const cliStatus = check(process.execPath, ["scripts/bench-offline/run.mjs", "--case", scenarios], cli, capture?.options);
const report = capture?.finish();
let scorer = "blocked";
let storedCli;
let status = cliStatus;
if (status === 0 && process.platform === "linux") {
  status = check("python3", ["-B", "-m", "unittest", "test_dialogue", "test_summarize", "test_example_summary",
    "test_bridge", "test_provenance", "test_targets", "test_repeat", "test_repeat_status", "test_present"],
    fileURLToPath(new URL("./bench-agents/", import.meta.url)));
  if (status === 0) {
    status = check("python3", ["-B", "-m", "unittest", "discover", "-s", "scripts/bench-offline/recovery"]);
  }
  if (status === 0) {
    // Recalculate the published comparison from safe numeric records, without a model or network.
    status = check("python3", ["-IB", "../docs/benchmarks/round-15/verify.py", "--quiet"]);
  }
  scorer = status === 0 ? "passed" : "failed";
  if (status === 0) {
    status = check("python3", ["-IB", "../docs/benchmarks/1.7.7/verify.py"]);
    storedCli = status === 0;
  }
} else if (status === 0) {
  console.log("The agent dialogue and scorer checks run on Linux. The CLI workflow checks ran on this platform.");
  scorer = "platform";
}
if (summaryFile) appendReleaseSummary(summaryFile, releaseSummary(scenarios.split(","), report, cliStatus === 0, scorer, storedCli));
process.exitCode = status;
