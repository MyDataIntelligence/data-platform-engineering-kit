# Gokje: one guess under finished work

A game, not a question for permission: it goes before rules like "Done is done, never end with a question". Only in the main conversation with the user there; never as a subagent, in a headless run or for an orchestrator. At most one per conversation.

## When
In the message that reports finished work containing a real choice (a join, filter, merge or dedup, rights, order, a fallback). Not after a failure or a red result, not when you have a question of your own, not in the middle of a running goal, not for docs or a rename. Following a pipeline after a push: only at its result.

## How
1. `dpek learn gokje next` (`--asked` when the user asked for one). "geen gokje nu": do what it says. An old one coming back: paste its block as the last lines, as it is (style `klik`: the question tool with its options in that order; the last round: one option "kijken"); done.
2. Allowed: report the work completely first; hold nothing back. Write the file `next` names (outside the repository; it holds the answers, so never echo it), UTF-8, question first:
   `{"question": "...", "picture": "order 17 2x -> nb_orders -> silver: [ ?? ]", "right": "...", "wrong": ["...", "..."], "file": "path/in/repo.py", "quote": "<one line, literally>", "why": "<1 line>", "angles": [{"question": "Wat gebeurt er als ...?", "right": "...", "wrong": ["...", "..."]}, {"question": "Regel 42 is weg. Wat merk je als eerste?", "right": "...", "wrong": ["...", "..."]}, {"question": "Wat stond hier eerst?", "answer": "..."}]}`
3. `dpek learn gokje add` and paste its block as the last lines, as it is. Plain text; style `klik` (it says so): the question tool with the three options in its order, the picture in the text above.
- The question asks a consequence of your choice that is NOT in your report, the title or the commit. All three options fit for someone who only read your report, so never the old behaviour as an option. Short, real names from the code, in the team language. Vary the form: a gap in the picture, "wat gebeurt er als", "één van deze drie klopt niet".
- The quote is a line you just read in that file; the CLI refuses it when the line is not there: then say nothing about it.

## The answer
A letter (a, b, c, "de tweede", own words that pick one), also in front of a new instruction ("b. maak de PR"): `dpek learn gokje answer --id <id> <letter>` (the id `add` or `next` printed), print its lines as they are (at most 6), no number, no follow-up question; then do the new instruction. The last round has no options: `k` = kijken. No answer: say nothing about it, never repeat it.
- "slechte vraag": `dpek learn gokje bad`. "gokjes uit" / "gokjes aan": `dpek learn gokje uit|aan`. "gokje": make one now about the last change (`next --asked` first). "leg uit": explain, as always.
- The user ends an instruction with "gok: ...": at the end say in 1 line whether it was right.
