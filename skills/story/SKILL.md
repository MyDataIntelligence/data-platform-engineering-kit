---
name: story
description: "Creates, refines, starts, finishes and runs stories and work items. Use when a story or work item must be created, refined, started, finished or run end to end: 'create a story', 'maak een story', 'nieuwe story', 'schrijf een story voor ...', '/story'; 'refine story 123', 'verfijn deze bug', 'werk story 123 uit', 'vul de acceptatiecriteria aan', a dev.azure.com _workitems link, '/refine'; 'start story 123', 'begin met story 123', '/start', 'maak een branch voor de story'; 'rond story 123 af', 'finish story 123', 'ruim de branches op', 'complete the PR', '/finish'; 'pak story 123 op', 'pak story 123 helemaal op', 'werk aan 123', 'run story 123', 'maak het af tot een groene PR', 'story-run'; a transcript or meeting notes: 'verwerk mijn opname', 'hier is het transcript', 'maak stories van deze notities', a .txt/.md/.srt/.vtt file."
---
# Story: create, refine, start, finish, run

## When
Context, criteria, links and relevant files: `dpek story context --id 123`.

## Steps
### Create ("maak een story", /story)
1. `dpek story template --draft-file`. Keep the headings; title and prose in the team language. Built-in: say the team has none. Read the user's source.
2. Write to the returned draft path with your file-write tool (no heredoc): exactly the headings, in order, EVERY section filled from what the user said: the story sentence in the template's form, 2+ verifiable criteria as bullets, the team's "nothing to add" word where nothing applies.
3. `dpek story create --title "<short title>" --body-file <draft file>`. Another project: `--project <p>` (unsure: `dpek devops projects`, ask). A bug or task: `dpek workitem create --type Bug --title "..." --body-file bug.md [--parent 123]`. Report id and link. Continue only if asked.

### Refine ("verfijn 123", /refine)
`dpek story show --id 123 --draft-file`. Create the new draft at that exact path. Keep each `## ` heading. Turn known facts into verifiable criteria as bullets. Keep the scope from the title and description. List missing details as open points. Never invent requirements. "direct", "zet het er meteen in": apply at once; "vragen", "met vragen", "interactief": [vragen](references/vragen.md); else show it per section, one yes. `dpek story refine --id 123 --body-file <file>`; one line: link, changed sections; stop. Template "nu-straks build-up": [nu-straks](references/nu-straks.md).

### Start ("start story 123", "begin aan story 123", /start)
Only branch, link and state, never implement: `dpek story start --id 123` (`--repos a,b` for several repositories; `--base <b>` only when named). Branch, base, state; then "Bouwen: zeg 'pak story 123 op'." STOP: no reading, coding, commit, push or PR in this turn. Branch exists: `dpek story link --id 123`.

### Finish ("rond 123 af", /finish)
Not merged: `dpek pr checks --pr 42`; merge on request: `dpek pr complete --pr 42 --auto --squash` (`--keep-branch` if asked). Then `dpek story finish --id 123 --dry-run`, then without it (`--repos a,b`). Report per repository what was removed or kept, and the state. A kept branch keeps its reason: never force, delete by hand or discard local changes.

### Run end to end ("pak story 123 op")
Implement ("story 123 doen"): skill `code`. Stop before publishing unless asked. Full run: [intake](references/run.md), `dpek prompt render story-run --id 123`, do the steps. Resume: `dpek status`; id only: `dpek story recall --id N`. No destructive git, merges, completing PRs or changing pipelines.

### Transcripts, notes
[voice-notes](references/voice-notes.md)

## What the CLI fills
Type, area, iteration, parent and tags (`workItems`), templates per type, branch name, base, links, states: [details](references/details.md). Never read `team.yaml` or the templates yourself.

## If it fails
`dpek doctor`, quote error, see [details](references/details.md). Never invent ids or links.

End with the result, no question.
