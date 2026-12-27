import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { azToken, defaultExec, isTransient, REFRESH_AHEAD_MS, refreshTokenInBackground, type Exec } from "./auth.js";
import { stateFile } from "./configHome.js";
import { DpekError } from "./errors.js";
import { redact } from "./fabric-redact.js";
import { anyGlob } from "./glob.js";
import { trace } from "./trace.js";
import { hasNeverTouch, isNeverTouchWorkspace, learnNeverTouchId, neverTouchNamesWithoutId, refuseNeverTouch, refuseNeverTouchCall, registerNeverTouch } from "./never-touch.js";
import type { TeamConfig } from "./team.js";

export const FABRIC_API = "https://api.fabric.microsoft.com/v1";
export const FABRIC_RESOURCE = "https://api.fabric.microsoft.com";
export const ONELAKE_RESOURCE = "https://storage.azure.com";

export type Env = "dev" | "feature" | "test" | "acc" | "prd";
export const ENVS: Env[] = ["dev", "feature", "test", "acc", "prd"];
/** Environments the CLI may run in without an explicit --allow-env. */
const SAFE_ENVS: Env[] = ["dev", "feature"];

export interface FabricWorkspace {
  name: string;
  id?: string;
  environment: Env;
  /** Branch patterns whose changes are tested in this workspace. */
  branches?: string[];
  /** Name of a registered service principal this workspace is accessed with (the secret lives in the user config, never here). */
  servicePrincipal?: string;
}

export function fabricWorkspaces(team: TeamConfig): FabricWorkspace[] {
  const f = (team as { fabric?: { workspaces?: Partial<FabricWorkspace>[] } }).fabric;
  registerNeverTouch(team);
  return (f?.workspaces ?? [])
    .filter((w) => !!w?.name && ENVS.includes(String(w.environment).toLowerCase() as Env))
    .map((w) => ({ ...w, environment: String(w.environment).toLowerCase() as Env }) as FabricWorkspace);
}

// ---- plan ------------------------------------------------------------------

export type ItemType = "Notebook" | "DataPipeline" | "Lakehouse" | "Warehouse" | "Environment" | "VariableLibrary" | "Dataflow" | "SemanticModel" | "Report";
const ITEM_TYPES: ItemType[] = ["Notebook", "DataPipeline", "Lakehouse", "Warehouse", "Environment", "VariableLibrary", "Dataflow", "SemanticModel", "Report"];
/** Dependencies first, then things that run. */
const ORDER: ItemType[] = ["Environment", "VariableLibrary", "Lakehouse", "Warehouse", "Dataflow", "Notebook", "DataPipeline", "SemanticModel", "Report"];

export interface PlanItem {
  name: string;
  type: ItemType;
  /** Fabric job type when the item can run on demand. */
  jobType?: "RunNotebook" | "Pipeline" | "CopyJob";
  files: number;
  /** Repository folder of the item (`fabric/nb.Notebook`), the source for create/update. */
  dir: string;
  /** Set by `plan --check-workspace`: does the item exist in the chosen workspace? */
  inWorkspace?: boolean;
  /** Set when the item is in the plan because it calls a changed item: that item, and the calling activity. */
  via?: string;
  activity?: string;
  /** Functions of a User Data Functions item. */
  functions?: string[];
  /** dbt model files that changed (for a dbt job item). */
  note?: string;
}

export const jobTypeFor = (t: string): PlanItem["jobType"] => (t === "Notebook" ? "RunNotebook" : t === "DataPipeline" ? "Pipeline" : t === "CopyJob" ? "CopyJob" : undefined);

/** Map changed paths to Fabric items using the git-integration folder convention `<name>.<Type>/`. */
export function mapItems(files: string[]): PlanItem[] {
  const re = new RegExp(`^((?:[^/]+/)*?([^/]+)\\.(${ITEM_TYPES.join("|")}))(?:/|$)`);
  const found = new Map<string, PlanItem>();
  for (const f of files) {
    const m = re.exec(f.replace(/\\/g, "/"));
    if (!m) continue;
    const type = m[3] as ItemType;
    const key = `${type}:${m[2]}`;
    const cur = found.get(key) ?? { name: m[2], type, jobType: jobTypeFor(type), files: 0, dir: m[1] };
    cur.files++;
    found.set(key, cur);
  }
  return [...found.values()].sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || a.name.localeCompare(b.name));
}

const isGuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/** Workspace for a request: explicit name/id, else the branch rules, else the first feature, else the first dev workspace. */
/** team.yaml fabric.branchWhenNoWorkspaceLinked: the branch whose workspace is used when none is linked to the story's branch. */
export function branchWhenNoWorkspaceLinked(team: unknown): string | undefined {
  const b = (team as { fabric?: { branchWhenNoWorkspaceLinked?: unknown } } | undefined)?.fabric?.branchWhenNoWorkspaceLinked;
  return typeof b === "string" && b.trim() ? b.trim() : undefined;
}

export function chooseWorkspace(list: FabricWorkspace[], opts: { branch?: string; workspace?: string; noWorkspaceBranch?: string }): FabricWorkspace | undefined {
  if (opts.workspace) {
    const w = opts.workspace.toLowerCase();
    return list.find((x) => x.name.toLowerCase() === w || x.id?.toLowerCase() === w);
  }
  const byBranch = opts.branch ? list.find((x) => x.branches && anyGlob(x.branches, opts.branch!)) : undefined;
  // nothing linked to this branch: the workspace of the team's integration test branch, before any generic feature/dev one
  const byFallback = !byBranch && opts.noWorkspaceBranch ? list.find((x) => x.branches && anyGlob(x.branches, opts.noWorkspaceBranch!)) : undefined;
  // a branch rule naming a never-touch workspace is returned (and refused with a reason); a default pick never is one
  const open = list.filter((x) => !isNeverTouchWorkspace(x));
  return byBranch ?? byFallback ?? open.find((x) => x.environment === "feature") ?? open.find((x) => x.environment === "dev");
}

export interface Plan {
  workspace?: FabricWorkspace;
  /** Every workspace that applies to the branch (several when more than one branch rule matches). */
  workspaces: FabricWorkspace[];
  items: PlanItem[];
  /** How the branch is tested (legacy test strategy): fabric-api, azure-devops-integration, robot-integration or blocked, with the reason. */
  strategy?: string;
}

