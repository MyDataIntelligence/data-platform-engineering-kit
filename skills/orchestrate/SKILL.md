---
name: orchestrate
description: "Hands work to subagents and keeps the job board in the chat. Use when work can go to a subagent (research, a change with its tests, a red pipeline, review threads), for long waits or two or more repositories side by side, or when the user asks ('met subagents', 'parallel')."
---
# Orchestrate

## When
Default: subagents do research, a change with its tests, a red pipeline, review threads and waits (small fix: one `dpek-repo`, local tests, no story or pipeline id). Yourself only when faster; say which. Phases, contract, `dpek chat start` (only on the user's words): [reference](references/phases.md).

## Steps
1. One `dpek` call (`--all-repos`, `fabric run --item A --item B`) beats subagents.
2. Every part on the board first: `dpek jobs add --id <story> --task "<part: what, max 40>" --agent <subagent> --key repo:<name> --folder <repo folder> --criteria-file <this part's criteria>` (no story: `--board <name>`; `pr:<id>`, `workitem:<id>`, `fabric:<ws>`); needs another: `--after T1`. Follow-up: its session, same job, the user's words verbatim, never your own "scope correction".
3. Start the subagents yourself, all in the same message: board, job id, folder or PR, and the whole spec (the user's words, or `contract-<id>.md` you wrote first), criteria and hard requirements word for word, never summarised. Show `dpek jobs card --id <story>` unchanged in a code block. Background subagents (opencode): one line what runs and where to follow it (the bar or `dpek jobs card`), end your turn; results come by themselves, never poll. Blocking subagents: `dpek wait --id <story>`.

| Subagent | For |
|---|---|
| `dpek-repo` | one repository: change, tests, commit, push |
| `dpek-tests` | the tests of the criteria, recorded |
| `dpek-pipeline` | one red pipeline |
| `dpek-review` | the open threads of one pull request |
| `dpek-pr-text` | PR text and impact (a file) |
| `dpek-researcher` | one read-only question |

4. One writer per repository (`--key repo:<name>`), one PR or work item at a time. Asked to push: writer first, tester after.
5. After every report: show the card as it is; check it against the user's request: `checked` against the criteria (`dpek jobs list --json`), a file the user named in its `git show --stat`; one not met: back to that subagent once; start what may start now.
6. Research, one run's diagnosis, a review: yourself; never read code you hand out.
7. A subagent done: its outcome and the card, unasked. All done or waiting for the user: end with the card.

## To the user
Only facts: commit, PR number, test result, run id, or the card. "status?", "hoe ver": look first (`dpek jobs card`, `dpek session status --folder .`), then per subagent its last action, note and since when; never "no report yet" unlooked. Nothing unasked: no extra check subagent, no whole suite after a commit or push (only when asked or team.yaml `tests.wholeSuite`).

## What the CLI fills
Job ids, the key check, the brakes: a job stays queued with the reason.

## If it fails
Queued: start it again when another job is done, never on a timer. Stale, or a board or tool error: the same subagent once more, else mark it failed. A job waits with a question: answer it in its session from the request, else mark it failed. Hanging tool: once more, "at most 5 files per patch". The work failed: `dpek-retry` once (stronger model), unasked; failed again: `dpek jobs update --job <job> --state waiting --reason "<why>"` (it prints the card: show it), go on.
