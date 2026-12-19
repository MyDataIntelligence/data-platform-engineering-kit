// The gokje: one guess under finished work. The agent writes a question about a consequence of its own choice, with the
// right answer and two wrong ones, the line of code that settles it and three other angles for later. The CLI checks that
// the line is really in the file, shuffles the options (the agent never places the right one), keeps the key, grades the
// letter and prints the line from disk. What was guessed comes back after 2 days (a miss) or a week (a hit), from another
// angle, and a last time after 3 weeks without options. One append-only log per user: two programs never overwrite each
// other. No points, no streak, nothing leaves the PC; skipping is typing on.
import { createHash, randomInt } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { withFileLock } from "./fileLock.js";
import { git, repoRoot } from "./git.js";
import { learnHome, repoIdentity } from "./learnStore.js";

const DAY = 86_400_000;
const LETTERS = ["a", "b", "c"] as const;
/** at most this many guesses a day: the answered ones and the last unanswered one count */
export const PER_DAY = 3;
/** only the newest come back; older ones fall off silently, never a counter */
export const MAX_ACTIVE = 20;
/** days until the next round after a hit, by the round just answered; a miss always comes back after 2 days */
const HIT_DAYS = [7, 7, 21];
const MISS_DAYS = 2;
export const PICTURE_MAX = 58;

export interface GokjeAngle {
  question: string;
  /** a multiple-choice angle */
  right?: string;
  wrong?: string[];
  /** the last angle: no options, say it in your head, k = kijken */
  answer?: string;
  why?: string;
}

/** What the agent writes (dpek learn gokje add --file). */
export interface GokjeInput {
  question: string;
  /** one line with [ ?? ] where the answer goes, at most 58 characters */
  picture?: string;
  right: string;
  wrong: string[];
  /** the file that settles it, relative to the repository */
  file: string;
  /** the line, copied literally (part of it is enough, at least 8 characters) */
  quote: string;
  why: string;
  /** exactly three: what happens if (options), what you notice when the line is gone (options), what was here before (open) */
  angles: GokjeAngle[];
}

interface Rec extends GokjeInput {
  line: number;
  root: string;
  repo: string;
}

type Event =
  | { t: "new"; id: string; at: string; rec: Rec; order: number[] }
  | { t: "show"; id: string; at: string; round: number; order: number[] }
  | { t: "answer"; id: string; at: string; round: number; letter: string; hit: boolean | null }
  | { t: "bad" | "gone"; id: string; at: string };

export interface GokjeSettings {
  on: boolean;
  style: "tekst" | "klik";
  /** why it is off: "user" or "auto" (played less than 1 in 3) */
  offBy?: "user" | "auto";
  /** when it was switched on again: the auto-off only counts what came after */
  onSince?: string;
}

const logFile = (env: NodeJS.ProcessEnv) => join(learnHome(env), "gokje.jsonl");
/** the agent's draft: in the personal Learn store, never in the repository (it holds the answers) */
export const draftFile = (env: NodeJS.ProcessEnv) => join(learnHome(env), "gokje-draft.json");
const settingsFile = (env: NodeJS.ProcessEnv) => join(learnHome(env), "gokje-settings.json");
const lockOf = (env: NodeJS.ProcessEnv) => join(learnHome(env), "gokje.lock");
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

export function readSettings(env: NodeJS.ProcessEnv): GokjeSettings {
  try {
    const s = JSON.parse(readFileSync(settingsFile(env), "utf8")) as Partial<GokjeSettings>;
    return { on: s.on !== false, style: s.style === "klik" ? "klik" : "tekst", ...(s.offBy ? { offBy: s.offBy } : {}), ...(s.onSince ? { onSince: s.onSince } : {}) };
  } catch {
    return { on: true, style: "tekst" };
  }
}
export function writeSettings(env: NodeJS.ProcessEnv, s: GokjeSettings): GokjeSettings {
  withFileLock(lockOf(env), "the gokje settings", () => {
    mkdirSync(learnHome(env), { recursive: true });
    writeFileSync(settingsFile(env), JSON.stringify(s, null, 2) + "\n", "utf8");
  });
  return s;
}

