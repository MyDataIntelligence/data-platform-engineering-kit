# Data Platform Engineering Kit for VS Code

A thin shell over the [`dpek` CLI](../README.md). Publisher `FerronHooi`, name `dpek`.

- **Status bar** (the main entry): story and branch, pull request with votes, pipeline, open review threads, Fabric runs of the branch's workspace, and events from `dpek watch --mine`. Quiet repositories show one item.
- **Panel** ("DPEK" next to Problems/Terminal): the same chips, the next step, action buttons, the Fabric run table and the events.
- **Actions go to your chat.** A click puts the matching command (`/pr`, `/review`, `/commit`, ...) in the chat input; you press Enter. `dpek.chatTarget`: `auto` (an open opencode terminal, else Copilot Chat), `copilot`, `opencode`. Read-only things (refresh, open the PR in the browser, open the log) run directly.
- **The chat opens with the `dpek` agent.** In Copilot Chat the text goes in the input with the agent `dpek` selected (setting `dpek.chatAgentName`; installed by `dpek skills install`). If it is not installed the default agent mode is used and the install command is offered once. With opencode the text goes to the opencode terminal; start opencode with `--agent dpek`.
- **Branch menu** (Explorer right-click and Source Control menus, DPEK > Branch): Reset to Branch or Commit, Check for Merge Conflicts, Clean Up Unrelated Changes, Squash Branch Commits, Switch Branch. Plain git in the extension; destructive steps ask first and list the files.
- **Worktree Sets** (Explorer view): one branch in several repositories, in one folder with one workspace file. Create, open, add repositories, sync, push, create pull requests (opens the set and puts `/pr` in chat), remove, clean up merged worktrees, repo groups. The git code is the one of Worktree Maker. Settings `dpek.worktrees.*`.
- **PR review threads in the editor**: the open threads of the branch's PR (`dpek comments get --json`) appear as comment threads on the files, with Resolve, Won't fix, Reactivate and Reply (`dpek comments reply --reply "<id>:<status>:<text>"`) and "Fix in chat" (a prompt with the thread goes to your chat with the dpek agent, same chatTarget logic).
- **Panel height**: VS Code gives extensions no way to set the height of a panel, so the DPEK tab opens as high as your panel is. The strip itself is 30 px; drag the panel border down once and VS Code remembers it.
- **No logic here.** A refresh is one `dpek bar --json` process (status, checks of the active PR, Fabric failures and logs, watching, events), spawned with a time limit; with a dpek CLI older than `bar` it falls back to the separate reads (`status`, `pr checks`, `fabric failures`, `fabric logs`, `watch list`, `watch events`). Fabric is asked again after 3 minutes, but a branch without a Fabric workspace (or without a Fabric sign-in) is asked once until the branch changes, the settings change or you refresh. Without an Azure DevOps sign-in the status bar shows "not signed in" within a second instead of waiting for every read to fail. Events are read from the files `dpek watch --mine` stores in `~/.dpek/events`.
- **Low load, silent by default.** No polling. The status is read after the window opened, on a git branch change, when the window gets the focus back after 5 minutes, 3 s after dpek wrote a command of the branch that changes it, such as a pull request, a push or a pipeline run (its journal in the git folder; the extension's own reads do not count; at most once per `dpek.refreshIntervalSeconds`, default 60, minimum 15), and while a pipeline of the branch runs (after 1, 2, 4 and then every 5 minutes). Nothing while the window is not focused; after a slow read the automatic reads wait longer. Fabric reads are cached at least 3 minutes. Nothing pops up on startup.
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
