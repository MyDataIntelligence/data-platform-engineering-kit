import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tmp, write } from "./helpers.js";
import { artifactDir, checkSize, mergeCheck, outputs, parseMap } from "../src/lib/deploy/bindings.js";
import { inside, type Step } from "../src/lib/deploy/model.js";
import { environmentName, type Action, type Op } from "../src/lib/deploy/operations.js";
import { type Job, type Vars } from "../src/lib/deploy/pipeline.js";
import { Batches, checkedPython, verifyArtifacts } from "../src/lib/deploy/python.js";
import { cacheKey, runtime, systemEnv } from "../src/lib/deploy/runtime.js";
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
  return { dir, job, vars, step, seen, run };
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
    expect(() => inside(dir, "..", "outside")).toThrow();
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
