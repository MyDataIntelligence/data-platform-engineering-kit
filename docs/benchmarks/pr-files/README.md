# How quickly can I find the files to test on a PR?

Use `dpek pr changes --pr 42 --files-only` to see which files changed and which commit you have locally. In a two-file example, the file list used **298 bytes** compared with **1,714 bytes** for the full JSON patch, 83% less output. Both took one CLI call. For a code review you still need to read the changes.

**Choose your output.** Starting with [CLI 1.7.7](../../releases/1.7.7.md), choose `--files-only` for a list of paths, [`--tests` for suggested checks](../pr-tests/README.md) or the default patch to inspect what changed. A smaller response can still require an extra request.

The file list took **239 ms** on average at 25 ms per simulated API response. The full patch took **279 ms**. The short route makes **one more API request**. When the PR number is explicit it can read PR details and the list of iterations together. If the PR is unavailable, the iteration request may already have started. File contents are never fetched in this mode.

## Time per invocation

Each row covers 12 independent pairs. Times include process startup. A lower time is better. The two middle columns show means in milliseconds.

| Delay per API response | Mode | Full patch | File list | Change in mean time | Pairs faster with list |
| ---: | --- | ---: | ---: | ---: | ---: |
| 0 ms | Default | 228.58 | 191.19 | 16.4% less | 12/12 |
| 25 ms | Default | 279.21 | 239.01 | 14.4% less | 12/12 |
| 100 ms | Default | 433.98 | 393.07 | 9.4% less | 12/12 |
| 0 ms | Sequential | 229.07 | 192.64 | 15.9% less | 12/12 |
| 25 ms | Sequential | 278.54 | 265.38 | 4.7% less | 12/12 |
| 100 ms | Sequential | 428.28 | 491.69 | 14.8% more | 0/12 |

The default list at 100 ms saved about 99 ms compared with the sequential list. Sequential mode sets `DPEK_PARALLEL=1`. In both modes the list made three API reads and the full patch made two. The patch also started nine Git processes and refreshed private Git refs. The list started no Git processes on this checkout. Other checkout layouts may need a local Git read. Neither route changed a branch, the working tree or the simulated service.

## How to repeat it

[Run the local comparison](../../../cli/scripts/bench-offline/README.md#which-files-changed-on-this-pr) for each delay, with and without `--serial`. Each command runs against its own copy of an equivalent Git repository. The test alternates which route runs first, reads the built CLI's JSON and independently checks the changed paths and revision metadata. It fails if the list changes a Git ref or reports a previous merge source as a known iteration head. The [72 pairs](pairs.csv) include both times, execution order and peak concurrent reads. For each row, divide the sum of list times by the sum of patch times and subtract one to get the relative change.

These measurements used Linux, a local Git server and a simulated API. Added delay applies only to the API. Real repository sizes, network costs, credentials and caches vary. Bytes measure output size. The test makes no model calls and estimates no token prices or time spent by a user.

[How to repeat it](#how-to-repeat-it) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
