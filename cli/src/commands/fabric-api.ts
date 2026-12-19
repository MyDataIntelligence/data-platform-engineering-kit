import { isVariableLibrary, refuseDelete } from "../lib/refusedDeletes.js";
import { readFileSync, writeFileSync } from "node:fs";
import { DpekError } from "../lib/errors.js";
import { didYouMean, FabricHttpError, guardEnv, inferEnv, lakehouseNameProblem, type FabricClient } from "../lib/fabric.js";
import { FABRIC_ROWS, type FabricRow } from "../lib/fabric-table.js";
import { oneLine, toTable } from "../lib/fabric-ops.js";
import { redact } from "../lib/fabric-redact.js";
import { CREATE_TOOLS, noteCreated, requireYesCreate } from "../lib/fabric-created.js";
import { dryRun, emit, itemArg, makeClient, need, oneLakeList, target, where, type Setup, type Target } from "./fabric.js";

const DFS = "https://onelake.dfs.fabric.microsoft.com";

/** Drop nulls, cut long strings and long lists (legacy `slim`). */
export function slim(v: unknown): unknown {
  if (Array.isArray(v)) return v.length > 100 ? [...v.slice(0, 100).map(slim), { _more: v.length - 100 }] : v.map(slim);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== null && x !== undefined).map(([k, x]) => [k, slim(x)]));
  return typeof v === "string" && v.length > 800 ? `${v.slice(0, 800)}...(${v.length - 800} more characters)` : v;
}

const norm = (n: string) => n.replace(/^fabric[_-]/, "").replace(/-/g, "_").toLowerCase();

function args(s: Setup): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of (s.v.arg as string[] | undefined) ?? []) {
    const i = a.indexOf("=");
    if (i < 1) throw new DpekError(`--arg wants name=value, not '${a}'`);
    out[a.slice(0, i)] = a.slice(i + 1);
  }
  return out;
}

const coerce = (x: string): unknown => (x === "true" ? true : x === "false" ? false : /^-?\d+$/.test(x) ? Number(x) : x);

export function findRow(name: string): FabricRow {
  const n = norm(name);
  const hit = FABRIC_ROWS.find((r) => r.name === n);
  if (hit) return hit;
  const d = didYouMean(n, FABRIC_ROWS.map((r) => r.name), 4);
  throw new DpekError(`no Fabric API row '${name}'${d.length ? `; did you mean: ${d.join(", ")}?` : ""}; list them with: dpek fabric api list`);
}

/** Body fields a tool cannot do without (the table marks none as required; Fabric answers 400 without them). */
const REQUIRED_ARGS: Record<string, string[]> = {
  create_workspace: ["displayName"],
  assign_capacity: ["capacityId"],
  create_folder: ["displayName"],
  rename_folder: ["displayName"],
};

/** What a call still needs, as the flags to add: URL placeholders, --item, the body file, the required body fields. No request is made for this. */
function missingFor(row: FabricRow, a: Record<string, string>, v: Setup["v"]): string[] {
  const out: string[] = [];
  if (row.url.includes("{item}") && !v.item) out.push("--item <name|id>");
  for (const m of row.url.matchAll(/\{(\w+)\}/g)) if (m[1] !== "ws" && m[1] !== "item" && !a[m[1]]) out.push(`--arg ${m[1]}=<value>`);
  if (!v["body-file"]) {
    if (row.bodyFile) out.push("--body-file <json file> (fields as in the Fabric REST docs)");
    for (const k of REQUIRED_ARGS[row.name] ?? []) if (!a[k]) out.push(`--arg ${k}=<value>`);
  }
  return [...new Set(out)];
}

