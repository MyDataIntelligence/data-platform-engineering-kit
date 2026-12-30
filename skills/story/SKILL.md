---
name: story
description: "Runs stories and creates, refines or closes work items. Start alone prepares a branch. Use when asked 'begin aan story 123', 'start met de story', 'create a story', 'maak een story', 'nieuwe story', 'schrijf een story voor ...', '/story', 'refine story 123', 'verfijn deze bug', 'werk story 123 uit', 'vul de acceptatiecriteria aan', a dev.azure.com _workitems link, '/refine', 'start story 123', 'begin met story 123', '/start', 'maak een branch voor de story', 'rond story 123 af', 'finish story 123', 'ruim de branches op', 'complete the PR', '/finish', 'pak story 123 op', 'pak story 123 helemaal op', 'werk aan 123', 'run story 123', 'maak het af tot een groene PR', 'story-run', for transcripts or meeting notes (.txt/.md/.srt/.vtt), 'verwerk mijn opname', 'hier is het transcript', 'maak stories van deze notities'."
---
# Story: create, refine, start, finish, run

## When
Local/lokaal, no push or read-only? `dpek story context --id 123`. Stay on branch. No start or remote writes. Any start can push and link, even with `--work` or `--context`.
Preparing a story for development uses Start. “Begin aan”, “start” or “klaarzetten” alone? Use Start and stop. “Story 123 doen” means implement via `dpek story start --id 123 --work` and `code` now. Keep tests. Publish only if asked.

## Steps
### Create ("maak een story", /story)
1. `dpek story template --draft-file`. Keep the headings; title and prose in the team language. Built-in: say the team has none. Check the source.
2. Write the draft there (file tool, no heredoc). Keep headings and order. Fill every section from the request. Use the template sentence, active verbs, 2+ testable bullets and the team's word for empty fields.
3. `dpek story create --title "<short title>" --body-file <draft file>`. Another project: `--project <p>` (unsure: `dpek devops projects`, ask). A bug or task: `dpek workitem create --type Bug --title "..." --body-file bug.md [--parent 123]`. Report id and link. Continue only if asked.

### Refine ("verfijn 123", /refine)
Comment only? `dpek workitem comment --id 123 --text-file c.md`. Return link. Leave fields alone.

`dpek story show --id 123 --draft-file`. Create the file at that new path. Keep `## ` headings and scope. Testable facts. List gaps. Never invent requirements. "direct", "zet het er meteen in": apply now; "vragen", "met vragen", "interactief": [vragen](references/vragen.md); else preview via `--dry-run` and [details](references/details.md). Show all sections and destinations for one approval. `dpek story refine --id 123 --body-file <file> [--rev N]`; one line: link, changed sections; stop. Template "nu-straks build-up": [nu-straks](references/nu-straks.md).

### Start ("start story 123", "begin aan story 123", /start)
Start alone sets branch, link and state. Use `dpek story start --id 123` (`--repos a,b` for several repos, `--base <b>` only when named). Report branch, base and state. STOP before code, commits or PR. Existing branch? `dpek story link --id 123`.

### Finish ("rond 123 af", /finish)
Not merged: `dpek pr checks --pr 42`; merge on request: `dpek pr complete --pr 42 --auto --squash` (`--keep-branch` if asked). Then `dpek story finish --id 123 --dry-run`, then without it (`--repos a,b`). Report per repository what was removed or kept, and the state. A kept branch keeps its reason: never force, delete by hand or discard local changes.

### Run end to end ("pak story 123 op")
For the full workflow use [intake](references/run.md), `dpek prompt render story-run --id 123`, do the steps. Resume: `dpek status`; id only: `dpek story recall --id N`. No destructive git, merges, completing PRs or changing pipelines.

### Transcripts, notes
[voice-notes](references/voice-notes.md)

## What the CLI fills
Fields, templates, branch, links and state follow [team settings](references/details.md). Never read `team.yaml` or the templates yourself.

## If it fails
`dpek doctor`, quote error, see [details](references/details.md). Never invent ids or links.

End with results, no question.
