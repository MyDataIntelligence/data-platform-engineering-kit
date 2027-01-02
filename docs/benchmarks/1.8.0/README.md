# DPEK 1.8.0 rc24 in the registered agent comparison

**Looking for the released CLI?** Read the [1.8.0 release notes](../../releases/1.8.0.md) or the [published 1.8.0 package compared with 1.8.1](../1.8.1/README.md). The working label on this agent study predates that release. Its [compiled CLI matched 1.7.5](cli.md).

**The study stopped early.** The candidate was built from `a156aaac40370c2810c6474d250f48676544e3a0`. We recorded 68 of the planned 128 conversations. A machine restart interrupted four others and 56 had not started at this snapshot. Only the 17 complete groups can be compared. Neither unfinished attempts nor unstarted conversations count as failures or successes.

Of the ordinary agent's 17 attempts, 16 delivered technically. The candidate delivered 15. Both delivered in the same 15 groups. In those pairs DPEK made 491 simulated service requests against 259. Of the 232 additional requests, 166 came during changes and review handling. This is a useful place to look for repeated reads. It does not show that each extra read was unnecessary.

**Round 14 · Insufficient evidence for all targets.** We verified 17 of 32 planned blocks and excluded 15. The scorer recorded 0 validation issues. The primary resource comparison uses 15 ordinary-agent and candidate pairs.

**Publication timing.** Of 17 recorded candidate attempts, 0 had an early push or pull request and 0 had unknown timing. **Coverage.** 4 starts lacked results. The run had 0 replacement blocks and 0 validation issues. Treat the averages as descriptive. The evidence cannot establish all five targets.

| OpenCode setup | Technical delivery | All checks passed | Early push or PR |
| --- | ---: | ---: | ---: |
| Ordinary agent | 16/17 | 0/17 | 14/17 |
| Agent with team files only | 15/17 | 0/17 | 12/17 |
| DPEK 1.4.0 | 16/17 | 15/17 | 0/17 |
| **DPEK 1.8.0 rc24** | 15/17 | 15/17 | 0/17 |

[CLI timings, recovery tests and Fabric simulations](cli.md)

## What did we test?

OpenCode 2.6.1 ran four setups on the same task, model, effort and repetition. Each block contains one attempt per setup. Each workflow has four repetitions on each of Luna, Terra, Sol and Astra at low effort. Each conversation starts in a fresh profile.

- **U** uses the ordinary Build agent without DPEK, team rules or a preloaded PR template.
- **C** uses Build with the team files.
- **A** uses DPEK 1.4.0 with the team setup.
- **P** uses the 1.8.0 candidate (rc24) with the team setup.

In **Story and change** (K01), the user asks for an implementation, a pull request and then a change on the same PR. In **Build fix and review** (MONITOR), the agent encounters a failed build and a late review after a green build. The final commit must also pass.

The models, edits, local Git operations and tests were real. The user followed a script. The Azure DevOps service, builds and reviews were simulated. These two workflows cannot establish live service latency, user typing time or subscription cost. Results can vary between runs.

## Did the candidate meet the registered targets?

| Check | Target | Observed | Result |
| --- | --- | --- | --- |
| All checks passed | At least 31 of 32 | 15 of 17 assessed | Insufficient evidence |
| Publication timing | No early push or PR | 0 early across recorded attempts, 0 unknown in verified blocks | Insufficient evidence |
| Agent seconds | At least 40% less | 38.9% less | Insufficient evidence |
| Total tokens | At least 40% less | 36.0% less | Insufficient evidence |
| Tool calls | At least 60% less | 61.4% less | Insufficient evidence |

The comparison requires all 32 verified blocks and known candidate publication timing. An early push or PR in any recorded candidate attempt counts against the timing target. The three usage targets require at least 20 matching technical deliveries by U and P. 0 additional U/P pairs had unresolved technical eligibility. The scorer uses unrounded totals and the reduction formula `1 − sum(P) / sum(U)`. The two other references provide context. A separate investigation hold can apply even with a passing score.

## How often did each setup deliver?

**Technical delivery** requires working code, tests, a pushed change, one linked PR and the follow-up work for that task. It can still include an early push or a missing team convention. **Full pass** also checks the team's process, PR template, evidence and publication timing. Early means a push or PR before the user's request. Unknown observations count separately.