export function readLog(env: NodeJS.ProcessEnv): Event[] {
  if (!existsSync(logFile(env))) return [];
  const out: Event[] = [];
  for (const l of readFileSync(logFile(env), "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l) as Event);
    } catch {
      /* a half-written line of a crashed writer: skip it */
    }
  }
  return out;
}
function append(env: NodeJS.ProcessEnv, ...ev: Event[]): void {
  withFileLock(lockOf(env), "the gokje log", () => {
    mkdirSync(learnHome(env), { recursive: true });
    appendFileSync(logFile(env), ev.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
  });
}

export function validateGokje(x: unknown): string[] {
  const g = x as Partial<GokjeInput>;
  const e: string[] = [];
  if (!g || typeof g !== "object") return ["the gokje is not an object"];
  const str = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  if (!str(g.question)) e.push("question is missing");
  if (!str(g.right)) e.push("right is missing (the right answer)");
  if (!Array.isArray(g.wrong) || g.wrong.length !== 2 || !g.wrong.every(str)) e.push("wrong: exactly two wrong answers");
  if (str(g.right) && Array.isArray(g.wrong) && new Set([g.right, ...g.wrong].map((s) => norm(String(s)).toLowerCase())).size !== 3) e.push("right and wrong must be three different answers");
  if (!str(g.file)) e.push("file is missing (the file that settles it)");
  if (!str(g.quote) || norm(String(g.quote)).length < 8 || /\n/.test(String(g.quote))) e.push("quote: one line from the file, copied literally, at least 8 characters");
  if (!str(g.why)) e.push("why is missing (one line)");
  if (g.picture !== undefined && (!str(g.picture) || g.picture.length > PICTURE_MAX || !g.picture.includes("[ ?? ]") || /\n/.test(g.picture))) e.push(`picture: one line of at most ${PICTURE_MAX} characters with [ ?? ] where the answer goes`);
  if (!Array.isArray(g.angles) || g.angles.length !== 3) e.push("angles: exactly three (what happens if, what you notice when the line is gone, what was here before)");
  else
    g.angles.forEach((a, i) => {
      if (!str(a?.question)) e.push(`angles[${i}].question is missing`);
      if (i < 2 && (!str(a?.right) || !Array.isArray(a?.wrong) || a.wrong.length !== 2 || !a.wrong.every(str))) e.push(`angles[${i}]: right and two wrong`);
      if (i === 2 && !str(a?.answer)) e.push("angles[2].answer is missing (the last one has no options)");
    });
  return e;
}

/** The line number (1-based) where the quote is, or 0. */
export function findQuote(text: string, quote: string): number {
  const q = norm(quote);
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex((l) => norm(l).includes(q));
  return i + 1;
}

/** One key for a repository and all its worktrees: the shared git folder. Outside git: the folder itself. */
export function repoKeyOf(ctx: Ctx): string {
  try {
    const dir = git(ctx.cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { allowFail: true }).trim();
    if (dir) return createHash("sha1").update(dir.replace(/\\/g, "/").toLowerCase()).digest("hex").slice(0, 10);
  } catch {
    /* no git: below */
  }
  return repoIdentity(ctx).key;
}

function rootOf(cwd: string): string {
  try {
    return repoRoot(cwd);
  } catch {
    return cwd;
  }
}

function readQuote(root: string, file: string, quote: string): { line: number; text: string } | undefined {
  const p = isAbsolute(file) ? file : join(root, file);
  if (!existsSync(p)) return undefined;
  const text = readFileSync(p, "utf8");
  const line = findQuote(text, quote);
  return line ? { line, text: text.split(/\r?\n/)[line - 1].trim() } : undefined;
}

const shuffle = (rng: (n: number) => number): number[] => {
  const o = [0, 1, 2];
  for (let i = 2; i > 0; i--) {
    const j = rng(i + 1);
    [o[i], o[j]] = [o[j], o[i]];
  }
  return o;
};
export const cryptoRng = (n: number) => randomInt(n);

interface State {
  id: string;
  rec: Rec;
  createdAt: string;
  /** the round now shown or due: 0 the first, 1-2 an angle with options, 3 the last angle without options */
  round: number;
  /** the order of the round shown and not answered yet */
  open?: { round: number; order: number[]; at: string };
  due?: string;
  hits: (boolean | null)[];
  done: boolean;
}

function fold(events: Event[]): Map<string, State> {
  const m = new Map<string, State>();
  for (const e of events) {
    if (e.t === "new") {
      m.set(e.id, { id: e.id, rec: e.rec, createdAt: e.at, round: 0, open: { round: 0, order: e.order, at: e.at }, hits: [], done: false });
      continue;
    }
    const s = m.get(e.id);
    if (!s) continue;
    if (e.t === "show") s.open = { round: e.round, order: e.order, at: e.at };
    else if (e.t === "answer") {
      if (s.open?.round !== e.round) continue;
      s.hits.push(e.hit);
      s.open = undefined;
      if (e.round >= 3) {
        s.done = true;
        continue;
      }
      s.round = e.round + 1;
      s.due = isoDay(Date.parse(e.at) + (e.hit ? HIT_DAYS[e.round] : MISS_DAYS) * DAY);
    } else s.done = true; // bad or gone
  }
  return m;
}

const optionsOf = (s: State, round: number): string[] | undefined => {
  if (round === 0) return [s.rec.right, ...s.rec.wrong];
  const a = s.rec.angles[round - 1];
  return a?.right && a.wrong ? [a.right, ...a.wrong] : undefined;
};

/** The block the agent pastes as it is. */
export function renderGokje(s: State, round: number, order: number[]): string {
  const opts = optionsOf(s, round);
  const lines: string[] = [];
  if (round === 0) {
    lines.push("Gokje (1 letter, of typ gewoon door)");
    if (s.rec.picture) lines.push(`  ${s.rec.picture}`);
    lines.push(s.rec.question);
  } else {
    const d = new Date(Date.parse(s.createdAt));
    lines.push(`Weet je deze nog? (${d.toLocaleDateString("nl-NL", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}, ${basename(s.rec.file)})`);
    lines.push(s.rec.angles[round - 1].question);
  }
  if (opts) order.forEach((o, i) => lines.push(`  ${LETTERS[i]}  ${opts[o]}`));
  else lines.push("  Zeg het in je hoofd. Dan: k = kijken.");
  return lines.join("\n");
}

export interface NextResult {
  allowed: boolean;
  reason?: string;
  style: GokjeSettings["style"];
  /** where to write a new one: outside the repository, so it never lands in a commit */
  draft?: string;
  /** a guess from earlier that is due: paste its text instead of writing a new one */
  comeback?: { id: string; round: number; text: string; options?: string[] };
}

/** Why not now, from the log: off, the day full, or the last two ignored. Also switches itself off when hardly played. */
function gate(env: NodeJS.ProcessEnv, events: Event[], now: number): string | undefined {
  const st = readSettings(env);
  if (!st.on) return st.offBy === "auto" ? "uit: je speelde er minder dan 1 op 3 (aan: dpek learn gokje aan)" : "uit (aan: dpek learn gokje aan)";
  const shows = events.filter((e) => e.t === "new" || e.t === "show");
  const answers = events.filter((e) => e.t === "answer");
  // switch off by itself: two weeks with at least 6 shown and fewer than 1 in 3 played
  const since = Math.max(now - 14 * DAY, st.onSince ? Date.parse(st.onSince) : 0);
  const recentShows = shows.filter((e) => Date.parse(e.at) >= since);
  const recentAnswers = answers.filter((e) => Date.parse(e.at) >= since);
  const counted = shows.filter((e) => !st.onSince || e.at >= st.onSince);
  const first = counted[0] ? Date.parse(counted[0].at) : now;
  if (now - first >= 14 * DAY && recentShows.length >= 6 && recentAnswers.length * 3 < recentShows.length) {
    writeSettings(env, { ...st, on: false, offBy: "auto" });
    return "uit: je speelde er minder dan 1 op 3 in twee weken (aan: dpek learn gokje aan)";
  }
  const today = isoDay(now);
  const answered = new Set(answers.map((e) => `${e.id}#${(e as { round: number }).round}`));
  const roundOf = (e: Event) => (e.t === "new" ? 0 : (e as { round: number }).round);
  const showsToday = shows.filter((e) => e.at.slice(0, 10) === today);
  const answeredToday = answers.filter((e) => e.at.slice(0, 10) === today).length;
  const lastOpen = showsToday.length && !answered.has(`${showsToday[showsToday.length - 1].id}#${roundOf(showsToday[showsToday.length - 1])}`) ? 1 : 0;
  if (answeredToday + lastOpen >= PER_DAY) return `vandaag al ${PER_DAY}: morgen weer`;
  const last2 = shows.slice(-2);
  if (last2.length === 2 && last2[1].at.slice(0, 10) === today && last2.every((e) => !answered.has(`${e.id}#${roundOf(e)}`))) return "de laatste twee bleven liggen: morgen weer";
  return undefined;
}

/** May there be a guess now, and is one from earlier due? A due one is marked shown: paste it. */
export function nextGokje(ctx: Ctx, now: number, rng: (n: number) => number = cryptoRng): NextResult {
  const env = ctx.env;
  const style = readSettings(env).style;
  const events = readLog(env);
  const why = gate(env, events, now);
  if (why) return { allowed: false, reason: why, style };
  const key = repoKeyOf(ctx);
  const root = rootOf(ctx.cwd);
  const today = isoDay(now);
  // shown on an earlier day and left lying: a first round is let go, a comeback may come again
  const stale = (s: State) => !!s.open && s.open.at.slice(0, 10) < today;
  const roundNow = (s: State) => (s.open ? s.open.round : s.round);
  const states = [...fold(events).values()].filter((s) => !s.done && !(stale(s) && s.open?.round === 0)).slice(-MAX_ACTIVE);
  const due = states
    .filter((s) => s.rec.repo === key && roundNow(s) > 0 && (stale(s) || (!s.open && !!s.due && s.due <= today)))
    .sort((a, b) => (a.due ?? "").localeCompare(b.due ?? ""));
  for (const s of due) {
    if (!readQuote(root, s.rec.file, s.rec.quote)) {
      append(env, { t: "gone", id: s.id, at: new Date(now).toISOString() });
      continue;
    }
    const round = roundNow(s);
    const order = optionsOf(s, round) ? shuffle(rng) : [];
    append(env, { t: "show", id: s.id, at: new Date(now).toISOString(), round, order });
    const opts = optionsOf(s, round);
    return { allowed: true, style, comeback: { id: s.id, round, text: renderGokje(s, round, order), ...(opts ? { options: order.map((o) => opts[o]) } : {}) } };
  }
  return { allowed: true, style, draft: draftFile(env) };
}

/** Checks the line on disk, shuffles, keeps the key and returns the block to paste. No line found: no gokje. */
export function addGokje(ctx: Ctx, input: GokjeInput, now: number, rng: (n: number) => number = cryptoRng): { id: string; text: string; options: string[]; line: number; style: GokjeSettings["style"] } {
  const errors = validateGokje(input);
  if (errors.length) throw new DpekError(`the gokje is not valid: ${errors.join("; ")}`);
  const env = ctx.env;
  const root = rootOf(ctx.cwd);
  const file = isAbsolute(input.file) ? relative(root, input.file) : input.file;
  const found = readQuote(root, file, input.quote);
  if (!found) throw new DpekError(`the quote is not in ${file}: no gokje (copy the line literally, or say nothing about it)`);
  const order = shuffle(rng);
  const rec: Rec = { ...input, file: file.replace(/\\/g, "/"), line: found.line, root: resolve(root), repo: repoKeyOf(ctx) };
  // the gate, the id and the write in one go: two sessions adding at once never get the same id
  const id = withFileLock(lockOf(env), "the gokje log", () => {
    const events = readLog(env);
    const why = gate(env, events, now);
    if (why) throw new DpekError(`no gokje now: ${why}. Say nothing about it.`);
    const day = isoDay(now);
    const taken = new Set(events.filter((e) => e.t === "new").map((e) => e.id));
    let n = 1;
    while (taken.has(`${day}-${n}`)) n++;
    const id = `${day}-${n}`;
    append(env, { t: "new", id, at: new Date(now).toISOString(), rec, order });
    return id;
  });
  const s = fold([{ t: "new", id, at: new Date(now).toISOString(), rec, order }]).get(id) as State;
  const opts = optionsOf(s, 0) as string[];
  return { id, text: renderGokje(s, 0, order), options: order.map((o) => opts[o]), line: found.line, style: readSettings(env).style };
}

export interface AnswerResult {
  id: string;
  round: number;
  hit: boolean | null;
  right?: string;
  text: string;
  next?: string;
}

/** Grades a letter (a, b, c; k = look at the last round) and prints the line from the file on disk. */
export function answerGokje(ctx: Ctx, letter: string, now: number, id?: string): AnswerResult {
  const l = letter.trim().toLowerCase().replace(/[.)]$/, "");
  if (!["a", "b", "c", "k"].includes(l)) throw new DpekError("answer with a, b, c (or k to look at the last round)");
  const env = ctx.env;
  const events = readLog(env);
  const states = fold(events);
  const key = id ? "" : repoKeyOf(ctx);
  const open = [...states.values()].filter((s) => s.open && !s.done && (id ? s.id === id : s.rec.repo === key)).sort((a, b) => (a.open?.at ?? "").localeCompare(b.open?.at ?? ""));
  const s = open[open.length - 1];
  if (!s || !s.open) throw new DpekError(id ? `no open gokje ${id}` : "no open gokje: nothing to answer");
  const round = s.open.round;
  const opts = optionsOf(s, round);
  const order = s.open.order;
  const rightLetter = opts ? LETTERS[order.indexOf(0)] : undefined;
  const hit = opts ? l === rightLetter : null;
  if (opts && l === "k") throw new DpekError("this one has options: answer a, b or c");
  append(env, { t: "answer", id: s.id, at: new Date(now).toISOString(), round, letter: l, hit });
  const after = fold(readLog(env)).get(s.id) as State;
  const q = readQuote(s.rec.repo === repoKeyOf(ctx) ? rootOf(ctx.cwd) : s.rec.root, s.rec.file, s.rec.quote);
  const angle = round > 0 ? s.rec.angles[round - 1] : undefined;
  const lines: string[] = [];
  if (hit === true) lines.push("Raak.");
  else if (hit === false) lines.push(`Mis, het is ${rightLetter}.`);
  else lines.push(`Antwoord: ${angle?.answer ?? ""}`);
  if (q) lines.push(`Er staat: ${s.rec.file}:${q.line}`, `  ${q.text.length > 100 ? q.text.slice(0, 97) + "..." : q.text}`);
  else lines.push(`De regel staat niet meer in ${s.rec.file}.`);
  lines.push(`Volgens de agent: ${angle?.why ?? s.rec.why}`);
  const dots = after.hits.map((h) => (h === true ? "●" : h === false ? "○" : "·")).join("");
  if (!after.done && after.due) lines.push(`Komt terug op ${after.due}, van een andere kant.  ${dots}`);
  else if (after.done) lines.push(`Klaar met deze.  ${dots}`);
  return { id: s.id, round, hit, ...(rightLetter ? { right: rightLetter } : {}), text: lines.join("\n"), ...(after.due && !after.done ? { next: after.due } : {}) };
}

