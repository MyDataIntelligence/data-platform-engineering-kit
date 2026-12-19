---
description: "Review Pull Request Comments (story id)"
---
!`dpek prompt render story-pr-review --soft --id $ARGUMENTS`

Carry out the prompt above as your task, exactly as written (it is the team's prompt for this action, filled in with the story). Load no skill first: the prompt is the whole task.
A line `dpek: ...` instead of a prompt: show that error and stop; without an id, ask for the story number. The line with ! is still there (this client does not run it): run `dpek prompt render story-pr-review --id $ARGUMENTS` yourself and carry out what it prints.
