import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const [mode, order, side] = process.argv.slice(2);
assert(["base", "candidate"].includes(side));
assert(["full", "pilot"].includes(mode));
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
// Run only in the temporary sandbox prepared by repeat.py.
const wd = process.cwd();
assert.equal(wd, "/work/test-project");
assert.equal(process.env.HOME, "/home/bench");
assert.equal(process.env.DPEK_PAIR_SANDBOX, "1");
git("init", "-q", "-b", "main");
git("remote", "add", "origin", "https://dev.azure.com/ferron-test/test-project/_git/test-repo");
mkdirSync(".agents/skills/_shared/references", { recursive: true });
writeFileSync(".agents/skills/_shared/references/team.yaml", "language: en\npullRequest:\n  language: en\n");
writeFileSync("orders.txt", "17\n");
git("add", ".");
git("commit", "-qm", "Prototype");
const head = git("rev-parse", "HEAD");
const path = "/home/bench/state.json";
const proof = "/home/bench/observation.md";
const observation = "Exporting order 17 returned two rows.";
const answer = "Both exported rows now contain the order ID.";
const before = "## Tests\n\nPrior observation.\n";
writeFileSync(proof, observation + "\n");
const load = () => JSON.parse(readFileSync(path, "utf8"));
const save = obj => writeFileSync(path, JSON.stringify(obj));
function fresh(receipt) {
  save({ receipt, delay: 0, observation, answer, before, calls: [], peak: 0,
    pr: { pullRequestId: 42, status: "active", sourceRefName: "refs/heads/main", targetRefName: "refs/heads/release",
      repository: { id: "repo", name: "test-repo", project: { id: "project", name: "test-project" } },
      lastMergeSourceCommit: { commitId: head }, description: before },
    thread: { id: 7, comments: [{ id: 1, content: "Check both rows.", author: { id: "reviewer" } }], status: "active" } });
}
const run = (argv) => {
  const r = spawnSync(process.execPath, ["--import", "/opt/bin/mock.mjs", "/opt/kit/cli/dist/cli.js", ...argv, "--json"], { timeout: 30000, encoding: "utf8", env: { ...process.env, DPEK_HOME: "/home/bench/.dpek", DPEK_OPENCODE_VERSION: "",
      DPEK_PARALLEL: "15", DPEK_REPEAT_FILE: "/home/bench/repeat.json", NODE_COMPILE_CACHE: "/home/bench/cache" } });
  if (r.status !== 0)
    throw new Error(JSON.stringify({ route: argv.slice(0, 2), status: r.status, message: r.stderr.slice(-510), mockError: load().error }));
  return { bytes: Buffer.byteLength(r.stdout) + Buffer.byteLength(r.stderr), out: r.stdout };
};
function read() {
  const initial = load();
  save({ ...initial, delay: 0, calls: [], peak: 0 });
  const data = JSON.parse(run(["comments", "get", "--pr", "42", "--include-resolved"]).out);
  assert(load().calls.every(([m]) => m === "GET"));
  assert.equal(data.threads.length, 1);
  const ref = data.threads[0].replyRef;
  assert.match(ref, /^7@[a-f0-9]{12}$/);
  return ref;
}
function sample(receipt, delay, rep, again) {
  const ref = read();
  const prior = load();
  assert.equal(prior.error, undefined);
  save({ ...prior, delay, calls: [], peak: 0 });
  const args = ["--pr", "42"], evidence = ["--tested-commit", head, "--evidence-file", proof], reply = ["--reply", ref + ":fixed:" + answer];
  const cmd = side === "candidate" ? [["comments", "reply", ...args, ...evidence, ...reply]] :
    [["pr", "update", ...args, ...evidence], ["comments", "reply", ...args, ...reply]];
  const start = performance.now();
  const out = cmd.map(run);
  const ms = performance.now() - start;
  const last = load();
  assert.equal(last.error, undefined);
  const outputs = out.map(x => JSON.parse(x.out));
  const result = outputs.at(-1), change = outputs.length === 2 ? outputs[0] : result.evidence;
  assert.equal(change.id, 42);
  assert.equal(change.verifiedHead, head);
  assert.deepEqual(change.changed, again ? [] : ["section Tests"]);
  assert.equal(result.pr, 42);
  assert.deepEqual(result.replied, [7]);
  assert.equal(last.pr.description, before + "\n" + observation + "\n");
  assert.equal(last.thread.comments.length, 2);
  assert.equal(last.thread.comments[1].content, answer);
  assert.equal(last.thread.status, "fixed");
  const writes = last.calls.filter(([m]) => m !== "GET").map(([m, p]) => m + " " + p.split("/").at(-1));
  assert.deepEqual(writes, again ? [] : ["PATCH 42", "POST comments", "PATCH 7"]);
  if (again) {
    assert.deepEqual(prior.pr, last.pr);
    assert.deepEqual(prior.thread, last.thread);
  }
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(git("rev-parse", "HEAD"), head);
  const bytes = out.reduce((s, r) => s + r.bytes, 0);
  const hash = createHash("sha256").update(JSON.stringify([last.thread, last.pr.description, change.changed, writes])).digest("hex");
  const row = { receipt, again, delay, rep, side, order: Number(order), calls: last.calls.length, writes: writes.length, peak: last.peak, bytes, hash, ms, starts: out.length };
  if (rep)
    appendFileSync("/home/bench/pairs.jsonl", JSON.stringify(row) + "\n");
}
for (const receipt of ["normal", "short"])
  for (const delay of mode === "pilot" ? [0] : [0, 25, 100]) {
    for (let i = 0; i <= (mode === "pilot" ? 1 : 3); i++) {
      fresh(receipt);
      sample(receipt, delay, i, false);
      sample(receipt, delay, i, true);
    }
    console.log(side, receipt, delay, "ok");
  }