type GroupDef = string[] | { workspaces?: string[]; servicePrincipal?: string };
const groupsOf = (team: TeamConfig): Record<string, GroupDef> => {
  const g = (team as { fabric?: { workspaceGroups?: Record<string, GroupDef> } }).fabric?.workspaceGroups;
  return g && typeof g === "object" ? g : {};
};

/** Named workspace shortcuts: `devs: [a, b]` or `devs: { workspaces: [a, b], servicePrincipal: ci }`. */
export function workspaceGroups(team: TeamConfig): Record<string, string[]> {
  return Object.fromEntries(Object.entries(groupsOf(team)).map(([k, v]) => [k, Array.isArray(v) ? v : (v?.workspaces ?? [])]));
}

/** The service principal a group is accessed with (only the registered name; the secret is in the user config). */
export function groupServicePrincipals(team: TeamConfig): Record<string, string> {
  return Object.fromEntries(Object.entries(groupsOf(team)).flatMap(([k, v]) => (!Array.isArray(v) && v?.servicePrincipal ? [[k.toLowerCase(), v.servicePrincipal]] : [])));
}

/** All workspaces whose branch rules match the branch. */
export function matchingWorkspaces(list: FabricWorkspace[], branch?: string): FabricWorkspace[] {
  return branch ? list.filter((x) => x.branches && anyGlob(x.branches, branch)) : [];
}

/**
 * Workspaces for a run: explicit names/ids and/or a group from team.yaml, else the default choice.
 * Unknown names and groups are refused. Duplicates are dropped.
 */
export function selectWorkspaces(
  list: FabricWorkspace[],
  groups: Record<string, string[]>,
  opts: { workspaces?: string[]; group?: string; branch?: string; noWorkspaceBranch?: string },
): FabricWorkspace[] {
  const names = [...(opts.workspaces ?? [])];
  if (opts.group) {
    const key = Object.keys(groups).find((k) => k.toLowerCase() === opts.group!.toLowerCase());
    if (!key) throw new DpekError(`workspace group '${opts.group}' is not in team.yaml fabric.workspaceGroups (${Object.keys(groups).join(", ") || "none"})`);
    names.push(...groups[key]);
  }
  if (!names.length) {
    const w = chooseWorkspace(list, { branch: opts.branch, noWorkspaceBranch: opts.noWorkspaceBranch });
    refuseNeverTouch(w?.name);
    refuseNeverTouch(w?.id);
    return w ? [w] : [];
  }
  const out: FabricWorkspace[] = [];
  for (const n of names) {
    refuseNeverTouch(n);
    // a workspace that team.yaml does not list is still usable: the signed-in user's access decides, the name decides ACC/PRD
    const w = chooseWorkspace(list, { workspace: n }) ?? { name: n, environment: inferEnv(n) };
    if (!out.some((o) => o.name === w.name)) out.push(w);
  }
  return out;
}

export function buildPlan(files: string[], list: FabricWorkspace[], opts: { branch?: string; workspace?: string }): Plan {
  // a plan never proposes a never-touch workspace
  const chosen = chooseWorkspace(list, opts);
  const first = chosen && !isNeverTouchWorkspace(chosen) ? chosen : undefined;
  const matched = opts.workspace ? [] : matchingWorkspaces(list, opts.branch).filter((w) => !isNeverTouchWorkspace(w));
  return { workspace: first, workspaces: matched.length > 1 ? matched : first ? [first] : [], items: mapItems(files) };
}

export function formatPlan(p: Plan, branch: string, target: string): string {
  const lines = [`Fabric plan for ${branch} (vs ${target}):`];
  if (p.workspaces.length > 1) lines.push(`workspaces (branch rules): ${p.workspaces.map((w) => `${w.name} (${w.environment})`).join(", ")}`);
  else
    lines.push(
      p.workspace
        ? `workspace: ${p.workspace.name} (${p.workspace.environment})`
        : "workspace: none found in team.yaml fabric.workspaces; pass --workspace <name|id>",
    );
  if (p.strategy) lines.push(`strategy: ${p.strategy}`);
  if (!p.items.length) {
    lines.push("No Fabric items changed: nothing to run in Fabric.");
    return lines.join("\n");
  }
  let n = 0;
  for (const it of p.items) {
    const all = p.workspaces.length > 1 ? p.workspaces.map((w) => ` --workspace ${w.name}`).join("") : "";
    const how = it.jobType ? `run: dpek fabric run --item ${it.name}${all} --wait` : "nothing to run";
    lines.push(`${++n}. ${it.type} ${it.name} (${it.via ? `calls changed ${it.via}${it.activity ? ` in activity ${it.activity}` : ""}` : `${it.files} file${it.files === 1 ? "" : "s"}`}): ${how}`);
    if (it.functions?.length) lines.push(`   functions: ${it.functions.join(", ")}`);
    if (it.note) lines.push(`   ${it.note}`);
    const ws = p.workspace ? ` --workspace ${p.workspace.name}` : "";
    const create = `dpek fabric item create${ws} --type ${it.type} --name ${it.name} --definition-dir ${it.dir}`;
    const update = `dpek fabric item update${ws} --item ${it.name} --type ${it.type} --definition-dir ${it.dir}`;
    if (it.inWorkspace === true) lines.push(`   in workspace: yes; update first: ${update}`);
    else if (it.inWorkspace === false) lines.push(`   in workspace: no; create first: ${create}`);
    else lines.push(`   deploy: ${update} (new item: ${create}; add --check-workspace to know which)`);
  }
  // in one call what does not depend on another changed item; a caller of a changed item after it (it runs that item again)
  const runnable = p.items.filter((i) => i.jobType);
  if (runnable.length > 1) {
    const all = p.workspaces.length > 1 ? p.workspaces.map((w) => ` --workspace ${w.name}`).join("") : "";
    const call = (xs: PlanItem[]) => `dpek fabric run${xs.map((i) => ` --item ${i.name}`).join("")}${all} --wait`;
    const first = runnable.filter((i) => !i.via);
    const after = runnable.filter((i) => i.via);
    if (first.length) lines.push(`run together (independent): ${call(first)}`);
    if (after.length) lines.push(`then (calls a changed item): ${call(after)}`);
  }
  return lines.join("\n");
}

