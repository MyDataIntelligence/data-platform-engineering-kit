# Faster reviews and pipeline history, with extra checks for test results

Finding failed tests across five earlier builds was the biggest speed gain for equivalent work. Independent reads ran together. A text review also finished sooner because it stopped fetching file excerpts that nobody would see. The JSON review still includes them.

**Read by task.** Start with the row closest to your daily work and compare both runs. These are targeted changes after CLI 1.7.7. The [follow-up on test evidence](../pr-evidence/README.md) shows how two checks can run together while preserving the verification step.

**Fewer requests did not consistently save time.** Status for two repositories dropped two work item reads, but these were already concurrent. Verifying a result can take longer. A new detail comment requires checking the source, looking for a previous post and checking the PR again. On a retry after a confirmed post, the updated command reuses the comment.

## All 24 tasks at 25 ms per simulated request

Each row uses six pairs. Negative percentages mean less time. The columns count all service requests, including writes. Times are rounded after taking the mean. The percentage uses unrounded times.

The time columns and the first percentage use the original run. The last column compares the same versions again in a separate run. A negative percentage means less time. Five of the 24 comparisons changed direction between runs at this delay, including the text status for two repositories. Treat those differences as inconclusive.

<!-- measured CLI comparison -->
| Task | Requests | 1.7.7 | Updated | Change | Change on repeat |
| --- | ---: | ---: | ---: | ---: | ---: |
| Text review without diffs | 6 → 4 | 107.8 ms | 81.1 ms | -24.79% | -24.90% |
| Text review with one diff | 7 → 6 | 132.3 ms | 107.2 ms | -18.94% | -19.95% |
| JSON review without diffs | 6 → 6 | 106.0 ms | 106.8 ms | +0.69% | -1.09% |
| JSON review with one diff | 7 → 7 | 132.3 ms | 133.2 ms | +0.67% | +1.28% |
| Text status for two projects | 6 → 4 | 89.1 ms | 90.1 ms | +1.17% | -10.41% |
| Text status with unreadable PRs † | 6 → 4 | 92.9 ms | 93.6 ms | +0.74% | +0.09% |
| JSON status for two projects | 6 → 6 | 92.1 ms | 93.6 ms | +1.56% | +3.43% |
| JSON status with unreadable PRs † | 6 → 6 | 91.7 ms | 91.0 ms | -0.72% | +5.41% |
| New build after a push | 12 → 12 | 265.3 ms | 264.7 ms | -0.22% | -1.59% |
| Late review after a push † | 22 → 22 | 473.5 ms | 473.4 ms | -0.03% | -1.56% |
| Test suggestions with known iteration | 3 → 3 | 64.7 ms | 63.9 ms | -1.21% | -1.21% |
| Test suggestions with unknown iteration † | 3 → 4 | 62.8 ms | 88.4 ms | +40.80% | +43.84% |
| Failed tests across one earlier build | 6 → 6 | 158.3 ms | 158.3 ms | +0.02% | -0.27% |
| Failed tests across five earlier builds | 14 → 14 | 364.2 ms | 158.5 ms | -56.48% | -56.36% |
| First build matches | 4 → 4 | 79.1 ms | 78.9 ms | -0.23% | -0.37% |
| Seventh build matches | 10 → 5 | 233.6 ms | 104.8 ms | -55.13% | -53.96% |
| Different inputs on a green build | 4 → 5 | 78.5 ms | 105.1 ms | +33.91% | +33.49% |
| Protected value in definition | 2 → 2 | 53.7 ms | 55.0 ms | +2.44% | +0.59% |
| Protected value in build † | 2 → 2 | 53.1 ms | 54.1 ms | +1.97% | +0.51% |
| Record evidence for the tested commit | 4 → 4 | 111.2 ms | 110.8 ms | -0.37% | +1.69% |
| Record a successful build | 5 → 6 | 135.0 ms | 161.5 ms | +19.62% | +19.80% |
| Add a new detail comment | 6 → 9 | 161.4 ms | 240.7 ms | +49.09% | +48.65% |
| Retry after posting a detail comment † | 6 → 7 | 160.2 ms | 187.4 ms | +17.04% | +17.27% |
| Mismatched build returned † | 5 → 2 | 134.1 ms | 56.3 ms | -57.99% | -58.09% |
<!-- end measured CLI comparison -->

