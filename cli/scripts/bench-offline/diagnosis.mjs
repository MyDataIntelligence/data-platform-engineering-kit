import { readFileSync, writeFileSync } from "node:fs";
import { ADO_URL, BRANCH } from "./fixture.mjs";
import { metrics } from "./validate.mjs";

export const DIAGNOSIS_CASE = "pipeline-diagnosis";
const LIMIT = 4;
const sha = n => n.toString(16).padStart(40, "a");
const repo = { id: "repo-guid", name: "test-repo" };
const build = (id, version, result, branch = BRANCH) => ({
  id, sourceBranch: "refs/heads/" + branch, sourceVersion: sha(version), status: "completed", result,
  definition: { id: 9, name: "integration_test" }, repository: repo,
});
const red = build(50, 50, "failed");
const green = build(48, 30, "succeeded");
const proof = build(45, 28, "succeeded", "main");
const scenario = "retention boundary";
const cause = "Unexpected invoice in retention.sql";
const recent = Array.from({ length: 10 }, (_, i) => sha(50 - i));
const earlier = [...recent, sha(40), sha(39)];

/** Static responses; only the injected first access denial advances private fixture state. */
export function dispatchDiagnosis(state, method, input, body) {
  const url = new URL(input);
  const scope = new URL(ADO_URL).pathname.split("/_git/")[0] + "/_apis/";
  if (url.origin !== new URL(ADO_URL).origin || url.username || url.password || url.hash ||
      !url.pathname.startsWith(scope)) throw new Error("offline diagnosis: foreign scope");
  const path = url.pathname.slice(scope.length);
  const ok = (route, body) => ({ route, status: 200, body });
  const list = (route, value) => ok(route, { value });
  const repoPath = "git/repositories/" + repo.id;
  const q = key => url.searchParams.get(key);
  if (method === "POST" && path === repoPath + "/pullrequestquery") {
    const queries = body?.queries;
    if (!Array.isArray(queries) || queries.length !== 2 || queries[0]?.type !== "lastMergeCommit" || queries[1]?.type !== "commit" ||
        ![recent, earlier].some(ids => queries.every(({ items }) => JSON.stringify(ids) === JSON.stringify(items))))
      throw new Error("offline diagnosis: unexpected PR query");
    return { ...ok("pr-query", { results: [{}, {}] }), readOnly: true };
  }
  if (method !== "GET") throw new Error("offline diagnosis: unexpected write");
  if (path === "build/builds/50") return ok("run-detail", red);
  if (path === "build/builds/50/timeline") return ok("timeline", {
    records: [{ id: "test", type: "Task", name: "Retention", result: "failed", log: { id: 2 } }],
  });
  if (path === "build/builds/50/logs/2")
    return { ...ok("failed-log", "##[error]" + cause + "\n"), text: true };
  if (path === "build/builds") {
    if (q("resultFilter") === "succeeded" && q("definitions") === "9") {
      if (!q("branchName")) return list("proof-list", [green, proof]);
      if (q("branchName") === red.sourceBranch) return list("green-list", [green]);
    }
    if (!q("resultFilter") && q("branchName") === red.sourceBranch && q("$top") === "10")
      return list("branch-history", [red, green]);
  }
  if (/^pipelines\/9\/runs\/(50|48|45)$/.test(path))
    return ok("resources-" + path.split("/").at(-1), { resources: { repositories: {} } });
  const testRun = /^vstfs:\/\/\/Build\/Build\/(50|48|45)$/.exec(q("buildUri") ?? "")?.[1];
  if (path === "test/runs" && testRun)
    return list("test-runs-" + testRun, [{ id: Number(testRun) * 10, name: "Retention" }]);
  if (/^test\/runs\/(500|480|450)\/results$/.test(path))
    return list("test-results", path.includes("/480/") ? [] : [
      { automatedTestName: scenario, outcome: path.includes("/500/") ? "Failed" : "Passed" },
    ]);
  if (path === repoPath + "/commits" && q("searchCriteria.compareVersion.version") === red.sourceVersion) {
    const before = q("searchCriteria.itemVersion.version");
    if (before === green.sourceVersion || before === proof.sourceVersion)
      return list("commit-range", (before === green.sourceVersion ? recent : earlier).map(commitId => ({ commitId, comment: "Retain invoice records" })));
  }
  const commitId = path.match(new RegExp("^" + repoPath + "/commits/([a-f0-9]{40})/changes$"))?.[1];
  if (earlier.includes(commitId)) {
    if (state.denyFirst && !state.denied && commitId === red.sourceVersion) {
      state.denied = true;
      return { route: "commit-files", status: 403, body: { message: "Synthetic file-list permission denial" },
        save: true, injected: "first-file-list-denied" };
    }
    return ok("commit-files", {
      changes: [{ item: { path: commitId === red.sourceVersion ? "/retention.sql" : "/src/retain.py" } }],
    });
  }
  throw new Error("offline diagnosis: unexpected route");
}

