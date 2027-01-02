import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { AdoClient, parseRemote } from "../src/lib/ado.js";
import { cachedFetch, newAdoCacheProcess } from "../src/lib/adoCache.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";

/**
 * The network budget per command, next to the process budget (process-budget.test.ts): Azure DevOps reads that an agent
 * repeats from one dpek call to the next come from the short disk cache, and every write shows the fresh state.
 */
function storyRepo() {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", "repositories:\n  - name: test-repo\n    defaultTarget: main\nbranches:\n  protected: [main]\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: team"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", "feature/77-export"]);
  sh(dir, ["config", "user.name", "Test"]);
  sh(dir, ["config", "user.email", "test@example.invalid"]);
  return dir;
}

function world() {
  const state = { title: "Export orders", description: "## Summary\n\nExports the orders.\n" };
  const pr = () => ({ pullRequestId: 5, title: state.title, status: "active", description: state.description, sourceRefName: "refs/heads/feature/77-export", targetRefName: "refs/heads/main" });
  const routes: Route[] = [
    { match: /_apis\/wit\/workitems\/77/, respond: () => ({ body: { id: 77, fields: { "System.Title": "Export orders", "System.State": "Active" } } }) },
    { match: /pullrequests\?/, respond: () => ({ body: { value: [pr()] } }) },
    { match: /pullrequests\/5\?/, respond: () => ({ body: pr() }) },
    { method: "PATCH", match: /pullrequests\/5\?/, respond: (c) => (Object.assign(state, c.body), { body: pr() }) },
    { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [] } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
  ];
  const f = fakeFetch(routes);
  const cfg = tmp("dpek-cfg-");
  const env = { DPEK_ADO_PAT: "synthetic-pat", DPEK_HOME: tmp("dpek-home-"), DPEK_CONFIG_HOME: cfg };
  const cached = cachedFetch(f.fn, env);
  /** One dpek process: what it asked Azure DevOps over the network. */
  const run = async (dir: string, argv: string[]) => {
    newAdoCacheProcess();
    const before = f.calls.length;
    const c = ctxFor(dir, cached);
    c.ctx.env = env;
    const code = await main(argv, c.ctx);
    return { code, out: c.lines.join("\n"), err: c.errs.join("\n"), net: f.calls.slice(before) };
  };
  return { run, cfg, state, calls: f.calls };
}

afterEach(() => newAdoCacheProcess());

describe("complete Azure DevOps responses across processes", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function cache(respond: Route["respond"]) {
    const cfg = tmp("dpek-cache-");
    dirs.push(cfg);
    const f = fakeFetch([{ match: /_apis\/test\/runs\?/, respond }]);
    const remote = parseRemote("https://dev.azure.com/ferron-test/test-project/_git/test-repo");
    const client = new AdoClient(remote, async () => "Basic synthetic", cachedFetch(f.fn, { DPEK_CONFIG_HOME: cfg }, () => 1));
    const read = () => client.request("GET", "test/runs", { requireComplete: true });
    return { client, read, calls: f.calls, dir: join(cfg, "ado-cache") };
  }

  it.each(["range", "empty range", "206", "multipart"])("does not reuse a partial response or a superseded full answer (%s)", async kind => {
    const headers: Record<string, string> = {};
    if (kind === "range" || kind === "empty range") headers["Content-Range"] = kind === "range" ? "items 0-0/2" : "";
    if (kind === "multipart") headers["content-type"] = 'multipart/related; type="application/json"';
    const body = { value: [{ id: 1 }] };
    let partial = false;
    const { client, read, calls } = cache(() => partial ? { status: kind === "206" ? 206 : 200, headers, body } : { body });
    const other = () => client.request("GET", "test/runs", { query: { buildId: 2 }, requireComplete: true });
    await other();
    expect((await read()).data).toEqual(body);
    partial = true; // A second read in the same process polls the live endpoint.
    await expect(read()).rejects.toThrow(/complete response/);
    newAdoCacheProcess();
    await expect(read()).rejects.toThrow(/complete response/);
    expect((await other()).data).toEqual(body);
    expect(calls).toHaveLength(4);
  });

  it("refreshes an older entry with unknown range metadata once and reuses the full replacement", async () => {
    const body = { value: [{ id: 1 }, { id: 2 }] };
    const { dir, read, calls } = cache(() => ({ body }));
    await read();
    const [file] = readdirSync(dir);
    write(dir, file, JSON.stringify({ t: 1, by: "older-process", status: 200,
      headers: { "content-type": "application/json" }, body: JSON.stringify({ value: [{ id: 1 }] }) }));
    newAdoCacheProcess();
    expect((await read()).data).toEqual(body);
    newAdoCacheProcess();
    expect((await read()).data).toEqual(body);
    expect(calls).toHaveLength(2);
  });

  it("replays both pages with the exact continuation token, keeping only the required headers", async () => {
    const next = "second+/=";
    const { client, dir, read, calls } = cache(c => new URL(c.url).searchParams.get("continuationToken") === next
      ? { body: { value: [2] } }
      : { body: { value: [1] }, headers: { "x-ms-continuationtoken": next, "set-cookie": "private", authorization: "private" } });
    expect(await client.list("test/runs")).toEqual([1, 2]);
    newAdoCacheProcess();
    await expect(read()).rejects.toThrow(/complete response/);
    expect(await client.list("test/runs")).toEqual([1, 2]);
    expect(calls).toHaveLength(2);
    for (const file of readdirSync(dir)) expect(readFileSync(join(dir, file), "utf8")).not.toMatch(/set-cookie|authorization|private|Basic synthetic/i);
  });

  it("preserves even an empty continuation header for readers requiring one complete response", async () => {
    const { read, calls } = cache(() => ({ body: { value: [1] }, headers: { "x-ms-continuationtoken": "" } }));
    await expect(read()).rejects.toThrow(/complete response/);
    newAdoCacheProcess();
    await expect(read()).rejects.toThrow(/complete response/);
    expect(calls).toHaveLength(1);
  });

  it("does not store a page whose continuation header looks like a credential", async () => {
    let partial = false;
    const { read, calls } = cache(() => ({ body: { value: [1] },
      headers: partial ? { "x-ms-continuationtoken": "Bearer synthetic-example-only" } : undefined }));
    await read();
    partial = true;
    await expect(read()).rejects.toThrow(/complete response/);
    newAdoCacheProcess();
    await expect(read()).rejects.toThrow(/complete response/);
    expect(calls).toHaveLength(3);
  });
});

