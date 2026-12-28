# Does the CLI recover from a failed request?

Use this comparison to check what the CLI saved, preserved, or refused. It uses two local packages and disposable fixtures. The scenarios run the built CLI, real Git commands and local tests. A simulator provides the service responses. No OpenCode account, model request, Azure account or live tenant is involved.

## Run one case

Use Linux with Node 22+, Python 3.10+, Git and Bubblewrap with user namespaces. Use trusted builds. From `cli/`, prepare the dependencies, candidate and a local copy of the public baseline. The first and third commands can contact npm.

```sh
npm ci --ignore-scripts
npm run build
npm pack --ignore-scripts data-platform-engineering-kit@1.4.0
```

Run the following offline. The baseline uses the same pinned archive and package checks as the [agent comparison](../../bench-agents/README.md#repeat-the-registered-main-comparison). With an unpacked 1.4.0 installation use `--baseline <directory>` in place of `--tarball`. To select a different local candidate, add `--kit <directory>`.

```sh
archive=data-platform-engineering-kit-1.4.0.tgz
npm run --silent bench -- --recovery --group story --case lost_after --tarball "$archive"
```

The simulator saves a story update, then returns a timeout. We check the resulting description, untouched fields and history. Running the failed request again without checking the story can duplicate its history.

## Repeat the groups

Each row keeps the package identity in its parent report. A is the verified 1.4.0 CLI and P is the candidate. The first side alternates between cases and repetitions. Each recovery attempt has its own temporary directory. Repeated commands inside an attempt share its state. Keep the output files together and keep failed cases in the results.

```sh
for group in story pr templates-original templates local
do
  repeats=5
  if [ "$group" = local ]; then repeats=9; fi
  code=0
  npm run --silent bench -- --recovery --tarball "$archive" --group "$group" --repeat "$repeats" --json > "$group.json" || code=$?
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

Build the inventory from the [route counters](../README.md#which-cli-paths-do-the-tests-exercise). The help comparison reads only the command names from that report and launches a fresh process for each invocation with the Node compile cache disabled. It runs root help once per side, repeats each top-level command, and checks each registered first subcommand once. It uses a separate temporary home and work directory for each package.

```sh
npm run --silent bench -- --routes --json > routes.json
npm run --silent bench -- --recovery --group help --routes routes.json --repeat 5 --tarball "$archive" --json > help.json
```

Compare like-for-like output classes. A general help page can be valid even when it offers less detail than a targeted response. Review unknown names, empty output, timeouts and errors separately. A completed help inventory exits with 0. Its classifications and timings are diagnostic and do not establish that the underlying actions work.
