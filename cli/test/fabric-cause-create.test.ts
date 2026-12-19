import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { driverCellFailure, expandFailure, failureLines, isDriverNoise, statementFailure } from "../src/lib/fabric-cause.js";
import { pysparkDeleteRefusals } from "../src/lib/fabric-diag.js";
import { storyOfBranch } from "../src/lib/fabric-created.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";

// The real cause of a failed notebook first (never driver noise), the Livy fallback labelled, and nothing created in Fabric unasked.

const WS = "11111111-1111-1111-1111-111111111111";
const ACC = "33333333-3333-3333-3333-333333333333";
const NEW_WS = "44444444-4444-4444-4444-444444444444";
const TEAM = `version: 1
repositories:
  - name: test-repo
    defaultTarget: main
fabric:
  workspaces:
    - { name: DEV-test-project, id: ${WS}, environment: dev }
    - { name: ACC-test-project, id: ${ACC}, environment: acc }
`;
const ENV = { DPEK_LIVY_KEEP_WARM_SECONDS: "0", DPEK_FABRIC_TOKEN: "ft", DPEK_SQL_TOKEN: "sqltok", DPEK_POLL_MS: "0" };
const AGENT = { OPENCODE: "1" };

function repo(): string {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", TEAM);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "team"]);
  return dir;
}
async function go(routes: Route[], args: string[], o: { env?: Record<string, string>; setup?: (c: any) => void; dir?: string } = {}) {
  const f = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(o.dir ?? repo(), f.fn);
  ctx.env = { ...ctx.env, ...ENV, ...(o.env ?? {}) };
  o.setup?.(ctx);
  const code = await main(["fabric", ...args], ctx);
  return { code, out: lines.join("\n"), errs, calls: f.calls, env: ctx.env };
}
const get = (re: RegExp, body: unknown): Route => ({ match: re, respond: () => ({ body }) });
const send = (method: string, re: RegExp, body: unknown = {}): Route => ({ method, match: re, respond: () => ({ body }) });
const text = (re: RegExp, t: string): Route => ({ match: re, respond: () => ({ text: t }) });
const writes = (calls: { method: string }[]) => calls.filter((c) => c.method !== "GET");

const ITEMS = [
  { id: "nb-1", displayName: "nb_load", type: "Notebook" },
  { id: "lh-1", displayName: "lh_test", type: "Lakehouse" },
];
const items = get(new RegExp(`/workspaces/${WS}/items$`), { value: ITEMS });
const itemsOfType = (type: string): Route => get(new RegExp(`/workspaces/${WS}/items\\?type=${type}$`), { value: ITEMS.filter((i) => i.type === type) });

// ---- item 7: the failed cell's exception first -------------------------------------------------------------------------