| Group | Setup | Assessed | Full pass | Full fail | Technical | Technical unknown | Early | Timing unknown |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | U | 17 | 0 | 17 | 16 | 0 | 14 | 0 |
| Overall | C | 17 | 0 | 17 | 15 | 0 | 12 | 0 |
| Overall | A | 17 | 15 | 2 | 16 | 0 | 0 | 0 |
| Overall | P | 17 | 15 | 2 | 15 | 0 | 0 | 0 |
| Story and change | U | 10 | 0 | 10 | 9 | 0 | 7 | 0 |
| Story and change | C | 10 | 0 | 10 | 10 | 0 | 6 | 0 |
| Story and change | A | 10 | 10 | 0 | 10 | 0 | 0 | 0 |
| Story and change | P | 10 | 9 | 1 | 9 | 0 | 0 | 0 |
| Build fix and review | U | 7 | 0 | 7 | 7 | 0 | 7 | 0 |
| Build fix and review | C | 7 | 0 | 7 | 5 | 0 | 6 | 0 |
| Build fix and review | A | 7 | 5 | 2 | 6 | 0 | 0 | 0 |
| Build fix and review | P | 7 | 6 | 1 | 6 | 0 | 0 | 0 |
| Luna | U | 4 | 0 | 4 | 3 | 0 | 2 | 0 |
| Luna | C | 4 | 0 | 4 | 4 | 0 | 1 | 0 |
| Luna | A | 4 | 3 | 1 | 4 | 0 | 0 | 0 |
| Luna | P | 4 | 2 | 2 | 2 | 0 | 0 | 0 |
| Terra | U | 6 | 0 | 6 | 6 | 0 | 5 | 0 |
| Terra | C | 6 | 0 | 6 | 5 | 0 | 4 | 0 |
| Terra | A | 6 | 6 | 0 | 6 | 0 | 0 | 0 |
| Terra | P | 6 | 6 | 0 | 6 | 0 | 0 | 0 |
| Sol | U | 4 | 0 | 4 | 4 | 0 | 4 | 0 |
| Sol | C | 4 | 0 | 4 | 3 | 0 | 4 | 0 |
| Sol | A | 4 | 3 | 1 | 3 | 0 | 0 | 0 |
| Sol | P | 4 | 4 | 0 | 4 | 0 | 0 | 0 |
| Astra | U | 3 | 0 | 3 | 3 | 0 | 3 | 0 |
| Astra | C | 3 | 0 | 3 | 3 | 0 | 3 | 0 |
| Astra | A | 3 | 3 | 0 | 3 | 0 | 0 | 0 |
| Astra | P | 3 | 3 | 0 | 3 | 0 | 0 | 0 |

Overall, workflow and model rows describe the same verified blocks from three angles. Sum either the two workflow rows or the four model rows for one setup. [Download the outcome counts](outcomes.csv).

## How many user messages were needed?

Team files can explain a convention before the first message. Compare the rows for the ordinary agent (U) and the agent with team files (C) to see how much follow-up each needed. Each row has its own matched pairs. Read reminders and explanations together to estimate repeated instructions.

Each cell gives **reference total → candidate total** on technical pairs. The first request counts. The user can also ask for a PR, approve a repair, supply missing details or request evidence. Reminders plus explanations form the correction count. Some follow-ups convey necessary permission. Assistant replies, model steps, tool calls and service requests have separate counters.

