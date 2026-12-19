import { DpekError } from "./errors.js";
import { trace } from "./trace.js";

/**
 * team.yaml `fabric.neverTouchWorkspaces`: Fabric workspaces (names or ids) where dpek and agents never do anything: no run,
 * no write, no delete and no read. No flag, --override or --allow-env reaches them. The developer sets the list; the real names
 * never live in dpek's code. Every team file dpek reads adds its list here, so the Fabric client (and the pipeline commands)
 * can refuse before any call, also for a link, an abfss path, a OneLake URL or a bare id.
 */
export const NEVER_TOUCH_KEY = "fabric.neverTouchWorkspaces";

const names = new Set<string>();
const ids = new Set<string>();
/** Azure DevOps pipelines that deploy a never-touch workspace (team.yaml fabric.environments.<ENV>.deployedBy.pipeline). */
const pipelines = new Map<string, string>();

const GUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const isGuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** The list in a team file: a YAML list, or "a, b" as one string. */
export function neverTouchList(team: unknown): string[] {
  const l = (team as { fabric?: { neverTouchWorkspaces?: unknown } } | undefined)?.fabric?.neverTouchWorkspaces;
  const arr = Array.isArray(l) ? l : typeof l === "string" ? l.split(",") : [];
  return arr.map((x) => String(x ?? "").trim()).filter(Boolean);
}

/** Adds the list (and the pipelines that deploy those workspaces) of a team file that dpek read. Adding only: never shrinks. */
export function registerNeverTouch(team: unknown): void {
  const list = neverTouchList(team);
  if (!list.length) return;
  for (const x of list) (isGuid(x) ? ids : names).add(x.toLowerCase());
  const envs = (team as { fabric?: { environments?: Record<string, { workspace?: unknown; deployedBy?: { pipeline?: unknown } }> } }).fabric?.environments ?? {};
  for (const [env, e] of Object.entries(envs)) {
    const ws = typeof e?.workspace === "string" ? e.workspace : "";
    const p = e?.deployedBy?.pipeline;
    if (!ws || (typeof p !== "string" && typeof p !== "number")) continue;
    // "{repo}" in the workspace name stands for any repository name
    const re = new RegExp(`^${ws.split(/\{repo\}/i).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".+")}$`, "i");
    if (list.some((n) => re.test(n))) pipelines.set(String(p).toLowerCase(), `fabric.environments.${env}`);
  }
}

/** Tests only: forget every list. */
export function resetNeverTouch(): void {
  names.clear();
  ids.clear();
  pipelines.clear();
  unknown.clear();
}

/** Team files that are there and could not be read (by folder): their list is unknown, so every check below refuses. */
const unknown = new Map<string, string>();

/** `why` ("<file> cannot be read (<reason>)") for the team file of a folder that could not be read; undefined once it reads again. */
export function neverTouchUnknown(folder: string, why: string | undefined): void {
  if (why) unknown.set(folder, why);
  else unknown.delete(folder);
}

function refuseWhileUnknown(nothing: string): void {
  const [why] = unknown.values();
  if (why) throw new DpekError(`Refused: ${why}, so the Fabric workspaces dpek never touches (${NEVER_TOUCH_KEY}) are unknown. ${nothing} Repair the file (dpek team validate names the lines), then run the same command again`);
}

/** A list to check: one that holds names or ids, or one that is unknown (then every guard that checks it refuses). */
export const hasNeverTouch = (): boolean => names.size + ids.size + unknown.size > 0;
/** Names whose id is not known yet (the Fabric client learns them from the workspace list). */
export const neverTouchNamesWithoutId = (): boolean => names.size > 0;
export function learnNeverTouchId(name: string, id: string): void {
  if (names.has(name.toLowerCase())) ids.add(id.toLowerCase());
}
export const isNeverTouchWorkspace = (w: { name?: string; displayName?: string; id?: string }): boolean =>
  !!((w.name && names.has(w.name.toLowerCase())) || (w.displayName && names.has(w.displayName.toLowerCase())) || (w.id && ids.has(w.id.toLowerCase())) || (w.name && ids.has(w.name.toLowerCase())));

/** The workspace names and ids in a value or a text: itself, abfss://<ws>@..., onelake.../<ws>/..., /groups|workspaces/<id>, any id. */
function refsIn(text: string, plain: boolean): string[] {
  const out = plain ? [text.trim()] : [];
  for (const m of text.matchAll(/abfss?:\/\/([^@/\s'"]+)@/gi)) out.push(decode(m[1]));
  for (const m of text.matchAll(/onelake\.(?:dfs|blob|table)\.fabric\.microsoft\.com\/([^/?#\s'"]+)/gi)) out.push(decode(m[1]));
  for (const m of text.matchAll(/\/(?:groups|workspaces)\/([^/?#\s'"]+)/gi)) out.push(decode(m[1]));
  for (const m of text.matchAll(GUID_RE)) out.push(m[0]);
  return out;
}

const hitIn = (text: string, plain: boolean): string | undefined => refsIn(text, plain).find((r) => names.has(r.toLowerCase()) || ids.has(r.toLowerCase()));

export function neverTouchMessage(ws: string): string {
  return `Refused: Fabric workspace '${ws}' is in team.yaml ${NEVER_TOUCH_KEY}: dpek and agents never run, write, delete or read anything there, also not with --override or --allow-env. Nothing was looked up or run. The developer keeps that list in team.yaml; an agent never changes it.`;
}

/** A workspace the user or an agent gave (name, id, link or abfss path): refused before any call when it is on the list. */
export function refuseNeverTouch(value: string | undefined): void {
  if (value) refuseWhileUnknown("Nothing was looked up or run.");
  if (!value || !hasNeverTouch()) return;
  const hit = hitIn(value, true);
  if (hit) throw new DpekError(neverTouchMessage(hit));
}

/** A call's URL and body: refused when they name a never-touch workspace (its id anywhere, its name in a path or abfss URL). */
export function refuseNeverTouchCall(url: string, body?: string): void {
  refuseWhileUnknown("Nothing was looked up or run.");
  if (!hasNeverTouch()) return;
  const hit = hitIn(url, false) ?? (body ? hitIn(body, false) : undefined);
  if (hit) throw new DpekError(neverTouchMessage(hit));
}

/**
 * An agent never starts, retries, runs again or approves an Azure DevOps pipeline that deploys a never-touch workspace, as far as
 * team.yaml says which pipeline deploys which workspace (fabric.environments.<ENV>.workspace + deployedBy.pipeline).
 */
export function refuseNeverTouchPipeline(what: string, ...refs: (string | number | undefined)[]): void {
  if (!trace.agent) return;
  if (refs.some((r) => r !== undefined && r !== "")) refuseWhileUnknown(`Which pipelines deploy one is unknown too: an agent never ${what} a pipeline then. Nothing was started.`);
  if (!pipelines.size) return;
  for (const r of refs) {
    if (r === undefined || r === "") continue;
    const where = pipelines.get(String(r).toLowerCase());
    if (where)
      throw new DpekError(
        `Refused: pipeline '${r}' deploys a Fabric workspace in team.yaml ${NEVER_TOUCH_KEY} (${where}): an agent never ${what} it, also not with --allow-env or --override. Nothing was started. Show the developer the command to run in their own terminal.`,
      );
  }
}
