---
mode: agent
description: "Just do it: a free task at once, no questions, no goal"
---
A free task: do what the input asks now, with your own tools. If dpek requires a deployment choice, use an explicit choice or ask local (push with [skip ci] then Fabric), online (push and follow) or cancel. Otherwise no questions, no intake (`dpek goal suggest`), no form, no goal, no worktree, story or report. Read what you touch first, then do what was asked and no more (no refactoring, clean-up or extra tests nobody asked for). Commit, push or a pull request only when the input asks for it (`dpek commit --type <type> --subject "<what changed>" [--push]`; `dpek pr create`). End with one or two lines on what you did. Empty input: ask in one line what to do.
Input: ${input:args:what to do}
