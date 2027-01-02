# Deploy and CI

Use **Deploy** in OpenCode 2 or VS Code, or open a shell in the consumer repository. The CLI keeps the run and its logs on the PC. You can close the editor and reopen the same run in either client.

## Choose a route

| Goal | Start here | Effect |
|---|---|---|
| See the route and changes | `dpek deploy --dry-run` | Resolves the job and dependency revisions. No Python steps, queue or Fabric writes. |
| Check saved work | `dpek deploy validate` | Runs supported validators in a separate checkout. |
| Try a CI pipeline | `dpek deploy ci --yaml cicd/ci_pipeline.yaml --dry-run` | Lists local checks, skipped conditions and work left for Azure. Remove `--dry-run` after reviewing the plan. |
| Try an uncommitted change in Fabric | `dpek deploy doctor`, then **Deploy locally** | Publishes a fixed snapshot of saved files to the confirmed feature workspace. No commit or push to your branch. |
| Deliver a commit | `dpek commit --push` with the normal commit arguments | Choose local, online or cancel before changing the index or creating a commit. |
| Follow a published revision | `dpek deploy --remote --build 123` | Checks the build against the current published revision and follows it. Queues nothing. |
| Review a pipeline | `dpek pipeline advise --file cicd/ci_pipeline.yaml` | Gives suggestions, source locations and checks. No deployment required. |

The editor uses the saved files on disk. Save your changes first. Selecting a file shows its impact. A deployment still uses the complete plan. The snapshot can include staged, unstaged and eligible untracked files. Keep credentials outside the repository. Ignore rules and filters for common local secrets cannot protect arbitrary content in source files.

## First use

1. Open a full Git clone with one Azure Repos origin and switch to your own `feature/…` branch. Install Python 3.12 with venv support. For online reads and local publication, use the appropriate personal Azure DevOps and Fabric sign-ins. Keep the token out of YAML, CLI arguments and chat.
2. Run `dpek deploy pipelines` to list local YAML files and matching Azure definitions. `dpek deploy inspect` reads the committed entry point offline. `dpek deploy --dry-run` shows the saved snapshot, the path through templates, branches, pinned revisions, scripts, target and write steps. Use `--no-fetch` with a complete local dependency cache. A missing ref stops the check.
3. Review the referenced imports, code, package sources, arguments and dependencies. A separate checkout and virtual environment protect the working tree. **Approved installers and Python code run with your OS permissions.** Only approve code you trust. Use the review action in your editor or the `dpek deploy accept` command printed by the preview. Keep its exact fingerprint, snapshot and selection flags. Repeat `--no-fetch` for an offline review. Approval alone starts no deployment.
4. Run `dpek deploy validate`. Check the first failure and every remaining online check. For a publication run `dpek deploy doctor`. If more than one definition matches, choose its numeric `--definition`. Verify the workspace identity, Git connection, latest deployment and scope of changes.
5. For a local write, use the workspace, snapshot and `scopeFingerprint` from `dpek deploy doctor --json`. For example, `dpek deploy --confirm-workspace "Fabric orders example" --expect-snapshot "$SNAPSHOT" --expect-scope "$SCOPE"` targets `feature/example` in `orders`. The command returns a run ID. Follow it with `dpek deploy status --id "$RUN"`.

The dry run estimates changes from the local history. Both editors check the deployment history before local publication. Check the verified selection, including committed configurations marked `is_deleted: true`. The scope hash stops publication if the selection, baseline, definition, workspace or dependency revisions change after confirmation.

If a feature workspace intentionally omits a Lakehouse, pass its exact item name, such as `--skip-lakehouse transform`, to **each** preview, doctor, trust-acceptance and local deploy command. DPEK excludes that Lakehouse from Fabric item publish and orphan reconciliation, omits only its ID/connection bindings, and keeps any dependent task blocked if it still requires those IDs. The skipped item and choice are fingerprinted and shown in the plan; this option is local-only and cannot be sent to an online pipeline.

A local publication follows `cicd/cd_pipeline.yaml` to the supported feature deployment job. It requires the existing Git-connected workspace for the exact organization, project, repository and branch. DPEK refuses an ambiguous or changed target, missing inputs and unsupported writes. It leaves workspace creation, Git connection and access role changes to the team process. Local feature generation disables event delivery. Review DDL, shortcut changes and removals before any write.

For incremental work DPEK uses a verified previous deployment. A Git parent alone proves no deployment. An unknown baseline, a conflicting run or incomplete history requires investigation. If the branch needs its first official deployment, use the approved online path and fetch the resulting commit. An unsuccessful local run leaves the previous baseline in place.

## Before a push

**Local and online both push to origin.** A standalone local deployment uses saved work without a push. A plain commit without `--push` or `--pr` does not select a deployment.

- **Local** validates the target and inputs, keeps the normal commit checks, appends one `[skip ci]` marker to the final message, verifies the pushed branch and commit, then deploys that commit from this PC. The marker may suppress **all ordinary Azure Pipelines CI triggers for the push**, including unrelated builds. Required PR validation may still run. Check whether team policy permits this route.
- **Online** checks the entire outgoing range for skip markers and watches for the triggered run on the selected definition, repository, branch and commit. A delay is no reason to queue another build. When a pipeline has no trigger, first check Azure and choose an explicit manual run if needed.
- **Cancel** leaves the index, commits, remote and deployment state alone.

For a supported push, a non-interactive caller without a decision receives `deploymentChoiceRequired`. Pass `--deploy local --confirm-workspace "Fabric orders example"`, `--deploy online` or `--deploy cancel` only for the chosen request. The same choice applies when PR creation would push. An existing outgoing commit with no marker needs an explicit `--marker-commit` for an extra empty commit if local delivery is appropriate. DPEK does not rewrite published work.