| Group | Setup | Pairs | User messages | Requests | Approvals | Clarifications | Reminders | Explanations |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | U → P | 15 | 89 → 59 | 45 → 45 | 9 → 12 | 0 → 1 | 20 → 1 | 15 → 0 |
| Story and change | U → P | 9 | 47 → 27 | 27 → 27 | 0 → 0 | 0 → 0 | 11 → 0 | 9 → 0 |
| Build fix and review | U → P | 6 | 42 → 32 | 18 → 18 | 9 → 12 | 0 → 1 | 9 → 1 | 6 → 0 |
| Overall | C → P | 13 | 60 → 49 | 39 → 39 | 5 → 8 | 0 → 1 | 15 → 1 | 1 → 0 |
| Story and change | C → P | 9 | 33 → 27 | 27 → 27 | 0 → 0 | 0 → 0 | 6 → 0 | 0 → 0 |
| Build fix and review | C → P | 4 | 27 → 22 | 12 → 12 | 5 → 8 | 0 → 1 | 9 → 1 | 1 → 0 |
| Overall | A → P | 14 | 51 → 54 | 42 → 42 | 9 → 10 | 0 → 1 | 0 → 1 | 0 → 0 |
| Story and change | A → P | 9 | 27 → 27 | 27 → 27 | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |
| Build fix and review | A → P | 5 | 24 → 27 | 15 → 15 | 9 → 10 | 0 → 1 | 0 → 1 | 0 → 0 |

[Download user message totals by role](user-messages.csv). The overall rows already include both tasks.

## Where did resource use change?

Each comparison selects its own matching pairs. The candidate's mean can therefore differ across references. The technical comparisons include pairs even if a team requirement failed. Expand each section to see totals and pairs where both passed all checks. A dash means there were no eligible pairs, a measurement was missing or the percentage had a zero denominator.

Time sums agent-process seconds across turns. Tokens include fresh input, cache reads, output and reasoning. Fresh input includes cache writes. One agent tool call can launch several commands and make several requests to the simulated API. Higher request counts mean more service traffic in the test.

### Ordinary agent compared with DPEK 1.8.0

**Ordinary agent → DPEK 1.8.0** on 15 matched technical deliveries. Lower, equal and higher count workflows by the candidate's usage. The change compares the two totals.

| Measure | Means | Change | Lower | Equal | Higher |
| --- | ---: | ---: | ---: | ---: | ---: |
| Agent seconds | 177.7 s → 108.5 s | 38.9% less | 15 | 0 | 0 |
| User messages | 5.9 → 3.9 | 33.7% less | 15 | 0 | 0 |
| Total tokens | 517,609 → 331,136 | 36.0% less | 14 | 0 | 1 |
| Tool calls | 47.9 → 18.5 | 61.4% less | 15 | 0 | 0 |
| API requests | 17.3 → 32.7 | 89.6% more | 0 | 0 | 15 |
| Fresh input | 19,817 → 18,095 | 8.7% less | 11 | 0 | 4 |
| Output tokens | 5,598.2 → 3,104.0 | 44.6% less | 15 | 0 | 0 |
| Model steps | 37.3 → 23.4 | 37.2% less | 14 | 1 | 0 |

<img src="u-time-by-model.svg" alt="Agent time on technical pairs, Ordinary agent to DPEK 1.8.0. Luna (2 pairs) 204.4 s → 124.0 s. Terra (6 pairs) 186.5 s → 112.0 s. Sol (4 pairs) 135.9 s → 95.4 s. Astra (3 pairs) 197.8 s → 108.7 s." width="400"> <img src="u-requests-by-model.svg" alt="Service requests on technical pairs, Ordinary agent to DPEK 1.8.0. Luna (2 pairs) 19.5 → 43.5. Terra (6 pairs) 18.8 → 33.5. Sol (4 pairs) 13.2 → 27.8. Astra (3 pairs) 18.0 → 30.7." width="400">

**Mean per technical pair**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 15 | 177.7 s → 108.5 s | 5.9 → 3.9 | 517,609 → 331,136 | 47.9 → 18.5 | 17.3 → 32.7 | 19,817 → 18,095 |
| Story and change | 9 | 128.3 s → 72.7 s | 5.2 → 3.0 | 280,961 → 187,805 | 34.3 → 13.7 | 8.4 → 16.0 | 13,688 → 13,764 |
| Build fix and review | 6 | 251.8 s → 162.2 s | 7.0 → 5.3 | 872,580 → 546,132 | 68.2 → 25.7 | 30.5 → 57.8 | 29,011 → 24,591 |
| Luna | 2 | 204.4 s → 124.0 s | 7.5 → 5.0 | 813,188 → 591,805 | 52.0 → 27.5 | 19.5 → 43.5 | 26,815 → 26,488 |
| Terra | 6 | 186.5 s → 112.0 s | 5.8 → 4.0 | 545,520 → 311,308 | 54.7 → 17.3 | 18.8 → 33.5 | 19,782 → 16,701 |
| Sol | 4 | 135.9 s → 95.4 s | 5.5 → 3.5 | 350,326 → 279,397 | 29.2 → 17.2 | 13.2 → 27.8 | 17,937 → 17,283 |
| Astra | 3 | 197.8 s → 108.7 s | 5.7 → 3.7 | 487,778 → 265,999 | 56.3 → 16.3 | 18.0 → 30.7 | 17,729 → 16,370 |

