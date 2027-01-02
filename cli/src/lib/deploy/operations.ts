import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, relative } from "node:path";
import { fingerprint } from "../preflight/drift.js";
import { splitArgs } from "../preflight/exec.js";
import { evalCondition, expand } from "../preflight/expr.js";
import { paramIn, type ParamScope, type PipelineStep } from "../preflight/pipelineYaml.js";
import { clean, fail, hash, inside, problem, type Plan, type Step } from "./model.js";
import { valueOf, type Job, type Vars } from "./pipeline.js";

const programs = {
  "validate_configs.py": "local", "validate_logical_ids.py": "local", "sync_template_utils.py": "local",
  "get_workspace_and_git_id.py": "adapter", "connect_feature_workspace_git.py": "adapter",
  "get_fabric_ids.py": "read", "create_ddl_pipeline_artifacts.py": "read", "create_update_ddl.py": "apply",
  "create_update_shortcut.py": "apply", "create_update_data_access_roles.py": "apply", "publish_all_items.py": "apply",
  "create_guid_map_environments.py": "read", "create_guid_map_connections.py": "read", "create_guid_map_dbt_jobs.py": "read",
  "create_guid_map_notebooks.py": "read", "create_guid_map_semanticmodels.py": "read", "create_guid_map_udfs.py": "local",
  "merge_guid_maps.py": "local", "generate_parameter_yml.py": "local", detect: "local", create: "apply",
} as const;
export type Op = keyof typeof programs | "login" | "checkout" | "version" | "verify" | "install" | "trigger" | "parent" | "environment" | "artifacts";
export interface Action {
  op: Op;
  source: PipelineStep;
  step: Step;
  script?: string;
  args: string[];
}

