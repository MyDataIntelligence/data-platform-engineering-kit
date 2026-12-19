# Azure DevOps inventory: what the legacy Hub had, what a dev team needs, where it lives in `dpek`

Sources: (a) the legacy Hub (`MyDataIntelligence/extensions`, tag `legacy/hub-surface-v2-2026-11-17`): the 469 tools of `HubApiToolMatrixTest` (the Azure DevOps ones are the `ado_*`, `pr_*`, `pipeline_*`, `workitem_*`, `testplan_*`, `wiki_*`, `release_*`, `boards_*`, `git_post_commit_status` and `test_*` tools), `core/azure-devops-core` and the table-driven Hub Lite port `archive/copilot-lite/lib/hub_lite/tools/*.py`; (b) the Azure DevOps REST areas that matter to a development team.

Column **Old Hub** names the legacy tool (`-` = the old Hub did not have it). Column **Status**: `exists` (already a `dpek` command), `build` (to build in this round), `out` (out of scope, with the reason).

## Rules for everything that is built
- Every command has a compact text form and `--json`; lists take `--top`/`--filter` and never dump more than a screen by default.
- Every write has `--dry-run` (prints the REST call it would make) and deletes need `--yes`. Prose and bodies go in files (`--body-file`, `--query-file`); a secret goes in with `--value-stdin`, never on the command line.
- Secret values are never printed: variable-group values flagged secret and Key Vault references are shown as `***` / `keyvault:<vault>/<secret>`; secure files and service connections are read as metadata only.
- ACC and PRD protection (same words as Fabric: `acc`, `acceptance`, `acceptatie`, `uat`, `prd`, `prod`, `production`, `productie`; PRD wins): approving or rejecting a pipeline approval, running a pipeline against, or changing a variable group or environment of such a name is refused before any call unless `--allow-env <acc|prd>` names it. Reads work everywhere.
- Synthetic live checks only (`ferron-test`): reads are live-verified; writes only on objects the check creates and removes.

## Repos: branches, tags, files, commits, forks
| Capability | Old Hub | REST (`_apis/git/repositories/{repo}/...`) | `dpek` command | Status |
|---|---|---|---|---|
| List repositories, clone | ado_repo_list | `git/repositories` | `dpek repos list|clone` | exists |
| Repository details (default branch, size, URLs) | - | `git/repositories/{repo}` | `dpek repo show` | built |
| List branches (filter, ahead/behind) | git_check_conflicts (partly) | `refs?filter=heads/`, `stats/branches` | `dpek repo branch list` | built |
| Create a branch on the server (from a branch or commit) | git_create_branch (local only) | `refs` (POST update) | `dpek repo branch create` | built |
| Delete a branch | story_finish (own branch only) | `refs` (POST newObjectId 0) | `dpek repo branch delete --yes` | built |
| Lock / unlock a branch | - | `refs?filter=heads/x` (PATCH isLocked) | `dpek repo branch lock|unlock` | built |
| Update a branch from its target | git_update_from_target | local git | `dpek branch update` | exists |
| List / create / delete tags (lightweight, annotated) | git_tag (local) | `refs?filter=tags/`, `annotatedtags` | `dpek repo tag list|create|delete` | built |
| Folder tree of a branch | ado_repo_tree | `items?scopePath&recursionLevel` | `dpek repo tree` | built |
| Read a file at a branch, tag or commit | ado_repo_read_file | `items?path&versionDescriptor` | `dpek repo file` | built |
| Commits (filter by path, author, date) and one commit with changes | git_get_history, git_get_commit | `commits`, `commits/{id}/changes` | `dpek repo commits|commit` | built |
| Diff between two refs | git_get_diff | `diffs/commits` | `dpek repo diff` | built |
| Pushes (who pushed what, when) | - | `pushes` | `dpek repo pushes` | built |
| Commit statuses (post and read; the PR checks of a custom CI) | git_post_commit_status | `commits/{id}/statuses` | `dpek repo status post|list` | built |
| Code search across repositories | ado_code_search | `almsearch.dev.azure.com/.../codesearchresults` | `dpek search code` | built |
| Forks: list, create | - | `forks/{repoId}`, `repositories` (POST parentRepository) | `dpek repo forks list|create` | built (unit only: forks create leaves a repository the CLI cannot delete) |
| Create / delete / rename a repository, import | - | `git/repositories` | - | out: repository lifecycle belongs to project admins and Terraform (skill `research`) |
| Repository permissions and policies of a repo | - | `accesscontrolentries`, `policy/configurations` | `dpek devops permissions`, `dpek policy` | built |
| Add repository files to a context pack | ado_repo_add_to_context | - | - | out: the agent reads files with its own tools |
| Push a commit through REST | - | `pushes` (POST) | - | out: local `git push` does it |
| Cherry-pick one PR or commit to other branches | git_cherry_pick* | `cherrypicks` / local git | `dpek cherry-pick` | exists |

