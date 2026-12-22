// `dpek hooks install|remove|status [--client claude,codex,copilot] [--project] [--dry-run]`: dpek's hooks in the agent
// clients (what they run: `dpek hook`, commands/hook.ts). opencode needs none: its dpek plugins do the same.
//   Claude Code  ~/.claude/settings.json (--project: .claude/settings.json): Stop, SessionStart, PostToolUse (asyncRewake)
//   Codex        ~/.codex/hooks.json     (--project: .codex/hooks.json):     Stop, SessionStart
//   Copilot      ~/.copilot/hooks/dpek.json (--project: .github/hooks/dpek.json): agentStop, sessionStart
//   Personal installs also observe UserPromptSubmit (Copilot: userPromptSubmitted).
// The user's own hooks stay: dpek's are the ones whose command starts with "dpek hook ". A file with comments or that is
// no JSON object is not touched (the line says so).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { trace } from "../lib/trace.js";
import { DpekError } from "../lib/errors.js";

type Client = "claude" | "codex" | "copilot";
const ALL: Client[] = ["claude", "codex", "copilot"];
export const HOOKS_USAGE = "usage: dpek hooks install|remove|status [--client claude,codex,copilot] [--project] [--dry-run]";
const OURS = /^dpek hook (?:start|stop|prompt|watch) --client (?:claude|codex|copilot)$/;
const cmd = (event: string, client: Client) => `dpek hook ${event} --client ${client}`;

