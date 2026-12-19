import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";

/**
 * `dpek wait` answers within one time slice (under the 120 s limit an agent's shell tool has) and is then run again. So that
 * the agent can say how long a run really takes, the moment a wait started is kept per wait (the folder and what is waited
 * for) in `<config home>/waits.json`: repeated calls add up. An outcome, or a pause longer than SAME_WAIT_MS, ends it.
 */

/** One call of `dpek wait` waits at most this long, whatever --max says: under the 120 s shell limit of the agent clients. */
export const SLICE_MS = 100_000;
/** A call later than this after the last one is a new wait (the agent did other work in between). */
export const SAME_WAIT_MS = 15 * 60_000;

interface Entry {
  since: number;
  last: number;
}

const file = (env: NodeJS.ProcessEnv) => join(configHome(env), "waits.json");

function readAll(env: NodeJS.ProcessEnv): Record<string, Entry> {
  try {
    const all = JSON.parse(readFileSync(file(env), "utf8").replace(/^﻿/, "")) as Record<string, Entry>;
    return all && typeof all === "object" ? all : {};
  } catch {
    return {};
  }
}

function writeAll(env: NodeJS.ProcessEnv, all: Record<string, Entry>, now: number): void {
  try {
    // waits nobody came back to are dropped
    const kept = Object.fromEntries(Object.entries(all).filter(([, e]) => now - e.last < 24 * 3600_000));
    mkdirSync(configHome(env), { recursive: true });
    writeFileSync(file(env), JSON.stringify(kept) + "\n", "utf8");
  } catch {
    /* the memory is a convenience: the wait itself works without it */
  }
}

/** When this wait started (epoch ms): the start of an earlier call of the same wait, else now. */
export function waitStart(env: NodeJS.ProcessEnv, key: string, now: number): number {
  const e = readAll(env)[key];
  return e && now - e.last < SAME_WAIT_MS && e.since <= now ? e.since : now;
}

/** A slice ended without an outcome: the wait goes on with the next call. */
export function waitGoesOn(env: NodeJS.ProcessEnv, key: string, since: number, now: number): void {
  const all = readAll(env);
  all[key] = { since, last: now };
  writeAll(env, all, now);
}

/** The wait has its outcome: forgotten. */
export function waitEnded(env: NodeJS.ProcessEnv, key: string, now: number): void {
  const all = readAll(env);
  if (!(key in all)) return;
  delete all[key];
  writeAll(env, all, now);
}

/**
 * How long, as a chat shows it.
 * @example elapsedText(45_000) // "45 s"
 * @example elapsedText(12 * 60_000) // "12 min"
 */
export function elapsedText(ms: number): string {
  if (ms < 90_000) return `${Math.max(0, Math.round(ms / 1000))} s`;
  if (ms < 120 * 60_000) return `${Math.round(ms / 60_000)} min`;
  return `${Math.floor(ms / 3600_000)} h ${Math.round((ms % 3600_000) / 60_000)} min`;
}

/**
 * The same command again, as the agent can paste it.
 * @example againCommand("wait", ["--run", "77", "--max", "90m"]) // "dpek wait --run 77 --max 90m"
 */
export function againCommand(name: string, argv: string[]): string {
  return ["dpek", name, ...argv.map((a) => (/^[A-Za-z0-9_@%+=:,./#-]+$/.test(a) ? a : `"${a.replace(/"/g, '\\"')}"`))].join(" ");
}