/** The request body: the --body-file, else the row's body fields from --arg, else {} for a write without a body. */
function bodyOf(s: Setup, row: FabricRow, a: Record<string, string>): unknown {
  if (s.v["body-file"]) {
    try {
      return JSON.parse(readFileSync(s.v["body-file"] as string, "utf8").replace(/^﻿/, ""));
    } catch {
      throw new DpekError(`--body-file '${s.v["body-file"]}' must contain JSON`);
    }
  }
  if (row.body)
    return Object.fromEntries(
      row.body.flatMap((e) => {
        const [arg, key] = e.split(">");
        return a[arg] === undefined ? [] : [[key || arg, coerce(a[arg])]];
      }),
    );
  return row.method !== "GET" && row.method !== "DELETE" ? {} : undefined;
}

/** The row's phrase with its {placeholders} filled from --arg, the body and the workspace ("Create the Lakehouse 'lh' in Fabric workspace 'W'"). */
function phraseOf(row: FabricRow, a: Record<string, string>, body: unknown, ws: string | undefined): string {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const principal = (b.principal && typeof b.principal === "object" ? b.principal : {}) as Record<string, unknown>;
  return (row.phrase ?? row.name).replace(/\{(\w+)\}/g, (_m, k: string) => {
    const val = k === "ws" ? ws : (a[k] ?? (k === "itemType" ? b.type : k === "principalId" ? principal.id : k === "principalType" ? principal.type : b[k]));
    return val === undefined || val === null || val === "" ? `<${k}>` : String(val);
  });
}

