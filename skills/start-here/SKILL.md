---
name: start-here
description: "Routes and resumes DevOps work, with standups and handoffs. Use when unsure of the workflow, given a dev.azure.com link or slash command, or asked 'where do I start', 'waar begin ik', 'wat kan dpek', 'help met mijn story/PR', on a new chat or after compaction, 'waar was ik', 'waar was ik gebleven', 'wat was de vorige keer', 'ga verder', 'continue', 'welke story was dat', 'zoek de story over ...', '/standup', 'wat heb ik gisteren gedaan', 'what did I do', 'standup', '/handoff', 'draag mijn werk over', 'handoff note for <name>'."
---
# Start here

## When
Clear? Act directly. "Ja" covers only the last proposal. Keep limits. Unclear? `dpek goal suggest --text "<request>"`.

## Steps
Committed? "maak een PR" -> `dpek pr create --summary-text "..."`. Only pending story edits? `dpek commit --pr`. "voeg onder <sectie> toe" with PR link -> `dpek pr update --pr <url> --section "<heading>" --append-file add.md`. Otherwise:

| Intent or input | Skill |
|---|---|
| new story, bug or task, "verfijn", "start/rond af/run story 123", voice notes | story |
| "story 123 doen", "implementeer", "commit", code rules | code |
| "maak een PR", "update de PR", PR link, "volg de build", screenshot | pr |
| "verwerk de comments", review someone else's PR | review |
| "build is rood", pipeline YAML | pipeline |
| local test failure, Fabric or Robot tests, "draai de CD lokaal" | test |
| anything in a Fabric workspace / a dbt project | fabric / dbt |
| cherry-pick, "update branch", release, other or not-cloned repos | repos |
| worktree set, "repo X on branch Y" | worktrees |
| several parts at once | orchestrate |
| policies, groups, PR admin, boards, test plans, team.yaml, a template | admin |
| "leg PR uit" | explain |
| wiki, workshop, sprint review | by name |
| "kan dit?", Terraform | research |

## Where was I (new chat, compaction, "ga verder")
`dpek status` first. Branch, state and next step in 2-3 lines. Stop. "Ga verder" resumes that step within scope.
- Run pasted `dpek resume --id N`. Handoff? `dpek handoff --new-chat`, its line. Explicit new chat? `dpek chat start`, give folder and reopen command.
- Month? `dpek budget monthly 100`. Share? `dpek budget convert 5`. Chat? `dpek budget set --usd 5` or `dpek budget set 5%`. Ask its limit question. "ga door" = `dpek budget raise`, "zonder grens" = `dpek budget off`.
- Offline or not signed in: `dpek status --resume` (local journal). A worktree set: `dpek status --all-repos`.
- Only the story id: `dpek story recall --id 123`; only words: `dpek story search "<words>"`, then recall the fitting one.
- Park a decision: `dpek note add "<why>"`. Save a requested preference with `dpek prefs add "<rule>"`. Verify `dpek prefs list`.
Missed a point? `dpek chat requests` for this chat's requests, limits and tasks. Verify earlier claims. No notes? Use live facts. Leave the journal alone.

## Standup and handoff
`dpek standup` (since yesterday, on a Monday since Friday; `--since today`, `--since 3d`): show its 3 to 5 lines verbatim. `dpek handoff --to <name>` (open PRs with votes, threads, builds, stories, unpushed branches, watches, failing runs); `--clipboard`, `--wiki` (`--wiki-page <path>`) only on request, the one write. A part the CLI cannot read is left out; Fabric runs are not in it.

## What the CLI fills
The CLI applies `team.yaml` (templates, target, links); never read it or ask for these. `missing team setting`: ask it, run its `dpek team set`, repeat. Code rules: `dpek guidelines show --paths` once.

## If it fails
Show `dpek doctor`. `dpek team setup` only on request.

Direct commands at once, 0 questions. Unreadable skill: `dpek <command> --help`. No closing question. Local git via own tools. Team language. No invented ids.
