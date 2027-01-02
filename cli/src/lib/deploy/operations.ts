import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, relative } from "node:path";
import { fingerprint } from "../preflight/drift.js";
import { splitArgs } from "../preflight/exec.js";
import { evalCondition, expand } from "../preflight/expr.js";
import { git } from "../git.js";
import { paramIn, type ParamScope, type PipelineStep } from "../preflight/pipelineYaml.js";
import { clean, fail, hash, inside, problem, type Plan, type Step } from "./model.js";
import { valueOf, type Job, type Vars } from "./pipeline.js";
import { stageSnapshotWheel, verifySnapshotWheel } from "./wheel.js";

const programs = {
  "manage_initial_deployment_marker.py": "read", "apply_workspace_tags.py": "apply",
  "sync_dbt_package.py": "local", "generate_local_profiles.py": "local",
  "publish_environment_package_to_onelake.py": "apply", "configure_fabric_environment_libraries.py": "local",
  "validate_configs.py": "local", "validate_logical_ids.py": "local", "sync_template_utils.py": "local",
  "get_workspace_and_git_id.py": "adapter", "connect_feature_workspace_git.py": "adapter",
  "get_fabric_ids.py": "read", "create_ddl_pipeline_artifacts.py": "read", "create_update_ddl.py": "apply",
  "create_update_shortcut.py": "apply", "create_update_data_access_roles.py": "apply", "publish_all_items.py": "apply",
  "create_guid_map_environments.py": "read", "create_guid_map_connections.py": "read", "create_guid_map_dbt_jobs.py": "read",
  "create_guid_map_notebooks.py": "read", "create_guid_map_semanticmodels.py": "read", "create_guid_map_udfs.py": "local",
  "merge_guid_maps.py": "local", "generate_parameter_yml.py": "local", detect: "local", create: "apply",
} as const;
export type Op = keyof typeof programs | "login" | "checkout" | "version" | "verify" | "install" | "trigger" | "parent" | "environment" | "artifacts" | "wheel" | "manualPublication" | "localArtifact";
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
    if (s.ref === "determine_fabric_publication" && literal.includes("task.setvariable variable=PUBLISH_FABRIC_ITEMS") &&
      literal.includes("INITIAL_DEPLOYMENT_DONE") && job.vars.ENVIRONMENT === "dev" && job.vars.NEW_FBW === "FALSE") {
      step.name = "Manual local deployment: publish feature items after verifying initial deployment is complete";
      return adapter("manualPublication");
    }
    if (literal.includes("*.Environment") && /task\.setvariable variable=FABRIC_ENVIRONMENT_NAME/i.test(literal)) return adapter("environment");
    if (literal.includes("PARENT_UTILS_CHANGED") && literal.includes("WORKSPACE_EXISTS") && literal.includes("SKIP_DEPLOYMENT")) return adapter("trigger");
    if (literal.includes("PARENT_REPOSITORY_URL") && literal.includes("PARENT_REPOSITORY_BRANCH") && literal.includes("clone")) return adapter("parent");
    if (literal.includes("PUBLISH_FABRIC_ITEMS") && literal.includes("INITIAL_DEPLOYMENT_DONE"))
      fail("Feature publication depends on the remote initial-deployment marker. Local deploy cannot infer it; keep the decision and dependent steps blocked until a verified marker boundary exists.");
  }
  if (s.task === "DownloadPipelineArtifact@2" && inputs.buildType === "current" && inputs.artifactName === "fabric-environment-package" &&
    inputs.targetPath === "$(Agent.TempDirectory)/fabric-environment-wheel") {
    const names = new Set(job.steps.filter(x => x.scriptPath?.endsWith("/configure_fabric_environment_libraries.py")).map(x => x.env.FABRIC_ENVIRONMENT_PACKAGE_NAME));
    const [name] = names;
    if (names.size !== 1 || !name || !/^[a-z0-9-]+$/.test(name) || job.vars.environmentPackageVersion) fail("Cannot infer the selected snapshot package or override");
    job.wheel ??= stageSnapshotWheel(job, environmentName(job.consumer.dir), name);
    const w = verifySnapshotWheel(job);
    job.vars.SELECTED_PACKAGE_VERSION = w.version;
    step.name = `Use local snapshot wheel ${w.file} (not Azure feed)`;
    step.fingerprint = hash(JSON.stringify([step.fingerprint, w.file, w.sha256]));
    return adapter("wheel");
  }
  if (s.task === "DownloadPipelineArtifact@2")
    fail("This step requires an Azure current-run pipeline artifact. Local deploy cannot download or verify it; keep the complete artifact flow in online CD.");
  if (s.task === "PublishPipelineArtifact@1") {
    if ((inputs.targetPath === "$(Build.SourcesDirectory)/$(Build.Repository.Name)/parameter.yml" && inputs.artifact === "fabric-parameters-$(ENVIRONMENT)-$(System.JobId)") ||
      (inputs.targetPath === "$(Build.ArtifactStagingDirectory)/dbt-local-profiles" && inputs.artifact === "dbt-local-profiles-$(Build.BuildId)")) {
      step.name = `Check private local output (not uploaded): ${inputs.targetPath}`;
      return adapter("localArtifact");
    }
    if (inputs.targetPath === "$(Pipeline.Workspace)/ddl-payloads/$(System.StageName)") return adapter("artifacts");
    fail("Azure pipeline artifact publication has no local equivalent. Keep this artifact step in online CD; do not treat a private file as published.");
  }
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
  const marker = name === "manage_initial_deployment_marker.py" && args.length === 1 && args[0] === "start";
  const tag = name === "apply_workspace_tags.py" && s.ref === "apply_workspace_tag" && args.length === 3 && args[0] === "apply" && args[1] === "--tag";
  if (marker) {
    args[0] = "prepare";
    step.name = "Check initial deployment marker (read only); refuse unfinished workspaces";
  }
  const onlineOnly: Record<string, string> = {
    "apply_workspace_tags.py": "Workspace-tag resolution and writes require verified Fabric state; local deploy will not guess or apply a tag.",
    "manage_initial_deployment_marker.py": "Initial-deployment marker reads and writes require the verified OneLake boundary; local deploy keeps the marker unknown.",
    "configure_fabric_environment_libraries.py": "Environment staging requires the exact selected wheel and deployment provenance; no pinned local artifact input is configured.",
    "publish_environment_package_to_onelake.py": "OneLake wheel publication is a remote write and requires the exact selected wheel and deployment provenance; it remains online-only.",
  };
  const wheelConsumer = name === "configure_fabric_environment_libraries.py" || name === "publish_environment_package_to_onelake.py";
  if (onlineOnly[name] && !(wheelConsumer && job.wheel) && !marker && !tag) fail(onlineOnly[name]);
  if (wheelConsumer && args.length) fail("Unexpected wheel task arguments");
  let op = name;
  if (name === "generate_pipeline.py") {
    op = args[0];
    if (op !== "create" && op !== "detect") fail("Unsupported pipeline generator command");
    if (op === "create") verifyGeneratorGuard(content);
  }
  if (!Object.hasOwn(programs, op) || (validator && !op.startsWith("validate_"))) fail(`Unsupported script ${name}. Use online CD.`);
  const level = programs[op as keyof typeof programs];
  if (op === "create_update_data_access_roles.py" && step.status !== "skipped") fail("Data access roles may not be changed by a local feature run.");
  step.level = level;
  step.fingerprint = hash(JSON.stringify([fingerprint(s, content), s.condition, s.env, s.workingDirectory, hash(content)]));
  return { op: op as Op, source: s, step, script: file, args };
}

