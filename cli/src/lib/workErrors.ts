import { stripVTControlCharacters } from "node:util";
import { privateLinks } from "./privateSolutions.js";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import type { Ctx } from "./context.js";
import { GENERIC_ERROR, errorSignature, matchFixes, normalizeError, type KnownFix, type Match } from "./errorSignature.js";
import { redact } from "./fabric-redact.js";
import { renameInPlace, withFileLock } from "./fileLock.js";
import { configValue, gitFolders, headBranch } from "./gitFiles.js";
import { hasTeamSources } from "./teamSource.js";
import { withoutTrailing } from "./trailing.js";

/**
 * The work error log: the errors of the user's WORK (a failed pipeline, Fabric job or notebook, Robot, pytest or dbt test),
 * never an error of dpek itself. Everything is on this PC, in the user's dpek config folder, never in a work repository:
 *
 *   errors/<yyyy-mm>.jsonl   one line per error seen (the raw log; a month per file, summarised to counts after 90 days)
 *   errors/index.json        one entry per fingerprint: sample line, first, last, count and, once known, cause and fix
 *   errors/team-index.json   the team's approved errors (a copy of the team repository's index, `dpek errors sync`)
 *   errors/summary.json      the counts of the months that were summarised
 *
 * A lookup reads the two small index files: no process, no network. A write happens only when a command shows a failure.
 * What leaves this PC: a fix goes into the pull request of its branch and, after the merge or `dpek errors publish`, onto
 * the wiki pages; only with a team repository set also into that repository (`dpek errors approve`: a pull request there).
 */

export type ErrorSource = "pipeline" | "fabric-job" | "notebook" | "robot" | "pytest" | "dbt" | "test" | "bug";
export const ERROR_SOURCES: readonly ErrorSource[] = ["pipeline", "fabric-job", "notebook", "robot", "pytest", "dbt", "test"];

/** One error a command just showed. */
export interface SeenError {
  source: ErrorSource;
  message: string;
  repo?: string;
  branch?: string;
  /** what failed, so the same failure read twice counts once: `run 123`, `job <id>`, a test name */
  ref?: string;
}

export type EntryStatus = "new" | "draft" | "approved";

export interface ErrorEntry {
  /** the fingerprint: the same error gets the same id on every PC */
  id: string;
  /** the id an older dpek gave it (every number dropped): moved from there to `id`, and still found by it */
  oldId?: string;
  source: ErrorSource;
  /** the error line as first seen, secrets removed, at most 300 characters */
  message: string;
  first: string;
  last: string;
  count: number;
  lastRef?: string;
  repo?: string;
  branch?: string;
  story?: number;
  /** new: only seen; draft: cause and fix written down on this PC; approved: proposed to the team repository */
  status: EntryStatus;
  title?: string;
  when?: string;
  cause?: string;
  fix?: string;
  links?: string[];
  area?: string;
  /** the pull request that proposed it to the team repository */
  pr?: string;
  /** the branch the fix was written down on (dpek errors learn): its pull request carries the fix */
  fixedOn?: string;
  /** that pull request; after its merge the fix goes to the team repository and the wiki */
  fixedIn?: FixedIn;
  /** the day it went to the team repository with its merged pull request */
  published?: string;
  /** the day its pull request was abandoned: it stays a draft on this PC */
  dropped?: string;
}

/** The pull request a fix rides along with. */
export interface FixedIn {
  org?: string;
  project: string;
  repo: string;
  pr: number;
  url: string;
}

/** An approved error as the team repository keeps it (`<folder>/index.json`). */
export interface TeamEntry {
  id: string;
  source: ErrorSource;
  area: string;
  slug: string;
  title: string;
  error: string;
  when?: string;
  cause: string;
  fix: string;
  first: string;
  last: string;
  count: number;
  links?: string[];
  approved: string;
}

export interface LocalIndex {
  version: 1;
  entries: Record<string, ErrorEntry>;
  /** the month (yyyy-mm) old raw files were last summarised in */
  compactedIn?: string;
}

export interface TeamIndex {
  version: 1;
  entries: TeamEntry[];
  syncedAt?: string;
  /** a failed sync is remembered too, so a failure path never retries it on every error */
  triedAt?: string;
}

export const RAW_KEEP_DAYS = 90;
/** an error nobody wrote a fix for and that was not seen for this long leaves the index */
export const UNSOLVED_KEEP_DAYS = 365;
const MESSAGE_CHARS = 300;

export const errorsDir = (env: NodeJS.ProcessEnv): string => join(configHome(env), "errors");
const indexFile = (env: NodeJS.ProcessEnv) => join(errorsDir(env), "index.json");
export const teamIndexFile = (env: NodeJS.ProcessEnv) => join(errorsDir(env), "team-index.json");
const summaryFile = (env: NodeJS.ProcessEnv) => join(errorsDir(env), "summary.json");
const rawFile = (env: NodeJS.ProcessEnv, month: string) => join(errorsDir(env), `${month}.jsonl`);

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
const day = (iso: string): string => iso.slice(0, 10);

