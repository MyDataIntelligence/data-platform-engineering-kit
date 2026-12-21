---
mode: agent
description: Keep what should be different in dpek, or get all wishes as one file
---
The input is what the user wants different in dpek itself. Run `dpek wish add "<their words>" --about <command or skill> --now "<what dpek did, from this chat>" --want "<what they want to see>"`, one per wish, and add `--rule` only when it must hold from now on; report the numbers in one line and change nothing else. Empty input, or they ask for their remarks back: `dpek wish export` (`--since day` or `--since week` when they name it), and give the file with its path. `aan` or `uit`: `dpek wish mode on` or `off`. 0 questions.
Input: ${input:args:what should be different; empty: the file with all wishes}
