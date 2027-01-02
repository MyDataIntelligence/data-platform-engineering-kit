# How much faster is CLI 1.7.7?

**The clear gains are in specific review tasks.** Using [one command to find tests](../pr-tests/README.md) took 29% less time than asking for the file list and then selecting tests on the branch. [Reading PR feedback](../pr-reads/README.md) took 14–33% less time with a simulated delay of 25 ms per request. A [separate check of publishing options](../pr-choices/README.md) went from 14 to 30 passes out of 30. These tests run without an agent.

**Choose the right measurement.** This page times commands. For the same release with a coding agent, see [story delivery, build recovery and user messages](../round-16/README.md). To try the shortcuts yourself, start with [changed paths](../pr-files/README.md) or [test suggestions](../pr-tests/README.md).

The **14 broader workflows** averaged nearly the same time as 1.7.6. Both builds returned equivalent results across all 126 pairs. In a separate comparison with 1.4.0, the proposed CLI took 2.8% longer. The fixed workflows do not request the new test suggestions. They include work such as waiting for reviews, checking test evidence and diagnosing a failed build.

| Compared with | Average time | Faster pairs | Service requests | Git commands |
| --- | ---: | ---: | ---: | ---: |
| 1.7.6 | 1.101 → 1.103 s (+0.2%) | 66/126 | 2,187 → 2,187 | 2,061 → 2,061 |
| 1.4.0 | 1.070 → 1.099 s (+2.8%) | 12/126 | 2,133 → 2,187 | 1,827 → 2,061 |

The [full table](matrix.md) shows the faster and slower cases. The build diagnosis alone accounts for 1,116 of the 2,187 requests. That workflow makes several independent requests for logs and changes, including cases with denied access. A tool call, a Git command and a service request measure different work.

## What happens when something goes wrong?

- **Story edits.** Both recent versions passed 30/30, including concurrent edits, a lost response after saving and an empty response. Version 1.4.0 passed 15/30.
- **PR descriptions.** Both recent versions passed 40/45. All five failures occurred when a second writer edited the description after the final check and before the save. That edit was overwritten. Coordinate with anyone editing the same description from a browser or another machine. Version 1.4.0 passed 20 of the 25 checks it supported. Four cases with five repetitions each had no equivalent in that version.
- **Templates.** The original check passed 30/50 and the structured check passed 50/50. Version 1.4.0 passed 20/50 on each. The original check looks for diagnostic text and a cached fallback after temporary denial. The structured check also reads `warning` and `templateOrigin` in JSON, and expects the next request to use a remote template when access returns. The differences cover two missing settings, a local PR template and a recovered story template. [Read the rules](../../../cli/scripts/bench-offline/recovery/README.md).
- **Fabric.** Both recent versions passed 154/154. Version 1.4.0 passed 140/154. All 14 misses followed the loss of a job start response. With a 25 ms delay the two recent builds took 436.4 and 436.5 ms on average, with 406 requests each. Against 1.4.0, on the 70 cases that passed at each delay, requests fell from 378 to 357 per delay. The new build took slightly longer at both delays. No live workspace was used.
- **Tests and review replies.** Both recent builds passed all 70 checks on whether a next step could run, all 20 checks on replying to review comments and all 14 checks on reusing an existing review.

## What did the tests reach?

The route inventory came from 6,963 passing tests with seven skips. All 83 main commands and 565 first subcommands returned at least once. Tests also saw exceptions for 73 main commands and 391 subcommands. A returned call may be a preview or a simulated case. These counts do not prove that every option or live integration works.

We checked 980 help responses per package, five per main command and one per subcommand. The new build returned specific help for all 565 subcommands, including 39 under Fabric. Version 1.4.0 gave generic help in two cases and lacked a help response for ten. The root help request was checked separately.

On cases that both versions passed, story edits took 2.7% longer (70 requests versus 65 in 1.4.0), and PR edits took 4.3% longer (105 requests versus 85). The template comparisons also took 2.6–3.5% longer. Both packages passed all 45 local tasks, with 3.4% more time on the new build.

Starting six commands with a warm Node compile cache took 129.5 ms on average on 1.4.0 and 134.4 ms on the new build. The new build also took longer in the other two cache settings. For each of the three settings, 24 of 48 pairs produced the same normalized output. The version and two help messages differed in every repetition, as expected. Guidelines, team settings and the test result matched. These process timings include launching the isolated environment. The startup medians in the table cover the time inside the CLI before the command runs.

[Scenario scores, startup and help](scenarios.md) include all failures. The [cost table](costs.md) compares attempts where both versions passed the same case and repetition. The denominator counts cases that exist in both versions. CLI time covers the calls in an attempt, excluding setup. The remaining columns total calls and bytes across the successful pairs. Writes count simulated attempts and may include a rejected request. The two recent builds ran the story and PR recovery suites separately against 1.4.0. Their pass rates can be compared directly. Their elapsed times were not measured as pairs against each other.

