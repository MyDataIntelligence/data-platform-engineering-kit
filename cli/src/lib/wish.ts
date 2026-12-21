// dpek wish: what the user wants different in dpek itself. Said while working, kept in their own words on this PC, handed
// over as one markdown file that a developer (or an agent in the kit's repository) works through, and closed when it is in.
// A rule for how agents work for this user is `dpek prefs`; a wish changes the kit for everyone. docs/wish.md
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { configHome } from "./configHome.js";
import { DpekError } from "./errors.js";
import { improve } from "./improve.js";
import { acceptRule, activeRules, prefKey, readPrefs, sameRule, syncAgentFiles, writePrefs } from "./prefs.js";
import { shareable } from "./workErrors.js";

export type Lang = "nl" | "en";
export type Status = "open" | "done" | "dropped";
export interface Wish {
  id: number;
  /** the user's own words, latest first */
  said: { at: string; text: string }[];
  /** the part of dpek: a command or skill ("demo", "pr", "workshop") */
  about: string;
  now?: string;
  want?: string;
  example?: string;
  status: Status;
  /** when it went into a file to hand over */
  handed?: string;
  /** what became of it: the version it is in, or why not */
  result?: string;
  closed?: string;
  /** a personal rule that does it already, until the kit does */
  rule?: number;
}
export interface Wishes {
  schema: 1;
  nextId: number;
  wishes: Wish[];
}

export const wishFile = (env: NodeJS.ProcessEnv) => join(configHome(env), "wishes.json");
export const wishFolder = (env: NodeJS.ProcessEnv) => join(configHome(env), "wishes");

/** A list that cannot be read is said: written over, the user's words would be gone. */
export function readWishes(env: NodeJS.ProcessEnv): Wishes {
  let raw: string;
  try {
    raw = readFileSync(wishFile(env), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { schema: 1, nextId: 1, wishes: [] };
    throw e;
  }
  try {
    const w = JSON.parse(raw.replace(/^\uFEFF/, "")) as Wishes;
    if (Array.isArray(w?.wishes)) return { schema: 1, nextId: Math.max(Number(w.nextId) || 1, ...w.wishes.map((x) => x.id + 1)), wishes: w.wishes };
  } catch {
    // said below
  }
  throw new DpekError(`${wishFile(env)} cannot be read; repair it or move it away, nothing was changed`);
}
export function writeWishes(env: NodeJS.ProcessEnv, w: Wishes): void {
  mkdirSync(configHome(env), { recursive: true });
  const tmp = `${wishFile(env)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(w, null, 1)}\n`, "utf8");
  renameSync(tmp, wishFile(env));
}

const tidy = (s: string | undefined) => s?.replace(/\r\n/g, "\n").trim() || undefined;

/** Keeps a wish; the same wish about the same part again is the same one, said once more (it then stands higher). */
export function addWish(w: Wishes, o: { text: string; about?: string; now?: string; want?: string; example?: string }, at: string): { wish: Wish; again: boolean } {
  const text = tidy(o.text);
  if (!text) throw new DpekError('dpek wish add needs your words: dpek wish add "de dia\'s voortaan met grotere letters" --about demo');
  const about = (tidy(o.about) ?? "algemeen").toLowerCase();
  const key = prefKey(text);
  const same = w.wishes.find((x) => x.status === "open" && x.about === about && key && sameRule(prefKey(x.said[0].text), key));
  const extra = { ...(tidy(o.now) ? { now: tidy(o.now) } : {}), ...(tidy(o.want) ? { want: tidy(o.want) } : {}), ...(tidy(o.example) ? { example: tidy(o.example) } : {}) };
  if (same) {
    same.said.unshift({ at, text });
    Object.assign(same, extra);
    delete same.handed; // said again after it was handed over: it goes along once more
    return { wish: same, again: true };
  }
  const wish: Wish = { id: w.nextId++, said: [{ at, text }], about, ...extra, status: "open" };
  w.wishes.push(wish);
  return { wish, again: false };
}