// ---- guard -----------------------------------------------------------------

/** Stage from a workspace name: only acc/prd are recognised (a name such as DEV-test-project stays dev). */
export function inferEnv(name: string): Env {
  if (/(^|[^a-z0-9])(prd|prod|production|productie)([^a-z0-9]|$)/i.test(name)) return "prd";
  if (/(^|[^a-z0-9])(acc|acceptance|acceptatie|acpt|uat)([^a-z0-9]|$)/i.test(name)) return "acc";
  return "dev";
}

/** Workspace names that may be proposed to the user or an agent: never one whose name says ACC or PRD. */
export const notAccPrd = (names: string[]): string[] => names.filter((n) => inferEnv(n) === "dev");

/** The team.yaml entry of a workspace: by its id, else by its name. */
export function listedWorkspace(list: FabricWorkspace[], w: { id?: string; name: string }): FabricWorkspace | undefined {
  const id = w.id?.toLowerCase();
  return (id ? list.find((x) => x.id?.toLowerCase() === id) : undefined) ?? list.find((x) => x.name.toLowerCase() === w.name.toLowerCase());
}

/** The stage of a workspace: what team.yaml says for its id or its name, else what the name says. */
export const stageOf = (list: FabricWorkspace[], w: { id?: string; name: string }): Env => listedWorkspace(list, w)?.environment ?? inferEnv(w.name);

/** ACC or PRD when team.yaml or the workspace name says so; undefined otherwise. For the guards on data (sql, Livy, --override). */
export function accPrd(w: FabricWorkspace): "acc" | "prd" | undefined {
  const env = w.environment === "acc" || w.environment === "prd" ? w.environment : inferEnv(w.name);
  return env === "acc" || env === "prd" ? env : undefined;
}

/**
 * PRD is the developer's own: an agent never runs it, also not with --allow-env prd, also not when the user asks. The agent
 * shows the command; the developer runs it in a terminal, where it works. ACC with --allow-env acc runs for an agent too.
 */
export function refusePrdForAgent(env: string, what: string): void {
  if (env !== "prd" || !trace.agent) return;
  throw new DpekError(`${what} is PRD: an agent (${trace.agent}) never runs PRD, also not when asked. Show the developer this same command (with --allow-env prd) to run in their own terminal`);
}

export function guardEnv(w: FabricWorkspace, allowEnv: string | undefined): void {
  if (SAFE_ENVS.includes(w.environment)) return;
  if (allowEnv && allowEnv.toLowerCase() === w.environment) return refusePrdForAgent(w.environment, `workspace '${w.name}'`);
  const E = w.environment.toUpperCase();
  throw new DpekError(`workspace '${w.name}' is ${E}: the developer runs ${E}, the CLI only runs dev/feature (--allow-env ${w.environment} only when the developer asked for it)`);
}

// ---- auth ------------------------------------------------------------------

export interface FabricAuthDeps {
  env: NodeJS.ProcessEnv;
  exec?: Exec;
  cacheFile?: string;
  now?: () => number;
  /** Token audience (default Fabric); OneLake uses https://storage.azure.com. */
  resource?: string;
  /** Environment variable that overrides the token (default DPEK_FABRIC_TOKEN). */
  tokenVar?: string;
}

/** A token provider; `invalidate` drops the in-memory and the cached token so the next call asks `az` again. */
export type AuthFn = (() => Promise<string>) & { invalidate?: () => void };

/** What each token is for, in the words the user knows. */
const AUDIENCE: Record<string, string> = {
  [FABRIC_RESOURCE]: "Fabric",
  [ONELAKE_RESOURCE]: "OneLake",
  "https://database.windows.net/": "the SQL endpoint",
  "https://analysis.windows.net/powerbi/api": "Power BI",
  "https://kusto.kusto.windows.net": "Kusto",
};

/**
 * The sign-in message of one token: its audience, the az scope that gives it and its own variable. az's own reason goes
 * along, as it often names the fix (az login --scope ..., another tenant).
 */
export function notSignedIn(resource: string, tokenVar: string, azError?: unknown): string {
  const why = azError === undefined ? undefined : String((azError as Error)?.message ?? azError).split(/\r?\n/).map((l) => l.replace(/^ERROR:\s*/i, "").trim()).find(Boolean);
  const az = why ? ` (az: ${redact(why).slice(0, 200)})` : "";
  if (resource === FABRIC_RESOURCE) return `not signed in to Fabric: run 'az login' or set ${tokenVar}${az}`;
  return `not signed in to ${AUDIENCE[resource] ?? resource}: run 'az login --scope ${resource.replace(/\/$/, "")}/.default' or set ${tokenVar}${az}`;
}

export function makeFabricAuth(deps: FabricAuthDeps): AuthFn {
  const exec = deps.exec ?? defaultExec;
  const now = deps.now ?? Date.now;
  const resource = deps.resource ?? FABRIC_RESOURCE;
  const tokenVar = deps.tokenVar ?? "DPEK_FABRIC_TOKEN";
  const name = resource === FABRIC_RESOURCE ? "fabric-token.json" : resource === ONELAKE_RESOURCE ? "onelake-token.json" : `token-${resource.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "")}.json`;
  const cacheFile = deps.cacheFile ?? stateFile(deps.env, name, `dpek-${name}`);
  let cached: string | undefined;
  // an az token ends (about an hour): a long command (run --wait) asks for a new one two minutes before
  let cachedUntil = Infinity;
  // the token came from the environment variable: the az cache file has nothing to do with it
  let fromEnv = false;
  const get: AuthFn = async () => {
    if (cached && cachedUntil - 120_000 > now()) return cached;
    cached = undefined;
    cachedUntil = Infinity;
    fromEnv = !!deps.env[tokenVar];
    if (fromEnv) return (cached = `Bearer ${deps.env[tokenVar]}`);
    try {
      if (existsSync(cacheFile)) {
        const c = JSON.parse(readFileSync(cacheFile, "utf8")) as { token: string; expiresAt: number };
        if (c.token && c.expiresAt - 120_000 > now()) {
          // still valid but expiring soon: renew it in a detached process, so no command waits for az
          if (!deps.exec && c.expiresAt - REFRESH_AHEAD_MS < now()) refreshTokenInBackground(resource, cacheFile);
          cachedUntil = c.expiresAt;
          return (cached = `Bearer ${c.token}`);
        }
      }
    } catch {
      /* ignore a broken cache */
    }
    try {
      const j = azToken(exec, !deps.exec, deps.env, resource, now);
      const expiresAt = j.expires_on ? Number(j.expires_on) * 1000 : Date.parse(j.expiresOn ?? "") || now() + 30 * 60_000;
      try {
        writeFileSync(cacheFile, JSON.stringify({ token: j.accessToken, expiresAt }), { mode: 0o600 });
      } catch {
        /* cache is optional */
      }
      // what az just gave is used for five minutes at least (a PC clock that runs ahead must not start az on every request)
      cachedUntil = Math.max(expiresAt, now() + 5 * 60_000);
      return (cached = `Bearer ${j.accessToken}`);
    } catch (e) {
      // az could not reach the network or answer in time: that says nothing about the sign-in (a watch looks again later)
      throw Object.assign(new DpekError(notSignedIn(resource, tokenVar, e)), isTransient(e) ? { transient: true } : {});
    }
  };
  get.invalidate = () => {
    cached = undefined;
    if (fromEnv) return;
    try {
      rmSync(cacheFile, { force: true });
    } catch {
      /* the cache is optional */
    }
  };
  return get;
}

