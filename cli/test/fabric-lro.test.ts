import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { FabricClient, FabricHttpError, FabricJobStartUncertain, makeFabricAuth } from "../src/lib/fabric.js";
import { fakeFetch, tmp, type Route } from "./helpers.js";

const auth = async () => "Bearer t";
const accepted = (re: RegExp, retryAfter = "20"): Route => ({ method: "POST", match: re, respond: () => ({ status: 202, body: {}, headers: { location: "https://api.fabric.microsoft.com/v1/operations/op1", "x-ms-operation-id": "op1", "retry-after": retryAfter } }) });

/** A client whose waits are recorded, not slept. */
function client(routes: Route[]) {
  const f = fakeFetch(routes);
  const waits: number[] = [];
  return { f, waits, c: new FabricClient(auth, f.fn, { sleep: async (ms) => void waits.push(ms) }) };
}

describe("job receipts", () => {
  const item = { id: "n", displayName: "load", type: "Notebook" };
  const start = (respond: Route["respond"]) => client([{ method: "POST", match: /jobs\/instances\?jobType=/, respond }]);

  it.each([408, 500, 502, 503, 504, 202])("supplies a history lookup for an uncertain %s and sends the job only once", async status => {
    const { c, f } = start(() => ({ status }));
    await expect(c.startJob("w", item)).rejects.toMatchObject({ inspect: "dpek fabric jobs --workspace w --item n --top 3" });
    expect(f.calls).toHaveLength(1);
  });

  it("distinguishes a dropped connection from a clear refusal", async () => {
    const lost = start(() => { throw new TypeError("fetch failed"); });
    await expect(lost.c.startJob("w", item)).rejects.toBeInstanceOf(FabricJobStartUncertain);
    expect(lost.f.calls).toHaveLength(1);
    const refused = start(() => ({ status: 403 }));
    await expect(refused.c.startJob("w", item)).rejects.toBeInstanceOf(FabricHttpError);
    expect(refused.f.calls).toHaveLength(1);
  });

  it("takes an id only from the end of a job location path", async () => {
    const { c } = start(() => ({ status: 202, headers: { location: "/jobs/instances/abc-123?api-version=1" } }));
    await expect(c.startJob("w", item)).resolves.toBe("abc-123");
    const invalid = start(() => ({ status: 202, headers: { location: "/jobs/instances/abc-123/cancel" } }));
    await expect(invalid.c.startJob("w", item)).rejects.toBeInstanceOf(FabricJobStartUncertain);
  });
});

describe("a long-running operation (lro)", () => {
  it("is looked at after 1 s, not after the full Retry-After: a definition that is ready at once takes a second, not 20", async () => {
    let polls = 0;
    const { c, waits } = client([
      accepted(/\/items\/nb-1\/getDefinition$/),
      { match: /\/operations\/op1$/, respond: () => (polls++, { body: { status: "Succeeded" }, headers: { "retry-after": "20" } }) },
      { match: /\/operations\/op1\/result$/, respond: () => ({ body: { definition: { parts: [] } } }) },
    ]);
    const r = await c.lro("POST", "/workspaces/w/items/nb-1/getDefinition");
    expect(r.data).toEqual({ definition: { parts: [] } });
    expect(waits).toEqual([1000]);
    expect(polls).toBe(1);
  });

  it("looks after 1, 2, 4, 8 s and then as Retry-After says; a read gives up after 30 min with its state command", async () => {
    const { c, waits } = client([accepted(/\/getDefinition$/), { match: /\/operations\/op1$/, respond: () => ({ body: { status: "Running" }, headers: { "retry-after": "20" } }) }]);
    await expect(c.lro("POST", "/workspaces/w/items/nb-1/getDefinition")).rejects.toThrow("Fabric accepted POST /workspaces/w/items/nb-1/getDefinition (operation op1) and it may still run, but it did not finish within 30 min; its state: dpek fabric api get_operation --arg operationId=op1");
    expect(waits.slice(0, 6)).toEqual([1000, 2000, 4000, 8000, 16_000, 20_000]);
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(30 * 60_000);
  });

  it("a change (an environment publish, a deployment) is followed for 4 h, and then says not to start it again", async () => {
    const { c, waits } = client([accepted(/\/staging\/publish$/), { match: /\/operations\/op1$/, respond: () => ({ body: { status: "Running" }, headers: { "retry-after": "20" } }) }]);
    await expect(c.lro("POST", "/workspaces/w/environments/e1/staging/publish")).rejects.toThrow(
      "Fabric accepted POST /workspaces/w/environments/e1/staging/publish (operation op1) and it may still run, but it did not finish within 4 h: do not start it again; follow it with: dpek fabric api get_operation --arg operationId=op1",
    );
    const total = waits.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(35 * 60_000);
    expect(total).toBeLessThanOrEqual(4 * 3_600_000);
  });
});

describe("a Fabric sign-in that az could not give", () => {
  it("for lack of network it is marked transient (a watch looks again later); a refused sign-in is not", async () => {
    const offline = makeFabricAuth({ env: {}, cacheFile: join(tmp("fab-"), "t.json"), exec: () => { throw new Error("ERROR: HTTPSConnectionPool(host='login.microsoftonline.com', port=443): Max retries exceeded (getaddrinfo failed)"); } });
    await expect(offline()).rejects.toMatchObject({ transient: true, message: expect.stringMatching(/^not signed in to Fabric: run 'az login'/) });
    const out = makeFabricAuth({ env: {}, cacheFile: join(tmp("fab-"), "t.json"), exec: () => { throw new Error("ERROR: Please run 'az login' to setup account."); } });
    const e = await out().catch((x: unknown) => x as { transient?: boolean; message: string });
    expect(e.message).toMatch(/^not signed in to Fabric/);
    expect(e.transient).toBeUndefined();
  });
});

describe("a POST that only reads is asked again like a GET", () => {
  it("a definition read, the activity runs of a pipeline run and a query survive a gateway error or a lost answer", async () => {
    let n = 0;
    const { c } = client([
      { method: "POST", match: /\/getDefinition$/, respond: () => (n++ ? { body: { definition: { parts: [] } } } : { status: 502, body: { message: "Bad Gateway" } }) },
      {
        method: "POST",
        match: /\/queryactivityruns$/,
        respond: () => {
          if (n++ < 2) throw new TypeError("fetch failed");
          return { body: { value: [] } };
        },
      },
    ]);
    expect((await c.lro("POST", "/workspaces/w/items/nb-1/getDefinition")).data).toEqual({ definition: { parts: [] } });
    n = 0;
    expect((await c.request("POST", "/workspaces/w/datapipelines/pipelineruns/r1/queryactivityruns", { filters: [] })).data).toEqual({ value: [] });
  });

  it("a POST that changes something is never sent twice", async () => {
    let n = 0;
    const { c } = client([{ method: "POST", match: /\/workspaces\/w\/items$/, respond: () => (n++, { status: 502, body: { message: "Bad Gateway" } }) }]);
    await expect(c.request("POST", "/workspaces/w/items", { displayName: "x" })).rejects.toThrow(/failed \(502\)/);
    expect(n).toBe(1);
  });
});
