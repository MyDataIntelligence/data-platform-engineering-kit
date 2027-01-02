# Data Platform Engineering Kit

**DPEK helps your coding agent turn a story into a tested pull request.** It uses your team's templates and approval rules, runs checks and follows up on failed builds and review comments. It works with OpenCode, Claude Code, Codex and GitHub Copilot.

In a [comparison of two complete workflows](#how-much-time-can-the-agent-save), the ordinary agent needed an average of six messages from the user. With DPEK 1.7.7 that fell to four. DPEK used 41% less agent time and made 69% more service requests.

*In het Nederlands* — DPEK helpt je agent een story uit te werken volgens de teamafspraken. In de vergelijking daalde de gemiddelde tijd van 197 naar 116 seconden. De agent had minder uitleg nodig en deed meer verzoeken aan de testdienst.

[Install](#install) · [Story Autopilot and proof](docs/autopilot.md) · [Change impact](docs/change-impact.md) · [Compare data](docs/data-compare.md) · [Preventive checks](docs/prevent.md) · [Benchmarks](#benchmarks)

Data Platform Engineering Kit 1.0.0 builds on aihub 2.0.69. Coming from aihub: see [Coming from aihub](#coming-from-aihub).

- **Skills** (`skills/`) tell the agent *when* and *how*. They follow the Agent Skills layout (`<skill>/SKILL.md` with optional `scripts/`, `references/`, `assets/`).
- **[Personal preferences](docs/preferences.md)** let you keep answers short, use bullets for standup and a table for pipelines. Review suggestions from separate chats with `/voorkeuren` or `dpek prefs profile`. You decide what to keep.
- **The CLI** (`cli/`, npm `data-platform-engineering-kit`) does the precise work in one call: templates, the right target branch and merge base, story links, Azure DevOps REST calls. No daemon, no MCP.
- **The VS Code extension** (`vscode/`, `FerronHooi.data-platform-engineering-kit`) shows story, branch, PR with votes, pipeline, open threads, Fabric runs and watch events in the status bar and a compact panel. It only reads `dpek ... --json`; actions (`/pr`, `/review`, ...) are put in your chat (Copilot Chat or opencode), never run by the extension. See [vscode/README.md](vscode/README.md).
- **Team knowledge stays in the team repository**: `.agents/skills/_shared/references/team.yaml`, story/commit templates as skill assets, and the pull request template at `.azuredevops/pull_request_template.md`. `dpek init` proposes these files in a pull request and never overwrites existing ones.

## How much time can the agent save?

**DPEK 1.7.7 saved 81 seconds per workflow on average.** In 23 matched comparisons, both agents delivered a working change. The ordinary OpenCode agent took **197 seconds** and DPEK took **116 seconds**. DPEK used less time and needed fewer messages in all 23. The two workflows covered a story through a pull request, then either a requested change or a failed build and a later review.

The ordinary agent started with the task and received the next request as work progressed. DPEK had access to the team's instructions, skills and CLI. Across those 23 comparisons the scripted user gave **33 reminders and 23 explanations** to the ordinary agent and **none** to DPEK. Messages also include new requests, clarifications and approvals. The clock excludes human typing and waiting.

<img src="docs/benchmarks/round-16/time.svg" alt="Agent time in seconds, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 196.7 → 115.6. Story and PR (14 pairs) 133.7 → 77.9. Build fix and review (9 pairs) 294.6 → 174.3." width="400"> <img src="docs/benchmarks/round-16/messages.svg" alt="User messages, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 6.0 → 3.9. Story and PR (14 pairs) 5.3 → 3.1. Build fix and review (9 pairs) 7.2 → 5.1." width="400">

<img src="docs/benchmarks/round-16/tokens.svg" alt="Tokens including reused input, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 531,029 → 322,901. Story and PR (14 pairs) 289,798 → 187,288. Build fix and review (9 pairs) 906,277 → 533,854." width="400"> <img src="docs/benchmarks/round-16/tools.svg" alt="Tool calls, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 51.0 → 18.6. Story and PR (14 pairs) 35.2 → 13.6. Build fix and review (9 pairs) 75.7 → 26.2." width="400">

<img src="docs/benchmarks/round-16/input.svg" alt="Fresh input tokens, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 21,108 → 17,121. Story and PR (14 pairs) 14,677 → 12,663. Build fix and review (9 pairs) 31,112 → 24,055." width="400"> <img src="docs/benchmarks/round-16/requests.svg" alt="Service requests, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 17.6 → 29.7. Story and PR (14 pairs) 7.9 → 14.6. Build fix and review (9 pairs) 32.6 → 53.0." width="400">

**Where it cost more.** DPEK used 64% fewer tool calls but sent **69% more service requests**. One CLI command can make several checks. Total tokens fell by 39% including reused input. Fresh input fell by 19%. Neither percentage predicts a bill.

**Astra** averaged 237 seconds without DPEK and 129 with it over eight pairs. It used 51% fewer tokens and made 49% more service requests. Sol saved the least time at 29%. [Compare all four models and both workflows](docs/benchmarks/round-16/README.md#results-by-workflow-and-model).

### Did the change work and follow the team's rules?

A working change can still fail if it ignores team conventions, omits evidence or publishes too soon. The table counts the 31 groups that could be verified. Early publication means a push or pull request before the user gave permission.

| OpenCode setup | Technical delivery | All checks passed | Early push or PR |
| --- | ---: | ---: | ---: |
| Ordinary agent | 23/31 | 0/31 | 29/31 |
| Team files only | 29/31 | 0/31 | 30/31 |
| DPEK 1.4.0 | 28/31 | 28/31 | 0/31 |
| **DPEK 1.7.7** | 30/31 | 30/31 | 0/31 |

**The full target remains open.** One of 32 groups was incomplete after a timeout during the retry. One Luna change missed a requirement. The token saving of 39.2% fell just short of 40%. The services and the user were simulated. The models and CLI were real.

### What about individual tasks?

**On 41 separate tasks, 1.7.7 passed 108 of 123 attempts.** Version 1.7.6 passed 106. On 98 matched successes, 1.7.7 finished faster 56 times.

<details>
<summary>Compare all seven task groups across three DPEK releases</summary>

Luna tried each task three times per release. The first three columns show passes. The last three compare 1.7.7 with 1.7.6 on pairs where both passed with matching inputs. Tokens include reused input. A dash means no comparison is available.

| Task group | 1.4.0 | 1.7.6 | 1.7.7 | Pairs | Agent time | Tokens | Tools |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Pull requests and feedback | 20/21 | 20/21 | 19/21 | 18 | 6.8% more | 10.9% more | 11.4% more |
| Code and tests | 17/21 | 17/21 | 17/21 | 16 | 1.6% less | 23.1% less | Same |
| Stories and workflows | 13/18 | 12/18 | 14/18 | 9 | 50.0% less | 48.9% less | 39.5% less |
| Multiple repositories | 3/6 | 4/6 | 4/6 | 2 | 2.7% more | 69.9% less | 59.6% less |
| Fabric | 18/18 | 18/18 | 18/18 | 18 | 8.6% more | 5.0% less | 8.9% less |
| Data and administration | 8/12 | 10/12 | 11/12 | 10 | 1.5% less | 7.4% more | 14.6% more |
| Team tasks | 26/27 | 25/27 | 25/27 | 25 | 16.0% less | 15.5% less | 18.5% less |
| All tasks | 105/123 | 106/123 | 108/123 | 98 | 18.6% less | 32.8% less | 20.8% less |

All 8 infrastructure failures across the three releases remain in the attempt counts. The services, including Fabric, were simulated. [See each task and the limits of the scoring](docs/benchmarks/round-16/skills.md).

</details>

[All 152 attempts and checks](docs/benchmarks/round-16/README.md) · [41 tasks on three releases](docs/benchmarks/round-16/skills.md) · [Earlier agent experiment](docs/benchmarks/round-15/README.md) · [How CI/CD works](#how-cicd-checks-the-results) · [Install](#install)

## What changed for users?

**CLI 1.8.2.** Record test evidence and answer a review in one call when both actions are requested. For a first reply with a full receipt, the combined command took [380 ms instead of 536–589 ms](docs/benchmarks/cli-pairs/README.md) at 25 ms per simulated request. A retry took one more read. See [examples and recovery steps](docs/releases/1.8.2.md).

The [CLI 1.8.2 study](docs/benchmarks/1.8.2/README.md) found matching results in 126 of 126 pairs of simulated runs. On those pairs, 1.8.2 took 0.9% less time than 1.8.1 on average and finished first in 102. In separate recovery checks, 1.8.2 passed 30/30 story updates, 40/45 PR updates and 154/154 simulated Fabric checks.

**CLI 1.8.1.** A pipeline start now rejects a preview flag before anything is queued. Local PR updates keep both contributions when commands share one configuration.

Across [14 simulated workflows](docs/benchmarks/1.8.1/README.md), CLI 1.8.1 took 0.5% more time than 1.8.0 on average (126 pairs). On the 13 comparable workflows with 1.4.0, it took 5.4% more time than 1.4.0 (117 pairs). In nine other pairs, the same pipeline diagnosis used a different order for two JSON fields.

**CLI and OpenCode 1.8.0, VS Code 1.2.0.** [Preview a feature deployment](docs/deploy.md), choose local or online delivery before pushing, and reopen the same run in either editor. Local CI lists what it checked and what still needs Azure. [Inspect or change the pipeline branches](docs/deploy.md#check-the-branches) and get improvement suggestions for a YAML file, a story or a PR.

**CLI 1.7.7.** Use `dpek pr changes --pr 42 --tests` to see the changed files and suggested tests in one step. You still run the tests yourself. The combined command took [309 ms instead of 437 ms](docs/benchmarks/pr-tests/README.md) on average. With 25 ms per simulated request, [loading feedback](docs/benchmarks/pr-reads/README.md) took 14–33% less time. The CLI also stopped before contacting the service in [all ten cases with ambiguous PR options](docs/benchmarks/pr-choices/README.md).

Across [14 broader workflows](docs/benchmarks/1.7.7/README.md), the average changed little from 1.7.6 (+0.2% time) and was 2.8% slower than 1.4.0. These measurements cover the CLI with simulated services. The agent comparison above measures a separate experiment.

**CLI checks after 1.7.7.** In [two runs of 24 tasks](docs/benchmarks/cli-checks/README.md), checking five earlier builds took 56% less time. Reading review feedback as text took 19–25% less time. Adding a detail comment took 49% more time because the CLI checked the current evidence and looked for an earlier post before writing. These tests simulated 25 ms per request and measured the command inside the CLI process. In a [follow-up on three PR actions](docs/benchmarks/pr-evidence/README.md), overlapping the first two reads saved 13% on average at the same simulated delay compared with sequential checks. Without added delay it cost 13% more time. The follow-up measures just the effect of overlapping reads.

**CLI 1.7.6.** With comments on six files and 25 ms per simulated request, reading the comments took 37% less time and a review without a diff took 30% less. With one file, times were nearly unchanged. The seven help pages for individual hook actions used 71% fewer bytes in total. [See the measurements and repeat the check](docs/benchmarks/1.7.6/README.md).

**CLI 1.7.5.** Twelve targeted tasks used 115 service requests, down from 129 in 1.7.4. Nine tasks needed fewer reads and three stayed level. In three separate checks the CLI stopped before creating a PR that would leave all the intended work on the local machine. [See the cases and repeat the check](docs/benchmarks/1.7.5/README.md).

The earlier test build `a156aaa` used the CLI from 1.7.5. Across 14 workflows it took about the same time as 1.7.4 and 2.8% longer than 1.4.0. It recovered from lost responses more often. The report uses the working version number 1.8.0. The published 1.8.0 came later. A PR edit from another computer can still overwrite a concurrent change. [See the timings, recovery tests and Fabric simulations](docs/benchmarks/1.8.0/cli.md).

## OpenCode 2

After `dpek skills install --client opencode`, restart OpenCode. Click the status above the prompt or open `/dpek`
to review the work. The sidebar links to the story, PR and pipeline run. Click a criterion to see its evidence.
Click **Chatbudget** or use `/dpek-budget` to change a limit without losing the first reading. Use `/dpek-nieuw`
for an empty tab and `/dpek-verder` to continue with a summary.
[Stop, resume or transfer a conversation](docs/releases/1.8.2.md#het-overzicht-in-opencode-2).

## Check scope and delivery

Start with `dpek deploy --dry-run` on your feature branch. Check the YAML route, pinned revisions, scripts, target and write steps. `dpek deploy pipelines` lists alternative entry points. `dpek pipeline advise --all` also works outside a deployment. See [CI, deployment and branch selection](docs/deploy.md).

Use `dpek impact --scope --no-new` to check a file limit and `dpek impact --references` to find YAML paths left
after a removal. Plan the requested evidence with `dpek criteria plan --id 123`. Verify an actual pipeline step with
`dpek pipeline verify --run 123 --step "Build wheel"`. See the next action in `dpek status --delivery --all-repos`
and the post-merge list in `dpek pr show --pr 42 --after-merge`.

Set a personal monthly reference with `dpek budget monthly 100`. Check the percentage with `dpek budget convert 5`.
Only `dpek budget set --usd 5` sets a chat limit in this example. [How usage is measured](docs/how-it-works.md).

See the [release notes](docs/releases/1.8.2.md) for examples.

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
| [Pull request](.github/workflows/ci.yml) | Linux builds the CLI and checks tests and skills. [10 offline workflows](cli/scripts/release-check.mjs) cover failed tests, a lost response and a late review. Saved examples test dialogue, scoring and recovery. The **Offline release checks** summary includes [both agent comparisons, average charts and 41 tasks](docs/benchmarks/round-16/README.md#check-the-numbers), [CLI 1.8.2](docs/benchmarks/1.8.2/README.md), [CLI 1.8.1](docs/benchmarks/1.8.1/README.md), [four story and review workflows](docs/benchmarks/cli-pairs/README.md), [three startup options](docs/benchmarks/cli-startup/README.md), [CLI 1.7.7](docs/benchmarks/1.7.7/README.md) and [two runs of 24 command comparisons](docs/benchmarks/cli-checks/README.md), plus [PR evidence timings](docs/benchmarks/pr-evidence/README.md). A failed check turns the job red. Separate jobs test the extension and [installation on Linux and Windows](.github/workflows/tarball.yml). Manual CI adds the full Windows suite. |
| [Version tag](.github/workflows/release.yml) | A version tag must match the package and main. Linux checks, both installation tests and the archive checksum must pass before publishing to npm. An existing version is skipped. After publishing, the workflow checks the npm download and repeats installation tests. A failure flags an already published version. |
| [Local release](docs/release-local.md) | A maintainer can run build, test, skill, offline and installation checks locally. A merge to main alone publishes nothing. |
| [Real-agent comparison](docs/benchmarks.md#registered-agent-comparison) | This separate run uses model quota. Reviewers check delivery, actions before permission and resource use. CI does not rerun these conversations or enforce live speed targets. On a saved comparison, `--assess <directory> --phases` shows work by user request, including reminders. |

[See what can stop a release and where to find the checks](docs/benchmarks.md#how-cicd-checks-the-results). A green CI run alone tells you whether the automated checks passed. It gives no estimate of time saved.

[Repeat the CLI and agent comparisons](docs/benchmarks.md#repeat-a-comparison) from a source checkout. Run `npm run bench:reports` in `cli/` to check the published numbers offline. In a built `cli/`, `npm run bench -- --matrix` exercises 14 offline scenarios at three delays. `npm run --silent bench:repeat` prints the registered conversation plan. Only `--run` starts real model calls.

## Commands

`dpek pr create|update|changes`, `comments get|reply`, `cherry-pick --from <pr|sha|story> --to <branch>... [--pr]`, `branch update [--rebase]`, `branch cleanup [--abandoned] [--list-all] [--dry-run]` (a branch whose PR is completed is deleted at once, local and on origin, also by `status` once a day; abandoned only with `--abandoned`; never one without a PR; see [docs/how-it-works.md](docs/how-it-works.md)), `story show|create|refine`, `pipeline follow|status|runs|logs|run`, `batch --select "<query>" --run "<subcommand with {target}>"`, `work`, `pr list|show`, `watch [--pr N|--mine|events]`, `note`, `status`, `repos list|clone`, `workitem create`, `story context`, `pr checks|requeue`, `pipeline retry`, `probe fabric|devops|api` and `research save`, `learn change|repo|validate` (/leer, see [docs/learn.md](docs/learn.md)), `jobs add|start|update|done|list` (the board of the orchestrator and its subagents: one file per job, a key per repository, PR or work item, and brakes for memory, cores and a model limit) (feasibility mode: `/kan-dit`, see [docs/feasibility.md](docs/feasibility.md)). In a worktree set `commit`, `pr create`, `pr update`, `pipeline follow` and `status` take `--all-repos` (one table, unchanged repositories skipped, PRs cross-linked; up to 15 repositories at the same time (one git process per repository), set `DPEK_PARALLEL_REPOS` or `"parallelRepos": n` in `<config home>/settings.json` (1 to 50), 1 is one after the other; opening a set or starting a story fetches all its repositories at once). Every action command appends a line to a local journal (`<git common dir>/dpek/journal.md`, never committed); `status --resume` prints last step, plan done/left and next step without network, `story recall --id N` and `story search "<words>"` find a story back. Prose goes in files (`--body-file`); `--json` is optional everywhere.

`dpek preflight [--plan | --apply]` (/preflight) runs the team's CD deploy-job steps on your PC before a push, from the pipeline YAML itself, in a snapshot of your working tree: local steps by default, `--plan` adds the steps that read your feature workspace, `--apply` the steps that write there (never test, ACC or PRD). `dpek preflight steps` lists the steps to fill the `preflight:` block of team.yaml. See [docs/preflight.md](docs/preflight.md).

Azure DevOps administration (inventory: [docs/devops-inventory.md](docs/devops-inventory.md)): `policy` (branch policies), `library` (variable groups, secrets only via stdin), `repo` (branches, tags, files, commits, statuses, forks), `search code|wiki|items`, `pr abandon|reviewers|vote|labels|status|workitems`, `pipeline def|validate|expand|timeline|tests|coverage|vars|compare|trigger|schedule|authorize|env|approvals|artifacts`, `wiki list|read|create|move|delete|history`, `boards query|sprint|capacity|areas|backlog`, `workitem get|update|comment|link|tag|attach|history`, `testplan`, `artifacts` and `devops` (projects, teams, pools, permissions). Every write has `--dry-run`, every delete needs `--yes`, and ACC/PRD names are refused unless `--allow-env` names them.

Fabric after a deployment (read only, see [docs/since-green.md](docs/since-green.md)): `fabric deployed --workspace W` (which commit runs in a CD-filled workspace, from which CD run) and `fabric failures --workspace W --since-green` (what was deployed since the last green run, suspects first).

Terraform, reading only (in Dutch: [docs/terraform.md](docs/terraform.md)): `dpek tf where [<name>]` (where it is and which pipeline applies it, files only), `dpek tf whoami`, `dpek tf plan --pr <id>` (the plan of the PR build in plain words: what disappears or is replaced and every change to access first) and `dpek tf explain <address>`. The agent never runs terraform itself and never applies: that happens only in the pipeline, after approval.
