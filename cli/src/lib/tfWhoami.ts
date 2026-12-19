// `dpek tf whoami`: who is signed in with az, which subscription this repository points at, and whether a write role was
// found, with the honest list of what is not checked. Reads only: az's profile file, one token through dpek's az code, and
// the role assignments of that account. Never says an account can only read: dpek cannot know that.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { azConfigDir, azToken, defaultExec } from "./auth.js";
import type { Ctx } from "./context.js";
import { whereFacts } from "./tfRepo.js";

const ARM = "https://management.azure.com";
const ARM_RESOURCE = "https://management.azure.com/";

interface ProfileSub {
  id: string;
  name?: string;
  tenantId?: string;
  tenantDisplayName?: string;
  isDefault?: boolean;
  user?: { name?: string; type?: string };
}

function profile(env: NodeJS.ProcessEnv): ProfileSub[] {
  try {
    const j = JSON.parse(readFileSync(join(azConfigDir(env), "azureProfile.json"), "utf8").replace(/^﻿/, "")) as { subscriptions?: ProfileSub[] };
    return (j.subscriptions ?? []).filter((s) => typeof s?.id === "string");
  } catch {
    return [];
  }
}

/** A role that can change something, by its name only (when its permissions cannot be read): Owner, Contributor, Administrator, Admin, Officer, Operator, Writer, Sender, User Access. */
export const isWriteRole = (role: string): boolean => /owner|contributor|administrator|\badmin\b|officer|operator|writer|\bwrite\b|sender|user access/i.test(role) && !/^[\w\s]*reader$/i.test(role.trim());

/**
 * A permission that changes something: `*`, a write, a delete or an action (listKeys/action, a data action that sets a secret).
 * Reading actions (…/read, a read/action, generateUserDelegationKey) are not.
 */
export const isWritePermission = (p: string): boolean => {
  const x = p.trim().toLowerCase();
  if (x === "*" || x.endsWith("/*")) return true;
  if (/\/read\/action$|generateuserdelegationkey\/action$/.test(x)) return false;
  return /\/(write|delete|action)$/.test(x);
};

interface RoleInfo {
  name: string;
  /** actions and dataActions of the definition; undefined when it could not be read */
  perms?: string[];
}

/** Write by the definition's own permissions; by name only when those could not be read. */
const isWrite = (r: RoleInfo): boolean => (r.perms ? r.perms.some(isWritePermission) : isWriteRole(r.name));

/** The object id in an access token (its `oid` claim); the token itself is never shown or kept. */
function oidOf(token: string): string | undefined {
  try {
    const part = token.split(".")[1];
    const json = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as { oid?: string };
    return typeof json.oid === "string" ? json.oid : undefined;
  } catch {
    return undefined;
  }
}

export interface WhoamiResult {
  signedIn: boolean;
  user?: string;
  tenant?: string;
  defaultSubscription?: { id: string; name?: string };
  repoSubscriptions: { id: string; name?: string; file: string }[];
  /** the write roles found: role and scope */
  writeRoles: { role: string; scope: string }[];
  /** how many role assignments were read in all */
  rolesRead?: number;
  /** why the roles could not be read */
  rolesError?: string;
  notChecked: string[];
}

export const NOT_CHECKED = ["PIM (rollen die je kunt activeren)", "groepen in groepen", "Entra-rollen", "eigenaar van apps of groepen", "Fabric", "Azure DevOps"];

const shortScope = (scope: string, names: Map<string, string>): string => {
  const m = /^\/subscriptions\/([0-9a-f-]{36})(.*)$/i.exec(scope);
  if (!m) return scope || "/";
  const sub = names.get(m[1].toLowerCase()) ?? m[1];
  return m[2] ? `${sub}${m[2].replace(/\/providers\/Microsoft\.\w+\//gi, "/")}` : sub;
};

