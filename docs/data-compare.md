# Compare two local data snapshots

Use sanitized exports of the same population, or two fixture outputs. Keep the files out of source control. The comparison runs locally without a database connection. It prints counts and fixed check names, never row samples, column names, or keys.

```sh
dpek data compare --before baseline.json --after candidate.json --key customer_id --json
dpek data compare --before first.json --after replay.json --key tenant,id --ignore load_id,loaded_at --idempotent --json
dpek data compare --before history.json --after result.json --key id --current active --from start --to end --watermark stamp --json
```

For the history example, use the following baseline.

```json
[{"id":1,"active":true,"start":1,"end":null,"stamp":10}]
```

This candidate closes the old version and adds one. Adjacent half-open intervals are valid.

```json
[
  {"id":1,"active":false,"start":1,"end":2,"stamp":10},
  {"id":1,"active":true,"start":2,"end":null,"stamp":20}
]
```

## Input contract

Each file is a JSON array of flat objects, up to 10 MiB and 100,000 rows. Export the same columns on every row, using explicit nulls. Use strings for large integer identifiers and exact decimal payloads. Use numeric values or ISO dates and timestamps for time comparisons, up to microsecond precision. A timestamp without a time zone (`2026-01-01 10:00:00`, as Fabric and SQL exports write it) is read as UTC; export both snapshots the same way. Do not mix numbers and text on one time scale. Two empty arrays cannot establish coverage.

## How to interpret a result

- A nonzero exit indicates failed checks or invalid input. A completed comparison emits a version 1 `data-compare` report even when checks fail. Only accept exit zero and `passed: true`. Treat a missing report as unverified.
- Standard checks fail for lost keys, blank or null keys, duplicate business keys, missing fields, removed columns, newly observed non-null types in previously typed columns, or a key whose share of nulls in an existing column went up (`nullRegressions` counts the columns; the interval end is excluded). New rows with nulls are growth, not a regression. Observed JSON types cannot establish a database schema.
- If only some candidate rows omit a field, `incompleteRows` fails and the report retains the checks that can still run. An omitted end leaves the start available for history checks. An omitted watermark makes the maximum for that key unknown. A missing required column across the whole file or an inconsistent baseline stops the comparison.
- A baseline that repeats a key is refused (`baseline contains duplicate keys`): a candidate that lost one of those rows would pass. For a table with history pass `--current` or `--from` and `--to`.
- New keys, additional columns and updated payloads count as changes. For a replay of the same input, add `--idempotent` to require identical row multisets. Ordering is immaterial. Ignored fields are excluded from schema and value comparisons and cannot be keys or temporal controls.
- `--current` permits historical rows and at most one current row per key. A key without a current row is a closed key (a soft delete): it is counted in `closedKeys` and allowed, unless one of its versions still has an open end. Flags are booleans or 0/1. With `--from` and `--to`, each start must be unique within its key, previous version starts must remain, intervals must be positive and cannot overlap. Null ends are open. A null start is counted in `nullStarts` and fails; the other rows are still checked. A flagged current row must be the latest. Gaps are permitted. Without interval columns, the flag count is validated and a key with fewer rows than before counts in `missingVersions`.
- `--watermark` rejects a decrease in the maximum per retained key. Null watermarks in the candidate are counted in `nullWatermarks` and left out of the maximum. It cannot detect records absent from both snapshots.

These checks evaluate the supplied snapshots. They cannot establish which deployment produced them or whether intended business transformations were correct. Record the producing run and revision alongside the report.