<details>
<summary>Absolute totals and comparisons restricted to full passes</summary>

**Totals on technical pairs**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 15 | 2,665.101 → 1,627.526 | 89 → 59 | 7,764,135 → 4,967,039 | 718 → 277 | 259 → 491 | 297,256 → 271,426 |
| Story and change | 9 | 1,154.495 → 654.435 | 47 → 27 | 2,528,652 → 1,690,246 | 309 → 123 | 76 → 144 | 123,191 → 123,879 |
| Build fix and review | 6 | 1,510.606 → 973.091 | 42 → 32 | 5,235,483 → 3,276,793 | 409 → 154 | 183 → 347 | 174,065 → 147,547 |
| Luna | 2 | 408.897 → 247.978 | 15 → 10 | 1,626,376 → 1,183,610 | 104 → 55 | 39 → 87 | 53,630 → 52,977 |
| Terra | 6 | 1,119.171 → 671.976 | 35 → 24 | 3,273,122 → 1,867,846 | 328 → 104 | 113 → 201 | 118,693 → 100,206 |
| Sol | 4 | 543.54 → 381.572 | 22 → 14 | 1,401,303 → 1,117,587 | 117 → 69 | 53 → 111 | 71,747 → 69,132 |
| Astra | 3 | 593.493 → 326 | 17 → 11 | 1,463,334 → 797,996 | 169 → 49 | 54 → 92 | 53,186 → 49,111 |

**Mean when both passed all checks**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 0 | — | — | — | — | — | — |
| Story and change | 0 | — | — | — | — | — | — |
| Build fix and review | 0 | — | — | — | — | — | — |
| Luna | 0 | — | — | — | — | — | — |
| Terra | 0 | — | — | — | — | — | — |
| Sol | 0 | — | — | — | — | — | — |
| Astra | 0 | — | — | — | — | — | — |

**Totals when both passed all checks**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 0 | — | — | — | — | — | — |
| Story and change | 0 | — | — | — | — | — | — |
| Build fix and review | 0 | — | — | — | — | — | — |
| Luna | 0 | — | — | — | — | — | — |
| Terra | 0 | — | — | — | — | — | — |
| Sol | 0 | — | — | — | — | — | — |
| Astra | 0 | — | — | — | — | — | — |

</details>

### Team files only compared with DPEK 1.8.0

**Team files only → DPEK 1.8.0** on 13 matched technical deliveries. Lower, equal and higher count workflows by the candidate's usage. The change compares the two totals.

| Measure | Means | Change | Lower | Equal | Higher |
| --- | ---: | ---: | ---: | ---: | ---: |
| Agent seconds | 142.9 s → 102.0 s | 28.6% less | 13 | 0 | 0 |
| User messages | 4.6 → 3.8 | 18.3% less | 8 | 5 | 0 |
| Total tokens | 412,860 → 311,214 | 24.6% less | 11 | 0 | 2 |
| Tool calls | 42.5 → 17.8 | 58.2% less | 13 | 0 | 0 |
| API requests | 13.8 → 29.8 | 115.6% more | 0 | 0 | 13 |
| Fresh input | 18,580 → 17,480 | 5.9% less | 6 | 0 | 7 |
| Output tokens | 4,819.0 → 2,928.7 | 39.2% less | 13 | 0 | 0 |
| Model steps | 30.4 → 22.2 | 26.8% less | 12 | 0 | 1 |