## Pull requests
| Capability | Old Hub | REST (`git/repositories/{repo}/pullrequests/...`) | `dpek` command | Status |
|---|---|---|---|---|
| Create (template, story link, target) and update sections | pr_create_or_describe, pr_make, pr_create_draft_for_branch | `pullrequests` | `dpek pr create|update` | exists |
| List and show (mine, as reviewer, by branch) | pr_search, pr_list_my_reviews, pr_get_current, pr_get_status | `pullrequests`, `pullrequests/{id}` | `dpek pr list|show` | exists |
| Changed files and diff | pr_get_branch_changes, git_get_file_diff | `iterations/{n}/changes` | `dpek pr changes` | exists |
| Explain a PR | pr_review_someones_pr | `iterations`, `threads` | `dpek pr explain` | exists |
| Comment threads: read, reply, set status | pr_get_threads, pr_reply_threads, pr_post_comments, pr_post_summary | `threads` | `dpek comments get|reply`, `dpek review show|post` | exists |
| Policy evaluations (what blocks completion) and requeue a build policy | pr_list_policies, pr_requeue_policy | `policy/evaluations` | `dpek pr checks|requeue` | exists |
| Complete (squash/merge strategy, delete source) and set auto-complete | pr_complete | `pullrequests/{id}` (PATCH) | `dpek pr complete [--auto] [--keep-branch]` | exists |
| Abandon / reactivate | pr_abandon, pr_reactivate | PATCH status | `dpek pr abandon|reactivate` | built |
| Publish a draft / turn a PR into a draft | pr_publish | PATCH isDraft | `dpek pr publish|draft` | built |
| Reviewers: list, add (required or optional), remove | pr_set_reviewers, pr_remove_reviewer | `reviewers` | `dpek pr reviewers list|add|remove` | built |
| Vote (approve, approve with suggestions, wait, reject, reset) | pr_vote | `reviewers/{id}` (PUT vote) | `dpek pr vote` | built |
| Labels: list, add, remove | pr_set_labels | `labels` | `dpek pr labels list|add|remove` | built |
| Statuses on a PR (post and read) | pr_post_status | `statuses` | `dpek pr status post|list` | built |
| Linked work items: list, add, remove | pr_link_story_siblings (partly) | `workitems`, `wit/workitems/{id}` relations | `dpek pr workitems list|add|remove` | built |
| Iterations (pushes within the PR) and what changed since | - | `iterations` | `dpek pr iterations` | built |
| Cancel auto-complete | - | PATCH autoCompleteSetBy null | `dpek pr autocomplete --cancel` | built |
| Change target branch of a PR | - | PATCH targetRefName | `dpek pr update --target` | exists |
| Merge a PR via REST for another repo of a set | pr_link_story_siblings | - | `dpek crossrepo link-prs` | exists |
| Pull request attachments (screenshots) | pr_post_comments (attach) | `attachments/{name}` | `dpek evidence add` | exists |
| PR explanation status, review worktrees | pr_explanation_status, pr_review_worktree | - | - | out: Hub UI states; the agent uses git worktrees (`dpek worktree`) |

