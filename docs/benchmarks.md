# Benchmarking the CLI and the agent

A completed change has to survive more than a successful command. These two suites measure different parts of the work. Run both from a source checkout. Neither suite is part of the installed command or a background service.

| Question | Suite | Evidence |
| --- | --- | --- |
| Can one command replace several without repeating a write or skipping a test? | [Offline CLI](../cli/scripts/bench-offline/README.md) | Real Git history, test runs, draft contents, API calls and process launches |
| Does the agent finish with brief user requests, including feedback after a green build? | [Agent conversations](../cli/scripts/bench-agents/README.md) | Final files and tests, published commit, story, PR, build and review state, messages, tools and tokens |

Planning a change? Start with the [optimization guidelines](#optimization-guidelines).

## Run without a provider

From the repository root, install the development dependencies and build once. The first benchmark runs entirely locally. The second command prints a randomized plan without contacting a model.

```sh
cd cli
npm ci
npm run build
npm run bench
npm run bench:agents -- --plan
```

To check a three-repository draft publication, run the opt-in case with `node scripts/bench-offline/run.mjs --case pr-set --json`. It checks separate evidence, reciprocal links and distinct build results despite a shared branch name.

To check the automatic background hook, run `node scripts/bench-offline/run.mjs --case hook-watch --json`.
It verifies the latest commit on one PR, refuses to select one of two active PRs and skips help requests and
other branches. Check the per-step reads as well as the final result. An automatic check should leave PR text alone.

To check pipeline diagnosis, run `node scripts/bench-offline/run.mjs --case pipeline-diagnosis --delay 25 --json`.
The case compares `pipeline since-green` with `logs --failed` on a failed build and two green runs. It checks which
tests passed, the actual error, a maximum of four simultaneous requests and one file-list read per shared commit.
After a simulated 403 the second comparison must retry the missing list. The two POSTs per step look up PRs.
They count as API requests and leave the remote state unchanged. Review the overlap and time for each step.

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