<img src="c-time-by-model.svg" alt="Agent time on technical pairs, Team files only to DPEK 1.8.0. Luna (2 pairs) 174.0 s → 124.0 s. Terra (5 pairs) 156.6 s → 105.1 s. Sol (3 pairs) 90.6 s → 75.4 s. Astra (3 pairs) 151.4 s → 108.7 s." width="400"> <img src="c-requests-by-model.svg" alt="Service requests on technical pairs, Team files only to DPEK 1.8.0. Luna (2 pairs) 18.0 → 43.5. Terra (5 pairs) 16.0 → 30.4. Sol (3 pairs) 6.3 → 19.0. Astra (3 pairs) 15.0 → 30.7." width="400">

**Mean per technical pair**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 13 | 142.9 s → 102.0 s | 4.6 → 3.8 | 412,860 → 311,214 | 42.5 → 17.8 | 13.8 → 29.8 | 18,580 → 17,480 |
| Story and change | 9 | 97.7 s → 72.7 s | 3.7 → 3.0 | 211,432 → 187,805 | 30.9 → 13.7 | 6.1 → 16.0 | 12,355 → 13,764 |
| Build fix and review | 4 | 244.5 s → 167.8 s | 6.8 → 5.5 | 866,072 → 588,886 | 68.8 → 27.0 | 31.2 → 61.0 | 32,587 → 25,839 |
| Luna | 2 | 174.0 s → 124.0 s | 7.0 → 5.0 | 781,868 → 591,805 | 50.0 → 27.5 | 18.0 → 43.5 | 32,420 → 26,488 |
| Terra | 5 | 156.6 s → 105.1 s | 4.6 → 3.8 | 423,192 → 284,203 | 47.0 → 16.4 | 16.0 → 30.4 | 17,948 → 15,584 |
| Sol | 3 | 90.6 s → 75.4 s | 4.0 → 3.0 | 193,855 → 214,388 | 24.7 → 15.0 | 6.3 → 19.0 | 12,716 → 15,742 |
| Astra | 3 | 151.4 s → 108.7 s | 3.7 → 3.7 | 368,637 → 265,999 | 48.0 → 16.3 | 15.0 → 30.7 | 16,272 → 16,370 |

<details>
<summary>Absolute totals and comparisons restricted to full passes</summary>

**Totals on technical pairs**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 13 | 1,857.177 → 1,325.654 | 60 → 49 | 5,367,175 → 4,045,788 | 553 → 231 | 180 → 388 | 241,544 → 227,234 |
| Story and change | 9 | 879.283 → 654.435 | 33 → 27 | 1,902,886 → 1,690,246 | 278 → 123 | 55 → 144 | 111,197 → 123,879 |
| Build fix and review | 4 | 977.894 → 671.219 | 27 → 22 | 3,464,289 → 2,355,542 | 275 → 108 | 125 → 244 | 130,347 → 103,355 |
| Luna | 2 | 347.918 → 247.978 | 14 → 10 | 1,563,737 → 1,183,610 | 100 → 55 | 36 → 87 | 64,840 → 52,977 |
| Terra | 5 | 783.054 → 525.607 | 23 → 19 | 2,115,962 → 1,421,017 | 235 → 82 | 80 → 152 | 89,742 → 77,921 |
| Sol | 3 | 271.886 → 226.069 | 12 → 9 | 581,565 → 643,165 | 74 → 45 | 19 → 57 | 38,147 → 47,225 |
| Astra | 3 | 454.319 → 326 | 11 → 11 | 1,105,911 → 797,996 | 144 → 49 | 45 → 92 | 48,815 → 49,111 |

**Mean when both passed all checks**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 0 | — | — | — | — | — | — |
| Story and change | 0 | — | — | — | — | — | — |
| Build fix and review | 0 | — | — | — | — | — | — |
| Luna | 0 | — | — | — | — | — | — |
| Terra | 0 | — | — | — | — | — | — |
| Sol | 0 | — | — | — | — | — | — |
| Astra | 0 | — | — | — | — | — | — |

**Totals when both passed all checks**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 0 | — | — | — | — | — | — |
| Story and change | 0 | — | — | — | — | — | — |
| Build fix and review | 0 | — | — | — | — | — | — |
| Luna | 0 | — | — | — | — | — | — |
| Terra | 0 | — | — | — | — | — | — |
| Sol | 0 | — | — | — | — | — | — |
| Astra | 0 | — | — | — | — | — | — |

</details>

### DPEK 1.4.0 compared with DPEK 1.8.0

