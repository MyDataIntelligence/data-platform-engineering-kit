#!/usr/bin/env node
// Compare locating files in a PR with reading the full patch. No service credentials or model calls.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { command, prepare } from "./repo.mjs";
import { metrics } from "./validate.mjs";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const preload = new URL("preload.mjs", import.meta.url).href;
const { values } = parseArgs({ options: {
  repeat: { type: "string", default: "3" },
  delay: { type: "string", default: "0" },
  serial: { type: "boolean", default: false },
} });
const repeat = Number(values.repeat), delayMs = Number(values.delay);
assert.ok(Number.isInteger(repeat) && repeat >= 1 && repeat <= 20, "--repeat must be 1..20");
assert.ok(Number.isInteger(delayMs) && delayMs >= 0 && delayMs <= 1000, "--delay must be 0..1000");

function measure(filesOnly) {
  const root = mkdtempSync(join(tmpdir(), "dpek-pr-files-"));
  try {
    const w = prepare(root, "wait-review");
    w.env.DPEK_BENCH_DELAY = String(delayMs);
    if (values.serial) w.env.DPEK_PARALLEL = "1";
    const refs = () => w.git("for-each-ref", "--format=%(refname) %(objectname)");
    const before = refs();
    const args = ["pr", "changes", "--pr", "42", "--json"];
    if (filesOnly) args.push("--files-only");
    const start = performance.now();
    const p = command(process.execPath, ["--import", preload, cli, ...args], w.dir, w.env);
    const wallMs = performance.now() - start;
    assert.equal(p.status, 0, p.stderr);
    const report = JSON.parse(p.stdout);
    const m = metrics([{ events: w.trace(), wallMs, stdoutBytes: Buffer.byteLength(p.stdout), stderrBytes: Buffer.byteLength(p.stderr) }]);
    assert.deepEqual(w.snapshot(), w.initial);
    assert.deepEqual([m.badRequests, m.blocked, m.writes, m.testCalls], [0, 0, 0, 0]);
    assert.equal(m.apiCalls, filesOnly ? 3 : 2);
    assert.ok(m.maxParallelRequests <= (values.serial || !filesOnly ? 1 : 2));
    assert.deepEqual([report.id, report.iteration, report.source, report.target], [42, 3, w.initial.branch, "main"]);
    assert.deepEqual(report.files.map(f => f.path.replace(/^\//, "")).sort(), ["src/export.js", "tests/export.test.js"]);
    assert.deepEqual(w.initial.changed, ["src/export.js", "tests/export.test.js"]);
    if (filesOnly) {
      // The service supplies a last merge source but no source commit for the iteration.
      assert.equal(report.head, null);
      assert.equal(report.lastMergeSource, w.initial.head);
      assert.equal(report.checkout, w.initial.head);
      assert.ok(!("diff" in report));
      assert.equal(refs(), before);
    } else {
      assert.equal(report.head, w.initial.head);
      assert.equal(report.base, w.main);
      assert.match(report.diff, /diff --git a\/tests\/export\.test\.js/);
    }
    return { mode: filesOnly ? "files" : "patch", ...m, changedRefs: refs() !== before };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

const pairs = [];
for (let i = 0; i < repeat; i++) {
  const order = i % 2 ? [true, false] : [false, true];
  pairs.push(order.map(measure));
}
console.log(JSON.stringify({ repeat, delayMs, serial: values.serial, pairs }, null, 2));