export async function whoami(ctx: Ctx, root: string | undefined): Promise<WhoamiResult> {
  const subs = profile(ctx.env);
  const names = new Map(subs.map((s) => [s.id.toLowerCase(), s.name ?? s.id]));
  const def = subs.find((s) => s.isDefault) ?? subs[0];
  const repoSubscriptions = root ? whereFacts(root).subscriptions.map((s) => ({ ...s, name: names.get(s.id.toLowerCase()) })) : [];
  const out: WhoamiResult = {
    signedIn: subs.length > 0,
    user: def?.user?.name,
    tenant: def?.tenantDisplayName ?? def?.tenantId,
    defaultSubscription: def ? { id: def.id, name: def.name } : undefined,
    repoSubscriptions,
    writeRoles: [],
    notChecked: NOT_CHECKED,
  };
  if (!out.signedIn) return out;
  // the subscriptions to look in: those the repository names, else az's default one
  const look = repoSubscriptions.length ? repoSubscriptions.map((s) => s.id) : def ? [def.id] : [];
  let token: string;
  try {
    token = azToken(ctx.exec ?? defaultExec, !ctx.exec, ctx.env, ARM_RESOURCE, ctx.now ?? Date.now).accessToken;
  } catch {
    out.rolesError = "az gaf geen token voor Azure Resource Manager (dpek doctor)";
    return out;
  }
  const oid = oidOf(token);
  if (!oid) {
    out.rolesError = "het token noemt geen object-id";
    return out;
  }
  const headers = { Authorization: `Bearer ${token}` };
  const roleInfo = new Map<string, RoleInfo>();
  const byName = new Set<string>();
  let read = 0;
  for (const sub of look) {
    const url = `${ARM}/subscriptions/${sub}/providers/Microsoft.Authorization/roleAssignments?$filter=${encodeURIComponent(`assignedTo('${oid}')`)}&api-version=2022-04-01`;
    const r = await ctx.fetch(url, { headers });
    if (!r.ok) {
      out.rolesError = `rollen op ${names.get(sub.toLowerCase()) ?? sub} niet te lezen (HTTP ${r.status})`;
      continue;
    }
    const list = ((await r.json()) as { value?: { properties?: { roleDefinitionId?: string; scope?: string } }[] }).value ?? [];
    read += list.length;
    for (const a of list) {
      const defId = a.properties?.roleDefinitionId;
      if (!defId) continue;
      if (!roleInfo.has(defId)) {
        const d = await ctx.fetch(`${ARM}${defId}?api-version=2022-04-01`, { headers });
        type Def = { properties?: { roleName?: string; permissions?: { actions?: string[]; dataActions?: string[] }[] } };
        const body = d.ok ? ((await d.json()) as Def) : undefined;
        const perms = body?.properties?.permissions;
        roleInfo.set(defId, { name: body?.properties?.roleName ?? "?", ...(perms ? { perms: perms.flatMap((x) => [...(x.actions ?? []), ...(x.dataActions ?? [])]) } : {}) });
      }
      const info = roleInfo.get(defId)!;
      if (!info.perms) byName.add(info.name);
      if (isWrite(info)) out.writeRoles.push({ role: info.name, scope: shortScope(a.properties?.scope ?? "", names) });
    }
  }
  out.rolesRead = read;
  // a role whose permissions could not be read was judged by its name: said in the list of what is not checked
  if (byName.size) out.notChecked = [...NOT_CHECKED, `de rechten van ${[...byName].join(", ")} (alleen op naam beoordeeld)`];
  return out;
}

export function formatWhoami(w: WhoamiResult): string {
  if (!w.signedIn) return ["Niet ingelogd met az (het az-profiel heeft geen account).", "dpek tf plan --pr <id> en dpek tf where werken zonder az-login.", `Niet gecontroleerd: ${w.notChecked.join(", ")}.`].join("\n");
  const l: string[] = [];
  l.push(`Je bent ingelogd als ${w.user ?? "(onbekende gebruiker)"}, tenant ${w.tenant ?? "?"}`);
  if (w.defaultSubscription) l.push(`Standaard-subscription van az: ${w.defaultSubscription.name ?? w.defaultSubscription.id}`);
  l.push(w.repoSubscriptions.length ? `Subscription voor deze repo: ${w.repoSubscriptions.map((s) => `${s.name ?? s.id} (uit ${s.file})`).join(", ")}` : "Subscription voor deze repo: niet gevonden in de bestanden (staat hij in de pipeline of een variable group?)");
  if (w.writeRoles.length) l.push(`Schrijfrol gevonden: ${w.writeRoles.map((r) => `${r.role} op ${r.scope}`).join(", ")}`);
  else if (w.rolesError) l.push(`Schrijfrol: niet vast te stellen, ${w.rolesError}.`);
  else l.push(`Geen schrijfrol gevonden (niet volledig gecontroleerd; ${w.rolesRead ?? 0} roltoewijzing(en) gelezen).`);
  l.push(`Niet gecontroleerd: ${w.notChecked.join(", ")}.`);
  l.push(w.writeRoles.length ? "Let op: met dit account kan een commando buiten dpek echt iets wijzigen." : "Let op: geen schrijfrol gevonden is geen garantie; wat hierboven niet gecontroleerd is, kan wel schrijven.");
  return l.join("\n");
}