export function interpolator(job: Job, source: PipelineStep, vars: Vars) {
  function fill(raw: string, scope: ParamScope = source.scope, depth = 0): string {
    if (depth > 15) fail("Recursive variable or parameter");
    const result = expand(raw, {
      variable(k) {
        const v = valueOf(vars, k);
        if (v !== undefined) return v;
        const h = valueOf(source.variables ?? {}, k);
        return h === undefined ? undefined : fill(h, scope, depth + 1);
      },
      parameter: k => paramIn(scope, k, n => valueOf(job.parameters, n), (value, outer) => fill(value, outer, depth + 1)),
    });
    if (result.missing.length) fail(`Unresolved input: ${result.missing.join(", ")}`);
    if (result.cannot.length || /\$\[|\$\{\{|\$\(/.test(result.text)) fail("Unresolved template or runtime expression");
    return result.text;
  }
  return (raw: string) => fill(raw);
}

/** Match a finite set of task contracts. Inline shell and pipeline credentials are never executed. */
function identify(s: PipelineStep, step: Step, job: Job): Action {
  const inputs = (s.raw?.inputs ?? {}) as Record<string, string>;
  const literal = s.inline?.trim() ?? "";
  const adapter = (op: Op): Action => {
    step.level = "adapter";
    return { op, step, source: s, args: [] };
  };
  if (s.continueOnError) fail("continueOnError is not safe for local deployment");
  if (s.checkout) return adapter("checkout");
  if (s.task === "AzureCLI@2" && inputs.scriptLocation === "inlineScript" && /get-access-token/.test(inputs.inlineScript) && /ACCESS_TOKEN/.test(inputs.inlineScript)) return adapter("login");
  if (s.task === "UsePythonVersion@0" && String(inputs.versionSpec) === "3.12") return adapter("version");
  if (s.task === "PowerShell@2") {
    if (literal.includes("*.Environment") && /task\.setvariable variable=FABRIC_ENVIRONMENT_NAME/i.test(literal)) return adapter("environment");
    if (literal.includes("PARENT_UTILS_CHANGED") && literal.includes("WORKSPACE_EXISTS") && literal.includes("SKIP_DEPLOYMENT")) return adapter("trigger");
    if (literal.includes("PARENT_REPOSITORY_URL") && literal.includes("PARENT_REPOSITORY_BRANCH") && literal.includes("clone")) return adapter("parent");
  }
  if (s.task === "PublishPipelineArtifact@1" && inputs.targetPath === "$(Pipeline.Workspace)/ddl-payloads/$(System.StageName)") return adapter("artifacts");
  if (s.kind === "script" && /^python --version(?:\s+python -m pip install --upgrade pip)?$/.test(literal)) return adapter("verify");
  if (s.kind === "script" && literal === "python -m pip install .") return adapter("install");

  const validator = s.kind === "script" && /^python\s+("[^"]+\.py"|[^\s'"]+\.py)$/.exec(literal);
  const path = validator ? splitArgs(validator[1])[0] : s.kind === "python" ? s.scriptPath : undefined;
  if (!path) fail(s.cannot || `Unsupported ${s.task ?? s.kind} task. Use online CD.`);
  const file = inside(job.sources, interpolator(job, s, job.vars)(path));
  inside(job.central.dir, file);
  step.script = relative(job.sources, file).replace(/\\/g, "/");
  step.scriptPath = file;
  if (!existsSync(file)) fail(`Missing script ${step.script}`);
  const content = readFileSync(file, "utf8");
  const args = splitArgs(s.arguments);
  const name = basename(file);
  let op = name;
  if (name === "generate_pipeline.py") {
    op = args[0];
    if (op !== "create" && op !== "detect") fail("Unsupported pipeline generator command");
    if (op === "create" && (!content.includes("def _should_publish_dependencies()") ||
      !/return workspace_name\.endswith\(\(["'] test["'], ["'] acc["'], ["'] prd["'], ["'] test-cd["']\)\)/.test(content)))
      fail("Unrecognised event publishing guard. Check the generator and all imported helpers online.");
  }
  if (!Object.hasOwn(programs, op) || (validator && !op.startsWith("validate_"))) fail(`Unsupported script ${name}. Use online CD.`);
  const level = programs[op as keyof typeof programs];
  if (op === "create_update_data_access_roles.py" && step.status !== "skipped") fail("Data access roles may not be changed by a local feature run.");
  step.level = level;
  step.fingerprint = hash(JSON.stringify([fingerprint(s, content), s.condition, s.env, s.workingDirectory, hash(content)]));
  return { op: op as Op, source: s, step, script: file, args };
}

export function environmentName(dir: string, parent?: string) {
  const names = new Set<string>();
  for (const root of [dir, parent]) {
    if (!root || !existsSync(inside(root, "utils"))) continue;
    for (const file of readdirSync(inside(root, "utils"), { withFileTypes: true }))
      if (file.isDirectory() && /^.+\.Environment$/i.test(file.name)) names.add(file.name.slice(0, -12));
  }
  if (names.size !== 1) fail(`Expected one utils/*.Environment folder, found ${names.size}`);
  return [...names][0];
}

export const validators: Op[] = ["validate_configs.py", "validate_logical_ids.py"];
export const validationOp = (op: Op) => validators.includes(op) || ["version", "verify", "install", "checkout", "parent", "sync_template_utils.py"].includes(op);

export function actions(plan: Plan, job: Job): Action[] {
  const actions: Action[] = [];
  const refs = new Set<string>();
  for (const s of job.steps) {
    const step: Step = { index: s.index, name: clean(s.name), status: "pending", level: "unknown", file: s.file,
      sourcePath: inside(job.central.dir, s.file), condition: s.condition && clean(s.condition),
      fingerprint: hash(JSON.stringify([fingerprint(s, s.inline), s.condition, s.raw?.inputs, s.checkout, s.raw?.path])) };
    plan.steps.push(step);
    try {
      if (s.ref) {
        const ref = s.ref.toLowerCase();
        if (refs.has(ref)) fail(`Ambiguous task output name ${s.ref}`);
        refs.add(ref);
      }
      if (!s.enabled) { step.status = "skipped"; step.reason = "Disabled in YAML"; continue; }
      if (s.condition) {
        const check = evalCondition(s.condition, { succeeded: true, variable: k => valueOf(job.vars, k) ?? valueOf(s.variables ?? {}, k),
          parameter: k => valueOf(job.parameters, k) });
        if (check.value === undefined) fail(`Unknown condition: ${check.reason}`);
        if (!check.value) { step.status = "skipped"; step.reason = "Feature condition is false"; }
      }
      const action = identify(s, step, job);
      if (step.status === "skipped") {
        if (s.checkout) fail("A required checkout cannot be conditional at runtime");
        continue;
      }
      actions.push(action);
    } catch (e) {
      step.status = "blocked";
      step.reason = problem(e);
      plan.issues.push(`${s.file} #${s.index} ${step.name}: ${step.reason}`);
    }
  }
  const firstWrite = actions.findIndex(a => a.step.level === "apply");
  const validations = actions.filter(a => validators.includes(a.op));
  if (!validations.length) plan.issues.push("No supported validation step. Use online CD.");
  if (firstWrite >= 0 && validations.some(a => actions.indexOf(a) > firstWrite)) plan.issues.push("The job would write before completing validation. Use online CD.");
  if (firstWrite < 0) plan.notes.push("No active write step. Use deploy validate to run the validators.");
  return actions;
}
