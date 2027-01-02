# How long does it take to open review comments?

The 1.7.6 CLI can read two files together. Six different files with one repeated comment took eight GET requests for `comments get` and ten for `review show --no-diff` on both versions. All 48 pairs returned identical JSON, including the order of discussion threads. We also compared the method and URL of every request. Setting `DPEK_PARALLEL=1` keeps the reads sequential.

**When this helps.** With 25 ms of simulated delay, loading comments across six files took 37% less time. On one file it took 0.6% more. The [next review comparison](../pr-reads/README.md) tests a separate optimization for PRs identified by number or URL.

## Average milliseconds per command

Each cell averages six runs. We used the same synthetic repository and a simulated service. The delay applies to every service response. These times cover the command inside the CLI, excluding Node startup and any agent conversation.

| Command | Files | Delay | 1.7.5 | Updated CLI | Change in mean time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Comments | 6 | 25 ms | 206.70 | 130.21 | 37.0% faster |
| Review without diff | 6 | 25 ms | 258.12 | 181.16 | 29.8% faster |
| Comments | 1 | 25 ms | 77.81 | 78.27 | 0.6% slower |
| Review without diff | 1 | 25 ms | 129.94 | 130.25 | 0.2% slower |
| Comments | 6 | 0 ms | 1.59 | 1.50 | 5.9% faster |
| Review without diff | 6 | 0 ms | 2.11 | 1.74 | 17.5% faster |
| Comments | 1 | 0 ms | 2.39 | 2.65 | 10.8% slower |
| Review without diff | 1 | 0 ms | 1.88 | 1.73 | 8.1% faster |

Differences of fractions of a millisecond can come from ordinary measurement noise. The improvement on multiple files comes from overlapping independent reads. The maximum number of simultaneous file requests went from one to two. Filtering, replies and changes to thread status are outside this timing comparison.

[Individual measurements](review.csv) contain two batches, each with three measured repetitions per case following one warm-up. Batch 1 ran the baseline first. Batch 2 ran the updated code first. The review change was measured in isolation before integrating the help change. The fixture checks the returned code and the number and type of requests. Each hash covers both the raw JSON and the sorted URLs.

## Hook help

| Help page | 1.7.5 bytes | Updated bytes |
| --- | ---: | ---: |
| hook stop | 450 | 145 |
| hook start | 410 | 83 |
| hook prompt | 410 | 84 |
| hook watch | 410 | 130 |
| hooks install | 295 | 139 |
| hooks remove | 267 | 88 |
| hooks status | 267 | 62 |
| **Seven actions** | **2,509** | **731** |
| hook overview | 450 | 442 |
| hooks overview | 295 | 289 |

We counted standard output including the final newline. The earlier pages for `hook stop` and `hooks install` were identical to the overviews. All seven now name just the requested action. Output size alone cannot tell us how much a model will charge.

## Repeat the comparison

Use a clean checkout containing this guide and both release tags with Node 22, npm, Git and Bash. The two temporary worktrees contain the fixtures. Use a fresh directory for each experiment. No external service or model is required after installing dependencies.

```sh
set -eu
tmp=$(mktemp -d)
fixture=$PWD/docs/benchmarks/1.7.6/review.fixture.ts
git worktree add --detach "$tmp/old" v1.7.5
git worktree add --detach "$tmp/new" v1.7.6
for arm in old new; do
  cp "$fixture" "$tmp/$arm/cli/test/review-measurement.test.ts"
  (cd "$tmp/$arm/cli"
   npm ci --ignore-scripts
   npm run build
   for action in 'hook stop' 'hook start' 'hook prompt' 'hook watch' 'hooks install' 'hooks remove' 'hooks status' hook hooks; do
     printf '%s %s ' "$arm" "$action"
     node dist/cli.js $action --help | wc -c
   done)
done
for batch in 1:old 1:new 2:new 2:old; do
  arm=${batch#*:}
  (cd "$tmp/$arm/cli"
   RECORD="$tmp/${batch%:*}-$arm.jsonl" node node_modules/vitest/vitest.mjs run test/review-measurement.test.ts --minWorkers=1 --maxWorkers=1)
done
printf 'Results in %s\n' "$tmp"
```

Pair each batch's records by command, number of files, delay and repetition. Compare `hash`, `calls` and `bytes` first. Then average the `ms` values by command, file count and delay. The [wider CLI test](../1.8.0/cli.md) and [agent comparison](../1.8.0/README.md) refer to an earlier study.

[Repeat the comparison](#repeat-the-comparison) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