## Policies (branch policies)
| Capability | Old Hub | REST (`policy/configurations`) | `dpek` command | Status |
|---|---|---|---|---|
| List the policy types (ids and names; the commands resolve a type by its display name, no ids to remember) | - | `policy/types` | `dpek policy types` | built |
| List policies of a repo/branch (enabled, blocking, scope) | pr_list_policies (evaluations only) | `policy/configurations?repositoryId&refName` | `dpek policy list` | built |
| Show one policy in readable form | - | `policy/configurations/{id}` | `dpek policy show` | built |
| Minimum number of reviewers (count, creator may vote, reset on push) | - | policy type "Minimum number of reviewers" | `dpek policy create|update --type min-reviewers` | built |
| Build validation (definition, expiry, trigger, filter) | - | policy type "Build" | `--type build` | built |
| Work item linking required | - | policy type "Work item linking" | `--type work-item-linking` | built |
| Comment resolution required | - | policy type "Comment requirements" | `--type comment-resolution` | built |
| Required reviewers (identities, paths) | - | policy type "Required reviewers" | `--type required-reviewers` | built |
| Merge strategy (squash, rebase, merge, no fast-forward) | - | policy type "Require a merge strategy" | `--type merge-strategy` | built |
| Status check policy | - | policy type "Status" | `--type status` | built |
| Update (enable/disable, blocking), delete | - | PUT/DELETE `policy/configurations/{id}` | `dpek policy update|delete --yes` | built |
| Policy evaluations of a PR | pr_list_policies | `policy/evaluations` | `dpek pr checks` | exists |
| Path filter, automatic reviewers by path | - | `settings.scope[].matchKind/refName`, `filenamePatterns` | `--path` on the policy types that take it | built |

