# Live smoke test before a release

`cli/scripts/live-smoke.mjs` runs the built CLI of a checkout against a test organisation of Azure DevOps, the way a developer
uses it: from the sign-in to a pull request whose description is too long for Azure DevOps. The unit tests answer for the code;
this run answers for the CLI against the real service. A release runs it on the release branch before the version tag, and the
release workflow publishes `latest` only for a commit that passed it (see [Release gate](#release-gate)).

## Run it

From the root of the checkout, after `npm ci` and `npm run build` in `cli/`:

```sh
node cli/scripts/live-smoke.mjs ferron-test test-project
node cli/scripts/live-smoke.mjs ferron-test test-project --report-status   # on the release branch, before the tag
```

- `<organisation> <project>`: the test organisation and project (here the synthetic `ferron-test` / `test-project`). Both are
  required: the repository names no organisation, so a run never lands somewhere by default.
- `--repo <name>`: the repository to clone; default the repository named like the project.
- `--keep`: keep the temp folder afterwards (the clone and the CLI's homes, its sign-in cache included); remove it when done.
- `--report-status`: the GitHub commit status `live-smoke` for `git rev-parse HEAD`, through `gh api`. Before anything is
  made it refuses a checkout with changes or untracked files (the status names one commit), checks that `gh` sees that
  commit on the GitHub origin (so push the release branch first), builds `cli/dist` from the files of the checkout, and
  posts `pending`, which proves the right to post. After the run it posts `success` or `failure` with the counts; a run
  that stops before that leaves `pending`, which the release gate refuses. The build uses `cli/node_modules` as installed:
  run `npm ci` first, so it matches `package-lock.json`.

Needs: a sign-in the organisation accepts (`az login` with an account of its tenant, or `DPEK_ADO_PAT`), `git`, and for
`--report-status` `gh` signed in with the right to post statuses. The working directory does not matter: the script clones
its own copy.

Every CLI call runs `node cli/dist/cli.js` with every home in a temp folder (`DPEK_HOME`, `DPEK_CONFIG_HOME`, the `XDG_*`
folders, `OPENCODE_CONFIG_DIR`, `CODEX_HOME`, `COPILOT_HOME`, `CLAUDE_CONFIG_DIR`, `DPEK_LEARN_HOME`), no usual clone folders
(`DPEK_COMMON_ROOTS`) and without the agent markers and `DPEK_*` settings of the shell. Your own settings, skills, clones and
sign-in cache never change the run, and the run never changes them; `az` keeps its own sign-in.

## What it checks

One `PASS` or `FAIL` line per scenario; a scenario whose input an earlier one did not make says `not run`. A sign-in the
organisation refuses stops the run before anything is made.

| Scenario | Passes when |
|---|---|
| `doctor` | the auth line says the organisation accepts the sign-in |
| `repos clone` | the repository is cloned into the temp folder (a clone already on this PC is never used) |
| `story create` | a body with Dutch headings fills every section; the criteria come back as written (`story show`) |
| `story start --branch` | exactly the branch it was given is made and checked out |
| `commit --push` | only the change is committed and pushed; a new `.env` and `pr.md` are named as left out |
| `pr create` | the pull request is created and its criteria count matches the story |
| `pr show`, `pr checks` | the pull request is read by its number, and found from the branch without `--pr` |
| `pr update` (twice) | a section over 4000 characters: every line is in the description or the one overflow comment |
| `status --json` | `signedIn` is true and the pull request is found |
| `--help` | a few subcommands print their usage |

Exit 0 only when every scenario passed and the cleanup is complete; 2 for a wrong call (nothing ran).

## What it creates and removes

Every object carries the run prefix `live-smoke-<random>` and is recorded the moment it is made:

- a work item `<prefix> rooktest`;
- a branch `feature/<work item>-<prefix>` with one commit (`live-smoke/<prefix>.md`);
- a pull request from that branch, with an overflow comment.

The cleanup runs after every scenario, passed or failed, and reports each step as a `cleanup:` line: the pull request is
abandoned (one whose answer was lost is found by the branch of the run), the branch is deleted (`dpek repo branch delete`;
also the branch `story start` says it pushed when that is another name with the run prefix), and the work item goes to the
recycle bin (`dpek workitem delete --override`, only when its title has the run prefix; one whose `story create` answer
was lost is found by its title with `dpek story search`). An object that does not match what was recorded and the prefix is
never touched; it is named as a `cleanup: FAIL` line and the run fails, as does a part of the cleanup that cannot finish. An
abandoned pull request stays in Azure DevOps (it cannot be deleted). Then the temp folder goes, unless `--keep`.

A Ctrl+C (or SIGTERM, a closed terminal) ends the CLI call that runs, skips the scenarios that are left and runs the cleanup.
A second Ctrl+C, or one during the cleanup, stops at once: the run then says the run prefix to look for in the organisation
(it is also on the first output line) and removes the temp folder. A call that hangs is stopped after 5 minutes.

## Release gate

`.github/workflows/release.yml` runs `cli/scripts/check-live-smoke.mjs` for a version tag before the publish job installs
anything. It passes when the tagged commit has the status `live-smoke` `success`, or when the release branch head the tagged
merge commit merged (its second parent) has it and both commits hold the same files. Otherwise the job fails with one line:
run the live smoke with `--report-status` on the release branch head (or on the tagged commit itself, for example when main
had commits the release branch did not, or the branch is gone), then run the failed job again. `next` (from a PC with `--tag next`) is not gated. The release from a PC
(`cli/scripts/release-local.mjs`, [release-local.md](release-local.md)) reads the same status for the commit it releases.
The gate script always runs (also when started through a link), so it cannot pass without reading the status; which status
counts is in `cli/scripts/live-smoke-status.mjs`. A commit status can be posted by anyone with write access to the
repository, the same people who can push a tag; the token of `ci.yml` is read-only, so test code in a pull request cannot
post it.
