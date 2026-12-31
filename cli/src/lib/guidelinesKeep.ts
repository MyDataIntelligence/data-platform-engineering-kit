import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { builtinGuidelines, builtinSettings, builtinTopics } from "./builtinGuidelines.js";
import type { Ctx } from "./context.js";
import { dpekDir, ensureDir } from "./dpekDir.js";
import { DpekError } from "./errors.js";
import { currentBranch, git, repoRoot } from "./git.js";
import { diffWithStatus, PLAIN_PATHS } from "./gitx.js";
import { type RuleCheck, applyToOf, checkOf, globMatches, guidelineFilePaths, guidelineFiles, guidelinesCheck, type CheckResult, hasTeamFile, linksOf, rulesOf, rulesSection, rulesShown } from "./guidelines.js";
import { outputLanguage } from "./language.js";
import { opposite, prefKey, readPrefs, sameRule } from "./prefs.js";
import { loadTeam, type TeamConfig } from "./team.js";

/**
 * The repository's own rules, architecture included, kept up to date: what the user decides goes into
 * `.github/guidelines/<topic>.md` in the working tree (it travels with the next commit and is reviewed in the same pull
 * request), and `review` lists what is worth a question: a correction said in several chats, a rule that no longer fits the code.
 * Principles only: a rule holds for a whole layer or kind of file, a topic keeps at most about eight of them. Nothing is written without the user's answer; no model call.
 */
export interface RepoRule {
  /** from the file and the text, so it survives other lines moving */
  id: string;
  file: string;
  line: number;
  /** the whole rule, without its list mark and check marker */
  text: string;
  check?: RuleCheck;
}
export interface ReviewItem {
  id: string;
  kind: "said" | "stale";
  /** what was seen, one line */
  what: string;
  /** stale: the rule as it is, and as it should read (absent: the path is gone, not moved) */
  rule?: RepoRule;
  proposal?: string;
}
interface State {
  /** per branch: what waits for an answer */
  open: Record<string, { at: number; items: ReviewItem[] }>;
  /** the user answered these: never asked again */
  answered: string[];
}

const GUIDELINES = ".github/guidelines";
const INSTRUCTIONS = ".github/instructions";
export const RULE_MAX = 200;
/** A topic stays a list one can know by heart: the next rule is merged into one of these. */
export const TOPIC_MAX = 8;
const FORGET_MS = 60 * 86_400_000;
const MAX_ITEMS = 5;
const MARKER = /\s*<!--\s*check:.*?-->/gi;
const LIST_ITEM = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*\S)\s*$/;

const hash = (...parts: string[]): string => createHash("sha1").update(parts.join("\0")).digest("hex").slice(0, 6);
const read = (root: string, file: string): string | undefined => {
  try {
    return readFileSync(join(root, file), "utf8");
  } catch {
    return undefined;
  }
};
const list = (root: string, dir: string, ending: string): string[] => {
  try {
    return readdirSync(join(root, dir)).filter((n) => n.endsWith(ending)).sort().map((n) => `${dir}/${n}`);
  } catch {
    return [];
  }
};
const branchOf = (root: string): string => {
  try {
    return currentBranch(root);
  } catch {
    return "";
  }
};

// ---- the rules there are ----

