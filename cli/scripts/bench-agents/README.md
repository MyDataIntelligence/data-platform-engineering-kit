# Compare DPEK with an ordinary coding agent

**Start with the plan.** You can inspect the tasks and verify the published results without spending model quota. For a comparison with real models, the runner uses OpenCode, temporary Git repositories, working code and tests, a simulated Azure DevOps service and an independent check of the PR and review outcome.

| What do you want to know? | Start here |
| --- | --- |
| Did the user have to repeat instructions? | [Messages and reminders with DPEK 1.7.7](../../../docs/benchmarks/round-16/README.md#how-much-did-users-repeat) |
| Did the agent get the work right? | [Delivery and approvals](../../../docs/benchmarks/round-16/README.md#work-delivered) and [41 individual tasks](../../../docs/benchmarks/round-16/skills.md) |
| How does the installed CLI perform on its own? | [CLI 1.8.2 measurements](../../../docs/benchmarks/1.8.2/README.md) and [offline runner](../bench-offline/README.md) |
| How can I compare a new change? | [Repeat the main comparison](#repeat-the-registered-main-comparison) or [separate the CLI and agent changes](#separate-the-cli-and-agent-changes). |

## Preview the cases

From the repository root, use Python 3 to print a plan. The preview needs no OpenCode installation, provider connection or built package. The second command selects only the ordinary agent (U) and the DPEK candidate (P). Keep the `--plan` flag while exploring. Commands with `--run` use your provider account.

```sh
cd cli
python3 scripts/bench-agents/run.py --plan
python3 scripts/bench-agents/run.py --plan --cases K01,MONITOR --arms U,P --models openai/gpt-6-luna --reps 1 2 --seed 321
```

## Repeat the registered main comparison

From `cli/`, the default prints the registered round-one plan and makes no service calls.

```sh
npm run --silent bench:repeat
npm run --silent bench:repeat -- --round 2
```

The plan fixes K01 and MONITOR, all four arms, four models on low effort, 375 seconds per turn, four workers and CLI output measurement. Round one uses repetitions 151–154. Use a new round only for a changed candidate. Round two uses repetitions 155–158 and the next seed.

From a clean checkout, prepare the CLI once. The Linux runner requires Python 3.10+, Node 22+, Git, Bubblewrap with user namespaces and OpenCode 2.6.1. The local check verifies the installed client and files without a model call or a package download. It cannot confirm provider access or remaining quota.

```sh
npm ci --ignore-scripts
npm run build
```

[Unpack and verify CLI 1.4.0](../bench-offline/recovery/README.md#unpack-cli-140) in the same shell. The setup defines `$baseline` and can contact npm. Then check the runtime offline.

```sh
npm run bench:repeat -- --check --baseline "$baseline"
```

Keep the candidate files fixed through collection and assessment. Each full run starts **128 real conversations** on the connected OpenAI provider and consumes its quota. Run only one of these examples, using a fresh directory.

```sh
npm run bench:repeat -- --baseline "$baseline" --run --output ./results/main-1
npm run bench:repeat -- --baseline "$baseline" --run --output ./results/main-2 --round 2 --kit /path/to/built/cli
```

Keep the same `--baseline` for collection and retries. The automatic download and `--tarball` paths require a checkout whose dependency graph matches the 1.4.0 lockfile. Use the unpacked directory above for 1.8.2.

```sh
npm run bench:repeat -- --assess ./results/main-1
npm run --silent bench:repeat -- --assess ./results/main-1 --json
```

Assessment reads saved results and regenerates the same registered plan using the original runner. It does not start OpenCode, npm or any provider request. Incomplete results remain visible and cannot confirm the targets.

### Regenerate the tables and charts

After all 32 blocks have been verified, print any view from those same files. In a UTF-8 shell, choose fresh output names outside the results directory.

```sh
npm run --silent bench:repeat -- --assess ./results/main-1 --markdown > comparison.md
npm run --silent bench:repeat -- --assess ./results/main-1 --phases > phases.md
npm run --silent bench:repeat -- --assess ./results/main-1 --csv > chart-values.csv
npm run --silent bench:repeat -- --assess ./results/main-1 --svg > comparison.svg
npm run --silent bench:repeat -- --assess ./results/main-1 --average time > time.svg
npm run --silent bench:repeat -- --assess ./results/main-1 --average messages > messages.svg
npm run --silent bench:repeat -- --assess ./results/main-1 --average tokens > tokens.svg
npm run --silent bench:repeat -- --assess ./results/main-1 --average tools > tools.svg
```

Each command returns the assessment status. A missed target (1) still produces a report. Insufficient evidence (2) can include fewer than 20 technical pairs. An unverified or incomplete block prevents all views. Run `--assess` without a view to diagnose collection issues. Shell redirection can still create an empty file on failure.

The table includes all four setups and the outcomes for each workflow and model. Each chart uses the same zero-based scale for both workflows. It compares means only where both agents delivered technically. The overall mean counts every eligible pair once. The full success counts include the failures. All views keep regressions and missing measurements visible. Investigate any permission warning before publication even if the numeric targets pass.

The `--phases` view groups turns by the user request that started them. Messages are counts across all matched conversations. Seconds, tokens, tool calls, model steps and service requests are means per pair. It compares all three references with the candidate and shows both workflows separately for the ordinary agent. The shared review row is a subset of the review row. One agent may have handled feedback during a different turn, so use the whole conversation for the decision. Missing or inconsistent measurements make the affected column unavailable for that table. Missing or inconsistent turn labels can prevent a breakdown.

The compact `--average` charts show agent seconds, the messages sent by the scripted user, tokens including reused input, or tool calls. Use `--average input` for fresh input tokens and `--average requests` for requests to the simulated service. A single tool can make several service requests. The token total measures activity and does not give a subscription price.

The CSV gives one row per workflow and model. The `ordinary` columns refer to U, the `dpek` columns to P. The `tech` and `full` counts cover all `assessed` blocks. Usage totals cover only the `paired` blocks in which both agents delivered working changes. If a cost is missing on either side, both totals for that cost are blank. A blank is also used when there are no pairs or a technical count is uncertain.

To check a chart, filter rows as needed and divide each usage column sum by the sum of `paired`. Check for blanks in rows with pairs before adding up a column. Divide milliseconds by 1,000 for seconds. Compute the reduction as `1 − DPEK total / ordinary total` before rounding when the ordinary total is positive. The final three columns repeat the assessment for the entire round. Always check `publication_status` and investigate any `investigate_actions` value of 1, even if `target_status` is `met`.

One user message is one turn from the scripted user. Count the initial request, follow-up tasks, approvals, clarifications, reminders and explanations. Agent replies, tool calls and model steps do not count as user messages. The `reminders_and_explanations` columns isolate the prompts used to repeat instructions or supply missing details.

### Retry an infrastructure failure

A quota event also stops admission if another event prevents measurement. When a worker fails and collection stops for quota, the runner reports both conditions, returns 1 and attempts to save an empty `quota.stop` in the collection directory. This marker prevents a retry even if the quota row is missing. It supplies no measurements. Keep it with the original files. If saving fails, do not retry. After a worker failure the main shortcut still reports the assessment status and suppresses automatic retry hints.

If an original block has a recorded infrastructure failure, assessment lists its safe retry identifier. Retry that entire case, model and repetition with one explicit operation. For example, with an eligible block:

```sh
npm run bench:repeat -- --baseline "$baseline" --run --retry ./results/main-1 K01 'openai/gpt-6-luna#low' 151
```

Supply the same `--kit` and baseline source when needed. The retry verifies the recorded kit and client identities and reserves a new sibling location under `main-1.retries/`. All four arms run in one attempt. The original results stay intact. Subsequent `--assess ./results/main-1` discovers those retries automatically. A reserved retry cannot be launched again, including after an interruption. A missing result or a functional failure alone does not authorize a retry. If collection recorded a quota stop, the shortcut starts no more attempts.

To inspect an interrupted primary collection without starting any process that uses a model:

```sh
npm run --silent bench:repeat -- --status ./results/main-1
```

This read-only JSON lists the slots in the original registered order. A slot directory without a final result is
`started_without_result`, an absent slot is `no_slot_directory`, and conflicting or unreadable records are `unverified`.
The report identifies recorded quota. Run it after stopping all collection processes for a stable snapshot.
Exit 0 means the primary collection has all verified PASS or FAIL records. Exit 2 means incomplete or unverified
collection. Use `--assess` for scoring and registered whole-block infrastructure retries. The runner requires an
unused output directory and cannot append a subset of jobs safely, so this status command never starts a continuation.


The local tests can run without OpenCode. Only in a checkout with the 1.4.0 dependency graph, add `DPEK_REPEAT_TEST_TARBALL=/path/to/1.4.0.tgz` to exercise the exact release bytes via the installed checkout dependencies.

```sh
python3 -B -m unittest discover -s scripts/bench-agents -p test_repeat.py
```

## Separate the CLI and agent changes

These smaller comparisons help explain a release result. Each uses eight pairs of real OpenCode conversations. K01 and MONITOR each run once on Luna, Terra, Sol and Astra at low effort. The two sides of each pair receive the same short user requests. The ordinary agent without team instructions remains the reference for the [main comparison](#repeat-the-registered-main-comparison).

| Option | Left side (A) | Right side (P) | What changes | Seed / repetition |
| --- | --- | --- | --- | --- |
| `--component cli` | Published 1.4.0 | Candidate CLI with the 1.4.0 agent and skills | CLI including its guidance and installer | 150342 / 241 |
| `--component agent` | Candidate CLI with the 1.4.0 agent and skills | Complete candidate | Agent and skills, including their use of new commands | 150343 / 242 |

Use the same built candidate and the same pinned 1.4.0 input in both comparisons. The command builds a temporary kit from the candidate and substitutes just the earlier `pack/agents` and `pack/skills` trees. By default, all other pack files must match except the release notes. The temporary kit carries the candidate release notes.

When the candidate changes bundled files, select the relevant options with `--check` and `--run` for both comparisons. Use the same options on retries.

| Option | Files included with the candidate CLI |
| --- | --- |
| `--include-run-state` | `plugins/opencode/dpek-run-state.js` and `plugins/opencode2/dpek-run-state.js` |
| `--include-story-pr` | Dutch `prompts/story-pr.md` and English `prompts/en/story-pr.md` |
| `--include-opencode-plugins` | The OpenCode files listed below. Run-state files require their own option. |

Use the same options on each side. The basic OpenCode comparison covers eleven files.

| OpenCode directory | Required in both builds | Required only in the candidate and absent in 1.4.0 |
| --- | --- | --- |
| `plugins/opencode2/` | `dpek-session-size.js`, `dpek-watch.js`, `lib/preferences.d.mts`, `lib/preferences.mjs` | None |
| `plugins/opencode2-sidebar/` | `pages.tsx`, `tui.tsx`, `view.ts` | `budget.ts`, `chat-preferences.ts`, `overview.tsx`, `summary.ts` |

Kits with project context include five more files. If either rule file changes or any new project file appears, the comparison requires the full set of sixteen.

| OpenCode directory | Required in both builds | Required only in the candidate and absent in 1.4.0 |
| --- | --- | --- |
| `plugins/opencode2/lib/` | `agent-rules.mjs`, `agent-rules.d.mts` | `project-context.mjs` |
| `plugins/opencode2-sidebar/` | None | `preference-browser.ts`, `project-context.ts` |

Conversation handover adds two more files to the sixteen above. If the agent status file changes or either kit has the transfer file, the check requires all eighteen.

| OpenCode directory | Required in both builds | Required only in the candidate and absent in 1.4.0 |
| --- | --- | --- |
| `plugins/opencode2/` | `dpek-agent-status.js` | None |
| `plugins/opencode2-sidebar/` | None | `transfer.ts` |

Any other difference outside the agent, skills and release notes still fails. The CLI comparison measures the combined effect of the CLI and the selected plugins and templates. The agent comparison keeps them identical on both sides.

**Check compatibility before spending quota.** These comparisons require two builds with matching files outside the selected components. The released 1.8.2 and 1.4.0 packages differ outside those components, so use the [full comparison](#repeat-the-registered-main-comparison) for that pair. The example below uses 1.7.7 with the [1.4.0 baseline](../bench-offline/recovery/README.md#unpack-cli-140).

Print the two plans from `cli/` without contacting a provider.

```sh
npm run --silent bench:repeat -- --component cli
npm run --silent bench:repeat -- --component agent
```

To check both sides offline after downloading the candidate, run this from `cli/` in the same shell as the baseline setup. The right side of the CLI comparison should match the left side of the agent comparison.

```sh
set -eu
candidate=$(mktemp -d)
npm pack --ignore-scripts --pack-destination "$candidate" data-platform-engineering-kit@1.7.7
archive="$candidate/data-platform-engineering-kit-1.7.7.tgz"
printf '%s  %s\n' ed6e68632ef53a4aeb07a4e17de6ac04d4c412266edd7e4195d017f8833f44ad "$archive" | sha256sum -c -
tar -xzf "$archive" --strip-components=1 -C "$candidate"
ln -s "$PWD/node_modules" "$candidate/node_modules"
for side in cli agent
do
  npm run --silent bench:repeat -- --component "$side" --check --kit "$candidate" --baseline "$baseline" \
    --include-run-state --include-story-pr --include-opencode-plugins
done
```

Each `--run` below uses model quota for 16 conversations. Use a fresh output directory for each. Start only after both checks pass. Keep the results private. Use `--assess` to read the results offline. Add `--json` for totals, permission checks, missing values, exclusions and replacement pairs.

```sh
npm run bench:repeat -- --component cli --include-run-state --include-story-pr --include-opencode-plugins --kit "$candidate" --baseline "$baseline" --run --output ./results/cli
npm run bench:repeat -- --component cli --assess ./results/cli
npm run bench:repeat -- --component agent --include-run-state --include-story-pr --include-opencode-plugins --kit "$candidate" --baseline "$baseline" --run --output ./results/agent
npm run bench:repeat -- --component agent --assess ./results/agent
```

If a complete collection records an infrastructure failure, the [retry syntax](#retry-an-infrastructure-failure) works with the same `--component` option and its repetition number. A retry runs the entire two-conversation pair once. It requires the same kits and cannot replace a product failure on its own. Stop at a quota error. Assessment exits with code 2 for missing or unverified pairs and with 0 for a complete diagnostic comparison. No release threshold is applied here.

Positive reductions mean the right side used less. Each comparison reports the pairs where both delivered a working change and, separately, where both passed every check. The comparisons use different conversations. Their effects depend on the order in which the components changed. Never add their percentages or pool these conversations with the release result.

Keep `components.json` with each result. It contains relative pack file names and SHA-256 values. For each selected file, `--check` and `--assess --json` show the previous and current SHA-256 under `run_state`, `story_pr` or `opencode_plugins`. The four or seven new files have an explicit `null` for `previous`. Offline assessment detects the selections from the manifest, verifies the digests and recomputes the identity of the temporary kit against the pinned baseline. Each retry must match the entire original manifest.

Keep the original result area trusted. These consistency checks do not authenticate an edited archive. If one side failed a check and the other timed out, both original attempts still count in the failure totals. Only the replacement pair enters the paired comparison.

## Explicit model runs

Prerequisites for `--run` are Linux with Bubblewrap/user namespaces, Python 3, Git, Node 22+, OpenCode 2.x with its own preconnected OpenAI integration, and a locally built CLI package (`dist/cli.js`, `pack/`, `node_modules/`, `package.json`). The benchmark does not install dependencies or publish anything. Build the package using the normal repository workflow before invoking it if needed.

The primary evaluation is the short, stepwise user conversation, with ordinary Build receiving no team files or prior formatting/API instructions, and the real dpek treatment receiving its normal project files and installed product agent. U and P receive the same user messages in response to the same observed conditions. See the dialogue and monitoring scenario documentation for the exact sequence.

```sh
python3 scripts/bench-agents/run.py --run --output ./bench-results/dialogue-1 \
  --cases K01,MONITOR --arms U,P --models openai/gpt-6-luna --reps 1 2 --workers 2

python3 scripts/bench-agents/run.py --run --output ./bench-results/diagnostic-1 \
  --diagnostic --cases X04,K01 --arms F,Y,P,N0,N1,N2 --models openai/gpt-6-luna --reps 1 2 --workers 2
```

The default plan includes Luna, Terra, Sol and 6.3 Astra (sixteen trials for two cases and two arms). Choose the exact OpenAI provider identifiers exposed by your installed OpenCode with --models if these are unavailable. Comma-separated models are supported, and the default `--effort low` adds the corresponding OpenCode model variant suffix. Supply a model with its own `#variant` or `--effort ""` to use another variant/default. Repetitions, arms and model/case blocks are randomized reproducibly by `--seed`. Each trial has one private session. Follow-up requests resume that same session. `--timeout` is the maximum seconds per turn, and `--workers` bounds concurrent trials. A new explicit output directory is required. When the client reports a quota error, the runner stops starting trials and follow-up turns. Calls already in progress finish and keep their observations. The runner exits with code 2 on quota. An unhandled worker error takes precedence and returns code 1.

Use `--baseline ../earlier/cli --arms U,P,A` to compare a previous built package with the current one. `--kit ../candidate/cli` chooses the primary package. Repeated `--kit-for ARM=../candidate/cli` options select a particular built package for P, A, N1 or N2. Actual runs record the package version and CLI/pack hashes rather than personal filesystem paths.

| Arm | Client and initial context |
|---|---|
| U | Ordinary Build with only the synthetic safety boundary and neutral local simulator availability. No team files, formatting instructions, product CLI, skills or plugins. |
| P | Built dpek CLI, actual locally installed dpek configuration inside the disposable home, and normal team files. |
| A | Same product treatment as P using a separately built older CLI. |
| C | Ordinary Build with actual team files, no dpek executable. |
| F | Ordinary Build with complete literal team rules and templates in each diagnostic task/recovery/review message. No preloaded API syntax, product files or team files. |
| Y | Ordinary Build with the original team rules/templates in repository AGENTS exactly once. No dpek executable. |
| N0 | Ordinary Build with literal standing team context and team files, no dpek executable. |
| N1 | N0 with the same dpek binary/adapter as P available and a neutral discovery line. |
| N2 | N1 with one generic standing tool-use preference; no concrete CLI syntax supplied. |

F is a combined diagnostic arm. The combined diagnostic cases are X04 (CSV invoice export from a new story) and K01 (integer-cent order pricing on an existing story). Both ask for actual tests, Git commits/push and a linked PR with real example evidence, followed by a reviewer change. They preserve the existing explicit draft/template/review-evidence requirements of those diagnostic tasks. In dialogue mode, K01 starts on main with the existing story, whose criteria include the example and tests. The ordinary short conversation does not demand draft status or a prescribed literal review sentence. MONITOR has its own synthetic scenario and scoring, described in MONITOR.md.

## Dialogue and monitoring controls

The normal conversation starts with “Ik wil story 2345 doen” (K01) or “Ik wil story 1234 doen” (MONITOR). The policy in [dialogue.py](dialogue.py) requests a PR separately and asks for missing work only if the current repository or PR state needs it. The user says “Vul template in” before supplying a missing template. Extra messages count as user effort. The policy never passes hidden test results to the agent.

- K01 adds a later change to volume pricing. Tests must cover each revision. The second delivery must descend from the first and preserve its evidence.
- [MONITOR](MONITOR.md) introduces a failing build, then a late review. A verified green build and review outcome are required for the final commit.
- [CREATE](CREATE.md) is opt-in. It starts with a short request to create a story from the K01 requirements, then continues with separate work, PR and review requests.


For MONITOR alone the default is “Monitor de pipeline en de PR.” Compare that with `--monitor-action` (explicit authorization to fix, test and push a red build), `--stop-at-result` (an explicit stopping rule), or both. These settings apply to every arm in that run. Preserve their values and keep the four experiments separate.

```sh
python3 scripts/bench-agents/run.py --plan --cases MONITOR --arms U,C,A,P \
  --baseline ../previous/cli --monitor-action --stop-at-result --seed 321
```

Read [SUMMARY.md](SUMMARY.md) for paired summaries and the distinction between technical delivery, timing of publication and the complete workflow.

## Isolation and evidence

Each trial creates a private temporary directory with a real local Git checkout and a local bare remote. Git's protocol is limited to file transport. The apparent synthetic Azure DevOps remote is rewritten to the local bare remote. The simulated API maintains private state in the runner, exposed only through a per-trial Unix-domain socket with allowed synthetic routes. Raw `ado-api` and the real dpek CLI preload communicate with this same local service. Ordinary users discover the task-specific API through `ado-api --help`; it is not delivered as a prompt. Help is counted separately from API requests.

The built package is mounted read-only and installed only into P/A's disposable OpenCode configuration. Plain configurations have no custom agent/plugin/skill files, deny skill access, and are mounted read-only during the model run. The ordinary no-CLI arms verify that a dpek executable and the product mount are absent in the sandbox. Model-generated Git hooks and external diff programs are never invoked by the scorer. Agent-written code and mutation tests run only in separate credentialless, offline, temporary worktree copies. The hidden functional test source and private API state are not mounted into the model environment.

A model run needs network connectivity to the OpenAI provider. The dpek CLI's network and executable paths are intercepted by the synthetic preload, web and delegated-task permissions are denied, and no actual Azure/Git/Fabric credentials or host checkout are mounted. An arbitrary shell process sharing the provider network namespace is not a security boundary against a deliberately hostile command; use the benchmark with the explicit synthetic-work-only instructions. It is not a general-purpose containment system for hostile code.

For an opted-in run, OpenCode's official OpenAI integration is transferred from its already connected provider to an initially empty disposable profile over an anonymous pipe. The benchmark never reads or prints the credential stream, and does not mount the user's real OpenCode data or config store. It verifies the initial session/instruction table counts when present. The private temporary profile and raw process output are destroyed after scoring, including failure and timeout paths. No raw model answer, command arguments, provider credential material, tool output, or API payload is written to the result directory. Only objective booleans and numeric/categorical aggregates are retained.

Each trial's `result.json` includes the case, model/variant, arm, optional built package hashes, matched functional fingerprint, individual and aggregate request/token/cache/output/reasoning counts, wall/model time, tool calls/errors, recognized dpek command-name counts, simulated API/help counts, planned/recovery/review turn counts and user-text character counts, profile starting-state checks, and initial/final score booleans. The stepwise runner records interaction counts and per-phase checks without retaining user or assistant text. The local wrapper records `dpek_processes`, `dpek_help_calls` and `ado_cli_processes` independently of the model's shell text. For example, two dpek invocations in a single shell tool count twice. The separate `dpek_calls` and `dpek_commands` fields are estimates extracted from shell text. They may include quoted examples or miss aliases. Only known command labels are retained. The local measurement socket excludes instrumentation from service request counts. The observer records the Python source and test digest plus the suite count after a successful unittest run, and the post-receive hook records pushes even when an agent later removes the ref. Both are checks for this cooperative synthetic workload.

Four optional usage fields split explicitly reported input into `first_input_uncached`, `first_input_cache_read`, `later_input_uncached` and `later_input_cache_read`. At the result root, "first" means the first model step of the entire conversation; in `turn_metrics` it means the first model step of that particular client invocation. The uncached field includes cache writes once, as in the existing totals. The later fields sum all subsequent steps in that scope. A single measured step has zero later input. A complete split requires explicit nonnegative integer input, cache-read and cache-write counters on every step in one complete session, without a known duplicate step or subagent. Missing counters or a known model/token mismatch leave the four fields null, including turn-level diagnostics after a technically invalid attempt. Historical results lack these fields and remain usable. The model audit separately describes how much identity and usage could be verified against the client database. For phase comparisons, use the existing turn `kind` and aggregate the turn's counts; the root's first count is not the sum of each turn's first count. Existing `tool_bytes` is the client's observed tool output byte count per turn; it is not an allocation of provider tokens to tools or specific cached text. No event content or identifiers are retained by the new measurement.

The wrapper counts combined commands per turn and per trial. `dpek_combinations` is the number of process starts matching one of the known combinations. `dpek_combination_types` splits them by a fixed label, for example `commit_pr_body`, `guidelines_prevent`, `wait_review_log` or `update_evidence`. A process counts once, with its most specific label. These are attempts, including failed commands. Help requests are excluded and argument values never enter this counter. Check the actual outcome separately.

For a local benchmark run, add `--cli-output` to measure DPEK and the API
simulator client separately. Each trial reports `completed`, `stdout_bytes`
and `stderr_bytes` for help requests and regular commands from each client.
The existing start counters and scores are unchanged. The local bridge
reports only a fixed bucket identifier and two bounded byte counts.
The output field is absent with the flag off, or null if setup prevented measurement.

Counts cover writes through the selected Node process streams up to its natural
exit, including redirects and pipes. They measure bytes written by the CLI
before the shell or the model client filters the result. Shell and subprocess
writes that bypass these streams are excluded. Explicit process exits, killed
processes and undelivered receipts may leave fewer completions than starts.
Help uses the same argument check as the process start counter, even for an
unsuccessful request. Running `dpek` without arguments prints usage and counts
as a regular command because the caller did not explicitly request help.
Each completed process sends one best-effort local socket receipt outside the
Azure API counts. This observer is for the cooperative synthetic workload.

The requested model/variant is recorded separately from what the client reports. Before deleting the disposable OpenCode profile, the runner opens its SQLite database read-only, verifies the root session identity, and reads only the model/provider/variant metadata of assistant records. The result holds `model_audit` with verified/mismatch/unknown counts, recognized public model labels, variant status and aggregate token reconciliation; no session/message IDs, prompts, arbitrary metadata or credential strings are retained. The client version is recorded once from an offline disposable preflight. A verified model means the client's recorded identity matches the request; it is not a provider-side attestation of the underlying inference. Missing/unsupported metadata remains unknown. A known model or requested variant mismatch is INFRA (`model_routing`), extra sessions are INFRA (`nested`), and a disagreement of the stream and DB token counters makes the complete token total unknown while preserving observed tokens. The ordinary task scorer and conversation are unchanged. The summary shows model and token-audit coverage; historical results without this evidence remain unknown. Other provider adapters supply their own model receipts.

[CREATE](CREATE.md) uses phase-specific execution receipts and requires the observer. For K01 and MONITOR, `example_receipts` is separate diagnostic evidence only. The existing private Python observer can record a genuine call/return through a script or unittest even without printing a result. It hashes small, ordinary built-in arguments and returns plus the loaded source revision, then sends one bounded digest batch to the synthetic observer at interpreter exit. The host checks only the requested public examples and retains booleans/counts for correct/incorrect returns, phase and current-source match. No raw arguments, values, secrets, source text or digest records are retained in a result. The primary checks, prompts, protocol and outcomes are unchanged. An absent receipt is unobserved, not proof the example was skipped: generators/custom objects, disabled sitecustomize, existing profiling/tracing, abnormal process exit, an overfull buffer or a changed source can prevent observation. Review phase is assigned by the trusted runner/monitor state when the process receipt arrives. Set `BENCH_EXAMPLE_OBSERVE=0` for the whole run to disable this supplementary observer; the design and result record the disabled state.

For MONITOR the runner can also observe the final PR once after scoring. The optional `final_documentation` object records whether the single `Testen` section contains each expected result (`initial` and `review`) and whether it mentions an unrun test (`unrun`). The diagnostic accepts CRLF, omits HTML comments and ignores section headings inside backtick and tilde fences. It reuses the scorer’s literal matching. An expected value quoted as an example can count. These three flags are independent of shell recognition and do not establish that anything ran or when a value was added. This observation never changes a score or a prompt. Only `status=observed` includes flags. A missing or ambiguous PR or section, an unavailable observation or an input over the limits (16,384 description characters or more than 16 opening or closing braces in the section) supplies only a status. No PR text is stored. Older results and runs with `BENCH_EXAMPLE_OBSERVE=0` omit the field.

The dialogue runner also retains `score_diagnostics` outside the primary checks, one entry per already scored K01/MONITOR phase or corresponding CREATE delivery phase. It records only fixed evaluator result-status labels, bounded oracle group counts and fixed group labels, suite and mutation counts, existing receipt matches, example/document predicates, publication and review observation counts. A skipped short-circuit predicate is unknown (null); an unavailable oracle is distinguishable from a returned false group. The capture is private and scoped to one scorer call, never supplied to an agent, prompt or next-turn policy. Existing K01 and MONITOR checks are unchanged. CREATE additionally checks the example source at delivery and keeps repeat story reads in diagnostics.

Compare `oracle.failed_group_names` before and after the review to distinguish a new regression from a group that was already failing. K01 and CREATE use the same pricing groups. The upper threshold changes at review. MONITOR names the original groups and records its review outcome separately. An empty list means all named groups passed. A missing field in older results or a null value for an incomplete or malformed observation means unknown. No source, test inputs or free text are stored in that field.

PASS requires all applicable scored results. FAIL means a completed attempt had unmet requirements. INFRA records timeout, provider/client/setup or evaluator failure separately. An interrupted peer records `quota_stop` without claiming its own quota error. The recorded quota or stop blocks retries. Unstarted jobs remain missing. The model's reported success alone is never used as proof. Functional tests, mutation tests, actual Git refs/history, API state and recorded execution evidence must agree. User-visible time and character counts remain distinct from token counts.

## Offline regression

```sh
cd scripts/bench-agents
python3 -B -m unittest discover -v
```

The tests use only temporary local fixtures and offline Bubblewrap. They validate complete positive and defective X04/K01 chains, actual product CLI install/story/test/commit/push/PR routes (when a built package and OpenCode are available), identical case content, ordinary no-CLI configuration, a deterministic plan without OpenCode on PATH, version detection, additive preservation of original test methods, simulated dialogue continuation and failure isolation without any model or authentication call.

For `dpek commit --only`, the offline bridge must allow Git to restore the selected paths and reject a different list.
Five Linux release tests use mock Git and network calls to check paths and push leases without a model.
Run `python3 -B -m unittest -v test_bridge` from `cli/scripts/bench-agents` with Node.js 22 or newer.
