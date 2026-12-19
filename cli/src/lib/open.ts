import { spawn, spawnSync } from "./proc.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { opencodeTakesAgentFlag } from "./clients.js";
import { setQuiet } from "./notifyPolicy.js";
import { configHome } from "./configHome.js";
import { currentBranch, repoRoot } from "./git.js";
import { folderKey, linkChatToWindow, openLinkFile } from "./newChat.js";
import { addToSet, adoptIntoSet, attachCandidates, jsonc, launchCode, runCode, setHere, type CodeLauncher } from "./repoSet.js";
import { listWorktrees } from "./gitx.js";
import { MISSING_SETTING_EXIT } from "./team-guide.js";
import { resolveRepos } from "./repoGroups.js";
import { packRoot } from "./pack.js";
import { dpekIcon, ensureAumid, psQuote, KIND_LEVEL, KIND_TITLE, type Level, type RegRun, type ToastButton, type ToastSpec } from "./toast.js";
import { logEvent, type Notifier } from "./watch.js";

export const CLIENTS = ["opencode", "codex", "claude", "copilot"] as const;
export type Client = (typeof CLIENTS)[number];

export interface OpenEvent {
  id: string;
  repo: string;
  client?: Client;
  session?: string;
  message: string;
  /** First message for the resumed session ("" : the chat opens without a message, e.g. "Open chat" of an agent that waits). */
  prompt: string;
  /** The agent to start the chat with (opencode and Claude Code `--agent`), e.g. dpek. */
  agent?: string;
  at: number;
  /** What it is (toast.ts KIND_LEVEL): its level, title and buttons follow from it. */
  kind?: string;
  level?: Level;
  /** Toast title (default: the kind's) and the "where" line (repository, branch or story). */
  title?: string;
  where?: string;
  /** The label of the button that opens the chat ("Fix", "Leg uit", "Open chat"). */
  openLabel?: string;
  /** One toast per thing: a new state of the same run, PR or chat replaces the old toast. */
  tag?: string;
  group?: string;
  /** The actions a toast of this event may do (a fixed list, VERBS); default open, quiet and later. */
  verbs?: Verb[];
  /** The secret of its buttons: 128 bits, valid CODE_MS, each verb once. Never in a log, never in Teams. */
  code?: { n: string; until: number; used: Verb[] };
  /** A pipeline run (Logs, Herstart): its id, and its web page. */
  run?: { id: number; url?: string };
  /** The web page of the pull request (Open PR, and requeue's --pr). */
  prUrl?: string;
  /** An agent that waits for an answer: the question as the status file said it when the toast was made. */
  ask?: AgentAsk;
  /** "Later": when the toast comes again. */
  laterAt?: number;
}

export interface AgentAsk {
  folder: string;
  session: string;
  text: string;
  choices: string[];
}

export function parseClient(v: string | undefined): Client | undefined {
  if (!v) return undefined;
  const c = v.toLowerCase() as Client;
  if (!CLIENTS.includes(c)) throw new DpekError(`--client must be one of ${CLIENTS.join(", ")}`);
  return c;
}

/** The agent client this process runs in, from its environment; undefined when unknown. */
export function detectClient(env: NodeJS.ProcessEnv, flag?: string): Client | undefined {
  const given = parseClient(flag);
  if (given) return given;
  if (env.OPENCODE || env.OPENCODE_SESSION_ID || env.OPENCODE_CLIENT) return "opencode";
  if (env.CODEX_SESSION_ID || env.CODEX_HOME || env.CODEX_SANDBOX) return "codex";
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return "claude";
  if (env.COPILOT_AGENT || env.GITHUB_COPILOT_CLI || env.TERM_PROGRAM === "vscode") return "copilot";
  return undefined;
}

// ---- event store (per user, so the dpek:// handler finds it from anywhere) ----------------

export const openHome = (env: NodeJS.ProcessEnv) => join(env.DPEK_HOME || join(homedir(), ".dpek"), "events");

/**
 * The only actions a toast can ask for. Nothing destructive or irreversible is among them: no PR complete, no vote, no
 * approval of a gate or of an agent's permission, no cancel. What they act on comes from the event file, never from the link.
 */
export const VERBS = ["open", "logs", "quiet", "later", "rerun", "requeue", "answer1", "answer2", "answer3", "answer4", "answer5"] as const;
export type Verb = (typeof VERBS)[number];
const BASE_VERBS: Verb[] = ["open", "quiet", "later"];
/** A toast's code is valid this long (its toast leaves the action centre by then). */
export const CODE_MS = 24 * 3_600_000;
/** "Later": the same toast again after this time. */
export const LATER_MS = 30 * 60_000;
/** "Stil 1 uur": the only quiet time a toast can set. */
export const QUIET_MS = 60 * 60_000;

const newCode = (now: number): NonNullable<OpenEvent["code"]> => ({ n: randomBytes(16).toString("hex"), until: now + CODE_MS, used: [] });

