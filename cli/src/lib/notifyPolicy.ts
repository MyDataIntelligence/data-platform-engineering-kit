import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import { DpekError } from "./errors.js";
import { parseDuration } from "./pipeline.js";
import { postTeams, type TeamsMessage, type TeamsPoster } from "./teams.js";
import { KIND_LEVEL, KIND_TITLE, LEVELS, type Level, type ToastSpec } from "./toast.js";

/**
 * How loud the background watchers are. One user-level setting file, never inside a work repository:
 * `<config home>/watch.json` = { notify: all|needed|off, quietUntil }. `toast-state.json` remembers the last toast, so
 * there is never more than one toast per TOAST_GAP_MS; what arrives in between waits for the next toast (and is in
 * `dpek watch events` anyway).
 */
export type NotifyMode = "all" | "needed" | "off";
export const NOTIFY_MODES: NotifyMode[] = ["all", "needed", "off"];
export const TOAST_GAP_MS = 2 * 60_000;
const MAX_HELD = 20;

export { configHome };

export interface WatchConfig {
  notify: NotifyMode;
  /** epoch ms; no toast before this (a level-1 toast still goes to the action centre, without a banner) */
  quietUntil?: number;
  /** per kind its level instead of the default (toast.ts KIND_LEVEL), e.g. { "vote": 2 } */
  levels?: Record<string, Level>;
  /** level-2 kinds that also go to Teams (level 1 always does when Teams is on) */
  teams?: string[];
  /** when `dpek watch status` gave the Do Not Disturb hint (once) */
  dndHint?: number;
}

const readJson = <T>(file: string, fallback: T): T => {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback;
  } catch {
    return fallback;
  }
};

const writeJson = (env: NodeJS.ProcessEnv, name: string, value: unknown) => {
  const dir = configHome(env);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), JSON.stringify(value, null, 2), "utf8");
};

export function readWatchConfig(env: NodeJS.ProcessEnv): WatchConfig {
  const c = readJson<Partial<WatchConfig>>(join(configHome(env), "watch.json"), {});
  const levels = Object.fromEntries(Object.entries(c.levels && typeof c.levels === "object" ? c.levels : {}).filter(([, v]) => LEVELS.includes(v as Level))) as Record<string, Level>;
  return {
    notify: NOTIFY_MODES.includes(c.notify as NotifyMode) ? (c.notify as NotifyMode) : "needed",
    quietUntil: typeof c.quietUntil === "number" ? c.quietUntil : undefined,
    ...(Object.keys(levels).length ? { levels } : {}),
    ...(Array.isArray(c.teams) ? { teams: c.teams.filter((k) => typeof k === "string") } : {}),
    ...(typeof c.dndHint === "number" ? { dndHint: c.dndHint } : {}),
  };
}

/** Notes that the Do Not Disturb hint was given (dpek watch status gives it once). */
export function noteDndHint(env: NodeJS.ProcessEnv, at: number): void {
  writeJson(env, "watch.json", { ...readWatchConfig(env), dndHint: at });
}

export function setNotifyMode(env: NodeJS.ProcessEnv, mode: string): WatchConfig {
  if (!NOTIFY_MODES.includes(mode as NotifyMode)) throw new DpekError(`--notify must be one of ${NOTIFY_MODES.join(", ")}`);
  const c = { ...readWatchConfig(env), notify: mode as NotifyMode };
  writeJson(env, "watch.json", c);
  return c;
}

