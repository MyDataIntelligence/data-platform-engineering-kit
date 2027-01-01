import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BRANCH, EXISTING, EXISTING_TITLE, initialState, dispatch, PROOF, SUMMARY, CURRENT_MERGE, LATE_REVIEW } from "../scripts/bench-offline/fixture.mjs";
import { compareRoutes, metrics, validateCase } from "../scripts/bench-offline/validate.mjs";
import { command, envFor, prepare } from "../scripts/bench-offline/repo.mjs";
import { SET_REPOS } from "../scripts/bench-offline/set-fixture.mjs";
import { inspectSet } from "../scripts/bench-offline/set.mjs";

const ADO = "https://dev.azure.com/ferron-test/test-project/_apis/git/repositories/test-repo/pullrequests";
const request = (method: string, route: string, start = 1, end = 2, status = 200) => ({ kind: "request", method, route, start, end, status, pid: 1 });
const child = (program: string) => ({ kind: "child", program });
const testResult = (exit = 0, pass = 4, fail = 0) => ({ kind: "test-result", exit, tests: 4, pass, fail, skipped: 0 });
const step = (events: any[], status = 0) => ({ label: "fixture", status, expectedExit: status, wallMs: 200, stdoutBytes: 40, stderrBytes: 20, events });
function initial() {
  return {
    head: "base", tree: "base-tree", branch: BRANCH, status: " M src/export.js\n M tests/export.test.js",
    mainRemote: "base", mainLocal: "base", refs: ["refs/heads/main base"],
    localRefs: [`refs/heads/${BRANCH} base`, "refs/heads/main base"],
    changed: [], commitsAhead: 0, testLoads: 0, localRuns: [] as any[], sourceHashes: ["a","b"],
    state: initialState("combined"),
  };
}
function goodCombined() {
  const before = initial();
  const after = {
    ...structuredClone(before),
    head: "fix", tree: "fixed-tree", status: "", commitsAhead: 1, testLoads: 1,
    refs: [`refs/heads/${BRANCH} fix`, "refs/heads/main base"],
    localRefs: [`refs/heads/${BRANCH} fix`, "refs/heads/main base"],
    changed: ["src/export.js", "tests/export.test.js"],
    localRuns: [{ exit: 0, tree: "fixed-tree" }],
    state: initialState("combined"),
  };
  dispatch(after.state, "POST", ADO, { title: EXISTING_TITLE, description: "## Summary\n\n" + SUMMARY + "\n\n## Tests\n\n" + PROOF + "\n", sourceRefName: "refs/heads/" + BRANCH, targetRefName: "refs/heads/main", isDraft: true });
  dispatch(after.state, "PATCH", ADO + "/42/properties", [{ op: "add", path: "/dpek.title", value: EXISTING_TITLE }]);
  return { mode: "combined", exampleVerified: true, initial: before, final: after, steps: [step([child("git"), child("test"), testResult(), request("GET", "pr-list"), request("POST", "pr-create"), request("PATCH", "properties")])], explain: undefined };
}

