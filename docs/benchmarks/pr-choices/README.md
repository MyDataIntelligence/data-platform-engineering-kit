# When a pull request needs a choice

**If publishing is blocked**, decide what to do about the missing evidence before retrying. The table below explains the choices checked for [CLI 1.7.7](../../releases/1.7.7.md). [Find tests for the changed files](../pr-tests/README.md) if you want to collect the evidence first.

A team can require proof of its acceptance criteria before publication with `pullRequest.draftUntilCriteriaProven: true` in `team.yaml`. If a normal interactive run stops for missing evidence, the next step belongs to the user. Test first, choose a draft, or explicitly approve publication despite the missing evidence.

| Situation | What to do |
| --- | --- |
| The command stops with exit code 5 | Read the missing evidence. Ask once if the choice is unknown. A choice is specific to this action. |
| Some repositories already succeeded | Keep those results. In `--json` output, look for `exitCode: 5` on the affected rows. After the user's decision, continue only in those repositories. |
| A repository has a different error as well | The overall exit code is 1. Inspect the individual rows before retrying anything. |
| The user wants to disable a switch on PR creation | Omit the switch. `--anyway false`, `--draft false` and `--yes-comment false` are invalid for creation. A literal commit subject can be supplied with `--subject`. |
| The user wants to update the draft status of an existing PR | `pr update` continues to take an explicit `--draft true` or `--draft false` value. Supply the intended PR once. |

A finished or stopped run cannot lend its PR choice to the next prompt. A pending dialog can supply its choice before step one. Starting the same action again without closing a pending dialog can look identical to resuming it. A fresh explicit choice replaces the old one. Conflicting choices are rejected before the story is read or the options are saved.

The separate automatic mode for a single repository can still choose a draft when the user has enabled that mode. The multiple-repository command exposes each blocked repository separately. It never uses a retry of the entire group to apply a draft choice.

The CLI checks how instructions are expressed. It cannot infer whether a model that supplies a valid override received permission in the conversation. The [agent permission tests](../agent-followup/README.md) check that part separately.

## What changed in the comparison?

We ran the same 30 local scenarios against npm 1.7.6 and a CLI build with the proposed changes. Each scenario used an isolated project, real Git commands and simulated service responses. No model or live tenant was involved. These checks deliberately concentrate on decisions about publishing. They cannot estimate how frequently the problems occur in everyday use.

| Situation | 1.7.6 passed | Proposed CLI passed | What we checked |
| --- | ---: | ---: | --- |
| Single repository controls | 10/10 | 10/10 | A valid choice, a conflict, missing evidence and automatic mode |
| Explicit choice in three repositories | 4/4 | 4/4 | Each repository got the chosen kind of PR on the right branch with its own evidence |
| Ambiguous input | 0/10 | 10/10 | Reject before the first service request |
| Waiting for the user in a group | 0/6 | 6/6 | Return code 5 and name the repositories that need a choice |
| **Total** | **14/30** | **30/30** | |

In seven of the ten ambiguous cases, 1.7.6 wrote to the simulated service. Three others stopped only after reading from it. Across all ten cases, requests fell from 103 to zero and recorded writes fell from 25 to zero. A write is one recorded operation and a single PR can take several.

In the six waiting cases, the first command made the same number of requests and writes in both builds. The improvement is that the caller can now tell a missing decision from a failed command. In two cases one PR was already created. After two explicit draft choices the first PR was preserved and exactly three PRs existed.

[See all 30 pairs](decisions.csv). Each row describes the first command. Where applicable, `retryExit`, `final` and `extraRequests` describe the two explicit follow-ups. A blank is an unrecorded or inapplicable field. `ok` means every check for the scenario passed, including expected refusals. The single-repository control covers enabled and disabled automatic behavior separately.

## Check the behavior locally

From `cli/` with the repository dependencies installed, run the focused Vitest suites. The fixtures use temporary Git repositories and simulated services.

```sh
npx --no-install vitest run test/pr-create-choice.test.ts test/commit-set-bodies.test.ts test/e2e.test.ts test/goal.test.ts test/pr-admin-target.test.ts
```

The tests cover ambiguous targets, negative flag values, explicit choices, earlier run state and partially completed repository sets. Check both the exit code and the write history. An error reported after a write is different from stopping before that write.

[Check the behavior locally](#check-the-behavior-locally) · [Benchmark guide](../../benchmarks.md) · [DPEK overview](../../../README.md)