/** Where the hooks of one client go. */
export function hooksFile(client: Client, ctx: Ctx, project?: string): string {
  const home = ctx.env.HOME || ctx.env.USERPROFILE || homedir();
  if (client === "claude") return project ? join(project, ".claude", "settings.json") : join(ctx.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json");
  if (client === "codex") return project ? join(project, ".codex", "hooks.json") : join(ctx.env.CODEX_HOME || join(home, ".codex"), "hooks.json");
  return project ? join(project, ".github", "hooks", "dpek.json") : join(ctx.env.COPILOT_HOME || join(home, ".copilot"), "hooks", "dpek.json");
}

type Group = { matcher?: string; hooks: Record<string, unknown>[] };

/** dpek's hook groups per event, in the client's own format. */
export function ourHooks(client: Client, personal = true): Record<string, Group[]> {
  const prompt: Record<string, Group[]> = personal ? {
    UserPromptSubmit: [{ hooks: [{ type: "command", command: cmd("prompt", client), ...(client === "codex" ? { commandWindows: cmd("prompt", client) } : {}), timeout: 5 }] }],
  } : {};
  if (client === "claude")
    return {
      ...prompt,
      Stop: [{ hooks: [{ type: "command", command: cmd("stop", client), timeout: 120 }] }],
      SessionStart: [{ matcher: "startup|resume|compact|clear", hooks: [{ type: "command", command: cmd("start", client), timeout: 30 }] }],
      // after a push, a new PR or a pipeline run: a background wait that wakes the chat with the outcome (exit 2)
      PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", if: "Bash(dpek *)", command: cmd("watch", client), asyncRewake: true, timeout: 5700 }] }],
    };
  return {
    ...prompt,
    Stop: [{ hooks: [{ type: "command", command: cmd("stop", client), commandWindows: cmd("stop", client), timeout: 120 }] }],
    SessionStart: [{ matcher: "startup|resume|compact|clear", hooks: [{ type: "command", command: cmd("start", client), commandWindows: cmd("start", client), timeout: 30 }] }],
  };
}

/** Copilot uses flat command lists instead of nested groups. */
export const copilotFile = (personal = true) => ({
  version: 1,
  hooks: {
    agentStop: [{ type: "command", bash: cmd("stop", "copilot"), powershell: cmd("stop", "copilot"), timeoutSec: 120 }],
    sessionStart: [{ type: "command", bash: cmd("start", "copilot"), powershell: cmd("start", "copilot"), timeoutSec: 30 }],
    ...(personal ? { userPromptSubmitted: [{ type: "command", bash: cmd("prompt", "copilot"), powershell: cmd("prompt", "copilot"), timeoutSec: 5 }] } : {}),
  },
});

function readJson(file: string): Record<string, any> {
  if (!existsSync(file)) return {};
  const text = readFileSync(file, "utf8").replace(/^﻿/, "");
  if (!text.trim()) return {};
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new DpekError(`${file} is no plain JSON (comments?): not changed; add dpek's hooks by hand, see dpek hooks status`);
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new DpekError(`${file} holds no JSON object: not changed`);
  return v as Record<string, any>;
}

const ownCommand = (h: Record<string, unknown>) => {
  const commands = [h?.command, h?.commandWindows, h?.bash, h?.powershell].filter((c) => c !== undefined);
  return commands.length > 0 && commands.every((c) => OURS.test(String(c)));
};
const isOurs = (g: Group) => Array.isArray(g?.hooks) && g.hooks.length > 0 && g.hooks.every(ownCommand);

function eventsOf(settings: Record<string, any>) {
  const events = settings.hooks ?? {};
  if (typeof events !== "object" || Array.isArray(events) || !Object.values(events).every(Array.isArray))
    throw new DpekError("unrecognised hook settings, left unchanged");
  return events;
}

/** Preserve any additions to Copilot's dpek.json when upgrading an existing installation. */
function updateCopilot(file: string, add: boolean, personal: boolean) {
  const settings = readJson(file);
  const hooks: Record<string, Record<string, unknown>[]> = { ...eventsOf(settings) };
  if (!add && !Object.values(hooks).some((rows) => rows.some(ownCommand))) return;
  for (const [event, rows] of Object.entries(hooks)) {
    hooks[event] = rows.filter((row) => !ownCommand(row));
    if (!hooks[event].length) delete hooks[event];
  }
  if (add) {
    const ours = copilotFile(personal);
    for (const [event, rows] of Object.entries(ours.hooks)) hooks[event] = [...(hooks[event] ?? []), ...rows];
    settings.version ??= ours.version;
    mkdirSync(dirname(file), { recursive: true });
  }
  if (Object.keys(hooks).length) settings.hooks = hooks;
  else delete settings.hooks;
  if (!add && Object.keys(settings).every((k) => k === "version")) rmSync(file, { force: true });
  else writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

/** The settings with dpek's groups taken out, and with them put in again when `add`; the user's own groups stay. */
export function merged(settings: Record<string, any>, ours: Record<string, Group[]>, add: boolean): Record<string, any> {
  const hooks: Record<string, Group[]> = { ...eventsOf(settings) };
  for (const [event, groups] of Object.entries(hooks)) hooks[event] = groups.filter((g) => !isOurs(g))
    .map((g) => Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter((h) => !ownCommand(h)) } : g);
  if (add) for (const [event, groups] of Object.entries(ours)) hooks[event] = [...(hooks[event] ?? []), ...groups];
  for (const event of Object.keys(hooks)) if (!hooks[event].length) delete hooks[event];
  const { hooks: _old, ...rest } = settings;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

function installed(client: Client, file: string): boolean {
  if (!existsSync(file)) return false;
  try {
    const s = readJson(file);
    if (client === "copilot") return JSON.stringify(s).includes("dpek hook stop");
    return Object.values((s.hooks ?? {}) as Record<string, Group[]>).some((gs) => (gs ?? []).some(isOurs));
  } catch {
    return false;
  }
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const p = parse(rest, { client: { type: "string" }, project: { type: "boolean" }, "dry-run": { type: "boolean" } });
  const v = p.values as { client?: string; project?: boolean; "dry-run"?: boolean };
  if (!["install", "remove", "status"].includes(sub ?? "")) throw new DpekError(HOOKS_USAGE);
  const clients = (v.client ? v.client.split(",").map((c) => c.trim().toLowerCase()) : ALL) as Client[];
  const bad = clients.filter((c) => !ALL.includes(c));
  if (bad.length) throw new DpekError(`--client: claude, codex or copilot (not ${bad.join(", ")}); opencode needs no hooks: its dpek plugins do the same`);
  let project: string | undefined;
  if (v.project) project = (await import("../lib/git.js")).repoRoot(ctx.cwd);
  const lines: string[] = [];
  for (const client of clients) {
    const file = hooksFile(client, ctx, project);
    if (sub === "status") {
      lines.push(`${client}: ${installed(client, file) ? "on" : "off"} (${file})`);
      continue;
    }
    const add = sub === "install";
    if (v["dry-run"] || trace.dryRun) {
      lines.push(`dry-run: would ${add ? "write dpek's hooks to" : "take dpek's hooks out of"} ${file}`);
      continue;
    }
    if (client === "copilot") {
      updateCopilot(file, add, !project);
    } else {
      const next = merged(readJson(file), ourHooks(client, !project), add);
      if (!add && !existsSync(file)) {
        lines.push(`${client}: no hooks file (${file})`);
        continue;
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    }
    lines.push(`${client}: dpek's hooks ${add ? "on" : "off"} (${file})`);
  }
  if (sub === "install" && !v["dry-run"])
    lines.push(
      "what they do: the turn goes on while the goal of the folder is not reached (dpek goal check); a new chat starts with where the work stands; Claude Code also wakes the chat when the pipeline of a push is done. Off for one shell: DPEK_HOOKS=off; off for good: dpek hooks remove",
      ...(!project ? ["New prompts can suggest personal preferences on this PC. Manage with dpek prefs profile or disable learning with dpek prefs mode off."] : []),
      ...(clients.includes("codex") ? ["codex: confirm the new hooks once in Codex (/hooks): it runs hooks of a file it has not trusted yet only after that"] : []),
    );
  ctx.out(lines.join("\n"));
}
