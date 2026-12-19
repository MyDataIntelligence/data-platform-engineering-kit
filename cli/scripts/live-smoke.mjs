// The fixed live smoke test before a release (docs/live-smoke.md); the run is in live-smoke-run.mjs, which the tests import.
// It always runs: no check whether this file was started directly, which a start through a symlink or junction fails, and the
// run would then end with exit 0 without testing anything.
// usage: node cli/scripts/live-smoke.mjs <organisation> <project> [--repo <name>] [--keep] [--report-status]
import { main } from "./live-smoke-run.mjs";

process.exitCode = await main(process.argv.slice(2));
