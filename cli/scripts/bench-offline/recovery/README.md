# Does the CLI recover from a failed request?

Use this comparison to check what the CLI saved, preserved, or refused. It uses two local packages and disposable fixtures. The scenarios run the built CLI, real Git commands and local tests. A simulator provides the service responses. No OpenCode account, model request, Azure account or live tenant is involved.

**Start with a lost response.** A timeout can mean the service saved the change but the answer never reached the CLI. Check the final text and history before deciding whether a retry is safe.

- To see the outcomes for shipped packages, open the [CLI 1.8.2 recovery results](../../../../docs/benchmarks/1.8.2/README.md#how-to-read-the-results). The comparison below uses **1.4.0** as its pinned baseline and your local build as the candidate.
- To try the failure yourself, [run one case](#run-one-case). To cover concurrent edits and template errors, [repeat the groups](#repeat-the-groups).
- For ordinary workflow timings, use the [offline CLI benchmark](../README.md). For short commands, [compare startup and help](#measure-startup-and-help).

## Prepare the baseline

Use Linux with Node.js 22+, Python 3.10+, Git, GNU tar, sha256sum and Bubblewrap with user namespaces. From `cli/`, install and build the candidate. Package preparation can contact npm.

```sh
npm ci --ignore-scripts
npm run build
```

### Unpack CLI 1.4.0

Stay in `cli/` for the rest of the examples. Use a fresh directory, check the exact public package before extracting it and share the candidate's installed dependencies. Keep this shell open so `$baseline` still points to the verified package. Stop if the checksum fails.

```sh
set -eu
baseline=$(mktemp -d)
npm pack --ignore-scripts --pack-destination "$baseline" data-platform-engineering-kit@1.4.0
archive="$baseline/data-platform-engineering-kit-1.4.0.tgz"
printf '%s  %s\n' e2e971a9375ec5658cf1b3c14cbd309b51ce425eb3d0bd7fc9f570255e14bc96 "$archive" | sha256sum -c -
tar -xzf "$archive" --strip-components=1 -C "$baseline"
ln -s "$PWD/node_modules" "$baseline/node_modules"
```

The runner verifies the CLI and agent pack again. A bare `--tarball` requires a dependency graph matching the 1.4.0 lockfile. CLI 1.8.2 has a different graph. Use `--baseline "$baseline"` here and in the [agent comparison](../../bench-agents/README.md#repeat-the-registered-main-comparison).

## Run one case

After [preparing the baseline](#prepare-the-baseline), run the case offline. To select a different local candidate, add `--kit <directory>`.

```sh
npm run --silent bench -- --recovery --group story --case lost_after --baseline "$baseline"
```

The simulator saves a story update, then returns a timeout. We check the resulting description, untouched fields and history. Running the failed request again without checking the story can duplicate its history. With the verified 1.4.0 baseline and the 1.8.2 build, expect `lost_after` to show `0/1` for A and `1/1` for P. The result on A is a recorded failure of the older CLI. A setup error instead exits with code 2 before this row appears.

## Repeat the groups

Each row keeps the package identity in its parent report. A is the verified 1.4.0 CLI and P is the candidate. The first side alternates between cases and repetitions. Each recovery attempt has its own temporary directory. Repeated commands inside an attempt share its state. Keep the output files together and keep failed cases in the results.

```sh
for group in story pr templates-original templates local
do
  repeats=5
  if [ "$group" = local ]; then repeats=9; fi
  code=0
  npm run --silent bench -- --recovery --baseline "$baseline" --group "$group" --repeat "$repeats" --json > "$group.json" || code=$?
  printf '%s exit %s\n' "$group" "$code"
  if [ "$code" -gt 1 ]; then break; fi
done
```

A completed comparison exits with 0 when all candidate checks pass and 1 when a candidate check fails. The JSON includes failed checks and failures on the earlier release. A setup or usage error exits with 2. Inspect failures before comparing times. Linux CI runs unit tests for the diagnostics. Running these full local comparisons is optional and separate from the release thresholds.

| Group | What to check | Runs at the settings above |
| --- | --- | ---: |
| `story` | Normal edit, simultaneous edit, timeout before or after a write, denied access and an empty success reply | 30 per side |
| `pr` | Edit one section, preserve other sections, handle a lost reply and verify evidence against the current commit | 25 per side plus 20 candidate-only |
| `templates-original` | Original rules for missing, unreadable, stale and restored story or PR templates | 50 per side |
| `templates` | Same situations with structured warnings, local origin and immediate recovery on the next request | 50 per side |
| `local` | Worktree protection, preference scope, branch notes, a team preview and reuse of a green test after a failure | 45 per side |

The four PR cases starting with `E_` use the newer evidence option. They only run on P. `E_LAST` inserts a concurrent edit after the last read and just before saving the proposed text. A CLI can exit successfully and still fail this check. For a shared PR, coordinate edits to the description. The [PR update API](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/update?view=azure-devops-rest-7.1) documents no version condition for that text. A final read reduces the time available for a collision.

The two template comparisons have different acceptance rules. The original checks look at diagnostic text and expect a particular cache sequence after a temporary access failure. The later checks recognize `warning` and `templateOrigin` in JSON and expect the next request to see a recovered remote template. Keep both scores separate. A missing required template may correctly stop the operation.

For each topic compare the same case and repetition on A and P. Count requests and write attempts even on failure. A write attempt can fail before the server changes anything. The duration is the sum of CLI calls in that attempt, excluding fixture setup. Compare time on pairs where both passed. The local group has no service counters.

## Measure startup and help

### First and repeated starts

Use the unpacked baseline from the setup above, a quiet Linux machine and a Node build with `module.enableCompileCache()`.

```sh
npm run --silent bench -- --recovery --group startup --baseline "$baseline" --repeat 8
```

Add `--case version` for a quick check. Other choices are `pr-help`, `test-help`, `team`, `guidelines` and `test`. With no selection, eight repetitions measure 288 processes across six tasks, two packages and three settings. Each uses a fresh Git fixture, home and process. Both packages run first equally often.

| Setting | What the check observes |
| --- | --- |
| `disabled` | The compile cache is off and the directory stays empty. |
| `fresh` | The CLI starts with an empty directory and Node writes cache files. |
| `warm` | A new process sees those same files. Their timestamps and contents stay unchanged. |

Elapsed time includes starting Bubblewrap, Node and the command. Startup time is the CLI's own measurement before the command runs. The check also verifies the output, Git state, exit status, performance records and, for `test`, a receipt from the test itself. It exits with 1 and omits the affected timing averages if either package fails a check. An interrupted comparison exits with 2. CI checks the scoring logic. Run timing comparisons separately.

A failed first start invalidates its repeated start even if Node wrote cache files. CLI timeouts remain in the report with exit code 124.

Use `--json` to see package identities, Node version, individual rows and output hashes. The `shared_modules` flag indicates whether both packages use the same dependency directory. The output comparison ignores only timestamps and duration fields in test results. A different version string or help message can be correct. Inspect unexpected differences before interpreting a speedup. Unchanged cache files do not establish how much work Node reused. The OS file cache, CPU and background work can all affect timing. This measures CLI processes only. It tells you nothing about a model's token cache.

### Help for every registered command

Build the inventory from the [route counters](../README.md#which-cli-paths-do-the-tests-exercise). The help comparison reads only the command names from that report and launches a fresh process for each invocation with the Node compile cache disabled. It runs root help once per side, repeats each top-level command, and checks each registered first subcommand once. It uses a separate temporary home and work directory for each package.

```sh
npm run --silent bench -- --routes --json > routes.json
npm run --silent bench -- --recovery --group help --routes routes.json --repeat 5 --baseline "$baseline" --json > help.json
```

Compare like-for-like output classes. A general help page can be valid even when it offers less detail than a targeted response. Review unknown names, empty output, timeouts and errors separately. A completed help inventory exits with 0. Its classifications and timings are diagnostic and do not establish that the underlying actions work.