describe("network budget: repeated Azure DevOps reads come from the short cache", () => {
  it("status twice: the second asks Azure DevOps nothing; --fresh asks again", async () => {
    const dir = storyRepo();
    const w = world();
    const first = await w.run(dir, ["status", "--json"]);
    expect(first.code, first.err).toBe(0);
    expect(first.net.length).toBeGreaterThanOrEqual(2); // the work item and the pull requests of the branch
    const second = await w.run(dir, ["status", "--json"]);
    expect(JSON.parse(second.out).pr).toMatchObject({ id: 5 });
    expect(second.net, second.net.map((c) => c.url).join("\n")).toEqual([]);
    const fresh = await w.run(dir, ["status", "--json", "--fresh"]);
    expect(fresh.code, fresh.err).toBe(0);
    expect(fresh.net.length).toBe(first.net.length);
  });

  it("pr update reads the pull request live and its write drops the cache: the next status shows the new title", async () => {
    const dir = storyRepo();
    const w = world();
    await w.run(dir, ["status", "--json"]);
    const upd = await w.run(dir, ["pr", "update", "--pr", "5", "--title", "Export orders to CSV"]);
    expect(upd.code, upd.err).toBe(0);
    expect(upd.net.filter((c) => c.method === "GET" && /pullrequests\/5\?/.test(c.url))).toHaveLength(1); // live, not the cached copy
    expect(w.state.title).toBe("Export orders to CSV");
    const after = await w.run(dir, ["status", "--json"]);
    expect(JSON.parse(after.out).pr.title).toBe("Export orders to CSV");
    expect(after.net.filter((c) => /pullrequests\?/.test(c.url))).toHaveLength(1); // fresh after the write
  });

  it("a git push drops the pull request answers; the cache keeps no credential and stays small", async () => {
    const dir = storyRepo();
    const w = world();
    await w.run(dir, ["status", "--json"]);
    const kept = readdirSync(join(w.cfg, "ado-cache"));
    expect(kept.some((n) => n.startsWith("pr-"))).toBe(true);
    for (const n of kept) expect(readFileSync(join(w.cfg, "ado-cache", n), "utf8")).not.toMatch(/synthetic-pat|Authorization|Basic /);
    write(dir, "src/orders/export.py", "def export(): return 1\n");
    const c = await w.run(dir, ["commit", "--type", "feat", "--subject", "export orders", "--push"]);
    expect(c.code, c.err).toBe(0);
    expect(readdirSync(join(w.cfg, "ado-cache")).filter((n) => n.startsWith("pr-"))).toEqual([]);
  });

  it("an answer kept by the same process is not served back to it (polling stays live); a secret is never kept", async () => {
    const env = { DPEK_CONFIG_HOME: tmp("dpek-cfg-") };
    const f = fakeFetch([
      { match: /build\/builds\/9\?/, respond: () => ({ body: { id: 9, status: "inProgress" } }) },
      { match: /connectionData/, respond: () => ({ body: { authenticatedUser: { id: "u1" }, accessToken: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig" } }) },
    ]);
    const get = cachedFetch(f.fn, env);
    const url = "https://dev.azure.com/ferron-org/test-project/_apis/build/builds/9?api-version=7.1";
    await get(url);
    await get(url);
    expect(f.calls).toHaveLength(2);
    newAdoCacheProcess();
    await get(url);
    expect(f.calls).toHaveLength(2);
    const who = "https://dev.azure.com/ferron-org/_apis/connectionData?api-version=7.1-preview.1";
    await get(who);
    newAdoCacheProcess();
    await get(who);
    expect(f.calls.filter((c) => /connectionData/.test(c.url))).toHaveLength(2);
  });
});
