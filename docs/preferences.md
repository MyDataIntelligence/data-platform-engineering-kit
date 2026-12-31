# Personal preferences

Use one local profile for all repositories on this PC. DPEK counts repeated feedback in separate chats.
It uses local rules for recognition and does no model training. Start with `dpek prefs profile` or
`/voorkeuren` in a client with the installed slash commands.

## What you see

1. Say “Graag een tabel voor pipeline.” The panel shows **1/2 gesprekken**. The choice is inactive.
   Repeating it in the same chat still counts once. “Alleen deze keer” in the request skips learning.
2. Ask again in another chat. The default **ask** mode proposes the change and shows the scope, the number
   of chats and any default it would replace. One question is shown at a time.
3. Choose **Ja, persoonlijk** to keep it, **Alleen deze keer** to forget the proposal and its evidence,
   or **Niet meer voorstellen** to dismiss that suggestion permanently. An unanswered proposal stays pending.
4. Open the profile to see what is active, change a rule or forget it. A change to an agent instruction file
   takes effect when the client reads it again. Start a new chat if an open chat still has the old context.

In opencode 2, open the DPEK panel with `/dpek`. The preference controls update the local profile directly.
In VS Code, use the person icon on the DPEK bar or **DPEK: Persoonlijke voorkeuren (Preferences)**.
The extension puts your choice in chat for you to review and send. The CLI works independently of both panels.

## Set a default or an exception

```sh
dpek prefs add "Keep answers short."
dpek prefs add "Use bullet points."
dpek prefs add "Use a table." --for pipeline
dpek prefs add "Include an example in explanations." --for /story-explain
dpek prefs profile --for pipeline
dpek prefs profile --for standup
```

In this example, both commands get short answers. Pipeline gets a table and standup keeps the bullets.
Every top-level CLI command and bundled slash command can have its own preferences. Matching names such
as `standup` and `/standup` share a scope. A slash-only command such as `/story-explain` has its own scope.
Current instructions, team and repository rules, templates and safety checks take priority. Preferences
cannot grant permission to perform an action.

- Agents receive the active instructions for writing replies and code. They can apply tone, length,
  language, examples, formatting and personal guidelines where the task leaves a choice.
- The CLI itself formats selected human-readable summaries and lists, including standup, status, pipeline,
  pull requests and the shared Azure DevOps and Fabric table views. JSON, file contents, logs, templates
  and command actions keep their contracts. A preference does not translate every CLI message.
- For a repository convention use [guidelines](rules.md). For a custom skill or command use [wishes](wish.md).

## Controls

Use the numbers in your profile. The following commands illustrate separate decisions.

| Action | Command |
|---|---|
| Keep, forget this suggestion, or dismiss it permanently | `dpek prefs accept 4`, `dpek prefs once 4`, `dpek prefs reject 4` |
| Change or forget a rule | `dpek prefs edit 4 "Use a numbered list."`, `dpek prefs remove 4` |
| Ask before applying a suggestion | `dpek prefs mode ask` |
| Apply recognised styles after 3 different chats | `dpek prefs mode auto --after 3` |
| Stop observing feedback while keeping active rules | `dpek prefs mode off` |
| Forget evidence, proposals, dismissals and automatic rules while keeping confirmed rules | `dpek prefs reset --yes` |
| Try recognition by hand in two different sessions | `dpek prefs learn "Graag kort." --session first`, then repeat with `--session second` |

Auto mode accepts a threshold from 2 to 20. It applies only recognised Dutch or English requests for
language, length, layout, tone, emoji, examples, beginner explanations, SQL keyword case, indentation
and quotes. Free-text guidelines, conflicts and exceptions to an existing default still need a decision.
An existing automatic threshold in user settings is respected until you choose a mode.

## Recover a question in the current chat

`dpek chat requests` reads up to twelve recent messages already recorded by the OpenCode plugin for the current
session. It shows short local excerpts, omitting plain acknowledgements. It requires the caller's session ID and
a matching record. It creates no task list and makes no decision about completion or consent.

## Setup and privacy

Run `dpek skills install` for the opencode plugin and the slash commands. On opencode 1.x, use
`/voorkeuren` or the CLI to manage suggestions. The built-in panel requires opencode 2. For Claude Code, Codex or
Copilot CLI, install the [user hooks](onboarding.md#the-agent-keeps-going-until-the-goal-is-reached-hooks)
with `dpek hooks install --client claude,codex,copilot`. Codex asks you to review new hooks in `/hooks`.
Copilot CLI gets pending questions on its next session start. Project hooks skip prompt observation.

The profile lives in `prefs.json` in the DPEK configuration folder (`DPEK_CONFIG_HOME`, otherwise
`$XDG_CONFIG_HOME/dpek` or `~/.config/dpek`). It can contain the wording of a correction, chat identifiers,
timestamps and, for potential repository rules, a working folder. Old unconfirmed observations expire after
60 days when new feedback arrives. `dpek prefs profile --json` omits identifiers and folders.
`dpek prefs list --all --json` includes the underlying records. Treat these files as personal data.

Accepted defaults are copied into a marked block in the personal opencode and Codex `AGENTS.md` and
Claude Code `CLAUDE.md` where installed. Preferences and proposals can appear in the model's context.
Keep secrets out of them. The profile is separate from the client's chat history.
Sharing an active rule with a team requires an explicit `dpek prefs share <n>` and the team's review process.

## Find a rule in OpenCode 2

Use `/dpek-voorkeuren` or **Alle voorkeuren**. Search locally by text, command, file pattern or source.
Use **Filter wijzigen** to separate general preferences, command overrides, current project rules and pending proposals.
Personal rules have a **Wanneer geldt dit?** action. It checks the generated block in the personal OpenCode
`AGENTS.md` on disk. A request can carry command-specific instructions even when they do not apply to the current
task. The client decides when to reload instructions. Project rules are read-only here and can have file patterns.
Use `dpek prefs profile --project --json` for the same data in the CLI.

## Automatic project context in OpenCode 2

Use **AGENTS.md en skills** or `/dpek-context`. The latest observed context is scoped to the checkout and chat.
DPEK stores source paths, content hashes, skill identifiers, locations and status under the local DPEK sessions folder.
The menu reads matching AGENTS.md files on demand. A listed skill may never be loaded. A skill result in context
does not establish that the assistant followed its guidance.

The two settings apply to the next request across chats in this checkout. OpenCode 2.6.1 exposes generated instructions,
skill listings and skill tool calls to the plugin. Filtering these preserves personal instructions and globally installed
skills. This does not change file access, DPEK CLI checks, explicit reads or saved conversation history. Start a fresh chat
to avoid material already quoted or summarized. The menu displays the last measurement separately from the current settings.
