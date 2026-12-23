---
name: pr
description: "Creates, updates and follows pull requests and adds proof to them. Use when asked to work on a PR or its proof: 'maak een PR', 'create a PR', 'open a pull request', '/pr' (one command: dpek pr create --summary-text \"<1-2 sentences>\"); 'update de PR', 'werk de PR bij', 'voeg onder <sectie> toe', 'vul de release-template in', a dev.azure.com pullrequest link, '/pr-update'; 'watch the PR', 'volg de build', 'is de pipeline groen', '/watch', 'laat me weten als iets mijn reactie nodig heeft'; 'zet dit screenshot in de PR', 'voeg bewijs toe', 'attach the screenshot to PR 42'."
---
# Pull request: create, update, watch, evidence

## When
Create, update or follow a PR; an image as proof.

## Steps
### Create ("maak een PR", /pr)
Local edits: skill `code`, one `dpek commit --pr`. Already committed: `dpek learn change` if facts or language unknown. Non-dpek commits: `dpek guidelines check`. dbt: `dpek dbt impact --write` after creation.

```sh
dpek pr create --summary-text "<1-2 sentences: what and why, in the PR language>"
```

Worktree set: add `--all-repos`. Only on request: `--title`, `--draft`, `--work-item`. Omit `--target` for the default. Functional test done? Add `--body-file pr.md` with heading, actual input and result. Keep exact fields and values. Redact sensitive data. Else keep the not-run line.

Exit 5: end the turn with ONE plain chat question in the team language. Test first, draft (`--draft`) or publish anyway (`--anyway`)? No question tool. Wait for their explicit choice. Silence or cancellation never authorizes a retry.

Keep headings. Summarize what and why. User actions only for product users; CI, tests, tooling: "None" (or template equivalent). No counts, lint, Ruff, guidelines, module names or environment problems (refused); reviewer detail: closed linked comment. Fix `required and empty:` (its command), `technical detail` or `user actions filled` before showing the link. See [results](references/results.md).

### Update (a section, a PR link, /pr-update)
Pass the content without its heading. Keep everything else literally: add `--keep-rest`. Exact heading; unknown: `dpek pr explain --pr 42`.

```sh
dpek pr update --pr 42 --section "<exact heading>" --append-file add.md
```

Release/template fields, title level: `dpek pr fill --pr 42` (a value: `--set "Release level=major"`); never search the template.

Rewrite: `--replace-file s.md`. Several sections: one `--body-file pr.md`. Existing point? Read the label before the colon (`dpek pr explain --pr 42`). Use `dpek pr update --pr 42 --evidence-file result.md --evidence-for AC-12` with one line of exact output. General proof: omit `--evidence-for`. No heading. Keep text, numbering, links and evidence. Never invent run IDs.

### Watch (a PR link, "volg de build", /watch)
`dpek wait --pr 42 --review --failed-log` returns the current build, first error if available and open threads. "Still running": repeat. Red: skill `pipeline`. Feedback: skill `review`. After each push verify the new commit and check threads again. For later alerts: [watch](references/watch.md). Never poll by hand.

### Evidence ("zet dit screenshot in de PR")
No path: ask for the image. Per image:

```sh
dpek evidence add --pr 42 --file shot.png --caption "<what it shows, in English>"
```

Report its section. Only synthetic, non-sensitive screens.

## What the CLI fills
Push, target, title (kept current unless manual), story link, commits, empty sections, template fields, ids, failing step log, image upload.

## If it fails
Login or team file problem: `dpek doctor`. Never invent links or ids, never guess a status; report what the CLI printed. Image refused: name the rule (type, 20 MB).

Direct command. No closing question unless blocked on unproven criteria.