/** `dpek fabric api <tool>`: every declarative row of the legacy Hub tool table, same URL, body and safety rules. */
export async function apiCmd(s: Setup, pos: string[]): Promise<void> {
  const tool = pos[0];
  if (!tool || tool === "list") {
    const f = (s.v.filter as string | undefined)?.toLowerCase();
    const rows = FABRIC_ROWS.filter((r) => !f || r.name.includes(f) || r.url.toLowerCase().includes(f));
    return emit(s, rows, rows.length ? toTable([["tool", "method", "write", "url"], ...rows.map((r) => [r.name, r.method, r.write ? "yes" : "", r.url.replace("https://api.powerbi.com/v1.0/myorg/", "powerbi:")])]) : `no tool matches '${f}'`);
  }
  const row = findRow(tool);
  const a = args(s);
  // a write into a workspace whose name says ACC or PRD: that refusal comes first, as before (target() repeats it for an id)
  const namedWs = (s.v.workspace as string[] | undefined)?.[0];
  if (row.write && row.url.includes("{ws}") && namedWs && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(namedWs)) guardEnv({ name: namedWs, environment: inferEnv(namedWs) }, s.v["allow-env"] as string | undefined);
  // what the tool needs, before any HTTP request: `api create_workspace` without a name once sent a real POST
  const missing = missingFor(row, a, s.v);
  if (missing.length) {
    const optional = s.v["body-file"] ? [] : (row.body ?? []).map((e) => e.split(">")[0]).filter((k) => !(REQUIRED_ARGS[row.name] ?? []).includes(k) && a[k] === undefined);
    throw new DpekError(`${row.name} needs ${missing.join(" and ")}${optional.length ? ` (optional: ${optional.map((k) => `--arg ${k}=<value>`).join(", ")})` : ""}. Nothing was sent; add ${missing.length === 1 ? "it" : "them"} and run it again (--dry-run shows the request first).`);
  }
  const given = bodyOf(s, row, a);
  // a workspace, identity, role assignment or the like is never created unasked: under an agent only with --yes-create
  const createKind = CREATE_TOOLS[row.name];
  if (createKind) requireYesCreate(s.v, `a ${createKind}: ${phraseOf(row, a, given, (s.v.workspace as string[] | undefined)?.[0])}`);
  const client = makeClient(s.ctx, s.v);
  const wantsWs = row.url.includes("{ws}");
  const t: Target | undefined = wantsWs ? await target(s, client, !!row.write) : undefined;
  if (!wantsWs && row.write) {
    // tenant-level write: still never in ACC/PRD by name when a name is given
    const name = a.displayName ?? a.name;
    if (name) (await import("../lib/fabric.js")).guardEnv({ name, environment: (await import("../lib/fabric.js")).inferEnv(name) }, s.v["allow-env"] as string | undefined);
  }
  let url = row.url;
  if (url.includes("{item}")) {
    if (!t) throw new DpekError(`${row.name} needs a workspace`);
    const it = await itemArg(s, client, t.id);
    if (row.method === "DELETE" && /\/items\/\{item\}$/.test(row.url) && isVariableLibrary(it.type)) refuseDelete("variable libraries", s.v.override);
    url = url.replace("{item}", it.id);
  }
  if (t) url = url.replace("{ws}", t.id);
  url = url.replace(/\{(\w+)\}/g, (_m, k: string) => {
    const x = a[k] ?? (k === "jobType" ? undefined : undefined);
    if (x === undefined) throw new DpekError(`${row.name} needs --arg ${k}=<value>`);
    return k === "path" || k === "parentPath" ? encodeURIComponent(x).replace(/%2F/g, "/") : encodeURIComponent(x);
  });
  const q = (row.q ?? []).flatMap((e) => {
    const [key, arg] = e.includes("=") ? e.split("=") : [e, e];
    const val = a[arg];
    return val === undefined || val === "" ? [] : [`${key}=${encodeURIComponent(val)}`];
  });
  if (q.length) url += `${url.includes("?") ? "&" : "?"}${q.join("&")}`;
  const body = given;
  const pbi = row.res === "pbi";
  const path = /^https?:\/\//.test(url) ? url : `/${url}`;
  const shown = `${row.method} ${url.replace("https://api.powerbi.com/v1.0/myorg/", "powerbi:")}`;
  const fromBody = (body && typeof body === "object" ? (body as Record<string, unknown>) : {}) as Record<string, unknown>;
  if (row.name === "create_item" && String(fromBody.type ?? a.itemType ?? "") === "Lakehouse") {
    const bad = lakehouseNameProblem(String(fromBody.displayName ?? a.displayName ?? ""));
    if (bad) throw new DpekError(`${bad}. Nothing was created.`);
  }
  if (row.write && (s.v["dry-run"] || (row.method === "DELETE" && !s.v.yes))) {
    // the phrase with its {placeholders} filled from --arg, the body and the workspace ("Create the Lakehouse 'lh' in Fabric workspace 'W'")
    const phrase = phraseOf(row, a, body, t?.ws.name);
    if (s.v["dry-run"]) return dryRun(s, [phrase.includes(t?.ws.name ?? "\u0000") || !t ? phrase : `${phrase} in ${where(t)}`, shown, ...(body !== undefined ? [`body: ${redact(JSON.stringify(body)).slice(0, 300)}`] : [])]);
    throw new DpekError(`${row.name} deletes: add --yes (or --dry-run to look first)`);
  }
  let data: unknown;
  if (row.method === "GET" && row.paged) data = await client.list(path, { key: row.key, powerbi: pbi });
  else if (row.lro) data = (await client.lro(row.method, path, body, { powerbi: pbi })).data;
  else data = (await client.request(row.method, path, body, { powerbi: pbi })).data;
  const after: string[] = [];
  if (createKind) {
    const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    const principal = (fromBody.principal && typeof fromBody.principal === "object" ? fromBody.principal : {}) as Record<string, unknown>;
    const id = String(d.id ?? d.servicePrincipalId ?? principal.id ?? a.capacityId ?? a.domainId ?? "") || undefined;
    const name =
      createKind === "workspace"
        ? String(d.displayName ?? fromBody.displayName ?? "")
        : /role assignment/.test(createKind)
          ? `${principal.type ?? "principal"} ${principal.id ?? "?"} as ${fromBody.role ?? "?"}`
          : createKind === "private endpoint" || createKind === "data share"
            ? String(d.name ?? fromBody.name ?? d.id ?? createKind)
            : phraseOf(row, a, body, t?.ws.name);
    const note = noteCreated(
      s.ctx.env,
      s.v,
      { kind: createKind, name, id, workspace: createKind === "workspace" ? name : t?.ws.name, workspaceId: createKind === "workspace" ? id : t?.id, ...(a.connectionId ? { parentId: a.connectionId } : createKind === "data share" && typeof s.v.item === "string" ? { parentId: url.split("/items/")[1]?.split("/")[0] } : {}) },
      { branch: s.branch, now: s.ctx.now?.() },
    );
    if (note) after.push(note);
  }
  // connected is not yet usable: the connection must be initialized before git status, commit or update answer
  if (row.name === "connect_git" && t) after.push(`next: dpek fabric api initialize_git_connection --workspace "${t.ws.name}" --arg initializationStrategy=PreferRemote   (PreferRemote: the workspace takes the branch content; PreferWorkspace: the branch takes the workspace content)`);
  const tail = after.length ? `\n${after.join("\n")}` : "";
  const text = Array.isArray(data) ? `${data.length} ${row.noun ?? "entries"}\n${JSON.stringify(slim(data), null, 1)}` : row.write ? `done: ${row.name}${t ? ` in ${where(t)}` : ""}${data && Object.keys(data as object).length ? `\n${JSON.stringify(slim(data), null, 1)}` : ""}${tail}` : JSON.stringify(slim(data), null, 1);
  emit(s, slim(data), text);
}