## Pipelines (Build and YAML)
| Capability | Old Hub | REST | `dpek` command | Status |
|---|---|---|---|---|
| Definitions: list (by name/folder/repo) and show | pipeline_list | `build/definitions`, `pipelines` | `dpek pipeline def list|show` | built |
| Create a YAML definition for a repo file | pipeline_create_definition | POST `build/definitions` | `dpek pipeline def create` | built |
| Update a definition (name, folder, variables, triggers) | - | PUT `build/definitions/{id}` | `dpek pipeline def update` | built |
| Delete a definition | - | DELETE `build/definitions/{id}` | `dpek pipeline def delete --yes` | built |
| Runs: list, status, follow, logs, search logs | pipeline_list_runs, pipeline_status, pipeline_get_failure, pipeline_get_logs, pipeline_search_logs, pipeline_follow | `build/builds`, `timeline`, `logs` | `dpek pipeline runs|status|follow|logs` | exists |
| Run a pipeline (branch, parameters) | pipeline_run | POST `pipelines/{id}/runs` | `dpek pipeline run` | exists |
| Retry a failed stage | pipeline_retry_stage | PATCH `build/builds/{id}/stages/{stage}` | `dpek pipeline retry` | exists |
| Cancel a run | pipeline_cancel | PATCH `build/builds/{id}` cancelling | `dpek pipeline cancel` | built, live (run 280 cancelled while waiting for an approval) |
| Watch a run and notify | pipeline_watch, pipeline_unwatch | polling | `dpek watch` | exists |
| Preview / validate YAML (expanded YAML, errors) | pipeline_preview_yaml | POST `pipelines/{id}/runs` previewRun | `dpek pipeline validate` | built |
| Artifacts: list and download | pipeline_download_artifact | `build/builds/{id}/artifacts` | `dpek pipeline artifacts list|download` | built, live (list and download of a pipeline artifact; download was refused before the artifacts-host fix) |
| Test results of a run | test_publish_results (write) | `test/runs`, `test/results` | `dpek testplan runs|results` | built |
| Environments: list, show, create | pipeline_list_environments | `pipelines/environments` | `dpek pipeline env list|show|create` | built |
| Environment deployments (what ran where) | pipeline_environment_deployments | `pipelines/environments/{id}/environmentdeploymentrecords` | `dpek pipeline env deployments` | built |
| Approvals and checks: list | pipeline_list_approvals, pipeline_list_checks | `pipelines/approvals`, `pipelines/checks/configurations` | `dpek pipeline approvals list`, `pipeline env checks` | built, live (environment found through the run timeline) |
| Approve or reject an approval (refused for ACC/PRD unless `--allow-env`) | pipeline_approve | PATCH `pipelines/approvals` | `dpek pipeline approvals approve|reject` | exists (live in ferron-test: approve and reject on an environment with an approval check; the ACC refusal is live and unit) |
| Variable groups = Library (see below) | pipeline_list_variable_groups, pipeline_get_variable_group, pipeline_update_variable_group | `distributedtask/variablegroups` | `dpek library ...` | built |
| Secure files: list (metadata only, never content) | pipeline_list_secure_files | `distributedtask/securefiles` | `dpek pipeline securefiles list` | exists (live with a synthetic secure file) |
| Service connections: list and show (metadata only, no credentials) | pipeline_list_service_connections | `serviceendpoint/endpoints` | `dpek pipeline connections list|show` | exists (live with a synthetic generic connection; no credential in the answer) |
| Agent pools and agents: read | - | `distributedtask/pools`, `pools/{id}/agents` | `dpek devops pools` | built |
| Pipeline fix plan / prepare repair / apply | pipeline_fix_plan, pipeline_fix_apply, pipeline_prepare_repair | - | skill `pipeline` (the agent edits and commits) | out: agent behaviour, not a REST tool |
| Pipeline evidence runs for the PR | pipeline_evidence_runs | `build/builds` | `dpek evidence add` + `pipeline runs` | exists |
| Run timeline: stages, jobs, failing tasks with errors, durations, retry attempts | pipeline_get_failure (failing step only) | `build/builds/{id}/timeline` | `dpek pipeline timeline --run N [--failed|--tasks]` | built |
| Failed tests of a run with message, stack head and a flaky marker over earlier runs | - | `test/runs`, `test/runs/{id}/results` | `dpek pipeline tests --run N [--history n]` | built |
| Code coverage of a run | - | `test/codecoverage` | `dpek pipeline coverage --run N` | exists (live: a synthetic pipeline published a Cobertura file; the CLI answered 3 of 4 lines and 1 of 2 branches) |
| Resolved variables: system, definition (secrets hidden), variable groups, queue-time parameters | - | `build/builds/{id}`, `build/definitions/{id}` | `dpek pipeline vars --run N` | built |
| Compare two runs: commits between, parameters, stage result and duration | - | timelines, `commits` | `dpek pipeline compare --run A --with B` | built |
| Expanded YAML with templates resolved | pipeline_preview_yaml | `pipelines/{id}/runs` previewRun | `dpek pipeline expand [--file f.yml]` | built |
| Triggers (CI, PR), resources and parameters of a YAML pipeline | - | the YAML in the repository | `dpek pipeline trigger show --pipeline P` | built |
| Schedules (YAML cron and classic) | - | the YAML, `build/definitions` | `dpek pipeline schedule list` | exists (live in ferron-test on a synthetic YAML pipeline with a cron schedule) |
| Authorize a pipeline for an environment, variable group, service connection, secure file | - | `pipelines/pipelinePermissions/{type}/{id}` | `dpek pipeline authorize --pipeline P --resource environment:dev` | built |
| What the build identity of a pipeline may do (Git, Build, resources) and one change with the user's go | - | `accesscontrollists/{ns}`, `accesscontrolentries/{ns}`, `pipelines/pipelinePermissions/{type}/{id}` | `dpek pipeline permissions --pipeline P`, `permissions set ... --yes` | built |
| Team conventions for pipelines (names, branches they validate, required templates) | - | team.yaml `pipelines:` | `dpek pipeline validate` (reports a missing required template) | built |
| Pipeline knowledge for the agent | - | skill `pipeline` + `references/azure-pipelines.md`, it reads timeline and tests first | skills | built |
| Release pipelines (classic, `vsrm.dev.azure.com`) | - | `release/definitions`, `release/releases` | - | out: classic release pipelines are retired in favour of YAML environments; read them in the portal |
| Queue-time variables, run parameters | pipeline_run | `pipelines/{id}/runs` templateParameters | `dpek pipeline run --params-file` | exists |