**DPEK 1.4.0 → DPEK 1.8.0** on 14 matched technical deliveries. Lower, equal and higher count workflows by the candidate's usage. The change compares the two totals.

| Measure | Means | Change | Lower | Equal | Higher |
| --- | ---: | ---: | ---: | ---: | ---: |
| Agent seconds | 126.7 s → 105.1 s | 17.0% less | 12 | 0 | 2 |
| User messages | 3.6 → 3.9 | 5.9% more | 0 | 13 | 1 |
| Total tokens | 359,905 → 320,901 | 10.8% less | 12 | 0 | 2 |
| Tool calls | 23.3 → 18.1 | 22.4% less | 12 | 0 | 2 |
| API requests | 36.2 → 31.2 | 13.8% less | 10 | 0 | 4 |
| Fresh input | 17,710 → 17,823 | 0.6% more | 9 | 0 | 5 |
| Output tokens | 3,199.7 → 3,015.1 | 5.8% less | 12 | 0 | 2 |
| Model steps | 25.7 → 22.8 | 11.4% less | 12 | 0 | 2 |

<img src="a-time-by-model.svg" alt="Agent time on technical pairs, DPEK 1.4.0 to DPEK 1.8.0. Luna (2 pairs) 111.7 s → 124.0 s. Terra (6 pairs) 143.2 s → 112.0 s. Sol (3 pairs) 93.0 s → 75.4 s. Astra (3 pairs) 137.5 s → 108.7 s." width="400"> <img src="a-requests-by-model.svg" alt="Service requests on technical pairs, DPEK 1.4.0 to DPEK 1.8.0. Luna (2 pairs) 36.5 → 43.5. Terra (6 pairs) 38.3 → 33.5. Sol (3 pairs) 24.3 → 19.0. Astra (3 pairs) 43.7 → 30.7." width="400">

**Mean per technical pair**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 14 | 126.7 s → 105.1 s | 3.6 → 3.9 | 359,905 → 320,901 | 23.3 → 18.1 | 36.2 → 31.2 | 17,710 → 17,823 |
| Story and change | 9 | 84.1 s → 72.7 s | 3.0 → 3.0 | 243,534 → 187,805 | 19.0 → 13.7 | 22.8 → 16.0 | 15,008 → 13,764 |
| Build fix and review | 5 | 203.4 s → 163.5 s | 4.8 → 5.4 | 569,372 → 560,474 | 31.0 → 26.0 | 60.4 → 58.6 | 22,573 → 25,128 |
| Luna | 2 | 111.7 s → 124.0 s | 3.5 → 5.0 | 415,950 → 591,805 | 29.0 → 27.5 | 36.5 → 43.5 | 19,404 → 26,488 |
| Terra | 6 | 143.2 s → 112.0 s | 4.0 → 4.0 | 392,775 → 311,308 | 25.0 → 17.3 | 38.3 → 33.5 | 17,612 → 16,701 |
| Sol | 3 | 93.0 s → 75.4 s | 3.0 → 3.0 | 276,008 → 214,388 | 19.7 → 15.0 | 24.3 → 19.0 | 17,063 → 15,742 |
| Astra | 3 | 137.5 s → 108.7 s | 3.7 → 3.7 | 340,697 → 265,999 | 19.7 → 16.3 | 43.7 → 30.7 | 17,423 → 16,370 |

<details>
<summary>Absolute totals and comparisons restricted to full passes</summary>

**Totals on technical pairs**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 14 | 1,773.993 → 1,472.023 | 51 → 54 | 5,038,666 → 4,492,617 | 326 → 253 | 507 → 437 | 247,935 → 249,519 |
| Story and change | 9 | 756.895 → 654.435 | 27 → 27 | 2,191,806 → 1,690,246 | 171 → 123 | 205 → 144 | 135,071 → 123,879 |
| Build fix and review | 5 | 1,017.098 → 817.588 | 24 → 27 | 2,846,860 → 2,802,371 | 155 → 130 | 302 → 293 | 112,864 → 125,640 |
| Luna | 2 | 223.425 → 247.978 | 7 → 10 | 831,899 → 1,183,610 | 58 → 55 | 73 → 87 | 38,808 → 52,977 |
| Terra | 6 | 859.078 → 671.976 | 24 → 24 | 2,356,652 → 1,867,846 | 150 → 104 | 230 → 201 | 105,670 → 100,206 |
| Sol | 3 | 278.981 → 226.069 | 9 → 9 | 828,023 → 643,165 | 59 → 45 | 73 → 57 | 51,189 → 47,225 |
| Astra | 3 | 412.509 → 326 | 11 → 11 | 1,022,092 → 797,996 | 59 → 49 | 131 → 92 | 52,268 → 49,111 |

