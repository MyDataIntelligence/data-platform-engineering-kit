import { describe, expect, it } from "vitest";
import { run as command } from "../src/commands/deploy.js";
import { entry, localTarget } from "../src/lib/deploy/model.js";
import { assertReady, preview } from "../src/lib/deploy/plan.js";
import { revision } from "../src/lib/deploy/sources.js";
import { consumer, fixture } from "./deploy-fixtures.js";
import { write } from "./helpers.js";

const yaml = "ci.yaml";
const dbt = 'python scripts/validate_dbt_projects.py \\\n      "$(Build.SourcesDirectory)/$(Build.Repository.Name)"';
function ci(steps: string) {
  const x = fixture();
  write(x.dir, yaml, "trigger: none\nsteps:\n" + steps + "\n");
  for (const name of ["validate_dbt_projects", "validate_configs"]) write(x.dir, `scripts/${name}.py`, "print('ok')\n");
  x.git("add", ".");
  x.git("commit", "-qm", "test pipeline");
  const t = localTarget(x.dir);
  return { ...x, t, rev: revision(t) };
}
const script = (command: string) => "  - script: |\n      " + command + "\n    displayName: Verify";
const configs = "python scripts/validate_configs.py";
const options = { yaml, noFetch: true };

describe("local CI adapters", () => {
  it("reports the selected YAML error without relaxing the CI entry point filter", async () => {
    const { ctx, dir, lines, api } = ci(script(configs));
    const args = ["ci", "--dry-run", "--json", "--no-fetch"];
    write(dir, "ci_docs.yml", "trigger: none\nsteps: []\n");
    await expect(command(args, ctx)).rejects.toThrow(/Choose the CI file/);
    await expect(command([...args, "--yaml", entry], ctx)).rejects.toThrow(/No matching CI/);
    await command([...args, "--yaml", yaml], ctx);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ yaml, kind: "ci", reviewRequired: true });
    write(dir, yaml, "trigger: none\nsteps: []\nsteps: []\n");
    await expect(command([...args, "--yaml", yaml], ctx)).rejects.toThrow(/ci\.yaml:3/);
    expect(JSON.parse(lines.at(-1)!).error).toContain("ci.yaml:3");
    expect(api.calls).toEqual([]);
  });

  it("blocks missing CI inputs and still lists the other checks and online tasks in order", async () => {
    const { ctx, t, rev, api } = ci([
      "  - task: DownloadPipelineArtifact@2", script("python scripts/validate_logical_ids.py"),
      script("python -m pip install -r missing.txt"), script(configs), "  - task: PublishTestResults@2",
    ].join("\n"));
    const plan = await preview(ctx, t, rev, options);
    expect(plan.steps.map(s => s.status)).toEqual(["skipped", "blocked", "blocked", "pending", "skipped"]);
    expect(plan.remaining).toEqual([expect.stringContaining("DownloadPipelineArtifact"), expect.stringContaining("PublishTestResults")]);
    expect(plan.issues).toEqual([expect.stringContaining("validate_logical_ids.py"), expect.stringContaining("requirements")]);
    expect(plan.reviewRequired).toBeUndefined();
    expect(() => assertReady(plan)).toThrow(/validate_logical_ids/);
    expect(api.calls).toEqual([]);
  });

  const detect = "  - task: PythonScript@0\n    inputs:\n      scriptPath: scripts/detect_changed_files.py\n      workingDirectory: $(Build.SourcesDirectory)";
  it.each(["", "  - checkout: self\n"])("resolves Build.SourcesDirectory to the sole self checkout (%s)", async checkout => {
    const { ctx, dir, t } = ci(checkout + detect + "\n" +
      script("python $(Build.SourcesDirectory)/scripts/validate_configs.py"));
    write(dir, "scripts/detect_changed_files.py", "print('check')\n");
    const p = await preview(ctx, t, revision(t), options);
    expect(p.steps.at(-2)).toMatchObject({ level: "adapter", status: "pending", script: t.repo + "/scripts/detect_changed_files.py" });
    expect(p.steps.at(-1)).toMatchObject({ level: "local", status: "pending", script: t.repo + "/scripts/validate_configs.py" });
    expect(p.remaining).toEqual([]);
    expect(p.reviewRequired).toBe(true);
  });
  it("uses the current job's checkout layout for identical validators in a nested template", async () => {
    const { ctx, dir, t } = ci(script(configs));
    write(dir, yaml, [
      "trigger: none", "jobs:", "- job: many", "  steps:", "  - checkout: self", "  - checkout: other", "  - template: check.yml",
      "- job: one", "  steps:", "  - checkout: self", "  - template: check.yml",
    ].join("\n"));
    write(dir, "check.yml", "steps:\n" + detect.replace("detect_changed_files", "validate_configs") + "\n");
    const p = await preview(ctx, t, revision(t), options);
    const checks = p.steps.filter(s => s.file === "check.yml");
    expect(checks.map(s => s.level)).toEqual(["online", "local"]);
    expect(checks[0].reason).toMatch(/working directory/);
    expect(checks[1].script).toBe(t.repo + "/scripts/validate_configs.py");
  });
  it.each(["none", "other"])("does not use the consumer for a job checking out only %s", async checkout => {
    const { ctx, t, rev } = ci("  - checkout: " + checkout + "\n" + script(configs));
    const p = await preview(ctx, t, rev, options);
    expect(p.steps.at(-1)?.level).toBe("online");
    expect(p.reviewRequired).toBeUndefined();
  });
  it("uses the feature validator from a separately pinned single checkout, even without a PR target", async () => {
    const { ctx, dir, git } = fixture();
    git("switch", "-q", "helpers");
    write(dir, "shared/check.yml", "jobs:\n  - job: names\n    steps:\n      - checkout: support\n" +
      "      - script: python $(Build.SourcesDirectory)/scripts/validate_feature_branch.py\n");
    write(dir, "scripts/validate_feature_branch.py", "print('pinned')\n");
    git("add", ".");
    git("commit", "-qm", "validator");
    const commit = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/helpers", commit);
    git("switch", "-q", "feature/sample");
    write(dir, yaml, consumer.split("stages:")[0] + "jobs:\n  - template: /shared/check.yml@support\n");
    write(dir, "scripts/validate_feature_branch.py", "raise RuntimeError('wrong file')\n");
    const t = localTarget(dir);
    const p = await preview(ctx, t, revision(t), options);
    expect(p.steps.at(-1)).toMatchObject({ script: "support/scripts/validate_feature_branch.py", level: "local", status: "pending" });
    expect(p.dependencies).toEqual({ support: commit });
    expect(p.remaining).toEqual([]);
    expect(p.reviewRequired).toBe(true);
  });
  it("reviews the real script path even when another directory contains a validator with the same name", async () => {
    const { ctx, t, dir } = ci(script("python custom/validate_configs.py"));
    write(dir, "custom/validate_configs.py", "print('separate code')\n");
    const plan = await preview(ctx, t, revision(t), options);
    expect(plan.steps[0].script).toBe(t.repo + "/custom/validate_configs.py");
    expect(plan.reviewRequired).toBe(true);
  });
  it("keeps a custom detector and its dependent checks online when the filter is not supported", async () => {
    const task = detect + "\n      arguments: --extensions .py --folders engine --output-variable runValidation" +
      "\n  - script: python scripts/validate_configs.py\n    condition: eq(dependencies.scan.outputs['files.runValidation'], 'TRUE')";
    const { ctx, dir, t } = ci(task);
    write(dir, "scripts/detect_changed_files.py", "print('check')\n");
    const p = await preview(ctx, t, revision(t), options);
    expect(p.steps.map(s => s.level)).toEqual(["online", "online"]);
    expect(p.remaining?.join(" ")).toMatch(/change filter/i);
    expect(p.remaining?.join(" ")).toMatch(/runtime condition/i);
  });
  it.each([
    'echo "##vso[task.setvariable variable=HAS_DBT_PROJECTS]true"',
    'echo "runSonarCloud=true requires runPytest=true"',
    'echo "$(System.PullRequest.SourceBranch) $(System.PullRequest.TargetBranch) refs/heads/feature/* refs/heads/staging"',
    "git diff --name-only | grep -Ei '^(src|docs)/|^sample$'\n      echo '##vso[task.setvariable variable=runValidation;isOutput=true]true'",
  ])("never reports a whole custom script as checked just because it mentions a known gate (%s)", async marker => {
    const { ctx, t, rev } = ci(script(marker + "\n      exit 1"));
    const p = await preview(ctx, t, rev, { ...options, targetBranch: "staging" });
    expect(p.steps[0].level).toBe("online");
    expect(p.reviewRequired).toBeUndefined();
  });
  it.each(["  - script: python scripts/validate_configs.py\n    workingDirectory: other",
    "  - task: PythonScript@0\n    inputs:\n      scriptPath: scripts/validate_configs.py\n      workingDirectory: other"])(
    "does not silently substitute the validator's working directory", async task => {
      const { ctx, t, rev } = ci(task);
      const plan = await preview(ctx, t, rev, options);
      expect(plan.steps[0]).toMatchObject({ level: "online", status: "skipped" });
      expect(plan.remaining).toEqual([expect.stringContaining("working directory")]);
      expect(plan.reviewRequired).toBeUndefined();
    });
  it("binds the standard continued dbt call to the consumer root without evaluating shell arguments", async () => {
    const { ctx, t, rev } = ci(script(dbt));
    const plan = await preview(ctx, t, rev, options);
    expect(plan.kind).toBe("ci");
    expect(plan.steps[0]).toMatchObject({ name: "Verify", level: "local", status: "pending" });
    expect(plan.remaining).toEqual([]);
    expect(plan.issues).toEqual([expect.stringContaining("First use")]);
    expect((await preview(ctx, t, rev, { ...options, accept: plan.fingerprint })).issues).toEqual([]);
  });
  it.each([dbt + " --unsafe", dbt.replace("$(Build.Repository.Name)", "other"), dbt + "\n      echo extra",
    configs + " --force", configs + "\n      python scripts/extra.py", configs + " && echo more"])(
    "leaves custom command or extra argument for Azure (%s)", async command => {
      const { ctx, t, rev } = ci(script(command));
      const plan = await preview(ctx, t, rev, options);
      expect(plan.steps[0]).toMatchObject({ level: "online", status: "skipped" });
      expect(plan.remaining).toHaveLength(1);
      expect(plan.issues).toContainEqual(expect.stringContaining("No active local"));
    });
  it("treats a PR target as a merge base only and leaves dynamic conditions open", async () => {
    const { ctx, t, rev, git } = ci(script(configs) + "\n" + script(configs) + "\n    condition: eq(variables['Runtime'], 'yes')");
    git("update-ref", "refs/remotes/origin/staging", git("rev-parse", "HEAD~1"));
    const plan = await preview(ctx, t, rev, { ...options, targetBranch: "staging" });
    expect(plan.baseline).toBe(git("rev-parse", "HEAD~1"));
    expect(plan.remaining).toContainEqual(expect.stringContaining("runtime condition"));
    expect(plan.steps[0].level).toBe("local");
    expect(plan.branch).toBe("feature/sample");
    expect(git("branch", "--show-current")).toBe(t.branch);
    expect(git("status", "--porcelain")).toBe("");
  });
  it("blocks execution on a missing local template even if one check can run", async () => {
    const { ctx, t, rev } = ci(script(configs) + "\n  - template: missing.yml");
    const plan = await preview(ctx, t, rev, options);
    expect(plan.issues.join(" ")).toContain("missing.yml");
    expect(plan.steps[0].level).toBe("local");
    expect(plan.remaining).toHaveLength(1);
  });
  it.each([
    'python -m pip install "ruff~=0.15.0" other-package',
    "python -m pip install .\n      python scripts/extra.py",
    "python -m pip install .\n      python -m pip install -r missing.txt --extra-index-url other",
    "python -m ruff check $ruff_files\n      python -m ruff format --check $ruff_files\n      python scripts/extra.py",
    "exit 1\n      python -m ruff check $ruff_files\n      python -m ruff format --check $ruff_files",
    "npm test\n      python -m ruff check $ruff_files\n      python -m ruff format --check $ruff_files",
    "echo test && exit 1\n      python -m ruff check $ruff_files\n      python -m ruff format --check $ruff_files",
    "python -m ruff check --fix .\n      python -m ruff format --check .",
    "python -m pytest --cov --junitxml=other.xml --maxfail=1",
  ])("does not claim full local coverage for custom tool options or commands (%s)", async command => {
    const { ctx, t, rev } = ci(script("python -m pip install .") + "\n" + script(command));
    const plan = await preview(ctx, t, rev, options);
    expect(plan.steps[0].level).toBe("local");
    expect(plan.steps[1]).toMatchObject({ level: "online", status: "skipped" });
    expect(plan.remaining).toHaveLength(1);
  });
  it("reports local tool checks separately from publication", async () => {
    const { ctx, t, rev } = ci([
      script('python -m pip install "ruff~=0.15.0"'),
      script("python -m ruff check $ruff_files\n      python -m ruff format --check $ruff_files"),
      script("python -m pytest --disable-warnings -q --junitxml=test-results/pytest-junit.xml --cov --cov-report=xml:coverage.xml --cov-report=term-missing"),
      "  - task: PublishTestResults@2",
    ].join("\n"));
    const plan = await preview(ctx, t, rev, options);
    expect(plan.steps.map(s => s.level)).toEqual(["local", "local", "local", "online"]);
    expect(plan.remaining).toEqual([expect.stringContaining("PublishTestResults")]);
  });
});
