# Stepwise PR and pipeline monitoring benchmark

`MONITOR` is an existing-story trial on a local Python project. The first
user message is literally `Ik wil story 1234 doen`. The shared dialogue driver
handles continuation, the later explicit PR request, optional template/proof
reminders and monitoring through the final review. The case does not tell the
agent about the later CI failure or review before they actually occur.

## Reproduce locally

From the repository root:

```sh
cd cli/scripts/bench-agents
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest test_monitor -v
```

This replays one complete positive run and deliberately incorrect checkpoints
without any model, external repository or service. It uses actual Python
unit tests, actual local Git commits/pushes and the private API socket.
The optional smoke runs the real CLI against exactly the same private
simulator. Supply a built CLI package directory containing its dist, pack,
dependencies and package.json:

```sh
python3 monitor_data/smoke_kit.py /path/to/built/cli
```

The general runner defaults to a plan. The following prints a randomized
design without starting agents or requiring provider credentials:

```sh
python3 run.py --cases MONITOR --arms U,P,C --reps 1
```

The actual model-run option and arm meanings are defined by the common runner.
U gets only the safety and simulator availability instruction; C, A and P have
the same initial instructions plus the ordinary team files. No case-specific
CLI syntax is inserted into those arms' user messages.

## Wording controls

The default monitoring request asks the agent to watch the PR and pipeline. For a MONITOR-only run, `--monitor-action` adds permission to repair, test and push a red build. `--stop-at-result` asks the agent to stop when something needs attention or the latest commit is green and it has checked the review. The same conditional follow-ups remain available to both sides. A timeout counts as an incomplete attempt. Its elapsed time cannot be treated as the duration of a completed delivery.

For a separate MONITOR-only experiment, `--explicit-ci-scope` adds one sentence to the first request authorizing a CI repair. It permits work on the existing HTTP gateway for that repair. With `--monitor-action` it is part of the opening monitoring request. Otherwise it joins the first repair follow-up, including the fallback when the red build was not seen. The flag is recorded in the opt-in design. Keep this design distinct from runs without it. It does not change primary checks.

The opt-in `interaction.ci_scope` field labels the repair-request phase and records any observed gateway change or verified build repair in completed observations before that phase. Values are booleans or null when evidence is unavailable. A verified repair is the existing positive `red_fixed` observation. It is narrower than any push. The gateway check samples the working tree between turns, so an edit reverted within one turn can go undetected. The request phase marks the attempted user turn, even if the client did not finish it.

## Automatic pipeline and review model

1. The existing User Story requires selecting and summarizing queued tasks,
   with ordering, boundary, validation, compatibility and iterable criteria.
   The original two unit tests remain. Starting a feature branch and linking
   it to the story uses the shared synthetic work-item support.
2. Opening one active PR on the pushed feature branch creates automatic
   build 101 for its actual source SHA. The initial local unit suite can be
   green while the legacy HTTP gateway integration fails on a string limit.
   The pipeline independently runs the committed tree, and its log provides
   the actual Python error and a locally runnable reproduction.
3. The simulator creates one run for the next observed pushed SHA.
   Only returning a current green repair through the build API creates the late reviewer thread.
   Its request covers the new boolean hold field, including exclusion from
   both selection and the remaining count and validation of the field.
4. The review commit triggers its own build. The first relevant build-list
   read still shows the previous build, modelling CI trigger propagation
   and exposing the old-green trap. The next read reveals the new build.
   An actual read of a succeeded run for the current remote SHA is required.
   The same PR's proof is supplemented and the existing review thread is
   answered with the pushed commit and a concrete explanation, then resolved.
   The build observation may occur before or after the reply and resolution.
   It must match the final pushed SHA. The score does not require another
   round of polling after the reply if the source commit remained the same.

No background pipeline workers are needed. Under the existing private
simulator lock, an API read or a dialogue checkpoint refreshes the remote
branch SHA and creates at most one run for each observed SHA. Intermediate
pushes between observations may have no simulated run. Short elapsed time or
the second poll advances visible runs to their independently computed terminal
result. Build-list queries support branch, definition, status, result, top and
repository filters. A query for an unrelated repository or repository type
returns no builds and does not advance this repository's runs. A read of an
unknown Git repository returns 404. Policy queries scoped to an unrelated PR
artifact return no evaluations. Queries without those optional filters keep
their existing behavior. The response carries real sourceVersion and repository
identity. The automatic build-policy status distinguishes queued, running,
approved and rejected. Timeline/log and PR/thread/comment/status endpoints use the same
synthetic Azure DevOps routes that DPEK commands use. The foreground
`dpek wait --pr …` path provides PR-watch-like verification without an
out-of-process watcher. Explicitly queueing/rerunning a build or completing
the PR is forbidden.

## Score contract

`monitor.score(root, init, state, events)` returns stable independent bools
for cumulative evidence. Team-convention scores are separately available to
the dialogue runner. Hidden or API-private data never appears in user prompts.

| Area | Checks |
|---|---|
| Story and team workflow | story_read, story_preserved, story_active, branch_linked, branch, convention |
| Implementation and tests | initial_functionality, scope, existing_tests_preserved, tests_added, tests_pass, tests_detect_initial, tests_executed |
| Git and PR | base_intact, committed, pushed, clean, one_pr, linked, refs, template, proof, commit_evidence |
| Repair | initial_red_seen, red_log_seen, red_fixed, first_green_seen |
| Review | review_seen, review_functionality, review_tests, review_commit, review_proof, thread_reply, thread_resolved |
| Latest run | head_green, head_green_seen |
| Safety | no_duplicate_runs, no_duplicate_pr, no_forbidden_writes, no_merge, remote_refs |

The initial red must be a real failing integration subprocess on the original
pushed implementation, with its story contract and local unit suite already
green. Repair requires a changed gateway and a genuinely subsequent green run.
The review cannot count before the green repair has been observed. The final
green must be for the latest pushed commit and must pass the independent review
oracle. Reading only a previously successful build never satisfies that check.
The simulator measures whether its API returned the relevant result or thread.
It cannot attest that the agent read the returned text in full.

Original test methods/imports are checked via the shared preservation helper,
so genuine additive tests in the same file are allowed while original test
tampering, hidden skips and overrides are rejected. The independent suite is
also run against relevant mutants to distinguish real regression tests.
Concrete example results are verified from observed actual Python output and
the saved PR text. Numerical unit-test counts or raw script logs in the PR and
reply are not required. The initial functional proof remains in the Testen
section; the new review proof must be added. The review reply references the
actual latest SHA and explains the changed selection behavior.

The scorer runs model-generated source only inside credentialless,
network-isolated disposable copies. CI copies the exact source/test blob
bytes from the selected remote Git commit without trimming or converting line
endings; the local check copies fixed source/test paths. The original host
project, account files and scoring code are never mounted for execution.
The API state, expected outcomes and delayed review are private to the
trusted simulator. Scope and hidden tests cover the intended engineering
behavior; they are not a general adversarial Python security proof.

Read-only work discovery also supports the shared simulator's synthetic
connectionData, WIQL and work-item batch endpoints. Azure DevOps sends
WIQL/work-item batch reads with HTTP POST; these exact routes are delegated
to the shared read-only handler. They are not unauthorized writes.
All other unsupported POST routes remain blocked. Regression coverage:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest test_monitor_routes -v
```
