import { existsSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run as command } from "../src/commands/deploy.js";
import { write } from "./helpers.js";
import { consumer, fixture, jobs, steps } from "./deploy-fixtures.js";
import { guardTarget, inside, localTarget, safeName, yamlPath } from "../src/lib/deploy/model.js";
import { assertReady, inspectSources, newPlan, preview, review } from "../src/lib/deploy/plan.js";
import { consumerAt, resource, revision, temp } from "../src/lib/deploy/sources.js";
import { checkConnection } from "../src/lib/deploy/workspace.js";
import { verifyGeneratorGuard } from "../src/lib/deploy/operations.js";

describe("feature job contract", () => {
  it("pins and reports a requested Lakehouse exclusion in the local plan", () => {
    const { dir, t, git, ctx, api } = fixture();
    write(dir, "lakehouses/transform.Lakehouse/.platform", "logicalId: transform\n");
    git("add", "lakehouses/transform.Lakehouse/.platform");
    git("commit", "-qm", "add transform fixture");
    const updatedTarget = localTarget(dir);
    const rev = revision(updatedTarget);
    const plan = newPlan(updatedTarget, rev);
    plan.skipLakehouses = ["transform"];
    const previewDir = temp(updatedTarget.root);
    try {
      const prepared = inspectSources(ctx, updatedTarget, rev, previewDir, plan, false, "skip-transform");
      expect(prepared.job.skipLakehouses).toEqual(["transform"]);
      expect(plan.notes.join(" ")).toContain("Local publish explicitly excludes Lakehouse transform");
    expect(plan.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(plan.issues).toEqual([]);
    expect(api.calls).toEqual([]);
    const plainDir = temp(updatedTarget.root);
    try {
      const plain = newPlan(updatedTarget, rev);
      inspectSources(ctx, updatedTarget, rev, plainDir, plain, false, "include-transform");
      expect(plain.fingerprint).not.toBe(plan.fingerprint);
    } finally { rmSync(plainDir, { recursive: true, force: true }); }
    } finally { rmSync(previewDir, { recursive: true, force: true }); }
  });
  it.each([["[]", "false"], ["[tst, FeAtUrE]", "true"], ["[feature-extra]", "false"], ["feature", undefined]])(
    "evaluates containsValue on the stage parameter %s", (environments, expected) => {
      const stages = `parameters: {scheduleEnvironments: ${environments}}
stages:
  - stage: DeployFeatureBranchEnvironment
    variables: {ENVIRONMENT: dev}
    jobs:
      - template: tasks.yml
        parameters:
          workspaceName: $(Build.Repository.Name) $(Build.SourceBranchName)
          preserveSchedules: \${{ containsValue(parameters.scheduleEnvironments, 'feature') }}
`;
      const tasks = jobs.replace("jobs:", "  - name: preserveSchedules\n    type: boolean\njobs:");
      const { ctx, t, rev, api } = fixture({ stages, tasks });
      const dir = temp(t.root);
      try {
        const plan = newPlan(t, rev);
        const inspect = () => inspectSources(ctx, t, rev, dir, plan, false, "example");
        if (expected === undefined) {
          expect(inspect).toThrow(/requires a declared string list/);
        } else {
          expect(inspect().job.parameters.preserveSchedules).toBe(expected);
          expect(plan.issues).toEqual([]);
        }
        expect(api.calls).toEqual([]);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
  );

  it.each([["auto", ""], ["none", "none"]])("passes workspaceTag default %s through the stage template", (tag, expected) => {
    const root = `parameters:
  - name: workspaceTag
    type: string
    default: ${tag}
${consumer}    parameters:
      \${{ if eq(parameters.workspaceTag, 'auto') }}:
        workspaceTag: ''
      \${{ else }}:
        workspaceTag: \${{ parameters.workspaceTag }}
`;
    const stages = `parameters: {workspaceTag: ''}
stages:
  - stage: DeployFeatureBranchEnvironment
    variables: {ENVIRONMENT: dev}
    jobs:
      - template: tasks.yml
        parameters:
          workspaceName: $(Build.Repository.Name) $(Build.SourceBranchName)
          workspaceTag: \${{ parameters.workspaceTag }}
`;
    const tasks = jobs.replace("jobs:", "  - name: workspaceTag\n    type: string\njobs:");
    const { ctx, t, rev, api } = fixture({ consumer: root, stages, tasks });
    const dir = temp(t.root);
    try {
      const plan = newPlan(t, rev);
      const prepared = inspectSources(ctx, t, rev, dir, plan, false, "example");
      expect(plan.issues).toEqual([]);
      expect(prepared.job.parameters.workspaceTag).toBe(expected);
      expect(api.calls).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("allows explicit review of the proposed snapshot, never a later save or a different plan", async () => {
    const { ctx, dir, t, rev, lines: out, api } = fixture();
    const p = await preview(ctx, t, rev, { noFetch: true });
    expect(p.reviewRequired).toBe(true);
    const args = ["accept", "--no-fetch", "--fingerprint", p.fingerprint!, "--expect-snapshot", p.snapshot];
    expect(p.issues[0]).toContain(`dpek deploy ${args.join(" ")}`);
    args.push("--json");
    write(dir, "pending.txt", "later change");
    await expect(command(args, ctx)).rejects.toThrow(/snapshot changed/);
    expect((await preview(ctx, t, rev, { noFetch: true })).reviewRequired).toBe(true);
    rmSync(join(dir, "pending.txt"));
    await command(args, ctx);
    const approved = JSON.parse(out.at(-1)!);
    expect(approved.issues).toEqual([]);
    expect(approved.reviewRequired).toBeUndefined();
    expect(approved.snapshot).toBe(p.snapshot);
    expect(approved.fingerprint).toBe(p.fingerprint);
    expect(api.calls).toHaveLength(0);
  });

  it("preserves the validation task's fetch choice and CI selections in the review command", () => {
    const { ctx, t, rev, api } = fixture();
    for (const noFetch of [false, true]) {
      const plan = { ...newPlan(t, rev, "ci/ci.yml"), noFetch, fingerprint: "a".repeat(64),
        targetBranch: "main", overrides: { shared: "feature/example" } };
      review(ctx, t, plan);
      expect(plan.issues[0]).toContain('dpek deploy accept --yaml "ci/ci.yml" --target-branch "main" --repo-ref shared=feature/example' +
        `${noFetch ? " --no-fetch" : ""} --fingerprint ${plan.fingerprint} --expect-snapshot ${plan.snapshot}`);
    }
    expect(api.calls).toEqual([]);
  });

  it("pins nested templates, separates checks from writes and requires a review without running commands or contacting a service", async () => {
    const { ctx, t, rev, shared, api } = fixture();
    const p = await preview(ctx, t, rev, { noFetch: true });
    expect(p.issues).toEqual([expect.stringContaining("First use")]);
    expect(p.steps.map(s => s.level)).toEqual(["adapter", "adapter", "adapter", "local", "apply"]);
    expect(p.steps[3]).toMatchObject({ file: "shared/sub/steps.yaml", name: "Verify inputs", script: "support/scripts/validate_configs.py" });
    expect(p.route?.join(" ")).toContain("DeployFeatureBranchEnvironment");
    expect(p.route?.join(" ")).toContain(shared);
    expect(p.dependencies).toEqual({ support: shared });
    expect(p.steps.every(s => !s.sourcePath && !s.scriptPath)).toBe(true);
    expect(() => assertReady(p)).toThrow(/review/i);
    const accept = (fingerprint?: string) => preview(ctx, t, rev, { noFetch: true, accept: fingerprint });
    expect((await accept("1".repeat(64))).issues).toEqual([expect.stringMatching(/mismatch/i)]);
    expect((await accept(p.fingerprint)).issues).toEqual([]);
    expect((await accept()).issues).toEqual([]);
    expect(api.calls).toEqual([]);
  });

  it.each([
    ["unknown last task", steps + "  - task: NewService@7\n", /NewService@7 does not run on a PC/i],
    ["extra named step", steps + "  - script: python --version\n    name: Check\n", /ambiguous/i],
    ["credential on a validator", steps.replace("    name: check", "    env: {ACCESS_TOKEN: $(ACCESS_TOKEN)}\n    name: check"), /cannot be passed/i],
    ["unknown condition", steps + "  - script: python --version\n    condition: evaluate('x')\n", /unknown condition/i],
    ["different checkout", steps.replace("s/support\n", "s/arbitrary\n"), /must use/],
    ["missing template", "steps:\n  - template: missing.yml\n", /missing/i],
    ["cycle", "steps:\n  - template: steps.yaml\n", /includes itself/i],
    ["broken YAML", "steps: [\n", /yaml|steps\.yaml/i],
    ["unsupported output", steps.replace("$(WORKSPACE_ID)", "$(fromUnknown.output)"), /unresolved/i],
    ["access roles", steps.replace("publish_all_items.py", "create_update_data_access_roles.py"), /missing script|access roles/i],
  ])("blocks %s before the worker can write", async (_label, payload, expected) => {
    const { ctx, t, rev, api } = fixture({ steps: payload });
    const p = await preview(ctx, t, rev, { noFetch: true });
    expect(p.issues.join(" ")).toMatch(expected);
    expect(api.calls).toHaveLength(0);
  });

  it.each([
    ["current-run artifact download", `  - task: DownloadPipelineArtifact@2\n    displayName: Wheel artifact\n    inputs: {artifact: fabric-environment-package, path: $(Pipeline.Workspace)/fabric-environment-package}\n`, /current-run pipeline artifact/i],
    ["Environment wheel staging", `  - task: PythonScript@0\n    displayName: Stage selected wheel\n    inputs:\n      scriptSource: filePath\n      scriptPath: $(Build.SourcesDirectory)/support/scripts/configure_fabric_environment_libraries.py\n`, /exact selected wheel and deployment provenance/i],
    ["OneLake wheel publication", `  - task: PythonScript@0\n    displayName: Publish selected wheel\n    inputs:\n      scriptSource: filePath\n      scriptPath: $(Build.SourcesDirectory)/support/scripts/publish_environment_package_to_onelake.py\n`, /remote write.*online-only/i],
    ["workspace tag write", `  - task: PythonScript@0\n    displayName: Apply workspace tag\n    inputs:\n      scriptSource: filePath\n      scriptPath: $(Build.SourcesDirectory)/support/scripts/apply_workspace_tags.py\n`, /tag resolution and writes require verified Fabric state/i],
    ["initial marker operation", `  - task: PythonScript@0\n    displayName: Clear initial marker\n    inputs:\n      scriptSource: filePath\n      scriptPath: $(Build.SourcesDirectory)/support/scripts/manage_initial_deployment_marker.py\n`, /marker reads and writes require the verified OneLake boundary/i],
  ])("keeps %s explicitly blocked without running or contacting a service", async (_label, extra, reason) => {
    const { ctx, t, rev, api } = fixture({ steps: steps + extra });
    const plan = await preview(ctx, t, rev, { noFetch: true });
    const blocked = plan.steps.at(-1)!;
    expect(blocked.status).toBe("blocked");
    expect(blocked.reason).toMatch(reason);
    expect(plan.issues.join(" ")).toContain(blocked.reason);
    expect(api.calls).toEqual([]);
  });

  it("keeps unknown publication conditions blocked and skips a known-false unsupported task", async () => {
    const unknown = `  - task: DownloadPipelineArtifact@2\n    displayName: Unknown publication gate\n    condition: eq(variables['PUBLISH_FABRIC_ITEMS'], 'TRUE')\n`;
    const knownFalse = `  - task: DownloadPipelineArtifact@2\n    displayName: False publication gate\n    condition: eq('FALSE', 'TRUE')\n`;
    const { ctx, t, rev, api } = fixture({ steps: steps + unknown + knownFalse });
    const plan = await preview(ctx, t, rev, { noFetch: true });
    expect(plan.steps.at(-2)).toMatchObject({ status: "blocked", reason: expect.stringContaining("PUBLISH_FABRIC_ITEMS") });
    expect(plan.steps.at(-1)).toMatchObject({ status: "skipped", reason: "Feature condition is false" });
    expect(api.calls).toEqual([]);
  });

  it("recognizes only the pinned central generator event-gate predicate", () => {
    const source = `def _should_publish_dependencies():\n    workspace_name = str(os.environ.get("WORKSPACE") or "").strip().lower()\n    return workspace_name.endswith((" test", " acc", " prd"))\n`;
    expect(() => verifyGeneratorGuard(source)).not.toThrow();
    expect(() => verifyGeneratorGuard(source.replace('" prd"', '" test-cd"'))).toThrow(/Unrecognised event publishing guard/);
    expect(() => verifyGeneratorGuard(source.replace("def _should_publish_dependencies()", "def changed_guard()"))).toThrow(/Unrecognised event publishing guard/);
  });

  it("checks the declared ref, including the project, with no silent fallback", async () => {
    for (const [from,to,why] of [["helpers","unset","origin/unset"],["test-project","other","another organisation"],["support\n","unknown\n","no resource"]]) {
      const { ctx, t, rev } = fixture({ consumer: consumer.replace(from,to) });
      expect((await preview(ctx, t, rev, { noFetch: true })).issues.join(" ")).toContain(why);
    }
  });

  it("keeps a pinned ref and marks estimated changes when the stage template is missing", async () => {
    const { ctx, dir, t, shared, lines, api } = fixture({ consumer: consumer.replace("/shared/stages.yml", "/shared/missing.yml") });
    write(dir, "pending.yml", "name: example\n");
    const plan = await preview(ctx, t, revision(t), { noFetch: true, overrides: { support: "helpers" } });
    expect(plan.issues).toEqual([expect.stringContaining("shared/missing.yml")]);
    expect(plan.refs?.find(r => r.alias === "support")?.commit).toBe(shared);
    expect(plan.changes).toContain("A pending.yml");
    expect(plan.scopeStatus).toBe("estimate");
    expect(plan.refFingerprint).toBeUndefined();
    expect(plan.scopeFingerprint).toBeUndefined();
    expect(plan.reviewRequired).toBeUndefined();
    await command(["--dry-run", "--no-fetch"], ctx);
    expect(lines.at(-1)).toContain("Estimated changes only");
    expect(api.calls).toEqual([]);
  });

  it("accepts a simple job with a root-relative steps template and keeps a prepared checkout immutable when a ref moves", () => {
    const { t, ctx, rev, git, shared } = fixture({ tasks: jobs.slice(0, jobs.indexOf("jobs:")) + "jobs:\n  - job: Normal\n    steps:\n      - template: /shared/sub/steps.yaml\n" });
    const dir = temp(t.root);
    try {
      const p = newPlan(t, rev);
      const prepared = inspectSources(ctx, t, rev, dir, p, false, "example");
      expect(p.issues).toEqual([]);
      git("update-ref", "refs/remotes/origin/helpers", rev.commit);
      expect(prepared.job.central.commit).toEqual(shared);
      expect(readFileSync(prepared.actions[3].script!, "utf8")).toContain("validated");
      expect(() => inspectSources(ctx, t, rev, temp(t.root), newPlan(t, rev), false, "other")).toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("branch and isolated source safety", () => {
  it("uses the full branch for the Fabric Git binding and refuses a shared label or protected target", () => {
    const { t, dir, git } = fixture();
    const g = { gitProviderType: "AzureDevOps", organizationName: t.remote.org, projectName: t.remote.project, repositoryName: t.repo,
      branchName: t.branch, directoryName: "/" };
    const check = (changed: Record<string, string>, gitConnectionState = "ConnectedAndInitialized") =>
      checkConnection(t, { gitConnectionState, gitProviderDetails: { ...g, ...changed } });
    check({});
    check({ branchName: "refs/heads/" + t.branch, directoryName: "" });
    for (const [k,v] of Object.entries(g)) expect(() => check({ [k]: "other-" + v })).toThrow(k);
    expect(() => check({ branchName: "feature/a/sample" })).toThrow("branchName");
    expect(() => check({}, "Connected")).toThrow("initialized");
    expect(t.workspace).toBe("test-repo sample");
    guardTarget(t);
    for (const tag of ["acc", "prd", "test-cd", "staging", "tst", "dev", "main", "shared"])
      expect(() => guardTarget({ ...t, branch: "feature/" + tag, workspace: "test-repo " + tag })).toThrow();
    for (const workspace of ["Fabric test-repo sample", "other sample", "test-repo sample-other"])
      expect(() => guardTarget({ ...t, workspace })).toThrow();
    git("switch", "-q", "main");
    expect(() => localTarget(dir)).toThrow(/feature branch/);
    git("switch", "--detach", "-q");
    expect(() => localTarget(dir)).toThrow(/feature branch/);
  });

  it("captures staged, unstaged and untracked input deterministically without changing the branch, index or files", () => {
    const { t, dir, git } = fixture();
    write(dir, "a file.json", "staged\n");
    git("add", "a file.json");
    write(dir, "a file.json", "saved\n");
    write(dir, "é.json", "new\n");
    write(dir, ".env", "DUMMY=never\n");
    write(dir, "hidden.ignore", "ignored\n");
    const status = git("status", "--porcelain");
    const index = readFileSync(join(dir, ".git", "index"));
    const snap = revision(t);
    expect(revision(t)).toEqual(snap);
    expect(git("show", snap.commit + ":a file.json")).toBe("saved");
    expect(git("show", snap.commit + ":é.json")).toBe("new");
    expect(git("show", revision(t, { staged: true }).commit + ":a file.json")).toBe("staged");
    expect(git("ls-tree", "-r", "--name-only", "-z", snap.commit)).not.toMatch(/\.env|ignored/);
    const only = revision(t, { only: ["é.json"] });
    expect(git("ls-tree", "-r", "--name-only", "-z", only.commit)).not.toContain("a file.json");
    expect(readFileSync(join(dir, ".git", "index"))).toEqual(index);
    expect(git("status", "--porcelain")).toBe(status);
    write(dir, "a file.json", "again\n");
    const snapDir = temp(dir);
    try {
      const copy = consumerAt(t, inside(snapDir, "s"), snap);
      expect(readFileSync(join(copy.dir, "a file.json"), "utf8").trim()).toBe("saved");
      expect(existsSync(join(copy.dir, ".env"))).toBe(false);
    } finally { rmSync(snapDir, { recursive: true, force: true }); }
    expect(() => revision(t, { commit: "0".repeat(40) })).toThrow(/snapshot/);
    expect(() => revision(t, { only: ["../x"] })).toThrow(/outside/);
  });

  it("validates branch, paths, links and project components", () => {
    const { dir, t } = fixture();
    expect(resource("helper", "lab/unit", "refs/heads/feature/one", t)).toEqual({ name: "unit", project: "lab", ref: "feature/one", alias: "helper" });
    for (const path of ["../bad.yaml", ".git/config.yml", "x.cmd", "a//b.yml", "c:\\x.yml", "sub/./bad.yaml", "a.yml\n"])
      expect(() => yamlPath(path)).toThrow();
    for (const name of ["..", "x ", "CON.txt", "a/b", "foo:bar", "a\nb"]) expect(() => safeName(name)).toThrow();
    for (const branch of ["refs/tags/x", "a..b", "ref:foo", "-force", "branch/.git", "HEAD.lock", "x/"])
      expect(() => resource("alias", "lab/repo", branch, t)).toThrow();
    symlinkSync(join(dir, ".git"), join(dir, "outside"), process.platform === "win32" ? "junction" : "dir");
    expect(() => inside(dir, "outside", "config")).toThrow("symbolic link");
    expect(() => inside(dir, dir)).toThrow(/outside/);
    expect(() => inside(dir, "abc:stream")).toThrow(/outside/);
  });
});
