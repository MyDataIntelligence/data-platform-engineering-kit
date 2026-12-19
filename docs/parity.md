# Parity with the legacy AI Context Hub

Every workflow of the legacy Hub and where it lives now. A workflow is a skill (when and how) plus a `dpek` command (the precise work). "Separate change" means a command or skill delivered by a parallel change (stories and pull request flows, install, Fabric and Robot); the name is the target, not a gap.

| Legacy workflow | Skill | `dpek` command | Status |
|---|---|---|---|
| start-here (routing) | `start-here` | slash commands `/start /finish /review-pr /explain /release /wiki` plus the older ones | done |
| story-start | `story-start` | `dpek story start --id N [--repos a,b] [--base B]` | done |
| link-story-branch | `story-start` | `dpek story link --id N` | done |
| worktrees, worktree sets (multi-repo) | `worktrees` | `dpek worktree create\|list\|remove --story N` | done |
| implement | `code` | none (agent writes code and tests) | done |
| create-pr | `pr-create`, `pr-update` | `dpek pr create\|update` | done |
| pr-comments (process review comments) | `review-process` | `dpek comments get\|reply` | done |
| release-cherry-pick (one PR to other branches) | `branch-sync` | `dpek cherry-pick` | done (separate change) |
| release train (stories to main and staging) | `release` | `dpek release plan\|run`, `dpek batch` | done |
| fix-pipeline | `pipeline-fix` | `dpek pipeline follow\|status` | done (separate change) |
| pipeline run or queue | `pipeline-fix`, `story-run` | `dpek pipeline run --name P` | done (separate change) |
| change-template | `team-settings` | edit `team.yaml` or a template through a PR, `dpek doctor` | done |
| settings | `team-settings` | `team.yaml`, `dpek init`, `dpek doctor` | done |
| story-finish | `story-finish` | `dpek story finish --id N` | done |
| story-run (end-to-end autopilot) | `story-run` | chains the commands above | done |
| robot-tests (run, write a test for a new flow) | `test-run` | `dpek robot` | done (separate change) |
| fabric-items (list, create, update, delete, definitions, run, jobs, logs, lakehouse, git, deployment) | `fabric` | `dpek fabric ...` ([commands](../skills/fabric/references/fabric-commands.md)) | done except the rows marked not ported in [fabric-inventory.md](fabric-inventory.md) (143 legacy tools, each with its command) |
| wiki | `wiki` | `dpek wiki update --page P --body-file F [--publish]` | done |
| voice-notes | `voice-notes` | `dpek story create`, `dpek story refine` | done |
| evidence (screenshots in the PR) | `evidence` | `dpek evidence add --pr N --file img.png` | done |
| diagnose | `start-here` (If it fails) | `dpek doctor` | done |
| subagents | host feature | the agent's own subagents, no pack part | dropped: no Hub-managed agents needed |
| review someone else's PR, post review comments | `pr-review` | `dpek review show --pr N`, `dpek review post --pr N --comments-file F` | done |
| explain a PR | `pr-explain` | `dpek pr explain --pr N` | done |
| work item state | `story-finish` | `dpek workitem state --id N --to S` | done |
| PR auto-complete | `story-finish` | `dpek pr complete --pr N [--auto] [--squash] [--keep-branch]` (the source branch goes with it) | done |
| refine and create stories | `story-create`, `story-refine` | `dpek story create\|refine\|show` | done (separate change) |
| background watch with notification ("laat het me weten") | `pr-watch` | `dpek watch --pr N\|--branch B [--until done\|comment\|vote] [--notify]`, `watch list\|stop` | done |
| back to the session from a watch notification (even when the session was closed) | `pr-watch` | `dpek open --event ID\|--last\|--url dpek://open?event=ID [--print]`; `dpek watch --client C --session S`; the toast's Open button uses a per-user `dpek://` link (HKCU, no admin) | done (Windows button; macOS and Linux print the command) |
| branch notes woven into the PR description | `pr-create` | `dpek note add "text"\|--file F`, `note list`; `pr create\|update` weave them (`--no-notes` skips) | done |
| story state and resume ("Vorige keer ... Volgende stap ...") | `start-here`, `story-run` | `dpek status [--json]` | done |
| story context for implementing (files, linked PRs and branches) | `code` | `dpek story context --id N [--repos a,b] [--top 15]` | done |
| bug and task work items | `story-create` | `dpek workitem create --type Bug\|Task --title T --body-file F [--parent N]` (templates: `workItems.templates`) | done |
| PR policy evaluations and requeue | `story-finish`, `pipeline-fix` | `dpek pr checks --pr N`, `dpek pr requeue --pr N [--policy build]` | done |
| retry a failed pipeline stage | `pipeline-fix` | `dpek pipeline retry --run ID [--stage S]` | done |
| devops-repos (list and clone the project's repositories) | `devops-repos` | `dpek repos list [--filter t]`, `repos clone --name a,b` | done |
| terraform (find, read plans, explain; never run terraform, never apply) | `terraform` | `dpek tf where [<name>]`, `dpek tf whoami`, `dpek tf plan --pr N`, `dpek tf explain <address>`; the agent never runs terraform/tofu/terragrunt (permission deny list), applying happens only in the pipeline after approval ([Terraform met dpek](terraform.md)) | done |

## Legacy generated skills (decisions)

| Legacy skill | Decision |
|---|---|
| `setup` | covered by `dpek init`, `dpek doctor` and `dpek update` (install track) |
| `devops-repos` | `repos` skill plus `dpek repos list\|clone`; searching and reading stay with the agent's own tools |
| `terraform` | `research` skill plus `dpek tf` (reads only: where, whoami, the plan of the PR build, explain); the agent never runs `terraform`, `tofu` or `terragrunt` itself (not even `fmt`), reads plans only through dpek, and applying happens only in the pipeline after approval |
| `cross-repo-test` | `dpek crossrepo` and `dpek port` (cross-repo track) |
| `tool-index` | not needed: there are no tools to index; `dpek --help` lists the commands and `start-here` routes intents |

## Dropped on purpose

| Legacy part | Why it is gone |
|---|---|
| MCP server and Hub API | the CLI is called directly; no daemon, no MCP |
| Approvals and YOLO mode, hooks | Azure DevOps branch policies and required reviewers are the guard; `dpek pr complete` never bypasses policies |
| VS Code bar and PyCharm plugin UI | the agent (opencode, GitHub Copilot, Codex) is the interface |
| Microsoft Copilot route (hub-actions JSON) | not part of this product |

## Safety rules that replace the approvals

- `story finish` and `worktree remove` never remove uncommitted or unpushed work, never use force, and keep a branch whose pull request is not completed.
- `release run` never force-pushes, reuses an existing branch only when its own commits hold the plan's items still to release and no other picks (the rerun of the same plan) and it was not merged by squash before, refuses any other existing branch name, and works in a scratch worktree so the working tree stays untouched.
- `review post`, `wiki update` and `pr complete` change shared content only on an explicit command; the skills ask once before posting a review or publishing a page, and `wiki update` shows a diff first.

## Not verified against a real organisation

All commands are tested with synthetic fixtures and temporary git repositories only. These endpoints have no live proof yet: work item links to branches and pull requests, attachment upload, wiki page update with its version header, pipeline run parameters, policy evaluation endpoints (`policy/evaluations`, preview 7.1) and stage retry (`build/builds/{id}/stages/{stage}`, preview 7.1), the OS notification, its Open button, the `dpek://` link registration, the resume commands of each client and the detached start of `dpek watch`, auto-complete user lookup, and the REST shape of review threads. Check each once against a test project before the first release.