/** "slechte vraag": the guess leaves, never comes back. */
export function badGokje(ctx: Ctx, now: number, id?: string): string {
  const states = [...fold(readLog(ctx.env)).values()].filter((s) => !s.done && (!id || s.id === id));
  const s = id ? states[0] : states.sort((a, b) => (a.open?.at ?? a.createdAt).localeCompare(b.open?.at ?? b.createdAt)).pop();
  if (!s) throw new DpekError(id ? `no gokje ${id}` : "no gokje to drop");
  append(ctx.env, { t: "bad", id: s.id, at: new Date(now).toISOString() });
  return s.id;
}

/** Only for whoever looks: per week shown, answered, and how comebacks went (a third is blind luck). */
export function gokjeStats(env: NodeJS.ProcessEnv): { week: string; shown: number; answered: number; comebacks: number; comebackHits: number }[] {
  const weeks = new Map<string, { shown: number; answered: number; comebacks: number; comebackHits: number }>();
  const weekOf = (at: string) => {
    const d = new Date(at);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return isoDay(d.getTime());
  };
  for (const e of readLog(env)) {
    const w = weeks.get(weekOf(e.at)) ?? { shown: 0, answered: 0, comebacks: 0, comebackHits: 0 };
    if (e.t === "new" || e.t === "show") w.shown++;
    if (e.t === "answer") {
      w.answered++;
      if (e.round > 0 && e.hit !== null) {
        w.comebacks++;
        if (e.hit) w.comebackHits++;
      }
    }
    weeks.set(weekOf(e.at), w);
  }
  return [...weeks.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([week, w]) => ({ week, ...w }));
}

