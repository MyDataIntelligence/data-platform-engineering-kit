// Does a newer dpek exist? One read of the registry's dist-tags at most once a day, kept in <config home>/update-check.json.
// Only after a command a person or an agent typed: never with --json (programs, the VS Code extension), in a test or on CI.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import { compareVersions } from "./install.js";
import { cliPackageName, cliVersion } from "./pack.js";

export const UPDATE_CHECK_FILE = "update-check.json";
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** The read runs while the command runs; after the command dpek waits at most what is left of this. */
export const CHECK_TIMEOUT_MS = 1500;
const DEFAULT_REGISTRY = "https://registry.npmjs.org/";

export interface UpdateStamp {
  /** the last try (also a failed one): the next try is a day later */
  checkedAt: number;
  /** the last answer of the registry */
  readAt?: number;
  latest?: string;
  next?: string;
  registry?: string;
}

export function readUpdateStamp(env: NodeJS.ProcessEnv): UpdateStamp | undefined {
  try {
    const s = JSON.parse(readFileSync(join(configHome(env), UPDATE_CHECK_FILE), "utf8")) as UpdateStamp;
    return typeof s?.checkedAt === "number" ? s : undefined;
  } catch {
    return undefined;
  }
}

function writeStamp(env: NodeJS.ProcessEnv, s: UpdateStamp): boolean {
  try {
    mkdirSync(configHome(env), { recursive: true });
    writeFileSync(join(configHome(env), UPDATE_CHECK_FILE), JSON.stringify(s) + "\n", "utf8");
    return true;
  } catch {
    return false;
  }
}

