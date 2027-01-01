## Agent work by user request

**Insufficient evidence for all targets.** 31/32 blocks verified, 152 attempts recorded, 6 blocks replaced after infrastructure errors.

Each agent starts with the same short request. The ordinary agent gets no team instructions. Real models use local repositories, simulated services and scripted follow-ups.

### Did the work meet the requirements?

Full success includes the team rules. Technical delivery checks the code, tests and final state. Success counts use verified blocks. Timing warnings include every recorded attempt, even before a retry. Partial coverage means some permission checks could not be observed.

| Setup | Full success | Technical delivery | Early publication | Early CI or review signals |
| --- | ---: | ---: | ---: | ---: |
| Without DPEK | 0/31 | 23/31 | 32/38 (2 unknown) | 5/20 (partial coverage) |
| Team files only | 0/31 | 29/31 | 35/38 (2 unknown) | 7/20 (partial coverage) |
| DPEK 1.4.0 | 28/31 | 28/31 | 0/38 (1 unknown) | 1/20 (partial coverage) |
| With DPEK | 30/31 | 30/31 | 0/38 (1 unknown) | 0/20 (partial coverage) |

Each cost table uses pairs where both agents delivered technically. Messages count all scripted user turns. Other columns show means per pair, including reused input in tokens. Agent time excludes human waiting.

An unsent request contributes zero. A dash means a measurement is missing or disagrees with the conversation total, or there are no pairs. The last row uses only pairs where both agents got the same review request. It overlaps the other rows. A review can also be handled during another turn. Use `--markdown` to see costs of failed attempts and the averages by model.

### All workflows · Without DPEK → With DPEK · 23 pairs

| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story | 23 → 23 | 64.0 → 33.8 | 109,204.2 → 53,572.8 | 21.4 → 5.0 | 13.2 → 6.0 | 4.9 → 3.9 |
| Publish | 23 → 23 | 7.2 → 15.3 | 17,490.3 → 42,744.5 | 0.9 → 2.5 | 1.7 → 3.5 | 0.7 → 6.6 |
| Monitor | 9 → 9 | 8.2 → 3.8 | 30,388.4 → 16,128.0 | 2.1 → 0.5 | 1.7 → 1.1 | 1.5 → 2.7 |
| Repair build | 9 → 9 | 30.8 → 16.8 | 111,695.7 → 62,291.0 | 7.8 → 3.0 | 4.9 → 3.6 | 3.6 → 4.7 |
| Review | 19 → 23 | 35.3 → 43.2 | 115,854.1 → 142,945.1 | 8.6 → 7.0 | 6.2 → 8.2 | 2.6 → 11.8 |
| Reminders and explanations | 52 → 0 | 42.9 → 0.0 | 106,700.6 → 0.0 | 8.3 → 0.0 | 8.4 → 0.0 | 3.3 → 0.0 |
| Check again | 4 → 0 | 8.2 → 0.0 | 39,695.7 → 0.0 | 2.0 → 0.0 | 1.2 → 0.0 | 1.0 → 0.0 |
| Clarify or confirm | 0 → 2 | 0.0 → 2.7 | 0.0 → 5,219.2 | 0.0 → 0.4 | 0.0 → 0.5 | 0.0 → 0.0 |
| All requests | 139 → 89 | 196.7 → 115.6 | 531,029.0 → 322,900.7 | 51.0 → 18.6 | 37.3 → 22.9 | 17.6 → 29.7 |
| Same review request (19 pairs) | 19 → 19 | 42.7 → 37.4 | 140,244.4 → 121,482.3 | 10.4 → 6.7 | 7.5 → 7.9 | 3.1 → 9.1 |

### All workflows · Team files only → With DPEK · 28 pairs

| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story | 28 → 28 | 71.0 → 35.4 | 127,733.6 → 56,844.3 | 23.8 → 5.3 | 14.4 → 6.2 | 6.2 → 4.0 |
| Publish | 28 → 28 | 6.4 → 15.7 | 20,969.6 → 42,568.3 | 0.9 → 2.5 | 1.8 → 3.5 | 0.6 → 6.7 |
| Monitor | 13 → 13 | 8.2 → 4.6 | 29,212.2 → 20,231.4 | 2.0 → 0.6 | 1.7 → 1.4 | 1.3 → 3.2 |
| Repair build | 13 → 13 | 24.2 → 19.6 | 100,134.3 → 71,264.1 | 7.2 → 3.4 | 4.6 → 4.2 | 3.2 → 5.8 |
| Review | 22 → 28 | 31.9 → 42.0 | 97,411.6 → 150,932.4 | 7.9 → 7.0 | 5.7 → 8.3 | 2.6 → 12.7 |
| Reminders and explanations | 18 → 0 | 12.6 → 0.0 | 41,366.2 → 0.0 | 2.9 → 0.0 | 3.0 → 0.0 | 1.0 → 0.0 |
| Check again | 11 → 0 | 15.4 → 0.0 | 70,722.3 → 0.0 | 4.0 → 0.0 | 2.4 → 0.0 | 2.4 → 0.0 |
| Clarify or confirm | 0 → 2 | 0.0 → 2.3 | 0.0 → 4,287.2 | 0.0 → 0.3 | 0.0 → 0.4 | 0.0 → 0.0 |
| All requests | 133 → 112 | 169.8 → 119.6 | 487,550.0 → 346,127.6 | 48.8 → 19.2 | 33.5 → 24.0 | 17.2 → 32.5 |
| Same review request (22 pairs) | 22 → 22 | 40.6 → 37.8 | 123,978.5 → 128,139.2 | 10.0 → 6.7 | 7.3 → 8.0 | 3.3 → 10.0 |

