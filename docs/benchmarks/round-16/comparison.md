## Agent comparison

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

### Time and messages

Read each arrow from the ordinary agent to DPEK. Averages use only pairs where both agents passed the technical checks on the same task and model. Agent time excludes human waiting. A dash means unavailable. The workflow and model rows describe the same runs, so do not add them together.

| Group | Full success | Pairs | Seconds | Time with DPEK | User messages |
| --- | ---: | ---: | ---: | ---: | ---: |
| All workflows | 0/31 → 30/31 | 23 | 196.7 → 115.6 | 41.2% less | 6.0 → 3.9 |
| Story, pull request and a requested change | 0/16 → 15/16 | 14 | 133.7 → 77.9 | 41.7% less | 5.3 → 3.1 |
| Story, failed build and follow-up review | 0/15 → 15/15 | 9 | 294.6 → 174.3 | 40.8% less | 7.2 → 5.1 |
| Luna | 0/8 → 7/8 | 5 | 250.0 → 144.4 | 42.2% less | 7.6 → 4.6 |
| Terra | 0/8 → 8/8 | 5 | 138.7 → 84.6 | 39.0% less | 5.2 → 3.4 |
| Sol | 0/7 → 7/7 | 5 | 136.3 → 96.4 | 29.3% less | 5.4 → 3.4 |
| Astra | 0/8 → 8/8 | 8 | 237.3 → 129.1 | 45.6% less | 6.0 → 4.0 |

### Average per paired workflow

The same 23 pairs are used for every row. Changes compare totals before rounding. Tokens include reused context and do not measure the bill.

| Measure | Without DPEK | With DPEK | Change |
| --- | ---: | ---: | ---: |
| Agent time (seconds) | 196.7 | 115.6 | 41.2% less |
| User messages | 6.0 | 3.9 | 36.0% less |
| Reminders and explanations | 2.4 | 0.0 | 100.0% less |
| Tokens including cache | 531,029.0 | 322,900.7 | 39.2% less |
| Fresh input tokens | 21,108.0 | 17,121.0 | 18.9% less |
| Output tokens | 5,801.0 | 3,072.8 | 47.0% less |
| Tool calls | 51.0 | 18.6 | 63.6% less |
| API requests | 17.6 | 29.7 | 68.8% more |

### Resource use with DPEK by group

| Group | Pairs | Total tokens | Fresh input | Tool calls | API requests |
| --- | ---: | ---: | ---: | ---: | ---: |
| All workflows | 23 | 39.2% less | 18.9% less | 63.6% less | 68.8% more |
| Story, pull request and a requested change | 14 | 35.4% less | 13.7% less | 61.3% less | 84.7% more |
| Story, failed build and follow-up review | 9 | 41.1% less | 22.7% less | 65.3% less | 62.8% more |
| Luna | 5 | 37.2% less | 26.1% less | 56.9% less | 80.0% more |
| Terra | 5 | 24.5% less | 15.3% less | 63.2% less | 75.9% more |
| Sol | 5 | 23.7% less | 6.4% less | 51.1% less | 96.8% more |
| Astra | 8 | 50.7% less | 20.0% less | 71.9% less | 49.4% more |

### Other comparisons

Each reference has its own matching pairs. The last three rows require full success on both sides.

| Reference | Match | Pairs | Seconds | Time | Tokens | Tool calls |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Without DPEK | technical | 23 | 196.7 → 115.6 | 41.2% less | 39.2% less | 63.6% less |
| Team files only | technical | 28 | 169.8 → 119.6 | 29.6% less | 29.0% less | 60.6% less |
| DPEK 1.4.0 | technical | 27 | 149.9 → 116.3 | 22.4% less | 18.9% less | 25.5% less |
| Without DPEK | full | 0 | — → — | — | — | — |
| Team files only | full | 0 | — → — | — | — | — |
| DPEK 1.4.0 | full | 27 | 149.9 → 116.3 | 22.4% less | 18.9% less | 25.5% less |

### Total work including failures and retries

These sums include all recorded attempts, including work in replaced blocks. They have different denominators from the paired averages. An incomplete measurement has no total.

| Setup | Attempts | Failed | Infrastructure errors | Seconds | Tokens | Tool calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Without DPEK | 38 | 34 | 4 | 8,699.2 | — (34/38 measured) | 1,916.0 |
| Team files only | 38 | 33 | 5 | 7,901.8 | — (33/38 measured) | 1,754.0 |
| DPEK 1.4.0 | 38 | 5 | 3 | 6,566.0 | — (35/38 measured) | 935.0 |
| With DPEK | 38 | 1 | 2 | 5,245.2 | — (36/38 measured) | 730.0 |