/** The registry npm itself would ask: npm_config_registry, else the scope's or the plain registry line of the user's .npmrc. */
export function registryOf(env: NodeJS.ProcessEnv, name = cliPackageName()): string {
  const fromEnv = env.npm_config_registry || env.NPM_CONFIG_REGISTRY;
  if (fromEnv && /^https?:\/\//.test(fromEnv)) return fromEnv;
  let rc = "";
  try {
    rc = readFileSync(env.npm_config_userconfig || env.NPM_CONFIG_USERCONFIG || join(env.USERPROFILE || env.HOME || homedir(), ".npmrc"), "utf8");
  } catch {
    /* no .npmrc */
  }
  // only the registry lines are looked at; a sign-in in the file is never read or sent
  const line = (key: string) => new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\s*=\\s*(https?://\\S+)\\s*$`, "m").exec(rc)?.[1];
  const scope = /^(@[^/]+)\//.exec(name)?.[1];
  return (scope && line(`${scope}:registry`)) || line("registry") || DEFAULT_REGISTRY;
}

/** Only a command typed by a person or an agent: no --json (a program reads that), no offline run, no test, no CI, not the VS Code extension. */
export function checkWanted(argv: string[], env: NodeJS.ProcessEnv): boolean {
  if (env.VITEST || env.CI || env.VSCODE_IPC_HOOK_EXTHOST) return false;
  const [name] = argv;
  if (!name || name.startsWith("-") || name === "help" || name === "update" || name === "bar") return false;
  return !argv.some((a) => a === "--json" || a === "--offline" || a === "--auto" || a === "--help" || a === "-h");
}

async function readTags(fetchFn: typeof fetch, registry: string, name: string, timeoutMs: number): Promise<{ latest?: string; next?: string } | undefined> {
  try {
    let base = registry;
    while (base.endsWith("/")) base = base.slice(0, -1);
    const url = `${base}/-/package/${name.replace("/", "%2f")}/dist-tags`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
    if (!res.ok) return undefined;
    const j = (await res.json()) as Record<string, unknown>;
    const v = (x: unknown) => (typeof x === "string" && /^\d+\.\d+\.\d+/.test(x) ? x : undefined);
    return v(j.latest) ? { latest: v(j.latest), next: v(j.next) } : undefined;
  } catch {
    return undefined;
  }
}

let pending: Promise<unknown> | undefined;

/**
 * Starts the daily read when it is due and gives the line to print after the command (undefined: nothing to say). A read
 * that fails or takes too long says nothing and is tried again the next day; the stamp is written first, so dpek calls
 * started together read the registry once.
 */
export function startUpdateCheck(env: NodeJS.ProcessEnv, fetchFn: typeof fetch, now = Date.now(), o: { current?: string; name?: string; timeoutMs?: number } = {}): Promise<string | undefined> | undefined {
  const s = readUpdateStamp(env);
  if (s && now >= s.checkedAt && now - s.checkedAt < CHECK_EVERY_MS) return undefined;
  if (!writeStamp(env, { ...s, checkedAt: now })) return undefined;
  const name = o.name ?? cliPackageName();
  const registry = registryOf(env, name);
  const done = readTags(fetchFn, registry, name, o.timeoutMs ?? CHECK_TIMEOUT_MS).then((tags) => {
    if (!tags) return undefined;
    const fresh: UpdateStamp = { checkedAt: now, readAt: now, ...tags, registry };
    writeStamp(env, fresh);
    const n = newerRelease(fresh, o.current ?? cliVersion());
    return n ? `dpek: version ${n.version} is available (this is ${o.current ?? cliVersion()}): run 'dpek update'` : undefined;
  });
  pending = done;
  return done;
}

/** `dpek update` and `update --check` read the registry themselves: their answer is the one doctor shows and counts as today's read. */
export function rememberTags(env: NodeJS.ProcessEnv, tags: { latest?: string; next?: string }, registry: string, now = Date.now()): void {
  const v = (x: unknown) => (typeof x === "string" && /^\d+\.\d+\.\d+/.test(x) ? x : undefined);
  if (!v(tags.latest)) return;
  // a test that gave no config folder of its own never writes the developer's
  if (process.env.VITEST && !env.DPEK_CONFIG_HOME && !env.XDG_CONFIG_HOME) return;
  writeStamp(env, { checkedAt: now, readAt: now, latest: v(tags.latest), ...(v(tags.next) ? { next: v(tags.next) } : {}), registry: registry || registryOf(env) });
}

/** doctor: waits for a read this run started, so its line has the answer. */
export async function updateCheckDone(): Promise<void> {
  try {
    await pending;
  } catch {
    /* the line says what is known */
  }
}

/** A release candidate precedes its stable version. Only builds on the next channel follow next. */
export function isNextBuild(version: string): boolean {
  return /-next\.\d+$/.test(version);
}

/**
 * The version and dist-tag to move to, or undefined. A test build (x.y.z-next.n, made after x.y.z was released and so lower
 * in semver) moves only to a newer test build, or to a release of a later version: never back to the release it came after.
 */
export function newerRelease(s: Pick<UpdateStamp, "latest" | "next">, current: string): { version: string; tag: "latest" | "next" } | undefined {
  const base = (v: string) => v.split("-")[0];
  if (!isNextBuild(current)) return s.latest && compareVersions(s.latest, current) > 0 ? { version: s.latest, tag: "latest" } : undefined;
  if (s.latest && compareVersions(base(s.latest), base(current)) > 0) return { version: s.latest, tag: "latest" };
  return s.next && compareVersions(s.next, current) > 0 ? { version: s.next, tag: "next" } : undefined;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** `dpek doctor`: the running CLI against the last answer of the registry (no read of its own). */
export function cliCheck(env: NodeJS.ProcessEnv, current = cliVersion()): { name: string; status: "OK" | "FIX"; detail: string; fix?: string } {
  const s = readUpdateStamp(env);
  if (!s?.readAt || !s.latest) {
    const why = s ? `the registry could not be read (last try ${day(s.checkedAt)})` : "the registry was not read yet";
    return { name: "cli", status: "OK", detail: `dpek ${current}; whether a newer version exists is not known: ${why}; dpek update --check reads it` };
  }
  const n = newerRelease(s, current);
  const from = `${s.registry ?? "the registry"}, ${day(s.readAt)}`;
  return n
    ? { name: "cli", status: "FIX", detail: `dpek ${current}, version ${n.version} is available (${from})`, fix: "dpek update" }
    : { name: "cli", status: "OK", detail: `dpek ${current} is the newest ${isNextBuild(current) ? "test build" : "release"} (${from})` };
}