export function findWish(w: Wishes, id: string): Wish {
  const x = w.wishes.find((y) => String(y.id) === id.replace(/^#/, ""));
  if (!x) throw new DpekError(`no wish ${id} (dpek wish list --all)`);
  return x;
}

/** The start of "day", "week" (since Monday) or a number of days, in this PC's time. */
export function sinceOf(spec: string, now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (/^(day|dag|today|vandaag)$/i.test(spec)) return d.getTime();
  if (/^week$/i.test(spec)) return d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const n = /^(\d+)d?$/i.exec(spec)?.[1];
  if (n) return d.setDate(d.getDate() - Number(n));
  throw new DpekError("--since is day, week or a number of days (7d)");
}

// ---- the file to hand over -----------------------------------------------------------------------------------------------

const T = {
  nl: {
    title: "Verbeteringen voor dpek",
    intro: (n: number) => `${n} ${n === 1 ? "wens" : "wensen"}, in de woorden van de gebruiker. Vaakst gezegd staat bovenaan.`,
    how: "Zo voer je dit door",
    steps: [
      "Werk in de repository van dpek, op een eigen branch. Lees eerst `AGENTS.md`: daar staat waar een wens hoort (eerst een commando of optie, dan een regel in een skill).",
      "Kijk per wens of het er al is. Zo ja: zeg waar, en verander niets.",
      "Doe de kleinste wijziging die de wens echt vervult, met een test of controle die faalt zonder de wijziging.",
      "Spreken twee wensen elkaar tegen, of is niet duidelijk wat de gebruiker wil zien? Vraag het, met een voorbeeld van elke keuze.",
      "Maak een concept-PR. Samenvoegen en uitbrengen doet de gebruiker.",
      "Zet geen namen van een team, project of persoon in de repository.",
      "Eindig met een tabel: wens, wat er veranderde, hoe het gecontroleerd is, en wat niet gedaan is met de reden.",
    ],
    after: "Daarna, op de pc van de gebruiker",
    now: "Nu", want: "Gewenst", example: "Voorbeeld", said: "Gezegd", times: "keer", done: "Klaar als", check: "de gebruiker dit ziet zonder het opnieuw te vragen", rule: "Geldt al als eigen regel op deze pc", none: "Er zijn geen open wensen.",
    seen: "Gezien door dpek, niet gezegd door de gebruiker", seenHow: "Dit zijn voorstellen, geen opdrachten. Bouw hiervan niets zonder een ja; leg eerst voor welke de moeite waard zijn.", chats: (n: number) => `gezegd in ${n} gesprekken`,
  },
  en: {
    title: "Improvements for dpek",
    intro: (n: number) => `${n} ${n === 1 ? "wish" : "wishes"}, in the user's own words. Said most often comes first.`,
    how: "How to work through this",
    steps: [
      "Work in dpek's repository, on a branch of its own. Read `AGENTS.md` first: it says where a wish belongs (a command or option first, then a line in a skill).",
      "Check for each wish whether it exists already. If so: say where, and change nothing.",
      "Make the smallest change that really fulfils the wish, with a test or check that fails without it.",
      "Two wishes contradict each other, or it is not clear what the user wants to see? Ask, with an example of each choice.",
      "Open a draft pull request. Merging and releasing are up to the user.",
      "Put no name of a team, project or person in the repository.",
      "End with a table: wish, what changed, how it was checked, and what was not done and why.",
    ],
    after: "Afterwards, on the user's PC",
    now: "Now", want: "Wanted", example: "Example", said: "Said", times: "times", done: "Done when", check: "the user sees this without asking again", rule: "Already a rule of their own on this PC", none: "There are no open wishes.",
    seen: "Seen by dpek, not said by the user", seenHow: "These are proposals, not orders. Build none of them without a yes; first ask which are worth it.", chats: (n: number) => `said in ${n} chats`,
  },
} as const;

const day = (iso: string) => iso.slice(0, 10);
const quote = (s: string) => s.split("\n").map((l) => `> ${l}`).join("\n");

/** Something dpek saw by itself: a correction given in several chats, an error that keeps coming back. */
export interface Signal {
  title: string;
  why: string;
}
const MAX_SIGNALS = 10;
/** What this PC recorded already (dpek prefs, dpek insights improve); no signal is worth a failed export. */
export function signals(env: NodeJS.ProcessEnv, lang: Lang, now: number): Signal[] {
  const said = readPrefs(env).rules.filter((r) => r.status === "proposed").map((r) => ({ title: r.text, why: T[lang].chats(new Set(r.said.map((s) => s.session)).size) }));
  let seen: Signal[] = [];
  try {
    seen = improve(env, now).items.filter((i) => i.state === "open").map((i) => ({ title: i.title, why: `${i.summary}. ${i.advice}` }));
  } catch {
    // damaged insights data: dpek insights improve says so
  }
  const keys = new Set<string>();
  return [...said, ...seen].filter((s) => !keys.has(prefKey(s.title)) && !!keys.add(prefKey(s.title))).slice(0, MAX_SIGNALS);
}

export function wishesMd(list: Wish[], lang: Lang, at: string, seen: Signal[] = []): string {
  const t = T[lang];
  const parts = [...new Set(list.map((w) => w.about))].map((about) => ({ about, items: list.filter((w) => w.about === about).sort((a, b) => b.said.length - a.said.length || a.id - b.id) }));
  parts.sort((a, b) => b.items.reduce((n, w) => n + w.said.length, 0) - a.items.reduce((n, w) => n + w.said.length, 0));
  const one = (w: Wish): string => {
    const field = (name: string, v?: string) => (v ? (v.includes("\n") ? [`**${name}:**`, "", v, ""] : [`**${name}:** ${v}`, ""]) : []);
    const words = [...new Set(w.said.map((s) => s.text))];
    const head = words[0].split("\n")[0];
    return [
      `### [ ] ${w.id}. ${head.length > 90 ? `${head.slice(0, 87)}...` : head}`,
      "",
      ...words.flatMap((x) => [quote(x), ""]),
      ...field(t.now, w.now),
      ...field(t.want, w.want),
      ...field(t.example, w.example),
      `**${t.said}:** ${w.said.length > 1 ? `${w.said.length} ${t.times}, ` : ""}${day(w.said[0].at)}  `,
      ...(w.rule ? [`**${t.rule}** (${w.rule})  `] : []),
      `**${t.done}:** ${t.check}`,
      "",
    ].join("\n");
  };
  return shareable(
    [
      `# ${t.title} (${day(at)})`,
      "",
      t.intro(list.length),
      "",
      `## ${t.how}`,
      "",
      ...t.steps.map((s, i) => `${i + 1}. ${s}`),
      "",
      ...(list.length ? [`${t.after}: \`dpek wish done ${list.map((w) => w.id).join(",")} --result "<versie of reden>"\``.replace("<versie of reden>", lang === "nl" ? "<versie>" : "<version>"), ""] : []),
      ...parts.flatMap((p) => [`## ${p.about}`, "", ...p.items.map(one)]),
      ...(seen.length ? [`## ${t.seen}`, "", t.seenHow, "", ...seen.map((s) => `- ${s.title.replace(/\s+/g, " ")} (${s.why.replace(/\s+/g, " ")})`)] : []),
    ].join("\n"),
  ).trimEnd() + "\n";
}

export const nothingOpen = (lang: Lang) => T[lang].none;

// ---- personal rules --------------------------------------------------------------------------------------------------------

/** A wish that holds from now on: a personal rule for every agent on this PC, until the kit does it by itself. */
export function ruleNow(env: NodeJS.ProcessEnv, text: string, at: string): number {
  const p = readPrefs(env);
  const key = prefKey(text);
  let r = p.rules.find((x) => x.key === key);
  if (!r) p.rules.push((r = { id: p.nextId++, text, key, status: "seen", said: [] }));
  r.told = true;
  acceptRule(p, r, at);
  writePrefs(env, p);
  syncAgentFiles(env, p);
  return r.id;
}
/** Takes the rule away again; false when the user removed or changed it already. */
export function dropRule(env: NodeJS.ProcessEnv, id: number): boolean {
  const p = readPrefs(env);
  if (!p.rules.some((r) => r.id === id)) return false;
  p.rules = p.rules.filter((r) => r.id !== id);
  for (const x of p.rules) if (x.contradictedBy === id) delete x.contradictedBy;
  writePrefs(env, p);
  syncAgentFiles(env, p);
  return true;
}

/** The folder of the kit's repository, when that is what it is. */
export function kitFolder(folder: string, cwd: string): string {
  const dir = resolve(cwd, folder);
  const file = join(dir, "cli", "package.json");
  let name: unknown;
  try {
    name = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { name?: unknown }).name : undefined;
  } catch {
    // not a package: said below
  }
  if (name !== "data-platform-engineering-kit") throw new DpekError(`${dir} is not the repository of dpek (no cli/package.json of data-platform-engineering-kit)`);
  return dir;
}

const MODE = "dpek developer mode: ";
/**
 * Developer mode is one personal rule: so it holds in opencode, Codex and Claude Code alike, and nobody else gets it. Noting
 * goes by itself; the kit changes only when the user says so, and then up to a draft pull request.
 */
export const developerText = (kit?: string): string =>
  `${MODE}(1) A correction of only this result: do it, note nothing. (2) I say that dpek, or what it makes, should be different: run \`dpek wish add "<my words>" --about <command or skill> --now "<what it did>" --want "<what I want to see>"\`, with \`--rule\` when I say it holds from now on ("voortaan", "altijd", "standaard"); name its number in one line and go on with the task. (3) I ask for my remarks or wishes back: \`dpek wish export\`, and give me the file. (4) Only when I say to put it into the kit ("voer dit door in de kit"): \`dpek wish export\` and ${kit ? `work through that file in ${kit}, on a branch and in a worktree of its own, up to a draft pull request; never merge, release or publish` : "give me the file: the repository of the kit is not set (dpek wish mode on --kit <folder>)"}. Never change the kit without that.`;
export const developerRule = (env: NodeJS.ProcessEnv) => activeRules(readPrefs(env)).find((r) => r.text.startsWith(MODE));
