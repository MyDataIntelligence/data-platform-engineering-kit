# Agents (optional)

`dpek skills install` also installs optional agents for opencode, GitHub Copilot, Codex and (on request) Claude Code. They are a thin layer over the skills: the skills stay the source of truth, the agent only says "use the matching skill and its one `dpek` command, ask nothing a skill or `team.yaml` answers". In opencode a new chat starts with the `dpek` agent (a default agent you named yourself stays; see below); in the other clients a dpek agent is only used when you pick it.

| Agent | Kind | For |
|---|---|---|
| `dpek` | primary | Stories, pull requests, pipelines, reviews, Fabric through the skills. It directs and subagents do (skill `orchestrate`): research, a change with its tests, a red pipeline and review threads go to a subagent on the cheap model, and it does something itself only when that is a few tool calls or briefing takes longer than doing, saying which in one line. It puts the parts on the jobs board (`dpek jobs`), starts the subagents below in the background and shows the board in the chat after every event |
| `dpek-repo` | subagent (cheap model) | One repository of a story: the change, its tests, commit, push |
| `dpek-tests` | subagent (cheap) | The tests of the acceptance criteria, recorded with `dpek criteria record` |
| `dpek-pipeline` | subagent (strong) | One red pipeline: log, fix, push |
| `dpek-review` | subagent (cheap) | The open threads of one pull request |
| `dpek-pr-text` | subagent (cheap) | The PR text and impact into a file while the tests run; never creates the PR |
| `dpek-retry` | subagent (strong) | A job that failed once, again on the stronger model (without asking) |
| `dpek-runner` | subagent | One long job on request (a story run, a red pipeline, a PR watch, review threads), reported in at most 5 lines |
| `dpek-researcher` | subagent | One research angle of a feasibility question (docs, community or live probes); read-only; reports with sources |
| `dpek-diagnose` | subagent (cheap) | One log source of a red run (pipeline, Robot, Fabric, the changes since green); changes nothing; answers in 5 lines: cause, a literal evidence line, certainty, the notes file (`dpek jobs done --details-file`) |

Every board subagent starts with `dpek jobs start`, updates the board only when its state changes (`dpek jobs update`; a follow-up from the orchestrator stays under the same job), ends with `dpek jobs done` and answers its caller in at most 3 lines. Models: `DPEK_MODEL_CHEAP` and `DPEK_MODEL_STRONG`, or `"subagentModels": { "cheap": "<provider/model>", "strong": "<provider/model>" }` in `<config home>/settings.json`, then `dpek skills install` again. The main agent: `DPEK_MODEL_ORCHESTRATOR` or `"subagentModels": { "orchestrator": "<provider/model>" }` (default the strong one). Without them an agent uses the model of the chat, except with GitHub Copilot as opencode's provider: then the main agent `dpek` and the cheap subagents get `github-copilot/gpt-6-luna`, the second try `github-copilot/gpt-6.1-terra`. A model the user chose stays: the settings above, a chat model in opencode's config that is not the cheap one, and the model picked in the chat itself. `dpek doctor` shows the three models and where each comes from, and warns when the cheap model is the main agent's model.

opencode: after `dpek skills install` (and `update`) a new chat starts with the `dpek` agent: `"default_agent": "dpek"` in opencode's global config. A default agent the user named there stays. Off: `dpek skills install --default-agent off` (remembered as `"dpekIsDefaultAgent": false` in `<config home>/settings.json`; `on` switches it back). `dpek doctor` says which agent a new chat starts with. opencode 2.0 runs subagents in the background always; opencode 1.x only with `OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true`.

The source files live in `agents/<format>/` (`opencode`, `opencode2`, `copilot`, `codex`, `claude`): one body, a front matter per client. `npm run lint:skills` checks that the bodies are equal and that every front matter is valid.

## Light by default, and "zonder dpek"

Answer questions and make small local changes with the agent's own tools. Skip the worktree, story, research report and to-do list for these cases. "Even" or "ff" alone says little about scope. A short approval retains the limits of the last proposal. The full process (the skills, their steps in order) is for a story run, or when the user asks for it.