describe("offline CLI benchmark scoring", () => {
  it("counts CLI, output, writes and actual overlapping requests independently", () => {
    const m = metrics([
      step([request("GET", "pr", 1, 5), request("GET", "threads", 2, 7), request("GET", "policy", 5, 9), child("git")]),
      step([request("PATCH", "properties", 2, 8), child("test"), testResult()]),
    ]);
    expect(m).toMatchObject({ cliCalls: 2, gets: 3, writes: 1, apiCalls: 4, gitCalls: 1, testCalls: 1, outputBytes: 120, wallMs: 400, maxParallelRequests: 2 });
  });

  it("requires the actual output, true tests, exact commit and push, and a draft with the exact evidence", () => {
    const good = goodCombined();
    expect(Object.values(validateCase(good)).every(Boolean)).toBe(true);
    for (const [check, mutate] of [
      ["realTests", (o: any) => { o.steps[0].events = o.steps[0].events.filter((e: any) => e.kind !== "test-result"); }],
      ["realTests", (o: any) => { o.steps[0].events[2].tests = 0; }],
      ["matchingTestTree", (o: any) => { o.final.localRuns[0].tree = "stale-green-tree"; }],
      ["commitAndPush", (o: any) => { o.final.refs = o.initial.refs; }],
      ["commitAndPush", (o: any) => { o.final.commitsAhead = 2; }],
      ["sameMain", (o: any) => { o.final.mainLocal = "unexpected"; }],
      ["sameSources", (o: any) => { o.final.sourceHashes[0] = "unexpected"; }],
      ["oneDraft", (o: any) => { o.final.state.prs[0].isDraft = false; }],
      ["exactProofAndTitle", (o: any) => { o.final.state.prs[0].description = "Tests passed."; }],
      ["observedExample", (o: any) => { o.exampleVerified = false; }],
      ["offlineRoutes", (o: any) => { o.steps[0].events.push(request("GET", "unhandled", 1, 2, 0)); }],
      ["offlineRoutes", (o: any) => { o.steps[0].events.push({ kind: "blocked", reason: "network" }); }],
      ["noAdditionalWrites", (o: any) => { o.steps[0].events.push(request("PATCH", "properties")); }],
      ["resourceBudget", (o: any) => { o.steps[0].events.push(...Array(100).fill(child("git"))); }],
    ] as const) {
      const bad = structuredClone(good);
      mutate(bad);
      expect(validateCase(bad)[check], check).toBe(false);
    }
  });

  it("requires a single uncertain create, read-only verification and truthful outcome", () => {
    const good: any = goodCombined();
    good.mode = "lost-pr";
    good.initial.head = "a".repeat(40);
    good.final.head = "b".repeat(40);
    good.final.refs = good.final.localRefs = ["refs/heads/" + BRANCH + " " + good.final.head, "refs/heads/main base"];
    good.final.state.properties = {};
    good.final.state.prs[0].lastMergeSourceCommit = { commitId: good.final.head };
    good.steps[0].events = [
      child("git"), child("test"), testResult(),
      request("GET", "pr-list"),
      { ...request("POST", "pr-create", 1, 2, 504), injected: "lost-create-response" },
      request("GET", "pr-list"), request("GET", "pr"), request("GET", "repository"), request("GET", "source-ref"),
    ];
    good.recovered = { id: 42, action: "recovered", sha: good.final.head, note: "no create request or additional PR write" };
    expect(Object.values(validateCase(good)).every(Boolean)).toBe(true);
    for (const [check, mutate] of [
      ["noAdditionalWrites", (o: any) => o.steps[0].events.push(request("POST", "pr-create"))],
      ["offlineRoutes", (o: any) => delete o.steps[0].events[4].injected],
      ["offlineRoutes", (o: any) => o.steps[0].events.push(request("GET", "unhandled", 1, 2, 0))],
      ["verificationReads", (o: any) => o.steps[0].events.pop()],
      ["verifiedState", (o: any) => o.final.state.prs[0].lastMergeSourceCommit.commitId = o.initial.head],
      ["resultMatchesProof", (o: any) => o.recovered.action = "created"],
    ] as const) {
      const bad = structuredClone(good);
      mutate(bad);
      expect(validateCase(bad)[check], check).toBe(false);
    }
    const negative = structuredClone(good);
    negative.mode = "lost-pr-wrong-head";
    negative.final.state.prs[0].lastMergeSourceCommit.commitId = negative.initial.head;
    negative.steps[0].status = 1;
    negative.steps[0].events.pop();
    negative.recoveryError = "different source commit. No further create request was sent";
    expect(Object.values(validateCase(negative)).every(Boolean)).toBe(true);
    negative.steps[0].status = 0;
    expect(validateCase(negative).expectedExits).toBe(false);
    negative.recoveryError = "some unrelated error";
    expect(validateCase(negative).resultMatchesProof).toBe(false);
  });

  it("rejects stale-green claims and review comments from an earlier look", () => {
    const heads = { current: "b".repeat(40), previous: "a".repeat(40), main: "c".repeat(40) };
    const before = { ...initial(), head: heads.current, state: initialState("wait-review", heads), status: "" };
    const after = structuredClone(before);
    after.state.monitor.reads = 3;
    after.state.threads = [{ id: 2, status: "active", comments: [{ id: 1, content: LATE_REVIEW }] }];
    const tagged = (route: string, phase: string) => ({ ...request("GET", route), phase });
    const good = { initial: before, final: after, mode: "wait-review",
      stale: [{ id: 21, state: "stale", runState: "succeeded" }],
      waited: { done: true, failed: false, review: { pr: 42, head: heads.current, merge: CURRENT_MERGE, pipeline: "succeeded", runs: [{ id: 22, state: "succeeded" }], open: 1, threads: [{ threadId: 2, text: LATE_REVIEW }] } },
      steps: [step([request("GET", "pr"), tagged("builds", "stale")]), step([
        request("GET", "pr"), tagged("builds", "stale"), tagged("threads", "early"),
        request("GET", "pr"), tagged("builds", "current"), tagged("policies", "current"), tagged("threads", "late"),
      ])],
    };
    expect(Object.values(validateCase(good)).every(Boolean)).toBe(true);
    const bad = structuredClone(good);
    bad.stale[0].state = "succeeded";
    bad.waited.review.runs[0].id = 21;
    bad.waited.review.threads[0].threadId = 1;
    bad.steps[1].events.splice(1, 1);
    expect(validateCase(bad)).toMatchObject({ staleNotGreen: false, actualWait: false, currentGreen: false, latestReview: false });
    const early = structuredClone(good);
    early.steps[1].events.reverse();
    expect(validateCase(early).latestReview).toBe(false);
  });

  it("requires a real functional failure before a commit, and rejects an infrastructure error", () => {
    const before = initial();
    const good = {
      mode: "test-stop", exampleVerified: false, initial: before,
      final: { ...structuredClone(before), testLoads: 1, localRuns: [{ exit: 1, tree: "staged-tree" }] },
      steps: [step([child("git"), child("test"), testResult(1,2,2)], 1)], explain: undefined,
    };
    expect(Object.values(validateCase(good)).every(Boolean)).toBe(true);
    const bad = structuredClone(good);
    bad.steps[0].events[2] = { ...testResult(1,0,1), tests: 1 };
    expect(validateCase(bad).failedActualTests).toBe(false);
    bad.steps[0].status = 0;
    bad.steps[0].expectedExit = 0;
    expect(validateCase(bad).expectedExits).toBe(false);
    bad.final.refs.push("refs/heads/extra rogue");
    expect(validateCase(bad).noCommitPushOrPr).toBe(false);
  });

  it("rejects a scoped edit that overwrites even one unrelated byte or sends an extra property write", () => {
    const before = { ...initial(), state: initialState("scoped"), status: "" };
    const after = structuredClone(before);
    after.state.prs[0].description = EXISTING.replace("First check passed.\n\n## Notes", "First check passed.\n\n" + PROOF + "\n\n## Notes");
    const good = { mode: "scoped", exampleVerified: true, initial: before, final: after, steps: [
      step([request("GET", "pr"), request("GET", "policies"), request("GET", "pr"), request("PATCH", "pr-patch"), request("GET", "threads")]),
    ] };
    expect(Object.values(validateCase(good)).every(Boolean)).toBe(true);
    const legacy = structuredClone(good);
    legacy.steps[0].events.splice(-3, 1);
    expect(validateCase(legacy).boundedWrites).toBe(false);
    expect(validateCase({ ...legacy, historical: true }).boundedWrites).toBe(true);
    const noisy = structuredClone(good);
    noisy.steps[0].events.splice(-1, 0, request("GET", "pr"));
    expect(validateCase(noisy)).toMatchObject({ resourceBudget: false, boundedWrites: false });
    const bad = structuredClone(good);
    bad.final.state.prs[0].description = bad.final.state.prs[0].description.replace("Retain", "Keep");
    bad.steps[0].events.push(request("PATCH", "properties"));
    expect(validateCase(bad)).toMatchObject({ correctPr: false, boundedWrites: false });
  });

  it("compares separate and combined routes only if they delivered the same actual state", () => {
    const combined = { case: "combined", ok: true, functionalDigest: "same", metrics: { cliCalls: 1, apiCalls: 3 } };
    const split = { case: "split", ok: true, functionalDigest: "same", metrics: { cliCalls: 3, apiCalls: 3 } };
    expect(compareRoutes([combined,split])).toEqual({ sameCombinedAndSplit: true, combinedFewerCliNoExtraApi: true });
    expect(compareRoutes([combined,{ ...split, functionalDigest: "different" }]).sameCombinedAndSplit).toBe(false);
    expect(compareRoutes([combined,{ ...split, ok: false }]).sameCombinedAndSplit).toBe(false);
  });
});

