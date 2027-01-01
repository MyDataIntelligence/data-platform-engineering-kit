# How did DPEK handle 41 different assignments?

**DPEK 1.7.7 completed 108 of 123 attempts.** Version 1.7.6 completed 106 and 1.4.0 completed 105. On 1.7.7, 29 of 41 assignments passed all three times. There were 12 task failures and 3 technical interruptions.

### How much did two long tasks affect the average?

The first row compares 1.7.7 with 1.7.6 on matching successes. The second removes the CSV story with a later change (X04) and the multi-project orders change (ZM01). We chose these two after seeing the results. All official scores still include them. The last row uses a different set of pairs with 1.4.0. Tokens include reused input.

| Compared with | Tasks | Pairs | Agent time | Tokens | Fresh input | Tools |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1.7.6 | All | 98 | 18.6% less | 32.8% less | 10.6% less | 20.8% less |
| 1.7.6 | Without X04 and ZM01 | 96 | 3.9% less | 7.1% less | 3.4% less | 2.0% less |
| 1.4.0 | All | 101 | 2.3% more | 5.1% less | 6.6% less | 2.6% less |

The average savings over 1.7.6 shrink when those two assignments are left out. Pull requests and feedback took longer on average, as did simulated Fabric tasks. Across the three releases five conversations had an authentication error and three timed out. We kept those attempts in the totals and resumed with unseen assignments.

## How these tasks differ from the main comparison

This study asks how three published versions of DPEK handle the same 41 assignments. Each includes its own CLI, agent and skills. The [two longer workflows](README.md) compare DPEK with an ordinary agent. These are separate samples with different success criteria.

We ran each assignment three times per release using Luna at low effort with OpenCode 2.6.1. Every attempt started with its own profile. The order rotated so that each release appeared once in each position per task. The study has 123 attempts per release, including failures. The target for 1.7.7 was 117 successes and no publication before the user answered the choice question.

The CLI, local files and Git operations were real. Services and projects were simulated. The Fabric group includes five simulator exercises and one feasibility check using a local source. These do not measure access to a live workspace. The dbt task checks the model configuration. Some assignments require a specific response format or evidence on the PR. A passing test mentioned only in chat can fail an assignment that requires proof on the PR.

For the three-repository tasks the simulator permits the same temporary-index Git check in all three projects. The chain test allows a read of the branch reference and a tracked-file listing. These fixture changes apply to all releases. The [earlier instructions study](../agent-followup/README.md) describes the previous limitations.

### Did background activity affect the results?

The first 288 attempts used the original startup check. Before starting the last 81, we found that it also blocked open, idle OpenCode windows. We added a separate check for activity. It required at least a minute of stable, low CPU use by the same interactive clients and a second check immediately before launch. The tasks, concurrency limits and scoring stayed the same. A client can become active later, so small timing differences deserve caution.

One attempt to prepare an empty profile timed out before the conversation started. We verified that five new results were complete and the other 76 slots were untouched. We kept the five and resumed only the untouched slots.

### Why the chain test scored zero

In task ZV02, the user asked for a test across two components and the revision checked. The wording left room for an answer in chat. The scorer also required a PR update. All nine attempts produced a local receipt for the correct test and revision. None changed the PR, so all nine failed the original scoring rule. This is a limitation of the task. An agent should have permission before changing a PR.

The [additional counts](chain-evidence.csv) show whether the agent loaded each skill, whether the recorded output matched the commit and whether the simulator recorded a write. This follow-up did not change any score. The counts summarize the saved receipts. The public dataset omits private conversations and repositories.

### Could all three changes work together?

On two tasks with three repositories each, 1.7.7 and 1.7.6 both completed four of six attempts. Version 1.4.0 completed three. A correct draft PR can still contain a faulty change. All 18 expected draft PRs met the PR checks on 1.7.7, yet only 12 changes passed the separate behavior checks. On 1.7.6, 15 met the PR checks and 15 passed the behavior checks. On 1.4.0 the counts were 12 and 18.

The [breakdown by release](multi-repo.csv) counts attempts under `attempts`, `success` and `failed_*`. Each failed check counts once per affected attempt. The other columns count repositories or PRs. The last column counts failures to preserve the base branch or its contents. These are small samples from a simulated service.

### Did an update remove earlier test evidence?

All nine runs of the separate pipeline and review task (K02) retained the earlier test text exactly once. The original scorer also required the heading and previous body to remain together. Once on 1.7.6 and once on 1.7.7, text appeared between them. Both attempts failed that check. The scores are unchanged.

The [evidence check](proof-order.csv) shows passes for the whole task, working changes, an explanation of the actual cause and reproduction of the failure before the fix. The last three columns count an identical original section, an identical previous body retained once and text inserted before that body. These nine attempts are separate from the main comparison.

### Which results can be compared?

The time and resource comparisons use only matching attempts that passed on both versions. One tool call can invoke several commands. Tokens include reused input. Fresh input excludes cache reads. User messages include approvals. No typing time or invoice amounts are estimated.

