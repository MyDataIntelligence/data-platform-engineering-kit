# Onboarding

## For a colleague: five steps

No VS Code extension is needed: dpek is a CLI plus skills for opencode, GitHub Copilot (VS Code chat) and Codex. The Data Platform Engineering Kit
extension is an optional view on top of the same CLI.

1. **Have Node 22+ and git**, and preferably the Azure CLI (`node -v`, `git --version`, `az version`).
2. **Install the CLI:** `npm i -g data-platform-engineering-kit` (your team may use its own feed: `DPEK_PACKAGE`, see [self-hosting](self-hosting.md)).
3. **Install the skills:** `dpek skills install`. It writes the skills and slash commands for opencode (`~/.config/opencode`), Codex
   (`~/.codex`) and GitHub Copilot (skills in `~/.copilot/skills`; the slash commands such as `/story-run` as prompt files in VS Code's
   user profile, when VS Code is installed). It prints one note per client about asking before terminal commands.
4. **Sign in to Azure DevOps:** `az login` (or set `DPEK_ADO_PAT`, or sign in once with git's credential manager).
   Signed in to more than one tenant with `az`? dpek asks the organisation which tenant it belongs to and uses that sign-in by
   itself; when `az` has none for it, the message and `dpek doctor` give the command (`az login --tenant <id> --allow-no-subscriptions`).
5. **In your team's repository:** `dpek doctor`. Every line `OK` means you are ready (the `auth` line also says that the organisation accepts your sign-in; `--offline` skips that request). The team settings (`team.yaml`, templates, the
   language of stories and PRs: `language: nl` or `en`; without it dpek writes English and `dpek doctor` says so) come from the repository; when it has none yet, one person runs `dpek team setup` and `dpek init` once
   (below) and the team merges that pull request.

Then work from the chat: say what you want ("maak een PR", "run story 4711") or use a slash command (`/story-run 4711`, `/pr`, `/review`).
`dpek update` keeps the CLI and the skills current. Once a day a command you or the agent type asks the npm registry whether a
newer dpek exists (one read of at most 1.5 s while the command runs, silent when it fails; never with `--json`, in tests or on CI)
and says so in one line after the answer; `dpek doctor` shows it as the line `cli` (`dpek update --check` reads it at once).
Something went wrong? `dpek report` writes one local file to hand over: versions, the doctor checks, the names of your settings and
the failed and last commands and errors of the last days (`--days 3`). Secrets, e-mail addresses, your home folder, this
repository's organisation, project and name, your user and machine name are replaced; branch names, titles and other names stay.
Nothing is sent; read it before you pass it on.

## Install (once per computer)

```sh
npm i -g data-platform-engineering-kit
dpek skills install
```

With a checkout of this repository (it needs read access to the repository) `install.ps1` (Windows PowerShell), `install.sh` (macOS, Linux) or a double-click on `Install-dpek.cmd` do both, run `dpek doctor` and print the next steps; running one again updates. Node is never installed silently: if it is missing the script says so and shows `winget install OpenJS.NodeJS.LTS` (or `brew install node`). Flags: `-Next`/`--next`, `-Uninstall`/`--uninstall`, `-WhatIf`/`--dry-run`. From a pipe set `DPEK_NEXT=1`, `DPEK_UNINSTALL=1`, `DPEK_WHATIF=1` (`DPEK_DRY_RUN=1` for the shell script) or `DPEK_PACKAGE=@org/data-platform-engineering-kit` (own feed, see [self-hosting](self-hosting.md)).

The first command installs the `dpek` CLI (Node 22 or newer). The second copies the generic skills (bundled in the
npm package) and, where the client supports it, the slash commands into the user directories of opencode
(`~/.config/opencode`, honours `OPENCODE_CONFIG_DIR` and `XDG_CONFIG_HOME`), Codex (`~/.codex`, honours `CODEX_HOME`)
and GitHub Copilot (`~/.copilot/skills`). Use `--client opencode|github-copilot|codex|all` to choose clients. Each client gets its
own plain copy. With `--into-repo` the skills go into the current repository instead (`.opencode/`, `.agents/skills`,
`.github/`) for teams that want them there; by default repositories only hold team knowledge.

