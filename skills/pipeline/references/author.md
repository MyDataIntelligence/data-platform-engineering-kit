# Review or change a pipeline

## Inspect the current behavior

1. Read the repo's entry YAML and a comparable pipeline or template. Check `pipelines:` in team.yaml for `validates` and `requiredTemplates`. For local suggestions use `dpek pipeline advise --file ci/ci.yml`. Use `dpek pipeline advise --all` for a repository review. Treat suggestions as candidates to investigate.
2. With access to the intended project, read `dpek pipeline def show --pipeline <name>` and `dpek pipeline trigger show --pipeline <name>`. Verify the repository, YAML path and default branch. For Azure Repos PR builds inspect the target branch's build policies. Inspect UI trigger overrides, environment checks and pipeline permissions separately when they affect the decision. [Azure Repos build validation](https://learn.microsoft.com/en-us/azure/devops/repos/git/branch-policies#build-validation) · [Resource checks](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/approvals)
3. Map each candidate to a concrete run and task. Use `dpek pipeline timeline --run <id> --tasks` for durations and retries. Use `dpek pipeline tests --run <id>` for results. Check how long runs waited for an agent or approval separately from time spent executing. Use the actual dependency chain to identify what delays completion. [Review run logs](https://learn.microsoft.com/en-us/azure/devops/pipelines/troubleshooting/review-logs) · [Pipeline duration reports](https://learn.microsoft.com/en-us/azure/devops/pipelines/reports/pipelinereport)

## Make an evidence-based proposal

Name the file and jobs, the observed cost, the smallest change that addresses it, and the evidence needed to keep it. For example, two serial jobs that restore the same dependencies against one target could share a deployment job. First verify the same pool, identity, inputs, checks and retry needs. Estimate the avoidable setup from task timings. Record what a retry would repeat if the second operation failed. [Job boundaries](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/phases) · [Deployment strategies](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/deployment-jobs)

When the evidence is limited to YAML, name the specific missing observation. A matching environment name alone cannot establish compatible permissions or recovery. A cache task's presence alone cannot establish a cache hit. Give the run, task, setting or owner that can resolve the question. [Pipeline caching](https://learn.microsoft.com/en-us/azure/devops/pipelines/release/caching) · [Environment permissions](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/environments)

## Choose the branch and repository revisions

Find the calling YAML with `dpek deploy pipelines`. Read `dpek pipeline refs --file ci/ci.yml` for cached branches or add `--branches` for a fresh read. Identify the source (`self`), the template alias and the full checkout commit. The default source is the current Git branch. DPEK suggests it first in the picker if the same full branch exists for the dependency. To select it deliberately use `--set shared=@current` or `--repo-ref shared=@current`. No matching branch? Inspect available refs. An edited template can have multiple callers. Follow each relevant caller and its repository resources. `--target-branch` is the comparison base for local CI. It does not choose which YAML runs.

- For one local test use `dpek deploy ci --yaml ci/ci.yml --repo-ref shared=feature/example --dry-run`. Review scripts and dependencies. Keep the same arguments on validation with the reviewed snapshot and ref hashes. Report server-only work separately.
- To inspect another published source and dependency, use `dpek pipeline refs --file ci/ci.yml --set self=feature/topic --set shared=feature/example --preview --definition 12`. This expands published YAML without queueing. It excludes unsaved and unpushed edits. Check permissions, defaults and possible side effects before a real run.
- Only if a manual run is requested, use `dpek pipeline run --name 12 --branch feature/topic --repo-ref shared=feature/example --expect-refs <fingerprint>`. Avoid a duplicate of an automatic build. Inspect `dpek pipeline refs --run 123` and checkout logs. A server may resolve a template differently. Treat a mismatch as unverified. [Run API](https://learn.microsoft.com/en-us/rest/api/azure/devops/pipelines/runs/run-pipeline?view=azure-devops-rest-7.1) · [Repository resources](https://learn.microsoft.com/en-us/azure/devops/pipelines/yaml-schema/resources-repositories-repository)
- For a requested persistent update preview `dpek pipeline refs --file ci/ci.yml --set shared=feature/example`. Show the YAML file, line, old and new ref and resolved commit. With consent, repeat with `--write --expect <fingerprint>`. Check the diff. This changes only the saved file. Never silently replace a tag, commit, variable, external connection or unverified ref. Keep unrelated edits intact. Refresh if the file, branch or commit moved.
- Check trigger filters, template parameters, other repositories, branch policies and the default branch separately. Changing a resource ref does not set the pipeline default branch or the PR target. Treat production and infrastructure runs as separate operations with their existing controls.

## Preview and verify a change

1. Edit the existing entry point or shared template according to the requested scope. Preview the consuming entry point before pushing YAML. Specify the branch holding referenced templates when it differs from the pipeline's default.

   ```sh
   dpek pipeline validate --file ci/ci.yml --branch <branch>
   dpek pipeline expand --file ci/ci.yml --branch <branch>
   ```

   The preview submits the local entry YAML as an override. The service resolves other templates from its repositories. Unpublished local template edits need separate verification. Inspect the expanded jobs, dependencies, conditions and targets. A `requiredTemplates` note identifies a DPEK team convention. Azure DevOps resource owners can separately enforce a required-template check. [Template expansion](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/templates) · [Required templates](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/approvals#required-template)
2. For a requested new definition use `dpek pipeline def create --name ci-<repo> --yaml ci/ci.yml`. Inspect resource access with `dpek pipeline permissions --pipeline <name> --resource environment:dev`. Grant scoped access only when the change includes that authorization.
3. After an authorized push, follow the intended run with `dpek pipeline follow --run <id>`. Compare several representative runs with the same branch type, resource versions, suite, pool and cache state. Record wall time to feedback, queue wait and total agent-minutes separately. Compare the test count, artifacts, deployment target and checks. Report run links, revisions and sample count. If only a preview is available, mark runtime and savings unverified. [Pipeline analytics](https://learn.microsoft.com/en-us/azure/devops/pipelines/reports/pipelinereport)

## Interpret a validation or run failure

| Evidence | First check |
| --- | --- |
| Missing template or unexpected property | Check the consuming YAML node, the referenced repo and ref, then the path and permitted schema at that node. Templates for steps, jobs and stages have different insertion points. [Schema](https://learn.microsoft.com/en-us/azure/devops/pipelines/yaml-schema/) |
| Expression rejected or empty | Check when the value becomes available and which expression contexts the property accepts. A value produced by a job requires a downstream dependency. [Expressions](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/expressions) |
| Skipped deployment or unexpected run | Inspect parent results, custom conditions, trigger reason, effective branch policy and pending resource checks. [Conditions](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/conditions) |
| Environment, repository, variable group or pool unavailable | Verify the spelling, project, pipeline authorization and build identity. For a queued job inspect pool demands, online matching agents and parallel-job capacity. [Resource authorization](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/resources) · [Parallel jobs](https://learn.microsoft.com/en-us/azure/devops/pipelines/licensing/concurrent-jobs) |
| Green job with missing tests | Inspect test task exit status, `continueOnError`, result file paths and published counts. A skipped task gives no execution evidence. [Publish test results](https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/publish-test-results-v2) |
