# How DPEK handles conflicting PR edits and missing story links

This study compares 1.7.1 with the 1.8.0 candidate at a156aaa. It includes the PR test table introduced in 1.7.4.

**Use one editor at a time for a PR description.** DPEK can coordinate two commands sharing its local configuration. Someone in a browser or on a second computer can still change the same description after DPEK reads it. If a save times out, check the current description and links before trying again.

## What we tested

These are local fault simulations using the installed CLI, temporary Git repositories and a simulated service. Each version ran the same scenarios. Each row has its own success condition. The cases deliberately force failures and do not estimate how often users encounter them.

| Required outcome | 1.7.1 | 1.8.0 |
| --- | ---: | ---: |
| Keep both local PR edits, nine pairs in sequence and nine at the same time | 18/18 | 18/18 |
| Handle an external edit or a missing response correctly | 40/45 | 40/45 |
| Change only the requested PR fields or correctly stop | 19/19 | 19/19 |
| Remove only the intended branch link, or leave it alone when unsafe | 15/15 | 15/15 |
| Handle a PR-to-story link correctly, including an explicit warning when needed | 28/28 | 28/28 |

**What failed.** Each version handled eight external-edit and response-loss cases in all five repetitions. In the ninth, the service received another editor’s change just after the final check and before applying the save. Both versions overwrote that change in all five repetitions. The [Azure DevOps PR update endpoint](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/update?view=azure-devops-rest-7.1) documents no condition on the last description revision. Another read can narrow the interval but cannot close it. The external-edit cases also appear in the CLI checks and are counted here only once.

**What a passing link check means.** The 28 cases per version cover 14 situations in text and JSON. The service ended with a link in 16 cases. The CLI confirmed four directly and eight after recovery. In 14 cases the CLI could not confirm the result and advised checking first. Four of those 14 links actually existed. In the remaining two cases the CLI correctly reported an absent link. Neither version saved a repair twice. Each used 192 simulated service requests and 700 Git invocations across these cases.

For branch links, both versions recognized both forced revision conflicts, preserved the Git branch in all 15 cases and never removed someone else’s link. [Work item updates](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/update?view=azure-devops-rest-7.1) support a revision check. The same safeguard cannot be assumed for PR descriptions.

## How to interpret these numbers

The comparison checks the result, the CLI message, the requested target and the recorded reads and writes. The story cases also check the local tests and that only one draft PR was created. A safe refusal or an accurate warning can pass. A green check does not imply that a denied write succeeded. Timing on these fault cases was diagnostic only. They are separate from the model conversations, speed targets and live Azure DevOps or Fabric usage.
