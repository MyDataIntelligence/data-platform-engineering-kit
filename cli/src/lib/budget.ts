import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultExec } from "./auth.js";
import { opencodeData } from "./clients.js";
import { configHome, readUserSettings as readSettings, writeUserSetting } from "./configHome.js";
import type { Ctx } from "./context.js";
import { readState, stateFile, writeState, type RunState } from "./e2e/state.js";
import { DpekError } from "./errors.js";
import { renameInPlace, withFileLock } from "./fileLock.js";
import { folderKey, sessionSize, where, writeHandoff } from "./newChat.js";

/**
 * A budget per chat in USD against a personal month, or as a percentage of the monthly Copilot allowance. At 80% of the limit one
 * warning (chat, run state and the folder's budget file for the bar); at 100% the agent finishes the step, the handoff is written
 * and the agent asks whether it may go on: "ga door" raises the limit once by the same step, "zonder grens" switches it off for
 * this chat.
 *
 * How it is measured: the Copilot usage endpoint (`GET https://api.<host>/copilot_internal/user`, the one VS Code's Copilot status
 * and opencode's Copilot login read) gives the month's allowance and what is used. A chat's use is the difference in "used"
 * between the chat's first reading and now. That counts the chat's subagents, and also every other Copilot use of the account in
 * that time (another chat, the editor); the output says so. opencode 2.0's own cost of the session (and its subagents) is shown
 * next to it as an estimate when it is above 0. One request per reading, kept 2 minutes; a failure 10 minutes.
 */

// ---- settings --------------------------------------------------------------------------------------------------------------

const settingsFile = (env: NodeJS.ProcessEnv) => join(configHome(env), "settings.json");

/** A personal dollar amount has at most two decimal places. A bare chat limit still means percent. */
export function parseDollars(text: string, plain = false): number {
  const amount = plain ? text.trim() : text.trim().replace(/^(?:\$|usd)\s*|\s*(?:\$|usd)$/i, "");
  const m = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(amount);
  const cents = m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : NaN;
  if (!Number.isSafeInteger(cents) || cents <= 0 || Math.round((cents / 100) * 100) !== cents)
    throw new DpekError("give a positive amount in USD with at most two decimal places, e.g. 2.50");
  return cents / 100;
}

export function monthlyBudget(env: NodeJS.ProcessEnv): number | undefined {
  const value = readSettings(env).monthlyBudgetUsd;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const cents = Math.round(value * 100);
  return Number.isSafeInteger(cents) && cents / 100 === value ? value : undefined;
}

export function setMonthlyBudget(env: NodeJS.ProcessEnv, amount: number | undefined): void {
  withFileLock(`${settingsFile(env)}.lock`, "personal settings", () => writeUserSetting(env, "monthlyBudgetUsd", amount));
}

/** Keep cents intact, especially when 1% is less than a dollar. Round only for display. */
export const percentOfMonth = (amount: number, month: number) => (Math.round(amount * 100) * 100) / Math.round(month * 100);
export const dollars = (amount: number, nl: boolean) => `$${fmt(amount, nl, 2)}`;
export const percentText = (n: number, nl: boolean) => `${String(Number(n.toPrecision(6))).replace(".", nl ? "," : ".")}%`;

/** `chatBudgetPercentOfMonthlyCopilot` in settings.json: the limit of every chat (0 or absent: off). */
export function defaultLimit(env: NodeJS.ProcessEnv): number {
  const v = readSettings(env).chatBudgetPercentOfMonthlyCopilot;
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/** "5%", "5", "2,5 %" -> 5 / 2.5. */
export function parsePercent(text: string): number {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*%?\s*$/.exec(text);
  const n = m ? Number(m[1].replace(",", ".")) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > 100) throw new DpekError(`'${text}' is not a percentage between 0 and 100 (example: dpek budget set 5%)`);
  return n;
}

// ---- where to ask, and with which sign-in ----------------------------------------------------------------------------------

/** "octo" -> "octo.ghe.com", "https://octo.ghe.com/" -> "octo.ghe.com"; github.com and anything else that is not a host: undefined. */
export function enterpriseHost(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const t = value.trim().replace(/\/+$/, "");
  if (!t) return undefined;
  if (/^[a-z0-9-]+$/i.test(t)) return `${t.toLowerCase()}.ghe.com`;
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    const host = u.host.toLowerCase().replace(/^api\./, "");
    if (["github.com", "www.github.com"].includes(host) || u.username || u.password || u.search) return undefined;
    return host;
  } catch {
    return undefined;
  }
}

/**
 * VS Code's own GitHub Enterprise setting: `github-enterprise.uris` (a list; its first entry), else the older
 * `github-enterprise.uri`. Read from the user settings of VS Code (APPDATA / HOME of the environment; nothing when the environment
 * names no home, so tests never read a real machine's settings).
 */
export function vscodeEnterpriseHost(env: NodeJS.ProcessEnv): string | undefined {
  const home = env.USERPROFILE || env.HOME;
  const base =
    process.platform === "win32"
      ? env.APPDATA && join(env.APPDATA, "Code", "User")
      : home && (process.platform === "darwin" ? join(home, "Library", "Application Support", "Code", "User") : join(env.XDG_CONFIG_HOME || join(home, ".config"), "Code", "User"));
  if (!base) return undefined;
  try {
    // settings.json is JSONC: drop whole-line comments, then read the two keys with a pattern (no full JSONC parser needed)
    const text = readFileSync(join(base, "settings.json"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    const list = /"github-enterprise\.uris"\s*:\s*\[([^\]]*)\]/.exec(text)?.[1];
    for (const m of (list ?? "").matchAll(/"([^"]+)"/g)) {
      const h = enterpriseHost(m[1]);
      if (h) return h;
    }
    return enterpriseHost(/"github-enterprise\.uri"\s*:\s*"([^"]+)"/.exec(text)?.[1]);
  } catch {
    return undefined;
  }
}

export interface CopilotLogin {
  token: string;
  /** github.com or the enterprise host the login belongs to */
  host: string;
  source: "opencode" | "opencode-legacy";
}

