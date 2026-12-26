import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRANCH, OLD_MERGE } from "./fixture.mjs";
import { metrics } from "./validate.mjs";

export const HOOK_CASE = "hook-watch";

export function checkHookStep(step, head, report, before, after, leaseLeft) {
  const m = metrics([step]);
  const positive = step.label === "single-pr";
  const ambiguous = step.label === "ambiguous-prs";
  const readRoutes = ["pr-list", "pr", "builds", "source-ref", "target-ref", "policies"];
  return {
    expectedExit: step.status === (positive ? 2 : 0),
    correctReport: positive
      ? report.includes(`Pipeline for ${BRANCH} (commit ${head.slice(0, 7)}): Succeeded.`)
      : m.outputBytes === 0,
    readOnly: m.writes === 0 && JSON.stringify(before) === JSON.stringify(after) && !leaseLeft,
    expectedReads: positive ? readRoutes.every(r => m.routes["GET " + r] === 1) && m.gets === readRoutes.length
      : ambiguous ? m.gets === 1 && m.routes["GET pr-list"] === 1 : m.apiCalls === 0,
    offline: m.badRequests === 0 && m.blocked === 0 && m.testCalls === 0,
  };
}

export function exerciseHook(world, run, steps) {
  const path = world.env.DPEK_BENCH_STATE;
  const state = () => JSON.parse(readFileSync(path, "utf8"));
  const leases = join(world.env.DPEK_CONFIG_HOME, "sessions");
  const checks = {};
  const observations = {};
  const scenarios = [
    ["single-pr", "dpek commit --push", 2],
    ["ambiguous-prs", "dpek commit --push", 0],
    ["help", "dpek pr create --help", 0],
    ["other-branch", "dpek pipeline run --name retention --branch release", 0],
  ];
  for (const [label, command, status] of scenarios) {
    const before = structuredClone(world.initial.state);
    if (label === "ambiguous-prs") {
      before.prs.push({ ...before.prs[0], pullRequestId: 43, targetRefName: "refs/heads/release",
        lastMergeCommit: { commitId: OLD_MERGE } });
    }
    writeFileSync(path, JSON.stringify(before));
    const report = run(label, ["hook", "watch", "--client", "opencode", "--command", command], status);
    const leaseLeft = existsSync(leases) && readdirSync(leases).some(file => file.startsWith("watch-"));
    const after = state();
    observations[label] = after;
    for (const [name, pass] of Object.entries(checkHookStep(steps.at(-1), world.initial.head, report, before, after, leaseLeft))) {
      checks[label + "." + name] = pass;
    }
  }
  const final = world.snapshot();
  const gitState = s => ({ head: s.head, tree: s.tree, branch: s.branch, status: s.status, refs: s.refs,
    localRefs: s.localRefs, sourceHashes: s.sourceHashes });
  checks.checkoutUnchanged = JSON.stringify(gitState(world.initial)) === JSON.stringify(gitState(final));
  return { checks, observations: { ...gitState(final), state: observations } };
}