// ---- the rule for the main conversation of Claude Code and Codex ----------------------------------------------------------

const BEGIN = "<!-- dpek gokje begin -->";
const END = "<!-- dpek gokje einde -->";

/** Puts the game's rule where the client reads it at every start (Claude Code: an @import line; Codex: the text itself). */
export function installRule(env: NodeJS.ProcessEnv, ruleText: string, homeDir: string): string[] {
  const done: string[] = [];
  const claude = env.CLAUDE_CONFIG_DIR || join(homeDir, ".claude");
  if (existsSync(claude)) {
    const rule = join(claude, "dpek-gokje.md");
    writeFileSync(rule, ruleText, "utf8");
    const md = join(claude, "CLAUDE.md");
    const cur = existsSync(md) ? readFileSync(md, "utf8") : "";
    const line = "@~/.claude/dpek-gokje.md";
    const importLine = env.CLAUDE_CONFIG_DIR ? `@${rule.replace(/\\/g, "/")}` : line;
    if (!cur.includes(importLine)) writeFileSync(md, `${cur}${cur && !cur.endsWith("\n") ? "\n" : ""}${cur ? "\n" : ""}${importLine}\n`, "utf8");
    done.push(`Claude Code: ${rule} (en de regel ${importLine} in ${md})`);
  }
  const codex = env.CODEX_HOME || join(homeDir, ".codex");
  if (existsSync(codex)) {
    const md = join(codex, "AGENTS.md");
    const cur = stripBlock(existsSync(md) ? readFileSync(md, "utf8") : "");
    writeFileSync(md, `${cur}${cur && !cur.endsWith("\n") ? "\n" : ""}${cur ? "\n" : ""}${BEGIN}\n${ruleText.trim()}\n${END}\n`, "utf8");
    done.push(`Codex: blok in ${md}`);
  }
  const oc = opencodeDir(env, homeDir);
  if (existsSync(oc)) {
    const rule = join(oc, "dpek-gokje.md");
    writeFileSync(rule, ruleText, "utf8");
    done.push(editOpencode(oc, (list) => (list.includes(rule.replace(/\\/g, "/")) ? list : [...list, rule.replace(/\\/g, "/")]), "opencode"));
  }
  return done;
}