function loginOf(raw: unknown, source: CopilotLogin["source"]): CopilotLogin | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const v = raw as { type?: string; refresh?: unknown; access?: unknown; key?: unknown; enterpriseUrl?: unknown; metadata?: { enterpriseUrl?: unknown } };
  // an OAuth login keeps the GitHub token in "refresh" (opencode sends that one to copilot_internal/user itself)
  const token = v.type === "oauth" ? v.refresh : v.type === "api" ? v.key : undefined;
  if (typeof token !== "string" || token.length < 20) return undefined;
  const enterprise = v.metadata?.enterpriseUrl ?? v.enterpriseUrl;
  return { token, host: enterpriseHost(enterprise) ?? "github.com", source };
}

/**
 * The GitHub Copilot login opencode already has, read in memory only (never copied, stored or printed): opencode 2.0 keeps it in
 * its database (`opencode.db`, table `credential`, integration `github-copilot`), opencode 1.x in `auth.json`. opencode itself
 * sends this token to `copilot_internal/user` (its Copilot provider), so it is the one that works without a new sign-in. Needs
 * Node's built-in `node:sqlite` (Node 22.5+) for 2.0; without it only the 1.x file is read.
 */
export async function opencodeCopilotLogin(env: NodeJS.ProcessEnv): Promise<CopilotLogin | undefined> {
  const data = opencodeData(env);
  if (!data) return undefined;
  const db = join(data, "opencode.db");
  if (existsSync(db)) {
    const warn = process.emitWarning;
    try {
      // node:sqlite is experimental in Node 22: its warning would land in the agent's output
      process.emitWarning = (() => undefined) as typeof process.emitWarning;
      const { DatabaseSync } = (await import("node:sqlite" as string)) as { DatabaseSync: new (p: string, o: { readOnly: boolean }) => { prepare(q: string): { all(): unknown[] }; close(): void } };
      const conn = new DatabaseSync(db, { readOnly: true });
      try {
        const rows = conn.prepare("SELECT value FROM credential WHERE integration_id IN ('github-copilot', 'github-copilot-enterprise') ORDER BY active DESC, time_updated DESC").all() as { value: string }[];
        for (const r of rows) {
          let v: unknown;
          try {
            v = JSON.parse(r.value);
          } catch {
            continue;
          }
          const l = loginOf(v, "opencode");
          if (l) return l;
        }
      } finally {
        conn.close();
      }
    } catch {
      /* no node:sqlite, another schema, or the database is busy: the next source */
    } finally {
      process.emitWarning = warn;
    }
  }
  try {
    const auth = JSON.parse(readFileSync(join(data, "auth.json"), "utf8")) as Record<string, unknown>;
    return loginOf(auth["github-copilot-enterprise"], "opencode-legacy") ?? loginOf(auth["github-copilot"], "opencode-legacy");
  } catch {
    return undefined;
  }
}

export interface Endpoint {
  url: string;
  host: string;
  /** where the host came from (shown in `dpek budget`; never a token) */
  hostSource: string;
}

/**
 * The endpoint, in this order: `DPEK_COPILOT_USAGE_URL`; `copilotEnterpriseHost` in the dpek settings; the host of opencode's
 * Copilot login; VS Code's `github-enterprise.uris` / `github-enterprise.uri`; github.com. The URL is
 * `https://api.<host>/copilot_internal/user`, as VS Code and opencode build it.
 */
export function usageEndpoint(env: NodeJS.ProcessEnv, login?: CopilotLogin): Endpoint {
  if (env.DPEK_COPILOT_USAGE_URL) return { url: env.DPEK_COPILOT_USAGE_URL, host: new URL(env.DPEK_COPILOT_USAGE_URL).host.replace(/^api\./, ""), hostSource: "DPEK_COPILOT_USAGE_URL" };
  const at = (host: string, hostSource: string): Endpoint => ({ url: host === "github.com" ? "https://api.github.com/copilot_internal/user" : `https://api.${host}/copilot_internal/user`, host, hostSource });
  const own = enterpriseHost(readSettings(env).copilotEnterpriseHost);
  if (own) return at(own, "copilotEnterpriseHost");
  if (login) return at(login.host, `the ${login.source} Copilot login`);
  const vs = vscodeEnterpriseHost(env);
  if (vs) return at(vs, "VS Code github-enterprise.uris/uri");
  return at("github.com", "github.com (default)");
}

/**
 * The token for `host`, in this order: `DPEK_COPILOT_TOKEN`; `COPILOT_GITHUB_TOKEN` (GitHub's Copilot CLI and opencode read it);
 * opencode's Copilot login when it is for this host; the GitHub CLI's sign-in for the host (`gh auth token --hostname`). Never
 * stored, logged or printed.
 */
function token(ctx: Ctx, host: string, login?: CopilotLogin): { token: string; source: string } | undefined {
  if (ctx.env.DPEK_COPILOT_TOKEN) return { token: ctx.env.DPEK_COPILOT_TOKEN, source: "DPEK_COPILOT_TOKEN" };
  if (ctx.env.COPILOT_GITHUB_TOKEN) return { token: ctx.env.COPILOT_GITHUB_TOKEN, source: "COPILOT_GITHUB_TOKEN" };
  if (login && login.host === host) return { token: login.token, source: `the ${login.source} Copilot login` };
  try {
    const t = (ctx.exec ?? defaultExec)("gh", ["auth", "token", "--hostname", host]).trim();
    return /^\S{20,}$/.test(t) ? { token: t, source: "gh auth token" } : undefined;
  } catch {
    return undefined;
  }
}

// ---- the answer ------------------------------------------------------------------------------------------------------------

