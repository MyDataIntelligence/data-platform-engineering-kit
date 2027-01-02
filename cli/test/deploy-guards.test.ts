import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { stageSnapshotWheel, verifySnapshotWheel } from "../src/lib/deploy/wheel.js";
import { mkdirSync, symlinkSync } from "node:fs";
import { join, relative, resolve, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { tmp, write } from "./helpers.js";
import { artifactDir, bind, checkBindings, checkSize, mergeCheck, outputs, parseMap } from "../src/lib/deploy/bindings.js";
import { inside, type Step } from "../src/lib/deploy/model.js";
import { environmentName, type Action, type Op } from "../src/lib/deploy/operations.js";
import { type Job, type Vars } from "../src/lib/deploy/pipeline.js";
import { Batches, checkedPython, executePython, verifyArtifacts } from "../src/lib/deploy/python.js";
import { resolveConnectionNames, Workspace } from "../src/lib/deploy/workspace.js";
import { buildPythonCachePath, cacheKey, runtime, systemEnv } from "../src/lib/deploy/runtime.js";
import { maskCommandLine, readLog } from "../src/lib/preflight/vso.js";

const action = (op: Op) => ({ op, step: { name: "test" } } as Action);
const variable = (name: string, value: string, output = false, secret = false) => ({ name, value, output, secret });
function basic() {
  const dir = tmp();
  const consumer = { dir: join(dir, "client") };
  mkdirSync(consumer.dir);
  const vars: Vars = { WORKSPACE_ID: randomUUID() };
  const job = { dir, consumer, vars } as Job;
  const step = { index: 1, name: "Check", status: "running", file: "ci.yaml", level: "local" } as Step;
  const seen: string[] = [];
  const events = { save: () => {}, signal: new AbortController().signal, log: (msg: string) => seen.push(msg) };
  const run = (code: string) => checkedPython(job, step, events, process.execPath, ["-e", code], dir, systemEnv(process.env, dir));
  return { dir, job, vars, step, seen, run, events };
}

describe("validator outputs and per-job isolation", () => {
  it("uses only declared task outputs, clearing the detector path after an empty result", () => {
    const { dir, job, vars } = basic();
    const list = join(dir, "fabric-configs.lst");
    write(job.consumer.dir, "jobs/a.yml", "name: example");
    write(dir, "fabric-configs.lst", "jobs/a.yml\r\n");
    const a = action("detect");
    outputs(job, a, [variable("ConfigListPath", list, true)], vars, {});
    expect(vars["detect.configListPath"]).toBe(list);
    outputs(job, a, [], vars, {});
    expect(vars["detect.configListPath"]).toEqual("");
    write(dir, "fabric-configs.lst", "jobs/../../outside.yml\n");
    expect(() => outputs(job, a, [variable("CONFIGLISTPATH", list, true)], vars, {})).toThrow();
    expect(() => outputs(job, a, [variable("workspace_id", randomUUID())], vars, {})).toThrow(/protected/);
    expect(() => outputs(job, a, [variable("value", "x", false, true)], vars, {})).toThrow(/Secret/);
    outputs(job, a, [variable("host", "internal")], vars, {});
    expect(vars.host).toBeUndefined();
    const get = action("get_fabric_ids.py");
    outputs(job, get, [variable("WORKSPACE_ID", vars.WORKSPACE_ID)], vars, {});
    expect(() => outputs(job, get, [variable("WORKSPACE_ID", randomUUID())], vars, {})).toThrow(/protected/);
    expect(() => outputs(job, get, [variable("LAKEHOUSE_RAW_ID", "missing")], vars, {})).toThrow(/Invalid/);
    expect(() => outputs(job, get, [variable("LAKEHOUSE_RAW_ID", randomUUID()), variable("lakehouse_raw_id", randomUUID())], vars, {})).toThrow(/Duplicate/);
  });
  it("checks five and six GUID maps, optional empty maps, output scope, conflicts and environment limits", () => {
    const { job, vars } = basic();
    const actionMerge = action("merge_guid_maps.py");
    const env = Object.fromEntries(["ENVIRONMENTS", "CONNECTIONS", "DBT_JOBS", "NOTEBOOKS", "SEMANTIC_MODELS"]
      .map((key,i) => ["GUID_MAP_" + key, JSON.stringify({ ["source"+i]: randomUUID() })]));
    const all = JSON.stringify(mergeCheck(env));
    outputs(job, actionMerge, [variable("GUID_MAP", all)], vars, env);
    expect(vars.GUID_MAP).toBe(all);
    env.GUID_MAP_UDFS = "{}";
    outputs(job, actionMerge, [variable("GUID_MAP", all)], vars, env);
    expect(() => outputs(job, actionMerge, [], vars, env)).toThrow(/Missing/);
    expect(() => outputs(job, actionMerge, [variable("GUID_MAP", all, true)], {}, env)).toThrow(/scope/);
    expect(() => outputs(job, actionMerge, [variable("GUID_MAP", "{}")], vars, env)).toThrow(/differs/);
    env.GUID_MAP_UDFS = JSON.stringify({ source1: randomUUID() });
    expect(() => mergeCheck(env)).toThrow(/Conflicting/);
    for (const raw of ["null", "", "[1]", '{ "x": "" }', '{ "a": 5 }']) expect(() => parseMap(raw, "map")).toThrow();
    expect(() => checkSize({ GUID_MAP: "a".repeat(32767) }, "win32")).toThrow(/limit/);
    expect(() => checkSize({ GUID_MAP: "é".repeat(65536) }, "linux")).toThrow(/limit/);
    expect(() => checkSize({ PATH: "a\0b" })).toThrow(/limit/);
  });
  it("detects zero, one and several Environment folders in utilities", () => {
    const { dir, job } = basic();
    expect(() => environmentName(dir)).toThrow(/found 0/);
    mkdirSync(join(dir, "utils", "Example.Environment"), { recursive: true });
    expect(environmentName(dir)).toBe("Example");
    mkdirSync(join(job.consumer.dir, "utils", "Other.Environment"), { recursive: true });
    expect(() => environmentName(dir, job.consumer.dir)).toThrow(/found 2/);
  });
  it("isolates tokens, user profiles and relative PATH entries and keys Python reuse to the runtime and input", () => {
    const { dir } = basic();
    const canary = "test-marker-value";
    const e = systemEnv({ PATH: ".", GIT_CONFIG_VALUE_0: canary, PIP_INDEX_URL: canary, SECRET: canary, AZURE_CONFIG_DIR: canary,
      DPEK_ADO_PAT: canary, NODE_OPTIONS: canary, DPEK_FABRIC_TOKEN: canary }, dir);
    expect(JSON.stringify(e)).not.toContain(canary);
    expect(e.HOME).toEqual(dir);
    expect(e.PATH).toEqual("");
    expect(() => runtime({ PATH: "" }, dir)).toThrow(/Git/);
    const r = { python: process.execPath, version: "3.12.0", git: "git" };
    expect(new Set([cacheKey(r, "v1", true), cacheKey(r, "v2", true), cacheKey(r, "v1", false),
      cacheKey({ ...r, version: "3.12.1" }, "v1", true)])).toHaveLength(4);
    const userHome = "C:\\Users\\a-long-user-name\\.dpek";
    const root = buildPythonCachePath({ DPEK_HOME: userHome }, "a".repeat(64), "b".repeat(64));
    // Off Windows this home is a relative path: leave the checkout folder of the test run out of the measured length.
    const packagePath = win32.join(userHome, relative(resolve(userHome), root), "Lib", "site-packages", "jsonschema_specifications", "schemas", "draft202012", "vocabularies", "format-annotation");
    expect(packagePath.length).toBeLessThan(240);
    expect(buildPythonCachePath({ DPEK_HOME: userHome }, "a".repeat(64), "b".repeat(64))).toBe(root);
    expect(buildPythonCachePath({ DPEK_HOME: userHome }, "a".repeat(64), "c".repeat(64))).not.toBe(root);
    expect(() => inside(dir, "..", "outside")).toThrow();
  });
});

describe("verified helper imports and connection bindings", () => {
  it("reads OneLake Delta metadata only in the verified DDL workspace", async () => {
    const { job, vars, events } = basic();
    job.sources = job.dir;
    job.central = { dir: job.dir } as Job["central"];
    const script = join(job.dir, "ddl.py");
    write(job.dir, "ddl.py", `import http.client, os, sys
host = 'onelake.table.fabric.microsoft.com'
root = '/delta/' + os.environ['WORKSPACE_ID'] + '/lake/api/2.1/unity-catalog/'
sys.audit('socket.getaddrinfo', host, 443)
for resource in ['schemas?catalog_name=lake', 'tables', 'tables/example']:
    http.client.HTTPSConnection(host).putrequest('GET', root + resource)
for method, path in [('POST', root+'tables'), ('GET', '/delta/other/lake'), ('GET', root+'%2e%2e/tables')]:
    try:
        http.client.HTTPSConnection(host).putrequest(method, path)
    except PermissionError:
        continue
    raise AssertionError('unexpected table API access')
`);
    const ddl = { op: "create_ddl_pipeline_artifacts.py", script, step: { name: "DDL", level: "read" },
      source: { env: { WORKSPACE_ID: "$(WORKSPACE_ID)" } }, args: ["build-artifacts", "--artifact-dir", artifactDir(job)] } as unknown as Action;
    await executePython(process.env, "python", job, ddl, events as any, { id: vars.WORKSPACE_ID, getConnectionBindings: () => ({}) } as any);
  });
  it.each(["source", "raw", "transform", "output"])("verifies both aliases of %s against the same physical ID", async name => {
    const { job } = basic();
    const key = `LH_${name.toUpperCase()}_ID`;
    const alias = `LAKEHOUSE_${name.toUpperCase()}_ID`;
    const lookup = action("get_fabric_ids.py");
    const id = randomUUID();
    const workspaceId = randomUUID();
    const ws = Object.assign(Object.create(Workspace.prototype), { id: workspaceId, required: new Set([key, alias]), connectionIds: {},
      client: { list: async () => [{ displayName: name, type: "Lakehouse", id }] } });
    for (const keys of [[key], [alias], [alias, key]]) {
      const vars: Vars = { WORKSPACE_ID: workspaceId };
      outputs(job, lookup, keys.map(k => variable(k, id)), vars, {});
      expect(vars).toMatchObject({ [key]: id, [alias]: id });
      await ws.verifyIds(vars);
      await expect(ws.verifyIds({ ...vars, [alias]: randomUUID() })).rejects.toThrow(/inconsistent/);
    }
    expect(() => outputs(job, lookup, [variable(alias, randomUUID()), variable(key, id)], {}, {})).toThrow(/Conflicting/);
    expect(() => outputs(job, lookup, [variable(alias, "")], {}, {})).toThrow(/Invalid ID/);
  });
  it("allows an explicitly empty orchestration ID only for an absent Lakehouse and optional consumers", async () => {
    const { job, vars } = basic();
    job.sources = job.dir;
    const key = "LH_ORCHESTRATION_ID";
    const lookup = action("get_fabric_ids.py");
    const visible: { displayName: string; type: string; id: string }[] = [];
    const workspace = Object.assign(Object.create(Workspace.prototype), {
      id: vars.WORKSPACE_ID, required: new Set([key]), connectionIds: {},
      client: { list: async () => visible },
    });
    await expect(workspace.verifyIds(vars)).rejects.toThrow(/Lakehouse/);
    expect(() => outputs(job, lookup, [variable(key, "bad-id")], vars, {})).toThrow(/Invalid ID/);
    expect(() => outputs(job, lookup, [variable("LH_SOURCE_ID", "")], vars, {})).toThrow(/Invalid ID/);
    outputs(job, lookup, [variable(key, "")], vars, {});
    await workspace.verifyIds(vars);
    const ddl = { ...action("create_ddl_pipeline_artifacts.py"), source: { env: { [key]: `$(${key})` } },
      args: ["build-artifacts", "--artifact-dir", artifactDir(job)] } as Action;
    expect(bind(job, ddl, vars).env).not.toHaveProperty(key);
    expect(() => bind(job, { ...ddl, op: "create_update_ddl.py" }, vars)).toThrow(/absent Lakehouse/);
    const id = randomUUID();
    visible.push({ displayName: "lh_orchestration", type: "Lakehouse", id });
    await expect(workspace.verifyIds(vars)).rejects.toThrow(/LH_ORCHESTRATION_ID/);
    outputs(job, lookup, [variable(key, id)], vars, {});
    await workspace.verifyIds(vars);
    expect(bind(job, ddl, vars).env[key]).toBe(id);
  });
  it("passes one exact skipped Lakehouse exclusion to the central publisher", async () => {
    const { job } = basic();
    const central = join(job.dir, "central");
    mkdirSync(central, { recursive: true });
    job.central = { dir: central } as any;
    job.sources = join(job.dir, "s");
    job.consumer.dir = join(job.sources, "test-repo");
    mkdirSync(job.consumer.dir, { recursive: true });
    job.skipLakehouses = ["transform"];
    job.vars = { ...job.vars, "Build.Repository.Name": "test-repo", "Build.SourcesDirectory": job.sources };
    write(job.dir, "central/fabric_cicd.py", `import os
assert os.environ["DEFAULT_API_ROOT_URL"] == "https://api.fabric.microsoft.com"
def publish_all_items(workspace, **kwargs):
    print(kwargs["item_name_exclude_regex"])
`);
    const script = join(central, "publish_all_items.py");
    write(job.dir, "central/requests.py", `class exceptions:
    ConnectionError = ConnectionError
    Timeout = TimeoutError
class Session:
    def send(self):
        raise ConnectionError('https://private.invalid/?token=private-value') from TimeoutError('private-value')
`);
    write(job.dir, "central/publish_all_items.py", `import fabric_cicd
import requests, http.client, sys, os
api = 'api.powerbi.com'
regional = 'wabi-west-europe-e-primary-redirect.analysis.windows.net'
path = '/v1/operations/12345678-1234-1234-1234-123456789abc'
def check_request(host, method, url, allowed, port=443):
    try:
        sys.audit('socket.getaddrinfo', host, port)
        http.client.HTTPSConnection(host, port).putrequest(method, url)
    except PermissionError:
        assert not allowed
    else:
        assert allowed
root = '/v1/workspaces/' + os.environ['WORKSPACE_ID'] + '/'
for host in [api, regional]:
    check_request(host, 'GET', '/v1/workspaces', True)
    for method in ['POST', 'PUT', 'PATCH', 'DELETE']:
        check_request(host, method, root+'items/example', True)
    check_request(host, 'POST', '/v1/workspaces/other/items', False)
    for suffix in ['git/updateFromGit', 'roleAssignments', '../other/items']:
        check_request(host, 'POST', root+suffix, False)
check_request(regional, 'GET', path, True)
check_request(regional, 'GET', path+'/result', True)
check_request(regional, 'POST', path, False)
check_request(regional, 'GET', path, False, 80)
check_request(regional+'.invalid', 'GET', path, False)
try:
    requests.Session().send()
except ConnectionError:
    pass
class Workspace:
    repository_items = {"Lakehouse": ["transform"], "Notebook": ["orders"]}
fabric_cicd.publish_all_items(Workspace(), item_name_exclude_regex="^generated$")
`);
    const events = { signal: new AbortController().signal, log: (message: string) => seen.push(message), save: () => {} };
    const seen: string[] = [];
    const action = { op: "publish_all_items.py", step: { name: "Publish", level: "apply" }, source: { env: {
      WORKSPACE_ID: "$(WORKSPACE_ID)", ACCESS_TOKEN: "$(ACCESS_TOKEN)", FABRIC_CICD_ENVIRONMENT: "dev",
      FABRIC_REPOSITORY_DIRECTORY: "$(Build.SourcesDirectory)/$(Build.Repository.Name)",
    } }, script, args: [] } as unknown as Action;
    await executePython(process.env, "python", job, action, events as any, { id: job.vars.WORKSPACE_ID, getConnectionBindings: () => ({}), token: async () => "test-token" } as any);
    expect(seen.join("\n")).toContain("^generated$");
    expect(seen.join("\n")).toMatch(/transform/);
    expect(seen.join("\n")).toMatch(/DPEK: preserving skipped Lakehouse item/);
    expect(seen.join("\n")).toContain("HTTP failure: ConnectionError -> TimeoutError");
    expect(seen.join("\n")).toContain("PermissionError: Write outside the verified feature workspace");
    expect(seen.join("\n")).not.toMatch(/private-value|private\.invalid/);
  });
  it("keeps an explicitly skipped Lakehouse out of ID requirements and publication bindings", async () => {
    const { job } = basic();
    const workspaceId = randomUUID();
    const calls: string[] = [];
    const workspace = Object.assign(Object.create(Workspace.prototype), {
      id: workspaceId, skipLakehouses: new Set(["transform"]), required: new Set(["SQL_LH_CONNECTION_TRANSFORM_ID", "LH_TRANSFORM_SQL_ENDPOINT_ID"]),
      connectionIds: { SQL_LH_CONNECTION_TRANSFORM_ID: "must-not-bind" },
      client: { list: async (path: string) => { calls.push(path); return []; } },
    });
    await workspace.verifyIds({ WORKSPACE_ID: workspaceId });
    expect(calls).toEqual([`/workspaces/${workspaceId}/items`, `/workspaces/${workspaceId}/folders`]);
    expect(workspace.getConnectionBindings()).toEqual({});

    job.skipLakehouses = ["transform"];
    const vars: Vars = { WORKSPACE_ID: workspaceId };
    outputs(job, action("get_fabric_ids.py"), [variable("LH_TRANSFORM_ID", randomUUID()), variable("SQL_LH_CONNECTION_TRANSFORM_ID", randomUUID())], vars, {});
    expect(vars).not.toHaveProperty("LH_TRANSFORM_ID");
    expect(vars).not.toHaveProperty("LAKEHOUSE_TRANSFORM_ID");
    expect(vars).not.toHaveProperty("SQL_LH_CONNECTION_TRANSFORM_ID");

    job.sources = job.dir;
    job.consumer.dir = join(job.sources, "test-repo");
    mkdirSync(job.consumer.dir, { recursive: true });
    job.vars = { ...job.vars, "Build.Repository.Name": "test-repo", "Build.SourcesDirectory": job.sources, WORKSPACE_ID: workspaceId };
    const publishAction = { op: "publish_all_items.py", args: [], step: { name: "Publish", level: "apply" }, source: { env: {
      WORKSPACE_ID: "$(WORKSPACE_ID)", ACCESS_TOKEN: "$(ACCESS_TOKEN)", FABRIC_CICD_ENVIRONMENT: "dev",
      FABRIC_REPOSITORY_DIRECTORY: "$(Build.SourcesDirectory)/$(Build.Repository.Name)",
    } } } as unknown as Action;
    const bound = bind(job, publishAction, job.vars);
    expect(bound.env.DPEK_LOCAL_SKIP_LAKEHOUSES).toBe("transform");
  });
  it("pins one snapshot wheel and rejects wrong package, changed bytes and changed provenance", () => {
    const { job } = basic();
    const libs = join(job.consumer.dir, "utils", "example.Environment", "Libraries", "CustomLibraries");
    mkdirSync(libs, { recursive: true });
    expect(() => stageSnapshotWheel(job, "example", "example-lib")).toThrow(/found 0/);
    const filename = "example_lib-1.2.3-py3-none-any.whl";
    execFileSync("python", ["-I", "-S", "-c", `import sys,zipfile
with zipfile.ZipFile(sys.argv[1],'w') as z:
    z.writestr('example_lib-1.2.3.dist-info/METADATA','Name: example-lib\\nVersion: 1.2.3\\n')`, join(libs, filename)]);
    expect(() => stageSnapshotWheel(job, "example", "other")).toThrow(/pure Python/);
    const wheel = job.wheel = stageSnapshotWheel(job, "example", "example-lib");
    expect(verifySnapshotWheel(job).version).toBe("1.2.3");
    write(wheel.dir, "deployment-provenance.json", "{}");
    expect(() => verifySnapshotWheel(job)).toThrow(/changed/);
    write(wheel.dir, "deployment-provenance.json", wheel.provenance);
    write(wheel.dir, filename, "not the same bytes");
    expect(() => verifySnapshotWheel(job)).toThrow(/changed/);
  });

  it("refuses initial publication for absent or unfinished marker output", () => {
    const { job, vars } = basic();
    const check = action("manage_initial_deployment_marker.py");
    expect(() => outputs(job, check, [], vars, {})).toThrow(/incomplete/);
    expect(() => outputs(job, check, [variable("INITIAL_DEPLOYMENT_DONE", "FALSE", true)], vars, {})).toThrow(/incomplete/);
    expect(() => outputs(job, check, [variable("INITIAL_DEPLOYMENT_DONE", "TRUE", true)], vars, {})).not.toThrow();
  });
  it("binds SQL connections to the exact feature and verifies endpoint ownership", async () => {
    expect(resolveConnectionNames("SQL_LH_CONNECTION_RAW_ID", "repo", "feature/one.two")).toEqual(["sql_lh_conn_repo_one-two_raw"]);
    expect(resolveConnectionNames("NOTEBOOK_CONNECTION_ID", "repo")).toEqual(["notebook_connection_repo_test", "notebook_conn_repo_test"]);
    const id = randomUUID(), lh = randomUUID(), endpoint = randomUUID();
    const ws = Object.assign(Object.create(Workspace.prototype), { id, required: new Set(["LH_RAW_SQL_ENDPOINT_ID"]), connectionIds: {},
      client: { list: async (path: string) => path.endsWith("/lakehouses")
        ? [{ displayName: "raw", id: lh, properties: { sqlEndpointProperties: { id: endpoint } } }]
        : [{ displayName: "raw", type: "Lakehouse", id: lh }] } });
    const vars = { WORKSPACE_ID: id, LH_RAW_ID: lh, LH_RAW_SQL_ENDPOINT_ID: endpoint };
    await ws.verifyIds(vars);
    await expect(ws.verifyIds({ ...vars, LH_RAW_SQL_ENDPOINT_ID: randomUUID() })).rejects.toThrow(/LH_RAW_SQL_ENDPOINT_ID/);
  });
  it("plans the verified Copy Job input before discovery and requires the source lakehouse output afterwards", async () => {
    const job = { sources: tmp(), vars: {} } as Job;
    const lookup = { ...action("get_fabric_ids.py"), args: [], source: { env: { COPY_JOB_CONNECTION_ID: "$(COPY_JOB_CONNECTION_ID)" } } } as Action;
    const ddl = { ...action("create_guid_map_connections.py"), args: [], source: { env: { LH_SOURCE_ID: "$(LH_SOURCE_ID)" } } } as Action;
    const plan = { issues: [] } as any;
    checkBindings(job, plan, [lookup, ddl]);
    expect(plan.issues).toEqual([]);
    expect(job.vars).toEqual({});
    expect(() => bind(job, lookup, {})).toThrow(/COPY_JOB_CONNECTION_ID/);
    const id = randomUUID();
    const vars: Vars = { WORKSPACE_ID: randomUUID() };
    outputs(job, lookup, [variable("LH_SOURCE_ID", id)], vars, {});
    const ws = Object.assign(Object.create(Workspace.prototype), { id: vars.WORKSPACE_ID, required: new Set(["LH_SOURCE_ID"]), connectionIds: {},
      client: { list: async () => [{ displayName: "source", type: "Lakehouse", id }] } });
    await ws.verifyIds(vars);
    await expect(ws.verifyIds({ ...vars, LH_SOURCE_ID: randomUUID() })).rejects.toThrow(/LH_SOURCE_ID/);
  });

  it("binds only reviewed job paths and discovered folders to their consumers", () => {
    const { job, vars } = basic();
    job.sources = job.dir;
    job.central = { dir: join(job.dir, "shared") } as Job["central"];
    job.parameters = { eventhub_env: "dev" };
    write(job.dir, "shared/pipeline_templates/empty_pipeline.json", "{}");
    const inputs = { ...vars, "Build.SourcesDirectory": job.dir, "detect.configListPath": "",
      PIPELINES_FOLDER_ID: randomUUID(), NOTEBOOKS_FOLDER_ID: randomUUID() };
    const variables = { FABRIC_PIPELINE_TEMPLATE: "$(Build.SourcesDirectory)/shared/pipeline_templates/empty_pipeline.json",
      DBT_TEMPLATE_REPOSITORY_DIRECTORY: "$(Build.SourcesDirectory)/parent", SQL_ACCESS_TOKEN: "must-not-pass" };
    const create = { op: "create", step: { level: "apply" }, source: { variables, env: {
      WORKSPACE_ID: "$(WORKSPACE_ID)", ACCESS_TOKEN: "$(ACCESS_TOKEN)" } },
      args: ["create", "--config-list", "$(detect.configListPath)", "--eventhub-namespace", "$(EVENTHUB-NAMESPACE-dev)", "--eventhub-name", "$(EVENTHUB-NAME-dev)"] } as unknown as Action;
    expect(bind(job, create, inputs).env).toEqual({ WORKSPACE_ID: vars.WORKSPACE_ID,
      FABRIC_PIPELINE_TEMPLATE: join(job.central.dir, "pipeline_templates", "empty_pipeline.json"),
      PIPELINES_FOLDER_ID: inputs.PIPELINES_FOLDER_ID, NOTEBOOKS_FOLDER_ID: inputs.NOTEBOOKS_FOLDER_ID });
    variables.FABRIC_PIPELINE_TEMPLATE = "$(Build.SourcesDirectory)/client/other.json";
    expect(() => bind(job, create, inputs)).toThrow(/outside/);
    delete create.source.variables!.FABRIC_PIPELINE_TEMPLATE;
    expect(() => bind(job, create, inputs)).toThrow(/FABRIC_PIPELINE_TEMPLATE/);
    const sync = { op: "sync_dbt_package.py", step: { level: "local" }, source: { variables, env: {} }, args: [job.consumer.dir] } as unknown as Action;
    expect(bind(job, sync, inputs).env).toEqual({});
    job.parent = { dir: join(job.dir, "parent") } as Job["parent"];
    mkdirSync(job.parent!.dir);
    const withParent = { ...inputs, HAS_PARENT_REPOSITORY: "TRUE" };
    expect(bind(job, sync, withParent).env).toEqual({ DBT_TEMPLATE_REPOSITORY_DIRECTORY: job.parent!.dir, HAS_PARENT_REPOSITORY: "TRUE" });
    variables.DBT_TEMPLATE_REPOSITORY_DIRECTORY = job.consumer.dir;
    expect(() => bind(job, sync, withParent)).toThrow(/pinned parent/);
  });

  it("allows only canonical central or pinned dependency import roots", () => {
    const dir = tmp();
    const sources = join(dir, "s");
    const central = join(sources, "central");
    const dependency = join(sources, "dependency");
    const consumer = join(sources, "repo");
    mkdirSync(central, { recursive: true });
    mkdirSync(dependency, { recursive: true });
    mkdirSync(consumer, { recursive: true });
    const job = { dir, sources, central: { dir: central }, dependencies: { helper: dependency }, consumer: { dir: consumer }, vars: {} } as Job;
    const run = (path: string) => bind(job, { op: "get_fabric_ids.py", step: { name: "IDs", level: "read" },
      source: { env: { PYTHONPATH: path } } as any, args: [] } as Action, {});
    expect(run(central).env.PYTHONPATH).toBe(central);
    expect(run(dependency.replaceAll("\\", "/")).env.PYTHONPATH).toBe(dependency);
    expect(() => run(consumer)).toThrow(/Invalid helper import path/);
    expect(() => run(central + (process.platform === "win32" ? ";" : ":") + dependency)).toThrow();
    expect(() => run(join(sources, "missing"))).toThrow();
    const linked = join(sources, "linked");
    symlinkSync(dependency, linked, process.platform === "win32" ? "junction" : "dir");
    expect(() => run(linked)).toThrow(/symbolic link/i);
  });

  it("matches the pinned central connection names and supplies only verified workspace IDs", () => {
    expect(resolveConnectionNames("PIPELINE_CONN_ID", "test-repo")).toEqual([
      "pipeline_conn_test-repo_test", "pipeline_connection_test-repo_test",
    ]);
    expect(resolveConnectionNames("COPY_JOB_CONNECTION_ID", "test-repo")).toEqual(["copyjob_conn_test-repo_test"]);
    expect(resolveConnectionNames("DBT_CONN_ID", "test-repo")).toEqual(["dbt_conn_test-repo_test", "dbt_connection_test-repo_test"]);

    const workspace = Object.create(Workspace.prototype) as any;
    workspace.connectionIds = { PIPELINE_CONN_ID: "pipeline-id", COPY_JOB_CONNECTION_ID: "copy-id", DBT_CONN_ID: "dbt-id" };
    expect(() => workspace.getConnectionBindings()).toThrow(/Verify the selected workspace/);
    workspace.id = randomUUID();
    expect(workspace.getConnectionBindings()).toEqual({
      PIPELINE_CONN_ID: "pipeline-id", PIPELINE_CONNECTION_ID: "pipeline-id", COPY_JOB_CONNECTION_ID: "copy-id",
      DBT_CONN_ID: "dbt-id", DBT_CONNECTION_ID: "dbt-id",
    });
    expect(workspace.getConnectionBindings()).not.toBe(workspace.getConnectionBindings());
  });
});

describe("process logs and diagnostics", () => {
  it("handles mixed-case VSO output and escaped multiline values, preserving a failed result even after success", async () => {
    const { run, seen } = basic();
    const log = readLog("##vso[task.setVariable isOutput=TRUE;variable=map;isSecret=TrUe;]a%0Ab%0dc%AZP250A\r\n");
    expect(log.variables).toEqual([variable("map", "a\nb\rc%0A", true, true)]);
    expect(maskCommandLine("  ##VSO[TASK.SETSECRET]private")).toBe("  ##VSO[TASK.SETSECRET]***");
    const marker = "demo" + randomUUID();
    await expect(run(`const marker=${JSON.stringify(marker)};
      process.stdout.write("##vso[task.set");
      process.stdout.write("variable issecret=true;variable=hidden]"+marker+"A\\r\\n");
      console.log("prefix ##VSO[TASK.SETSECRET]"+marker+"B");
      console.log("repeat "+marker+"A and "+marker+"B");
      console.log("##vso[task.complete result=Failed;]");
      console.log("##vso[task.complete result=Succeeded;]");`)).rejects.toThrow(/exit 0/);
    expect(seen.join(" ")).not.toContain(marker);
    expect(seen.join(" ")).toContain("repeat *** and ***");
  });
  it("reports a useful failing location and masks repeated service secrets in stderr and error messages", async () => {
    const { run, job, step, seen } = basic();
    write(job.consumer.dir, "input.yaml", "one\ntwo\n");
    const marker = "synthetic" + randomUUID();
    const error = await run(`console.log("##vso[task.setsecret]${marker}");
      console.log("##vso[task.logissue type=error]input.yaml:2 invalid value ${marker}");
      console.error("script failed");
      process.exitCode = 3;`).catch(e => String(e.message));
    expect(error).toContain("input.yaml:2");
    expect(step.diagnostic).toMatchObject({ line: 2, path: join(job.consumer.dir, "input.yaml") });
    expect(JSON.stringify({ seen, error, step })).not.toContain(marker);
  });
  it("keeps a warning on stderr distinct from a failed process without output", async () => {
    const { run, seen } = basic();
    const log = await run('console.error("##vso[task.logissue type=warning]check version");');
    expect(log.issues[0]?.type).toBe("warning");
    expect(seen.join(" ")).toContain("version");
    await expect(run("process.exitCode = 7;")).rejects.toThrow(/exit 7.*no diagnostic/);
  });
});

describe("DDL payload and Livy receipts", () => {
  it("accepts only generated payloads for distinct verified targets and non-empty statements", () => {
    const { job, vars } = basic();
    const payload = { lakehouseId: randomUUID(), ddlOperations: [{ operationType: "create", statements: ["create table example (a int)"] }] };
    vars.LAKEHOUSE_RAW_ID = payload.lakehouseId;
    expect(() => verifyArtifacts(job, vars)).toThrow(/missing/);
    const make = (name = "ddl_raw.json") => write(artifactDir(job), name, JSON.stringify(payload));
    make();
    expect(verifyArtifacts(job, vars)).toBe(1);
    payload.ddlOperations[0].statements = [" "];
    make();
    expect(() => verifyArtifacts(job, vars)).toThrow(/operation/);
    payload.ddlOperations[0].statements = ["statement"];
    make();
    make("ddl_stale.json");
    expect(() => verifyArtifacts(job, vars)).toThrow(/target/);
    payload.lakehouseId = randomUUID();
    make("ddl_stale.json");
    expect(() => verifyArtifacts(job, vars)).toThrow(/target/);
    vars.LAKEHOUSE_OUTPUT_ID = payload.lakehouseId;
    expect(verifyArtifacts(job, vars)).toBe(2);
    vars.LH_ORCHESTRATION_ID = payload.lakehouseId = "";
    make("ddl_empty.json");
    expect(() => verifyArtifacts(job, vars)).toThrow(/target/);
  });
  it("matches the completion to the submitted batch and lakehouse, checking every success exactly once", () => {
    const submitted = "Submitted DDL batch: lakehouse=example batch_id=17 state=starting";
    const done = "DDL batch completed: lakehouse=example batch_id=17 state=success";
    const verify = (rows: string[], n = 1) => {
      const tracker = new Batches();
      rows.forEach(v => tracker.track(v));
      tracker.verify(n);
    };
    verify([submitted, done]);
    verify([], 0);
    for (const bad of [[], [submitted], [done, submitted], [submitted, submitted, done], [submitted, done, done],
      [submitted, done.replace("17", "19")], [submitted, done.replace("example", "other")],
      ...["running", "failed", "cancelled", "timeout", "unknown"].map(state => [submitted, done.replace("success", state)])])
      expect(() => verify(bad)).toThrow(/Livy/);
  });
});
