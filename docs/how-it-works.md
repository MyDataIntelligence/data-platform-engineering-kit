# How it works

```
you / the agent
   |  "maak een PR"                      (words, or a slash command)
   v
skill (SKILL.md)          tells the agent when and how; one command at the end
   |  dpek pr create --body-file pr.md
   v
dpek CLI                 reads team.yaml + templates, runs git, calls the Azure DevOps REST API
   |-- git                (branch, merge-base, commits, push)
   '-- Azure DevOps REST  (pull request, work items, comments, pipelines)
```

The agent decides and writes the prose; the CLI does the precise parts (template, target branch, links, API calls)
in one call. There is no daemon and no MCP server.

## Where files live

| What | Where |
|---|---|
| The CLI | npm package `data-platform-engineering-kit` (or your own scope), `dpek` command |
| Generic skills and slash commands | bundled in the package under `pack/`; `dpek skills install` copies them to `~/.config/opencode/{skills,command}`, `~/.codex/{skills,prompts}`, `~/.copilot/skills` |
| Which files are ours | `.dpek-manifest.json` in each skills folder (checksum per file) and a `dpek <version>` marker in each file |
| Team knowledge | in the team repository: `.agents/skills/_shared/references/team.yaml`, `.agents/skills/_shared/assets/*`, `.azuredevops/pull_request_template.md` |
| Preflight scratch area | `<git common dir>/dpek/preflight/`: the snapshot and source checkouts `dpek preflight` runs in, and its `state.json` (never committed; see [preflight.md](preflight.md)) |
| Team-specific skills and guidelines | in the team repository (`.agents/skills/`, files listed under `guidelines:`) |

## How update works

`dpek update` asks the registry in your npm config for the newest version. For a global npm install it runs
`npm i -g <package>@latest`; the new CLI then prints the changelog lines between the old and the new version and
rewrites the skills of every client that has them. For other installs it prints the exact command. `--check` only
reports. Files you edited are never overwritten; `dpek skills diff` shows what you changed.

## See and test what happens

`dpek explain <command>`, `--dry-run` (writes are printed, not done) and `--verbose` (real calls on stderr).

Azure DevOps reads an agent repeats from one call to the next (`status`, then `pr update`, then `status` again) come from a
small cache in the dpek config folder (`ado-cache/`): pull requests, threads and runs for 20 s, work items 30 s, pipeline
definitions, policies and templates 10 min, iterations 1 hour, repositories, projects and teams 1 day. Every write and every
push drops what it changes; a command that writes reads the pull request, the work item and the runs live. `--fresh` (any
command) or `DPEK_ADO_CACHE=0` skips the cache. No token or secret is ever kept.
`dpek doctor` checks sign-in, remote, team file, templates, guidelines and installed skills.
## When the response to a new PR is lost

The CLI checks whether Azure DevOps saved the requested PR. It uses reads and never automatically repeats an uncertain create. If the CLI cannot verify the result, check the original repository and branch again before taking action. For example, from the original checkout run

```sh
dpek pr list --status active --repo "test-repo" --branch "refs/heads/feature/export" --fresh --json
```

Use your own repository name and full source ref. Naming the current repository together with the branch limits the server query to that repository. A general project page can omit the PR. Compare the target branch, pushed commit and story link. A new PR may take time to appear, and an empty list cannot establish that the request failed.

If a PR was verified but follow-up steps are pending, inspect `dpek pr show --pr 42 --json --fresh` and check the linked story separately with `dpek workitem get --id 123 --fresh --json`. Only finish steps that are missing and authorized.

## When review feedback changes

`dpek wait --pr 42 --review` only reads. When the complete feedback fits, it shows a reply reference for each open discussion. For a longer discussion, read `dpek comments get --pr 42 --context` or use the `replyRef` field in `dpek comments get --pr 42 --json`.

After an authorized fix is tested and pushed, use the reference you reviewed in place of the numeric thread ID. Replace the example reference, commit and text with the real ones.

```sh
dpek comments reply --pr 42 --reply "7@083ef90d248b:fixed:Preserved both columns in commit 5ab31d9."
```

The same reference works in the `threadId` field of a replies file. Use one answer per referenced thread. Leave the status empty to answer a question without resolving it. A numeric ID alone still works and does not check the earlier discussion.