// ---- OneLake -----------------------------------------------------------------------------------------

function oneLakePath(item: string, path: string, wsId: string, itemId: string): string {
  const p = path.replace(/^\/+|\/+$/g, "");
  if (!p || p.includes("..")) throw new DpekError("--path must be a path inside the item, for example Files/landing/orders.csv");
  const rooted = /^(Files|Tables)(\/|$)/.test(p) ? p : `Files/${p}`;
  void item;
  return `${DFS}/${wsId}/${itemId}/${rooted.split("/").map(encodeURIComponent).join("/")}`;
}

export async function onelakeCmd(s: Setup, sub: string | undefined): Promise<void> {
  const write = ["write", "mkdir", "delete", "move"].includes(sub ?? "");
  if (!["list", "read", "write", "mkdir", "delete", "move"].includes(sub ?? "")) throw new DpekError("usage: dpek fabric onelake list|read|write|mkdir|delete|move --workspace W --lakehouse L --path P");
  const client = makeClient(s.ctx, s.v);
  const t = await target(s, client, write);
  // A lakehouse always has a SQL analytics endpoint with the same name: --lakehouse means the Lakehouse item, never "ambiguous".
  const lh = await client.resolveItem(t.id, need(s.v, "lakehouse", "name|id"), "Lakehouse");
  const path = (s.v.path as string | undefined) ?? "";
  if (sub === "list") {
    const root = /^Tables(\/|$)/.test(path) ? "" : "Files";
    const rows = await oneLakeList(client, t.id, lh.id, root, root ? path.replace(/^Files\/?/, "") : path);
    return emit(s, rows, [`${rows.length} entr(y/ies) in ${lh.displayName}/${path || "Files"} [source: OneLake DFS]`, ...(rows.length ? [toTable([["name", "kind", "bytes", "modified"], ...rows.map((r) => [r.name, r.isDirectory ? "dir" : "file", r.size, r.modified])])] : [])].join("\n"));
  }
  const url = oneLakePath(lh.displayName, path, t.id, lh.id);
  if (sub === "read") {
    const bytes = (await client.request("GET", url, undefined, { storage: true, accept: "*/*", binary: true })).bytes ?? new Uint8Array();
    const max = Number(s.v["max-bytes"] ?? 200_000);
    if (s.v.out) {
      writeFileSync(s.v.out as string, bytes);
      return emit(s, { out: s.v.out, bytes: bytes.length }, `wrote ${bytes.length} bytes of ${path} to ${s.v.out}`);
    }
    // printed only when it is UTF-8 text: any other file (parquet, zip, another code page) would come out damaged. Only the part
    // that is printed is checked, without half a character at its end
    const cut = bytes.length > max;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(cut ? bytes.subarray(0, max) : bytes, { stream: cut });
    } catch {
      throw new DpekError(`${path} is not UTF-8 text (${bytes.length} bytes): add --out <file> to write it as it is`);
    }
    return emit(s, { path, truncated: cut, text }, `${cut ? `first ${max} of ${bytes.length} bytes of ${path}:\n` : ""}${text}`);
  }
  if (sub === "mkdir") {
    if (s.v["dry-run"]) return dryRun(s, [`create folder ${path} in ${lh.displayName} (${where(t)})`]);
    await client.request("PUT", `${url}?resource=directory`, undefined, { storage: true });
    return emit(s, { created: path }, `created folder ${path} in ${lh.displayName}`);
  }
  if (sub === "delete") {
    if (s.v["dry-run"]) return dryRun(s, [`delete ${path} (recursive) in ${lh.displayName} (${where(t)})`]);
    if (!s.v.yes) throw new DpekError(`deleting ${path} in ${lh.displayName} cannot be undone: add --yes (or --dry-run)`);
    await client.request("DELETE", `${url}?recursive=true`, undefined, { storage: true });
    return emit(s, { deleted: path }, `deleted ${path} in ${lh.displayName}`);
  }
  if (sub === "move") {
    const to = need(s.v, "to", "destination path");
    if (s.v["dry-run"]) return dryRun(s, [`move ${path} to ${to} in ${lh.displayName} (${where(t)})`]);
    const src = new URL(oneLakePath(lh.displayName, path, t.id, lh.id)).pathname;
    await client.request("PUT", oneLakePath(lh.displayName, to, t.id, lh.id), undefined, { storage: true, headers: { "x-ms-rename-source": src } });
    return emit(s, { moved: path, to }, `moved ${path} to ${to} in ${lh.displayName}`);
  }
  // write: create, append, flush (DFS file upload)
  const content = s.v.file ? readFileSync(s.v.file as string) : Buffer.from(need(s.v, "text", "text or use --file"));
  if (s.v["dry-run"]) return dryRun(s, [`write ${content.length} bytes to ${path} in ${lh.displayName} (${where(t)})`]);
  await client.request("PUT", `${url}?resource=file`, undefined, { storage: true });
  if (content.length) await client.request("PATCH", `${url}?action=append&position=0`, undefined, { storage: true, raw: new Uint8Array(content), headers: { "Content-Type": "application/octet-stream" } });
  await client.request("PATCH", `${url}?action=flush&position=${content.length}`, undefined, { storage: true });
  emit(s, { written: path, bytes: content.length }, `wrote ${content.length} bytes to ${path} in ${lh.displayName}`);
}