/** `1h`, `90m` (from now) or `18:00` (today, else tomorrow) as an epoch time. */
export function quietUntilOf(spec: { for?: string; until?: string }, now: number): number {
  if (spec.for) return now + parseDuration(spec.for, 0, { flag: "--for", unitRequired: true });
  const m = /^(\d{1,2}):(\d{2})$/.exec((spec.until ?? "").trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new DpekError("--until needs a time like 18:00");
  const d = new Date(now);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function setQuiet(env: NodeJS.ProcessEnv, until: number | undefined): WatchConfig {
  const c = { ...readWatchConfig(env), quietUntil: until };
  writeJson(env, "watch.json", c);
  return c;
}

// ---- deciding and bundling toasts ---------------------------------------------------------------------

export interface ToastItem {
  message: string;
  /** Pull request number, when the item is about one: items of one PR are summed up in a bundle. */
  pr?: number;
  /** Short word for the bundle ("comment", "review gevraagd", ...). */
  what?: string;
  /** Needs a reaction from me (mention, review asked, reply to me, my red build). The default `needed` mode toasts only these. */
  needed: boolean;
  label?: string;
  url: string;
  /** What it is (toast.ts KIND_LEVEL): its level, unless watch.json `levels` says another. */
  kind?: string;
  /** The full toast of the event (open.ts toastOf): title, buttons with codes, tag. */
  toast?: ToastSpec;
}

interface ToastState {
  last: number;
  held: ToastItem[];
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** "3 nieuwe dingen" text: per PR "!42 2 comments", other things "review gevraagd op !51" or the clipped message. */
export function bundleText(items: ToastItem[]): { title: string; body: string } {
  if (items.length === 1) return { title: items[0].toast?.title ?? "dpek", body: items[0].message };
  const comments = new Map<number, number>();
  const parts: string[] = [];
  for (const i of items) {
    if (i.pr && (i.what ?? "comment") === "comment") comments.set(i.pr, (comments.get(i.pr) ?? 0) + 1);
    else parts.push(i.pr && i.what ? `${i.what} op !${i.pr}` : clip(i.message, 60));
  }
  const all = [...[...comments].map(([pr, n]) => `!${pr} ${n} comment${n > 1 ? "s" : ""}`), ...parts];
  const shown = all.slice(0, 4).join(" · ");
  return { title: `dpek · ${items.length} nieuwe dingen`, body: all.length > 4 ? `${shown} · +${all.length - 4} meer` : shown };
}

export type ToastSink = (title: string, message: string, action?: { label: string; url: string; secondary?: { label: string; url: string } }, toast?: ToastSpec) => boolean | Promise<boolean>;

export interface DeliverResult {
  /** items that were put in a toast */
  shown: ToastItem[];
  /** items that waited for the next toast (the gap) */
  held: number;
  /** items the setting or quiet time keeps out of the toast */
  skipped: number;
  /** items whose toast could not be shown (the caller prints them) */
  failed: ToastItem[];
}

/** An item's level: watch.json `levels` for its kind, else its own, else the kind's default, else by `needed`. */
export function levelOf(cfg: WatchConfig, i: ToastItem): Level {
  return (i.kind ? cfg.levels?.[i.kind] : undefined) ?? i.toast?.level ?? (i.kind ? KIND_LEVEL[i.kind] : undefined) ?? (i.needed ? 2 : 3);
}

/** The toast of one item at a level; an item without a spec (an older caller) gets a plain one with its Open button. */
function specOf(i: ToastItem, level: Level): ToastSpec {
  const base: ToastSpec = i.toast ?? { level, title: i.kind ? (KIND_TITLE[i.kind] ?? "dpek") : "dpek", what: i.message, launch: i.url, buttons: [{ label: i.label ?? "Open", url: i.url }], menu: [] };
  return { ...base, level };
}

/** One toast for several items: the first one's Open and right-click menu; no tag, so it does not replace a single toast. */
function bundleSpec(items: ToastItem[], level: Level): ToastSpec {
  const { title, body } = bundleText(items);
  const first = items[0];
  return { level, title, what: body, launch: first.toast?.launch ?? first.url, buttons: [{ label: first.label ?? "Open", url: first.toast?.launch ?? first.url }], menu: first.toast?.menu ?? [] };
}

const actionOf = (t: ToastSpec): { label: string; url: string; secondary?: { label: string; url: string } } | undefined =>
  t.buttons[0] ? { label: t.buttons[0].label, url: t.buttons[0].url, ...(t.menu[0] ? { secondary: t.menu[0] } : {}) } : undefined;

/** The Teams message of a toast: title, what, where and its web links only. */
const teamsOf = (t: ToastSpec): TeamsMessage => ({ title: t.title, what: t.what, where: t.where, links: [...t.buttons, ...t.menu].filter((b) => /^https:\/\//.test(b.url)).map((b) => ({ title: b.label, url: b.url })) });

export interface DeliverOpts {
  bundle: boolean;
  /** how a card goes to Teams (default: the webhook in teams.json, when the user set one) */
  teams?: TeamsPoster;
}

/**
 * Applies `watch.notify`, the levels, quiet time and the 2 minute gap to the items of ONE poll round. Level 1 is shown at
 * once, each item its own toast (quiet time: without a banner), and goes to Teams when that is on. Levels 2 and 3 share at
 * most one toast per round, at most one per 2 minutes. `bundle: false` is for the single result of a run or PR the
 * developer asked to follow: no gap, never held.
 */
export async function deliver(env: NodeJS.ProcessEnv, now: number, sink: ToastSink, items: ToastItem[], o: DeliverOpts): Promise<DeliverResult> {
  const cfg = readWatchConfig(env);
  const none: DeliverResult = { shown: [], held: 0, skipped: items.length, failed: [] };
  if (cfg.notify === "off") return none;
  const quiet = cfg.quietUntil !== undefined && now < cfg.quietUntil;
  const wanted = cfg.notify === "all" ? items : items.filter((i) => i.needed || levelOf(cfg, i) === 1);
  const skipped = items.length - wanted.length;
  const shown: ToastItem[] = [];
  const failed: ToastItem[] = [];
  const teams = o.teams ?? ((e, m, at) => postTeams(e, m, at));
  const toTeams = async (t: ToastSpec) => {
    try {
      const r = await teams(env, teamsOf(t), now);
      // once, when Teams pauses: a toast says so (the status says it too)
      if (r.pausedNow) await sink(`Teams-kanaal werkt niet: ${r.pausedNow}`, "dpek stuurt niets meer naar Teams tot: dpek watch teams --test", undefined, { level: 2, title: `Teams-kanaal werkt niet: ${r.pausedNow}`, what: "Opnieuw proberen: dpek watch teams --test", buttons: [], menu: [], tag: "teams", group: "teams" });
    } catch {
      /* Teams is an extra: the toast stands */
    }
  };
  for (const i of wanted.filter((x) => levelOf(cfg, x) === 1)) {
    const t = specOf(i, quiet ? 3 : 1);
    ((await sink(t.title, i.message, actionOf(t), t)) ? shown : failed).push(i);
    if (!quiet) await toTeams(t);
  }
  const rest = wanted.filter((x) => levelOf(cfg, x) > 1);
  if (quiet) return { shown, held: 0, skipped: skipped + rest.length, failed };
  for (const i of rest) if (i.kind && cfg.teams?.includes(i.kind)) await toTeams(specOf(i, levelOf(cfg, i)));
  const stateFile = "toast-state.json";
  const state = readJson<ToastState>(join(configHome(env), stateFile), { last: 0, held: [] });
  let batch = rest;
  if (o.bundle) {
    if (!rest.length && !state.held.length) return { shown, held: 0, skipped, failed };
    if (now - state.last < TOAST_GAP_MS) {
      state.held = [...state.held, ...rest].slice(-MAX_HELD);
      writeJson(env, stateFile, state);
      return { shown, held: rest.length, skipped, failed };
    }
    batch = [...state.held, ...rest];
  }
  if (!batch.length) return { shown, held: 0, skipped, failed };
  const level = Math.min(...batch.map((i) => levelOf(cfg, i))) as Level;
  const t = batch.length === 1 ? specOf(batch[0], level) : bundleSpec(batch, level);
  const ok = await sink(t.title, t.what, actionOf(t), t);
  writeJson(env, stateFile, { last: now, held: [] } satisfies ToastState);
  return { shown: ok ? [...shown, ...batch] : shown, held: 0, skipped, failed: ok ? failed : [...failed, ...batch] };
}