// ---- client ----------------------------------------------------------------

export interface FabricItem {
  id: string;
  displayName: string;
  type: string;
  description?: string;
  workspaceId?: string;
}
export interface JobInstance {
  id: string;
  itemId?: string;
  jobType?: string;
  invokeType?: string;
  status: string;
  startTimeUtc?: string;
  endTimeUtc?: string;
  failureReason?: { errorCode?: string; message?: string };
}

/** A Fabric REST failure with its HTTP status, so callers can fall back when an endpoint is not available. */
/**
 * Fabric's naming rule for lakehouses (and their tables): letters, digits and underscores, starting with a letter, at most 256
 * characters. Fabric itself answers a wrong name with "The request has an invalid input"; this says what is wrong and offers a name.
 */
export function lakehouseNameProblem(name: string): string | undefined {
  if (/^[A-Za-z][A-Za-z0-9_]{0,255}$/.test(name)) return undefined;
  const fixed = name.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^[^A-Za-z]+/, "") || "lh";
  return `a lakehouse name may only contain letters, digits and underscores and must start with a letter (got '${name}'); for example '${fixed.slice(0, 256)}'`;
}

export class FabricHttpError extends DpekError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Fabric gave no answer at all (no network, VPN, proxy, or the time limit): nothing is known about the request. */
export class FabricUnreachableError extends DpekError {}

/** A POST can start work even if its answer is lost. Never infer a job id from the latest run. */
export class FabricJobStartUncertain extends DpekError {
  constructor(readonly inspect: string, readonly reason: string) {
    super(`The job may already be running. Before starting it again, check with ${inspect}\n${reason}`);
  }
}

/** No workspace of that name for this sign-in. */
export class WorkspaceNotFoundError extends DpekError {}

/**
 * How long a read waits for the answer to start: 60 s (DPEK_HTTP_TIMEOUT_MS sets it). The body has no limit of its own (a driver
 * log or a OneLake file takes what it takes; fetch itself ends a body that stops arriving), and a write has none: it may run long.
 */
const READ_MS = 60_000;
function limitFor(method: string): number | undefined {
  if (method !== "GET") return undefined;
  const v = Number(process.env.DPEK_HTTP_TIMEOUT_MS);
  return Number.isFinite(v) && v > 0 ? v : READ_MS;
}

/** Times a read is asked again after no answer or a gateway error (1, 2, 4 s). */
const READ_RETRIES = 3;
/** A POST that only reads (a definition, the activity runs of a pipeline run, a DAX or KQL query): asked again like a GET. */
const READ_ONLY_POST = /\/(getDefinition|queryactivityruns|executeQueries)$|\/v[12]\/rest\/query$/i;
const onlyReads = (method: string, url: string): boolean => method === "GET" || (method === "POST" && READ_ONLY_POST.test(new URL(url).pathname));
/**
 * A long-running operation is followed at most this long: a read (a definition) 30 min, a change 4 h (an environment publish or
 * a deployment can take an hour). Without Retry-After it is looked at every 10 s at most.
 */
const LRO_READ_LIMIT_MS = 30 * 60_000;
const LRO_WRITE_LIMIT_MS = 4 * 3_600_000;
const LRO_STEP_MAX_S = 10;
/** Answers of a gateway in between, not of Fabric itself. */
const GATEWAY = [408, 502, 503, 504];

/**
 * A request that got no answer, in one line with the cause: the time limit, or why the host could not be reached (fetch only
 * says "fetch failed"; the reason is in its cause). Undefined for any other error.
 */
