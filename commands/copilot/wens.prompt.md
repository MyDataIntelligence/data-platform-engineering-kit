---
mode: agent
description: "Make dpek work your way at once, for you or for everyone; empty: all wishes as one file"
---
The input is what the user wants different in dpek itself. Not said for whom: ask once with the question tool, in the team language: 'Voortaan bij mij' or 'In de kit, voor iedereen'. Then `dpek wish add "<their words>" --for <me|kit> --about <command or skill> --now "<what dpek did, from this chat>" --want "<what they want to see>"`, and have it work at once: `dpek wish build <n> --skill <name> --text "<short instruction>"` or, for something new, `--command <name> --description "<one line>" --text-file <file>`; for the kit also `dpek wish share <n>`. A change of the dpek program itself cannot be built in here: say so. One line at the end: what works now, from a new chat on. Empty input, or they ask for their remarks or a summary back: `dpek wish export` (`--since day|week`, the team's: `dpek wish team`, then `--team --pick <the numbers they choose>`), and give the file. `aan` or `uit`: `dpek wish mode on` or `off`.
Input: ${input:args:what should be different; empty: the file with all wishes}