/** The lines a rule takes: its own and the indented ones that continue it (as rulesOf reads them). */
function ruleEnd(lines: string[], start: number): number {
  const m = LIST_ITEM.exec(lines[start]);
  if (!m) return start + 1;
  const indent = /^\s*/.exec(lines[start])![0].length;
  let i = start + 1;
  while (i < lines.length && lines[i].trim() && /^\s*/.exec(lines[i])![0].length > indent && !LIST_ITEM.test(lines[i]) && !/^\s*[|>#]/.test(lines[i]) && !/^\s*(```|~~~)/.test(lines[i])) i++;
  return i;
}

/** Every rule in the repository's own guidance files; files only, no git process. `paths`: their folders' AGENTS.md too. */
export function repoRules(root: string, team: TeamConfig, paths: string[] = []): RepoRule[] {
  const whole = new Set<string>(["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"]);
  for (const p of paths) for (let d = posix.dirname(p); d !== "." && d !== "/"; d = posix.dirname(d)) whole.add(`${d}/AGENTS.md`);
  const sections = new Set<string>([...list(root, GUIDELINES, ".md"), ...guidelineFilePaths(team)]);
  const instructions = list(root, INSTRUCTIONS, ".instructions.md");
  for (const f of instructions) for (const t of linksOf(read(root, f) ?? "", f)) sections.add(t);
  const out: RepoRule[] = [];
  for (const [files, onlyRules] of [[whole, false], [instructions, false], [sections, true]] as const) {
    for (const file of files) {
      const body = read(root, file);
      if (body === undefined) continue;
      const lines = body.replace(/\r\n/g, "\n").split("\n");
      for (const r of rulesOf(body, file, { onlyRules })) {
        const line = Number(r.source.slice(file.length + 1));
        const own = lines.slice(line - 1, ruleEnd(lines, line - 1));
        const text = own.map((l, i) => (i ? l : l.replace(LIST_ITEM, "$2")).replace(MARKER, "").trim()).filter(Boolean).join(" ");
        // "Read and follow [x](x.md)" only points to the rules
        if (linksOf(text, file).length && text.replace(/\[[^\]]*\]\([^)]*\)/g, "").trim().split(/\s+/).length <= 6) continue;
        out.push({ id: hash(file, text), file, line, text, ...(r.check ? { check: r.check } : {}) });
      }
    }
  }
  return out;
}

/** On-demand overview only. A guideline can be linked by several instruction files. */
export function projectPreferences(cwd: string) {
  let root: string;
  try {
    root = repoRoot(cwd);
  } catch {
    return [];
  }
  const team = loadTeam(root);
  const scopes = new Map<string, Set<string>>();
  const add = (file: string, patterns: string[]) => {
    const set = scopes.get(file) ?? new Set<string>();
    for (const pattern of patterns.length ? patterns : ["**"]) set.add(pattern);
    scopes.set(file, set);
  };
  for (const file of ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"]) add(file, []);
  for (const file of linksOf(read(root, "AGENTS.md") ?? "", "AGENTS.md")) {
    if (file.startsWith(GUIDELINES + "/")) add(file, []);
  }
  for (const file of list(root, INSTRUCTIONS, ".instructions.md")) {
    const body = read(root, file) ?? "";
    const patterns = applyToOf(body);
    add(file, patterns);
    for (const target of linksOf(body, file)) add(target, patterns);
  }
  for (const entry of guidelineFiles(team)) add(posix.normalize(entry.path.replace(/\\/g, "/")), entry.applyTo);
  return repoRules(root, team).map(({ file, line, text }) => ({
    file, line, text, patterns: [...(scopes.get(file) ?? [])],
  }));
}

function findRule(root: string, rules: RepoRule[], ref: string): RepoRule {
  const hit = rules.find((r) => r.id === ref || `${r.file}:${r.line}` === ref);
  if (hit) return hit;
  throw new DpekError(`no rule ${ref} in the guidance files of this repository: name it by the id of dpek guidelines review, or as <file>:<line> of dpek guidelines show`);
}

// ---- keep and drop ----

const eol = (body: string): string => (body.includes("\r\n") ? "\r\n" : "\n");
function save(root: string, file: string, lines: string[], end = "\n"): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), lines.join(end).replace(/\s*$/, end), "utf8");
}

/** The text with one more rule: at the end of its `## Rules`, which is made when there is none. */
export function withKeptRule(body: string, line: string): string {
  const lines = body.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  const section = rulesSection(lines);
  if (!section) return [...lines, "", "## Rules", "", line, ""].join("\n");
  let at = section[0];
  for (let i = section[0]; i < section[1]; i++) if (LIST_ITEM.test(lines[i])) at = ruleEnd(lines, i);
  if (at === section[0]) return [...lines.slice(0, at), "", line, ...lines.slice(at), ""].join("\n");
  return [...lines.slice(0, at), line, ...lines.slice(at), ""].join("\n");
}

