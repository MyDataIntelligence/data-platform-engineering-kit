# Changelog

One `## <version>` heading per release, one bullet per change. `dpek update` shows the bullets between the old and the new version.

## 1.0.0

Data Platform Engineering Kit: skills, one CLI and guardrails that let the AI agent you already use (opencode, Claude Code, Codex, GitHub Copilot) develop your data platform the way your team does. The first release under this name: it is aihub 2.0.69 with a new name, a new npm package (`data-platform-engineering-kit`), a new command (`dpek`) and its own folders. The history up to aihub 2.0.69 lives in the repository MyDataIntelligence/aihub.

- Story Autopilot plans and resumes agent work. Proof checks linked builds against repository commits. Evidence with unknown freshness no longer counts as passed.
- Change impact combines repository diffs, Fabric items and dbt manifests. Local data comparisons and suggestions from saved fixes help plan regression tests.
- Stories: create, refine, start, finish and run a story end to end. Refine with questions (`/refine 123 vragen`), the nu-straks build-up for stories told from a shared screen, checks on the build-up, related stories and their order.
- Pull requests: created from the team's template with a TL;DR on top that only says what is proven (integration test, pipeline, criteria), updates per section, review threads read and answered, pre-review of someone else's pull request, cherry-picks and releases across branches and repositories.
- Nothing dpek writes says that an AI wrote it: closing lines such as "Generated with ..." and `Co-Authored-By` trailers of a model are taken off stories, comments, pull requests and commit messages.
- Pipelines: follow, diagnose and fix a red run, write and validate pipeline YAML, and preflight: the team's deploy job steps on your PC before a push.
- Microsoft Fabric: workspaces, notebooks, pipelines and lakehouses looked at, run, explained and committed; what changed since the last green run; never-touch workspaces refused in the CLI and in the agent's shell.
- dbt: build, test and explain models, the impact of a change, YAML for a model, dbt on Fabric.
- Terraform, reading only: where it is and which pipeline applies it, who is signed in, the plan of a pull request in plain words. The agent never runs terraform and never applies.
- Notifications you see: `watch --mine --notify` with Windows toasts in three levels and buttons that act once, Teams and your phone through a webhook, `dpek://` links back to the chat a notification belongs to.
- Worktree sets: one story or branch in several repositories, in one folder with one workspace file; branches per story, parked and cleaned up.
- Learning: explain a change, a pull request or the repository with pictures, a check before you approve, lessons kept on your PC, and the gokje: one guess about a consequence of the last choice.
- In the clients: skills, slash commands and the `dpek` agents for opencode, GitHub Copilot, Codex and Claude Code; in opencode the sidebar, the panel and the plugins; the VS Code extension `FerronHooi.data-platform-engineering-kit` (status bar, panel, Story Inbox, review threads in the editor).
- Coming from aihub, a hard switch: no `aihub` command and no settings are taken over. `dpek skills install` and `dpek doctor` say when aihub is still installed; `dpek legacy remove --yes` takes away aihub's own unchanged files in every client, its hooks, its logon watcher, the `aihub://` link handler, its notification identity, the 3.x VS Code extension and the npm package `@ferronhooi/aihub`. The old settings stay where they were (`~/.config/aihub`, `~/.aihub`). What is not on a PC keeps working: a pull request opened with aihub (its TL;DR, test rows and own title are read and rewritten with dpek's markers), the team's known-errors wiki pages, `<!-- aihub:optional -->` in a PR template, a Fabric test workspace `aihub-test-dev-*` and a test notebook `AIHub E2E ...`; `dpek init` replaces the aihub block in the team's AGENTS.md. In a repository `dpek legacy remove` also takes away an `--into-repo` install and project hooks of aihub (files git tracks only with `--tracked`), and the rule of aihub's game.
