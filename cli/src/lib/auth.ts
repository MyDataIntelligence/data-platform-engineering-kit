import { createHash } from "node:crypto";
import { spawn, spawnSync } from "./proc.js";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { stateFile } from "./configHome.js";
import { DpekError } from "./errors.js";

export const ADO_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798";

/**
 * Gives the Authorization header. `renew` (az tokens) drops the token after a 401 so the next call asks for a new one.
 * `org` says which organisation (and repository) the header is for (az's sign-in remembered for it is then used at once); `tenant` is
 * called when the organisation refuses the header and names its tenant: true when another az sign-in is tried next;
 * `accepted` when the organisation took that one (it is then remembered); `advice` is the message when it keeps refusing.
 * (Defined here, not in ado.ts: this file is also read by the VS Code extension's type check, which has no fetch types.)
 */
export type AuthProvider = (() => Promise<string>) & { renew?: (used?: string) => boolean; org?: (org: string, where?: RemoteWhere) => void; tenant?: (tenantId: string) => boolean; accepted?: () => void; advice?: () => string };

/** The repository a header is for, as far as git's credential helper needs it (`host`: an <org>.visualstudio.com remote). */
export interface RemoteWhere {
  project?: string;
  repo?: string;
  host?: string;
}

export type Exec = (cmd: string, args: string[], input?: string) => string;

export const defaultExec: Exec = (cmd, args, input) => {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    input,
    shell: process.platform === "win32" && cmd === "az",
    timeout: 30000,
  });
  if (r.error || r.status !== 0) throw new Error(r.error?.message ?? (r.stderr || "").trim());
  return r.stdout;
};

export interface AuthDeps {
  env?: NodeJS.ProcessEnv;
  exec?: Exec;
  cacheFile?: string;
  now?: () => number;
  /** Where the tenant of each organisation is remembered (default: ado-tenants.json in the dpek home; none with an injected exec). */
  tenantFile?: string;
}

/** Which of az's sign-ins gives the token: a subscription of that account, or a tenant for the default account. */
export interface AzAccountArg {
  subscription?: string;
  tenant?: string;
}

/** The az option that picks the sign-in: `--subscription <id>` (the account of that subscription) or `--tenant <id>`. */
export const azAccountArgs = (a: AzAccountArg): string[] => (a.subscription ? ["--subscription", a.subscription] : a.tenant ? ["--tenant", a.tenant] : []);

/** One sign-in az knows: a subscription (or a tenant-level account) with its tenant and user. */
export interface AzAccount {
  id: string;
  tenantId: string;
  isDefault: boolean;
  user?: string;
}

/** The sign-ins in az's profile file, read without starting az. Empty when az was never signed in. */
export function azAccounts(env: NodeJS.ProcessEnv): AzAccount[] {
  try {
    const j = JSON.parse(readFileSync(join(azConfigDir(env), "azureProfile.json"), "utf8").replace(/^﻿/, "")) as { subscriptions?: { id?: unknown; tenantId?: unknown; isDefault?: unknown; user?: { name?: unknown } }[] };
    return (j.subscriptions ?? [])
      .filter((s) => typeof s?.id === "string" && typeof s?.tenantId === "string")
      .map((s) => ({ id: s.id as string, tenantId: (s.tenantId as string).toLowerCase(), isDefault: s.isDefault === true, ...(typeof s.user?.name === "string" ? { user: s.user.name } : {}) }));
  } catch {
    return [];
  }
}

/**
 * The az sign-in for an organisation of tenant `tenant`, when az's default one is refused there: a subscription of another
 * account in that tenant, else the default account asked for that tenant (a guest there). Nothing when az has no sign-in,
 * or when its default one already is of that tenant: then the refusal is about access, not about the account.
 */
