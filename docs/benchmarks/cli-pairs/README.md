# Starting a story, responding to a review and diagnosing a failed build

These four checks compare CLI behaviour on temporary projects. The timing tests use a simulated service delay per request. Local Git, process startup where indicated and the measured CLI code are real. No language model or live service is involved. See [the full agent study](../round-16/README.md) for user messages, model tokens and complete conversations.

**Using CLI 1.8.2?** Start with the [examples for stories, reviews and builds](../../releases/1.8.2.md). The four comparisons below isolate individual changes. Use [the released packages](../1.8.2/README.md) to compare 1.8.2 with 1.8.1 across 14 workflows.

## What changes in practice?

| Job | Observed benefit | Cost or limitation |
| --- | --- | --- |
| Start a story with two or three linked PRs | At 25 ms per request the confirmed links took 26.8% less time. Requests per start fell from 15 to 13 and 24 to 18. | The broader search remains necessary for ambiguous links. A denied read took 8.1% more time at 25 ms. |
| Record evidence and answer a review | The first attempt with a full receipt took 589 ms in two CLI calls and 380 ms in one at 25 ms per request. Both made nine requests. | A short receipt or a retry costs one more read. A retry made zero writes. Only combine actions when the user requested both. |
| Explain a failed build | Ten of 18 cases identified a step. Eight supplied 30 traceable source lines in total. Both sides made 135 requests per format. | About 13% more output in JSON and text. A shared log cannot identify a unique step. |
| Read complete review discussions after a push | Across 15 examples, text mode needed 26 CLI calls instead of 28 and 113 service reads instead of 118. | Waiting alone produced 6.3% more text. The 15 JSON results were unchanged. |

These are separate comparisons. The time savings cannot be added. Requests count calls to the simulated service. A CLI call is an invocation of an operation and can make several service requests. The [tables](tables.md) show both orders, slower cases, partial receipts and both output formats.

## Did the gains hold up?

The [second run](rerun/tables.md) used the same two source trees. At 25 ms per request the confirmed links saved 21.5% and the first complete reply with evidence fell from 536 to 380 ms. Without simulated delay a denied read took 22.6% longer. The size and even the direction of small timing changes varied across the two runs. Keep the results separate.

All 456 observations matched across runs on the recorded outcomes, request and write counts, and other fields apart from elapsed time. Each timing table shows both execution orders.

## Verify the published results

From the repository root, run `python3 -IB docs/benchmarks/cli-pairs/summary.py` with Python 3.10 or later. This checks both sets of four files under [observations](observations) and [rerun](rerun) against their checksums. It groups each set of 456 observations by case, order and repetition, checks output and write constraints, and rebuilds the [first](tables.md) and [second](rerun/tables.md) tables. Each JSON line contains the order, side and recorded measurements. Result hashes represent the properties checked by each fixture. For example, the reply check compares the stored discussion and PR evidence even though the command output differs.

The Linux release check runs the same calculation through `npm run bench:reports` in `cli/`. Timings are never taken on a shared CI runner to decide whether these thresholds are met. The check fails if a published observation, required pair, checked outcome or derived table is missing or inconsistent.

## Run the four comparisons again

Use a complete clone on Linux with Node.js 22, npm, Git, GNU tar, Python 3.10 or later and Bubblewrap with user namespaces enabled. Use a temporary directory on a filesystem that permits process execution. Allow roughly 2 GB free. The first call just prints the setup. The second runs the fixtures. Dependency installation may use the npm registry. The measured commands run in private homes with the network disabled.

```sh
set -eu
guide=docs/benchmarks/cli-pairs
out="$(mktemp -d)/results"
python3 -IB "$guide/repeat.py" "$out"
python3 -IB "$guide/repeat.py" "$out" --run
python3 -IB "$guide/summary.py" "$out"
```

Keep the output directory, including logs, if a command fails. Use a fresh directory for another run. A new measurement writes its own tables and observations outside the checkout. Compare on an idle machine, using one run at a time. The order of the two implementations was reversed halfway through the timing checks. Even then, machine load can affect small differences.

The reference is the [1.8.1 release](https://github.com/MyDataIntelligence/data-platform-engineering-kit/tree/b0b77efe698f742f3c8a7b60869e673dc5c2f058). The comparison includes fixes for incomplete cache entries, linked PRs, failed logs, replies with evidence and short review discussions. The script exports these exact Git trees.

| Source | Git tree |
| --- | --- |
| CLI 1.8.1 | `1b4823d087d73e91421ef34e0d81dc6d06068e3a` |
| Five changes together | `069573185bb0d93b78d13c80167db3cdcbf1c3c1` |

### What each check includes

- **Story.** Six situations cover no link, two and three confirmed links, a duplicate, an unknown identity and a denied read. Each side ran at 0, 25 and 100 ms of added delay. Each order includes one warm-up and three measured repetitions per combination. Time starts at the CLI router and includes local Git. It excludes process startup and fixture setup. The PRs, file list, messages and write sequence must agree. The two confirmed cases averaged 30.3% less time at 100 ms per request.
- **Evidence and reply.** Run the same updated executable as two commands and then as one. Its inputs include the reviewed commit and current reply reference. Measure the first attempt and retry with full and partial service receipts, with the same delays, repetitions and reversed order. Time includes process startup and excludes the initial read. The decision threshold was at least 5% less time in each order for the full first receipt at 25 ms, with no extra service request on that path. The short first receipt allows one additional read. Repeated evidence and duplicate replies fail the check. The combined command added 11 bytes to its output. An earlier run with file-based Git reads disabled showed four additional Git processes on the first attempt. Test on the target machine before assuming fewer processes overall.
- **Diagnosis.** Check 18 inputs in both JSON and text. The fixture verifies the source, exact excerpt, line numbers where reliable, run link, redaction and identical request sequences. Earlier experiments failed on the treatment of blank lines and decoration of long or marked lines. The follow-up checks each spelling independently and keeps the original failures separate.
- **Discussion.** For each of 15 inputs, compare waiting alone and reading the complete thread. The latter follows an explicit hint or reads the source when text is missing. Both sides must preserve message content and usable references. The extra context is limited to 900 UTF-8 bytes including labels. An earlier larger preview increased wait-only output by 54.7%. A displayed reference never grants permission to reply.

[Verify the published results](#verify-the-published-results) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
