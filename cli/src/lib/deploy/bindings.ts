import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { SetVariable } from "../preflight/vso.js";
import { fail, inside, problem, uuid, type Plan } from "./model.js";
import { environmentName, interpolator, type Action, type Op } from "./operations.js";
import { featureStage, type Job, type Vars } from "./pipeline.js";

const maps: Partial<Record<Op, string>> = {
  "create_guid_map_environments.py": "GUID_MAP_ENVIRONMENTS",
  "create_guid_map_connections.py": "GUID_MAP_CONNECTIONS",
  "create_guid_map_dbt_jobs.py": "GUID_MAP_DBT_JOBS",
  "create_guid_map_notebooks.py": "GUID_MAP_NOTEBOOKS",
  "create_guid_map_semanticmodels.py": "GUID_MAP_SEMANTIC_MODELS",
  "create_guid_map_udfs.py": "GUID_MAP_UDFS",
  "merge_guid_maps.py": "GUID_MAP",
};
export const connections: Vars = { PIPELINE_CONNECTION_ID: "pipeline", COPY_JOB_CONNECTION_ID: "copyjob", DBT_CONNECTION_ID: "dbt" };
export const items: Vars = {
  LAKEHOUSE_SOURCE_ID: "source", LAKEHOUSE_RAW_ID: "raw", LAKEHOUSE_TRANSFORM_ID: "transform", LAKEHOUSE_OUTPUT_ID: "output",
  LH_ORCHESTRATION_ID: "lh_orchestration", PL_FILE_INGEST_ID: "pl_file_ingest", PL_PUB_LOAD_ID: "pl_pub_load", PL_SHORTCUT_INGEST_ID: "pl_shortcut_ingest",
  PIPELINES_FOLDER_ID: "pipelines", UTILS_FOLDER_ID: "utils", NOTEBOOKS_FOLDER_ID: "notebooks",
};
export const idKeys = [...Object.keys(items), ...Object.keys(connections)];
export const artifactDir = (job: Job) => inside(job.dir, "ddl-payloads", featureStage);
const eventParam = /^(FABRIC_ORCHESTRATION_EVENTHUB_CLIENT_(ID|SECRET)|TENANT_ID)$/i;

export function parseMap(raw: string, key: string): Vars {
  let obj;
  try { obj = JSON.parse(raw); } catch { fail(`Invalid JSON for ${key}`); }
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || Object.entries(obj).some(([k, v]) => !k || typeof v !== "string" || !v))
    fail(`Expected a JSON mapping of non-empty strings for ${key}`);
  return obj;
}

export function checkSize(env: Vars, platform = process.platform) {
  for (const [k, v] of Object.entries(env)) {
    if (v.includes("\0") || (platform === "win32" ? k.length + v.length + 2 > 32767 : Buffer.byteLength(k + v) + 2 > 131072))
      fail(`${k} exceeds the process environment limit. Use online CD.`);
  }
}

export function mergeCheck(env: Vars) {
  const merged: Vars = Object.create(null);
  for (const [name, raw] of Object.entries(env)) {
    if (!name.startsWith("GUID_MAP_")) continue;
    for (const [from, to] of Object.entries(parseMap(raw, name))) {
      if (Object.hasOwn(merged, from) && merged[from] !== to) fail(`Conflicting reference in ${name}`);
      merged[from] = to;
    }
  }
  return merged;
}