"Zonder dpek", "negeer dpek", "gewoon even snel", "geen proces" (also "without dpek", "no process"): for the rest of that chat there is no dpek process at all. The agent uses its own tools and git/az; a skill may be read as reference; a `dpek` command runs only when the user asks for it. What always stays refused: PRD, an own force push, a push to a protected branch, the workspaces in `fabric.neverTouchWorkspaces`. "Met dpek" ("dpek weer aan") switches it on again. opencode: the plugin notes the choice per chat (`<config home>/sessions/mode-<session>.json`, one small file, no process), and while it is there the plugins send nothing into that chat: no follow-up for a goal or a list, no new-chat line, no retry line. After a summary one line says that dpek is still off, so the summary cannot bring the process back. The CLI adds no hint in such a chat, refuses `dpek todo add`, puts one line under any other dpek command ("run it only when the user asked for this one"), and `dpek session status` shows it (`"dpek": "off"` with `--json`). Other clients have no plugin: there the agent's rule is all there is.

## Subagents and a chat of its own

Subagents only in three cases: long waits side by side (pipelines, runs), two or more repositories that can really go on at the same time, or when the user asks for them. A chat of its own (`dpek chat start`) only on the user's words ("eigen sessie", "nieuw gesprek hiervoor"); the agent never starts one by its own choice. With a new, loose topic or a big chat the agent proposes a new chat in one line and goes on; when the user proposes one, the agent never advises against it.

Use `dpek handoff --new-chat` for a requested transfer note. It may pause an active goal and does not start a chat.
When asked to start another OpenCode chat, give the folder and reopen commands from `dpek chat start`.
Use `dpek chat list --here` to locate chats started this way in that folder, or `dpek chat list` to check other folders.
If an earlier question was missed, `dpek chat requests` can show recent local excerpts from the current OpenCode chat.
Read them as private context and verify what still applies.

## The to-do list of a chat

Off by default. Without a list one request is one task and a later message of the user steers the running task: the agent adds nothing to a list, and the opencode plugin never puts a message on one. The list starts only when the user asks for it ("maak een takenlijst", "zet dit op een lijst", "plan dit eerst"): `dpek todo add "<one order>" "<the next order>"`. Where the chat's own messages are known (opencode) and none of them asks for a list, `dpek todo add` adds nothing and says so. On: one point per order (a question, a confirmation, a correction or an image is no point), a point is closed in one call (`dpek todo done <n> --note "<result>"`, no `start` first), an answer is the head, the points it touched and one `next:` line (`dpek todo list` shows all). "Negeer de taken": `dpek todo drop --all`, and the list is off again. Review threads and Sonar findings (`dpek status`, `pr update`, `wait --pr`) and the steps of a story run become points only while the list is on; without one the same commands name the open threads in one line and the agent reports per step at the end.

The list is of one chat: its key is the session id (`<config home>/todo/chat-<session>.json`; without a session id there is no list), so two chats in the same folder or on the same story share nothing and a new chat starts empty. The open points of an earlier chat come along only when the user asks: `dpek resume` after `dpek handoff --new-chat` (the points of the handed-off chat), or "neem de taken van het vorige gesprek over" (`dpek todo take`). A subagent has no list. `dpek session status` (field `todo` with `--json`, for a status bar) shows the list of the chat of that folder's window and nothing when that chat has none; `dpek goal check` counts the open points of the chat that runs it. Kept in the config folder, never in a work folder; no git process, no network; a file is written only when something changed.

opencode 2.x: when a turn ends with open points on a list the user asked for, the plugin sends one follow-up with those points (one model turn). Not while subagents of the chat still run, while an opencode goal (`/goal`) pushes the chat on already, after `dpek handoff --new-chat`, or when every open point waits. Brakes: two follow-ups while nothing was closed, twelve per message of the user. After a summary in the middle of a turn the open points go back into the chat. The plugin keeps the user's own messages of a chat (the last 12, in `<config home>/sessions/asks-<session>.json`) so `dpek todo add` can tell whether the user asked for a list and give a point the user's own words.

## Where the files go

| Client | Global (`dpek skills install`) | In the repository (`--into-repo`) |
|---|---|---|
| opencode 1.x | `~/.config/opencode/agent/dpek.md`, `dpek-runner.md` (`OPENCODE_CONFIG_DIR` or `XDG_CONFIG_HOME` move it) | `.opencode/agent/` |
| opencode 2.x | `~/.config/opencode/agents/` | `.opencode/agents/` |
| GitHub Copilot (VS Code and Copilot CLI) | `~/.copilot/agents/dpek.agent.md`, `dpek-runner.agent.md` (`COPILOT_HOME` moves it) | `.github/agents/` |
| Codex | `$CODEX_HOME/agents/dpek.toml`, `dpek-runner.toml` (agent name `dpek_runner`: the Codex docs only show underscore names) (default `~/.codex/agents/`) | `.codex/agents/` |
| Claude Code (opt-in: `--client claude`) | `~/.claude/agents/dpek.md`, `dpek-runner.md` (`CLAUDE_CONFIG_DIR` moves it) | `.claude/agents/` |

