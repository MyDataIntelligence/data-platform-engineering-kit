# Paired CLI measurements

All values come from the four JSON line files in this directory.

## Time and service requests

Each row covers six pairs, three with each execution order. Time is the mean in milliseconds. Requests and writes are per attempt. A negative percentage means less time.

### Linked pull requests in a story

| Case | Delay | Before | After | Change | First order | Reverse | Requests | Writes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| none | 0 ms | 131.1 | 133.5 | +1.8% | +6.2% | -2.2% | 7 → 7 | 3 |
| none | 25 ms | 313.7 | 298.9 | -4.7% | -8.5% | -0.9% | 7 → 7 | 3 |
| none | 100 ms | 684.7 | 661.5 | -3.4% | -6.8% | -0.1% | 7 → 7 | 3 |
| two | 0 ms | 166.5 | 144.4 | -13.3% | -27.8% | +1.5% | 15 → 13 | 3 |
| two | 25 ms | 466.7 | 386.3 | -17.2% | -15.9% | -18.5% | 15 → 13 | 3 |
| two | 100 ms | 1297.2 | 990.7 | -23.6% | -22.8% | -24.4% | 15 → 13 | 3 |
| three | 0 ms | 222.0 | 201.6 | -9.2% | -14.0% | -4.5% | 24 → 18 | 4 |
| three | 25 ms | 647.2 | 488.2 | -24.6% | -21.8% | -27.2% | 24 → 18 | 4 |
| three | 100 ms | 1789.2 | 1180.7 | -34.0% | -33.6% | -34.4% | 24 → 18 | 4 |
| duplicate | 0 ms | 146.8 | 145.5 | -0.9% | +9.7% | -10.6% | 11 → 11 | 3 |
| duplicate | 25 ms | 410.3 | 414.2 | +1.0% | -4.0% | +6.2% | 11 → 11 | 3 |
| duplicate | 100 ms | 1091.9 | 1098.5 | +0.6% | +1.7% | -0.5% | 11 → 11 | 3 |
| unknown | 0 ms | 142.3 | 165.4 | +16.2% | +14.6% | +18.0% | 11 → 11 | 3 |
| unknown | 25 ms | 414.1 | 415.0 | +0.2% | +0.7% | -0.2% | 11 → 11 | 3 |
| unknown | 100 ms | 1098.9 | 1095.6 | -0.3% | -0.9% | +0.3% | 11 → 11 | 3 |
| denied | 0 ms | 110.4 | 135.4 | +22.6% | +90.4% | -13.3% | 9 → 9 | 3 |
| denied | 25 ms | 359.5 | 356.9 | -0.7% | -3.4% | +2.0% | 9 → 9 | 3 |
| denied | 100 ms | 895.0 | 891.6 | -0.4% | +0.2% | -1.0% | 9 → 9 | 3 |

### PR evidence and a review reply

| Case | Delay | Before | After | Change | First order | Reverse | Requests | Writes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| normal first | 0 ms | 244.5 | 133.0 | -45.6% | -45.4% | -45.8% | 9 → 9 | 3 |
| normal first | 25 ms | 535.7 | 379.9 | -29.1% | -29.4% | -28.7% | 9 → 9 | 3 |
| normal first | 100 ms | 1241.9 | 995.4 | -19.9% | -20.0% | -19.7% | 9 → 9 | 3 |
| normal retry | 0 ms | 234.2 | 125.9 | -46.2% | -45.8% | -46.6% | 6 → 7 | 0 |
| normal retry | 25 ms | 440.6 | 309.0 | -29.9% | -30.3% | -29.4% | 6 → 7 | 0 |
| normal retry | 100 ms | 902.4 | 770.7 | -14.6% | -14.5% | -14.7% | 6 → 7 | 0 |
| short first | 0 ms | 246.9 | 134.0 | -45.7% | -45.6% | -45.9% | 9 → 10 | 3 |
| short first | 25 ms | 531.6 | 410.1 | -22.9% | -23.5% | -22.2% | 9 → 10 | 3 |
| short first | 100 ms | 1234.4 | 1096.2 | -11.2% | -11.1% | -11.3% | 9 → 10 | 3 |
| short retry | 0 ms | 235.0 | 124.6 | -47.0% | -47.0% | -46.9% | 6 → 7 | 0 |
| short retry | 25 ms | 440.8 | 307.5 | -30.2% | -30.9% | -29.6% | 6 → 7 | 0 |
| short retry | 100 ms | 907.3 | 765.3 | -15.6% | -15.4% | -15.9% | 6 → 7 | 0 |

The first complete receipt at 25 ms met the 5% time target across both orders.

## Sources in a failed build

Both formats made the same number of requests. The last two columns give bytes before and after.

| Case | Requests | Log reads | Identified step | Numbered lines | JSON | Text |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| known | 7 | 1 | 1 | 4 | 640 → 782 | 461 → 572 |
| same-error | 7 | 1 | 1 | 2 | 582 → 720 | 407 → 510 |
| crlf | 7 | 1 | 1 | 3 | 610 → 750 | 432 → 539 |
| marker | 7 | 1 | 1 | 12 | 635 → 761 | 447 → 561 |
| trimmed | 7 | 1 | 1 | 2 | 582 → 720 | 407 → 510 |
| long-line | 7 | 1 | 1 | 2 | 786 → 929 | 610 → 717 |
| wide | 7 | 1 | 1 | 0 | 2910 → 3052 | 2732 → 2871 |
| hidden | 7 | 1 | 1 | 0 | 537 → 655 | 363 → 462 |
| skipped | 7 | 1 | 1 | 1 | 537 → 673 | 363 → 462 |
| partial | 7 | 1 | 0 | 0 | 525 → 578 | 351 → 321 |
| more-pages | 7 | 1 | 0 | 0 | 525 → 578 | 351 → 321 |
| carriage-return | 7 | 1 | 1 | 0 | 537 → 655 | 363 → 462 |
| shared-log | 7 | 1 | 0 | 4 | 640 → 746 | 461 → 548 |
| denied | 7 | 1 | 0 | 0 | 554 → 578 | 297 → 321 |
| unavailable | 7 | 1 | 0 | 0 | 554 → 578 | 297 → 321 |
| old | 18 | 0 | 0 | 0 | 492 → 492 | 223 → 223 |
| green | 6 | 0 | 0 | 0 | 449 → 449 | 135 → 135 |
| no-log | 6 | 0 | 0 | 0 | 457 → 457 | 222 → 222 |

## Reading a discussion after a push

These totals cover 15 discussions. The complete read includes the extra command when necessary.

| Format | Scope | CLI calls | Service requests | Bytes |
| --- | --- | ---: | ---: | ---: |
| text | wait only | 15 → 15 | 90 → 90 | 10012 → 10643 |
| text | complete read | 28 → 26 | 118 → 113 | 25670 → 25274 |
| json | wait only | 15 → 15 | 90 → 90 | 6641 → 6641 |
| json | complete read | 28 → 28 | 118 → 118 | 22299 → 22299 |
