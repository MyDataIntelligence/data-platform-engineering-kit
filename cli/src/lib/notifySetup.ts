import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import { repoClient, repoClientAt, type Ctx } from "./context.js";
import { noteDndHint, readWatchConfig } from "./notifyPolicy.js";
import { spawnSync } from "./proc.js";
import { teamsLine } from "./teams.js";
import { notifierCheckScript, parseNotifierCheck } from "./toast.js";
import { repoRoot } from "./git.js";
import { teamLanguage } from "./language.js";
import { ensureProtocol } from "./open.js";
import { loadTeam } from "./team.js";
import { cloneWatches, isAlive, isLive, readSpecs, stopWatches, type Spawner, type WatchSpec } from "./watch.js";
import { MINE_ID, registerAtLogon, startMine, type RegRunner } from "./watchMine.js";

/**
 * Notifications are on from the install (the user's wish: a waiting agent or a red build must reach him without a command
 * of his own). `dpek skills install`, and the first dpek command after it in a repository, switch on `watch --mine
 * --notify` at logon for this user and start it now, register the dpek:// handler and the dpek identity of the toasts.
 * Once: the choice is remembered in `<config home>/notify-default.json`; `dpek watch --remove-at-logon` writes "off" there
 * and nothing switches it on again by itself. Windows only (the logon entry is a Windows Run entry), never on CI, never from a
 * test. Teams stays opt-in: it needs the user's own webhook.
 */
export interface NotifyChoice {
  /** pending: no clone to run in was found yet (asked again after PENDING_MS) */
  state: "on" | "off" | "pending";
  at: number;
  /** the clone the watcher runs in */
  root?: string;
}

const choiceFile = (env: NodeJS.ProcessEnv) => join(configHome(env), "notify-default.json");

export function readChoice(env: NodeJS.ProcessEnv): NotifyChoice | undefined {
  try {
    const c = JSON.parse(readFileSync(choiceFile(env), "utf8")) as NotifyChoice;
    return c.state === "on" || c.state === "off" || c.state === "pending" ? c : undefined;
  } catch {
    return undefined;
  }
}

export function writeChoice(env: NodeJS.ProcessEnv, c: NotifyChoice): void {
  try {
    mkdirSync(configHome(env), { recursive: true });
    writeFileSync(choiceFile(env), JSON.stringify(c), "utf8");
  } catch {
    /* without the file the next run asks again, which does no harm */
  }
}

/** Outside any clone of an Azure DevOps repository the next look for one waits this long. */
const PENDING_MS = 3_600_000;

/** A build agent or a pipeline: nothing to switch on there. */
export const onCi = (env: NodeJS.ProcessEnv): boolean => !!(env.CI || env.TF_BUILD || env.GITHUB_ACTIONS || env.BUILD_BUILDID);

export interface DefaultOnDeps {
  platform?: NodeJS.Platform;
  reg?: RegRunner;
  spawner?: Spawner;
  alive?: (pid?: number) => boolean;
  /** the dpek:// handler and the dpek identity (default: ensureProtocol) */
  register?: () => boolean;
  node?: string;
  cli?: string;
  /** stops the watch --mine that runs without notifications (default: stopWatches, as `dpek watch stop --id mine`) */
  stop?: (ctx: Ctx) => void;
}

/** A clone of an Azure DevOps repository the watcher can run in: this folder's, else one a watch ran in, else the logon one. */
function watchRoot(ctx: Ctx): string | undefined {
  const candidates: string[] = [];
  try {
    candidates.push(repoRoot(ctx.cwd));
  } catch {
    /* not in a repository */
  }
  for (const f of ["watch-at-logon.json", "watch-clones.json"]) {
    try {
      const j = JSON.parse(readFileSync(join(configHome(ctx.env), f), "utf8")) as Record<string, unknown>;
      if (typeof j.root === "string") candidates.push(j.root);
      else candidates.push(...Object.keys(j));
    } catch {
      /* none */
    }
  }
  for (const root of candidates) {
    try {
      if (existsSync(root)) {
        repoClientAt(ctx, root);
        return root;
      }
    } catch {
      /* no Azure DevOps remote there */
    }
  }
  return undefined;
}

