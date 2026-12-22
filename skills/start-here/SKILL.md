---
name: start-here
description: "Routes an Azure DevOps team task, resumes earlier work, gives a standup or a handover. Use when the user starts an Azure DevOps team task and it is unclear which workflow applies, or sends a dev.azure.com link, a slash command, or says 'where do I start', 'waar begin ik', 'wat kan dpek', 'help met mijn story/PR'. Also where they left off: 'waar was ik', 'waar was ik gebleven', 'wat was de vorige keer', 'ga verder', 'continue', a new chat, after a compaction, 'welke story was dat', 'zoek de story over ...'; and a standup or handover: '/standup', 'wat heb ik gisteren gedaan', 'what did I do', 'standup', '/handoff', 'draag mijn werk over', 'handoff note for <name>'."
---
# Start here

## When
Any Azure DevOps team request: route it at once. A question or small change: own tools, no skill chain. More or unsure: `dpek goal suggest --text "<request>"` (task: its rounds).

## Steps
A direct command needs no routing: "maak een PR" -> `dpek pr create --summary-text "..."`; "voeg onder <sectie> toe" with a PR link -> `dpek pr update --pr <url> --section "<heading>" --append-file add.md`. Otherwise map the intent:

| Intent or input | Skill |
|---|---|
| new story, bug or task, "verfijn", "start/rond af/run story 123", voice notes | story |
| "implementeer", "commit", code rules | code |
| "maak een PR", "update de PR", PR link, "volg de build", screenshot | pr |
| "verwerk de comments", review someone else's PR | review |
| "build is rood", pipeline YAML | pipeline |
| Fabric or Robot tests, "draai de CD lokaal" | test |
| anything in a Fabric workspace / a dbt project | fabric / dbt |
| cherry-pick, "update branch", release, other or not-cloned repos | repos |
| worktree set, "repo X on branch Y" | worktrees |
| several parts at once | orchestrate |
| policies, groups, PR admin, boards, test plans, team.yaml, a template | admin |
| "leg PR uit" | explain |
| wiki, workshop, sprint review | by name |
| "kan dit?", Terraform | research |

## Where was I (new chat, compaction, "ga verder")
One call: `dpek status` (story, PR, pipeline, threads, working tree, `Last time:` = the last dpek step on THIS branch, note, `Next step:`). Nothing else first. Answer in 2-3 lines: where it stands, the next step. Then stop; "ga verder": do that step.
- Pasted `dpek resume --id N`: run that. Only on the user's "nieuw gesprek": `dpek handoff --new-chat`, its line. "budget 5%" (of my Copilot month): `dpek budget set 5%`; its "Budget bereikt" question: ask it, "ga door" = `dpek budget raise`, "zonder grens" = `dpek budget off`.
- Offline or not signed in: `dpek status --resume` (local journal). A worktree set: `dpek status --all-repos`.
- Only the story id: `dpek story recall --id 123`; only words: `dpek story search "<words>"`, then recall the fitting one.
- Park a decision: `dpek note add "<why>"`; the next status shows it.
Never read or edit the journal (`<git dir>/dpek/journal.md`). Nothing recorded yet: the live state is the answer. Never invent earlier work.

## Standup and handoff
`dpek standup` (since yesterday, on a Monday since Friday; `--since today`, `--since 3d`): show its 3 to 5 lines as they are, add nothing. `dpek handoff --to <name>` (open PRs with votes, threads, builds, stories, unpushed branches, watches, failing runs); `--clipboard`, `--wiki` (`--wiki-page <path>`) only on request, the one write. A part the CLI cannot read is left out; Fabric runs are not in it.

## What the CLI fills
The CLI applies `team.yaml` (templates, target, links); never read it or ask for these. `missing team setting`: ask it, run its `dpek team set`, repeat. Code rules: `dpek guidelines show --paths` once.

## If it fails
Show `dpek doctor`. `dpek team setup` only on request.

Rules: direct commands at once, 0 questions. Unreadable skill: `dpek <command> --help`. No closing question. Local git: own tools. Team language. Never invent ids.
