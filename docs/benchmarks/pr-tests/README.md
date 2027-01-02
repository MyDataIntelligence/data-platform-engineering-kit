# Which tests should I run for a pull request?

**Use this to pick tests before a review.** [CLI 1.7.7](../../releases/1.7.7.md) added the shortcut below. If you only need the paths and revision, [request the file list](../pr-files/README.md). If a PR needs evidence, [check the publication choices](../pr-choices/README.md).

From a local checkout, supply the PR number or its Azure DevOps URL.

```sh
dpek pr changes --pr 42 --tests
```

This lists possible tests next to the files that led to each suggestion. It reads the PR iteration and the local checkout. It does not execute a test, change branches, fetch commits, post a comment or edit the PR. For scripts, add `--json` and check `checkoutMatchesHead`, `unknown` and `tests`.

| Result | Next step |
| --- | --- |
| The local commit matches the PR revision | Check for uncommitted edits and read the suggested test to confirm its scope. A matching commit alone says nothing about local edits. |
| The commits differ or a revision is missing | Establish which code you are testing before reporting results for the PR. The previous merge source can be stale. |
| A test matches multiple changed files | Check whether it exercises the full interaction. A unit test may cover only one part. |
| No matching test or an incomplete selection | Inspect the changed files, the team's test mapping and the local test instructions. A missing match gives no evidence that the change works. |

The command looks for tests using the local `tests.map`, changed tests, names, imports and references in scripts. It shows at most eight suggestions and four matching paths per suggestion. It considers at most 32 changed paths, 20,000 tracked entries and 160 local candidates. Large, missing or linked files can limit the result. It never treats a suggestion as proof of a successful run. Only record a result on the PR when the user asks.

If you only want the changed paths and revision, [use `--files-only`](../pr-files/README.md). For patch text use `pr changes` without either switch.

## When is it faster?

**From a PR number to a local test suggestion**, one command took **309 ms** on average. Listing files and then asking for tests on the branch took **437 ms**. The combined command found the expected test in every case and took 29.2% less time across 54 pairs. It issued three service requests either way.

If you only need the list of files, use `--files-only`. That part of the two-command route averaged 292 ms. Selecting tests in the same process took about 17 ms more. These are local Linux timings including CLI startup. No tests were executed by the measured commands and no agent time is included.

| Example | Delay | Pairs | List only | Two commands | One command | Change | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Changed test | 0 ms | 6 | 208.2 ms | 347.2 ms | 226.0 ms | -34.9% | 6/6 |
| Changed test | 25 ms | 6 | 261.7 ms | 401.9 ms | 270.7 ms | -32.6% | 6/6 |
| Changed test | 100 ms | 6 | 407.5 ms | 550.5 ms | 421.6 ms | -23.4% | 6/6 |
| Imports | 0 ms | 6 | 213.0 ms | 360.6 ms | 227.4 ms | -36.9% | 6/6 |
| Imports | 25 ms | 6 | 253.1 ms | 398.7 ms | 275.7 ms | -30.8% | 6/6 |
| Imports | 100 ms | 6 | 408.9 ms | 554.3 ms | 423.6 ms | -23.6% | 6/6 |
| Team map | 0 ms | 6 | 209.8 ms | 356.0 ms | 228.9 ms | -35.7% | 6/6 |
| Team map | 25 ms | 6 | 262.5 ms | 407.1 ms | 280.2 ms | -31.2% | 6/6 |
| Team map | 100 ms | 6 | 407.1 ms | 553.3 ms | 427.1 ms | -22.8% | 6/6 |
| **All examples** | All | 54 | 292.4 ms | 436.6 ms | 309.0 ms | -29.2% | 54/54 |

| Per task | Two commands | One command |
| --- | ---: | ---: |
| CLI starts | 2.0 | 1.0 |
| Git commands | 4.0 | 1.0 |
| Service requests | 3.0 | 3.0 |
| Output bytes | 622.3 | 591.3 |

Each example uses a temporary repository. In **Changed test**, the PR itself changes a test. In **Imports**, a test already in the repository imports both changed modules. In **Team map**, the team's rule points to a test. Each delay applies to every simulated service response. Command order alternates within each set of six. A negative change means that the combined command took less time.

## Repeat the timing comparison

To [check the saved pairs](pairs.csv), run `python3 -IB docs/benchmarks/pr-tests/summary.py` at the root of the repository.

To take new measurements, use a built `cli/` checkout on Linux with Python 3.10 or later. Run all three service delays from the `cli/` directory. Each run creates fresh Git repositories and uses simulated PRs. There are no provider calls or external writes.

```sh
out=$(mktemp -d)
for delay in 0 25 100; do
  node scripts/bench-offline/pr-tests.mjs --repeat 6 --delay "$delay" > "$out/pr-tests-$delay.json"
done
python3 -IB ../docs/benchmarks/pr-tests/summary.py "$out"
```

The two-step route lists PR files and separately selects tests for the local branch. The single command selects from the PR's changed paths and the local files. Both routes use the same committed changes in these examples. They can differ when a branch has other work. Each pair must identify the expected test. The runner also checks for accidental test execution, writes, changes to Git references and workspace changes.

[Repeat the timing comparison](#repeat-the-timing-comparison) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