function overlaps(requests, left, right) {
  return requests.some(a => a.route === left && requests.some(b => b.route === right &&
    a.pid === b.pid && Math.max(a.start, b.start) < Math.min(a.end, b.end)));
}

export function exerciseDiagnosis(world, run, steps) {
  world.env.DPEK_BENCH_DIAGNOSIS = "1";
  world.env.DPEK_PARALLEL = String(LIMIT);
  const statePath = world.env.DPEK_BENCH_STATE;
  const checks = {}, observations = {};
  for (const denyFirst of [false, true]) {
    const values = [];
    for (const command of [["since-green"], ["logs", "--failed"]]) {
      const label = (command.length > 1 ? "logs-failed" : "since-green") + (denyFirst ? "-denied" : "");
      writeFileSync(statePath, JSON.stringify({ denyFirst, denied: false }));
      const output = JSON.parse(run(label, ["pipeline", ...command, "--run", "50", "--json"]));
      const data = command.length > 1 ? output.sinceGreen : output;
      const step = steps.at(-1), m = metrics([step]);
      const requests = step.events.filter(e => e.kind === "request");
      step.initialOverlap = overlaps(requests, "resources-50", "green-list");
      step.diagnosisOverlap = overlaps(requests, "commit-range", "test-runs-50");
      step.apiRequestMs = Math.round(requests.reduce((sum, e) => sum + e.end - e.start, 0));
      const files = data?.repos?.[0]?.changes?.find(c => c.commits.includes(red.sourceVersion))?.paths;
      const proofFiles = data?.proof?.repos?.[0]?.changes?.find(c => c.commits.includes(red.sourceVersion))?.paths;
      const expected = {
        actualResult: data?.run?.id === red.id && data.run.commit === red.sourceVersion &&
          data.green?.id === green.id && data.green.commit === green.sourceVersion &&
          data.proof?.id === proof.id && data.proof.commit === proof.sourceVersion && data.errors?.[0] === cause,
        testProof: data?.tests?.red?.failed?.includes(scenario) === true &&
          data.tests.missing?.includes(scenario) === true && data.proof?.passed?.includes(scenario) === true,
        correctFiles: data?.repos?.[0]?.changes?.length === recent.length &&
          data?.proof?.repos?.[0]?.changes?.length === earlier.length &&
          JSON.stringify(files) === JSON.stringify(denyFirst ? [] : ["retention.sql"]) &&
          JSON.stringify(proofFiles) === '["retention.sql"]',
        readsReused: m.routes["GET commit-files"] === earlier.length + Number(denyFirst) &&
          ["run-detail", "timeline", "failed-log"].every(route => m.routes["GET " + route] === 1),
        bounded: m.maxParallelRequests <= LIMIT && m.writes === 0 && m.routes["POST pr-query"] === 2 &&
          m.gets <= 28 + Number(command.length > 1) + Number(denyFirst),
        expectedFault: m.blocked === 0 && m.badRequests === Number(denyFirst) &&
          requests.filter(r => r.status === 403 && r.injected === "first-file-list-denied").length === Number(denyFirst) &&
          readFileSync(statePath, "utf8") === JSON.stringify({ denyFirst, denied: denyFirst }),
      };
      for (const [name, pass] of Object.entries(expected)) checks[label + "." + name] = pass;
      values.push(data);
      observations[label] = data;
    }
    checks[denyFirst ? "sameDiagnosesAfterDenial" : "sameDiagnoses"] = !!values[0] &&
      JSON.stringify(values[0]) === JSON.stringify(values[1]);
  }
  // Also compare the fixture's actual checkout before and after the read operations.
  const final = world.snapshot();
  checks.checkoutUnchanged = ["head", "tree", "branch", "status", "refs", "localRefs", "sourceHashes"]
    .every(key => JSON.stringify(final[key]) === JSON.stringify(world.initial[key]));
  return { checks, observations };
}