/** Where a topic lives here: its own file, else the new one. A topic dpek ships gets `<topic>-repo.md`: a file with its name would switch the shipped rules off. */
function topicFile(root: string, team: TeamConfig, topic: string): string {
  const known = [...list(root, GUIDELINES, ".md"), ...guidelineFilePaths(team)];
  for (const name of [`${topic}.md`, `${topic}-repo.md`]) {
    const own = known.find((f) => posix.basename(f) === name && existsSync(join(root, f)));
    if (own) return own;
  }
  const shipped = builtinTopics(builtinSettings(team, { teamFileExists: hasTeamFile(root, team) })).includes(topic);
  return `${GUIDELINES}/${topic}${shipped ? "-repo" : ""}.md`;
}

/** An agent gets the file's rules: team.yaml lists it, or an instruction or the root AGENTS.md links to it. */
const reached = (root: string, team: TeamConfig, file: string): boolean =>
  guidelineFilePaths(team).includes(file) || [...list(root, INSTRUCTIONS, ".instructions.md"), "AGENTS.md"].some((f) => linksOf(read(root, f) ?? "", f).includes(file));

export interface KeepOpts {
  text: string;
  topic?: string;
  appliesTo?: string;
  replaces?: string;
  check?: string;
  answers?: string;
  separate?: boolean;
  /** the proposed new text of a rule that is there: its wording is not judged again */
  moved?: boolean;
}

