import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundleIdentity, matrix, pairedRuns } from "../scripts/bench-offline/matrix.mjs";
import { CASES, options } from "../scripts/bench-offline/run.mjs";
import { tmp, write } from "./helpers.js";

const digest = "a".repeat(64);
const metrics = { cliCalls: 1, gitCalls: 2, apiCalls: 3, gets: 2, writes: 1, testCalls: 1, outputBytes: 20, wallMs: 200 };
const success = { case: "combined", repeat: 1, ok: true, functionalDigest: digest, metrics };

describe("offline CLI benchmark matrix", () => {
  it("uses every existing case in matrix mode and preserves the ordinary defaults", () => {
    expect(options(["--matrix"]).cases).toEqual(CASES);
    expect(new Set(CASES).size).toBe(CASES.length);
    expect(options([]).cases).toEqual(CASES.filter((mode: string) => !["pr-set", "hook-watch", "pipeline-diagnosis"].includes(mode)));
    expect(options(["--case", "hook-watch", "--matrix"]).cases).toEqual(["hook-watch"]);
    expect(options(["--baseline", "./old", "--delay", "25"])).toMatchObject({ baseline: "./old", delay: 25 });
    expect(() => options(["--matrix", "--delay", "25"])).toThrow("omit --delay");
    expect(() => options(["--baseline", "--json"])).toThrow("package directory");
  });

  it("does not compare unrelated, absent, failed, unmeasured or duplicate cases as equivalent", () => {
    const chosen = pairedRuns([success], [success]);
    expect(chosen.same).toBe(true);
    expect(chosen.pairs[0]).toMatchObject({ candidate: { passed: true, costs: { apiCalls: 3 }, timing: { wallMs: 200 } } });
    for (const bad of [
      [], [success, success], [{ ...success, case: "split" }], [{ ...success, repeat: 2 }],
      [{ ...success, ok: false }], [{ ...success, functionalDigest: "b".repeat(64) }],
    ]) expect(pairedRuns([success], bad).same).toBe(false);
    expect(pairedRuns([{ ...success, functionalDigest: undefined }], [{ ...success, functionalDigest: undefined }]).same).toBe(false);
    expect(pairedRuns([success], []).pairs[0].baseline).toMatchObject({ passed: null, costs: { apiCalls: null } });
  });

  it("hashes both build entries, runs each delay in both arms and retains an incomplete result", async () => {
    const candidate = tmp(), baseline = tmp();
    const entry = join(candidate, "dist/cli.js");
    for (const root of [candidate, baseline]) {
      write(root, "dist/cli.js", "entry");
      write(root, "dist/run.js", root === candidate ? "one" : "two");
    }
    const identity = bundleIdentity(entry, "candidate");
    expect(identity["cli.js"]).toBe(bundleIdentity(join(baseline, "dist/cli.js"), "baseline")["cli.js"]);
    expect(identity["run.js"]).not.toBe(bundleIdentity(join(baseline, "dist/cli.js"), "baseline")["run.js"]);
    const selected = options(["--matrix", "--baseline", baseline, "--case", "combined"]);
    const calls: [number, boolean][] = [];
    const result = await matrix(selected, entry, async (_opts: unknown, delay: number, cli: string) => {
      const current = cli === entry;
      calls.push([delay, current]);
      if (!current && delay === 25) return { ok: false, runs: [{ ...success, ok: false, metrics: undefined }] };
      return { ok: true, runs: [success] };
    });
    expect(calls).toEqual([[0, true], [0, false], [25, false], [25, true], [75, true], [75, false]]);
    expect(result.ok).toBe(false);
    expect(result.same).toBe(false);
    expect(result.measurements.map((m: { comparison: { same: boolean } }) => m.comparison.same)).toEqual([true, false, true]);
    expect(result.totals).toMatchObject({ candidate: { costs: { apiCalls: 9 }, timing: { wallMs: 600 } },
      baseline: { costs: { apiCalls: null }, timing: { wallMs: null } } });
    expect(JSON.stringify(result)).not.toContain(candidate);
    expect(JSON.stringify(result)).not.toContain(baseline);
  });

  it("fails before starting an incomplete baseline", async () => {
    const candidate = tmp(), baseline = tmp();
    write(candidate, "dist/cli.js", "entry");
    write(candidate, "dist/run.js", "run");
    write(baseline, "dist/cli.js", "entry");
    const run = async () => { throw new Error("benchmark should not start"); };
    await expect(matrix(options(["--matrix", "--baseline", baseline]), join(candidate, "dist/cli.js"), run))
      .rejects.toThrow("Build the baseline CLI first");
  });
});
