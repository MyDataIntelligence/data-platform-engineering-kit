// Round 0 of "refine met vragen" (skills/story/references/vragen.md): every fact the agent needs before it asks the team's
// questions, in one call (`dpek story refine-facts --id <n> --json`). Deterministic, no model: the class of the story, the
// blocks of the nu-straks build-up as known / guess / open with their source, what a code search found, the related
// stories, the triggers of the technical questions, the budget of questions and which lookups failed and why. What the CLI
// cannot read itself (Fabric, dbt, a pipeline) is named as a lookup for the agent, with its command.
import { LABELS, chars, groupLines, htmlText, type Lang } from "./storyBuildUp.js";
import { factsOf, type Related } from "./storyRelated.js";

/** A refactor or code move without data change; a table or model; orchestration or a schedule; a report; research or vague. */
export type StoryClass = "A" | "B" | "C" | "D" | "E";
export const CLASS_NAMES: Record<StoryClass, { nl: string; en: string }> = {
  A: { nl: "refactor of code verplaatsen, geen datawijziging", en: "refactor or code move, no data change" },
  B: { nl: "tabel of model nieuw of gewijzigd", en: "table or model new or changed" },
  C: { nl: "orkestratie of planning", en: "orchestration or schedule" },
  D: { nl: "rapport of semantisch model", en: "report or semantic model" },
  E: { nl: "onderzoek of nog vaag", en: "research or still vague" },
};

export type BlockState = "known" | "guess" | "open";
/** The blocks a question can be about, each tied to the round that asks it. */
export type BlockName = "size" | "where" | "role" | "why" | "table" | "approach" | "scope" | "criteria" | "together";
export interface Block {
  block: BlockName;
  state: BlockState;
  /** where the state comes from: "story text", "search code", "story related", "comment Aanpak", ... */
  source: string;
  value?: string;
}

export const ROUNDS = [
  { round: 1, name: { nl: "Klopt dit", en: "Is this right" }, blocks: ["size", "where"] as BlockName[] },
  { round: 2, name: { nl: "Waarom", en: "Why" }, blocks: ["role", "why"] as BlockName[] },
  { round: 3, name: { nl: "Techniek", en: "Technique" }, blocks: ["table", "approach"] as BlockName[] },
  { round: 4, name: { nl: "Wat hoort erbij", en: "What belongs to it" }, blocks: ["scope"] as BlockName[] },
  { round: 5, name: { nl: "Bewijs", en: "Proof" }, blocks: ["criteria"] as BlockName[] },
  { round: 6, name: { nl: "Grootte en volgorde", en: "Size and order" }, blocks: ["size", "together"] as BlockName[] },
] as const;

/** One fact lookup: done by the CLI (ok, failed with why, skipped with why) or left to the agent with its command. */
export interface Lookup {
  name: string;
  state: "ok" | "failed" | "skipped" | "agent";
  command: string;
  why?: string;
}

export interface Found {
  term?: string;
  places?: number;
  repos: { name: string; files: number }[];
  kinds: { kind: string; files: number }[];
}

/** What the text of the story itself says, before any lookup. */
export interface StoryText {
  title: string;
  description: string;
  criteria: string;
  /** the comments of the story (html); the Aanpak comment among them */
  comments: string[];
  otherAuthor?: string;
}

const has = (re: RegExp, t: string) => re.test(t);

