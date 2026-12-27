import { pathToFileURL } from "node:url";
import { spawnSync } from "./proc.js";
import { DpekError } from "./errors.js";

/**
 * Calls the opencode 2.0 background service through `opencode api` (it brings its own address and password; dpek never
 * keeps either). Used to answer a question or a permission prompt of a running session from outside the chat (the bar,
 * a colleague's terminal). opencode 1.x has no `api` command: the error says so.
 */

/** JSON that survives cmd.exe and the argv rules of Windows: every character outside a small safe set becomes \uXXXX. */
export function shellSafeJson(value: unknown): string {
  const u = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
  // every string literal is written again with its unsafe characters (quotes and backslashes too) as \uXXXX
  return JSON.stringify(value).replace(/"(?:[^"\\]|\\.)*"/g, (lit) => `"${(JSON.parse(lit) as string).replace(/[^A-Za-z0-9 .,:_\-/]/g, u)}"`);
}

export type ApiRunner = (args: string[], commandLine: string) => { status: number | null; stdout: string; stderr: string };

/** cmd.exe takes a command line of at most 8191 characters: a longer request is refused before it is cut off there. */
export const WINDOWS_LINE_MAX = 8000;

/** A runner with its own time limit; the answer may be large (a whole conversation is tens of MB). */
export const apiRunner =
  (timeoutMs: number): ApiRunner =>
  (args, line) => {
    if (process.platform === "win32" && line.length > WINDOWS_LINE_MAX) return { status: 1, stdout: "", stderr: `the request is too long for one command line on Windows (${line.length} characters, at most ${WINDOWS_LINE_MAX}): give long text as a file` };
    const o = { encoding: "utf8" as const, timeout: timeoutMs, maxBuffer: 512 * 1024 * 1024 };
    const r = process.platform === "win32" ? spawnSync(line, { ...o, shell: true }) : spawnSync("opencode", args, o);
    return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
  };

const realRunner = apiRunner(30_000);

/** A flag of `opencode api` itself (`--server <url>`, `--param limit=200`): only characters that are safe on a command line. */
const API_FLAG = /^[A-Za-z0-9_.:/=[\]-]+$/;

/**
 * One request; the parsed JSON answer (undefined for an empty one). `flags` go after the request (`--server <url>` for a chat
 * that runs on another server than the background service, `--param key=value` for a query parameter).
 */
export function opencodeApi(method: "GET" | "POST", path: string, body?: unknown, run: ApiRunner = realRunner, flags: string[] = []): unknown {
  // a list continues with its own cursor (`?cursor=<opaque>`): the only query in the path
  if (!/^\/api\/[A-Za-z0-9_/-]+(\?cursor=[A-Za-z0-9_=-]+)?$/.test(path)) throw new DpekError(`not an opencode api path: ${path}`);
  const bad = flags.find((f) => !API_FLAG.test(f));
  if (bad !== undefined) throw new DpekError(`not a flag for opencode api: ${bad}`);
  const args = ["api", method, path, ...(body === undefined ? [] : ["--data", shellSafeJson(body)]), ...flags];
  // the command line for cmd.exe: the JSON in double quotes, its own quotes escaped for the argv parser
  const line = ["opencode", "api", method, path, ...(body === undefined ? [] : ["--data", `"${shellSafeJson(body).replace(/"/g, '\\"')}"`]), ...flags].join(" ");
  const r = run(args, line);
  if (r.status !== 0) {
    const why = (r.stderr || r.stdout).split("\n").find((l) => l.trim()) ?? "no answer";
    throw new DpekError(/Expected an operation|unknown command|Unrecognized/i.test(why) ? "opencode has no api command here (opencode 2.0 is needed to answer from outside the chat)" : `opencode api ${method} ${path} failed: ${why.trim()}`);
  }
  const text = r.stdout.trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new DpekError(`opencode api ${method} ${path} did not answer with JSON`);
  }
}

interface Pending {
  kind: "form" | "permission";
  id: string;
  sessionID: string;
  /** the id of the first field of a form (the answer goes under it) */
  field?: string;
  text?: string;
  choices?: string[];
}

const listOf = (v: unknown): Record<string, unknown>[] => {
  const d = (v as { data?: unknown })?.data ?? v;
  if (Array.isArray(d)) return d as Record<string, unknown>[];
  if (d && typeof d === "object") return Object.values(d as Record<string, unknown>).flatMap((x) => (Array.isArray(x) ? (x as Record<string, unknown>[]) : []));
  return [];
};

/**
 * A list of the session's pending forms or permission requests. opencode 2.4 and later have them per session
 * (`/api/session/<id>/form`, `/api/session/<id>/permission`) and no `/api/form/request` any more (404); the 2.0 previews
 * only have the location-wide `/api/form/request` and `/api/permission/request`: asked when the session route is not there.
 */
