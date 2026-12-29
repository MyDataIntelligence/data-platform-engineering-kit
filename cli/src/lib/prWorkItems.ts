import type { AdoClient } from "./ado.js";
import { DpekError } from "./errors.js";

/** A partial or malformed collection cannot establish that a PR has no link. */
async function* workItemPages(client: AdoClient, id: number): AsyncGenerator<number[]> {
  const seen = new Set<string>();
  let token: string | null = null;
  const incomplete = () => new DpekError(`PR !${id}: incomplete work item list. Check the existing PR before changing any links.`);
  for (let page = 0; page < 100; page++) {
    const { data, headers }: { data: { value?: { id?: unknown }[]; count?: number }; headers: Headers } = await client.request(
      "GET", `${client.repoPath()}/pullrequests/${id}/workitems`, { query: token ? { continuationToken: token } : {} },
    );
    if (!Array.isArray(data?.value) || (data.count !== undefined && data.count !== data.value.length)) throw incomplete();
    yield data.value.map((row) => {
      const key = typeof row?.id === "string" && /^[1-9]\d*$/.test(row.id) ? Number(row.id) : row?.id;
      if (typeof key !== "number" || !Number.isSafeInteger(key) || key <= 0) throw incomplete();
      return key;
    });
    token = headers.get("x-ms-continuationtoken");
    if (!token) return;
    if (seen.has(token)) break;
    seen.add(token);
  }
  throw incomplete();
}

export async function prWorkItemIds(client: AdoClient, id: number): Promise<number[]> {
  const ids: number[] = [];
  for await (const page of workItemPages(client, id)) ids.push(...page);
  return ids;
}

/** One matching page is sufficient for a positive answer. Absence requires every page. */
export async function prHasWorkItem(client: AdoClient, id: number, item: number): Promise<boolean> {
  for await (const page of workItemPages(client, id)) if (page.includes(item)) return true;
  return false;
}