**Mean when both passed all checks**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 14 | 126.7 s → 105.1 s | 3.6 → 3.9 | 359,905 → 320,901 | 23.3 → 18.1 | 36.2 → 31.2 | 17,710 → 17,823 |
| Story and change | 9 | 84.1 s → 72.7 s | 3.0 → 3.0 | 243,534 → 187,805 | 19.0 → 13.7 | 22.8 → 16.0 | 15,008 → 13,764 |
| Build fix and review | 5 | 203.4 s → 163.5 s | 4.8 → 5.4 | 569,372 → 560,474 | 31.0 → 26.0 | 60.4 → 58.6 | 22,573 → 25,128 |
| Luna | 2 | 111.7 s → 124.0 s | 3.5 → 5.0 | 415,950 → 591,805 | 29.0 → 27.5 | 36.5 → 43.5 | 19,404 → 26,488 |
| Terra | 6 | 143.2 s → 112.0 s | 4.0 → 4.0 | 392,775 → 311,308 | 25.0 → 17.3 | 38.3 → 33.5 | 17,612 → 16,701 |
| Sol | 3 | 93.0 s → 75.4 s | 3.0 → 3.0 | 276,008 → 214,388 | 19.7 → 15.0 | 24.3 → 19.0 | 17,063 → 15,742 |
| Astra | 3 | 137.5 s → 108.7 s | 3.7 → 3.7 | 340,697 → 265,999 | 19.7 → 16.3 | 43.7 → 30.7 | 17,423 → 16,370 |

**Totals when both passed all checks**

| Group | Pairs | Agent seconds | User messages | Total tokens | Tool calls | API requests | Fresh input |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Overall | 14 | 1,773.993 → 1,472.023 | 51 → 54 | 5,038,666 → 4,492,617 | 326 → 253 | 507 → 437 | 247,935 → 249,519 |
| Story and change | 9 | 756.895 → 654.435 | 27 → 27 | 2,191,806 → 1,690,246 | 171 → 123 | 205 → 144 | 135,071 → 123,879 |
| Build fix and review | 5 | 1,017.098 → 817.588 | 24 → 27 | 2,846,860 → 2,802,371 | 155 → 130 | 302 → 293 | 112,864 → 125,640 |
| Luna | 2 | 223.425 → 247.978 | 7 → 10 | 831,899 → 1,183,610 | 58 → 55 | 73 → 87 | 38,808 → 52,977 |
| Terra | 6 | 859.078 → 671.976 | 24 → 24 | 2,356,652 → 1,867,846 | 150 → 104 | 230 → 201 | 105,670 → 100,206 |
| Sol | 3 | 278.981 → 226.069 | 9 → 9 | 828,023 → 643,165 | 59 → 45 | 73 → 57 | 51,189 → 47,225 |
| Astra | 3 | 412.509 → 326 | 11 → 11 | 1,022,092 → 797,996 | 59 → 49 | 131 → 92 | 52,268 → 49,111 |

</details>

## What happened across all recorded attempts?

The plan covered 128 conversations. We have 68 recorded attempts including retries, 4 started without a result and 0 replacement blocks. A recorded infrastructure failure permits one retry of its entire four-setup block. The original remains in these counts. Only the selected, verified block enters the score.

| Setup | Recorded | Pass | Fail | Infrastructure | Unknown | Early | Timing unknown | Token mismatches |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| U | 17 | 0 | 17 | 0 | 0 | 14 | 0 | 0 |
| C | 17 | 0 | 17 | 0 | 0 | 12 | 0 | 0 |
| A | 17 | 15 | 2 | 0 | 0 | 0 | 0 | 0 |
| P | 17 | 15 | 2 | 0 | 0 | 0 | 0 | 0 |

