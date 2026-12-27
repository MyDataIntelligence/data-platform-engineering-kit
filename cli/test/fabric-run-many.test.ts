import { describe, expect, it } from "vitest";
import { itemNames, maxParallelSpark, startable, type RunRow } from "../src/commands/fabric-run-many.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";
import { getWarm, setWarm, warmKey } from "../src/lib/fabric-livy-warm.js";

const WS = "22222222-2222-2222-2222-222222222222";
const team = (extra = "") => `version: 1
fabric:
  workspaces:
    - { name: DEV-test-project, id: ${WS}, environment: dev }
${extra}`;

function repo(teamText: string): string {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", teamText);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "team"]);
  return dir;
}

const ITEMS = [
  { id: "nb-a", displayName: "nb_a", type: "Notebook" },
  { id: "nb-b", displayName: "nb_b", type: "Notebook" },
  { id: "nb-c", displayName: "nb_c", type: "Notebook" },
  { id: "pl-x", displayName: "pl_x", type: "DataPipeline" },
  { id: "lh-1", displayName: "lh_core", type: "Lakehouse" },
];

/**
 * A fake Fabric: every started job takes `polls` status reads; `fail` ends Failed (with `message`, the first `failTimes` runs);
 * `full` answers 430 to the first start; `noSession` answers the Spark session list of a notebook with none; `lost` answers that many
 * status reads of an item with 503 first.
 */
function fabric(opts: { polls?: number; fail?: string[]; full?: string[]; message?: string; failTimes?: number; noSession?: boolean; lost?: Record<string, number> } = {}) {
  const st = { running: new Map<string, number>(), maxSpark: 0, starts: [] as string[], refusedOnce: new Set<string>(), failed: new Map<string, number>(), lost: new Map<string, number>() };
  const routes: Route[] = [
    { match: new RegExp(`/workspaces/${WS}/items$`), respond: () => ({ body: { value: ITEMS } }) },
    {
      method: "POST",
      match: /\/items\/([a-z-]+)\/jobs\/instances\?jobType=\w+$/,
      respond: (req: any) => {
        const id = /items\/([a-z-]+)\/jobs/.exec(req.url)![1];
        if (opts.full?.includes(id) && !st.refusedOnce.has(id)) {
          st.refusedOnce.add(id);
          return { status: 430, body: { errorCode: "TooManyRequestsForCapacity", message: "HTTP Response code 430: capacity compute limit" } };
        }
        st.starts.push(id);
        st.running.set(id, 0);
        const spark = [...st.running.keys()].filter((k) => k.startsWith("nb-")).length;
        st.maxSpark = Math.max(st.maxSpark, spark);
        return { status: 202, headers: { location: `https://api.fabric.microsoft.com/v1/workspaces/${WS}/items/${id}/jobs/instances/job-${id}` } };
      },
    } as any,
    {
      match: /\/items\/([a-z-]+)\/jobs\/instances\/job-[a-z-]+$/,
      respond: (req: any) => {
        const id = /items\/([a-z-]+)\/jobs/.exec(req.url)![1];
        if ((st.lost.get(id) ?? 0) < (opts.lost?.[id] ?? 0)) {
          st.lost.set(id, (st.lost.get(id) ?? 0) + 1);
          return { status: 503, body: { message: "gateway" } };
        }
        const n = (st.running.get(id) ?? 0) + 1;
        st.running.set(id, n);
        if (n < (opts.polls ?? 2)) return { body: { id: `job-${id}`, status: "InProgress", startTimeUtc: "2026-11-28T10:00:00Z" } };
        st.running.delete(id);
        const failed = !!opts.fail?.includes(id) && (st.failed.get(id) ?? 0) < (opts.failTimes ?? Infinity);
        if (failed) st.failed.set(id, (st.failed.get(id) ?? 0) + 1);
        return { body: { id: `job-${id}`, status: failed ? "Failed" : "Completed", startTimeUtc: "2026-11-28T10:00:00Z", endTimeUtc: "2026-11-28T10:01:30Z", ...(failed ? { failureReason: { errorCode: "SparkError", message: opts.message ?? "AnalysisException: table not found" } } : {}) } };
      },
    } as any,
    ...(opts.noSession ? [{ match: /\/livySessions$/, respond: () => ({ body: { value: [] } }) } as Route] : []),
  ];
  return { st, routes };
}

