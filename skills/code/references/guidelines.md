# Guidelines and commits: details

## When
Before you change a file: once per task, the rules for the files you will change. After: `dpek commit` checks them on the
lines of the commit (the team's linters and the rules with a check); no separate check after each step.

## Example
"add a CSV export" -> `dpek guidelines show --paths src/orders/export.py`, write the code by those rules,
`dpek commit`. It stops on a violation: fix those lines, the same command again.

```sh
dpek guidelines show --paths src/orders/export.py,src/orders/export.sql
dpek guidelines check
```

The same files again in this session give one line (`--full` prints them again). `guidelines check`: the whole branch, when
the user asks or before a pull request of commits not made with `dpek commit`.

## Error handling, logging and reuse
`guidelines show` always ends with the team's rules for these. Follow them also when the task does not mention them: log
through the team logger (never `print()` in new code), every error message says what went wrong and what to change, and
extend an existing file or function before you add a new file. `dpek commit` and `guidelines check` list deviations as
notes: fix each one, or name it in your report with the reason.

`dpek guidelines lint`: the guidance files themselves (dead links, an `applyTo` that fits nothing, rules over several
lines); run it when the user changes them.

## Keep the rules and the architecture up to date
The repository's own rules are in `.github/guidelines/<topic>.md`; the architecture is the topic `architecture`.
- The user states a lasting rule or choice, or asks for it: `dpek guidelines keep '<one sentence>' --topic <topic>`. Single
  quotes, or `--text-file <file>`: a shell runs what stands between backticks. A rule a machine can check: add
  `--check 'forbid "<regex>" in <glob>'`, then `dpek commit` stops on it.
- Principles only: a rule holds for a whole layer or kind of file ("logic lives in lib, commands only do input and output"), never
  for one file or folder. At most 8 per topic: a full topic is refused with its rules; propose which one to merge with
  (`--replaces <id>,<id>`).
- What waits for an answer: `dpek guidelines review`, ONE question with all of it, then the command it prints per answer.
- `that rule is there already` or `the opposite of`: show the user the old rule and ask which one counts.
- After a pull request is made or updated: give the user the summary dpek prints, in the chat, at most 5 short lines, one per
  topic and never per line of code; add a topic you know it does not follow. One question, an option per topic. Yes: `dpek
  guidelines check` has the places; fix them, commit and push.
- Never keep, change or drop a rule the user did not agree to; something for this task only is no rule.
- For whom: this repository `keep`, every repository of the team `dpek team learn`, only this user `dpek prefs add`.

## What the CLI fills
Which rule files apply to which file, the changed lines of the branch, the target branch and the team's linters. Do not look
for them yourself.

## If the guidelines stop a commit, or guidelines check fails
- `not committed: ... guideline violation(s)`: fix the lines it names in this commit, then the same command again. The user
  says "commit toch" or "override": add `--skip-hooks guidelines`.
- `base ... not found`: run `git fetch`, or pass `--base <target branch>`.
- A linter is `skipped` (not installed): go on; say it in the report.
- A violation you cannot fix without breaking the story: leave it, and name it in the pull request under the open points, in
  one plain sentence (no linter output).

## A git hook stopped the commit
`not committed` or `not pushed: the ... hook stopped it`: the error names the failed check, its lines and the choices.
- Something in your own change (lint, format, a failing test): fix it and run the same command again, without asking.
- `failed on files outside this change`, a missing tool or a crash in the hook itself: do not fix other files; give that one
  line with the choice "toch pushen" (`--no-verify`).
- Otherwise give the user the choices in one line: fix it, `--skip-hooks <id>` or `--no-verify`. The user's "push toch",
  "sla de hook over", "override", "ga door" or `--no-verify` is enough: run it at once, never refuse it.
- `not pushed`: the commit is there; the same command again only pushes.