- **opencode format follows the installed version.** `dpek skills install` runs `opencode --version`: 2.x and newer gets `agents/` with a `permissions` list, everything else (1.x, or opencode not found) gets `agent/` with a `permission` map, which 2.x still translates. If the version changes, `dpek skills update` moves your unmodified dpek files to the other folder; `dpek doctor` shows the version, the format and a fix when the folder is the wrong one.
- Claude Code is not part of `--client all`: opencode also reads `~/.claude/skills`, which would list every skill twice. `--client claude` installs the skills, the slash commands and the agents for Claude Code.
- `--no-agents` skips the agents; `dpek skills uninstall` removes them; `dpek skills update` refreshes them only where they are installed.
- Every file is recorded with its checksum in `.dpek-manifest.json` next to it. A file you edited, or a file with the same name that dpek did not write, is skipped with a message and never overwritten, the same rule as for skills. Your own agents in the same folder are never touched.
- `dpek doctor` has an `agents:<client>` line per client: optional when absent, a fix when the installed copy is older than the CLI.

## Picking the agent

- **opencode**: press Tab in the prompt to cycle through the primary agents and choose `dpek` (or `opencode --agent dpek`), or set `"default_agent": "dpek"` in `opencode.json` to start with it. The opencode 2.0 preview has no `--agent` on its chat (only on `run` and `mini`): dpek reads `opencode --help` once, leaves the flag out there, and gives its own Ask, change and wiki folders an `opencode.json` with `default_agent`. `dpek-runner` is a subagent: the `dpek` agent does long jobs itself so you can follow them, and uses the runner only when you ask (write `@dpek-runner` in the prompt) or for independent jobs side by side.
- **VS Code (Copilot Chat)**: open chat, select the Copilot harness in the session target, then pick `dpek` in the Agent dropdown. `dpek-runner` is hidden from the dropdown (`user-invocable: false`); the `dpek` agent calls it as a subagent.
  Checked live in VS Code 1.146 (isolated profile, not signed in): `Chat: Open Customizations` > Agents (Local harness) lists `dpek` and `dpek-runner` from `.github/agents/`, from the profile folder `<user data dir>/User/prompts/` and from `~/.copilot/agents/` (it also listed an existing agent there, so the global install location is read). The Copilot harness list stayed empty without a sign-in.
- **Copilot CLI**: type `/agent` and choose `dpek`, or start with `copilot --agent dpek`.
- **Claude Code**: `claude --agent dpek` runs the whole session as the dpek agent; or write "use the dpek-runner subagent to ...". `/agents` shows them.
- **Codex**: agents are subagents of the main thread: write "use the dpek agent for this" or "let dpek-runner follow the pipeline"; `/subagents` shows the threads.

## Permissions

