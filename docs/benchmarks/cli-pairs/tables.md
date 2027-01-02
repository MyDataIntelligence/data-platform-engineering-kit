# Paired CLI measurements

All values come from the [scenario records](observations). See [how to run these checks](README.md).

## Time and service requests

Each row covers six pairs, three with each execution order. Time is the mean in milliseconds. Requests and writes are per attempt. A negative percentage means less time.

### Linked pull requests in a story

| Case | Delay | Before | After | Change | First order | Reverse | Requests | Writes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| none | 0 ms | 128.1 | 118.4 | -7.6% | -25.3% | +8.6% | 7 → 7 | 3 |
| none | 25 ms | 314.2 | 257.6 | -18.0% | -32.7% | -3.2% | 7 → 7 | 3 |
| none | 100 ms | 689.0 | 629.7 | -8.6% | -14.2% | -3.1% | 7 → 7 | 3 |
| two | 0 ms | 168.0 | 114.9 | -31.6% | -51.3% | -10.3% | 15 → 13 | 3 |
| two | 25 ms | 477.3 | 332.1 | -30.4% | -41.0% | -19.9% | 15 → 13 | 3 |
| two | 100 ms | 1291.9 | 982.4 | -24.0% | -24.0% | -23.9% | 15 → 13 | 3 |
| three | 0 ms | 235.4 | 213.3 | -9.4% | -1.9% | -16.7% | 24 → 18 | 4 |
| three | 25 ms | 647.1 | 491.2 | -24.1% | -27.0% | -21.1% | 24 → 18 | 4 |
| three | 100 ms | 1807.5 | 1178.7 | -34.8% | -34.8% | -34.8% | 24 → 18 | 4 |
| duplicate | 0 ms | 146.9 | 155.9 | +6.1% | -10.2% | +29.1% | 11 → 11 | 3 |
| duplicate | 25 ms | 383.6 | 403.3 | +5.1% | +1.1% | +9.9% | 11 → 11 | 3 |
| duplicate | 100 ms | 1071.6 | 1097.6 | +2.4% | +0.4% | +4.6% | 11 → 11 | 3 |
| unknown | 0 ms | 144.7 | 158.7 | +9.7% | +16.9% | +2.8% | 11 → 11 | 3 |
| unknown | 25 ms | 407.7 | 412.3 | +1.1% | +1.0% | +1.2% | 11 → 11 | 3 |
| unknown | 100 ms | 1104.9 | 1096.0 | -0.8% | -1.1% | -0.5% | 11 → 11 | 3 |
| denied | 0 ms | 162.4 | 148.8 | -8.4% | -15.2% | -1.3% | 9 → 9 | 3 |
| denied | 25 ms | 340.3 | 367.7 | +8.1% | +14.3% | +2.5% | 9 → 9 | 3 |
| denied | 100 ms | 889.8 | 898.8 | +1.0% | +1.9% | +0.1% | 9 → 9 | 3 |

### PR evidence and a review reply

| Case | Delay | Before | After | Change | First order | Reverse | Requests | Writes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| normal first | 0 ms | 252.5 | 133.4 | -47.2% | -48.7% | -45.5% | 9 → 9 | 3 |
| normal first | 25 ms | 588.9 | 380.3 | -35.4% | -41.1% | -28.7% | 9 → 9 | 3 |
| normal first | 100 ms | 1235.2 | 996.2 | -19.4% | -19.5% | -19.2% | 9 → 9 | 3 |
| normal retry | 0 ms | 247.7 | 126.1 | -49.1% | -50.4% | -47.7% | 6 → 7 | 0 |
| normal retry | 25 ms | 485.2 | 308.4 | -36.4% | -42.0% | -29.7% | 6 → 7 | 0 |
| normal retry | 100 ms | 895.1 | 772.0 | -13.7% | -13.0% | -14.5% | 6 → 7 | 0 |
| short first | 0 ms | 329.7 | 137.7 | -58.2% | -65.5% | -46.4% | 9 → 10 | 3 |
| short first | 25 ms | 564.4 | 431.7 | -23.5% | -22.7% | -24.4% | 9 → 10 | 3 |
| short first | 100 ms | 1252.1 | 1096.4 | -12.4% | -11.7% | -13.2% | 9 → 10 | 3 |
| short retry | 0 ms | 321.4 | 129.8 | -59.6% | -66.5% | -48.1% | 6 → 7 | 0 |
| short retry | 25 ms | 462.8 | 326.4 | -29.5% | -30.0% | -28.8% | 6 → 7 | 0 |
| short retry | 100 ms | 929.2 | 770.2 | -17.1% | -14.1% | -19.9% | 6 → 7 | 0 |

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
