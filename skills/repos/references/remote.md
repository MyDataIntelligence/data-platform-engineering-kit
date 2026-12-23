# Repositories without a clone

The work is in an Azure DevOps repository not on this PC, or spans several repositories or projects. Nothing is cloned.

1. Where is it? `dpek search all "<text>"`: repositories, files, text, branches, stories, PRs, wiki, pipelines at once
   (`--kinds prs --top 20`: one kind).
2. Narrow down: `dpek browse search --text "<text>" --scope P,P/R`, `dpek browse items|file --project P --repo R --path /p`.
3. A question over several repositories (read only): `dpek browse ask start --scope P/R1,P/R2 --prompt-file q.txt`, then follow
   its TASK.md: `ask read` (counted; past 200 files ask the user, they run `dpek browse ask allow`), `ask propose` for a fix,
   `ask report`. Per repository the user can then `dpek browse ask apply`.
4. A change in one repository: `dpek browse change start --project P --repo R --paths /file --prompt-file task.txt`, then follow
   its TASK.md: edit under `files/`, `change read` for more files, `dpek browse change verify --id ID [--tests]`
   (`couldNotRun`: not run, no failure), `change summary`. Show `change diff --id ID`.
5. Push only after the user says so:

```sh
dpek browse change push --id ID --pr --draft --story 4711
```

Example: "zet in repo orders-ingest de filter op actieve klanten, zonder clone": `change start`, edit under `files/`,
`change diff`, a yes, the push above.

The CLI fills base commit, branch name, the PR (template, story, criteria), conflicts (`--rebase`), and the limits: never main,
master, staging or develop, at most 20 files, no secrets, pipelines or variable groups.

If it fails: `searchUnavailable`: Code Search is off; the CLI searches the clones on this PC and says what it skipped.
`conflict`: offer `--rebase`. Exit 5 (`criteriaNotProven`): end the turn with one question in chat. Test first,
`--draft` or `--anyway`? Wait for an explicit choice. Silence or cancellation gives no permission. `dpek doctor` for sign-in.

Rules: read only until the user asks for a change; never push without a yes.

## A clone next to this one
"staat dat in de billing repo?" gives `dpek repos list --filter billing`, `dpek repos clone --name billing-api`, then
`git grep` in `../billing-api`. Reading is free, cloning only what is needed, 0 questions. Local git uses your own tools.
