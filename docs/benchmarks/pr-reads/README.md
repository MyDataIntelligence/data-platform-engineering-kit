# How long do comments and reviews take to load?

When a user gives a PR number or URL, the CLI can read the PR details and the first page of its threads at the same time. It checks the address first. If the command has to discover the PR, that lookup still comes first. `DPEK_PARALLEL=1` keeps the reads sequential.

**Have a PR number?** Use `dpek comments get --pr 42` to load open discussions. This [CLI 1.7.7 change](../1.7.7/README.md) overlaps the first lookups. The [1.7.6 comparison](../1.7.6/README.md) measures a different step, loading the files mentioned in the comments.

These timings cover the handler in a running Node.js process. Each example uses one or six files and an additional comment on the first file. Each pair returned the same JSON and made the same GET requests in the simulated service. The faster path can still issue one extra read if the PR lookup itself fails. It never uses the second response to hide a failed lookup.

**With 25 ms per request**, loading comments took 78 → 52 ms on one file and 129 → 104 ms on six. A review without a diff took 129 → 104 ms on one file and 181 → 156 ms on six. With no artificial delay, the average for one of the four cases was 0.03 ms slower. All 48 pairs with a delay finished sooner.

## Mean time for each command

The delay is added to each simulated response. Negative changes mean less time. The last column counts individual pairs where the update was faster. Differences at zero delay can reflect local timing noise.

| Action | Files | Delay | Reads | Earlier | Updated | Change | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| comments get | 1 | 0 ms | 3 | 2.13 ms | 2.11 ms | -0.8% | 3/6 |
| comments get | 1 | 25 ms | 3 | 78.03 ms | 52.42 ms | -32.8% | 6/6 |
| comments get | 1 | 100 ms | 3 | 303.27 ms | 202.42 ms | -33.3% | 6/6 |
| comments get | 6 | 0 ms | 8 | 1.26 ms | 1.23 ms | -2.3% | 4/6 |
| comments get | 6 | 25 ms | 8 | 129.48 ms | 103.93 ms | -19.7% | 6/6 |
| comments get | 6 | 100 ms | 8 | 504.62 ms | 403.77 ms | -20.0% | 6/6 |
| review show --no-diff | 1 | 0 ms | 5 | 1.64 ms | 1.55 ms | -5.7% | 3/6 |
| review show --no-diff | 1 | 25 ms | 5 | 129.44 ms | 104.19 ms | -19.5% | 6/6 |
| review show --no-diff | 1 | 100 ms | 5 | 504.40 ms | 403.94 ms | -19.9% | 6/6 |
| review show --no-diff | 6 | 0 ms | 10 | 1.95 ms | 1.98 ms | +1.4% | 3/6 |
| review show --no-diff | 6 | 25 ms | 10 | 180.60 ms | 155.92 ms | -13.7% | 6/6 |
| review show --no-diff | 6 | 100 ms | 10 | 706.20 ms | 605.47 ms | -14.3% | 6/6 |

[All 72 measurements](pairs.csv) include response sizes and peak simultaneous requests. Each group has two batches of three paired readings after one warm-up, with the version order reversed in the second batch. The CLI's Azure DevOps cache was disabled. The comparison isolates this change on top of the earlier [parallel reads of source files](../1.7.6/README.md). It excludes CLI startup and measures neither live network latency nor agent tokens.

## Repeat the comparison

Use a full Git checkout with Bash, Node.js 22, npm, Git, tar and Python 3.10 or later. Run the first command to check the stored data and print the table. The second runs the [local fixture](read.fixture.ts) in a new directory. It installs the pinned build dependencies there and compares the output and sorted request addresses of both versions.

```sh
python3 -IB docs/benchmarks/pr-reads/summary.py
bash docs/benchmarks/pr-reads/compare.sh ../dpek-read-pairs
```

The [script](compare.sh) checks out the common baseline in separate temporary copies. It takes the four changed source files from the exact Git tree measured here. No PR is created or modified.

[Repeat the comparison](#repeat-the-comparison) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
