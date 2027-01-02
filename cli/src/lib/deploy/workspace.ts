import type { Ctx } from "../context.js";
import { FabricIdentity, RESOURCES, tokenClaims } from "../fabric-auth.js";
import { branchWorkspace } from "../fabric-diag.js";
import { FabricClient, fabricWorkspaces } from "../fabric.js";
import { refuseNeverTouch } from "../never-touch.js";
import { connections, items } from "./bindings.js";
import { fail, guardTarget, hash, uuid, type Target } from "./model.js";
import type { Action } from "./operations.js";
import type { Vars } from "./pipeline.js";

export function checkConnection(t: Target, data: any) {
  const g = data?.gitProviderDetails;
  if (data?.gitConnectionState !== "ConnectedAndInitialized") fail("Fabric Git is not connected and initialized. Check the authorised provisioning pipeline.");
  const expected: Vars = { gitProviderType: "AzureDevOps", organizationName: t.remote.org, projectName: t.remote.project, repositoryName: t.repo };
  for (const [k, v] of Object.entries(expected)) {
    if (typeof g?.[k] !== "string" || g[k].toLowerCase() !== v.toLowerCase()) fail(`Fabric Git ${k} does not match the selected repository.`);
  }
  if (g.branchName !== t.branch && g.branchName !== "refs/heads/" + t.branch) fail("Fabric Git branchName differs from the full feature branch.");
  if (!["", "/"].includes(g.directoryName)) fail("Fabric Git directoryName must be the repository root.");
}

interface Named { displayName: string; id: string; type?: string }
function unique(list: Named[], name: string, label: string) {
  const matches = list.filter(x => x.displayName === name);
  if (matches.length !== 1 || !uuid.test(matches[0].id))
    fail(`Expected one visible ${label} named ${name}. Found ${matches.length}. Check access and duplicate names before deploying.`);
  return matches[0].id;
}

/** Never provision, reconnect or initialise Git from a local run. Resolve and compare again before each write. */
export class Workspace {
  private readonly auth: FabricIdentity;
  private readonly client: FabricClient;
  private readonly required: Set<string>;
  private readonly connectionIds: Vars = {};
  user?: string;
  id?: string;
  constructor(private readonly ctx: Ctx, private readonly t: Target, actions: Action[]) {
    this.required = new Set(actions.flatMap(a => Object.keys(a.source.env)));
    this.auth = new FabricIdentity({ env: ctx.env, fetch: ctx.fetch, exec: ctx.exec, now: ctx.now, tokenCache: ctx.tokenCache });
    if (this.auth.resolve().kind !== "user" || ctx.env.DPEK_ONELAKE_TOKEN) fail("Use a personal Azure CLI login for local deployment. Clear service principal and token overrides.");
    const get = Object.assign(async () => "Bearer " + await this.token("fabric"), { invalidate: () => this.auth.provider("fabric").invalidate?.() });
    this.client = new FabricClient(get, ctx.fetch);
  }

  async token(aud: "fabric" | "storage"): Promise<string> {
    const bearer = await this.auth.token(aud);
    const claims = tokenClaims(bearer);
    let payload;
    try { payload = JSON.parse(Buffer.from(bearer.split(".")[1], "base64url").toString("utf8")); } catch { fail(`Unusable ${aud} sign-in. Sign in again.`); }
    const now = this.ctx.now?.() ?? Date.now();
    const tenant = this.ctx.env.AZURE_TENANT_ID;
    if (!claims?.tenant || !claims.account || !claims.expires || claims.expires < now + 60_000 || !payload.oid || payload.idtyp === "app" ||
      !payload.scp || payload.aud?.replace(/\/$/, "") !== RESOURCES[aud] || (tenant && tenant.toLowerCase() !== claims.tenant.toLowerCase()))
      fail(`Check the personal ${aud} sign-in, tenant, token lifetime and audience.`);
    const user = hash(claims.tenant + "/" + payload.oid);
    if (this.user && this.user !== user) fail("Azure account or tenant changed during deployment.");
    this.user = user;
    return bearer.replace(/^Bearer\s+/i, "");
  }

  async verify() {
    const t = this.t;
    guardTarget(t);
    const list = await this.client.workspaces();
    const own = branchWorkspace(list, t.branch, ["Fabric " + t.repo], w => w.displayName);
    if (!own || own.displayName !== t.workspace || !uuid.test(own.id) || own.type !== "Workspace")
      fail(`No unique, visible feature workspace named ${t.workspace}. Check access or use authorised online provisioning. Nothing was created.`);
    refuseNeverTouch(own.id);
    for (const w of fabricWorkspaces(t.team)) {
      if (w.name.toLowerCase() !== t.workspace.toLowerCase() && w.id !== own.id) continue;
      if (w.environment !== "feature" || w.name !== t.workspace || (w.id && w.id !== own.id)) fail("This is a shared or conflicting workspace in team settings.");
    }
    if (this.id && this.id !== own.id) fail("The Fabric workspace ID changed. No further writes will start.");
    const info = await this.client.request("GET", `/workspaces/${own.id}/git/connection`);
    checkConnection(t, info.data);
    this.id = own.id;
    if (this.required.has("ONELAKE_STORAGE_TOKEN")) await this.token("storage");
    const keys = Object.keys(connections).filter(k => this.required.has(k));
    if (keys.length) {
      const visible = await this.client.list<Named>("/connections");
      for (const key of keys) {
        const name = `${connections[key]}_connection_${t.repo}_test`;
        const id = unique(visible, name, connections[key] + " connection");
        if (this.connectionIds[key] && this.connectionIds[key] !== id) fail(`${key} changed during deployment`);
        this.connectionIds[key] = id;
      }
    }
    return own.id;
  }

  async verifyIds(vars: Vars) {
    if (!this.id || vars.WORKSPACE_ID !== this.id) fail("Missing verified workspace ID");
    for (const [k, id] of Object.entries(this.connectionIds)) if (vars[k] !== id) fail(`${k} does not match the selected connection`);
    const root = `/workspaces/${this.id}`;
    const visible = await this.client.list<Named>(root + "/items");
    const folders = await this.client.list<Named>(root + "/folders");
    for (const [key, name] of Object.entries(items)) {
      if (!this.required.has(key) && !vars[key]) continue;
      const type = key.endsWith("_FOLDER_ID") ? "Folder" : key.startsWith("PL_") ? "DataPipeline" : "Lakehouse";
      const all = type === "Folder" ? folders : visible.filter(x => x.type === type);
      const legacy = type === "Lakehouse" && key.startsWith("LAKEHOUSE_") ? "Lakehouse_" + name[0].toUpperCase() + name.slice(1) : name;
      const actual = all.some(x => x.displayName === name) ? name : legacy;
      if (vars[key] !== unique(all, actual, type)) fail(`Missing or inconsistent ${key}. Check workspace visibility and pagination.`);
    }
  }
}
