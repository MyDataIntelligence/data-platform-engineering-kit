import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome, readUserSettings } from "./configHome.js";
import { DpekError } from "./errors.js";
import { renameInPlace, withFileLock } from "./fileLock.js";
import { conflicts, feedback, label, observe, recogniseLegacy, sessions, validPrefs, activeRules, ruleLine, scopeLabel, settings, previousRule } from "../../../plugins/opencode2/lib/preferences.mjs";
export { opencodeRuleIds, agentRuleFiles, withBlock, syncAgentFiles } from "../../../plugins/opencode2/lib/agent-rules.mjs";
export { releaseReplaced, activeRules, ruleLine, scopeLabel, PRIORITY, knownScope, acceptRule, conflicts, explicit, feedback, label, matchesRule, observe, opposite, prefKey, prefWords, sameRule, sessions } from "../../../plugins/opencode2/lib/preferences.mjs";

export interface Sighting {
  at: string;
  session: string;
  folder?: string;
}

export interface Preference {
  text: string;
  key: string;
  /** A fixed vocabulary for style. Other personal guidelines stay free text and require explicit acceptance. */
  field?: string;
  value?: string;
  /** An explicit negative layout choice. Needs confirmation, even with automatic learning enabled. */
  avoid?: string;
  /** One dpek command, otherwise a default. */
  scope?: string;
  personal?: boolean;
}

export interface Pref extends Preference {
  id: number;
  status: "seen" | "proposed" | "accepted" | "rejected";
  said: Sighting[];
  learned?: boolean;
  told?: boolean;
  acceptedAt?: string;
  source?: "user" | "auto";
  contradictedBy?: number;
  sharedPr?: string;
}
export interface Prefs {
  schema: 1;
  nextId: number;
  rules: Pref[];
  mode?: "ask" | "auto" | "off";
  after?: number;
}

export const prefsFile = (env: NodeJS.ProcessEnv): string => join(configHome(env), "prefs.json");

export function readPrefs(env: NodeJS.ProcessEnv, strict = false): Prefs {
  const file = prefsFile(env);
  try {
    const p = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as Prefs;
    if (!validPrefs(p)) throw new Error();
    recogniseLegacy(p);
    return p;
  } catch (e) {
    if (strict && (e as NodeJS.ErrnoException).code !== "ENOENT") throw new DpekError(`cannot read ${file}. Repair the preferences file first. Nothing was changed.`);
    return { schema: 1, nextId: 1, rules: [] };
  }
}

/** All writers, including the OpenCode plugin, take the same short lock. Never hold it over a network call. */
export function withPrefs<T>(env: NodeJS.ProcessEnv, change: (p: Prefs) => T): T {
  return withFileLock(prefsFile(env) + ".lock", "preferences", () => change(readPrefs(env, true)));
}

export function writePrefs(env: NodeJS.ProcessEnv, p: Prefs): void {
  const file = prefsFile(env);
  mkdirSync(configHome(env), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(p, null, 1) + "\n", { mode: 0o600 });
  renameInPlace(tmp, file);
}

export function learning(env: NodeJS.ProcessEnv, p: Prefs) {
  return settings(p, p.mode ? undefined : readUserSettings(env).personalRuleAutomaticallyAfterChats);
}

export function notePrefs(p: Prefs, lines: string[], session: string, at: string, folder?: string): boolean {
  return observe(p, lines.flatMap((line) => feedback(line)), session, at, folder);
}

export const contradictions = (p: Prefs): [Pref, Pref][] =>
  p.rules.filter((r) => r.contradictedBy).flatMap((r) => {
    const n = p.rules.find((x) => x.id === r.contradictedBy);
    return n ? [[r, n] as [Pref, Pref]] : [];
  });

/** A per-command choice wins over a general one in that dimension only. */
export function effectiveRules(p: Prefs, command: string): Pref[] {
  const rules = activeRules(p);
  const local = rules.filter((r) => r.scope === command);
  return [...rules.filter((r) => !r.scope && !local.some((x) => (r.field && r.field === x.field) || conflicts({ ...x, scope: undefined }, r))), ...local];
}

/** The display data shared by the terminal and both panels. No chat identifiers, folder names or raw prompts. */
export function profile(env: NodeJS.ProcessEnv, p = readPrefs(env), command?: string) {
  const settings = learning(env, p);
  const show = (r: Pref) => ({
    id: r.id, text: r.text, nl: label(r, "nl"), field: r.field ?? "guideline", value: r.value, scope: r.scope,
    scopeLabel: r.scope && scopeLabel(r.scope),
    chats: sessions(r), source: r.source ?? (r.status === "accepted" ? "user" : undefined),
    ...(r.status === "proposed" ? { replaces: previousRule(p, r)?.id } : {}),
  });
  const here = (r: Pref) => !command || !r.scope || r.scope === command;
  const personal = (r: Pref) => !r.text.startsWith("dpek developer mode: ");
  const seen = settings.mode === "off" ? [] : p.rules.filter((r) => here(r) && r.status === "seen");
  return {
    ...settings,
    active: (command ? effectiveRules(p, command) : activeRules(p)).filter(personal).map(show),
    proposed: settings.mode === "off" ? [] : p.rules.filter((r) => here(r) && r.status === "proposed").map(show),
    seen: seen.length,
    // Passive progress only for the fixed vocabulary. A single free-text correction stays out of panels.
    observed: seen.filter((r) => r.field).map((r) => ({
      ...show(r), needed: settings.mode === "auto" && !previousRule(p, r) ? settings.after : 2,
    })),
  };
}

export function panelPrefs(env: NodeJS.ProcessEnv) {
  if (!existsSync(prefsFile(env))) return undefined;
  const view = profile(env);
  return view.active.length || view.proposed.length || view.seen || view.mode !== "ask" ? view : undefined;
}

export function question(p: Prefs, r: Pref): string {
  const clash = previousRule(p, r);
  const replaces = clash ? ` (${clash.scope === r.scope ? "replaces" : "exception to"} #${clash.id} "${clash.text}")` : "";
  const text = ruleLine(r);
  return `dpek: you said this in ${sessions(r)} chats: ${JSON.stringify(text)}${/[.!?]$/.test(text) ? "" : "."} Make it a standing rule? dpek prefs accept ${r.id} (only this time: dpek prefs once ${r.id}, never suggest again: dpek prefs reject ${r.id})${replaces}`;
}

/** One decision at a time. Merely looking at the panel or reading JSON never consumes a proposal. */
export function prefsNotice(env: NodeJS.ProcessEnv): string[] {
  if (!existsSync(prefsFile(env))) return [];
  const fresh = (p: Prefs) => p.mode !== "off" && p.rules.find((r) => !r.told && (r.status === "proposed" || (r.source === "auto" && r.status === "accepted" && !r.contradictedBy)));
  if (!fresh(readPrefs(env))) return [];
  return withPrefs(env, (p) => {
    const r = fresh(p);
    if (!r) return [];
    r.told = true;
    writePrefs(env, p);
    if (r.status !== "accepted") return [question(p, r)];
    return [`dpek: you said this in ${sessions(r)} chats, so it is now one of your own rules (${r.id}): "${ruleLine(r)}". Undo: dpek prefs remove ${r.id}`];
  });
}