- **opencode**: the agent file carries the permissions, and the `dpek` and `dpek-runner` agents **allow by default**: shell commands (pytest, python, npm, dbt, cat, ls, ...), edits, reads and web fetches run without a prompt. Only a force push (`git push --force`/`-f`, a `+` refspec), a direct `git push` to `main`, `master`, `staging` or `release/*` (use a pull request; also as `refs/heads/<name>` and with `git -C <repo> push`) and a push that names no branch (`dpek commit --push` checks the branch first) are denied, next to ACC/PRD in the CLI; a commit message that quotes a push (`dpek commit`, `git commit`) is no push. Every other risky command asks the user, the override for that one command: `git reset --hard*`, `rm -rf /*` and `rm -rf ~*`, every `az ... delete` (`az boards work-item delete` and `az pipelines variable-group delete` named on their own) and `curl|wget ... | sh|bash`. `dpek` blocks a delete of a work item or variable library (also Fabric SQL that removes data) with the facts until the user says go; then the same command with `--override`. Terraform (see docs/terraform.md): `terraform`, `tofu` and `terragrunt` are denied in every form (also `fmt`, a path to the exe, inside `bash -c` or `powershell -Command`), and so are the az commands that make or show a secret (`az ad sp create-for-rbac`, `az ad app|sp credential reset`, `az keyvault secret show|set|download`, `az storage account keys`, `az account get-access-token`, `az storage blob download|upload|lease`, `az account set`); the az commands that change access ask (`az role assignment|definition`, `az ad group member`, `az ad app permission`, `az keyvault set-policy|purge`, `az rest`, `az deployment ... create`, `az resource create|update`, `aztfexport`), and so do `az repos pr update --auto-complete|--status completed` (also `--status=completed`), `az pipelines run`, `az pipelines build queue`, `az devops invoke` and `--allow-apply` (an apply pipeline: the user's yes for that one start). The Terraform deny goes by the word (`*terraform*`, `*terragrunt*`, `tofu` as a word), so a quoted path, `terraform.cmd`, `Start-Process -FilePath terraform` or a `hashicorp/terraform` container is refused too; after it, readers that may name the word run freely (`dpek`, `terraform-docs`, `cat`, `Get-Content`, `rg`, `grep`, `git grep`, `git log|show|diff`, `Select-String`, `ls`), except `rg --pre` and a `git grep` pager, which start a program. Patterns are ordered, the last match wins. The `dpek-researcher` has the same rules; its text keeps it to reading ("you change nothing", read-only probes). `opencode run` (no terminal to answer) therefore no longer stops on `python -m pytest`. Checked live with opencode 1.19.5 (see docs/live-verification.md); the 2.x `permissions` list is written to the same rules but was not run (no opencode 2.x on the test machine).
- **VS Code and Copilot**: an agent file lists tools (`execute`, `read`, `edit`, `search`, `web`, `agent`) but cannot grant terminal approval. That is the VS Code setting `chat.tools.terminal.autoApprove`, in your user settings. A suggested pattern:

  ```json
  "chat.tools.terminal.autoApprove": {
    "/^dpek\\b/": true,
    "/^git push\\b.*(--force|\\s-f\\b)/": false,
    "/^dpek (pr complete|pipeline (run|rerun|retry|run-again))\\b/": false,
    "/--allow-apply\\b/": false,
    "/\\b(terraform|tofu|terragrunt)\\b/": false
  }
  ```

  Allow the commands you trust, for example `"/^(dpek|git|az|npm|python|pytest|dbt)\b/": true`. A `false` rule always asks, and it wins over a `true` rule. VS Code calls the setting a convenience, not a security boundary. The three last `false` rules matter in a Terraform repository: dpek refuses an agent's PR completion and an apply pipeline only when it knows an agent runs it, and VS Code's Copilot agent mode sets no marker dpek knows (opencode, Codex and Claude Code do). With these rules VS Code asks you before each of them. A client with a terminal profile of its own can set `DPEK_AGENT=<name>`: dpek then treats the command as an agent's. This also activates the [check for separate PR comments](team-yaml.md#pr-helpers-detail-comment-and-test-evidence).
- **Codex**: a custom agent file cannot change the sandbox or approvals; subagents inherit them from the session (`/permissions`). The files therefore carry instructions only. To stop the prompts, start Codex with a profile that sets `approval_policy = "never"` and `sandbox_mode = "workspace-write"` in `~/.codex/config.toml` (`[profiles.dpek]`, then `codex --profile dpek`); the sandbox, not the prompt, then limits what it can touch.
- **Claude Code**: an agent file only lists tools (`Bash, Read, Edit, ...`). Allow the commands in `settings.json`, for example `"permissions": { "allow": ["Bash(dpek:*)", "Bash(git:*)", "Bash(python:*)", "Bash(npm:*)", "Bash(dbt:*)"], "deny": ["Bash(git push --force:*)", "Bash(rm -rf /:*)", "Bash(terraform:*)", "Bash(tofu:*)", "Bash(terragrunt:*)"] }`. `dpek skills install` prints these settings for the clients it installed.

## The old AI Context Hub

If the old Hub is still installed (its `hub` CLI, skills `aihub-*` with the Hub marker, the Hub rules block, hooks), its skills and rules win over dpek and an agent runs `hub call ...` even when the `dpek` agent is selected. Every dpek agent says never to use the old `hub` CLI; `dpek doctor` reports `legacy-hub` with the fix `dpek legacy remove --dry-run`, and `dpek skills install` prints the same warning. See docs/legacy-removal.md.

## Sources (checked 2026-11-18)

- opencode agents: https://opencode.ai/docs/agents/ ; V1 to V2 changes (`agents/` folder, `permissions` list, `shell` action): https://opencode.ai/docs/migrate-v1 and https://opencode.ai/docs/permissions
- Copilot custom agents: https://docs.github.com/en/copilot/reference/custom-agents-configuration ; https://code.visualstudio.com/docs/agents/reference/custom-agent-file-reference ; https://code.visualstudio.com/docs/copilot/customization/custom-agents
- Terminal auto approve: https://code.visualstudio.com/docs/agents/run/approvals
- Claude Code subagents: https://code.claude.com/docs/en/sub-agents
- Codex custom agents (TOML, required keys `name`, `description`, `developer_instructions`): https://learn.chatgpt.com/codex/agent-configuration/subagents