// the words that make a class; each a whole word or word start, in Dutch and English
const RESEARCH_TITLE = /^\s*(?:onderzoek|research|spike|uitzoeken|investigate)\b/i;
const REPORT = /(?<![\p{L}\d_])(?:rapport\w*|report\w*|semantic model|semantisch model|dashboard\w*|power ?bi|pbix|dax|measure|meetwaarde)(?![\p{L}\d_])/iu;
const ORCHESTRATION = /(?<![\p{L}\d_])(?:schedule\w*|planning|orkestr\w*|orchestr\w*|trigger\w*|cron|afhankelijkheid|dependenc\w*|draait (?:na|voor|om)|runs? (?:after|before)|volgorde van de (?:runs?|jobs?)|\d{1,2}:\d{2})(?![\p{L}\d_])/iu;
const DATA = /(?<![\p{L}\d_])(?:tabel\w*|table\w*|kolom\w*|column\w*|dbt|bronze|silver|gold|lakehouse|merge|upsert|incremente\w*|grain|rij(?:en)?|rows?|datamodel|model(?:len)?)(?![\p{L}\d_])/iu;
const LAYER = /(?<![\p{L}\d_])(?:bronze|silver|gold|lakehouse|dbt[- ]model\w*)(?![\p{L}\d_])/iu;
const REFACTOR = /(?<![\p{L}\d_])(?:refactor\w*|verplaats\w*|move|één plek|one place|opschon\w*|clean ?up|hernoem\w*|rename|config\w*|dubbele code|duplicat\w*)(?![\p{L}\d_])/iu;

/** The class of a story from its title and text; `why` names the words that decided it (a test holds it). */
export function classify(s: Pick<StoryText, "title" | "description" | "criteria">, tables = 0): { class: StoryClass; why: string } {
  const text = `${s.title}\n${htmlText(s.description)}\n${htmlText(s.criteria)}`;
  if (RESEARCH_TITLE.test(s.title)) return { class: "E", why: `title starts with "${RESEARCH_TITLE.exec(s.title)![0].trim()}"` };
  // the shipped criterion "één nachtrun in de testomgeving" names no report, schedule or table: it is read without it
  const plain = text.replace(/tests? groen[^\n]*/gi, "");
  // the zodat part is the reason, not the object of the change: "zodat rapporten niet dubbel tellen" makes no report story
  const object = plain.replace(/\b(?:zodat|so that)\b[^\n]*/gi, "");
  const w = (re: RegExp, t = object) => re.exec(t)?.[0];
  // the title names the object: a report or a schedule there decides before a table the story reads from
  if (w(REPORT, s.title)) return { class: "D", why: `title names "${w(REPORT, s.title)}"` };
  if (w(ORCHESTRATION, s.title)) return { class: "C", why: `title names "${w(ORCHESTRATION, s.title)}"` };
  // the facts before the words: a table, a layer or a dbt model makes it a data story, whatever report or run time it names
  if (tables > 0) return { class: "B", why: `names ${tables} table(s)` };
  if (w(LAYER)) return { class: "B", why: `names "${w(LAYER)}"` };
  if (w(REPORT)) return { class: "D", why: `names "${w(REPORT)}"` };
  if (w(ORCHESTRATION)) return { class: "C", why: `names "${w(ORCHESTRATION)}"` };
  if (w(DATA)) return { class: "B", why: `names "${w(DATA)}"` };
  if (w(REFACTOR) || /<code\b/i.test(s.description)) return { class: "A", why: w(REFACTOR) ? `names "${w(REFACTOR)}"` : "shows code, names no data" };
  return { class: "E", why: "names no code, table, schedule or report: still vague" };
}

const SENTENCE = /^\s*(?:als|as an?)\s+(.+?)\s+(?:wil ik|i want)\b(.*?)(?:,?\s*\b(?:zodat|so that)\b\s*(.*))?$/i;
const VAGUE_WHY = /^(?:het )?(?:beter|makkelijker|sneller|duidelijker|mooier|netter|better|easier|faster|cleaner|nicer)\b[\s\w]{0,20}\.?$/i;
const GENERIC_ROLE = /^(?:een |de |a |an |the )?(?:gebruiker|user|persoon|iemand|someone|<rol>|<role>)$/i;
// the label with its colon; "(na open vraag)" / "(after open question)" is a marker on a criterion, never a question
const OPEN_Q = new RegExp(`(?<!\\((?:na|after) )\\b(?:${LABELS.nl.openQuestion}|${LABELS.en.openQuestion})\\s*:\\s*([^\\n]*)`, "gi");

