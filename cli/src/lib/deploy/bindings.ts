import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { SetVariable } from "../preflight/vso.js";
import { fail, inside, problem, uuid, type Plan } from "./model.js";
import { environmentName, interpolator, type Action, type Op } from "./operations.js";
import { featureStage, valueOf, type Job, type Vars } from "./pipeline.js";

const maps: Partial<Record<Op, string>> = {
  "create_guid_map_environments.py": "GUID_MAP_ENVIRONMENTS",
  "create_guid_map_connections.py": "GUID_MAP_CONNECTIONS",
  "create_guid_map_dbt_jobs.py": "GUID_MAP_DBT_JOBS",
  "create_guid_map_notebooks.py": "GUID_MAP_NOTEBOOKS",
  "create_guid_map_semanticmodels.py": "GUID_MAP_SEMANTIC_MODELS",
  "create_guid_map_udfs.py": "GUID_MAP_UDFS",
  "merge_guid_maps.py": "GUID_MAP",
};
const lakehouses = ["source", "raw", "transform", "output"];
export const endpoints: Vars = Object.fromEntries(lakehouses.map(name => [`LH_${name.toUpperCase()}_SQL_ENDPOINT_ID`, name]));
export const connections: Vars = {
  NOTEBOOK_CONNECTION_ID: "notebook",
  ...Object.fromEntries(lakehouses.map(name => [`SQL_LH_CONNECTION_${name.toUpperCase()}_ID`, `sql_${name}`])),
  PIPELINE_CONN_ID: "pipeline", PIPELINE_CONNECTION_ID: "pipeline", COPY_JOB_CONNECTION_ID: "copyjob",
  DBT_CONN_ID: "dbt", DBT_CONNECTION_ID: "dbt",
};
export const items: Vars = {
  PL_API_INGEST_ID: "pl_api_ingest",
  LH_SOURCE_ID: "source", LH_RAW_ID: "raw", LH_TRANSFORM_ID: "transform", LH_OUTPUT_ID: "output",
  LAKEHOUSE_SOURCE_ID: "source", LAKEHOUSE_RAW_ID: "raw", LAKEHOUSE_TRANSFORM_ID: "transform", LAKEHOUSE_OUTPUT_ID: "output",
  LH_ORCHESTRATION_ID: "lh_orchestration", PL_FILE_INGEST_ID: "pl_file_ingest", PL_PUB_LOAD_ID: "pl_pub_load", PL_SHORTCUT_INGEST_ID: "pl_shortcut_ingest",
  PIPELINES_FOLDER_ID: "pipelines", UTILS_FOLDER_ID: "utils", NOTEBOOKS_FOLDER_ID: "notebooks",
};
export const idKeys = [...Object.keys(items), ...Object.keys(connections), ...Object.keys(endpoints)];
export function isAbsentOptionalLakehouse(key: string, value: string | undefined) {
  return key === "LH_ORCHESTRATION_ID" && value === "";
}
export const skippedLakehouseVariable = (job: Job, key: string) => (job.skipLakehouses ?? []).some(name => key.toLowerCase().split("_").includes(name));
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
  // Azure exposes job variables implicitly. Only pass reviewed inputs to their consumer.
  if (op === "create") {
    const template = inside(job.central.dir, fill("$(FABRIC_PIPELINE_TEMPLATE)"));
    if (template !== join(job.central.dir, "pipeline_templates", "empty_pipeline.json") || !statSync(template).isFile())
      fail("FABRIC_PIPELINE_TEMPLATE must use the shared pipeline_templates/empty_pipeline.json");
    env.FABRIC_PIPELINE_TEMPLATE = template;
    for (const key of ["PIPELINES_FOLDER_ID", "NOTEBOOKS_FOLDER_ID"]) {
      if (vars[key]) env[key] = vars[key];
    }
  }
  if (op === "sync_dbt_package.py" && job.parent && vars.HAS_PARENT_REPOSITORY === "TRUE" && valueOf(s.variables ?? {}, "DBT_TEMPLATE_REPOSITORY_DIRECTORY")) {
    const parent = inside(job.sources, fill("$(DBT_TEMPLATE_REPOSITORY_DIRECTORY)"));
    if (parent !== job.parent.dir) fail("DBT_TEMPLATE_REPOSITORY_DIRECTORY must match the pinned parent checkout");
    env.DBT_TEMPLATE_REPOSITORY_DIRECTORY = parent;
    env.HAS_PARENT_REPOSITORY = "TRUE";
  }
  for (const [key, raw] of Object.entries(s.env)) {
    if (key === "FABRIC_PIPELINE_TEMPLATE" || key === "DBT_TEMPLATE_REPOSITORY_DIRECTORY") fail(`Unexpected task override for ${key}`);
    if ((!/^[A-Z][A-Z_0-9]*$/.test(key) && !["PIPELINE_conn_ID", "DBT_conn_ID"].includes(key)) || /^(?:PATH|HOME|GIT_.*|AZURE_.*|PYTHON(?!PATH).*|LD_.*|NODE_.*|PIP_.*|HTTP.*PROXY|REQUESTS_.*|SSL_.*|BASH_ENV|COMSPEC)$/.test(key))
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
    if (skippedLakehouseVariable(job, key) || (raw === `$(${key})` && isAbsentOptionalLakehouse(key, vars[key]))) {
      if (op === "create_ddl_pipeline_artifacts.py" || op === "create") continue;
      fail(`${step.name} depends on ${skippedLakehouseVariable(job, key) ? "explicitly skipped" : "absent"} Lakehouse variable ${key}`);
    }
    if (/secret|credential|password|token|access_?key|^pat$/i.test(key) || /\$\([^)]*(token|secret|password)/i.test(raw)) fail(`Credential binding ${key} is not allowed`);
    const v = fill(raw);
    if (!v && !["FABRIC_ITEM_TYPES_IN_SCOPE"].includes(key)) fail(`Empty required input ${key}`);
    if (["WORKSPACE", "WORKSPACE_ID", "PUSH_NEW_OBJECT_ID", "PUSH_OLD_OBJECT_ID", "NEW_FBW", "ENVIRONMENT", "ADO_REPO_NAME"].includes(key) && v !== valueOf(vars, key))
      fail(`${key} differs from the verified deployment target`);
    if (key === "FABRIC_CICD_ENVIRONMENT" && v !== "dev") fail("Only dev is supported locally");
    if (key === "FABRIC_REPOSITORY_DIRECTORY" && resolve(v) !== job.consumer.dir) fail("Publishing must use the consumer snapshot");
    if (key === "FABRIC_PARAMETER_FILE" && inside(job.consumer.dir, v) !== join(job.consumer.dir, "parameter.yml")) fail("Invalid parameter file");
    if (key === "PYTHONPATH" && op === "create_guid_map_dbt_jobs.py" && resolve(v) === job.consumer.dir) continue; // Never import consumer code. The launcher supplies the shared root.
    if (key === "PYTHONPATH") {
      const path = inside(job.sources, v);
      const canonicalize = (value: string) => {
        const normalized = resolve(value);
        return process.platform === "win32" ? normalized.toLowerCase() : normalized;
      };
      const approved = [job.central.dir, ...Object.values(job.dependencies ?? {})].some(root => canonicalize(root) === canonicalize(path));
      if (canonicalize(path) === canonicalize(job.consumer.dir) || !statSync(path).isDirectory() || !approved)
        fail("Invalid helper import path");
    }
    const idKey = idKeys.find(name => name.toLowerCase() === key.toLowerCase());
    if (idKey && v !== valueOf(vars, idKey)) fail(`Unverified ${key}`);
    if (key.startsWith("GUID_MAP")) parseMap(v, key);
    env[key] = key === "PYTHONPATH" ? resolve(v) : v;
  }
  const upload = op === "publish_environment_package_to_onelake.py";
  if (op === "sync_dbt_package.py" && (args.length !== 1 || resolve(args[0]) !== job.consumer.dir)) fail("Invalid dbt sync target");
  if (op === "generate_local_profiles.py" && (args.length !== 3 || resolve(args[0]) !== job.consumer.dir || args[1] !== "--output-directory" ||
    resolve(args[2]) !== inside(job.dir, "tmp", "local-artifacts", "dbt-local-profiles") || env.BUILD_ARTIFACTSTAGINGDIRECTORY !== inside(job.dir, "tmp", "local-artifacts"))) fail("Invalid local profiles directory");
  if (op === "manage_initial_deployment_marker.py" && (args.length !== 1 || args[0] !== "prepare" || !env.WORKSPACE || !audiences.includes("fabric") || !audiences.includes("storage"))) fail("Expected a read-only marker check");
  if (op === "apply_workspace_tags.py" && (args[2] !== job.parameters.workspaceTag || env.BUILD_SOURCEBRANCH !== vars["Build.SourceBranch"])) fail("Invalid feature tag input");
  if (upload || op === "configure_fabric_environment_libraries.py") {
    const dir = upload ? env.PACKAGE_DOWNLOAD_DIRECTORY : env.FABRIC_ENVIRONMENT_WHEEL_DIRECTORY;
    if (!job.wheel || !dir || resolve(dir) !== job.wheel.dir || env.FABRIC_ENVIRONMENT_PACKAGE_VERSION !== job.wheel.version ||
      (!upload && (env.FABRIC_ENVIRONMENT_REQUIRE_PROVENANCE !== "true" || !env.FABRIC_REPOSITORY_DIRECTORY))) fail("Wheel inputs differ from the pinned package");
    if (upload && (!vars.LH_SOURCE_ID || env.LH_SOURCE_ID !== vars.LH_SOURCE_ID || env.LAKEHOUSE_SOURCE_ID !== env.LH_SOURCE_ID || audiences.length !== 1)) fail("Unverified source lakehouse or audience for wheel publication");
  }
  if (step.level === "apply" && (!vars.WORKSPACE_ID || env.WORKSPACE_ID !== vars.WORKSPACE_ID || !audiences.includes(upload ? "storage" : "fabric"))) fail("The apply step needs a verified workspace ID and Fabric identity");
  if (op === "merge_guid_maps.py") mergeCheck(env);
  if (op === "sync_template_utils.py" && (!job.parent || args.length !== 5 || args[0] !== "sync" || args[1] !== "--template-utils" ||
    args[3] !== "--repository-utils" || inside(job.parent.dir, args[2]) !== join(job.parent.dir, "utils") ||
    inside(job.consumer.dir, args[4]) !== join(job.consumer.dir, "utils")))
    fail("Utility sync must stay between the parent and consumer snapshots");
  if (op === "detect" && (args.length !== 3 || args[1] !== "--workspace" || resolve(args[2]) !== job.dir)) fail("Invalid detection directory");
  if (op === "create" && (args[1] !== "--config-list" || args[2] !== vars["detect.configListPath"] || args[3] !== "--eventhub-namespace" || args[4] !== "disabled.invalid" || args[5] !== "--eventhub-name" || args[6] !== "disabled.invalid" || args.length !== 7)) fail("Unverified event generator arguments");
  if (op === "create_ddl_pipeline_artifacts.py" || op === "create_update_ddl.py") {
    if (args[1] !== "--artifact-dir" || resolve(args[2]) !== artifactDir(job)) fail("Invalid DDL payload directory");
    const required = op === "create_update_ddl.py" ? ["deploy", "--artifact-dir", args[2], "--pipeline-run-id", vars["Build.BuildId"]] : ["build-artifacts", "--artifact-dir", args[2]];
    if (JSON.stringify(required) !== JSON.stringify(args)) fail("Unsupported DDL command");
  }
  if (op === "publish_all_items.py" && job.skipLakehouses?.length) env.DPEK_LOCAL_SKIP_LAKEHOUSES = job.skipLakehouses.join(",");
  checkSize(env);
  return { cwd, env, args, audiences };
}