const failedJob = { id: "jf", status: "Failed", jobType: "RunNotebook", invokeType: "Manual", startTimeUtc: "2026-03-01T09:00:00", endTimeUtc: "2026-03-01T09:00:08", failureReason: { errorCode: "System_Cancelled_Session_Statements_Failed", message: "System cancelled the Spark session due to statement execution failures" } };
// what a driver log holds when the notebook failed before any of its own code ran: only the driver's own noise
const NOISE_STDOUT = '2026-03-01T09:00:01.042990476Z main ERROR RollingFile contains an invalid element or attribute "ScrubberList"\n2026-03-01T09:00:01.05Z main ERROR Unable to locate appender "RollingFile" for logger config "root"';
const NOISE_STDERR = "2026-03-01 09:00:02,100 ERROR TridentTokenLibrary [main]: Unable to read trident context file\n2026-03-01 09:00:02,200 INFO TokenLibraryInternal [main]: token cache miss\n2026-03-01 09:00:07,000 ERROR SessionState [main]: Internal error CALLER_TJS_SESSIONSTATEINVALID_NONRETRIABLE.";
const STATEMENTS = {
  statements: [
    { id: 0, code: "x = 1", state: "available", output: { status: "ok", execution_count: 1 } },
    { id: 1, code: "# install the package\n%pip install some-package==0.1.4\nimport some_package", state: "available", output: { status: "error", execution_count: 2, ename: "MagicUsageError", evalue: "%pip magic command is disabled. Find more details in the library management docs", traceback: [] } },
    { id: 2, code: "print(1)", state: "cancelled", output: null },
  ],
};
const statementsRoute = get(/notebooks\/nb-1\/livyapi\/versions\/2023-12-01\/sessions\/LS\/statements$/, STATEMENTS);
const runRoutes = (withStatements: boolean): Route[] => [
  items,
  get(/items\/nb-1\/jobs\/instances$/, { value: [failedJob, { id: "ok1", status: "Completed", startTimeUtc: "2026-03-01T08:00:00" }] }),
  get(/items\/nb-1\/jobs\/instances\/jf$/, failedJob),
  get(/notebooks\/nb-1\/livySessions$/, { value: [{ livyId: "LS", jobInstanceId: "jf", sparkApplicationId: "app_1", state: "Failed" }] }),
  ...(withStatements ? [statementsRoute] : []),
  text(/applications\/none\/logs\?type=livy$/, "26/03/01 09:00:00 INFO Client: Submitting application"),
  text(/applications\/app_1\/logs\?type=driver&fileName=stderr$/, NOISE_STDERR),
  text(/applications\/app_1\/logs\?type=driver&fileName=stdout$/, NOISE_STDOUT),
];
const CELL = "cell 2: MagicUsageError: %pip magic command is disabled. Find more details in the library management docs";
const SOURCE = "  source: %pip install some-package==0.1.4";
const NOT_FOUND = "no exception found in the logs dpek can read: the cause is in the notebook run's cell output; open: https://app.fabric.microsoft.com/workloads/de-ds/sparkmonitor/nb-1/LS?experience=data-engineering";
const W = ["--workspace", "DEV-test-project"];