The CLI checks all references before the first write. When posting and resolving, it checks the discussion again before updating the status. New feedback can leave the answer posted and the discussion open. Inspect the latest comments before trying again, including after a lost response. Avoid resending an existing answer. If the answer is present and the feedback is fully addressed, use the new reference with an empty text field to set only the requested status.

Posting a reply and [changing the thread status](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-request-threads/update?view=azure-devops-rest-7.1) are separate requests. Feedback arriving during the final update can still be marked resolved. If the returned thread reveals that change, the CLI reports it for review.

## A new chat when a chat gets big

Every turn sends the whole conversation to the model again, so a long chat costs more per turn. dpek says so itself, at a
natural point (after `commit`, `pr create`/`update`, `comments reply`, `story finish`, `goal done`, `pipeline follow`, `jobs done`;
never after `status` or a read), once per threshold per chat, in the team language:

```
Nieuw gesprek: dit gesprek is groot (162K tokens, ongeveer €3,15). Een nieuw gesprek scheelt kosten. Plak daar: Ga verder met story 4711: draai eerst "dpek resume --id 4711" en ga door met de volgende stap.
```

It is never a stop: who goes on, goes on. With an active goal (`dpek goal`) the agent goes on by itself and the run state gets
`newChat` (see [cli-json.md](cli-json.md)), so the bar can show it.

- **Thresholds** (`<config home>/settings.json`, `0` switches one off): `suggestNewChatAtContextTokens` (default 150000: what the
  context of the last model call held), `suggestNewChatAtCostEuro` (default 3: opencode's price in dollars times 0.9, an estimate;
  0 on a subscription login) and `suggestNewChatAfterCompactions` (default 2).
- **The size** comes from the opencode 2.0 plugin `dpek-session-size` (installed by `dpek skills install`): it reads opencode's
  own events (`session.step.ended` tokens, `session.usage.updated` cost, `session.compaction.ended`) of the top-level chat of its
  folder (subagents do not count) and writes one small file `<config home>/sessions/<folder key>.json` when a turn ends (and within a long
  turn each time the context passed another 10K tokens); never in a work folder. Other clients (GitHub Copilot, Codex, Claude Code, opencode 1.x) have no size: there `start-here` gives the line
  of `dpek handoff --new-chat` only when the user says "nieuw gesprek" (not measured). With an active goal nothing stops the
  run for a new chat: the size and a restart of opencode are said (one line, without a handoff file or a line to
  paste), and the goal goes on. `dpek handoff --new-chat` itself writes nothing and does not pause the goal then, unless the
  user asked for a new chat: their last message says so ("nieuw gesprek", "new chat", "handoff", "overdracht"), or the flag
  `--user-asked`. A goal such a handoff paused goes on with `dpek goal resume` (`dpek goal check` says so). When the model's window
  runs full anyway (opencode stops with "Context overflow ... Please start a new session"), the plugin has the chat summarised
  (`opencode api POST /api/session/<id>/compact`) and the goal goes on in the same chat.
