import { afterEach, describe, expect, it, vi } from "vitest";
import { executeQuality } from "../src/lib/deploy/ciRun.js";
import { inspectSources, newPlan } from "../src/lib/deploy/plan.js";
import * as python from "../src/lib/deploy/python.js";
import * as runtime from "../src/lib/deploy/runtime.js";
import { revision, temp } from "../src/lib/deploy/sources.js";
import { consumer, fixture, localRun } from "./deploy-fixtures.js";
import { write } from "./helpers.js";

const ruff = "python -m ruff check $ruff_files\npython -m ruff format --check $ruff_files";
const notebook = "notebooks/work.Notebook/notebook-content.py";
const script = (s: string) => "  - script: |\n      " + s.replace(/\n/g, "\n      ");
const config = "  - script: python scripts/validate_configs.py";
const detect = ["  - task: PythonScript@0", "    name: files", "    inputs:", "      scriptPath: scripts/detect_changed_files.py",
  "      arguments: --extensions .py .pyi --output-variable runValidation --changed-python-files-output-variable changedPythonFiles --is-output"].join("\n");
const condition = "  condition: eq(dependencies.scan.outputs['files.runValidation'], 'TRUE')";
function prepare(rows: string[], x = fixture()) {
  const { dir, ctx, t } = x;
  write(dir, "ci.yaml", [...rows, ""].join("\n"));
  write(dir, "scripts/validate_configs.py", "print('check')\n");
  write(dir, "scripts/detect_changed_files.py", "print('detect')\n");
  write(dir, notebook, "print('n')\n");
  const rev = revision(t);
  const plan = newPlan(t, rev, "ci.yaml");
  const { job, ci } = inspectSources(ctx, t, rev, temp(dir), plan, false, "inspect");
  return { job, plan, ci: ci!, ctx, t };
}
afterEach(() => vi.restoreAllMocks());

