# Removing aihub and the old AI Context Hub

`dpek legacy remove` takes away the two products that came before Data Platform Engineering Kit: aihub 2.x (the name Data Platform Engineering Kit had until 2.0.69; see
[aihub 2.x](#aihub-2x) below) and the first AI Context Hub. This first part is about the old Hub.

`dpek legacy remove` takes back everything the first AI Context Hub (v1.x and 2.x: Kotlin core, `hub` CLI package, VS Code
extension, agent hooks) put on a machine, in one command, without the old core running. It removes only what is provably the
old Hub's: a marker the Hub wrote, a generated shape, or an exact name. Your own files, hooks, settings and agents stay.

```sh
dpek legacy remove                 # lists what it would remove, grouped; changes nothing
dpek legacy remove --yes           # removes it
dpek legacy remove --yes --keep-data --keep-settings --repos ~/work
```

| Flag | Meaning |
|---|---|
| `--dry-run` | The default without `--yes`: print the list, change nothing. With `--yes` it still only prints. |
| `--yes` | Act. Without it nothing is changed (the command is not interactive, so a script cannot remove by accident). |
| `--keep-data` | Keep the old Hub's data: `%LOCALAPPDATA%\AIContextHub`, `~/.aihub/{cli,instances,standalone,...}`, `.aihub` folders, the old extension's global storage. |
| `--keep-settings` | Keep the old `aiContextHub.*` and `aihub.*` keys in VS Code settings. |
| `--tracked` | In a repository, also delete aihub's unchanged files and hooks that git tracks (the team's copy; you commit the deletion). |
| `--repos <dir>[,<dir>]` | Also clean the repositories in `<dir>` (the folder itself and its direct children that are repositories or have a `.aihub` folder). Repeatable. |

Repositories are found from three places: `--repos`, the old CLI's `repos.json` (the repositories where `hub up` ran), and the
repository you are standing in. The registry is read before the CLI package is removed.

Output groups: VS Code extension, CLI package, Skills/agents/rules (per client), Hooks (per client), Registry, Files and data,
Settings, Per-repo leftovers. Below them, "Found but not provably Hub-owned" lists look-alikes that were left alone and why.
Items are removed in that order; a failing item is reported and the rest still goes (exit code 1).

## What the old Hub wrote, and how each item is recognised

Sources: the frozen product in `MyDataIntelligence/extensions` (`archive/ai-context-hub-v2/`: `AgentHookInstaller.kt`,
`HubSkills*.kt`, `HookInstaller.kt`, `agent-cli/hub.ps1` with `hub uninstall`, `scripts/copilot-cli/package/Install-Hub.ps1`,
the old `install/` scripts from the git history, the VS Code extension's `package.json`) and the dev build in the pre-release
`legacy/hub-surface-v2-2026-11-17`.

### VS Code extension

| Item | Where | Recognised as the old Hub's | Removed by |
|---|---|---|---|
| Extension `FerronHooi.ai-context-hub` below 3.0.0 | the VS Code profile | `code --list-extensions --show-versions` gives `id@version`, major < 3. The thin aihub extension (3.x) has the same id; it goes as part of aihub 2.x (below), Data Platform Engineering Kit's own is `FerronHooi.data-platform-engineering-kit`. | `code --uninstall-extension` |
| Extension `ferron.ai-context-hub` | same | the id the product had before the publisher rename; any version | same |
| Extension `ferron.worktree-maker` | same | Worktree Maker, installed by the old bundle (menu entry 1) and uninstalled by the old Hub install itself | same |
| Settings `aiContextHub.*` | `User/settings.json` of Code, Code - Insiders, VSCodium; `.vscode/settings.json` of the scanned repositories | key prefix `aiContextHub.`; the keys of the aihub 3.x extension (`aihub.*`) go with them, Data Platform Engineering Kit's own are `dpek.*` | the key is cut out of the JSONC text; comments, order and other keys stay (`--keep-settings` skips) |
| Global storage of the old extension | `<user data>/User/globalStorage/<id>` for the ids above | exact folder name; the aihub 3.x extension has the same id and kept the workspace files of repository sets and its performance reports in that folder, so with 3.x installed it is kept (VS Code windows open those workspace files). A folder that holds `workspaces/` or `perf/` is kept too, unless `code` lists the old extension (below 3.0.0) for that folder (`code` lists the extensions of VS Code only, not of Code - Insiders or VSCodium) | folder deleted (`--keep-data` skips) |

The old extension also registered a Copilot MCP server definition (`aiContextHub.hubApi`), chat skills, instructions and agents
and language model tools. All of those are contributions of the extension and disappear with it; nothing is written to
`mcp.json` or the user settings for them. `code` must be on the PATH; otherwise the command says so and skips this group.

### CLI package

| Item | Where | Recognised as | Removed by |
|---|---|---|---|
| The package | `%LOCALAPPDATA%\AIContextHub\cli` (else `~/.aihub/cli`; `AIHUB_CLI_HOME` overrides) | folder with `VERSION` and `hub.ps1` or `hub` | the package entries by exact name: `hub`, `hub.cmd`, `hub.ps1`, `hub-copilot.cmd`, `HUB_COMMANDS.md`, `RELEASE-NOTES.md`, `VERSION`, `lib\`, `runtime\` (the bundled Java), `skills\`, `templates\` |
| User PATH entry | `HKCU\Environment\Path` (Windows) | an entry equal to that folder (also `%LOCALAPPDATA%\AIContextHub\cli`) | `reg add ... /t <same type> /f` with the entry left out; the registry type (`REG_EXPAND_SZ`) is kept. Open a new terminal afterwards. |
| Autostart value | `HKCU\...\CurrentVersion\Run` | a value whose command contains `AIContextHub`. The old installers never wrote one; this only covers a hand-made one. | `reg delete /v` |

Protocol handlers, scheduled tasks and machine-wide registry keys were not written by any old installer (checked in the
installer sources; the only registry write was the user PATH), so there is nothing to remove.

### Data of the old Hub (`--keep-data` keeps it)

| Item | Where | Recognised as |
|---|---|---|
| Everything else in the Hub folder | `%LOCALAPPDATA%\AIContextHub\*`: `cli\repos.json`, `cli\run`, `cli\logs`, `instances\`, `standalone\` (core home: settings, stories, caches, `hooks\endpoints`), `config\`, `failure-memory\`, locks, logs | the folder name `AIContextHub` is the product's own; every child that is not the package is data |
| The same on macOS and Linux | `~/.aihub/cli`, `instances`, `standalone`, `failure-memory`, `config/hub-settings.json` | exact names only. `~/.aihub` itself was also the home of aihub 2.x (events, Fabric state) and is never removed as a whole. |

Empty Hub folders are removed at the end; the root `AIContextHub` goes when it is empty.

### Skills, agents and rules per client

Written by `hub skills install` (global) and by the extension. Neither aihub 2.x nor Data Platform Engineering Kit ever wrote a file with these markers or names.

| Client | Item | Where | Recognised as |
|---|---|---|---|
| Copilot CLI / VS Code Copilot Chat (`COPILOT_HOME`, `~/.copilot`) | skills `aihub-*` | `skills/<name>/SKILL.md` | name starts with `aihub-` and the front matter has `generated-by: AI Context Hub` or `aihub-version:`. A look-alike without the marker stays; extra files in the folder stay. A file the new install recorded in its `.aihub-manifest.json` is never touched. |
| | the `hub` agent | `agents/hub.agent.md` | `name: hub` and the header `generated by AI Context Hub` (the agent of aihub 2.x was `aihub.agent.md`, Data Platform Engineering Kit's is `dpek.agent.md`) |
| | Hub instructions | `instructions/ai-context-hub.instructions.md` | the block `<!-- aihub:skills:start -->` ... `end`; the whole file goes when only the block (and front matter) is in it, otherwise only the block |
| opencode (`OPENCODE_CONFIG_DIR`, `$XDG_CONFIG_HOME/opencode`, `~/.config/opencode`) | skills `aihub-*` | `skills/` | as above |
| | agents `hub` and `hub-hard` | `agents/hub.md`, `agents/hub-hard.md` | header `generated by AI Context Hub` |
| | the `hub` agent, older folder | `agent/hub.md` | same header |
| Codex, Claude Code | a `hub` agent | `<codex home>/agents/hub.toml`, `<claude config>/agents/hub.md` | header `generated by AI Context Hub`; the old Hub never wrote them, so this only covers a copy someone made; a `hub` agent without the header is yours |
| | rules block | `AGENTS.md` | the markers above; the file goes only if nothing else is in it |
| | `"default_agent": "hub"` | `opencode.json(c)` | exactly the text the old installer inserted, and only when the `hub` agent is the Hub's; another `default_agent` is the user's |
| | skill deny rule `"aihub-*": "deny"` | `opencode.json(c)` | exactly the three forms the old installer inserted; a file that is then empty (the Hub created it) is deleted |
| Codex (`CODEX_HOME`, `~/.codex`) | none | | The old Hub never installed skills for Codex; only hooks (below). |
| Claude Code | none | | |

### Hooks per client

Written by the first old core that ran (`AgentHookInstaller`), `hub hooks install`, and the extension.

| Client | Item | Where | Recognised as | Removed by |
|---|---|---|---|---|
| Copilot CLI and VS Code Copilot Chat | the Hub's own hook file | `<copilot home>/hooks/aihub.json` | JSON whose every command runs `hub-hook` or `hub-push-guard` | file deleted; a `aihub.json` that runs anything else stays |
| Codex | entries in the user's file | `<codex home>/hooks.json` | a command that is exactly the quoted runner `hub-hook`/`hub-hook.cmd` followed by `codex <Event>`, or `hub-push-guard` (sh or `powershell -NoProfile -ExecutionPolicy Bypass -File ...hub-push-guard.ps1 codex`); never a substring match | only those entries are removed, the user's hooks and keys stay; the file is deleted when nothing is left; a file that is not valid JSON is never touched |
| opencode | the plugin | `<opencode config>/plugin/aihub.js` (older: `plugins/aihub.js`) | first line `// AI Context Hub plugin for opencode (managed` | file deleted, the folder when empty |
| opencode | `/story-run` command | `command/story-run.md` | ends with `The developer said: $ARGUMENTS` and has no `<!-- aihub <version> -->` stamp (the command of aihub 2.x has one and is in its install record; Data Platform Engineering Kit's has `<!-- dpek <version> -->`) | file deleted |
| all | the hook runner | `<hub home>/hooks/hub-hook`, `hub-hook.cmd`, `hub-push-guard`, `hub-push-guard.ps1` (`<hub home>` = `%LOCALAPPDATA%\AIContextHub\standalone`, else `~/.aihub/standalone`) | exact names | files deleted (the rest of `hooks\` is data) |

### Per-repo leftovers

Found in the repositories described above. Anything git tracks is the team's and is never touched; it is listed instead.

| Item | Where | Recognised as | Removed by |
|---|---|---|---|
| `.aihub/` | repository root, or a worktree set folder | the folder (aihub 2.x kept its state in `<git common dir>/aihub`, Data Platform Engineering Kit in `<git common dir>/dpek`), not tracked | folder deleted (`--keep-data` skips) |
| Local skills | `.github/skills/aihub-*/SKILL.md` | marker as above and not tracked | file (and empty folders) deleted |
| Local instructions | `.github/instructions/ai-context-hub.instructions.md` | the Hub block, not tracked | file deleted |
| Shared install blocks | `AGENTS.md`, `.github/copilot-instructions.md` | the block markers | **listed only**: these files are the team's or yours; remove the block by hand |
| `info/exclude` lines | `.git/info/exclude` (common dir of a worktree) | the Hub's comment lines (`# AI Context Hub: GitHub Copilot handoff folders (local only)`, `... local Copilot instructions and skills (never committed)`, `... its own state files (local only)`) and the Hub entries directly below them (`/.aihub/`, the instructions file, `/.github/skills/aihub-*/`, `/.idea/*.xml`); a `/.aihub/` you wrote yourself stays | those lines removed |
| Git hooks | `pre-commit`, `pre-push` in the hooks folder (`core.hooksPath` respected) | the block between `# >>> AI Context Hub quality check` ... `# <<< AI Context Hub quality check <<<` (and `push check`) | only the block is cut; when nothing else is in the hook it is deleted and the user's original (`pre-commit.before-aihub`, `pre-push.before-aihub`) is restored |
| Port file | `.git/aihub-port` | exact name | deleted |

## What it never does

- As the old Hub's it never removes the skills, agents, commands or install record of aihub 2.x or of Data Platform Engineering Kit (`start-here`, `pr`, `dpek`, `dpek-runner`, ...); aihub's own go by the rules under [aihub 2.x](#aihub-2x).
- It never edits a tracked file, and never your own hooks, skills, agents or settings keys.
- It does not stop a running old core; close VS Code and agent sessions first so no file is held open.
- It does not touch `AIHUB_*` or `DPEK_*` variables in your environment (the old installers never set any).

## Tests and hooks for tests

`cli/test/legacy.test.ts` builds a fake machine (fake homes, a fake `code` and a fake `reg`, real throw-away git repositories)
with golden copies of old artifacts next to look-alikes that must survive. The command reads these variables for tests and for
isolated runs: `DPEK_LEGACY_CODE` (the `code` binary), `DPEK_LEGACY_CODE_ARGS` (a JSON array such as
`["--user-data-dir","/x/data","--extensions-dir","/x/ext"]`, also decides which VS Code user-data folder is scanned) and
`DPEK_LEGACY_PLATFORM` (`win32`, `darwin`, `linux`).

## aihub 2.x

Data Platform Engineering Kit 1.0.0 is aihub 2.0.69 under a new name, with a hard switch: another npm package (`data-platform-engineering-kit`, was `@ferronhooi/aihub`), another
command, other folders, and no `aihub` command that still works. Both installed means every skill, agent and command twice,
aihub's files in the places where Data Platform Engineering Kit's belong, and two logon watchers. `dpek skills install` and `dpek doctor`
(`legacy-aihub`) say so in one line while aihub is still there; `dpek legacy remove` lists it and `--yes` removes it. Code:
`cli/src/lib/legacyAihub.ts`; tests: `cli/test/legacy-aihub.test.ts`.

| Item | Where | Recognised as aihub's | Removed by |
|---|---|---|---|
| Skills, slash commands, agents | opencode (`skills`, `command`, `agent`, `agents`), Codex (`skills`, `prompts`, `agents`), Claude Code (`skills`, `commands`, `agents`), Copilot (`skills`, `agents`, the prompt files in VS Code's user folder) | the folder has aihub's install record `.aihub-manifest.json`, the file is in it, and its SHA-256 is the one recorded (so it is unchanged) | the file is deleted, then the folders that emptied; the record goes with the last file |
| opencode plugins and the sidebar | `plugin/`, `plugins/aihub/`, `vendor/i-have-adhd/` | the same record and checksum | the same |
| A file of those that you edited | the same folders | in the record, but the checksum differs | left alone and named; the record keeps that one entry |
| A file Data Platform Engineering Kit installed since | the same folders | also in Data Platform Engineering Kit's record `.dpek-manifest.json` | left alone: it is Data Platform Engineering Kit's now; only aihub's record of it goes |
| The start agent of a new opencode chat | `opencode.json` | `"default_agent": "aihub"` exactly (that agent is gone) | the key is taken out of plain JSON; a file with comments is named and left |
| aihub's proposals rule | `opencode.json`, `permission.external_directory` | a rule whose path ends in `aihub/stories/proposals/**` | the rule is taken out; the rule for the skills folder stays (Data Platform Engineering Kit uses the same folder) |
| Hooks for Copilot | `~/.copilot/hooks/aihub.json` | every command in it starts with `aihub hook ` (the old Hub used the same file name with `hub-hook` commands: that one goes as the old Hub's) | file deleted |
| Hooks for Claude Code and Codex | `~/.claude/settings.json`, `~/.codex/hooks.json` | a hook group in which every command starts with `aihub hook ` | those groups are taken out of plain JSON; your own hooks stay |
| The logon watcher (Windows) | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, value `aihub-watch-mine` | the exact value name | `reg delete`; a watcher that runs now ends when you sign out |
| The link handler (Windows) | `HKCU\Software\Classes\aihub` | the exact key | `reg delete` |
| The notification identity (Windows) | `HKCU\Software\Classes\AppUserModelId\aihub` | the exact key | `reg delete` |
| The VS Code extension 3.x | the VS Code profile | `FerronHooi.ai-context-hub`, major 3 or higher | `code --uninstall-extension`; its global storage is kept (see above) |
| VS Code settings `aihub.*` | the settings files named above | key prefix | cut out of the JSONC text (`--keep-settings` skips) |
| The npm package | the global `node_modules` next to the `aihub` shim on the PATH | `package.json` with the name `@ferronhooi/aihub` | `npm uninstall -g @ferronhooi/aihub` |
| The rule of the game (`aihub gokje aan`) | `aihub-gokje.md` in the Claude Code and opencode folders, the `@...aihub-gokje.md` line in `CLAUDE.md`, the block between `<!-- aihub gokje begin -->` and `<!-- aihub gokje einde -->` in Codex's `AGENTS.md`, the entry in `instructions` of `opencode.json` | the exact file name, line and markers | the file is deleted; the line, block and entry are taken out, the rest of those files stays |
| A project install (`aihub skills install --into-repo`) | in the repository you are in, and those under `--repos`: `.opencode/{skills,command,agent,agents,plugin}`, `.github/{skills,prompts,agents}`, `.claude/{skills,commands,agents}`, `.agents/skills`, `.codex/agents` | the same record and checksum as per user | files git does not track are deleted. Files git tracks are the team's copy: named and left, until `--tracked` (they are deleted in the working tree and you commit that, then `dpek skills install --into-repo`) |
| Project hooks (`aihub hooks install --project`) | `.github/hooks/aihub.json`, `.claude/settings.json`, `.codex/hooks.json` of those repositories | the same test as the per-user hooks | the same; a file git tracks only with `--tracked` |

What `dpek legacy remove` cannot reach, because it is not on a PC, Data Platform Engineering Kit reads as its own (`cli/src/lib/aihubMarks.ts`,
tests in `cli/test/aihub-marks.test.ts`):

| What aihub wrote | Where | What Data Platform Engineering Kit does |
|---|---|---|
| `<!-- aihub:tldr -->`, `<!-- aihub:at <commit> -->`, `<!-- aihub: this block stays last -->`, `<!-- aihub: from the commits -->`, `<!-- aihub:fixed-errors -->` | the description of a pull request that was opened with aihub | read as Data Platform Engineering Kit's own marker; the next `dpek pr update` writes Data Platform Engineering Kit's (`<!-- dpek:... -->`). No second TL;DR. |
| The properties `aihub.title`, `aihub.titleNote`, `aihub.criteria` | on such a pull request | read where Data Platform Engineering Kit has no value of its own yet; Data Platform Engineering Kit writes `dpek.*` |
| `<!-- aihub:known-errors: generated by aihub; ... -->` | the team's known-errors wiki pages | the page counts as Data Platform Engineering Kit's own and is overwritten in place, with Data Platform Engineering Kit's mark |
| `<!-- aihub:optional -->` | the team's pull request template | works as `<!-- dpek:optional -->` |
| The block between `<!-- aihub:begin -->` and `<!-- aihub:end -->` | the team's `AGENTS.md` (written by `aihub init`) | `dpek init` replaces it by Data Platform Engineering Kit's block in its pull request, never a second block |
| A test workspace `aihub-test-dev-*`, a test notebook `AIHub E2E ...` | Microsoft Fabric | still accepted by `dpek probe fabric` and `dpek fabric notebook-test`; new ones are named `dpek-test-dev-*` and `DPEK E2E ...` |

By hand, once per team repository: the example files of the old team pack are named `.github/instructions/aihub.instructions.md`
and `.github/guidelines/aihub.md` (with a line in `team.yaml` under `guidelines:`). They hold the team's own rules and keep
working under those names; rename them to `dpek.*` in a pull request when you want the names to match.

What stays, on purpose: aihub's settings and state. Nothing is taken over and nothing is removed: `~/.config/aihub`
(`settings.json`, stories, the event store), `~/.aihub` (sign-in caches), per repository `<git common dir>/aihub`, per
worktree set `.aihub-set.json`, and the lines aihub added to `.git/info/exclude`. The secrets of service principals
(`aihub fabric auth sp add`) are on Windows files in `~/.aihub/sp-secrets`; on macOS and Linux they are in the keychain under
the service name `aihub-fabric-sp`, which no folder shows: the line names them, with the command that deletes one
(`security delete-generic-password -s aihub-fabric-sp -a <name>`, `secret-tool clear service aihub-fabric-sp account <name>`).
Your personal rules (`aihub prefs`) in the global `AGENTS.md` / `CLAUDE.md` of the clients are yours and stay; they are named.
After the removal of the logon watcher the command says that Data Platform Engineering Kit has none yet (`dpek watch --mine --notify --at-logon`). Every output of the command and of
`dpek skills install` says in one line where they are. Data Platform Engineering Kit keeps its own in `~/.config/dpek`, `~/.dpek`,
`<git common dir>/dpek` and `.dpek-set.json`.

`dpek doctor` and `dpek skills install` look at the folders and files only, plus three `reg query` calls on Windows; they
never start `code` or npm. In an environment whose home is not the user's own (a test world) the registry and the global npm
folder are not looked at.