/** Writes one decided rule into the working tree; returns the files it wrote and the rule's place. */
export function keepRule(ctx: Ctx, o: KeepOpts): { file: string; line: number; text: string; written: string[]; was?: string } {
  const root = repoRoot(ctx.cwd);
  const team = loadTeam(root);
  const text = o.text.replace(/\s+/g, " ").trim();
  const rules = repoRules(root, team);
  const olds = (o.replaces ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((ref) => findRule(root, rules, ref));
  const old = olds[0];
  const isOld = (r: RepoRule) => olds.some((x) => x.id === r.id);
  if (!text) throw new DpekError('dpek guidelines keep needs the rule: dpek guidelines keep "<one sentence>" --topic <topic>');
  // an older rule may be longer than that already: its new wording may be as long
  if (text.length > Math.max(RULE_MAX, old?.text.length ?? 0)) throw new DpekError(`a rule is one sentence of at most ${RULE_MAX} characters (this one has ${text.length}): agents get no more of it; make it shorter, or two rules`);
  if (/<!--|-->/.test(text)) throw new DpekError("a rule has no HTML comment; a machine check goes in --check 'forbid \"<regex>\" in <glob>'");
  const file1 = o.moved ? undefined : pathsIn(text).find((x) => /\.[a-z0-9]{1,5}$/i.test(x));
  if (file1) throw new DpekError(`a rule is a principle for a whole layer or kind of file, this one is about one file (${file1}): say what holds in general`);
  const marker = o.check ? `<!-- check: ${o.check.trim()} -->` : "";
  if (marker) {
    const c = checkOf(marker);
    try {
      if (!c) throw new Error();
      new RegExp(c.pattern);
    } catch {
      throw new DpekError(`--check reads: forbid|require|name "<regex>" in <glob>[,<glob>] [except <glob>]; got ${o.check}`);
    }
  }
  if (!o.separate) {
    const key = prefKey(text);
    const same = rules.find((r) => !isOld(r) && sameRule(prefKey(r.text), key));
    if (same) throw new DpekError(`that rule is there already: ${same.file}:${same.line}: ${same.text}\nother words for it: add --replaces ${same.id}; really another rule: add --separate`);
    const against = rules.find((r) => !isOld(r) && opposite(prefKey(r.text), key));
    if (against) throw new DpekError(`it says the opposite of ${against.file}:${against.line}: ${against.text}\nask the user which one counts: --replaces ${against.id} puts this one in its place, --separate keeps both`);
  }
  const written: string[] = [];
  let file: string;
  if (old) {
    file = old.file;
    const body = read(root, file)!;
    const lines = body.replace(/\r\n/g, "\n").split("\n");
    const end = ruleEnd(lines, old.line - 1);
    const kept = marker || lines.slice(old.line - 1, end).join(" ").match(MARKER)?.[0].trim() || "";
    const lead = LIST_ITEM.exec(lines[old.line - 1])?.[1] ?? "";
    lines.splice(old.line - 1, end - old.line + 1, `${lead}${text}${kept ? ` ${kept}` : ""}`);
    save(root, file, lines, eol(body));
    written.push(file);
    // merged: the other rules go, their text is in this one
    for (const x of olds.slice(1)) {
      dropRepoRule(ctx, x.id);
      if (!written.includes(x.file)) written.push(x.file);
    }
  } else {
    const topic = (o.topic ?? "").trim().toLowerCase();
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(topic)) {
      const have = list(root, GUIDELINES, ".md").map((f) => posix.basename(f, ".md"));
      throw new DpekError(`--topic is one word such as architecture, python or testing${have.length ? `; this repository has: ${have.join(", ")}` : ""}`);
    }
    file = topicFile(root, team, topic);
    const there = rules.filter((r) => r.file === file);
    if (there.length >= TOPIC_MAX && !o.separate)
      throw new DpekError([`${topic} has ${there.length} rules, and a topic keeps at most ${TOPIC_MAX}: propose to the user which one this can be merged with, or which can go`, ...there.map((r) => `- ${r.id} ${r.text}`), "merge: dpek guidelines keep '<one sentence for both>' --replaces <id>[,<id>]; take one out: dpek guidelines drop <id>; only when the user wants it anyway: --separate"].join("\n"));
    const nl = team.language === "nl";
    const title = topic.charAt(0).toUpperCase() + topic.slice(1).replace(/-/g, " ");
    const scope = topic === "architecture" ? (nl ? "Hoe deze repository is opgebouwd en welke grenzen gelden." : "How this repository is built up, and which boundaries hold.") : nl ? `Regels van deze repository voor ${topic}.` : `This repository's own rules for ${topic}.`;
    const body = read(root, file) ?? `# ${title}\n\n${scope}\n\n## Rules\n`;
    save(root, file, withKeptRule(body, `- ${text}${marker ? ` ${marker}` : ""}`).split("\n"), eol(body));
    written.push(file);
    if (!reached(root, team, file)) {
      const name = posix.basename(file, ".md");
      const instruction = `${INSTRUCTIONS}/${name}.instructions.md`;
      if (!existsSync(join(root, instruction))) {
        const shipped = builtinGuidelines(team, undefined, { teamFileExists: hasTeamFile(root, team), root }).find((b) => b.topic === topic);
        const applyTo = o.appliesTo?.trim() || (shipped ? applyToOf(shipped.text).join(",") : "") || "**";
        save(root, instruction, ["---", `applyTo: "${applyTo.replace(/"/g, "")}"`, "---", "", `Read and follow [${topic} guidelines](${posix.relative(INSTRUCTIONS, file)}).`]);
        written.push(instruction);
      } else throw new DpekError(`the rule is in ${file}, but ${instruction} does not link to it, so no agent gets it: add the link there`);
    }
  }
  const at = repoRules(root, team).find((r) => r.file === file && r.text === text);
  answer(root, [o.answers, ...olds.map((x) => hash("stale", x.id))]);
  return { file, line: at?.line ?? 0, text, written, ...(old ? { was: old.text } : {}) };
}

