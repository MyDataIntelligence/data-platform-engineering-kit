// dpek (opencode 2.0): after `dpek pr create`, `dpek commit ... --push` or `dpek pipeline run` in a chat of this folder,
// one `dpek hook watch` waits in the background for the branch's pipeline (it starts after a minute, so the push and the
// build are there, and waits at most 90 minutes). When it has something to say (exit 2), the active chat gets a passive
// notification. Closing the pipe stops the watcher at the end of the turn. One process per push, none otherwise; the CLI keeps
// one watcher per checkout and branch.
// A new chat of this folder, and one that was just summarised (compaction), gets where the work stands and the open criteria
// of its goal (`dpek hook start`, local files only) as a message that starts no model call: no "waar was ik" round trip.
// Not for a subagent's chat. Off: DPEK_HOOKS=off.
import { spawn } from "./lib/hidden-process.js";
import { existsSync } from "node:fs";
import { configHome } from "./lib/observations.mjs";
import { join, resolve } from "node:path";
import { watched } from "./lib/watch-command.mjs";

export { watched };

const same = (a, b) => {
  const n = (p) => {
    const path = resolve(String(p));
    return process.platform === "win32" ? path.toLowerCase() : path;
  };
  try {
    return n(a) === n(b);
  } catch {
    return false;
  }
};

/** One `dpek hook watch`; `done(code, text)` when it ends. A missing dpek is not an error here. */
export function startWatch(directory, kind, done, run = spawn, sessionID) {
  try {
    const stopped = () => sessionID && existsSync(join(configHome(process.env), "sessions", "handed-off-" + sessionID + ".json"));
    if (stopped()) return;
    const child = run("dpek", ["hook", "watch", "--client", "opencode", "--command", `"${kind}"`, "--delay", "60"], { cwd: directory, env: { ...process.env, DPEK_WATCH_SESSION: sessionID }, shell: true, windowsHide: true, stdio: [sessionID ? "pipe" : "ignore", "pipe", "pipe"] });
    let text = "";
    child.stdout && child.stdout.on("data", (d) => (text += d));
    child.stderr && child.stderr.on("data", (d) => (text += d));
    child.on("error", () => {});
    child.stdin?.on("error", () => {});
    child.on("close", (code) => stopped() ? done(0, "") : done(code, text.trim()));
    return child;
  } catch {
    return undefined;
  }
}

/** One `dpek hook start`: where the work stands, as text; `done(text)` when it ends (nothing: no text). */
export function startContext(directory, done, run = spawn) {
  try {
    const child = run("dpek", ["hook", "start", "--client", "opencode"], { cwd: directory, shell: true, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    let text = "";
    child.stdout && child.stdout.on("data", (d) => (text += d));
    child.on("error", () => {});
    child.on("close", (code) => code === 0 && text.trim() && done(text.trim()));
    return child;
  } catch {
    return undefined;
  }
}

/** A chat of its own (no subagent's) that starts, or that was summarised: it gets where the work stands. */
export function contextWanted(event) {
  const data = (event && event.data) || {};
  if (!data.sessionID) return false;
  // New via the DPEK composer explicitly starts empty. A later compaction still restores its own context.
  if (event.type === "session.created") return !(data.parentID || data.info?.parentID || data.metadata?.dpekBlankChat === true || data.info?.metadata?.dpekBlankChat === true);
  return event.type === "session.compaction.ended";
}

/** What one event starts: a watcher for a call of this folder's chats that pushes, makes a PR or starts a pipeline. */
export function onWatchEvent(directory, sessions, event, start, env = process.env) {
  if (/^(off|0|false|no)$/i.test(env.DPEK_HOOKS || "")) return false;
  const data = (event && event.data) || {};
  const where = event && event.location && event.location.directory;
  if (where !== undefined) {
    if (!same(where, directory)) return false;
    if (data.sessionID) sessions.add(data.sessionID);
  } else if (!data.sessionID || !sessions.has(data.sessionID)) return false;
  if (contextWanted(event)) {
    start(data.sessionID, "context");
    return true;
  }
  if (!event || event.type !== "session.tool.called" || !data.sessionID) return false;
  const input = data.input;
  for (const dir of [input?.workdir, input?.cwd]) {
    if (dir !== undefined && (typeof dir !== "string" || !same(resolve(directory, dir), directory))) return false;
  }
  const kind = watched(input && (input.command || input.cmd));
  if (!kind) return false;
  start(data.sessionID, kind);
  return true;
}

// Own the pipe, not a PID. A server shutdown also closes it, including through dpek.cmd.
export function turnWatches(directory, notify, launch = startWatch) {
  const active = new Map();
  const close = (id) => {
    const child = active.get(id);
    active.delete(id);
    child?.stdin?.end();
  };
  return {
    start(id, kind) {
      if (active.has(id)) return;
      const child = launch(directory, kind, (code, text) => {
        if (active.get(id) !== child) return;
        active.delete(id);
        if (code === 2 && text) notify(id, text);
      }, spawn, id);
      if (child) active.set(id, child);
    },
    event(event) {
      if (/^session\.(execution\.(succeeded|interrupted|failed)|archived|deleted|idle)$/.test(event?.type))
        close(event.data?.sessionID);
    },
    dispose() { for (const id of active.keys()) close(id); },
  };
}

export default {
  id: "dpek-watch",
  setup: async (ctx) => {
    const directory = ctx && ctx.location && ctx.location.directory;
    if (!directory || !ctx.event || !ctx.session) return;
    const sessions = new Set();
    const watches = turnWatches(directory, (sessionID, text) =>
      void Promise.resolve(ctx.session.synthetic({ sessionID, text, description: "DPEK · pipeline", resume: false })).catch(() => {}));
    const say = (sessionID, text) => void Promise.resolve(ctx.session.synthetic && ctx.session.synthetic({ sessionID, text, description: "dpek: where the work stands", resume: false })).catch(() => {});
    const start = (sessionID, kind) =>
      kind === "context" ? startContext(directory, (text) => say(sessionID, text)) : watches.start(sessionID, kind);
    const events = ctx.event.subscribe();
    void (async () => {
      try {
        for await (const event of events) {
          try {
            watches.event(event);
            onWatchEvent(directory, sessions, event, start);
          } catch {
            // one event of an unexpected shape: the next ones still count
          }
        }
      } catch {
        // the event stream ended (the server stops)
      } finally {
        watches.dispose();
      }
    })();
  },
};