/** The "Open vraag: ..." lines of a text, in order (the text after the label). */
export function openQuestions(text: string): string[] {
  return [...text.matchAll(OPEN_Q)].map((m) => m[1].trim().replace(/\s*[·|].*$/, "")).filter((x, i, a) => /\p{L}/u.test(x) && a.indexOf(x) === i);
}

/** The text of a description with every table cell on its own line, so a label in a cell starts a line of its own. */
export const cellText = (html: string): string => htmlText(html.replace(/<\/t[dh]\s*>/gi, (m) => `${m}\n`));

/** "<n> open vragen" on the Omvang line: the count the story itself says (the questions may live in open-vragen.md). */
export function saidOpenCount(text: string): number {
  const size = labelledLine(text, [LABELS.nl.size, LABELS.en.size]) ?? "";
  return Number(/(\d+)\s+open (?:vragen|questions)\b/i.exec(size)?.[1] ?? 0);
}

/** The open questions of a description (html) and their count: never lower than what the Omvang line says. */
export function openOf(html: string): { questions: string[]; count: number } {
  const text = cellText(html);
  // the block "Open vragen" with its list, and the lines "Open vraag: ..." of a story written before
  const block = new RegExp(`<p\\b[^>]*>\\s*(?:<[^>]+>\\s*)*(?:${LABELS.nl.openQuestions}|${LABELS.en.openQuestions})\\s*:?\\s*(?:<[^>]+>\\s*)*</p>\\s*<(ol|ul)\\b[^>]*>([\\s\\S]*?)</\\1>`, "i").exec(html);
  const listed = block ? [...block[2].matchAll(/<li\b[^>]*>([\s\S]*?)(?=<li\b|<\/li>|$)/gi)].map((m) => htmlText(m[1]).replace(/\s+/g, " ").trim()).filter((x) => /\p{L}/u.test(x)) : [];
  const questions = [...new Set([...listed, ...openQuestions(text)])];
  return { questions, count: Math.max(questions.length, saidOpenCount(text)) };
}

/** "Open vragen: 1 · klaar om te schatten" / "Open vragen: 2 · nog niet te schatten". */
export function verdictLine(open: number, lang: Lang): string {
  const L = LABELS[lang];
  if (lang === "nl") return `${L.openQuestions}: ${open} · ${open >= 2 ? "nog niet te schatten" : "klaar om te schatten"}`;
  return `${L.openQuestions}: ${open} · ${open >= 2 ? "not ready to size yet" : "ready to size"}`;
}

/** An Omvang that says it cannot be sized: "nog niet te schatten: 3 open vragen", "open question(s)". */
const NOT_SIZED = /nog niet te schatten|not ready to size|open (?:vraag|vragen|questions?)\b/i;

/** A labelled line of the description ("Omvang: ...", "Waar: ..."), its value. */
function labelledLine(text: string, labels: string[]): string | undefined {
  for (const line of text.split("\n")) {
    const m = /^\s*\**\s*([^:·*]{1,30}?)\s*\**\s*:\s*\**\s*(.*)$/.exec(line);
    if (m && labels.some((l) => l.toLowerCase() === m[1].trim().toLowerCase())) return m[2].trim();
  }
  return undefined;
}