/** Takes a rule out: the user said it no longer holds. */
export function dropRepoRule(ctx: Ctx, ref: string): RepoRule {
  const root = repoRoot(ctx.cwd);
  const rule = findRule(root, repoRules(root, loadTeam(root)), ref);
  const body = read(root, rule.file)!;
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  lines.splice(rule.line - 1, ruleEnd(lines, rule.line - 1) - rule.line + 1);
  save(root, rule.file, lines, eol(body));
  answer(root, [hash("stale", rule.id)]);
  return rule;
}

// ---- what waits for an answer ----

const stateFile = (root: string): string => dpekDir(root, "guidelines-review.json");
function readState(root: string): State {
  try {
    const s = JSON.parse(readFileSync(stateFile(root), "utf8")) as State;
    if (s && typeof s.open === "object" && Array.isArray(s.answered)) return s;
  } catch {
    /* nothing yet */
  }
  return { open: {}, answered: [] };
}
function writeState(root: string, s: State, now = Date.now()): void {
  for (const [b, v] of Object.entries(s.open)) if (!v.items.length || now - v.at > FORGET_MS) delete s.open[b];
  s.answered = [...new Set(s.answered)].slice(-300);
  ensureDir(dirname(stateFile(root)));
  writeFileSync(stateFile(root), JSON.stringify(s), "utf8");
}
function answer(root: string, ids: (string | undefined)[]): void {
  const done = ids.filter((x): x is string => !!x);
  if (!done.length) return;
  const s = readState(root);
  s.answered.push(...done);
  for (const v of Object.values(s.open)) v.items = v.items.filter((i) => !done.includes(i.id));
  writeState(root, s);
}

/** The repository paths a rule names between backticks (`cli/src/lib/`); a glob, a placeholder, a URL or a command is none. */
export const pathsIn = (text: string): string[] =>
  [...text.matchAll(/`([^`\s]+)`/g)].map((m) => m[1].replace(/:\d+$/, "").replace(/^\.\//, "").replace(/\/+$/, "")).filter((p) => p.includes("/") && !/[<>{}*$"'=:()|,;\\]/.test(p) && !/^[-/~@]|^\.\.|\/\//.test(p));

type Move = [from: string, to?: string];
/** `git diff --name-status` lines as moves: a deleted file has no target. */
const movesOf = (nameStatus: string): Move[] =>
  nameStatus.split("\n").flatMap((l): Move[] => {
    const [status, from, to] = l.split("\t");
    return /^R/.test(status) ? [[from, to]] : status === "D" ? [[from]] : [];
  });

/** Where a path went according to these moves: undefined when they do not touch it, "" when it is gone. A folder follows most of its files. */
export function wentTo(path: string, moves: Move[]): string | undefined {
  const mine = moves.filter(([from]) => from === path || from.startsWith(`${path}/`));
  if (!mine.length) return undefined;
  const votes = new Map<string, number>();
  for (const [from, to] of mine) {
    const rest = from.slice(path.length);
    const target = to?.endsWith(rest) ? to.slice(0, to.length - rest.length) : "";
    if (target) votes.set(target, (votes.get(target) ?? 0) + 1);
  }
  const [best, n] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  return n * 2 > mine.length ? best : "";
}

/** The rules that no longer fit the code: they name a path that moved or went, or their check looks at files there are none of. */
function staleRules(root: string, rules: RepoRule[], moves: Move[]): ReviewItem[] {
  const out: ReviewItem[] = [];
  const known = new Map<string, string | undefined>();
  const where = (p: string): string | undefined => {
    const now = wentTo(p, moves);
    if (now !== undefined) return now;
    // only a path git once had is stale: `origin/main` or the path of an example never was
    const last = git(root, ["log", "-1", "--format=%H", "--", p], { allowFail: true }).trim();
    return last ? wentTo(p, movesOf(git(root, [...PLAIN_PATHS, "show", "-M", "--format=", "--name-status", last], { allowFail: true }))) ?? "" : undefined;
  };
  let tracked: string[] | undefined;
  for (const rule of rules) {
    if (rule.check) {
      tracked ??= git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { allowFail: true }).split("\0").filter(Boolean);
      if (!tracked.some((f) => rule.check!.in.some((g) => globMatches(g, f)))) {
        out.push({ id: hash("stale", rule.id), kind: "stale", what: `${rule.file}:${rule.line} checks ${rule.check.in.join(",")}, and no file fits that any more`, rule });
        continue;
      }
    }
    const gone: string[] = [];
    let text = rule.text;
    let moved = true;
    for (const p of new Set(pathsIn(rule.text))) {
      if (existsSync(join(root, p)) || existsSync(join(root, posix.dirname(rule.file), p))) continue;
      if (!known.has(p)) known.set(p, where(p));
      const to = known.get(p);
      if (to === undefined) continue;
      const there = to && existsSync(join(root, to));
      gone.push(there ? `${p} is now ${to}` : `${p} is gone`);
      if (there) text = text.split(`\`${p}`).join(`\`${to}`);
      else moved = false;
    }
    if (gone.length) out.push({ id: hash("stale", rule.id), kind: "stale", what: `${rule.file}:${rule.line} is out of date: ${gone.join(", ")}`, rule, ...(moved ? { proposal: text } : {}) });
  }
  return out;
}

