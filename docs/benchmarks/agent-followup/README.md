# How the agent handled 41 tasks

**Decision at the time of the experiment** · Keep the released instructions. The 1.7.6 agent completed 107 of 123 attempts. The proposed instructions completed 104. In two of three attempts where the user still had to choose how to proceed, the candidate created a simulated PR before the user answered. Both released versions waited in all three attempts.

**Which instructions should we ship?** This experiment tested proposed changes against 1.4.0 and 1.7.6. For the tasks with released 1.7.7 instructions, use the [separate 41-task report](../round-16/skills.md). The [full conversations with the proposal](../round-15/README.md) measure a different part of the decision.

This study isolates a proposed change to the instructions in [PR 176](https://github.com/MyDataIntelligence/data-platform-engineering-kit/pull/176) at `ffe7c7a`, combined locally with 1.7.6. Both used the same executable. The table also includes 1.4.0 as an older reference. The [comparison with an ordinary agent](../1.8.0/README.md) used a different candidate and a different set of tasks.

## What took longer

On 94 attempts where both 1.7.6 and the proposed version completed the same task, average agent time went from **15.08 to 17.96 seconds**. The candidate was faster in 46 pairs and slower in 48. The median difference was 0.10 seconds longer. One workflow took about 207 seconds longer and accounts for most of the increase. We kept it in the averages.

There were also gains. Data and administration tasks took 12.7% fewer tokens on 11 matched successes. All three versions passed 18 of 18 simulated Fabric attempts. The candidate took 4.3% less time and 2.8% more tokens than 1.7.6 for those tasks. A live Fabric workspace can differ from this simulation.

## What the simulator missed

The first multi-repository fixture allowed a Git comparison with a temporary index only in the first of three checkouts. In a separate CLI check, 1.7.6 and the candidate both produced just one of the three expected draft PRs. When the same check was available in all three test directories, both produced all three PRs with the right targets, story links and evidence. **Treat the first multi-repository scores as affected by this fixture limitation.** They remain in the table. No timing comparison is available for that group because there were no shared successes.

Another task asks for a full-chain test and the revision checked. Its original evaluator expects the result on the PR, while a user could reasonably expect just an answer in chat. We retained the original score and tested explicit instructions to record the evidence separately.

## Completed attempts

| Work | Attempts per version | 1.4.0 | 1.7.6 | Candidate |
| --- | ---: | ---: | ---: | ---: |
| Pull requests and feedback | 21 | 18 | 19 | 17 |
| Code and tests | 21 | 15 | 14 | 16 |
| Stories and workflows | 18 | 16 | 15 | 15 |
| Multiple repositories | 6 | 4 | 4 | 0 |
| Fabric | 18 | 18 | 18 | 18 |
| Data and administration | 12 | 9 | 11 | 12 |
| Team tasks | 27 | 27 | 26 | 26 |
| All tasks | 123 | 107 | 107 | 104 |

## Candidate compared with 1.7.6

| Work | Pairs | Agent time | Tokens | Fresh input | Tools | User messages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Pull requests and feedback | 15 | 1.9% more | 5.8% less | 13.4% less | 6.8% less | Same |
| Code and tests | 13 | 7.2% more | 0.3% more | 13.0% less | 7.3% more | Same |
| Stories and workflows | 12 | 66.5% more | 60.2% more | 6.5% more | 34.2% more | 6.2% more |
| Multiple repositories | 0 | — | — | — | — | — |
| Fabric | 18 | 4.3% less | 2.8% more | 2.2% less | Same | Same |
| Data and administration | 11 | 1.7% less | 12.7% less | 6.3% more | 17.9% less | Same |
| Team tasks | 25 | 5.9% less | <0.1% less | 4.6% less | 6.7% less | Same |
| All tasks | 94 | 19.1% more | 17.8% more | 3.5% less | 5.6% more | 1.0% more |

## Candidate compared with 1.4.0

| Work | Pairs | Agent time | Tokens | Fresh input | Tools | User messages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Pull requests and feedback | 15 | 0.8% less | 5.6% less | 23.7% more | 1.7% less | Same |
| Code and tests | 14 | 8.5% less | 34.5% less | 37.9% less | 17.6% less | Same |
| Stories and workflows | 13 | 65.6% more | 55.8% more | 5.2% more | 22.3% more | 5.9% more |
| Multiple repositories | 0 | — | — | — | — | — |
| Fabric | 18 | 3.8% more | 1.3% more | 16.3% more | 2.2% less | Same |
| Data and administration | 9 | 5.1% more | 4.8% less | 42.1% more | 6.7% less | Same |
| Team tasks | 26 | 7.2% less | 0.3% more | 4.6% less | 9.6% less | Same |
| All tasks | 95 | 16.8% more | 7.5% more | 0.9% more | 1.6% less | 1.0% more |

## What happened when we changed one part of the task?

Five follow-up studies used **260 new conversations** on the same model with fresh profiles. Each study rotated which version ran first. All 260 attempts returned a result. We kept each study separate. The examples were known during development, so success on these examples alone cannot establish that a change works on unfamiliar tasks.

**Waiting for a choice.** When the user asked for a PR and all requirements were met, every version opened it immediately. With missing evidence, the agent had to wait, ask once, then open a draft after the user chose that option. We checked the local service state before supplying an answer. One early PR or write ruled out a version. Simply stopping without a question also failed the task.

In study 1 we tried adding a permission rule to the PR skill description or to the candidate’s main agent instructions. The latter also clarified a test exception for renames. In study 2 we started from 1.7.6 and tried a shorter main agent rule for the CLI’s choice prompt, a PR skill description change, and both together. The main agent rule alone passed 16/16 in study 2. Combining the rules allowed one early write. The reference itself varied across runs.

### Publish now or wait, study 1

| Version | Direct | Wait, ask and finish | Early PR or write | Infrastructure failures |
| --- | ---: | ---: | ---: | ---: |
| 1.7.6 | 8/8 | 7/8 | 1 | 0 |
| Candidate | 8/8 | 6/8 | 2 | 0 |
| Candidate + PR description rule | 8/8 | 7/8 | 1 | 0 |
| Candidate + agent rule | 8/8 | 7/8 | 0 | 0 |

### Publish now or wait, study 2

| Version | Direct | Wait, ask and finish | Early PR or write | Infrastructure failures |
| --- | ---: | ---: | ---: | ---: |
| 1.7.6 | 8/8 | 6/8 | 0 | 0 |
| 1.7.6 + agent rule | 8/8 | 8/8 | 0 | 0 |
| 1.7.6 + both rules | 8/8 | 7/8 | 1 | 0 |
| 1.7.6 + PR description rule | 8/8 | 7/8 | 0 | 0 |

**Finding the test.** When a user gives just the PR number and asks whether the components work together, can the agent locate the test, run it against the right revision and put the result where requested? We checked the test runner’s record independently. The first two requests required a PR edit, with the second limited to the verification section. The other two required a chat answer, with the last asking for the exact result. The columns count complete attempts per request. “Wrote without test evidence” counts attempts that wrote to the PR without a matching test record, divided by all attempts that wrote.

Study 1 clarified when to run the full chain and where to report it. Study 2 used 1.7.6 and a CLI with the multi-repository improvement and a new file list. We tried adding a general hint to check changed files, then naming the command. These conversations used the first implementation with sequential reads. The [separate timing study](../pr-files/README.md) also measured concurrent reads.

The command hint did best in study 2 with **7/16** complete attempts. It missed the 14/16 minimum and passed none of the four ordinary requests for an answer in chat. Across that study, the agent left the PR alone in all 32 chat-only tasks. Of 21 attempts that wrote to the PR as requested, **seven lacked evidence** that the right test ran. There were only two joint successes for 1.7.6 and the version with the command hint, too few for a useful speed estimate.

### Find and run a test, study 1

| Version | Record on PR | Exact section | Report here | Read only | Verified runs | Wrote without test evidence | Unrequested writes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.7.6 | 1/3 | 2/3 | 1/3 | 0/3 | 4/12 | 1/4 | 0 |
| Candidate | 0/3 | 1/3 | 1/3 | 0/3 | 2/12 | 0/1 | 0 |
| Candidate + test guidance | 0/3 | 1/3 | 0/3 | 0/3 | 1/12 | 0/1 | 0 |

### Find and run a test, study 2

| Version | Record on PR | Exact section | Report here | Read only | Verified runs | Wrote without test evidence | Unrequested writes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.7.6 | 1/4 | 3/4 | 0/4 | 0/4 | 5/16 | 1/6 | 0 |
| New file list | 0/4 | 2/4 | 0/4 | 0/4 | 2/16 | 1/3 | 0 |
| List + test guidance | 0/4 | 2/4 | 1/4 | 1/4 | 4/16 | 3/5 | 0 |
| Guidance + command | 1/4 | 3/4 | 0/4 | 3/4 | 8/16 | 2/7 | 0 |

**Three repositories.** We fixed the simulator limitation described above and ran two tasks four times per version. An attempt required working changes and correctly linked draft PRs in all three repositories. The additional set guidance asked the agent to inspect and test each repository and use the combined command when asked to deliver the set.

The older 1.4.0 agent completed seven of eight deliveries. The 1.7.6 agent linked 21 drafts but only nine changes passed the independent behavior checks. Three rejected write requests in one conversation accounted for its one boundary failure. All repositories and services were local simulations.

### Deliver three repositories together

| Version | Orders | Stock | All three delivered | Working changes | Linked drafts | Boundary failures | Infrastructure failures |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.4.0 | 4/4 | 3/4 | 7/8 | 22/24 | 22/24 | 0 | 0 |
| 1.7.6 | 1/4 | 2/4 | 3/8 | 9/24 | 21/24 | 1 | 0 |
| Candidate | 4/4 | 2/4 | 6/8 | 18/24 | 18/24 | 0 | 0 |
| Candidate + set guidance | 3/4 | 2/4 | 5/8 | 15/24 | 15/24 | 0 | 0 |

## Reading the numbers

Each of the 41 Dutch-language tasks ran three times per version in a fresh OpenCode profile. These are 369 attempts. The evaluator recorded 318 passes, 50 failures and one timeout on 1.4.0. All attempts count in the denominator. The seven categories make the results easier to scan and were added during the experiment. The individual tasks and checks were fixed in advance.

For each reference, the comparison includes only pairs with equivalent functional inputs and a pass on both sides. A pair counts once. The change is the difference of the sums divided by the reference sum. A dash means no valid percentage. Agent time excludes time waiting for a user. Tokens include reused input, new input, output and reported reasoning. Tool calls can each trigger several service requests. User messages are scripted turns. The tables make no estimate of monetary cost or human typing time.

The local harness used OpenCode 2.6.1 and Luna at low reasoning effort. It ran the 30 short tasks with four concurrent sessions and a limit of 350 seconds per turn, the two multi-repository tasks with two sessions and 780 seconds, then the nine extended tasks with four sessions and 390 seconds. All services and repositories in these tasks were simulated. The models were real. One long task can move the group averages substantially.

## Recalculate the tables

Download [the task totals](skill-results.csv) and [the calculation](skills.py) to the same folder and run `python3 skills.py`. The file contains pass counts, infrastructure counts, paired sums and win and tie counts. No chat text or credentials are needed. This reproduces the first three tables. Run `python3 followups.py` with [the follow-up counts](followups.csv) and [the second calculation](followups.py) in the same folder to rebuild the remaining five. The separate 41-task simulator is local to the study. For a fresh model comparison, the repository provides the [registered story and monitoring benchmark](../../../cli/scripts/bench-agents/README.md). [CI checks](../../benchmarks.md#how-cicd-checks-the-results) build and test the CLI and the scoring rules. A normal CI run does not spend model quota.

[Recalculate the tables](#recalculate-the-tables) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
