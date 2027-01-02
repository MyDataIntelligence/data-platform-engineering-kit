# Where 1.7.5 saves requests compared with 1.7.4

**Twelve targeted examples needed 115 service requests instead of 129.** Nine used fewer requests and three stayed level. The difference comes from 14 fewer reads. The ten other requests were unchanged. In a separate safety check the new version stopped before pushing unfinished work in three out of three cases.

**Where the requests disappeared.** Opening a PR and fetching its context can require several reads. The table separates reads from writes so you can see which work the CLI skipped. For elapsed time across everyday workflows, see the [wider CLI comparison](../1.8.0/cli.md).

These examples exercise the changed code. They do not represent an average working day or a measure of model speed. Counts include attempts against a simulated service. A single command can make several service requests. This table counts every request seen by each test's simulated client, including setup calls made by the workflow itself.

| Task | 1.7.4 | 1.7.5 | What happened |
|---|---:|---:|---|
| Start a story from another project | 7 | 5 | The project state list was read once instead of three times. |
| Resolve the finish state in another project | 3 | 2 | One list read saved. This case only reads. |
| Review the same PR twice in one request | 12 | 10 | Both results were returned. The revisions and threads were each read once. |
| Check delivery, push, then check again | 14 | 12 | Both checks used the actual branch tip. The second check saw the new commit. |
| Wait for a PR with a current summary | 7 | 6 | The final poll already had the description. |
| Follow a pipeline with a current summary | 6 | 5 | The same final read was reused. |
| Check a PR without a summary block three ways | 15 | 14 | No description was written. |
| Create a branch PR with a story link | 7 | 5 | Two unused policy-related reads disappeared. The story link was checked. |
| Edit with browse, push and open a PR | 36 | 34 | The same two reads disappeared from the PR step. |
| Wait with an outdated summary and a concurrent edit | 9 | 9 | A fresh read kept the new review text. |
| Follow a pipeline with an outdated summary and a concurrent edit | 8 | 8 | The same protection applied. |
| Create a PR with a commit and an unrelated local edit | 5 | 5 | The commit reached the test remote. The local edit stayed local. |
| **Total** | **129** | **115** | **10.9% fewer requests for these specific examples.** |

## When the outcome should be different

With no commit ahead of the target and only local changes, a new PR can leave the intended work behind. Each setup used a local Git remote and a simulated PR service.

| Local work only | 1.7.4 | 1.7.5 |
|---|---|---|
| Staged changes | Pushed and made two service writes | Stopped with guidance, zero writes |
| Unstaged changes | Pushed and made two service writes | Stopped with guidance, zero writes |
| Untracked file | Pushed and made two service writes | Stopped with guidance, zero writes |

The check needs an up-to-date target reference. It does not decide which files to include. Check the target, run the tests and select the work before asking to publish. The three early stops are excluded from the request savings above.

## How to repeat the counts

On Linux with Node 22, Git, Python 3.10 or later, GNU tar and Bubblewrap, use clean local checkouts of both versions. Install the candidate CLI dependencies with `npm ci` in `cli`. The script checks that the lock graphs agree, exports both revisions to temporary directories and uses the same seven test files on both sides. It leaves the original product and tests untouched. It records counts instead of asserting the new request budget against an older release. The functional checks still run. The three intentional behavior changes record the exit code, writes, change in Git references and warning separately.

Use a checkout containing this guide. Start from its root with the two release tags available and fresh directories for the worktrees and outputs.

```sh
git worktree add --detach ../baseline v1.7.4
git worktree add --detach ../candidate v1.7.5
npm --prefix ../candidate/cli ci --ignore-scripts
counter=docs/benchmarks/1.7.5/request-counts.py
python3 -IB "$counter" plan ../baseline ../candidate ../observations
python3 -IB "$counter" run ../baseline ../candidate ../observations
python3 -IB "$counter" verify ../baseline ../candidate ../observations
python3 -IB "$counter" run ../baseline ../candidate ../policy-ok --policy-success
python3 -IB "$counter" verify ../baseline ../candidate ../policy-ok --policy-success
cmp ../observations/counts.csv ../policy-ok/counts.csv
cmp ../observations/counts.csv docs/benchmarks/1.7.5/request-counts.csv
```

The first run keeps the shipped fixtures, including an unavailable configuration endpoint. The second supplies successful policy responses for the two PR creation examples. Both produced [the same counts](request-counts.csv). These are two checks of one set of examples. They count once. `verify` recalculates the tables from the saved fixture records without starting Vitest. The tests run with external networking disabled. No model or Azure account is needed.


## Where the improvement stops

The [request counts](request-counts.csv) describe 12 selected tasks and three separate publication safeguards. A broader test of 14 workflows on the 1.8.0 research build, which has the same compiled CLI files as 1.7.5, showed essentially unchanged time against 1.7.4. Across 126 pairs the totals were 138.474 and 138.391 seconds. The two versions made the same number of service requests and Git calls in that test. Those timings describe the tested builds and simulator. They cannot establish a general speed gain.

A separate comparison against 1.4.0 took 134.573 seconds for the reference and 138.365 for the research build. The latter was 2.8% slower and made 54 additional PR reads and 234 additional Git calls. A fresh read can help detect a changed PR description. Someone else can still save an edit between the last read and the write.

[How to run the wider CLI matrix](../../../cli/scripts/bench-offline/README.md) · [Separate agent study](../1.8.0/README.md)

[How to repeat the counts](#how-to-repeat-the-counts) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