async function run(teamText: string, args: string[], f: ReturnType<typeof fabric>, home = tmp()) {
  const dir = repo(teamText);
  const { fn, calls } = fakeFetch(f.routes);
  const { ctx, lines, errs } = ctxFor(dir, fn);
  ctx.env = { DPEK_FABRIC_TOKEN: "synthetic-token", DPEK_POLL_MS: "0", DPEK_CONFIG_HOME: home };
  const code = await main(["fabric", "run", "--workspace", "DEV-test-project", ...args], ctx);
  return { code, out: lines.join("\n"), errs, calls };
}

describe("dpek fabric run with several items", () => {
  it("a pipeline and three notebooks in one call: the pipeline at once, notebooks at most maxParallelSpark at a time, one line per item", async () => {
    const f = fabric({ polls: 2 });
    const r = await run(team("  maxParallelSpark: 2"), ["--item", "nb_a", "--item", "nb_b", "--item", "nb_c", "--item", "pl_x", "--wait"], f);
    expect(r.code).toBe(0);
    expect(f.st.maxSpark).toBe(2);
    expect(r.calls.filter(c => c.method === "GET" && c.url.endsWith("/items"))).toHaveLength(1);
    expect(f.st.starts.slice(0, 3).sort()).toEqual(["nb-a", "nb-b", "pl-x"]);
    expect(f.st.starts).toContain("nb-c");
    expect(r.out).toContain("4 item(s) in DEV-test-project (dev)");
    for (const n of ["nb_a", "nb_b", "nb_c", "pl_x"]) expect(r.out).toMatch(new RegExp(`${n} \\| \\w+ \\| Completed \\| 1m30s`));
  });

  it("identifies each item once across aliases and still validates the entire list before starting", async () => {
    const f = fabric();
    const invalid = await run(team(), ["--items", "nb_a,nb-a,unknown", "--wait"], f);
    expect(invalid.code).toBe(1);
    expect(f.st.starts).toEqual([]);
    const result = await run(team(), ["--items", "nb_a,nb-a,pl_x", "--wait"], f);
    expect(result.code).toBe(0);
    expect(f.st.starts.sort()).toEqual(["nb-a", "pl-x"]);
    expect(result.out).toContain("2 item(s)");
  });

  it("only advises starting queued items after a partial launch", async () => {
    const f = fabric();
    const r = await run(team("  maxParallelSpark: 1"), ["--items", "nb_a,nb_b"], f);
    expect(f.st.starts).toEqual(["nb-a"]);
    expect(r.out).toContain("run only the waiting items with --wait");
    expect(r.out).not.toContain("same call");
  });

  it.each([true, false])("does not requeue an uncertain start even when the gateway mentions capacity (JSON %s)", async json => {
    const f = fabric();
    let attempts = 0;
    f.routes.unshift({ method: "POST", match: /items\/nb-a\/jobs/, respond: () => {
      attempts++;
      return attempts === 1 ? { status: 502, body: { message: "HTTP Response code 430: capacity compute limit" } } : { status: 400 };
    } });
    const r = await run(team(), ["--items", "nb_a,pl_x", "--wait", ...(json ? ["--json"] : [])], f);
    expect(r.code).toBe(1);
    expect(attempts).toBe(1);
    expect(f.st.starts).toEqual(["pl-x"]);
    const inspect = `dpek fabric jobs --workspace ${WS} --item nb-a --top 3`;
    if (json) {
      const { items } = JSON.parse(r.out.split("\n").filter(l => l.startsWith("{")).pop()!).result;
      expect(items[0]).toMatchObject({ status: "Error", job: null, inspect, cause: expect.stringContaining("may be running") });
      expect(items[1]).toMatchObject({ status: "Completed", job: "job-pl-x" });
    } else {
      expect(r.out).toContain(inspect);
      expect(r.out).toContain("may be running");
    }
  });

  it("one failure: the others still finish, its short cause is in its line, the exit code is the worst", async () => {
    const f = fabric({ fail: ["nb-b"] });
    const r = await run(team(), ["--items", "nb_a,nb_b,pl_x", "--wait"], f);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/nb_a \| Notebook \| Completed/);
    expect(r.out).toMatch(/nb_b \| Notebook \| Failed .*AnalysisException: table not found/);
    expect(r.out).toMatch(/pl_x \| DataPipeline \| Completed/);
    expect(r.out).toContain("full log: dpek fabric logs --workspace DEV-test-project --item nb_b --job job-nb-b");
    expect(r.errs.join(" ")).toContain("1 of 3 item(s) did not complete: nb_b");
  });

  it("a full capacity (430) at the start waits in the queue and starts later instead of failing", async () => {
    const f = fabric({ full: ["nb-a"] });
    const r = await run(team("  maxParallelSpark: 1"), ["--item", "nb_a", "--item", "nb_b", "--wait"], f);
    expect(r.code).toBe(0);
    expect(f.st.maxSpark).toBe(1);
    expect(f.st.starts).toEqual(expect.arrayContaining(["nb-a", "nb-b"]));
    expect(r.out).not.toContain("Error");
  });

  it("a notebook that fails on its own error with the number 430 in it is run once and reported with that error", async () => {
    const f = fabric({ fail: ["nb-b"], message: "AssertionError: expected 430 rows in dbo.orders, got 0", noSession: true });
    const r = await run(team(), ["--item", "nb_a", "--item", "nb_b", "--wait"], f);
    expect(r.code).toBe(1);
    expect(f.st.starts.filter((x) => x === "nb-b")).toHaveLength(1);
    expect(r.out).toMatch(/nb_b \| Notebook \| Failed .*AssertionError: expected 430 rows in dbo\.orders, got 0/);
    expect(r.out).not.toContain("capacity");
  });

  it("a notebook that failed because the capacity was full (HTTP Response code 430) is still started again", async () => {
    const f = fabric({ fail: ["nb-b"], message: "HTTP Response code 430: This Spark job can't be run because you have hit a Spark compute or API rate limit", failTimes: 1 });
    const r = await run(team(), ["--item", "nb_a", "--item", "nb_b", "--wait"], f);
    expect(r.code).toBe(0);
    expect(f.st.starts.filter((x) => x === "nb-b")).toHaveLength(2);
    expect(r.out).toMatch(/nb_b \| Notebook \| Completed/);
  });

  it("status reads that get no answer for a while do not end an item: it stays running and finishes", async () => {
    const f = fabric({ lost: { "nb-b": 12 } });
    const r = await run(team(), ["--item", "nb_a", "--item", "nb_b", "--wait"], f);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/nb_b \| Notebook \| Completed/);
    expect(f.st.starts.filter((x) => x === "nb-b")).toHaveLength(1);
  });

  it("an item whose status never comes any more: its line says the job may still run, with the command that follows it", async () => {
    const f = fabric({ lost: { "nb-b": 100_000 } });
    const r = await run(team(), ["--item", "nb_a", "--item", "nb_b", "--wait"], f);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/nb_a \| Notebook \| Completed/);
    expect(r.out).toMatch(/nb_b \| Notebook \| Error .*job-nb-b \| no answer from Fabric about this job; it may still run/);
    expect(r.out).toContain("nb_b: do not start it again; follow it with: dpek fabric status --workspace DEV-test-project --item nb_b --job job-nb-b --wait");
    expect(f.st.starts.filter((x) => x === "nb-b")).toHaveLength(1);
  });

  it("without --wait: starts what may start now and says which notebooks wait for a slot", async () => {
    const f = fabric();
    const r = await run(team("  maxParallelSpark: 1"), ["--item", "nb_a", "--item", "nb_b", "--item", "pl_x", "--json"], f);
    const j = JSON.parse(r.out.split("\n").filter((l) => l.startsWith("{")).pop()!).result;
    expect(j.items.map((i: any) => [i.item, i.status])).toEqual([["nb_a", "Started"], ["nb_b", "Waiting for a Spark slot"], ["pl_x", "Started"]]);
    expect(f.st.starts.sort()).toEqual(["nb-a", "pl-x"]);
  });

  it("refuses items that cannot run, and a dry-run starts nothing", async () => {
    const bad = await run(team(), ["--item", "nb_a", "--item", "lh_core", "--wait"], fabric());
    expect(bad.errs.join(" ")).toContain("only notebooks, pipelines and Copy jobs run on demand: lh_core (Lakehouse)");
    const dry = await run(team(), ["--item", "nb_a", "--item", "pl_x", "--dry-run"], fabric());
    expect(dry.out).toContain("at most 6 at a time");
    expect(dry.calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("one --item is the run it always was", async () => {
    const f = fabric({ polls: 1 });
    const r = await run(team(), ["--item", "nb_a", "--wait"], f);
    expect(r.code).toBe(0);
    expect(r.out).toContain("job job-nb-a: Completed (nb_a)");
  });
});

describe("warm Livy sessions and notebook runs", () => {
  it("a warm Livy session of this PC in the workspace is closed before the notebooks start (it would hold the capacity)", async () => {
    const home = tmp();
    const env = { DPEK_CONFIG_HOME: home } as NodeJS.ProcessEnv;
    setWarm(env, warmKey(WS, "lh-1"), { sessionId: "S9", lastUsed: Date.now(), started: Date.now() });
    setWarm(env, warmKey("99999999-9999-9999-9999-999999999999", "lh-2"), { sessionId: "S8", lastUsed: Date.now(), started: Date.now() });
    const f = fabric();
    let closed = "";
    f.routes.push({ method: "DELETE", match: /livyapi\/versions\/2023-12-01\/sessions\/S9$/, respond: (c: any) => ((closed = c.url), { body: {} }) } as any);
    const r = await run(team(), ["--item", "nb_a", "--item", "pl_x", "--wait"], f, home);
    expect(r.code).toBe(0);
    expect(closed).toContain(`/workspaces/${WS}/lakehouses/lh-1/livyapi/versions/2023-12-01/sessions/S9`);
    expect(r.out).toContain("closed 1 warm Livy session(s) of this PC");
    expect(getWarm(env, warmKey(WS, "lh-1"))).toBeUndefined();
    expect(getWarm(env, warmKey("99999999-9999-9999-9999-999999999999", "lh-2"))?.sessionId).toBe("S8");
  });
});

describe("helpers", () => {
  it("item names from --item and --items, once each; the Spark ceiling from team.yaml", () => {
    expect(itemNames({ itemList: ["a", "b"], items: "c, A ,d" })).toEqual(["a", "b", "c", "d"]);
    expect(itemNames({ item: "x" })).toEqual(["x"]);
    expect(maxParallelSpark({ fabric: { maxParallelSpark: 3 } })).toBe(3);
    expect(maxParallelSpark({ fabric: { maxParallelSpark: 0 } })).toBe(6);
    expect(maxParallelSpark(undefined)).toBe(6);
  });
  it("startable: pipelines always, Spark items up to the ceiling counting the running ones", () => {
    const row = (name: string, spark: boolean, state: RunRow["state"]): RunRow => ({ item: { id: name, displayName: name, type: spark ? "Notebook" : "DataPipeline" } as any, spark, state, capacityWaits: 0 });
    const rows = [row("a", true, "running"), row("b", true, "queued"), row("c", true, "queued"), row("p", false, "queued")];
    expect(startable(rows, 2).map((r) => r.item.displayName)).toEqual(["b", "p"]);
    rows[1].notBefore = Date.now() + 60_000;
    expect(startable(rows, 2).map((r) => r.item.displayName)).toEqual(["c", "p"]);
  });
});