/** Stores the event with a fresh code for its buttons (one it has stays); returns what was stored. */
export function storeEvent(env: NodeJS.ProcessEnv, ev: OpenEvent): OpenEvent {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(ev.id)) throw new DpekError(`event id '${ev.id}' has other characters than letters, digits, - and _`);
  const d = openHome(env);
  mkdirSync(d, { recursive: true });
  const stored: OpenEvent = { ...ev, verbs: ev.verbs ?? BASE_VERBS, code: ev.code ?? newCode(ev.at) };
  writeEventFile(env, stored);
  pruneEvents(d);
  return stored;
}

function writeEventFile(env: NodeJS.ProcessEnv, ev: OpenEvent): void {
  const d = openHome(env);
  mkdirSync(d, { recursive: true });
  // the code is a secret of this user: the file is only theirs (Windows keeps the profile's own rights)
  writeFileSync(join(d, `${ev.id}.json`), JSON.stringify(ev), { encoding: "utf8", mode: 0o600 });
}

/**
 * Claims one use of `verb` for this code of the event, atomically: an exclusive create of a marker file. Two handler processes
 * started by a double click (or a replay of the link) cannot both pass, which a read-check-write of the event file allows.
 * The marker is named after a hash of the code, so the fresh code of "Later" has its own uses. False: used already.
 */