export function verifyGeneratorGuard(content: string): void {
  if (!content.includes("def _should_publish_dependencies()") ||
    !/return workspace_name\.endswith\(\(["'] test["'], ["'] acc["'], ["'] prd["']\)\)/.test(content))
    fail("Unrecognised event publishing guard. Check the generator and all imported helpers online.");
}

function verifySkippedLakehouseReferences(job: Job, name: string) {
  const tree = git(job.consumer.dir, ["ls-tree", "-r", "--name-only", job.consumer.commit]).split(/\r?\n/).filter(Boolean);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const upper = name.toUpperCase();
  const binding = new RegExp(`\\b(?:LH_${upper}_ID|LAKEHOUSE_${upper}_ID|SQL_LH_CONNECTION_${upper}_ID|LH_${upper}_SQL_ENDPOINT_ID)\\b|\\$workspace\\.${escaped}(?:\\.Lakehouse)?|(?:lakehouse|lakehouse_name)\\s*:\\s*["']?${escaped}(?:["']|\\b)`, "i");
  const references = tree.filter(path => /^(?:jobs|ddl|notebooks|pipelines|dbt)\//i.test(path) && /\.(?:ya?ml|json|py)$/i.test(path) &&
    binding.test(readFileSync(inside(job.consumer.dir, path), "utf8")));
  if (references.length) fail(`Cannot skip Lakehouse ${name}; deployed definitions reference its ID: ${references.slice(0, 5).join(", ")}`);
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
  for (const name of job.skipLakehouses ?? []) {
    const tree = git(job.consumer.dir, ["ls-tree", "-r", "--name-only", job.consumer.commit]).split(/\r?\n/).filter(Boolean);
    const matches = tree.flatMap(path => {
      const match = /(?:^|\/)([^/]+)\.(Lakehouse|Environment|Notebook|DataPipeline|DataBuildToolJob)\//i.exec(path);
      return match && match[1].toLowerCase() === name ? [{ item: match[1], type: match[2] }] : [];
    });
    if (!tree.some(path => path.startsWith(`lakehouses/${name}.Lakehouse/`)) || !matches.some(item => item.type.toLowerCase() === "lakehouse") || matches.some(item => item.type.toLowerCase() !== "lakehouse"))
      fail(`Cannot isolate skipped Lakehouse ${name}; expected its one Lakehouse item and no same-name scoped item.`);
    verifySkippedLakehouseReferences(job, name);
    plan.notes.push(`Local publish explicitly excludes Lakehouse ${name}; dependent steps requiring its IDs remain blocked, and existing item is preserved.`);
  }
  const manual = job.steps.some(s => s.enabled && s.ref === "determine_fabric_publication" && s.task === "PowerShell@2") &&
    job.vars.ENVIRONMENT === "dev" && job.vars.NEW_FBW === "FALSE" && job.vars["Build.SourceBranch"]?.startsWith("refs/heads/feature/");
  if (manual) {
    job.vars["Build.ArtifactStagingDirectory"] = inside(job.dir, "tmp", "local-artifacts");
    plan.notes.push("Manual full feature publication, including orphan reconciliation. Initial deployments are not supported. A running marker stops the run before writes.");
  }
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
      const marker = manual && s.scriptPath?.endsWith("/manage_initial_deployment_marker.py");
      if (marker && s.arguments === "clear" && actions.some(a => a.op === "manage_initial_deployment_marker.py")) {
        step.status = "skipped";
        step.reason = "Existing workspace only: local runs never own or remove the initial deployment marker";
        continue;
      }
      if (s.condition && !(marker && s.arguments === "start")) {
        const condition = s.condition.trim() === "${{ parameters.condition }}" ? interpolator(job, s, job.vars)(s.condition) : s.condition;
        const check = evalCondition(condition, { succeeded: true, variable: k => valueOf(job.vars, k) ?? valueOf(s.variables ?? {}, k),
          parameter: k => valueOf(job.parameters, k) });
        if (check.value === undefined) fail(`Unknown condition: ${check.reason}`);
        if (!check.value) { step.status = "skipped"; step.reason = "Feature condition is false"; }
      }
      if (step.status === "skipped") {
        if (s.checkout) fail("A required checkout cannot be conditional at runtime");
        continue;
      }
      const action = identify(s, step, job);
      if (action.op === "manualPublication") {
        if (!manual || !actions.some(a => a.op === "manage_initial_deployment_marker.py")) fail("Missing initial deployment marker check");
        job.vars.PUBLISH_FABRIC_ITEMS = "TRUE";
      }
      if (action.op === "wheel" && job.wheel) plan.notes.push(`Local snapshot only: ${job.wheel.file}, SHA-256 ${job.wheel.sha256}. Not verified against the release feed.`);
      actions.push(action);
    } catch (e) {
      step.status = "blocked";
      step.reason = problem(e);
      plan.issues.push(`${s.file} #${s.index} ${step.name}: ${step.reason}`);
    }
  }
  // Run the tag write only after all validators and before any other write.
  const tagIndex = actions.findIndex(a => a.op === "apply_workspace_tags.py");
  if (tagIndex >= 0 && manual) {
    const [tag] = actions.splice(tagIndex, 1);
    const next = actions.findIndex(a => a.step.level === "apply");
    actions.splice(next < 0 ? actions.length : next, 0, tag);
    plan.notes.push("Workspace tag application is deferred until validation succeeds.");
  }
  const firstWrite = actions.findIndex(a => a.step.level === "apply");
  const validations = actions.filter(a => validators.includes(a.op));
  if (!validations.length) plan.issues.push("No supported validation step. Use online CD.");
  if (firstWrite >= 0 && validations.some(a => actions.indexOf(a) > firstWrite)) plan.issues.push("The job would write before completing validation. Use online CD.");
  if (firstWrite < 0) plan.notes.push("No active write step. Use deploy validate to run the validators.");
  return actions;
}
