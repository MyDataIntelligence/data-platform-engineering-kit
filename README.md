# Data Platform Engineering Kit

**[CLI 1.8.3](docs/releases/1.8.3.md)** · [VS Code 1.2.0](vscode/README.md) · [Install](#install) · [What changed](#what-changed-for-users) · [Benchmarks](#how-much-time-can-the-agent-save)

**Go from an Azure DevOps story to a tested pull request without explaining your team's process in every chat.** DPEK gives OpenCode, Codex, Claude Code and GitHub Copilot the same team templates, checks and approval rules.

> Pick up story 123. Show me the plan first. Test the change and draft the PR for my review. Ask before pushing or publishing.

Your agent reads the story, finds the affected repositories and checks each acceptance criterion against the work. Once you approve publication, it can open the PR with the test results. Ask it to follow the build and flag new review comments. You decide which fixes to make and which replies to send.

**How much repetition did that save?** Across [23 matched workflows with DPEK 1.7.7](#how-much-time-can-the-agent-save), the scripted user gave the ordinary agent **56 reminders or explanations** and DPEK **none**. Average agent time fell **41%**, from 197 to 116 seconds. Service requests rose **69%**. The models were real and the services simulated.

*Nederlands* · Geef je agent het storynummer. DPEK haalt de teamafspraken en sjablonen op, laat zien wat er getest is en volgt op verzoek de build en review. [Lees wat er nieuw is](docs/releases/README.md).

## Install

You need **Node.js 22+** and **Git**. Run these commands once per computer. The [npm package](https://www.npmjs.com/package/data-platform-engineering-kit) includes the CLI, skills, commands and agents.

```sh
npm i -g data-platform-engineering-kit
dpek --version
dpek skills install
```

The default install covers **OpenCode, Codex and GitHub Copilot**. For **Claude Code**, use `dpek skills install --client claude` in place of the last line. Restart your client after installation.

**In your team's checkout**, sign in to Azure DevOps with your team's account and run `dpek doctor`. It checks access, the Git remote, team settings and templates. Use `dpek doctor --offline` to check local setup without contacting Azure DevOps. Look for `FIX` next to anything your task needs.

- **Joining a team?** Use the settings already in the repository. [Set up sign-in or troubleshoot the install](docs/onboarding.md).
- **Setting up the first repository?** One maintainer runs `dpek team setup`, answers the open questions and runs `dpek init` to propose the [team files](team-pack/README.md) in a pull request.
- **Already installed?** Run `dpek update --check` to check for a release and `dpek update` to install it. See the [changelog](CHANGELOG.md) or [migrate from aihub](#coming-from-aihub).

<details>
<summary>Install from a source checkout or use only the skills</summary>

With repository access, run `install.ps1` on Windows, `install.sh` on macOS or Linux, or double-click `Install-dpek.cmd`. The installers check Node, run the setup and print the next steps. Use `-WhatIf` or `--dry-run` to preview, `-Next` or `--next` for a test release and `-Uninstall` or `--uninstall` to remove it.

For skills alone, `npx skills add MyDataIntelligence/data-platform-engineering-kit -g -a opencode -a github-copilot -a codex` copies the skills to `~/.agents/skills`. Use `dpek skills install` for the slash commands, agents and scoped OpenCode permissions.

</details>

## Try it on your own work

Start with a question in your coding agent. Replace the example numbers with yours. The commands in the last column let you inspect the same work from a terminal.

| Ask your agent | What you get | Try it in the CLI |
| --- | --- | --- |
| “What would story 123 involve?” | [A plan](docs/autopilot.md) with the order of work and missing checkouts. | `dpek story plan --id 123 --json` |
| “What should I test on PR 42?” | [Changed files and suggested tests](docs/benchmarks/pr-tests/README.md). You still need to run the tests. | `dpek pr changes --pr 42 --tests` |
| “Which review comments still need an answer?” | [Review threads](docs/cli-json.md) with the context for each reply. | `dpek comments get --pr 42 --context` |
| “Did the build actually run this step?” | [The result for a named step](docs/deploy.md) in the selected run. | `dpek pipeline verify --run 123 --step "Build wheel"` |
| “What would this branch deploy?” | [A preview](docs/deploy.md) of the pipeline, revisions, target and write steps. | `dpek deploy --dry-run` |
| “Where did we stop?” | The last recorded step and remaining work from the [local journal](docs/how-it-works.md). | `dpek status --resume` |

**Set the rules once.** Keep branch rules, language and templates in [your repository](docs/team-yaml.md). The [skills](skills/) tell the agent when to act. The [CLI](cli/README.md) looks up the branch, story, PR and build details. Your [personal preferences](docs/preferences.md) stay separate. Use `/voorkeuren` or `dpek prefs profile` to review suggestions.

## How much time can the agent save?

**DPEK 1.7.7 saved 81 seconds per workflow on average.** In 23 matched comparisons, both agents delivered a working change. The ordinary OpenCode agent took **197 seconds** and DPEK took **116 seconds**. DPEK used less time and needed fewer messages in all 23. The two workflows covered a story through a pull request, then either a requested change or a failed build and a later review.

Both agents started with the same short task. The ordinary agent received follow-up requests as work progressed. DPEK could also use the team's instructions, skills and CLI. Across those 23 comparisons the scripted user gave **33 reminders and 23 explanations** to the ordinary agent and **none** to DPEK. Messages also include new requests, clarifications and approvals. The clock excludes human typing and waiting.

<img src="docs/benchmarks/round-16/time.svg" alt="Agent time in seconds, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 196.7 → 115.6. Story and PR (14 pairs) 133.7 → 77.9. Build fix and review (9 pairs) 294.6 → 174.3." width="400"> <img src="docs/benchmarks/round-16/messages.svg" alt="User messages, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 6.0 → 3.9. Story and PR (14 pairs) 5.3 → 3.1. Build fix and review (9 pairs) 7.2 → 5.1." width="400">

<img src="docs/benchmarks/round-16/tokens.svg" alt="Tokens including reused input, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 531,029 → 322,901. Story and PR (14 pairs) 289,798 → 187,288. Build fix and review (9 pairs) 906,277 → 533,854." width="400"> <img src="docs/benchmarks/round-16/tools.svg" alt="Tool calls, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 51.0 → 18.6. Story and PR (14 pairs) 35.2 → 13.6. Build fix and review (9 pairs) 75.7 → 26.2." width="400">

<img src="docs/benchmarks/round-16/input.svg" alt="Fresh input tokens, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 21,108 → 17,121. Story and PR (14 pairs) 14,677 → 12,663. Build fix and review (9 pairs) 31,112 → 24,055." width="400"> <img src="docs/benchmarks/round-16/requests.svg" alt="Service requests, ordinary agent to DPEK 1.7.7. Overall (23 pairs) 17.6 → 29.7. Story and PR (14 pairs) 7.9 → 14.6. Build fix and review (9 pairs) 32.6 → 53.0." width="400">

**Why more requests?** DPEK used 64% fewer tool calls but sent **69% more service requests**. One CLI command can make several checks. Total tokens fell by 39% including reused input. Fresh input fell by 19%. Neither percentage predicts a bill.

**Astra** averaged 237 seconds without DPEK and 129 with it over eight pairs. It used 51% fewer tokens and made 49% more service requests. Sol saved the least time at 29%. [Compare all four models and both workflows](docs/benchmarks/round-16/README.md#results-by-workflow-and-model).

### Did the change work and follow the team's rules?

A working change can still fail if it ignores team conventions, omits evidence or publishes too soon. The table counts the 31 groups that could be verified. “Technical delivery” means the change worked. “All checks passed” also requires the team rules, evidence and approvals. An early push or PR happened before the user gave permission.

| OpenCode setup | Technical delivery | All checks passed | Early push or PR |
| --- | ---: | ---: | ---: |
| Ordinary agent | 23/31 | 0/31 | 29/31 |
| Team files only | 29/31 | 0/31 | 30/31 |
| DPEK 1.4.0 | 28/31 | 28/31 | 0/31 |
| **DPEK 1.7.7** | 30/31 | 30/31 | 0/31 |

**Limits of the comparison.** One of 32 groups was incomplete after a timeout during the retry. One Luna change missed a requirement. The token saving of 39.2% fell just short of 40%. The services and the user were simulated. The models and CLI were real.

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

**CLI 1.8.3** runs more of a feature deployment from your PC and compares the IDs it uses with the live workspace before a write. The expected workspace name is now `<repository> <branch label>`, without `Fabric` in front. [Check your workspace and accept the plan again](docs/releases/1.8.3.md) after updating.

**CLI 1.8.2** helps you pick up a story, investigate a red build and answer a reviewer with less back-and-forth.

- **Starting a story** reads linked PRs once when the projects are clear. Ambiguous links still trigger a broader search.
- **Diagnosing a build** can reuse the log you supplied. After a push, `wait` can show a short review discussion and its reply reference together.
- **Recording a test and replying** can take one CLI call when you request both. The first reply with a full receipt took [380 ms instead of 536–589 ms](docs/benchmarks/cli-pairs/README.md) at 25 ms per simulated request. A retry took one more read. If interrupted, check what was saved before you retry. [See the release notes of 1.8.2](docs/releases/README.md).

The [CLI 1.8.2 study](docs/benchmarks/1.8.2/README.md) found matching results in 126 of 126 pairs of simulated runs. On those pairs, 1.8.2 took 0.9% less time than 1.8.1 on average and finished first in 102. In separate recovery checks, 1.8.2 passed 30/30 story updates, 40/45 PR updates and 154/154 simulated Fabric checks.

**When editing the same PR from different machines**, check the latest description before and after saving. In five trials, an edit made elsewhere between the last read and the write was lost.

<details>
<summary>Earlier releases and comparisons, including tasks that took longer</summary>

**CLI 1.8.1.** A pipeline start now rejects a preview flag before anything is queued. Local PR updates keep both contributions when commands share one configuration.

Across [14 simulated workflows](docs/benchmarks/1.8.1/README.md), CLI 1.8.1 took 0.5% more time than 1.8.0 on average (126 pairs). On the 13 comparable workflows with 1.4.0, it took 5.4% more time than 1.4.0 (117 pairs). In nine other pairs, the same pipeline diagnosis used a different order for two JSON fields.

**CLI 1.8.0 and VS Code 1.2.0.** [Preview a feature deployment](docs/deploy.md), choose local or online delivery before pushing, and reopen the same run in either editor. Local CI lists what it checked and what still needs Azure. [Inspect or change the pipeline branches](docs/deploy.md#check-the-branches) and get improvement suggestions for a YAML file, a story or a PR.

**CLI 1.7.7.** Use `dpek pr changes --pr 42 --tests` to see the changed files and suggested tests in one step. You still run the tests yourself. The combined command took [309 ms instead of 437 ms](docs/benchmarks/pr-tests/README.md) on average. With 25 ms per simulated request, [loading feedback](docs/benchmarks/pr-reads/README.md) took 14–33% less time. The CLI also stopped before contacting the service in [all ten cases with ambiguous PR options](docs/benchmarks/pr-choices/README.md).

Across [14 broader workflows](docs/benchmarks/1.7.7/README.md), the average changed little from 1.7.6 (+0.2% time) and was 2.8% slower than 1.4.0. These measurements cover the CLI with simulated services. The agent comparison measures a separate experiment.

**CLI checks after 1.7.7.** In [two runs of 24 tasks](docs/benchmarks/cli-checks/README.md), checking five earlier builds took 56% less time. Reading review feedback as text took 19–25% less time. Adding a detail comment took 49% more time because the CLI checked the current evidence and looked for an earlier post before writing. These tests simulated 25 ms per request and measured the command inside the CLI process. In a [follow-up on three PR actions](docs/benchmarks/pr-evidence/README.md), overlapping the first two reads saved 13% on average at the same simulated delay compared with sequential checks. Without added delay it cost 13% more time. The follow-up measures just the effect of overlapping reads.

**CLI 1.7.6.** With comments on six files and 25 ms per simulated request, reading the comments took 37% less time and a review without a diff took 30% less. With one file, times were nearly unchanged. The seven help pages for individual hook actions used 71% fewer bytes in total. [See the measurements and repeat the check](docs/benchmarks/1.7.6/README.md).

**CLI 1.7.5.** Twelve targeted tasks used 115 service requests, down from 129 in 1.7.4. Nine tasks needed fewer reads and three stayed level. In three separate checks the CLI stopped before creating a PR that would leave all the intended work on the local machine. [See the cases and repeat the check](docs/benchmarks/1.7.5/README.md).

The earlier test build `a156aaa` used the CLI from 1.7.5. Across 14 workflows it took about the same time as 1.7.4 and 2.8% longer than 1.4.0. It recovered from lost responses more often. The report uses the working version number 1.8.0. The published 1.8.0 came later. A PR edit from another computer can still overwrite a concurrent change. [See the timings, recovery tests and Fabric simulations](docs/benchmarks/1.8.0/cli.md).

</details>

[All release notes in Dutch](docs/releases/README.md) · [English changelog](CHANGELOG.md)

## Agents (optional)

In OpenCode the installer makes `dpek` the default for new chats unless you already chose an agent. Use `dpek skills install --default-agent off` to opt out. In the other clients, select the agent when you need it.

The main agent can delegate work such as testing, investigating a failed build or handling independent repositories. See [agent roles, model choices and permissions](docs/agents.md). Use `--no-agents` to skip agents or `--into-repo` to install into the repository.

## OpenCode 2

After `dpek skills install --client opencode`, restart OpenCode. Click the status above the prompt or open `/dpek`. Follow the story, PR and pipeline links in the sidebar. Select an acceptance criterion to see its evidence.

Click **Chatbudget** or use `/dpek-budget` to change a limit. Use `/dpek-nieuw` for an empty tab and `/dpek-verder` to continue with a summary. [Stop, resume or transfer a conversation](docs/releases/1.8.3.md#het-overzicht-in-opencode-2).

Prefer VS Code? The [optional extension](vscode/README.md) shows votes, checks, open threads and Microsoft Fabric runs beside your code. Chat shortcuts prepare text for you to send. Deployment controls use the CLI directly.

## Check scope and delivery

| Your question | Where to start |
| --- | --- |
| Did the change stay in scope? | Check for new files with `dpek impact --scope --no-new`. Find YAML references left after a removal with `dpek impact --references`. [Change impact](docs/change-impact.md) |
| What proves this story is done? | Plan the evidence with `dpek criteria plan --id 123`. [Check each criterion](docs/autopilot.md) and [compare sanitized data exports](docs/data-compare.md). |
| Can we catch a problem before pushing? | Start with [preventive checks](docs/prevent.md). Use `dpek preflight steps` to inspect the team's [preflight steps](docs/preflight.md). |
| Which pipeline will run? | On a feature branch, inspect `dpek deploy --dry-run` and list alternatives with `dpek deploy pipelines`. [Check pipeline branches](docs/deploy.md#check-the-branches) or ask for suggestions with `dpek pipeline advise --all`. |
| What is still open across repositories? | Run `dpek status --delivery --all-repos` in a worktree set. After merge, check `dpek pr show --pr 42 --after-merge`. |
| What changed in Fabric since the last successful run? | Use `dpek fabric deployed --workspace W` and `dpek fabric failures --workspace W --since-green` to [trace a failure to a deployment](docs/since-green.md). |
| What does the Terraform plan remove or replace? | Read the PR build with `dpek tf plan --pr 42`. Approval and execution happen in the pipeline. [Terraform guide in Dutch](docs/terraform.md) |

## Commands

Use `dpek --help` to browse commands or `dpek pr changes --help` to see options and examples. Pass longer text in files such as `--body-file` and use `--json` for [structured output](docs/cli-json.md).

| Area | Useful commands and guides |
| --- | --- |
| Stories | Find earlier work with `dpek story recall --id 123` or `dpek story search "export"`. [Refine a story](docs/refine-met-vragen.md) or [plan, resume and verify it](docs/autopilot.md). |
| Pull requests | Inspect `dpek pr show --pr 42`, `dpek pr checks --pr 42` or `dpek pr changes --pr 42 --files-only`. [Choose a draft or gather evidence](docs/benchmarks/pr-choices/README.md) before publishing. |
| Builds and reviews | Use `dpek pipeline runs` to find a build. Follow a PR with `dpek watch --pr 42`. [Choose notifications](docs/notifications.md). |
| Multiple repositories | In a worktree set, `--all-repos` works with `commit`, `pr create`, `pr update`, `pipeline follow` and `status`. [How sets and branch cleanup work](docs/how-it-works.md) |
| Team tools | [Azure DevOps administration](docs/devops-inventory.md) · [Microsoft Fabric](docs/fabric-inventory.md) · [dbt](docs/dbt-inventory.md) · [Feasibility checks](docs/feasibility.md) · [Learn from changes](docs/learn.md) |
| Agent work and budget | See ongoing jobs with `dpek jobs list`. A monthly reference (`dpek budget monthly 100`) supports conversion (`dpek budget convert 5`). Use `dpek budget set --usd 5` to set a chat limit. [How usage is measured](docs/how-it-works.md) |

**Before removing branches**, preview `dpek branch cleanup --dry-run`. Cleanup can delete local and remote branches for completed PRs. Regular `status` can also trigger it once a day. Abandoned PRs require `--abandoned`.

## Benchmarks

### How CI/CD checks the results

| When | What gets checked |
| --- | --- |
| [Pull request](.github/workflows/ci.yml) | Linux builds the CLI, runs tests, checks skills and exercises [10 offline workflows](cli/scripts/release-check.mjs), including a lost response and late feedback. Separate jobs test the extension and [installation on Linux and Windows](.github/workflows/tarball.yml). Manual CI adds full Windows tests. |
| **Offline release checks** | The job verifies recorded measurements, tables and chart labels. See the [agent comparisons](docs/benchmarks/round-16/README.md#check-the-numbers), [41 tasks](docs/benchmarks/round-16/skills.md), [CLI release results](docs/benchmarks/1.8.2/README.md) and [startup timings](docs/benchmarks/cli-startup/README.md). A failed check turns the job red. |
| [Version tag](.github/workflows/release.yml) | The tag must match the package and main. Linux checks, both installation tests and the archive checksum must pass before publishing to npm. The workflow skips existing versions. After publication it checks the download and installation again. A failure at that stage flags an already published version. |
| [Local release](docs/release-local.md) | Maintainers can run the build, tests, skill checks, offline workflows and installation checks locally. Merging to main alone publishes nothing. |
| [Real-agent comparison](docs/benchmarks.md#registered-agent-comparison) | A separate run uses model quota to measure completed work, approval timing and resource use. CI checks the saved results. It does not rerun paid conversations or promise a speed improvement. |

[Repeat a comparison](docs/benchmarks.md#repeat-a-comparison) from a source checkout. In `cli/`, run `npm run bench:reports` to verify published figures offline. After building, `npm run bench -- --matrix` exercises [14 scenarios at three delays](cli/scripts/bench-offline/README.md). Use `npm run --silent bench:repeat` to preview the [agent experiment](cli/scripts/bench-agents/README.md). Only `--run` starts real model calls.

## Coming from aihub

DPEK replaces aihub through 2.0.69. Install the new package, then run `dpek legacy remove` to preview the cleanup. Review the list before choosing `dpek legacy remove --yes`. Reinstall the skills with `dpek skills install` and check the result with `dpek doctor`.

The cleanup keeps edited files and aihub settings. Git-tracked files require `--tracked` and a team decision. In a team repository, `dpek init` proposes an updated `AGENTS.md` block. [See which settings, templates and open PRs carry over](docs/legacy-removal.md#aihub-2x).

## Coming from the old AI Context Hub

For the earlier `hub` command and Kotlin core, start with the same `dpek legacy remove` preview. To retain the old Hub's settings and logs, include `--keep-data` when confirming removal. Use `--repos` to include other checkouts in the preview. [Check exactly what the cleanup removes](docs/legacy-removal.md).