// the folder name may hold a space or two ("Test User") when a path goes on after it; the folders of a build agent or of
// Windows itself (vsts, runner, Public) and a value after "=" (?path=/users/x.py) are no person's
const HOME_FOLDER = /(?<![\w/\\.=-])(?:[a-z]:|\/[a-z])?[\\/](?:users|home)[\\/](?!(?:vsts|runner|azdevops|vssadministrator|public|default|all users)(?![^\\/\s:'"<>|*?]))(?:[^\\/\s:'"<>|*?]+(?: [^\\/\s:'"<>|*?]+){0,2}(?=[\\/])|[^\\/\s:'"<>|*?]+)/gi;
// a mail domain starts with a letter and ends in letters: typescript@5.4.99 and dbt-core@1.7.0 are packages, not people
const EMAIL = /(?<![\w/:@.+-])(?=[\w.+-]*[A-Za-z])[\w.+-]+@[A-Za-z][\w-]*(?:\.[\w-]+)*\.[A-Za-z]{2,}\b(?![\w.-]*(?:\/|:\S))/g;

/**
 * A text as it may be kept and shared (the pull request, the team repository, the wiki): secrets out, a person's own
 * folder as ~ and an e-mail address masked. Every writer of an error line, a cause or a fix goes through it.
 */
export const shareable = (text: string): string => redact(text).replace(HOME_FOLDER, "~").replace(EMAIL, "(e-mail)");

// a fenced block, to its closing fence, else to the end of the text
const FENCED = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm;
// a code span (any number of backticks; a stray backtick opens none) or the mark redact() writes in place of a secret
const CODE_SPAN = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
const SPAN_OR_REDACTED = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|<redacted>/g;

/** "<redacted>" outside the code spans of one line, or one cell of a table row, as a code span of its own. */
const showIn = (piece: string): string =>
  piece.replace(SPAN_OR_REDACTED, (m: string, ticks: string | undefined, at: number) => {
    if (ticks) return m;
    // a stray backtick before it would close a span of as many backticks: the span takes another number
    const stray = new Set((piece.slice(0, at).replace(CODE_SPAN, "").match(/`+/g) ?? []).map((t) => t.length));
    let n = 1;
    while (stray.has(n)) n++;
    return `${"`".repeat(n)}<redacted>${"`".repeat(n)}`;
  });
// a code span ends with its line, and in a table row with its cell (the row is split at "|" before anything else is read)
const showInLines = (text: string): string =>
  text
    .split("\n")
    .map((l) => (/^\s*\|/.test(l) ? l.split(/(?<!\\)\|/).map(showIn).join("|") : showIn(l)))
    .join("\n");

/**
 * Markdown as an Azure DevOps wiki, pull request or repository shows it: "<redacted>" outside a code span is an unknown tag
 * there and shows as nothing, so it is written as a code span. Text inside a code span or a fenced block stays as it is.
 */
export function showRedacted(md: string): string {
  let out = "";
  let from = 0;
  for (const f of md.matchAll(FENCED)) {
    out += showInLines(md.slice(from, f.index)) + f[0];
    from = (f.index ?? 0) + f[0].length;
  }
  return out + showInLines(md.slice(from));
}

/** The error line as it is kept: one line, secrets out, cut. */
export const cleanMessage = (message: string): string => {
  const t = oneLine(shareable(message));
  return t.length > MESSAGE_CHARS ? `${t.slice(0, MESSAGE_CHARS - 3)}...` : t;
};

const idOf = (sig: string): string => (sig.split(" ").filter((w) => w.length > 1).length < 2 ? "" : createHash("sha1").update(sig).digest("hex").slice(0, 10));

/**
 * The id of an error: the line without times, run ids, GUIDs, paths and counts, hashed. The numbers that tell one error
 * from another stay (a 401 is not a 403, exit status 1 not 2, assert 10 == 12 not 10 == 13). "" for a line that says
 * nothing, also one of only numbers: Robot's bare "14 != 12" names no check, and would make every such failure one error.
 */
export const fingerprint = (message: string): string => {
  const sig = errorSignature(cleanMessage(message));
  return sig.split(" ").some((w) => w.length > 1 && /[a-z]/.test(w)) ? idOf(sig) : "";
};

/**
 * The id dpek gave before those numbers counted: every number dropped. Fixes saved under it are still found (idNow,
 * teamEntryOf); for a line without such a number it is the same id.
 */
const oldFingerprint = (message: string): string => idOf(normalizeError(cleanMessage(message)));

/**
 * The id of an entry now: one an older dpek saved under its old id gets the id its own line gives, so a 401 and a 403
 * that shared one old id each get their own. Any other id stays (a Bug's, one of a line cleaned differently since). A line
 * without a digit has the same id in both, so nothing is worked out for it.
 */
const idNow = (id: string, line: string): string => (/\d/.test(line) && id === oldFingerprint(line) ? fingerprint(line) || id : id);

/**
 * The local index with every entry under the id its line gives now: an entry an older dpek saved is read under its new id
 * by every command, also when that error never comes back (a fixed one), and the next write keeps it there with `oldId`.
 * Both ids taken (an older dpek on this PC logged the error again): that entry stays where it is.
 */
function withIdsNow(index: LocalIndex): LocalIndex {
  for (const [key, e] of Object.entries(index.entries)) {
    const id = typeof e?.message === "string" ? idNow(key, e.message) : key;
    if (id === key || index.entries[id]) continue;
    delete index.entries[key];
    index.entries[id] = Object.assign(e, { id, oldId: key });
  }
  return index;
}

/**
 * The team's approved entry of this error: by its id, else by the id an older dpek gave it when the team's line gives
 * this id. The team's list keeps an old id until that error is published again (teamFiles).
 */
function teamEntryOf(entries: TeamEntry[], id: string, message: string): TeamEntry | undefined {
  const hit = entries.find((t) => t.id === id);
  if (hit) return hit;
  const old = oldFingerprint(message);
  return old && old !== id ? entries.find((t) => t.id === old && fingerprint(t.error) === id) : undefined;
}

/** An entry by an id this PC may still be given: its id, or the old id it moved from (a wiki page, an older answer). */
const entryAt = (index: LocalIndex, id: string): ErrorEntry | undefined => index.entries[id] ?? Object.values(index.entries).find((e) => e.oldId === id);

/** An entry by the id a user passes: as entryAt, else the one whose id starts with it. */
export const entryById = (index: LocalIndex, id: string): ErrorEntry | undefined => entryAt(index, id) ?? Object.values(index.entries).find((e) => e.id.startsWith(id));

/** A terminal colour reset or a generic task exit is not a separate cause to diagnose. */
export const isEmptyFailure = (message: string): boolean => {
  const t = stripVTControlCharacters(message).trim();
  return !t || /^Script failed with exit code:\s*\d+\.?$/i.test(t);
};

/** Not a work error: empty, a generic "exited with code 1", or a message of dpek itself. */
export const isWorkError = (message: string): boolean => {
  const t = oneLine(message);
  return !isEmptyFailure(t) && !GENERIC_ERROR.test(t) && !/^dpek\b/i.test(t) && !/\bdpek: /.test(t);
};

/** `feature/123-orders` -> 123 */
export const storyOfBranch = (branch: string | undefined): number | undefined => {
  const m = /(?:^|\/)(\d{1,9})(?:[-_/]|$)/.exec(branch ?? "");
  return m ? Number(m[1]) : undefined;
};

/**
 * The repository's name in a remote url: its last part without ".git" and without one closing slash
 * (`.../_git/Repo%20One` is "Repo One", `host:org/test-repo.git/` is "test-repo"); undefined when the url does not end in
 * a name. Cut with lastIndexOf, not a regex: one that looks for the last part starts again at every character of a long url.
 */
export function repoOfRemote(url: string): string | undefined {
  const path = url.endsWith("/") ? url.slice(0, -1) : url;
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"), path.lastIndexOf(":")) + 1);
  if (!name) return undefined;
  const repo = name.length > ".git".length && name.endsWith(".git") ? name.slice(0, -".git".length) : name;
  try {
    return decodeURIComponent(repo);
  } catch {
    return repo;
  }
}

/** The repository and branch of a folder, read from the files (no process): a failure found on this PC is of that branch. */
export function placeOfFolder(dir: string, env: NodeJS.ProcessEnv): Pick<SeenError, "repo" | "branch"> {
  const f = gitFolders(dir, env);
  if (!f) return {};
  const branch = headBranch(f.gitDir);
  // the repository's name is in its remote: a worktree's folder is named after its branch
  const repo = repoOfRemote(configValue(f, "remote.origin.url", env)?.value?.trim() ?? "");
  return { repo: repo || withoutTrailing(f.root, "/\\").split(/[\\/]/).pop(), ...(branch && branch !== "HEAD" ? { branch } : {}) };
}

/**
 * The line of a failing dbt node as the log keeps it. A data test's own message ("Got 3 results, configured to fail if
 * != 0") is the same for every test, so a message that does not name its node gets the kind and the name in front.
 */
export function dbtErrorLine(f: { kind: string; name: string; message: string }): string {
  if (!f.name || f.message.includes(f.name)) return f.message;
  return `${f.kind} ${f.name}: ${f.message.split("\n").find((l) => l.trim())?.trim() ?? ""}`;
}

export const defaultArea = (source: ErrorSource): string => (source === "pipeline" ? "cicd" : source === "fabric-job" || source === "notebook" ? "fabric" : source === "dbt" ? "dbt" : source === "bug" ? "bugs" : "tests");

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, "")) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1), "utf8");
  renameInPlace(tmp, file);
}

/** index.json as it is on disk. `damaged`: the file is there but is no index (cut off, edited by hand): not an empty log. */
function loadIndex(env: NodeJS.ProcessEnv): { index: LocalIndex; damaged: boolean } {
  const none = (damaged: boolean) => ({ index: { version: 1 as const, entries: {} }, damaged });
  let text: string;
  try {
    text = readFileSync(indexFile(env), "utf8");
  } catch (e) {
    return none((e as NodeJS.ErrnoException).code !== "ENOENT");
  }
  try {
    const i = JSON.parse(text.replace(/^\uFEFF/, "")) as LocalIndex;
    if (i && typeof i.entries === "object" && i.entries) return { index: i, damaged: false };
  } catch {
    /* damaged */
  }
  return none(true);
}

export const readIndex = (env: NodeJS.ProcessEnv): LocalIndex => withIdsNow(loadIndex(env).index);

const BROKEN = "index.json.broken-";

/** The damaged index.json and the name it is kept under at the next write; undefined when the log is fine or not there yet. */
export function damagedIndex(env: NodeJS.ProcessEnv): { file: string; copy: string } | undefined {
  if (!loadIndex(env).damaged) return undefined;
  const file = indexFile(env);
  let stamp = "unknown";
  try {
    stamp = new Date(statSync(file).mtimeMs).toISOString().replace(/[-:]/g, "").slice(0, 15);
  } catch {
    /* no date: still one name */
  }
  return { file, copy: join(errorsDir(env), `${BROKEN}${stamp}`) };
}

/** Earlier logs that could not be read, kept next to the log (newest last). */
export function keptLogs(env: NodeJS.ProcessEnv): string[] {
  try {
    return readdirSync(errorsDir(env)).filter((f) => f.startsWith(BROKEN)).sort().map((f) => join(errorsDir(env), f));
  } catch {
    return [];
  }
}

export function readTeamIndex(env: NodeJS.ProcessEnv): TeamIndex {
  const i = readJson<TeamIndex>(teamIndexFile(env), { version: 1, entries: [] });
  return i && Array.isArray(i.entries) ? i : { version: 1, entries: [] };
}

export function writeTeamIndex(env: NodeJS.ProcessEnv, index: TeamIndex): void {
  mkdirSync(errorsDir(env), { recursive: true });
  writeJson(teamIndexFile(env), index);
}

/**
 * What the raw month logs still know of the errors seen: id, line, source, first, last, count and where. Never a cause or a
 * fix (they are not in those files). The start of a new log after a damaged index.
 */
function fromRawLogs(env: NodeJS.ProcessEnv): LocalIndex {
  const entries: Record<string, ErrorEntry> = {};
  let files: string[] = [];
  try {
    files = readdirSync(errorsDir(env)).filter((f) => /^\d{4}-\d{2}\.jsonl$/.test(f)).sort();
  } catch {
    /* no raw log */
  }
  for (const f of files) {
    for (const line of readFileSync(join(errorsDir(env), f), "utf8").split("\n")) {
      let r: { at?: string; source?: ErrorSource; id?: string; message?: string; repo?: string; branch?: string; story?: number; ref?: string };
      try {
        r = JSON.parse(line);
      } catch {
        continue; // an empty or half-written line
      }
      if (!r?.id || !r.at || !r.message) continue;
      // a line an older dpek wrote has the old id: the error's lines of before and after are one entry
      const id = idNow(r.id, r.message);
      const e = (entries[id] ??= { id, source: r.source ?? "pipeline", message: r.message, first: r.at, last: r.at, count: 0, status: "new" });
      if (r.id !== id && !e.oldId) e.oldId = r.id;
      e.count++;
      if (r.at < e.first) e.first = r.at;
      if (r.at >= e.last) Object.assign(e, { last: r.at, lastRef: r.ref }, r.repo ? { repo: r.repo } : {}, r.branch ? { branch: r.branch } : {}, r.story ? { story: r.story } : {});
    }
  }
  return { version: 1, entries };
}

/** Changes the local index under its lock (two agents may fail at the same moment). */
export function updateIndex<T>(env: NodeJS.ProcessEnv, change: (index: LocalIndex) => T): T {
  const dir = errorsDir(env);
  mkdirSync(dir, { recursive: true });
  return withFileLock(join(dir, "index.lock"), "the work error log", () => {
    // a damaged file is never written over: it is kept next to the new log (a copy that cannot be made stops the write),
    // and the new log starts from what the raw month logs still know
    const damaged = damagedIndex(env);
    if (damaged) copyFileSync(damaged.file, damaged.copy);
    const index = damaged ? fromRawLogs(env) : readIndex(env);
    const out = change(index);
    writeJson(indexFile(env), index);
    return out;
  });
}

/** Off with DPEK_ERROR_LOG=off. A test without its own config folder never writes into the developer's real log. */
export const loggingOn = (env: NodeJS.ProcessEnv): boolean => env.DPEK_ERROR_LOG !== "off" && !(process.env.VITEST && !env.DPEK_CONFIG_HOME && !env.XDG_CONFIG_HOME);

/** What is known about an error that was just seen. */
export interface Noted {
  id: string;
  /** the id an older dpek gave this error: a private note may still be saved under it */
  oldId?: string;
  message: string;
  /** known: cause and fix are written down; seen: it came by before, without a fix; new: the first time */
  state: "known" | "seen" | "new";
  /** saved by this call (not a failed run read a second time) */
  saved?: boolean;
  count: number;
  first: string;
  cause?: string;
  fix?: string;
  link?: string;
  /** where the fix comes from: the team's approved errors, or this PC (a draft is not approved yet) */
  from?: "team" | "approved" | "draft";
  /** not this error, but one with a fix whose line is nearly the same: offered as similar, under its own id */
  near?: Pick<Noted, "cause" | "fix" | "link" | "from"> & { id: string; score: number };
}

const knownFrom = (e: ErrorEntry | undefined, t: TeamEntry | undefined): Pick<Noted, "cause" | "fix" | "link" | "from"> | undefined => {
  if (t) return { cause: t.cause, fix: t.fix, link: t.links?.[0], from: "team" };
  if (e?.cause && e.fix) return { cause: e.cause, fix: e.fix, link: e.links?.[0] ?? e.pr, from: e.status === "approved" ? "approved" : "draft" };
  return undefined;
};

/**
 * The names in an error line (a test, a model, a column: words with an underscore): another name is another error. Sorted
 * by code unit, as a plain sort() does: the joined text is only a key two lines are compared on, so it needs one fixed
 * order that does not depend on the language of the PC (localeCompare's does).
 */
const namesIn = (message: string): string =>
  [...new Set(normalizeError(message).split(" ").filter((w) => /[a-z]_|_[a-z]/.test(w)))].sort((a, b) => Number(a > b) - Number(a < b)).join(" ");

/**
 * The logged errors (or fixes) whose line is this line or nearly is (80% of its words), by the rule of the ids: a 403 is
 * never a 401 with every word in it. Best first; of two as good, the first given.
 */
export const matchWorkErrors = (fixes: KnownFix[], line: string): Match[] => matchFixes(fixes, line, errorSignature);

/**
 * The entry with a fix whose error line is nearly the same (80% of its words) and names the same things: another table
 * in quotes, maybe the same error. Never taken for the error itself: the caller offers it as similar.
 */
function nearFix(index: LocalIndex, team: TeamIndex, message: string): Noted["near"] {
  const names = namesIn(message);
  const fixes = [
    ...team.entries.map((t) => ({ error: t.error, fix: t.id, team: true })),
    ...Object.values(index.entries).filter((e) => e.cause && e.fix).map((e) => ({ error: e.message, fix: e.id, team: false })),
  ].filter((f) => namesIn(f.error) === names);
  const hit = matchWorkErrors(fixes, message)[0];
  if (!hit) return undefined;
  const of = hit.fix as { fix: string; team?: boolean };
  const known = of.team ? knownFrom(undefined, team.entries.find((t) => t.id === of.fix)) : knownFrom(index.entries[of.fix], undefined);
  return known ? { ...known, id: of.fix, score: hit.score } : undefined;
}

/**
 * Writes the errors a command just showed into the log and says what is known about each. Never throws: the log is a help,
 * a full disk or a broken file must not break the command that reads a failing run.
 */
export function recordErrors(env: NodeJS.ProcessEnv, items: SeenError[], nowMs: number): Noted[] {
  if (!loggingOn(env)) return [];
  const seen = items.map(i => ({ ...i, message: stripVTControlCharacters(i.message) })).filter(i => isWorkError(i.message) && fingerprint(i.message));
  if (!seen.length) return [];
  try {
    const at = new Date(nowMs).toISOString().replace(/\.\d+Z$/, "Z");
    const month = at.slice(0, 7);
    const team = readTeamIndex(env);
    return updateIndex(env, (index) => {
      const out: Noted[] = [];
      const raw: string[] = [];
      for (const item of seen) {
        const id = fingerprint(item.message);
        if (out.some((n) => n.id === id)) continue;
        const message = cleanMessage(item.message);
        let e = index.entries[id];
        const again = !!e && !!item.ref && e.lastRef === item.ref; // the same failed run read a second time
        const before = e?.count ?? 0;
        if (!e) e = index.entries[id] = { id, source: item.source, message, first: at, last: at, count: 0, status: "new" };
        if (!again) {
          e.count++;
          e.last = at;
          e.lastRef = item.ref;
          if (item.repo) e.repo = item.repo;
          if (item.branch) e.branch = item.branch;
          const story = storyOfBranch(item.branch);
          if (story) e.story = story;
          raw.push(JSON.stringify({ at, source: item.source, id, message, repo: item.repo, branch: item.branch, story, ref: item.ref }));
        }
        const known = knownFrom(e, teamEntryOf(team.entries, id, item.message));
        const near = known ? undefined : nearFix(index, team, message);
        out.push({ id, ...(e.oldId ? { oldId: e.oldId } : {}), message, state: known ? "known" : before > 0 && !again ? "seen" : "new", ...(!again && before === 0 ? { saved: true } : {}), count: e.count, first: e.first, ...known, ...(near ? { near } : {}) });
      }
      if (raw.length) appendFileSync(rawFile(env, month), `${raw.join("\n")}\n`, "utf8");
      if (index.compactedIn !== month) {
        compact(env, index, nowMs);
        index.compactedIn = month;
      }
      return out;
    });
  } catch {
    return [];
  }
}

/** The private note stores a verified fix without writing a PR section or publishing it. */
const privateFix = (id: string): string => `dpek insights remember --error ${id} --cause "<cause>" --fix "<change>" --proof "<test result>"`;

/**
 * One line per error: the known cause and fix, that it was seen before without a fix, or that it was just saved (the user
 * hears that it is kept: the agent passes these lines on). At most `max` lines.
 */
export function knownLines(noted: Noted[], max = 2): string[] {
  const out: string[] = [];
  for (const n of noted) {
    if (n.state === "known") {
      const tag = n.from === "draft" ? ", your draft" : "";
      const cause = oneLine(n.cause ?? "");
      out.push(`known error [${n.id}${tag}]: ${cause}${/[.!?]$/.test(cause) ? "" : "."} Fix: ${oneLine(n.fix ?? "")}${n.link ? ` (see ${n.link})` : ""}`);
    } else if (n.near) {
      // a near hit is another error's fix: said as similar, under that error's id, with the way to write this one down
      const cause = oneLine(n.near.cause ?? "");
      out.push(`similar to known error [${n.near.id}${n.near.from === "draft" ? ", your draft" : ""}] (${Math.round(n.near.score * 100)}% of its words): ${cause}${/[.!?]$/.test(cause) ? "" : "."} Fix: ${oneLine(n.near.fix ?? "")}${n.near.link ? ` (see ${n.near.link})` : ""} Not the same error: after a successful retest, save privately: ${privateFix(n.id)}`);
    } else if (n.state === "seen") out.push(`seen before [${n.id}]: ${n.count}x since ${day(n.first)}, no fix written down yet (after a successful retest, save privately: ${privateFix(n.id)})`);
    else if (n.saved) out.push(`error saved [${n.id}]: new on this PC. If retest passes, save privately: ${privateFix(n.id)}`);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * At a commit: the errors of this branch from the last week that have no fix written down yet, one line each (at most 2),
 * so the fix of this commit is kept. Never throws.
 */
export function openErrorLines(env: NodeJS.ProcessEnv, branch: string | undefined, nowMs: number): string[] {
  if (!branch || !loggingOn(env)) return [];
  try {
    const week = new Date(nowMs - 7 * 86_400_000).toISOString();
    const team = readTeamIndex(env);
    const pending = Object.values(readIndex(env).entries)
      .filter((e) => e.branch === branch && !e.fix && e.last >= week && !teamEntryOf(team.entries, e.id, e.message));
    const links = privateLinks(env, pending);
    return pending.filter(e => links.get(e.id) !== "solution")
      .sort((a, b) => b.last.localeCompare(a.last))
      .slice(0, 2)
      .map((e) => `error [${e.id}] of this branch has no fix saved yet (${oneLine(e.message).slice(0, 80)}): if this commit fixes it, after a successful retest save privately: ${privateFix(e.id)}`);
  } catch {
    return [];
  }
}

/** What a command calls where it shows a failure: log it, get the lines to print under it. No process, no network. */
export function noteWorkErrorsNow(ctx: { env: NodeJS.ProcessEnv; now?: () => number }, items: SeenError[]): string[] {
  const noted = recordErrors(ctx.env, items, (ctx.now ?? Date.now)());
  const links = privateLinks(ctx.env, noted);
  const lines = knownLines(noted.filter(n => n.state === "known" || links.get(n.id) !== "solution"));
  for (const n of noted.slice(0, 2)) {
    const linked = links.get(n.id);
    if (linked) lines.push((linked === "solution" ? "Private solution notes available" : "Private note available") + ": dpek insights recall " + n.id);
  }
  return lines;
}

/**
 * The same for a command that already talks to Azure DevOps or Fabric: when a team repository is set on this PC and its
 * copy of the approved errors is older than a day, that copy is fetched first (one read, at most once a day).
 */
export async function noteWorkErrors(ctx: Ctx, items: SeenError[]): Promise<string[]> {
  if (!loggingOn(ctx.env) || !items.some((i) => isWorkError(i.message))) return [];
  try {
    if (hasTeamSources(ctx.env)) {
      const t = await import("./workErrorsTeam.js");
      if (t.teamSyncDue(ctx)) await t.autoSync(ctx);
    }
  } catch {
    /* the copy is a help */
  }
  return noteWorkErrorsNow(ctx, items);
}

// ---- growth ----------------------------------------------------------------------------------------------------------

interface MonthSummary {
  total: number;
  bySource: Record<string, number>;
  byError: Record<string, number>;
}

export const readSummary = (env: NodeJS.ProcessEnv): Record<string, MonthSummary> => readJson<{ months?: Record<string, MonthSummary> }>(summaryFile(env), {}).months ?? {};

/**
 * Keeps the log small: a raw month file whose last day is more than 90 days ago becomes counts in summary.json and is
 * removed; an error without a fix that was not seen for a year leaves the index. Runs once per month, on a write.
 */
export function compact(env: NodeJS.ProcessEnv, index: LocalIndex, nowMs: number): { summarised: string[]; dropped: number } {
  const dir = errorsDir(env);
  const summarised: string[] = [];
  const months = readSummary(env);
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    const m = /^(\d{4})-(\d{2})\.jsonl$/.exec(f);
    if (!m) continue;
    const monthEnd = Date.UTC(Number(m[1]), Number(m[2]), 1); // the first day of the next month
    if (nowMs - monthEnd < RAW_KEEP_DAYS * 86_400_000) continue;
    const sum: MonthSummary = months[`${m[1]}-${m[2]}`] ?? { total: 0, bySource: {}, byError: {} };
    for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as { source?: string; id?: string };
        sum.total++;
        if (r.source) sum.bySource[r.source] = (sum.bySource[r.source] ?? 0) + 1;
        if (r.id) sum.byError[r.id] = (sum.byError[r.id] ?? 0) + 1;
      } catch {
        /* a half-written line */
      }
    }
    months[`${m[1]}-${m[2]}`] = sum;
    summarised.push(f);
  }
  if (summarised.length) {
    writeJson(summaryFile(env), { version: 1, months });
    for (const f of summarised) rmSync(join(dir, f), { force: true });
  }
  let dropped = 0;
  for (const e of Object.values(index.entries)) {
    if (e.status === "new" && nowMs - Date.parse(e.last) > UNSOLVED_KEEP_DAYS * 86_400_000) {
      delete index.entries[e.id];
      dropped++;
    }
  }
  return { summarised, dropped };
}

// ---- reading and learning --------------------------------------------------------------------------------------------

export interface ErrorRow {
  id: string;
  oldId?: string;
  source: ErrorSource;
  status: EntryStatus | "team";
  count: number;
  first: string;
  last: string;
  message: string;
  title?: string;
  when?: string;
  cause?: string;
  fix?: string;
  links?: string[];
  area?: string;
  repo?: string;
  branch?: string;
  story?: number;
  pr?: string;
}

/** Everything known on this PC: the local entries, and the team's approved errors that were never seen here. Most seen first. */
export function allRows(env: NodeJS.ProcessEnv): ErrorRow[] {
  const local = readIndex(env).entries;
  const rows: ErrorRow[] = Object.values(local).map((e) => ({ ...e }));
  for (const t of readTeamIndex(env).entries) {
    // a team entry under the id an older dpek gave is shown under the id its line gives now, as this PC's entries are
    const id = idNow(t.id, t.error);
    const mine = rows.find((r) => r.id === id);
    // the team's text wins over a local draft of the same error: it is the approved one
    if (mine) Object.assign(mine, { status: "team" as const, title: t.title, when: t.when, cause: t.cause, fix: t.fix, links: t.links, area: t.area });
    else rows.push({ id, ...(id !== t.id ? { oldId: t.id } : {}), source: t.source, status: "team", count: t.count, first: t.first, last: t.last, message: t.error, title: t.title, when: t.when, cause: t.cause, fix: t.fix, links: t.links, area: t.area });
  }
  return rows.sort((a, b) => b.count - a.count || b.last.localeCompare(a.last));
}

/** A row by the id a user passes: its id, the old id its entry moved from, else the one whose id starts with it. */
export const rowById = (rows: ErrorRow[], id: string): ErrorRow | undefined => rows.find((r) => r.id === id) ?? rows.find((r) => r.oldId === id) ?? rows.find((r) => r.id.startsWith(id));

/** Rows whose error line, title, cause or fix holds every word of the query, or whose error line is nearly the query. */
export function searchRows(rows: ErrorRow[], query: string): ErrorRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const near = new Set(matchFixes(rows.map((r) => ({ error: r.message, fix: r.id })), query).map((m) => m.fix.fix));
  return rows.filter((r) => r.id === query.trim() || near.has(r.id) || words.every((w) => `${r.message} ${r.title ?? ""} ${r.cause ?? ""} ${r.fix ?? ""}`.toLowerCase().includes(w)) || sameWords(query, `${r.message} ${r.title ?? ""}`));
}

/**
 * A short query of an error that differs only in what changes per run ("KeyError: 'orders_20261205'" for the logged
 * "KeyError: 'orders_20261201' in load_orders"): every word of the normalised query is a word of the normalised error.
 */
export function sameWords(query: string, text: string): boolean {
  const q = normalizeError(query).split(" ").filter((w) => w.length > 1);
  if (!q.length) return false;
  const t = new Set(normalizeError(text).split(" "));
  return q.every((w) => t.has(w));
}

export interface Lesson {
  id?: string;
  /** without an id: the error line itself (an error that was never logged) */
  error?: string;
  source?: ErrorSource;
  cause: string;
  fix: string;
  when?: string;
  title?: string;
  area?: string;
  links?: string[];
  /** the branch the fix is on: its pull request carries it */
  fixedOn?: string;
}

/** The area of an error of this PC's own setup: kept in the local list only. */
export const ENVIRONMENT_AREA = "environment";

/** Words that say it was this PC, wherever the failure ran. */
const LOCAL_SAID = /\b(on (this|the|my) (pc|machine|laptop)|locally|local (setup|environment|machine)|az login|not signed in|sign(ed)? in again)/i;
/** The setup of a checkout: counts only where the failure ran on this PC (a pipeline step `pip install x` is a fix of the work). */
const LOCAL_SETUP = /\b(virtual ?env(ironment)?|venv|system python|site-packages|pip install|uv sync|npm (ci|install)|not installed|install (the |project )?(test )?dependenc|(shell|runner|command)[^.]{0,40}tim(ed|e) ?out)/i;
/** The PATH variable as it is written, not the word "path". */
const PATH_VARIABLE = /(?<![\w./\\-])(?:\$env:PATH|\$\{?PATH\}?|%PATH%|PATH)(?![\w/\\-])/;
const LOCAL_SYMPTOM = /ModuleNotFoundError|No module named|is not recognized as|command not found|not signed in|az login/i;
/** Where the failure ran on Azure DevOps or Fabric itself: a missing module there is a fix of the work, not of this PC. */
const REMOTE_SOURCES: readonly ErrorSource[] = ["pipeline", "fabric-job", "notebook", "bug"];

/**
 * An error of this PC's setup, not of the work: a missing module because the worktree has no virtual environment, the
 * system Python, a tool that is not installed or not on the PATH, not signed in, a timeout of the local runner. Its fix
 * ("install the dependencies in the venv") is no part of a pull request, so it never goes into one, nor onto the wiki
 * (seen: a pull request whose "Fixed errors" listed "No module named ..." of the developer's own laptop).
 * An area the user gave decides: `--area environment` is one, any other area is the user's word that it is the work.
 * A failure that ran on Azure DevOps or Fabric is this PC's only when cause or fix say so in words ("on this PC",
 * "az login"): an install step or a path in its fix is the work.
 */
export function isEnvironmentError(e: Pick<ErrorEntry, "source" | "message" | "cause" | "fix" | "area">): boolean {
  if (e.area) return e.area === ENVIRONMENT_AREA;
  const told = `${e.cause ?? ""} ${e.fix ?? ""}`;
  if (LOCAL_SAID.test(told)) return true;
  if (REMOTE_SOURCES.includes(e.source)) return false;
  return LOCAL_SETUP.test(told) || PATH_VARIABLE.test(told) || LOCAL_SYMPTOM.test(e.message);
}

/** A fix without an id is attached only to an error logged this recently. */
export const RECENT_ERROR_MS = 3_600_000;

/**
 * `dpek errors learn` without an id: the one error it can only mean, or none. It is never "the error logged last" (that
 * was once an unrelated one): only when exactly one error was logged in the last hour for this branch (an error whose
 * branch is not known counts too; outside a branch: every error of the last hour). `last`: the 3 logged last, to ask which.
 */
export function recentError(env: NodeJS.ProcessEnv, branch: string | undefined, nowMs: number): { one?: ErrorEntry; last: ErrorEntry[] } {
  const all = Object.values(readIndex(env).entries).sort((a, b) => b.last.localeCompare(a.last));
  const since = new Date(nowMs - RECENT_ERROR_MS).toISOString();
  const recent = all.filter((e) => e.last >= since && (!branch || !e.branch || e.branch === branch));
  return { ...(recent.length === 1 ? { one: recent[0] } : {}), last: all.slice(0, 3) };
}

/**
 * Writes cause and fix of an error down as a local draft: of the error with this id, or of the error line itself. Never
 * of a guessed error (the caller asks which, see recentError). Nothing leaves this PC here.
 */
export function learn(env: NodeJS.ProcessEnv, l: Lesson, nowMs: number): ErrorEntry {
  const at = new Date(nowMs).toISOString().replace(/\.\d+Z$/, "Z");
  return updateIndex(env, (index) => {
    let e: ErrorEntry | undefined;
    if (l.error) {
      const id = fingerprint(l.error);
      if (!id || !isWorkError(l.error)) throw new Error(`'${oneLine(l.error).slice(0, 80)}' is not an error line of your work (too short, generic, or a dpek message); pass the line the log prints`);
      e = index.entries[id] ?? (index.entries[id] = { id, source: l.source ?? "pipeline", message: cleanMessage(l.error), first: at, last: at, count: 1, status: "new" });
    } else if (l.id) {
      e = entryById(index, l.id);
      if (!e) throw new Error(`no logged error with id '${l.id}' (dpek errors list shows them)`);
    } else throw new Error('which error? pass its id (dpek errors list) or the line itself: dpek errors learn --error "<error line>" --cause "..." --fix "..."');
    e.cause = oneLine(shareable(l.cause));
    e.fix = shareable(l.fix).trim();
    // written down again after its pull request was abandoned: it goes with the pull request of this branch now
    if (e.dropped) {
      delete e.dropped;
      delete e.fixedIn;
    }
    if (l.when) e.when = oneLine(shareable(l.when));
    if (l.title) e.title = oneLine(shareable(l.title));
    if (l.area) e.area = slugOf(l.area);
    // an error of this PC's setup stays in the local list: no branch, so no pull request and no wiki
    if (isEnvironmentError(e)) e.area = ENVIRONMENT_AREA;
    else if (l.fixedOn && !e.published) e.fixedOn = l.fixedOn;
    const links = [...(e.links ?? []), ...(l.links ?? []), ...(e.story && !(e.links ?? []).concat(l.links ?? []).some((x) => x.includes(String(e!.story))) ? [`AB#${e.story}`] : [])];
    if (links.length) e.links = [...new Set(links.map(oneLine).filter(Boolean))];
    if (e.status === "new") e.status = "draft";
    return { ...e };
  });
}

export function forget(env: NodeJS.ProcessEnv, id: string): boolean {
  return updateIndex(env, (index) => {
    const e = entryAt(index, id);
    if (!e) return false;
    delete index.entries[e.id];
    return true;
  });
}

export const slugOf = (s: string): string =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .filter(Boolean)
    .slice(0, 8)
    .join("-")
    .slice(0, 60);

// ---- the team repository's files (pure) ------------------------------------------------------------------------------

/** team.yaml `knownErrors`: where the approved errors and the FAQ live in the team repository, and the wiki page of the FAQ. */
export interface KnownErrorsSettings {
  folder: string;
  faqFile: string;
  wikiProject?: string;
  wikiName?: string;
  wikiPage?: string;
}

export function settingsOf(team: Record<string, unknown> | undefined): KnownErrorsSettings {
  const k = (team?.knownErrors ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const path = (v: unknown, fallback: string) => (str(v) ?? fallback).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return { folder: path(k.folderInTeamRepository, "known-errors"), faqFile: path(k.faqFileInTeamRepository, "FAQ.md"), wikiProject: str(k.wikiProject), wikiName: str(k.wikiName), wikiPage: str(k.wikiPage) };
}

const T = (nl: boolean) =>
  nl
    ? { error: "Fout", when: "Wanneer", cause: "Oorzaak", fix: "Oplossing", seen: "Gezien", status: "Status", links: "Links", first: "eerste", last: "laatste", times: "aantal", approved: "Goedgekeurd op", source: "bron", file: "Bestand", faq: "FAQ: bekende fouten", index: "Bekende fouten", generated: "Gegenereerd door `dpek errors approve` uit", edit: "wijzig de items daar, niet dit bestand", none: "-", details: "details" }
    : { error: "Error", when: "When", cause: "Cause", fix: "Fix", seen: "Seen", status: "Status", links: "Links", first: "first", last: "last", times: "count", approved: "Approved on", source: "source", file: "File", faq: "FAQ: known errors", index: "Known errors", generated: "Generated by `dpek errors approve` from", edit: "change the items there, not this file", none: "-", details: "details" };

const cell = (s: string) => oneLine(s).replace(/\|/g, "\\|");
const code = (s: string) => `\`${oneLine(s).replace(/`/g, "'")}\``;

/** A draft as the team keeps it (an entry of an older version is cleaned here). The title is the user's, else the start of the error line. */
export function toTeamEntry(e0: ErrorEntry, taken: Set<string>, today: string): TeamEntry {
  const e = { ...e0, message: cleanMessage(e0.message), ...(e0.title ? { title: shareable(e0.title) } : {}), ...(e0.when ? { when: shareable(e0.when) } : {}), ...(e0.cause ? { cause: shareable(e0.cause) } : {}), ...(e0.fix ? { fix: shareable(e0.fix) } : {}) };
  const title = e.title || oneLine(e.message).slice(0, 80);
  const area = e.area || defaultArea(e.source);
  let slug = slugOf(title) || e.id;
  if (taken.has(`${area}/${slug}`)) slug = `${slug}-${e.id.slice(0, 6)}`;
  return { id: e.id, source: e.source, area, slug, title, error: e.message, when: e.when, cause: e.cause ?? "", fix: e.fix ?? "", first: day(e.first), last: day(e.last), count: e.count, links: e.links, approved: today };
}

/** A team entry as it is written out again: one an older version kept as it came is cleaned; its id and file name stay. */
export const cleanTeamEntry = (t: TeamEntry): TeamEntry => ({ ...t, title: shareable(t.title), error: cleanMessage(t.error), cause: shareable(t.cause), fix: shareable(t.fix), ...(t.when ? { when: shareable(t.when) } : {}) });

export function renderItem(t: TeamEntry, nl: boolean): string {
  const w = T(nl);
  return [
    `# ${t.title}`,
    "",
    `- ${w.error}: ${code(t.error)}`,
    `- Id: ${t.id} (${w.source}: ${t.source})`,
    "",
    `## ${w.when}`,
    "",
    t.when || w.none,
    "",
    `## ${w.cause}`,
    "",
    t.cause,
    "",
    `## ${w.fix}`,
    "",
    t.fix,
    "",
    `## ${w.seen}`,
    "",
    `${w.first}: ${t.first}, ${w.last}: ${t.last}, ${w.times}: ${t.count}`,
    "",
    `## ${w.status}`,
    "",
    `${w.approved} ${t.approved}`,
    "",
    `## ${w.links}`,
    "",
    ...(t.links?.length ? t.links.map((l) => `- ${l}`) : [w.none]),
    "",
  ].join("\n");
}

const mostSeen = (a: TeamEntry, b: TeamEntry) => b.count - a.count || b.last.localeCompare(a.last) || a.title.localeCompare(b.title);

export function renderAreaIndex(area: string, entries: TeamEntry[], nl: boolean): string {
  const w = T(nl);
  const rows = entries.filter((e) => e.area === area).sort(mostSeen);
  return [`# ${w.index}: ${area}`, "", `| ${w.error} | ${w.cause} | ${w.seen} | ${w.file} |`, "|---|---|---|---|", ...rows.map((e) => `| ${cell(e.title)} | ${cell(e.cause)} | ${e.count}x, ${w.last} ${e.last} | [${e.slug}.md](${e.slug}.md) |`), ""].join("\n");
}

export function renderFaq(entries: TeamEntry[], s: KnownErrorsSettings, nl: boolean): string {
  const w = T(nl);
  const out = [`# ${w.faq}`, "", `${w.generated} \`${s.folder}/\`; ${w.edit}.`, ""];
  for (const area of [...new Set(entries.map((e) => e.area))].sort()) {
    out.push(`## ${area}`, "");
    for (const e of entries.filter((x) => x.area === area).sort(mostSeen)) {
      out.push(`### ${e.title}`, "", `- ${w.error}: ${code(e.error)}`, ...(e.when ? [`- ${w.when}: ${oneLine(e.when)}`] : []), `- ${w.cause}: ${oneLine(e.cause)}`, `- ${w.fix}: ${oneLine(e.fix)}`, `- ${w.seen}: ${e.count}x, ${w.last} ${e.last} ([${w.details}](${s.folder}/${e.area}/${e.slug}.md))`, "");
    }
  }
  return out.join("\n");
}

/**
 * The files of the team repository after these drafts are approved: one file per error, an INDEX.md per touched area (most
 * seen first), the machine index and the FAQ. An error the team has already keeps its file name; its text and counts are
 * replaced.
 */
export function teamFiles(current: TeamEntry[], drafts: ErrorEntry[], s: KnownErrorsSettings, nl: boolean, today: string): { entries: TeamEntry[]; added: TeamEntry[]; files: Record<string, string> } {
  // the index, INDEX.md and the FAQ are written again from every entry, also those an older version kept as they came
  const entries = current.map(cleanTeamEntry);
  const added: TeamEntry[] = [];
  // a team that keeps its pipeline errors in "pipeline" (before cicd was the name) keeps one folder for them
  const legacy = current.some((e) => e.area === "pipeline");
  for (const d0 of drafts) {
    // a draft an older dpek saved under its old id goes in under the id its line gives now, the one every PC reads it by
    const d = { ...d0, id: idNow(d0.id, d0.message), ...(!d0.area && d0.source === "pipeline" && legacy ? { area: "pipeline" } : {}) };
    // the team's entry of this error, also under the id an older dpek gave it: it gets the new id in its own file
    const same = teamEntryOf(entries, d.id, d.message);
    const at = same ? entries.indexOf(same) : -1;
    const taken = new Set(entries.filter((_, i) => i !== at).map((e) => `${e.area}/${e.slug}`));
    const t = toTeamEntry(d, taken, today);
    if (at >= 0) {
      // the same file as before, and never fewer sightings than the team already counted
      t.area = d.area ? t.area : entries[at].area;
      t.slug = entries[at].area === t.area ? entries[at].slug : t.slug;
      t.count = Math.max(t.count, entries[at].count);
      t.first = [t.first, entries[at].first].sort()[0];
      entries[at] = t;
    } else entries.push(t);
    added.push(t);
  }
  entries.sort((a, b) => a.area.localeCompare(b.area) || a.slug.localeCompare(b.slug));
  // an entry whose text the cleaning changed: its own file and its area's INDEX.md get the clean text too, not only the
  // index and the FAQ (they held the secret since it was approved)
  const raw = new Map(current.map((t) => [t.id, JSON.stringify(t)]));
  const rewrite = [...added, ...entries.filter((t) => !added.includes(t) && raw.has(t.id) && raw.get(t.id) !== JSON.stringify(t))];
  const files: Record<string, string> = {};
  for (const t of rewrite) files[`${s.folder}/${t.area}/${t.slug}.md`] = showRedacted(renderItem(t, nl));
  for (const area of new Set(rewrite.map((t) => t.area))) files[`${s.folder}/${area}/INDEX.md`] = showRedacted(renderAreaIndex(area, entries, nl));
  files[`${s.folder}/index.json`] = `${JSON.stringify({ version: 1, entries }, null, 1)}\n`;
  files[s.faqFile] = showRedacted(renderFaq(entries, s, nl));
  return { entries, added, files };
}

export function parseTeamIndex(text: string | null | undefined): TeamEntry[] {
  if (!text) return [];
  try {
    const j = JSON.parse(text.replace(/^﻿/, "")) as { entries?: TeamEntry[] };
    return Array.isArray(j.entries) ? j.entries.filter((e) => e && typeof e.id === "string" && typeof e.cause === "string" && typeof e.fix === "string") : [];
  } catch {
    return [];
  }
}