## Check the branches

`self` is the repository that owns the pipeline. Its default is the full active branch. A repository resource can name a different branch in `resources.repositories[].ref`. A CI comparison target such as `--target-branch staging` changes the comparison base only.

```sh
dpek pipeline refs --file cicd/ci_pipeline.yaml
dpek pipeline refs --file cicd/ci_pipeline.yaml --branches
dpek pipeline refs --run 123
```

The first command uses local refs. The second asks Azure Repos and suggests the full current branch first for each repository that actually has it. The last reports the branches and commit IDs recorded on a run, including old runs. A matching branch name does not guarantee matching files. Check the actual SHA and the template path.

### Try a branch once

Assume the shared template alias is `shared`. `@current` expands to your full current branch. DPEK refuses an unavailable selection. Use an explicit branch such as `shared=feature/example` when the shared repository uses another name.

```sh
dpek deploy --dry-run --yaml cicd/ci_pipeline.yaml --repo-ref shared=@current --json
dpek deploy validate --yaml cicd/ci_pipeline.yaml --repo-ref shared=@current --expect-snapshot "$SNAPSHOT" --expect-refs "$REF_HASH"
```

Read `snapshot` and `refFingerprint` from the reviewed local plan and complete the approval step first. Temporary refs are for a preview, local validation or an explicit online run. Local Fabric publication uses the reviewed default route.

For a **published** YAML file, Azure can expand a preview of a different source branch and its templates. Confirm the numeric definition, branch and `fingerprint` returned by that server preview before intentionally queuing one run.

```sh
dpek pipeline refs --file cicd/ci_pipeline.yaml --preview --definition 12 --set self=feature/example --set shared=feature/example --json
dpek pipeline run --name 12 --branch feature/example --repo-ref shared=feature/example --expect-refs "$SERVER_HASH"
```

Use `dpek pipeline run-again --run 123 --plan` to inspect a previous run. A manual `pipeline run` rejects `--plan` and `--set` before it contacts the service. In the example above, `--set` belongs to the branch preview. The manual run uses `--repo-ref` with `--expect-refs` after you have reviewed the selected branches and approved the run.

To follow a new online job in the deployment panel for the current branch, preview `dpek deploy --dry-run --remote --definition 12 --yaml cicd/ci_pipeline.yaml --json`. Only after inspection, repeat with `--expect-snapshot "$SNAPSHOT"` in place of `--dry-run`. If you previewed an override, repeat `--repo-ref` and pass the plan's `--expect-refs` value too. Use one start route per run.

### Change the saved YAML

```sh
dpek pipeline refs --file cicd/ci_pipeline.yaml --set shared=@current --json
dpek pipeline refs --file cicd/ci_pipeline.yaml --set shared=@current --write --expect "$EDIT_HASH"
git diff -- cicd/ci_pipeline.yaml
```

The first command proposes a change and checks the branch. Review the affected alias, line, old and new ref and exact revision. Use its `fingerprint` for `EDIT_HASH`. The write updates supported literal repository refs only. It leaves checkout, staging, commit and push to you. Changed inputs require another preview. Expression-based, tag or unsupported refs require manual review.

## Which checks ran?

Use `dpek pipeline advise --all` to discover CI, CD and templates. Choose the calling pipeline for a standalone template. A local CI plan can evaluate supported branch and path rules, validators, dbt project checks, Ruff, pytest with coverage and documentation steps. Supported Python setups use a private virtual environment. For offline installation, `DPEK_DEPLOY_WHEELS` may name an absolute local directory containing all required wheels.

A cached `origin/<target>` determines the comparison. Fetch it before the check. Without a verified merge base, review the full-snapshot notice and any pending branch checks. Arbitrary inline scripts, service connections, server tasks, checks, result publication and release approvals still need their own authorized path. A successful local result covers only the listed checks. Look at `remaining` before claiming a complete CI result.

Pipeline advice also appears where relevant in story context, validation, guidelines, commit previews and PR review. Each suggestion is a proposal to verify against your project settings. For example, merging jobs can save setup time if both use the same target, approval and rollback boundary. Keep independent approvals intact.

## Follow, investigate and recover

```sh
dpek deploy history
dpek deploy status --id "$RUN" --tail 20
dpek deploy logs --id "$RUN" --step 4
dpek deploy investigate --id "$RUN" --fix
```

The last command prepares an editable diagnosis and retest request. It does not send anything, push a fix or restart a run. Inspect filtered output before sharing it. For an Azure build, `dpek pipeline logs --run 123 --failed` can suggest checks based on the failed task.

`dpek deploy cancel --id "$RUN"` requests a local stop or stops monitoring an online job. Only add `--remote` to request cancellation of the actual Azure build. Cancellation cannot undo writes already sent. Verify the workspace, batch and operation IDs before retrying. An interrupted or uncertain write can require `--acknowledge-partial` after that check.

Use `dpek deploy retry --id "$RUN"` with the workspace confirmation for a local write to retry **the pinned inputs** or resume an online monitor. A code fix needs a new preview and validation of the changed snapshot. After a failed local deployment of a pushed commit, an explicitly chosen `dpek deploy --remote --id "$RUN"` can queue the verified published commit if it is still the branch head. Check for an existing Azure run first.

For teams using an existing list of allowed steps, see [Preflight](preflight.md). For Azure trigger behavior, see [Azure Repos Git CI](https://learn.microsoft.com/en-us/azure/devops/pipelines/repos/azure-repos-git?view=azure-devops). For templates and version selection see [repository resources](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/resources?view=azure-devops).
