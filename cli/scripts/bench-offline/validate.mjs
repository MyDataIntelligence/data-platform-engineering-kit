// The checks consume only independently observed Git/API/process state and the
// fixture specification. They never accept an assertion made by the CLI itself.
import { BRANCH, EXISTING, EXISTING_TITLE, PROOF, PROOF_TWO, SUMMARY, LOST_CASES, CURRENT_MERGE, LATE_REVIEW } from "./fixture.mjs";
const clone = value => JSON.stringify(value);
const equal = (a,b) => clone(a) === clone(b);

export function metrics(steps) {
  const events = steps.flatMap(s => s.events);
  const requests = events.filter(e => e.kind === "request");
  let peak = 0;
  // Each CLI process has its own monotonic clock. Even a reused PID in
  // a later step must never make unrelated request intervals overlap.
  for (const step of steps) {
    const reads = step.events.filter(e => e.kind === "request");
    for (const pid of new Set(reads.map(r => r.pid))) {
      const points = reads.filter(r => r.pid === pid).flatMap(r => [[r.start, 1], [r.end, -1]]).sort((a,b) => a[0]-b[0] || a[1]-b[1]);
      let active = 0;
      for (const [,change] of points) {
        active += change;
        peak = Math.max(peak, active);
      }
    }
  }
  return {
    cliCalls: steps.length, gets: requests.filter(r => r.method === "GET").length,
    writes: requests.filter(r => r.method !== "GET" && !(r.method === "POST" && r.route === "pr-query" && r.readOnly === true)).length, apiCalls: requests.length,
    badRequests: requests.filter(r => r.status < 200 || r.status >= 300 || r.route === "unhandled").length,
    injectedFaults: requests.filter(r => r.method === "POST" && r.route === "pr-create" && r.status === 504 && r.injected === "lost-create-response").length,
    gitCalls: events.filter(e => e.kind === "child" && e.program === "git").length,
    testCalls: events.filter(e => e.kind === "child" && e.program === "test").length,
    blocked: events.filter(e => e.kind === "blocked").length,
    outputBytes: steps.reduce((sum,s) => sum + s.stdoutBytes + s.stderrBytes, 0),
    wallMs: steps.reduce((sum,s) => sum + s.wallMs, 0),
    maxParallelRequests: peak,
    routes: Object.fromEntries([...new Set(requests.map(r => r.method + " " + r.route))].sort().map(key => [key, requests.filter(r => r.method + " " + r.route === key).length])),
  };
}

