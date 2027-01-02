# DPEK CLI 1.8.2 compared with the previous release

The [CLI 1.8.2 study](matrix.md) found matching results in 126 of 126 pairs of simulated runs. On those pairs, 1.8.2 took 0.9% less time than 1.8.1 on average and finished first in 102. In separate recovery checks, 1.8.2 passed 30/30 story updates, 40/45 PR updates and 154/154 simulated Fabric checks. The average went from 1.128 to 1.118 seconds. These are measurements of installed npm packages in simulated projects. No language model or live service took part.

**What changed in practice?** If you need to record a test and reply to a reviewer, [one CLI call can do both](../cli-pairs/README.md). The [release guide](../../releases/1.8.2.md) shows how to preview the operation. For concurrent PR edits, read the [five lost updates](#how-to-read-the-results) before relying on the local lock.

| Reference | Matched pairs | Earlier (s) | 1.8.2 (s) | Time | Faster pairs | API calls | Git calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.8.1 | 126 | 1.128 | 1.118 | -0.9% | 102/126 | 2187 → 2187 | 2151 → 2151 |
| 1.4.0 | 117 | 0.941 | 0.970 | +3.1% | 19/117 | 1017 → 1071 | 1827 → 2151 |

| Reference | Check | Reference passed | 1.8.2 passed |
| --- | --- | ---: | ---: |
| 1.8.1 | Story updates | 30/30 | 30/30 |
| 1.8.1 | PR updates | 40/45 | 40/45 |
| 1.8.1 | Fabric, 0 ms | 77/77 | 77/77 |
| 1.8.1 | Fabric, 25 ms | 77/77 | 77/77 |
| 1.8.1 | Use test evidence before continuing | 70/70 | 70/70 |
| 1.8.1 | Reply to review comments | 20/20 | 20/20 |
| 1.8.1 | Reuse checked review data | 14/14 | 14/14 |

6 of 22 commands returned 1. The affected groups were `matrix-a`, `fabric-a-0`, `fabric-a-25`, `r181-pr`, `pr`, `templates-original`.

The nine excluded pairs with 1.4.0 are all `pipeline-diagnosis`. Both versions passed the functional checks. The output hashes differed. An isolated replay reproduced the original hashes. The values and lists were the same but four nested objects put `green` and `tests` in the opposite order. We kept the strict failure and excluded all nine pairs from timing.

## Which commands did the tests reach?

The CLI tests recorded a return in 84/84 command groups and 579/579 subcommands. An exception was recorded in 74 groups and 403 subcommands. The [route counts](coverage.csv) include simulated services. Each group includes its subcommands, so adding the two levels would count calls twice. Help and dry runs do not count as returns. A returned result can contain a warning. A thrown exception can be the intended response to invalid input. These counts do not measure every failure mode or confirm live connectivity.

## How to read the results

- The [workflow results](matrix.md) cover 14 tasks. We ran each three times at each of 0, 25 and 75 ms of extra delay per request. The [1.8.1](matrix-1.8.1.csv) and [1.4.0](matrix-1.4.0.csv) files retain all 126 pairs per reference, including failed comparisons.
- Both recent versions passed the story checks. In five of 45 PR trials another writer changed the description after the last read and before the update. That edit was lost. The local lock coordinates writers that share the same local configuration. The [PR and story study](../cli-pairs/README.md) measures the specific changes to those workflows separately.
- The [scenario scores](scenarios.md) include all failures. Both recent versions passed 154 of 154 simulated Fabric checks. Version 1.4.0 passed 140. Two comparisons flagged the older failures after a lost response. Template tests retain both the original expectations and the structured checks for warnings, source and recovery. The [cost table](costs.md) includes only jointly successful attempts, with distinct denominators for each task.
- The [startup comparison with 1.4.0](scenarios.md#startup-compared-with-140) covers six short commands. The reported mean includes all 48 checked pairs per cache state. In 24 pairs the checked output matched across releases. Version and help responses can differ across releases.
- Read [startup by cache state](../cli-startup/README.md) for the separate experiment with three build options. The [agent comparison](../round-16/README.md) concerns 1.7.7. Neither set of percentages can be added to the figures above.

## Check the published numbers

From the repository root run `python3 -IB docs/benchmarks/1.8.2/verify.py --check-project`. This checks [eight input files](SHA256SUMS), including the [original exit status of every group](status.tsv), the task scores, the published tables, this overview and the summary in the project README. It is also part of `npm run bench:reports` in `cli/` and the Linux release checks. It does not impose a speed requirement on the CI runner.

### Take new measurements

Use Linux with Node.js 22, Python 3.10 or later, Git, GNU tar, sha256sum and Bubblewrap with user namespaces. Start from the root of a clone with the [1.8.2 source](https://github.com/MyDataIntelligence/data-platform-engineering-kit/tree/ea13ac30d2e60622c9b36fc5a1df218d8fb4ed1f) available. Package setup uses npm. The measurements use temporary repositories, local fixtures and the same locked development dependencies for each version.

```sh
set -eu
guide="$PWD/docs/benchmarks/1.8.2"
work=$(mktemp -d)
mkdir "$work/combined"
git archive ea13ac30d2e60622c9b36fc5a1df218d8fb4ed1f > "$work/source.tar"
tar -xf "$work/source.tar" -C "$work/combined"
cd "$work"
git -C combined init -q -b main
git -C combined add -f -- cli/src
for v in 1.4.0 1.8.1 1.8.2
do
  npm pack --ignore-scripts "data-platform-engineering-kit@$v"
done
sha256sum -c - <<'SUMS'
e2e971a9375ec5658cf1b3c14cbd309b51ce425eb3d0bd7fc9f570255e14bc96  data-platform-engineering-kit-1.4.0.tgz
32e6b4d136061d00edc572522b5aa8c83670960ab8948e5cba98881cb8d5b803  data-platform-engineering-kit-1.8.1.tgz
3a8071fb18302bcaa04df388da51e0270b8545236c2290a58666d433a774f60c  data-platform-engineering-kit-1.8.2.tgz
SUMS
mkdir a r181
tar -xzf data-platform-engineering-kit-1.4.0.tgz --strip-components=1 -C a
tar -xzf data-platform-engineering-kit-1.8.1.tgz --strip-components=1 -C r181
tar -xzf data-platform-engineering-kit-1.8.2.tgz --strip-components=1 -C combined/cli
cd combined/cli
npm ci --ignore-scripts --no-audit --no-fund
ln -s "$PWD/node_modules" "$work/a/node_modules"
ln -s "$PWD/node_modules" "$work/r181/node_modules"
python3 -IB "$guide/repeat.py" "$work/r181" "$work/a" "$work/results"
```

The last command prints the three versions, bundle checksums and all 22 commands. Run the next block in the same shell to execute them. The destination must be new. Preserve its contents even if a comparison fails.

```sh
status=0
python3 -IB "$guide/repeat.py" "$work/r181" "$work/a" "$work/results" --run || status=$?
cat "$work/results/status.tsv"
python3 -IB "$guide/verify.py" --results "$work/results"
exit "$status"
```

A completed command can return 1 if a criterion fails. Keep those results and check the JSON and errors for each group. The runner stops if a result is missing, a version differs or the package changes. The [offline guide](../../../cli/scripts/bench-offline/README.md) explains the individual commands.

[Check the published numbers](#check-the-published-numbers) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
