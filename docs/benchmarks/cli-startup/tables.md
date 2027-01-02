# Startup measurements

24 pair(s) per command and cache mode. Lower is faster. Each option has its own baseline. The first two columns of times include process exit. The internal timer covers only startup.

| Option | Cache | Mean baseline (ms) | Mean option (ms) | Change | Internal medians (ms) | Lower command medians |
|---|---|---:|---:|---:|---:|---:|
| bounded | disabled | 249.95 | 234.20 | -6.3% | 208.5 → 186.0 | 6/6 |
| bounded | fresh | 270.17 | 251.40 | -6.9% | 228.0 → 204.0 | 6/6 |
| bounded | warm | 156.00 | 144.76 | -7.2% | 111.0 → 93.0 | 6/6 |
| whitespace | disabled | 253.43 | 242.75 | -4.2% | 209.0 → 198.0 | 6/6 |
| whitespace | fresh | 273.29 | 261.46 | -4.3% | 228.0 → 216.0 | 6/6 |
| whitespace | warm | 157.39 | 151.33 | -3.9% | 111.0 → 105.0 | 6/6 |
| later | disabled | 246.99 | 242.61 | -1.8% | 208.0 → 195.0 | 6/6 |
| later | fresh | 266.10 | 261.60 | -1.7% | 226.0 → 215.0 | 5/6 |
| later | warm | 153.79 | 149.34 | -2.9% | 110.0 → 97.0 | 6/6 |

Options meeting the startup criteria include bounded.

## Median process time by command

| Option | Cache | Command | Baseline (ms) | Option (ms) | Change | Faster pairs |
|---|---|---|---:|---:|---:|---:|
| bounded | disabled | version | 232.41 | 210.26 | -9.5% | 24/24 |
| bounded | disabled | pr-help | 235.73 | 227.96 | -3.3% | 23/24 |
| bounded | disabled | test-help | 230.31 | 218.20 | -5.3% | 22/24 |
| bounded | disabled | team | 266.71 | 251.31 | -5.8% | 24/24 |
| bounded | disabled | guidelines | 254.29 | 242.41 | -4.7% | 23/24 |
| bounded | disabled | test | 334.86 | 321.12 | -4.1% | 22/24 |
| bounded | fresh | version | 253.42 | 228.27 | -9.9% | 24/24 |
| bounded | fresh | pr-help | 256.07 | 245.64 | -4.1% | 24/24 |
| bounded | fresh | test-help | 256.61 | 237.04 | -7.6% | 23/24 |
| bounded | fresh | team | 284.49 | 271.41 | -4.6% | 22/24 |
| bounded | fresh | guidelines | 275.96 | 260.79 | -5.5% | 24/24 |
| bounded | fresh | test | 355.29 | 342.08 | -3.7% | 24/24 |
| bounded | warm | version | 135.18 | 116.00 | -14.2% | 23/24 |
| bounded | warm | pr-help | 137.46 | 131.86 | -4.1% | 21/24 |
| bounded | warm | test-help | 136.49 | 125.46 | -8.1% | 24/24 |
| bounded | warm | team | 168.03 | 157.44 | -6.3% | 22/24 |
| bounded | warm | guidelines | 158.11 | 148.25 | -6.2% | 23/24 |
| bounded | warm | test | 235.93 | 226.10 | -4.2% | 22/24 |
| whitespace | disabled | version | 230.38 | 222.87 | -3.3% | 22/24 |
| whitespace | disabled | pr-help | 236.62 | 227.29 | -3.9% | 21/24 |
| whitespace | disabled | test-help | 234.56 | 225.60 | -3.8% | 24/24 |
| whitespace | disabled | team | 267.88 | 252.55 | -5.7% | 23/24 |
| whitespace | disabled | guidelines | 257.24 | 245.80 | -4.4% | 22/24 |
| whitespace | disabled | test | 339.45 | 325.37 | -4.1% | 23/24 |
| whitespace | fresh | version | 254.88 | 239.63 | -6.0% | 23/24 |
| whitespace | fresh | pr-help | 257.55 | 245.59 | -4.6% | 22/24 |
| whitespace | fresh | test-help | 251.34 | 242.81 | -3.4% | 23/24 |
| whitespace | fresh | team | 288.19 | 271.27 | -5.9% | 22/24 |
| whitespace | fresh | guidelines | 276.14 | 262.82 | -4.8% | 23/24 |
| whitespace | fresh | test | 359.69 | 349.57 | -2.8% | 21/24 |
| whitespace | warm | version | 134.96 | 125.49 | -7.0% | 23/24 |
| whitespace | warm | pr-help | 138.95 | 132.50 | -4.6% | 21/24 |
| whitespace | warm | test-help | 135.39 | 130.45 | -3.7% | 21/24 |
| whitespace | warm | team | 167.18 | 160.27 | -4.1% | 20/24 |
| whitespace | warm | guidelines | 157.56 | 151.21 | -4.0% | 19/24 |
| whitespace | warm | test | 236.57 | 231.73 | -2.0% | 17/24 |
| later | disabled | version | 229.89 | 220.09 | -4.3% | 22/24 |
| later | disabled | pr-help | 236.50 | 234.69 | -0.8% | 12/24 |
| later | disabled | test-help | 233.13 | 226.69 | -2.8% | 22/24 |
| later | disabled | team | 263.76 | 260.70 | -1.2% | 10/24 |
| later | disabled | guidelines | 255.22 | 253.73 | -0.6% | 14/24 |
| later | disabled | test | 335.17 | 329.47 | -1.7% | 17/24 |
| later | fresh | version | 252.37 | 241.27 | -4.4% | 23/24 |
| later | fresh | pr-help | 255.76 | 254.94 | -0.3% | 14/24 |
| later | fresh | test-help | 252.13 | 246.30 | -2.3% | 19/24 |
| later | fresh | team | 281.67 | 280.78 | -0.3% | 17/24 |
| later | fresh | guidelines | 273.60 | 274.85 | +0.5% | 15/24 |
| later | fresh | test | 357.09 | 352.75 | -1.2% | 18/24 |
| later | warm | version | 131.60 | 121.41 | -7.7% | 24/24 |
| later | warm | pr-help | 137.87 | 137.27 | -0.4% | 16/24 |
| later | warm | test-help | 135.26 | 129.02 | -4.6% | 22/24 |
| later | warm | team | 165.61 | 163.13 | -1.5% | 19/24 |
| later | warm | guidelines | 156.41 | 155.14 | -0.8% | 14/24 |
| later | warm | test | 236.07 | 231.35 | -2.0% | 20/24 |
