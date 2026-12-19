import { DpekError } from "../lib/errors.js";
import { FabricHttpError, guardEnv, stageOf, type FabricClient } from "../lib/fabric.js";
import { readCreated, writeCreated, type CreatedEntry } from "../lib/fabric-created.js";
import { toTable } from "../lib/fabric-ops.js";
import { emit, makeClient, type Setup } from "./fabric.js";

/** What cleanup does with one noted entry. */
interface Step {
  entry: CreatedEntry;
  /** what happens, in words ("delete workspace 'x'") */
  what: string;
  /** undefined: kept, with `why` */
  run?: (client: FabricClient) => Promise<unknown>;
  why?: string;
  /** dropped from the note without a call (it went with its workspace, or is gone already) */
  drop?: boolean;
}

const label = (e: CreatedEntry) => `${e.kind} ${e.name}${e.workspace && e.kind !== "workspace" ? ` in ${e.workspace}` : ""}`;

/** How one kind is removed again; kinds that cannot be undone safely are kept with the command that does it. */
function removal(e: CreatedEntry): Pick<Step, "run" | "why"> {
  const ws = e.workspaceId;
  const noId = { why: "no id was noted: remove it in Fabric yourself" };
  switch (e.kind) {
    case "workspace identity":
      return ws ? { run: (c) => c.lro("POST", `/workspaces/${ws}/deprovisionIdentity`) } : noId;
    case "role assignment":
      return ws && e.id ? { run: (c) => c.request("DELETE", `/workspaces/${ws}/roleAssignments/${encodeURIComponent(e.id!)}`) } : noId;
    case "private endpoint":
      return ws && e.id ? { run: (c) => c.request("DELETE", `/workspaces/${ws}/managedPrivateEndpoints/${encodeURIComponent(e.id!)}`) } : noId;
    case "data share":
      return ws && e.id && e.parentId ? { run: (c) => c.request("POST", `/workspaces/${ws}/items/${e.parentId}/externalDataShares/${encodeURIComponent(e.id!)}/revoke`) } : noId;
    case "connection":
      return e.id ? { run: (c) => c.request("DELETE", `/connections/${encodeURIComponent(e.id!)}`) } : noId;
    case "connection role assignment":
      return e.id && e.parentId ? { run: (c) => c.request("DELETE", `/connections/${encodeURIComponent(e.parentId!)}/roleAssignments/${encodeURIComponent(e.id!)}`) } : noId;
    case "capacity assignment":
      return { why: `a workspace keeps its capacity (taking it off stops the workspace); to take it off: dpek fabric api unassign_capacity --workspace "${e.workspace ?? "W"}"` };
    case "domain assignment":
      return { why: "the domain assignment is changed in the Fabric admin portal" };
  }
  return { why: `dpek has no cleanup for a ${e.kind}: remove it in Fabric yourself` };
}

/**
 * The plan of a cleanup: per noted entry what is deleted, kept (and why) or dropped from the note. A workspace is deleted only
 * with --yes; what is inside a workspace that goes, goes with it. Only dev/feature: ACC and PRD are kept (the same guard as
 * every other delete). The current name of each workspace is read first: a workspace that is gone is dropped from the note.
 */
async function plan(s: Setup, client: FabricClient, entries: CreatedEntry[]): Promise<Step[]> {
  const names = new Map<string, string | null>();
  for (const id of new Set(entries.map((e) => e.workspaceId).filter((x): x is string => !!x))) {
    try {
      names.set(id, String(((await client.request("GET", `/workspaces/${id}`)).data as { displayName?: string }).displayName ?? ""));
    } catch (e) {
      if (!(e instanceof FabricHttpError) || e.status !== 404) throw e;
      names.set(id, null);
    }
  }
  const going = new Set<string>();
  const steps: Step[] = [];
  const guard = (name: string, id?: string): string | undefined => {
    try {
      guardEnv({ name, environment: stageOf(s.list, { id, name }) }, s.v["allow-env"] as string | undefined);
      return undefined;
    } catch (e) {
      return (e as Error).message;
    }
  };
  // workspaces first: they decide what goes with them
  for (const e of entries.filter((x) => x.kind === "workspace")) {
    const now = e.workspaceId ? names.get(e.workspaceId) : undefined;
    if (!e.workspaceId) steps.push({ entry: e, what: `workspace ${e.name}`, why: "no id was noted: delete it in Fabric yourself" });
    else if (now === null) steps.push({ entry: e, what: `workspace ${e.name}`, drop: true, why: "gone already" });
    else {
      const name = now || e.name;
      const refused = guard(name, e.workspaceId);
      if (refused) steps.push({ entry: e, what: `workspace ${name}`, why: refused });
      else if (!s.v.yes) steps.push({ entry: e, what: `workspace ${name}`, why: "deleting a workspace removes everything in it and cannot be undone: add --yes" });
      else {
        going.add(e.workspaceId);
        steps.push({ entry: e, what: `delete workspace ${name} (id ${e.workspaceId}) with everything in it`, run: (c) => c.request("DELETE", `/workspaces/${e.workspaceId}`) });
      }
    }
  }
  for (const e of entries.filter((x) => x.kind !== "workspace")) {
    const now = e.workspaceId ? names.get(e.workspaceId) : undefined;
    if (e.workspaceId && now === null) steps.push({ entry: e, what: label(e), drop: true, why: "its workspace is gone" });
    else if (e.workspaceId && going.has(e.workspaceId)) steps.push({ entry: e, what: label(e), drop: true, why: "goes with its workspace" });
    else {
      const refused = guard(now || e.workspace || e.name, e.workspaceId);
      const r = refused ? { why: refused } : removal(e);
      steps.push({ entry: e, what: r.run ? `remove ${label(e)}` : label(e), ...r });
    }
  }
  return steps;
}

