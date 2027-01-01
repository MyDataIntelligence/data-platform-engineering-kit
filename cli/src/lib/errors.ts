import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stateFile } from "./configHome.js";

/** An error whose message is shown to the user as-is (one line, with the fix). */
export class DpekError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DpekError";
  }
}

/** A different PR cannot be selected by retrying the same branch. A wait can
 * report the cause without repeating a write-specific suffix after earlier polls. */
export class PrSelectionError extends DpekError {
  constructor(readonly problem: string, suffix = "; pass --pr <number|url>: nothing written") {
    super(problem + suffix);
  }
}

export const CRITERIA_NOT_PROVEN_EXIT = 5;

/** A single PR or a set needs the user's choice. A repeated question must never suggest skipping it. */
export class PrChoiceRequired extends DpekError {
  readonly exitCode = CRITERIA_NOT_PROVEN_EXIT;
  readonly kind = "criteriaNotProven";
  readonly quiet = true;
}

/** Nothing happened before the time limit: the agent runs the same command again (its shell tool has a time limit). */
export const WAIT_AGAIN_EXIT = 6;

/**
 * "Still running": an answer, not a failure. The same command gives the same line until the thing ends, so it is never
 * counted as a repeated error (a pipeline of two hours once got "the same answer 2x: change the cause first, or go on
 * without it" on its second wait).
 */
export class WaitAgain extends DpekError {
  readonly exitCode = WAIT_AGAIN_EXIT;
}

/** `dpek story branches link` for a work item that is no story: nothing was linked (the extension does not ask again). */
export const NOT_A_STORY_EXIT = 7;

/** What a command printed, without what differs between two runs of the same thing: clock times and durations. */
const steady = (said: string[]): string =>
  said
    .join("\n")
    .replace(/\b\d{1,2}:\d{2}:\d{2}(\.\d+)?\b/g, "<time>")
    .replace(/\b\d+(\.\d+)?\s?(ms|s|sec|seconds?|min|minutes?)\b/g, "<time>")
    .trim();

/**
 * The same error for the same command in the same folder within 12 hours: said once in full; after that one short line
 * that it is the same answer again, so the agent stops retrying. A missing team.yaml block: fill it once or go on without
 * the command. Read and written only when a command fails (one small file in the dpek home).
 * `said` is what the command printed before it failed (the findings of a check, the failing models): the answer is the
 * same only when those lines are the same too, and a check that gave its findings is never something to go on without.
 */
export function repeatedError(cwd: string, command: string, message: string, now: number, file = defaultRepeatFile(), said: string[] = []): string {
  // a wrong call answered with its usage line is help, not a failure: it never counts and never gets the "same answer" suffix
  if (/^usage:|\nusage:|^unknown subcommand /.test(message)) return message;
  const report = steady(said);
  // only the exit code of a run: the same answer only when the run's own report was printed here too (dbt prints it); a test
  // run writes its report straight to the terminal, so what it printed here is its plan, the same for every failure
  if (/ failed \(exit \d+\)(:|$)/.test(message) && (!report || /^tests failed /.test(message))) return message;
  const key = `${cwd}|${command}|${message}${report ? `|${createHash("sha1").update(report).digest("hex").slice(0, 12)}` : ""}`;
  let seen: Record<string, { n: number; first: number }> = {};
  try {
    seen = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    /* no earlier errors */
  }
  for (const [k, v] of Object.entries(seen)) if (now - v.first > 12 * 3600_000) delete seen[k];
  const hit = (seen[key] = { n: (seen[key]?.n ?? 0) + 1, first: seen[key]?.first ?? now });
  try {
    writeFileSync(file, JSON.stringify(seen), { mode: 0o600 });
  } catch {
    /* the note is optional */
  }
  if (hit.n < 2) return message;
  const since = new Date(hit.first).toTimeString().slice(0, 5);
  // a missing team.yaml block; not the findings of a check that names a team.yaml (dpek team validate)
  const team = !report && /team\.yaml|team setting/.test(message);
  const first = message.split(/: (?=add|list|set|ask|run)/)[0];
  return team
    ? `${first} (said ${hit.n}x since ${since}): running it again gives the same answer; fill it once (see the first time) or go on without \`dpek ${command}\``
    : `${message} (the same answer ${hit.n}x since ${since}: change the cause first${report ? "" : ", or go on without it"})`;
}

// a test run (vitest) counts in a file of its own process: never in the user's file, never carried into the next run
const defaultRepeatFile = () => (process.env.VITEST ? join(tmpdir(), `dpek-repeated-errors-test-${process.pid}.json`) : stateFile(process.env, "repeated-errors.json"));
/** The file of the failures of the last 12 hours (DPEK_REPEAT_FILE, as the router passes it). */
export const repeatFile = (env: NodeJS.ProcessEnv): string => env.DPEK_REPEAT_FILE || defaultRepeatFile();