† The output or action changed. A mismatched build is rejected before recording a test. Its lower time reflects a stopped operation. After an interruption the original command posted another comment. The updated command links the existing one. An unreadable PR list stays unknown, a late review stays visible and a protected build input stays hidden. When an iteration commit is unavailable, the CLI can compare the current checkout with the source branch while leaving the iteration unknown.

## What was measured?

- The baseline is the CLI source in [v1.7.7](https://github.com/MyDataIntelligence/data-platform-engineering-kit/tree/5ea1a55b3ac2a4eccf9067dbb8057f8827b1aba8/cli/src). The [updated source](https://github.com/MyDataIntelligence/data-platform-engineering-kit/tree/7d577573b899189046de63583ae6ef964ebb1da8/cli/src) combines the changes to PR reads, pipeline history and input protection, and verification of test evidence. The [runner](compare.sh) pins the exact Git tree for `cli/src`. Both use the same release dependencies and test helpers.
- The first run preceded a type declaration change in the CLI cache module. We reproduced the compiler error with Node-only declarations and checked that all three bundled JavaScript files stayed byte-identical after the fix. An attempted repeat failed the check for other running OpenCode processes at the end. Its times are excluded. The complete [repeat](repeat/pairs.csv) used the corrected source and fresh installations. [All 72 repeat summaries](repeat/summary.csv) are available alongside the originals.
- The [432 original pairs](pairs.csv) and the 432 repeat pairs each cover 24 tasks at 0, 25 and 100 ms of added delay per simulated request. Each task at each delay has three pairs with the baseline first and three with the updated version first. Each batch starts with one uncounted warm-up per version. The service cache is disabled. Up to 15 reads can overlap. The [72 summaries](summary.csv) include both orders, peak concurrency and output size. Small timing differences can reflect normal variation.
- The fixtures use local Git and simulated responses. They check expected requests, outputs and side effects. Each pair includes a hash of the content that must match after excluding values that can legitimately differ, such as a discussion number. The fixtures check intended changes separately. Six cases change the displayed result. The detail retry changes what is written even when the displayed text agrees.
- The clock starts inside the CLI process. These times exclude startup, live service latency and model work. There is no overall speed percentage because a developer's mix of tasks can differ from this list. See the [separate comparison with an ordinary agent](../round-16/README.md) for user messages, model tokens and end-to-end times.

## Check the numbers without a model or network

From the repository root with Python 3.10 or later, run the following command. The Linux release check runs the same verification via `npm run bench:reports` in `cli/`. It recalculates both sets of summaries and the table above, checks the file hashes and fails on a discrepancy.

```sh
python3 -IB docs/benchmarks/cli-checks/summary.py --check
```

## Repeat all measurements

Use a full Git checkout on Linux with Bash, Node.js 22, npm, Git, GNU tar and Python 3.10 or later. The runner installs the pinned dependencies for each version, so it needs an npm cache or registry access. No Azure credentials or model account are required. Choose a new directory outside the checkout. The command keeps each version and its result files there.

```sh
run_dir="$(mktemp -d)/cli"
bash docs/benchmarks/cli-checks/compare.sh "$run_dir"
cat "$run_dir/summary.csv"
```

Compare task by task at the same delay. The script runs one complete 432-pair comparison. Use another new directory to repeat it. The release check verifies the stored numbers. Only a new measurement tests speed again.

[Check the numbers without a model or network](#check-the-numbers-without-a-model-or-network) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