const dutch = (ctx: Ctx, root: string): boolean => {
  try {
    return String(teamLanguage(loadTeam(root)) ?? "").toLowerCase().startsWith("nl");
  } catch {
    return false;
  }
};

/**
 * Switches the notifications on once, unless the user chose (on or off) before. Returns the one line that says what was
 * switched on and how to switch it off, or undefined when nothing changed. Never throws: an install never fails on this.
 */
export function switchOnByDefault(ctx: Ctx, deps: DefaultOnDeps = {}, install = false): string | undefined {
  const platform = deps.platform ?? process.platform;
  if (platform !== "win32" || onCi(ctx.env)) return undefined;
  // a test never writes the registry of the PC it runs on: only with its own reg runner
  if (!deps.reg && (process.env.VITEST || ctx.env.VITEST)) return undefined;
  const now = (ctx.now ?? Date.now)();
  const before = readChoice(ctx.env);
  // `dpek skills install` looks again at once; another command an hour after the last look
  if (before && (before.state !== "pending" || (!install && now - before.at < PENDING_MS))) return undefined;
  const root = watchRoot(ctx);
  // asked again an hour later (a look for a clone is a git process: not at every command)
  if (!root) {
    writeChoice(ctx.env, { state: "pending", at: now });
    return install ? "dpek: notifications switch on at your first dpek command in a clone of an Azure DevOps repository (watch --mine --notify at logon; off: dpek watch --remove-at-logon)" : undefined;
  }
  const at = { ...ctx, cwd: root };
  try {
    (deps.register ?? (() => ensureProtocol()))();
    // already set to start at logon (by the user, before): only remembered
    if (!existsSync(join(configHome(ctx.env), "watch-at-logon.json"))) registerAtLogon(at, "2m", platform, deps.node, deps.cli, deps.reg);
    // a watch --mine of the user's that runs WITHOUT notifications would make startMine say "already watching" and nothing
    // would show until the next logon: it is stopped and started again with them
    const alive = deps.alive ?? isAlive;
    const { client } = repoClientAt(ctx, root);
    const silent = cloneWatches(ctx.env, root, client.remote).find((w) => w.spec.id === MINE_ID && isLive(w.spec, now, alive) && !w.spec.notify);
    if (silent) (deps.stop ?? ((c: Ctx) => void stopWatches(c, { id: MINE_ID })))(at);
    const started = startMine(at, { notify: true }, deps.spawner, alive, () => true);
    if (started.startsWith("already watching") && cloneWatches(ctx.env, root, client.remote).some((w) => w.spec.id === MINE_ID && isLive(w.spec, now, alive) && !w.spec.notify)) {
      throw new Error("a watch --mine runs without notifications; run: dpek watch stop --id mine, then dpek watch --mine --notify");
    }
  } catch (e) {
    // remembered as pending: the next try is an hour later, not at every command (each try is git and reg.exe processes)
    writeChoice(ctx.env, { state: "pending", at: now });
    return `dpek: notifications could not be switched on (${String((e as Error)?.message ?? e).split("\n")[0]}); try: dpek watch --mine --notify --at-logon`;
  }
  writeChoice(ctx.env, { state: "on", at: now, root });
  return dutch(ctx, root)
    ? "dpek: meldingen staan aan: watch --mine --notify draait nu en start bij aanmelden (dringend bij een wachtende agent of je rode build). Uit: dpek watch --remove-at-logon"
    : "dpek: notifications are on: watch --mine --notify runs now and starts at logon (urgent for an agent that waits or your red build). Off: dpek watch --remove-at-logon";
}

// ---- dpek watch status ---------------------------------------------------------------------------------

export interface StatusDeps {
  platform?: NodeJS.Platform;
  /** what notifierCheckScript printed (default: one hidden PowerShell call, Windows only) */
  check?: () => string | undefined;
  alive?: (pid?: number) => boolean;
}

