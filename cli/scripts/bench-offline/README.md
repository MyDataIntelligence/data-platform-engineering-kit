# Test the DPEK CLI without a live service

**Run the real CLI against a disposable project.** Check whether a workflow produced the right files, PR and test evidence before comparing time or request counts. The services are simulated. No model or Azure account is needed.

| Your goal | What to run from `cli/` |
| --- | --- |
| Check the published [CLI 1.8.2 results](../../../docs/benchmarks/1.8.2/README.md) and earlier reports | `npm run bench:reports` reads the saved data. You need Python 3. |
| Try a small example after building | `npm run bench -- --case combined,split,late-proof` compares three ways of preparing a PR. |
| Measure the same work at three service delays | `npm run bench -- --matrix` exercises 14 scenarios. |
| Check a timeout, retry or competing edit | [Run a recovery case](recovery/README.md) and inspect what the simulated service saved. |
| Measure agent time, user messages or tokens | [Preview the separate agent benchmark](../bench-agents/README.md). |

## Run your first comparison

From `cli/` in a source checkout, use Node.js 22+ and Git. Install dependencies once with `npm ci`, which may contact npm. Build the CLI, then choose one example below. The first run after the build exercises the default cases.

```sh
npm run build
node scripts/bench-offline/run.mjs
node scripts/bench-offline/run.mjs --json --delay 25 --repeat 3
node scripts/bench-offline/run.mjs --case combined,split,late-proof
node scripts/bench-offline/run.mjs --case lost-pr,lost-pr-wrong-head,wait-review
node scripts/bench-offline/run.mjs --case pr-set --json
node scripts/bench-offline/run.mjs --case hook-watch --json
node scripts/bench-offline/run.mjs --case pipeline-diagnosis --delay 25 --json
```

The default run exercises eleven scenarios. Each starts in a new temporary Git repository with an Azure DevOps-shaped origin rewritten by Git to a private, file-only bare repository. The runner calls the built `dist/cli.js`. The fixture uses a private home, Git config, temporary folders and compile cache. It sets a synthetic PAT and disables maintenance, external authentication, the Azure DevOps cache and optional Sonar integration. The built-in Node test runner runs real tests on a synthetic CSV exporter. No packages, servers, local listeners, real accounts, or credentials are required.

| Scenario | What the benchmark verifies |
|---|---|
| combined | One commit-to-draft command including observed functional evidence |
| split | Explicit changed tests, commit and push, then draft creation including the same evidence |
| late-proof | Separate tests, commit and push, draft creation and subsequent proof update |
| scoped | Append to one existing section, preserve every other byte and PR metadata. Require one final PR read immediately before the single PATCH (five requests in total). The historical comparison also accepts the four-request path without this safeguard. |
| properties | Two genuine updates, correctly stored title, no duplicate property write |
| property-repair | Missing title property is stored once and retained on the following update |
| test-stop | Four actual tests, two fail for unquoted identifiers; no commit, push or PR |
| explain | Six API reads, failed CI, linked story, exact changes, open review, overlapping independent reads |
| lost-pr | A lost create response after a real push, verified draft and exact pushed SHA, one POST |
| lost-pr-wrong-head | The same lost response but stale source SHA in PR detail; exit 1, no retry |
| wait-review | Stale successful merge run, then verified current successful run and late review feedback, without writes |
| pipeline-diagnosis (opt-in) | Compare a failed integration test with two green runs. Read overlapping commit files once and retry one denied read |
| hook-watch (opt-in) | One verified green PR, stop on ambiguous active PRs, ignore a help request and another branch, no writes |
| pr-set (opt-in) | Three repository-specific drafts, evidence files, reciprocal links and different observed builds on one branch name |

To run all fourteen cases at 0, 25 and 75 ms per simulated request:

```sh
npm run bench -- --matrix
npm run --silent bench -- --matrix --baseline ../other-build/cli --json
npm run bench -- --matrix --case combined,split,late-proof
```

The optional baseline must be another trusted, locally built CLI package
directory. Both bundles run against the same current simulator and checks.
The report gives the SHA-256 of each bundle's `dist/cli.js` and `dist/run.js`,
without looking up Git metadata or emitting the build directories. With a
baseline, every case and repetition must pass and have the same functional
digest at each selected delay. Failed checks, unavailable measurements and
different results never count as a successful comparison. The same
`--baseline` option also works with a single delay when `--matrix` is omitted.