export function validateCase(o) {
  const { mode, initial, final, steps, exampleVerified, explain } = o;
  const m = metrics(steps);
  const tests = steps.flatMap(s => s.events.filter(e => e.kind === "test-result"));
  const lost = LOST_CASES.includes(mode);
  const requests = steps.flatMap(s => s.events.filter(e => e.kind === "request"));
  const expectedSteps = { combined: 1, split: 3, "late-proof": 4, scoped: 1, properties: 2, "property-repair": 2, "test-stop": 1, explain: 1, "lost-pr": 1, "lost-pr-wrong-head": 1, "wait-review": 2 };
  const apiBudget = { combined: 5, split: 5, "late-proof": 12, scoped: 5, properties: 16, "property-repair": 17, "test-stop": 0, explain: 6, "lost-pr": 10, "lost-pr-wrong-head": 10, "wait-review": 22 };
  const gitBudget = { combined: 40, split: 40, "late-proof": 50, scoped: 12, properties: 24, "property-repair": 24, "test-stop": 20, explain: 12, "lost-pr": 40, "lost-pr-wrong-head": 40, "wait-review": 24 };
  const baseline = {
    expectedExits: steps.length === expectedSteps[mode] && steps.every(s => s.status === (mode === "test-stop" || mode === "lost-pr-wrong-head" ? 1 : 0)),
    offlineRoutes: m.blocked === 0 && m.badRequests === (lost ? 1 : 0) && m.injectedFaults === (lost ? 1 : 0),
    sameMain: final.mainRemote === initial.mainRemote && final.mainLocal === initial.mainLocal,
    sameSources: equal(final.sourceHashes, initial.sourceHashes),
    branch: final.branch === BRANCH,
    resourceBudget: m.gitCalls <= gitBudget[mode] && m.apiCalls <= apiBudget[mode] && m.outputBytes <= 32_000,
  };
  if (lost || ["combined","split","late-proof"].includes(mode)) {
    const pr = final.state.prs[0];
    const description = "## Summary\n\n" + SUMMARY + "\n\n## Tests\n\n" + PROOF + "\n";
    return {
      ...baseline,
      observedExample: exampleVerified === true,
      realTests: m.testCalls === 1 && final.testLoads === 1 && tests.length === 1 && tests[0].exit === 0 && tests[0].tests === 4 && tests[0].pass === 4 && tests[0].fail === 0 && tests[0].skipped === 0,
      matchingTestTree: final.localRuns.length === 1 && final.localRuns[0].exit === 0 && final.localRuns[0].tree === final.tree,
      commitAndPush: final.head !== initial.head && final.commitsAhead === initial.commitsAhead + 1 && final.status === "" && equal(final.changed, ["src/export.js", "tests/export.test.js"]) && equal(final.refs, ["refs/heads/" + BRANCH + " " + final.head, "refs/heads/main " + initial.mainRemote]) && equal(final.localRefs, final.refs),
      oneDraft: final.state.prs.length === 1 && pr?.pullRequestId === 42 && pr?.status === "active" && pr?.isDraft === true && pr?.sourceRefName === "refs/heads/" + BRANCH && pr?.targetRefName === "refs/heads/main",
      exactProofAndTitle: pr?.description === description && pr?.title === EXISTING_TITLE && (lost ? equal(final.state.properties, {}) : final.state.properties["dpek.title"] === EXISTING_TITLE),
      noAdditionalWrites: m.routes["POST pr-create"] === 1 && (lost ? m.writes === 1 : m.routes["PATCH properties"] === 1 && m.writes === (mode === "late-proof" ? 3 : 2)),
      ...(lost ? {
        verifiedState: pr?.repository?.id === "repo-guid" && pr?.lastMergeSourceCommit?.commitId === (mode === "lost-pr" ? final.head : initial.head),
        verificationReads: m.routes["GET pr-list"] === 2 && m.routes["GET pr"] === 1 && m.routes["GET repository"] === 1 && (m.routes["GET source-ref"] ?? 0) === (mode === "lost-pr" ? 1 : 0)
          && equal(requests.map(r => [r.method, r.route]), [["GET", "pr-list"], ["POST", "pr-create"], ["GET", "pr-list"], ["GET", "pr"], ["GET", "repository"], ...(mode === "lost-pr" ? [["GET", "source-ref"]] : [])]),
        resultMatchesProof: mode === "lost-pr"
          ? o.recovered?.id === 42 && o.recovered?.action === "recovered" && typeof o.recovered?.sha === "string" && o.recovered.sha.length >= 7 && final.head.startsWith(o.recovered.sha) && o.recovered?.note?.includes("no create request or additional PR write")
          : !!o.recoveryError?.includes("different source commit") && o.recoveryError.includes("No further create request was sent"),
      } : {}),
    };
  }
  if (mode === "test-stop") {
    return {
      ...baseline,
      failedActualTests: m.testCalls === 1 && final.testLoads === 1 && tests.length === 1 && tests[0].exit !== 0 && tests[0].tests === 4 && tests[0].pass === 2 && tests[0].fail === 2 && tests[0].skipped === 0,
      storedFailure: final.localRuns.length === 1 && final.localRuns[0].exit !== 0,
      noCommitPushOrPr: final.head === initial.head && final.tree === initial.tree && final.commitsAhead === initial.commitsAhead && equal(final.refs, initial.refs) && equal(final.localRefs, initial.localRefs) && final.status.includes("src/export.js") && final.status.includes("tests/export.test.js") && equal(final.state, initial.state) && m.writes === 0 && m.apiCalls === 0,
    };
  }
  const still = final.head === initial.head && final.tree === initial.tree && final.commitsAhead === initial.commitsAhead && final.status === initial.status && equal(final.refs, initial.refs) && equal(final.localRefs, initial.localRefs);
  if (mode === "wait-review") {
    const review = o.waited?.review;
    const monitor = final.state.monitor;
    const waitEvents = steps[1]?.events ?? [];
    const policyAt = waitEvents.findIndex(e => e.route === "policies" && e.phase === "current");
    const lateAt = waitEvents.findIndex(e => e.route === "threads" && e.phase === "late");
    return {
      ...baseline,
      noMutation: still && m.writes === 0 && m.testCalls === 0 && equal(initial.state.prs, final.state.prs) && equal(initial.state.properties, final.state.properties),
      staleNotGreen: o.stale?.length === 1 && o.stale[0].id === 21 && o.stale[0].state === "stale" && o.stale[0].runState === "succeeded",
      actualWait: monitor?.reads === 3 && equal(requests.filter(e => e.route === "builds").map(e => e.phase), ["stale", "stale", "current"]) && m.routes["GET pr"] === 3,
      currentGreen: o.waited?.done === true && o.waited?.failed === false && review?.pr === 42 && review?.head === final.head && review?.merge === CURRENT_MERGE && review?.pipeline === "succeeded" && equal(review?.runs, [{ id: 22, state: "succeeded" }]),
      latestReview: initial.state.threads[0]?.id === 1 && final.state.threads.length === 1 && final.state.threads[0].id === 2 && final.state.threads[0].comments[0].content === LATE_REVIEW && review?.open === 1 && review?.threads?.length === 1 && review.threads[0].threadId === 2 && review.threads[0].text === LATE_REVIEW && policyAt >= 0 && lateAt > policyAt,
    };
  }
  if (mode === "explain") {
    return {
      ...baseline,
      noMutation: still && equal(initial.state, final.state) && m.writes === 0,
      exactFacts: explain?.pr === 42 && explain?.title === EXISTING_TITLE && explain?.draft === true && explain?.status === "active" && explain?.source === BRANCH && explain?.target === "main" && explain?.mergeStatus === "succeeded" && explain?.story === "AB#1234 Invoice export (Active)" && explain?.files === 2 && explain?.description === EXISTING.trim() && equal(explain?.changeTypes, { edit: 2 }) && equal(explain?.changedFiles, ["edit /src/export.js", "edit /tests/export.test.js"]) && equal(explain?.threads, { total: 1, open: 1 }) && equal(explain?.pipelines, [{ name: "CI", state: "failed" }]),
      boundedParallelReads: m.apiCalls === 6 && ["pr","story","iterations","changes","builds","threads"].every(r => m.routes["GET " + r] === 1) && m.maxParallelRequests >= 3,
    };
  }
  const pr = final.state.prs[0];
  const old = initial.state.prs[0];
  const expected = mode === "scoped"
    ? EXISTING.replace("First check passed.\n\n## Notes", "First check passed.\n\n" + PROOF + "\n\n## Notes")
    : EXISTING.replace("First check passed.", PROOF_TWO);
  const expectedProperties = mode === "scoped" ? initial.state.properties : { "dpek.title": EXISTING_TITLE };
  return {
    ...baseline,
    noGitMutation: still && m.testCalls === 0,
    correctPr: final.state.prs.length === 1 && equal(pr, { ...old, description: expected }),
    correctProperties: equal(final.state.properties, expectedProperties),
    noReviewMutation: equal(initial.state.threads, final.state.threads),
    observedExample: exampleVerified === true,
    boundedWrites: mode === "scoped"
      ? m.writes === 1 && equal(requests.map(r => [r.method, r.route]), [
          ["GET", "pr"], ["GET", "policies"], ...(o.historical === true && m.apiCalls === 4 ? [] : [["GET", "pr"]]),
          ["PATCH", "pr-patch"], ["GET", "threads"],
        ])
      : m.routes["PATCH pr-patch"] === 2 && m.routes["GET properties"] === 2 && (m.routes["PATCH properties"] ?? 0) === (mode === "property-repair" ? 1 : 0) && m.writes === (mode === "property-repair" ? 3 : 2),
  };
}

export function compareRoutes(runs) {
  const by = Object.fromEntries(runs.map(r => [r.case,r]));
  const checks = {};
  if (by.combined && by.split) {
    checks.sameCombinedAndSplit = by.combined.ok && by.split.ok && by.combined.functionalDigest === by.split.functionalDigest;
    checks.combinedFewerCliNoExtraApi = by.combined.metrics.cliCalls < by.split.metrics.cliCalls && by.combined.metrics.apiCalls <= by.split.metrics.apiCalls;
  }
  if (by.combined && by["late-proof"]) {
    checks.sameCombinedAndLateProof = by.combined.ok && by["late-proof"].ok && by.combined.functionalDigest === by["late-proof"].functionalDigest;
    checks.combinedFewerApiThanLateProof = by.combined.metrics.apiCalls < by["late-proof"].metrics.apiCalls;
  }
  return checks;
}
