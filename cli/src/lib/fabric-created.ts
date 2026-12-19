import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import { DpekError } from "./errors.js";
import { MISSING_SETTING_EXIT } from "./team-guide.js";
import { trace } from "./trace.js";

/**
 * Nothing that outlives the task is created in Fabric unasked. An agent once made a workspace, a workspace identity, a role
 * assignment and two connections through `dpek fabric api` without a word to the user, and left them there.
 *
 * So under an agent these need `--yes-create`, given only after the user said yes; the refusal names what would be created.
 * What is created with it is noted in `<config home>/fabric-created.json`, so `dpek fabric created` can list it and
 * `dpek fabric created --cleanup` can remove it again.
 */

/** `fabric api` tools that create something of this kind (items, folders, schedules and shortcuts are daily work: not here). */
export const CREATE_TOOLS: Record<string, string> = {
  create_workspace: "workspace",
  provision_workspace_identity: "workspace identity",
  assign_capacity: "capacity assignment",
  assign_domain: "domain assignment",
  add_workspace_role_assignment: "role assignment",
  add_connection_role_assignment: "connection role assignment",
  create_private_endpoint: "private endpoint",
  create_data_share: "data share",
};

export interface CreatedEntry {
  kind: string;
  name: string;
  id?: string;
  /** The workspace it is in (or is), by name and id. */
  workspace?: string;
  workspaceId?: string;
  /** The item or connection it hangs on (a data share's item, a connection role assignment's connection). */
  parentId?: string;
  when: string;
  story?: number;
  branch?: string;
}

/** A question for the user before anything is created (exit 3, like a missing setting). */
export class CreateNeedsYes extends DpekError {
  readonly exitCode = MISSING_SETTING_EXIT;
}

/**
 * Under an agent: refuse to create `what` unless --yes-create was given. `--dry-run` creates nothing and is let through.
 * A person at a terminal is not asked: they typed the command themselves.
 */
export function requireYesCreate(v: Record<string, unknown>, what: string): void {
  if (!trace.agent || v["yes-create"] || v["dry-run"]) return;
  throw new CreateNeedsYes(`Refused: this would create ${what}, and an agent (${trace.agent}) creates nothing like that in Fabric unasked. Ask the user first, saying exactly what would be created; after their yes run the same command with --yes-create. Nothing was created.`);
}

const fileOf = (env: NodeJS.ProcessEnv) => join(configHome(env), "fabric-created.json");

export function readCreated(env: NodeJS.ProcessEnv): CreatedEntry[] {
  try {
    const v = JSON.parse(readFileSync(fileOf(env), "utf8").replace(/^﻿/, "")) as unknown;
    return Array.isArray(v) ? (v as CreatedEntry[]).filter((e) => e && typeof e.kind === "string") : [];
  } catch {
    return [];
  }
}

export function writeCreated(env: NodeJS.ProcessEnv, entries: CreatedEntry[]): void {
  mkdirSync(configHome(env), { recursive: true });
  writeFileSync(fileOf(env), JSON.stringify(entries, null, 2) + "\n", "utf8");
}

/** The story number in a branch name ("feature/1234-some-title"), when there is one. */
export const storyOfBranch = (branch: string | undefined): number | undefined => {
  const m = /(?:^|\/)(\d{3,})(?:[-_]|$)/.exec(branch ?? "");
  return m ? Number(m[1]) : undefined;
};

/**
 * Note what was created with --yes-create (or by an agent). Never fails the command: the thing exists already, and a note
 * that cannot be written is said in the returned line instead.
 */
export function noteCreated(env: NodeJS.ProcessEnv, v: Record<string, unknown>, e: Omit<CreatedEntry, "when" | "story" | "branch">, o: { branch?: string; now?: number } = {}): string | undefined {
  if (!v["yes-create"] && !trace.agent) return undefined;
  const branch = o.branch && o.branch !== "HEAD" ? o.branch : undefined;
  const entry: CreatedEntry = { ...e, when: new Date(o.now ?? Date.now()).toISOString(), ...(storyOfBranch(branch) ? { story: storyOfBranch(branch) } : {}), ...(branch ? { branch } : {}) };
  try {
    writeCreated(env, [...readCreated(env), entry]);
    return `noted as created by dpek (${e.kind} ${e.name}): list with dpek fabric created, remove with dpek fabric created --cleanup`;
  } catch (err) {
    return `could not note this in ${fileOf(env)} (${(err as Error).message.split("\n")[0]}): remember to remove ${e.kind} ${e.name} yourself`;
  }
}
