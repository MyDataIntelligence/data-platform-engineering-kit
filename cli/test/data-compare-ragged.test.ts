import { describe, expect, it } from "vitest";
import { compareData } from "../src/lib/dataCompare.js";

describe("data comparison with partly omitted candidate fields", () => {
  const options = { key: "id", current: "active", from: "start", to: "end", watermark: "stamp" };
  const existing = { id: 1, active: true, start: 10, end: null, stamp: 10 };
  const other = { ...existing, id: 2, start: 20, stamp: 20 };

  it.each(["start", "end", "stamp"] as const)("reports a missing %s without dropping checks on the complete rows", (column) => {
    const { [column]: missing, ...incomplete } = other;
    const result = compareData([existing, other], [{ ...existing, end: 9, stamp: 9 }, incomplete], options);
    expect(result).toMatchObject({
      passed: false,
      failures: expect.arrayContaining(["incompleteRows", "invalidIntervals", "watermarkRegressions"]),
      metrics: { incompleteRows: 1, nullStarts: 0, nullWatermarks: 0, invalidIntervals: 1, watermarkRegressions: 1 },
    });
  });

  it("counts omitted names that also exist on Object.prototype as missing keys", () => {
    const result = compareData(
      JSON.parse('[{"constructor":"a","value":1},{"constructor":"b","value":1}]'),
      JSON.parse('[{"constructor":"a","value":1},{"value":1}]'),
      { key: "constructor" },
    );
    expect(result.metrics).toMatchObject({ incompleteRows: 1, nullKeys: 1, addedKeys: 0, removedKeys: 1 });
  });

  it("uses known starts to compare history even when an end is absent", () => {
    const closed = { ...existing, active: false, end: 15 };
    const later = { ...existing, start: 15 };
    const incomplete = { id: 1, active: false, start: 10, stamp: 10 };
    const result = compareData([closed, later], [incomplete, later], options);
    expect(result.failures).toEqual(["incompleteRows"]);
    expect(result.metrics).toMatchObject({ missingVersions: 0, overlappingIntervals: 0 });
    expect(compareData([closed, later], [closed, incomplete, later], options).metrics.duplicateKeys).toBe(1);
  });

  it("keeps an unknown maximum separate from a known lower or null watermark", () => {
    const closed = { ...existing, active: false, end: 15, stamp: 8 };
    const incomplete = { id: 1, active: true, start: 15, end: null };
    const before = [closed, { ...incomplete, stamp: 12 }];
    const result = compareData(before, [closed, incomplete], options);
    expect(result.failures).toEqual(["incompleteRows"]);
    expect(result.metrics).toMatchObject({ watermarkRegressions: 0, nullWatermarks: 0 });
    const explicit = compareData(before, [closed, { ...incomplete, stamp: null }], options);
    expect(explicit.metrics).toMatchObject({ watermarkRegressions: 1, nullWatermarks: 1 });
  });

  it("still rejects incomplete baselines, missing columns and malformed dates", () => {
    const partial = { id: 2, active: true, start: 20, stamp: 20 };
    expect(() => compareData([existing, partial], [existing], options)).toThrow(/inconsistent baseline/);
    expect(() => compareData([existing], [partial], options)).toThrow(/missing required column/);
    expect(() => compareData([existing], [existing, { ...partial, start: "oops" }], options)).toThrow(/temporal|dates/);
  });
});
