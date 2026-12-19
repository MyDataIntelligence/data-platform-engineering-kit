import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AdoClient } from "./ado.js";
import { dpekDir, ensureDir } from "./dpekDir.js";
import { kindOf, type BrowseErrorKind } from "./browse/core.js";
import type { TeamConfig } from "./team.js";

/** The work item type of a story in the processes of Azure DevOps, in this order: Agile, Scrum, CMMI, Basic. */
export const STORY_TYPES = ["User Story", "Product Backlog Item", "Requirement", "Issue"];

/** The story type among a project's work item types; `choices` holds more than one when its process has several. */
export function storyTypeAmong(names: string[]): { type?: string; choices: string[] } {
  const have = STORY_TYPES.filter((t) => names.some((n) => n.toLowerCase() === t.toLowerCase()));
  // Agile and CMMI have an Issue next to their story type: it is the story type of Basic only
  const choices = have.length > 1 ? have.filter((t) => t !== "Issue") : have;
  return { type: choices[0], choices };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const NOT_FOUND_MS = 10 * 60 * 1000;
type Cached = { at: number; names?: string[] };
/** A types read that fails for these fails the caller's own read too: it says so better than a guessed type would. */
const ABOUT_ACCESS: BrowseErrorKind[] = ["signedOut", "noAccess", "offline"];
const cacheFile = (root: string) => dpekDir(root, "cache", "work-item-types.json");

function readCache(root: string): Record<string, Cached> {
  try {
    return JSON.parse(readFileSync(cacheFile(root), "utf8")) as Record<string, Cached>;
  } catch {
    return {};
  }
}

/** Reads of the types that have not answered yet: two parts of one command that ask side by side share one request. */
const inFlight = new Map<string, Promise<string[] | undefined>>();

/**
 * The work item types of the client's project (read once a day per project); undefined when they cannot be read. Not signed
 * in, no access or offline throws and is never kept, so a sign-in since counts at the next command; only a 404 is kept ten minutes.
 */
export async function projectTypeNames(root: string, client: AdoClient, now = Date.now(), refresh = false): Promise<string[] | undefined> {
  const key = `${client.remote.org}/${client.remote.project}`.toLowerCase();
  const hit = refresh ? undefined : readCache(root)[key];
  if (hit && now - hit.at < (hit.names ? DAY_MS : NOT_FOUND_MS)) return hit.names;
  const id = `${root}|${key}`;
  const running = inFlight.get(id);
  if (running) return running;
  const p = readTypes(root, client, key, now);
  inFlight.set(id, p);
  try {
    return await p;
  } finally {
    inFlight.delete(id);
  }
}

async function readTypes(root: string, client: AdoClient, key: string, now: number): Promise<string[] | undefined> {
  let names: string[] | undefined;
  try {
    const r = await client.get<{ value?: { name?: string; isDisabled?: boolean }[] }>("wit/workitemtypes");
    names = (r.value ?? []).filter((t) => typeof t.name === "string" && !t.isDisabled).map((t) => t.name as string);
  } catch (e) {
    const kind = kindOf(e);
    if (ABOUT_ACCESS.includes(kind)) throw e;
    // Azure DevOps answered that it has no types to give here; anything else (a 500, a slow answer) is asked again next time
    if (kind !== "notFound") return undefined;
  }
  try {
    const f = cacheFile(root);
    ensureDir(dirname(f));
    writeFileSync(f, JSON.stringify({ ...readCache(root), [key]: names ? { at: now, names } : { at: now } }), "utf8");
  } catch {
    /* a cache that cannot be written only costs a later call */
  }
  return names;
}

export interface StoryType {
  type: string;
  /** the process has several story types (or none dpek knows): a write asks the user first, a read takes `type` */
  ask: boolean;
  choices: string[];
}

/**
 * The story type: team.yaml, else the one of the project's process, else "User Story" when the project's types cannot be
 * read for another reason than the sign-in, the access or the network (those throw).
 */
export async function storyTypeFor(root: string, client: AdoClient, team: TeamConfig, now = Date.now()): Promise<StoryType> {
  const set = team.workItems?.storyType;
  if (set) return { type: set, ask: false, choices: [set] };
  const names = await projectTypeNames(root, client, now);
  if (!names) return { type: "User Story", ask: false, choices: [] };
  const { type, choices } = storyTypeAmong(names);
  return { type: type ?? "User Story", ask: choices.length !== 1, choices };
}
