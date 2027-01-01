## Agent work by user request

**Insufficient evidence for all targets.** 31/32 blocks verified, 144 attempts recorded, 4 blocks replaced after infrastructure errors.

Each agent starts with the same short request. The ordinary agent gets no team instructions. Real models use local repositories, simulated services and scripted follow-ups.

### Did the work meet the requirements?

Full success includes the team rules. Technical delivery checks the code, tests and final state. Success counts use verified blocks. Timing warnings include every recorded attempt, even before a retry. Partial coverage means some permission checks could not be observed.

| Setup | Full success | Technical delivery | Early publication | Early CI or review signals |
| --- | ---: | ---: | ---: | ---: |
| Without DPEK | 0/31 | 25/31 | 32/36 (2 unknown) | 6/19 (partial coverage) |
| Team files only | 0/31 | 23/31 | 30/36 (1 unknown) | 4/19 (partial coverage) |
| DPEK 1.4.0 | 25/31 | 28/31 | 0/36 | 1/19 (partial coverage) |
| With DPEK | 30/31 | 30/31 | 0/36 | 0/19 |

Each cost table uses pairs where both agents delivered technically. Messages count all scripted user turns. Other columns show means per pair, including reused input in tokens. Agent time excludes human waiting.

An unsent request contributes zero. A dash means a measurement is missing or disagrees with the conversation total, or there are no pairs. The last row uses only pairs where both agents got the same review request. It overlaps the other rows. A review can also be handled during another turn. Use `--markdown` to see costs of failed attempts and the averages by model.

### All workflows · Without DPEK → With DPEK · 25 pairs

| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story | 25 → 25 | 61.5 → 32.7 | 106,706.6 → 53,981.8 | 20.9 → 5.2 | 12.8 → 6.0 | 5.4 → 4.0 |
| Publish | 25 → 25 | 8.1 → 13.9 | 18,689.4 → 34,590.0 | 1.0 → 2.0 | 1.8 → 3.0 | 0.7 → 6.3 |
| Monitor | 11 → 11 | 7.6 → 4.2 | 32,204.4 → 17,651.6 | 1.9 → 0.6 | 1.7 → 1.3 | 1.1 → 3.1 |
| Repair build | 11 → 11 | 24.8 → 20.1 | 103,475.6 → 64,625.4 | 6.9 → 3.3 | 4.6 → 4.0 | 3.3 → 5.1 |
| Review | 19 → 25 | 30.9 → 43.1 | 102,201.7 → 136,717.0 | 7.4 → 6.8 | 5.6 → 7.9 | 2.4 → 12.2 |
| Reminders and explanations | 54 → 1 | 41.3 → 0.4 | 107,555.9 → 2,452.3 | 8.4 → 0.1 | 8.4 → 0.2 | 3.1 → 0.2 |
| Check again | 10 → 0 | 14.3 → 0.0 | 67,691.7 → 0.0 | 3.5 → 0.0 | 2.2 → 0.0 | 2.3 → 0.0 |
| Clarify or confirm | 0 → 2 | 0.0 → 3.3 | 0.0 → 6,320.7 | 0.0 → 0.4 | 0.0 → 0.5 | 0.0 → 0.0 |
| All requests | 155 → 100 | 188.6 → 117.8 | 538,525.3 → 316,338.8 | 50.0 → 18.5 | 37.1 → 22.8 | 18.2 → 30.9 |
| Same review request (19 pairs) | 19 → 19 | 40.7 → 37.0 | 134,475.9 → 108,930.6 | 9.7 → 6.3 | 7.3 → 7.5 | 3.1 → 8.9 |

### All workflows · Team files only → With DPEK · 22 pairs

| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story | 22 → 22 | 62.0 → 32.4 | 109,453.1 → 53,763.0 | 21.7 → 5.2 | 13.5 → 6.0 | 5.1 → 3.8 |
| Publish | 22 → 22 | 7.6 → 14.3 | 20,221.7 → 35,277.4 | 1.3 → 2.0 | 2.1 → 3.0 | 0.7 → 6.1 |
| Monitor | 8 → 8 | 6.2 → 3.9 | 24,442.5 → 14,955.7 | 1.8 → 0.5 | 1.5 → 1.1 | 1.2 → 2.5 |
| Repair build | 8 → 8 | 18.7 → 15.4 | 74,203.3 → 52,870.0 | 5.7 → 2.6 | 3.7 → 3.3 | 2.6 → 4.0 |
| Review | 18 → 22 | 34.8 → 39.4 | 101,716.5 → 128,156.9 | 8.9 → 6.7 | 6.5 → 7.8 | 2.5 → 10.6 |
| Reminders and explanations | 25 → 1 | 20.6 → 0.5 | 64,139.5 → 2,786.7 | 4.4 → 0.1 | 4.8 → 0.2 | 1.7 → 0.2 |
| Check again | 6 → 0 | 11.8 → 0.0 | 53,049.4 → 0.0 | 2.7 → 0.0 | 1.8 → 0.0 | 1.6 → 0.0 |
| Clarify or confirm | 0 → 3 | 0.0 → 3.3 | 0.0 → 8,134.4 | 0.0 → 0.5 | 0.0 → 0.6 | 0.0 → 0.3 |
| All requests | 109 → 86 | 161.7 → 109.2 | 447,226.1 → 295,944.1 | 46.5 → 17.7 | 34.0 → 22.0 | 15.5 → 27.6 |
| Same review request (18 pairs) | 18 → 18 | 42.6 → 36.5 | 124,320.2 → 111,125.1 | 10.8 → 6.3 | 8.0 → 7.5 | 3.1 → 8.2 |

