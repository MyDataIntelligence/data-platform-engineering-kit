import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const MATRIX_DELAYS = [0, 25, 75];
const COSTS = ["cliCalls", "gitCalls", "apiCalls", "gets", "writes", "testCalls", "outputBytes"];
const names = ["cli.js", "run.js"];
const sha256 = /^[\da-f]{64}$/;

export function bundleIdentity(entry, role) {
  try {
    return Object.fromEntries(names.map(name => [
      name, createHash("sha256").update(readFileSync(join(dirname(entry), name))).digest("hex"),
    ]));
  } catch {
    throw new Error(`Build the ${role} CLI first (expected dist/cli.js and dist/run.js)`);
  }
}

// Missing measurement is not a zero-cost result. A measured failed
// check still has observable costs, independently of its outcome.
function totals(rows) {
  const sums = Object.fromEntries([...COSTS, "wallMs"].map(name => {
    const values = rows.map(row => row?.metrics?.[name]);
    return [name, values.every(Number.isFinite) ? values.reduce((a, b) => a + b, 0) : null];
  }));
  const { wallMs, ...costs } = sums;
  return { costs, timing: { wallMs } };
}

export function pairedRuns(candidate, baseline) {
  const key = row => `${row.case}:${row.repeat}`;
  const prior = new Map(baseline.map(row => [key(row), row]));
  const keys = new Set(candidate.map(key));
  const pairs = candidate.map(row => {
    const other = prior.get(key(row));
    const same = row.ok === true && other?.ok === true && sha256.test(row.functionalDigest ?? "") &&
      row.functionalDigest === other.functionalDigest;
    return {
      case: row.case, repeat: row.repeat, same,
      candidate: { passed: row.ok, ...totals([row]) },
      baseline: { passed: other?.ok ?? null, ...totals([other]) },
    };
  });
  const same = pairs.every(pair => pair.same) && candidate.length > 0 &&
    keys.size === candidate.length && prior.size === baseline.length && keys.size === prior.size;
  return { same, pairs };
}

export async function matrix(options, entry, runSuite) {
  const baseline = options.baseline === undefined ? undefined : resolve(options.baseline, "dist/cli.js");
  const bundles = { candidate: bundleIdentity(entry, "candidate"),
    ...(baseline ? { baseline: bundleIdentity(baseline, "baseline") } : {}) };
  const delays = options.matrix ? MATRIX_DELAYS : [options.delay];
  const measurements = [];
  for (const delayMs of delays) {
    // Match the exact repetition/case order and alternate which build runs first.
    const entries = [["candidate", entry], ...(baseline ? [["baseline", baseline]] : [])];
    if (measurements.length % 2 === 1) entries.reverse();
    const results = {};
    for (const [role, cli] of entries) results[role] = await runSuite(options, delayMs, cli, true, role === "baseline");
    const { candidate, baseline: other } = results;
    const comparison = other ? pairedRuns(candidate.runs, other.runs) : undefined;
    measurements.push({ delayMs, candidate, ...(other ? { baseline: other, comparison } : {}),
      totals: { candidate: totals(candidate.runs), ...(other ? { baseline: totals(other.runs) } : {}) } });
  }
  if (JSON.stringify(bundles.candidate) !== JSON.stringify(bundleIdentity(entry, "candidate")) ||
      (baseline && JSON.stringify(bundles.baseline) !== JSON.stringify(bundleIdentity(baseline, "baseline"))))
    throw new Error("CLI bundle changed during the benchmark");
  return {
    schema: 2, cases: options.cases, repeats: options.repeat, bundles, measurements,
    ok: measurements.every(m => m.candidate.ok && (!baseline || (m.baseline.ok && m.comparison.same))),
    ...(baseline ? { same: measurements.every(m => m.comparison.same) } : {}),
    totals: {
      candidate: totals(measurements.flatMap(m => m.candidate.runs)),
      ...(baseline ? { baseline: totals(measurements.flatMap(m => m.baseline.runs)) } : {}),
    },
  };
}