// ---- read-only queries: DAX, KQL, GraphQL --------------------------------------------------------------

export function daxGuard(q: string): void {
  const t = q.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(--|\/\/)[^\n]*/g, " ").trim();
  if (!/^(EVALUATE|DEFINE)\b/i.test(t)) throw new DpekError("only DAX queries are allowed: start with EVALUATE (or DEFINE ... EVALUATE); nothing was run");
}
export function kqlGuard(q: string): void {
  if (q.split(/\r?\n/).some((l) => l.trim().startsWith("."))) throw new DpekError('KQL control commands (starting with ".") are not allowed; send a read-only query; nothing was run');
}
export function graphqlGuard(q: string): void {
  const t = q.replace(/#[^\n]*/g, " ").replace(/"""[\s\S]*?"""|"(?:[^"\\]|\\.)*"/g, '""');
  if (/(^|[\s}])(mutation|subscription)\b/i.test(t)) throw new DpekError("only read-only GraphQL queries are allowed (mutation and subscription are refused); nothing was sent");
}

const queryText = (s: Setup): string => {
  const q = s.v.query ? (s.v.query as string) : s.v["query-file"] ? readFileSync(s.v["query-file"] as string, "utf8") : "";
  if (!q.trim()) throw new DpekError("needs --query <text> or --query-file <file>");
  return q;
};