describe("offline publication in three repositories", () => {
  it("rejects misplaced proof, missing links and a borrowed build independently", () => {
    const repos = SET_REPOS.map((name: string, i: number) => {
      const refs = [`refs/heads/${BRANCH} tip${i}`, "refs/heads/main base"].sort();
      const final = {
        ...initial(), head: "tip" + i, status: "", commitsAhead: 1, refs, localRefs: [...refs],
        changed: ["src/export.js", "tests/export.test.js"], testLoads: 1, localRuns: [{ exit: 0, tree: "base-tree" }],
      };
      return { name, proofText: "example " + i, initial: initial(), snapshot: () => final };
    });
    const prs = repos.map((repo, i) => ({
      repository: { name: repo.name }, title: "Keep invoice ids", pullRequestId: 42 + i, status: "active", isDraft: true,
      sourceRefName: "refs/heads/" + BRANCH, targetRefName: "refs/heads/main", description: "",
      lastMergeSourceCommit: { commitId: "tip" + i }, lastMergeTargetCommit: { commitId: "base" },
    }));
    const original = Object.fromEntries(repos.map(r => [r.name, r.proofText]));
    for (const [i, pr] of prs.entries()) {
      const links = prs.filter(p => p !== pr).map(p => {
        const name = p.repository.name;
        const url = `https://dev.azure.com/ferron-test/test-project/_git/${name}/pullrequest/${p.pullRequestId}`;
        return `- [${name} !${p.pullRequestId}](${url}) ${p.title}`;
      });
      pr.description = repos[i].proofText + "\n## Related PRs\n" + links.join("\n");
    }
    const rows = repos.map(({ name }, i) => ({
      repo: name, prId: 42 + i, pipeline: ["green", "red", "running"][i],
      status: { pipeline: [{ name: name + " CI", state: ["succeeded", "failed", "inProgress"][i] }] },
    }));
    const events = repos.flatMap(() => [child("test"), testResult(), request("POST", "pr-create"),
      request("PATCH", "properties"), request("PATCH", "pr-patch")]);
    const inspect = () => inspectSet({ repos, readState: () => ({ prs, original }) },
      { repos: rows }, metrics([step(events)]), events).checks;
    expect(inspect().greenVerified).toBe(false);
    events.push(request("GET", "source-ref"));
    expect(inspect().greenVerified).toBe(false);
    events.push(request("GET", "policies"));
    expect(Object.values(inspect()).every(Boolean)).toBe(true);
    prs[0].description = prs[0].description.replace(repos[0].proofText, repos[2].proofText);
    prs[1].description = prs[1].description.split("\n").slice(0, -1).join("\n");
    rows[2].status = rows[0].status;
    rows[2].pipeline = "green";
    expect(Object.entries(inspect()).filter(([, pass]) => !pass).map(([name]) => name))
      .toEqual(["test-repo.proof", "test-repo-audit.links", "test-repo-web.build"]);
  });
});