export function checkBindings(job: Job, plan: Plan, actions: Action[]) {
  // Predictions stay here. Actual execution has an independent scope populated only by the verified producers.
  const vars: Vars = { ...job.vars, "Build.Repository.ID": "provided by DevOps", WORKSPACE_ID: "verified at runtime", PUSH_OLD_OBJECT_ID: "baseline" };
  // Workspace.verify resolves connection inputs before the discovery script runs.
  for (const key of Object.keys(connections)) {
    if (!skippedLakehouseVariable(job, key) && actions.some(a => Object.keys(a.source.env).some(name => name.toUpperCase() === key)))
      vars[key] = `verified at runtime: ${key}`;
  }
  const names = new Set<string>();
  for (const a of actions) {
    try {
      bind(job, a, vars);
      if (a.op === "get_fabric_ids.py") for (const key of idKeys) if (!skippedLakehouseVariable(job, key)) vars[key] = "checked at runtime";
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
      if (skippedLakehouseVariable(job, k)) continue;
      if (!uuid.test(item.value) && !isAbsentOptionalLakehouse(k, item.value)) fail(`Invalid ID in ${k}`);
      vars[k] = item.value;
    } // Other, unconsumed service messages (counts, SQL hosts) never enter the process environment.
  }
  // Discovery emits LH_*; the wheel publisher and older templates also consume LAKEHOUSE_*.
  // Resolve only actual lookup outputs, before verifyIds checks them against live items.
  if (a.op === "get_fabric_ids.py") for (const name of lakehouses) {
    const key = `LH_${name.toUpperCase()}_ID`;
    const alias = `LAKEHOUSE_${name.toUpperCase()}_ID`;
    if (skippedLakehouseVariable(job, key) || (!seen.has(key) && !seen.has(alias))) continue;
    const id = seen.has(key) ? vars[key] : vars[alias];
    if ([key, alias].some(k => vars[k] !== undefined && vars[k] !== id)) fail(`Conflicting ${key} and ${alias}`);
    vars[key] = vars[alias] = id;
  }
  if (a.op === "detect" && !seen.has("CONFIGLISTPATH")) vars["detect.configListPath"] = "";
  if (a.op === "manage_initial_deployment_marker.py") {
    const done = variables.find(v => v.name.toUpperCase() === "INITIAL_DEPLOYMENT_DONE");
    if (!done?.output || done.value !== "TRUE") fail("Initial deployment incomplete or unknown. Finish the initial deployment online before local publication.");
  }
  if (expected && !seen.has(expected)) fail(`Missing required output ${expected}`);
  if (expected && !vars[expected]) fail(`Incorrect output scope for ${expected}`);
  if (a.op === "generate_parameter_yml.py" && !existsSync(inside(job.consumer.dir, "parameter.yml"))) fail("The parameter file was not generated");
}
