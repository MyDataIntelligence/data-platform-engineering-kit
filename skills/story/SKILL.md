---
name: story
description: "Creates, refines, starts, finishes and runs stories and work items. Use when a story or work item must be created, refined, started, finished or run end to end: 'create a story', 'maak een story', 'nieuwe story', 'schrijf een story voor ...', '/story'; 'refine story 123', 'verfijn deze bug', 'werk story 123 uit', 'vul de acceptatiecriteria aan', a dev.azure.com _workitems link, '/refine'; 'start story 123', 'begin met story 123', '/start', 'maak een branch voor de story'; 'rond story 123 af', 'finish story 123', 'ruim de branches op', 'complete the PR', '/finish'; 'pak story 123 op', 'pak story 123 helemaal op', 'werk aan 123', 'run story 123', 'maak het af tot een groene PR', 'story-run'; a transcript or meeting notes: 'verwerk mijn opname', 'hier is het transcript', 'maak stories van deze notities', a .txt/.md/.srt/.vtt file."
---
# Story: create, refine, start, finish, run

## When
Create, refine, start, finish or run a story; notes into stories.

## Steps
### Create ("maak een story", /story)
1. `dpek story template`: its `##` headings are the sections, in the team's language; its first line names the template (built-in: the team has none, say so). Read nothing else.
2. Write the file `dpek story draft-file` names with your file-write tool (no heredoc): exactly the headings, in order, EVERY section filled from what the user said: the story sentence in the template's form, 2+ verifiable criteria as bullets, the team's "nothing to add" word where nothing applies.
3. `dpek story create --title "<short title>" --body-file <draft file>`. Another project: `--project <p>` (unsure: `dpek devops projects`, ask). A bug or task: `dpek workitem create --type Bug --title "..." --body-file bug.md [--parent 123]`. Report id and link, no questions, stop.

### Refine ("verfijn 123", /refine)
`dpek story show --id 123` (headings; "Current text (not in template form)" = facts to keep; nothing else). Write `dpek story draft-file --name refined.md`: one `## ` section per heading, only facts from the story, the repo and the user; guesses as open points. "direct", "zet het er meteen in": apply at once; "vragen", "met vragen", "interactief": [vragen](references/vragen.md); else show it per section, one yes. `dpek story refine --id 123 --body-file <file>`; one line: link, changed sections; stop. Template "nu-straks build-up": [nu-straks](references/nu-straks.md).

### Start ("start story 123", /start)
Only branch, link and state, never implement: `dpek story start --id 123` (`--repos a,b` for several repositories; `--base <b>` only when named). One line: branch, base, state; then "Bouwen: zeg 'pak story 123 op'." STOP: no reading, coding, commit, push or PR in this turn. Branch exists: `dpek story link --id 123`.

### Finish ("rond 123 af", /finish)
Not merged: `dpek pr checks --pr 42`; merge on request: `dpek pr complete --pr 42 --auto --squash` (`--keep-branch` if asked). Then `dpek story finish --id 123 --dry-run`, then without it (`--repos a,b`). Report per repository what was removed or kept, and the state. A kept branch keeps its reason: never force, delete by hand or discard local changes.

### Run end to end ("pak story 123 op")
First the [intake](references/run.md). Resuming: `dpek status` once; only the id: `dpek story recall --id N`. `dpek story plan|run|resume|proof`: there too. Then `dpek prompt render story-run --id 123`: its steps are the story's to-do list; work it down. Ask only an ambiguous choice; no destructive git, merges or pipeline changes; never complete the PR.

### Transcripts, notes
[voice-notes](references/voice-notes.md)

## What the CLI fills
Type, area, iteration, parent and tags (`workItems`), templates per type, branch name, base, links, states: [details](references/details.md). Never read `team.yaml` or the templates yourself.

## If it fails
Run `dpek doctor`, report the error text in one line, see [details](references/details.md). Never invent ids or links.

Done is done: end with the result and at most one line on the next step, never with a question.
