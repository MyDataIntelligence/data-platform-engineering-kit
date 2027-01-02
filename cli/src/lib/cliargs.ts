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

/** `--all-repos` is understood by these commands only (`search --all-repos` means something else). */
export function wantsAllRepos(name: string, args: string[]): boolean {
  if (!args.includes("--all-repos")) return false;
  const sub = args.find((a) => !a.startsWith("--"));
  if (name === "commit") return !args.includes("--preview");
  if (name === "status") return true;
  if (name === "pr") return sub === "create" || sub === "update";
  if (name === "pipeline") return sub === "follow";
  return false;
}

/**
 * `dpek pr explain 42`: a number, !number or pull request link right after the subcommand is its --pr, as `pr update 42`
 * always was. A single target must be unambiguous before a command can select it.
 */
export function prPositional(rest: string[], many = false): string[] {
  const [first, ...more] = rest;
  const positional = first && (/^!?\d+$/.test(first) || /^https?:\/\/\S+\/pullrequest\/\d+/i.test(first));
  let found = !!positional;
  for (const [i, arg] of rest.entries()) {
    if (arg === "--") break;
    if (arg !== "--pr" && !arg.startsWith("--pr=")) continue;
    if (found && !many) throw new DpekError("pass --pr just once or give a single PR number or link");
    const ref = arg === "--pr" ? rest[i + 1] : arg.slice(5);
    if (ref !== undefined && !ref.trim()) throw new DpekError("empty --pr. Please pass a pull request number or a full Azure DevOps pull request URL.");
    found = true;
  }
  return positional ? ["--pr", first, ...more] : rest;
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