/** The blocks of the build-up as known / guess / open, from the text and the lookups. */
export function blocksOf(s: StoryText, found: Found, related: Related[]): Block[] {
  const text = htmlText(s.description);
  const first = text.split("\n").find((l) => l.trim()) ?? "";
  const m = SENTENCE.exec(first.replace(/\s+/g, " "));
  const role = m?.[1]?.trim();
  const why = m?.[3]?.replace(/\([^()]*\)\s*$/, "").trim();
  const out: Block[] = [];
  const add = (block: BlockName, state: BlockState, source: string, value?: string) => out.push({ block, state, source, ...(value ? { value } : {}) });

  // Klopt dit: Omvang and Waar, from the story or from the search
  const size = labelledLine(text, [LABELS.nl.size, LABELS.en.size, LABELS.nl.time, LABELS.en.time]);
  if (size && /\d/.test(size) && !NOT_SIZED.test(size)) add("size", "known", "story text", size);
  else if (found.places !== undefined) add("size", "guess", "search code", `${found.places}`);
  else add("size", "open", size ? "story text (no number)" : "nothing found");
  // Verwijzingen > Code, or the line "Waar: ..." of a story written before the groups
  const where = groupLines(text, "code").join(" · ") || labelledLine(text, [LABELS.nl.where, LABELS.en.where]);
  if (where) add("where", "known", "story text", where);
  else if (found.repos.length) add("where", "guess", "search code", found.repos.map((r) => r.name).join(", "));
  else add("where", "open", "nothing found");

  // Waarom: the role and the zodat
  if (role && !GENERIC_ROLE.test(role)) add("role", "known", "story text", role);
  else add("role", role ? "guess" : "open", role ? "story text (generic role)" : "no sentence");
  if (why && !/open (?:vraag|question)/i.test(why) && !VAGUE_WHY.test(why) && why.split(/\s+/).length >= 4) add("why", "known", "story text", why);
  else add("why", why ? "guess" : "open", why ? "story text (vague)" : "no zodat");

  // Techniek: the Nu | Straks table and the Aanpak comment
  const table = /<table\b[\s\S]*?<\/table>/i.exec(s.description)?.[0];
  const cells = table ? [...table.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => htmlText(c[1]).trim()) : [];
  const body = cells.slice(2);
  if (body.length >= 2 && body.every((c) => c && !/open (?:vraag|question)/i.test(c))) add("table", "known", "story text");
  else add("table", body.some(Boolean) ? "guess" : "open", body.some(Boolean) ? "story text (one side)" : "no table");
  const approach = s.comments.map(htmlText).find((c) => new RegExp(`^\\s*(?:${LABELS.nl.approach}|${LABELS.en.approach})\\b`, "i").test(c));
  if (approach && chars(approach) > 40) add("approach", "known", "comment Aanpak");
  else add("approach", approach ? "guess" : "open", approach ? "comment Aanpak (short)" : "no Aanpak comment");

  // Wat hoort erbij: said in the text or the comment, else open only when there is something to leave out
  const scopeSaid = /\b(?:buiten scope|out of scope|niet in deze story|not in this story)\b/i.test(`${text}\n${approach ?? ""}`);
  const choice = found.repos.length > 1 || found.kinds.length > 1 || related.length > 0;
  if (scopeSaid) add("scope", "known", "story text");
  else add("scope", choice ? "open" : "known", choice ? "more than one repository, kind or story found" : "nothing found to leave out");

  // Bewijs: the criteria field
  const items = [...s.criteria.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((x) => htmlText(x[1]));
  const crit = items.length ? items : htmlText(s.criteria).split("\n").filter((l) => l.trim());
  if (crit.length >= 2 && crit.length <= 4) add("criteria", "known", "criteria field", `${crit.length}`);
  else add("criteria", crit.length ? "guess" : "open", crit.length ? `criteria field (${crit.length})` : "criteria field empty");

  // Samen met: an order Azure DevOps holds is known; an overlap without an order is a guess
  const unordered = related.filter((r) => !r.order);
  if (!related.length) add("together", "known", "story related: none");
  else add("together", unordered.length ? "guess" : "known", "story related", related.map((r) => `#${r.id}`).join(", "));
  return out;
}

/** The words in a story that trigger a technical question (round 3); each a fact of the text, never a guess. */
export function triggersOf(s: StoryText): Record<string, boolean> {
  const t = `${s.title}\n${htmlText(s.description)}\n${htmlText(s.criteria)}`.replace(/tests? groen[^\n]*/gi, "");
  return {
    write: has(/\b(?:merge|upsert|insert|overwrite|overschrijf\w*|schrijft|schrijven|write\w*|append)\b/i, t),
    incremental: has(/\b(?:incremente\w*|watermark|delta[- ]load|alleen nieuwe|only new)\b/i, t),
    history: has(/\b(?:histori\w*|backfill|oude data|old data|terug in de tijd)\b/i, t),
    external: has(/\b(?:api|sftp|ftp|extern\w*|leverancier|supplier|vendor|bronbestand|source file)\b/i, t),
    environments: has(/\b(?:dev|test|acc|prod|omgeving\w*|environment\w*)\b/i, t),
    inPlace: has(/\b(?:alter table|migrat\w*|in place|bestaande (?:data|rijen)|existing (?:data|rows))\b/i, t),
  };
}

/** The search term of a story: "zoek op <term>" under Waar, else a code span or table it names. */
export function searchTermOf(html: string): string | undefined {
  const text = htmlText(html);
  const where = /(?:zoek op|search for)\s+`?([^`·\n,]+)`?/i.exec(text)?.[1]?.trim();
  if (where) return where.replace(/[`'"]/g, "").trim();
  const facts = factsOf(html);
  for (const kind of ["term", "table", "file"] as const) for (const [k, v] of facts) if (v === kind && k.length >= 4) return k;
  return undefined;
}

