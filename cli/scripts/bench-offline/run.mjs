#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { prepare, command, makeProof } from "./repo.mjs";
import { BRANCH, EXISTING, EXISTING_TITLE, PROOF, PROOF_TWO, SUMMARY, TITLE, LOST_CASES } from "./fixture.mjs";
import { validateCase, compareRoutes, metrics } from "./validate.mjs";
import { SET_CASE } from "./set-fixture.mjs";
import { inspectSet, makeSetProof, prepareSet, setArgs } from "./set.mjs";
import { HOOK_CASE, exerciseHook } from "./hook.mjs";
import { DIAGNOSIS_CASE, exerciseDiagnosis } from "./diagnosis.mjs";
import { matrix } from "./matrix.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cli = resolve(here, "../../dist/cli.js");
const preload = pathToFileURL(join(here, "preload.mjs")).href;
export const CASES = ["combined", "split", "late-proof", "scoped", "properties", "property-repair", "test-stop", "explain", ...LOST_CASES, "wait-review", SET_CASE, HOOK_CASE, DIAGNOSIS_CASE];

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function benchmarkCase(mode, delayMs = 0, entry = cli, historical = false) {
  assert.ok(CASES.includes(mode), "Unknown case");
  assert.ok(Number.isInteger(delayMs) && delayMs >= 0 && delayMs <= 1000, "Invalid delay");
  assert.ok(existsSync(entry), "Build the CLI first (npm run build in cli/)");
  const root = mkdtempSync(join(tmpdir(), "dpek-bench-offline-"));
  try {
    const set = mode === SET_CASE;
    const world = set ? prepareSet(root) : prepare(root, mode);
    world.env.DPEK_BENCH_DELAY = String(delayMs);
    if (set) await makeSetProof(world);
    const exampleVerified = !set && mode !== "test-stop" && mode !== HOOK_CASE && mode !== DIAGNOSIS_CASE ? await makeProof(world) : false;
    const steps = [];
    let explain, recovered, recoveryError, stale, waited, lastError;
    const run = (label, args, expectedExit = 0) => {
      const first = world.trace().length;
      const start = performance.now();
      const p = command(process.execPath, ["--import", preload, entry, ...args], world.dir, world.env);
      const wallMs = performance.now() - start;
      const events = world.trace().slice(first);
      const step = { label, status: p.status, expectedExit, wallMs, stdoutBytes: Buffer.byteLength(p.stdout), stderrBytes: Buffer.byteLength(p.stderr), events };
      steps.push(step);
      if (mode !== HOOK_CASE && p.status !== expectedExit) {
        const sanitize = text => String(text).replaceAll(root, "<fixture>").slice(-1000);
        throw new Error(label + ": exit " + p.status + ", expected " + expectedExit + "; " + sanitize(p.stderr || p.stdout));
      }
      lastError = p.stderr;
      return mode === HOOK_CASE ? p.stderr : p.stdout;
    };
    if (mode === HOOK_CASE || mode === DIAGNOSIS_CASE) {
      const exercise = mode === HOOK_CASE ? exerciseHook : exerciseDiagnosis;
      const { checks, observations } = exercise(world, run, steps);
      return resultFor(mode, delayMs, steps, checks, observations);
    }
    if (set) {
      const reported = JSON.parse(run("commit-set", setArgs(world)));
      const measured = metrics(steps);
      const { checks, observations } = inspectSet(world, reported, measured, steps[0].events);
      return resultFor(mode, delayMs, steps, checks, observations);
    }
    const commit = ["commit", "--type", "fix", "--subject", TITLE];
    const draft = ["--draft", "--summary-text", SUMMARY];
    const update = ["pr", "update", "--pr", "42", "--section", "Tests"];
    if (mode === "combined") run("commit-and-pr", [...commit, "--pr", ...draft, "--body-file", world.proof]);
    if (mode === "split" || mode === "late-proof") {
      run("test", ["test", "changed", "--run", "--foreground"]);
      run("commit-push", [...commit, "--push"]);
      run("create-pr", ["pr", "create", ...draft, ...(mode === "split" ? ["--body-file", world.proof] : [])]);
      if (mode === "late-proof") run("add-proof", [...update, "--replace-file", world.section]);
    }
    if (mode === "scoped") run("append-only", [...update, "--keep-rest", "--append-file", world.section]);
    if (mode === "properties" || mode === "property-repair") {
      run("first-update", [...update, "--replace-file", world.section]);
      run("second-update", [...update, "--replace-file", world.second]);
    }
    if (mode === "test-stop") run("red-test-stop", [...commit, "--pr", ...draft], 1);
    if (mode === "explain") explain = JSON.parse(run("pr-explain", ["pr", "explain", "--pr", "42", "--json"]));
    if (LOST_CASES.includes(mode)) {
      const positive = mode === "lost-pr";
      const result = run("lost-pr-response", [...commit, "--pr", ...draft, "--body-file", world.proof, "--json"], positive ? 0 : 1);
      if (positive) recovered = JSON.parse(result);
      else recoveryError = lastError;
    }
    if (mode === "wait-review") {
      stale = JSON.parse(run("stale-pipeline", ["pipeline", "status", "--pr", "42", "--json"]));
      const waitSeconds = 3 + Math.ceil(5 * delayMs / 1000);
      waited = JSON.parse(run("wait-current-and-review", ["wait", "--pr", "42", "--review", "--max", waitSeconds + "s", "--interval", "1s", "--json"]));
    }
    const final = world.snapshot();
    const observation = { mode, exampleVerified, initial: world.initial, final, steps, explain, recovered, recoveryError, stale, waited };
    const checks = validateCase({ ...observation, historical });
    // Outcome digest intentionally excludes wall time, process IDs and transient test timestamps.
    const functional = {
      head: final.head, tree: final.tree, branch: final.branch, status: final.status,
      mainRemote: final.mainRemote, refs: final.refs, state: final.state,
    };
    return resultFor(mode, delayMs, steps, checks, functional);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

function resultFor(mode, delayMs, steps, checks, functional) {
  return { case: mode, delayMs, checks, ok: Object.values(checks).every(Boolean), metrics: metrics(steps),
    functionalDigest: digest(functional), steps: steps.map(({ events, ...step }) => ({ ...step, ...metrics([{ ...step, events }]) })) };
}

export function options(argv) {
  const result = { repeat: 1, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") result.json = true
    else if (arg === "--matrix") result.matrix = true
    else if (arg === "--baseline") {
      const path = argv[++i];
      if (!path || path.startsWith("--")) throw new Error("Expected a built CLI package directory after --baseline");
      result.baseline = path;
    } else if (arg === "--help" || arg === "-h") return { help: true };
    else if (arg === "--case") {
      const cases = (argv[++i] ?? "").split(",");
      if (!cases.every(c => CASES.includes(c))) throw new Error("Unknown case");
      result.cases = [...new Set(cases)];
    } else if (arg === "--repeat" || arg === "--delay") {
      const raw = argv[++i];
      if (!/^\d+$/.test(raw ?? "")) throw new Error("Expected an integer after " + arg);
      const n = Number(raw);
      if (arg === "--repeat" && (n < 1 || n > 20) || arg === "--delay" && n > 1000) throw new Error("Value outside benchmark limits");
      result[arg.slice(2)] = n;
    } else throw new Error("Unknown benchmark option");
  }
  if (result.matrix && result.delay !== undefined) throw new Error("--matrix sets the delays; omit --delay");
  result.delay ??= 0;
  result.cases ??= result.matrix ? CASES : CASES.filter(mode => mode !== SET_CASE && mode !== HOOK_CASE && mode !== DIAGNOSIS_CASE);
  return result;
}

export async function main(argv = process.argv.slice(2)) {
  const script = new Map([
    ["--recovery", "recovery.py"], ["--chain", "check_chain.py"],
    ["--replies", "check_replies.py"], ["--review-read", "check_review_read.py"],
  ]).get(argv[0]);
  if (script) {
    const result = spawnSync("python3", ["-E", "-s", "-B", join(here, "recovery", script), ...argv.slice(1)],
      { stdio: "inherit" });
    if (result.error) console.error("Could not start the offline comparison. Check Python 3 and Bubblewrap on Linux.");
    return result.status ?? 2;
  }
  if (argv.includes("--routes")) {
    const { runRoutes } = await import("./routes.mjs");
    return runRoutes(resolve(here, "../.."), argv);
  }
  const o = options(argv);
  if (o.help) {
    console.log("Usage: node scripts/bench-offline/run.mjs [--json] [--case " + CASES.join(",") + "] [--repeat 1..20] [--delay 0..1000 | --matrix] [--baseline <built-cli-directory>]\n       node scripts/bench-offline/run.mjs --routes [--json]  (run Vitest with command counters)\n       node scripts/bench-offline/run.mjs --recovery --help  (offline comparisons on Linux)\n       node scripts/bench-offline/run.mjs --chain [--kit DIR] [--repeat 1..20] [--json]  (verified test results on Linux)\n       node scripts/bench-offline/run.mjs --replies --help  (review replies on Linux)\n       node scripts/bench-offline/run.mjs --review-read --help  (reuse a complete review on Linux)\nRequires the built local CLI, Node 22 and Git. No network or real credentials.");
    return 0;
  }
  if (o.matrix || o.baseline !== undefined) {
    const result = await matrix(o, cli, runSuite);
    if (o.json) console.log(JSON.stringify(result, null, 2));
    else {
      for (const measurement of result.measurements) {
        console.log(`Delay: ${measurement.delayMs} ms`);
        printSuite(measurement.candidate, "Candidate");
        if (measurement.baseline) {
          printSuite(measurement.baseline, "Baseline");
          for (const pair of measurement.comparison.pairs) {
            const status = pair.same ? "SAME" : pair.candidate.passed && pair.baseline.passed ? "DIFFERENT" : "UNVERIFIED";
            console.log(`${status} ${pair.case} #${pair.repeat}`);
          }
        }
        printTotals(measurement.totals);
      }
      console.log(result.ok ? "PASS overall" : "FAIL overall");
      if (result.measurements.length > 1) printTotals(result.totals);
    }
    return result.ok ? 0 : 1;
  }
  const result = await runSuite(o, o.delay, cli, false);
  if (process.env.DPEK_RELEASE_CHECK_REPORT === "1") {
    try { writeFileSync(3, JSON.stringify(result), "utf8"); }
    catch { /* Optional reporting must not change the benchmark outcome. */ }
  }
  if (o.json) console.log(JSON.stringify(result, null, 2));
  else printSuite(result);
  return result.ok ? 0 : 1;
}

async function runSuite(o, delayMs, entry, safeErrors, historical = false) {
  const runs = [];
  const comparisons = [];
  for (let repeat = 0; repeat < o.repeat; repeat++) {
    const block = [];
    // Rotate route order for repeated timings; each route still receives a fresh repo.
    const ordered = [...o.cases.slice(repeat % o.cases.length), ...o.cases.slice(0, repeat % o.cases.length)];
    for (const mode of ordered) {
      try {
        const result = await benchmarkCase(mode, delayMs, entry, historical);
        block.push(result);
        runs.push({ repeat: repeat + 1, ...result });
      } catch (e) {
        runs.push({ repeat: repeat + 1, case: mode, ok: false, error: safeErrors ? "Scenario could not finish; run it separately for details" : String(e.message ?? e) });
      }
    }
    comparisons.push({ repeat: repeat + 1, checks: compareRoutes(block) });
  }
  const ok = runs.length === o.cases.length * o.repeat && runs.every(r => r.ok) && comparisons.every(c => Object.values(c.checks).every(Boolean));
  const result = { schema: 1, ok, runs, comparisons };
  return result;
}

function printTotals(totals) {
  for (const [role, { costs, timing }] of Object.entries(totals)) {
    const { cliCalls, apiCalls, gitCalls, testCalls } = costs;
    const ms = timing.wallMs === null ? "unknown" : Math.round(timing.wallMs);
    console.log(`${role} total | ${cliCalls ?? "?"} CLI, ${apiCalls ?? "?"} API, ${gitCalls ?? "?"} Git, ${testCalls ?? "?"} test | ${ms} ms`);
  }
}

function printSuite({ runs, comparisons }, role) {
  if (role) console.log(role);
  for (const r of runs) {
    const m = r.metrics;
    const reason = r.error ?? Object.entries(r.checks ?? {}).filter(([, pass]) => !pass).map(([name]) => name).join(", ");
    console.log((r.ok ? "PASS " : "FAIL ") + r.case + (m ? " | " + m.cliCalls + " CLI, " + m.gets + " GET, " + m.writes + " writes" + (m.injectedFaults ? ", " + m.injectedFaults + " injected fault" : "") + ", " + m.gitCalls + " Git, " + m.testCalls + " test, " + m.outputBytes + " B, " + Math.round(m.wallMs) + " ms" : "") + (reason ? " | " + reason : ""));
  }
  for (const c of comparisons) for (const [name, pass] of Object.entries(c.checks)) console.log((pass ? "PASS " : "FAIL ") + name);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); }
  catch (e) {
    const args = process.argv.slice(2);
    if (args.includes("--json") && (args.includes("--matrix") || args.includes("--baseline")))
      console.log(JSON.stringify({ schema: 2, ok: false, error: String(e.message ?? e) }));
    else console.error(String(e.message ?? e));
    process.exitCode = 1;
  }
}