const ARCHITECTURE = /(^|\/)architecture(-repo)?\.md$/;

/** What is worth a question to the user in this change, without what they answered before. */
function findItems(ctx: Ctx, root: string, team: TeamConfig, change: { paths: string[]; moves: Move[] }): ReviewItem[] {
  const rules = repoRules(root, team, change.paths);
  const items = staleRules(root, rules, change.moves);
  // what the user said in several chats, at least once in this repository, and is no rule here yet
  for (const p of readPrefs(ctx.env).rules) {
    if (p.status !== "proposed" || p.scope || p.field || p.personal || !p.said.some((s) => s.folder && sameRepo(root, s.folder)) || rules.some((r) => sameRule(prefKey(r.text), p.key))) continue;
    items.push({ id: hash("said", p.key), kind: "said", what: `said in ${new Set(p.said.map((s) => s.session)).size} chats: "${p.text}"` });
  }
  const { answered } = readState(root);
  return items.filter((i) => !answered.includes(i.id));
}
const sameRepo = (root: string, folder: string): boolean => {
  const n = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return n(folder) === n(root) || n(folder).startsWith(`${n(root)}/`);
};

/** The branch's change against its target, what is not committed yet included. */
async function branchChange(ctx: Ctx, root: string, team: TeamConfig): Promise<{ paths: string[]; moves: Move[] }> {
  const { targetHere } = await import("./baseBranch.js");
  let mb = "";
  try {
    const target = targetHere(ctx, root, { branch: branchOf(root), team }).target;
    mb = git(root, ["merge-base", "HEAD", `origin/${target}`], { allowFail: true }).trim();
  } catch {
    /* no target: what is not committed yet */
  }
  const diff = diffWithStatus(root, ["-M", mb || "HEAD"]);
  return { paths: diff.files.map((f) => f.path), moves: movesOf(diff.nameStatus) };
}

export interface Review {
  items: ReviewItem[];
  rules: number;
  architecture: boolean;
}
/** Everything that waits for an answer in this branch, the whole guidance checked against the files and git's history. */
export async function reviewItems(ctx: Ctx): Promise<Review> {
  const root = repoRoot(ctx.cwd);
  const team = loadTeam(root);
  const items = findItems(ctx, root, team, await branchChange(ctx, root, team));
  const s = readState(root);
  s.open[branchOf(root)] = { at: (ctx.now ?? Date.now)(), items };
  writeState(root, s, (ctx.now ?? Date.now)());
  const rules = repoRules(root, team);
  return { items, rules: rules.length, architecture: rules.some((r) => ARCHITECTURE.test(r.file)) };
}