export interface Usage {
  /** the quota that carries the use: credits, premium requests, or chat on a free plan */
  quota: string;
  total: number;
  used: number;
  resetAt?: string;
  url: string;
  at: number;
  /** where the host and the token came from (no values) */
  hostSource?: string;
  tokenSource?: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
/** A finite number, also from a numeric string (the endpoint is not documented). */
const num = (v: unknown): number | undefined => {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return undefined;
};

export type Parsed = { ok: true; usage: Omit<Usage, "url" | "at"> } | { ok: false; why: string };

/** The quota that carries the use: credits, then premium requests, then chat (a free plan); one with a monthly allowance. */
export function parseUsage(json: unknown): Parsed {
  if (!isObj(json) || !isObj(json.quota_snapshots)) return { ok: false, why: "the answer has no quota_snapshots (its shape changed?)" };
  const snaps = json.quota_snapshots;
  const all = Object.keys(snaps).filter((k) => isObj(snaps[k]));
  const order = [(k: string) => /credit/i.test(k), (k: string) => /^premium/i.test(k), (k: string) => /^chat$/i.test(k)];
  const withAllowance = all.filter((k) => (snaps[k] as Obj).unlimited !== true && (num((snaps[k] as Obj).entitlement) ?? 0) > 0);
  const key = order.map((f) => withAllowance.find(f)).find(Boolean);
  if (!key) {
    const shared = all.some((k) => num((snaps[k] as Obj).credits_used) !== undefined && (snaps[k] as Obj).unlimited !== true);
    return { ok: false, why: shared ? "no monthly allowance per user (a shared pool of the organisation): a % of it cannot be measured" : "no monthly allowance in the answer (an unlimited plan?)" };
  }
  const s = snaps[key] as Obj;
  const total = num(s.entitlement)!;
  const remaining = num(s.quota_remaining) ?? num(s.remaining);
  const pctLeft = num(s.percent_remaining);
  const used = num(s.credits_used) ?? (remaining !== undefined ? total - remaining : pctLeft !== undefined ? (total * (100 - pctLeft)) / 100 : undefined);
  if (used === undefined) return { ok: false, why: "the answer has an allowance but no use against it" };
  const reset = [json.quota_reset_date_utc, json.quota_reset_date].find((v): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v)));
  return { ok: true, usage: { quota: key, total, used: Math.max(0, used), resetAt: reset } };
}

/** One reading is kept this long (a commit and a PR right after it ask once). A failure is kept longer: no request per command. */
export const USAGE_FRESH_MS = 2 * 60_000;
export const FAILURE_FRESH_MS = 10 * 60_000;

/** `copilotUsageCacheSeconds` in the dpek settings: how long one reading is kept (default 120; 0 = a request per finished step). */
export function usageFreshMs(env: NodeJS.ProcessEnv): number {
  const v = readSettings(env).copilotUsageCacheSeconds;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v * 1000 : USAGE_FRESH_MS;
}

const usageCache = (env: NodeJS.ProcessEnv) => join(configHome(env), "copilot-usage.json");

export type Reading = { ok: true; usage: Usage } | { ok: false; why: string; hostSource?: string };