function unreachable(e: unknown, method: string, url: string, limitMs: number | undefined, answered: boolean, reads = method === "GET"): FabricUnreachableError | undefined {
  if (e instanceof DpekError) return undefined;
  const err = e as Error & { code?: string; cause?: { code?: string; message?: string } };
  const text = String(err?.message ?? e);
  const timedOut = !answered && ["TimeoutError", "AbortError"].includes(err?.name);
  const code = err?.cause?.code ?? err?.code;
  if (!timedOut && !code && !/fetch failed|terminated|getaddrinfo|ENOTFOUND|ECONNRE|ETIMEDOUT|EAI_AGAIN|socket hang up|network/i.test(text)) return undefined;
  const u = new URL(url);
  const ms = limitMs ?? 0;
  const why = timedOut ? `no answer within ${ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`}` : (code ?? (text === "fetch failed" ? (err?.cause?.message ?? text) : text));
  const after = reads ? "" : " The request may have arrived: check before you send it again";
  // the answer had started: the host was reached, the rest of the body did not come
  if (answered) return new FabricUnreachableError(`the answer of ${u.host} broke off (${why}; ${method} ${u.pathname}): network, VPN or proxy?${after}`);
  return new FabricUnreachableError(`cannot reach ${u.host} (${why}; ${method} ${u.pathname}): network, VPN or proxy?${after}`);
}

export interface FabricClientOpts {
  sleep?: (ms: number) => Promise<void>;
  /** 0 skips every wait (tests); 1 honours Retry-After. */
  waitScale?: number;
  maxRetries?: number;
  /** Auth for OneLake (storage) calls. */
  storageAuth?: AuthFn;
  /** Auth for the Power BI REST API (refresh history). */
  powerbiAuth?: AuthFn;
  /** Auth for Kusto (KQL database query service). */
  kustoAuth?: AuthFn;
  /** The identity behind the three auth functions (for hints and reporting). */
  identity?: import("./fabric-auth.js").FabricIdentity;
}

export interface Res {
  status: number;
  data: any;
  headers: Headers;
  text: string;
  /** The body as it came, for a request with `binary` (then `text` is empty). */
  bytes?: Uint8Array;
}

/** "Did you mean": names that contain the wanted text or share its start, best first. */
export function didYouMean(wanted: string, names: string[], max = 3): string[] {
  const w = wanted.toLowerCase();
  const score = (n: string) => {
    const l = n.toLowerCase();
    if (l.includes(w) || w.includes(l)) return 3;
    let p = 0;
    while (p < l.length && p < w.length && l[p] === w[p]) p++;
    if (p >= 3) return 2;
    const tokens = w.split(/[^a-z0-9]+/).filter((t) => t.length > 2);
    return tokens.some((t) => l.includes(t)) ? 1 : 0;
  };
  return names
    .map((n) => ({ n, s: score(n) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.n.localeCompare(b.n))
    .slice(0, max)
    .map((x) => x.n);
}

const hint = (wanted: string, names: string[]) => {
  const d = didYouMean(wanted, names);
  return d.length ? `; did you mean: ${d.join(", ")}?` : "";
};

export class FabricClient {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly scale: number;
  private readonly maxRetries: number;
  get identity() {
    return this.opts.identity;
  }
  constructor(
    private readonly auth: AuthFn,
    private readonly fetchFn: typeof fetch,
    private readonly opts: FabricClientOpts = {},
  ) {
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.scale = opts.waitScale ?? 1;
    this.maxRetries = opts.maxRetries ?? 5;
  }

  wait(ms: number): Promise<void> {
    return this.scale === 0 ? Promise.resolve() : this.sleep(ms * this.scale);
  }

  /**
   * One HTTP call with 429 back-off (Retry-After, else exponential). `path` may be an absolute URL (OneLake). `binary` gives the
   * body as bytes: a file that is not UTF-8 text (parquet, zip, another code page) does not survive being read as text.
   * A read (also a POST that only reads) that gets no answer, or a gateway error, is asked again three times; a write never
   * is: it may have arrived.
   */
  async request(method: string, path: string, body?: unknown, o: { storage?: boolean; powerbi?: boolean; kusto?: boolean; accept?: string; raw?: string | Uint8Array; headers?: Record<string, string>; binary?: boolean } = {}): Promise<Res> {
    const url = /^https?:\/\//.test(path) ? path : `${FABRIC_API}${path}`;
    if (hasNeverTouch()) await this.refuseNeverTouch(url, body, o.raw);
    let refreshed = false;
    // tries after no answer or a gateway error, and after a 429, are counted apart: one does not use up the other's
    let again = 0;
    let throttled = 0;
    const limit = limitFor(method);
    const reads = onlyReads(method, url);
    for (;;) {
      const provider: AuthFn = o.storage && this.opts.storageAuth ? this.opts.storageAuth : o.powerbi && this.opts.powerbiAuth ? this.opts.powerbiAuth : o.kusto && this.opts.kustoAuth ? this.opts.kustoAuth : this.auth;
      const authorization = await provider();
      let res: Response;
      let bytes: Uint8Array | undefined;
      let text: string;
      // the limit is on the start of the answer only: once it comes, the body arrives at its own pace
      const ctl = limit ? new AbortController() : undefined;
      const timer = ctl ? setTimeout(() => ctl.abort(), limit) : undefined;
      let answered = false;
      try {
        res = await this.fetchFn(url, {
          method,
          headers: {
            Authorization: authorization,
            Accept: o.accept ?? "application/json",
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...(o.headers ?? {}),
          },
          body: o.raw !== undefined ? (o.raw as BodyInit) : body !== undefined ? JSON.stringify(body) : undefined,
          ...(ctl ? { signal: ctl.signal } : {}),
        });
        clearTimeout(timer);
        answered = true;
        bytes = o.binary ? new Uint8Array(await res.arrayBuffer()) : undefined;
        // the bytes of a refusal are its message
        text = bytes ? (res.ok ? "" : new TextDecoder().decode(bytes)) : await res.text();
      } catch (e) {
        clearTimeout(timer);
        const lost = unreachable(e, method, url, limit, answered, reads);
        if (!lost) throw e;
        if (!reads || again >= READ_RETRIES) throw lost;
        await this.wait(1000 * 2 ** again++);
        continue;
      }
      if (res.status === 429 && throttled < this.maxRetries) {
        const ra = Number(res.headers.get("retry-after"));
        const n = throttled++;
        await this.wait((Number.isFinite(ra) && ra > 0 ? ra : 2 ** n) * 1000);
        continue;
      }
      if (reads && GATEWAY.includes(res.status) && again < READ_RETRIES) {
        await this.wait(1000 * 2 ** again++);
        continue;
      }
      // a cached token can be stale or from another identity (live: OneLake answered 401 until the cache file was deleted): ask az once more
      if (res.status === 401 && provider.invalidate && !refreshed) {
        refreshed = true;
        provider.invalidate();
        continue;
      }
      if (res.status === 401)
        throw new FabricHttpError(
          o.storage ? notSignedIn(ONELAKE_RESOURCE, "DPEK_ONELAKE_TOKEN") : o.powerbi ? notSignedIn("https://analysis.windows.net/powerbi/api", "DPEK_POWERBI_TOKEN") : o.kusto ? notSignedIn("https://kusto.kusto.windows.net", "DPEK_KUSTO_TOKEN") : notSignedIn(FABRIC_RESOURCE, "DPEK_FABRIC_TOKEN"),
          401,
        );
      if (!res.ok) {
        let detail = "";
        try {
          const j = JSON.parse(text) as { message?: string; errorCode?: string; error?: { message?: string }; moreDetails?: { errorCode?: string; message?: string }[] };
          // Fabric's reason is often only in moreDetails ("DisplayName is Invalid for ArtifactType"): add it, and the error code
          const more = (j.moreDetails ?? []).map((m) => (m.message ?? m.errorCode ?? "").replace(/<\/?pi>/g, "")).filter(Boolean);
          detail = redact([j.errorCode && j.errorCode !== j.message ? `${j.errorCode}:` : "", j.message ?? j.error?.message ?? "", ...more.map((m) => `(${m})`)].filter(Boolean).join(" "));
        } catch {
          detail = redact(text.slice(0, 200));
        }
        if (res.status === 403 && /feature is not available|FeatureNotAvailable/i.test(text)) {
          const ws = /\/workspaces\/([0-9a-f-]{36})/i.exec(path)?.[1];
          throw new FabricHttpError(`the workspace${ws ? ` ${ws}` : ""} has no capacity (or its capacity is paused), so Fabric cannot create or run items there (403 "The feature is not available"). Assign one: dpek fabric workspace assign-capacity --workspace <workspace> --capacity <name|id> (list them: dpek fabric capacities)`, 403);
        }
        if (res.status === 403) throw new FabricHttpError(`Fabric denied access (403): your account needs access to this workspace${detail ? ` (${detail})` : ""}`, 403);
        if (res.status === 429) throw new FabricHttpError(`Fabric kept answering 429 (too many requests) after ${this.maxRetries} retries; try again in a minute`, 429);
        throw new FabricHttpError(`Fabric ${method} ${path.split("?")[0]} failed (${res.status})${detail ? `: ${detail}` : ""}`, res.status);
      }
      let data: any = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        /* non-JSON body */
      }
      return { status: res.status, data, headers: res.headers, text, ...(bytes ? { bytes } : {}) };
    }
  }

  /** All pages of a list endpoint (continuationToken); the array is `value` or `data`. */
  async list<T = any>(path: string, o: { key?: string; powerbi?: boolean } = {}): Promise<T[]> {
    const out: T[] = [];
    let token: string | undefined;
    for (let page = 0; page < 500; page++) {
      const sep = path.includes("?") ? "&" : "?";
      const r = await this.request("GET", token ? `${path}${sep}continuationToken=${encodeURIComponent(token)}` : path, undefined, { powerbi: o.powerbi });
      out.push(...(((o.key ? r.data[o.key] : (r.data.value ?? r.data.data)) as T[] | undefined) ?? []));
      token = r.data.continuationToken || undefined;
      if (!token) break;
    }
    return out;
  }

  /**
   * A call that may be a long-running operation: 202 + Location/x-ms-operation-id is polled until
   * Succeeded (then the result is fetched when there is one) or Failed.
   */
  async lro(method: string, path: string, body?: unknown, o: { powerbi?: boolean } = {}): Promise<{ status: number; data: any; headers: Headers }> {
    const first = await this.request(method, path, body, { powerbi: o.powerbi });
    if (first.status !== 202) return first;
    const loc = first.headers.get("location") ?? "";
    const opId = first.headers.get("x-ms-operation-id") ?? /operations\/([^/?]+)/.exec(loc)?.[1];
    if (!opId) return first;
    // Retry-After is Fabric's guess for a slow operation; most are done in a second or two (a definition read): the first look
    // after 1 s, then 2, 4, 8 s, never later than Retry-After says
    let retry = Number(first.headers.get("retry-after")) || LRO_STEP_MAX_S;
    const reads = onlyReads(method, /^https?:\/\//.test(path) ? path : `${FABRIC_API}${path}`);
    const limit = reads ? LRO_READ_LIMIT_MS : LRO_WRITE_LIMIT_MS;
    let waited = 0;
    for (let i = 0; ; i++) {
      const step = Math.min(2 ** i, retry) * 1000;
      if (waited + step > limit) {
        const look = `dpek fabric api get_operation --arg operationId=${opId}`;
        throw new DpekError(`Fabric accepted ${method} ${path.split("?")[0]} (operation ${opId}) and it may still run, but it did not finish within ${limit % 3_600_000 ? `${limit / 60_000} min` : `${limit / 3_600_000} h`}${reads ? `; its state: ${look}` : `: do not start it again; follow it with: ${look}`}`);
      }
      waited += step;
      await this.wait(step);
      const st = await this.request("GET", `/operations/${opId}`).catch((e) => {
        // Fabric accepted the call: an operation whose state cannot be read is not one that failed
        if (isLostPoll(e)) throw new DpekError(`Fabric accepted ${method} ${path.split("?")[0]} (operation ${opId}) and it may still run, but its state could not be read: ${(e as Error).message.split("\n")[0]}`);
        throw e;
      });
      const s = String(st.data.status ?? "");
      if (/^succeeded$/i.test(s)) {
        try {
          const res = await this.request("GET", `/operations/${opId}/result`);
          return { status: 200, data: res.data, headers: res.headers };
        } catch (e) {
          if (e instanceof FabricHttpError && (e.status === 404 || e.status === 400)) return { status: 200, data: st.data, headers: st.headers };
          throw e;
        }
      }
      if (/^failed$/i.test(s)) {
        const er = st.data.error as { errorCode?: string; message?: string } | undefined;
        throw new DpekError(`Fabric operation ${opId} failed${er ? `: ${er.errorCode ?? ""} ${er.message ?? ""}`.trimEnd() : ""}`);
      }
      retry = Number(st.headers.get("retry-after")) || retry;
    }
  }

  /** Never-touch workspaces left out of the last workspace list (team.yaml fabric.neverTouchWorkspaces). */
  hiddenWorkspaces = 0;
  private neverTouchIdsKnown = false;

  /**
   * team.yaml fabric.neverTouchWorkspaces: no call reaches such a workspace, whatever form it takes in the URL or the body. A name
   * on the list whose id is not on it is looked up once in the workspace list (a list call, nothing inside the workspace).
   */
  private async refuseNeverTouch(url: string, body: unknown, raw: unknown): Promise<void> {
    const text = typeof raw === "string" ? raw : body !== undefined ? JSON.stringify(body) : undefined;
    refuseNeverTouchCall(url, text);
    if (!this.neverTouchIdsKnown && neverTouchNamesWithoutId() && /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(url + (text ?? ""))) {
      this.neverTouchIdsKnown = true; // before the list: its own paging calls must not look it up again
      await this.workspaces();
      refuseNeverTouchCall(url, text);
    }
  }

  async workspaces(): Promise<{ id: string; displayName: string; type?: string; capacityId?: string; description?: string }[]> {
    const all = await this.list<{ id: string; displayName: string; type?: string; capacityId?: string; description?: string }>("/workspaces");
    if (!hasNeverTouch()) return all;
    // a never-touch workspace is never listed, proposed or picked: its id is remembered so a call by id is refused too
    for (const w of all) learnNeverTouchId(w.displayName, w.id);
    this.neverTouchIdsKnown = true;
    const shown = all.filter((w) => !isNeverTouchWorkspace(w));
    this.hiddenWorkspaces = all.length - shown.length;
    return shown;
  }

  async workspaceId(w: FabricWorkspace): Promise<string> {
    refuseNeverTouch(w.name);
    refuseNeverTouch(w.id);
    if (w.id) return w.id;
    if (isGuid(w.name)) return w.name;
    const all = await this.workspaces();
    refuseNeverTouch(w.name); // a link or path with the id of a never-touch workspace: known once the list was read
    const hit = all.find((x) => x.displayName.toLowerCase() === w.name.toLowerCase());
    // "did you mean" never proposes an ACC or PRD workspace: an agent would take the hint
    if (!hit) throw new WorkspaceNotFoundError(`Fabric workspace '${w.name}' not found for your account (it sees ${all.length} workspace(s); which account and tenant: dpek fabric auth status)${hint(w.name, notAccPrd(all.map((x) => x.displayName)))}`);
    return hit.id;
  }

  /**
   * A workspace that team.yaml does not list the way it was given, with its id and its stage. An id says nothing about ACC or PRD:
   * its display name is read first (one GET). The stage is team.yaml's for that id or name, else what the name says.
   */
  async resolveWorkspace(list: FabricWorkspace[], w: FabricWorkspace): Promise<FabricWorkspace & { id: string }> {
    const id = await this.workspaceId(w);
    let name = w.name;
    if (isGuid(name)) {
      name = String(((await this.request("GET", `/workspaces/${id}`)).data as { displayName?: string }).displayName ?? "");
      if (!name) throw new DpekError(`the name of workspace ${id} could not be read, so it is not known whether it is ACC or PRD; pass --workspace <name>`);
    }
    const listed = listedWorkspace(list, { id, name });
    return listed ? { ...listed, name, id } : { name, id, environment: inferEnv(name) };
  }

  async items(wsId: string, type?: string): Promise<FabricItem[]> {
    return this.list<FabricItem>(`/workspaces/${wsId}/items${type ? `?type=${encodeURIComponent(type)}` : ""}`);
  }

  /**
   * A read of an item that a cleanup deleted (it is in the workspace's recycle bin): restored to read it, put back into the
   * recycle bin after the command (putBack). Only for reads (`recoverDeleted`), only where a write is allowed
   * (`recoverAllowed`: dev/feature, or the environment --allow-env names); never a guess: one item by that name or id.
   */
  recoverDeleted = false;
  recoverAllowed = false;
  readonly recovered: { wsId: string; item: FabricItem }[] = [];

  /** The deleted item by name or id from the recycle bin, restored; `blocked` when it is there but may not be restored here. */
  async recoverByName(wsId: string, item: string, type?: string): Promise<{ item?: FabricItem; blocked?: string }> {
    if (!this.recoverDeleted) return {};
    let bin: { id: string; displayName: string; type: string; retentionExpirationDateTime?: string }[];
    try {
      bin = await this.list(`/workspaces/${wsId}/recoverableItems`);
    } catch {
      return {}; // no recycle bin (tenant setting off, an older API): the plain "not found"
    }
    const hits = bin.filter((i) => (i.id.toLowerCase() === item.toLowerCase() || i.displayName.toLowerCase() === item.toLowerCase()) && (!type || i.type.toLowerCase() === type.toLowerCase()));
    if (hits.length !== 1) return {};
    const h = hits[0];
    if (!this.recoverAllowed) return { blocked: `'${h.displayName}' is in the recycle bin of this workspace (until ${String(h.retentionExpirationDateTime ?? "").slice(0, 10) || "its retention ends"}); restoring it is a write, not done here` };
    const r = await this.lro("POST", `/workspaces/${wsId}/recoverableItems/${h.id}/recover`);
    const back = ((r.data as { value?: FabricItem[] } | undefined)?.value ?? []).find((x) => x.displayName === h.displayName) ?? { id: h.id, displayName: h.displayName, type: h.type };
    this.recovered.push({ wsId, item: back });
    return { item: back };
  }

  /** The items restored for a read go back into the recycle bin (a soft delete, as the cleanup did): one line each. */
  async putBack(): Promise<string[]> {
    const out: string[] = [];
    for (const r of this.recovered.splice(0)) {
      try {
        await this.request("DELETE", `/workspaces/${r.wsId}/items/${r.item.id}`);
        out.push(`${r.item.type} '${r.item.displayName}' was deleted (in the recycle bin): restored to read it, and back in the recycle bin now`);
      } catch (e) {
        out.push(`${r.item.type} '${r.item.displayName}' was restored from the recycle bin to read it and stays restored: putting it back failed (${(e as Error).message.split("\n")[0]}); delete it yourself if it should go`);
      }
    }
    return out;
  }

  async resolveItem(wsId: string, item: string, type?: string, snapshot?: readonly FabricItem[]): Promise<FabricItem> {
    const items = snapshot ?? await this.items(wsId);
    const pool = type ? items.filter((i) => i.type.toLowerCase() === type.toLowerCase()) : items;
    const hits = pool.filter((i) => i.id.toLowerCase() === item.toLowerCase() || i.displayName.toLowerCase() === item.toLowerCase());
    if (!hits.length) {
      const rec = await this.recoverByName(wsId, item, type);
      if (rec.item) return rec.item;
      throw new DpekError(`item '${item}' not found in this workspace${rec.blocked ? `; ${rec.blocked}` : hint(item, pool.map((i) => i.displayName))}`);
    }
    // every lakehouse has a SQL endpoint of the same name: the name means the lakehouse (the endpoint by --type or its id)
    // code-unit order, not the locale's: the joined text is compared with a fixed literal
    const types = hits.map((h) => h.type).sort((a, b) => Number(a > b) - Number(a < b)).join(",");
    if (types === "Lakehouse,SQLEndpoint") return hits.find((h) => h.type === "Lakehouse")!;
    if (hits.length > 1) throw new DpekError(`item name '${item}' is ambiguous (${hits.map((h) => h.type).join(", ")}); pass --type <Type> or the item id`);
    return hits[0];
  }

  async startJob(wsId: string, item: FabricItem, executionData?: unknown): Promise<string> {
    const jobType = jobTypeFor(item.type);
    if (!jobType) throw new DpekError(`${item.type} '${item.displayName}' cannot run on demand (only Notebook, DataPipeline and CopyJob)`);
    const inspect = [wsId, item.id].every(id => /^[\w][\w-]*$/.test(id))
      ? `dpek fabric jobs --workspace ${wsId} --item ${item.id} --top 3`
      : "dpek fabric jobs for this workspace and item";
    let r: Res;
    try {
      r = await this.request("POST", `/workspaces/${wsId}/items/${item.id}/jobs/instances?jobType=${jobType}`, executionData ? { executionData } : undefined);
    } catch (e) {
      if (e instanceof FabricUnreachableError || (e instanceof FabricHttpError && (e.status === 408 || e.status >= 500)))
        throw new FabricJobStartUncertain(inspect, e.message);
      throw e;
    }
    const jobId = /(?:^|\/)instances\/([\w-]+)\/?(?:[?#].*)?$/.exec(r.headers.get("location") ?? "")?.[1];
    if (!jobId) throw new FabricJobStartUncertain(inspect, "Fabric accepted the job but returned no job id");
    return jobId;
  }

  async jobStatus(wsId: string, itemId: string, jobId: string): Promise<JobInstance> {
    const r = await this.request("GET", `/workspaces/${wsId}/items/${itemId}/jobs/instances/${jobId}`);
    return r.data as JobInstance;
  }

  async jobs(wsId: string, itemId: string): Promise<JobInstance[]> {
    return this.list<JobInstance>(`/workspaces/${wsId}/items/${itemId}/jobs/instances`);
  }

  async cancelJob(wsId: string, itemId: string, jobId: string): Promise<void> {
    await this.request("POST", `/workspaces/${wsId}/items/${itemId}/jobs/instances/${jobId}/cancel`);
  }
}

export const isDone = (s: string) => ["Completed", "Failed", "Cancelled", "Deduped"].includes(s);

/** Status reads in a row that may get no answer before a wait gives up; the job runs on in Fabric meanwhile. */
export const MAX_LOST_POLLS = 10;

/** A status read that says nothing about the job: no answer, a server error, throttled. Not signed in, no access and not found end a wait. */
export const isLostPoll = (e: unknown): boolean => e instanceof FabricUnreachableError || (e instanceof FabricHttpError && (e.status >= 500 || e.status === 408 || e.status === 429));

/** The end of a wait that lost its job: what is known (it was started), and the command that follows it instead of a second run. */
const lostJob = (jobId: string, e: unknown, follow: string): DpekError =>
  new DpekError(`job ${jobId} was started and may still run: its state could not be read ${MAX_LOST_POLLS} times in a row (${(e as Error).message.split("\n")[0]}). Do not start it again; follow it with: ${follow}`);

/**
 * A workspace or item name as one argument of a command the user or an agent pastes: bare when it is one word, else in double
 * quotes (PowerShell and bash alike); a name with a quote, $ or backtick has no quoting both shells read alike, so its id goes instead.
 */
export const cliArg = (name: string, id?: string): string => (/^[\w./-]+$/.test(name) ? name : /["`$]/.test(name) && id ? id : `"${name}"`);

