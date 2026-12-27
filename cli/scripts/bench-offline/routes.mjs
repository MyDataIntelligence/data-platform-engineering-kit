import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const empty = () => ({ returned: 0, threw: 0, dryRun: 0 });
const word = s => typeof s === "string" && /^[a-z][a-z0-9-]*$/.test(s);
export function summarizeRoutes(catalog, events) {
  const commands = Object.create(null);
  const times = new Map();
  const count = (row, outcome, ms) => {
    row[outcome]++;
    if (outcome !== "returned") return;
    if (!times.has(row)) times.set(row, []);
    times.get(row).push(ms);
  };
  for (const [name, subs] of Object.entries(catalog)) {
    assert.ok(word(name) && Array.isArray(subs) && subs.every(word) && new Set(subs).size === subs.length);
    commands[name] = { calls: empty(), children: Object.fromEntries(subs.map(sub => [sub, empty()])) };
  }
  assert.ok(events.length, "No calls recorded");
  for (const event of events) {
    assert.ok(Array.isArray(event) && event.length === 4);
    const [name, sub, outcome, ms] = event;
    assert.ok(Number.isFinite(ms) && ms >= 0);
    assert.ok(typeof name === "string" && Object.hasOwn(commands, name));
    const { calls, children } = commands[name];
    assert.ok(typeof outcome === "string" && Object.hasOwn(calls, outcome));
    count(calls, outcome, ms);
    if (sub !== "") {
      assert.ok(typeof sub === "string" && Object.hasOwn(children, sub));
      count(children[sub], outcome, ms);
    }
  }
  // Elapsed time in successful test calls, including any mocks. Avoid a percentile claim on tiny samples.
  for (const [row, values] of times) {
    values.sort((a, b) => a - b);
    const rounded = n => Math.round(n * 100) / 100;
    const n = values.length;
    row.returnedMs = {
      median: rounded((values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2),
      ...(n >= 20 ? { p95: rounded(values[Math.ceil(n * .95) - 1]) } : {}),
      max: rounded(values.at(-1)),
    };
  }
  const metrics = rows => ({
    total: rows.length, returned: rows.filter(r => r.returned).length, threw: rows.filter(r => r.threw).length,
    both: rows.filter(r => r.returned && r.threw).length, neither: rows.filter(r => !r.returned && !r.threw).length,
  });
  const rows = Object.values(commands);
  return { schema: 1, top: metrics(rows.map(r => r.calls)), sub: metrics(rows.flatMap(r => Object.values(r.children))), commands };
}

export function runRoutes(cli, argv) {
  if (argv.filter(x => x === "--routes").length !== 1 || argv.filter(x => x === "--json").length > 1 ||
      argv.some(x => !["--routes", "--json"].includes(x))) throw new Error("Usage: npm run bench -- --routes [--json]");
  const folder = mkdtempSync(join(tmpdir(), "dpek-routes-"));
  const read = file => readFileSync(join(folder, file), "utf8");
  try {
    const run = spawnSync(process.execPath, ["node_modules/vitest/vitest.mjs", "run",
      "--config", "scripts/bench-offline/routes.config.ts", "--maxWorkers=4", "--minWorkers=1",
      "--reporter=json", "--outputFile.json=" + join(folder, "result.json")],
      { cwd: cli, env: { ...process.env, DPEK_TEST_ROUTES: folder }, stdio: ["ignore", 2, 2] });
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error("Test run failed. Run npm test to diagnose it.");
    const tests = JSON.parse(read("result.json"));
    const stats = checkReport(tests);
    const events = readdirSync(folder).filter(n => /^calls-\d+\.jsonl$/.test(n))
      .flatMap(n => read(n).trimEnd().split("\n").map(line => JSON.parse(line)));
    const result = summarizeRoutes(JSON.parse(read("catalog.json")), events);
    Object.assign(result, stats);
    if (argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
    else {
      console.log("CLI calls in tests | returned | threw | dry run | median ms on return | subcommands with a return");
      for (const [name, { calls, children }] of Object.entries(result.commands)) {
        const rows = Object.values(children);
        console.log([name, calls.returned, calls.threw, calls.dryRun, calls.returnedMs?.median ?? "-", rows.length ? rows.filter(r => r.returned).length + "/" + rows.length : "-"].join(" | "));
      }
      console.log("Observed calls only. A returned call does not prove a complete workflow or a live integration.");
    }
    return 0;
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function checkReport(tests) {
  assert.ok(tests.success === true && tests.numPassedTests > 0 && tests.numFailedTests === 0);
  const results = tests.testResults.flatMap(file => file.assertionResults);
  assert.ok(results.every(t => ["passed", "skipped", "todo"].includes(t.status)), "Missing or failed test result");
  const passedTests = results.filter(t => t.status === "passed").length;
  assert.equal(passedTests, tests.numPassedTests);
  return { passedTests, skippedTests: results.length - passedTests };
}
