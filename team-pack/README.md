# Data Platform Engineering Kit team pack

**Set up the team's workflow once per repository.** When a colleague asks for a story or PR, DPEK uses the branch rules, language and templates you reviewed together. Each person installs the CLI and skills on their own computer with `dpek skills install` after installing the npm package.

## Set up a repository with CLI 1.8.2

In a checkout with an Azure DevOps remote, start with `dpek team show` to see which settings already apply and where they came from. If the team has already configured the repository, run `dpek doctor` and use the existing files.

1. Run `dpek team setup`. Review the detected repository, default branch, work item states and open questions. Use the suggested `dpek team set` commands for your answers.
2. Run `dpek init` to propose the missing files in a pull request. Choose `dpek init --language en` for English or `dpek init --language nl` for Dutch. Existing templates stay in place.
3. Review the proposal. Check the target branch, required evidence and language. Replace example values and complete the guideline placeholders before merging.
4. After pulling the merged files, run `dpek doctor` and `dpek team show --missing`. Try asking your agent to plan a story and check that it uses your team's choices.

For a **local change only**, `dpek init --no-pr` writes files in your checkout. Inspect the changes with `git status` and open the PR yourself. You can also copy the relevant files below by hand. Keep them at the same paths relative to the repository root.

## What to review

| File in your repository | What your team decides |
| --- | --- |
| [`.agents/skills/_shared/references/team.yaml`](.agents/skills/_shared/references/team.yaml) | Set your project, repositories, branch rules and language. Replace the sample values `ferron-test` and `test-project` when copying by hand. |
| [Story template](.agents/skills/_shared/assets/story-template.md) and [commit template](.agents/skills/_shared/assets/commit-template.txt) | Choose which sections a story needs and how to format a commit. These files are in Dutch. |
| [`.azuredevops/pull_request_template.md`](.azuredevops/pull_request_template.md) | Set the sections reviewers expect. Keep your existing PR template if you have one. |
| [English story](.agents/skills/_shared/assets/story-template.en.md), [commit](.agents/skills/_shared/assets/commit-template.en.txt) and [PR](.azuredevops/pull_request_template.en.md) templates | When copying manually, use the English versions without the `.en` suffix in the destination filenames. |
| [`.github/guidelines/`](.github/guidelines/) | Review guidance for testing, Python, logging, Azure Pipelines, PRs and maintaining the rules. DPEK selects the relevant starters. Add others later with `dpek guidelines init`. |
| [Example Copilot instruction](.github/instructions/dpek.instructions.md) and [example guideline](.github/guidelines/dpek.md) | Copy these optional examples manually and list your own guideline under `guidelines:` in `team.yaml`. |

## Override a team prompt

For a workflow that needs different instructions, inspect `dpek prompt render story-run --id 123` using one of your stories. Keep story-specific details out of the shared file. Place the reusable instructions in `.agents/skills/_shared/prompts/story-run.md`. This replaces the default for every story, so keep planning, approvals and final evidence checks in the team prompt. Use the same pattern for `story-criteria` or `story-test-fabric`.

Review later changes through a pull request so the whole team can see which default will change.