export function azAccountFor(env: NodeJS.ProcessEnv, tenant: string): AzAccountArg | undefined {
  const t = tenant.toLowerCase();
  const all = azAccounts(env);
  if (!all.length) return undefined;
  if (all.find((a) => a.isDefault)?.tenantId === t) return undefined;
  const other = all.find((a) => a.tenantId === t);
  return other ? { subscription: other.id } : { tenant: t };
}

type TenantHints = Record<string, AzAccountArg & { tenant: string }>;

const defaultTenantFile = (env: NodeJS.ProcessEnv) => join(env.DPEK_HOME || join(homedir(), ".dpek"), "ado-tenants.json");

function readTenants(file: string | undefined): TenantHints {
  if (!file) return {};
  try {
    const j = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as TenantHints;
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}

function writeTenants(file: string | undefined, change: (h: TenantHints) => void): void {
  if (!file) return;
  try {
    const h = readTenants(file);
    change(h);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(h, null, 1));
  } catch {
    /* remembering is optional: the next command finds the tenant again from the refusal */
  }
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The Entra tenant an Azure DevOps organisation names when it refuses a request (X-VSS-ResourceTenant, else the
 * authorization_uri of WWW-Authenticate). Nothing for an organisation without a tenant (all zeros: Microsoft accounts).
 */
export function tenantOfRefusal(headers: { get(name: string): string | null }): string | undefined {
  const fromUri = /authorization_uri=https:\/\/login\.[a-z.]+\/([0-9a-f-]{36})/i.exec(headers.get("www-authenticate") ?? "")?.[1];
  for (const t of [headers.get("x-vss-resourcetenant")?.trim(), fromUri]) {
    if (t && GUID.test(t) && !/^[0-]+$/.test(t)) return t.toLowerCase();
  }
  return undefined;
}

const basic = (pat: string) => `Basic ${Buffer.from(`:${pat}`).toString("base64")}`;

/** The az config folder (`AZURE_CONFIG_DIR`, else `~/.azure`). */
export const azConfigDir = (env: NodeJS.ProcessEnv) => env.AZURE_CONFIG_DIR || join(env.USERPROFILE || env.HOME || homedir(), ".azure");

/** False when az has no signed-in account at all (no profile, or no subscriptions/tenants): then asking az only costs 1-3 s. */
export function azLoginLikely(env: NodeJS.ProcessEnv): boolean {
  try {
    const j = JSON.parse(readFileSync(join(azConfigDir(env), "azureProfile.json"), "utf8").replace(/^﻿/, "")) as { subscriptions?: unknown[] };
    return Array.isArray(j.subscriptions) && j.subscriptions.length > 0;
  } catch {
    return false;
  }
}

/** Changes when the user signs in or out with az: the profile and the token cache. */
function azSignature(env: NodeJS.ProcessEnv): string {
  const dir = azConfigDir(env);
  return ["azureProfile.json", "msal_token_cache.bin", "msal_token_cache.json"].map((f) => (existsSync(join(dir, f)) ? String(statSync(join(dir, f)).mtimeMs) : "-")).join(",");
}

/** Changes when the user signs in with az or sets another PAT (a short hash of the PAT, never the PAT itself). */
export function signInSignature(env: NodeJS.ProcessEnv): string {
  const pat = env.DPEK_ADO_PAT || env.AZURE_DEVOPS_EXT_PAT;
  return `${azSignature(env)}|${pat ? createHash("sha256").update(pat).digest("hex").slice(0, 12) : "-"}`;
}

/** A cached az token this close to its end is renewed in the background (it is still used meanwhile). */
export const REFRESH_AHEAD_MS = 15 * 60_000;

/**
 * Renews an az token in a detached `dpek token refresh` process: the command that noticed keeps the valid token and
 * does not wait the 3-12 s az needs on a slow machine. One renewal per cache file at a time (a lock file of 2 minutes).
 */
export function refreshTokenInBackground(resource: string, cacheFile: string, account: AzAccountArg = {}): void {
  const cli = process.argv[1];
  if (!cli || !/dpek|cli\.js$/i.test(cli)) return;
  const lock = `${cacheFile}.refreshing`;
  try {
    if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs < 120_000) return;
    writeFileSync(lock, String(process.pid));
    spawn(process.execPath, [cli, "token", "refresh", "--resource", resource, "--cache", cacheFile, ...azAccountArgs(account)], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  } catch {
    /* renewing early is optional: the token is asked for when it expires */
  }
}

/** `dpek token refresh`: asks az for a token and writes the cache file (run detached by refreshTokenInBackground). */
export function refreshTokenNow(env: NodeJS.ProcessEnv, resource: string, cacheFile: string, now = Date.now, account: AzAccountArg = {}): void {
  try {
    const j = azToken(defaultExec, true, env, resource, now, account);
    const expiresAt = j.expires_on ? Number(j.expires_on) * 1000 : Date.parse(j.expiresOn ?? "") || now() + 30 * 60_000;
    writeFileSync(cacheFile, JSON.stringify({ token: j.accessToken, expiresAt }), { mode: 0o600 });
  } finally {
    rmSync(`${cacheFile}.refreshing`, { force: true });
  }
}

const AZ_NONE_TTL_MS = 10 * 60_000;
/** A token az gave less than this ago and that is refused is not renewed again (az would give the same). */
const RENEW_AGAIN_MS = 5 * 60_000;
// short: a sign-in with the credential manager leaves nothing dpek can see change
const GIT_NONE_TTL_MS = 30_000;
const noneFile = (env: NodeJS.ProcessEnv) => stateFile(env, "signin-none.json");
type NoneCache = Record<string, { until: number; sig: string }>;

function readNone(env: NodeJS.ProcessEnv): NoneCache {
  try {
    return JSON.parse(readFileSync(noneFile(env), "utf8")) as NoneCache;
  } catch {
    return {};
  }
}

/** True when this way to sign in failed a moment ago and nothing it depends on (`sig`) changed since. */
export function recentlyFailed(env: NodeJS.ProcessEnv, key: string, now: () => number, sig: string): boolean {
  const hit = readNone(env)[key];
  return !!hit && hit.until > now() && hit.sig === sig;
}

export function rememberFailure(env: NodeJS.ProcessEnv, key: string, now: () => number, sig: string, ttlMs: number): void {
  try {
    const n = readNone(env);
    n[key] = { until: now() + ttlMs, sig };
    writeFileSync(noneFile(env), JSON.stringify(n), { mode: 0o600 });
  } catch {
    /* the shortcut is optional */
  }
}

/**
 * `az account get-access-token` for a resource, with two shortcuts that only apply to the real az (not an injected exec):
 * no az login at all -> fail at once; az failed for this resource in the last 10 minutes and the login did not change ->
 * fail at once. A status read without a login then takes milliseconds instead of seconds per call.
 */
export function azToken(exec: Exec, realAz: boolean, env: NodeJS.ProcessEnv, resource: string, now: () => number, account: AzAccountArg = {}): { accessToken: string; expires_on?: number | string; expiresOn?: string } {
  // the default sign-in, or the one of another account or tenant (an Azure DevOps organisation of another tenant)
  const which = azAccountArgs(account);
  const key = `az:${resource}${which.length ? `:${which[1]}` : ""}`;
  if (realAz) {
    if (!azLoginLikely(env)) throw new Error("az has no signed-in account");
    if (recentlyFailed(env, key, now, azSignature(env))) throw new Error(FROM_MEMORY);
  }
  try {
    return JSON.parse(exec("az", ["account", "get-access-token", "--resource", resource, ...which, "--output", "json"]));
  } catch (e) {
    // only a failure that is about the sign-in is remembered: after a slow az, a sleeping laptop or a VPN that was not up
    // yet, the next command asks again
    if (realAz && !isTransient(e)) rememberFailure(env, key, now, azSignature(env), AZ_NONE_TTL_MS);
    throw e;
  }
}

/** A failure that says nothing about the sign-in: az was too slow or could not reach the network. */
export const isTransient = (e: unknown): boolean => /ETIMEDOUT|timed? ?out|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|getaddrinfo|network|connection|proxy|certificate/i.test(String((e as Error)?.message ?? e));

const FROM_MEMORY = "az could not give a token a moment ago";

/** Forgets that az gave no token a moment ago: dpek doctor (az just answered) and --fresh ask az again at once. */
export function forgetAzFailures(env: NodeJS.ProcessEnv = process.env): void {
  try {
    const n = readNone(env);
    const left = Object.fromEntries(Object.entries(n).filter(([k]) => !k.startsWith("az:")));
    if (Object.keys(left).length !== Object.keys(n).length) writeFileSync(noneFile(env), JSON.stringify(left), { mode: 0o600 });
  } catch {
    /* the shortcut is optional */
  }
}

/** The file the default az token is kept in between commands. */
export const defaultTokenCache = (env: NodeJS.ProcessEnv = process.env): string => stateFile(env, "az-token.json", "dpek-az-token.json");

/** The token cache file of one az sign-in: the default file, or one per account that is not az's default. */
const tokenFileOf = (cacheFile: string, account: AzAccountArg | undefined): string => (account?.subscription || account?.tenant ? cacheFile.replace(/(\.json)?$/, `-${account.subscription ?? account.tenant}.json`) : cacheFile);

/**
 * The az token dpek already holds for an organisation, without starting anything: from the cache file of the sign-in
 * remembered for that organisation, else of az's default one. Nothing when it ends within 2 minutes or there is none.
 */
export function cachedBearer(env: NodeJS.ProcessEnv, org: string | undefined, now: number, cacheFile = defaultTokenCache(env), tenantFile = defaultTenantFile(env)): string | undefined {
  const hint = org ? readTenants(tenantFile)[org.toLowerCase()] : undefined;
  try {
    const file = tokenFileOf(cacheFile, hint);
    if (!existsSync(file)) return undefined;
    const c = JSON.parse(readFileSync(file, "utf8")) as { token?: string; expiresAt?: number };
    return c.token && (c.expiresAt ?? 0) - 120_000 > now ? `Bearer ${c.token}` : undefined;
  } catch {
    return undefined; // a broken cache: the caller signs in its own way
  }
}

/** Keeps a token az just gave (doctor asks az itself) in the file makeAuth reads: the next read does not start az again. */
export function keepAzToken(file: string, j: { accessToken?: string; expires_on?: number | string; expiresOn?: string }, now: () => number = Date.now): void {
  if (!j.accessToken) return;
  const expiresAt = j.expires_on ? Number(j.expires_on) * 1000 : Date.parse(j.expiresOn ?? "") || now() + 30 * 60_000;
  try {
    writeFileSync(file, JSON.stringify({ token: j.accessToken, expiresAt }), { mode: 0o600 });
  } catch {
    /* cache is optional */
  }
}

/**
 * Order: PAT env -> az token (cached until expiry) -> git credential fill.
 * az can hold several sign-ins (several tenants). Its default one is tried first. When the organisation refuses that and
 * names its tenant, `tenant()` switches to az's sign-in of that tenant, and the choice is remembered per organisation, so the
 * next command starts with it (`org()`).
 */
export function makeAuth(deps: AuthDeps = {}): AuthProvider {
  const env = deps.env ?? process.env;
  const exec = deps.exec ?? defaultExec;
  const now = deps.now ?? Date.now;
  const cacheFile = deps.cacheFile ?? defaultTokenCache(env);
  const tenantFile = deps.tenantFile ?? (deps.exec ? undefined : defaultTenantFile(env));
  let cached: string | undefined;
  // an az token ends (about an hour): a long command (pipeline follow, wait) asks for a new one two minutes before
  let cachedUntil = Infinity;
  // after a 401 on a cached az token: skip the cache file once and ask az itself
  let skipCacheFile = false;
  // a failed sign-in is not retried within one command: every later read fails at once with the same message
  let failed: DpekError | undefined;
  // az's sign-in of the organisation's tenant, when that is not its default one; its token has its own cache file
  let account: AzAccountArg | undefined;
  // the account came from the remembered choice and has not given a token yet
  let fromHint = false;
  // the account was chosen in this command: remembered for the organisation once it accepts the token (accepted())
  let remember = false;
  // az gave a token for the account of the organisation's tenant (so a refusal is about access, not about the sign-in)
  let tenantToken = false;
  // what az itself said when it gave no token: its own sign-in command (az login --tenant X --scope Y), or that the
  // answer is remembered from a moment ago
  let azSaid: string | undefined;
  let azFromMemory = false;
  // az failed on the way (no connection, a time-out, a proxy or certificate): the line that says so, not "not signed in";
  // it says nothing about the sign-in, so the error is marked transient (a watch tries again later)
  let azOffline: string | undefined;
  // that answer, for the reads that follow it in this command: they do not start az (3-12 s) once each
  let offline: { error: DpekError; until: number } | undefined;
  // when az was last asked for a new token because the organisation refused one (renew): not twice in a row
  let renewedAt: number | undefined;
  // the cached token came from az in this command (not from the cache file)
  let fresh = false;
  let org: string | undefined;
  // the repository the header is for: the host and path git hands the credential helper
  let where: RemoteWhere | undefined;
  let orgTenant: string | undefined;
  const tried = new Set<string>();

  const tokenFile = () => tokenFileOf(cacheFile, account);

  /** The az token of the current account: from its cache file while valid, else from az. Nothing when az gives none. */
  const azBearer = (): string | undefined => {
    const file = tokenFile();
    try {
      if (!skipCacheFile && existsSync(file)) {
        const c = JSON.parse(readFileSync(file, "utf8")) as { token: string; expiresAt: number };
        if (c.token && c.expiresAt - 120_000 > now()) {
          // still valid but expiring soon: renew it in a detached process, so no command waits for az
          if (!deps.exec && c.expiresAt - REFRESH_AHEAD_MS < now()) refreshTokenInBackground(ADO_RESOURCE, file, account ?? {});
          cachedUntil = c.expiresAt;
          fresh = false;
          return `Bearer ${c.token}`;
        }
      }
    } catch {
      /* ignore a broken cache */
    }
    try {
      const j = azToken(exec, !deps.exec, env, ADO_RESOURCE, now, account ?? {});
      const expiresAt = j.expires_on ? Number(j.expires_on) * 1000 : Date.parse(j.expiresOn ?? "") || now() + 30 * 60_000;
      try {
        writeFileSync(file, JSON.stringify({ token: j.accessToken, expiresAt }), { mode: 0o600 });
      } catch {
        /* cache is optional */
      }
      skipCacheFile = false;
      cachedUntil = expiresAt;
      fresh = true;
      return `Bearer ${j.accessToken}`;
    } catch (e) {
      const said = String((e as Error)?.message ?? e);
      azFromMemory = said === FROM_MEMORY;
      azOffline = isTransient(e) ? azOfflineLine(said) : undefined;
      // az names the exact command when a plain az login is not enough (another tenant, a scope, MFA)
      azSaid = /az login(?: --[a-z-]+(?: "[^"\r\n]*"| '[^'\r\n]*'| [^\s'"-][^\s'"]*)?)+/.exec(said)?.[0];
      return undefined;
    }
  };

  /**
   * What to tell the user when the organisation refuses: the plain line; for a PAT from the environment that the PAT is
   * refused (az login would not help: the PAT goes first); the tenant and the command when the organisation named its tenant.
   */
  const advice = (): string => {
    const patVar = env.DPEK_ADO_PAT ? "DPEK_ADO_PAT" : env.AZURE_DEVOPS_EXT_PAT ? "AZURE_DEVOPS_EXT_PAT" : "";
    if (patVar) return `${NOT_SIGNED_IN_PREFIX}: the PAT in ${patVar} is refused (ended, revoked or made for another organisation): set a new one, or remove the variable to use 'az login'`;
    if (!orgTenant) {
      if (azSaid) return `${NOT_SIGNED_IN_PREFIX}: az asks for a new sign-in: run '${azSaid}' or set DPEK_ADO_PAT`;
      return azFromMemory ? `${NOT_SIGNED_IN} (az gave no token a moment ago and is asked again within 10 minutes; at once: dpek doctor)` : NOT_SIGNED_IN;
    }
    const where = org ? `organisation '${org}'` : "the organisation";
    const login = `az login --tenant ${orgTenant} --allow-no-subscriptions`;
    const inTenant = azAccounts(env).find((a) => a.tenantId === orgTenant);
    const who = inTenant?.user ? ` (${inTenant.user})` : "";
    if (!inTenant) return `${NOT_SIGNED_IN_PREFIX}: ${where} belongs to tenant ${orgTenant} and az is signed in to another one: run '${login}' or set DPEK_ADO_PAT`;
    return tenantToken
      ? `${NOT_SIGNED_IN_PREFIX}: ${where} refuses the az sign-in of its own tenant ${orgTenant}${who}: that account has no access to the organisation. Sign in with an account of the organisation ('${login}') or set DPEK_ADO_PAT`
      : `${NOT_SIGNED_IN_PREFIX}: ${where} belongs to tenant ${orgTenant} and az's sign-in there${who} gives no token any more: run '${login}' or set DPEK_ADO_PAT`;
  };

  const provider = async () => {
    if (cached && cachedUntil - 120_000 > now()) return cached;
    cached = undefined;
    if (failed) throw failed;
    const pat = env.DPEK_ADO_PAT || env.AZURE_DEVOPS_EXT_PAT;
    cachedUntil = Infinity;
    if (pat) return (cached = basic(pat));
    if (offline && offline.until > now()) throw offline.error;

    let bearer = azBearer();
    // the remembered sign-in of this organisation's tenant gives no token any more (signed out there): az's default one
    if (!bearer && account && fromHint) {
      account = undefined;
      writeTenants(tenantFile, (h) => {
        if (org) delete h[org.toLowerCase()];
      });
      bearer = azBearer();
    }
    fromHint = false;
    if (bearer) {
      if (account) tenantToken = true;
      return (cached = bearer);
    }

    // the credential helper starts slowly (~0.3 s for Git Credential Manager); an empty answer is remembered for half a minute
    const realGit = !deps.exec;
    const memo = `git-credential:${where?.host ?? "dev.azure.com"}/${(org ?? "").toLowerCase()}`;
    if (!(realGit && recentlyFailed(env, memo, now, ""))) {
      try {
        const out = exec("git", ["credential", "fill"], gitCredentialInput(org, where));
        const pw = /^password=(.*)$/m.exec(out)?.[1]?.trim();
        if (pw) return (cached = basic(pw));
      } catch {
        /* fall through */
      }
      if (realGit) rememberFailure(env, memo, now, "", GIT_NONE_TTL_MS);
    }
    // not kept for the rest of the command: a watcher or a long wait asks again once the network may be back
    if (azOffline) throw (offline = { error: Object.assign(new DpekError(azOffline), { transient: true }), until: now() + OFFLINE_AGAIN_MS }).error;
    throw (failed = new DpekError(advice()));
  };
  return Object.assign(provider, {
    // Azure DevOps answered 401 to the az token `used` (ended or revoked early): the next call asks az for a new one.
    // Reads that ran side by side were all refused with the same token: only the first one asks az, the others get its
    // answer. A token az gave moments ago that is refused as well is not asked for a third time.
    renew: (used?: string) => {
      if (!cached?.startsWith("Bearer ")) return false;
      if (used && used !== cached) return true;
      if (fresh && renewedAt !== undefined && now() - renewedAt < RENEW_AGAIN_MS) return false;
      renewedAt = now();
      cached = undefined;
      skipCacheFile = true;
      return true;
    },
    // which organisation the header is for: the az sign-in remembered for it is used from the first request on
    org: (name: string, at?: RemoteWhere) => {
      if (!where && (at?.repo || at?.host) && (org === undefined || org === name)) where = { project: at.project, repo: at.repo, host: at.host };
      if (org !== undefined) return;
      org = name;
      if (cached || account || env.DPEK_ADO_PAT || env.AZURE_DEVOPS_EXT_PAT) return;
      const hint = readTenants(tenantFile)[name.toLowerCase()];
      if (!hint?.tenant) return;
      // only a sign-in az still has: the remembered subscription, else what the profile offers for that tenant now
      const still = hint.subscription && azAccounts(env).some((a) => a.id === hint.subscription && a.tenantId === hint.tenant) ? { subscription: hint.subscription } : azAccountFor(env, hint.tenant);
      if (!still) return;
      orgTenant = hint.tenant;
      account = still;
      fromHint = true;
      tried.add(hint.tenant);
    },
    // the organisation accepted the token of the sign-in chosen in this command: the next command starts with it
    accepted: () => {
      if (!remember || !account || !org || !orgTenant) return;
      remember = false;
      const chosen = { tenant: orgTenant, ...account };
      writeTenants(tenantFile, (h) => {
        h[org!.toLowerCase()] = chosen;
      });
    },
    // the organisation refused an az token and named its tenant: true when az's sign-in of that tenant is tried next
    tenant: (tenantId: string) => {
      const t = tenantId.toLowerCase();
      orgTenant = t;
      if (!cached?.startsWith("Bearer ") || tried.has(t)) return false;
      tried.add(t);
      const next = azAccountFor(env, t);
      if (!next) return false;
      account = next;
      fromHint = false;
      remember = true;
      cached = undefined;
      skipCacheFile = false;
      return true;
    },
    advice,
  });
}

/**
 * What `git credential fill` is asked: the host and path of the remote as git itself sends them for a push (decoded). The
 * credential manager keeps one credential per organisation (credential.useHttpPath); for a helper that answers per host git
 * drops the path. An <org>.visualstudio.com remote has its credential under that host.
 */
export function gitCredentialInput(org?: string, where: RemoteWhere = {}): string {
  const repo = where.project && where.repo ? `${where.project}/_git/${where.repo}` : "";
  if (where.host) return `protocol=https\nhost=${where.host}${repo ? `\npath=${repo}` : ""}\n\n`;
  const path = org ? `\npath=${[org, repo].filter(Boolean).join("/")}` : "";
  return `protocol=https\nhost=dev.azure.com${path}\n\n`;
}

export const NOT_SIGNED_IN_PREFIX = "not signed in to Azure DevOps";
export const AZ_OFFLINE_PREFIX = "az could not get an Azure DevOps token";
/** az is asked again this long after it failed on the way: soon enough for a network that comes back. */
const OFFLINE_AGAIN_MS = 30_000;

/**
 * az failed on the way, not on the sign-in: what its error says (a time-out, a certificate, a proxy, no connection), never
 * "sign in", which a reader (the VS Code extension) takes for a signed-out user.
 */
export function azOfflineLine(azSaid: string): string {
  const cause = /ETIMEDOUT|timed? ?out/i.test(azSaid) ? "it timed out" : /certificate/i.test(azSaid) ? "a certificate check failed" : /proxy/i.test(azSaid) ? "the proxy refused it" : "no connection";
  return `${AZ_OFFLINE_PREFIX}: ${cause} (network, VPN or proxy?); try again`;
}
export const NOT_SIGNED_IN = `${NOT_SIGNED_IN_PREFIX}: run 'az login' or set DPEK_ADO_PAT`;
