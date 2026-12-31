# Data Platform Engineering Kit

**Give DPEK a story. Get back a tested, verified and review-ready change across your entire data platform.**

Start with [Story Autopilot and proof](docs/autopilot.md). Inspect [change impact](docs/change-impact.md), [compare data](docs/data-compare.md) and [review preventive checks](docs/prevent.md).

**Data Platform Engineering Kit**: skills, one CLI and guardrails that let the AI agent you already use (opencode, Claude Code, Codex, GitHub Copilot) develop your data platform the way your team does: Azure DevOps, Microsoft Fabric, dbt and Terraform; extendable to Databricks and Snowflake. Data Platform Engineering Kit is not an AI of its own: it teaches the coding agent you already have how your team works, and keeps it within the lines, with the guardrails in code, not only in the prompt. The command is `dpek`.

*Nederlands:* de Data Platform Engineering Kit (het commando is `dpek`) is de laag die AI-agents jullie dataplatform laat ontwikkelen zoals jullie team werkt: stories, PR's, pipelines, Fabric, dbt en Terraform, met de vangrails erop. Het is geen eigen AI; het leert de AI die je al hebt hoe het team werkt, en houdt hem binnen de lijnen.

How it fits: the model thinks, the harness (opencode, Claude Code) runs the loop, Data Platform Engineering Kit brings the team's way of working (skills), the precise tools (one CLI) and the guardrails (hooks, plugins, permission rules and refusals in the CLI itself).