function pendingList(sessionID: string, kind: "form" | "permission", run?: ApiRunner, scoped = false): Record<string, unknown>[] {
  const request = (path: string) => {
    const response = opencodeApi("GET", path, undefined, run);
    const data = (response as { data?: unknown })?.data ?? response;
    const rows = listOf(response);
    const list = Array.isArray(data) || (data && typeof data === "object" && Object.values(data).some(Array.isArray));
    if (scoped && (!list || rows.some((row) => !row || typeof row !== "object"))) {
      throw new DpekError("OpenCode did not return a readable list of pending requests; check the story chat");
    }
    return rows;
  };
  try {
    return request(`/api/session/${encodeURIComponent(sessionID)}/${kind}`);
  } catch (e) {
    if (!/HTTP 404|Not Found/i.test((e as Error).message)) throw e;
  }
  const all = request(`/api/${kind}/request`);
  if (scoped && all.some((x) => typeof (x.sessionID ?? x.session) !== "string")) {
    throw new DpekError("OpenCode did not identify which session owns a pending request; check the story chat");
  }
  return scoped ? all.filter((x) => (x.sessionID ?? x.session) === sessionID) : all;
}

function pendingRequest(x: Record<string, unknown>, kind: Pending["kind"], sessionID: string): Pending {
  if (kind === "permission") return { kind, id: String(x.id ?? x.requestID ?? x.permissionID), sessionID };
  const fields = (x.fields ?? x.questions ?? (x.schema as { fields?: unknown })?.fields) as { id?: string; key?: string; description?: string; title?: string; question?: string; text?: string; options?: { label?: string; value?: string }[] }[] | undefined;
  const first = Array.isArray(fields) ? fields[0] : undefined;
  const text = first?.description || first?.question || first?.text || first?.title || (typeof x.title === "string" ? x.title : undefined);
  const choices = Array.isArray(first?.options) ? first.options.map((option) => option.label ?? option.value ?? "") : undefined;
  return { kind, id: String(x.id ?? x.formID ?? x.requestID ?? x.questionID), sessionID, field: first?.id ?? first?.key ?? "q0", text, choices };
}

/** The open form (question) or permission request of a session, newest first; undefined when it has none. */
export function pendingOf(sessionID: string, run?: ApiRunner): Pending | undefined {
  for (const kind of ["form", "permission"] as const) {
    const latest = pendingList(sessionID, kind, run).filter((x) => (x.sessionID ?? x.session ?? sessionID) === sessionID).at(-1);
    if (latest) return pendingRequest(latest, kind, sessionID);
  }
  return undefined;
}

interface StoryAnswerTarget {
  kind: Pending["kind"] | "chat";
  requestId?: string;
  question?: string;
  choices?: string[];
  beforeSend: () => void;
}

/** A story can answer a particular kind of wait; never fall back to another request or a chat message. */
function storyPending(sessionID: string, target: StoryAnswerTarget, run?: ApiRunner): Pending | undefined {
  const kinds = target.kind === "chat" ? ["form", "permission"] as const : [target.kind];
  for (const kind of kinds) {
    const requests = pendingList(sessionID, kind, run, true).filter((x) => (x.sessionID ?? x.session ?? sessionID) === sessionID);
    if (target.kind === "chat") {
      if (requests.length) throw new DpekError("the session has an open OpenCode request; review and answer it in the story chat");
      continue;
    }
    if (requests.length !== 1) break;
    const pending = pendingRequest(requests[0], kind, sessionID);
    const line = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 300);
    if (!pending.id || pending.id === "undefined" || pending.id === "null") break;
    if (target.requestId && target.requestId !== pending.id) break;
    if (target.question && (!pending.text || line(target.question) !== line(pending.text))) break;
    if (target.choices?.length && (pending.choices?.length !== target.choices.length ||
      target.choices.some((choice, i) => line(choice) !== line(pending.choices![i])))) break;
    return pending;
  }
  if (target.kind === "chat") return undefined;
  throw new DpekError("the story's open request is missing, ambiguous or changed; review it in the story chat");
}

export interface AnswerResult {
  ok: true;
  kind: "question" | "permission" | "chat";
  sessionID: string;
  answer: string;
}

/**
 * Answers what the session waits for: an open form gets `value` under its first field, a permission request gets once
 * (choice 1) or reject (choice 2), and without either the value goes to the session as a new message.
 */
