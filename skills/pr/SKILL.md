---
name: pr
description: "Creates, edits and tracks PRs. Local changes use dpek commit --pr. Tested? Include --body-file <tmp> with test heading and observed I/O. Use when asked 'maak een PR', 'create a PR', 'open a pull request', '/pr' (one command: dpek pr create --summary-text \"<summary>\" for committed work), 'update de PR', 'werk de PR bij', 'voeg onder <sectie> toe', 'vul de release-template in', a dev.azure.com pullrequest link, '/pr-update', 'watch the PR', 'volg de build', 'is de pipeline groen', '/watch', 'laat me weten als iets mijn reactie nodig heeft', 'zet dit screenshot in de PR', 'voeg bewijs toe', 'attach the screenshot to PR 42'."
---
# Pull requests

## When
Run a safe local check for requested proof.
Create/update Tests with [Functional test | Observed result | Evidence](references/results.md).
Open feedback now? `dpek comments get --pr 42 --context`. Read only.

## Steps
### Create (/pr)
No empty PR. `--draft` only on request. Failed tests? Stop. Tested? First write a regular file outside the repo with the test heading and exact observed I/O for unchanged code. Add `--body-file <path>`. Else keep the not-run line. Redact data. For an explicitly requested set use `--all-repos --body-dir <dir>` instead, one `<repo>.md` per changed repo.

Local edits? Check status/diff/index. Reuse current `--work` PR steps only if one repo, all edits tested and in scope, else `code`.

Committed? `dpek learn change` if facts/language unknown. Non-dpek commits? `dpek guidelines check`. Add `--title` or `--work-item` only on request.

```sh
dpek pr create --summary-text "<1-2 sentences: what and why, in the PR language>"
```

dbt? `dpek dbt impact --write` after creation.

Exit 5: end with ONE team-language chat question. Test first, draft (`--draft`) or publish anyway (`--anyway`)? No question tool. Wait for their explicit choice. Silence or cancellation never authorizes a retry.

User actions for CI, tests, tooling? "None". No tool noise. Fix validation errors first. Extra comment only on explicit request (`--yes-comment`). Inline? `dpek pr comment --pr 42 --file <path>` per [results](references/results.md). Never edit code for a PR note. Link the requested thread, then read the updated description back.

### Update (/pr-update)
Omit the heading. Unsure? `dpek pr explain --pr 42`.

```sh
dpek pr update --pr 42 --section "<exact heading>" --append-file add.md --keep-rest
```

Release fields: `dpek pr fill --pr 42` (a value: `--set "Release level=major"`); never search the template.

Rewrite: `--replace-file s.md`. Several sections: one `--body-file pr.md`. Existing point? Use its label before the colon. Use `dpek pr update --pr 42 --evidence-file result.md --evidence-for AC-12` with one exact output line. For a general observation or plain text omit `--evidence-for`. After push add `--verify-head`. No heading. Keep text, links, numbers and proof. Never invent run IDs.

### Watch for changes (/watch)
`dpek wait --pr 42 --after-push` shows builds, errors and open threads. Event? `dpek wait --pr 42 --until vote` or `--until comment`. Repeat only if running or after a push. Until merged? Run `dpek wait --pr 42 --until merged --background` in a background shell. See [watch](references/watch.md). Fix CI (`pipeline`) or feedback (`review`) only on request. No manual polls.

### Evidence
Missing image? Ask. Per image:

```sh
dpek evidence add --pr 42 --file shot.png --caption "<what it shows, in English>"
```

Name section. Only synthetic, non-sensitive screens.

## What the CLI fills
Target, title, story, template, IDs, images. `dpek status --delivery --all-repos` for a set. Give links and next actor per repo. Post-merge list? `dpek pr show --pr 42 --after-merge`.

## If it fails
`dpek doctor`. Facts only. Image refused? Name the rule (type, 20 MB).

No closing question unless criteria block.
