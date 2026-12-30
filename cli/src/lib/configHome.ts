import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** The user's own dpek config folder (never inside a work repository). Node only: the VS Code extension bundles this file as it is. */
export const configHome = (env: NodeJS.ProcessEnv): string => env.DPEK_CONFIG_HOME || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "dpek");

/** The dpek home (`DPEK_HOME`, else `~/.dpek`): this user's sign-in caches and memos. */
export const dpekHome = (env: NodeJS.ProcessEnv): string => env.DPEK_HOME || join(homedir(), ".dpek");

const madeHomes = new Set<string>();

/**
 * A cache or memo file in the dpek home, never in the temp folder that every session shares (and DPEK_HOME would not
 * isolate). `oldName`: the file an older dpek kept in the temp folder, taken over once so a cached token is not lost; not
 * with DPEK_HOME set, as an isolated home starts empty.
 */
export function stateFile(env: NodeJS.ProcessEnv, name: string, oldName?: string): string {
  const home = dpekHome(env);
  const file = join(home, name);
  try {
    if (!madeHomes.has(home)) mkdirSync(home, { recursive: true, mode: 0o700 });
    madeHomes.add(home);
    if (oldName && !env.DPEK_HOME && !existsSync(file)) {
      const old = join(tmpdir(), oldName);
      // only a file of this user: on a shared /tmp another account could have put one there
      if (existsSync(old) && (process.getuid === undefined || statSync(old).uid === process.getuid())) {
        writeFileSync(file, readFileSync(old), { mode: 0o600 });
        rmSync(old, { force: true });
      }
    }
  } catch {
    /* the caller's read or write fails on its own and goes on without the cache */
  }
  return file;
}

/** `<config home>/settings.json` as an object; {} when it is missing or not plain JSON. */
export function readUserSettings(env: NodeJS.ProcessEnv): Record<string, unknown> {
  try {
    const v = JSON.parse(readFileSync(join(configHome(env), "settings.json"), "utf8").replace(/^﻿/, "")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Sets (or, with undefined, removes) one key in `<config home>/settings.json`; refuses a file with comments rather than lose them. */
export function writeUserSetting(env: NodeJS.ProcessEnv, key: string, value: unknown): void {
  const file = join(configHome(env), "settings.json");
  let text = "";
  try {
    text = readFileSync(file, "utf8").replace(/^﻿/, "");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  let o: Record<string, unknown> = {};
  if (text.trim()) {
    try {
      o = JSON.parse(text) as Record<string, unknown>;
      if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("expected a JSON object");
    } catch {
      throw new Error(`${file} has comments or is not plain JSON: set "${key}": ${JSON.stringify(value ?? null)} in it yourself`);
    }
  }
  if (value === undefined) delete o[key];
  else o[key] = value;
  mkdirSync(configHome(env), { recursive: true });
  writeFileSync(file, JSON.stringify(o, null, 2) + "\n", "utf8");
}