export function answerSession(sessionID: string, value: string, o: { choice?: number; story?: StoryAnswerTarget } = {}, run?: ApiRunner): AnswerResult {
  if (!/^ses_[A-Za-z0-9]+$/.test(sessionID)) throw new DpekError(`not an opencode session id: ${sessionID}`);
  const p = o.story ? storyPending(sessionID, o.story, run) : pendingOf(sessionID, run);
  o.story?.beforeSend();
  const enc = encodeURIComponent;
  if (p?.kind === "form") {
    opencodeApi("POST", `/api/session/${enc(sessionID)}/form/${enc(p.id)}/reply`, { answer: { [p.field ?? "q0"]: value } }, run);
    return { ok: true, kind: "question", sessionID, answer: value };
  }
  if (p?.kind === "permission") {
    if (o.story && o.choice !== 1 && o.choice !== 2 && !/^(once|allow|yes|ja|reject|no|nee|deny)$/i.test(value)) {
      throw new DpekError("answer the permission with --choice 1 (once) or --choice 2 (reject), or answer in the story chat");
    }
    const reply = o.choice === 2 || /^(reject|no|nee|deny)$/i.test(value) ? "reject" : "once";
    // opencode 2.4+ reads `decision` (and refuses the request without it), the 2.0 previews read `reply`: both are sent
    opencodeApi("POST", `/api/session/${enc(sessionID)}/permission/${enc(p.id)}/reply`, { decision: reply, reply }, run);
    return { ok: true, kind: "permission", sessionID, answer: reply };
  }
  opencodeApi("POST", `/api/session/${enc(sessionID)}/prompt`, { text: value }, run);
  return { ok: true, kind: "chat", sessionID, answer: value };
}

// ---- a chat of its own (dpek chat): a top-level session on the same service, next to the chat that started it ----

const SESSION_RE = /^ses_[A-Za-z0-9]+$/;

export function checkSessionId(sessionID: string): string {
  if (!SESSION_RE.test(sessionID)) throw new DpekError(`not an opencode session id: ${sessionID}`);
  return sessionID;
}

/** A session as opencode 2.4 answers it (`GET /api/session/<id>`): only what dpek reads. */
export interface SessionInfo {
  id: string;
  title?: string;
  agent?: string;
  /** how the last run ended; absent while it never ran or runs */
  outcome?: string;
  time?: { created?: number; busy?: number; idle?: number };
  location?: { directory?: string };
}

const dataOf = <T>(v: unknown): T => ((v as { data?: T })?.data ?? v) as T;

/** "provider/model#variant" as opencode's model object; undefined without a model (the folder's own default then). */
export function modelOf(text: string | undefined): { providerID: string; id: string; variant?: string } | undefined {
  if (!text?.trim()) return undefined;
  const m = /^([^/\s]+)\/([^#\s]+)(?:#(\S+))?$/.exec(text.trim());
  if (!m) throw new DpekError(`--model ${text}: write it as provider/model (opencode models lists them), e.g. github-copilot/gpt-6-luna`);
  return { providerID: m[1], id: m[2], ...(m[3] ? { variant: m[3] } : {}) };
}

/** A new top-level session in `directory` (never a child: the user sees it in opencode's own session list). */
export function createSession(o: { title: string; directory: string; agent?: string; model?: string; metadata?: Record<string, unknown> }, run?: ApiRunner): SessionInfo {
  const model = modelOf(o.model);
  const made = dataOf<SessionInfo>(opencodeApi("POST", "/api/session", { title: o.title, location: { directory: o.directory }, ...(o.agent ? { agent: o.agent } : {}), ...(model ? { model } : {}), ...(o.metadata ? { metadata: o.metadata } : {}) }, run));
  if (!made?.id) throw new DpekError("opencode made no session (opencode 2.4 or later is needed for a chat of its own)");
  return made;
}

/** A message for a session, with files it must read (absolute paths, sent as file: URLs the service reads itself). It runs at once; a running session takes it in between its steps. */
export function promptSession(sessionID: string, text: string, files: { path: string; name: string }[] = [], run?: ApiRunner): void {
  opencodeApi("POST", `/api/session/${encodeURIComponent(checkSessionId(sessionID))}/prompt`, { text, ...(files.length ? { files: files.map((f) => ({ uri: pathToFileURL(f.path).href, name: f.name })) } : {}) }, run);
}

export const sessionInfo = (sessionID: string, run?: ApiRunner): SessionInfo => dataOf<SessionInfo>(opencodeApi("GET", `/api/session/${encodeURIComponent(checkSessionId(sessionID))}`, undefined, run));

/** Running: it went busy after it last went idle (opencode keeps both times on the session). */
export const isRunning = (s: SessionInfo): boolean => (s.time?.busy ?? 0) > (s.time?.idle ?? 0);

/** What the session said last (the text of its newest answer); undefined when it has not answered yet. */
export function lastAnswer(sessionID: string, run?: ApiRunner): string | undefined {
  const list = listOf(opencodeApi("GET", `/api/session/${encodeURIComponent(checkSessionId(sessionID))}/message`, undefined, run));
  for (const m of list) {
    if (m.type !== "assistant" || !Array.isArray(m.content)) continue;
    const text = (m.content as { type?: string; text?: string }[]).filter((c) => c.type === "text" && c.text?.trim()).map((c) => c.text as string).join("\n").trim();
    if (text) return text;
  }
  return undefined;
}
