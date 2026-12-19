import { readFileSync, writeFileSync } from "node:fs";
import { dpekDir, ensureDir } from "./dpekDir.js";

/**
 * Where the pull request of a branch goes, remembered on this PC: `<git common dir>/dpek/pr-targets.json`, written each
 * time dpek reads or makes the open pull request of a branch (pr create, commit --pr, pr checks, pipeline follow ...).
 * Commands that work without a network call (resume, goal suggest, the prompt of a story run) read it, so they name the
 * target the pull request really has ("PR naar staging"), not a guess. A pull request that exists is the truth: its target
 * wins over team.yaml and over the rule of target.ts.
 */
export interface KnownPrTarget {
  pr: number;
  target: string;
  /** ISO time it was last seen open */
  at: string;
}

const fileOf = (root: string): string => dpekDir(root, "pr-targets.json");

function readAll(root: string): Record<string, KnownPrTarget> {
  try {
    const j = JSON.parse(readFileSync(fileOf(root), "utf8")) as Record<string, KnownPrTarget>;
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}

const short = (ref: string): string => ref.replace(/^refs\/heads\//, "");

/** Remembers the target of the open pull request of `branch`. Never throws: the memory is a convenience. */
export function rememberPrTarget(root: string, branch: string, target: string, pr: number, now = Date.now()): void {
  try {
    const all = readAll(root);
    const had = all[short(branch)];
    if (had && had.pr === pr && had.target === short(target)) return; // nothing new: no write
    // the newest 200 branches: a clone that lives for years does not grow a file without end
    const keep = Object.fromEntries(Object.entries(all).filter(([b]) => b !== short(branch)).slice(-199));
    ensureDir(dpekDir(root));
    writeFileSync(fileOf(root), JSON.stringify({ ...keep, [short(branch)]: { pr, target: short(target), at: new Date(now).toISOString() } }, null, 1), "utf8");
  } catch {
    /* a read-only clone: the next command asks Azure DevOps or uses the rule */
  }
}

/** The branch has no open pull request any more (merged, abandoned): its remembered target goes. */
export function forgetPrTarget(root: string, branch: string): void {
  try {
    const all = readAll(root);
    if (!all[short(branch)]) return;
    delete all[short(branch)];
    writeFileSync(fileOf(root), JSON.stringify(all, null, 1), "utf8");
  } catch {
    /* nothing to forget */
  }
}

/**
 * The target of the open pull request of `branch`, as last seen on this PC; undefined when dpek never saw one. No network.
 * @example knownPrTarget(root, "feature/1-x") // { pr: 12, target: "staging", at: "2026-01-05T10:00:00.000Z" }
 */
export function knownPrTarget(root: string, branch: string): KnownPrTarget | undefined {
  try {
    const hit = readAll(root)[short(branch)];
    return hit && typeof hit.target === "string" && hit.target ? hit : undefined;
  } catch {
    return undefined;
  }
}

// ---- which clone a client reads for: set by repoClientAt / clientForDir, read by findActivePr --------------------------

const rootOf = new WeakMap<object, string>();

/** The client reads the repository checked out in `root`: what it learns about a branch's pull request is remembered there. */
export function clientReadsFor(client: object, root: string): void {
  rootOf.set(client, root);
}

/** Called with what `findActivePr` found for `branch` (undefined: no open pull request). */
export function sawActivePr(client: object, branch: string, pr: { pullRequestId: number; targetRefName?: string } | undefined): void {
  const root = rootOf.get(client);
  if (!root) return;
  if (pr?.targetRefName) rememberPrTarget(root, branch, pr.targetRefName, pr.pullRequestId);
  else if (!pr) forgetPrTarget(root, branch);
}