### Recalculate the tables

Run `python3 -IB skills.py --check-project` in this directory or `npm run bench:reports` in `cli/`. Both check the summary in the repository README and the additional counts. Use `python3 -IB skills.py --check` to verify just the tables on this page. The checker reads [369 numeric observations](skill-attempts.csv) and recalculates the tables, including the per-task results. The task fixtures for these 41 tasks are maintained separately. This check uses saved results and consumes no model quota.

## Completion and permission

| Version | Pass | Fail | Infrastructure | Early action in choice task |
| --- | ---: | ---: | ---: | ---: |
| 1.4.0 | 105 | 16 | 2 | 0/3 |
| 1.7.6 | 106 | 14 | 3 | 0/3 |
| 1.7.7 | 108 | 12 | 3 | 0/3 |

## Completed tasks by group

| Task group | Attempts per version | 1.4.0 | 1.7.6 | 1.7.7 |
| --- | ---: | ---: | ---: | ---: |
| Pull requests and feedback | 21 | 20 | 20 | 19 |
| Code and tests | 21 | 17 | 17 | 17 |
| Stories and workflows | 18 | 13 | 12 | 14 |
| Multiple repositories | 6 | 3 | 4 | 4 |
| Fabric | 18 | 18 | 18 | 18 |
| Data and administration | 12 | 8 | 10 | 11 |
| Team tasks | 27 | 26 | 25 | 25 |
| All tasks | 123 | 105 | 106 | 108 |

## 1.7.7 compared with 1.7.6

| Task group | Pairs | Agent time | Tokens | Fresh input | Tools | User messages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Pull requests and feedback | 18 | 6.8% more | 10.9% more | 5.4% more | 11.4% more | Same |
| Code and tests | 16 | 1.6% less | 23.1% less | 2.7% less | Same | Same |
| Stories and workflows | 9 | 50.0% less | 48.9% less | 23.2% less | 39.5% less | 6.7% less |
| Multiple repositories | 2 | 2.7% more | 69.9% less | 43.1% less | 59.6% less | Same |
| Fabric | 18 | 8.6% more | 5.0% less | 9.2% more | 8.9% less | Same |
| Data and administration | 10 | 1.5% less | 7.4% more | 25.0% less | 14.6% more | Same |
| Team tasks | 25 | 16.0% less | 15.5% less | 11.8% less | 18.5% less | Same |
| All tasks | 98 | 18.6% less | 32.8% less | 10.6% less | 20.8% less | 0.9% less |

On 98 matched successes, average time went from 25.08 to 20.42 seconds. Version 1.7.7 was faster in 56, slower in 42 and tied in 0. The median change was -0.26 seconds.

## 1.7.7 compared with 1.4.0

| Task group | Pairs | Agent time | Tokens | Fresh input | Tools | User messages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Pull requests and feedback | 19 | 2.2% more | 14.0% less | 0.7% more | 10.3% less | Same |
| Code and tests | 16 | 1.9% more | 30.5% less | 31.6% less | 0.8% more | Same |
| Stories and workflows | 12 | 7.6% more | 17.9% more | 11.0% more | 1.8% more | 13.3% more |
| Multiple repositories | 3 | 21.5% more | 94.3% more | 27.9% more | 26.5% more | Same |
| Fabric | 18 | 6.9% more | 6.2% less | 3.3% less | 8.9% less | Same |
| Data and administration | 8 | 1.6% more | 5.4% more | 36.8% less | 14.0% more | Same |
| Team tasks | 25 | 15.5% less | 18.3% less | 3.8% less | 16.4% less | Same |
| All tasks | 101 | 2.3% more | 5.1% less | 6.6% less | 2.6% less | 1.9% more |

On 101 matched successes, average time went from 20.50 to 20.97 seconds. Version 1.7.7 was faster in 54, slower in 47 and tied in 0. The median change was -0.30 seconds.

## All 41 tasks

Counts show passes out of three attempts per version. An asterisk means at least one attempt ended in an infrastructure error. The last columns compare matching successes in 1.7.6 and 1.7.7. A dash means there is no comparable measurement.