describe("isolated CI jobs", () => {
  it("only schedules the enabled instance of a template and keeps unknown choices online", () => {
    const x = fixture();
    write(x.dir, "verify.yml", [
      "parameters:", "- { name: active, type: boolean, default: false }", "- { name: label, type: string }",
      "steps:", config, "    enabled: ${{ parameters.active }}", "    displayName: ${{ parameters.label }}",
    ].join("\n"));
    const { ci, plan } = prepare(["trigger: none", "steps:",
      "- template: verify.yml", "  parameters: { label: First, active: true }",
      "- template: verify.yml", "  parameters: { label: Optional, active: false }",
      "- template: verify.yml", "  parameters: { label: Default }",
      "- script: python -m pip install .", "  enabled: 'false'",
      "- script: python -m pip install .", "  enabled: $(includeTools)",
      "- script: python scripts/validate_configs.py", "  condition: ${{ parameters.unknown }}",
    ], x);
    expect(plan.issues).toEqual([]);
    expect(ci.checks.map(c => c.step.name)).toEqual(["First"]);
    expect(ci.project).toBeUndefined();
    expect(plan.steps.slice(1, 4).map(s => s.reason)).toEqual(Array(3).fill("Disabled in YAML"));
    expect(plan.remaining).toEqual([expect.stringContaining("enabled"), expect.stringContaining("runtime condition")]);
  });

  it.each(["false", "$(includeCheckout)"])("keeps a job online for an uncertain checkout layout (%s)", value => {
    const x = fixture();
    write(x.dir, "layout.yml", "parameters:\n  active: " + value + "\nsteps:\n  - checkout: self\n    enabled: ${{ parameters.active }}\n");
    const { ci, plan } = prepare(["trigger: none", "steps:", config, "  - template: layout.yml"], x);
    expect(ci.checks).toEqual([]);
    expect(plan.steps[0].reason).toMatch(/checkout layout/);
    expect(plan.steps[1].status).toBe("skipped");
  });

  it("binds a project installation to its own checkout, independently of a validator in another job", () => {
    const x = fixture();
    x.git("switch", "-q", "helpers");
    write(x.dir, "shared/check.yml", "jobs:\n  - job: names\n    steps:\n      - checkout: support\n" +
      "      - script: python $(Build.SourcesDirectory)/scripts/validate_feature_branch.py\n");
    write(x.dir, "scripts/validate_feature_branch.py", "print('ok')\n");
    x.git("add", ".");
    x.git("commit", "-qm", "validator");
    x.git("update-ref", "refs/remotes/origin/helpers", x.git("rev-parse", "HEAD"));
    x.git("switch", "-q", "feature/sample");
    const { ci, job, plan } = prepare([consumer.split("stages:")[0] + "jobs:", "- template: /shared/check.yml@support",
      "- job: consumer", "  steps:", "  - checkout: self", "  - script: python -m pip install ."], x);
    expect(plan.issues).toEqual([]);
    expect(job.central.dir).not.toBe(job.consumer.dir);
    expect(ci.projectDir).toBe(job.consumer.dir);
    expect(ci.checks.find(c => c.task === "setup")?.cwd).toBe(job.consumer.dir);
  });

  it.each(["python -m pip install .", "python -m sphinx -b markdown docs/source docs/_build/markdown",
    "python -m pytest --disable-warnings -q --junitxml=test-results/pytest-junit.xml --cov --cov-report=xml:coverage.xml --cov-report=term-missing",
    ruff])("keeps a custom working directory online for %s", command => {
    const { ci, plan } = prepare(["trigger: none", "steps:", script(command), "    workingDirectory: tools"]);
    expect(ci.checks).toEqual([]);
    expect(plan.remaining).toEqual([expect.stringContaining("working directory")]);
  });

  it.each([true, false])("resolves checkout directives across the whole job (template first %s)", first => {
    const x = fixture();
    write(x.dir, "layout.yml", "steps:\n  - checkout: none\n");
    const steps = ["  - template: layout.yml", config];
    const { ci, plan } = prepare(["trigger: none", "steps:", ...(first ? steps : steps.reverse())], x);
    expect(ci.checks).toEqual([]);
    expect(plan.steps.map(s => s.level)).toEqual(["online", "online"]);
  });

  it("requires the referenced output even when an unrelated detector succeeds", () => {
    const { ci, plan } = prepare(["trigger: none", "jobs:", "- job: first", "  steps:", detect,
      "- job: scan", "  steps:", detect.replace(".py .pyi", ".py --folders engine"), "- job: use", condition, "  steps:", config]);
    expect(ci.checks.map(c => c.task)).toEqual(["changes"]);
    expect(plan.remaining?.join(" ")).toMatch(/runtime condition/i);
  });
  it("resolves the output from the exact job and step", () => {
    const { ci, plan } = prepare(["trigger: none", "jobs:", "- job: scan", "  steps:", detect,
      "- job: use", condition, "  steps:", config]);
    expect(ci.checks.map(c => c.task)).toEqual(["changes", "configs"]);
    expect(plan.remaining).toEqual([]);
  });
  it("runs Ruff for both steps, including the notebook, despite a comment in the later job", async () => {
    const { ctx, t, job, ci, plan } = prepare(["trigger: none", "jobs:", "- job: a", "  steps:", script(ruff),
      "- job: b", "  steps:", script("# notebook-content\n" + ruff)]);
    const run = localRun(t, { ...plan, mode: "validate" });
    vi.spyOn(runtime, "preparePython").mockResolvedValue("python");
    const command = vi.spyOn(python, "checkedPython").mockResolvedValue({ variables: [], issues: [] });
    await executeQuality(ctx, t, job, ci, run, { signal: new AbortController().signal, save: vi.fn(), log: vi.fn() });
    expect(command).toHaveBeenCalledTimes(4);
    for (const [, , , , args] of command.mock.calls) expect(args).toContain(notebook);
    expect(run.steps.map(s => s.status)).toEqual(["succeeded", "succeeded"]);
  });
});