### All workflows · DPEK 1.4.0 → With DPEK · 27 pairs

| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story | 27 → 27 | 38.9 → 31.9 | 73,899.1 → 53,833.4 | 8.6 → 5.2 | 8.0 → 6.0 | 3.9 → 4.0 |
| Publish | 27 → 27 | 18.7 → 14.3 | 57,307.2 → 36,122.0 | 3.6 → 2.0 | 4.7 → 3.0 | 7.4 → 6.2 |
| Monitor | 12 → 12 | 6.1 → 4.3 | 27,423.3 → 18,502.7 | 1.3 → 0.6 | 1.9 → 1.3 | 3.1 → 3.1 |
| Repair build | 12 → 12 | 31.0 → 19.7 | 85,629.4 → 66,112.0 | 4.3 → 3.3 | 4.6 → 4.0 | 8.5 → 5.0 |
| Review | 26 → 27 | 49.1 → 42.6 | 161,083.6 → 141,843.0 | 7.7 → 6.9 | 8.8 → 8.0 | 16.0 → 12.2 |
| Reminders and explanations | 0 → 1 | 0.0 → 0.4 | 0.0 → 2,270.7 | 0.0 → 0.1 | 0.0 → 0.1 | 0.0 → 0.2 |
| Check again | 0 → 0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 |
| Clarify or confirm | 0 → 4 | 0.0 → 4.5 | 0.0 → 10,283.4 | 0.0 → 0.7 | 0.0 → 0.8 | 0.0 → 0.2 |
| All requests | 104 → 110 | 143.9 → 117.6 | 405,342.7 → 328,967.2 | 25.4 → 18.7 | 27.9 → 23.4 | 39.0 → 30.9 |
| Same review request (26 pairs) | 26 → 26 | 51.0 → 40.6 | 167,279.1 → 135,236.7 | 8.0 → 6.8 | 9.1 → 7.9 | 16.6 → 11.7 |

### Story, pull request and a requested change · Without DPEK → With DPEK · 14 pairs

| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story | 14 → 14 | 47.4 → 29.8 | 81,739.4 → 53,120.4 | 17.8 → 5.1 | 11.1 → 6.1 | 2.8 → 3.0 |
| Publish | 14 → 14 | 8.3 → 13.1 | 18,262.5 → 31,383.9 | 1.0 → 1.9 | 1.9 → 2.9 | 0.7 → 6.4 |
| Monitor | 0 → 0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 |
| Repair build | 0 → 0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 |
| Review | 14 → 14 | 35.6 → 30.7 | 86,899.7 → 89,819.0 | 8.0 → 6.0 | 6.1 → 7.0 | 1.3 → 4.9 |
| Reminders and explanations | 30 → 0 | 39.5 → 0.0 | 98,092.3 → 0.0 | 8.3 → 0.0 | 8.5 → 0.0 | 3.1 → 0.0 |
| Check again | 0 → 0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 |
| Clarify or confirm | 0 → 0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 |
| All requests | 72 → 42 | 130.8 → 73.6 | 284,993.9 → 174,323.4 | 35.1 → 13.1 | 27.6 → 16.1 | 7.9 → 14.3 |
| Same review request (14 pairs) | 14 → 14 | 35.6 → 30.7 | 86,899.7 → 89,819.0 | 8.0 → 6.0 | 6.1 → 7.0 | 1.3 → 4.9 |

### Story, failed build and follow-up review · Without DPEK → With DPEK · 11 pairs

| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story | 11 → 11 | 79.5 → 36.4 | 138,483.0 → 55,078.2 | 24.8 → 5.4 | 15.1 → 5.9 | 8.6 → 5.3 |
| Publish | 11 → 11 | 7.9 → 14.9 | 19,232.8 → 38,670.5 | 1.0 → 2.0 | 1.6 → 3.0 | 0.6 → 6.2 |
| Monitor | 11 → 11 | 17.2 → 9.6 | 73,191.9 → 40,117.3 | 4.3 → 1.4 | 3.9 → 2.9 | 2.5 → 7.0 |
| Repair build | 11 → 11 | 56.4 → 45.7 | 235,171.8 → 146,875.8 | 15.7 → 7.5 | 10.5 → 9.0 | 7.5 → 11.5 |
| Review | 5 → 11 | 25.0 → 58.8 | 121,676.9 → 196,405.3 | 6.6 → 7.9 | 4.8 → 9.1 | 3.7 → 21.5 |
| Reminders and explanations | 24 → 1 | 43.6 → 1.0 | 119,600.5 → 5,573.5 | 8.5 → 0.3 | 8.3 → 0.4 | 3.1 → 0.5 |
| Check again | 10 → 0 | 32.5 → 0.0 | 153,844.7 → 0.0 | 8.0 → 0.0 | 4.9 → 0.0 | 5.2 → 0.0 |
| Clarify or confirm | 0 → 2 | 0.0 → 7.6 | 0.0 → 14,365.3 | 0.0 → 1.0 | 0.0 → 1.2 | 0.0 → 0.0 |
| All requests | 83 → 58 | 262.1 → 174.0 | 861,201.6 → 497,085.7 | 69.0 → 25.4 | 49.1 → 31.5 | 31.2 → 52.0 |
| Same review request (5 pairs) | 5 → 5 | 55.0 → 54.6 | 267,689.2 → 162,443.2 | 14.6 → 7.2 | 10.6 → 8.8 | 8.2 → 20.2 |
