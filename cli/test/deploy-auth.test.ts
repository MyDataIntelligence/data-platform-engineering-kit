import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RESOURCES } from "../src/lib/fabric-auth.js";
import { FabricClient } from "../src/lib/fabric.js";
import { connections, items } from "../src/lib/deploy/bindings.js";
import type { Action } from "../src/lib/deploy/operations.js";
import { checkConnection, Workspace } from "../src/lib/deploy/workspace.js";
import { fixture } from "./deploy-fixtures.js";
import { ctxFor, fakeFetch } from "./helpers.js";

function setup(env: string[] = []) {
  const { dir, t } = fixture();
  const row = { displayName: t.workspace, type: "Workspace", id: randomUUID() };
  const gitProviderDetails = { gitProviderType: "AzureDevOps", organizationName: t.remote.org, projectName: t.remote.project,
    repositoryName: t.repo, branchName: t.branch, directoryName: "/" };
  const connected = { gitConnectionState: "ConnectedAndInitialized", gitProviderDetails };
  const visible = [row];
  // Fabric lists physical resources once, even when multiple pipeline variables refer to them.
  const services = [...new Set(Object.values(connections))].map(role => ({
    displayName: role.startsWith("sql_") ? `sql_lh_conn_${t.repo}_sample_${role.slice(4)}`
      : `${role}_${role === "notebook" ? "connection" : "conn"}_${t.repo}_test`,
    type: "Connection", id: randomUUID(), role,
  }));
  const assets = Object.entries(items).filter(([key]) => !key.startsWith("LAKEHOUSE_")).map(([key, displayName]) => ({
    displayName, type: key.startsWith("PL_") ? "DataPipeline" : key.endsWith("_FOLDER_ID") ? "Folder" : "Lakehouse",
    id: randomUUID(), key,
  }));
  const api = fakeFetch([
    { match: /\/workspaces$/, respond: () => ({ body: { value: visible } }) },
    { match: /\/git\/connection$/, respond: () => ({ body: connected }) },
    { match: /\/connections\?continuationToken=pg2/, respond: () => ({ body: { value: services.slice(1) } }) },
    { match: /\/connections$/, respond: () => ({ body: { value: services.slice(0, 1), continuationToken: "pg2" } }) },
    { match: /\/items$/, respond: () => ({ body: { value: assets.filter(x => x.type !== "Folder") } }) },
    { match: /\/folders$/, respond: () => ({ body: { value: assets.filter(x => x.type === "Folder") } }) },
  ]);
  const { ctx } = ctxFor(dir, api.fn);
  const claims: Record<string, unknown> = {
    upn: "tester@example.invalid", tid: randomUUID(), oid: randomUUID(), scp: "Read", idtyp: "user", exp: Math.floor(Date.now()/1000) + 3600,
  };
  ctx.env.AZURE_TENANT_ID = String(claims.tid);
  const requested: string[] = [];
  ctx.exec = (cmd, args) => {
    if (cmd !== "az" || args[1] !== "get-access-token") throw new Error("Unexpected command");
    const resource = args[3];
    requested.push(resource);
    const payload = Buffer.from(JSON.stringify({ aud: resource, ...claims })).toString("base64url");
    return JSON.stringify({ accessToken: "fixture." + payload + ".test", expires_on: claims.exp });
  };
  const create = () => new Workspace(ctx, t, [{ source: { env: Object.fromEntries(env.map(k => [k, "requested"])) } }] as Action[]);
  return { ctx, t, claims, row, connected, gitProviderDetails, visible, services, assets, api, requested, create };
}

afterEach(() => vi.restoreAllMocks());

