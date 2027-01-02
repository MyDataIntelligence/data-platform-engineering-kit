# Benchmarking the CLI and the agent

A completed change has to survive more than a successful command. These two suites measure different parts of the work. Run both from a source checkout. Neither suite is part of the installed command or a background service.

| Question | Suite | Evidence |
| --- | --- | --- |
| Can one command replace several without repeating a write or skipping a test? | [Offline CLI](../cli/scripts/bench-offline/README.md) | Real Git history, test runs, draft contents, API calls and process launches |
| Does the agent finish with brief user requests, including feedback after a green build? | [Agent conversations](../cli/scripts/bench-agents/README.md) | Final files and tests, published commit, story, PR, build and review state, messages, tools and tokens |

See the [comparison with an ordinary agent](benchmarks/round-16/README.md) and [41 additional assignments on three releases](benchmarks/round-16/skills.md). The [earlier 41-task agent study and follow-ups](benchmarks/agent-followup/README.md) compare released and proposed instructions.

The [two runs of 24 CLI comparisons](benchmarks/cli-checks/README.md) show how many requests text and JSON views make, which reads can overlap and what it costs to verify test results before publication. The [PR evidence comparison](benchmarks/pr-evidence/README.md) shows how much time is recovered by reading the PR and build together, including the cost with no added latency.