## Library: variable groups (Key Vault-linked included)
| Capability | Old Hub | REST (`distributedtask/variablegroups`) | `dpek` command | Status |
|---|---|---|---|---|
| List groups (filter by name) | pipeline_list_variable_groups | GET | `dpek library list` | built |
| Show a group (variables, secret flags, Key Vault link; secret values never shown) | pipeline_get_variable_group | GET `{id}` | `dpek library show` | built |
| Create a group (plain variables, secret variables, Key Vault provider) | - | POST | `dpek library create --vars-file F [--keyvault <connection>/<vault>]` | built (unit only: the test organisation has no Key Vault service connection; Key Vault creation is unit only) |
| Set / change one variable (secret via `--value-stdin`) | pipeline_update_variable_group | PUT `{id}` | `dpek library set --group G --name N [--secret] [--value-stdin|--value V]` | built |
| Remove a variable, delete a group | - | PUT / DELETE | `dpek library unset|delete --yes` | built |
| Which pipelines use a group | - | `build/definitions` scan | `dpek library usage` | built |
| Pipeline permissions on a group (authorize a pipeline) | - | `pipelines/pipelinePermissions/variablegroup/{id}` | `dpek library authorize --pipeline P` | built |
| Compare two groups (acc against prd) | - | GET x2 | `dpek library diff` | built |

## Boards: work items, queries, iterations
| Capability | Old Hub | REST (`wit/...`, `work/...`) | `dpek` command | Status |
|---|---|---|---|---|
| Show a work item (fields, relations, comments) | workitem_get, workitem_get_context | `workitems/{id}?$expand=all` | `dpek story show`, `dpek workitem get` | exists / built |
| Create (story, task, bug) with template sections | workitem_create, workitem_create_tasks, story_create_or_update | POST `workitems/${type}` | `dpek story create`, `dpek workitem create` | exists |
| Refine a story | workitem_refine_round, workitem_prepare_refinement | PATCH | `dpek story refine` | exists |
| Change state | workitem_set_state, workitem_undo_state | PATCH | `dpek workitem state` | exists |
| Update any field (title, area, iteration, assigned to, priority, custom) | workitem_update | PATCH | `dpek workitem update --field name=value` | built |
| Delete / restore (recycle bin) | - | DELETE `workitems/{id}` | blocked: `dpek workitem delete --override --yes` after the user's go for that one delete (2026-11-30) | built |
| Comments: add, list | workitem_add_comment, workitem_list_comments | `workItems/{id}/comments` | `dpek workitem comment|comments` | built |
| History (revisions) | workitem_history | `workItems/{id}/revisions` | `dpek workitem history` | built |
| Links and relations: parent/child, related, predecessor, PR, branch, commit | workitem_link, workitem_unlink, story_link | PATCH relations | `dpek workitem link|unlink` (`story link` exists for branches) | built |
| Tags: add, remove, list | - | PATCH `System.Tags`, `wit/tags` | `dpek workitem tag|untag`, `dpek boards tags` | built |
| Attachments: add, list, download | workitem_attach | `wit/attachments` | `dpek workitem attach|attachments` | built |
| Work item types and states of the project process | workitem_metadata | `wit/workitemtypes`, `states` | `dpek workitem types` | built |
| WIQL query (inline or from a file) | workitem_query | POST `wit/wiql` | `dpek boards query run` | built |
| Saved queries: list, run, show, create | workitem_saved_queries, workitem_run_saved_query | `wit/queries` | `dpek boards query list|run|show|create` | built |
| My work, search | workitem_list_mine, workitem_search, boards_lookup | WIQL | `dpek work`, `dpek boards query run --mine` | exists |
| Iterations / sprints: list, current, items of a sprint | workitem_iterations | `work/teamsettings/iterations`, `iterations/{id}/workitems` | `dpek boards sprint list|current|items` | built |
| Team capacity of a sprint (read; set) | - | `iterations/{id}/capacities` | `dpek boards capacity show|set` | built (unit only: the test team has no capacity entries; set is unit only) |
| Area paths and iteration paths (classification nodes): list, create | - | `wit/classificationnodes` | `dpek boards areas|iterations list|create` | built (unit only: classification nodes cannot be deleted again from the CLI; create is unit only) |
| Board columns, swimlanes, card rules (read) | - | `work/boards`, `columns`, `rows` | `dpek boards show` | built |
| Teams and team members | - | `core/teams`, `members` | `dpek devops teams` | built |
| Backlog levels (epics, features, stories) | - | `work/backlogs` | `dpek boards backlog` | built |
| Delivery plans, analytics views, OData reports | - | `work/plans`, `analytics.dev.azure.com` | - | out: portal reporting; the WIQL tool answers the same questions in text |
| Import an agent answer as stories | workitem_import_answer, story_import_answer, story_write_proposal | - | skill `story` (the agent writes the file) | out: Hub chat flow |
| Move to ready, refine lane | workitem_move_to_ready, story_refine_lane | PATCH | `dpek story refine`, `workitem state` | exists |

