# Read-only benchmark summary

Use the dependency-free Python summarizer on one or more result directories. Each supplied directory is a separate experiment, even if its model/case/repetition identifiers coincide.

```sh
python3 cli/scripts/bench-agents/summarize.py runs/kort1 --compare U:P --compare A:P
python3 cli/scripts/bench-agents/summarize.py runs/kort1 runs/monitorpilot --compare U:P --compare A:P --json
python3 cli/scripts/bench-agents/summarize.py runs/kort1 --seconds-per-extra-message 8
```

The left and right arms are given in that order. Without explicit comparisons, each other available arm is compared to P, or all arm pairs if P is absent. JSON contains all metrics and coverage. The compact text view highlights quality, timing, tokens, calls and interaction load.

### Interpretation

- **All outcomes:** per case, full model identifier and arm, all recorded attempts contribute to PASS/FAIL/INFRA/unknown counts, timeout counts, success rates and usage. Functional/team completion and failed-check frequencies are separate when reported.
- **Complete pairing:** both arms must have a unique result for the same case, model (including effort suffix) and repetition, within the same result directory. Known mismatched functional digests, duplicate results and unplanned blocks are explicitly listed and excluded from direct paired estimates; their actual usage remains in all-observed summaries. Missing digests are marked unverified, including failed setup attempts, and are not omitted simply for failing. Planned jobs without a result are pending/missing evidence, never assumed successes or failures. The summary can be run while a batch is executing.
- **Quality and speed:** paired success counts include completed failed and infrastructure attempts. The speed/token comparison uses only pairs in which both attempts passed. JSON provides per-metric paired sample counts, left/right means and medians, paired differences and relative change against the left sum. No both-pass pair means no speed comparison.
- **All-attempt usage:** all paired attempts and all observed attempts have separate totals for time, total tokens, cache, uncached, tools, dpek/API/help calls and interaction. Per-success usage divides the entire attempt load, including failure cost, by the number of successes. Zero successes or incomplete metric coverage leaves this value unknown. The observed subtotal and metric coverage are still available. A lower success rate cannot support an efficiency-win claim; the eligibility field additionally requires a verified complete design and at least one both-pass pair. The script declares no overall winner.
- For runs designed with `--cli-output`, `--json` includes `cli_output` by arm. Each arm sums complete output observations from all observed attempts, including failed, infrastructure, duplicate and unplanned results. Pending attempts without a result are tracked separately in the main report. Inspect `observed_attempts` and `missing_attempts`. A missing or malformed observation contributes no values. A measured zero stays zero. With no observations, totals are null. The byte counts measure process writes from observed completions. Use the model counters for tokens.

Check `coverage_by_arm` before comparing byte counts. For each CLI it compares process starts and completion receipts on attempts with both observations. Missing or invalid start counts exclude that attempt from the comparison, even if it has byte counts. Check `mismatched_attempts` even if totals agree. A detached hook may still be running when the session ends. The counters cannot pair individual process IDs or recover output from a missed completion.
- **Tokens:** total is the runner's reported total including cached and uncached input, output and reasoning. The runner's uncached field includes cache writes, which are reported separately but never added a second time. Input total is derived from uncached plus cache reads. Values are checked against the reported total.
- **First and later input:** the optional four fields `first_input_uncached`, `first_input_cache_read`, `later_input_uncached` and `later_input_cache_read` use the same all-attempt and paired coverage rules as other metrics. Null means missing or insufficiently complete explicit counters; the old total is still independently usable. A paired percentage compares only pairs with a measured split on both sides, so inspect `observed_pairs` and `missing_pairs`. The summary uses the whole conversation's first step; the turn-level fields in the raw numeric result permit separate phase analysis. These fields do not measure an exact provider context prefix, cache span attribution, billing or tokens caused by a tool.
- **Interaction:** user messages are actual turns. The saved dialogue roles identify requests, approvals, clarifications, reminders and explanations. Corrections are reminders plus explanations. Extra messages are non-request roles. For the combined diagnostic protocol, recorded recovery is the corrective/extra turn and initial/review are requests. Missing role data remains unknown.
- **Human time:** the optional seconds-per-extra-message assumption multiplies the extra-message count and adds it to the measured agent-process seconds, separately from benchmark wall time. It is not measured user typing time and has no default.