describe("personal Fabric connection and identity checks", () => {
  it("uses only the requested audiences and pages through service connections without provisioning", async () => {
    const f = setup([...Object.keys(connections), ...Object.keys(items), "ONELAKE_STORAGE_TOKEN"]);
    const w = f.create();
    expect(await w.verify()).toBe(f.row.id);
    expect(f.requested).toEqual([RESOURCES.fabric, RESOURCES.storage]);
    expect(f.api.calls.some(c => c.url.includes("continuationToken=pg2"))).toBe(true);
    const ids = { WORKSPACE_ID: w.id!,
      ...Object.fromEntries(Object.entries(connections).map(([key, role]) => [key, f.services.find(s => s.role === role)!.id])),
      ...Object.fromEntries(Object.entries(items).map(([key, name]) => [key, f.assets.find(a => a.displayName === name)!.id])),
    };
    await w.verifyIds(ids);
    await expect(w.verifyIds({ ...ids, WORKSPACE_ID: randomUUID() })).rejects.toThrow(/workspace ID/);
    await expect(w.verifyIds({ ...ids, DBT_CONNECTION_ID: randomUUID() })).rejects.toThrow(/does not match/);
    await expect(w.verifyIds({ ...ids, PIPELINE_CONNECTION_ID: randomUUID() })).rejects.toThrow(/does not match/);
    await expect(w.verifyIds({ ...ids, LAKEHOUSE_RAW_ID: randomUUID() })).rejects.toThrow(/inconsistent/);
    const moved = f.assets.at(-1)!;
    moved.id = randomUUID();
    await expect(w.verifyIds(ids)).rejects.toThrow(/inconsistent/);
    f.services[0].id = randomUUID();
    await expect(w.verify()).rejects.toThrow(/changed/);
    expect(f.api.calls.every(c => c.method === "GET")).toBe(true);
  });

  it("accepts a verified branch connection without access to any shared Git connection and rechecks workspace identity", async () => {
    const f = setup();
    f.gitProviderDetails.branchName = "refs/heads/" + f.t.branch;
    const w = f.create();
    await w.verify();
    expect(f.requested).toEqual([RESOURCES.fabric]);
    expect(f.api.calls.some(c => c.url.includes("/connections"))).toBe(false);
    f.row.id = randomUUID();
    await expect(w.verify()).rejects.toThrow(/workspace ID changed/);
    expect(f.api.calls.filter(c => c.url.includes("/git/connection"))).toHaveLength(1);
    for (const [k,v] of Object.entries({ gitProviderType: "GitHub", organizationName: "another", projectName: "wrong",
      repositoryName: "different", branchName: "feature/other/sample", directoryName: "/sub" })) {
      expect(() => checkConnection(f.t, { ...f.connected, gitProviderDetails: { ...f.gitProviderDetails, [k]: v } })).toThrow(k);
    }
    expect(() => checkConnection(f.t, { ...f.connected, gitConnectionState: "Connected" })).toThrow(/initialized/);
  });

  it.each(["absent", "similar", "duplicate", "other type"])("stops on %s without writing", async what => {
    const f = setup(["PIPELINE_CONNECTION_ID"]);
    if (what === "absent") f.visible.splice(0);
    if (what === "similar") f.row.displayName = "Shared " + f.row.displayName;
    if (what === "duplicate") f.visible.push({ ...f.row, id: randomUUID() });
    if (what === "other type") f.row.type = "Personal";
    await expect(f.create().verify()).rejects.toThrow(/visible/);
    expect(f.api.calls.every(c => c.method === "GET")).toBe(true);
  });

  it.each(Object.keys(connections))("requires exactly one matching %s across all pages", async key => {
    const f = setup([key]);
    const index = f.services.findIndex(s => s.role === connections[key]);
    const [wanted] = f.services.splice(index, 1);
    await expect(f.create().verify()).rejects.toThrow(/visible/);
    f.services.push(wanted);
    expect(await f.create().verify()).toBe(f.row.id);
    f.services.unshift({ ...wanted, id: randomUUID() });
    await expect(f.create().verify()).rejects.toThrow(/visible/);
    expect(f.api.calls.every(c => c.method === "GET")).toBe(true);
  });

  it.each([401,403,404,429,500,502,503,504])("keeps a failed access check distinct from an absent workspace (%i)", async status => {
    const f = setup();
    const api = fakeFetch([{ match: /\/workspaces$/, respond: () => ({ status, body: { message: "simulated" } }) }]);
    f.ctx.fetch = api.fn;
    vi.spyOn(FabricClient.prototype, "wait").mockResolvedValue();
    await expect(f.create().verify()).rejects.toMatchObject({ status });
    expect(api.calls.every(c => c.method === "GET" && c.url.endsWith("/workspaces"))).toBe(true);
    expect(api.calls.length).toBeLessThanOrEqual(6);
  });

  it("rejects a timeout, no login, token overrides and app credentials before a write", async () => {
    const f = setup();
    f.ctx.fetch = async () => { throw new Error("simulated timeout"); };
    vi.spyOn(FabricClient.prototype, "wait").mockResolvedValue();
    await expect(f.create().verify()).rejects.toThrow(/timeout|unreachable|reach/i);
    const g = setup();
    g.ctx.exec = () => { throw new Error("az login required"); };
    await expect(g.create().verify()).rejects.toThrow(/az login|sign/i);
    for (const env of [{ DPEK_FABRIC_TOKEN: "fixture" }, { DPEK_ONELAKE_TOKEN: "fixture" }, { AZURE_CLIENT_ID: "a", AZURE_CLIENT_SECRET: "b" }]) {
      g.ctx.env = { ...f.ctx.env, ...env };
      expect(g.create).toThrow(/personal/);
    }
    expect(g.api.calls).toEqual([]);
  });

  it.each([{ exp: 1 }, { tid: "other" }, { scp: null }, { oid: "" }, { idtyp: "app" }, { aud: RESOURCES.sql }])("refuses an unsuitable token %j", async change => {
    const f = setup();
    Object.assign(f.claims, change);
    await expect(f.create().verify()).rejects.toThrow(/sign-in/);
    expect(f.api.calls).toEqual([]);
  });

  it("does not mix two accounts across Fabric and storage", async () => {
    const f = setup();
    const w = f.create();
    await w.verify();
    f.claims.oid = randomUUID();
    await expect(w.token("storage")).rejects.toThrow(/account or tenant changed/);
    expect(f.requested).toEqual([RESOURCES.fabric, RESOURCES.storage]);
  });
});
