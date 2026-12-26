import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { DpekError } from "./errors.js";

export interface DataOptions {
  key: string;
  current?: string;
  from?: string;
  to?: string;
  watermark?: string;
  ignore?: string;
  idempotent?: boolean;
}

export interface DataReport {
  kind: "data-compare";
  version: 1;
  passed: boolean;
  failures: string[];
  identical: boolean;
  metrics: Record<string, number>;
}

type Scalar = string | number | boolean | null;
type Row = Record<string, Scalar>;
const invalid = (reason: string): never => { throw new DpekError("data compare: " + reason); };

function rows(input: unknown): Row[] {
  if (!Array.isArray(input) || input.length > 100_000) invalid("expected an array of at most 100000 rows");
  for (const row of input as unknown[]) {
    if (!row || typeof row !== "object" || Array.isArray(row)) invalid("each row must be an object");
    for (const value of Object.values(row as Row)) {
      if (value === null || typeof value === "string" || typeof value === "boolean") continue;
      if (typeof value !== "number" || !Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
        invalid("use flat scalar fields and encode large integer identifiers as strings");
    }
  }
  return input as Row[];
}

function read(cwd: string, file: string): unknown {
  try {
    const path = resolve(cwd, file);
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > 10 * 1024 * 1024) invalid("expected a regular file up to 10 MiB");
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    if (e instanceof DpekError) throw e;
    // JSON parser and filesystem messages may contain sample values or private paths.
    return invalid("cannot read JSON input");
  }
}

export function compareFiles(cwd: string, before: string, after: string, options: DataOptions): DataReport {
  return compareData(read(cwd, before), read(cwd, after), options);
}

function columns(s: string): string[] {
  const values = s.split(",").map((x) => x.trim());
  if (values.some((x) => !x) || new Set(values).size !== values.length) invalid("expected distinct, non-empty column names");
  return values;
}

/**
 * Require a consistent numeric or ISO date/time scale. A timestamp without a zone ("2026-01-01 10:00:00", as Fabric and
 * SQL exports write it) is read as UTC: both snapshots are read the same way, so the order of the values is what counts.
 */
function clock() {
  let scale: string | undefined;
  return (value: Scalar): number => {
    if (scale && scale !== typeof value) invalid("mixed temporal formats");
    scale = typeof value;
    if (typeof value === "number") return value;
    const m = typeof value === "string" ? /^(\d{4}-\d\d-\d\d)(?:[T ](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)?)?$/.exec(value) : null;
    if (!m) return invalid("expected numeric or ISO dates/timestamps");
    const [, date, time, fraction = "", zone = "Z"] = m;
    const day = Date.parse(date);
    const whole = time ? Date.parse(`${date}T${time}${zone}`) : day;
    if (!Number.isFinite(whole) || !Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) invalid("invalid date or time");
    // microseconds stay apart: two versions within one millisecond are still two starts
    return whole + Number("0." + (fraction || "0")) * 1000;
  };
}

function schema(input: Row[], ignored: Set<string>) {
  const types = new Map<string, Set<string>>();
  for (const row of input) {
    for (const [name, value] of Object.entries(row)) {
      if (ignored.has(name)) continue;
      if (!types.has(name)) types.set(name, new Set());
      if (value !== null) types.get(name)!.add(typeof value);
    }
  }
  return { types };
}

