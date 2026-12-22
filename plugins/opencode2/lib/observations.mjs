// Local observations shared by both generations of OpenCode. No client calls or child processes.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { syncAgentFiles } from "./agent-rules.mjs";
import { feedback, observe, recogniseLegacy, validPrefs, settings } from "./preferences.mjs";
import { renameInPlace, withRunLock } from "./file-lock.js";

/** The dpek config folder, as the CLI finds it (DPEK_CONFIG_HOME, else XDG_CONFIG_HOME/dpek, else ~/.config/dpek). */
export const configHome = (env = process.env) => env.DPEK_CONFIG_HOME || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "dpek");

export function read(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch {
    return undefined;
  }
}

export const notTheUser = (text) => /^(dpek: |The goal is not reached yet|Still not reached and no progress|The last attempt stopped on an error)/.test(text);

/** The user switched dpek off for this chat (cli/src/lib/chatMode.ts reads the same file). */
export const modeFile = (sessionID, env = process.env) => join(configHome(env), "sessions", `mode-${String(sessionID).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80)}.json`);
const OFF_WORDS =
  /\b(?:zonder|negeer|ignore|without)\s+(?:(?:anders|even|ff|effe|maar|nu|now|dan|gewoon|just|de|het|the)\s+){0,3}dpek\b|(?:^|[,;:]\s*|\b(?:aub|graag|even|ff|dus|en|please|and)\s+)(?:geen|no)\s+(?:dpek[- ]?)?proce(?:s|ss)\b|\b(?:geen|no)\s+dpek\b|\bgewoon\s+(?:even|ff|effe)\s+snel\b|\bdpek\s+(?:uit|off)\b/i;
const ON_WORDS = /\b(?:met|with)\s+dpek\b|\bdpek\s+(?:(?:mag|kan|weer|maar|back)\s+){0,3}(?:aan|on)\b|\bgebruik\s+(?:weer\s+)?dpek\b|\buse\s+dpek\s+again\b/i;

/**
 * What a message of the user says about dpek for the rest of the chat: off ("zonder dpek", "negeer dpek", "gewoon even
 * snel", "geen proces", "dpek uit") or on again ("met dpek", "dpek weer aan"). Only the user's own lines: the first lines
 * of a message, sentence by sentence; the last one that says something wins. Undefined: nothing about it.
 */
export function dpekSwitch(text) {
  let out;
  for (const sentence of String(text || "").split(/\r?\n/).slice(0, 8).join("\n").split(/(?<=[.!?])\s+|\n/)) {
    const t = sentence.trim();
    if (t.length < 6 || t.length > 300) continue;
    if (OFF_WORDS.test(t)) out = { dpek: "off", words: t };
    else if (ON_WORDS.test(t)) out = { dpek: "on", words: t };
  }
  return out;
}
export function dpekOff(sessionID, env = process.env) {
  const m = sessionID ? read(modeFile(sessionID, env)) : undefined;
  return m && m.dpek === "off" ? m : undefined;
}

export const prefsFile = (env = process.env) => join(configHome(env), "prefs.json");
/** No extra process on a user message. The same lock, vocabulary and transitions as the CLI prompt hook. */
export function notePrefs(lines, sessionID, folder, env = process.env, at = new Date().toISOString(), quoted) {
  const items = lines.flatMap((line) => feedback(line, undefined, quoted));
  if (!items.length || /^(off|0|false|no)$/i.test(env.DPEK_HOOKS || "") || dpekOff(sessionID, env)) return;
  const file = prefsFile(env);
  mkdirSync(configHome(env), { recursive: true, mode: 0o700 });
  withRunLock(file, () => {
    const p = read(file) ?? (existsSync(file) ? undefined : { schema: 1, nextId: 1, rules: [] });
    if (!validPrefs(p)) return;
    recogniseLegacy(p);
    if (!p.mode) Object.assign(p, settings(p, read(join(configHome(env), "settings.json"))?.personalRuleAutomaticallyAfterChats));
    if (!observe(p, items, sessionID, at, folder)) return;
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(p, null, 1) + "\n", { mode: 0o600 });
    renameInPlace(tmp, file);
    if (p.rules.some((r) => r.source === "auto" && r.acceptedAt === at)) syncAgentFiles(env, p);
  });
}

/** OpenCode 1.x delivers the user text in chat.message. It has no 2.x sidebar. */
export async function DpekPreferences({ directory }, _options, env = process.env, argv = process.argv) {
  const children = new Set();
  const off = new Set();
  return {
    event: async ({ event }) => {
      const session = event?.properties?.info;
      if (!session?.id) return;
      if (event.type === "session.deleted") {
        children.delete(session.id);
        off.delete(session.id);
      } else if (session.parentID && (event.type === "session.created" || event.type === "session.updated")) {
        children.add(session.id);
      }
    },
    "chat.message": async ({ sessionID }, { message, parts }) => {
      if (!sessionID || children.has(sessionID) || message?.role !== "user" || !Array.isArray(parts)) return;
      let text = parts.filter((p) => p.type === "text" && !p.synthetic && !p.ignored).map((p) => p.text).join("\n");
      // 1.19 wraps a multi-word `opencode run` argument in quotes. Only unwrap a proven match with that argument.
      if (text.startsWith('"') && text.endsWith('"') && argv.includes("run") && argv.includes(text.slice(1, -1))) text = text.slice(1, -1);
      if (!text || notTheUser(text)) return;
      const mode = dpekSwitch(text);
      if (mode?.dpek === "off") off.add(sessionID);
      if (mode?.dpek === "on") off.delete(sessionID);
      if (off.has(sessionID)) return;
      try {
        notePrefs([text], sessionID, directory, env);
      } catch {
        // A read-only profile should never stop the conversation.
      }
    },
  };
}
