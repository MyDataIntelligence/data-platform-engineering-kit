# CLI performance and recovery on the 1.8.0 candidate

The compiled CLI files match the 1.7.5 release. The agent instructions differ. These are local tests of candidate `a156aaa` on the 1.7.4 base. The tests use temporary repositories and a simulated service. No operator, language model, remote pipeline or live Fabric tenant is timed here.

## What changes during everyday work

In [12 targeted tasks](../1.7.5/README.md), service requests fell from 129 to 115. The difference was 14 reads. Three other tests checked that the CLI stopped before publishing a branch with only local changes. These are selected examples. The matrices below include slower workflows too.

The Git index stayed unchanged in 4/10 cases on 1.7.4 and 10/10 on the candidate. A missing index must stay absent. The candidate must explicitly reject a damaged index.

For a PR description, **coordinate with other editors before saving**. Another user can still change it between DPEK's last read and its write. See [conflicting edits, missing links and recovery](pull-requests.md).

## Compared with 1.7.4

Each matrix uses 14 workflows, three delays per service request (0, 25 and 75 ms) and three repetitions at each delay. Each pair must agree on the functional result. Times per row are means per workflow, including simulated network delays. API and Git columns show total calls across that row, older version first. Negative CSV deltas mean the candidate used less.

In 126 pairs, the CLI took 138.474 seconds with 1.7.4 and 138.391 with 1.8.0 in total. The candidate was 0.1% faster. It finished sooner in 69 pairs.

| Scenario | Pairs | 1.7.4 (s) | 1.8.0 (s) | Time change | API calls | Git calls |
|---|---:|---:|---:|---:|---:|---:|
| combined | 9 | 0.552 | 0.556 | 0.7% slower | 27 → 27 | 243 → 243 |
| split | 9 | 0.780 | 0.792 | 1.6% slower | 27 → 27 | 198 → 198 |
| late-proof | 9 | 1.139 | 1.141 | 0.1% slower | 90 → 90 | 261 → 261 |
| scoped | 9 | 0.426 | 0.424 | 0.4% faster | 45 → 45 | 36 → 36 |
| properties | 9 | 0.765 | 0.767 | 0.2% slower | 126 → 126 | 72 → 72 |
| property-repair | 9 | 0.773 | 0.764 | 1.1% faster | 135 → 135 | 72 → 72 |
| test-stop | 9 | 0.347 | 0.351 | 1.0% slower | 0 → 0 | 90 → 90 |
| explain | 9 | 0.324 | 0.328 | 1.2% slower | 54 → 54 | 18 → 18 |
| lost-pr | 9 | 0.641 | 0.636 | 0.8% faster | 54 → 54 | 207 → 207 |
| lost-pr-wrong-head | 9 | 0.595 | 0.592 | 0.5% faster | 45 → 45 | 189 → 189 |
| wait-review | 9 | 4.300 | 4.296 | 0.1% faster | 144 → 144 | 0 → 0 |
| pr-set | 9 | 1.085 | 1.081 | 0.3% faster | 261 → 261 | 675 → 675 |
| hook-watch | 9 | 0.780 | 0.771 | 1.1% faster | 63 → 63 | 0 → 0 |
| pipeline-diagnosis | 9 | 2.878 | 2.877 | 0.0% faster | 1116 → 1116 | 0 → 0 |
| **All scenarios** | 126 | 1.099 | 1.098 | 0.1% faster | 2187 → 2187 | 2061 → 2061 |

[All pairs](matrix-1.7.4.csv) · [Individual steps](matrix-1.7.4-steps.csv)

## Compared with 1.4.0

In 126 pairs, the CLI took 134.573 seconds with 1.4.0 and 138.365 with 1.8.0 in total. The candidate was 2.8% slower. It finished sooner in 10 pairs.

| Scenario | Pairs | 1.4.0 (s) | 1.8.0 (s) | Time change | API calls | Git calls |
|---|---:|---:|---:|---:|---:|---:|
| combined | 9 | 0.531 | 0.556 | 4.7% slower | 27 → 27 | 207 → 243 |
| split | 9 | 0.775 | 0.783 | 1.1% slower | 27 → 27 | 198 → 198 |
| late-proof | 9 | 1.084 | 1.144 | 5.5% slower | 81 → 90 | 261 → 261 |
| scoped | 9 | 0.386 | 0.417 | 7.9% slower | 36 → 45 | 36 → 36 |
| properties | 9 | 0.685 | 0.762 | 11.2% slower | 108 → 126 | 72 → 72 |
| property-repair | 9 | 0.690 | 0.761 | 10.3% slower | 117 → 135 | 72 → 72 |
| test-stop | 9 | 0.333 | 0.348 | 4.7% slower | 0 → 0 | 72 → 90 |
| explain | 9 | 0.317 | 0.327 | 3.2% slower | 54 → 54 | 18 → 18 |
| lost-pr | 9 | 0.621 | 0.635 | 2.2% slower | 54 → 54 | 171 → 207 |
| lost-pr-wrong-head | 9 | 0.576 | 0.596 | 3.6% slower | 45 → 45 | 153 → 189 |
| wait-review | 9 | 4.287 | 4.299 | 0.3% slower | 144 → 144 | 0 → 0 |
| pr-set | 9 | 1.042 | 1.084 | 4.1% slower | 261 → 261 | 567 → 675 |
| hook-watch | 9 | 0.764 | 0.784 | 2.5% slower | 63 → 63 | 0 → 0 |
| pipeline-diagnosis | 9 | 2.862 | 2.877 | 0.5% slower | 1116 → 1116 | 0 → 0 |
| **All scenarios** | 126 | 1.068 | 1.098 | 2.8% slower | 2133 → 2187 | 1827 → 2061 |

