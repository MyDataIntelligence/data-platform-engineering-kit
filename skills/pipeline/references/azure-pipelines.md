# Azure Pipelines YAML decisions

## Stages, jobs and steps

A stage groups jobs behind one dependency and resource-check boundary. Stages run in sequence by default. Jobs in a stage can run concurrently unless linked by `dependsOn`. Steps run in order inside their job. A root `steps` list implies one job and one stage. Put `dependsOn` on stages or jobs. Use `condition` on a stage, job or executable step. Look up task inputs separately from the YAML schema. [Schema](https://learn.microsoft.com/en-us/azure/devops/pipelines/yaml-schema/) · [Stages](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/stages) · [Jobs](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/phases)

Use `dependsOn: []` for an independent stage. To fan in, give the downstream stage or job an explicit list such as `dependsOn: [Unit, Integration]`. Check ordering, outputs, shared writers and gates before removing an edge. A custom condition replaces the default success check. For main-only deployment after successful tests use `and(succeeded(), eq(variables['Build.SourceBranch'], 'refs/heads/main'))`. Reserve `succeededOrFailed()` for work such as collecting results after a test failure. [Conditions](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/conditions)

Keep short sequential operations in one job when they need the same workspace, pool, access and retry boundary. Microsoft-hosted jobs receive fresh agents. Use a published artifact when another job needs files. For small values, emit an output variable from a named step using `isOutput=true`. A dependent job can map it with `$[ dependencies.Build.outputs['emit.version'] ]`. [Jobs and outputs](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/phases) · [Pipeline artifacts](https://learn.microsoft.com/en-us/azure/devops/pipelines/artifacts/pipeline-artifacts)

## Deployment grouping and recovery

| Situation | Design and trade-off |
| --- | --- |
| Components ship together | Group deployment jobs in one stage if their release window, approvals and release version match. Give each job its target environment and add dependencies for migration order or shared writers. A stage waits for all checks on all resources it uses. Grouping independent sign-offs can delay every component. [Approvals and checks](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/approvals) |
| One target, same access and recovery procedure | Put ordered named steps in one deployment job under `strategy.runOnce.deploy.steps`. This can remove duplicate setup. A retry can repeat earlier writes, so confirm idempotency before merging jobs. Separate jobs or stages when operators need independent retry, promotion or approval. [Deployment jobs](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/deployment-jobs) |
| Multiple release pipelines for one workload | A YAML environment aggregates deployment history from pipelines that target it. Group reporting there when independent cadences or owners justify separate pipelines. For a VM fleet use environment VM resources and tags. A Classic deployment group is a set of agent-equipped machines in a Classic release pipeline. [Environments](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/environments) · [Classic deployment groups](https://learn.microsoft.com/en-us/azure/devops/pipelines/release/deployment-groups/) |
| Unsafe concurrent releases | Inspect the actual exclusive lock on the protected resource. With that check, `lockBehavior: sequential` preserves waiting runs when each migration matters. The default `runLatest` favors the newest waiting run when releases supersede one another. Resource owners configure approvals, branch control, required templates and other checks outside pipeline YAML. [Checks and locks](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/approvals) |
| Change needs progressive rollout | Use `rolling` for VM resource batches or `canary` when the application supports incremental delivery and health checks. Define how to halt rollout, restore the previous artifact and handle incompatible data migrations. The `on.failure` hook runs recovery steps you supply. A stage retry in a rolling VM deployment can repeat healthy targets. [Deployment strategies and lifecycle hooks](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/deployment-jobs) |

Build once and promote the tested artifact with its source run and commit. Deployment jobs automatically download artifacts in the `deploy` hook. For large inputs, select needed artifacts explicitly and suppress the default download if necessary. Deployment jobs need an explicit `checkout: self` when they invoke scripts from source. [Artifact selection](https://learn.microsoft.com/en-us/azure/devops/pipelines/artifacts/pipeline-artifacts) · [Deployment workspace](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/deployment-jobs)

When two operations ship and retry together, the enclosing stage can contain this job. Here the scripts live in the source repository and the build published the tested package as an artifact named `drop`. [Deployment jobs](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/deployment-jobs)

```yaml
jobs:
- deployment: DeployService
  environment: dev
  strategy:
    runOnce:
      deploy:
        steps:
        - checkout: self
        - bash: ./ci/deploy.sh "$(Pipeline.Workspace)/drop"
          displayName: Deploy tested package
        - bash: ./ci/check-service.sh
          displayName: Check deployed service
```

## Triggers and optional checks

- **Push.** Use explicit CI branch and path filters after mapping shared dependencies such as lockfiles, templates and build tooling. In Azure Repos, an omitted `trigger` depends on the organization's or project's implied-CI setting. `trigger: none` disables push CI. Inspect UI overrides and the YAML revision for the triggering branch. [Azure Repos CI](https://learn.microsoft.com/en-us/azure/devops/pipelines/repos/azure-repos-git)
- **Pull request.** Azure Repos Git uses build validation policies on the PR target branch. YAML `pr` triggers apply to GitHub and Bitbucket Cloud. Check the policy's required or optional status, path filter, automatic or manual queue and expiration. A reporting-only check can use an optional policy if the owner accepts merges after failure. Required evidence needs a required policy and a build that fails when the check fails. [Branch policies](https://learn.microsoft.com/en-us/azure/devops/repos/git/branch-policies) · [PR schema](https://learn.microsoft.com/en-us/azure/devops/pipelines/yaml-schema/pr)
- **Batch.** `trigger.batch: true` coalesces later pushes to the same branch during a CI run. It trades per-commit feedback for fewer runs. A run waiting on deployment approval delays the next batch. Consider separate CI and CD pipelines when timelines show this delay. Repository resource triggers do not support batching. [CI batching](https://learn.microsoft.com/en-us/azure/devops/pipelines/repos/azure-repos-git#batching-ci-runs)
- **Schedule.** YAML cron uses UTC and branch filters. Check UI schedules, which take precedence over YAML schedules. `always: true` runs even without relevant changes. Use it when external state changes or a recurring assurance check warrants the cost. [Scheduled triggers](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/scheduled-triggers)
- **Completion.** A pipeline resource can trigger CD after an upstream pipeline succeeds. Verify the default branch used to evaluate filters and which run supplies the artifact. Multiple triggering pipeline resources each start runs independently. Use an explicit dependency graph for a single release requiring all components. Look for an overlapping CI trigger before predicting duplicate runs. [Completion triggers](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/pipeline-triggers) · [Resource selection](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/resources)

## Templates, parameters and resources

- Extract repeated steps, jobs or stages into typed templates when callers need the same behavior and ownership. `extends` defines a common outer structure. A protected resource's required-template check can enforce its use. Pin a shared template repository to a reviewed commit and expand representative callers when changing it. Sharing YAML reduces maintenance. Each expanded job still runs. [Templates](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/templates)
- Typed runtime parameters are selected before execution and available to template expansion via `${{ parameters.name }}`. Use bounded values for optional test suites and deployment choices. Variables are strings. Compile-time expressions can read static variables. Task macros such as `$(version)` resolve before the task. Runtime expressions such as `$[ dependencies.Build.result ]` can read dependency state. A parameter cannot hold a secret. [Parameters](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/runtime-parameters) · [Expressions](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/expressions) · [Variables](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/variables)
- Declare external repositories, pipeline runs, containers and other inputs under `resources` to capture their identities. An external template reference loads YAML. Add `checkout: alias` when the agent also needs files from that repo. Adding a second checkout changes default source directories. Set explicit paths when scripts assume a layout and record each resolved commit when comparing runs. [Resources](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/resources) · [Multi-repo checkout](https://learn.microsoft.com/en-us/azure/devops/pipelines/repos/multi-repo-checkout)

## Agent time and feedback

| Timeline evidence | Candidate and verification |
| --- | --- |
| Repeated expensive downloads | Use `Cache@2` for reproducible dependencies. Key by OS, toolchain where relevant, and lockfile. Point the package manager at the cached path and support a cold install. Caches are immutable. Compare restore plus save time against the download time avoided. Required build outputs belong in artifacts. [Pipeline caching](https://learn.microsoft.com/en-us/azure/devops/pipelines/release/caching) |
| Independent test configurations dominate elapsed time | A `strategy.matrix` expands one job into independent configurations. For test sharding, assign disjoint tests to each worker and verify combined counts. Limit concurrency with `maxParallel`. Check eligible agents and parallel-job capacity first. Repeated setup and queueing can outweigh elapsed-time gains. [Matrix strategy](https://learn.microsoft.com/en-us/azure/devops/pipelines/yaml-schema/jobs-job-strategy) · [Parallel job capacity](https://learn.microsoft.com/en-us/azure/devops/pipelines/licensing/concurrent-jobs) |
| Checkout dominates the critical path | Use `checkout: none` in an artifact-only job, or bound history with `fetchDepth` when the job only needs the snapshot. Check version calculation, tags, change detection and merge-base consumers before reducing history. [Azure Repos checkout](https://learn.microsoft.com/en-us/azure/devops/pipelines/repos/azure-repos-git) |
| Test or coverage evidence disappears on failure | Publish test results and coverage from the paths the test runner actually writes. Inspect skipped tasks and preserve the original failure signal. Verify result counts and the source revision alongside elapsed time. [PublishTestResults@2](https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/publish-test-results-v2) · [PublishCodeCoverageResults@2](https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/publish-code-coverage-results-v2) |

## Credentials and access

Use a scoped service connection and a workload identity when available. Scope the job token to the project and limit repository access to the repositories the job needs. Keep privileged deployment credentials out of untrusted PR jobs. Use a protected variable group or Key Vault for secrets, authorize only intended pipelines, and map secrets to the consuming task's environment. Keep values out of YAML, command arguments, diagnostics and artifacts. [Pipeline security](https://learn.microsoft.com/en-us/azure/devops/pipelines/security/overview) · [Secrets](https://learn.microsoft.com/en-us/azure/devops/pipelines/security/secrets) · [Variable groups](https://learn.microsoft.com/en-us/azure/devops/pipelines/library/variable-groups)
