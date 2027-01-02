import { randomUUID } from "node:crypto";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";
import { entry, hash, iso, localTarget, type Run, type Target } from "../src/lib/deploy/model.js";
import { newPlan } from "../src/lib/deploy/plan.js";
import { revision } from "../src/lib/deploy/sources.js";
import { runDir } from "../src/lib/deploy/store.js";
import { join } from "node:path";

export const consumer = `trigger:
  branches:
    include: [feature/*]
resources:
  repositories:
    - repository: support
      type: git
      name: test-project/test-repo
      ref: helpers
stages:
  - template: /shared/stages.yml@support
`;
const stages = `stages:
  - stage: DeployFeatureBranchEnvironment
    variables:
      ENVIRONMENT: dev
    jobs:
      - template: tasks.yml
        parameters:
          workspaceName: $(Build.Repository.Name) $(Build.SourceBranchName)
`;
export const steps = `steps:
  - checkout: self
  - checkout: support
    path: s/support
  - task: UsePythonVersion@0
    inputs: {versionSpec: '3.12'}
  - task: PythonScript@0
    name: check
    displayName: Verify inputs
    inputs:
      scriptSource: filePath
      scriptPath: $(Build.SourcesDirectory)/support/scripts/validate_configs.py
  - task: PythonScript@0
    displayName: Apply
    inputs:
      scriptSource: filePath
      scriptPath: $(Build.SourcesDirectory)/support/scripts/publish_all_items.py
    env:
      ACCESS_TOKEN: $(ACCESS_TOKEN)
      WORKSPACE_ID: $(WORKSPACE_ID)
`;
export const jobs = `parameters:
  - name: workspaceName
    type: string
jobs:
  - deployment: Run
    strategy:
      runOnce:
        deploy:
          steps:
            - template: sub/steps.yaml
`;
export const pipeline = { name: "Sample", definition: 2, yaml: entry, projectId: randomUUID(), repositoryId: randomUUID() };

export function fixture(opts: { steps?: string; tasks?: string; stages?: string; consumer?: string } = {}) {
  const { dir, bare } = makeRepo();
  const git = (...args: string[]) => sh(dir, args);
  git("switch", "-q", "-c", "helpers");
  write(dir, "shared/stages.yml", opts.stages ?? stages);
  write(dir, "shared/tasks.yml", opts.tasks ?? jobs);
  write(dir, "shared/sub/steps.yaml", opts.steps ?? steps);
  write(dir, "scripts/validate_configs.py", "print('validated')\n");
  write(dir, "scripts/publish_all_items.py", "raise RuntimeError('test never publishes')\n");
  for (const name of ["configure_fabric_environment_libraries.py", "publish_environment_package_to_onelake.py",
    "apply_workspace_tags.py", "manage_initial_deployment_marker.py", "generate_local_profiles.py", "sync_dbt_package.py"])
    write(dir, `scripts/${name}`, "raise RuntimeError('online-only fixture must not run')\n");
  git("add", ".");
  git("commit", "-qm", "helpers");
  const shared = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/helpers", shared);
  git("switch", "-q", "-c", "feature/sample", "main");
  write(dir, entry, opts.consumer ?? consumer);
  write(dir, ".gitignore", "*.ignore\n");
  git("add", ".");
  git("commit", "-qm", "consumer");
  const t = localTarget(dir);
  const api = fakeFetch([]);
  const ctx = ctxFor(dir, api.fn);
  return { dir, bare, git, t, shared, rev: revision(t), api, ...ctx };
}
export function localRun(t: Target, extra: Partial<Run> = {}): Run {
  const rev = revision(t);
  const id = randomUUID();
  return { ...newPlan(t, rev), key: t.key, head: rev.head, tree: rev.tree, id, mode: "local", source: "worktree",
    state: "running", started: iso(), user: hash("example"), log: join(runDir(t.root, id), "output.log"), pipeline,
    workspaceId: randomUUID(), ...extra };
}