Data Platform Engineering Kit 1.0.0 builds on aihub 2.0.69. Coming from aihub: see [Coming from aihub](#coming-from-aihub).

- **Skills** (`skills/`) tell the agent *when* and *how*. They follow the Agent Skills layout (`<skill>/SKILL.md` with optional `scripts/`, `references/`, `assets/`).
- **[Personal preferences](docs/preferences.md)** let you keep answers short, use bullets for standup and a table for pipelines. Review suggestions from separate chats with `/voorkeuren` or `dpek prefs profile`. You decide what to keep.
- **The CLI** (`cli/`, npm `data-platform-engineering-kit`) does the precise work in one call: templates, the right target branch and merge base, story links, Azure DevOps REST calls. No daemon, no MCP.
- **The VS Code extension** (`vscode/`, `FerronHooi.data-platform-engineering-kit`) shows story, branch, PR with votes, pipeline, open threads, Fabric runs and watch events in the status bar and a compact panel. It only reads `dpek ... --json`; actions (`/pr`, `/review`, ...) are put in your chat (Copilot Chat or opencode), never run by the extension. See [vscode/README.md](vscode/README.md).
- **Team knowledge stays in the team repository**: `.agents/skills/_shared/references/team.yaml`, story/commit templates as skill assets, and the pull request template at `.azuredevops/pull_request_template.md`. `dpek init` proposes these files in a pull request and never overwrites existing ones.

## OpenCode 2

After `dpek skills install --client opencode`, restart OpenCode. Click the status above the prompt or open `/dpek`
to review the work. The sidebar links to the story, PR and pipeline run. Click a criterion to see its evidence.
Click **Chatbudget** or use `/dpek-budget` to change a limit without losing the first reading. Use `/dpek-nieuw`
for an empty tab and `/dpek-verder` to continue with a summary.
[Stop, resume or transfer a conversation](docs/releases/1.7.4.md#het-overzicht-in-opencode-2).

## Check scope and delivery

Use `dpek impact --scope --no-new` to check a file limit and `dpek impact --references` to find YAML paths left
after a removal. Plan the requested evidence with `dpek criteria plan --id 123`. Verify an actual pipeline step with
`dpek pipeline verify --run 123 --step "Build wheel"`. See the next action in `dpek status --delivery --all-repos`
and the post-merge list in `dpek pr show --pr 42 --after-merge`.

Set a personal monthly reference with `dpek budget monthly 100`. Check the percentage with `dpek budget convert 5`.
Only `dpek budget set --usd 5` sets a chat limit in this example. [How usage is measured](docs/how-it-works.md).

See the [release notes](docs/releases/1.7.5.md) for examples.

## Install

```sh
npm i -g data-platform-engineering-kit
dpek skills install
dpek doctor      # in your team's repository: sign-in, remote, templates and team file
```

The npm package holds the CLI with the skills, slash commands and agents; `dpek skills install` copies them into opencode, GitHub Copilot and Codex. A team without a `team.yaml` yet: one person runs `dpek team setup` and `dpek init` once in the team repository (it proposes team.yaml and the templates as a pull request). Every step: [docs/onboarding.md](docs/onboarding.md). `dpek --version` prints the installed version, [CHANGELOG.md](CHANGELOG.md) what changed; a newer version is announced once a day and installed with `dpek update`.

With a checkout of this repository (it needs read access to the repository): `install.ps1` (Windows PowerShell), `install.sh` (macOS, Linux) or a double-click on `Install-dpek.cmd` check Node 22+, run the commands above and print the next steps; re-run to update. Flags: `-Next` / `--next` (test version), `-Uninstall` / `--uninstall`, `-WhatIf` / `--dry-run` (print the plan).

Skills alone, with read access to the repository: `npx skills add MyDataIntelligence/data-platform-engineering-kit -g -a opencode -a github-copilot -a codex` copies every skill
(each skill folder is self-contained) to `~/.agents/skills`. The slash commands (`/pr`, `/review`, `/story-run`, ...) and the scoped opencode permission for the
skills folder only come from `dpek skills install`, so use that for the full setup.

## Agents (optional)

`dpek skills install` also installs two optional agents for opencode, GitHub Copilot and Codex (Claude Code with `--client claude`): `dpek` (primary, works through the skills) and `dpek-runner` (subagent, used only on request or for jobs side by side; the `dpek` agent does long jobs itself, where you can follow them). They are a thin layer over the skills. In opencode a new chat starts with the `dpek` agent (a default agent you set yourself stays; `dpek skills install --default-agent off` switches it off); in the other clients the agents are only used when you pick them. `--no-agents` skips them, `--into-repo` writes them into the repository. How to pick them (opencode Tab, VS Code agent picker, Copilot CLI `/agent`) and the permissions: [docs/agents.md](docs/agents.md).

## Coming from aihub

Data Platform Engineering Kit was called aihub until version 2.0.69 (npm `@ferronhooi/aihub`, command `aihub`, VS Code extension `FerronHooi.ai-context-hub` 3.x). The switch is a hard one: another package, another command, other folders, and no `aihub` command that still works. Install Data Platform Engineering Kit, take aihub away, install the skills:

```sh
npm i -g data-platform-engineering-kit
dpek legacy remove                      # lists what it would remove, changes nothing
dpek legacy remove --yes                # removes aihub (and the old AI Context Hub, see below)
dpek skills install
```

`dpek skills install` and `dpek doctor` say so while aihub is still there. `dpek legacy remove` takes away only aihub's own, unchanged files: its skills, agents, slash commands and plugins in opencode, Codex, Claude Code and Copilot (by the checksums in its install record; a file you edited stays and is named), `default_agent: "aihub"` in opencode's config, its hooks, on Windows its logon watcher (Run entry `aihub-watch-mine`), the `aihub://` link handler and its notification identity, the 3.x VS Code extension, and the global npm package. No settings are taken over, and none are removed: they are still in `~/.config/aihub` and `~/.aihub` (per repository in `.git/aihub`, per worktree set in `.aihub-set.json`) when you want something from them; Data Platform Engineering Kit keeps its own in `~/.config/dpek`, `~/.dpek`, `.git/dpek` and `.dpek-set.json`.

In a repository: `dpek legacy remove` also finds what `aihub skills install --into-repo` and `aihub hooks install --project` left there; files git tracks are the team's and go only with `--tracked` (you commit that). What is not on a PC keeps working: a pull request opened with aihub (its TL;DR and test rows are read as Data Platform Engineering Kit's and rewritten with Data Platform Engineering Kit's markers), the team's known-errors wiki pages, an `<!-- aihub:optional -->` in the PR template, a Fabric test workspace `aihub-test-dev-*` and a test notebook `AIHub E2E ...`. Once per team repository, run `dpek init`: its pull request replaces the "Working with aihub" block in `AGENTS.md` by Data Platform Engineering Kit's. The list: [docs/legacy-removal.md](docs/legacy-removal.md). The earlier versions and their release notes are in the repository `MyDataIntelligence/aihub`.

## Coming from the old AI Context Hub

Had the first AI Context Hub (v1.x/2.x with the Kotlin core, the `hub` command, its skills and hooks, and the old VS Code extension)? The same command takes back everything it put on your machine and keeps your own files:

```sh
dpek legacy remove                      # lists what it would remove, changes nothing
dpek legacy remove --yes                # removes it (add --keep-data to keep the old Hub's settings and logs)
dpek legacy remove --yes --repos ~/work # also clean the repositories in ~/work
```

It removes only what is provably the old Hub's (a marker it wrote, a generated shape, an exact name): the old extension below 3.0.0, the CLI package and its PATH entry, its skills, `hub` agent, rules block and hooks for Copilot, opencode and Codex (your own hooks stay), the data under `%LOCALAPPDATA%\AIContextHub`, and per repository the `.aihub` folder, Hub lines in `.git/info/exclude` and Hub blocks in git hooks. What it recognises, and how, is in [docs/legacy-removal.md](docs/legacy-removal.md).

## Benchmarks

### How CI/CD checks the results

| When | What gets checked |
| --- | --- |
| Every pull request | GitHub Actions runs 10 offline workflows, including a failed test, a lost PR response and a late review. The run summary shows which passed and how many commands and requests each needed. Linux also checks how conversations are scored. |
| Before and after an npm release | The tag workflow repeats the offline checks before publishing. It installs the package on Linux and Windows and verifies that the download from npm matches the tested archive. |
| Separate comparison with real AI agents | The same brief requests go to agents with and without DPEK. We compare finished work, follow-up messages, time, tokens and tool calls. Only this run measures the speed of real agents. |

[See what can stop a release and where to find the checks](docs/benchmarks.md#how-cicd-checks-the-results). A green CI run alone tells you whether the automated checks passed. It gives no estimate of time saved.

[Repeat the CLI and agent comparisons](docs/benchmarks.md#repeat-a-comparison) from a source checkout. In a built `cli/`, `npm run bench -- --matrix` exercises 14 offline scenarios at three delays. `npm run --silent bench:repeat` prints the registered conversation plan. Only `--run` starts real model calls.

## Commands

`dpek pr create|update|changes`, `comments get|reply`, `cherry-pick --from <pr|sha|story> --to <branch>... [--pr]`, `branch update [--rebase]`, `branch cleanup [--abandoned] [--list-all] [--dry-run]` (a branch whose PR is completed is deleted at once, local and on origin, also by `status` once a day; abandoned only with `--abandoned`; never one without a PR; see [docs/how-it-works.md](docs/how-it-works.md)), `story show|create|refine`, `pipeline follow|status|runs|logs|run`, `batch --select "<query>" --run "<subcommand with {target}>"`, `work`, `pr list|show`, `watch [--pr N|--mine|events]`, `note`, `status`, `repos list|clone`, `workitem create`, `story context`, `pr checks|requeue`, `pipeline retry`, `probe fabric|devops|api` and `research save`, `learn change|repo|validate` (/leer, see [docs/learn.md](docs/learn.md)), `jobs add|start|update|done|list` (the board of the orchestrator and its subagents: one file per job, a key per repository, PR or work item, and brakes for memory, cores and a model limit) (feasibility mode: `/kan-dit`, see [docs/feasibility.md](docs/feasibility.md)). In a worktree set `commit`, `pr create`, `pr update`, `pipeline follow` and `status` take `--all-repos` (one table, unchanged repositories skipped, PRs cross-linked; up to 15 repositories at the same time (one git process per repository), set `DPEK_PARALLEL_REPOS` or `"parallelRepos": n` in `<config home>/settings.json` (1 to 50), 1 is one after the other; opening a set or starting a story fetches all its repositories at once). Every action command appends a line to a local journal (`<git common dir>/dpek/journal.md`, never committed); `status --resume` prints last step, plan done/left and next step without network, `story recall --id N` and `story search "<words>"` find a story back. Prose goes in files (`--body-file`); `--json` is optional everywhere.

`dpek preflight [--plan | --apply]` (/preflight) runs the team's CD deploy-job steps on your PC before a push, from the pipeline YAML itself, in a snapshot of your working tree: local steps by default, `--plan` adds the steps that read your feature workspace, `--apply` the steps that write there (never test, ACC or PRD). `dpek preflight steps` lists the steps to fill the `preflight:` block of team.yaml. See [docs/preflight.md](docs/preflight.md).

Azure DevOps administration (inventory: [docs/devops-inventory.md](docs/devops-inventory.md)): `policy` (branch policies), `library` (variable groups, secrets only via stdin), `repo` (branches, tags, files, commits, statuses, forks), `search code|wiki|items`, `pr abandon|reviewers|vote|labels|status|workitems`, `pipeline def|validate|expand|timeline|tests|coverage|vars|compare|trigger|schedule|authorize|env|approvals|artifacts`, `wiki list|read|create|move|delete|history`, `boards query|sprint|capacity|areas|backlog`, `workitem get|update|comment|link|tag|attach|history`, `testplan`, `artifacts` and `devops` (projects, teams, pools, permissions). Every write has `--dry-run`, every delete needs `--yes`, and ACC/PRD names are refused unless `--allow-env` names them.

Fabric after a deployment (read only, see [docs/since-green.md](docs/since-green.md)): `fabric deployed --workspace W` (which commit runs in a CD-filled workspace, from which CD run) and `fabric failures --workspace W --since-green` (what was deployed since the last green run, suspects first).

Terraform, reading only (in Dutch: [docs/terraform.md](docs/terraform.md)): `dpek tf where [<name>]` (where it is and which pipeline applies it, files only), `dpek tf whoami`, `dpek tf plan --pr <id>` (the plan of the PR build in plain words: what disappears or is replaced and every change to access first) and `dpek tf explain <address>`. The agent never runs terraform itself and never applies: that happens only in the pipeline, after approval.