export function bind(job: Job, action: Action, actual: Vars) {
  const { source: s, op, step } = action;
  const vars = { ...actual };
  if (op === "create") {
    const suffix = job.parameters.eventhub_env;
    if (!suffix || !/^[a-z0-9_-]+$/i.test(suffix)) fail("Missing event environment parameter");
    for (const name of ["NAMESPACE", "NAME"]) vars[`EVENTHUB-${name}-${suffix}`] = "disabled.invalid";
  }
  const fill = interpolator(job, s, vars);
  const cwd = s.workingDirectory ? inside(job.sources, fill(s.workingDirectory)) : job.sources;
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) fail("Missing working directory in checkout");
  if (op === "install" && cwd !== job.central.dir) fail("Package setup must use the reviewed shared checkout");
  const args = action.args.map(raw => {
    if (/token|secret|password|credential/i.test(raw)) fail("Credentials are forbidden in command arguments");
    return fill(raw);
  });
  const env: Vars = Object.create(null);
  const audiences: ("fabric" | "storage")[] = [];
  if (step.level === "adapter") return { cwd, args, env, audiences };
  for (const [key, raw] of Object.entries(s.env)) {
    if (!/^[A-Z][A-Z_0-9]*$/.test(key) || /^(?:PATH|HOME|GIT_.*|AZURE_.*|PYTHON(?!PATH).*|LD_.*|NODE_.*|PIP_.*|HTTP.*PROXY|REQUESTS_.*|SSL_.*|BASH_ENV|COMSPEC)$/.test(key))
      fail(`Unsupported process variable ${key}`);
    if (key === "SYSTEM_ACCESSTOKEN" && op === "detect" && raw === "$(System.AccessToken)") continue;
    if (op === "create" && eventParam.test(key)) {
      if (raw.toUpperCase() !== "$(" + key.replace(/_/g, "-") + ")" && !(key === "TENANT_ID" && raw === "$(TENANT_ID)"))
        fail(`Unrecognised event credential binding ${key}`);
      env[key] = "disabled.invalid";
      continue;
    }
    if (key === "ACCESS_TOKEN" || key === "ONELAKE_STORAGE_TOKEN") {
      if ((step.level !== "read" && step.level !== "apply") || raw !== `$(${key})`)
        fail(`${key} cannot be passed to this step`);
      audiences.push(key === "ACCESS_TOKEN" ? "fabric" : "storage");
      continue;
    }
    if (/secret|credential|password|token|access_?key|^pat$/i.test(key) || /\$\([^)]*(token|secret|password)/i.test(raw)) fail(`Credential binding ${key} is not allowed`);
    const v = fill(raw);
    if (!v && !["FABRIC_ITEM_TYPES_IN_SCOPE"].includes(key)) fail(`Empty required input ${key}`);
    if (["WORKSPACE", "WORKSPACE_ID", "PUSH_NEW_OBJECT_ID", "PUSH_OLD_OBJECT_ID", "NEW_FBW", "ENVIRONMENT", "ADO_REPO_NAME"].includes(key) && v !== vars[key])
      fail(`${key} differs from the verified deployment target`);
    if (key === "FABRIC_CICD_ENVIRONMENT" && v !== "dev") fail("Only dev is supported locally");
    if (key === "FABRIC_REPOSITORY_DIRECTORY" && resolve(v) !== job.consumer.dir) fail("Publishing must use the consumer snapshot");
    if (key === "FABRIC_PARAMETER_FILE" && inside(job.consumer.dir, v) !== join(job.consumer.dir, "parameter.yml")) fail("Invalid parameter file");
    if (key === "PYTHONPATH" && (inside(job.sources, v) === job.consumer.dir || !statSync(v).isDirectory() || !Object.values(job.dependencies ?? {}).includes(v))) fail("Invalid helper import path");
    if (idKeys.includes(key) && v !== vars[key]) fail(`Unverified ${key}`);
    if (key.startsWith("GUID_MAP")) parseMap(v, key);
    env[key] = v;
  }
  if (step.level === "apply" && (env.WORKSPACE_ID !== vars.WORKSPACE_ID || !audiences.includes("fabric"))) fail("The apply step needs a verified workspace ID and Fabric identity");
  if (op === "merge_guid_maps.py") mergeCheck(env);
  if (op === "sync_template_utils.py" && (!job.parent || JSON.stringify(args) !== JSON.stringify(["sync", "--template-utils", join(job.parent.dir, "utils"), "--repository-utils", join(job.consumer.dir, "utils")])))
    fail("Utility sync must stay between the parent and consumer snapshots");
  if (op === "detect" && (args.length !== 3 || args[1] !== "--workspace" || resolve(args[2]) !== job.dir)) fail("Invalid detection directory");
  if (op === "create" && (args[1] !== "--config-list" || args[2] !== vars["detect.configListPath"] || args[3] !== "--eventhub-namespace" || args[4] !== "disabled.invalid" || args[5] !== "--eventhub-name" || args[6] !== "disabled.invalid" || args.length !== 7)) fail("Unverified event generator arguments");
  if (op === "create_ddl_pipeline_artifacts.py" || op === "create_update_ddl.py") {
    if (args[1] !== "--artifact-dir" || resolve(args[2]) !== artifactDir(job)) fail("Invalid DDL payload directory");
    const required = op === "create_update_ddl.py" ? ["deploy", "--artifact-dir", args[2], "--pipeline-run-id", vars["Build.BuildId"]] : ["build-artifacts", "--artifact-dir", args[2]];
    if (JSON.stringify(required) !== JSON.stringify(args)) fail("Unsupported DDL command");
  }
  checkSize(env);
  return { cwd, env, args, audiences };
}

