import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, write, type Route } from "./helpers.js";

const workspace = "11111111-1111-1111-1111-111111111111";
const name = "DEV-test-project";
const team = `version: 1
repositories:
  - name: test-repo
    defaultTarget: main
fabric:
  branchWorkspacePrefixes: [team data]
  workspaces:
    - { name: ${name}, id: ${workspace}, environment: dev }
`;
const workspaceArgs = ["--workspace", name];
const lakehouseArgs = [...workspaceArgs, "--lakehouse", "lh_test"];
const get = (match: RegExp, body: unknown): Route => ({ match, respond: () => ({ body }) });
const unavailable = (match: RegExp, method = "GET"): Route => ({
  method, match, respond: () => ({ status: 403, body: { errorCode: "Forbidden", message: "Synthetic policy refusal" } }),
});
const items = get(new RegExp(`/workspaces/${workspace}/items$`), { value: [
  { id: "nb-1", displayName: "nb_test", type: "Notebook" },
  { id: "lh-1", displayName: "lh_test", type: "Lakehouse" },
  { id: "vl-1", displayName: "vl_test", type: "VariableLibrary" },
  { id: "udf-1", displayName: "udf_test", type: "UserDataFunction" },
] });

function world(routes: Route[] = []) {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", team);
  const f = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(dir, f.fn);
  const home = ctx.env.DPEK_CONFIG_HOME!;
  Object.assign(ctx.env, { HOME: home, USERPROFILE: home, AZURE_CONFIG_DIR: join(home, "az"),
    DPEK_COMMON_ROOTS: dir, DPEK_FABRIC_TOKEN: "synthetic-fabric", DPEK_ONELAKE_TOKEN: "synthetic-onelake",
    DPEK_POWERBI_TOKEN: "synthetic-powerbi", DPEK_POLL_MS: "0" });
  ctx.exec = () => { throw Error("Unexpected authentication subprocess"); };
  ctx.now = () => Date.parse("2026-03-01T12:00:00Z");
  const run = async (...argv: string[]) => {
    lines.length = errs.length = 0;
    const code = await main(["fabric", ...argv], ctx);
    return { code, out: lines.join("\n"), error: errs.join("\n") };
  };
  return { dir, home, run, calls: f.calls, requests: () => f.calls.map(c => `${c.method} ${new URL(c.url).pathname}`) };
}

it("plan reports a missing comparison target without submitting any Fabric request", async () => {
  const w = world();
  expect(await w.run("plan", "--target", "missing-target", "--json")).toMatchObject({
    code: 1, out: "", error: expect.stringContaining("target branch 'missing-target' not found"),
  });
  expect(w.calls).toEqual([]);
});

const api = `/v1/workspaces/${workspace}`;
it.each([
  { args: ["status", ...workspaceArgs, "--item", "nb_test", "--job", "job-1"],
    path: `${api}/items/nb-1/jobs/instances/job-1` },
  { args: ["job", "cancel", ...workspaceArgs, "--item", "nb_test", "--job", "job-1"],
    path: `${api}/items/nb-1/jobs/instances/job-1/cancel`, method: "POST" },
  { args: ["lakehouse", "tables", ...lakehouseArgs], path: `${api}/lakehouses/lh-1/tables` },
  { args: ["shortcuts", ...lakehouseArgs], path: `${api}/items/lh-1/shortcuts` },
  { args: ["variables", ...workspaceArgs, "--item", "vl_test"], path: `${api}/items/vl-1/getDefinition`, method: "POST" },
  { args: ["udf", "invoke", ...workspaceArgs, "--item", "udf_test", "--function", "check"],
    path: `${api}/userDataFunctions/udf-1/functions/check/invoke`, method: "POST" },
])("$args[0] keeps a refusal visible and sends no fallback request", async ({ args, path, method = "GET" }) => {
  const w = world([items, unavailable(new RegExp(`${path}$`), method)]);
  expect(await w.run(...args, "--json")).toMatchObject({
    code: 1, out: "", error: expect.stringContaining("Synthetic policy refusal"),
  });
  expect(w.requests()).toEqual([`GET ${api}/items`, `${method} ${path}`]);
});

it.each(["capacities", "connections", "gateways", "branch-workspace"])("%s distinguishes an unreadable list from a genuine empty list", async sub => {
  const path = sub === "branch-workspace" ? "/workspaces" : `/${sub}`;
  const args = sub === "branch-workspace" ? [sub, "--branch", "feature/7-receipt"] : [sub];
  const w = world([unavailable(new RegExp(`${path}$`))]);
  expect(await w.run(...args, "--json")).toMatchObject({
    code: 1, out: "", error: expect.stringContaining("Synthetic policy refusal"),
  });
  expect(w.requests()).toEqual([`GET /v1${path}`]);
});

it("sql-endpoint refresh identifies the failed table and makes no follow-up write", async () => {
  const w = world([
    items, get(/\/lakehouses\/lh-1$/, { properties: { sqlEndpointProperties: { id: "sql-1" } } }),
    { method: "POST", match: /\/sqlEndpoints\/sql-1\/refreshMetadata$/, respond: () => ({ body: {
      value: [{ tableName: "orders", status: "Failed", error: { message: "Metadata lock" } }, { tableName: "dates", status: "Success" }],
    } }) },
  ]);
  const result = await w.run("sql-endpoint", "refresh", ...lakehouseArgs, "--json");
  expect(result).toMatchObject({ code: 1, error: expect.stringContaining("1 table(s) failed to sync") });
  expect(JSON.parse(result.out).result).toMatchObject({ tables: 2, failed: ["orders: Metadata lock"] });
  expect(w.requests()).toEqual([
    `GET ${api}/items`, `GET ${api}/lakehouses/lh-1`, `POST ${api}/sqlEndpoints/sql-1/refreshMetadata`,
  ]);
});

it("cicd names malformed local YAML in the report, and rejects an incomplete request without any Fabric call", async () => {
  const w = world();
  write(w.dir, "parameter.yml", "invalid: [");
  const result = await w.run("cicd", "--json");
  expect(result.code, result.error).toBe(0);
  expect(JSON.parse(result.out).repo.parameterFiles).toEqual([{ file: "parameter.yml", sections: ["(not valid YAML)"] }]);
  expect(await w.run("cicd", "--need")).toMatchObject({ code: 1, error: expect.stringContaining("--need") });
  expect(w.calls).toEqual([]);
});

it("created cleanup retains the failed entry for inspection without retrying its deletion", async () => {
  const w = world([unavailable(/\/connections\/conn-1$/, "DELETE")]);
  const seed = [{ kind: "connection", name: "test-connection", id: "conn-1", when: "2026-03-01T09:00:00.000Z" }];
  write(w.home, "fabric-created.json", JSON.stringify(seed));
  const result = await w.run("created", "--cleanup", "--json");
  expect(result).toMatchObject({ code: 1, error: expect.stringContaining("they stay on the note") });
  expect(JSON.parse(result.out).result).toEqual({
    removed: [], kept: [], failed: [expect.stringContaining("Synthetic policy refusal")],
  });
  expect(JSON.parse(readFileSync(join(w.home, "fabric-created.json"), "utf8"))).toEqual(seed);
  expect(w.requests()).toEqual(["DELETE /v1/connections/conn-1"]);
});