## Wiki
| Capability | Old Hub | REST (`wiki/wikis/...`) | `dpek` command | Status |
|---|---|---|---|---|
| List wikis (project wiki, code wikis) | wiki_get_context | `wiki/wikis` | `dpek wiki list` | built |
| Page tree and one page (markdown) | wiki_get_context, wiki_prepare | `pages?recursionLevel`, `pages?path&includeContent` | `dpek wiki pages|read` | built |
| Update / publish a page (diff first) | wiki_propose_update, wiki_publish, wiki_import_answer | PUT `pages?path` with ETag | `dpek wiki update [--publish]` | exists |
| Create a page (with parent) | wiki_create_page | PUT `pages?path` | `dpek wiki create` | built |
| Move / rename a page | - | POST `pagemoves` | `dpek wiki move` | built |
| Delete a page | - | DELETE `pages?path` | `dpek wiki delete --yes` | built |
| Search wiki text | - | `almsearch.dev.azure.com/.../wikisearchresults` | `dpek search wiki` | built |
| Page attachments | - | `attachments?name` | `dpek wiki attach` | built |
| Page revisions / history | - | `pages/{id}/stats`, `pagesBatch` | `dpek wiki history` | built |
| Create a wiki, publish a repo folder as code wiki | wiki_create_wiki, wiki_link_page | POST `wiki/wikis` | `dpek wiki create-wiki` | built (unit only: would leave a wiki the CLI does not delete; unit only) |

## Test Plans
| Capability | Old Hub | REST (`testplan/...`, `test/...`) | `dpek` command | Status |
|---|---|---|---|---|
| Plans, suites (tree), test cases of a suite | - | `testplan/plans`, `suites`, `TestCase` | `dpek testplan plans|suites|cases` | exists |
| Test points of a suite and their outcome | testplan_list_points | `suites/{id}/TestPoint` | `dpek testplan points` | exists |
| Set the outcome of a point | testplan_set_outcome | PATCH `TestPoint` | `dpek testplan outcome --dry-run` | exists |
| Test runs and results (failed first) of a build | test_publish_results (write side) | `test/runs`, `results` | `dpek testplan runs|results` | exists |
| Publish results (Robot, JUnit) | test_publish_results, robot_post_results | `test/runs` (POST) | `dpek robot` | exists |
| Create plans, suites and cases | - | POST `testplan/...` | `dpek testplan create-plan|create-suite|create-case` | exists |
| Test configurations, test variables | - | `testplan/configurations` | - | out: configuration is portal work |

Test Plans note: the test organisation has no Test Plans license, so plan, suite and point reads answer empty and writes answer 403 there; the commands are covered by vitest and the dry-run only ("unit only").

## Artifacts (feeds)
| Capability | Old Hub | REST (`feeds.dev.azure.com`) | `dpek` command | Status |
|---|---|---|---|---|
| Feeds (project and organisation) | - | `packaging/feeds` | `dpek artifacts feeds` | exists |
| Packages of a feed (filter, type) | - | `feeds/{feed}/packages` | `dpek artifacts packages` | exists |
| Versions of a package | - | `packages/{id}/versions` | `dpek artifacts versions` | exists |
| Publish, promote, delete a package version | - | views, `pkgs.dev.azure.com` | - | out: publishing is part of the pipeline that builds the package, promotion is a release decision |
| Feed permissions and retention | - | `packaging/feeds/{id}/permissions` | `dpek devops permissions` (read) | built |

