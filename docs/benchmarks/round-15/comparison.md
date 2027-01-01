## Agent comparison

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

### Time and messages

Read each arrow from the ordinary agent to DPEK. Averages use only pairs where both agents passed the technical checks on the same task and model. Agent time excludes human waiting. A dash means unavailable. The workflow and model rows describe the same runs, so do not add them together.

| Group | Full success | Pairs | Seconds | Time with DPEK | User messages |
| --- | ---: | ---: | ---: | ---: | ---: |
| All workflows | 0/31 → 30/31 | 25 | 188.6 → 117.8 | 37.5% less | 6.2 → 4.0 |
| Story, pull request and a requested change | 0/16 → 15/16 | 14 | 130.8 → 73.6 | 43.7% less | 5.1 → 3.0 |
| Story, failed build and follow-up review | 0/15 → 15/15 | 11 | 262.1 → 174.0 | 33.6% less | 7.5 → 5.3 |
| Luna | 0/8 → 7/8 | 6 | 216.7 → 148.4 | 31.5% less | 7.5 → 4.8 |
| Terra | 0/8 → 8/8 | 6 | 159.9 → 96.2 | 39.8% less | 5.7 → 3.7 |
| Sol | 0/8 → 8/8 | 6 | 155.3 → 103.9 | 33.1% less | 5.8 → 3.7 |
| Astra | 0/7 → 7/7 | 7 | 217.6 → 121.8 | 44.0% less | 5.9 → 3.9 |

### Average per paired workflow

The same 25 pairs are used for every row. Changes compare totals before rounding. Tokens include reused context and do not measure the bill.

| Measure | Without DPEK | With DPEK | Change |
| --- | ---: | ---: | ---: |
| Agent time (seconds) | 188.6 | 117.8 | 37.5% less |
| User messages | 6.2 | 4.0 | 35.5% less |
| Reminders and explanations | 2.6 | 0.0 | 98.4% less |
| Tokens including cache | 538,525.3 | 316,338.8 | 41.3% less |
| Fresh input tokens | 21,913.9 | 17,419.0 | 20.5% less |
| Output tokens | 5,944.6 | 3,080.4 | 48.2% less |
| Tool calls | 50.0 | 18.5 | 63.0% less |
| API requests | 18.2 | 30.9 | 70.0% more |

### Resource use with DPEK by group

| Group | Pairs | Total tokens | Fresh input | Tool calls | API requests |
| --- | ---: | ---: | ---: | ---: | ---: |
| All workflows | 25 | 41.3% less | 20.5% less | 63.0% less | 70.0% more |
| Story, pull request and a requested change | 14 | 38.8% less | 6.7% less | 62.7% less | 80.2% more |
| Story, failed build and follow-up review | 11 | 42.3% less | 28.6% less | 63.2% less | 66.8% more |
| Luna | 6 | 33.9% less | 22.8% less | 51.2% less | 103.2% more |
| Terra | 6 | 36.6% less | 16.1% less | 66.3% less | 66.7% more |
| Sol | 6 | 46.3% less | 23.5% less | 60.3% less | 65.6% more |
| Astra | 7 | 49.3% less | 18.1% less | 71.5% less | 45.7% more |

### Other comparisons

Each reference has its own matching pairs. The last three rows require full success on both sides.

| Reference | Match | Pairs | Seconds | Time | Tokens | Tool calls |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Without DPEK | technical | 25 | 188.6 → 117.8 | 37.5% less | 41.3% less | 63.0% less |
| Team files only | technical | 22 | 161.7 → 109.2 | 32.5% less | 33.8% less | 62.0% less |
| DPEK 1.4.0 | technical | 27 | 143.9 → 117.6 | 18.2% less | 18.8% less | 26.2% less |
| Without DPEK | full | 0 | — → — | — | — | — |
| Team files only | full | 0 | — → — | — | — | — |
| DPEK 1.4.0 | full | 24 | 150.9 → 123.6 | 18.1% less | 17.9% less | 25.8% less |

### Total work including failures and retries

These sums include all recorded attempts, including work in replaced blocks. They have different denominators from the paired averages. An incomplete measurement has no total.

| Setup | Attempts | Failed | Infrastructure errors | Seconds | Tokens | Tool calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Without DPEK | 36 | 33 | 3 | 7,846.4 | — (33/36 measured) | 1,798.0 |
| Team files only | 36 | 33 | 3 | 6,969.7 | — (33/36 measured) | 1,671.0 |
| DPEK 1.4.0 | 36 | 6 | 3 | 6,104.1 | — (33/36 measured) | 871.0 |
| With DPEK | 36 | 1 | 0 | 4,402.4 | 12,122,194.0 | 684.0 |
