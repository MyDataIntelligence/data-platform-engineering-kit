# Benchmarking the CLI and the agent

A completed change has to survive more than a successful command. These two suites measure different parts of the work. Run both from a source checkout. Neither suite is part of the installed command or a background service.

| Question | Suite | Evidence |
| --- | --- | --- |
| Can one command replace several without repeating a write or skipping a test? | [Offline CLI](../cli/scripts/bench-offline/README.md) | Real Git history, test runs, draft contents, API calls and process launches |
| Does the agent finish with brief user requests, including feedback after a green build? | [Agent conversations](../cli/scripts/bench-agents/README.md) | Final files and tests, published commit, story, PR, build and review state, messages, tools and tokens |

## Run without a provider

From the repository root, install the development dependencies and build once. The first benchmark runs entirely locally. The second command prints a randomized plan without contacting a model.

```sh
cd cli
npm ci
npm run build
npm run bench
npm run bench:agents -- --plan
```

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

All remote service responses are simulated. The source edits, Git operations, tests and opted-in model calls are real. Results from these fixtures cannot establish production build latency, external approval times or correctness against a live tenant.