Matrix or baseline JSON uses schema 2 with per-delay runs, per-case paired
outcomes and per-delay and overall totals. Counts and bytes are in `costs`
and timing is in `timing`, with `null` totals for unavailable counters.
Run errors in this report are summarized without raw CLI output. Run
the affected case on its own for diagnostic text. The ordinary commands
continue to use schema 1 and the same eleven default cases.

The three creation routes start from the same commit, source changes and test configuration. The benchmark independently executes example inputs against the exporter before writing its proof file outside the checkout. It checks actual Node test outcomes and Git's tree recorded by the CLI, the exact new commit count, remote and local refs, main unchanged, clean worktree, the exact draft description and title, the exact template evidence, and matching final state digests across routes. A successful CLI exit alone cannot pass. The red-test scenario checks a real functional assertion failure without fabricating a passing result. Scoped updates and property updates verify the API-persisted PR, property and review state.

The lost-response scenarios return HTTP 504 only after persisting the requested draft. Their exact source ref is read from the private bare Git repository. The successful recovery must prove the requested title, body, draft, repository, pushed commit and one matching PR, and emit the recovered action. The negative scenario retains the actual earlier commit in the saved PR detail; the CLI must reject that evidence and report no retry. In both cases the one create POST is the only write. The synthetic expected 504 is counted in both `badRequests` and `injectedFaults`; all other failed requests remain failures.

The monitoring scenario first observes a green run for an earlier source and merge commit via `pipeline status --pr 42 --json`. A foreground `wait --pr 42 --review --json` then polls twice, first seeing the old run and then a successful run for the current merge. The fixture replaces the earlier open review with a different open thread when the new run's policy is checked. The verifier checks the actual stale label, request sequence, current run ID and SHA, and exact late review thread read after that policy check. Both branch refs are served from the local bare repo. The server state transitions by read sequence, so CI latency and remote services are unnecessary; the case still uses the CLI's actual poll timer.

The opt-in `hook-watch` case starts four real CLI processes. With one active PR it requires a green notification for the current source SHA, supported by the merge-build, ref and policy reads. With two active PRs for the same source and opposite build outcomes, only the PR list may be read and no notification may be emitted. Help and an explicitly different branch must produce no API calls or notification. The fixture enables the TL;DR and starts with an old block so an unintended refresh would fail. Each step verifies unchanged PR state, no surviving lease and zero API writes. JSON records each step separately; no elapsed-time threshold is used.

The opt-in `pr-set` case uses three independent bare repositories and one `commit --pr --all-repos --body-dir` command. It executes a distinct functional example in every checkout, then checks the passing tests against each published tree. The verifier checks the three draft PRs, the pushed Git revisions, separate proof text and preserved descriptions except for the six reciprocal links. Each build belongs to its own repository and pushed source revision. The project fixture deliberately includes an unrelated build for the same branch even on scoped responses. The expected rows are green, red and running. A green result requires one live source-ref read from the matching bare repository and one simulated policy evaluation for that draft. A read of a different project's policies or another repository's branch fails the case. No model or external service is contacted.

The simulated Azure DevOps transport only accepts explicitly defined methods, paths and required query fields. `preload.mjs` replaces global fetch before the real CLI imports it, counts requests and child-process launches, blocks direct Node socket/HTTP access and unexpected executables, and restricts Git to file transport. The trusted static Node test is the only non-Git child allowed. An unmodelled fetch, unexpected failed request or blocked action makes a case fail even if the CLI catches it. The benchmark is a controlled test of the built repository code and fixture; it is not an operating-system sandbox for arbitrary third-party CLI binaries.

Every CLI step reports wall time, stdout/stderr bytes, actual GETs and writes, child Git and test launches, maximum overlapping request intervals (within a process/step), and counts by safe fixture route. Git starts and test launches count Node child-process API calls, not Git's internal OS subprocesses. Preparation and independent post-verification are outside timed steps. Each route starts with a fresh compile cache, which is reused within that route. `--delay` adds a fixed asynchronous delay per fake request and leaves concurrent requests concurrent. Timings are local observations, with no external service or model latency.

Resource ceilings protect against clear regressions in API/Git counts and output size. Exact counts protect the narrow section/parallel/properties workflows. Timing remains informational because machine load, OS and antivirus vary; every individual process has a 60-second timeout. The command exits nonzero if any case or selected route comparison fails. JSON mode emits a single schema-1 result with checks, metrics, steps and functional digests; no private paths, credentials, or raw HTTP bodies are returned. The temporary fixtures are removed when a case completes. `--repeat` rotates the order across blocks. A selected subset compares equivalent routes only if both are present.

