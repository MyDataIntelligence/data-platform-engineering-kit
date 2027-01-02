# Data Platform Engineering Kit

**Give your coding agent a story number and your team's way of working.** DPEK helps OpenCode, Codex, Claude Code and GitHub Copilot turn Azure DevOps stories into tested pull requests. The same CLI can inspect a failed build, collect evidence for a reviewer and trace Microsoft Fabric failures.

> Pick up story 123. Show me the plan, run the relevant tests and draft the PR using our template. Ask before pushing or publishing.

Team settings and templates live in the team's Git repository. The skills teach the agent which step to take. The CLI reads the branch, work items, checks and review threads. You choose the coding agent and model. No editor extension is required.

## Install

Use Node.js 22 or later and Git. The package includes the CLI, skills and agents.

```sh
npm i -g data-platform-engineering-kit
dpek --version
dpek skills install
```

The last command installs for OpenCode, Codex and GitHub Copilot. To target one client, use `dpek skills install --client claude` for Claude Code, or select `opencode`, `codex` or `github-copilot`. OpenCode uses `dpek` for new chats unless you have already chosen a default. Use `--default-agent off` to opt out. Restart your client.

## Check your setup

Open a checkout of your team's repository. Sign in to Azure DevOps using your team's account, for example through Azure CLI with `az login`. Run `dpek doctor` to check access, templates and team settings. Use `dpek doctor --offline` for local checks.

If your team already has a `team.yaml`, the CLI reads it from the checkout. For a new team, one maintainer runs `dpek team setup`, answers the open questions and uses `dpek init` to propose the settings and templates in a PR. Review the proposed files before merging.

## Try a task

Replace the example IDs with a story, PR or build from your repository.

| Goal | Command |
| --- | --- |
| Plan a story before editing files | `dpek story plan --id 123 --json` |
| Find tests for the files changed in a PR | `dpek pr changes --pr 42 --tests` |
| Read open discussions and their reply references | `dpek comments get --pr 42 --context` |
| Check whether a pipeline ran a specific step | `dpek pipeline verify --run 123 --step "Build wheel"` |
| Pick up the last recorded step locally | `dpek status --resume` |

Test suggestions still need to be run. Check the revision you tested before recording evidence. **Starting with CLI 1.8.2**, `dpek comments reply` can record a result and answer a reviewer together. Request both actions explicitly. If a call is interrupted, check the PR and discussion before retrying.

Use `dpek --help` to browse commands, `dpek comments reply --help` for the combined action and `dpek update --check` to check for a newer release.