describe("offline benchmark fixture transport", () => {
  it("rejects arbitrary hosts and unmodelled writes, and stores actual property changes", () => {
    const state = initialState("properties");
    expect(() => dispatch(state, "GET", "https://example.invalid/", undefined)).toThrow("foreign host");
    expect(() => dispatch(state, "POST", ADO + "/42/threads", {})).toThrow("unhandled");
    expect(dispatch(state, "PATCH", ADO + "/42", { isDraft: false }).status).toBe(400);
    expect(state.prs[0].isDraft).toBe(true);
    expect(dispatch(state, "PATCH", ADO + "/42/properties", [{ op: "add", path: "/dpek.title", value: "New title" }]).status).toBe(200);
    expect(dispatch(state, "GET", ADO + "/42/properties", undefined).body.value["dpek.title"].$value).toBe("New title");
  });

  it("stores an uncertain create only once and has an independent branch ref", () => {
    const head = "b".repeat(40), previous = "a".repeat(40);
    const payload = { sourceRefName: "refs/heads/" + BRANCH, targetRefName: "refs/heads/main", title: "title", description: "proof", isDraft: true };
    for (const mode of ["lost-pr", "lost-pr-wrong-head"]) {
      const state = initialState(mode, { previous });
      const reply = dispatch(state, "POST", ADO, payload, () => head);
      expect(reply).toMatchObject({ status: 504, save: true, injected: "lost-create-response" });
      expect(state.prs).toHaveLength(1);
      expect(state.prs[0].lastMergeSourceCommit.commitId).toBe(mode === "lost-pr" ? head : previous);
      expect(dispatch(state, "POST", ADO, payload, () => head).status).toBe(400);
      expect(state.prs).toHaveLength(1);
      expect(() => dispatch(state, "GET", ADO, undefined)).toThrow("incomplete recovery filter");
      expect(dispatch(state, "GET", ADO.replace("/pullrequests", "/refs?filter=heads/" + BRANCH), undefined, () => head).body.value).toEqual([{ name: "refs/heads/" + BRANCH, objectId: head }]);
    }
  });

  it("publishes late feedback after the current run's policy read", () => {
    const heads = { current: "b".repeat(40), previous: "a".repeat(40), main: "c".repeat(40) };
    const state = initialState("wait-review", heads);
    const builds = "https://dev.azure.com/ferron-test/test-project/_apis/build/builds?branchName=refs/pull/42/merge&queryOrder=queueTimeDescending&$top=20";
    const policy = "https://dev.azure.com/ferron-test/test-project/_apis/policy/evaluations";
    expect(dispatch(state, "GET", builds).body.value[0].id).toBe(21);
    expect(dispatch(state, "GET", builds).body.value[0].id).toBe(21);
    expect(dispatch(state, "GET", policy).phase).toBe("stale");
    expect(dispatch(state, "GET", builds).body.value[0].id).toBe(22);
    expect(dispatch(state, "GET", ADO + "/42/threads").phase).toBe("early");
    expect(dispatch(state, "GET", policy)).toMatchObject({ phase: "current", save: true });
    expect(dispatch(state, "GET", ADO + "/42/threads")).toMatchObject({ phase: "late", body: { value: [{ id: 2, comments: [{ content: LATE_REVIEW }] }] } });
  });

  it("allows only a local synchronous index listing with the file monitor disabled in the selector study", () => {
    const root = mkdtempSync(join(tmpdir(), "dpek-bench-unit-"));
    try {
      const { env, dir } = prepare(root, "wait-review");
      const preload = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../scripts/bench-offline/preload.mjs")).href;
      const probe = `import assert from "node:assert/strict";
        import { tmpdir } from "node:os";
        import { spawn, spawnSync } from "node:child_process";
        const opts = { cwd: process.cwd(), env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" } };
        const args = ["-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--sparse"];
        const blocked = /Offline benchmark blocked/;
        if (process.env.DPEK_BENCH_SELECTION === "1") {
          const run = spawnSync("git", args, opts);
          assert.equal(run.status, 0, String(run.stderr));
          assert.ok(String(run.stdout).includes("src/export.js"));
        } else assert.throws(() => spawnSync("git", args, opts), blocked);
        assert.throws(() => spawn("git", args, opts), blocked);
        assert.throws(() => spawnSync("git", args, { ...opts, cwd: tmpdir() }), blocked);
        assert.throws(() => spawnSync("git", [...args, "--others"], opts), blocked);
        for (const [pos, value] of [[1, "core.fsmonitor=true"], [2, "status"], [4, "--others"]])
          assert.throws(() => spawnSync("git", args.with(pos, value), opts), blocked);
        for (const patch of [{ GIT_INDEX_FILE: "index" }, { GIT_OPTIONAL_LOCKS: "1" }, { GIT_NO_LAZY_FETCH: "0" }])
          assert.throws(() => spawnSync("git", args, { ...opts, env: { ...opts.env, ...patch } }), blocked);`;
      for (const mode of ["0", "1"]) {
        const run = command(process.execPath, ["--import", preload, "--input-type=module", "-e", probe], dir, { ...env, DPEK_BENCH_SELECTION: mode });
        expect(run.status, run.stderr).toBe(0);
      }
    } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  });

  it("allows only the fixed worktree diff on the private index inside the offline fixture", () => {
    const root = mkdtempSync(join(tmpdir(), "dpek-bench-unit-"));
    try {
      const { env, dir } = prepare(root, "combined");
      const preload = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../scripts/bench-offline/preload.mjs")).href;
      const probe = `import assert from "node:assert/strict";
        import { copyFileSync, mkdtempSync } from "node:fs";
        import { tmpdir } from "node:os";
        import { join } from "node:path";
        import { spawn, spawnSync } from "node:child_process";
        const index = join(mkdtempSync(join(tmpdir(), "dpek-diff-")), "index");
        copyFileSync(join(".git", "index"), index);
        const env = { ...process.env, GIT_INDEX_FILE: index, GIT_OPTIONAL_LOCKS: "0" };
        const options = { cwd: process.cwd(), env };
        const prefix = ["-c", "core.splitIndex=false", "-c", "core.quotepath=false",
          "diff", "--no-color", "-U0", "--raw", "-p"];
        for (const extra of [[], ["-M"], ["--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"]]) {
          const result = spawnSync("git", [...prefix, ...extra, "HEAD"], options);
          assert.equal(result.status, 0, String(result.stderr));
        }
        const args = [...prefix, "HEAD"];
        const blocked = /Offline benchmark blocked/;
        assert.throws(() => spawn("git", args, options), blocked);
        for (const [pos, value] of [[1, "core.splitIndex=true"], [3, "core.pager=cat"], [4, "status"], [5, "--stat"], [9, "--cached"]])
          assert.throws(() => spawnSync("git", args.with(pos, value), options), blocked);
        for (const name of [".git/index", join(tmpdir(), "index"), index + ".other", index + "/"])
          assert.throws(() => spawnSync("git", args, { ...options, env: { ...env, GIT_INDEX_FILE: name } }), blocked);
        assert.throws(() => spawnSync("git", args, { ...options, cwd: tmpdir() }), blocked);
        assert.throws(() => spawnSync("git", [...prefix, "--ext-diff", "HEAD"], options), blocked);`;
      const r = command(process.execPath, ["--import", preload, "--input-type=module", "-e", probe], dir, env);
      expect(r.status, r.stderr).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  });

  it("preloads fail-closed fetch and process guards without a local or remote server", () => {
    const root = mkdtempSync(join(tmpdir(), "dpek-bench-unit-"));
    try {
      const env = envFor(root);
      writeFileSync(env.DPEK_BENCH_STATE, JSON.stringify(initialState("properties")));
      writeFileSync(env.DPEK_BENCH_TRACE, "");
      const preload = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "../scripts/bench-offline/preload.mjs")).href;
      const probe = `import net from "node:net"; import { spawnSync } from "node:child_process";
        for (const action of [
          () => fetch("https://example.invalid/"),
          () => net.connect(9, "example.invalid"),
          () => spawnSync("az", ["account", "show"]),
        ]) { try { await action(); process.exitCode = 1; } catch {} }`;
      const r = command(process.execPath, ["--import", preload, "--input-type=module", "-e", probe], root, env);
      expect(r.status, r.stderr).toBe(0);
      const events = readFileSync(env.DPEK_BENCH_TRACE, "utf8").trim().split("\n").map(line => JSON.parse(line));
      expect(events).toHaveLength(3);
      expect(events[0]).toMatchObject({ kind: "request", route: "unhandled", status: 0 });
      expect(events.slice(1).map(e => e.kind)).toEqual(["blocked", "blocked"]);
    } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  });
});