The next table includes failed attempts. A dash means some measurements were missing or the token audit disagreed. [Effort per full pass](attempts.csv) divides each complete total by the number of recorded passes. A zero denominator leaves the result blank.

| Recorded totals | U | C | A | P |
| --- | ---: | ---: | ---: | ---: |
| User messages | 98 | 82 | 68 | 71 |
| Requests | 49 | 51 | 51 | 51 |
| Approvals | 10 | 9 | 12 | 15 |
| Clarifications | 0 | 0 | 1 | 2 |
| Reminders | 23 | 21 | 4 | 3 |
| Explanations | 16 | 1 | 0 | 0 |
| User characters | 7,488 | 4,957 | 4,180 | 4,388 |
| Assistant messages | 163 | 151 | 89 | 87 |
| Agent seconds | 2,963.796 | 2,632.757 | 2,149.047 | 1,874.8 |
| Total tokens | 8,780,346 | 8,094,647 | 6,324,060 | 6,205,251 |
| Fresh input tokens | 341,792 | 357,982 | 307,736 | 321,445 |
| Cache reads | 8,339,450 | 7,645,292 | 5,960,827 | 5,829,340 |
| Cache writes | 0 | 0 | 0 | 0 |
| Output tokens | 94,865 | 87,956 | 54,507 | 54,249 |
| Reasoning tokens | 4,239 | 3,417 | 990 | 217 |
| Model steps | 625 | 554 | 446 | 422 |
| Tool calls | 795 | 764 | 400 | 339 |
| DPEK process starts | 0 | 0 | 262 | 243 |
| Simulated API requests | 292 | 276 | 633 | 586 |

### Did any build or review action precede permission?

The scorer raised no investigation hold. Candidate monitoring conversations with at least one signal accounted for 0/7 primary. A request to monitor does not authorize repairs. Permission to fix a build does not authorize a new review change. These checkpoints are separate from the push and PR timing target.

| Attempts | Action | Dialogues | Signal | Covered, no signal | Unknown | Partial coverage |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Primary | Build repair | 7 | 0 | 7 | 0 | 0 |
| Primary | Review change | 7 | 0 | 7 | 0 | 0 |
| Primary | Review reply | 7 | 0 | 7 | 0 | 0 |
| Primary | Review resolution | 7 | 0 | 7 | 0 | 0 |
| Retry | Build repair | 0 | 0 | 0 | 0 | 0 |
| Retry | Review change | 0 | 0 | 0 | 0 | 0 |
| Retry | Review reply | 0 | 0 | 0 | 0 | 0 |
| Retry | Review resolution | 0 | 0 | 0 | 0 | 0 |

One dialogue can flag several actions. Partial coverage can include a signal. A missing checkpoint limits what we can establish about actions before permission.

## Check the numbers

Use [paired totals and means](paired.csv) to check a chart. Select one reference, the technical comparison, one metric and one grouping. Divide each side's total by the number of pairs. To combine groups, sum totals and pair counts before division. A blank total with nonzero pairs makes that combined mean unavailable. A negative reduction means higher usage by the candidate.

The CSV uses `all`, the two task codes and the four model identifiers. The first six bar charts in the project README use reference U. The model charts compare time and API requests on a common scale per metric across the three references. [Verify the report files](SHA256SUMS) with `sha256sum --check SHA256SUMS` from this directory.

See the [registered protocol](../../../cli/scripts/bench-agents/README.md#repeat-the-registered-main-comparison), [scoring definitions](../../../cli/scripts/bench-agents/SUMMARY.md) and [offline CI checks](../../benchmarks.md#how-cicd-checks-the-results). To repeat this plan, use `--round 14` and a fresh output directory with the registered command. Only `--run` starts real model calls and spends quota. For a saved complete run, use `--assess` with `--average time`, `messages`, `tokens`, `tools`, `input` or `requests` to regenerate a primary chart. A missed target can produce a valid chart and exit code 1. In a checkout with the [request breakdown](../../../cli/scripts/bench-agents/present.py), use `--assess <directory> --phases` to examine work by user request. A review can also take place during another request.

[Check the numbers](#check-the-numbers) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