export function claimUse(env: NodeJS.ProcessEnv, ev: OpenEvent, verb: string, now = Date.now()): boolean {
  const d = join(openHome(env), "used");
  mkdirSync(d, { recursive: true });
  const code = createHash("sha256").update(ev.code?.n ?? "").digest("hex").slice(0, 16);
  try {
    closeSync(openSync(join(d, `${ev.id}.${code}.${verb}`), "wx", 0o600));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
  pruneUsed(d, now);
  return true;
}

/** A marker outlives its code (24 hours) by a day, then goes. */
function pruneUsed(d: string, now: number): void {
  try {
    for (const f of readdirSync(d)) if (now - statSync(join(d, f)).mtimeMs > 2 * CODE_MS) rmSync(join(d, f), { force: true });
  } catch {
    /* housekeeping */
  }
}

/** Over this many events the store is pruned: what is older than 30 days goes, the newest 200 always stay. */
const PRUNE_OVER = 300;
const KEEP_NEWEST = 200;
const KEEP_MS = 30 * 24 * 3_600_000;

/** Every listing (the bar, at each refresh) reads every event: the store must not grow for ever. */
function pruneEvents(d: string): void {
  try {
    const files = readdirSync(d).filter((f) => f.endsWith(".json"));
    if (files.length <= PRUNE_OVER) return;
    const now = Date.now();
    const byAge = files.map((f) => ({ f, t: statSync(join(d, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f, t } of byAge.slice(KEEP_NEWEST)) if (now - t > KEEP_MS) rmSync(join(d, f), { force: true });
  } catch {
    /* housekeeping: the event itself is stored */
  }
}

export function readEvent(env: NodeJS.ProcessEnv, id: string): OpenEvent {
  const f = join(openHome(env), `${id.replace(/[^A-Za-z0-9_-]/g, "")}.json`);
  if (!existsSync(f)) throw new DpekError(`no event '${id}' (it may be older than this machine's records; try 'dpek open --last')`);
  return JSON.parse(readFileSync(f, "utf8")) as OpenEvent;
}

export function lastEvent(env: NodeJS.ProcessEnv): OpenEvent {
  const d = openHome(env);
  const files = existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".json")) : [];
  if (!files.length) throw new DpekError("no watch events recorded yet (start one with 'dpek watch --pr N --notify')");
  const newest = files.map((f) => ({ f, t: statSync(join(d, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0].f;
  return JSON.parse(readFileSync(join(d, newest), "utf8")) as OpenEvent;
}

export interface EventRow {
  id: string;
  /** ISO time of the event */
  at: string;
  epoch: number;
  message: string;
  repo: string;
  client?: Client;
  session?: string;
  /** what the notification's Open button runs (with its code; an event of an older version: the old link, which is refused) */
  url: string;
}

/** The recorded watch events (`watch --pr` and `watch --mine`), newest first. */
export function listEvents(env: NodeJS.ProcessEnv, o: { limit?: number; sinceMs?: number; now?: number } = {}): EventRow[] {
  const d = openHome(env);
  if (!existsSync(d)) return [];
  const cutoff = o.sinceMs !== undefined ? (o.now ?? Date.now()) - o.sinceMs : undefined;
  const rows: EventRow[] = [];
  let files = readdirSync(d).filter((x) => x.endsWith(".json"));
  // the bar asks for the newest few at every refresh: only the newest files are read (a few spare for a broken one)
  const want = o.limit !== undefined && cutoff === undefined ? 2 * o.limit + 10 : undefined;
  if (want !== undefined && files.length > want) {
    const time = (f: string) => {
      try {
        return statSync(join(d, f)).mtimeMs;
      } catch {
        return 0;
      }
    };
    files = files.map((f) => ({ f, t: time(f) })).sort((a, b) => b.t - a.t).slice(0, want).map((x) => x.f);
  }
  for (const f of files) {
    try {
      const ev = JSON.parse(readFileSync(join(d, f), "utf8")) as OpenEvent;
      if (!ev?.id || typeof ev.at !== "number") continue;
      if (cutoff !== undefined && ev.at < cutoff) continue;
      rows.push({ id: ev.id, at: new Date(ev.at).toISOString(), epoch: ev.at, message: ev.message, repo: ev.repo, client: ev.client, session: ev.session, url: ev.code ? actUrl(ev, "open") : eventUrl(ev.id) });
    } catch {
      /* a half written file */
    }
  }
  rows.sort((a, b) => b.epoch - a.epoch);
  return o.limit !== undefined ? rows.slice(0, o.limit) : rows;
}

/** The link of an event before 2.0.68 (no code): only listed for old events; clicked, it is refused. */
export const eventUrl = (id: string) => `dpek://open?event=${encodeURIComponent(id)}`;

/** The link behind a toast's button: the event, the action and the event's code. */
export const actUrl = (ev: Pick<OpenEvent, "id" | "code">, verb: Verb): string => `dpek://act?event=${encodeURIComponent(ev.id)}&do=${verb}&n=${ev.code?.n ?? ""}`;

/** An act link taken apart, only when it is exactly event, do and n in that order and nothing else; else undefined. */
export function parseAct(url: string): { event: string; verb: string; code: string } | undefined {
  const m = /^dpek:\/\/act\?event=([A-Za-z0-9_-]{1,100})&do=([a-z0-9]{1,12})&n=([0-9a-f]{32})$/.exec(url);
  return m ? { event: m[1], verb: m[2], code: m[3] } : undefined;
}

/** `dpek open --url <old link>`: the event id of a dpek://open link (kept for the message that refuses it). */
export function eventFromUrl(url: string): string {
  let id: string | null = null;
  try {
    id = new URL(url).searchParams.get("event");
  } catch {
    /* handled below */
  }
  if (!id) throw new DpekError(`'${url}' is not a dpek://open?event=<id> link`);
  return id;
}

// ---- the toast of an event ----------------------------------------------------------------------

/** The toast of an event: its level, title, buttons with the event's code, and right-click Stil 1 uur and Later. */
export function toastOf(ev: OpenEvent): ToastSpec {
  const kind = ev.kind ?? "info";
  const verbs = ev.verbs ?? BASE_VERBS;
  const can = (v: Verb) => !!ev.code && verbs.includes(v) && !ev.code.used.includes(v);
  const act = (label: string, v: Verb) => (can(v) ? [{ label, url: actUrl(ev, v) }] : []);
  const web = (label: string, url?: string) => (url && /^https:\/\//.test(url) ? [{ label, url }] : []);
  const open = ev.openLabel ?? "Open";
  let buttons: ToastButton[];
  if (kind === "agent") {
    const answers = (ev.ask?.choices ?? []).slice(0, 3).flatMap((c, i) => act(`${i + 1} · ${c}`, `answer${i + 1}` as Verb));
    buttons = answers.length ? [...answers, ...act(open, "open")] : [...act(open, "open"), ...act("Later", "later")];
  } else if (kind === "build" || kind === "run-failed") buttons = [...act(open, "open"), ...act("Herstart", "rerun"), ...act("Logs", "logs")];
  else if (kind === "policy") buttons = [...act("Opnieuw in de rij", "requeue"), ...web("Open PR", ev.prUrl)];
  else if (kind === "review") buttons = [...web("Open PR", ev.prUrl), ...act(open, "open")];
  else buttons = [...act(open, "open"), ...web("Open PR", ev.prUrl)];
  const menu = [...act("Stil 1 uur", "quiet"), ...(buttons.some((b) => b.label === "Later") ? [] : act("Later", "later"))];
  const level = ev.level ?? KIND_LEVEL[kind] ?? 2;
  return {
    level,
    title: ev.title ?? KIND_TITLE[kind] ?? "dpek",
    what: ev.message,
    where: ev.where,
    launch: can("open") ? actUrl(ev, "open") : undefined,
    buttons,
    menu,
    tag: ev.tag,
    group: ev.group,
    expiresMin: Math.max(1, Math.round(((ev.code?.until ?? ev.at + CODE_MS) - ev.at) / 60_000)),
  };
}

// ---- launch plan -----------------------------------------------------------------------------

const posix = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const ps = psQuote;

/**
 * The client's own "continue this session" command with the first message. `agentFlag`: the opencode chat takes `--agent` (1.x); the
 * 2.0 preview does not (it stops with "Unrecognized flag"), so there the session keeps its own agent and a new one gets the default.
 * An empty prompt opens the chat without sending anything (an agent that waits: the user answers there himself).
 */
export function resumeArgs(ev: OpenEvent, agentFlag = true): string[] | undefined {
  const say = ev.prompt ? [ev.prompt] : [];
  switch (ev.client) {
    case "opencode":
      // Without a session id there is no way to know which session is ours: --continue picks the newest session of ANY project
      // (proven live: Fix opened another story's session), so a new session in the repository starts with the prompt instead.
      return ["opencode", ...(ev.session ? ["--session", ev.session] : []), ...(ev.agent && agentFlag ? ["--agent", ev.agent] : []), ...(ev.prompt ? ["--prompt", ev.prompt] : [])];
    case "codex":
      return ev.session ? ["codex", "resume", ev.session, ...say] : ["codex", "resume", "--last", ...say];
    case "claude":
      return ev.session ? ["claude", "--resume", ev.session, ...(ev.agent ? ["--agent", ev.agent] : []), ...say] : ["claude", "--continue", ...(ev.agent ? ["--agent", ev.agent] : []), ...say];
    default:
      return undefined;
  }
}

export interface LaunchPlan {
  cmd: string;
  args: string[];
  /** The same thing as one line a person can paste, used when nothing can be launched. */
  text: string;
  shell?: boolean;
}

export function planOpen(ev: OpenEvent, platform: NodeJS.Platform, hasWindowsTerminal = false, agentFlag = true): LaunchPlan {
  const resume = resumeArgs(ev, agentFlag);
  if (!resume) {
    // Copilot (or an unknown client): the editor in the repository; the chat is there.
    return { cmd: "code", args: [ev.repo], text: `code ${posix(ev.repo)}`, shell: platform === "win32" };
  }
  return planTerminal(ev.repo, resume, platform, hasWindowsTerminal);
}

/** A terminal in `dir` that runs `words` (each one quoted, never a shell line of its own) and stays open. */
export function planTerminal(dir: string, words: string[], platform: NodeJS.Platform, hasWindowsTerminal = false): LaunchPlan {
  if (platform === "win32") {
    const line = `& ${words.map(ps).join(" ")}`;
    const text = `cd ${ps(dir)}; ${words.map(ps).join(" ")}`;
    if (hasWindowsTerminal) return { cmd: "wt.exe", args: ["-d", dir, "powershell.exe", "-NoExit", "-Command", line], text };
    return { cmd: "cmd.exe", args: ["/c", "start", "", "/D", dir, "powershell.exe", "-NoExit", "-Command", line], text };
  }
  const line = words.map(posix).join(" ");
  const text = `cd ${posix(dir)} && ${line}`;
  if (platform === "darwin") {
    const script = `tell application "Terminal" to do script "${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    return { cmd: "osascript", args: ["-e", script, "-e", 'tell application "Terminal" to activate'], text };
  }
  return { cmd: "x-terminal-emulator", args: ["-e", "bash", "-lc", `${text}; exec bash`], text };
}

export type Launcher = (plan: LaunchPlan) => boolean;

/** Starts the plan detached; false when the program is not there (the caller prints plan.text instead). */
export const launch: Launcher = (plan) => {
  try {
    const child = spawn(plan.cmd, plan.args, { detached: true, stdio: "ignore", shell: plan.shell, windowsHide: false });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
};

export const hasWindowsTerminal = (): boolean => process.platform === "win32" && spawnSync("where", ["wt.exe"], { stdio: "ignore" }).status === 0;

export interface OpenOpts {
  event?: string;
  last?: boolean;
  url?: string;
  print?: boolean;
}

/** A dpek command run for a toast's button, in the event's folder: its exit code and what it printed. */
export type DpekRunner = (argv: string[], cwd: string) => Promise<{ code: number; out: string }>;

/** What a click needs besides the event: swapped in tests (no terminal, no toast, no command, no opencode). */
export interface ActDeps {
  notifier?: Notifier;
  run?: DpekRunner;
  /** the agent status file of a folder, as the opencode plugin keeps it */
  agentStatus?: (folder: string) => { state?: string; session?: string; waitingFor?: string; question?: { text?: string; kind?: string } } | undefined;
}

export async function openEvent(ctx: Ctx, o: OpenOpts, launcher: Launcher = launch, platform: NodeJS.Platform = process.platform, wt?: boolean, deps: ActDeps = {}): Promise<string> {
  if (o.url !== undefined) return actOnLink(ctx, o.url, { launcher, platform, wt, deps, print: o.print });
  const ev = o.event ? readEvent(ctx.env, o.event) : o.last ? lastEvent(ctx.env) : undefined;
  if (!ev) throw new DpekError("usage: dpek open --event <id> | --last | --url dpek://act?event=<id>&do=<action>&n=<code> [--print]");
  return openChat(ctx, ev, launcher, platform, wt, o.print);
}

function openChat(ctx: Ctx, ev: OpenEvent, launcher: Launcher, platform: NodeJS.Platform, wt: boolean | undefined, print?: boolean): string {
  // `where wt.exe` is a process: only asked when a terminal is really started on Windows (not for --print or the quiet button)
  const plan = planOpen(ev, platform, wt ?? (platform === "win32" && !print && hasWindowsTerminal()), ev.client === "opencode" && ev.agent ? opencodeTakesAgentFlag(ctx.env) : true);
  if (print) return plan.text;
  if (launcher(plan)) return `opened ${ev.client ?? "VS Code"} in ${ev.repo}: ${ev.message}`;
  return `could not launch a terminal here; run: ${plan.text}`;
}

// ---- the click path: dpek://act?event=<id>&do=<verb>&n=<code> ------------------------------------------

/** Where an activation is written down: the events log of the event's repository, else the user's own (dpek home). */
function logActivation(env: NodeJS.ProcessEnv, at: number, ev: OpenEvent | undefined, message: string): void {
  try {
    if (ev?.repo && existsSync(join(ev.repo, ".git"))) return void logEvent(ev.repo, at, "open/act", message);
  } catch {
    /* the user's own log below */
  }
  try {
    const f = join(dirname(openHome(env)), "events.log");
    mkdirSync(dirname(f), { recursive: true });
    appendFileSync(f, `${new Date(at).toISOString()}\topen/act\t${message}\n`, "utf8");
  } catch {
    /* the refusal itself still stands */
  }
}

/** A link as it may go into a log: printable, short, and without a code. */
const linkForLog = (url: string): string => url.replace(/[^\x20-\x7e]/g, "?").replace(/([?&]n=)[^&]*/g, "$1…").slice(0, 120);

const sameCode = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The only entrance of a click on a toast (the dpek:// handler runs `dpek open --url "%1"`; any web page or mail can call it
 * too). Refused, with a line in the events log: an old link without a code, a link that is not exactly act?event&do&n, an
 * unknown event, a wrong, expired or used code, a verb not on the fixed list or not for this event. Everything it acts on
 * (run, PR, folder, question) is read from the event file dpek wrote; nothing of the link reaches a shell or a prompt.
 */
async function actOnLink(ctx: Ctx, url: string, o: { launcher: Launcher; platform: NodeJS.Platform; wt?: boolean; deps: ActDeps; print?: boolean }): Promise<string> {
  const now = (ctx.now ?? Date.now)();
  const refuse = (why: string, ev?: OpenEvent): never => {
    logActivation(ctx.env, now, ev, `refused ${linkForLog(url)}: ${why}`);
    throw new DpekError(`dpek: refused: ${why}`);
  };
  if (/^dpek:\/\/(open|quiet)\b/i.test(url)) refuse("a notification of an older dpek without a code; open it with 'dpek watch events' and 'dpek open --event <id>'");
  const p = parseAct(url) ?? refuse("not a dpek://act?event=<id>&do=<action>&n=<code> link");
  if (!(VERBS as readonly string[]).includes(p.verb)) refuse(`unknown action '${p.verb}'`);
  const verb = p.verb as Verb;
  let ev: OpenEvent;
  try {
    ev = readEvent(ctx.env, p.event);
  } catch {
    return refuse(`unknown event '${p.event}'`);
  }
  if (!ev.code) refuse("this event has no code (made by an older dpek)", ev);
  if (!sameCode(ev.code!.n, p.code)) refuse("wrong code", ev);
  if (now > ev.code!.until) refuse("the code expired (a toast is valid 24 hours)", ev);
  if (!(ev.verbs ?? BASE_VERBS).includes(verb)) refuse(`'${verb}' is not an action of this event`, ev);
  if (ev.code!.used.includes(verb)) refuse(`'${verb}' was used already`, ev);
  // one use per action, claimed atomically before it is done, so a second click (or a replay) at the same moment finds it used
  if (!claimUse(ctx.env, ev, verb, now)) refuse(`'${verb}' was used already`, ev);
  ev.code!.used.push(verb);
  writeEventFile(ctx.env, ev);
  logActivation(ctx.env, now, ev, `${verb} on event ${ev.id}`);
  return doVerb(ctx, ev, verb, now, o);
}

async function doVerb(ctx: Ctx, ev: OpenEvent, verb: Verb, now: number, o: { launcher: Launcher; platform: NodeJS.Platform; wt?: boolean; deps: ActDeps; print?: boolean }): Promise<string> {
  const run = o.deps.run ?? runDpek(ctx);
  if (verb === "open") return openChat(ctx, ev, o.launcher, o.platform, o.wt, o.print);
  if (verb === "quiet") {
    setQuiet(ctx.env, now + QUIET_MS);
    return `quiet until ${new Date(now + QUIET_MS).toISOString().slice(0, 16).replace("T", " ")}`;
  }
  if (verb === "later") {
    laterAdd(ctx.env, ev.id, now + LATER_MS);
    return `event ${ev.id} comes again at ${new Date(now + LATER_MS).toISOString().slice(11, 16)}`;
  }
  if (verb === "logs") {
    if (!ev.run || !Number.isInteger(ev.run.id)) throw new DpekError(`event ${ev.id} has no run`);
    const plan = planTerminal(ev.repo, ["dpek", "pipeline", "logs", "--run", String(ev.run.id), "--failed"], o.platform, o.wt ?? (o.platform === "win32" && hasWindowsTerminal()));
    return o.launcher(plan) ? `opened the failed logs of run ${ev.run.id}` : `could not launch a terminal here; run: ${plan.text}`;
  }
  if (verb === "rerun") {
    if (!ev.run || !Number.isInteger(ev.run.id)) throw new DpekError(`event ${ev.id} has no run`);
    return confirmAfter(ctx, ev, o.deps, await run(["pipeline", "run-again", "--run", String(ev.run.id)], ev.repo), "Herstart gestart");
  }
  if (verb === "requeue") {
    if (!ev.prUrl || !/^https:\/\//.test(ev.prUrl)) throw new DpekError(`event ${ev.id} has no pull request`);
    return confirmAfter(ctx, ev, o.deps, await run(["pr", "requeue", "--pr", ev.prUrl], ev.repo), "Opnieuw in de rij gezet");
  }
  return answer(ctx, ev, Number(verb.slice("answer".length)), o.deps, run);
}

/**
 * "1 · <keuze>" of an agent that waits: answered only while the status file still shows the same chat waiting for the same
 * question (an answer typed in the chat, or a new question, makes the toast stale); never an approval of a permission.
 */
async function answer(ctx: Ctx, ev: OpenEvent, n: number, deps: ActDeps, run: DpekRunner): Promise<string> {
  const ask = ev.ask;
  if (!ask || n < 1 || n > ask.choices.length) throw new DpekError(`event ${ev.id} has no choice ${n}`);
  const st = (deps.agentStatus ?? readAgentStatus(ctx.env))(ask.folder);
  const same = st?.state === "waiting" && st.waitingFor === "input" && st.session === ask.session && st.question?.text === ask.text && (st.question?.kind ?? "question") === "question";
  if (!same) {
    await confirm(ctx, ev, deps, "Vraag is al veranderd", "Open de chat om te zien wat de agent nu vraagt");
    return "the question changed since the toast; open the chat";
  }
  return confirmAfter(ctx, ev, deps, await run(["session", "answer", "--folder", ask.folder, "--choice", String(n)], ask.folder), `Antwoord ${n} verstuurd`);
}

/** The confirmation toast of a direct action: it replaces the toast it came from (same tag). */
async function confirmAfter(ctx: Ctx, ev: OpenEvent, deps: ActDeps, r: { code: number; out: string }, ok: string): Promise<string> {
  const why = r.out.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? `exit ${r.code}`;
  await confirm(ctx, ev, deps, r.code === 0 ? ok : `Mislukt: ${why}`, ev.message);
  return r.code === 0 ? `${ok}: ${why}` : `failed: ${why}`;
}

async function confirm(ctx: Ctx, ev: OpenEvent, deps: ActDeps, title: string, what: string): Promise<void> {
  try {
    const notifier = deps.notifier ?? (await import("./watch.js")).osNotify;
    const t = toastOf(ev);
    await notifier(title, what, undefined, { ...t, level: 2, title, what, buttons: t.launch ? [{ label: ev.openLabel ?? "Open", url: t.launch }] : [], menu: [] });
  } catch {
    /* the action itself is done; the log says so */
  }
}

/** A dpek command in-process, as if typed in the event's folder: its own checks (never-touch, sign-in) apply. */
const runDpek =
  (ctx: Ctx): DpekRunner =>
  async (argv, cwd) => {
    const lines: string[] = [];
    const { main } = await import("../router.js");
    const code = await main(argv, { ...ctx, cwd, out: (l) => lines.push(l), err: (l) => lines.push(l) });
    return { code, out: lines.join("\n") };
  };

const readAgentStatus = (env: NodeJS.ProcessEnv) => (folder: string) => {
  try {
    return JSON.parse(readFileSync(join(configHome(env), "sessions", `${folderKey(folder)}.agent.json`), "utf8").replace(/^﻿/, ""));
  } catch {
    return undefined;
  }
};

// ---- "Later": the same toast again after 30 minutes ------------------------------------------------------

/** Event id -> when its toast comes again; next to the events, not among them (every .json there is an event). */
const laterFile = (env: NodeJS.ProcessEnv) => join(dirname(openHome(env)), "events-later.json");

function readLater(env: NodeJS.ProcessEnv): Record<string, number> {
  try {
    return JSON.parse(readFileSync(laterFile(env), "utf8")) as Record<string, number>;
  } catch {
    return {};
  }
}

function laterAdd(env: NodeJS.ProcessEnv, id: string, at: number): void {
  const all = readLater(env);
  all[id] = at;
  mkdirSync(dirname(laterFile(env)), { recursive: true });
  writeFileSync(laterFile(env), JSON.stringify(all), "utf8");
}

/**
 * The events whose "Later" is due (the --mine watcher asks at every poll), each with a fresh code: the toast that comes again
 * has all its buttons once more, and the old toast's links no longer work.
 */
export function takeDueLater(env: NodeJS.ProcessEnv, now: number): OpenEvent[] {
  const all = readLater(env);
  const due = Object.entries(all).filter(([, at]) => at <= now);
  if (!due.length) return [];
  const out: OpenEvent[] = [];
  for (const [id] of due) {
    delete all[id];
    try {
      const ev = { ...readEvent(env, id), code: newCode(now), at: now };
      delete ev.laterAt;
      writeEventFile(env, ev);
      out.push(ev);
    } catch {
      /* the event is gone: nothing to show again */
    }
  }
  writeFileSync(laterFile(env), JSON.stringify(all), "utf8");
  return out;
}

// ---- dpek:// protocol (Windows, per user, no admin) --------------------------------------------

export function protocolCommands(node: string, cli: string): string[][] {
  const k = "HKCU\\Software\\Classes\\dpek";
  return [
    ["add", k, "/ve", "/d", "URL:dpek", "/f"],
    ["add", k, "/v", "URL Protocol", "/d", "", "/f"],
    ["add", `${k}\\shell\\open\\command`, "/ve", "/d", `conhost.exe --headless "${node}" "${cli}" open --url "%1"`, "/f"],
  ];
}

/**
 * Registers dpek:// under HKCU on first use (Windows only; other systems print the command instead), and the dpek identity
 * the toasts show under (toast.ts ensureAumid).
 */
export function ensureProtocol(platform: NodeJS.Platform = process.platform, node = process.execPath, cli = process.argv[1], reg: RegRun = defaultReg): boolean {
  if (platform !== "win32") return false;
  let icon: string | undefined;
  try {
    icon = dpekIcon(packRoot());
  } catch {
    icon = undefined;
  }
  ensureAumid(platform, reg, icon);
  const cur = reg(["query", "HKCU\\Software\\Classes\\dpek\\shell\\open\\command", "/ve"]);
  if (cur.status === 0 && cur.stdout?.includes(cli) && cur.stdout.includes("--headless")) return true;
  return protocolCommands(node, cli).every((a) => reg(a).status === 0);
}

const defaultReg: RegRun = (args) => spawnSync("reg", args, { encoding: "utf8" }) as { status: number | null; stdout?: string };

/** "Open this in VS Code": a VS Code window on the folder (an open one is reused), linked to this chat (`linkChatToWindow`). */
export { openLinkFile };

export function openInVscode(ctx: Ctx, o: { folder?: string; session?: string }, launcher: CodeLauncher = launchCode): string {
  let folder = o.folder ? resolve(ctx.cwd, o.folder) : undefined;
  if (!folder) {
    try {
      folder = resolve(repoRoot(ctx.cwd));
    } catch {
      folder = resolve(ctx.cwd);
    }
  }
  const session = linkChatToWindow(ctx, [folder], folder, o.session);
  if (!launcher(folder, "new", ctx.env)) return `VS Code could not be started (is \`code\` on the PATH?); open ${folder} yourself${session ? `, then run opencode --session ${session} in its terminal` : ""}`;
  return session
    ? o.session
      ? `VS Code opens ${folder}; its opencode terminal shows the chat ${session}.`
      : `VS Code opens ${folder}; its opencode terminal continues this chat (session ${session}). This terminal stays open: one chat, two screens.`
    : `VS Code opens ${folder}; no opencode chat is known for it, so its terminal starts a new one.`;
}

/**
 * "Zet deze folder in mijn Explorer", "voeg deze map toe aan dit venster": the folders join the VS Code window of this chat.
 * A set's window (its terminals carry DPEK_WORKSPACE): written into its workspace file, so they stay after a restart and
 * the window shows them at once; another window: `code --add`. The name shows the branch, as the set's own folders do.
 */
export function addToVscode(ctx: Ctx, folders: string[], run: (args: string[], env: NodeJS.ProcessEnv) => boolean = runCode, deps: AttachDeps = attachDeps, o: AttachOpts = {}): string {
  // "attach cdp_developers": a word that is no folder here is a project (repository) name
  const names = folders.filter((f) => !existsSync(resolve(ctx.cwd, f)));
  if (names.length) {
    const { dirs: found, lines } = projectFolders(ctx, names, deps, o);
    const rest = folders.filter((f) => !names.includes(f)).map((f) => resolve(ctx.cwd, f));
    const all = [...rest, ...found];
    if (!all.length) return lines.join("\n");
    return [...lines, addToVscode(ctx, all, run, deps)].join("\n");
  }
  const dirs = folders.map((f) => resolve(ctx.cwd, f));
  const ws = ctx.env.DPEK_WORKSPACE?.trim();
  if (ws && existsSync(ws)) {
    // read as VS Code does: a BOM, comments and trailing commas are allowed (jsonc keeps "//" inside strings)
    const json = JSON.parse(jsonc(readFileSync(ws, "utf8").replace(/^﻿/, ""))) as { folders?: { name?: string; path: string }[] };
    const list = (json.folders ??= []);
    const base = dirname(ws);
    const added: string[] = [];
    for (const d of dirs) {
      if (list.some((f) => resolve(base, f.path).toLowerCase() === d.toLowerCase())) continue;
      let branch = "";
      try {
        branch = currentBranch(d);
      } catch {
        branch = "";
      }
      const rel = relative(base, d);
      list.push({ name: branch ? `${basename(d)} (${branch})` : basename(d), path: (rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : d).replace(/\\/g, "/") });
      added.push(d);
    }
    if (added.length) writeFileSync(ws, `${JSON.stringify(json, null, 2)}\n`, "utf8");
    return added.length ? `in the Explorer of this window now (${basename(ws)}, kept after a restart): ${added.join(", ")}` : `already in this window: ${dirs.join(", ")}`;
  }
  if (!run(["--add", ...dirs], ctx.env)) return `VS Code could not be started (is \`code\` on the PATH?); add them yourself: File > Add Folder to Workspace: ${dirs.join(", ")}`;
  return `added to the VS Code window you used last (code --add): ${dirs.join(", ")}`;
}

/** How a project name becomes a folder; swapped in tests. */
export interface AttachDeps {
  inSet: (ctx: Ctx) => boolean;
  addToSet: (ctx: Ctx, names: string[]) => { repo: string; ok: boolean; branch: string; path?: string; note: string }[];
  clones: (ctx: Ctx, names: string[]) => { name: string; dir: string }[];
  /** in a set: the project's idle worktrees (open, on another branch, nothing in them); undefined when it is in the set already */
  candidates: (ctx: Ctx, name: string) => { repo: string; branch: string; idle: { path: string; branch?: string }[] } | undefined;
  adopt: (ctx: Ctx, name: string, worktree: string) => { repo: string; ok: boolean; branch: string; path?: string; note: string };
  /** outside a set: the clone's other worktrees, to name them */
  others: (dir: string) => { path: string; branch?: string }[];
}

const attachDeps: AttachDeps = {
  inSet: (ctx) => !!setHere(ctx.cwd, ctx.env),
  addToSet: (ctx, names) => addToSet(ctx, { repos: names }).repos,
  clones: (ctx, names) => resolveRepos(ctx, names),
  candidates: (ctx, name) => attachCandidates(ctx, name),
  adopt: (ctx, name, worktree) => adoptIntoSet(ctx, name, worktree),
  others: (dir) => {
    try {
      return listWorktrees(dir).filter((w) => !w.main).map((w) => ({ path: w.path, branch: w.branch }));
    } catch {
      return [];
    }
  },
};

/** `--reuse <folder>`: that open worktree joins the set; `--new`: a new worktree even when one is open. */
export interface AttachOpts {
  reuse?: string;
  fresh?: boolean;
}

/** One question for the user (exit 3, as for a worktree that exists): the agent asks it and runs the chosen command. */
export class AttachChoice extends DpekError {
  readonly exitCode = MISSING_SETTING_EXIT;
}

const q = (p: string) => (/\s/.test(p) ? `"${p}"` : p);

/**
 * Project names for `open vscode --add`. Inside a set the project joins the set on the set's branch: a worktree that is
 * open already and idle (another branch, nothing uncommitted or unpushed) is offered first, switched and attached with
 * --reuse; else a new worktree (as `dpek worktree add`). Outside a set it is the project's clone, and its other open
 * worktrees are named.
 */
function projectFolders(ctx: Ctx, names: string[], deps: AttachDeps, o: AttachOpts): { dirs: string[]; lines: string[] } {
  if (deps.inSet(ctx)) {
    if (o.reuse) {
      if (names.length !== 1) throw new DpekError("--reuse <folder> goes with one project: dpek open vscode --add <project> --reuse <folder>");
      const r = deps.adopt(ctx, names[0], o.reuse);
      if (!r.ok) throw new DpekError(`${r.repo}: not attached: ${r.note}. A new worktree instead: dpek open vscode --add ${names[0]} --new`);
      return { dirs: r.path ? [r.path] : [], lines: [`${r.repo}: in this set on ${r.branch} (${r.note})`] };
    }
    if (!o.fresh) {
      const open = names.map((n) => ({ n, c: deps.candidates(ctx, n) })).filter((x) => x.c && x.c.idle.length);
      if (open.length) {
        const rows = open.flatMap(({ n, c }) => [
          `${c!.repo} has ${c!.idle.length === 1 ? "a worktree" : `${c!.idle.length} worktrees`} open that ${c!.idle.length === 1 ? "is" : "are"} not in use (nothing uncommitted or unpushed):`,
          ...c!.idle.map((w) => `  - switch ${q(w.path)} (on ${w.branch ?? "a detached head"}) to ${c!.branch} and attach it: dpek open vscode --add ${q(n)} --reuse ${q(w.path)}`),
          `  - a new worktree in this set instead: dpek open vscode --add ${q(n)} --new`,
        ]);
        throw new AttachChoice(["Ask the user which one (one question), then run the chosen command; nothing was changed yet.", ...rows].join("\n"));
      }
    }
    const res = deps.addToSet(ctx, names);
    return {
      dirs: res.filter((r) => r.ok && r.path).map((r) => r.path!),
      lines: res.map((r) => (r.ok ? `${r.repo}: in this set on ${r.branch} (${r.note})` : `${r.repo}: not added: ${r.note}; try: dpek worktree add --repos ${r.repo}`)),
    };
  }
  let found: { name: string; dir: string }[];
  try {
    found = deps.clones(ctx, names);
  } catch (e) {
    throw new DpekError(`not found: ${names.join(", ")} is no folder here and no project found on this PC (${(e as Error).message.split("\n")[0]}). Pass the folder: dpek open vscode --add <path>`);
  }
  const lines = found.flatMap((f) => {
    const others = deps.others(f.dir);
    return [
      `${f.name}: the clone ${f.dir}${others.length ? ` (also open: ${others.map((w) => `${w.path} on ${w.branch ?? "a detached head"}`).join(", ")}; that one instead: dpek open vscode --add <its folder>)` : ""}`,
    ];
  });
  return { dirs: found.map((f) => f.dir), lines };
}

/** "Open deze twee": one new VS Code window with all of them (a window per folder only when asked). */
export function openManyInVscode(ctx: Ctx, folders: string[], run: (args: string[], env: NodeJS.ProcessEnv) => boolean = runCode): string {
  const dirs = folders.map((f) => resolve(ctx.cwd, f));
  const missing = dirs.filter((d) => !existsSync(d));
  if (missing.length) throw new DpekError(`not found: ${missing.join(", ")}`);
  if (!run(["-n", ...dirs], ctx.env)) return `VS Code could not be started (is \`code\` on the PATH?); open them yourself: ${dirs.join(", ")}`;
  return `VS Code opens one new window with ${dirs.length} folder(s): ${dirs.join(", ")}`;
}