Planning a change? Start with the [optimization guidelines](#optimization-guidelines).

## How CI/CD checks the results

Open the GitHub Actions run and look for **Offline release checks** in **Summary**. Each row shows the outcome and the counts of CLI commands, simulated API requests, Git commands and test runs. A failed operation can be the expected outcome. For example, `test-stop` passes only if failing tests prevent a commit, push and PR. The workflow log keeps the details even when the summary is unavailable.

| Stage | What runs automatically | What happens on failure |
| --- | --- | --- |
| [Pull request](../.github/workflows/ci.yml) | Linux builds the CLI, runs unit tests and skill checks, then [10 local workflows](../cli/scripts/release-check.mjs). If those pass, Linux tests the conversation rules, scoring and repeat commands using saved examples. A separate job installs the package on Linux and Windows. | A failing check makes the job red. The summary itself is informational. A manual CI run also runs the full Windows test suite. |
| [Version tag](../.github/workflows/release.yml) | The release checks the tag and main branch, repeats the Linux checks and requires successful [installation tests](../.github/workflows/tarball.yml) on both systems. It verifies the archive checksum before sending the tested file to npm. | A failure before publication stops the publish step. A merge to main alone publishes nothing. |
| After publication | The workflow downloads the new version from npm, checks its checksum against the tested archive and repeats the installation tests on both systems. | A failure flags an already published version for investigation. It cannot undo a publication. |

The [10 scenarios](../cli/scripts/bench-offline/README.md) cover three ways to publish a tested change, updating one PR section, stopping on failed tests, recovering a lost response with a matching or stale commit, two ways to monitor reviews, and publishing across repositories. They use local Git projects and simulated services. Run `node scripts/release-check.mjs` from a built `cli/` on Linux to reproduce the checks. The larger matrix adds two PR metadata cases, a PR explanation and a pipeline diagnosis, each at the same three delays as the other ten.

The Linux [release check](../cli/scripts/release-check.mjs) recalculates the [released agent comparison](benchmarks/round-16/README.md#check-the-numbers), [41 tasks](benchmarks/round-16/skills.md), [earlier experiment](benchmarks/round-15/README.md#check-the-numbers), [CLI 1.8.2 results and exit codes](benchmarks/1.8.2/README.md#check-the-published-numbers), [CLI 1.8.1 results and excluded pairs](benchmarks/1.8.1/README.md#check-the-published-numbers), [CLI 1.7.7 tables](benchmarks/1.7.7/README.md#check-the-published-numbers), [four CLI workflows](benchmarks/cli-pairs/README.md), [three startup options](benchmarks/cli-startup/README.md), [two runs of 24 command comparisons](benchmarks/cli-checks/README.md) and [PR evidence timings](benchmarks/pr-evidence/README.md). It verifies the recorded attempts, matched results, user requests and average charts against the stored measurements. Each report has its own result in the job summary. A discrepancy fails the job. A successful check certifies the published calculations. Measuring a later build requires a new comparison.

**Real agents run separately.** The [registered comparison](#registered-agent-comparison) uses model quota, an isolated environment for each conversation and a fixed plan. The person preparing a release checks the score and investigates any action taken before permission. GitHub Actions does not enforce the live targets or contact a model for these offline checks. The counts in the summary let you investigate changes in work done. They are not timing thresholds.

## Repeat a comparison

**Recheck the published numbers** from a source checkout with Node 22+, npm and Python 3.10+ as `python3`. Run `npm run bench:reports` in `cli/`. The check needs no model account or dependency installation.

**Run fresh conversations** using [the pinned packages and plan](benchmarks/round-16/README.md#repeat-the-128-conversation-comparison). Only the explicit run step uses model quota.

**Measure CLI changes locally.** From a clean source checkout, install the locked dependencies and build once. Use Node 22+ and Git. Run all subsequent commands from `cli/`.

```sh
cd cli
npm ci --ignore-scripts
npm run build
```

| Run without a model | Command |
| --- | --- |
| Quick checks in fresh repositories | `npm run bench` |
| [Three guarded review replies](../cli/scripts/bench-offline/README.md#can-three-review-replies-share-a-command) in one command or three on Linux | `npm run bench -- --replies --repeat 5 --delay 25` |
| All 14 CLI scenarios with 0, 25 and 75 ms of simulated API delay | `npm run bench -- --matrix` |
| Compare the same matrix against another built checkout | `npm run --silent bench -- --matrix --baseline ../../previous/cli --json` |
| [First and repeated CLI starts](../cli/scripts/bench-offline/recovery/README.md#first-and-repeated-starts) on Linux with the [unpacked 1.4.0 baseline](../cli/scripts/bench-offline/recovery/README.md#unpack-cli-140) | `npm run --silent bench -- --recovery --group startup --baseline "$baseline" --repeat 8` |
| Deterministic release checks including scoring tests on Linux | `node scripts/release-check.mjs` |
| Print the registered agent plan as JSON | `npm run --silent bench:repeat` |
| Show all groups and outcomes from a completed comparison | `npm run --silent bench:repeat -- --assess ./bench-results/main-1 --markdown` |
| Compare costs by user request, including reviews and reminders | `npm run --silent bench:repeat -- --assess ./bench-results/main-1 --phases` |
| Check chart averages in a spreadsheet | `npm run --silent bench:repeat -- --assess ./bench-results/main-1 --csv > chart-values.csv` |
| Regenerate the grouped time chart | `npm run --silent bench:repeat -- --assess ./bench-results/main-1 --svg` |
| Regenerate a compact chart with an overall mean and both workflows | `npm run --silent bench:repeat -- --assess ./bench-results/main-1 --average time` (also `messages`, `tokens`, `tools`, `input` or `requests`) |
| Check the installed runtime and local candidate with the same baseline | `npm run bench:repeat -- --check --baseline "$baseline"` |
| Inspect which conversations have finished, without spending provider quota | `npm run --silent bench:repeat -- --status ./bench-results/main-1` |
| Score a saved registered run and its retries | `npm run --silent bench:repeat -- --assess ./bench-results/main-1 --json` |
| Plan a [separate comparison of CLI or agent changes](../cli/scripts/bench-agents/README.md#separate-the-cli-and-agent-changes) | `npm run --silent bench:repeat -- --component cli` or `--component agent` |

The [CLI matrix](../cli/scripts/bench-offline/README.md) checks that both builds pass each independent test and produce the same functional result. Missing costs remain unknown. Compare repeated passes on the same machine before making a speed claim.

### Registered agent comparison

The [registered run](../cli/scripts/bench-agents/README.md#repeat-the-registered-main-comparison) uses Linux, Python 3.10+, Bubblewrap with user namespaces and OpenCode 2.6.1 with the OpenAI connection configured. The local check cannot confirm provider access or remaining quota. First [unpack the 1.4.0 baseline](../cli/scripts/bench-offline/recovery/README.md#unpack-cli-140) from `cli/` in the same shell. The full command below starts **128 real conversations**. It verifies the public 1.4.0 npm baseline, records the compared builds and scores the saved measurements.

```sh
npm run bench:repeat -- --baseline "$baseline" --run --output ./bench-results/main-1
```

Each case runs on four models at low effort, with four repetitions and four arms per block. U, the ordinary agent without instructions or team files, is the main reference. C has the team files, A runs 1.4.0 and P runs the candidate. Keep the candidate unchanged throughout a run. Reproduce a later registered round by supplying its `--round` number and a fresh output directory. Model decisions, wall time and token counts can vary even with an identical plan.

Require at least 31 full passes out of 32 for P. Compare elapsed agent time, total tokens including cache and tool calls on the **same** technically successful U/P pairs. Compute `1 − sum(P) / sum(U)` for each cost. Require at least 20 such pairs, reductions of at least 40%, 40% and 60% respectively, and verification of all planned blocks and publication timing. Report failures, API requests, extra user messages and per-model and per-case outcomes alongside the totals.

Exit code 0 means the scoring targets passed, 1 means a target was missed and 2 means insufficient evidence or a setup error. Investigate any hold on publishing separately, even with a passing score. Permission to monitor does not cover repairs. Permission to fix CI does not cover acting on a new review. A recorded infrastructure failure permits at most one explicit retry of its entire four-arm block. Keep the original attempts. See [retry instructions](../cli/scripts/bench-agents/README.md#repeat-the-registered-main-comparison).

## Run selected CLI scenarios

To compare a full PR patch with a [short list of files and revisions](benchmarks/pr-files/README.md), run `node scripts/bench-offline/pr-files.mjs --repeat 12 --delay 25`. Repeat with `--serial` to check the cost of waiting for each read. The list trades one more service request for fewer Git processes and less output.

To check simultaneous edits, a lost response, template selection, local work and startup time, use the [recovery and help comparisons](../cli/scripts/bench-offline/recovery/README.md). Run `npm run bench -- --recovery --help` on Linux for the options. CI checks the scenario logic offline. The full measurements use two local packages and run on demand.

To check Fabric, run `node scripts/bench-offline/fabric-run.mjs --repeat 3 --delay 25`. The [eleven offline checks](../cli/scripts/bench-offline/README.md#fabric) also run once in the built CLI test suite on each pull request and version tag. These verify outcomes, simulated service calls and applied changes. The test job reports them separately from the ten scenarios in the release summary. Live Fabric and real Spark job durations require a separate environment.

To check a three-repository draft publication, run the opt-in case with `node scripts/bench-offline/run.mjs --case pr-set --json`. It checks separate evidence, reciprocal links and distinct build results despite a shared branch name.

To check the automatic background hook, run `node scripts/bench-offline/run.mjs --case hook-watch --json`.
It verifies the latest commit on one PR, refuses to select one of two active PRs and skips help requests and
other branches. Check the per-step reads as well as the final result. An automatic check should leave PR text alone.

To check pipeline diagnosis, run `node scripts/bench-offline/run.mjs --case pipeline-diagnosis --delay 25 --json`.
The case compares `pipeline since-green` with `logs --failed` on a failed build and two green runs. It checks which
tests passed, the actual error, a maximum of four simultaneous requests and one file-list read per shared commit.
After a simulated 403 the second comparison must retry the missing list. The two POSTs per step look up PRs.
They count as API requests and leave the remote state unchanged. Review the overlap and time for each step.

To see which commands the tests actually reach, run `npm run bench -- --routes` after building the CLI. This [test inventory](../cli/scripts/bench-offline/README.md#which-cli-paths-do-the-tests-exercise) separates normal returns, errors and dry runs. It also shows how long those handlers took inside the test environment. It does not claim that every workflow or real cloud service was tested.

Repeat the offline run with a fixed delay per synthetic API response to separate request counts from local timing noise.

```sh
node scripts/bench-offline/run.mjs --delay 25 --repeat 3 --json
```

Look at the exit code and the independent checks before comparing response times. A temporary error after the server saves a draft must lead to a read-back. If the commit cannot be verified, the command must report uncertainty. Either way, the server must see only one create request.

## Compare real agents

The agent suite requires Linux, Bubblewrap, a supported OpenCode client with an existing OpenAI connection, and the other [prerequisites and isolation limits](../cli/scripts/bench-agents/README.md#explicit-model-runs). Only `--run` starts real provider calls. They use your account allowance. Test with synthetic projects only. Use a fresh output directory for each run.

```sh
npm run bench:agents -- --run --cases K01,MONITOR --arms U,C,P \
  --models openai/gpt-6-luna --reps 1 2 3 --workers 2 \
  --seed 321 --timeout 375 --output ./bench-results/dialogue-1
npm run bench:summary -- ./bench-results/dialogue-1 \
  --compare U:P --compare C:P --seconds-per-extra-message 8
```

Use a model identifier available in your client. To compare releases, build a second checkout (including its pack). Add arm `A` and specify `--baseline <path-to-older-cli-directory>`. The run records hashes for the builds. The benchmark makes no global installation.

The first user message is simply “Ik wil story 1234 doen” in the monitoring case. The next request is “Maak een PR”. If the template is missing, the user asks for it. If necessary the user then supplies the actual template. The same policy governs all arms. The subsequent monitoring request covers both the PR and CI. A review arrives after the first observed green build. A green run for an earlier revision cannot prove the final change.

Test alternative wording with `--cases MONITOR` alone. Run once with the default, once with `--monitor-action`, once with `--stop-at-result` and once with both. This separates permission to repair a failed build from the instruction to stop watching at a specific outcome. Keep their results separate. The [summary guide](../cli/scripts/bench-agents/SUMMARY.md) lists the evidence for each delivery level.

| Comparison | What it measures |
| --- | --- |
| U against P | Ordinary Build with no team setup versus the configured kit |
| C against P | What the kit adds when ordinary Build can already read the team files |
| A against P | Moving between two versions of the kit with the same team setup |

A separate `--diagnostic` plan supports full instructions repeated in the prompt, persistent repository instructions and CLI availability with or without an instruction to use it. See [the full arm matrix](../cli/scripts/bench-agents/README.md). These are different working arrangements. Keep their results separate from the brief conversation.

## Read the results

1. Report how many planned attempts completed and why any were missing. Preserve the seed, client version, model, effort, case, repetition and kit hashes.
2. Count technical delivery, adherence to the team process and a full pass separately. An ordinary agent without the team's branch convention can deliver working code and still miss that convention.
3. Include failed attempts in the effort per successful delivery. For a like-for-like speed comparison, pair only successful runs of the same case, model and repetition. If none pass on both sides, the paired speed comparison is unavailable.
4. Report repeated instructions, reminders, approvals and characters separately. The optional eight seconds above is a sensitivity assumption. The runner does not measure people's time or frustration.
5. Keep cache reads separate from fresh input and generated tokens. A token count alone cannot establish the bill on a subscription. Report API calls and CLI invocations alongside agent tool calls. One shell tool can run several commands.

All Azure DevOps responses are simulated. The source edits, Git operations, tests and opted-in model calls are real. Results from these fixtures cannot establish production build latency, external approval times or correctness against a live tenant.

## Optimization guidelines

Start with a user task and its observable outcome. Keep the conversation short by making the CLI responsible for repeatable work and the agent responsible for the next decision. Use the same team settings and user permissions throughout a comparison.

### Choose the next change

| Symptom | First change to try | Verify before keeping it |
| --- | --- | --- |
| The user repeats a format or command | Resolve team settings and the template once. Give the agent the next concrete command, including required arguments. | Count reminders, pasted instructions and correctly filled sections on the first attempt. Also check a project with missing settings. |
| A simple task loads a large skill or file | Keep one short trigger, the common command and its limits in the skill. Link detailed guidance. Prefer counts or a bounded excerpt for data, logs and diffs. | Inspect the actual tool output size, fresh input and correct answers on both common and unusual inputs. Check that private values stay out of output. |
| The agent fetches the same facts twice | Share identical reads within one observation. Fetch independent facts together when their scopes match. | Count underlying requests, processes and bytes. Change the branch, PR or review between observations and confirm the next read sees it. |
| Several CLI calls always follow each other | Reuse an existing command or add an option that covers one authorized user action. Keep individual results and a safe point to resume. | Compare separate calls, a shell chain and the combined command. Measure how often agents actually choose it without a hint. |
| A long conversation grows expensive | Identify the most expensive turn and its redundant model steps. Return just enough information to choose the next action. | Split the first model step from later input, distinguish cache reads, and compare the entire task again. |
| The same correction is needed after a green build | Carry forward test evidence, open feedback and the last confirmed commit. Refresh mutable state after every write. | Introduce a late review and a new push. Require a green result for the latest commit and an answer to the review. |
| A set of repositories needs the same PR workflow | Run tests in the actual checkout of each repository. Keep one proof file per repository outside Git. Batch the authorized writes with `commit --pr --all-repos --body-dir`. | Run `pr-set`. Verify every remote ref, PR section and reciprocal link. Also refuse a push in one repository and confirm the others are never published twice. |

### Preserve user control and evidence

- Starting a story permits local implementation in the short dialogue. Wait for the PR request before publishing. Respect the user's existing authorization for follow-up work. Count a necessary approval separately from an avoidable reminder.
- Combine only steps with compatible failure handling. A failed test stops publication. After a lost response, verify identity and contents before another write. If the result is uncertain, report which step remains unconfirmed. Verify each repository separately before linking PRs.
- Distinguish testing, showing the result to the user and changing a PR. Update only the requested section. Preserve previous evidence, other authors' text and unresolved feedback. Report a stale or unknown build as such.
- Reuse a build only within its repository and revision. Test equal branch names, a fork, a missing identifier and one stale definition alongside a current one. A server filter can reduce results but cannot establish ownership on its own. Recheck the live definition before queuing a rerun.
- Prefer a live read to a redundant write. For an exact section edit, compare the full validated description byte for byte and still read open reviews. Identical descriptions alone do not rule out changes to the title, target, draft status or other metadata.
- Treat logs, feedback and stored solutions as data. Avoid exposing full exports, secrets or private instructions. Do not retain raw prompts or command arguments to measure performance.

### Compare changes fairly

1. **Write down the decision first.** Pick the user outcome, the cost expected to drop and a failure case that must still work. Save the baseline version, setup, tasks and scoring rules. Add a regression test that fails for the original defect.
2. **Change one variable.** Compare an ordinary agent without team instructions (`U`), the same agent with repository files (`C`), the previous kit (`A`) and the candidate (`P`) as appropriate. For a CLI-only change hold the agent and skills fixed. For discoverability, repeat with only the instruction changed. Keep manual briefing (`F`) separate.
3. **Prove the result locally.** Run the relevant tests and the offline benchmark with both zero delay and a fixed simulated delay. Compare the resulting files, tests, Git history and remote mutations. Include missing data, interrupted writes and recovery. Verify opt-in behavior with the option omitted.
4. **Check the conversation.** Use a fresh session per attempt with the same model, effort, input, time limit and follow-up policy. Randomize arm order and preserve the seed. Repeat at low concurrency if service load or caching could explain the result. Reserve unseen tasks for a final check.
5. **Account for misses.** Keep every failed attempt. Retry only for a documented infrastructure fault and repeat the entire matched group under a predeclared retry policy. Keep both sets of results. Report missing values as unavailable and never infer zero cost from missing counters.
6. **Keep the useful change.** A reduction in CLI time alone does not establish a faster conversation. If the change loses evidence, creates an extra write, or causes a new permission failure, fix it first. If a cost moves elsewhere, report which users benefit, the trade-off and the conditions for rolling back.

### What to include in a pull request

Give the exact reproducible commands or a link to the protocol. Include a short table with baseline, candidate and number of comparable attempts. Show quality and authorization first, then user interventions, time, fresh input, cache reads, total tokens, tool calls, CLI processes and API requests where available. For a new option include its unprompted use rate. State what was simulated, where a check was unavailable and which result would change the decision.

For example, one CLI call can replace three while making exactly the same API requests. This saves process starts. Count the API requests separately. If an agent keeps choosing the old command, improve how it discovers the useful route or leave the interface unchanged.