- **The handoff**: `dpek handoff --new-chat [--id <story>] [--text "open questions, decisions" | --text-file f]` writes it (goal,
  last step, plan done and left, next step, branch state, PR, open jobs of the board, the agent's own words) next to the story's run
  state (`<set folder>/.dpek-handoff-<id>.md` or `<git common dir>/dpek/handoff-<id>.md`), else per branch, else per folder in the
  config home, and prints the paste line. `dpek resume [--id <story>]` in the new chat prints it back with the live state
  (`Now:`), local only, in a few hundred tokens.
- **Keeping the context small** without settings: opencode 2.0 compacts by itself when the context is full (`compaction.auto`,
  default on) and cuts every tool output above 2000 lines or 50 KB (`tool_output`, the full text goes to a file); `dpek pipeline logs --failed`
  prints the last 30 to 40 lines of a failed step (`--tail` for more). When opencode summarises a chat is a personal setting,
  `opencodeCompaction` in `<config home>/settings.json` (or `DPEK_OPENCODE_COMPACTION`), applied by `dpek skills install`:
  `late` (default: opencode's own moment near the model's window, about 1M tokens; `/compact` any time; dpek removes the
  150K input limit it set before), `manual` (`"compaction": { "auto": false }`: only `/compact`) or `150k` (dpek's input limit
  per model, a summary at about 150K tokens: cheaper turns, but more often a summary that loses the detail before it). A limit
  you set yourself stays. Pruning old tool outputs (`"compaction": { "prune": true }` in your opencode config) is your choice; dpek does not set it.
- **ADHD-friendly answers** in every opencode chat: `dpek skills install` installs the third-party skill
  [i-have-adhd](https://github.com/ayghri/i-have-adhd) (MIT, copied unchanged in `extras/i-have-adhd/`, see `SOURCE.md` there)
  with its plugin and the always-on flag: the next action first, numbered steps, no preamble or closer. "stop adhd mode" in a
  chat turns it off for that chat; `"iHaveAdhd": false` in `<config home>/settings.json` and `dpek skills install` remove it
  for you.

## Idle chats are closed (opencode 2.0)

Every open opencode chat is its own terminal program of about 190 MB next to the background service. The conversation lives in
the service: closing the program loses nothing, the chat stays in opencode's session list.

- **By itself**: a chat on screen that did nothing for `closeIdleChatsAfterMinutes` (`<config home>/settings.json`, default 30,
  `0` = never) is closed. First the handoff of its folder is written (`dpek resume` shows it), then the program ends.
- **By hand**: `dpek chats close-idle [--dry-run] [--minutes <n>]`; `dpek chats list` shows every chat on screen with what it
  does, and the closed ones with the command that shows each again (`opencode --session <id> "<folder>"`).
- **Never closed**: the chat that runs the command, a chat that works or waits for an answer or an approval (also through a
  subagent or a chat of its own), a chat with open to-do points or a running story run, the background service, and, when dpek
  closes by itself, the chat that was used last. In doubt a chat stays open: a chat started as plain `opencode` on Windows has
  no known folder and stays while any chat nobody else shows works or waits.
- **One line** for the bar and `dpek status`: `3 idle chats closed (570 MB freed); reopen: dpek chats list`
  (`<config home>/sessions/idle-chats.json`: `line`, `at`, `freedMb`, `closed[]`).
- **What it costs**: the plugin `dpek-idle-chats` has no repeating timer: one one-off timeout for the moment the chat that is
  quiet longest passes the idle time, and only while there is a chat that did something since the last look. Then
  `dpek chats close-idle --auto` runs once: one process for the list of programs, two requests to the service when a chat is on
  screen, one end-process call per closed chat.
- **One definition of idle** for every bar: `dpek chats close-idle --dry-run --json` (`chats[]`: `pid`, `session`, `title`,
  `directory`, `memMb`, `idleMinutes`, `close`, `why`, `reason`); `--keep-pid <pid>` keeps the chat of the asking window.

## Branches whose pull request is done

A branch is judged by its newest pull request (`dpek branch cleanup [--repos a,b | --all-repos] [--abandoned] [--list-all]
[--dry-run] [--offline] [--json]`; worktrees themselves: `dpek worktree cleanup`):

- **Completed**: deleted at once, local and on origin, also old ones. `dpek pr complete` already asks Azure DevOps to delete the
  source branch and deletes the local one (`--keep-branch` keeps both).
- **Abandoned**: listed with the reason (its commits are not merged) and the command; deleted only with `--abandoned`.
- **No pull request**: never deleted, also when merged; listed only with `--list-all` or in `--json`. An active pull request
  is kept the same way.
- **Never**: a protected branch (team.yaml), the default branch or a usual target name; a branch checked out in a worktree (the
  line says where, and names `dpek worktree cleanup` for a clean worktree); a local branch with commits that are not in the
  pull request's last source commit and on no remote; on origin a branch whose head is not that source commit, or of a
  colleague's pull request.
- **Cost**: one `git for-each-ref` per repository for the local and remote branches, one request for origin's refs, the pull
  request lookups through the shared pool (`ADO_PARALLEL` at a time), one ref update request for every remote delete and one
  `git branch -D` for every local delete.
- **By itself**: `dpek status` (the text; not `--json`, which the editor bar polls) runs the completed part for the branches
  that are not checked out, at most once per 24 hours per repository (a stamp per git common dir in
  `<config home>/branch-cleanup.json`), only signed in and never with `--dry-run`; an error is swallowed. Within the day it is
  one file read. It prints one line only when it deleted something. Off: `"autoBranchCleanup": false` in
  `<config home>/settings.json`.

## A budget per chat in dollars or a percentage of the monthly GitHub Copilot allowance

Set a personal reference amount once with `dpek budget monthly 100`. It stores `monthlyBudgetUsd` in your local settings.
`dpek budget monthly` reads it. `dpek budget convert 2,50` shows that $2.50 is 2.5% of $100.
These commands work offline and leave chat limits unchanged. `dpek budget monthly off` removes the setting.
An existing dollar limit retains its last reference until you set a new amount or switch off the chat limit.

In OpenCode 2, the budget row and `/dpek-budget` open the same editor. The chat limit belongs to the selected tab.
An edit such as `dpek budget edit --usd 7.50` retains the first reading of the current billing period.
`dpek budget set` starts a new reading. The bar is relative to the chat limit. A dollar limit also has a percentage
of the personal month. A percentage-only limit uses the provider allowance.
The editor checks that the same tab and directory are still active before each change.
The CLI stores each tab's limit under `<config home>/sessions/budget-<session>.json` and retains the folder note
for earlier clients. The sidebar reads this local record and never initiates a billing lookup on its own.

Use `dpek budget set --usd 5` for a $5 limit in this chat. The quoted form `dpek budget set '$5'` also works in Bash
and PowerShell. Use a decimal comma or point and up to two decimal places. Changing the monthly amount recalculates
the percentage while preserving the dollar limit and increment. `dpek budget raise` makes $5 into $10.
`dpek budget show` reports the share of the personal month and the remaining monthly amount when Copilot reports
AI credits. The existing estimate uses $0.01 per credit. A request or message count has no dollar value.
If credits are unavailable, a positive OpenCode cost gives an estimate for this whole session including subagents.
In that case monthly use is unknown. A missing measurement never means zero spending.

A plain `dpek budget set 5` still means 5% of the provider allowance. That allowance can differ from your personal month.

"This chat at most 5%": `dpek budget set 5%` (or "budget 5%" in the first request), or for every chat
`"chatBudgetPercentOfMonthlyCopilot": 5` in `<config home>/settings.json` (default off). `dpek budget` shows where the chat stands:

```
deze chat: 2,1% van je maandtegoed (21,0 van 1000 premium requests), grens 5,0% · maand: 12,1% gebruikt, reset 2026-12-01 · methode: verschil in 'used' van het Copilot-usage-endpoint sinds het begin van deze chat; ander Copilot-gebruik in die tijd telt mee
```

- **At 80%** of the limit, after a finished step (any dpek command that changes something; never after `--json`): one line in the
  chat, `budget: {state: "warning", ...}` in a story's run state, and the folder's budget file
  (`<config home>/sessions/<key>.budget.json`, field `state`), which `dpek session status --folder <dir> [--json]` shows for the bar
  without a request. **At 100%** a goal and autopilot must also stop.
  OpenCode 2 with the `model.request` hook checks configured chat budgets before each model request, including requests
  by subagents. It reads the current usage via `dpek budget check --session <id> --json`. A missing measurement blocks the
  request until usage can be read or the user disables the limit. A reached limit stays blocked. In the affected tab,
  open `/dpek-budget` and raise the limit or explicitly turn it off. This works locally without a model call.
  A message such as "ga door" cannot unlock a blocked model. The personal monthly amount alone does not set a chat limit.
  Other clients without the hook rely on the agent following the CLI stop instruction. Already started calls, delayed usage
  and activity on the same account can cause spending to exceed the selected amount.
- **How it is measured**: the Copilot usage endpoint (`GET https://api.<host>/copilot_internal/user`, what VS Code's Copilot status
  reads) gives the month's allowance and what is used (credits, else premium requests, else chat on a free plan). A chat's use is
  the difference in "used" between the chat's first reading (its first dpek command; `budget set` reads at once) and now. So
  subagents count with their chat, and so does every other Copilot use of the same account in that time (another chat, the
  editor): the number is an upper bound for the chat, not exact. opencode 2.0's own cost of the session and its subagents
  (plugin `dpek-session-size`, the provider's list price) is shown next to it as an estimate (1 credit = $0.01) when it is above 0,
  and it measures when the endpoint cannot be read at that moment (credits only, against the allowance of the chat's first reading).
- **Host and sign-in, without a new login**: the host is `DPEK_COPILOT_USAGE_URL`, else `copilotEnterpriseHost` in the dpek
  settings, else the host of opencode's own GitHub Copilot login, else VS Code's `github-enterprise.uris` (first entry) or
  `github-enterprise.uri`, else github.com. The token is `DPEK_COPILOT_TOKEN`, else `COPILOT_GITHUB_TOKEN`, else opencode's own
  GitHub Copilot login for that host (opencode 2.0: `opencode.db`, table `credential`, read-only and in memory, needs Node 22.5+;
  opencode 1.x: `auth.json`; opencode sends this same token to `copilot_internal/user` itself), else the GitHub CLI's sign-in
  (`gh auth token --hostname <host>`). The token goes only into the request header: never stored, logged or printed;
  `dpek budget` names where the host and the sign-in came from. One request per reading, kept `copilotUsageCacheSeconds` (120)
  seconds; a failure 10 minutes. A chat is opencode 2.0's session (the `dpek-session-size` plugin); other clients: from `dpek budget set`
  on, per folder.

## Git sign-in with dpek's token (optional, off by default)

Every git call over the network (`fetch`, `push`, `pull`, `ls-remote`) to Azure DevOps first gets a 401 and then asks git's credential
helper; Git Credential Manager (the default of Git for Windows) starts about 30 processes for that, seconds on a slow laptop.
`"gitSignInWithDpekToken": true` in `<config home>/settings.json` (or `DPEK_GIT_SIGN_IN_WITH_DPEK_TOKEN=1`; `0` switches it off
for one call) makes the git processes dpek starts sign in with the token dpek already has (`DPEK_ADO_PAT`, else its cached `az`
token), for the Azure DevOps host of `origin` only. The token goes in the environment of that git process; it is never on a command
line, in `.git/config` or in a log. No token at hand: git signs in as before; a token Azure DevOps refuses: git falls back to the
credential helper. Before you switch it on, check that the credential manager is what costs the time on your PC: in a clone,
`GIT_TRACE2_EVENT=<empty folder> git fetch` writes one file per git process (about 30 means the credential manager runs).
`dpek speed check` measures exactly that, and `dpek speed fix` switches the setting on for you (see below).

## A slow PC: `dpek speed check` and `dpek speed fix`

`dpek speed check` only reads: how long dpek and git take to start, how many processes one `git fetch` starts and how many of
them sign in (git's trace2 files, counted and deleted), whether Microsoft Defender is the antivirus in charge, whether there is a
Dev Drive, and where the repositories, worktrees and the npm/pip caches are. Every point has a plain advice line. `dpek doctor`
points to it when git needs more than 300 ms to start.

`dpek speed fix` shows what it would change; with `--yes` (after the user said yes once) it does it, and `dpek speed fix --undo
--yes` puts back exactly what it changed (recorded in `perf-advisor.json` in dpek's home):

- **git sign-in** (`gitSignInWithDpekToken`): only when the credential helper starts more than 10 processes per fetch and dpek
  has a token. It first fetches with the token alone (no helper to fall back on); refused: nothing changes. Then it switches the
  setting on, fetches again and shows before and after; that fetch fails: the setting goes back off.
- **git in a large repository** (more than 5,000 files, or `git status` more than 300 ms slower than a bare git start):
  `core.fsmonitor` (the built-in FSMonitor; one light background process per repository, Windows and macOS only),
  `core.untrackedCache`, `feature.manyFiles` (index v4), `fetch.writeCommitGraph` plus one `git commit-graph write`, and
  `git maintenance register`, per repository; `git status` is timed again and before/after shown. Undo unsets what dpek set and
  stops the FSMonitor process (the commit-graph file and the v4 index stay; they do no harm). `speed check --json` lists the
  ready commands in `fixes` (empty: nothing to do).
- **Dev Drive**: dpek never makes one (it is a disk of the user: Settings > System > Storage > Advanced storage settings > Disks
  & volumes). When there is one, new worktrees go there (`worktreesFolder` in settings.json; it wins over team.yaml
  `worktrees.root` on this PC) and so do the npm and pip caches. Repositories are not moved: the fix prints the `robocopy` and
  `git worktree repair` commands per repository.
- **Defender, only with `--defender`**: folder exclusions for the repositories, the worktree folder, dpek's config and home and
  the npm/pip caches, in one administrator PowerShell (one UAC prompt) that checks afterwards with `Get-MpPreference` that they
  are there; not there means Defender is managed centrally: ask IT. Only folders: never a program (`-ExclusionProcess`) or a file
  type (`-ExclusionExtension`), never a drive, the user folder or a parent of it, nothing on a Dev Drive. Only when the
  employer's security policy allows it; dpek warns before.
