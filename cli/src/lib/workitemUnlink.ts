import { AdoWriteUncertain, type AdoClient } from "./ado.js";
import { DpekError } from "./errors.js";
import { trace } from "./trace.js";
import type { WorkItem, WorkItemRead } from "./workitems.js";

const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const clean = (s: unknown) => typeof s === "string" && s.length > 0 && s.trim() === s;

/** False means verified absence. A malformed snapshot or an ambiguous write must never imply absence. */
export async function unlinkRelation(
  c: AdoClient, id: number, item: WorkItemRead, matches: (r: WorkItem["relations"][number]) => boolean,
): Promise<boolean> {
  if (!positive(id) || item?.id !== id) throw new DpekError(`Cannot confirm the work item for AB#${id}. Nothing unlinked.`);
  const { rev, relations = [] } = item;
  if (!positive(rev)) throw new DpekError(`Cannot verify the revision of AB#${id}. Nothing unlinked.`);
  if (!Array.isArray(relations) || relations.some((r) => !clean(r?.rel) || !clean(r?.url)))
    throw new DpekError(`Cannot read the links of AB#${id}. Nothing unlinked.`);
  const hits = relations.flatMap((r, i) => matches(r) ? [i] : []);
  if (!hits.length) return false;
  if (hits.length !== 1) throw new DpekError(`Multiple matching links on AB#${id}. Nothing unlinked.`);

  // The index belongs to the revision read. Never retry a rejected or unconfirmed removal.
  const path = `wit/workitems/${id}`;
  const result = await c.jsonPatch<{ id?: number; rev?: number }>("PATCH", path, [
    { op: "test", path: "/rev", value: rev },
    { op: "remove", path: `/relations/${hits[0]}` },
  ]);
  if (!trace.dryRun && (result?.id !== id || !positive(result.rev) || result.rev <= rev))
    throw new AdoWriteUncertain(`Could not confirm the unlink on AB#${id}. Check its links before retrying.`, "PATCH", path);
  return true;
}

/** The project can be omitted from an item URL. The organisation and complete item id cannot. */
export function matchesWorkItemUrl(c: AdoClient, raw: string, target: number): boolean {
  if (!positive(target) || /[\s\\]/.test(raw)) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return false;
    const org = c.remote.org.toLowerCase();
    const parts = url.pathname.slice(1).split("/");
    if (url.hostname === "dev.azure.com") {
      if (decodeURIComponent(parts.shift() ?? "").toLowerCase() !== org) return false;
    } else if (url.hostname === `${org}.visualstudio.com`) {
      if (parts[0]?.toLowerCase() === "defaultcollection") parts.shift();
    } else return false;
    if (parts.at(-1) === "") parts.pop();
    if (parts.length === 5 && parts[0]) parts.shift(); // optional project
    return parts.join("/").toLowerCase() === `_apis/wit/workitems/${target}`;
  } catch {
    return false;
  }
}
