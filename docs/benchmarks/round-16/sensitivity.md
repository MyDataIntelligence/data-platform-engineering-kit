# How much did a sleeping laptop change the comparison?

The first row contains the registered comparison. The following rows are diagnostic checks. Each removes complete groups so the model, task and repetition still match. Changes are relative to the ordinary agent, with negative percentages indicating less time or fewer resources. Each row uses only pairs that passed the technical checks for both agents.

The local operating system recorded two suspends during the first 128 attempts. Seven of the eleven timeouts fell in windows spanning a suspend. One other attempt spanning a suspend returned an assessable result. Four timeouts occurred outside both windows. The timestamps bound the work from creation of the attempt directory to storage of the result. They show overlap, and cannot determine the cause of an individual timeout.

`suspends.csv` contains the number of suspends bracketed by those timestamps. The first exclusion applies only to attempts that remained in the comparison. The second also drops replacement groups whose original attempts bracketed a suspend. The last excludes all groups that needed replacement as well.

```sh
python3 -IB sensitivity.py --check
```

| Groups kept | Groups | DPEK passes | Technical pairs | Time | Tokens | Tool calls | Service requests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| All verified groups | 31 | 30 | 23 | -41.2% | -39.2% | -63.6% | +68.8% |
| Exclude selected groups spanning a suspend | 31 | 30 | 23 | -41.2% | -39.2% | -63.6% | +68.8% |
| Exclude groups where any attempt spanned a suspend | 27 | 26 | 20 | -40.7% | -37.2% | -63.1% | +69.1% |
| Exclude those groups and all retries | 26 | 25 | 19 | -40.6% | -35.2% | -62.1% | +70.8% |
