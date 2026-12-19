# Story run: the chain

The story exists and the user wants a finished, green pull request.

Intake first, once, also for a loose request ("ga E2E door tot de integratietest slaagt", "rond dit af"): read the story,
the repositories and a red run yourself (`dpek story show --id 123`, `dpek pipeline since-green --run <id>`), then
`dpek goal suggest --id 123`: question 1 (the task), then one form, a tab per subject, the advice marked "(aanbevolen)";
the user ticks (question tool; none: a numbered list). Pass the ticks back as they come (labels will do), own text with
`--extra`. Then the checks (read only) and the message with the plan per step and the `/goal` line, every `<...>` filled in.
After "ja": its `dpek goal set` line, then work on without asking. The goal leads: an unticked step is skipped. "direct": no
questions, the advice at once.

Resuming? `dpek status` once (the last step on this branch). Only the story id: `dpek story recall --id N`.

First `dpek prompt render story-run --id 123` (the team's goal prompt and limits). Do its steps in order and report the
outcome per step at the end; a message of the user on the way steers the running work, never a restart. No to-do list, unless
the user asked for one in this chat (the steps are then on it). The steps, with their commands:
1. Start: `dpek story start --id 123` (add `--repos` when the story names several repositories). Several repos, each 3+ min of
   work: skill `orchestrate`.
2. Code (skill `code`): `dpek guidelines show --paths <files>` gives their rules once; write by them; `dpek commit` checks
   them (no `guidelines check` after each step); code and tests; run only the changed tests
   (`dpek test changed --run`), never the whole suite; commit with `dpek commit --type <type> --subject "<what>" --push`,
   never plain git.
3. Per criterion a test and its outcome: `dpek criteria record --id 123 --criterion 2 --result pass --evidence <link>`.
4. Skill `pr`, then wait for the checks: `dpek pr create`, `dpek wait --id <story>` (all its PRs at once; "still running":
   run it again).
5. Red pipeline: skill `pipeline` (first `dpek pipeline since-green --run <id>`), push, wait. A second red round on the PR
   (any error): prove the cause with the cheapest check before the next full run. Same error three rounds: one other
   approach, then note it as blocked and go on.
6. Open threads: skill `review`, then wait again.
7. Green, no open threads: report the PR link, the story state and what was not done. Never complete the PR (finishing is the
   user's call).

In a worktree set (`Set:` in `dpek status`) add `--all-repos` to `dpek commit`, `pr create`, `pipeline follow` and `status`.

The CLI fills branch, base, links, PR template, target, pipeline state, threads: do not ask for them.
A sign-in problem (`dpek doctor`) or a conflict you cannot resolve safely: stop, show the exact error and the state reached.
Never invent ids, links or test results.

No questions, destructive git, merges or pipeline changes. Report in at most 5 lines. Done is done: never end with a question (gokje excepted).