Download the [1.7.6 pairs](matrix-1.7.6.csv), [1.4.0 pairs](matrix-1.4.0.csv), [scenario scores](scenarios.csv), [individual costs](costs.csv), [startup measurements](startup.csv) and [help inventory](help.csv).

## How to repeat the offline comparisons

The two matrices each use the same 14 workflows at 0, 25 and 75 ms of simulated service delay. Each combination runs three times with both packages. The table shows mean seconds per invocation of the workflow, how often the proposed build took less time, and total requests and Git commands. The percentage uses unrounded times. A negative percentage means less time. Differences of a few milliseconds may depend on the machine.

Separate simulations cover missing and stale evidence, a colleague editing a PR, a lost response after saving, and a request that failed before saving. The Fabric cases use local responses for workspaces, notebooks, pipelines, failures, lost replies and Git status. No tenant is contacted. The proposed PR commands have their own [list](../pr-files/README.md), [selection](../pr-tests/README.md), [feedback](../pr-reads/README.md) and [publication](../pr-choices/README.md) checks.

### Check the published numbers

With Python 3.10 or later, run the same check as the Linux release job from this directory. It verifies the original CSV files, recalculates the workflow and scenario tables, checks the costs against the successful attempts and verifies the four PR comparisons. It uses no model quota and makes no service calls.

```sh
python3 -IB verify.py
```

To inspect the individual tables, compare the output of the following commands with the [workflow table](matrix.md) and the [scenario table](scenarios.md). The first script checks the number and identity of the pairs, the counts, timings and differences. The second checks scenario names, the expected denominators for both versions, and the startup and help totals. A zero denominator means the control did not have that feature. The third rebuilds the [cost table](costs.md) on the intersection of passing cases. A dash means the runner did not report that measure.

```sh
python3 -IB matrix.py
python3 -IB scenarios.py
python3 -IB costs.py
```

### Take new measurements

Use Linux with Node.js 22, Python 3.10 or later, Git, and Bubblewrap with user namespaces. For the recorded source use [the last commit before the version bump](https://github.com/MyDataIntelligence/data-platform-engineering-kit/commit/5294dfb10744421f2c4f0efde2b2f3594ad5f5fe). The build still identified itself as 1.7.6. Its `dist/run.js` had SHA-256 `60da08a2b196ab6eb5a7b3d3d26ac958cf40113b7261b67bbd0b6f99ee91c26b`. The 1.7.6 reference used the published package. Measure one set at a time on an idle machine. Installing the dependencies can contact npm.

From the repository that contains this guide, use a new temporary directory for the two reference packages and a detached checkout for the recorded source. The paths in the example keep the results outside the checkout.

```sh
guide="$PWD/docs/benchmarks/1.7.7"
work=$(mktemp -d)
git worktree add --detach "$work/source" 5294dfb10744421f2c4f0efde2b2f3594ad5f5fe
cd "$work/source/cli"
npm ci --ignore-scripts --no-audit --no-fund
npm run build
for v in 1.7.6 1.4.0
do
  npm pack --ignore-scripts --pack-destination "$work" "data-platform-engineering-kit@$v"
done
(
  cd "$work"
  sha256sum -c - <<'SUMS'
77a77feb31745e761528597ad0259812ef8ff546fc0f2c048c2de95c2a23f615  data-platform-engineering-kit-1.7.6.tgz
e2e971a9375ec5658cf1b3c14cbd309b51ce425eb3d0bd7fc9f570255e14bc96  data-platform-engineering-kit-1.4.0.tgz
SUMS
) || exit 1
for v in 1.7.6 1.4.0
do
  mkdir "$work/$v"
  tar -xzf "$work/data-platform-engineering-kit-$v.tgz" --strip-components=1 -C "$work/$v"
  ln -s "$work/source/cli/node_modules" "$work/$v/node_modules"
done
previous="$work/1.7.6"
legacy="$work/1.4.0"
python3 -IB "$guide/repeat.py" "$previous" "$legacy" "$work/results"
```

The preceding command prints the 22 planned commands. To run them, allow time for all groups. The runner records the return codes and keeps both successful and failed checks. Exit 1 can be an expected failure of an injected case. Check `status.tsv` and the JSON. An incomplete run needs investigation.

```sh
python3 -IB "$guide/repeat.py" "$previous" "$legacy" "$work/results" --run
python3 -IB "$guide/matrix.py" "$work/results/matrix-r176.json"
python3 -IB "$guide/matrix.py" "$work/results/matrix-a.json"
python3 -IB "$guide/costs.py" "$work/results"
```

The [offline CLI guide](../../../cli/scripts/bench-offline/README.md) gives individual commands and explains how the simulator limits writes. No paid model calls are part of these comparisons. The [agent study](../round-15/README.md) has its own setup and separate release criteria.

[How to repeat the offline comparisons](#how-to-repeat-the-offline-comparisons) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