const QUERY_ITEM_TYPE = { dax: "SemanticModel", kql: "KQLDatabase", graphql: "GraphQLApi" } as const;

export async function queryCmd(s: Setup, kind: "dax" | "kql" | "graphql"): Promise<void> {
  const q = queryText(s);
  (kind === "dax" ? daxGuard : kind === "kql" ? kqlGuard : graphqlGuard)(q);
  const client: FabricClient = makeClient(s.ctx, s.v);
  const t = await target(s, client, false);
  // an Eventhouse and its KQL database share one name, so each query kind looks only at its own item type
  const it = await client.resolveItem(t.id, need(s.v, "item", "name|id"), (s.v.type as string | undefined) ?? QUERY_ITEM_TYPE[kind]);
  const max = Math.min(Number(s.v.top ?? 100), 5000);
  if (kind === "dax") {
    const r = await client.request("POST", `https://api.powerbi.com/v1.0/myorg/groups/${t.id}/datasets/${it.id}/executeQueries`, { queries: [{ query: q }], serializerSettings: { includeNulls: true } }, { powerbi: true });
    const res = (r.data.results?.[0] ?? {}) as { tables?: { rows?: unknown[] }[]; error?: unknown };
    const rows = res.tables?.[0]?.rows ?? [];
    return emit(s, { rowCount: rows.length, truncated: rows.length > max, rows: slim(rows.slice(0, max)), error: res.error }, `DAX ran: ${rows.length} row(s)${rows.length > max ? ` (first ${max})` : ""}\n${JSON.stringify(slim(rows.slice(0, max)), null, 1)}${res.error ? `\nerror: ${JSON.stringify(res.error)}` : ""}`);
  }
  if (kind === "kql") {
    const db = (await client.request("GET", `/workspaces/${t.id}/kqlDatabases/${it.id}`)).data as { properties?: { queryServiceUri?: string; databaseName?: string } };
    const uri = db.properties?.queryServiceUri ?? "";
    if (!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.kusto\.fabric\.microsoft\.com\/?$/i.test(uri)) throw new DpekError(`the query service URI '${uri.slice(0, 80)}' is not a *.kusto.fabric.microsoft.com host; nothing was sent`);
    const r = await client.request("POST", `${uri.replace(/\/$/, "")}/v1/rest/query`, { db: db.properties?.databaseName ?? it.displayName, csl: q, properties: { Options: { request_readonly: true } } }, { kusto: true });
    const table = (r.data.Tables?.[0] ?? {}) as { Columns?: { ColumnName: string }[]; Rows?: unknown[] };
    const rows = table.Rows ?? [];
    const cols = (table.Columns ?? []).map((c) => c.ColumnName);
    return emit(s, { columns: cols, rowCount: rows.length, truncated: rows.length > max, rows: slim(rows.slice(0, max)) }, `KQL ran: ${rows.length} row(s)\ncolumns: ${cols.join(", ")}\n${JSON.stringify(slim(rows.slice(0, max)), null, 1)}`);
  }
  const body: Record<string, unknown> = { query: q };
  if (s.v.variables) body.variables = JSON.parse(s.v.variables as string);
  const r = await client.request("POST", `/workspaces/${t.id}/graphqlapis/${it.id}/graphql`, body);
  const errors = ((r.data.errors ?? []) as { message?: string }[]).map((e) => e.message);
  emit(s, { data: slim(r.data.data), errors }, errors.length && !r.data.data ? `GraphQL failed: ${oneLine(errors.join("; "), 300)}` : `GraphQL ran\n${JSON.stringify(slim(r.data.data), null, 1)}${errors.length ? `\nerrors: ${errors.join("; ")}` : ""}`);
}

void FabricHttpError;
