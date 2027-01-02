# Data Platform Engineering Kit for VS Code

**Extension 1.2.0** · [DPEK CLI 1.8.2](#get-started) · VS Code 1.95+ · `FerronHooi.data-platform-engineering-kit`

**See what is holding up your pull request without leaving the editor.** The status bar shows the story, branch, review votes, pipeline and open comments. The **DPEK** panel beside Terminal shows the next step, Fabric runs and recent events.

## Get started

1. Install the extension and the [DPEK CLI from npm](https://www.npmjs.com/package/data-platform-engineering-kit). The CLI needs Node.js 22+ and Git. Run `npm i -g data-platform-engineering-kit`, then `dpek skills install` for chat actions.
2. Open your team's repository and run `dpek doctor` in the integrated terminal. Check Azure DevOps access, the remote and the templates.
3. Choose **DPEK: Refresh status** in the Command Palette. Select the PR or pipeline in the status bar, or open the **DPEK** tab beside Terminal. A quiet repository shows one status item.

If the CLI is missing, choose **DPEK: How to install the dpek CLI**. Basic status needs CLI 1.0.0 or newer. Pipeline advice and feature deployments require CLI 1.8.0 or newer.

## Choose your next action

| Situation | What to do |
| --- | --- |
| A reviewer asks for a change | Open the comment on the relevant line. Choose **Fix in chat** to prepare a prompt. **Reply**, **Resolve**, **Won't fix** and **Reactivate** update the thread directly. |
| The build failed | Open the run and inspect the failing step. For a deployment, use **Show failed step log** and [AI help](#feature-deployments) to prepare a diagnosis or fix. |
| A story spans repositories | Open **Worktree Sets** to work on one branch across repositories, sync or push changes, or prepare `/pr` in chat. |
| You need a different pipeline branch | [Preview the revision](#azure-pipeline-branches-and-advice) before choosing a one-off validation or a saved YAML change. |
| You want to see what will deploy | Start with **DPEK: Preview Deployment Impact…**. The selected file highlights its place in the full plan. |

### What goes to chat?

Chat shortcuts such as `/pr`, `/review` and `/commit` prepare text for you to send. Set `dpek.chatTarget` to `copilot`, `opencode` or `auto`. The default `auto` uses an open OpenCode terminal when available and Copilot Chat otherwise.

Copilot Chat selects the agent set by `dpek.chatAgentName`, normally `dpek`. If it is missing, the extension uses the default agent mode and offers installation once. For OpenCode, start `opencode --agent dpek`. Git operations, review thread actions and deployment controls can act directly. Check the target before confirming.

## Azure pipeline branches and advice

Open a saved pipeline YAML file on any branch. Choose **DPEK: Manage Azure Pipeline Branches…** from the Command Palette, Explorer or editor. The first list uses cached origin refs. Select a repository to see its revision, choose a cached branch or type a branch name. **Refresh branches from Azure DevOps** reads the latest published branches.

The branch picker suggests your current Git branch first when the full name matches a branch in the selected repository. If the branch is missing, keep the current ref, refresh online or choose another branch. Ordinary runs still use the YAML until you explicitly select a branch for one run or save a change.

- **Validate once locally…** checks a repository branch for this validation only. Review the selected revision and snapshot before running the scripts. The YAML stays unchanged.
- **Preview YAML change…** checks the branch in Azure DevOps. Inspect the file, line, old ref, new ref and resolved commit. **Save YAML change** updates only that ref in the saved file. No checkout, staging, commit, push or build occurs.
- **Preview on Azure DevOps…** needs the matching pipeline ID. It expands the published YAML once without queuing a build. Use this for another **self** branch. Your checkout stays unchanged.

The deployment preview and recorded run show repository branches under **Pipeline YAML**. Check **Declared**, **Selected** and, when Azure DevOps reports it, **Observed** to see which revision was used.

On any branch, right-click a saved YAML file in Explorer or the editor, or use **DPEK: Suggest Azure Pipeline Improvements…**. Select a finding for its evidence, suggested change and verification steps. You can jump to the line or open Microsoft Learn. The local review includes local templates, identifies unavailable sources and never edits files or starts builds. It requires DPEK CLI 1.8.0 or newer.

## Feature deployments

Use **DPEK: Deploy…** in a trusted local repository with DPEK CLI 1.8.0 or newer. On supported feature branches the status bar and the **DPEK** panel next to Terminal show the same deployment. In a multi-root window the active editor selects the repository. Check the branch, workspace and revision before confirming an action.

- **Preview changes** shows the snapshot, baseline, dependencies, all changes and planned steps. Select a **Pipeline YAML** row to see the entry file, template revisions and job selected by the CLI. This route is also available on recorded runs. Right-click a file or folder in Explorer and choose **DPEK: Preview Deployment Impact…** to see how it fits into the full deployment. The selection never limits what gets deployed. Save editor changes before previewing.
- **Andere pipeline kiezen…** lists CI and CD pipelines first, including on feature branches without a default CD file. Templates are preview-only. Select a YAML file to preview it or run its validators once. The default pipeline stays unchanged.
- **Pipeline improvements…** opens the same review from a local preview with suggested changes.
- On first use or after changes, select **Review local pipeline…** in a local preview. Local validation can also open this review. Read the actual saved YAML and inspect the source, imports, installable dependencies, pinned revisions and warnings. Scripts and package installers run with your OS permissions outside a sandbox. **Confirm review…** asks for a separate decision to trust this exact plan on this PC. Saving the review starts no run. Changes to the snapshot or plan require a new preview.
- For CI, review the target branch and select **online checks remain** to see what the local run cannot verify. A passing local check leaves a warning when server checks are outstanding. If Azure DevOps has a matching definition, you can preview the pushed commit and confirm a server run against that exact revision. Server runs can change remote resources.
- **Validate locally…** shows the YAML and snapshot before running validators. **Deploy locally…** writes saved changes to the named Fabric workspace after you confirm the snapshot. It includes eligible uncommitted changes and does not commit or push. **Deploy online…** previews the pushed commit and asks before requesting a new Azure DevOps run. Use **Diagnose deployment** to check a blocked target.
- Before a supported DPEK push, choose **Online**, **Local** or **Cancel** for each repository. Online follows the triggered pipeline. Local requests `[skip ci]` and deploys the verified pushed commit. This can suppress normal CI triggers. PR policies may still run. Adding a marker commit to existing work requires separate approval. For a remote editor change with a feature pipeline, open a local working copy and use `dpek commit --push`.
- **View steps** opens a retained read-only snapshot of the YAML or script, or the selected step's log. Use **Show failed step log** to jump directly to the failing step. The Problems panel shows errors only when the CLI supplied a valid source and line. **DPEK: Show Deployment Log** opens the full live log and sends a masked copy to the DPEK output channel. **DPEK: Deployment History…** reopens an earlier run.
- **Stop following** leaves the Azure DevOps build running. **Resume following…** monitors that commit again without queuing a build. Cancelling the build is a separate action. Check for partial writes before retrying a local deployment.
- After a failure, open **AI help…** and choose **Investigate with AI** for a diagnosis or **Fix and test with AI** for a local correction and validation. Both open a masked draft in the selected `dpek.chatTarget`. Review it and decide whether to send it. A new deployment requires a separate choice. Keep the verified cause, fix and retest under **Mijn kennis → Fouten**.

The CLI owns the worker and run history. The normal bar read includes the current status. In a focused window, a visible deployment control can trigger a lightweight compatibility check. Worker updates are combined into a single status read. An open panel or live log also checks an active run about every five seconds, with longer delays after slow responses. Closing the editor leaves the worker running.

## Other features

- **Branch menu** in Explorer and Source Control supports switching branches, checking merge conflicts, cleaning up unrelated changes, resetting and squashing. Destructive actions list affected files and ask first.
- **Worktree Sets** can create or open a workspace, add repositories, manage repository groups and remove merged worktrees. See `dpek.worktrees.*` in Settings.
- **[Personal preferences](https://github.com/MyDataIntelligence/data-platform-engineering-kit/blob/main/docs/preferences.md)** are available from the person icon or **DPEK: Persoonlijke voorkeuren (Preferences)**. Review a proposed change, edit a rule or change learning mode. The picker reads `dpek prefs profile --json` once and prepares `/voorkeuren` in chat.
- **Mijn kennis → Fouten** shows past failures with their source, count and solution status from CLI 1.7.0 onward. Use **Privéoplossing vastleggen** to record a cause, fix and retest locally. Use **Bijbehorende fout bekijken** to return to the failure.
- **Panel height** follows the VS Code panel. Drag its border once to resize it.

## Refresh and diagnostics

The extension reads `dpek bar --json` with a time limit and falls back to individual commands on older versions. The bar includes events recorded locally by `dpek watch --mine`. If sign-in is missing, run `dpek doctor` and refresh after signing in.

<details>
<summary>When does the extension refresh?</summary>

Status updates after opening the window, switching branches, returning after five minutes or recording a change such as a push in the Git journal. Journal events are combined over three seconds and respect `dpek.refreshIntervalSeconds` (default 60, minimum 15). During a pipeline run the bar checks after 1, 2, 4 and then every 5 minutes. Automatic refresh pauses in the background.

Fabric reads are cached for at least three minutes. A missing workspace or sign-in is checked again after a branch change, settings change or manual refresh. Deployment logs have a separate refresh cycle while visible.

</details>

<details>
<summary>Inspect performance or export a local log</summary>

**DPEK: Show Performance Report** summarizes the last 24 hours. **DPEK: Export Performance Log** saves up to seven days as one `.jsonl` file. Review it before sharing. Run `dpek doctor` to find the log and daily summary. Disable logging with `dpek.performanceLog.enabled` set to `false`.

Logging is local and enabled by default. It records activation, command duration and outcome, child processes with masked arguments, timers, watchers, notifications, CPU, memory and event-loop delay. Sampling is every 60 seconds, or 30 seconds with `dpek.performanceLog.level` set to `verbose`. Logs live under `perf/dpek-perf-<date>.jsonl` in extension storage, with a 10 MB daily limit and seven days of retention.

</details>

## Develop

```sh
npm ci
npm run typecheck && npm run test:unit   # unit tests run against a fake dpek (test/fake-dpek.mjs + fixtures)
npm run package                          # ../build/data-platform-engineering-kit-<version>.vsix (not tracked)
```

With access to the source repository, see the [migration inventory for the old extension](https://github.com/MyDataIntelligence/data-platform-engineering-kit/blob/main/docs/vscode-inventory.md).

For a live check, install the `.vsix` in an isolated profile with `--user-data-dir` and `--extensions-dir`.
