import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { displayParam } from "./pipelineParameters.js";

/**
 * The parameters `dpek pipeline since-green` found to differ between a red run and the green run it was compared with, kept
 * per red run on this PC. `dpek pipeline run-again` copies every parameter of a run: when one of these is copied unchanged it
 * says so (a run was started again with the parameter since-green had just named, and failed the same way in four minutes).
 */
export interface Flagged {
  red: string;
  green: string;
}

interface Entry {
  pipeline: string;
  at: string;
  params: Record<string, Flagged>;
}

const file = (env: NodeJS.ProcessEnv) => join(env.DPEK_HOME || join(homedir(), ".dpek"), "pipeline-flagged-params.json");
const KEEP = 50;

/**
 * The parameters in the "what else differs" lines of since-green.
 * @example flaggedIn(["parameter workspace: integration_test in the red run, feature_x in the green run", "repo-a branch: staging in the red run, main in the green run"])
 * // { workspace: { red: "integration_test", green: "feature_x" } }
 */
export function flaggedIn(differs: string[]): Record<string, Flagged> {
  const out: Record<string, Flagged> = {};
  for (const d of differs) {
    const m = /^parameter (\S+): (.*) in the red run, (.*) in the green run$/.exec(d);
    if (m) out[m[1]] = { red: m[2], green: m[3] };
  }
  return out;
}

function readAll(env: NodeJS.ProcessEnv): Record<string, Entry> {
  try {
    const all = JSON.parse(readFileSync(file(env), "utf8").replace(/^﻿/, "")) as Record<string, Entry>;
    return all && typeof all === "object" ? all : {};
  } catch {
    return {};
  }
}

/** Keeps what since-green flagged for this red run (nothing flagged: the run's entry goes). Never a failure. */
export function noteFlagged(env: NodeJS.ProcessEnv, run: number, pipeline: string, params: Record<string, Flagged>, now: number): void {
  try {
    const all = readAll(env);
    if (Object.keys(params).length) all[String(run)] = { pipeline, at: new Date(now).toISOString(), params };
    else delete all[String(run)];
    const kept = Object.fromEntries(
      Object.entries(all)
        .sort((a, b) => (a[1].at < b[1].at ? 1 : -1))
        .slice(0, KEEP),
    );
    mkdirSync(dirname(file(env)), { recursive: true });
    writeFileSync(file(env), JSON.stringify(kept) + "\n", "utf8");
  } catch {
    /* the note is a convenience */
  }
}

/** What since-green flagged for this run of this pipeline, if it was run for it on this PC. */
export function readFlagged(env: NodeJS.ProcessEnv, run: number, pipeline: string): Record<string, Flagged> {
  const e = readAll(env)[String(run)];
  return e?.pipeline === pipeline && e.params && typeof e.params === "object" && !Array.isArray(e.params) ? e.params : {};
}

/**
 * One warning per flagged parameter that the new run gets with the red run's value again.
 * @example reuseWarnings(124, { workspace: { red: "integration_test", green: "feature_x" } }, { workspace: "integration_test" }, [])
 * // ["parameter workspace=integration_test is reused unchanged: dpek pipeline since-green --run 124 flagged it (the green run had feature_x); if it is the cause, the new run fails the same way. Override it: --set workspace=<value>"]
 */
export function reuseWarnings(run: number, flagged: Record<string, Flagged>, sent: Record<string, string>, changed: string[], secrets?: ReadonlySet<string> | null): string[] {
  const out: string[] = [];
  for (const [name, f] of Object.entries(flagged)) {
    // Older files can contain raw secrets. Never quote a hidden value or a malformed entry.
    if (!/^[\w.-]+$/.test(name) || displayParam("", name) !== name || typeof f?.red !== "string" || typeof f.green !== "string") continue;
    const key = Object.keys(sent).find((k) => k.toLowerCase() === name.toLowerCase());
    if (!key || changed.some((c) => c.toLowerCase() === name.toLowerCase())) continue;
    const value = sent[key];
    if (value !== f.red || [value, f.green].some(v => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v) || displayParam(name, v, secrets) !== v)) continue;
    out.push(`parameter ${name}=${value} is reused unchanged: dpek pipeline since-green --run ${run} flagged it (the green run had ${f.green}); if it is the cause, the new run fails the same way. Override it: --set ${name}=<value>`);
  }
  return out;
}