The unit tests in `test/bench-offline.test.ts` exercise the transport and scoring against falsified evidence, missing test runs, stale tested trees, extra mutations, false exits, incorrect draft state, missing recovery reads, duplicate writes, false-green monitoring, stale review feedback and resource regression. They do not need a built CLI. The full benchmark command is the separate executable integration check.

## Which files changed on this PR?

For a list of files and revisions use `dpek pr changes --pr 42 --files-only`. It reads the latest iteration from Azure DevOps without a Git fetch. The output shows the iteration head and the local checkout commit separately. If the iteration has no usable source commit, the head is unknown. A last merge source, when available, is a separate hint. Check the revision and local edits before using any test result. For the patch, line counts, path filters or an earlier iteration, use `dpek pr changes` without `--files-only`.

Build the CLI, then run these examples from `cli/`. The comparison is separate from the default scenarios.

```sh
node scripts/bench-offline/pr-files.mjs --repeat 12 --delay 25
node scripts/bench-offline/pr-files.mjs --repeat 12 --delay 100
node scripts/bench-offline/pr-files.mjs --repeat 12 --delay 100 --serial
```

Each pair starts the built CLI twice on equivalent local checkouts. The order alternates. Both routes must find the same two paths and leave the working tree, branches, test state and simulated service unchanged. The full patch can update private Git refs. The short list must leave those refs alone. The fixture supplies a last merge source and omits the iteration head to check that the CLI distinguishes them.

The JSON counts requests, Git processes and output bytes. It times the CLI process including startup. `--delay` applies to each simulated API response. Git stays local. With a PR number or a same-repository link, the short route can read PR details and iterations at the same time. It waits for both before requesting changes. An unavailable PR can therefore cost one more read. `--serial` sets `DPEK_PARALLEL=1` for the two commands. Review the counts and failures before comparing times.

## Recovery and startup

The [offline recovery comparisons](recovery/README.md) run story edits, PR conflicts, template selection, local work and command help against 1.4.0 and a built candidate. Start with `npm run bench -- --recovery --help` on Linux. A missing or lost service response can have a different result from the CLI exit code.

## Can the next command run?

On Linux with the [offline prerequisites](recovery/README.md), run the following from the built `cli/` directory.

```sh
npm run bench -- --chain --repeat 5
npm run --silent bench -- --chain --kit ../installed-package --json
```

The same package runs each scenario with and without `--require-pass`. The order alternates by repetition.
In an isolated repository, `dpek test changed --run --base main --foreground --json` is followed by
`&&` and a local marker. A separate file counts actual test runner starts. No PR or network service is involved.
The ordinary command can exit successfully after an empty selection, all skips or an unrecognized result.
Strict mode must stop in each case. Both modes must stop on a test failure, continue after a pass,
reuse it on the identical tree and rerun after another change.

`next` records whether the marker was created. `expected` checks the contract for the selected mode.
Compare Git process starts and elapsed milliseconds separately. Timings include process startup, sandbox
and Git event tracing. The Linux release check exercises the scoring logic. The real shell comparison runs on demand.

## Can three review replies share a command?

Run this comparison from a built `cli/` on Linux with the [offline prerequisites](recovery/README.md).

```sh
npm run bench -- --replies --repeat 5
npm run --silent bench -- --replies --repeat 5 --delay 25 --json
```

The two modes use the same local build. Use `--kit DIR` for an unpacked installation with dependencies.
Each run gets a fresh repository and a simulated PR with three authorized replies. Both modes first
use `comments get --json` to obtain the current discussion references. One sends three separate
`comments reply` commands and stops on error. The other passes three `--reply` arguments to one command.
Both use the same text and request the same status on each discussion.

The stable case alternates the order of the two modes across repetitions. `reply_ms` starts after
the initial read. `total_ms` includes that read. Both include process and sandbox startup.
`--delay` adds 0 to 250 milliseconds per simulated request. The JSON separates the initial reads,
later reads, write attempts and stored changes. The times measure these CLI calls in isolation.

Five additional pairs run once per invocation. New feedback arrives on the second thread before
the first reply, between threads, after posting or as the status changes. The last case loses
the response after storing an answer. The check compares the actual comments, status, write order
and CLI notices. An expected failure of the CLI must still pass these checks. If any case misses
its expected result, the benchmark exits unsuccessfully and omits the averages.

