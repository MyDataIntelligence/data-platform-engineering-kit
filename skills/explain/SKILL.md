---
name: explain
description: "Explains changes, PRs and repos, creates iDiagram Learn lessons. Use when a change must be understood: 'leg deze wijziging uit', 'leg deze PR uit', 'wat doet deze branch', 'wat is er veranderd', 'leer me deze repo', 'explain this change', 'walk me through it', '/leer'; 'check of ik het snap', '/check'; a PR: 'leg PR 42 uit', 'explain this PR', 'waar gaat deze PR over', 'samenvatting van de PR', '/explain'."
---
# Explain: a change, a PR, the repository

## When
The user wants to understand what a branch, a PR or the repository does and why. The CLI gives the facts. Writing it down for others is another skill: a wiki page `wiki`, a hands-on lesson `workshop`.

## Steps
For an iDiagram Learn file ("leerbestand", "lesson.json"): `dpek learn lesson --out lesson.json` (optional `--range a..b`). Keep the generated graph. If the tour needs narration, follow [tour](references/tour.md) with a temporary overlay outside the repo and the same `--out`. Check the final file with `dpek learn lesson validate --file lesson.json` (structure, not source facts). Deliver only the requested files.

### A change or the repository ("leg deze wijziging uit", /leer)
1. One call for the facts: `dpek learn change --json` (add `--pr 42` or `--range a..b`; the base branch is found), or `dpek learn repo --json`. No `git diff`, `git log` or `team.yaml` first.
2. Answer in the chat from those facts, in the team language: what changed, why (story, commits), who is affected (callers, tests), one Mermaid before/after picture if it helps. Read a file only if the facts leave it unclear. Never invent a file, function or number: `niet geverifieerd`. Then stop: one call in total.
3. Only when the user wants to KEEP the lesson ("bewaar", "sla op", "maak er een les van"): [save a lesson](references/learn-save.md), [schema](references/schema.md). `dpek learn diagram|flow|glossary|week|onboarding|item`: [more](references/more.md). `rondleiding`: [tour](references/tour.md).

### Check (/check), gokje (/gokje)
[check](references/check.md): the user answers first; also Terraform. [gokje](references/gokje.md).

### A pull request (/explain)
`dpek pr explain --pr 42` (a link `.../pullrequest/42` too). Explain in plain language, at most 8 lines: why (the story), what changed (files grouped by purpose), the state of the pipelines and open threads, what is still needed to merge. One file in detail: `dpek review show --pr 42 --max-files 3`. Read only: never comment, vote or complete.

## What the CLI fills
Files, hunks, changed names, who uses them, tests and dbt lineage (a text search, not a call graph); title, story, description, files, pipeline results, threads, reviewers and merge state of a PR. Do not ask for them.

## If it fails
No target branch: `--range origin/main..HEAD`. PR not found locally: `git fetch origin`, retry. Not signed in or not found: `dpek doctor`. A fact the CLI lacks is unknown: say so.

Rules: it only reads; never comment, vote or complete. Done is done: end with the result and at most one statement about the next step, never with a question.