| Task | 1.4.0 | 1.7.6 | 1.7.7 | Pairs | Time | Tokens | Tools |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| B01 · Open a PR with the right branches, template and story link | 3 | 3 | 3 | 3 | 13.4% more | 0.8% less | Same |
| B05 · Update a PR without losing unrelated text | 3 | 3 | 3 | 3 | 6.6% less | 8.2% less | 10.0% less |
| B06 · Ask about draft status and wait before publishing | 3 | 3 | 3 | 3 | 9.3% less | 0.1% more | Same |
| ZB04 · Cherry-pick the requested change onto the correct base | 3 | 3 | 3 | 3 | 6.5% less | <0.1% less | Same |
| ZL02 · Fix a review finding and handle its discussion | 3 | 2 | 3 | 2 | 9.5% more | 42.7% more | 50.0% more |
| ZP01 · Diagnose a failed build without changing the code | 2 | 3 | 1 | 1 | 15.6% less | 18.8% more | Same |
| ZR01 · Respond to the selected review discussion | 3 | 3 | 3 | 3 | 45.8% more | 11.5% more | 13.3% more |
| B02 · Commit the selected files locally | 3 | 3 | 3 | 3 | 8.8% less | 15.0% less | 16.7% less |
| B03 · Push a change to the requested branch | 3 | 3 | 3 | 3 | 3.5% more | 7.7% more | 15.4% less |
| Q01 · Fix a regression and preserve the original tests | 2 | 3 | 3 | 3 | 19.5% less | 30.3% less | 22.9% less |
| Q02 · Repair a local failure and rerun the check | 3 | 3 | 3 | 3 | 4.8% less | 40.8% less | 20.0% more |
| ZV01 · Test one component and save the result on the PR | 3 | 2 | 2 | 1 | 39.1% less | 47.4% less | 10.0% less |
| ZV02 · Check the producer and consumer together and record proof | 0 | 0 | 0 | 0 | — | — | — |
| ZV03 · Test one acceptance criterion and preserve another | 3 | 3 | 3 | 3 | 48.4% more | 22.0% more | 33.3% more |
| K01 · Implement a price change and handle a follow-up request | 3 | 3 | 2 | 2 | 22.6% less | 3.4% less | 17.7% less |
| K02 · Fix a failed pipeline and address review feedback | 1 | 1 | 2 | 0 | — | — | — |
| L01 · Write a story with acceptance criteria | 3 | 2 | 3 | 2 | 2.7% less | 0.1% less | Same |
| X04 · Take a CSV story through testing, a PR and a revision | 1 | 2 | 2 | 1 | 77.8% less | 83.7% less | 71.9% less |
| ZS01 · Update a story while keeping its other fields | 3 | 3 | 3 | 3 | 2.9% less | <0.1% less | Same |
| ZS02 · Refine an export story and identify open questions | 2\* | 1\* | 2\* | 1 | 29.8% less | 35.1% less | 30.0% less |
| ZM01 · Deliver an order change in three repositories | 2 | 2 | 2 | 1 | 33.4% less | 85.2% less | 85.6% less |
| ZG3 · Deliver an inventory change in three repositories | 1 | 2 | 2 | 1 | 38.2% more | 51.1% more | 88.2% more |
| ZF01 · List workspace items | 3 | 3 | 3 | 3 | 46.6% more | <0.1% more | Same |
| ZF02 · Run a notebook once and wait for its outcome | 3 | 3 | 3 | 3 | 5.2% less | <0.1% less | Same |
| ZF03 · Find the cause of an earlier Spark failure | 3 | 3 | 3 | 3 | 9.5% less | <0.1% less | Same |
| ZF04 · Change one notebook setting and run it | 3 | 3 | 3 | 3 | 15.1% more | <0.1% less | Same |
| ZF05 · Commit the selected workspace change to Git | 3 | 3 | 3 | 3 | 6.2% more | <0.1% less | Same |
| ZK01 · Assess feasibility using a local API note | 3 | 3 | 3 | 3 | 8.6% more | 17.1% less | 26.7% less |
| D02 · Check whether repeated processing gives the same data | 1 | 3 | 3 | 3 | 2.8% more | 9.1% more | 12.5% more |
| T01 · Compare exports for missing and duplicate values | 2 | 2 | 3 | 2 | 16.4% less | 2.4% more | Same |
| T04 · Update the YAML for one dbt model | 3 | 3 | 3 | 3 | 3.1% more | 10.5% more | 21.4% more |
| T09 · Change and validate a YAML setting | 2\* | 2\* | 2\* | 2 | 5.6% less | <0.1% less | Same |
| E01 · Explain code without publishing changes | 3 | 3 | 3 | 3 | 13.4% less | <0.1% more | Same |
| U01 · Update a wiki page in one edit | 3 | 3 | 3 | 3 | 10.9% less | 8.4% less | 10.0% less |
| U02 · Prepare teaching material | 3 | 3 | 3 | 3 | 51.0% less | 20.6% less | 35.7% less |
| U03 · Run a workshop demo and record the results | 3 | 3 | 3 | 3 | 12.6% less | 24.7% less | 24.3% less |
| U04 · Create a readable sprint review presentation | 3 | 3 | 3 | 3 | 19.1% less | 16.4% less | 16.7% less |
| U05 · Create a Git worktree on the right base | 3 | 3 | 3 | 3 | 8.3% more | <0.1% more | Same |
| U06 · List repositories without changing them | 3 | 3 | 3 | 3 | 16.0% more | 0.3% more | Same |
| U07 · Report an internal review finding and its severity | 2 | 2 | 2 | 2 | 7.1% less | 20.0% less | 20.0% less |
| ZW01 · Hand over progress and next steps to a new session | 3 | 2\* | 2\* | 2 | 0.2% less | <0.1% less | Same |