A batch checks all references up front. It can stop before sending anything if a reference is stale.
Later failures can leave a partial result. Feedback arriving during the final status update can
leave a closed thread. Read the discussions again before deciding what still needs a reply.
The [Linux release check](../release-check.mjs) tests the scoring rules. The timing comparison runs on demand.

## Can a complete review save a second read?

From a built `cli/` on Linux with the [offline prerequisites](recovery/README.md), run both delays.
Use `--kit DIR` to select one trusted unpacked installation with dependencies for both routes.

```sh
npm run bench -- --review-read --repeat 5
npm run --silent bench -- --review-read --repeat 5 --delay 25 --json
```

Each route starts with `dpek wait --pr 42 --review --json` on a simulated green build.
The extra read uses `dpek comments get --pr 42 --json` and checks the same three texts, authors and
reply references. Reuse takes those references directly from the complete review. Both send one
`comments reply --replies-file` batch. The fixture authorizes these three simulated replies only.
Real replies require an explicit request and verified results for the current change.

The order alternates by pair and reverses at the second delay. Setup and version checks run outside
the clock. JSON records the package version and hashes, each step's starts, requests, bytes and
result digest, and the stored changes. The digest covers the structured review and completion flags.
It excludes the separate human-readable `outcome` string. Group stable rows by `rep`. Keep pairs
with two passes, the same head and matching first result digests. Average `total_ms` by `reuse`.
Positive `delta_ms` means reuse took longer. A missing comparison gives `null`. Any unexpected
outcome fails the command.

Four untimed checks run once each. Read the full discussion after a second comment or a shortened
preview. Stop if the discussion changed before replying or if no points are open. Check the latest
messages and statuses before retrying. A final check and an external write cannot run atomically.
The Linux release check runs the synthetic unit tests. The optional CLI comparison measures neither
model time nor how often agents can reuse an observation.

## Fabric

Build once in `cli/` and run the complete replay or select cases. For a comparison, use a second trusted CLI directory containing the unpacked package.

```sh
node scripts/bench-offline/fabric-run.mjs
node scripts/bench-offline/fabric-run.mjs --case many,failure,lost-start --delay 25
node scripts/bench-offline/fabric-run.mjs --baseline ../previous-cli --repeat 7 --delay 25
```

The eleven cases cover inventory and Lakehouse tables, a notebook, a pipeline with row counts, a failed pipeline with a separate log check, three items with different outcomes, interrupted status reads, a lost response after a job starts, two environment safeguards, a preview and verified rename, and workspace Git state. The CLI runs against a temporary workspace with synthetic credentials and the offline transport guard. The tests use no tenant, compute capacity or cloud connections.

Each JSON row separates CLI starts, API traffic, write requests and applied mutations. A call to retrieve pipeline activities counts as a read even though it uses POST. In `lost-start` the local service accepts exactly one job and sends a 502. The CLI must report uncertainty. The probe then finds that job through history and follows its id. In the two protected-environment cases even a read request fails the test.

The report includes bundle hashes, optional delay per response (0–1,000 ms), elapsed CLI time and output sizes. With two builds the order alternates. A failed check in either build gives exit code 1 and stays visible in the report. Compare times for matching successful cases and list all failures separately. Synthetic delay cannot predict live Spark duration or production costs.

After a build, `npm test` runs each case once and checks ceilings on requests as well as exact mutation counts in `test/bench-offline-fabric.test.ts`. Both release and pull request workflows build first. A local test run without a bundle skips those eleven cases.

## Which CLI paths do the tests exercise?

Run `npm run build` first, then `npm run bench -- --routes`. For data suitable for a separate report, use `npm run --silent bench -- --routes --json > routes.json`. This mode runs the full Vitest suite once. It refuses to summarize a failed run or a green report that contains pending or missing results.

The test-only counter uses the CLI command table and the first Fabric dispatch level. It records the registered name, the first registered subcommand when present, the handler outcome and elapsed time. It discards help requests and custom registries. It never writes argument values, command output or error text to the counter files. The temporary counters are removed when the run finishes.

Read `returned` as a handler that returned normally. An expected failure can be caught and returned by a command, so the count alone cannot establish functional success. `threw` counts handlers that raised an error and reached the router's error path. Dry runs count separately. A direct helper test, a CLI child process, or an early rejection before dispatch does not increase these counters.

The JSON field `returnedMs` describes successful returns in these tests. It includes local Git, mocks, retries and scheduling inside the router. It excludes process startup and real service latency. It shows a median and maximum, with a 95th percentile from 20 observations. Use it to find a command to investigate. For speed comparisons, run matching cases with `--matrix` or the separate Fabric replay.