/**
 * `dpek fabric created [--json]`: what dpek created in Fabric with --yes-create (workspaces, identities, role assignments,
 * connections), from `<config home>/fabric-created.json`. `--cleanup [--yes] [--dry-run]` removes them again and takes them
 * off the note: dev/feature only, a workspace only with --yes.
 */
export async function createdCmd(s: Setup): Promise<void> {
  const entries = readCreated(s.ctx.env);
  if (!s.v.cleanup) {
    if (!entries.length) return emit(s, [], "nothing in Fabric is noted as created by dpek on this PC");
    return emit(
      s,
      entries,
      [
        `${entries.length} thing(s) in Fabric created by dpek on this PC`,
        toTable([["kind", "name", "id", "workspace", "when", "story"], ...entries.map((e) => [e.kind, e.name, e.id ?? "-", e.workspace ?? "-", e.when.slice(0, 16).replace("T", " "), e.story ? String(e.story) : (e.branch ?? "-")])]),
        "remove them: dpek fabric created --cleanup   (--dry-run shows what would go; a workspace only with --yes)",
      ].join("\n"),
    );
  }
  if (!entries.length) return emit(s, { removed: [], kept: [] }, "nothing to clean up: nothing in Fabric is noted as created by dpek on this PC");
  const client = makeClient(s.ctx, s.v);
  const steps = await plan(s, client, entries);
  if (s.v["dry-run"]) {
    const lines = steps.map((x) => (x.run ? x.what : `${x.drop ? "take off the note" : "keep"}: ${x.what} (${x.why})`));
    s.ctx.out(s.v.json ? JSON.stringify({ dryRun: true, plan: lines }) : ["dry-run: nothing was changed", ...lines.map((l) => `  ${l}`)].join("\n"));
    return;
  }
  const removed: string[] = [];
  const kept: string[] = [];
  const failed: string[] = [];
  const left: CreatedEntry[] = [];
  // what hangs on a workspace or connection first, the workspaces themselves last
  const order = [...steps.filter((x) => x.entry.kind !== "workspace"), ...steps.filter((x) => x.entry.kind === "workspace")];
  for (const st of order) {
    if (st.drop) {
      removed.push(`${label(st.entry)}: ${st.why}`);
      continue;
    }
    if (!st.run) {
      kept.push(`${st.what}: ${st.why}`);
      left.push(st.entry);
      continue;
    }
    try {
      await st.run(client);
      removed.push(st.what.replace(/^(remove|delete) /, ""));
    } catch (e) {
      if (e instanceof FabricHttpError && e.status === 401) throw e;
      if (e instanceof FabricHttpError && e.status === 404) removed.push(`${label(st.entry)}: gone already`);
      else {
        failed.push(`${label(st.entry)}: ${(e as Error).message.split("\n")[0]}`);
        left.push(st.entry);
      }
    }
  }
  // the note keeps the order things were created in
  writeCreated(s.ctx.env, entries.filter((e) => left.includes(e)));
  emit(
    s,
    { removed, kept, failed },
    [`cleanup: ${removed.length} removed, ${kept.length} kept${failed.length ? `, ${failed.length} failed` : ""}`, ...removed.map((l) => `  removed: ${l}`), ...kept.map((l) => `  kept: ${l}`), ...failed.map((l) => `  failed: ${l}`)].join("\n"),
  );
  if (failed.length) throw new DpekError(`${failed.length} thing(s) could not be removed (see above); they stay on the note: dpek fabric created`);
}
