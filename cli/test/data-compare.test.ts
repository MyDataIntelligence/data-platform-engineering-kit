import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareData } from "../src/lib/dataCompare.js";
import { run } from "../src/commands/data.js";
import type { Ctx } from "../src/lib/context.js";
import { TEAM_FILE } from "../src/lib/team.js";
import { makeRepo, write } from "./helpers.js";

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

  it("takes more rows with the same share of nulls for growth, and a key that lost its value for a regression", () => {
    const a = [{ id: 1, note: null }, { id: 2, note: "x" }];
    const grown = [...a, { id: 3, note: null }, { id: 4, note: null }, { id: 5, note: "y" }];
    expect(compareData(a, grown, key)).toMatchObject({ passed: true, metrics: { nullRegressions: 0, nullRegressionPairs: 0, addedKeys: 3 } });
    const lost = compareData(a, [{ id: 1, note: null }, { id: 2, note: null }], key);
    expect(lost.failures).toEqual(["nullRegressions"]);
    expect(lost.metrics).toMatchObject({ nullRegressions: 1, nullRegressionPairs: 1 });
    // history: a second version with the same null is the same share; a new version without the value is a regression
    const versions = { ...key, current: "active" };
    const v = (active: boolean, note: string | null) => ({ id: 1, active, note });
    expect(compareData([v(true, null)], [v(false, null), v(true, null)], versions).metrics.nullRegressions).toBe(0);
    expect(compareData([v(true, "x")], [v(false, "x"), v(true, null)], versions).failures).toEqual(["nullRegressions"]);
  });

  it("distinguishes regressed columns from the affected key/column pairs", () => {
    const before = [
      { id: 1, note: "x", amount: 10 },
      { id: 2, note: "y", amount: 20 },
      { id: 3, note: null, amount: 30 },
    ];
    const after = [
      { id: 1, note: null, amount: 10 },
      { id: 2, note: null, amount: null },
      { id: 3, note: null, amount: 30 },
      { id: 4, note: null, amount: null },
    ];
    expect(compareData(before, after, key)).toMatchObject({
      passed: false, failures: ["nullRegressions"], metrics: { nullRegressions: 2, nullRegressionPairs: 3 },
    });
    expect(compareData(before, after, { ...key, ignore: "amount" })).toMatchObject({
      passed: false, failures: ["nullRegressions"], metrics: { nullRegressions: 1, nullRegressionPairs: 2 },
    });
    // For historical tables count a pair once even if two versions now have a null.
    const historical = { ...key, current: "active", from: "start", to: "end" };
    const versions = [
      { id: 1, active: false, start: 1, end: 2, note: "x" },
      { id: 1, active: true, start: 2, end: null, note: "y" },
    ];
    const lost = versions.map(row => ({ ...row, note: null }));
    expect(compareData(versions, lost, historical)).toMatchObject({
      failures: ["nullRegressions"], metrics: { nullRegressions: 1, nullRegressionPairs: 1 },
    });
    // An end column can gain a null legitimately when a closed key gets a new open version.
    expect(compareData([versions[0]], versions, historical)).toMatchObject({
      passed: true, metrics: { nullRegressions: 0, nullRegressionPairs: 0 },
    });
  });

  it("refuses a baseline that repeats a key, and shows lost history rows", () => {
    const twice = [{ id: 1, value: "a" }, { id: 1, value: "b" }];
    expect(() => compareData(twice, [twice[0]], key)).toThrow(/^data compare: baseline contains duplicate keys$/);
    expect(() => compareData([first, first], [first], scd)).toThrow(/baseline contains duplicate keys/);
    const versions = { ...key, current: "active" };
    const history = [{ id: 1, active: false, v: 1 }, { id: 1, active: false, v: 2 }, { id: 1, active: true, v: 3 }];
    expect(compareData(history, history, versions)).toMatchObject({ passed: true, identical: true });
    expect(compareData(history, [history[2]], versions)).toMatchObject({ failures: ["missingVersions"], metrics: { missingVersions: 2 } });
  });

  it("accepts a closed key without a current row (a soft delete), not an open-ended one", () => {
    const deleted = compareData([first], [closed], scd);
    expect(deleted).toMatchObject({ passed: true, metrics: { invalidCurrent: 0, closedKeys: 1 } });
    // no current row while a version has no end: the flag was lost, nothing was closed
    expect(compareData([first], [{ ...first, active: false }], scd).failures).toContain("invalidCurrent");
    expect(compareData([first], [{ ...closed, active: true }, { ...latest, active: true }], scd).failures).toContain("invalidCurrent");
    expect(compareData([{ id: 1, active: true }], [{ id: 1, active: false }], { ...key, current: "active" })).toMatchObject({ passed: true, metrics: { closedKeys: 1 } });
  });

  it("reads timestamps without a time zone as UTC, down to the microsecond", () => {
    const at = (start: string, end: string | null, active: boolean, stamp: string) => ({ id: 1, active, start, end, stamp });
    const a = [at("2026-01-01 10:00:00", null, true, "2026-01-01 10:00:00.000000")];
    const b = [
      at("2026-01-01 10:00:00", "2026-01-01T10:00:00.000250", false, "2026-01-01 10:00:00.000000"),
      at("2026-01-01T10:00:00.000250", null, true, "2026-01-02 08:30:00"),
    ];
    expect(compareData(a, b, scd)).toMatchObject({ passed: true, metrics: { changedKeys: 1, overlappingIntervals: 0, invalidIntervals: 0 } });
    expect(compareData(b, a, scd).failures).toEqual(expect.arrayContaining(["missingVersions", "watermarkRegressions"]));
    // the same instant with and without a zone, and a date next to a timestamp
    const w = { ...key, watermark: "dt" };
    expect(compareData([{ id: 1, dt: "2026-01-01T10:00:00Z" }], [{ id: 1, dt: "2026-01-01 10:00:00" }], w).metrics.watermarkRegressions).toBe(0);
    expect(compareData([{ id: 1, dt: "2026-01-01T12:00:00+02:00" }], [{ id: 1, dt: "2026-01-01 09:59:59" }], w).metrics.watermarkRegressions).toBe(1);
    expect(() => compareData([{ id: 1, dt: "01-01-2026 10:00" }], [{ id: 1, dt: "2026-01-01" }], w)).toThrow(/^data compare: expected numeric or ISO dates\/timestamps$/);
    expect(() => compareData([{ id: 1, dt: "2026-01-01 25:00:00" }], [{ id: 1, dt: "2026-01-01" }], w)).toThrow(/invalid date or time/);
  });

  it("counts nulls in the start and watermark columns instead of stopping", () => {
    const noStart = compareData([first], [closed, { ...latest, start: null }], scd);
    expect(noStart.metrics).toMatchObject({ nullStarts: 1, invalidIntervals: 0 });
    expect(noStart.failures).toContain("nullStarts");
    const noStamp = compareData([first, { ...first, id: 2 }], [{ ...first, stamp: null }, { ...first, id: 2 }], scd);
    expect(noStamp.metrics).toMatchObject({ nullWatermarks: 1, watermarkRegressions: 1 });
    // a baseline without a watermark has nothing to regress from
    expect(compareData([{ ...first, stamp: null }], [first], scd)).toMatchObject({ passed: true, metrics: { nullWatermarks: 0 } });
  });

  it("prints counts and fixed names only, in the team's language", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "dpek-data-"));
    const out: string[] = [];
    try {
      writeFileSync(join(cwd, "a.json"), JSON.stringify([{ klantnummer: "K-4711", saldo: 10 }]));
      writeFileSync(join(cwd, "b.json"), JSON.stringify([{ klantnummer: "K-4711", saldo: null }]));
      await expect(run(["compare", "--key", "klantnummer", "--before", "a.json", "--after", "b.json"], { cwd, out: (s: string) => out.push(s) } as Ctx)).rejects.toThrow(/^data comparison failed: nullRegressions$/);
      expect(out.join("\n")).toBe([
        "Data comparison failed (changed)", "beforeRows: 1", "afterRows: 1", "changedKeys: 1",
        "nullRegressions: 1", "nullRegressionPairs: 1",
      ].join("\n"));
      expect(out.join("\n")).not.toMatch(/klantnummer|K-4711|saldo/);
      // a Dutch team: the sentences follow, the check names stay the fixed identifiers of the report
      const { dir } = makeRepo();
      write(dir, TEAM_FILE, "language: nl\n");
      const nl: string[] = [];
      const files = ["--before", join(cwd, "a.json"), "--after", join(cwd, "b.json")];
      await expect(run(["compare", "--key", "klantnummer", ...files], { cwd: dir, out: (s: string) => nl.push(s) } as Ctx)).rejects.toThrow(/^datavergelijking mislukt: nullRegressions$/);
      expect(nl.join("\n")).toMatch(/^Datavergelijking mislukt \(gewijzigd\)\n[\s\S]*nullRegressions: 1\nnullRegressionPairs: 1$/);
      expect(nl.join("\n")).not.toMatch(/klantnummer|K-4711|saldo|duplicateKeys/);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("distinguishes null counts on stderr without changing JSON or disclosing data", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "dpek-data-"));
    const out: string[] = [], err: string[] = [];
    const ctx = { cwd, out: (s: string) => out.push(s), err: (s: string) => err.push(s) } as Ctx;
    try {
      const before = ["private-a", "private-b"].map(privateKey => ({ privateKey, privateField: "private-value" }));
      const after = before.map(row => ({ ...row, privateField: null }));
      const a = join(cwd, "a.json"), b = join(cwd, "b.json");
      writeFileSync(a, JSON.stringify(before));
      writeFileSync(b, JSON.stringify(after));
      const args = ["compare", "--key", "privateKey", "--before", a, "--after", b];
      await expect(run([...args, "--json"], ctx)).rejects.toThrow(/^data comparison failed: nullRegressions$/);
      expect(out).toEqual([JSON.stringify(compareData(before, after, { key: "privateKey" }))]);
      expect(err).toEqual(["dpek: Distinct affected columns (nullRegressions) = 1. Key/column pairs with a higher null share (nullRegressionPairs) = 2."]);
      const { dir } = makeRepo();
      write(dir, TEAM_FILE, "language: nl\n");
      await expect(run(args, { ...ctx, cwd: dir })).rejects.toThrow(/^datavergelijking mislukt: nullRegressions$/);
      expect(err[1]).toBe("dpek: Verschillende getroffen kolommen (nullRegressions) = 1. Combinaties van sleutel en kolom met een hoger aandeel nulls (nullRegressionPairs) = 2.");
      expect([...out, ...err].join("\n")).not.toContain("private");
      writeFileSync(b, JSON.stringify([after[0], before[1]]));
      await expect(run(args, ctx)).rejects.toThrow(/^data comparison failed: nullRegressions$/);
      expect(err).toHaveLength(2);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("shows only row counts and nonzero metrics in text, including zero-row snapshots, retaining all JSON metrics", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "dpek-data-"));
    const out: string[] = [];
    const ctx = { cwd, out: (s: string) => out.push(s) } as Ctx;
    try {
      const row = { secretField: "private identifier", amount: 10 };
      writeFileSync(join(cwd, "a.json"), JSON.stringify([row]));
      writeFileSync(join(cwd, "b.json"), JSON.stringify([row]));
      const args = ["compare", "--key", "secretField", "--before", "a.json", "--after", "b.json"];
      await run(args, ctx);
      expect(out.pop()).toBe("Data comparison passed (identical)\nbeforeRows: 1\nafterRows: 1");
      await run([...args, "--json"], ctx);
      const full = JSON.parse(out.pop()!);
      expect(full).toEqual({ kind: "data-compare", version: 1, passed: true, failures: [], identical: true, metrics: {
        beforeRows: 1, afterRows: 1, addedColumns: 0, removedColumns: 0, typeChanges: 0,
        incompleteRows: 0, nullKeys: 0, duplicateKeys: 0, addedKeys: 0, removedKeys: 0, changedKeys: 0,
        nullRegressions: 0, nullRegressionPairs: 0, invalidCurrent: 0, closedKeys: 0, invalidIntervals: 0,
        overlappingIntervals: 0, missingVersions: 0, nullStarts: 0, nullWatermarks: 0, watermarkRegressions: 0,
      } });
      writeFileSync(join(cwd, "a.json"), "[]");
      await run(args, ctx);
      expect(out.pop()).toMatch(/^Data comparison passed \(changed\)\nbeforeRows: 0\nafterRows: 1\naddedColumns: 2\naddedKeys: 1$/);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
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
      expect(JSON.parse(out[0])).toMatchObject({ passed: false, metrics: { duplicateKeys: 1, nullRegressions: 0, nullRegressionPairs: 0 } });
      expect(out[0]).not.toMatch(/secretField|private identifier|a\.json/);
      writeFileSync(join(cwd, "b.json"), "private identifier");
      await expect(run(args, ctx)).rejects.toThrow(/^data compare: cannot read JSON input$/);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