export async function waitForJob(
  c: FabricClient,
  wsId: string,
  itemId: string,
  jobId: string,
  opts: { pollMs: number; timeoutMs?: number; onPoll?: (j: JobInstance) => void; follow?: string },
): Promise<JobInstance> {
  const deadline = Date.now() + (opts.timeoutMs ?? 6 * 3600_000);
  const follow = opts.follow ?? `dpek fabric status --job ${jobId} --item ${itemId}`;
  let lost = 0;
  for (;;) {
    let j: JobInstance | undefined;
    try {
      j = await c.jobStatus(wsId, itemId, jobId);
      lost = 0;
    } catch (e) {
      // no answer says nothing about the job, which runs on in Fabric: the wait goes on, and ends only after ten in a row
      if (!isLostPoll(e)) throw e;
      if (++lost >= MAX_LOST_POLLS) throw lostJob(jobId, e, follow);
    }
    if (j && isDone(j.status)) return j;
    if (j) opts.onPoll?.(j);
    if (Date.now() > deadline) throw new DpekError(`job ${jobId} still ${j?.status ?? "running"} after the timeout; check with: ${follow}`);
    await new Promise((r) => setTimeout(r, opts.pollMs));
  }
}

export function formatJob(j: JobInstance, itemName: string): string {
  const lines = [`job ${j.id}: ${j.status} (${itemName})`];
  if (j.startTimeUtc) lines.push(`started: ${j.startTimeUtc}${j.endTimeUtc ? `, ended: ${j.endTimeUtc}` : ""}`);
  if (j.status === "Failed") {
    const f = j.failureReason;
    lines.push(`failure: ${f?.errorCode ?? "unknown"}: ${(f?.message ?? "no details from Fabric").replace(/\s+/g, " ").trim()}`);
  }
  return redact(lines.join("\n"));
}

/** Parameter file: JSON map (`{"limit": 10}`) or `{"parameters": {...}}`, turned into Fabric executionData. */
export function executionDataFromParams(text: string, item: { type: string }): unknown {
  let j: any;
  try {
    j = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new DpekError('--params-file must contain JSON, e.g. {"limit": 10}');
  }
  const map: Record<string, unknown> = j && typeof j === "object" && j.parameters && typeof j.parameters === "object" ? j.parameters : j;
  if (item.type === "DataPipeline") return { parameters: map };
  const typed: Record<string, { value: unknown; type: string }> = {};
  for (const [k, v] of Object.entries(map)) {
    if (v && typeof v === "object" && "value" in (v as object) && "type" in (v as object)) typed[k] = v as { value: unknown; type: string };
    else typed[k] = { value: v, type: typeof v === "boolean" ? "bool" : typeof v === "number" ? (Number.isInteger(v) ? "int" : "float") : "string" };
  }
  return { parameters: typed };
}