const opencodeDir = (env: NodeJS.ProcessEnv, homeDir: string) => env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homeDir, ".config"), "opencode");

/** opencode loads extra rule files from `instructions` in opencode.json; a file with comments is left alone. */
function editOpencode(oc: string, change: (list: string[]) => string[], label: string): string {
  const file = ["opencode.jsonc", "opencode.json"].map((n) => join(oc, n)).find((f) => existsSync(f)) ?? join(oc, "opencode.json");
  let cfg: Record<string, unknown> = { $schema: "https://opencode.ai/config.json" };
  if (existsSync(file)) {
    try {
      cfg = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      return `${label}: ${file} heeft commentaar, dpek past het niet aan; zet "${join(oc, "dpek-gokje.md").replace(/\\/g, "/")}" zelf in "instructions"`;
    }
  }
  const cur = Array.isArray(cfg.instructions) ? (cfg.instructions as string[]) : [];
  const next = change(cur);
  if (next.length === cur.length && next.every((x, i) => x === cur[i])) return `${label}: ${file} had het al`;
  if (next.length) cfg.instructions = next;
  else delete cfg.instructions;
  writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  return `${label}: "instructions" in ${file}`;
}

/** The file without our marked block and the blank lines that separated it; line by line, no regular expression. */
function stripBlock(text: string): string {
  const out: string[] = [];
  let inside = false;
  for (const line of text.split("\n")) {
    if (line.trim() === BEGIN) inside = true;
    else if (line.trim() === END) inside = false;
    else if (!inside) out.push(line);
  }
  return tidy(out);
}