/** The kind of a file a search found, as a team says it: notebooks, pipelines, scripts, sql, ... */
export function kindOfPath(path: string): string {
  if (/\.Notebook\//i.test(path) || /\.ipynb$/i.test(path)) return "notebooks";
  if (/\.DataPipeline\//i.test(path)) return "pipelines";
  if (/\.(?:SemanticModel|Report)\//i.test(path) || /\.pbix$/i.test(path)) return "reports";
  if (/\.ya?ml$/i.test(path)) return "yaml";
  if (/\.py$/i.test(path)) return "scripts";
  if (/\.sql$/i.test(path)) return "sql";
  return (/\.([a-z0-9]+)$/i.exec(path)?.[1] ?? "other").toLowerCase();
}

/** The places, repositories and kinds of the files a code search found. */
type Hit = { repository?: string; path?: string; matches?: number };
export function foundOf(term: string | undefined, rows: Hit[] | undefined, count?: number): Found {
  if (!rows) return { term, repos: [], kinds: [] };
  const tally = (key: (r: Hit) => string) => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const places = rows.reduce((n, r) => n + Math.max(1, r.matches ?? 1), 0);
  return {
    term,
    places: Math.max(places, count ?? 0),
    repos: tally((r) => r.repository ?? "?").map(([name, files]) => ({ name, files })),
    kinds: tally((r) => kindOfPath(r.path ?? "")).map(([kind, files]) => ({ kind, files })),
  };
}

export interface Budget {
  max: number;
  why: string;
  /** `most`: the most questions this round may ask (research keeps 3 for its own round, so round 2 gets at most 1) */
  rounds: { round: number; name: string; ask: boolean; blocks: BlockName[]; why: string; most?: number }[];
}

/**
 * How many questions at most, and which rounds are asked: 6 at most; a small story 3; research or vague 5; no block open or
 * guessed: none. A round is skipped when all its blocks are known; round 1 is asked whenever any question is.
 */
export function budgetOf(cls: StoryClass, blocks: Block[], found: Found, related: Related[], lang: Lang): Budget {
  const state = (b: BlockName) => blocks.find((x) => x.block === b)?.state ?? "known";
  const unknown = blocks.filter((b) => b.state !== "known");
  const small = (found.places ?? Infinity) <= 5 && found.repos.length <= 1 && related.length === 0;
  const large = (found.places ?? 0) > 20 || found.kinds.length >= 3 || found.repos.length >= 3;
  const nl = lang === "nl";
  let max = 6;
  let why = nl ? "hooguit 6" : "at most 6";
  if (!unknown.length) {
    max = 0;
    why = nl ? "alles is bekend" : "everything is known";
  } else if (cls === "E") {
    max = 5;
    why = nl ? "onderzoek of vaag: hooguit 5" : "research or vague: at most 5";
  } else if (small) {
    max = 3;
    why = nl ? "kleine story: hooguit 3" : "small story: at most 3";
  }
  const rounds = ROUNDS.map((r) => {
    const name = nl ? r.name.nl : r.name.en;
    const blocksHere = [...r.blocks];
    const open = blocksHere.filter((b) => state(b) !== "known");
    if (!max) return { round: r.round, name, ask: false, blocks: blocksHere, why: nl ? "geen vragen" : "no questions" };
    if (r.round === 1) {
      // nothing searched or nothing found: no count to confirm, the question is where it is
      const searched = found.places !== undefined && found.places > 0;
      return { round: 1, name, ask: true, blocks: blocksHere, most: 1, why: searched ? (nl ? "altijd" : "always") : nl ? "niets gezocht of gevonden: vraag waar het zit" : "nothing searched or found: ask where it is" };
    }
    // research: 1 (round 1) + at most 1 (round 2) + 3 (research questions) = 5, so Tijd and Uitkomst always get their question
    if (cls === "E" && r.round === 2) return { round: 2, name, ask: open.length > 0, blocks: blocksHere, most: 1, why: open.length ? `${open.map((b) => `${b} ${state(b)}`).join(", ")}; ${nl ? "onderzoek: hooguit 1" : "research: at most 1"}` : nl ? "bekend" : "known" };
    if (cls === "E" && r.round >= 3) return { round: r.round, name, ask: r.round === 3, blocks: blocksHere, ...(r.round === 3 ? { most: 3 } : {}), why: nl ? (r.round === 3 ? "onderzoek: vraag, tijd, uitkomst" : "onderzoek: vervangen door ronde 3") : r.round === 3 ? "research: question, time, outcome" : "research: replaced by round 3" };
    if (r.round === 6) {
      const trigger = large || related.some((x) => !x.order);
      return { round: 6, name, ask: trigger, blocks: blocksHere, why: trigger ? (large ? (nl ? "groot" : "large") : nl ? "overlap zonder volgorde" : "overlap without an order") : nl ? "geen aanleiding" : "no trigger" };
    }
    return { round: r.round, name, ask: open.length > 0, blocks: blocksHere, why: open.length ? open.map((b) => `${b} ${state(b)}`).join(", ") : nl ? "bekend" : "known" };
  });
  return { max, why, rounds };
}

/** The one line before the first question. */
export function summaryLine(found: Found, related: Related[], budget: Budget, lang: Lang): string {
  const nl = lang === "nl";
  const parts: string[] = [];
  if (found.places !== undefined) parts.push(nl ? `${found.places} plekken` : `${found.places} places`);
  if (found.kinds.length) parts.push(nl ? `${found.kinds.length} soorten` : `${found.kinds.length} kinds`);
  if (found.repos.length) parts.push(`${found.repos.length} repos`);
  if (related.length) parts.push(nl ? `${related.length} ${related.length === 1 ? "story die overlapt" : "stories die overlappen"}` : `${related.length} overlapping ${related.length === 1 ? "story" : "stories"}`);
  const head = parts.length ? `${nl ? "Gevonden" : "Found"}: ${parts.join(", ")}.` : nl ? "Gevonden: niets te tellen." : "Found: nothing to count.";
  if (!budget.max) return `${head} ${nl ? "Alles wat het team straks wil weten staat er al: geen vragen." : "Everything the team will want to know is there: no questions."}`;
  return `${head} ${nl ? `Ik vraag alleen wat het team straks wil weten en ik niet kon vinden: hooguit ${budget.max} vragen.` : `I only ask what the team will want to know and I could not find: at most ${budget.max} questions.`}`;
}

/** The lookups the agent does itself (Fabric, dbt, pipelines, a file), per class, with the commands the CLI has. */
export function agentLookups(cls: StoryClass, tables: string[], files: string[]): Lookup[] {
  const out: Lookup[] = [];
  const t = tables[0];
  if (cls === "B") {
    out.push({ name: "dbt lineage", state: "agent", command: `dpek dbt lineage ${t ? t.split(".").pop() : "<model>"} --json`, why: "a dbt project: who reads the model (only in a repository with dbt_project.yml)" });
    out.push({ name: "fabric columns", state: "agent", command: `dpek fabric lakehouse columns --workspace <W> --lakehouse <L> --table ${t ?? "<table>"}`, why: "the columns and their types" });
    out.push({ name: "fabric row", state: "agent", command: `dpek fabric sql --workspace <W> --item <lakehouse> --query "select top 1 * from ${t ?? "<table>"}"`, why: "one real row for the Nu cell (T-SQL; the Livy route turns TOP into LIMIT)" });
    out.push({ name: "duplicates", state: "agent", command: `dpek fabric sql --workspace <W> --item <lakehouse> --query "select count(*) n from (select <key> from ${t ?? "<table>"} group by <key> having count(*) > 1) d"`, why: "the number of keys that occur more than once (the Nu cell; the duplicate question when above 0)" });
    out.push({ name: "duplicate keys", state: "agent", command: `dpek fabric sql --workspace <W> --item <lakehouse> --query "select top 5 <key>, count(*) n from ${t ?? "<table>"} group by <key> having count(*) > 1 order by n desc"`, why: "example keys for the duplicate question (\"<klant_id 1042> staat 2 keer ...\")" });
  }
  if (cls === "C") {
    out.push({ name: "pipelines", state: "agent", command: "dpek pipeline list --top 20", why: "the real flow and what runs before" });
    out.push({ name: "fabric jobs", state: "agent", command: "dpek fabric jobs --workspace <W> --item <I>", why: "when it runs now and how long" });
  }
  if (cls === "D") out.push({ name: "fabric definition", state: "agent", command: "dpek fabric item definition --workspace <W> --item <report or semantic model>", why: "which tables and measures the report uses" });
  for (const f of files.slice(0, 2)) out.push({ name: `learn item ${f}`, state: "agent", command: `dpek learn item ${f} --json`, why: "what the file does and who uses it" });
  out.push({ name: "refine context", state: "agent", command: "dpek refine context --id <n>", why: "the feature, its other stories and pull requests" });
  return out;
}

const STOPWORDS = new Set(["moet", "moeten", "wordt", "worden", "staat", "staan", "welke", "wanneer", "waarom", "hoeveel", "should", "which", "where", "there", "their", "after", "before", "story", "deze", "dezelfde", "nieuwe", "alleen"]);
const sig = (t: string) => new Set(t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9_.]+/).filter((w) => w.length >= 5 && !STOPWORDS.has(w)));
const AFTER_OPEN = /\((?:na open vraag|after open question)\b[^)]*\)/i;

/**
 * The consistency check of the end: a criterion may not depend on an open question unless it says so ("(na open vraag)").
 * A criterion that shares two or more words of five letters or more with an open question, unmarked, is named (1-based).
 */
export function dependsOnOpen(criteria: string[], open: string[]): { criterion: number; question: number }[] {
  const out: { criterion: number; question: number }[] = [];
  for (const [i, c] of criteria.entries()) {
    if (AFTER_OPEN.test(c)) continue;
    const cw = sig(c);
    const q = open.findIndex((o) => [...sig(o)].filter((w) => cw.has(w)).length >= 2);
    if (q >= 0) out.push({ criterion: i + 1, question: q + 1 });
  }
  return out;
}