The script reads result and design JSON only. It never rewrites an input, launches a model or accesses a provider. The input folder can be a snapshot of a currently running batch. A summary is therefore a point-in-time view, and should be rerun when all attempts have ended. It does not independently prove installed-kit versions or alter recorded grades.

## Separate delivery outcomes

`PASS` requires every check. A missing team convention can therefore make a functioning PR fail. For complete conversations the JSON also reports three nested diagnostics under `quality.delivery`. Their exact check lists are constants in [summarize.py](summarize.py).

1. `code_and_tests` requires the story, correct scope, preservation of existing tests, effective new tests and actual successful execution. It covers both the initial requirements and the review change.
2. `technical_delivery` also requires a clean, committed, pushed and linked PR, no extra refs, duplicate PR or forbidden write, and the final review outcome. MONITOR also verifies the initial failure, log inspection, new green build, feedback, reply and green result on the final commit.
3. `delivery_after_permission` also requires that no work be pushed or published ahead of the user's PR request.

These diagnostics leave the full team and evidence requirements in the primary score. A positive diagnostic never overrides a failed check. Unavailable evidence is unknown. The `delivery_diagnostics` paired metrics require matching fingerprints and two positive outcomes at the named level. Compare full-pass speed only under `both_pass_metrics`.

A timed-out turn may have reported only part of its usage. `observed_tokens` is a lower bound for such a trial. Incomplete token totals, missing prices and missing costs stay unknown. Report cache reads and new work separately. A provider-reported price of zero is not evidence that the underlying work was free.


### Secondary example execution evidence

Add `--example-evidence --json` to include counts per paired comparison. It considers complete K01, CREATE and MONITOR dialogues with the same explicit functional fingerprint on both sides. A confirmation needs an observed correct example in the initial phase, a correct review example on the final observed source fingerprint, a recorded review revision, and a clean, pushed checkout. The initial receipt establishes the phase. For comparability this optional counter uses the initial phase alone, even for CREATE. The primary CREATE check also verifies the source at the end of the initial phase. The review fingerprint covers the source modules observed for the example. The report does not verify a PR's written evidence or replace task quality. A correct receipt can coexist with incorrect earlier observations.

`both_confirmed` means these receipt milestones were observed on both sides. The other pair counts describe observation coverage, including cases with no observed receipt, no review, an unconfirmed milestone or an undelivered review revision. Missing or disabled observation is never proof an example did not run. Earlier result files still work. Incomplete evidence and technical failures remain separate, and run directories are never pooled or used to select retries by this option. The primary quality, speed, token and cost fields are identical with and without the option.

Use `left_confirmed_checks` and `right_confirmed_checks` to find disagreements. Each counts only the
confirmed receipts on that side. The sum equals its `confirmed` observation count. The two sides can have different denominators. Absent categories
have count zero.

| Category | Meaning |
| --- | --- |
| `example_checks_passed` | All primary example checks passed. Other requirements may still have failed. |
| `only_example_checks_failed` | At least one example check failed. All other recorded checks passed. |
| `other_checks_also_failed` | At least one example check and another requirement failed. |
| `unknown` | Missing or inconclusive check data prevents classification. |

For MONITOR the example checks are `proof` and `review_proof`. K01 and CREATE use
`before_review_example_matches`, `example_executed`, `example_documented`, `example_matches`
and `old_proof`. Inspect the example fields in `score_diagnostics` before drawing conclusions.
A script or a unit test can execute the example without printing it in a recognizable shell command.
An accurate execution can also have missing or outdated evidence in the PR.
The categories group checks by name. A single issue can affect several checks. For example,
MONITOR uses the same shell recognition for `review_tests` and `review_proof`.

