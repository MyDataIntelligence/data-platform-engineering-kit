#!/usr/bin/env node
// Compare PR-aware test suggestions with checking the PR and planning branch tests separately.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { command, prepare } from "./repo.mjs";
import { metrics } from "./validate.mjs";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const preload = new URL("preload.mjs", import.meta.url).href;
const { values } = parseArgs({ options: {
  repeat: { type: "string", default: "2" }, delay: { type: "string", default: "0" },
} });
const repeat = Number(values.repeat), delayMs = Number(values.delay);
assert.ok(Number.isInteger(repeat) && repeat >= 1 && repeat <= 20, "--repeat must be 1..20");
assert.ok(Number.isInteger(delayMs) && delayMs >= 0 && delayMs <= 1000, "--delay must be 0..1000");

function project(w, mode) {
  if (mode === "changed") return { expected: "tests/export.test.js", changed: w.initial.changed, head: null };
  // Only the two modules change on this new branch. All tests are already on its target branch.
  const put = (p, value) => {
    const file = join(w.dir, p);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  };
  w.git("switch", "-q", "main");
  put("src/rate.js", "export const rate = 3;\n");
  put("src/units.js", "export const units = 2;\n");
  const expected = mode === "mapped" ? "qa/purchase.mjs" : "tests/purchase.test.js";
  put("tests/rate.test.js", 'import { rate } from "../src/rate.js";\nimport assert from "node:assert/strict";\nassert.ok(rate > 0);\n');
  put("tests/units.test.js", 'import { units } from "../src/units.js";\nimport assert from "node:assert/strict";\nassert.ok(units > 0);\n');
  put(expected, 'import { rate } from "../src/rate.js";\nimport { units } from "../src/units.js";\nimport assert from "node:assert/strict";\nassert.equal(rate * units, 6);\n');
  if (mode === "mapped") {
    const path = ".agents/skills/_shared/references/team.yaml";
    put(path, readFileSync(join(w.dir, path), "utf8") + "  map:\n    - source: 'src/*.js'\n      tests: 'qa/purchase.mjs'\n");
  }
  w.git("add", ".");
  w.git("commit", "-qm", "base quantities with independent checks");
  w.git("push", "origin", "main");
  w.git("switch", "-qc", "feature/pr-tests");
  put("src/rate.js", "export const rate = 2;\n");
  put("src/units.js", "export const units = 3;\n");
  w.git("commit", "-am", "change units and rate");
  w.git("push", "-u", "origin", "feature/pr-tests");
  const changed = w.git("diff", "--name-only", "main...HEAD").split("\n");
  assert.deepEqual(changed, ["src/rate.js", "src/units.js"]);
  const state = w.snapshot().state;
  const head = w.git("rev-parse", "HEAD");
  Object.assign(state.prs[0], { sourceRefName: "refs/heads/feature/pr-tests",
    lastMergeSourceCommit: { commitId: head }, lastMergeTargetCommit: { commitId: w.git("rev-parse", "main") } });
  state.selection = changed;
  writeFileSync(w.env.DPEK_BENCH_STATE, JSON.stringify(state));
  return { expected, changed, head };
}

function measure(mode, combined) {
  const root = mkdtempSync(join(tmpdir(), "dpek-pr-tests-"));
  try {
    const w = prepare(root, "wait-review");
    Object.assign(w.env, { DPEK_BENCH_DELAY: String(delayMs), DPEK_BENCH_SELECTION: "1" });
    const { expected, changed, head } = project(w, mode);
    const refs = () => w.git("for-each-ref", "--format=%(refname) %(objectname)");
    const before = w.snapshot(), initialRefs = refs(), steps = [];
    assert.equal(before.status, "");
    function run(...args) {
      const cursor = w.trace().length;
      const start = performance.now();
      const p = command(process.execPath, ["--import", preload, cli, ...args, "--json"], w.dir, w.env);
      const wallMs = performance.now() - start;
      assert.equal(p.status, 0, p.stderr);
      steps.push({ events: w.trace().slice(cursor), wallMs, stdoutBytes: Buffer.byteLength(p.stdout), stderrBytes: Buffer.byteLength(p.stderr) });
      return JSON.parse(p.stdout);
    }
    const pr = run("pr", "changes", "--pr", "42", combined ? "--tests" : "--files-only");
    assert.deepEqual([pr.id, pr.iteration, pr.head, pr.checkout], [42, 3, head, before.head]);
    if (combined) assert.equal(pr.checkoutMatchesHead, head ? true : null);
    else assert.deepEqual(pr.files.map(f => f.path.replace(/^\//, "")).sort(), changed);
    const plan = combined ? pr : run("test", "changed", "--branch");
    const selected = plan.tests.find(t => t.file === expected);
    assert.ok(selected, mode + ": missing " + expected);
    if (mode !== "changed") assert.deepEqual([...selected.for].sort(), changed);
    if (combined) assert.equal(plan.tests[0].file, expected);
    const result = metrics(steps);
    assert.deepEqual(w.snapshot(), before);
    assert.equal(refs(), initialRefs);
    assert.deepEqual([result.apiCalls, result.writes, result.badRequests, result.blocked, result.testCalls], [3, 0, 0, 0, 0]);
    assert.ok(result.maxParallelRequests <= 2);
    return { route: combined ? "combined" : "separate", ...result,
      firstMs: steps[0].wallMs, firstBytes: steps[0].stdoutBytes + steps[0].stderrBytes, selected: plan.tests.length };
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
}

const pairs = [];
for (let i = 0; i < repeat; i++) {
  for (const mode of ["changed", "imports", "mapped"]) {
    const order = i % 2 ? [true, false] : [false, true];
    pairs.push({ mode, results: order.map(combined => measure(mode, combined)) });
  }
}
console.log(JSON.stringify({ repeat, delayMs, pairs }, null, 2));