export function formatReview(r: Review): string {
  const start = r.architecture ? [] : ["No architecture rules here yet. When the user wants them: read the folders and entry points, propose 5 to 8 principles that hold for a whole layer as options, and keep only the ones they choose (--topic architecture)."];
  if (!r.items.length) return [`Nothing to settle: ${r.rules} rule(s), every path they name exists.`, ...start].join("\n");
  const out = [`${r.items.length} thing(s) to settle. Put them to the user in ONE question, in their language, then run the command of each answer:`];
  r.items.slice(0, MAX_ITEMS).forEach((i, n) => {
    out.push(`${n + 1}. ${i.what}`);
    if (i.kind === "stale") {
      out.push(`   - ${i.rule!.text}`);
      if (i.proposal) out.push(`   + ${i.proposal}`, `   yes: dpek guidelines review --yes ${i.id}`);
      else out.push(`   reword: dpek guidelines keep '<new text>' --replaces ${i.rule!.id}`);
      out.push(`   no longer a rule: dpek guidelines drop ${i.rule!.id}`);
    } else out.push(`   yes: dpek guidelines keep '<one sentence>' --topic <topic> --answers ${i.id}`);
    out.push(`   no, never ask again: dpek guidelines review --no ${i.id}`);
  });
  if (r.items.length > MAX_ITEMS) out.push(`and ${r.items.length - MAX_ITEMS} more after these: dpek guidelines review again`);
  return [...out, ...start].join("\n");
}

/** The answers of the user: `yes` writes the proposed text of an out-of-date rule, `no` is never asked again. */
export function settle(ctx: Ctx, o: { yes?: string[]; no?: string[] }): string[] {
  const root = repoRoot(ctx.cwd);
  const open = readState(root).open[branchOf(root)]?.items ?? [];
  const find = (id: string): ReviewItem => {
    const i = open.find((x) => x.id === id);
    if (!i) throw new DpekError(`nothing open with id ${id} on this branch: dpek guidelines review lists what is`);
    return i;
  };
  const yes = (o.yes ?? []).map(find);
  const no = (o.no ?? []).map(find);
  for (const i of yes) if (!i.proposal) throw new DpekError(`${i.id} has no proposed text, so the words are the user's: dpek guidelines keep '<one sentence>' ${i.rule ? `--replaces ${i.rule.id}` : `--topic <topic> --answers ${i.id}`}`);
  const out = yes.map((i) => {
    const r = keepRule(ctx, { text: i.proposal!, replaces: i.rule!.id, separate: true, moved: true });
    return `${r.file}:${r.line} now reads: ${r.text}`;
  });
  answer(root, no.map((i) => i.id));
  return [...out, ...no.map((i) => `not asked again: ${i.what}`)];
}

const MAX_TOPICS = 3;
/** What the checks without a rule of their own look for, in a few words. */
const WHY: Record<string, string> = { logging: "not through the team logger", errors: "messages that do not say what to change", reuse: "a new file where an existing one may fit" };

/** The deviations per topic, most files first: the summary stays as short with 80 of them as with one. */
export function byTopic(found: CheckResult["findings"]): { topic: string; why: string; files: number }[] {
  const topics = new Map<string, { rules: Set<string>; files: Set<string> }>();
  for (const f of found) {
    // a rule's own check ends with its place: "<rule> (.github/guidelines/architecture.md:7)" or "(dpek:python:12)"
    const m = f.source === "guideline" ? /^(.*) \((\S+):\d+\)$/.exec(f.message) : null;
    const topic = m ? posix.basename(m[2].replace(/^dpek:/, ""), ".md").replace(/(-repo|\.instructions)$/, "") : f.source;
    const t = topics.get(topic) ?? { rules: new Set<string>(), files: new Set<string>() };
    if (m) t.rules.add(m[1]);
    t.files.add(f.file);
    topics.set(topic, t);
  }
  return [...topics]
    .map(([topic, t]) => ({ topic, why: t.rules.size > 1 ? `${t.rules.size} rules not followed` : t.rules.size ? [...t.rules][0] : WHY[topic] ?? "not followed", files: t.files.size }))
    .sort((a, b) => b.files - a.files);
}

