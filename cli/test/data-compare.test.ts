import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareData } from "../src/lib/dataCompare.js";
import { run } from "../src/commands/data.js";
import type { Ctx } from "../src/lib/context.js";

describe("data compare", () => {
  const key = { key: "id" };
  const scd = { ...key, current: "active", from: "start", to: "end", watermark: "stamp" };
  const first = { id: 1, active: true, start: 1, end: null, stamp: 10 };
  const closed = { ...first, active: false, end: 2 };
  const latest = { ...first, start: 2, stamp: 20 };

  it("accepts half-open intervals in any order and a legitimate new version", () => {
    const report = compareData([first], [latest, closed], scd);
    expect(report.passed).toBe(true);
    expect(report.identical).toBe(false);
    expect(report.metrics.changedKeys).toBe(1);
  });

  it("detects overlap, invalid bounds, missing history, incorrect current flag and clock regression", () => {
    expect(compareData([first], [first, latest], scd).failures).toEqual(expect.arrayContaining(["invalidCurrent", "overlappingIntervals"]));
    expect(compareData([first], [latest], scd).failures).toContain("missingVersions");
    expect(compareData([first], [{ ...first, end: 1, stamp: 9 }], scd).failures).toEqual(expect.arrayContaining(["invalidIntervals", "watermarkRegressions"]));
    expect(compareData([first], [{ ...first, active: "false" }], scd).failures).toContain("invalidCurrent");
    expect(compareData([first], [first, first], scd).failures).toContain("duplicateKeys");
  });

  it("reports a regressing watermark even when a different key advances", () => {
    const a = [{ id: 1, dt: "2025-01-03" }, { id: 2, dt: "2025-01-01" }];
    expect(compareData(a, [{ id: 1, dt: "2025-01-02" }, { id: 2, dt: "2025-01-05" }], { ...key, watermark: "dt" }).metrics.watermarkRegressions).toBe(1);
    expect(() => compareData(a, [{ id: 1, dt: "2025-02-31" }], { ...key, watermark: "dt" })).toThrow(/invalid date/);
  });

  it("checks duplicate and null business keys, schema loss, types and new nulls", () => {
    const a = [{ id: 1, value: 1, label: "a" }, { id: 2, value: 2, label: "b" }];
    const b = [{ id: 1, value: null }, { id: 1, value: "2" }, { id: null }];
    expect(compareData(a, b, key).failures).toEqual(expect.arrayContaining([
      "duplicateKeys", "nullKeys", "removedKeys", "removedColumns", "typeChanges", "nullRegressions", "incompleteRows",
    ]));
    expect(compareData(a, [], key).passed).toBe(false);
    expect(compareData([], a, key).passed).toBe(true);
  });

  it("ignores ordering and named volatile values, preserving composite key boundaries", () => {
    const a = [{ a: "p|q", b: "r", time: 1 }, { a: "p", b: "q|r", time: 2 }];
    const b = [{ time: 3, b: "q|r", a: "p" }, a[0]];
    const opts = { key: "a,b", idempotent: true };
    expect(compareData(a, b, opts).failures).toContain("idempotency");
    expect(compareData(a, b, { ...opts, ignore: "time" })).toMatchObject({ identical: true, passed: true });
    expect(() => compareData(a, b, { ...opts, ignore: "a" })).toThrow(/ignored/);
  });

  it("refuses ambiguous or unsupported comparisons", () => {
    expect(() => compareData([], [], key)).toThrow(/empty/);
    expect(() => compareData([first], [first], { ...key, from: "start" })).toThrow(/together/);
    expect(() => compareData([first], [first], { key: "absent" })).toThrow(/missing/);
    expect(() => compareData([], [{ id: Number.MAX_SAFE_INTEGER + 1 }], key)).toThrow(/integer/);
    expect(() => compareData([], [{ id: { nested: true } }], key)).toThrow(/flat/);
  });

  it("emits one aggregate JSON document before failing and hides malformed input", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "dpek-data-"));
    const out: string[] = [];
    const ctx = { cwd, out: (s: string) => out.push(s) } as Ctx;
    try {
      const row = { secretField: "private identifier", amount: 10 };
      writeFileSync(join(cwd, "a.json"), JSON.stringify([row]));
      writeFileSync(join(cwd, "b.json"), JSON.stringify([row, row]));
      const args = ["compare", "--key", "secretField", "--before", "a.json", "--after", "b.json", "--json"];
      await expect(run(args, ctx)).rejects.toThrow(/duplicateKeys/);
      expect(out).toHaveLength(1);
      expect(JSON.parse(out[0])).toMatchObject({ passed: false, metrics: { duplicateKeys: 1 } });
      expect(out[0]).not.toMatch(/secretField|private identifier|a\.json/);
      writeFileSync(join(cwd, "b.json"), "private identifier");
      await expect(run(args, ctx)).rejects.toThrow(/^data compare: cannot read JSON input$/);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
