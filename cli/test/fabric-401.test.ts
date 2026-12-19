import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FabricClient, makeFabricAuth } from "../src/lib/fabric.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

describe("a stale cached token (live: OneLake said 'not signed in' until the cache file was deleted)", () => {
  it("makeFabricAuth.invalidate drops the memory and the file, the next call asks az again", async () => {
    const dir = tmp("fab401-");
    const cacheFile = join(dir, "token.json");
    writeFileSync(cacheFile, JSON.stringify({ token: "stale", expiresAt: Date.now() + 3_600_000 }));
    let azCalls = 0;
    const exec = () => (azCalls++, JSON.stringify({ accessToken: "fresh", expires_on: Math.floor(Date.now() / 1000) + 3600 }));
    const auth = makeFabricAuth({ env: {}, exec, cacheFile });
    expect(await auth()).toBe("Bearer stale"); // the cache is trusted until the service says no
    expect(azCalls).toBe(0);
    auth.invalidate!();
    expect(existsSync(cacheFile)).toBe(false);
    expect(await auth()).toBe("Bearer fresh");
    expect(azCalls).toBe(1);
  });

  it("FabricClient retries a 401 once with a fresh token; a second 401 is the 'not signed in' error", async () => {
    const dir = tmp("fab401-");
    const cacheFile = join(dir, "token.json");
    writeFileSync(cacheFile, JSON.stringify({ token: "stale", expiresAt: Date.now() + 3_600_000 }));
    const exec = () => JSON.stringify({ accessToken: "fresh", expires_on: Math.floor(Date.now() / 1000) + 3600 });
    const seen: string[] = [];
    const fetchFn = (async (_u: unknown, init: any) => {
      seen.push(init.headers.Authorization);
      return init.headers.Authorization === "Bearer fresh" ? new Response('{"value":[]}', { status: 200 }) : new Response("", { status: 401 });
    }) as typeof fetch;
    const client = new FabricClient(makeFabricAuth({ env: {}, exec, cacheFile }), fetchFn, { waitScale: 0 });
    const r = await client.request("GET", "/workspaces");
    expect(r.status).toBe(200);
    expect(seen).toEqual(["Bearer stale", "Bearer fresh"]);

    const always401 = (async () => new Response("", { status: 401 })) as unknown as typeof fetch;
    const c2 = new FabricClient(makeFabricAuth({ env: {}, exec, cacheFile: join(dir, "other.json") }), always401, { waitScale: 0 });
    await expect(c2.request("GET", "/workspaces")).rejects.toThrow(/not signed in to Fabric/);
  });

  it("a token from DPEK_FABRIC_TOKEN is not retried forever: one more try, then the error", async () => {
    let calls = 0;
    const fetchFn = (async () => (calls++, new Response("", { status: 401 }))) as unknown as typeof fetch;
    const client = new FabricClient(makeFabricAuth({ env: { DPEK_FABRIC_TOKEN: "x" }, exec: () => "", cacheFile: join(tmp("fab401-"), "t.json") }), fetchFn, { waitScale: 0 });
    await expect(client.request("GET", "/workspaces")).rejects.toThrow(/not signed in to Fabric/);
    expect(calls).toBe(2);
  });
});