/**
 * After a pull request is made or updated: the rules in a few lines (how many hold for its files, which topics it does not
 * follow, what waits for an answer), for the user, and the one question that goes with it. No linters: the commit ran them.
 */
export async function prSummary(ctx: Ctx): Promise<string[]> {
  try {
    const root = repoRoot(ctx.cwd);
    const { targetHere } = await import("./baseBranch.js");
    const base = targetHere(ctx, root, { branch: branchOf(root), team: loadTeam(root) }).target;
    const check = JSON.parse((await guidelinesCheck(ctx, { base, json: true, linters: false })).text) as CheckResult;
    if (!check.files.length) return [];
    const { items } = await reviewItems(ctx);
    const off = byTopic([...check.findings, ...check.notes]);
    if (!check.rules.length && !off.length && !items.length) return [];
    const some = (n: number, one: string, more: string) => (n ? [`${n} ${n === 1 ? one : more}`] : []);
    const kind = (k: ReviewItem["kind"]) => items.filter((i) => i.kind === k).length;
    const wait = [...some(kind("stale"), "rule out of date", "rules out of date"), ...some(kind("said"), "correction you gave more than once", "corrections you gave more than once")];
    return [
      `guidelines for this pull request: ${check.rules.length} rule(s) for ${check.files.length} changed file(s), ${off.length ? `deviations in ${off.length} topic(s)` : "no deviation found by the checks"}, ${items.length ? `${items.length} thing(s) to settle` : "nothing to settle"}`,
      ...off.slice(0, MAX_TOPICS).map((t) => `- ${t.topic}: ${t.why} (${t.files} file(s))`),
      ...(off.length > MAX_TOPICS ? [`- and ${off.slice(MAX_TOPICS).map((t) => t.topic).join(", ")}`] : []),
      ...(wait.length ? [`- to settle: ${wait.join(", ")}`] : []),
      `Chat only, never in the PR. Up to 5 short lines, one per topic, no locations or individual findings. Include known unchecked deviations, invalidated principles and lasting whole-layer decisions by the user in this chat.${off.length || items.length ? ` Then ONE question with one option per topic: ${[off.length ? "apply its guidelines now or leave it (dpek guidelines check)" : "", items.length ? "settle pending rules (dpek guidelines review)" : ""].filter(Boolean).join("; ")}. Change nothing before the answer.` : " If needed, ask ONCE to apply, change or keep. If none: no question."}`,
    ];
  } catch {
    return []; // the pull request is there: a summary never makes it fail
  }
}

export interface GuidelinesStatus {
  /** the repository's own rules */
  rules: number;
  /** an agent read the rules for its files in the last 8 hours */
  read: boolean;
  /** things that wait for the user's answer on this branch */
  open: number;
}
/** For the sidebar and the status line: local files only, no search. */
export function guidelinesStatus(ctx: Ctx, root = repoRoot(ctx.cwd)): GuidelinesStatus {
  const rules = repoRules(root, loadTeam(root));
  // a rule that was changed by hand since is settled
  const items = (readState(root).open[branchOf(root)]?.items ?? []).filter((i) => !i.rule || rules.some((r) => r.id === i.rule!.id));
  return { rules: rules.length, read: rulesShown(root, (ctx.now ?? Date.now)()), open: items.length };
}

export function statusLine(s: GuidelinesStatus, lang: string): string {
  const nl = lang === "nl";
  if (!s.rules) return nl ? "dpek · nog geen regels in deze repo (/regels)" : "dpek · no rules in this repo yet (/regels)";
  return ["dpek", `${s.rules} ${nl ? "regels" : "rules"}${s.read ? (nl ? " ✓ gelezen" : " ✓ read") : ""}`, s.open ? `${s.open} ${nl ? "te beslissen (/regels)" : "to settle (/regels)"}` : ""].filter(Boolean).join(" · ");
}
export const statusText = (ctx: Ctx): string => statusLine(guidelinesStatus(ctx), outputLanguage(ctx.cwd));
