# Results in the pull request

Every result goes into the PR through the CLI, not only into the chat.

## Tests
- Unit tests and lint (pytest, ruff, vitest, mypy, YAML checks) never go in the PR: the test table holds only functional tests the team really did, with evidence; none yet: "Not run yet: <which functional test>" (pr create/update name it). Never counts of tests, lint, format or files, Ruff, guidelines notes or module names, also not in Context or a note. `pr tests add` refuses a unit or lint row unless the user asks (`--unit`).
- Per test what was checked and the REAL outcome (rows before/after, values, deviations), never only "passed + link":

```sh
dpek pr tests add --from-fabric-job ws/item/job --checked "<what>" --expected "<should>" --actual "<real>" --details-file q.md
dpek pr tests add --from-run 123 --checked "<what>" --expected "<should>" --actual "<real numbers or values>" --details-file q.md
```

  Or `--link <url> --name <test>`. `q.md`: the query and its outcome (a closed comment linked from the row).
- A detail: `dpek pr comment --title "<what>" --body-file d.md --closed --link-section "<test heading>"`.

## Data and dbt
- Data before/after: `dpek pr data-diff --write`; with `dataChecks`, after a data-changing push.
- dbt: `dpek dbt impact --write`.

## Actions for the platform's users
From `dpek pr impact`: per action their files, field old -> new and how to check, e.g.
"- jobs/x.yaml: rename target_table -> destination.table; check: make validate-jobs".

## The TL;DR on top
The CLI writes it for the reader of the pull request and keeps it fresh with every write of the description: the first sentence of the summary, and below it whether it was tested (the recorded integration test, the criteria). It never says "ready to merge" or what the pipeline does: the command's answer says that to you (`tldr: ...`), and the pull request shows its own checks. Never write or edit it yourself, so give the summary a first sentence that says what the change does for its user. By hand: `dpek pr tldr`; a sentence of your own: `dpek pr tldr --text "<one sentence>"`.

## Template rules
- A branch template's block ("Release metadata") stays last: fill its lines, never empty them. Follow the notes the template gives per field.
- User actions, user impact that asks something of users, communication to users: only when the users of the product notice something or must act. A change only developers notice (CI/CD, tests, tooling): "None" (or the template's empty value); developer steps go in the result or a closed comment. `pr create`/`pr update` say it when user actions are filled while only CI, test or tooling files changed.
- A well filled description (shape): summary in 2-3 sentences, what changes functionally and why; context with a short paragraph per situation (what happens when two runs start, when a step is skipped and when not, what a developer sees locally), branch and pipeline names in `code`; release metadata: change type, a one-sentence release summary, the impact in behaviour, "Required user actions: None" for a technical change; tests: "Nog niet uitgevoerd: <the functional test, e.g. an integration run on the feature branch with two runs at once>" until it ran.
- `--as-is` (skip the checks on the text) only when requested.

## A pull request that exists already
- `dpek pr create` again on the same branch keeps every section someone filled; it fills only empty ones (nothing, the empty-section text, a TODO, the template's own text). Its answer names what it kept. Replace one section: `dpek pr update --section "<heading>" --replace-file f.md`; all of them: `dpek pr create --overwrite-sections` (only when the user asks).
- A template field counts as empty while it starts with TODO or still has the template's text. `dpek pr fill` fills those; a filled field changes only with `--set "<field>=<value>"` (`--overwrite` replaces nothing else). `dpek pr checks` and `dpek pr explain` name the fields that are still empty.
- Take a section out: `dpek pr update --remove-section "<heading>"`. Empty it: `--section "<heading>" --replace-text ""`.
- The acceptance-criteria table and its "N/M proven" line out of one PR: `dpek pr update --no-criteria` (it stays out; back: `--criteria`). Out of every PR: `pullRequest.criteriaInDescription: false` in team.yaml, or in the user's settings.json for one PC. Criteria that are not proven are named in the answer of `pr create`, never as a warning in the PR; it only stops for them (exit 5) when team.yaml says `pullRequest.draftUntilCriteriaProven: true`.
- A PR of another repository: pass its full link (`dpek pr show|explain|checks|abandon|requeue --pr <link>`, `dpek comments get --pr <link>`); a number means this repository. Never `az` for it.

## Evidence
`dpek evidence add` uploads the image as a PR attachment and appends a markdown image link to the screenshots/evidence section
of the description (else the tests section, else a new Evidence section). Existing text stays.