describe("the commands renew a token too: a stale cache file, a wait that outlives its token", () => {
  const WS = "11111111-1111-1111-1111-111111111111";
  const JOB = "99999999-9999-9999-9999-999999999999";
  // az as the commands call it; every answer is counted
  const azGives = (token: string, asked: string[][]) => (cmd: string, args: string[]) => {
    if (cmd !== "az") throw new Error(`unexpected ${cmd}`);
    asked.push(args);
    return JSON.stringify({ accessToken: token, expires_on: Math.floor(Date.now() / 1000) + 3600 });
  };
  function setup(routes: Parameters<typeof fakeFetch>[0]) {
    const dir = tmp("fab401-");
    const cache = join(dir, "token");
    writeFileSync(`${cache}.fabric`, JSON.stringify({ token: "stale", expiresAt: Date.now() + 3_600_000 }));
    const f = fakeFetch(routes);
    const { ctx, lines, errs } = ctxFor(dir, f.fn);
    const asked: string[][] = [];
    ctx.env = { ...ctx.env, DPEK_POLL_MS: "0" };
    ctx.exec = azGives("fresh", asked);
    ctx.tokenCache = cache;
    return { ctx, lines, errs, asked, sent: () => f.calls.map((c) => c.headers.Authorization) };
  }

  it("dpek fabric workspaces: a stale token in the cache file is refused once, az is asked once, the command works", async () => {
    const s = setup([{ match: /\/v1\/workspaces$/, respond: (c) => (c.headers.Authorization === "Bearer fresh" ? { body: { value: [{ id: WS, displayName: "DEV-test-project" }] } } : { status: 401, text: "" }) }]);
    expect(await main(["fabric", "workspaces"], s.ctx)).toBe(0);
    expect(s.sent()).toEqual(["Bearer stale", "Bearer fresh"]);
    expect(s.asked).toHaveLength(1);
    expect(s.lines.join("\n")).toContain("DEV-test-project");
  });

  it("dpek fabric run --wait: the token is refused in the middle of the wait; the wait goes on to the result", async () => {
    let polls = 0;
    const ok = (c: { headers: Record<string, string> }, answer: object) => (c.headers.Authorization === "Bearer stale" && polls >= 3 ? { status: 401, text: "" } : answer);
    const s = setup([
      { match: /\/v1\/workspaces$/, respond: (c) => ok(c, { body: { value: [{ id: WS, displayName: "DEV-test-project" }] } }) },
      { match: /\/items$/, respond: (c) => ok(c, { body: { value: [{ id: "nb-1", displayName: "nb_long", type: "Notebook" }] } }) },
      { method: "POST", match: /\/jobs\/instances\?jobType=RunNotebook$/, respond: (c) => ok(c, { status: 202, headers: { location: `https://api.fabric.microsoft.com/v1/workspaces/${WS}/items/nb-1/jobs/instances/${JOB}` } }) },
      { match: new RegExp(`/jobs/instances/${JOB}$`), respond: (c) => (polls++, ok(c, { body: { id: JOB, status: polls < 6 ? "InProgress" : "Completed" } })) },
    ]);
    expect(await main(["fabric", "run", "--workspace", "DEV-test-project", "--item", "nb_long", "--wait"], s.ctx)).toBe(0);
    expect(s.errs.join("\n")).not.toContain("not signed in");
    expect(s.lines.join("\n")).toContain(`job ${JOB}: Completed`);
    expect(s.asked).toHaveLength(1);
  });

  it("a token that ends during a long command is asked for again two minutes before its end, not used until Fabric refuses it", async () => {
    const dir = tmp("fab401-");
    const cacheFile = join(dir, "token.json");
    const t0 = Date.parse("2026-03-01T12:00:00Z");
    let now = t0;
    writeFileSync(cacheFile, JSON.stringify({ token: "old", expiresAt: t0 + 10 * 60_000 }));
    let azCalls = 0;
    const exec = () => (azCalls++, JSON.stringify({ accessToken: "new", expires_on: Math.floor(now / 1000) + 3600 }));
    const auth = makeFabricAuth({ env: {}, exec, cacheFile, now: () => now });
    expect(await auth()).toBe("Bearer old");
    now = t0 + 7 * 60_000;
    expect(await auth()).toBe("Bearer old");
    expect(azCalls).toBe(0);
    now = t0 + 9 * 60_000;
    expect(await auth()).toBe("Bearer new");
    now = t0 + 40 * 60_000;
    expect(await auth()).toBe("Bearer new");
    expect(azCalls).toBe(1);
    // a token from the environment has no end the CLI knows: it is used as long as the command runs
    const fixed = makeFabricAuth({ env: { DPEK_FABRIC_TOKEN: "x" }, exec, cacheFile: join(dir, "other.json"), now: () => now });
    expect(await fixed()).toBe("Bearer x");
    now = t0 + 24 * 3600_000;
    expect(await fixed()).toBe("Bearer x");
    expect(azCalls).toBe(1);
  });

  it("a refused token from the environment leaves the az token cache alone", async () => {
    const dir = tmp("fab401-");
    const cacheFile = join(dir, "token.json");
    writeFileSync(cacheFile, JSON.stringify({ token: "az-token", expiresAt: Date.now() + 3_600_000 }));
    const auth = makeFabricAuth({ env: { DPEK_FABRIC_TOKEN: "x" }, exec: () => "", cacheFile });
    expect(await auth()).toBe("Bearer x");
    auth.invalidate!();
    expect(existsSync(cacheFile)).toBe(true);
  });
});