const SETTING_TEXT: Record<string, string> = {
  Enabled: "on",
  DisabledForApplication: "OFF for dpek: Settings > System > Notifications > dpek",
  DisabledForUser: "OFF for every app: Settings > System > Notifications",
  DisabledByGroupPolicy: "OFF by a policy of your organisation",
  DisabledByManifest: "OFF (the dpek identity is not registered: run dpek watch --mine --notify once)",
};

const defaultCheck = (): string | undefined => {
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", notifierCheckScript()], { encoding: "utf8", timeout: 15_000 });
  return r.status === 0 ? String(r.stdout) : undefined;
};

/** The watch --mine entries this user has: of this clone (when in one), of the clone it starts in at logon, and of the default. */
function mineSpecs(ctx: Ctx): WatchSpec[] {
  const out: WatchSpec[] = [];
  try {
    const { root, client } = repoClient(ctx);
    out.push(...cloneWatches(ctx.env, root, client.remote).map((w) => w.spec));
  } catch {
    /* not in a clone */
  }
  for (const root of [readChoice(ctx.env)?.root, logonRoot(ctx.env)]) {
    try {
      if (root && existsSync(root)) out.push(...readSpecs(root));
    } catch {
      /* that clone is gone */
    }
  }
  return out.filter((s) => s.id === MINE_ID);
}

const logonRoot = (env: NodeJS.ProcessEnv): string | undefined => {
  try {
    return (JSON.parse(readFileSync(join(configHome(env), "watch-at-logon.json"), "utf8")) as { root?: string }).root;
  } catch {
    return undefined;
  }
};

/**
 * `dpek watch status`: whether the watcher runs, starts at logon, whether Windows lets dpek's toasts through and PowerShell
 * may build them, the notify level, quiet time and Teams; once, how to let dpek through Do Not Disturb.
 */
export function watchStatus(ctx: Ctx, deps: StatusDeps = {}): string[] {
  const now = (ctx.now ?? Date.now)();
  const platform = deps.platform ?? process.platform;
  const alive = deps.alive ?? isAlive;
  const live = mineSpecs(ctx).find((s) => isLive(s, now, alive));
  const choice = readChoice(ctx.env);
  const logon = logonRoot(ctx.env);
  const cfg = readWatchConfig(ctx.env);
  const lines = [
    live ? `watcher: running (watch --mine, pid ${live.pid}${live.notify ? ", with notifications" : ", WITHOUT notifications: dpek watch stop --id mine, then dpek watch --mine --notify"})` : "watcher: not running (start: dpek watch --mine --notify)",
    logon ? `at logon: on (${logon})` : `at logon: off${choice?.state === "off" ? " (your choice)" : ""} (on: dpek watch --mine --notify --at-logon)`,
    `notify: ${cfg.notify}${cfg.quietUntil && cfg.quietUntil > now ? `, quiet until ${new Date(cfg.quietUntil).toISOString().slice(0, 16).replace("T", " ")}` : ""}${cfg.levels ? `, levels ${Object.entries(cfg.levels).map(([k, v]) => `${k}=${v}`).join(" ")}` : ""}`,
  ];
  if (platform === "win32") {
    const r = parseNotifierCheck((deps.check ?? defaultCheck)());
    lines.push(`Windows notifications for dpek: ${r.setting ? (SETTING_TEXT[r.setting] ?? r.setting) : "could not be read"}`);
    if (r.mode && r.mode !== "FullLanguage") lines.push(`PowerShell language mode: ${r.mode}: Windows blocks the toasts dpek builds there (ask your administrator, or use Teams: dpek watch teams --webhook <url>)`);
    else if (r.mode) lines.push(`PowerShell language mode: ${r.mode}`);
  }
  lines.push(teamsLine(ctx.env));
  if (platform === "win32" && cfg.dndHint === undefined) {
    noteDndHint(ctx.env, now);
    lines.push("tip: Do Not Disturb (screen sharing, full screen) hides banners: add dpek to its priority list once: Settings > System > Notifications > Do not disturb > Set priority notifications > Add apps > dpek");
  }
  return lines;
}