export function compareData(before: unknown, after: unknown, o: DataOptions): DataReport {
  const a = rows(before), b = rows(after);
  if (!a.length && !b.length) invalid("both snapshots are empty, no evidence to compare");
  const keys = columns(o.key);
  const ignored = new Set(o.ignore === undefined ? [] : columns(o.ignore));
  if ((o.from === undefined) !== (o.to === undefined)) invalid("pass --from and --to together");
  const required = [...keys, ...[o.from, o.to, o.current, o.watermark].filter((x): x is string => x !== undefined)];
  if (required.some((x) => !x.trim() || ignored.has(x))) invalid("required columns must be named and cannot be ignored");
  if (o.from && o.from === o.to) invalid("use distinct interval columns");
  const left = schema(a, ignored), right = schema(b, ignored);
  for (const col of required) {
    if ((a.length && !left.types.has(col)) || (b.length && !right.types.has(col))) invalid("missing required column");
  }
  const metrics = {
    beforeRows: a.length, afterRows: b.length, addedColumns: 0, removedColumns: 0, typeChanges: 0,
    incompleteRows: 0, nullKeys: 0, duplicateKeys: 0, addedKeys: 0, removedKeys: 0, changedKeys: 0,
    nullRegressions: 0, nullRegressionPairs: 0, invalidCurrent: 0, closedKeys: 0, invalidIntervals: 0, overlappingIntervals: 0,
    missingVersions: 0, nullStarts: 0, nullWatermarks: 0, watermarkRegressions: 0,
  };
  for (const [col, types] of left.types) {
    const next = right.types.get(col);
    if (!next) metrics.removedColumns++;
    else if (types.size && [...next].some((t) => !types.has(t))) metrics.typeChanges++;
  }
  for (const col of right.types.keys()) if (!left.types.has(col)) metrics.addedColumns++;
  const versionTime = clock(), watermarkTime = clock();
  const group = (input: Row[], names: Map<string, Set<string>>, candidate: boolean) => {
    const groups = new Map<string, Row[]>();
    for (const row of input) {
      if (Object.keys(row).filter((k) => !ignored.has(k)).length !== names.size) {
        if (!candidate) invalid("inconsistent baseline columns");
        metrics.incompleteRows++;
      }
      if (keys.some((k) => !Object.hasOwn(row, k) || row[k] == null || (typeof row[k] === "string" && !row[k].trim()))) {
        if (!candidate) invalid("baseline contains missing keys");
        metrics.nullKeys++;
        continue;
      }
      const key = JSON.stringify(keys.map((k) => row[k]));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    }
    return groups;
  };
  const old = group(a, left.types, false), next = group(b, right.types, true);
  const history = !!(o.from || o.current);
  // a baseline that already repeats a key proves nothing: a candidate that lost one of the two rows would pass
  for (const rs of old.values()) {
    const starts = o.from ? rs.filter((r) => r[o.from!] !== null).map((r) => versionTime(r[o.from!])) : [];
    if (history ? new Set(starts).size !== starts.length : rs.length > 1) invalid("baseline contains duplicate keys");
  }
  const signature = (rs: Row[]) => JSON.stringify(rs.map((r) =>
    JSON.stringify(Object.keys(r).filter((k) => !ignored.has(k)).sort().map((k) => [k, r[k]]))).sort());
  // A null watermark has no place on the scale. An omitted watermark makes the candidate maximum unknown.
  const maxWatermark = (rs: Row[], col: string) => {
    let max = -Infinity;
    let missing = false;
    for (const row of rs) {
      if (!Object.hasOwn(row, col)) missing = true;
      else if (row[col] !== null) max = Math.max(max, watermarkTime(row[col]));
    }
    return missing ? undefined : max;
  };
  const nullShare = (rs: Row[], col: string) => rs.filter((r) => r[col] === null).length / rs.length;
  // per key, not per snapshot: more rows with the same share of nulls is growth, a key that lost its value is a regression
  const regressed = new Set<string>();
  for (const [key, versions] of next) {
    const prev = old.get(key);
    if (!prev) metrics.addedKeys++;
    else if (signature(prev) !== signature(versions)) metrics.changedKeys++;
    if (prev) {
      for (const col of left.types.keys()) {
        if (col !== o.to && right.types.has(col) && nullShare(versions, col) > nullShare(prev, col)) {
          regressed.add(col);
          metrics.nullRegressionPairs++;
        }
      }
    }
    if (o.watermark) {
      metrics.nullWatermarks += versions.filter((r) => r[o.watermark!] === null).length;
      if (prev) {
        const after = maxWatermark(versions, o.watermark);
        const before = maxWatermark(prev, o.watermark);
        if (after !== undefined && before !== undefined && after < before) metrics.watermarkRegressions++;
      }
    }
    if (!history && versions.length > 1) metrics.duplicateKeys++;
    if (o.current) {
      const flags = versions.map((r) => r[o.current!]);
      const current = flags.filter(Boolean).length;
      // no current row at all is a closed key (a soft delete), unless a version is still open-ended
      const open = !!o.to && versions.some((r) => r[o.to!] === null);
      if (flags.some((f) => ![true, false, 1, 0].includes(f as boolean | number)) || current > 1 || (current === 0 && open)) metrics.invalidCurrent++;
      else if (current === 0) metrics.closedKeys++;
      // without interval columns the number of versions is all there is to see that history was lost
      if (!o.from && prev && versions.length < prev.length) metrics.missingVersions += prev.length - versions.length;
    }
    if (o.from && o.to) {
      metrics.nullStarts += versions.filter((r) => r[o.from!] === null).length;
      const dated = versions.filter((r) => Object.hasOwn(r, o.from!) && r[o.from!] !== null)
        .map((row) => ({ row, start: versionTime(row[o.from!]) })).sort((x, y) => x.start - y.start);
      const starts = new Set(dated.map((p) => p.start));
      if (starts.size !== dated.length) metrics.duplicateKeys++;
      let end = -Infinity;
      for (const period of dated) {
        const { row, start } = period;
        // An omitted end already fails incompleteRows. Its known start still counts for history.
        if (!Object.hasOwn(row, o.to)) continue;
        const until = row[o.to] === null ? Infinity : versionTime(row[o.to]);
        if (until <= start || (o.current && row[o.current] && period !== dated.at(-1))) metrics.invalidIntervals++;
        if (start < end) metrics.overlappingIntervals++;
        end = Math.max(end, until);
      }
      for (const r of prev ?? []) if (r[o.from] !== null && !starts.has(versionTime(r[o.from]))) metrics.missingVersions++;
    }
  }
  // Preserve the distinct-column count for existing JSON clients, alongside the number of affected key/column pairs.
  metrics.nullRegressions = regressed.size;
  for (const key of old.keys()) if (!next.has(key)) metrics.removedKeys++;
  const identical = !metrics.nullKeys && !metrics.addedKeys && !metrics.removedKeys && !metrics.changedKeys;
  const failures = (["removedColumns", "typeChanges", "incompleteRows", "nullKeys", "duplicateKeys", "removedKeys",
    "nullRegressions", "invalidCurrent", "invalidIntervals", "overlappingIntervals", "missingVersions", "nullStarts", "watermarkRegressions"] as const)
    .filter((name) => metrics[name] > 0) as string[];
  if (o.idempotent && !identical) failures.push("idempotency");
  return { kind: "data-compare", version: 1, passed: failures.length === 0, failures, metrics, identical };
}