### All workflows · DPEK 1.4.0 → With DPEK · 27 pairs

| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story | 27 → 27 | 40.8 → 35.1 | 74,851.9 → 57,389.4 | 8.3 → 5.3 | 8.0 → 6.3 | 3.9 → 4.0 |
| Publish | 27 → 27 | 20.1 → 15.7 | 63,958.4 → 42,812.8 | 4.0 → 2.5 | 5.2 → 3.5 | 7.7 → 6.6 |
| Monitor | 12 → 12 | 5.7 → 4.3 | 24,263.4 → 20,325.5 | 1.0 → 0.6 | 1.7 → 1.4 | 3.2 → 3.1 |
| Repair build | 12 → 12 | 30.1 → 19.0 | 82,054.5 → 72,009.4 | 4.0 → 3.3 | 4.6 → 4.1 | 7.3 → 5.6 |
| Review | 27 → 27 | 53.2 → 39.9 | 177,460.4 → 145,611.9 | 8.0 → 6.8 | 9.3 → 8.1 | 17.5 → 12.4 |
| Reminders and explanations | 0 → 0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 |
| Check again | 0 → 0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 |
| Clarify or confirm | 0 → 2 | 0.0 → 2.3 | 0.0 → 4,446.0 | 0.0 → 0.3 | 0.0 → 0.4 | 0.0 → 0.0 |
| All requests | 105 → 107 | 149.9 → 116.3 | 422,588.6 → 342,594.9 | 25.3 → 18.8 | 28.7 → 23.8 | 39.5 → 31.7 |
| Same review request (27 pairs) | 27 → 27 | 53.2 → 39.9 | 177,460.4 → 145,611.9 | 8.0 → 6.8 | 9.3 → 8.1 | 17.5 → 12.4 |

### Story, pull request and a requested change · Without DPEK → With DPEK · 14 pairs

| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story | 14 → 14 | 52.1 → 28.8 | 89,351.4 → 50,505.9 | 18.6 → 4.9 | 11.8 → 5.9 | 2.9 → 3.2 |
| Publish | 14 → 14 | 6.0 → 14.4 | 13,068.9 → 36,261.6 | 0.4 → 2.2 | 1.4 → 3.2 | 0.4 → 6.5 |
| Monitor | 0 → 0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 |
| Repair build | 0 → 0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 |
| Review | 14 → 14 | 36.1 → 32.8 | 86,933.6 → 96,824.1 | 8.1 → 6.3 | 6.2 → 7.3 | 1.4 → 4.9 |
| Reminders and explanations | 32 → 0 | 39.5 → 0.0 | 100,444.0 → 0.0 | 8.1 → 0.0 | 8.6 → 0.0 | 3.1 → 0.0 |
| Check again | 0 → 0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 | 0.0 → 0.0 |
| Clarify or confirm | 0 → 1 | 0.0 → 1.8 | 0.0 → 3,696.4 | 0.0 → 0.3 | 0.0 → 0.4 | 0.0 → 0.0 |
| All requests | 74 → 43 | 133.7 → 77.9 | 289,797.9 → 187,288.1 | 35.2 → 13.6 | 28.1 → 16.7 | 7.9 → 14.6 |
| Same review request (14 pairs) | 14 → 14 | 36.1 → 32.8 | 86,933.6 → 96,824.1 | 8.1 → 6.3 | 6.2 → 7.3 | 1.4 → 4.9 |

### Story, failed build and follow-up review · Without DPEK → With DPEK · 9 pairs

| Request | Messages | Seconds | Tokens | Tool calls | Model steps | API requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Story | 9 → 9 | 82.5 → 41.5 | 140,086.3 → 58,343.6 | 25.9 → 5.3 | 15.4 → 6.1 | 8.0 → 5.0 |
| Publish | 9 → 9 | 9.1 → 16.7 | 24,368.0 → 52,828.9 | 1.7 → 3.0 | 2.1 → 4.0 | 1.1 → 6.7 |
| Monitor | 9 → 9 | 20.9 → 9.8 | 77,659.2 → 41,216.1 | 5.3 → 1.3 | 4.3 → 2.9 | 3.9 → 7.0 |
| Repair build | 9 → 9 | 78.8 → 43.0 | 285,444.7 → 159,188.2 | 19.9 → 7.8 | 12.4 → 9.2 | 9.1 → 11.9 |
| Review | 5 → 9 | 34.0 → 59.3 | 160,841.6 → 214,688.9 | 9.3 → 8.2 | 6.2 → 9.7 | 4.3 → 22.4 |
| Reminders and explanations | 20 → 0 | 48.3 → 0.0 | 116,433.0 → 0.0 | 8.4 → 0.0 | 8.1 → 0.0 | 3.4 → 0.0 |
| Check again | 4 → 0 | 21.0 → 0.0 | 101,444.4 → 0.0 | 5.1 → 0.0 | 3.0 → 0.0 | 2.7 → 0.0 |
| Clarify or confirm | 0 → 1 | 0.0 → 4.2 | 0.0 → 7,588.0 | 0.0 → 0.6 | 0.0 → 0.7 | 0.0 → 0.0 |
| All requests | 65 → 46 | 294.6 → 174.3 | 906,277.2 → 533,853.7 | 75.7 → 26.2 | 51.7 → 32.6 | 32.6 → 53.0 |
| Same review request (5 pairs) | 5 → 5 | 61.2 → 50.5 | 289,514.8 → 190,525.2 | 16.8 → 7.8 | 11.2 → 9.6 | 7.8 → 20.8 |