/** Lines back to text: no blank lines at the start, one newline at the end. */
function tidy(lines: string[]): string {
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.length ? lines.join("\n") + "\n" : "";
}

/** Takes the rule out again; nothing else in those files changes. */
export function removeRule(env: NodeJS.ProcessEnv, homeDir: string): string[] {
  const done: string[] = [];
  const claude = env.CLAUDE_CONFIG_DIR || join(homeDir, ".claude");
  const md = join(claude, "CLAUDE.md");
  if (existsSync(md)) {
    const cur = readFileSync(md, "utf8");
    const next = tidy(cur.split("\n").filter((l) => !(l.startsWith("@") && l.includes("dpek-gokje.md"))));
    if (next !== cur) {
      writeFileSync(md, next, "utf8");
      done.push(`Claude Code: regel uit ${md}`);
    }
  }
  const codexMd = join(env.CODEX_HOME || join(homeDir, ".codex"), "AGENTS.md");
  if (existsSync(codexMd)) {
    const cur = readFileSync(codexMd, "utf8");
    if (cur.includes(BEGIN)) {
      writeFileSync(codexMd, stripBlock(cur), "utf8");
      done.push(`Codex: blok uit ${codexMd}`);
    }
  }
  const oc = opencodeDir(env, homeDir);
  if (["opencode.jsonc", "opencode.json"].some((n) => existsSync(join(oc, n)) && readFileSync(join(oc, n), "utf8").includes("dpek-gokje.md"))) {
    const r = editOpencode(oc, (list) => list.filter((x) => !/dpek-gokje\.md$/.test(x)), "opencode");
    if (!/had het al$/.test(r)) done.push(r);
  }
  return done;
}
