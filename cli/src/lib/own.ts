// The user's own layer on the installed skills: what a wish already does on this PC. An addition to a skill, or a slash
// command of their own. It is part of what `dpek skills install` and every update write, so it works at once and survives a
// new version; it goes when the wish is done (the kit does it itself). Never installed into a repository. docs/wish.md
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import { CLIENTS } from "./clients.js";
import { DpekError } from "./errors.js";
import { packRoot } from "./pack.js";
import { readWishes, type Wish } from "./wish.js";

export interface Build {
  /** the skill that got an addition, and its text */
  skill?: string;
  /** the slash command that was made */
  command?: string;
  description?: string;
  text: string;
}
export const OWN_LIMITS = { skill: 800, command: 4000, perSkill: 2400 };

const built = (env: NodeJS.ProcessEnv): (Wish & { build: Build })[] => {
  try {
    return readWishes(env).wishes.filter((w): w is Wish & { build: Build } => w.status === "open" && !!w.build);
  } catch {
    return []; // dpek wish says that its list cannot be read; an install goes on
  }
};

/** Refuses what would break a skill or take over a command of dpek. */
export function checkBuild(env: NodeJS.ProcessEnv, id: number, b: Build): Build {
  const text = b.text.replace(/\r\n/g, "\n").trim();
  if (!text) throw new DpekError("the text is empty: what must the agent do?");
  if (!!b.skill === !!b.command) throw new DpekError("--skill <name> (an addition to a skill) or --command <name> (a new slash command), one of the two");
  if (b.skill) {
    if (!/^[a-z0-9-]+$/.test(b.skill) || !existsSync(join(packRoot(), "skills", b.skill, "SKILL.md"))) throw new DpekError(`dpek has no skill '${b.skill}'`);
    if (text.length > OWN_LIMITS.skill) throw new DpekError(`${text.length} characters, at most ${OWN_LIMITS.skill}: every chat that uses the skill reads it; make it shorter, or a --command`);
    const others = built(env).filter((w) => w.id !== id && w.build.skill === b.skill).reduce((n, w) => n + w.build.text.length, 0);
    if (others + text.length > OWN_LIMITS.perSkill) throw new DpekError(`the additions to ${b.skill} are ${others + text.length} characters together, at most ${OWN_LIMITS.perSkill}: have some of them put into the kit first (dpek wish export)`);
    if (/^(---|#{1,2} )/m.test(text)) throw new DpekError("no headings or --- in an addition to a skill: a few plain lines");
    return { skill: b.skill, text };
  }
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(b.command!)) throw new DpekError("a command name is 2 to 31 lower-case letters, digits and hyphens");
  if (existsSync(join(packRoot(), "commands", "opencode", `${b.command}.md`))) throw new DpekError(`/${b.command} is a command of dpek: take another name, or add to its skill (--skill)`);
  const taken = built(env).find((w) => w.id !== id && w.build.command === b.command);
  if (taken) throw new DpekError(`/${b.command} is made by wish ${taken.id} already`);
  if (!b.description?.trim()) throw new DpekError("--description: what does the command do, in one line?");
  if (text.length > OWN_LIMITS.command) throw new DpekError(`${text.length} characters, at most ${OWN_LIMITS.command}`);
  return { command: b.command, description: b.description.replace(/\s+/g, " ").trim(), text };
}

type Entry = { rel: string; content: string };

/** The skills of the pack with the user's additions at the end of each. */
export function withOwnSkills(entries: Entry[], env: NodeJS.ProcessEnv): Entry[] {
  const list = built(env).filter((w) => w.build.skill);
  if (!list.length) return entries;
  return entries.map((e) => {
    const mine = list.filter((w) => e.rel.replace(/\\/g, "/") === `${w.build.skill}/SKILL.md`);
    return mine.length ? { ...e, content: `${e.content.trimEnd()}\n\n## This user's own additions\nThey win over the text above.\n${mine.map((w) => `\n${w.build.text} (wish ${w.id})\n`).join("")}` } : e;
  });
}

/** The slash commands of the pack and the user's own, in the form of the client. */
export function withOwnCommands(entries: Entry[], source: "opencode" | "copilot", env: NodeJS.ProcessEnv): Entry[] {
  const own = built(env).filter((w) => w.build.command).map((w) => {
    const { command, description, text } = w.build;
    const head = stringify({ ...(source === "copilot" ? { mode: "agent" } : {}), description }, { lineWidth: 0 });
    return { rel: source === "copilot" ? `${command}.prompt.md` : `${command}.md`, content: `---\n${head}---\n${text}\n${source === "copilot" ? "\nInput: ${input:args:what it is about}" : "\nArguments: $ARGUMENTS"}\n` };
  });
  return [...entries, ...own.filter((o) => !entries.some((e) => e.rel === o.rel))];
}

/** Writes the own layer into every client that has dpek's skills; says where, and which file was left because the user edited it. */
export async function applyOwn(env: NodeJS.ProcessEnv): Promise<{ clients: string[]; kept: string[] }> {
  const { clientHasInstall, installClients, installedNeverTouch, neverTouchHere } = await import("./install.js");
  const clients = CLIENTS.filter((c) => clientHasInstall(env, c));
  if (!clients.length) return { clients: [], kept: [] };
  const reports = installClients(clients, env, { global: true, agents: "installed", files: true, neverTouch: [...new Set([...neverTouchHere(), ...installedNeverTouch(env)])] });
  return { clients, kept: reports.flatMap((r) => r.results).filter((r) => r.action === "skipped" && r.reason === "changed by the user").map((r) => r.path) };
}