[All pairs](matrix-1.4.0.csv) · [Individual steps](matrix-1.4.0-steps.csv)

The two comparisons have different baselines and ran separately. Small differences can reflect machine load, caches and scheduling. The runner rotates scenario order across repetitions and alternates the first build across delay settings. With three settings, the order cannot be perfectly balanced. All slower cases are included.

## What happens if a step fails

The shared PR cases involve regular edits. The four additional proof cases use an option introduced after 1.4.0. They only ran on the candidate. A safe refusal can be the correct outcome. The two template checks answer different questions about the same set of scenarios, so adding them would double count that set.

| Expected outcome | 1.4.0 | 1.8.0 |
| --- | ---: | ---: |
| Edit a story | 15/30 | 30/30 |
| Edit a PR | 20/25 | 25/25 |
| Update PR evidence | Unavailable | 15/20 |
| Original template criteria | 20/50 | 30/50 |
| Structured template criteria | 20/50 | 50/50 |
| Work locally | 45/45 | 45/45 |

The original template tests expect specific diagnostic text and a particular cache sequence after a temporary failure. The structured tests also recognize JSON warnings and the template source, and require a recovered remote template on the next request. The 30/50 and 50/50 scores refer to the same situations.

[All scenario counts, including failed cases](recovery.csv)

## Fabric in the simulator

The CLI ran the same 11 scenarios seven times at each request delay. The two comparison runs use different reference versions. They are reported separately. An expected refusal, such as a blocked operation on a protected environment, counts as correct.

| Reference | Delay (ms) | Reference passed | 1.8.0 passed |
| --- | ---: | ---: | ---: |
| 1.7.4 | 0 | 77/77 | 77/77 |
| 1.7.4 | 25 | 77/77 | 77/77 |
| 1.4.0 | 0 | 70/77 | 77/77 |
| 1.4.0 | 25 | 70/77 | 77/77 |

These cases include workspace inventory, notebooks, pipelines, failures, lost responses and Git status. They cannot establish actual tenant access or a production service response time.

## Command coverage and help

The candidate test suite recorded a normal return for 83/83 commands and 565/565 subcommands. These counters include test doubles. A return does not prove that a command completed a real business task.

Each version received five help requests per top-level command and one per subcommand. On both versions, `hook stop` and `hooks install` showed the same help as their parent commands. The labels describe the output format. A general page can be valid. A matching name alone cannot establish that the advice is correct. [Individual classifications](help.csv)

| Help classification | 1.4.0 | 1.8.0 |
| --- | ---: | ---: |
| fabric overview | 5 | 5 |
| fabric specific | 39 | 39 |
| generic help | 2 | 2 |
| missing help | 10 | 0 |
| specific help | 514 | 524 |
| top help | 410 | 410 |

## How to repeat the checks

Use a clean CLI build, two installed reference packages and empty result directories. The [offline guide](../../../cli/scripts/bench-offline/README.md) describes the matrix, the installation and the test harness. The [recovery guide](../../../cli/scripts/bench-offline/recovery/README.md) describes the Linux isolation and output formats. From `cli`, use each installed reference in turn as `BASE` and the installed candidate package as `KIT`. For the recovery checks set `OLD` to the local path of the original 1.4.0 npm tarball.

```sh
npm run --silent bench -- --matrix --baseline "$BASE" --repeat 3 --json
for delay in 0 25
do
  node scripts/bench-offline/fabric-run.mjs --kit "$KIT" --baseline "$BASE" --repeat 7 --delay "$delay"
done
```

Run the following checks once per candidate. Inspect each JSON result, including a nonzero exit when a candidate fails an injected fault.

```sh
for group in story pr templates-original templates local
do
  count=5
  if test "$group" = local
  then count=9
  fi
  npm run --silent bench -- --recovery --group "$group" --kit "$KIT" --tarball "$OLD" --repeat "$count" --json > "$group.json"
done
npm run --silent bench -- --routes --json > routes.json
npm run --silent bench -- --recovery --group help --kit "$KIT" --baseline "$LEGACY_KIT" --repeat 5 --routes routes.json --json
```

For the help check, `LEGACY_KIT` is the installed 1.4.0 package. Check [targeted request counts](../1.7.5/README.md) separately with the 1.7.4 source tree. No scenario in this appendix contributes to the model benchmark score.
