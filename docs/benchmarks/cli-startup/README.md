# How long do short CLI commands take?

**The combined change cut the average time from 156 to 145 ms with a previously populated Node compile cache.** That is 7.2% across six commands. Allowing the cache to start empty saved 6.9% and disabling it saved 6.3%. These measurements include launching and exiting the process.

**When does startup matter?** A command that exits in milliseconds pays the cost of starting Node each time. This study isolates the build options used for [CLI 1.8.2](../../releases/1.8.2.md). For commands that also wait for service responses, see [the full workflows](../1.8.2/README.md).

| Option | Change | Average time with a populated cache | Difference |
| --- | --- | ---: | ---: |
| `bounded` | Both changes below | 156.00 → 144.76 ms | −7.2% |
| `whitespace` | Compact whitespace in the execution bundle and limit line length | 157.39 → 151.33 ms | −3.9% |
| `later` | Load the multi-repository handler only when needed | 153.79 → 149.34 ms | −2.9% |

Each option ran against a separate build of the same original source at [5cb4a55](https://github.com/MyDataIntelligence/data-platform-engineering-kit/commit/5cb4a5569a79f65966f28471850f3116d564feae). Only `dist/run.js` changed among 339 packaged files. The combined bundle shrank from 6,331,159 to 5,240,026 bytes. Compact code can make a stack trace harder to read. Three deliberately triggered errors still identified the failure, with 2,038 bytes of diagnostic output in total, up from 1,373. A line break interrupted the first error probe before timing started. We fixed the probe, verified identical bundle hashes and restarted the comparison.

## What passed?

[All 1,296 pairs](observations.csv) passed the command, output, exit, working tree, timer and cache checks. Each row represents the same command under both builds. `AP` means the original ran first and `PA` means the candidate ran first. The order alternates with the repetition and command. Each fresh cache populates the next warm run. The disabled run alternates between coming before and after that pair.

We required a reduction of at least 5 ms and 5% in mean elapsed time with a populated cache, at least five lower command medians in that mode and no median more than 5% worse in any mode. Only the combined change qualified. The [nine group averages and 54 command medians](tables.md) include all three options.

We also checked each option against 694 CLI invocations, including help, invalid input and multi-repository arguments. All produced the same output and exit codes. The combined option then matched 42 of 42 pairs across 14 workflows at three delays, with 729 simulated requests and 72 simulated writes per build. All 70 follow-up checks agreed. That single workflow pass averaged 1,122 → 1,107 ms (−1.4%). We use it to check behaviour. The startup comparison cannot estimate model speed or token use.

## Reproduce the comparison

At the repository root, `python3 -IB docs/benchmarks/cli-startup/run.py --verify` checks the archived inputs and recalculates both tables. This also runs in `npm run bench:reports` in `cli/` and in the Linux release checks. It runs offline and does not time the CI runner.

A fresh measurement needs Linux, Git history containing `5cb4a55`, Python 3.10 or later, Node 22 (the study used 22.24.0), npm, tar and Bubblewrap with user namespaces enabled. Use a private temporary directory outside a Git working tree. The dependency installation may contact npm. Each timed command uses the existing isolated [startup fixture](../../../cli/scripts/bench-offline/recovery/startup.py) with local test data. No account or model is needed.

```sh
study=docs/benchmarks/cli-startup/run.py
work=$(mktemp -d)
python3 -IB "$study" --run "$work/pilot" --pilot
python3 -IB "$study" --run "$work/full"
```

The pilot checks one pair per option, mode and command. The full run writes new `observations.csv` and `tables.md` files with 24 pairs per combination. The script refuses to reuse an output directory or time a different bundle. It times the six commands below. The reproduction covers startup only. The broader workflow, error and follow-up checks above are separate product checks.

```sh
dpek --version
dpek pr update --help
dpek test changed --help
dpek team preview --template commit --json
dpek guidelines show --paths src/orders.py --json
dpek test changed --run --foreground --base main --json
```

[Reproduce the comparison](#reproduce-the-comparison) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