describe("a failed notebook: the failed cell's exception first", () => {
  it("fabric logs --job: the statement output's exception and its source line first, Fabric's generic reason expanded, no driver noise", async () => {
    const r = await go(runRoutes(true), ["logs", ...W, "--item", "nb_load", "--job", "jf"]);
    expect(r.code).toBe(0);
    const lines = r.out.split("\n");
    expect(lines[0]).toBe(CELL);
    expect(lines[1]).toBe(SOURCE);
    expect(lines[2]).toContain("Notebook nb_load in DEV-test-project (dev), job jf: Failed");
    expect(r.out).toContain("failure: System_Cancelled_Session_Statements_Failed: System cancelled the Spark session due to statement execution failures (first failed statement: MagicUsageError: %pip magic command is disabled.");
    expect(r.out).not.toContain("RollingFile");
    expect(r.out).not.toContain("trident context");
    const j = JSON.parse((await go(runRoutes(true), ["logs", ...W, "--item", "nb_load", "--job", "jf", "--json"])).out).result;
    expect(j.digest.cell).toMatchObject({ cell: 2, ename: "MagicUsageError", code: "%pip install some-package==0.1.4", from: "statement output" });
  });

  it("only driver noise in the logs: says so with the link to the run, never a noise line as the cause", async () => {
    const r = await go(runRoutes(false), ["logs", ...W, "--item", "nb_load", "--job", "jf"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(NOT_FOUND);
    expect(r.out).not.toContain("last lines of the run");
    expect(r.out).not.toContain("error excerpt");
    expect(r.out).not.toContain("ScrubberList");
    expect(r.out).not.toContain("CALLER_TJS_SESSIONSTATEINVALID");
    expect(r.out).not.toContain("likely cause");
    // the whole log is still there for whoever wants it
    const all = await go(runRoutes(false), ["logs", ...W, "--item", "nb_load", "--job", "jf", "--search", "ScrubberList"]);
    expect(all.out).toContain("ScrubberList");
  });

  it("fabric failures: the exception is the first line, the chain names the cell; with only noise the first line says where the cause is", async () => {
    const r = await go(runRoutes(true), ["failures", ...W, "--item", "nb_load"], { setup: (c) => (c.env.DPEK_HOME = tmp()) });
    expect(r.code).toBe(0);
    expect(r.out.split("\n").slice(0, 3)).toEqual([CELL, SOURCE, "  of: Notebook nb_load, job jf (the newest failure)"]);
    expect(r.out).toContain("1 failed and 0 active run(s)");
    expect(r.out).toContain("statement execution failures (first failed statement: MagicUsageError");
    expect(r.out).toContain(`spark session nb_load (LS, Failed): ${CELL} (source: %pip install some-package==0.1.4)`);
    // the statement output answered: the large driver log is not downloaded
    expect(r.calls.some((c) => /type=driver/.test(c.url))).toBe(false);
    const none = await go(runRoutes(false), ["failures", ...W, "--item", "nb_load"], { setup: (c) => (c.env.DPEK_HOME = tmp()) });
    expect(none.out.split("\n")[0]).toBe(NOT_FOUND);
    expect(none.out).not.toContain("ScrubberList");
    expect(none.out).not.toContain("trident context");
    expect(none.out).not.toContain("likely cause");
  });

  it("fabric jobs: the newest run failed, so its exception comes first; a green newest run adds nothing", async () => {
    const r = await go(runRoutes(true), ["jobs", ...W, "--item", "nb_load"]);
    const lines = r.out.split("\n");
    expect(lines.slice(0, 2)).toEqual([CELL, SOURCE]);
    expect(lines[2]).toContain("of: job jf (the newest run); more: dpek fabric logs --workspace DEV-test-project --item nb_load --job jf");
    expect(lines[3]).toBe("2 of 2 job(s) of Notebook nb_load in DEV-test-project (dev)");
    const green = [items, get(/items\/nb-1\/jobs\/instances$/, { value: [{ id: "ok1", status: "Completed", startTimeUtc: "2026-03-01T10:00:00" }, { ...failedJob, startTimeUtc: "2026-03-01T07:00:00" }] })];
    const g = await go(green, ["jobs", ...W, "--item", "nb_load"]);
    expect(g.out.split("\n")[0]).toBe("2 of 2 job(s) of Notebook nb_load in DEV-test-project (dev)");
    expect(g.calls.some((c) => /livySessions/.test(c.url))).toBe(false);
  });

  it("fabric run --wait: the end result starts with the exception", async () => {
    const start: Route = { method: "POST", match: /items\/nb-1\/jobs\/instances\?jobType=RunNotebook$/, respond: () => ({ status: 202, headers: { location: `https://api.fabric.microsoft.com/v1/workspaces/${WS}/items/nb-1/jobs/instances/jf` } }) };
    const r = await go([start, ...runRoutes(true)], ["run", ...W, "--item", "nb_load", "--wait"]);
    expect(r.code).toBe(1);
    const lines = r.out.split("\n");
    expect(lines[0]).toContain("started Notebook nb_load");
    expect(lines.slice(1, 3)).toEqual([CELL, SOURCE]);
    expect(r.out).toContain("job jf: Failed (nb_load)");
  });

  it("the pure pieces: noise, statements, tracebacks, the expanded reason", () => {
    for (const l of [...NOISE_STDOUT.split("\n"), ...NOISE_STDERR.split("\n")]) expect(isDriverNoise(l), l).toBe(true);
    for (const l of ["ValueError: bad input", "Traceback (most recent call last):", "2026-03-01 ERROR Executor: Exception in task 0.0", "AnalysisException: Table or view not found: t"]) expect(isDriverNoise(l), l).toBe(false);
    expect(statementFailure([])).toBeUndefined();
    expect(statementFailure([{ id: 0, output: { status: "ok" } }])).toBeUndefined();
    // the traceback names the cell and the line: the source line is that line of the statement's code
    const f = statementFailure([{ id: 7, code: "a = 1\nb = a / 0\nprint(b)", output: { status: "error", ename: "ZeroDivisionError", evalue: "division by zero", traceback: ["Cell In[4], line 2\n", "----> 2 b = a / 0\n"] } }])!;
    expect(failureLines(f)).toEqual(["cell 4: ZeroDivisionError: division by zero", "  source line 2: b = a / 0"]);
    // no cell number anywhere: the statement id, not a guessed cell
    expect(failureLines(statementFailure([{ id: 3, code: "boom()", output: { status: "error", ename: "NameError", evalue: "name 'boom' is not defined" } }])!)[0]).toBe("statement 3: NameError: name 'boom' is not defined");
    expect(failureLines(driverCellFailure("Cell In[8], line 3\n----> 3 df.select('x')\nAnalysisException: cannot resolve x")!)).toEqual(["cell 8: AnalysisException: cannot resolve x", "  source line 3: df.select('x')"]);
    expect(expandFailure("ActivityFailed: child failed", f)).toBe("ActivityFailed: child failed");
    expect(expandFailure("System cancelled the Spark session due to statement execution failures", undefined)).not.toContain("first failed");
  });
});

// ---- item 8: the Livy fallback is labelled; Python is not SQL -----------------------------------------------------------

describe("read through Livy says so in its first line; pyspark is not SQL", () => {
  const sessionBase = new RegExp(`/workspaces/${WS}/lakehouses/lh-1/livyapi/versions/2023-12-01/sessions`);
  const livy = (data: unknown[][] = [[7]]): Route[] => [
    send("POST", new RegExp(sessionBase.source + "$"), { id: "S1" }),
    get(new RegExp(sessionBase.source + "/S1$"), { state: "idle" }),
    send("POST", new RegExp(sessionBase.source + "/S1/statements$"), { id: 0 }),
    get(new RegExp(sessionBase.source + "/S1/statements/0$"), { state: "available", output: { status: "ok", data: { "application/json": { schema: { fields: [{ name: "n", type: "long" }] }, data } } } }),
    send("DELETE", new RegExp(sessionBase.source + "/S1$")),
  ];
  const lakehouse = get(new RegExp(`/workspaces/${WS}/lakehouses/lh-1$`), { properties: { sqlEndpointProperties: { connectionString: "abc.datawarehouse.fabric.microsoft.com" } } });
  const routes = [items, itemsOfType("Lakehouse"), get(/\/v1\/workspaces$/, { value: [{ id: WS, displayName: "DEV-test-project" }] }), lakehouse, ...livy()];
  const LABEL = 'read through Spark (Livy), not through the SQL endpoint: what the SQL endpoint shows can differ until it has synced (dpek fabric sql-endpoint refresh --workspace "DEV-test-project" --lakehouse "lh_test")';
  const query = ["sql", ...W, "--item", "lh_test", "--query", "select n from t"];
  const unreachable = async () => {
    throw new Error("Failed to connect to abc.datawarehouse.fabric.microsoft.com:1433 in 30000ms");
  };

  it("the fallback (endpoint unreachable) and the remembered route both start with the label; --json carries it as readThrough", async () => {
    const env = { DPEK_CONFIG_HOME: tmp() };
    const first = await go(routes, query, { env, setup: (c) => (c.sql = unreachable) });
    expect(first.code).toBe(0);
    expect(first.out.split("\n")[0]).toBe(LABEL);
    expect(first.out.split("\n")[1]).toContain("SQL endpoint unreachable from this PC, used Livy");
    expect(first.out).toContain("1 row(s) from lh_test [read-only, Spark SQL]");
    // the next call goes straight to Livy (remembered 12 hours): labelled too
    const second = await go(routes, query, { env, setup: (c) => (c.sql = unreachable) });
    expect(second.out.split("\n")[0]).toBe(LABEL);
    expect(second.out.split("\n")[1]).toContain("remembered 12 hours");
    const j = JSON.parse((await go(routes, [...query, "--json"], { env, setup: (c) => (c.sql = unreachable) })).out).result;
    expect(j).toMatchObject({ route: "livy", readThrough: LABEL });
    // several queries: one label for the whole answer
    const many = await go(routes, ["sql", ...W, "--item", "lh_test", "--query", "select n from t", "--query", "select n from u"], { env });
    expect(many.out.split("\n")[0]).toBe(LABEL);
    expect(many.out.split(LABEL).length).toBe(2);
  });

  it("through the SQL endpoint itself there is no label", async () => {
    const r = await go(routes, [...query, "--json"], { env: { DPEK_CONFIG_HOME: tmp() }, setup: (c) => (c.sql = async () => ({ columns: ["n"], rows: [[1]] })) });
    const j = JSON.parse(r.out).result;
    expect(j.route).toBe("endpoint");
    expect(j.readThrough).toBeUndefined();
  });

  it("livy run --code-file x.py is Python: import and show(truncate=False) are not stopped by the SQL guard", async () => {
    const file = join(tmp(), "check.py");
    writeFileSync(file, 'import json\ndata = spark.read.table("t")\ndata.orderBy("n").show(truncate=False)\nclean = data.drop("old_column")\n');
    const r = await go(routes, ["livy", "run", ...W, "--lakehouse", "lh_test", "--code-file", file]);
    expect(r.errs).toEqual([]);
    expect(r.code).toBe(0);
    const stmt = r.calls.find((c) => c.method === "POST" && /statements$/.test(c.url))!;
    expect((stmt.body as { kind: string }).kind).toBe("pyspark");
    expect((stmt.body as { code: string }).code).toContain("show(truncate=False)");
    // the same with --kind pyspark and inline code
    const inline = await go(routes, ["livy", "run", ...W, "--lakehouse", "lh_test", "--kind", "pyspark", "--code", "spark.read.table('t').show(truncate=False)"]);
    expect(inline.code).toBe(0);
  });

  it("the SQL guard stays for SQL, and says how to run Python when the code looks like Python", async () => {
    const py = await go(routes, ["livy", "run", ...W, "--lakehouse", "lh_test", "--code", "import json"]);
    expect(py.code).toBe(1);
    expect(py.errs[0]).toContain("it must start with SELECT, WITH, SHOW, DESCRIBE, CREATE, INSERT, UPDATE, MERGE or ALTER (got IMPORT)");
    expect(py.errs[0]).toContain("run it with --kind pyspark");
    expect(writes(py.calls)).toEqual([]);
    const sql = await go(routes, ["livy", "run", ...W, "--lakehouse", "lh_test", "--code", "truncate table t"]);
    expect(sql.errs[0]).toContain("it contains TRUNCATE");
    expect(sql.errs[0]).not.toContain("--kind pyspark");
    // Python that really removes data stays blocked
    expect(pysparkDeleteRefusals('spark.sql("DROP TABLE t")').length).toBe(1);
    expect(pysparkDeleteRefusals('spark.sql("truncate table t")').length).toBe(1);
    expect(pysparkDeleteRefusals("df.show(truncate=False)")).toEqual([]);
    expect(pysparkDeleteRefusals('df.drop("old_column").show()')).toEqual([]);
  });
});

// ---- item 25: nothing is created unasked ----------------------------------------------------------------------------------

describe("creating a workspace, identity, role assignment or connection is never unasked", () => {
  const created = (env: NodeJS.ProcessEnv) => {
    const f = join(env.DPEK_CONFIG_HOME!, "fabric-created.json");
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>[]) : [];
  };
  const createWs = send("POST", /\/v1\/workspaces$/, { id: NEW_WS, displayName: "test-feature-ws", type: "Workspace" });

  it("fabric api <tool> without its required arguments is refused before any request, with their names", async () => {
    const r = await go([createWs], ["api", "create_workspace"]);
    expect(r.code).toBe(1);
    expect(r.errs[0]).toContain("create_workspace needs --arg displayName=<value>");
    expect(r.errs[0]).toContain("optional: --arg description=<value>, --arg capacityId=<value>");
    expect(r.errs[0]).toContain("Nothing was sent");
    expect(r.calls).toEqual([]);
    const role = await go([], ["api", "add_workspace_role_assignment", ...W]);
    expect(role.errs[0]).toContain("add_workspace_role_assignment needs --body-file <json file>");
    expect(role.calls).toEqual([]);
    const del = await go([], ["api", "delete_workspace_role_assignment", ...W]);
    expect(del.errs[0]).toContain("needs --arg roleAssignmentId=<value>");
    expect(del.calls).toEqual([]);
  });

  it("under an agent: refused with what would be created and how to go on; with --yes-create it is created and noted", async () => {
    const args = ["api", "create_workspace", "--arg", "displayName=test-feature-ws"];
    const no = await go([createWs], args, { env: AGENT });
    expect(no.code).toBe(3);
    expect(no.errs[0]).toContain("this would create a workspace: Create the Fabric workspace 'test-feature-ws'");
    expect(no.errs[0]).toContain("Ask the user first");
    expect(no.errs[0]).toContain("run the same command with --yes-create");
    expect(no.calls).toEqual([]);
    expect(created(no.env)).toEqual([]);
    // --dry-run creates nothing: it is let through
    const dry = await go([createWs], [...args, "--dry-run"], { env: AGENT });
    expect(dry.out).toContain("Create the Fabric workspace 'test-feature-ws'");
    expect(writes(dry.calls)).toEqual([]);
    const dir = repo();
    sh(dir, ["checkout", "-q", "-b", "feature/1234-copy-job"]);
    const yes = await go([createWs], [...args, "--yes-create"], { env: AGENT, dir });
    expect(yes.code).toBe(0);
    expect(yes.out).toContain("done: create_workspace");
    expect(yes.out).toContain("noted as created by dpek (workspace test-feature-ws)");
    expect(created(yes.env)).toMatchObject([{ kind: "workspace", name: "test-feature-ws", id: NEW_WS, workspaceId: NEW_WS, story: 1234, branch: "feature/1234-copy-job" }]);
    expect(storyOfBranch("main")).toBeUndefined();
  });

  it("a person at a terminal is not asked; the other creating commands are refused under an agent before any request", async () => {
    const person = await go([createWs], ["api", "create_workspace", "--arg", "displayName=test-feature-ws"]);
    expect(person.code).toBe(0);
    expect(created(person.env)).toEqual([]);
    const body = join(tmp(), "role.json");
    writeFileSync(body, JSON.stringify({ principal: { id: "aaaa", type: "Group" }, role: "Admin" }));
    const role = await go([], ["api", "add_workspace_role_assignment", ...W, "--body-file", body], { env: AGENT });
    expect(role.code).toBe(3);
    expect(role.errs[0]).toContain("this would create a role assignment: Give Group aaaa the role Admin on Fabric workspace 'DEV-test-project'");
    expect(role.calls).toEqual([]);
    for (const args of [
      ["api", "provision_workspace_identity", ...W],
      ["api", "assign_capacity", ...W, "--arg", "capacityId=cap-1"],
      ["workspace", "create", "--name", "test-feature-ws"],
      ["workspace", "assign-capacity", ...W, "--capacity", "cap-1"],
    ]) {
      const r = await go([createWs], args, { env: AGENT });
      expect(r.code, args.join(" ")).toBe(3);
      expect(r.errs[0], args.join(" ")).toContain("--yes-create");
      expect(r.calls, args.join(" ")).toEqual([]);
    }
    const conn = join(tmp(), "conn.json");
    writeFileSync(conn, JSON.stringify({ displayName: "test-sql-connection", connectionDetails: { type: "SQL" } }));
    const c = await go([], ["connection", "create", "--body-file", conn], { env: AGENT });
    expect(c.code).toBe(3);
    expect(c.errs[0]).toContain("this would create a connection: 'test-sql-connection' (SQL)");
    expect(c.calls).toEqual([]);
    // reading and items stay as they were
    expect((await go([get(new RegExp(`/workspaces/${WS}$`), { id: WS, displayName: "DEV-test-project" })], ["api", "get_workspace", ...W], { env: AGENT })).code).toBe(0);
  });

  it("with --yes-create: workspace create, a role assignment and a connection are noted; fabric created lists them", async () => {
    const env = { ...AGENT, DPEK_CONFIG_HOME: tmp() };
    const ws = await go([createWs], ["workspace", "create", "--name", "test-feature-ws", "--yes-create"], { env });
    expect(ws.out).toContain("created workspace test-feature-ws");
    const body = join(tmp(), "role.json");
    writeFileSync(body, JSON.stringify({ principal: { id: "aaaa", type: "Group" }, role: "Admin" }));
    const role = await go([send("POST", /roleAssignments$/, { id: "aaaa", role: "Admin" })], ["api", "add_workspace_role_assignment", ...W, "--body-file", body, "--yes-create"], { env });
    expect(role.code).toBe(0);
    const conn = join(tmp(), "conn.json");
    writeFileSync(conn, JSON.stringify({ displayName: "test-sql-connection", connectionDetails: { type: "SQL" } }));
    const c = await go([send("POST", /\/v1\/connections$/, { id: "conn-1", displayName: "test-sql-connection" })], ["connection", "create", "--body-file", conn, "--yes-create"], { env });
    expect(c.out).toContain("created connection test-sql-connection conn-1");
    const list = await go([], ["created"], { env });
    expect(list.calls).toEqual([]);
    expect(list.out).toContain("3 thing(s) in Fabric created by dpek on this PC");
    expect(list.out).toContain(`workspace | test-feature-ws | ${NEW_WS}`);
    expect(list.out).toContain("role assignment | Group aaaa as Admin | aaaa | DEV-test-project");
    expect(list.out).toContain("connection | test-sql-connection | conn-1");
    expect(list.out).toContain("dpek fabric created --cleanup");
    expect(JSON.parse((await go([], ["created", "--json"], { env })).out).result).toHaveLength(3);
    expect((await go([], ["created"])).out).toBe("nothing in Fabric is noted as created by dpek on this PC");
  });

  it("created --cleanup removes what was noted: dev only, a workspace only with --yes, and takes it off the note", async () => {
    const home = tmp();
    const env = { DPEK_CONFIG_HOME: home };
    const when = "2026-03-01T09:00:00.000Z";
    const seed = [
      { kind: "workspace", name: "test-feature-ws", id: NEW_WS, workspace: "test-feature-ws", workspaceId: NEW_WS, when },
      { kind: "workspace identity", name: "identity of test-feature-ws", id: "sp-1", workspace: "test-feature-ws", workspaceId: NEW_WS, when },
      { kind: "role assignment", name: "Group aaaa as Admin", id: "aaaa", workspace: "DEV-test-project", workspaceId: WS, when },
      { kind: "role assignment", name: "Group bbbb as Admin", id: "bbbb", workspace: "ACC-test-project", workspaceId: ACC, when },
      { kind: "connection", name: "test-sql-connection", id: "conn-1", when },
      { kind: "capacity assignment", name: "DEV-test-project on capacity cap", id: "cap-1", workspace: "DEV-test-project", workspaceId: WS, when },
    ];
    const file = join(home, "fabric-created.json");
    writeFileSync(file, JSON.stringify(seed));
    const routes: Route[] = [
      get(new RegExp(`/workspaces/${NEW_WS}$`), { id: NEW_WS, displayName: "test-feature-ws" }),
      get(new RegExp(`/workspaces/${WS}$`), { id: WS, displayName: "DEV-test-project" }),
      get(new RegExp(`/workspaces/${ACC}$`), { id: ACC, displayName: "ACC-test-project" }),
      send("DELETE", new RegExp(`/workspaces/${WS}/roleAssignments/aaaa$`)),
      send("DELETE", /\/connections\/conn-1$/),
      send("POST", new RegExp(`/workspaces/${NEW_WS}/deprovisionIdentity$`)),
      send("DELETE", new RegExp(`/workspaces/${NEW_WS}$`)),
    ];
    const dry = await go(routes, ["created", "--cleanup", "--dry-run"], { env });
    expect(dry.out).toContain("dry-run: nothing was changed");
    expect(writes(dry.calls)).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(6);

    // without --yes: everything but the workspace; ACC and the capacity assignment are kept, with the reason
    const first = await go(routes, ["created", "--cleanup"], { env });
    expect(first.code).toBe(0);
    expect(first.out.split("\n")[0]).toBe("cleanup: 3 removed, 3 kept");
    expect(first.out).toContain("kept: workspace test-feature-ws: deleting a workspace removes everything in it and cannot be undone: add --yes");
    expect(first.out).toContain("kept: role assignment Group bbbb as Admin in ACC-test-project: workspace 'ACC-test-project' is ACC");
    expect(first.out).toContain("dpek fabric api unassign_capacity");
    expect(writes(first.calls).map((c) => `${c.method} ${c.url.replace(/^.*\/v1/, "")}`).sort()).toEqual([`DELETE /connections/conn-1`, `DELETE /workspaces/${WS}/roleAssignments/aaaa`, `POST /workspaces/${NEW_WS}/deprovisionIdentity`].sort());
    expect((JSON.parse(readFileSync(file, "utf8")) as { kind: string }[]).map((e) => e.kind)).toEqual(["workspace", "role assignment", "capacity assignment"]);

    // with --yes: the workspace goes; ACC is never touched
    const second = await go(routes, ["created", "--cleanup", "--yes"], { env });
    expect(second.out).toContain("removed: workspace test-feature-ws");
    expect(writes(second.calls).map((c) => `${c.method} ${c.url.replace(/^.*\/v1/, "")}`)).toEqual([`DELETE /workspaces/${NEW_WS}`]);
    expect((JSON.parse(readFileSync(file, "utf8")) as { workspace: string }[]).map((e) => e.workspace)).toEqual(["ACC-test-project", "DEV-test-project"]);

    // a workspace that is gone already is taken off the note without a call
    writeFileSync(file, JSON.stringify([seed[0], seed[1]]));
    const gone = await go([], ["created", "--cleanup"], { env });
    expect(gone.out.split("\n")[0]).toBe("cleanup: 2 removed, 0 kept");
    expect(writes(gone.calls)).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
  });

  it("created --cleanup keeps what is in a workspace team.yaml marks PRD, by its id or its name, whatever Fabric calls it now", async () => {
    const FIN = "55555555-5555-5555-5555-555555555555";
    const LED = "66666666-6666-6666-6666-666666666666";
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", `${TEAM}    - { name: Finance, id: ${FIN}, environment: prd }\n    - { name: Ledger, environment: prd }\n`);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    const home = tmp();
    const when = "2026-03-01T09:00:00.000Z";
    writeFileSync(
      join(home, "fabric-created.json"),
      JSON.stringify([
        { kind: "role assignment", name: "Group cccc as Admin", id: "cccc", workspace: "Finance", workspaceId: FIN, when },
        { kind: "role assignment", name: "Group dddd as Admin", id: "dddd", workspace: "Ledger", workspaceId: LED, when },
      ]),
    );
    const routes: Route[] = [get(new RegExp(`/workspaces/${FIN}$`), { id: FIN, displayName: "Finance Data" }), get(new RegExp(`/workspaces/${LED}$`), { id: LED, displayName: "Ledger" }), send("DELETE", /roleAssignments/)];
    const r = await go(routes, ["created", "--cleanup", "--yes"], { env: { DPEK_CONFIG_HOME: home }, dir });
    expect(r.out.split("\n")[0]).toBe("cleanup: 0 removed, 2 kept");
    expect(r.out).toContain("workspace 'Finance Data' is PRD");
    expect(r.out).toContain("workspace 'Ledger' is PRD");
    expect(writes(r.calls)).toEqual([]);
  });

  it("git status on a workspace whose Git connection is not initialized says the next command", async () => {
    const notInit: Route = { match: new RegExp(`/workspaces/${WS}/git/status$`), respond: () => ({ status: 400, body: { errorCode: "WorkspaceGitConnectionNotInitialized", message: "Connection between this workspace and Git has not been initialized." } }) };
    const r = await go([notInit], ["git", "status", ...W]);
    expect(r.code).toBe(1);
    expect(r.errs[0]).toContain("is connected to Git, but the connection is not initialized yet");
    expect(r.errs[0]).toContain('dpek fabric api initialize_git_connection --workspace "DEV-test-project" --arg initializationStrategy=PreferRemote');
    const body = join(tmp(), "git.json");
    writeFileSync(body, JSON.stringify({ gitProviderDetails: { gitProviderType: "AzureDevOps", organizationName: "ferron-org", projectName: "test-project", repositoryName: "test-repo", branchName: "main", directoryName: "/" } }));
    const connect = await go([send("POST", /git\/connect$/)], ["api", "connect_git", ...W, "--body-file", body]);
    expect(connect.out).toContain('next: dpek fabric api initialize_git_connection --workspace "DEV-test-project"');
  });
});
