# Data Platform Engineering Kit for VS Code

A thin shell over the [`dpek` CLI](../README.md). Publisher `FerronHooi`, name `dpek`.

## Azure pipeline branches and advice

Open a saved pipeline YAML file on any branch. Choose **DPEK: Manage Azure Pipeline Branches…** from the Command Palette, Explorer or editor. The first list uses cached origin refs. Select a repository to see its revision, choose a cached branch or type a branch name. **Refresh branches from Azure DevOps** reads the latest published branches.

The branch picker suggests your current Git branch first when the full name matches a branch in the selected repository. It identifies an existing match. If the branch is missing, keep the current ref, refresh online or choose another branch. Ordinary runs still use the YAML until you explicitly select a branch for one run or save a change.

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

- **Mijn kennis → Fouten** lists the solution status, count and source with CLI 1.7.0. Select a failure to inspect the cause, fix and recorded retest. Choose **Privéoplossing vastleggen** to save those three details locally against that failure. Follow a linked note back to its failure with **Bijbehorende fout bekijken**.
- **Status bar** (the main entry): story and branch, pull request with votes, pipeline, open review threads, Fabric runs of the branch's workspace, and events from `dpek watch --mine`. Quiet repositories show one item.
- **Panel** ("DPEK" next to Problems/Terminal): the same chips, the next step, action buttons, the Fabric run table and the events.
- **[Personal preferences](../docs/preferences.md)** are available from the person icon or **DPEK: Persoonlijke voorkeuren (Preferences)**. Review a proposed change, edit a rule or change learning mode. The bar uses its existing read. Opening the picker runs `dpek prefs profile --json` once. The selected `/voorkeuren` action goes to the chat input for you to send.
- **Chat actions** put the matching command (`/pr`, `/review`, `/commit`, ...) in the chat input for you to send. Set `dpek.chatTarget` to `copilot`, `opencode` or `auto`. Auto uses an open opencode terminal when available and Copilot Chat otherwise. Deployment controls run the CLI directly.
- **The chat opens with the `dpek` agent.** In Copilot Chat the text goes in the input with the agent `dpek` selected (setting `dpek.chatAgentName`; installed by `dpek skills install`). If it is not installed the default agent mode is used and the install command is offered once. With opencode the text goes to the opencode terminal; start opencode with `--agent dpek`.
- **Branch menu** (Explorer right-click and Source Control menus, DPEK > Branch): Reset to Branch or Commit, Check for Merge Conflicts, Clean Up Unrelated Changes, Squash Branch Commits, Switch Branch. Plain git in the extension; destructive steps ask first and list the files.
- **Worktree Sets** (Explorer view): one branch in several repositories, in one folder with one workspace file. Create, open, add repositories, sync, push, create pull requests (opens the set and puts `/pr` in chat), remove, clean up merged worktrees, repo groups. The git code is the one of Worktree Maker. Settings `dpek.worktrees.*`.
- **PR review threads in the editor**: the open threads of the branch's PR (`dpek comments get --json`) appear as comment threads on the files, with Resolve, Won't fix, Reactivate and Reply (`dpek comments reply --reply "<id>:<status>:<text>"`) and "Fix in chat" (a prompt with the thread goes to your chat with the dpek agent, same chatTarget logic).
- **Panel height**: VS Code gives extensions no way to set the height of a panel, so the DPEK tab opens as high as your panel is. The strip itself is 30 px; drag the panel border down once and VS Code remembers it.
- **No logic here.** A refresh is one `dpek bar --json` process (status, checks of the active PR, Fabric failures and logs, watching, events), spawned with a time limit; with a dpek CLI older than `bar` it falls back to the separate reads (`status`, `pr checks`, `fabric failures`, `fabric logs`, `watch list`, `watch events`). Fabric is asked again after 3 minutes, but a branch without a Fabric workspace (or without a Fabric sign-in) is asked once until the branch changes, the settings change or you refresh. Without an Azure DevOps sign-in the status bar shows "not signed in" within a second instead of waiting for every read to fail. Events are read from the files `dpek watch --mine` stores in `~/.dpek/events`.
- **Low load, silent by default.** The bar reads status after the window opens, on a branch change, when the window regains focus after five minutes, and after DPEK records a change such as a push in the Git journal. Journal refreshes are combined over three seconds and respect `dpek.refreshIntervalSeconds` (default 60, minimum 15). During a pipeline run the bar checks after 1, 2, 4 and then every 5 minutes. Automatic refresh pauses while the window is in the background. Fabric reads are cached for at least 3 minutes.
- **Performance log (on by default, local only).** The extension logs what it costs: activation per phase and its activation event, every command and status read (name, duration, ok), every child process (`git`, `dpek`, `az`: program, masked arguments, duration, exit code, `windowsHide`, how many ran at once), the timers and file watchers with their interval or glob and how often they fired, the notifications, and every 60 s (30 s with `dpek.performanceLog.level: verbose`) the event-loop delay p50/p99/max, CPU and memory of the extension host. JSON lines in the extension's global storage under `perf/dpek-perf-<date>.jsonl`, at most 10 MB per day, 7 days kept, written buffered and asynchronously. Never tokens, PATs, passwords, e-mail addresses, URL queries, commit messages or file contents; paths are relative to the workspace. **DPEK: Show Performance Report** summarises the last 24 h (slowest actions, processes per minute, activation phases, event-loop p99, timers and watchers, notifications); **DPEK: Export Performance Log** saves the last 7 days as one `.jsonl` to share; `dpek doctor` shows where the log is and its 24 h summary. Off with `dpek.performanceLog.enabled: false`.
- **CLI missing or too old:** the status bar says so, the panel shows one message with `npm i -g data-platform-engineering-kit` (needs 1.0.0 or newer).

## Develop

```sh
npm ci
npm run typecheck && npm run test:unit   # unit tests run against a fake dpek (test/fake-dpek.mjs + fixtures)
npm run package                          # ../build/data-platform-engineering-kit-<version>.vsix (not tracked)
```

What replaces what in the frozen 2.x extension: [../docs/vscode-inventory.md](../docs/vscode-inventory.md).

Live check: install the `.vsix` in an isolated profile (`--user-data-dir`, `--extensions-dir`), never your own.