For OpenCode, installation can add scoped `permission.external_directory` rules for the skills folder (templates next
to `SKILL.md`) and the `stories/proposals` folder under the dpek config home. A headless run can otherwise stop
when it needs permission. The installer leaves a global action and explicit choices for those paths in place. It
does not edit a file with comments. Check `permission:opencode` in `dpek doctor` for settings that need your attention.

The local `.dpek-external-directory.json` record tracks only grants the installer added. `dpek skills uninstall`
removes those grants for the current profile when they are unchanged. Existing grants without a record stay in place.
If several dpek profiles share an OpenCode config, uninstall each from its own `DPEK_CONFIG_HOME` to remove its grants.
If an agent format change cannot finish, the installer keeps the previous agents. Resolve the reported path conflict
and run the install again.

Every installed file carries a `dpek <version>` marker and is recorded with a checksum in `.dpek-manifest.json`.
Re-running the command updates unchanged files, never overwrites a file you edited, and `dpek skills update` rewrites the copies of every client that has them from the bundled pack in one go (edited files
stay and are listed), `dpek doctor` flags copies older than the CLI, and `dpek skills uninstall
[--global]` removes only files dpek wrote and you did not change. After `npm i -g` (or the extension's Update now) the first
dpek command without `--json` does that update by itself for every client whose copies are older than the CLI: files only
(opencode's config is left as it is), one line on stderr that names the files you edited. Such a file stays at its old version;
`dpek doctor` names it as `edited:<client>` while the pack changed it since, until you take the pack's version (delete it, then
`dpek skills update`) or add the changes `dpek skills diff` shows, set its `dpek <version>` marker to the CLI's version and run
`dpek skills update` (from then on doctor names it only when the pack changes it again).

**"dpek is not recognized" in the middle of a chat (Windows).** An `npm i -g` that stopped half-way (an update while
dpek was running, a shell that ended npm) leaves the command moved aside in the npm folder as `.dpek-XXXXXXXX`,
`.dpek.cmd-XXXXXXXX` and `.dpek.ps1-XXXXXXXX`, with no `dpek`, `dpek.cmd`, `dpek.ps1`. The CLI itself is still there; one line puts
the command back (cmd.exe; in PowerShell write `$env:APPDATA` for `%APPDATA%`):

```bat
node "%APPDATA%\npm\node_modules\data-platform-engineering-kit\dist\cli.js" doctor --fix
```

`dpek doctor` shows the state as the line `shims` (with that command when something is missing), `dpek update` repairs it
after its install, and every dpek run on Windows looks once a day (one folder listing, no process) and repairs it with one
line on stderr. dpek has no npm `postinstall` script on purpose: npm runs it while its own install still holds the
moved-aside files.

More: [how it works](how-it-works.md), [adapting without forking](customize.md), [self-hosting](self-hosting.md). `dpek update`
updates the CLI and the skills (`--check` only reports). Alternative without the CLI copy step, with read access to the repository (use your team's own repository URL when you self-host):

```sh
npx skills add MyDataIntelligence/data-platform-engineering-kit -g -a opencode -a github-copilot -a codex
```

## Per team repository (once per team)

```sh
cd <team-repo>
dpek team setup            # detects what it can, writes a proposed team.yaml, lists the open questions
dpek team set <key> <value> # one per answer (the agent asks you and runs it)
dpek init                  # proposes team.yaml and the templates as a pull request
dpek doctor                # checks sign-in, remote, templates and team file
```

`dpek team setup` reads the git remote (organization, project, repository), `origin/HEAD` (default target), the branch
names (feature pattern, release branches), the process of the project (story type, start and finish states), the branch
policies (protected branches, build validation pipelines) and the PR template Azure DevOps already uses; with a Fabric token
at hand also the workspaces named after the repository. What it is sure of goes into the proposal silently; what it can only
guess becomes a numbered question with the choices and the one `dpek team set` command to answer it (at most five). It is not
interactive, so an agent can run it, ask you the questions and run the answers. Detections are cached for a day in the dpek
home. `dpek init` without a `team.yaml` runs the same setup first and stops while questions are open.

The same files are in [`team-pack/`](../team-pack/README.md) (also attached to each release as `data-platform-engineering-kit-team-pack-<version>.zip`) if you prefer to copy them by hand.

`dpek init [--repo .] [--no-pr] [--language nl|en] [--into-repo]` never overwrites existing files. It prefills `team.yaml` from the git
remote and proposes the story and commit templates, a pull request template (only when none exists where Azure DevOps
looks) (team knowledge only; skills and slash commands live in the user folders and are installed by `dpek skills install`; `--into-repo`
also writes the slash commands into `.opencode/command/` and `.github/prompts/`). With the pack it also proposes (each only when missing) `.github/instructions/<area>.instructions.md` skeletons with `applyTo:` front matter and empty rule bullets for the file types the repository really has, and a short marked block in `AGENTS.md` (created, or appended when the file has no dpek line); `--no-instructions` and `--no-agents-md` skip them. It creates the branch `feature/dpek-team-pack`,
commits, pushes and opens a pull request that lists created and skipped files; review and merge it. With `--no-pr` it
only writes the files. `dpek doctor [--json]` prints one `OK` or `FIX` line per check (Node, git, remote, sign-in
method, `team.yaml` against the schema, keys it could only guess as `dpek team set` lines, Fabric token, PR template location, skills per client) with the fix.

## Daily use

Say what you want ("maak een PR", "verwerk de comments") or use a slash command: `/pr`, `/pr-update`, `/cherry-pick`,
`/story`, `/refine`, `/story-run`, `/review`, `/watch`. `dpek skills install` puts them in place (opencode `command/`, Codex `prompts/`,
GitHub Copilot as prompt files in VS Code's user profile); `dpek skills install --into-repo` puts them in the repository instead.

Before a task that is more than a small change the agent asks at most two short questions: what you want to do (just do it,
build to a pull request, or find out) and how (one package of steps). To skip them, say "gewoon doen" or "vrij: ..." in your
request or use `/vrij <what to do>`: the agent does it at once, without a goal and without a pull request unless you ask for
one. "zonder vragen" asks nothing and takes the advice at each question.

## The agent keeps going until the goal is reached (hooks)

`dpek hooks install` puts dpek's hooks in Claude Code (`~/.claude/settings.json`), Codex (`~/.codex/hooks.json`) and GitHub
Copilot (`~/.copilot/hooks/dpek.json`); `--project` writes them into the repository instead (`.claude/settings.json`,
`.codex/hooks.json`, `.github/hooks/dpek.json`). Your own hooks in those files stay. What they do:

- **Stop:** the agent wants to end its turn while the goal of the folder (`dpek goal`) is not reached. The turn goes on, with
  the open criteria and how to record each. After six blocks in a row without a criterion passing, the turn may end.
- **Start:** a new chat, a resumed one or one after compaction starts with where the branch stands and the open criteria
  (local files only, no network).
- **Personal preferences** on a user installation. Repeated feedback in separate chats can trigger a suggestion.
  Inspect it with `dpek prefs profile` or stop learning with `dpek prefs mode off`. A project hook installation skips
  prompt observation. See [what is saved and how to change it](preferences.md).
- **Watch** (Claude Code and OpenCode 2) follows the current branch after a simple `dpek pr create`,
  `dpek commit --push` or `dpek pipeline run`. This automatic check reads build status for up to 90 minutes and
  leaves PR text alone. Only a verified result on the current revision can report success. A timeout is silent.
  It cannot tell which PR or run you meant after a directory change, an explicit branch selection, a rerun or
  a multi-repository action. Follow the returned IDs directly with `dpek wait --run 42` or
  `dpek wait --pr 42 --review`. The same applies if multiple active PRs share the source branch.
  When you run `dpek wait --branch topic` yourself, the CLI asks for a PR number if the choice
  is ambiguous or the selected PR changes target during the wait.

OpenCode uses its DPEK plugins for goal follow-ups and project context. After a push, the automatic pipeline watcher
can send a passive status update during the turn. It stops when the turn ends, fails or is interrupted. A late
pipeline result cannot restart the chat. Separate monitors you started explicitly can outlive a turn. Codex asks once to trust the new hooks (`/hooks`). Off for one shell:
`DPEK_HOOKS=off`; off for good: `dpek hooks remove`; what is on: `dpek hooks status`.

### Stop or transfer an OpenCode conversation

Use **Stop** above the input, **Stop gesprek** in the sidebar or `/dpek-stop`. Confirm to cancel pending messages,
interrupt the session and its subagents, and stop their OpenCode jobs and linked local watchers. Other chats and
external pipelines keep running. **Hervat** enables new messages again. It does not restart cancelled work.

**+ Overdracht** prepares a summary and checks that the original conversation has stopped before sending the
first message in the new chat. Handle any queued user messages first. The original conversation retains a
summary of what stopped, available usage figures and **Open vervolg** with an `opencode --session` command.
OpenCode costs are estimates. Copilot account usage can include activity in other chats.
**+ Nieuw** opens an empty conversation and leaves the original running.

### The DPEK panel in opencode 2

Open `/dpek` in a conversation. Click a tab or press its key. `esc` closes the panel, `f` toggles full screen, `r` refreshes
the work or the current picture. Scroll with the mouse, arrow keys or Page Up and Page Down.

| Key | Tab | Use it for |
|---|---|---|
| `0` | Werk | Check the next step, criteria and evidence, tasks, files, PR builds, comments and Fabric. The numbered actions here send commands to the main chat. |
| `b` | Tussendoor | Ask a free question (`v`), follow up, revisit an answer, visualise it or compare options. |
| `l` | Visualiseer | Choose the solution, one item, a repository or several repositories, then the overview, before/after or a comparison. |
| `m` or `?` | Meer | Finish as-is (`a`), start a new conversation with a handover (`n`), check your understanding (`c`), explain to a colleague (`u`), open VS Code (`o`), view project rules and personal preferences. |

The sidebar keeps the most important question or problem visible when folded. Click it for details. A failed build opens
its run before you choose a repair or confirm a rerun. Idle is neutral, pending input is amber, failures are red and work
in progress uses the theme's information colour. `±` counts edits and `↑` counts unpushed commits. Click the DPEK heading
to fold it, or `ctrl+x b` to hide the whole sidebar. The line under the prompt still opens the panel.

In **Werk**, ↑ ↓ (or `k` `j`) move the selection, Enter opens a row and Space selects a comment. A file opens its diff
(`s` switches layout, ← → change files). `g` opens opencode's diff viewer. Fabric data loads when you expand its section.

In **Tussendoor**, `v` asks your own question even while the main agent is busy. `w` asks what is left, `d` what the agent
is doing, `x` why a build failed, `s` what the story asks and `h` how the solution works. DPEK uses the current session's
model without tools and keeps up to ten replies in memory per conversation and working folder. `7` clears those replies
and pictures. Native `/btw` remains available separately with `8`. Its replies stay in opencode's own dialog.

For example, ask why a row is missing, choose **Vergelijk opties**, select a proposal with ← → and press `6` for
**Voor en na**. `8` in this tab lets you specify a record or another focus. `9` asks about that picture. The
[local evidence and its limits](learn.md#local-pictures-in-opencode) appear below the proposal.
**Als concept in chat** opens editable text. Enter appends it to the main input and leaves it unsent.
**Rondleiding in chat** (`t` under **Meer**) explicitly sends `/leer rondleiding` for the longer iDiagram lesson.

### Ask the agent to inspect a page

Click **Browse** in the sidebar, press `z` on **Werk**, or type `/browse` in chat. This starts an inspection in the
main conversation, where the agent can use browser tools. It also works without a Git repository. The command uses the
question and the page you shared. Specify a different page or focus in the command, for example
`/browse Why does the customer filter hide two rows?`. When a project link is missing the agent can look up the
current PR with `dpek sidebar --json`. If the target is still unclear it asks which page you mean.

The command asks for read-only inspection, a short explanation, the evidence and any uncertainty. It asks the agent
to hand sign-in back to you. Browser permissions still apply. Use [OpenCode Browse](https://github.com/anomalyco/browse)
or your client's browser tools. DPEK does not install a browser extension or grant access to your tabs. With the npm
package `@opencode/browse` installed, `opencode-browser install --agent opencode` sets up this client only.
Restart opencode and check `opencode-browser status`. The npm alias avoids conflicts with a system command named
`browse`. The separate `dpek browse` CLI commands still work with remote Azure DevOps repositories.

## Get a notification when something needs you

On Windows this is on from `dpek skills install` (once; off: `dpek watch --remove-at-logon`), with three levels, buttons
that act directly, Teams and the Do Not Disturb tip: see [Notifications](notifications.md).

`dpek watch --mine --notify [--interval 2m]` starts one background poller (no daemon: a detached process that you
can stop) over every active pull request where you are author or reviewer, in the team.yaml project and repositories,
and over the comments of your work items. Per event you get one Windows toast with an Open button (the log line is in
`.git/dpek/events.log`), once per event:

- a new thread or reply by someone else on your PR that you have not answered yet; a reply to a comment of yours on a
  PR you review;
- an @mention of you in a PR thread or a work-item comment;
- a review requested from you (you are a reviewer with no vote yet);
- a vote on your PR (approved, rejected, waiting for the author);
- a failed or broken build policy on your PR;
- your PR completed or abandoned.

The first look only records what already exists (`--include-existing` reports that backlog too). The dedupe state is in
`.git/dpek/watch-state/mine.json`. A look that fails (no network yet after sign-in, not signed in) never ends the watch:
it tries again less often (at most every 15 minutes), and after half an hour without a look one toast says why; it goes
on by itself once it can read. `dpek watch list` shows it and `dpek watch stop --id mine` ends it, also in another clone
of the project (where a second `watch --mine` does not start). On Windows
`dpek watch --mine --notify --at-logon` also writes a per-user Run entry (`HKCU...Rundpek-watch-mine`) so it starts
at sign-in (`dpek status` says so when it is set but does not run; for an entry written by an older dpek only after
`--at-logon` was given again); `dpek watch --remove-at-logon` removes it. Elsewhere use a login item, cron `@reboot` or a systemd user
unit. Limits: mentions are only found on PRs where you are author or reviewer and on work items assigned to or created by
you (changed in the last 14 days, the newest 25); `--interval` needs a unit (30s, 2m, 1h) and is at least 60 s (10 s for
a watch of one PR, branch or run).

## Changing team rules

Team knowledge lives in the team repository, never in this pack:

1. Change a key with `dpek team set <key> <value>` (keeps comments, checks the schema; `dpek team show` lists the values in use
   and their source) or edit `.agents/skills/_shared/references/team.yaml` (see [team.yaml](team-yaml.md)), the story template
   (`.agents/skills/_shared/assets/story-template.md`), the commit template or `.azuredevops/pull_request_template.md`.
2. Open a pull request and let a teammate review it.
3. After the merge everyone gets the change with a normal pull; run `dpek doctor` to confirm.

Update the generic skills with `dpek skills update` (or the `npx skills add ...` command above).
