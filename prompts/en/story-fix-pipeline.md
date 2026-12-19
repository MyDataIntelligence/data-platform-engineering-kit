---
title: Fix Red Pipeline
slash: /story-fix-pipeline
goal: A green pipeline for the story's PR.
reads: The log of the red run.
produces: A fix, pushed, followed until green.
---
# Fix Red Pipeline
Make the pipeline of story #{{story.id}} ({{branch}}) green.

## Do
1. `dpek pipeline status` and `dpek pipeline logs --failed`: read the first real error.
   Then `dpek pipeline since-green --run <id>`: what changed since the last green run (same branch, else staging), per
   repository; start with the changes the error names. Fix every error of the run in one go.
2. Fix the cause in the code (never weaken the pipeline definition or a test to get green; when the behaviour changes on purpose or I ask for it, update the test to the new behaviour and say it in the PR), run the targeted test, commit and push
   with dpek.
3. Wait for the new run: `dpek wait --pr <n>` (exit 6: nothing yet, again).
4. The same error three rounds in a row: stop and ask how to go on.

## Limits
{{limits}}
