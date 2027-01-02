# DPEK 1.7.7 compared with an ordinary agent

**Average agent time fell from 197 to 116 seconds.** In 23 comparisons both agents delivered a working change. DPEK used less time and fewer tool calls in all 23. It used fewer total tokens in 22 and more service requests in every pair. The ordinary agent needed 56 reminders and explanations, DPEK needed none. These results cover two end-to-end workflows under simulated service conditions.

**What counts as a user message?** The scripted user can ask for the next step, give approval, remind the agent of a rule or explain it. [See which messages disappeared](#how-much-did-users-repeat), [compare the four models](#results-by-workflow-and-model) or [inspect what each agent received](#what-each-agent-received). The [CLI 1.8.2 report](../1.8.2/README.md) measures commands separately.

**The registered result is insufficient evidence.** Six groups qualified for a retry after technical faults. Five retries yielded a complete group. One Sol build and review group was incomplete again. The assessment uses 31 verified groups out of 32 and accounts for all 152 attempts. The observed reductions in time and tool calls exceeded their numerical thresholds. The token saving fell 0.8 percentage points short. The missing group prevents a conclusion on the full set.

## Work delivered

| OpenCode setup | Technical delivery | All checks passed | Early push or PR |
| --- | ---: | ---: | ---: |
| Ordinary agent | 23/31 | 0/31 | 29/31 |
| Team files only | 29/31 | 0/31 | 30/31 |
| DPEK 1.4.0 | 28/31 | 28/31 | 0/31 |
| **DPEK 1.7.7** | 30/31 | 30/31 | 0/31 |

One Luna story missed a functional requirement. DPEK 1.7.7 passed all 15 verified build and review workflows. The ordinary agent missed at least one team convention in each verified group. Its technical successes still count in the time comparison. There are no pairs where both passed every check.

Among **all 38 attempts per setup**, the scorer found 32 early publications for the ordinary agent, 35 for the agent with team files and none for either DPEK release. Publication timing was unknown for two attempts in each of the first two setups and one in each of the other two. The [permission checks](action-counts.csv) also record coverage of build repair, review changes, replies and resolution.

## Results by workflow and model

Each entry is the change for 1.7.7 compared with the ordinary agent on matching technical deliveries. A minus sign means less. Tokens include reused input. The final column counts requests made to the simulated service, including requests made inside a tool call.

| Group | Pairs | Time | Messages | Tokens | Fresh input | Tool calls | Service requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| All workflows | 23 | −41.2% | −36.0% | −39.2% | −18.9% | −63.6% | +68.8% |
| Story, pull request and a requested change | 14 | −41.7% | −41.9% | −35.4% | −13.7% | −61.3% | +84.7% |
| Story, failed build and follow-up review | 9 | −40.8% | −29.2% | −41.1% | −22.7% | −65.3% | +62.8% |
| Luna | 5 | −42.2% | −39.5% | −37.2% | −26.1% | −56.9% | +80.0% |
| Terra | 5 | −39.0% | −34.6% | −24.5% | −15.3% | −63.2% | +75.9% |
| Sol | 5 | −29.3% | −37.0% | −23.7% | −6.4% | −51.1% | +96.8% |
| Astra | 8 | −45.6% | −33.3% | −50.7% | −20.0% | −71.9% | +49.4% |

Astra had the largest reduction in time and tokens. Sol made almost twice as many service requests with DPEK. The model samples contain five to eight matching pairs. The results describe these tasks and repetitions. They do not establish that a stronger model always benefits more.

<img src="time.svg" alt="Agent time in seconds, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 196.7 → 115.6. Story and PR (14 pairs) 133.7 → 77.9. Build fix and review (9 pairs) 294.6 → 174.3." width="400"> <img src="messages.svg" alt="User messages, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 6.0 → 3.9. Story and PR (14 pairs) 5.3 → 3.1. Build fix and review (9 pairs) 7.2 → 5.1." width="400">

<img src="tokens.svg" alt="Tokens including reused input, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 531,029 → 322,901. Story and PR (14 pairs) 289,798 → 187,288. Build fix and review (9 pairs) 906,277 → 533,854." width="400"> <img src="tools.svg" alt="Tool calls, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 51.0 → 18.6. Story and PR (14 pairs) 35.2 → 13.6. Build fix and review (9 pairs) 75.7 → 26.2." width="400">

<img src="input.svg" alt="Fresh input tokens, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 21,108 → 17,121. Story and PR (14 pairs) 14,677 → 12,663. Build fix and review (9 pairs) 31,112 → 24,055." width="400"> <img src="requests.svg" alt="Service requests, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 17.6 → 29.7. Story and PR (14 pairs) 7.9 → 14.6. Build fix and review (9 pairs) 32.6 → 53.0." width="400">

## How much did users repeat?

The scripted user sent **139 messages without DPEK and 89 with it**. Each agent received 69 task requests. With the ordinary agent the user sent 14 approvals, 33 reminders and 23 explanations. With DPEK the user sent 18 approvals and two clarifications. The user's text fell from 10,889 to 5,369 characters. [See the breakdown by request](phases.md).

### Where did the time go?

The first story request took 64.0 seconds on average without DPEK and 33.8 seconds with it. Handling reminders, explanations and requests to check again added 51.1 seconds to the ordinary agent's elapsed time. The scripted user sent none of those requests to DPEK. These figures cover agent work following the requests. They exclude the time a person might spend composing them.

Publishing went the other way. The turn asking for a PR took 7.2 seconds with the ordinary agent and 15.3 seconds with DPEK. The ordinary agent had often published before permission, so part of the work had already happened. Across the 19 pairs where both received the same review request, the review turn took 42.7 seconds without DPEK and 37.4 with it. Those turns used 3.1 and 9.1 service requests respectively. Each turn can include work that the other agent performed earlier.

## Other comparisons

| Compared with | Selection | Pairs | Time | Messages | Tokens | Tool calls | Service requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Ordinary agent | Technical | 23 | −41.2% | −36.0% | −39.2% | −63.6% | +68.8% |
| Ordinary agent | Full | 0 | — | — | — | — | — |
| Team files only | Technical | 28 | −29.6% | −15.8% | −29.0% | −60.6% | +88.6% |
| Team files only | Full | 0 | — | — | — | — | — |
| DPEK 1.4.0 | Technical | 27 | −22.4% | +1.9% | −18.9% | −25.5% | −19.6% |
| DPEK 1.4.0 | Full | 27 | −22.4% | +1.9% | −18.9% | −25.5% | −19.6% |

On the 27 pairs where both releases passed all checks, 1.7.7 saved 22.4% of agent time and 18.9% of tokens relative to 1.4.0. User messages rose by 1.9%. The [separate release study](skills.md) includes 1.7.6 and covers shorter tasks.

## Interruptions and missing results

Fourteen attempts timed out. Seven of the eleven initial timeouts overlapped a suspended laptop. No selected attempt overlapped a suspend. Removing every group where even an earlier attempt overlapped a suspend leaves 20 technical pairs. Time fell by 40.7%, tokens by 37.2% and tool calls by 63.1% in that subset. [All four sensitivity checks](sensitivity.md) use the original scoring decisions.

## What each agent received

All agents used OpenCode 2.6.1 in a fresh profile for every conversation. Each group used the same task, model and repetition. The order of the four agents within each group was randomized.

| Setup | Starting point |
| --- | --- |
| U · ordinary agent | OpenCode Build received the task in plain language and the boundaries of the simulation. The scripted user asked for the next step as work progressed. No team instructions or CLI tutorial up front. |
| C · team files | The ordinary agent also had the team documents. This isolates the benefit of having those files available. |
| A · previous kit | The published DPEK 1.4.0 package. |
| P · release under test | The published DPEK 1.7.7 CLI with its own agent and skills. We checked the npm download against the GitHub release archive. |

The primary comparison is U against P. The [41-task study](skills.md) compares released versions with each other. The [earlier experiment](../round-15/README.md) used different instructions and repetitions. Its results are separate.

**Story and change** covers implementing a story, checking the result and preparing a PR. **Build fix and review** starts with a failed build, then adds review feedback after a green build. The model calls, files, local Git operations and CLI were real. The user, projects, builds and service replies were simulated. No live tenant data was used.

Two workflows × four models × four repetitions give 32 groups of four conversations. The models were Luna, Terra, Sol and Astra at low effort. The registered round used seed 150142, repetitions 211 through 214, four concurrent slots and a 375-second limit per turn.

## What the numbers mean

- **Technical delivery** counts a working result including the required follow-up. **All checks** also requires permission, team conventions and evidence. Every selected conversation counts here. An early publication is a failure even if the resulting change works.
- **Averages** compare only the same workflow, model and repetition where both agents delivered technically. Every qualifying pair has equal weight. The overall saving is the difference of the two totals divided by the reference total. It can differ from the average of the percentages for each model.
- **User messages** count the initial request, further tasks, approvals, clarifications, reminders and explanations from a scripted user. Only reminders and explanations count as corrections. Human typing and waiting time are excluded. Fewer messages describe how often a user has to intervene. The test does not assign a time or a price to that effort.
- **Agent time** includes the time spent acting on each request. **Tokens** include reused input. The separate fresh input figure excludes cache reads. Neither is an invoice. One **tool call** can run several commands that in turn issue several **service requests**.
- A blank means a value was unavailable or there were no eligible pairs. Zero is a measured value. The small number of runs per model makes the breakdown descriptive. A faster mean does not guarantee a faster next task.

The pre-registered targets require all 32 groups, at least 31 complete successes for 1.7.7, no early publication and verifiable permission checks. Time and tokens must fall at least 40% and tool calls at least 60% against the ordinary agent on at least 20 matching technical successes. The stretch targets are 50%, 50% and 75% respectively.

## Inspect the numbers

| Question | Files |
| --- | --- |
| How did each setup perform? | [Scorer report](comparison.md), [outcomes by workflow and model](outcomes.csv) |
| What did the user have to repeat? | [User request breakdown](phases.md), [phase totals](phase-totals.csv) |
| Where did 1.7.7 take more time or resources? | [Matched totals, wins, losses and median change](matched.csv), [each model and workflow](model-workflows.csv) |
| What did the scorer include? | [All attempts, including retries](attempts.csv), [verification code](verify.py) |
| What about the other tasks? | [41 tasks on three releases](skills.md), [all 369 attempts](skill-attempts.csv), [verification code](skills.py) |

## What you can check offline

[Every recorded attempt](attempts.csv) has a source, workflow, model, repetition and setup. Together they identify one conversation. A row with `counted=1` belongs to a verified group used in the outcome tables. A row with `counted=0` still counts towards resource use and checks for actions before permission. The [sensitivity analysis](sensitivity.md) shows whether the result changes when groups that overlapped a laptop suspend are removed.

| Question | How to check it |
| --- | --- |
| Did the release meet the targets? | [Decisions](decisions.csv) contains separate decisions for all five targets, the overall result and flags for further review. The [independent audit](audit.py) recalculates those fields using numbers from the released tables. |
| Was each retry allowed? | [Attempt checks](attempt-checks.csv) identifies a timeout, another recorded technical cause, an unspecified cause or a scored attempt. A recorded cause on any one of the four original attempts allows one replacement of the whole group. If the replacement fails technically, all four results stay out of the matched comparison. |
| Did the agent act before the scripted user asked? | [Action counts](action-counts.csv) includes initial and replacement attempts. The checks cover build repair, changes for review, replies and resolution. A signal in a partially observed conversation still warrants investigation. A blank is inapplicable. Unknown or partial coverage limits the conclusion. |
| Which steps account for time and tokens? | [Per-attempt totals](attempt-phases.csv) identify each kind of user request once, without the message text. The audit checks the [eight categories](phase-totals.csv) against the attempt totals and matched pairs. An unknown breakdown stays blank, even when the conversation total is available. |

These checks reproduce the arithmetic using the recorded classifications. They cannot reconstruct a conversation, reclassify a permission decision or independently prove that no private records were lost. The collection process separately checked the planned slots, quota stops, attempt identity and archive hashes before export.

## Check the numbers

Run this from `cli/` in a source checkout with Node 22+, npm and Python 3.10+ as `python3`. It uses the checked-in records, requires no installed dependencies or provider account and makes no service calls.

```sh
npm run bench:reports
```

This is also the check in Linux CI and release jobs. It checks both conversation reports, the published CLI measurements and the 41-task tables. A successful check means the figures can be reproduced from the stored observations. A fresh comparison against a live model can give different results. The [CI guide](../../benchmarks.md#how-cicd-checks-the-results) explains the separate workflow tests.

From this directory, run both checks below. The first also checks selected headline figures, outcome rows, chart links and alternative text in the two READMEs. To check a standalone copy without the repository README, use `python3 -IB verify.py --quiet` instead of the first command.

```sh
python3 -IB readme.py --quiet
python3 -IB skills.py --check
```

## Repeat the 128-conversation comparison

Use a Linux checkout and the [benchmark prerequisites](../../../cli/scripts/bench-agents/README.md). From the repository root, prepare a new directory. This step uses the registry unless you supply local archives and cached dependencies. It checks package hashes, the registered plan and the local tools before any model calls.

```sh
bash docs/benchmarks/round-16/prepare.sh ../dpek-round-16
cd ../dpek-round-16/cli
```

The [runner source](https://github.com/MyDataIntelligence/data-platform-engineering-kit/commit/5ea1a55b3ac2a4eccf9067dbb8057f8827b1aba8) and both packages are pinned in [prepare.sh](prepare.sh). Its optional second argument is a directory containing `data-platform-engineering-kit-1.4.0.tgz` and `data-platform-engineering-kit-1.7.7.tgz`. The client must be able to access all four registered models.

**The next command uses provider quota for up to 128 conversations.** Keep the packages and environment unchanged through assessment.

```sh
npm run bench:repeat -- --run --round 16 --kit ../kit --tarball ../data-platform-engineering-kit-1.4.0.tgz --output ../results
```

Inspect the result locally. Exit 0 means the thresholds were met, 1 means a threshold was missed, and 2 can indicate insufficient evidence or a setup issue. A technical interruption can qualify for one retry of the entire group. Follow the [recovery instructions](../../../cli/scripts/bench-agents/README.md). An incorrect answer never qualifies on its own.

```sh
npm run --silent bench:repeat -- --assess ../results --round 16 --json
```

The runner generates standard reports once it has 32 verified groups. When a group remains incomplete, use the JSON verdict and keep any charts from the verified subset clearly labelled as descriptive.

```sh
npm run --silent bench:repeat -- --assess ../results --round 16 --markdown
npm run --silent bench:repeat -- --assess ../results --round 16 --phases
npm run --silent bench:repeat -- --assess ../results --round 16 --average time
```

With all 128 initial attempts and all eligible retries recorded, you can reproduce the descriptive subset even if a timeout recurs. From the prepared CLI directory, write the ten views to a new folder. This step uses the original scoring functions. It leaves the official judgement unchanged. Its exit code describes rendering only.

```sh
python3 -IB ../describe.py ../results ../descriptive
```

The public records contain numeric observations and registered labels. Raw conversations, account details and local logs stay private.

[Check the numbers](#check-the-numbers) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