export function checkBindings(job: Job, plan: Plan, actions: Action[]) {
  // Predictions stay here. Actual execution has an independent scope populated only by the verified producers.
  const vars: Vars = { ...job.vars, "Build.Repository.ID": "provided by DevOps", WORKSPACE_ID: "verified at runtime", PUSH_OLD_OBJECT_ID: "baseline" };
  const names = new Set<string>();
  for (const a of actions) {
    try {
      bind(job, a, vars);
      if (a.op === "get_fabric_ids.py") for (const key of idKeys) vars[key] = "checked at runtime";
      if (a.op === "detect") {
        if (a.source.ref !== "detect") fail("Expected the named output detect.configListPath");
        vars["detect.configListPath"] = "";
      }
      if (a.op === "environment") vars.FABRIC_ENVIRONMENT_NAME = environmentName(job.consumer.dir, job.parent?.dir);
      const output = maps[a.op];
      if (output) {
        if (names.has(output)) fail(`Duplicate producer of ${output}`);
        names.add(output);
        vars[output] = "{}";
      }
    } catch (e) {
      a.step.status = "blocked";
      a.step.reason = problem(e);
      plan.issues.push(`${a.step.file} #${a.step.index} ${a.step.name}: ${a.step.reason}`);
    }
  }
}

export function outputs(job: Job, a: Action, variables: SetVariable[], vars: Vars, env: Vars) {
  const expected = maps[a.op];
  const seen = new Set<string>();
  for (const item of variables) {
    const k = item.name.toUpperCase();
    if (item.secret || /TOKEN|SECRET|PASSWORD|CREDENTIAL/.test(k)) fail(`Secret task output is not accepted from ${a.step.name}`);
    if (k === "WORKSPACE_ID" && a.op === "get_fabric_ids.py" && item.value === vars.WORKSPACE_ID) continue;
    if (k === "WORKSPACE_ID" || /^(WORKSPACE|NEW_FBW|PUSH_.*|ENVIRONMENT|BUILD[._].*)$/.test(k)) fail(`Attempt to change protected output ${k}`);
    if (seen.has(k)) fail(`Duplicate output ${k}`);
    seen.add(k);
    if (expected && k === expected && !item.output) {
      const actual = parseMap(item.value, expected);
      if (expected === "GUID_MAP") {
        const merged = mergeCheck(env);
        if (Object.keys(actual).length !== Object.keys(merged).length || Object.keys(merged).some(from => actual[from] !== merged[from])) fail("Merged GUID map differs from its inputs");
      }
      vars[k] = item.value;
    } else if (a.op === "detect" && item.output && k === "CONFIGLISTPATH") {
      const file = inside(job.dir, item.value);
      if (file !== join(job.dir, "fabric-configs.lst") || !statSync(file).isFile()) fail("Invalid detector output");
      for (const line of readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean))
        if (!line.startsWith("jobs/") || !existsSync(inside(job.consumer.dir, line))) fail("Invalid job in detector output");
      vars["detect.configListPath"] = file;
    } else if (a.op === "get_fabric_ids.py" && idKeys.includes(k)) {
      if (!uuid.test(item.value)) fail(`Invalid ID in ${k}`);
      vars[k] = item.value;
    } // Other, unconsumed service messages (counts, SQL hosts) never enter the process environment.
  }
  if (a.op === "detect" && !seen.has("CONFIGLISTPATH")) vars["detect.configListPath"] = "";
  if (expected && !seen.has(expected)) fail(`Missing required output ${expected}`);
  if (expected && !vars[expected]) fail(`Incorrect output scope for ${expected}`);
  if (a.op === "generate_parameter_yml.py" && !existsSync(inside(job.consumer.dir, "parameter.yml"))) fail("The parameter file was not generated");
}