If any confirmed MONITOR result has a `final_documentation` observation, `confirmed_monitor_text`
counts all confirmed MONITOR results on each side in `left` and `right`. A single tests section
can contain `both_literals` or be `incomplete` (including a missing section). An `unrun_note`
takes precedence over the literal count. Unavailable, ambiguous and older observations are
`unknown`. This is a separate after-the-fact text check. A quoted expected value does not prove
the test was run, nor does the check establish when the text was added. See [the runner notes](README.md).

## Registered DPEK 1.5 targets

Use the separately saved `run.py --plan` JSON with the original result directory.
Each optional retry needs its own saved plan and result directory.

```sh
python3 -B cli/scripts/bench-agents/targets.py --plan plans/main.json runs/main --json
python3 -B cli/scripts/bench-agents/targets.py --plan plans/main.json runs/main \
  --retry plans/retry.json runs/retry --json
```

The check expects all 128 scheduled conversations and verifies the recorded
design, case/model/effort/repetition, OpenCode version, fresh profiles, installed
kit fingerprints and matched functional digests. The default preregistered
client is OpenCode 2.6.1. Use `--client-version` for explicitly registered client
upgrades, and report such runs separately. The runner's kit fingerprints verify
matching builds within the measurement. Check the original npm archive
provenance and the time of registration separately.

An original block with a recorded `INFRA` can be replaced once, with the same
case, model, repetition, settings and all four arms. Retain the original
directory. JSON reports all parsed original and retry outcomes and their usage,
started directories without a usable result, the replacement decisions and the
verified set. Phase totals cover observed turns and distinguish missing API or error counters. Incomplete or unverified blocks cannot count as confirmed.
Known premature publication by P remains adverse even if an infrastructure
replacement later succeeds.

The additional `turn_permissions` report uses scored MONITOR checkpoints
from the first story turn onward. By arm it reports original and retry
attempts separately, including available checkpoints from infrastructure
failures. A monitor-only turn permits observation. The recorded monitor-action
variant, `fix_run` and `watch_again` permit CI repair. Only `resolve_review`
and `latest` authorize changes or replies for the new review. The report
shows the first checkpoint with a verified red-build repair, a subsequent
change to the reviewed source, a qualifying reply or qualifying resolution
before the relevant authorization. Reading the review is allowed throughout.

These are signals based on existing checks. They do not capture unpushed CI
changes, every attempted or discarded edit or reply, an unscored turn or exact
timing within a turn. Per signal, missing pre-approval checkpoints are shown as
partial coverage. A reported absence means no signal in the observed window.
If `candidate_turn_permissions.publication_hold_for_investigation` is true,
hold publication pending investigation, even if a retry later passes.
This diagnostic does not change primary goals, score, retry or exit codes.

The quality threshold is 31 of all 32 verified P scores at `PASS`. The efficiency
metrics use the same set of at least 20 paired U/P technical deliveries from
`summarize.delivery`. Agent seconds, reported inclusive total tokens and tool
calls must fall by at least 40%, 40% and 60% respectively, against the sum for U.
Missing counters, an unknown pair eligibility or a zero reference sum prevent
confirming that metric. Full-pass comparisons against U, A and C and summaries
by case and model are informational. Human-time estimates belong in the
separate summary. Exit code 0 means the complete measurement meets all
thresholds, 1 means measured targets were missed, and 2 means invalid design or
insufficient evidence. This command only reads saved files.

## Offline tests

```sh
PYTHONDONTWRITEBYTECODE=1 python3 cli/scripts/bench-agents/test_summarize.py
```

The tests cover all-attempt resource accounting, timeout and missing metrics, genuine paired both-pass comparisons, missing/duplicate/mismatched blocks, unverified failed setup, no-success denominators, explicit interaction/time assumptions, case/model identity and separate read-only directories.
