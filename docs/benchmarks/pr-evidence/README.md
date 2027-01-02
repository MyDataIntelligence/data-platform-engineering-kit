# How much time can two independent reads save?

When you record a test from a build and specify the pull request, the CLI can read the PR and build at the same time. It checks the answers before writing. Across three completed tasks this saved about **26 ms per command** with 25 ms added per simulated request. At 100 ms it saved **99 ms**. With no added delay the parallel version took **2.6 ms longer** on average. These times concern individual commands inside the CLI process.

**Read the comparison in two steps.** The [first study](../cli-checks/README.md) measured the cost of extra verification against CLI 1.7.7. Here, compare B and C to see how much time overlapping the independent reads recovers. For recording evidence while replying, see the [combined review action](../cli-pairs/README.md).

**What happens on failure?** A different build number stops the operation. It appears separately in the table. If the service refuses the PR, a build read can already be in progress. That costs one additional read in the parallel path. No dependent action should follow. Set `DPEK_PARALLEL=1` to read sequentially. A completed command used the same number of requests in all three versions.

## Three versions of the same four tasks

| Version | What it does |
| --- | --- |
| A · Before | [Checks the tested revision and looks for earlier details](https://github.com/MyDataIntelligence/data-platform-engineering-kit/tree/7d577573b899189046de63583ae6ef964ebb1da8/cli/src) |
| B · Serial checks | Also rejects ambiguous input, reads fresh build and test results, keeps the detail link and points to the original PR during recovery |
| C · Parallel checks | Adds overlap between the first two independent reads when the command supplies an explicit PR and a valid build number |

The earlier [24-task comparison](../cli-checks/README.md) measured version A against 1.7.7. The percentages below compare C with B within the new experiment. Use the rows for the same delay when comparing milliseconds. Negative numbers indicate a shorter wait.

<!-- measured PR evidence -->
| Added delay | Task | Before | Serial checks | Parallel checks | Parallel vs serial |
| ---: | --- | ---: | ---: | ---: | ---: |
| 0 ms | Record a build | 27.5 ms | 27.7 ms | 27.7 ms | -0.1% |
| 0 ms | Post details | 24.7 ms | 21.5 ms | 27.6 ms | +28.6% |
| 0 ms | Resume after posting | 13.8 ms | 12.5 ms | 14.2 ms | +13.5% |
| 0 ms | **Three completed tasks** | 22.0 ms | 20.6 ms | 23.2 ms | +12.6% |
| 0 ms | Reject a different build | 10.9 ms | 10.6 ms | 10.5 ms | -0.8% |
| 25 ms | Record a build | 165.8 ms | 166.6 ms | 141.4 ms | -15.2% |
| 25 ms | Post details | 249.7 ms | 244.7 ms | 219.2 ms | -10.4% |
| 25 ms | Resume after posting | 192.4 ms | 192.3 ms | 166.1 ms | -13.6% |
| 25 ms | **Three completed tasks** | 202.6 ms | 201.2 ms | 175.5 ms | -12.8% |
| 25 ms | Reject a different build | 58.6 ms | 59.9 ms | 33.5 ms | -44.0% |
| 100 ms | Record a build | 612.5 ms | 613.1 ms | 514.0 ms | -16.2% |
| 100 ms | Post details | 919.3 ms | 917.9 ms | 818.9 ms | -10.8% |
| 100 ms | Resume after posting | 713.2 ms | 714.0 ms | 613.9 ms | -14.0% |
| 100 ms | **Three completed tasks** | 748.3 ms | 748.3 ms | 648.9 ms | -13.3% |
| 100 ms | Reject a different build | 206.9 ms | 206.5 ms | 106.2 ms | -48.6% |
<!-- end measured PR evidence -->

## How the test works

- Each task ran in all six orders of A, B and C, at three delays. One warm-up preceded each counted observation. This gives [72 matched groups](triples.csv) and 216 timed commands. The [summary](summary.csv) compares A to B, A to C and B to C and reports results when B or C ran first.
- Each completed task gets the same weight. The checks include the returned evidence, the source commit, the posted comment or its reuse, the exact request contents and the final PR update. Only the arrival order of the first two reads may vary. A completed build uses six requests, a new detail uses nine, a retry uses seven and a mismatched build stops after two.
- The decision rule required at least an 8% reduction across the three completed tasks, with all three individually faster, at both 25 and 100 ms. The reductions were 12.8% and 13.3%. Without added delay the direction depended on the order. The parallel version was 48.5% slower when B ran first and 15.2% faster when C ran first.
- Each run uses local Git with simulated service responses and the request cache disabled. Timings exclude startup, model work and live service latency. Separate CLI tests check stale cached success, explicit consent for detail comments, and a branch switch after a partial update. A previous PR approval cannot be inferred from a failed command.

## Recalculate or repeat

From a full Git checkout with Python 3.10 or later, verify the stored measurements offline. This is the same check as the Linux release job.

```sh
python3 -IB docs/benchmarks/pr-evidence/results.py --check
```

For new timings use Linux, Bash, Node.js 22, npm, Git, GNU tar and Python. The [runner](compare.sh) reconstructs the three CLI source trees using two small patches and checks each Git tree ID before installing from the same package lock. The installs need registry access or a populated npm cache. No model or Azure account is needed. The output folder retains all observations and installations.

```sh
run_dir="$(mktemp -d)/evidence"
bash docs/benchmarks/pr-evidence/compare.sh "$run_dir"
cat "$run_dir/summary.csv"
```

[Recalculate or repeat](#recalculate-or-repeat) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
