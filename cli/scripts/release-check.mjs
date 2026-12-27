// Mandatory, deterministic release checks. These entry points cannot ask a model.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../", import.meta.url));
const scenarios = "combined,split,late-proof,scoped,test-stop,lost-pr,lost-pr-wrong-head,wait-review,hook-watch,pr-set";

function check(command, args, cwd = cli) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", timeout: 240_000 });
  if (result.status !== 0) {
    console.error(`release check failed: ${command} ${args.join(" ")}`);
    process.exit(result.status || 1);
  }
}

check(process.execPath, ["scripts/bench-offline/run.mjs", "--case", scenarios]);
if (process.platform === "linux") {
  check("python3", ["-B", "-m", "unittest", "test_dialogue", "test_summarize", "test_example_summary", "test_provenance", "test_targets", "test_repeat", "test_repeat_status"],
    fileURLToPath(new URL("./bench-agents/", import.meta.url)));
} else {
  console.log("The agent dialogue and scorer checks run on Linux. The CLI workflow checks ran on this platform.");
}
