# Data compare: two exports of the same table

## When
A criterion about data: no rows lost, no duplicate keys, no new nulls, history kept, the same result on a rerun. Runs on
this PC on two JSON files; no database connection. It prints counts and fixed check names only, never a row, a column
name or a key.

## Steps
1. Export the same rows before and after the change as a JSON array of flat objects (at most 10 MiB and 100,000 rows; the
   same columns on every row, nulls written out). Cleaned of personal data, outside the repository.
2. Compare with the real key (row counts and nonzero metrics shown; use `--json` for all metrics):

```sh
dpek data compare --before baseline.json --after candidate.json --key customer_id
dpek data compare --before first.json --after replay.json --key tenant,id --ignore load_id,loaded_at --idempotent
dpek data compare --before history.json --after result.json --key id --current active --from start --to end --watermark stamp
```

3. Exit 0: record the result (`dpek criteria record ... --evidence "<run, counts>"`, after the commit). On failure the
   CLI names the failed checks (JSON: `failures`); fix the cause, export and compare again.

## The checks
- Always: removed keys, null or blank keys, duplicate keys, removed columns, a new type in a column, a key that had a value
  and now has a higher null share (`nullRegressions` counts distinct columns; `nullRegressionPairs` counts affected
  key/column pairs). Growth with the same null share passes.
- `--idempotent`: the same rows on a rerun; `--ignore` leaves out columns that differ per load.
- `--current`: one current row per key at most; none is a closed key (`closedKeys`, a soft delete), allowed unless a
  version is still open-ended. Fewer versions than before: `missingVersions`.
- `--from` and `--to`: no overlap, a start before its end, earlier versions still there; a null start is counted
  (`nullStarts`) and fails.
- `--watermark`: the highest value per key never goes back; nulls are counted (`nullWatermarks`).
- Dates and times: numbers or ISO, with or without a time zone ("2026-01-01 10:00:00" is read as UTC).

## If it fails
`baseline contains duplicate keys`: the baseline proves nothing for that key; name the whole key, or pass `--current`
or `--from`/`--to` for a table with history. `missing required column`: the export lacks a named column. The report says
what the two files hold, not which run made them: name the run and the commit in the evidence.