/** The usage now (cached 2 minutes; a failure 10 minutes unless `fresh`). */
export async function readUsage(ctx: Ctx, o: { fresh?: boolean } = {}): Promise<Reading> {
  const now = (ctx.now ?? Date.now)();
  const login = ctx.env.DPEK_COPILOT_TOKEN || ctx.env.COPILOT_GITHUB_TOKEN ? undefined : await opencodeCopilotLogin(ctx.env);
  const ep = usageEndpoint(ctx.env, login);
  try {
    const c = JSON.parse(readFileSync(usageCache(ctx.env), "utf8")) as { at: number; url: string; usage?: Usage; why?: string };
    if (c.url === ep.url && c.usage && now - c.at < usageFreshMs(ctx.env) && !o.fresh) return { ok: true, usage: c.usage };
    if (c.url === ep.url && c.why && now - c.at < FAILURE_FRESH_MS && !o.fresh) return { ok: false, why: c.why, hostSource: ep.hostSource };
  } catch {
    /* no cache */
  }
  const keep = (r: Reading): Reading => {
    try {
      mkdirSync(dirname(usageCache(ctx.env)), { recursive: true });
      writeFileSync(usageCache(ctx.env), JSON.stringify({ at: now, url: ep.url, ...(r.ok ? { usage: r.usage } : { why: r.why }) }) + "\n", "utf8");
    } catch {
      /* the cache is a convenience */
    }
    return r;
  };
  const t = token(ctx, ep.host, login);
  if (!t) return keep({ ok: false, why: `no GitHub Copilot sign-in for ${ep.host} (sign in to GitHub Copilot in opencode, or gh auth login --hostname ${ep.host})`, hostSource: ep.hostSource });
  try {
    const res = await ctx.fetch(ep.url, { headers: { Authorization: `Bearer ${t.token}`, Accept: "application/json", "User-Agent": "dpek-cli" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      const hint = res.status === 401 || res.status === 403 ? ` with ${t.source}: sign in again` : res.status === 404 ? ` with ${t.source}: no Copilot seat for this sign-in, or it lacks access` : "";
      return keep({ ok: false, why: `${ep.host} answered ${res.status}${hint}`, hostSource: ep.hostSource });
    }
    const p = parseUsage(await res.json());
    return keep(p.ok ? { ok: true, usage: { ...p.usage, url: ep.url, at: now, hostSource: ep.hostSource, tokenSource: t.source } } : { ok: false, why: `${ep.host}: ${p.why}`, hostSource: ep.hostSource });
  } catch (e) {
    return keep({ ok: false, why: `${ep.host} not reachable (${(e as Error).message})`, hostSource: ep.hostSource });
  }
}

// ---- the budget of one chat ------------------------------------------------------------------------------------------------

export type BudgetLevel = "ok" | "warning" | "reached" | "off" | "unmeasured";

export interface Budget {
  /** the chat: opencode 2.0's session id (plugin dpek-session-size), else "manual" (from `dpek budget set` on) */
  sessionID: string;
  limit: number;
  step: number;
  /** A dollar limit keeps its amount and step, even when the personal month changes. */
  limitUsd?: number;
  stepUsd?: number;
  monthlyBudgetUsd?: number;
  off?: boolean;
  /** the first reading of this chat */
  base?: { used: number; total: number; quota: string; at: number; resetAt?: string };
  warned?: number;
  reached?: number;
  /** for the bar (read with the folder's key, no command needed): where the chat stands at the last reading */
  state?: { level: BudgetLevel; problem?: string; chatPercent?: number; monthPercent?: number; at: string; measuredBy?: BudgetState["measuredBy"] } & DollarUsage;
}

/** The chat that runs here: the folder of the opencode 2.0 size file, else this folder. */
function chatOf(ctx: Ctx): { sessionID: string; dir: string; costUsd?: number } {
  const s = sessionSize(ctx);
  const own = ctx.env.OPENCODE_SESSION_ID?.trim();
  const id = ctx.budgetSession ?? (!ctx.env.DPEK_JOB && own && validBudgetSession(own) ? own : undefined);
  // The host may have resumed an existing chat without emitting another usage event.
  const live = id && id === ctx.budgetSession && id === ctx.env.DPEK_COST_SESSION ? Number(ctx.env.DPEK_COST_USD) : 0;
  const cost = Number.isFinite(live) && live > 0 ? live : 0;
  const same = !id || s?.sessionID === id ? s : undefined;
  const total = Math.max(cost, same?.costUsd || 0) + (same?.subagentCostUsd || 0);
  if (id && validBudgetSession(id) && !same?.costUsd) {
    const file = join(configHome(ctx.env), "sessions", `chat-cost-${id}.json`);
    try {
      const own = JSON.parse(readFileSync(file, "utf8"));
      const age = (ctx.now ?? Date.now)() - Date.parse(own.updatedAt);
      if (own.sessionID === id && age >= 0 && age < 15 * 60_000 && Number.isFinite(own.total) && own.total > 0)
        return { sessionID: id, dir: same?.directory ?? ctx.cwd, costUsd: Math.max(total, own.total) };
    } catch {
      // No matching cost. Never borrow another chat's measurement.
    }
  }
  return { sessionID: id ?? same?.sessionID ?? "manual", dir: same?.directory ?? ctx.cwd, costUsd: total || undefined };
}

/** `<config home>/sessions/<folder key>.budget.json`: the budget of the chat in that folder (never in a work folder). */
export const budgetFile = (env: NodeJS.ProcessEnv, dir: string) => join(configHome(env), "sessions", `${folderKey(dir)}.budget.json`);

export const validBudgetSession = (id: string) => typeof id === "string" && /^[\w-][\w.-]{0,79}$/.test(id) && id !== "manual";

// Keep the folder note for older clients. A tab owns its budget even after another tab runs in the same folder.
const sessionFile = (file: string, id: string) => validBudgetSession(id) ? join(dirname(file), `budget-${id}.json`) : undefined;

function stored(file?: string): Budget | undefined {
  if (!file) return;
  try {
    const b = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as Budget;
    if (typeof b?.sessionID === "string" && Number.isFinite(b.limit) && b.limit > 0) return b;
  } catch {
    /* no reading yet */
  }
}

/** Only use the folder note when it belongs to this session or the caller has no session ID. */
export function storedBudget(file: string, id?: string): Budget | undefined {
  const b = (id ? stored(sessionFile(file, id)) : undefined) ?? stored(file);
  return !id || b?.sessionID === id ? b : undefined;
}

/** Updating the personal month changes the displayed share, never the dollar limit or which warnings were sent. */
function reprice(b: Budget, month?: number): void {
  if (!month || !b.limitUsd || !b.stepUsd || month === b.monthlyBudgetUsd) return;
  const limit = percentOfMonth(b.limitUsd, month);
  b.warned = b.warned === b.limit ? limit : undefined;
  b.reached = b.reached === b.limit ? limit : undefined;
  b.monthlyBudgetUsd = month;
  b.limit = limit;
  b.step = percentOfMonth(b.stepUsd, month);
}

function readBudget(ctx: Ctx): { file: string; chat: ReturnType<typeof chatOf>; b?: Budget } {
  const chat = chatOf(ctx);
  const file = budgetFile(ctx.env, chat.dir);
  let b = storedBudget(file, chat.sessionID);
  if (b?.limitUsd) reprice(b, monthlyBudget(ctx.env));
  if (!b) {
    const limit = defaultLimit(ctx.env);
    if (limit) b = { sessionID: chat.sessionID, limit, step: limit };
  }
  return { file, chat, b };
}

const saveBudget = (file: string, b: Budget) => {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(b) + "\n", "utf8");
  renameInPlace(tmp, file);
};

/**
 * One read-change-write of the budget file at a time. A reading waits on the network (up to 10 s) between reading the file
 * and writing it; meanwhile the user can say "ga door" (raise) or "zonder grens" (off), and a subagent of the same chat
 * finishes a step too. The change starts from the file as it is now, so it never writes an older limit or flag back.
 * `mine`: the budget this run read; it counts when the file has none for this chat.
 */
function updateBudget<T>(file: string, mine: Budget, fn: (cur: Budget) => T): T {
  return withFileLock(`${file}.lock`, "the chat budget", () => {
    const previous = stored(file);
    if (previous && previous.sessionID !== mine.sessionID) {
      // Preserve a pre-upgrade folder-only budget before replacing the compatibility note.
      const legacy = sessionFile(file, previous.sessionID);
      if (legacy && !existsSync(legacy)) saveBudget(legacy, previous);
    }
    const scoped = sessionFile(file, mine.sessionID);
    const saved = stored(scoped) ?? previous;
    const cur = saved?.sessionID === mine.sessionID ? saved : { ...mine };
    reprice(cur, mine.monthlyBudgetUsd);
    const out = fn(cur);
    if (scoped) saveBudget(scoped, cur);
    saveBudget(file, cur);
    return out;
  });
}

/** One AI credit is $0.01 (GitHub's usage-based billing); opencode prices a Copilot model with the provider's list price. */
export const USD_PER_CREDIT = 0.01;
const creditsToUsd = (credits: number) => credits / (1 / USD_PER_CREDIT);

interface DollarUsage {
  limitUsd?: number;
  monthlyBudgetUsd?: number;
  chatUsedUsd?: number;
  monthUsedUsd?: number;
  monthRemainingUsd?: number;
}

export interface BudgetState extends DollarUsage {
  limit: number;
  off: boolean;
  /** % of the monthly allowance this chat used (undefined: not measured) */
  chatPercent?: number;
  chatUsed?: number;
  monthPercent?: number;
  usage?: Usage;
  why?: string;
  since?: number;
  /** "endpoint": the difference in "used"; "opencode": opencode's cost of the session as credits (the endpoint could not be read) */
  measuredBy?: "endpoint" | "opencode";
  /** opencode 2.0's cost of this chat and its subagents in USD (0 or absent: none reported, e.g. a Copilot model priced at 0) */
  opencodeCostUsd?: number;
  method: string;
}

const round2 = (n: number | undefined) => (n === undefined ? undefined : Math.round(n * 100) / 100);
const fmt = (n: number, nl: boolean, d = 1) => n.toFixed(d).replace(".", nl ? "," : ".");
function levelOf(b: Budget, s: BudgetState): BudgetLevel {
  if (b.off) return "off";
  if (s.chatPercent === undefined) return "unmeasured";
  if (s.chatUsedUsd === undefined || b.limitUsd === undefined)
    return s.chatPercent >= b.limit ? "reached" : s.chatPercent >= 0.8 * b.limit ? "warning" : "ok";
  // Compare before rounding for display. A cent can be a tiny fraction of the month.
  const used = s.measuredBy === "endpoint" ? s.chatUsed! : s.chatUsedUsd * 100;
  const limit = Math.round(b.limitUsd * 100);
  // A floating-point sum of two session costs can fall a fraction of a bit below a whole cent.
  const atLeast = (cents: number) => used >= cents || cents - used <= Number.EPSILON * cents * 4;
  return atLeast(limit) ? "reached" : atLeast((limit * 4) / 5) ? "warning" : "ok";
}

interface DollarMonth {
  monthlyBudgetUsd: number;
  monthUsedUsd?: number;
  monthRemainingUsd?: number;
  monthPercent?: number;
  why?: string;
}

/** Only an AI credit balance can be priced. Premium requests and chat messages have no dollar conversion. */
export function monthUsage(monthlyBudgetUsd: number, r: Reading): DollarMonth {
  if (!r.ok || !/credit/i.test(r.usage.quota))
    return { monthlyBudgetUsd, why: r.ok ? "Copilot reports requests or messages, not AI credits" : r.why };
  const cents = r.usage.used;
  return {
    monthlyBudgetUsd,
    monthUsedUsd: creditsToUsd(cents),
    monthRemainingUsd: creditsToUsd(Math.round(monthlyBudgetUsd * 100) - cents),
    monthPercent: (cents * 100) / Math.round(monthlyBudgetUsd * 100),
  };
}

export function monthLine(m: DollarMonth, nl: boolean): string {
  const total = dollars(m.monthlyBudgetUsd, nl);
  if (m.monthUsedUsd === undefined || m.monthPercent === undefined || m.monthRemainingUsd === undefined)
    return `${nl ? "maandbudget" : "monthly budget"} ${total} · ${nl ? "maandverbruik onbekend" : "monthly use unknown"}${m.why ? ` (${m.why})` : ""}`;
  const left = m.monthRemainingUsd < 0 ? (nl ? "te veel" : "over budget") : (nl ? "over" : "left");
  return `${nl ? "maand" : "month"} ${dollars(m.monthUsedUsd, nl)} / ${total} (${percentText(m.monthPercent, nl)}) · ${dollars(Math.abs(m.monthRemainingUsd), nl)} ${left}`;
}

/** One compact line for the command, warnings and the cached session status. */
export function dollarLine(s: DollarUsage & { chatPercent?: number; limit: number; off?: boolean }, nl: boolean): string {
  const used = s.chatUsedUsd === undefined || s.chatPercent === undefined
    ? (nl ? "niet gemeten" : "not measured")
    : `${dollars(s.chatUsedUsd, nl)} (${percentText(s.chatPercent, nl)})`;
  const limit = s.off ? (nl ? "grens uit" : "limit off")
    : `${nl ? "grens" : "limit"} ${dollars(s.limitUsd!, nl)} (${percentText(s.limit, nl)} ${nl ? "van" : "of"} ${dollars(s.monthlyBudgetUsd!, nl)})`;
  return `${nl ? "deze chat" : "this chat"} ${used}, ${limit}`;
}

function dollarFields(s: BudgetState): DollarUsage {
  if (s.limitUsd === undefined) return {};
  const { limitUsd, monthlyBudgetUsd, chatUsedUsd, monthUsedUsd, monthRemainingUsd } = s;
  return { limitUsd, monthlyBudgetUsd, chatUsedUsd, monthUsedUsd, monthRemainingUsd };
}

/** Where the budget of this chat stands; takes the first reading of the chat when there is none. Notes it in the budget file. */
function measurementProblem(s: BudgetState): string {
  const why = s.why ?? "";
  if (/no GitHub Copilot sign-in|answered (401|403)/i.test(why)) return "Controleer je GitHub Copilot-aanmelding en toegang.";
  if (/answered 429/i.test(why)) return "Copilot vraagt om later opnieuw te meten.";
  if (/no monthly allowance/i.test(why)) return "Copilot meldt geen persoonlijk maandtegoed. Controleer of een dollargrens past.";
  if (/reports requests or messages/i.test(why)) return "Copilot meldt geen AI-credits en er zijn geen bruikbare chatkosten.";
  if (s.opencodeCostUsd && !s.limitUsd) return "De kosten zijn bekend, maar het Copilot-tegoed voor de procentgrens ontbreekt.";
  return "Geen bruikbare Copilot-meting of kosten voor deze chat. Probeer opnieuw.";
}

export async function budgetState(ctx: Ctx, o: { fresh?: boolean; keepLast?: boolean } = {}): Promise<{ file: string; b?: Budget; s?: BudgetState }> {
  const { file, b, chat } = readBudget(ctx);
  if (!b) return { file };
  const r = await readUsage(ctx, o);
  const opencodeCostUsd = chat.costUsd && Number.isFinite(chat.costUsd) && chat.costUsd > 0 ? chat.costUsd : undefined;
  const note = (s: BudgetState) => {
    if (o.keepLast && s.chatPercent === undefined && b.state?.chatPercent !== undefined) return { file, b, s };
    b.state = {
      level: levelOf(b, s), ...dollarFields(s), measuredBy: s.measuredBy,
      ...(s.chatPercent === undefined && !b.off ? { problem: measurementProblem(s) } : {}),
      chatPercent: s.chatPercent,
      monthPercent: s.limitUsd ? s.monthPercent : round2(s.monthPercent),
      at: new Date((ctx.now ?? Date.now)()).toISOString(),
    };
    // only what this reading knows: the chat's first reading and where it stands; limit, off and the flags stay as the file has them
    const { state, base } = b;
    updateBudget(file, b, (cur) => {
      if (cur.off !== b.off || cur.limit !== b.limit || cur.limitUsd !== b.limitUsd) return;
      if (cur.state?.level === "reached" && state.level !== "reached" && !cur.off) return;
      cur.state = state;
      if (base) cur.base = base;
    });
    return { file, b, s };
  };
  if (b.limitUsd !== undefined && b.monthlyBudgetUsd !== undefined) {
    const month = monthUsage(b.monthlyBudgetUsd, r);
    const common = { limit: b.limit, off: !!b.off, limitUsd: b.limitUsd, ...month, opencodeCostUsd };
    if (r.ok && month.monthUsedUsd !== undefined) {
      const u = r.usage;
      if (!b.base || b.base.quota !== u.quota || u.used < b.base.used || b.base.resetAt !== u.resetAt)
        b.base = { used: u.used, total: u.total, quota: u.quota, at: u.at, resetAt: u.resetAt };
      const chatUsed = Math.max(0, u.used - b.base.used);
      return note({
        ...common, chatUsed, chatUsedUsd: creditsToUsd(chatUsed), chatPercent: (chatUsed * 100) / Math.round(b.monthlyBudgetUsd * 100),
        usage: u, since: b.base.at, measuredBy: "endpoint",
        method: "Copilot AI credits since the first reading, including other use of this account",
      });
    }
    if (opencodeCostUsd !== undefined)
      return note({ ...common, chatUsedUsd: opencodeCostUsd, chatPercent: (opencodeCostUsd * 100) / b.monthlyBudgetUsd,
        measuredBy: "opencode", method: "OpenCode cost of this session including subagents, estimated" });
    return note({ ...common, method: "not measured" });
  }
  if (!r.ok) {
    // the endpoint cannot be read now: opencode's cost of the session, against the allowance of the chat's first reading (credits only)
    if (opencodeCostUsd && b.base && /credit/i.test(b.base.quota)) {
      const chatUsed = opencodeCostUsd / USD_PER_CREDIT;
      return note({ limit: b.limit, off: !!b.off, chatUsed, chatPercent: (chatUsed * 100) / b.base.total, why: r.why, measuredBy: "opencode", opencodeCostUsd, since: b.base.at, method: "opencode's cost of this session and its subagents as credits ($0.01 each), an estimate with the list price of the model; the usage endpoint could not be read" });
    }
    return note({ limit: b.limit, off: !!b.off, why: r.why, opencodeCostUsd, method: "not measured" });
  }
  const u = r.usage;
  if (!b.base || b.base.quota !== u.quota || u.used < b.base.used || (b.base.resetAt && u.resetAt && b.base.resetAt !== u.resetAt)) {
    // the first reading of this chat (or a new month): from here the chat counts
    b.base = { used: u.used, total: u.total, quota: u.quota, at: u.at, resetAt: u.resetAt };
  } else if (u.resetAt && !b.base.resetAt) b.base.resetAt = u.resetAt;
  const chatUsed = Math.max(0, u.used - b.base.used);
  return note({
    limit: b.limit,
    off: !!b.off,
    chatUsed,
    chatPercent: (chatUsed * 100) / u.total,
    monthPercent: (u.used / u.total) * 100,
    usage: u,
    since: b.base.at,
    measuredBy: "endpoint",
    opencodeCostUsd,
    method: "difference in 'used' of the Copilot usage endpoint since this chat's first reading (subagents count; other Copilot use of the account in that time counts too, so it is an upper bound)",
  });
}

function lang(ctx: Ctx): boolean {
  try {
    return where(ctx).lang === "nl";
  } catch {
    return false;
  }
}

const unitOf = (quota: string, nl: boolean) => (/credit/i.test(quota) ? "credits" : /premium/i.test(quota) ? "premium requests" : nl ? "chatberichten" : "chat messages");

/** `dpek budget`: where this chat stands, how it is measured and how exact that is. */
export function budgetLine(s: BudgetState | undefined, nl: boolean): string {
  if (!s) return nl ? "geen budget voor deze chat (dpek budget set 5%, of chatBudgetPercentOfMonthlyCopilot in de dpek-settings)" : "no budget for this chat (dpek budget set 5%, or chatBudgetPercentOfMonthlyCopilot in the dpek settings)";
  if (s.limitUsd !== undefined && s.monthlyBudgetUsd !== undefined) {
    const how = s.measuredBy === "opencode" ? (nl ? "schatting van OpenCode inclusief subagents" : s.method)
      : s.measuredBy === "endpoint" ? (nl ? "Copilot-credits sinds de eerste meting, inclusief ander gebruik van dit account" : s.method) : undefined;
    const month = monthLine({ ...s, monthlyBudgetUsd: s.monthlyBudgetUsd }, nl);
    return [dollarLine(s, nl), how, month].filter(Boolean).join(" · ");
  }
  const limit = s.off ? (nl ? "grens uit" : "limit off") : `${nl ? "grens" : "limit"} ${fmt(s.limit, nl)}%`;
  const oc = s.opencodeCostUsd ? (nl ? ` · opencode: $${fmt(s.opencodeCostUsd, nl, 2)} voor deze sessie incl. subagents (schatting, ≈ ${fmt(s.opencodeCostUsd / USD_PER_CREDIT, nl, 0)} credits)` : ` · opencode: $${fmt(s.opencodeCostUsd, nl, 2)} for this session incl. subagents (estimate, ≈ ${fmt(s.opencodeCostUsd / USD_PER_CREDIT, nl, 0)} credits)`) : "";
  if (s.chatPercent === undefined) return `${nl ? "deze chat: niet gemeten" : "this chat: not measured"} (${s.why}), ${limit}${oc}`;
  if (s.measuredBy === "opencode")
    return nl
      ? `deze chat: ±${fmt(s.chatPercent, nl)}% van je maandtegoed (schatting uit de opencode-kosten, ≈ ${fmt(s.chatUsed!, nl, 0)} credits), ${limit} · methode: opencode-kosten van deze sessie en haar subagents tegen de lijstprijs; het usage-endpoint gaf geen antwoord (${s.why})`
      : `this chat: ±${fmt(s.chatPercent, nl)}% of your monthly allowance (estimate from opencode's cost, ≈ ${fmt(s.chatUsed!, nl, 0)} credits), ${limit} · method: ${s.method} (${s.why})`;
  const u = s.usage!;
  const reset = u.resetAt ? `, reset ${u.resetAt.slice(0, 10)}` : "";
  const via = u.tokenSource ? (nl ? ` (host via ${u.hostSource}, aanmelding: ${u.tokenSource})` : ` (host via ${u.hostSource}, sign-in: ${u.tokenSource})`) : "";
  return nl
    ? `deze chat: ${fmt(s.chatPercent, nl)}% van je maandtegoed (${fmt(s.chatUsed!, nl)} van ${fmt(u.total, nl, 0)} ${unitOf(u.quota, nl)}), ${limit} · maand: ${fmt(s.monthPercent!, nl)}% gebruikt${reset} · methode: verschil in 'used' van het Copilot-usage-endpoint sinds het begin van deze chat${via}; subagents tellen mee, ander Copilot-gebruik in die tijd (andere chat, de editor) ook, dus een bovengrens${oc}`
    : `this chat: ${fmt(s.chatPercent, nl)}% of your monthly allowance (${fmt(s.chatUsed!, nl)} of ${fmt(u.total, nl, 0)} ${unitOf(u.quota, nl)}), ${limit} · month: ${fmt(s.monthPercent!, nl)}% used${reset} · method: ${s.method}${via}${oc}`;
}

export async function setBudget(ctx: Ctx, input: number | { amountUsd: number; monthlyBudgetUsd: number }, edit = false) {
  const { file, chat } = readBudget(ctx);
  const limit = typeof input === "number" ? input : percentOfMonth(input.amountUsd, input.monthlyBudgetUsd);
  const b: Budget = { sessionID: chat.sessionID, limit, step: limit };
  if (typeof input !== "number") Object.assign(b, { limitUsd: input.amountUsd, stepUsd: input.amountUsd, monthlyBudgetUsd: input.monthlyBudgetUsd });
  updateBudget(file, b, (cur) => {
    // The edit action changes the ceiling, never the starting credit count. A set still starts over.
    if (edit && cur.base) b.base = cur.base;
    // Keep an earlier reading (including its original timestamp) if a refresh during an edit fails.
    if (edit && cur.state?.chatPercent !== undefined && (cur.limitUsd === undefined) === (b.limitUsd === undefined)) {
      const prev = cur.state;
      const chatPercent = prev.chatUsedUsd !== undefined && b.monthlyBudgetUsd ? prev.chatUsedUsd * 100 / b.monthlyBudgetUsd : prev.chatPercent;
      const cached = { ...prev, limitUsd: b.limitUsd, monthlyBudgetUsd: b.monthlyBudgetUsd, chatPercent };
      if (b.monthlyBudgetUsd && prev.monthUsedUsd !== undefined) {
        cached.monthRemainingUsd = b.monthlyBudgetUsd - prev.monthUsedUsd;
        cached.monthPercent = prev.monthUsedUsd * 100 / b.monthlyBudgetUsd;
      }
      cached.level = levelOf(b, { ...cached, limit: b.limit, off: false, method: "last reading", chatUsed: prev.chatUsedUsd === undefined ? undefined : prev.chatUsedUsd * 100 });
      b.state = cached;
    }
    if (edit && !cur.off && cur.limit === b.limit && cur.limitUsd === b.limitUsd) {
      b.warned = cur.warned;
      b.reached = cur.reached;
    }
    for (const k of Object.keys(cur)) delete (cur as unknown as Record<string, unknown>)[k];
    Object.assign(cur, b);
  });
  if (!edit || b.reached === undefined) clearRunWait(ctx, b.sessionID);
  return budgetState(ctx, { fresh: true, keepLast: edit });
}

function raised(b: Budget): Pick<Budget, "limit" | "limitUsd"> {
  if (b.limitUsd === undefined || !b.stepUsd || !b.monthlyBudgetUsd) return { limit: b.limit + b.step };
  const limitUsd = (Math.round(b.limitUsd * 100) + Math.round(b.stepUsd * 100)) / 100;
  return { limitUsd, limit: percentOfMonth(limitUsd, b.monthlyBudgetUsd) };
}

export async function changeBudget(ctx: Ctx, how: "raise" | "off") {
  const { file, b } = readBudget(ctx);
  if (!b) throw new DpekError("no budget for this chat: dpek budget set 5%");
  updateBudget(file, b, (cur) => {
    if (how === "off") cur.off = true;
    else {
      Object.assign(cur, raised(cur));
      delete cur.state;
      cur.off = false;
    }
    delete cur.reached;
    delete cur.warned;
  });
  clearRunWait(ctx, b.sessionID);
  return budgetState(ctx);
}

/** The run state of a story that runs here: the bar shows the budget; at the limit the run waits for the user. */
function runFile(ctx: Ctx): string | undefined {
  try {
    const story = where(ctx).story;
    if (!story) return undefined;
    const f = stateFile(ctx, story, "run");
    return existsSync(f) ? f : undefined;
  } catch {
    return undefined;
  }
}

function markRun(ctx: Ctx, budget: Record<string, unknown>, wait: boolean): void {
  const f = runFile(ctx);
  if (!f) return;
  try {
    const run = readState<RunState & Record<string, unknown>>(f, {} as RunState & Record<string, unknown>);
    if (run.waitingBy === "budget" && run.budgetSession && run.budgetSession !== budget.sessionID) return;
    run.budget = budget;
    if (wait && !run.planFile) Object.assign(run, { waiting: true, waitingFor: "input", waitingBy: "budget", budgetSession: budget.sessionID });
    run.updatedAt = new Date((ctx.now ?? Date.now)()).toISOString();
    writeState(f, run);
  } catch {
    /* the run state is a convenience */
  }
}

function clearRunWait(ctx: Ctx, sessionID: string): void {
  const f = runFile(ctx);
  if (!f) return;
  try {
    const run = readState<RunState & Record<string, unknown>>(f, {} as RunState & Record<string, unknown>);
    if (run.waitingBy !== "budget" || (run.budgetSession && run.budgetSession !== sessionID)) return;
    delete run.budgetSession;
    delete run.waiting;
    delete run.waitingFor;
    delete run.waitingBy;
    writeState(f, run);
  } catch {
    /* the run state is a convenience */
  }
}

/** After a finished step: the warning at 80% and the stop at 100% of the chat's limit, each once per limit. */
export async function budgetHint(ctx: Ctx, reading?: Awaited<ReturnType<typeof budgetState>>): Promise<string[]> {
  const first = readBudget(ctx);
  if (!first.b || first.b.off) return [];
  const { file, b, s } = reading ?? await budgetState(ctx);
  if (!b || !s || s.chatPercent === undefined) return [];
  const nl = lang(ctx);
  const at = new Date((ctx.now ?? Date.now)()).toISOString();
  const est = s.measuredBy === "opencode" ? (nl ? " (schatting)" : " (estimate)") : "";
  const info = { sessionID: b.sessionID, limit: b.limit, ...dollarFields(s), chatPercent: b.state?.chatPercent, monthPercent: b.state?.monthPercent, measuredBy: s.measuredBy, at };
  const usd = s.limitUsd !== undefined ? dollarLine(s, nl) + est : undefined;
  const reached = usd ? `${nl ? "Budget bereikt" : "Budget reached"}: ${usd}.`
    : nl ? `Budget bereikt: deze chat heeft ${fmt(s.chatPercent, nl)}%${est} van je maandelijkse Copilot-tegoed gebruikt (grens ${fmt(b.limit, nl)}%).`
    : `Budget reached: this chat used ${fmt(s.chatPercent, nl)}%${est} of your monthly Copilot allowance (limit ${fmt(b.limit, nl)}%).`;
  if (b.state?.level === "reached") {
    if (b.reached === b.limit) return [];
    // said once per limit, also when two steps of the chat (a subagent's) finish at the same time
    const first = updateBudget(file, b, (cur) => {
      if (cur.reached === b.limit || cur.off || cur.limit !== b.limit || cur.limitUsd !== b.limitUsd) return false;
      cur.reached = b.limit;
      cur.warned = b.limit;
      return true;
    });
    if (!first) return [];
    const h = writeHandoff(ctx);
    markRun(ctx, { ...info, state: "reached", line: h.line, handoff: h.file }, true);
    if (validBudgetSession(b.sessionID)) return [
      nl ? `${reached} De chat stopt. Wijzig de limiet via /dpek-budget. Overdracht: ${h.file}`
        : `${reached} Chat stopped. Change the limit via /dpek-budget. Handoff: ${h.file}`,
      "(agent: stop now, including active goals. Only the user may change the limit.)",
    ];
    const next = raised(b);
    const more = next.limitUsd ? `${dollars(next.limitUsd, nl)} (${percentText(next.limit, nl)})` : `${fmt(next.limit, nl)}%`;
    return [
      nl
        ? `${reached} Overdracht: ${h.file}. Nieuw gesprek: ${h.line} Mag ik hier doorgaan? "ga door" verhoogt de grens naar ${more}, "ga door zonder grens" zet hem uit voor deze chat.`
        : `${reached} Handoff: ${h.file}. New chat: ${h.line} May I go on here? "go on" raises the limit to ${more}, "go on without a limit" switches it off for this chat.`,
      "(agent: finish the step you are in, then ask the user the question above, word for word, and wait; the answer \"ga door\"/\"go on\": dpek budget raise; \"zonder grens\"/\"without a limit\": dpek budget off)",
    ];
  }
  if (b.state?.level === "warning" && b.warned !== b.limit) {
    const first = updateBudget(file, b, (cur) => {
      if (cur.warned === b.limit || cur.off || cur.limit !== b.limit || cur.limitUsd !== b.limitUsd) return false;
      cur.warned = b.limit;
      return true;
    });
    if (!first) return [];
    markRun(ctx, { ...info, state: "warning" }, false);
    return [
      usd ? `Budget: ${usd}.` : nl
        ? `Budget: deze chat heeft ${fmt(s.chatPercent, nl)}%${est} van je maandelijkse Copilot-tegoed gebruikt, de grens is ${fmt(b.limit, nl)}%.`
        : `Budget: this chat used ${fmt(s.chatPercent, nl)}%${est} of your monthly Copilot allowance, the limit is ${fmt(b.limit, nl)}%.`,
      "(agent: tell the user the line above once at the end of your answer and go on)",
    ];
  }
  return [];
}

/** OpenCode calls this before a model request. Preserve a reached limit across retries and stale readings. */
export async function checkBudget(ctx: Ctx) {
  const prior = readBudget(ctx);
  if (!prior.b || prior.b.off || prior.b.reached === prior.b.limit) return prior.b;
  const reading = await budgetState(ctx, { fresh: true });
  if (reading.b?.state?.level === "reached") await budgetHint(ctx, reading);
  return readBudget(ctx).b;
}

/** Takes the chat's first reading early (any dpek command of a chat with a budget), so the chat counts from its start. */
export async function budgetBaseline(ctx: Ctx): Promise<void> {
  const { b } = readBudget(ctx);
  if (b && !b.base && !b.off && !(b.limitUsd && b.state)) await budgetState(ctx);
}

export const BUDGET_SETTINGS = { settingsFile };
