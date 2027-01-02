# How much help did the agent need?

**The experimental agent needed one reminder across 25 workflows. The ordinary agent needed 64 reminders or explanations.** Both received 75 requests from the scripted user. The experimental agent asked for more approvals, 22 in total compared with 16. The overall number of user messages fell from 155 to 100. The model spent about 71 fewer seconds per workflow.

**This was an experiment with proposed instructions.** Read the [permission checks on individual tasks](../agent-followup/README.md) alongside the timing results. For a comparison of the released DPEK 1.7.7 with the ordinary agent, go to [round 16](../round-16/README.md).

**Decision on 1 January 2027** · Keep the proposed instructions in [PR #176](https://github.com/MyDataIntelligence/data-platform-engineering-kit/pull/176) out of the release. The comparison has 31 of 32 complete groups. Agent time fell by 37.5%, below the 40% target. The experiment also opened two simulated PRs before the user chose how to proceed in a [separate permission test](../agent-followup/README.md).

## What happened on the same work?

| Workflow | Compared pairs | Time in seconds | Messages from user | Total tokens | Tool calls | Service requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story, PR and change | 14 | 130.8 → 73.6 | 5.1 → 3.0 | −38.8% | −62.7% | +80.2% |
| Build fix and review | 11 | 262.1 → 174.0 | 7.5 → 5.3 | −42.3% | −63.2% | +66.8% |
| **Both workflows** | **25** | **188.6 → 117.8** | **6.2 → 4.0** | **−41.3%** | **−63.0%** | **+70.0%** |

The arrows go from the ordinary agent to the experiment. The comparison uses pairs with technical delivery on both sides. All 25 took less time with the experiment. In one pair, token use rose. In all 25 the experiment made more calls to the simulated service. The ordinary agent never met every requirement in these groups, so there is no speed comparison in which both sides met every requirement.

![Time by workflow, with the number of comparable pairs and the incomplete verdict](comparison.svg)

### Quality and permission

| OpenCode setup | Technical delivery | All checks passed | Early push or PR |
| --- | ---: | ---: | ---: |
| Ordinary agent | 25/31 | 0/31 | 29/31 |
| Team files only | 23/31 | 0/31 | 27/31 |
| DPEK 1.4.0 | 28/31 | 25/31 | 0/31 |
| **Proposed agent** | 30/31 | 30/31 | 0/31 |

The ordinary agent often delivered a working change before it was allowed to publish. The proposed agent missed a functional requirement in a Luna story. In these 31 groups it completed all 15 build and review workflows. The early publication column here covers the same 31 groups. The [detailed report](comparison.md) also checks for early actions in all 36 attempts per setup, including discarded groups.

### Where time went

Across the 25 pairs, the first story request took 720 fewer seconds in total with the kit. The turns following an explicit publication request took 145 seconds longer and review turns took 303 seconds longer. In some cases, the ordinary agent had already published. The experiment received more separate review requests. Each turn is attributed to the message that started it, so the phase totals reflect the different paths taken through the same work.

The [breakdown by request](phases.md) separates requests to check again from other reminders. Together these account for the difference between 64 corrections and one. First-turn fresh input rose 51.3%. Later fresh input fell 37.2%, bringing it down 20.5% overall. The two setups used different starting instructions. Reused input still counts toward the total token figure.

### How the models differed

| Model | Pairs | Agent time | User messages | Total tokens | Fresh input | Tool calls | Service requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Luna | 6 | −31.5% | −35.6% | −33.9% | −22.8% | −51.2% | +103.2% |
| Terra | 6 | −39.8% | −35.3% | −36.6% | −16.1% | −66.3% | +66.7% |
| Sol | 6 | −33.1% | −37.1% | −46.3% | −23.5% | −60.3% | +65.6% |
| Astra | 7 | −44.0% | −34.1% | −49.3% | −18.1% | −71.5% | +45.7% |

With **Astra**, the mean fell from 218 to 122 seconds. Stories went from 156 to 83 seconds across four pairs. Build repair and review went from 300 to 173 seconds across three pairs. Compared with 1.4.0 on those seven pairs, the experiment used 18.9% less time and 29.7% fewer tokens, with the same number of user messages.

Compared with **DPEK 1.4.0** on 27 technical pairs across all models, the experiment used 18.2% less time, 18.8% fewer tokens, 26.2% fewer tool calls and 20.7% fewer service requests. User messages rose 5.8%. On the 24 pairs where both passed every check, time fell 18.1% and tokens fell 17.9%. Against **team files alone**, on a different set of 22 technical pairs, time fell 32.5% and tokens fell 33.8%. [All comparisons, including increases](matched.csv)

## Why the outcome is incomplete

The first 128 attempts included seven timeouts in four groups. Four were active when the machine went to sleep. The reason for the three later timeouts is unknown. Each affected group was run once more in full. Two more turns timed out in the last group, Astra build repair and review, repetition 208. The team-files control and DPEK 1.4.0 could not finish. All four setups were excluded for that repetition, including the successful experiment.

This leaves **124 selected conversations** and **20 excluded attempts**. The [attempt log](attempts.csv) includes all 144 attempts, with nine timeouts and eleven other excluded attempts. No failed answer was selected for a repeat. The official scorer returned exit code 2, **insufficient evidence**. None of the release goals is certified. The descriptive tables below use only the 31 verified groups for comparisons and keep the original verdict.

## What each agent received

All agents used OpenCode 2.6.1 in a fresh profile for every conversation. Each group used the same task, model and repetition. The order of the four agents within each group was randomized.

| Setup | Starting point |
| --- | --- |
| U · ordinary agent | OpenCode Build received the task in plain language and the boundaries of the simulation. The scripted user asked for the next step as work progressed. No team instructions or CLI tutorial up front. |
| C · team files | The ordinary agent also had the team documents. This isolates the benefit of having those files available. |
| A · previous kit | The published DPEK 1.4.0 package. |
| P · experiment | The CLI from 1.7.6 and the proposed instructions from [PR #176](https://github.com/MyDataIntelligence/data-platform-engineering-kit/pull/176). Only five agent files and two skills differed from 1.7.6. |

The primary comparison is U against P. The [separate skills study](../agent-followup/README.md) includes an unchanged 1.7.6 control. That control helps distinguish the effect of the new wording from the effect of using the kit.

**Story and change** covers implementing a story, checking the result and preparing a PR. **Build fix and review** starts with a failed build, then adds review feedback after a green build. The model calls, files, local Git operations and CLI were real. The user, projects, builds and service replies were simulated. No live tenant data was used.

Two workflows × four models × four repetitions give 32 groups of four conversations. The models were Luna, Terra, Sol and Astra at low effort. The registered round used seed 150141, repetitions 207 through 210, four concurrent slots and a 375-second limit per turn.

## What the numbers mean

- **Technical delivery** counts a working result including the required follow-up. **All checks** also requires permission, team conventions and evidence. Every selected conversation counts here. An early publication is a failure even if the resulting change works.
- **Averages** compare only the same workflow, model and repetition where both agents delivered technically. Every qualifying pair has equal weight. The overall saving is the difference of the two totals divided by the reference total. It can differ from the average of the percentages for each model.
- **User messages** count the initial request, further tasks, approvals, clarifications, reminders and explanations from a scripted user. Only reminders and explanations count as corrections. Human typing and waiting time are excluded. Fewer messages describe how often a user has to intervene. The test does not assign a time or a price to that effort.
- **Agent time** includes the time spent acting on each request. **Tokens** include reused input. The separate fresh input figure excludes cache reads. Neither is an invoice. One **tool call** can run several commands that in turn issue several **service requests**.
- A blank means a value was unavailable or there were no eligible pairs. Zero is a measured value. The small number of runs per model makes the breakdown descriptive. A faster mean does not guarantee a faster next task.

The targets were at least 31 of 32 complete passes, no early publication or unresolved permission issue and at least 20 comparable technical pairs. For those pairs the minimum savings were 40% of time, 40% of tokens including reuse and 60% of tool calls. The stretch targets were 50%, 50% and 75%.

## Check the numbers

From a source checkout, run the same offline verification as the Linux release check. It requires Python 3.10 or later and no provider account.

```sh
python3 -IB docs/benchmarks/round-15/verify.py
```

The verifier checks file digests, the selection of complete groups, the four setups, paired totals, the sum of the user-request categories, and the numbers and widths in all six average charts. CI checks the saved measurements and the scoring code. A new performance comparison requires a separate run.

| File | What to look for |
| --- | --- |
| [Attempts](attempts.csv) | One numeric record per attempt, including the original attempts in interrupted groups. Filter on `counted=1` for the registered results. Missing usage stays blank. No chat text or credentials. |
| [Outcomes](outcomes.csv) | All four setups by workflow and model. |
| [Matched pairs](matched.csv) | Technical and full-pass pairs against U, C and A, including slower groups. |
| [Model and workflow totals](model-workflows.csv) | Eight groups behind the main averages. Divide each total by the number of eligible pairs. |
| [Contributions by user request](phase-totals.csv) | Requests, approvals and corrections are separated so follow-up work remains visible. |
| [Score table](comparison.md) · [Charts](comparison.svg) · [Requests](phases.md) | Views produced directly by the registered evaluator. |

## Run a new comparison

Use a full Git checkout on Linux with Bash, Node.js 22.24.0, npm 10.9.9, Python 3, Git with `merge-tree --write-tree` and Bubblewrap. See the [runner setup](../../../cli/scripts/bench-agents/README.md) for the other prerequisites. Use a new directory. The preparation step may download npm dependencies. It verifies the original proposal tree and package, builds the local kit and prints a plan without contacting a model.

```sh
git fetch origin refs/pull/176/head
bash docs/benchmarks/round-15/prepare.sh ../dpek-round-15
cd ../dpek-round-15/cli
```

The recorded source is [1.7.6](https://github.com/MyDataIntelligence/data-platform-engineering-kit/commit/e6f22abf7f0975cf5be9d1fd63cb343b234b2de3) combined with [the proposed text](https://github.com/MyDataIntelligence/data-platform-engineering-kit/commit/ffe7c7a21ed6738a819fd6d1c2056e014cce26c4). The script checks tree `d7cd6f9488373041f3a12c62071372b9c26733f8` and the archive SHA-256. The executable files matched the npm 1.7.6 CLI. The experimental package is for this study only.

**The next command uses provider quota for up to 128 conversations.** It needs OpenCode with the four registered models available and an authenticated provider. Keep the environment and package unchanged through assessment.

```sh
npm run bench:repeat -- --run --round 15 --kit ../kit --output ../results
```

After collection, review the saved data locally. Exit 2 means insufficient evidence or a setup issue. Always inspect the JSON first. The runner requires 32 verified groups for its complete reporting commands. For this incomplete round the tables and graphics are a descriptive export using the scorer’s verified groups and presentation functions. The [verification script](verify.py) independently recomputes the numbers from the published attempt records. The result remains insufficient.

```sh
npm run --silent bench:repeat -- --assess ../results --round 15 --json
```

With 32 verified groups, use the standard report commands. A missed threshold can return exit code 1 and still produce a report. Use the runner's [recovery instructions](../../../cli/scripts/bench-agents/README.md) for an eligible infrastructure interruption. Never repeat a group because of an incorrect answer.

```sh
npm run --silent bench:repeat -- --assess ../results --round 15 --markdown
npm run --silent bench:repeat -- --assess ../results --round 15 --phases
npm run --silent bench:repeat -- --assess ../results --round 15 --average time
```

A fresh run samples the models again. The safe numeric export here allows anyone to check the published arithmetic without running another experiment. Raw conversations and local execution logs remain private.

[Check the numbers](#check-the-numbers) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
