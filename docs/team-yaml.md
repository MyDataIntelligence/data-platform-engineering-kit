# team.yaml

`team.yaml` holds everything the CLI needs to know about one team. It lives in the team repository at
`.agents/skills/_shared/references/team.yaml` and is created by `dpek team setup` and `dpek init` (proposed as a pull
request, never overwriting an existing file). The generic pack never contains team knowledge.

## Guided setup

| Command | What it does |
|---|---|
| `dpek team setup [--refresh] [--json]` | Detects what it can (git remote, `origin/HEAD`, branch names, work item states, branch policies, PR template; Fabric workspaces only with a token at hand), writes a commented proposal when there is no `team.yaml`, and lists only the questions it cannot answer (at most five), each with its `dpek team set` command. |
| `dpek team set <key> <value>` | Changes one key (`workItems.states.active`, `repositories[0].releaseBranches`, ...), keeps comments and order, refuses a change that breaks the schema and any secret. Lists are comma-separated. |
| `dpek team show [--missing] [--json]` | The value dpek uses per key and its source: `team.yaml`, `detected` (sure or guess, and from where) or `default`. |
| `dpek team show --json [--no-detect] [--repo <r>] [--refresh]` | The Team settings page in one read: which team.yaml applies (the team repository or the repository's own file, its commit), every key per repository with its group and one-line explanation from the schema, the values that differ per repository, the templates with their path and where dpek looked. `--no-detect` skips the detection of `values`/`questions`. |
| `dpek team validate [--file f] [--json]` | YAML errors, unknown keys (with the closest key) and wrong values (`mergeMyBranchFirst: ja`) as errors with line and fix; a template path to a missing file and a missing required key as warnings. `--schema` prints every key with its explanation (for an editor's key help). |
| `dpek team preview --template pr\|story\|bug\|commit [--repo r]` | The template filled with the real data of this branch, through the same code that writes the real thing (`pr create --dry-run`, the story, the commit format), and where each value came from. Nothing is created. |
| `dpek team edit [--template k] [--content-file f --branch feature/... [--title t]]` | Where the file lives; with `--content-file` one commit on a new feature branch and a pull request in the team repository (the repository browser's save), never on main; a team.yaml with errors is refused first. |
| `dpek team init --from-pack [--repo r]` / `--team-repo <project>/<repo>\|<folder> [--everywhere]` | Team pack as a pull request in that repository (`dpek init`), or point this set (or every repository) to the team repository: repositories without their own team.yaml then use its file. The file is read once through the API and kept in the config folder (`team-source.json`, `team-copy/`), read again after 10 minutes or with `team show --refresh`. |

A command that needs a key `team.yaml` leaves open uses a sure detection silently. When it can only guess (two
InProgress states, for example) it stops before it creates or changes anything, with exit code 3 and one line:
`missing team setting workItems.states.active (found: Doing, Review): ask the user, then run: dpek team set workItems.states.active "<value>"`.
Detections are cached for a day in the dpek home (`team-detect.json`); a key that is in `team.yaml` costs no detection at all.

Where a branch goes, in this order: `--target` (for a new branch `--from` or `--base`) of the call; the `branches.targets`
pattern that fits the branch name; `repositories[].defaultTarget`. A branch that has an open pull request goes where that
pull request goes (dpek remembers its target per clone, so `dpek goal suggest`, `dpek resume` and the prompt of a story
run name it without a call). Without any of these, `dpek pr create` and
`dpek branch update` target the branch the feature branch was cut from (local git only, no fetch): of `origin/HEAD`,
`staging` when the clone has it, the protected branches and what the upstream and reflogs name, the one whose merge-base is
closest to HEAD. The result line says
`target: <branch> (derived from the branch point)`. A tie or no shared history stops with exit code 3 and the
`dpek team set repositories[0].defaultTarget` line; `--target` overrules it for one call. `dpek team set` also works
before there is a `team.yaml`: it writes the proposal first.

A NEW branch (`dpek story start`, `dpek worktree open|add`, `dpek branch switch`) without a configured target starts
from: the target of the other repositories of its set; the base the set file records; `staging` when origin has that
branch (a team with a staging branch works feature -> staging, whatever origin's default branch is); origin's default
branch; `main`. The same rule (`cli/src/lib/target.ts`) is the fallback everywhere a target is needed, and the VS Code bar
uses the same order.

The documented schema is [`skills/_shared/references/team.schema.yaml`](../skills/_shared/references/team.schema.yaml).
Templates are separate files next to it (stories, commits) or in the repo (`.azuredevops/pull_request_template.md`).

## Synthetic example

```yaml
version: 1                                                      # schema version
language: nl                                                    # language of stories, PR text and comments

azureDevOps:                                                    # where the CLI talks to
  organization: ferron-test                                     # Azure DevOps organization
  project: test-project                                         # Azure DevOps project

repositories:                                                   # repositories of this team
  - name: test-project                                          # repository name in Azure DevOps
    aliases: [tp]                                               # short names people may say
    defaultTarget: main                                         # branch a new PR targets
    releaseBranches: ["release/*"]                              # release branch patterns

pullRequest:                                                    # pull request settings
  template: .azuredevops/pull_request_template.md               # PR template path
  title: "{storyId}: {storyTitle}"                              # PR title pattern
  language: en                                                  # the language of the PR text dpek writes (release metadata, Changes/Tests lines, Fixed errors); default en, also for a Dutch team
  emptySection: "Niet van toepassing"                           # text for an empty template section
  criteriaInDescription: true                                   # optional, default true: the story's acceptance criteria as a table in the PR description, with the neutral count "N/M proven" on top. false keeps both out of every PR and takes them out of an older PR on its next update. For one PC: the same key in `<config home>/settings.json` (`{"pullRequest": {"criteriaInDescription": false}}`); for one PR: `dpek pr update --no-criteria`
  tldr: true                                                    # optional, default true: a TL;DR block on top of every PR description dpek writes: written for the reader of the pull request: one sentence with the result (the first sentence of the summary, else the title), and below it whether it was tested, as far as dpek has a fact for that (the integration test recorded with `dpek pr tests add`, the story's criteria), never unit tests or lint. It says nothing of the pipeline and never "ready to merge": the pull request shows its own checks, and the answer of the dpek commands tells the author. Every dpek write of the description keeps it fresh (`pr checks`, `wait` and `pipeline follow` too when the pull request got a new commit since the integration test ran); by hand: `dpek pr tldr`. Its language is `pullRequest.language` (English unless that is set, also for a team with `language: nl`: the criteria table follows `language`, the block the pull request). false keeps it out of every PR and takes it out of an older PR on its next update. For one PC: the same key in `<config home>/settings.json` (`{"pullRequest": {"tldr": false}}`)
  draftUntilCriteriaProven: false                               # true makes `dpek pr create`, `dpek commit --pr` and browse PR creation stop on unproven criteria (exit 5, test first or choose --draft or --anyway). A failed story read stops verification. By default the answer names open criteria and the PR text shows only the count.
  actionSections: ["Acties voor gebruikers"]                    # optional: template headings listing what readers must do after the merge; `dpek pr create/update` refuses vague text there (files, fields old -> new, how to check); --as-is skips the check. Headings like "Required user actions", "Migration", "Breaking changes", "Acties", "Handmatige stappen" count without this key
  titleReleaseLevel:                                            # optional: the release level in the title of a release PR ("[Release minor] Daily export"); `dpek pr create/update/fill` add it when missing, never overwrite one
    enabled: true                                               # on by default; switch off: dpek team set pullRequest.titleReleaseLevel.enabled false
    format: "[Release {level}] {title}"                         # {level} one of levels, {title} the rest of the title
    levels: [major, minor, patch]                               # allowed levels; a PR-validation script that lists them wins
    targetBranches: ["staging"]                                 # globs of target branches; empty: only a release PR, from defaultTarget (staging -> main) or a releaseBranches branch
    levelPerChangeType:                                         # change type -> level over the default (feature: minor; bugfix, hotfix, config and other technical types: patch; major only on a breaking change)
      config: minor
  userImpact:                                                   # optional: lets `dpek pr impact` give the facts for the actions section
    audience: "developers who write job YAML for this platform"   # who the section is for
    contractPaths: ["schema/*.yaml", "templates/**"]              # globs of the public contract: a change here touches users
    userFiles:                                                  # where users keep their files; other repositories are searched only when cloned locally (entry path or a sibling folder)
      - repository: jobs-repo
        paths: ["jobs/*.yaml"]

workItems:                                                      # work item settings
  storyType: User Story                                         # work item type of a story; without it, the story type of the project's process (read once a day; story create asks when the process has two)
  storyTemplate: .agents/skills/_shared/assets/story-template.md# story template path
  # storyTemplate: nu-straks                                   # instead: the nu-straks build-up for the whole team (docs/story-nu-straks.md); one PC: dpek story build-up nu-straks
  # storyLimits: { sentence: 200, approach: 1500 }            # optional: the most characters per part of a nu-straks story (docs/story-nu-straks.md)
  # definitionOfDone: ["Integratietest geslaagd", "..."]     # optional: the team's Definition of Done, written into the DoD field of every new nu-straks story
  templates:                                                    # optional: Bug and Task templates for `dpek workitem create`
    Bug: .agents/skills/_shared/assets/bug-template.md
    Task: .agents/skills/_shared/assets/task-template.md

branches:                                                       # branch rules
  feature: "feature/{storyId}-{slug}"                           # feature branch pattern
  targets:                                                      # optional: where a branch goes by its name; the first pattern that fits wins
    "feature/*": staging                                        # a feature branch starts from staging and its PR goes there
    "hotfix/*": main                                            # a hotfix branch starts from main and its PR goes there
  protected: [main, "release/*"]                                # branches the CLI never commits on or pushes to; left out: main, master and a default branch named main, master or staging

cherryPick:                                                     # cherry-pick settings
  groups:                                                       # named sets of target branches
    supported: ["release/1.2", "release/1.3"]                   # group usable as --to supported

pipelines:                                                      # pipelines to follow
  - repository: test-project                                    # repository the pipeline belongs to
    name: test-project-ci                                       # pipeline name
    required: true                                              # a red run blocks the PR
```

## Fields

| Key | Meaning |
|---|---|
| `language` | Language of generated stories, PR text and comments. |
| `azureDevOps` | Organization and project the CLI talks to. |
| `repositories[]` | Repository name, spoken aliases, default PR target and release branch patterns. |
| `pullRequest` | PR template path, title pattern and the text for empty sections. |
| `workItems` | Story type, story template (or the [nu-straks build-up](story-nu-straks.md) and its `storyLimits`) and the states `dpek story start` (`states.active`, default Active) and `dpek story finish` (`states.finished`, default Done) set. |
| `branches` | Feature branch pattern and protected branches. |
| `branches.protected` | The branches `dpek commit` (also with `--push`), the push of `dpek pr create`, `dpek branch update`, `dpek cherry-pick --direct`, `dpek crossrepo test-resources` and `dpek browse push` never commit on, push to or force-update; in a pattern `*` is any text within one part of the name, `**` also across `/`. Left out of team.yaml: `main`, `master`, and the branch `origin/HEAD` names when that is `main`, `master` or `staging` (a default branch `develop` is not protected unless the list names it). Set, the list decides alone: `[main, "release/*"]` protects only those, an empty list protects none (`dpek team set branches.protected "[]"`). On a protected branch the refusal is one line with the way on: a new branch from there (`git switch -c feature/<topic>`; the changes come along, and `dpek story start --id <id>` links a `feature/<id>-<topic>` to its story), then the same command again. `dpek pr create` on a protected branch goes when there is nothing to push (a release pull request from `staging`). `dpek browse push` (no clone) also keeps `main`, `master`, `staging`, `develop` and the remote's default branch protected whatever the list says. |
| `branches.allowedPrefixes` | The only prefixes of the branches dpek makes in the team's repositories: story and fix branches, port and cherry-pick branches, team-pack and team-rule PRs. Default `[feature/, hotfix/, release/]`. A port or cherry-pick branch is `feature/...`, or the type of its source branch (`hotfix/` stays `hotfix/`); never `port/`, `cherry-pick/`, `bugfix/`, `chore/` or `dpek/`. `dpek doctor` reports a `branches.feature` or `branches.bugfix` pattern outside the list. |
| `branches.targets` | Where a branch goes by its name, for a team whose branch types go to different branches: a map of pattern to target, such as `"feature/*": staging` and `"hotfix/*": main`. In a pattern `*` is any text; the first pattern that fits (in file order) wins. It goes before `repositories[].defaultTarget` and holds for every repository of the team. It is the target of the pull request (`dpek pr create`, `dpek commit --pr`), what `dpek branch update` merges in, and the base of a new branch (`dpek worktree open --branch <new>`, `dpek worktree create`, `dpek story start`): a new `feature/x` starts from `staging`, a new `hotfix/x` from `main`. A branch that was cut from another branch than its target still gets its pull request, with one `note:` line that says so. `--target`, `--from` and `--base` win for one call. One rule: `dpek team set "branches.targets.feature/*" staging`; all at once: `dpek team set branches.targets '{"feature/*": staging, "hotfix/*": main}'`. |
| `cherryPick.groups` | Named sets of target branches for `dpek cherry-pick --to <group>`. |
| `pipelines` | Pipelines to follow per repository. |
| `guidelines` | Optional list of repository files (for example `docs/CONTRIBUTING.md`) the generic skills tell the agent to read first; `dpek doctor` checks they exist. As a map: `files`, `linters`, and the error handling, logging and reuse standard below. |
| `guidelines.files` | A path, or `{ path, applyTo }`: then the file counts only for the files its globs fit (`**/*.sql`). |
| `guidelines.logging` | The team's shared logger: `sharedLoggerModule` (repo path), `sharedLoggerImport` (the import line), `getLoggerCall` (the line that gives a module its logger), `configureInEntrypoint` (the configure call, only under `if __name__ == "__main__"`), `debugFlagEnvVar` (the variable that turns debug on), `payloadsOnlyAtDebug`, `keepPrintStyleInPrintFiles` (default true: a file that already prints everywhere keeps its style), `levels` (what debug, info, warning and error are for), `printAllowedIn` (globs where `print()` is fine). Left empty, dpek finds the repository's own `*log*.py` module, the import and logger lines the other files use, its configure function and its debug variable. |
| `guidelines.errors.messageLanguage` | Default `followFile`: error messages in the language the file already uses (a new file: the code around it); or `nl`, `en`. |
| `guidelines.errors.messageStyle` | How an error message or error log reads. Default: what went wrong (with the value) and what to change (file, key or parameter, a valid example). |
| `guidelines.reuse.preferExistingFiles` | Default `true`: extend an existing file or function first; a new file only when nothing fits, or for a rename. |

Where the rules come from: `AGENTS.md` (nearest first), `CLAUDE.md`, `.github/copilot-instructions.md`, every
`.github/instructions/*.instructions.md` whose `applyTo` fits (globs as in VS Code: `scripts/**/*.py` also fits `scripts/x.py`,
`{a,b}` works), and the files it links to, one level deep, like Copilot reads them (an `AGENTS.md` link only into
`.github/guidelines/`). Of a linked guideline only its `## Rules` section counts when it has one; an indented continuation line
belongs to its rule. About 1500 tokens at most: each source keeps its first rules and names how many more it has.
A rule may carry a check: `<!-- check: forbid "##vso\[" in scripts/**/*.py except scripts/ado.py -->` (or `require`: the
whole new file must match; or `name`: the file name of a new file must match, e.g. `name "^(create|check)_" in scripts/*.py`);
`dpek guidelines check` then reports the changed lines (and new files) that break it as violations with exit 1, as `dpek commit`
refuses them; a `require` an existing file misses stays a note, and so does a builtin check that needs the logger module dpek
found (the commit knows only the module team.yaml names). `dpek guidelines lint` (and `dpek doctor`) names what
keeps rules from the agent: an `applyTo` that fits no file, a dead link, no `## Rules`, a rule over several lines, rules in a
table, a guideline over about 600 words.

### Guidelines that ship with dpek (`guidelines.builtin`)

dpek carries a generic guidelines set: python, structure (a small change, a script per task, generic shared functions; it applies also next to a repository's own Python guideline), logging, testing, azure-pipelines-yaml, yaml-configs, config-schemas,
integration-tests and pull-requests. It names no files, modules or teams. It is on in the team.yaml that `dpek init` writes and in a repository without
team.yaml; a team.yaml from before the set existed (no `guidelines.builtin`) keeps it off, and `dpek doctor` says once how
to switch it on:

```yaml
guidelines:
  builtin:
    enabled: true         # false switches the set off
    topics: []            # empty: every topic; or pick, e.g. [python, logging, testing]
    names:                # optional
      jsonHelper: "`read_json` (src/shared/json_tools.py)"
      jsonHelperModule: src/shared/json_tools.py
```

- On, `dpek guidelines show` and `check` (and so every subagent contract) add the topics whose files are changed; a guideline
  linked or configured in the repository with the same topic name (`.github/guidelines/python.md`) wins on the files
  it covers. A file with no active reference does not switch off the built-in topic. `show` says which source applies.
- `show` keeps the overview short. `--full` gives longer explanations. The display limit never removes a check from
  `guidelines check` or `commit`. For a rule inside a scoped file, both the source scope and the check's own file
  patterns must match.
- A rule names a thing with the team's value from `names`, else in general words ("the repository's shared JSON helper"). A
  check marker that needs a name the team did not give is left out; the logger module comes from `guidelines.logging` or is
  found in the repository. Every name is explained in the schema (`dpek team show` shows them).
- With `linters: [ruff]` the check runs Ruff with the set's extra rules (banned `logging.basicConfig` outside the logger
  module, HTTP only through `names.httpClient`, a timeout on every request, no f-strings in log calls) through a temporary
  config that extends the repository's own; findings count only on the changed lines, and nothing is written in the repository.

`dpek guidelines show` always adds these rules (the defaults where team.yaml is silent), so every agent and every subagent
contract gets them without the user asking. `dpek guidelines check` lists deviations on the changed lines as notes, never as
a failure: `print()` or an own logging setup beside the team logger, a `raise` or error log that says what broke but not what
to do, and a new file next to a file with a similar name in the same folder.

Check the file with `dpek doctor`. Change it through a pull request (see [onboarding](onboarding.md)).

## Tests of the changed files (optional)

```yaml
tests:
  command: "python -m pytest {tests}" # {tests} becomes the quoted test files; default python -m pytest for .py (puts the repo root on sys.path, so top-level packages import), npx vitest run for JS/TS
  map:                             # rules for code the name/import heuristics do not match
    - source: "etl/**"             # changed files matching these globs (a string or a list)
      tests: "tests/etl/**"        # run the repository files matching these globs
```

`dpek test changed [--base <branch>] [--run]` lists the tests that belong to what the branch changed (committed since the merge base with the target,
uncommitted and untracked files) and with `--run` runs only those. Without `tests:` it uses the defaults: for Python `test_<module>.py`, `<module>_test.py` and test
files that import the module; for JS/TS `<name>.test.ts`, `<name>.spec.ts` and specs that import the file; a changed test file runs itself. Code without a test is
listed, docs and config are ignored, and it never falls back to the whole suite: the pipeline runs that.

For shorter agent conversations, `dpek test changed --run --brief` replaces repeated pass lines from unittest, pytest, Vitest and Go with a count.
The selection, command, summary, skips and warnings stay visible. A failed command keeps its full output. The CLI uses the original
output to record results. JSON and background logs are unchanged. Omit `--brief` for per-test progress.

Use `dpek test changed --run --brief --require-pass` before a dependent local step with `&&`.
It waits in the foreground and selects branch changes, respecting `--base`. Every selected command
must finish successfully with a recognized summary and at least one passing test. A partial selection,
an active background run or no verifiable result stops the chain. Check the message, resolve the issue
and try again. A runner may report skipped tests alongside passing tests. Inspect those skips separately.
An earlier complete pass can be reused for the same selection and working tree. A successful test
does not authorize a commit, push or PR. Keep publication separate.

Which Python a run uses (also a `tests.command` that starts with `python`, `pytest` or `ruff`, the background run and Ruff): the virtual
environment `.venv` or `venv` of the folder itself, else of the main checkout of that worktree, else of the source clone the worktree set
names for the repository (first on `PATH`, `VIRTUAL_ENV` set; a borrowed one gets the worktree's own code first on `PYTHONPATH`); without
one, `uv run --project <root>` when the repository has a `uv.lock` and `uv` is on the `PATH`; else the Python on the `PATH`. One line says
which: `python: <path> (the venv of <clone>; ...)`. A missing module without a virtual environment names the folders that were looked in and
the fix (`python -m venv .venv` in the main clone, or `uv sync`).

### Tests on push

When the repository's pre-push hook runs tests through the pre-commit framework (a hook in `.pre-commit-config.yaml` with
`stages: [pre-push]`, or no stages, whose id, name or entry starts a test runner), `dpek commit --push` first runs only the tests
of the changed files itself (as `dpek test changed --run`), then pushes with `SKIP=<those hook ids>`: lint, secrets and format
hooks still run, and one line says how many test files ran and that the whole suite runs in CI. Failing tests stop the push
before the hook starts. The same work that passed already is not run again. A plain hook script that runs tests is left alone
(one note).

A team that wants the same without dpek can let its own hook run only the changed tests. Two examples for
`.pre-commit-config.yaml` (pick one):

```yaml
repos:
  - repo: local
    hooks:
      # pre-commit passes the files changed in the pushed commits; only changed test files run
      - id: pytest-changed
        name: tests of the changed test files
        entry: python -m pytest
        language: system
        files: ^tests/.*test_[^/]*\.py$
        stages: [pre-push]
      # or: the tests that belong to the changed code too (needs dpek on the PC)
      - id: dpek-tests-changed
        name: tests of the changed files
        entry: dpek test changed --run
        language: system
        pass_filenames: false
        stages: [pre-push]
```

## Preflight: the deploy job on your PC (optional)

```yaml
preflight:
  source: { repository: shared-templates, ref: main }   # holds the pipeline YAML and the scripts; default: this repository
  job: cicd/deploy.yaml            # the YAML whose steps preflight runs
  watch: ["jobs/**", "ddl/**"]     # the files this is about
  parameters: { workspaceName: "DEV-test-project {branchName}" }   # ${{ parameters.x }}; placeholders {repo} {branch} {branchName} {head} {lastPushed} {workspace} {workspaceId} {sources} {work} {source}
  variables: { ENVIRONMENT: dev }  # $(X) values preflight cannot work out
  tokens: { ACCESS_TOKEN: fabric, ONELAKE_STORAGE_TOKEN: onelake, SQL_ACCESS_TOKEN: sql }   # only read and apply steps get them
  steps:
    local: [Validate configs]      # no network, no token (default level)
    read: [Get workspace ids]      # with --plan and --apply
    apply: [Publish items]         # with --apply only
    skip: []                       # known, never run here
  apply:
    refuseWorkspaces: []           # globs --apply refuses
    destructive: [{ step: Get workspace ids, pattern: "DROP" }]   # that step's output matches: --apply needs --yes
```

Also `python`, `shell` (bash | cmd | pwsh), `setup` (commands run in the source checkout, once per commit of it and of its dependency files) and `cd.pipeline` (--apply waits while it runs on
the branch). `dpek preflight [--plan | --apply [--yes]] [--step "<name>"] [--dry-run] [--json]` runs the listed steps of the job in a snapshot of the working tree; a step in no list
never runs. `dpek preflight steps --job <path> [--source <repo>]` lists every step with its kind and works without the block. Details: [preflight.md](preflight.md).

## After a pull request is created (optional)

```yaml
pullRequest:
  afterCreate:
    storyState: Review      # the linked story moves to this state
    autoComplete: true      # auto-complete when the target branch has a blocking policy; never bypasses a policy
```

`dpek pr create` does this right after a NEW pull request exists (not when it only updates one). A failure never undoes the PR, it is reported on the result line
("story state not set: ..." lists the states of the process). Without a blocking policy on the target branch auto-complete is not requested, because Azure DevOps would
merge the PR at once.

## PR helpers: detail comment and test evidence

When dpek detects an agent, creating or updating a PR requires separate permission to post a comment. If the description would require a separate comment, shorten your new text and retry, keeping existing sections and proof. If the user already requested the extra comment, pass `--yes-comment` on that command. The same choice applies to `pr comment` and `pr tests add --details-file`. A normal test row needs no comment. Direct terminal use keeps its existing behavior. If a batch fails, inspect the affected PRs before retrying. A saved batch cannot reuse approval for a separate comment.

This option records a decision for the command. It cannot verify who approved it. For a client without a known marker, set `DPEK_AGENT=<name>` in its agent terminal profile. See [agent detection and terminal approvals](agents.md). If a write already succeeded, check its link and resume at the failed step.

- `dpek pr comment [--pr N] --title "<what>" (--text <markdown>|--body-file f) [--closed] [--link-section <section>]` posts a detail comment as a thread (`--closed`: already resolved) and adds
  `Details: [<title>](<PR url>?_a=overview&discussionId=<thread>)` to the section, so long output stays out of the description.
- `dpek pr tests add [--pr N] --from-run <build> | --from-robot <build> | --from-fabric-job <workspace>/<item>/<job> [--name <n>]` adds one row to the test table of the PR from the REAL run: name, result
  (pass, fail or partial, from the run, with the test counts when Azure DevOps has them), link and duration. The template's placeholder row and the "Not run yet." line make room for it; the same run is
  refreshed, never duplicated; a run that is still going is refused.

## Data before/after in the PR (optional)

```yaml
dataChecks:
  item: lh_orders              # Lakehouse or Warehouse that exists in both workspaces
  itemType: Lakehouse          # Lakehouse (default) or Warehouse
  baseline: DEV-shared         # optional; default: the workspace of the PR's target branch, else the dev workspace
  feature: DEV-anna            # optional; default: the workspace whose fabric.workspaces branches match the source branch
  maxParallelQueries: 15       # optional; queries at the same time (both workspaces together), throttling (429/430) is retried
  tables:
    - name: gold.orders
      count: true
      nulls: [customer_id]
      sums: [amount]
      distinct: [customer_id]
      sql: ""                  # optional custom SELECT (one row, every column a metric)
```

`dpek pr data-diff [--pr N] [--write] [--baseline W] [--feature W] [--json]` runs the same read-only checks in the baseline and the feature workspace and prints a before/after table with deltas
and a one-line verdict. Every table is measured in both workspaces at the same time, at most `dataChecks.maxParallelQueries` (default 15) queries together; a throttled query is asked again. Identifiers are validated (plain letters, digits, underscore), a custom SELECT goes through the same read-only guard as `dpek fabric sql`. It reads through the SQL endpoint
(`fabric sql`) and falls back to Livy (Spark SQL in the Lakehouse), and says which one it used. ACC and PRD workspaces are refused. `--write` replaces the PR section "Data before/after"
("Data vóór/na" for a Dutch team, or `dataChecks.section`) with the table, like Changes it is code-owned.

## Release plan between environments (optional)

```yaml
fabric:
  deploymentPipeline: orders-pipe    # optional: the Fabric deployment pipeline to compare (stage items); without it the plan is git only
  environments:
    DEV:
      branch: develop                # git branch that holds the environment
      stage: Development             # deployment pipeline stage name or order (default: the environment name)
    ACC:
      branch: staging
      stage: Acceptance
```

`dpek release plan --from DEV --to ACC [--target <branch>] [--also-cherry-pick-to <branch>] [--out plan.yaml] [--notes-out notes.md] [--json]` is read only. Git (`origin/<ACC branch>..origin/<DEV branch>`, first-parent commits)
says which Fabric items changed (git-integration folders `<name>.<Type>/`) and through which pull requests and stories (the Azure DevOps merge-commit query, with "Merged PR n" in the message as the fallback).
The deployment pipeline stage items say which items are new (only in the from stage) or deleted (only in the to stage). The result lists per item the status, PRs and stories, the cherry-pick list in merge order,
and release notes in the team language; `--out` writes a plan that `dpek release run --plan-file` can execute (default target: the to-environment's branch). Deploying stays the guarded `dpek fabric deployment deploy`.

### Which commit runs in a CD-filled workspace (optional)

```yaml
fabric:
  environments:
    TST:
      branch: staging                  # the branch the CD pipeline deploys to this environment
      workspace: "Fabric {repo} test"  # workspace display name; {repo} is the repository name
      deployedBy:
        pipeline: cd_pipeline          # the CD pipeline definition in Azure DevOps (name or id)
        stage: DeployTestEnvironment   # the stage that deploys this environment
```

`dpek fabric deployed --workspace W` (or `--env TST`) and `dpek fabric failures --workspace W --since-green` read these keys: the deployed
commit is the run of `deployedBy.pipeline` on `refs/heads/<branch>` whose stage `deployedBy.stage` succeeded last. See [since-green.md](since-green.md).

## Fabric and Robot (optional)

```yaml
fabric:                                  # optional: every workspace you can access works without this section
  workspaces:                            # optional shortcuts and branch rules (also fixes the environment of a workspace)
    - name: DEV-test-project             # workspace display name
      environment: dev                   # dev | feature | test | acc | prd; acc and prd are never run by the CLI
      branches: ["feature/*"]            # branch patterns whose changes are tested in this workspace
    - name: DEV-shared                   # a second dev workspace for the same branches
      environment: dev                   # same rules as above
      branches: ["feature/*"]            # a branch matching several workspaces is run in each of them
    - name: ACC-test-project             # a workspace the developer runs by hand
      environment: acc                   # refused by `dpek fabric run` unless --allow-env acc
  neverTouchWorkspaces: [orchestration-prd-test]  # dpek and agents never run, write, delete or read anything here
  workspaceGroups:                       # named sets of workspaces for `dpek fabric run --workspaces <name>`
    devs: [DEV-test-project, DEV-shared] # group name and the workspace names in it
    ci:                                  # object form: the same group with a service principal
      workspaces: [DEV-test-project]     # the workspace names in the group
      servicePrincipal: ci-runner        # name of a service principal registered on the user machine (secret never here)
  sqlRoute: auto                         # auto | livy | endpoint: how `dpek fabric sql` reads lakehouse data (livy: never the SQL endpoint)
  branchWorkspacePrefixes: [team data]   # prefixes of per-branch workspaces "<prefix> <branch label>" (`dpek fabric branch-workspace`, `failures`, Fabric Workbench)

robot:                                   # Robot integration tests for `dpek robot`
  pipeline: test-project-robot           # Azure DevOps pipeline that runs the Robot suites
  defaultTarget: feature                 # target used when `dpek robot run` has no --on
  targets:                               # named places to run Robot
    feature:                             # name to say: "draai Robot op feature"
      branch: integration                # branch the pipeline runs on
      mergeMyBranchFirst: true           # true: merge my current branch into this branch and push it, then run
      mustAlreadyContain: [staging]      # branches that must already be merged into it; merged in first when behind
    staging:                             # name to say: "test op staging"
      branch: staging                    # branch the pipeline runs on
      mergeMyBranchFirst: false          # false: run the branch as it is, merge nothing
  suites:                                # Robot suites, one per flow
    - name: orders                       # suite name, passed to the pipeline as parameter `suite`
      paths: ["src/flows/orders/**"]     # path patterns of the flow this suite covers
      tests: ["tests/robot/orders/**"]   # path patterns of this suite's Robot files
```

| Key | Meaning |
|---|---|
| `fabric.workspaces[]` | Optional. Name, optional id, `environment` and optional `branches` patterns (the default workspace of a branch). Without an entry, any workspace the signed-in user can access is used by name or id, and its environment is read from the name (`acc`, `acceptance`, `prd`, `prod`, `production` mark ACC and PRD). Writes and runs are refused in `acc` and `prd` (and `test` when listed) unless `--allow-env` names that environment. |
| `fabric.workspaces[].servicePrincipal` | Optional name of a service principal registered on the user's machine (`dpek fabric auth sp add`). Only the name lives here; tenant, client id and secret are in the user config and credential store. `--sp` and the environment variables still win. |
| `fabric.livyKeepWarmSeconds` | Optional, default 120. Starting a Spark session is most of a Livy query (about 30 of 38 seconds): after a statement dpek keeps the session of that lakehouse open this long, and the next `fabric sql` or `livy run` on it starts at once. A detached `dpek fabric livy reap` closes it when it has been idle that long, and always after an hour. 0 closes every session right away. One PC: `DPEK_LIVY_KEEP_WARM_SECONDS`. Several queries in one call (`--query A --query B`) share one session; the PR data diff uses one call per workspace. |
| `fabric.maxParallelSpark` | Optional, default 6. `dpek fabric run --item A --item B ... --wait` starts pipelines all at once and Spark items (notebooks) at most this many at a time; a start the capacity refuses (430) waits in the queue instead of failing. When the capacity cannot run that many, the queue absorbs it; a small or trial capacity may set a lower number. |
| `fabric.refreshSqlEndpointAfterCopy` | Optional, default true. After a completed Copy job or pipeline with a Copy activity (`dpek fabric run`), dpek refreshes the SQL analytics endpoint of every lakehouse it copied into (REST `refreshMetadata`: no Spark, works where port 1433 is closed, also in ACC/PRD, which the output says), so a query sees the new tables and rows. `dpek fabric sql` through the endpoint refreshes first when a Copy job wrote into that lakehouse after the last refresh from this PC. By hand: `dpek fabric sql-endpoint refresh --workspace W --lakehouse L`. Livy reads the Delta tables directly and needs no refresh. |
| `fabric.sqlRoute` | Optional, default `auto`. (`dpek fabric sql` reads, adds and changes data — SELECT, CREATE, INSERT, UPDATE, MERGE, ALTER … ADD — and never removes it: DELETE, DROP, TRUNCATE, INSERT OVERWRITE, CREATE OR REPLACE and ALTER … DROP are always refused; a lakehouse is changed through Livy; a change in ACC/PRD asks first.) How `dpek fabric sql` (and the data diff of a PR) reads data: `endpoint` only the SQL endpoint (TDS, port 1433); `livy` a lakehouse only through Livy (Spark SQL over HTTPS) and the SQL endpoint is never tried, for networks where port 1433 is closed; `auto` the SQL endpoint first and, when it cannot be reached from this PC, the same read-only query through Livy, remembered on that PC for 12 hours. One PC can override it with the environment variable `DPEK_FABRIC_SQL_ROUTE`. A warehouse has no Spark: it needs the SQL endpoint. Reading an ACC or PRD lakehouse through Livy starts a Spark session on its capacity: dpek shows that and runs after the user's yes (`--yes`). `dpek doctor` shows the route in use. |
| `fabric.branchWorkspacePrefixes` | Prefixes of the per-branch workspaces of feature branches: `dpek fabric branch-workspace` (the one rule Fabric Workbench and PyCharm Git ask for "Open Fabric Workspace") and `dpek fabric failures --branch B` look for them ("<prefix> <branch label>", compared without case and punctuation; repository names count as prefixes too). Two workspaces with the same normalised name are ambiguous and give no match. |
| `fabric.neverTouchWorkspaces` | Workspace names or ids where dpek and agents never do anything: no run, no write, no delete and no read, also not with `--override` or `--allow-env`, also not when the developer asks. Every `dpek fabric` command refuses such a workspace before any call, also when it comes in as a link, an abfss or OneLake path or an id; it never appears in a "did you mean", a choice or `dpek fabric workspaces`. An agent never starts, retries or approves an Azure DevOps pipeline that deploys it (as far as `fabric.environments.<ENV>.workspace` and `deployedBy.pipeline` say). `dpek team set fabric.neverTouchWorkspaces "<name or id>, <id>"` sets it and adds an opencode rule that denies shell commands naming it literally (`dpek skills install` does the same). Put the id next to the name: then no workspace list is needed to recognise a call by id. |
| `fabric.workspaceGroups` | Named lists of workspace names. `dpek fabric run --item X --workspaces devs` runs X in every workspace of the group; `--workspace a --workspace b` does the same ad hoc. The result is one table per workspace and a failure in one does not stop the others. `dpek fabric plan` lists every workspace the branch rules match. |
| `robot.pipeline` | Azure DevOps pipeline that `dpek robot run` queues (override with `--pipeline`). |
| `robot.targets` | Named branches to run Robot on. `mergeMyBranchFirst: true` merges the current branch into the target branch (in a temporary worktree, never your checkout) and pushes it before the run; a merge conflict stops the run and pushes nothing. `mustAlreadyContain` lists branches that must be in the target branch first. |
| `robot.defaultTarget` | The target used without `--on`. `dpek robot run --on staging` picks a target by name; an unknown name is taken as a branch that is run as it is. `dpek robot targets` lists them. |
| `robot.integrationBranch`, `robot.integrationBranches[]`, `robot.integrationRequires` | Older form of one merge target (a branch, optionally per repository, and the branches it must already contain). Used when `robot.targets` is absent. |
| `robot.suites[]` | Suite name, `paths` of the flow it covers and `tests` (its Robot files). `dpek robot needed` compares the branch diff with these patterns. |

`dpek robot run --no-merge` skips the merge for one run. Fabric items are found by the git-integration folder convention (`<name>.Notebook/`, `<name>.DataPipeline/`). Fabric auth: `az login` or the environment variable `DPEK_FABRIC_TOKEN`.

## Known errors of the team's work (optional)

`dpek errors` keeps a log of the errors of your WORK on your own PC: a failed pipeline, Fabric job or notebook, a failing Robot, pytest or dbt test. Never an error of dpek itself. The log is written where dpek already shows the failure (`pipeline logs --failed`, `pipeline follow`, `robot logs`, `fabric failures`, `fabric logs --job`, `dbt failures`, `test changed --run`); an error that came by before gets one line under it with the known cause and fix. A fix is written down with `dpek errors learn <id> --cause ... --fix ...`; without an id it is attached only when exactly one error was logged in the last hour on this branch, else dpek lists the last 3 and asks which (exit 3, nothing written).

**No team repository (the default).** When no team repository is set, nothing asks for one. The fixes stay on this PC, and the wiki pages are written from this PC's own errors that have a cause and a fix: after the merge of their pull request, and at once with `dpek errors publish`. The answers say so: "no team repository: the wiki is written from this PC's known errors (a team list: dpek team init --team-repo <project>/<repo>)". `dpek errors approve` then says it is not needed; `dpek errors status` shows the mode. A wiki's own repository (`<name>.wiki`) is refused as a team repository. Everything below about the team repository applies only when one is set.

**Errors of this PC's setup.** A missing module because the worktree has no virtual environment, the system Python, a tool that is not installed or not on the PATH, not signed in, a timeout of the local runner: such an error gets the area `environment` (from its source and the words of its cause and fix, or with `--area environment`). It stays in this PC's list only: never in the "Fixed errors" section of a pull request, the team repository or the wiki, because the pull request did not fix it. A failure that ran on Azure DevOps or Fabric itself (a pipeline, a Fabric job, a notebook) counts as this PC's only when its cause or fix say so in words ("on this PC", "locally", "az login"): a fix that adds an install step to a pipeline file, or names a path, is a fix of the work. `dpek errors learn <id> --area <fabric|cicd|dbt|tests> ...` says it is a fix of the work after all.

| Where | What |
|---|---|
| `<dpek config folder>/errors/<yyyy-mm>.jsonl` | The raw log, one line per error: time, source, repository, branch, story, the error line (secrets removed: also a credential in a URL and a token known by its shape, while a reference to a variable such as `$(SP_SECRET)` stays; a person's own folder is `~`, an e-mail address `(e-mail)`, a package with its version such as `typescript@5.4.5` stays) and its fingerprint (the line without times, run ids, GUIDs, paths, stack line numbers and counts; an HTTP status, an error code, an exit code and the operands of an assertion stay). A file per month; after 90 days a month becomes counts in `summary.json`. |
| `<dpek config folder>/errors/index.json` | One entry per fingerprint: first, last, count and, once written down with `dpek errors learn`, when, cause, fix and links (cleaned the same way; an entry of an older version is cleaned where it is written into a pull request, the team repository or the wiki). A file that is damaged (cut off, edited by hand) is never taken for an empty log: `dpek errors list` names it, and the next write keeps it as `index.json.broken-<time>` next to the new log and says so; the new log starts with the ids, lines and counts of the raw month files (their causes and fixes are in the kept file only). The only file a lookup reads (plus `team-index.json`, the copy of the team's approved errors). An entry an older dpek saved under its old id (every number dropped) is read under the id its own line gives now, also when that error never comes back, and the next write keeps it there (`oldId` keeps the old one, which `dpek errors show`, `learn`, `approve` and `forget` still take). The team's list keeps an old id until that error is published again (`dpek errors approve`, or the publish after the merge of its fix): its entry then gets the new id in the same file. |
| team repository `known-errors/<area>/<name>.md` | One file per approved error (When, Cause, Fix, Seen, Status, Links), with an `INDEX.md` per area, most seen first. Written only by the pull request of `dpek errors approve <id>`. |
| team repository `FAQ.md` | Generated from the approved errors in the same pull request. `dpek errors publish --wiki "/Page"` puts it on an existing wiki page, only when the user asks. |

```yaml
knownErrors:
  folderInTeamRepository: known-errors   # folder with one file per approved error and an INDEX.md per area
  faqFileInTeamRepository: FAQ.md        # the FAQ generated from the approved errors
  wikiProject: test-project              # project of the wiki that gets the FAQ (default: the team repository's project)
  wikiName: test-project.wiki            # name of that wiki (default: the only project wiki of that project)
  wikiPage: /Bekende fouten              # the wiki pages: this page (an overview table) and one page per category below it (Fabric, CICD, dbt, Tests, Bugs), made when missing
```

A fix written down with `dpek errors learn` on a branch goes into that branch's pull request (section "Opgeloste fouten"/"Fixed errors"). After the merge dpek updates the wiki pages; with a team repository it first adds the fix, with the Bugs linked to that pull request, to the team repository (one commit on its default branch; a pull request when a policy refuses that) and writes the wiki from that list. It runs from `dpek status`, `dpek commit` and the daily sync, at most once an hour and only when something waits; `dpek errors publish` runs it now (a run that stops says why and ends with exit 1). `dpek errors status` shows the mode, the page, the last run and wiki update, what waits for a merge and the last failure. The page is one setting for every repository: this PC's own (`dpek errors wiki set <link of a page or /Page>`, asked by the installer; outside a repository `dpek team set knownErrors.wikiPage` sets the same), else `wikiPage` here, else the default `/Bekende fouten` (`/Known errors` for an English team) in the project wiki: on without any setting; `dpek errors wiki set off` switches it off on a PC. `dpek errors wiki set` says whether the page exists: a path that is not there yet is made at the first publish (with the missing pages above it), a link whose page is in no wiki is refused, offline it is accepted with a note. A page dpek did not make (such as an existing Fabric page) is never overwritten: the pages go below it, and when a page there is not dpek's either (it lacks dpek's first line), nothing is written and the answer names that page. A page that could not be read is never taken for a missing one, and a page whose content stays the same is not written again. `dpek errors publish --wiki` still puts the team repository's older FAQ on an existing page.

The pages: the overview is a table per category. A category page starts with a table of contents (`[[_TOC_]]`) and has one section per error, most seen first: the title as a heading, then **Symptoom** (the error line), **Wanneer** (only when known), **Oplossing** (the cause as one sentence, then the fix) and one small line with how often it was seen, when last, and its source (pull request, Bug or file). An English team gets Symptom, When, Fix; without a team.yaml the language follows the page's name (`/Bekende fouten` is Dutch).

The team repository is the one of `dpek team init --team-repo <project>/<repository>`, else the repository that keeps its own team.yaml, else `--team-repo`; none of these: the mode without a team repository. `DPEK_ERROR_LOG=off` switches the log off.

## Sonar (optional)

`sonar:` makes SonarCloud/SonarQube comments in pull requests to-do points (`bots`, `host`, `projectKey`, `wontFix`, `rules`; see the schema). With the SonarQube CLI (`sonar`, SonarSource's own tool) on the PC and signed in (`sonar auth login`), dpek also uses it:

- `dpek sonar check [--staged | --base <ref>]`: before a pull request, what Sonar finds in the change. Secrets are found on every plan; code findings only when the SonarQube Cloud plan has the CLI's code analysis (Vortex), else one line says so and the findings come with the pull request's scan (`dpek sonar issues`). Exit 51 when something was found.
- `dpek commit` checks staged files for secrets before making a commit. `sonar.secretsOnCommit: false` disables only this staged check.
- Before pushing changed code or opening a new pull request, dpek automatically runs the equivalent of `dpek sonar check --base origin/<target>` on the committed change, including earlier commits. This also covers agents, subagents and branches already pushed when you run `dpek pr create`. `dpek commit --pr` shares one check across the push and PR when the source and target commits stay the same. A dry run skips it.
- Findings stop publication. Fix the reported files and retry. A normal local commit stays in place. `sonar.wontFix` applies only to code findings. On an ordinary `dpek commit`, use `--skip-hooks sonar` or `--no-verify` only at the user's explicit request. `--only` requires all checks.
- If the CLI is missing in a Sonar project, the sign-in is missing or the analysis is incomplete, dpek reports the limitation and allows publication. The SonarCloud Quality Gate still runs in CI. A push made directly with Git runs only the repository's own hooks.
- `dpek sonar issues` reads the pull request's SonarCloud findings through the CLI's sign-in when no `DPEK_SONAR_TOKEN` is set.
- `dpek doctor` says whether the CLI is there and signed in.

dpek never installs the CLI or signs in itself. Install (Windows): `irm https://raw.githubusercontent.com/SonarSource/sonarqube-cli/refs/heads/master/user-scripts/install.ps1 | iex`, then `sonar auth login`.

## Cross-repo (optional)

```yaml
repositories:                            # repositories[] may also carry a local clone path
  - name: test-project                   # repository name in Azure DevOps
    aliases: [tp]                        # short names people may say
    defaultTarget: main                  # branch a new PR targets
  - name: test-developers                # second repository of the team
    aliases: [developers]                # "port naar developers"
    defaultTarget: main                  # branch a ported change targets
    path: ../test-developers             # optional local clone; default: sibling directory, else a temporary clone

crossRepo:                               # settings for `dpek port` and `dpek crossrepo`
  pathMaps:                              # named path mappings for `dpek port --map dev`
    dev:                                 # name to say
      - from: src/app                    # directory prefix in the source repository
        to: lib/app                      # directory prefix in the target repository
  testTarget:                            # default target of `dpek crossrepo test-resources`
    repo: test-developers                # repository that receives the resources
    branch: integration                  # its active test branch (never a protected branch)
  testResources:                         # what is copied
    fromRepo: test-project               # repository the resources come from
    paths: ["tests/data/**"]             # globs relative to the source repository root
    toPath: resources                    # optional directory prefix in the target repository
```

| Key | Meaning |
|---|---|
| `repositories[].path` | Local clone of that repository (absolute, or relative to the current repository). Without it the CLI looks for a sibling directory with that origin and otherwise clones temporarily. |
| `repositories[].groups` | Optional list of group names this repository belongs to. `dpek worktree open --group <name> --branch <b>` opens every repository of the group on that branch (personal groups from `dpek worktree groups save` work without this). |
| `crossRepo.pathMaps` | Named lists of `from`/`to` directory prefixes. The longest `from` wins; files outside every map are reported, never dropped silently. `dpek port --path-map "src=>dst"` adds an ad-hoc map. |
| `crossRepo.testTarget` | Repository and active branch that `dpek crossrepo test-resources` pushes to when `--to-repo`/`--target` are absent. |
| `crossRepo.testResources` | Source repository, glob list and optional target directory prefix for the same command. |
| `.agents/skills/_shared/references/known-fixes.md` | Errors the team fixed before (heading = error line, body = fix). Created by `dpek fix remember` through a pull request, read by `dpek fix known` and the pipeline-fix skill. `dpek team learn` appends rules to the first file under `guidelines:` (else `team-knowledge.md` next to it) the same way. |

`dpek port` writes a new branch `feature/<source>-from-<repo>` (a hotfix source keeps `hotfix/`) in the target repository (a conflict pushes nothing); `dpek crossrepo impact --from <pr|sha>` shows which files a change reaches in the other repositories (read-only); `dpek crossrepo status|link-prs --story N` follow a story over several repositories. See the `cross-repo` skill.