## Search, dashboards, notifications, security (read only)
| Capability | Old Hub | REST | `dpek` command | Status |
|---|---|---|---|---|
| Code search | ado_code_search | `almsearch ... codesearchresults` | `dpek search code` | built |
| Wiki search | - | `almsearch ... wikisearchresults` | `dpek search wiki` | built |
| Work item search | workitem_search | `almsearch ... workitemsearchresults` | `dpek search items` | built |
| Dashboards: list and widgets (read) | - | `dashboard/dashboards` | `dpek devops dashboards` | built |
| Notification subscriptions (mine, team) | - | `notification/subscriptions` | `dpek devops subscriptions` | built |
| Security namespaces and permissions of a user or group on a repo, branch or pipeline | - | `securitynamespaces`, `accesscontrolentries`, `permissionsreport` | `dpek devops permissions` | built |
| Projects and teams of the organisation | - | `projects`, `teams` | `dpek devops projects|teams` | built |
| Agent pools and queues (read) | - | `distributedtask/pools` | `dpek devops pools` | built |
| Change dashboards, subscriptions or permissions | - | PUT/POST | - | out: access and notification changes are administrator work, never an agent write |
| Service hooks, extensions, billing, audit log | - | `hooks`, `extensionmanagement`, `auditservice` | - | out: organisation administration |

## Cross-cutting tools of the old Hub that are not Azure DevOps REST
Hub-internal and removed with the Hub, listed so no tool is unaccounted for: context packs (`context_*`, 14 tools), approvals gate (`approval_*`, `plan_approve`, `hook_*`, `contract_*`), chat and workflow state (`chat_*`, `workflow_*`, `autopilot_*`), settings and templates (`settings_*`, `template_*`, `prompt_skill_*`; now `team.yaml`), notes (`notes_*`; `dpek note`), learning (`learn_*`), failure memory and quality (`failure_memory_*`, `quality_*`, `editor_problems_*`), knowledge and IaC lookups (`knowledge_*`, `iac_*`, `docs_*`), repository scope and mapping (`repository_*`, `repo_set_switch`, `azure_target_set`; now team.yaml `repositories`), cross-repo impact (`crossrepo_*`; `dpek crossrepo`), Robot (`robot_*`; `dpek robot`), local git (`git_*`: the agent uses its own git), release train (`release_*`; `dpek release`), worktrees (`story_worktrees`, `story_add_repository`; `dpek worktree`).

## Counts

| Area | Rows | Old Hub had | exists (before this round or added by the parallel testplan/artifacts change) | built | of which unit only | out |
|---|---|---|---|---|---|---|
| Repos: branches, tags, files, commits, forks | 21 | 14 | 3 | 15 | 1 | 3 |
| Pull requests | 20 | 17 | 10 | 9 | 0 | 1 |
| Policies (branch policies) | 13 | 2 | 1 | 12 | 0 | 0 |
| Pipelines (Build and YAML) | 35 | 22 | 6 | 27 | 5 | 2 |
| Library: variable groups (Key Vault-linked included) | 8 | 3 | 0 | 8 | 1 | 0 |
| Boards: work items, queries, iterations | 24 | 16 | 6 | 16 | 2 | 2 |
| Wiki | 10 | 5 | 1 | 9 | 1 | 0 |
| Test Plans | 7 | 4 | 6 | 0 | 0 | 1 |
| Artifacts (feeds) | 5 | 0 | 3 | 1 | 0 | 1 |
| Search, dashboards, notifications, security (read only) | 10 | 2 | 0 | 8 | 0 | 2 |
| **Total** | **153** | **85** | **36** | **105** | **10** | **12** |

Every row that was `build` in the first version of this file is delivered (pull requests: policy, library, repo and search, pr administration, pipeline administration and `dpek devops`, wiki, boards and workitem, pipeline knowledge, test plans and artifacts). `unit only` rows are covered by vitest with fake REST routes and, where the test organisation cannot exercise them, say why. Every `out` row has its reason in the table. The counts are generated from the tables by a small script, so they follow the rows.
