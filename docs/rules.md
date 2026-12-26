# Rules and architecture that stay up to date

You decide something once; every agent works by it, and dpek says when it no longer fits the code.

```
you decide it -> .github/guidelines/<topic>.md -> agents get it before they write -> dpek commit checks it
                          ^                                                              |
                          +---- one question: keep, change, no <---- something changed --+
```

## Use

| You type | What happens |
| --- | --- |
| `/regels <rule>` | kept in this repository, with the next commit |
| `/regels architectuur` | the agent proposes 5 to 8 principles it sees in the code; only the ones you choose are kept |
| `/regels` | what waits for your answer, in one question |

The architecture is a topic like any other: `.github/guidelines/architecture.md`, one line per principle.

Principles only: a rule holds for a whole layer or kind of file ("logic lives in lib, commands only do input and output"). One about
a single file is refused. A topic keeps at most 8; the next one is merged with a rule that is there, or replaces it.

## When dpek asks

Never in the middle of a task, and not per commit, file or folder. After a pull request is made or updated you get a summary of at most 5
short lines in the chat, never in the pull request itself: how many rules hold for the changed files, per topic what is not followed
(not per line: 80 deviations make it no longer), and what waits for you. Then one question, with an option per topic: apply the
guidelines or leave it. The places are in `dpek guidelines check`. What can wait for you:

- a rule no longer fits the code: a path it names between backticks moved or went (a move comes with the new text), or its check
  looks at files there are none of any more;
- a correction you gave in two or more chats, at least once in this repository. dpek sees these in opencode only;
- a principle you decided in this chat, or one the change makes untrue: the agent brings these, dpek cannot see them itself.

Nothing is written without your answer, and a no is never asked again on this PC (all branches and worktrees of the repository).

## See that it works

- opencode: the sidebar says `Projectregels · 2 te beslissen` when something waits. The panel (`/dpek`) says how many rules there are and whether the agent read them.
- Claude Code in a terminal: `dpek guidelines status --line` in `~/.claude/settings.json`; it reads local files only and runs each time Claude Code refreshes the line:

```json
{ "statusLine": { "type": "command", "command": "dpek guidelines status --line" } }
```

- Anywhere: `dpek guidelines status`. "Read" means that an agent ran `dpek guidelines show` here in the last 8 hours.

That status covers the worktree. A new conversation still needs its own copy of the rules.
`dpek guidelines show` and `check` shorten repeated text for the same files in a known conversation for up to eight hours.
The CLI checks `OPENCODE_SESSION_ID`, `CODEX_THREAD_ID`, `CODEX_SESSION_ID` and `DPEK_SESSION_ID` in that order.
Without an identifier it prints the rules again. An integration can set `DPEK_SESSION_ID` to a distinct value per conversation.
Use `--full` to see the complete text again.

## Limits

- One sentence of at most 200 characters per rule: agents get no more of it.
- The summary finds deviations from rules with a check; the agent adds the ones it knows of itself. The linters are not run again for it.
- A rule that is out of date in its meaning only is for the agent to notice.
- A topic dpek ships (python, logging, ...) gets `<topic>-repo.md`, so the shipped rules stay on beside yours.
- For the whole team: `dpek team learn`. Only for you: `dpek prefs add`.
