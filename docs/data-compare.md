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

Each file is a JSON array of flat objects, up to 10 MiB and 100,000 rows. Export the same columns on every row, using explicit nulls. Use strings for large integer identifiers and exact decimal payloads. Use numeric values or ISO dates and timestamps with explicit timezone and at most millisecond precision for time comparisons. Keep a consistent format per time scale. Two empty arrays cannot establish coverage.

## How to interpret a result

- A nonzero exit indicates failed checks or invalid input. A completed comparison emits a version 1 `data-compare` report even when checks fail. Only accept exit zero and `passed: true`. Treat a missing report as unverified.
- Standard checks fail for lost keys, blank or null keys, duplicate business keys, missing fields, removed columns, newly observed non-null types in previously typed columns, or an increased absolute count of nulls in an existing column (excluding the interval end). Growth alone can raise null counts. Compare like-for-like snapshots. Observed JSON types cannot establish a database schema.
- New keys, additional columns and updated payloads count as changes. For a replay of the same input, add `--idempotent` to require identical row multisets. Ordering is immaterial. Ignored fields are excluded from schema and value comparisons and cannot be keys or temporal controls.
- `--current` permits historical rows and requires exactly one current row per key. Flags are booleans or 0/1. With `--from` and `--to`, each start must be unique within its key, previous version starts must remain, intervals must be positive and cannot overlap. Null ends are open. A flagged current row must be the latest. Gaps are permitted. Without interval columns, only the flag count is validated for history.
- `--watermark` rejects a decrease in the maximum per retained key. It cannot detect records absent from both snapshots.

These checks evaluate the supplied snapshots. They cannot establish which deployment produced them or whether intended business transformations were correct. Record the producing run and revision alongside the report.
