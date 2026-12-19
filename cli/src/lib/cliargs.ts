import { parseArgs } from "node:util";
import { DpekError } from "./errors.js";

type Opts = Record<string, { type: "string" | "boolean" }>;

export function parseFlags(argv: string[], options: Opts): Record<string, string | boolean | undefined> {
  try {
    return parseArgs({ args: argv, options, allowPositionals: false }).values as Record<string, string | boolean | undefined>;
  } catch (e) {
    throw new DpekError((e as Error).message);
  }
}

/**
 * `dpek pr explain 42`: a number, !number or pull request link right after the subcommand is its --pr, as `pr update 42`
 * always was. The arguments stay as they are when --pr is given or the first one is something else.
 */
export function prPositional(rest: string[]): string[] {
  const [first, ...more] = rest;
  if (!first || rest.some((a) => a === "--pr" || a.startsWith("--pr="))) return rest;
  return /^!?\d+$/.test(first) || /^https?:\/\/\S+\/pullrequest\/\d+/i.test(first) ? ["--pr", first, ...more] : rest;
}

/** A positive integer, also accepting AB#123 and !123. */
export function posInt(v: unknown, flag: string): number {
  const n = Number(String(v ?? "").replace(/^(AB#|!)/i, ""));
  if (!Number.isInteger(n) || n <= 0) throw new DpekError(`${flag} must be a number`);
  return n;
}

export function optInt(v: unknown, flag: string): number | undefined {
  return v === undefined ? undefined : posInt(v, flag);
}

/** `--branch-for repo-b=feature/2-y,repo-c=feature/3-z`: a repository's own branch in a set (else the set's --branch). */
export function branchFor(v: unknown): Record<string, string> | undefined {
  const pairs = list(v);
  if (!pairs.length) return undefined;
  const out: Record<string, string> = {};
  for (const p of pairs) {
    const i = p.indexOf("=");
    if (i <= 0 || i === p.length - 1) throw new DpekError(`--branch-for takes repo=branch pairs, comma separated (got '${p}')`);
    out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  return out;
}

export function list(v: unknown): string[] {
  return v === undefined ? [] : String(v).split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * The repository names of `--repos a,b`. A shell can turn `a,b` into one argument "a b" (PowerShell 7 joins an array that
 * way): without a comma or a path, names are split on spaces too. A repository name with a space: end it with a comma ("my repo,").
 * The router does that itself for a quoted name that is a repository here, and puts a list the shell cut at its commas
 * back together (`--repos "My Repo",other`): lib/repoArgs.ts keepRepoNames.
 */
export function repoList(v: unknown): string[] {
  if (v === undefined) return [];
  const s = String(v);
  // a folder path may hold spaces: only names are split on them
  return s.includes(",") || /[\\/]/.test(s) ? list(s) : s.split(/\s+/).filter(Boolean);
}

export function intList(v: unknown, flag: string): number[] {
  return list(v).map((x) => posInt(x, flag));
}
