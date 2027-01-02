# DPEK CLI 1.8.1 compared with the previous release

**The patch improved failure handling.** The 14 regular workflows averaged 1.132 seconds, up from 1.126 seconds in 1.8.0. That is a 0.5% increase. Both versions made 2,187 requests. Version 1.8.1 finished first in 58 of 126 pairs. Use the [release examples](../../releases/1.8.1.md) to see how it handles previews, repeated PR evidence and overlapping local edits.

**Before sharing a PR edit**, check whether both commands use the same local configuration. Only then can they share a lock. See the [failure cases](#what-happens-when-something-goes-wrong) for concurrent edits and the [1.8.2 comparison](../1.8.2/README.md) for the next release.

These measurements use the released npm archives for 1.8.1, 1.8.0 and 1.4.0. The [older 1.8.0 agent candidate](../1.8.0/README.md) was a separate, interrupted experiment. No language model or live workspace was involved here. The [full agent comparison](../round-16/README.md) covers 1.7.7.

## What took more time?

The table uses matched outcomes only. Each workflow ran three times at each simulated service delay of 0, 25 and 75 ms. Times are averages per workflow. API and Git calls are totals. The sets differ between rows, so compare versions within one row.

| Reference | Pairs | Earlier (s) | 1.8.1 (s) | Time | Faster pairs | API calls | Git calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.8.0 | 126 | 1.126 | 1.132 | +0.5% | 58/126 | 2187 → 2187 | 2151 → 2151 |
| 1.4.0 | 117 | 0.938 | 0.988 | +5.4% | 1/117 | 1017 → 1071 | 1827 → 2151 |

| Reference | Check | Reference passed | 1.8.1 passed |
| --- | --- | ---: | ---: |
| 1.8.0 | Story updates | 30/30 | 30/30 |
| 1.8.0 | PR updates | 40/45 | 40/45 |
| 1.8.0 | Fabric, 0 ms | 77/77 | 77/77 |
| 1.8.0 | Fabric, 25 ms | 77/77 | 77/77 |
| 1.8.0 | Use test evidence before continuing | 70/70 | 70/70 |
| 1.8.0 | Reply to review comments | 20/20 | 20/20 |
| 1.8.0 | Reuse checked review data | 14/14 | 14/14 |

**Six of the 22 commands returned exit code 1.** The comparison with 1.4.0 failed the strict output check. The two Fabric comparisons against 1.4.0, both PR recovery groups and the original template checks also missed at least one criterion. All 22 commands produced complete measurements.

The first mismatch was in the comparison with 1.4.0. The versions passed their individual checks, but all nine comparisons for `pipeline-diagnosis` returned different result digests. The 117 pairs for the other 13 workflows took 5.4% longer on 1.8.1. Only one was faster. See the [breakdown per workflow](matrix.md). A small timing difference can reflect machine load.

**Why the nine checks failed.** In an isolated replay, the three released packages produced the same field names, values and list order. In four parts of each diagnosis, 1.4.0 put `green` before `tests`. Both later versions put `tests` first. The comparison hashes the serialized JSON, so the order changes its digest. The replay matched the original digests in all nine pairs. We retained the original failure and excluded all nine pairs from timing.

## What happens when something goes wrong?

- **Story and PR updates.** The story tests include a concurrent edit and a lost response. In five of 45 PR trials another writer edited the description between the final read and the write. The later write overwrote that edit. The local lock coordinates commands using the same DPEK configuration. It cannot cover another machine or a browser. The older 1.4.0 has just 25 applicable PR cases.
- **Fabric.** Both recent versions passed 154 of 154 checks on simulated services. Version 1.4.0 passed 140. All its misses followed a lost response after a job start. At 25 ms per request the 77 matched attempts averaged 461.1 ms on 1.8.0 and 462.2 ms on 1.8.1.
- **Templates.** Version 1.8.1 passed 30 of 50 original checks and 50 of 50 structured checks. The first requires specific diagnostic text and fallback behaviour after temporary denial. The second checks structured warnings, template origin and recovery when the remote template becomes available. Both scores are retained.
- **Local tasks and help.** Version 1.8.1 passed 45 of 45 local tasks. We tested 999 help responses per version against 1.4.0, five for each of 84 main commands and one for each of 579 subcommands. The separate root request is outside that count. With a warm Node compile cache, six commands averaged 156.0 ms on 1.4.0 and 163.9 ms on 1.8.1.

The [scores, startup and help](scenarios.md) include unsuccessful scenarios. The [costs by scenario](costs.md) count only successful pairs with the same case and repetition. Each version was tested separately against 1.4.0 for story and PR recovery. The table compares pass counts between the recent releases, without pairing their timings. Requests and writes refer to the fixtures and can include a rejected operation.

### Inspect the data

Both [1.8.0](matrix-1.8.0.csv) and [1.4.0](matrix-1.4.0.csv) have 126 measured pairs. The final two fields retain the original result digests for every pair, including the nine excluded from timing. The [scenario scores](scenarios.csv), [costs](costs.csv), [startup](startup.csv) and [help counts](help.csv) cover the other checks. These are CLI measurements. They cannot establish token or subscription savings.

## Reproduce the comparison

### Check the published numbers

From the repository root, run the following commands with Python 3.10 or later. These steps read local files. They use no network, credentials, model quota or installed CLI.

```sh
python3 -IB docs/benchmarks/1.8.1/verify.py --check-project
python3 -IB docs/benchmarks/1.8.1/tables.py
```

The first command checks the six CSV files against [the manifest](SHA256SUMS), validates every workflow key and both result digests, and recomputes the tables, this overview and the sentence in the project README. It also checks that the scenario scores agree with the individual cost records. The second prints the tables. The calculation uses the [same matrix, scenario and cost checks](../1.7.7/README.md#check-the-published-numbers) as 1.7.7. Both historical reports can be checked together with `npm run bench:reports` in `cli/`. The Linux release job runs this calculation and fails on a discrepancy. It does not measure new timings or turn the nine mismatched digests into passes.

### Take new measurements

Use Linux with Node.js 22, Python 3.10 or later, Git, GNU tar, sha256sum and Bubblewrap with user namespaces. Start from the root of a clone with the [1.8.1 source](https://github.com/MyDataIntelligence/data-platform-engineering-kit/tree/b0b77efe698f742f3c8a7b60869e673dc5c2f058) available. Package setup uses npm. The measurements use temporary repositories, local fixtures and the same locked development dependencies for each version.

```sh
set -eu
guide="$PWD/docs/benchmarks/1.8.1"
work=$(mktemp -d)
mkdir "$work/combined"
git archive b0b77efe698f742f3c8a7b60869e673dc5c2f058 > "$work/source.tar"
tar -xf "$work/source.tar" -C "$work/combined"
cd "$work"
git -C combined init -q -b main
git -C combined add -f -- cli/src
for v in 1.4.0 1.8.0 1.8.1
do
  npm pack --ignore-scripts "data-platform-engineering-kit@$v"
done
sha256sum -c - <<'SUMS'
e2e971a9375ec5658cf1b3c14cbd309b51ce425eb3d0bd7fc9f570255e14bc96  data-platform-engineering-kit-1.4.0.tgz
d59a539b101e28ba582f29cf637c16e14d78b31417d1f090e2e804a37e93471c  data-platform-engineering-kit-1.8.0.tgz
32e6b4d136061d00edc572522b5aa8c83670960ab8948e5cba98881cb8d5b803  data-platform-engineering-kit-1.8.1.tgz
SUMS
mkdir a r180
tar -xzf data-platform-engineering-kit-1.4.0.tgz --strip-components=1 -C a
tar -xzf data-platform-engineering-kit-1.8.0.tgz --strip-components=1 -C r180
tar -xzf data-platform-engineering-kit-1.8.1.tgz --strip-components=1 -C combined/cli
cd combined/cli
npm ci --ignore-scripts --no-audit --no-fund
ln -s "$PWD/node_modules" "$work/a/node_modules"
ln -s "$PWD/node_modules" "$work/r180/node_modules"
python3 -IB "$guide/repeat.py" "$work/r180" "$work/a" "$work/results"
```

The last command prints the three versions, bundle checksums and all 22 commands. Run the next block in the same shell to execute them. The destination must be new. Preserve its contents even if a comparison fails.

```sh
status=0
python3 -IB "$guide/repeat.py" "$work/r180" "$work/a" "$work/results" --run || status=$?
cat "$work/results/status.tsv"
python3 -IB "$guide/tables.py" "$work/results"
exit "$status"
```

A completed command can return 1 for an unmet criterion. Inspect the JSON and stderr for every such group. In this run six groups returned 1. They were `matrix-a`, `fabric-a-0`, `fabric-a-25`, `r180-pr`, `pr` and `templates-original`. A missing measurement, a wrong version or a startup error needs investigation before interpreting averages. Timings depend on the machine. Keep measured outputs private. They can contain local paths. The files published here contain only synthetic labels, checksums and numeric observations.

The [offline guide](../../../cli/scripts/bench-offline/README.md) explains the individual commands. The [agent study](../round-16/README.md) measures complete conversations separately.

[Reproduce the comparison](#reproduce-the-comparison) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
