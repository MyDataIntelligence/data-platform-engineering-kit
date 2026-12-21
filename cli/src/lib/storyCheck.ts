// The read-back of a nu-straks story (lib/storyBuildUp.ts): what Azure DevOps really holds, one line per check. ✓ holds,
// ✗ differs, "!" too long, "i" for information. Never a refusal: the agent repairs and refines again. Used after every
// refine with the build-up (lib/refineExtras.ts) and by the read-only `dpek story check --id <n>`.
import type { AdoClient } from "./ado.js";
import { dependsOnOpen, openOf } from "./refineFacts.js";
import { chars, htmlText, LABELS, type Lang, type StoryLimits, unescapeHtml } from "./storyBuildUp.js";

export interface StoredStory {
  id: number;
  url: string;
  description: string;
  criteria: string;
  comments: { id: number; text: string; by?: Who }[];
  attachments: { name: string; url: string }[];
  /** the signed-in user: only their own Aanpak comment is counted when the story also holds someone else's */
  me?: Who;
  /** the Definition of Done field of the work item, when it holds something */
  dod?: string;
}

/** A user as Azure DevOps names one: in connectionData, System.CreatedBy and a comment's createdBy. */
export interface Who {
  id?: string;
  uniqueName?: string;
  displayName?: string;
}

/** The same user: the same id, else the same account name. Unknown on either side is not the same. */
export const sameUser = (a: Who | undefined, b: Who | undefined): boolean => !!a && !!b && ((!!a.id && a.id === b.id) || (!!a.uniqueName && String(a.uniqueName).toLowerCase() === String(b.uniqueName ?? "").toLowerCase()));

/** The signed-in user (connectionData); undefined when it cannot be read. */
export async function signedIn(c: AdoClient): Promise<Who | undefined> {
  try {
    const u = (await c.getOrg<{ authenticatedUser?: { id?: string; providerDisplayName?: string; properties?: { Account?: { $value?: string } } } }>("connectionData")).authenticatedUser;
    if (!u?.id) return undefined;
    return { id: u.id, uniqueName: u.properties?.Account?.$value, displayName: u.providerDisplayName };
  } catch {
    return undefined;
  }
}

const T = {
  nl: {
    sentence: (s: string) => `de zin staat bovenaan (${s})`,
    noSentence: "de beschrijving begint niet met de zin \"Als <rol> wil ik <wat>, zodat <waarom>.\": zet die als eerste alinea",
    bold: "Als, wil ik en zodat staan vet",
    notBold: "Als, wil ik en zodat staan niet vet: schrijf **Als** ... **wil ik** ..., **zodat** ...",
    oneMark: "hooguit één zin is gemarkeerd",
    manyMarks: (n: number) => `${n} zinnen gemarkeerd, hooguit 1: markeer alleen de zin die het probleem benoemt (==zin==)`,
    bareCode: (cell: string, x: string) => `${cell}: "${x}" staat er zonder uitleg: schrijf een gewone zin, of zeg erbij wat het is`,
    noRules: "geen strepen in de beschrijving",
    rules: "een streep (---) in de beschrijving: haal hem weg, de blokken hebben hun eigen naam",
    sizeOpen: (l: string) => `"open:" in ${l}: wat nog uitgezocht moet worden hoort onder Open vragen`,
    oldLabels: (x: string) => `${x} hoort nu onder Verwijzingen (Code, Toelichting, Gerelateerd)`,
    numbered: "de acceptatiecriteria zijn een genummerde lijst",
    notNumbered: "de acceptatiecriteria zijn geen genummerde lijst: schrijf 1. 2. 3., zonder [ ]",
    dod: (n: number) => `Definition of Done in zijn eigen veld (${n} regels)`,
    dodNone: "geen Definition of Done in een eigen veld (het type heeft dat veld niet, of het is leeg)",
    dodInside: "Definition of Done staat in de beschrijving: die hoort in zijn eigen veld (kop ## Definition of Done)",
    table: "de tabel Nu | Straks heeft twee kolommen",
    noTable: "geen tabel Nu | Straks: één rij met de koppen Nu | Straks en één rij met in elke cel een gewone zin",
    tableCols: (n: number) => `de tabel Nu | Straks heeft ${n} kolommen, niet 2: schrijf een | in een cel als \\|`,
    size: (l: string) => `${l} staat er, op één regel`,
    noSize: (l: string) => `geen regel ${l}`,
    sizeLines: (l: string) => `${l} staat niet op één regel: houd het bij één regel`,
    rule: "een streep (---) scheidt vertellen en naslaan",
    noRule: "geen streep (---) onder Omvang: wat je vertelt staat erboven, Details, Waar en Zie ook eronder",
    lines: (n: number, max: number) => `${n} regels tot en met de tabel en Omvang (hooguit ${max})`,
    tooMany: (n: number, max: number) => `${n} regels tot en met de tabel en Omvang, hooguit ${max}: kort in, of zet het in de reactie Aanpak`,
    noPoints: "geen punten, uren of dagen in de beschrijving",
    points: (x: string) => `"${x}" in de beschrijving: geen punten, uren of dagen (die horen bij de schatting van het team)`,
    empty: (x: string) => `"${x}" is leeg: laat het blok weg`,
    detailsFirst: "Details staat als eerste onder de streep",
    detailsNotFirst: "Details staat niet als eerste onder de streep: zet die regel bovenaan, dan staat hij nog op het eerste scherm",
    approachOne: (l: string) => `precies één comment "${l}"`,
    approachNone: (l: string) => `geen comment "${l}": schrijf de aanpak in een bestand en geef het mee met --comment-file`,
    approachMany: (l: string, n: number) => `${n} comments "${l}": er hoort er één, bijgewerkt bij elke refine`,
    approachOthers: (l: string, n: number) => `${n} comment(s) "${l}" van iemand anders niet meegeteld (alleen die van jou wordt bijgewerkt)`,
    attached: (n: number) => `${n} bijlage(n) onder Verwijzingen hangen aan de story`,
    notAttached: (x: string) => `onder Verwijzingen genoemd, maar niet aan de story gehangen: ${x}`,
    linksOk: (n: number) => `${n} link(s) naar een reactie of bijlage wijzen naar de goede`,
    linkWrong: (x: string) => `de link "${x}" wijst niet naar zijn reactie of bijlage`,
    commentNote: "een link naar een comment is de werkitem-pagina met de comments; een adres van één comment is niet nagekeken",
    criteria: (n: number) => `${n} acceptatiecriteria in hun eigen veld`,
    criteriaCount: (n: number, a: number, b: number) => `${n} acceptatiecriteria, het moeten er ${a} tot ${b} zijn`,
    criteriaEmpty: "het veld acceptatiecriteria is leeg: 2 tot 4 vinkjes, het eerste in gewone taal voor de product owner",
    criteriaInside: "acceptatiecriteria staan in de beschrijving: zet ze in hun eigen veld (kop ## Acceptatiecriteria)",
    open: (n: number) => `nog niet klaar om te schatten: ${n} open vragen (stel eerst een onderzoek voor)`,
    afterOpen: (c: number, q: number) => `criterium ${c} lijkt af te hangen van open vraag ${q}: zet er "(na open vraag)" achter als dat zo is`,
    tooLong: (what: string, n: number, max: number, todo: string) => `! te lang: ${what} ${n} van ${max} tekens; ${todo}`,
    tooManyLines: (what: string, n: number, max: number) => `! te lang: ${what} ${n} van ${max} regels; houd het bij ${max} regels`,
    shorten: "kort het in",
    toComment: "kort het in of zet het in de comment",
    toAttachment: "zet de rest in een bijlage",
    blocks: { sentence: "de zin", cell: "cel", size: "Omvang", above: "tot en met de tabel en Omvang", line: "regel", criterion: "criterium", approach: "reactie Aanpak" },
  },
  en: {
    sentence: (s: string) => `the sentence comes first (${s})`,
    noSentence: 'the description does not start with the sentence "As a <role>, I want <what>, so that <why>.": put it first',
    bold: "As a, I want and so that are bold",
    notBold: "As a, I want and so that are not bold: write **As a** ..., **I want** ..., **so that** ...",
    oneMark: "at most one sentence is marked",
    manyMarks: (n: number) => `${n} sentences marked, at most 1: mark only the sentence that names the problem (==sentence==)`,
    bareCode: (cell: string, x: string) => `${cell}: "${x}" stands there unexplained: write a plain sentence, or say what it is`,
    noRules: "no rule lines in the description",
    rules: "a rule (---) in the description: take it out, the blocks have their own names",
    sizeOpen: (l: string) => `"open:" in ${l}: what still has to be found out goes under Open questions`,
    oldLabels: (x: string) => `${x} now goes under References (Code, Explanation, Related)`,
    numbered: "the acceptance criteria are a numbered list",
    notNumbered: "the acceptance criteria are not a numbered list: write 1. 2. 3., without [ ]",
    dod: (n: number) => `Definition of Done in its own field (${n} lines)`,
    dodNone: "no Definition of Done in a field of its own (the type has no such field, or it is empty)",
    dodInside: "the Definition of Done is inside the description: it belongs in its own field (heading ## Definition of Done)",
    table: "the Now | Later table has two columns",
    noTable: "no Now | Later table: one row with the headers Now | Later and one row with a plain sentence in each cell",
    tableCols: (n: number) => `the Now | Later table has ${n} columns, not 2: write a | inside a cell as \\|`,
    size: (l: string) => `${l} is there, on one line`,
    noSize: (l: string) => `no ${l} line`,
    sizeLines: (l: string) => `${l} is not on one line: keep it to one line`,
    rule: "a rule (---) separates telling and looking up",
    noRule: "no rule (---) below Size: what you tell goes above it, Details, Where and See also below",
    lines: (n: number, max: number) => `${n} lines up to the table and Size (at most ${max})`,
    tooMany: (n: number, max: number) => `${n} lines up to the table and Size, at most ${max}: shorten it, or move it into the Approach comment`,
    noPoints: "no points, hours or days in the description",
    points: (x: string) => `"${x}" in the description: no points, hours or days (they belong to the team's estimate)`,
    empty: (x: string) => `"${x}" is empty: leave the block out`,
    detailsFirst: "Details is the first line below the rule",
    detailsNotFirst: "Details is not the first line below the rule: put it on top, so it is still on the first screen",
    approachOne: (l: string) => `exactly one "${l}" comment`,
    approachNone: (l: string) => `no "${l}" comment: write the approach in a file and pass it with --comment-file`,
    approachMany: (l: string, n: number) => `${n} "${l}" comments: there should be one, updated on every refine`,
    approachOthers: (l: string, n: number) => `${n} "${l}" comment(s) by someone else not counted (only yours is updated)`,
    attached: (n: number) => `${n} attachment(s) named under References are attached`,
    notAttached: (x: string) => `named under References but not attached: ${x}`,
    linksOk: (n: number) => `${n} link(s) to a comment or attachment point at the right one`,
    linkWrong: (x: string) => `the link "${x}" does not point at its comment or attachment`,
    commentNote: "a link to a comment is the work item page with its comments; an address of one comment is not verified",
    criteria: (n: number) => `${n} acceptance criteria in their own field`,
    criteriaCount: (n: number, a: number, b: number) => `${n} acceptance criteria, there should be ${a} to ${b}`,
    criteriaEmpty: "the acceptance criteria field is empty: 2 to 4 checkboxes, the first in plain language for the product owner",
    criteriaInside: "acceptance criteria are inside the description: put them in their own field (heading ## Acceptance criteria)",
    open: (n: number) => `not ready to size yet: ${n} open questions (propose a research first)`,
    afterOpen: (c: number, q: number) => `criterion ${c} seems to depend on open question ${q}: add "(after open question)" when it does`,
    tooLong: (what: string, n: number, max: number, todo: string) => `! too long: ${what} ${n} of ${max} characters; ${todo}`,
    tooManyLines: (what: string, n: number, max: number) => `! too long: ${what} ${n} of ${max} lines; keep it to ${max} lines`,
    shorten: "shorten it",
    toComment: "shorten it or move it into the comment",
    toAttachment: "move the rest into an attachment",
    blocks: { sentence: "the sentence", cell: "cell", size: "Size", above: "up to the table and Size", line: "line", criterion: "criterion", approach: "Approach comment" },
  },
};

const SENTENCE = /^(?:als|as an?)\b[\s\S]*\b(?:wil ik|i want)\b[\s\S]*\b(?:zodat|so that)\b/i;
const OWN_TABLE = /^(?:nu|now|dit zien we|what we see)\b/i;
// an estimate: a number of points anywhere; hours or days only where they size the work (the Omvang line, "geschat op ...").
// "hooguit 2 dagen" (a research's time box), the urgency after the sentence ("3 dagen geen data") and the examples in the
// table cells ("elke 2 uur") say what happens, not how long the work takes.
const POINTS = /\b\d+(?:[.,]\d+)?\s*(?:story ?points?|punten|points?|pts|sp)\b/i;
const DURATION = /(?<!(?:hooguit|at most|maximaal|max\.?|uiterlijk|within|binnen)\s{1,3})\b\d+(?:[.,]\d+)?\s*(?:uur|uren|hours?|hrs?|dagen|dag|days?|d|h)\b/i;
const SIZING = /\b(?:geschat|schatting|inschatting|estimated?|estimate)\b/i;
const EMPTY = /^(?:-|–|n\.?v\.?t\.?|n\/a|nvt|tbd|nb|niets|none|geen|geen (?:extra )?(?:bijlagen?|details)|no (?:extra )?(?:attachments?|details))\.?$/i;

/** The top-level blocks of a field: paragraphs, tables, code, lists, headings, quotes, rules. */
function blocksOf(html: string): { tag: string; inner: string; raw: string }[] {
  const out: { tag: string; inner: string; raw: string }[] = [];
  const re = /<(p|div|table|pre|ul|ol|h[1-6]|blockquote)\b[^>]*>([\s\S]*?)<\/\1\s*>|<hr\b[^>]*>/gi;
  for (const m of html.matchAll(re)) out.push(m[0].toLowerCase().startsWith("<hr") ? { tag: "hr", inner: "", raw: m[0] } : { tag: m[1].toLowerCase(), inner: m[2], raw: m[0] });
  return out;
}

/** The lines of a paragraph-like block as a reader sees them. */
const linesOf = (inner: string): string[] =>
  htmlText(inner)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** The rows of a table, each its cells, each cell its lines. */
function tableRows(inner: string): string[][][] {
  return [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)].map((r) => [...r[1].matchAll(/<t([dh])\b[^>]*>([\s\S]*?)<\/t\1\s*>/gi)].map((c) => htmlText(c[2]).split("\n").map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim())));
}

/** "Omvang: x" -> ["Omvang", "x"]; the label may be bold and end in a colon. */
const labelled = (line: string, labels: string[]): string | undefined => {
  const m = /^\s*([^:·]{1,30}?)\s*:\s*(.*)$/.exec(line);
  return m && labels.some((l) => l.toLowerCase() === m[1].trim().toLowerCase()) ? m[2].trim() : undefined;
};

/** The links of a piece of html: their text and address. */
const linksIn = (html: string): { text: string; href: string }[] => [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ href: unescapeHtml(m[1]), text: htmlText(m[2]) }));

/** The first heading (or first bold text, or first line) of a comment, as its name. */
export const commentName = (html: string): string => htmlText(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(html)?.[1] ?? /<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/i.exec(html)?.[1] ?? html.split(/<br|<\/p>|\n/i)[0]).replace(/[:.]\s*$/, "").trim();

const guidOf = (url: string): string => /attachments\/([0-9a-f-]{8,})/i.exec(url)?.[1]?.toLowerCase() ?? "";

/** The blocks you look something up in; each comes only when it has something. Both languages, and the labels of before. */
const LOOK_UP = [...new Set([LABELS.nl, LABELS.en].flatMap((x) => [x.openQuestions, x.dependencies, x.stakeholders, x.references, x.details, x.where, x.seeAlso, x.together]))];
const GROUPS = [...new Set([LABELS.nl, LABELS.en].flatMap((x) => [x.code, x.explanation, x.related]))];
const OLD_LABELS = [...new Set([LABELS.nl, LABELS.en].flatMap((x) => [x.details, x.where, x.seeAlso]))];
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** A paragraph that is only the name of a block ("Verwijzingen", "Open vragen:"). */
const nameOf = (inner: string, names: string[]): string | undefined => {
  const lines = linesOf(inner);
  return lines.length === 1 ? names.find((n) => same(lines[0].replace(/:\s*$/, ""), n)) : undefined;
};

/** Every check of the build-up on what is stored, one line each. */
export function checkStory(s: StoredStory, lang: Lang, limits: StoryLimits): string[] {
  const t = T[lang];
  const L = LABELS[lang];
  const out: string[] = [];
  const ok = (good: boolean, yes: string, no: string) => out.push(good ? `  ✓ ${yes}` : `  ✗ ${no}`);
  const warn = (line: string) => out.push(`  ${line}`);
  const all = blocksOf(s.description);
  const blocks = all.filter((b) => b.tag !== "hr");
  // what is told ends where what you look up begins: the first block that carries one of those names
  // ("Verwijzingen" on a line of its own, or a line "Waar: ..." of a story written before)
  const startsLookUp = (b: { tag: string; inner: string }) => b.tag !== "table" && (nameOf(b.inner, LOOK_UP) !== undefined || linesOf(b.inner).some((l) => labelled(l, LOOK_UP) !== undefined));
  const cut = blocks.findIndex(startsLookUp);
  const above = cut < 0 ? blocks : blocks.slice(0, cut);
  const below = cut < 0 ? [] : blocks.slice(cut);

  // 1. the sentence, first, with its three anchors in bold
  const first = above.find((b) => htmlText(b.inner));
  const sentence = first && first.tag !== "table" ? htmlText(first.inner).replace(/\s+/g, " ") : "";
  ok(SENTENCE.test(sentence), t.sentence(sentence.split(/\s+/).slice(0, 4).join(" ") + " ..."), t.noSentence);
  if (SENTENCE.test(sentence)) ok(/<(?:strong|b)\b[^>]*>\s*(?:als|as an?)\b/i.test(first?.inner ?? ""), t.bold, t.notBold);
  if (sentence && chars(sentence) > limits.sentence) warn(t.tooLong(t.blocks.sentence, chars(sentence), limits.sentence, t.shorten));

  // the one sentence that names the problem may be marked; more than one and nothing stands out
  const marks = (s.description.match(/<span\b[^>]*\bbackground(?:-color)?\s*:[^>]*>|<mark\b/gi) ?? []).length;
  if (marks) ok(marks === 1, t.oneMark, t.manyMarks(marks));

  // 2. Nu | Straks side by side, in plain sentences
  const table = above.find((b) => b.tag === "table");
  const rows = table ? tableRows(table.inner) : [];
  const research = !!rows[0]?.[0]?.[0] && /^(dit zien we|what we see)/i.test(rows[0][0][0]);
  if (!table || !OWN_TABLE.test(rows[0]?.[0]?.[0] ?? "")) ok(false, "", t.noTable);
  else {
    const wide = rows.find((r) => r.length !== 2);
    ok(!wide, t.table, t.tableCols(wide?.length ?? 0));
    const cellName = (k: number, r: number) => `${t.blocks.cell} ${k === 0 ? (research ? L.seen : L.now) : research ? L.want : L.later}${rows.length > 2 ? ` (${r + 1})` : ""}`;
    for (const [r, row] of rows.slice(1).entries())
      for (const [k, cell] of row.entries()) {
        const name = cellName(k, r);
        if (cell.length > limits.cellLines) warn(t.tooManyLines(name, cell.length, limits.cellLines));
        for (const l of cell) if (chars(l) > limits.cellChars) warn(t.tooLong(name, chars(l), limits.cellChars, t.shorten));
        if (!cell.length || cell.every((l) => EMPTY.test(l.trim()))) ok(false, "", t.empty(name));
      }
    // a line that is only a code name ("orders_integrationtest") tells the reader nothing; a small drawing has spaces
    const htmlRows = [...table.inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)].slice(1);
    for (const [r, row] of htmlRows.entries())
      for (const [k, c] of [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi)].entries())
        for (const line of c[1].split(/<br\s*\/?>|<\/p>/i)) {
          const code = /^\s*(?:<[^>]+>\s*)*<code\b[^>]*>([\s\S]*?)<\/code>(?:\s*<[^>]+>)*\s*$/i.exec(line)?.[1];
          if (code !== undefined && !/\s/.test(htmlText(code).trim()) && htmlText(code).trim()) ok(false, "", t.bareCode(cellName(k, r), htmlText(code).trim()));
        }
  }

  // 3. Omvang: only when it says something. A research keeps Tijd and Uitkomst
  const aboveLines = above.filter((b) => b.tag !== "table").flatMap((b) => linesOf(b.inner).map((l) => ({ l, block: b })));
  const find = (labels: string[]) => aboveLines.find((x) => labelled(x.l, labels) !== undefined);
  const size = find([L.size, LABELS.nl.size, LABELS.en.size]);
  const time = find([L.time, LABELS.nl.time, LABELS.en.time]);
  const outcome = find([L.outcome, LABELS.nl.outcome, LABELS.en.outcome]);
  if (size) {
    ok(linesOf(size.block.inner).length === 1, t.size(L.size), t.sizeLines(L.size));
    if (chars(size.l) > limits.size) warn(t.tooLong(t.blocks.size, chars(size.l), limits.size, t.shorten));
    if (EMPTY.test(labelled(size.l, [L.size, LABELS.nl.size, LABELS.en.size]) ?? "")) ok(false, "", t.empty(L.size));
    if (/(?:^|[·,;.]\s*)(?:nog\s+)?open\s*:/i.test(size.l)) ok(false, "", t.sizeOpen(L.size));
  } else if (time && outcome) {
    ok(true, t.size(`${L.time} + ${L.outcome}`), "");
    const n = chars(time.l) + chars(outcome.l);
    if (n > limits.size) warn(t.tooLong(`${L.time} + ${L.outcome}`, n, limits.size, t.shorten));
  } else if (research) ok(false, "", t.noSize(`${L.time} / ${L.outcome}`));

  // the whole of what is told: lines and characters; no rule lines
  ok(all.length === blocks.length, t.noRules, t.rules);
  const told = above.reduce((n, b) => n + (b.tag === "table" ? tableRows(b.inner).reduce((m, r) => m + Math.max(1, ...r.map((c) => c.length)), 0) : linesOf(b.inner).length), 0);
  ok(told <= limits.aboveLines, t.lines(told, limits.aboveLines), t.tooMany(told, limits.aboveLines));
  const aboveChars = chars(above.map((b) => htmlText(b.inner).replace(/\s+/g, " ")).join(" ").trim());
  if (aboveChars > limits.above) warn(t.tooLong(t.blocks.above, aboveChars, limits.above, t.toComment));

  // no estimate in the text; nothing empty
  const timeBox = new RegExp(`^\\s*(?:${LABELS.nl.time}|${LABELS.en.time})\\s*:`, "i");
  const sizeLine = new RegExp(`^\\s*(?:${LABELS.nl.size}|${LABELS.en.size})\\s*:`, "i");
  // what is read for an estimate: no table cells, no urgency in brackets at the end of the sentence
  const plain = htmlText(s.description.replace(/<table\b[\s\S]*?<\/table\s*>/gi, "\n"))
    .split("\n")
    .map((l) => (sentence && l.replace(/\s+/g, " ").trim() === sentence ? l.replace(/\([^()]*\)\s*$/, "") : l));
  const estimate = plain
    .filter((l) => !timeBox.test(l))
    .map((l) => POINTS.exec(l)?.[0] ?? (sizeLine.test(l) || SIZING.test(l) ? DURATION.exec(l)?.[0] : undefined))
    .find(Boolean);
  ok(!estimate, t.noPoints, t.points(estimate ?? ""));
  const belowLines = below.flatMap((b) => linesOf(b.inner).map((l) => ({ l, html: b.inner })));
  for (const x of [...aboveLines, ...belowLines]) {
    const v = labelled(x.l, Object.values(L));
    if (v !== undefined && (v === "" || EMPTY.test(v))) ok(false, "", t.empty(x.l.split(":")[0]));
  }
  // a block that is only its name: left out, never an empty heading ("Verwijzingen" itself is followed by its groups)
  for (const [i, b] of below.entries()) {
    const name = nameOf(b.inner, [...LOOK_UP, ...GROUPS]);
    if (name === undefined) continue;
    const next = below[i + 1];
    const nextName = next ? nameOf(next.inner, [...LOOK_UP, ...GROUPS]) : undefined;
    const isReferences = [LABELS.nl.references, LABELS.en.references].some((r) => same(r, name));
    if (!next || (nextName !== undefined && !(isReferences && GROUPS.some((g) => same(g, nextName))))) ok(false, "", t.empty(name));
  }
  // the names of before: said once, so the next refine moves them
  const old = OLD_LABELS.filter((n) => belowLines.some((x) => labelled(x.l, [n]) !== undefined));
  if (old.length) out.push(`  i ${t.oldLabels(old.join(", "))}`);

  // what you look up: each line short, its links to a comment or an attachment right
  for (const x of belowLines) if (chars(x.l) > limits.below) warn(t.tooLong(`${t.blocks.line} ${x.l.split(":")[0].slice(0, 40)}`, chars(x.l), limits.below, t.toComment));
  {
    const links = linksIn(below.map((b) => b.raw).join(""));
    const own = (href: string) => new RegExp(`_workitems/edit/${s.id}(?:\\b|[/?#])`).test(href) || href.split(/[?#]/)[0] === s.url;
    const isComment = (text: string) => /\((?:comment|opmerking|reactie)\)/i.test(text);
    // only the links that say they are a comment or an attachment of this story: a repository, a file or another story is not checked
    const mine = links.filter((l) => guidOf(l.href) || isComment(l.text) || own(l.href));
    const atts = mine.filter((l) => guidOf(l.href));
    const named = atts.map((l) => ({ link: l, name: (/[?&]fileName=([^&#]+)/i.exec(l.href)?.[1] ?? l.text.split(/\s+\(/)[0]).trim() }));
    const stored = new Map(s.attachments.map((a) => [guidOf(a.url), a.name.toLowerCase()]));
    const missing = named.filter((n) => !stored.has(guidOf(n.link.href)));
    if (atts.length) ok(!missing.length, t.attached(atts.length), t.notAttached(missing.map((m) => decodeURIComponent(m.name)).join(", ")));
    const commentNames = new Set(s.comments.map((c) => commentName(c.text).toLowerCase()));
    // an attachment link: its address is one of the story's attachments, and a file name in its text is that attachment's
    // a comment link: the story's own page, and a comment of that name exists
    const wrong = mine.filter((l) => {
      const g = guidOf(l.href);
      if (g) {
        const name = stored.get(g);
        const said = /^[^\s()]+\.[a-z0-9]{1,5}\b/i.exec(l.text)?.[0].toLowerCase();
        return !name || (!!said && said !== name);
      }
      const label = l.text.replace(/\s*\(.*$/, "").trim().toLowerCase();
      if (isComment(l.text)) return !own(l.href) || !commentNames.has(label);
      return own(l.href) && !commentNames.has(label);
    });
    if (mine.length) ok(!wrong.length, t.linksOk(mine.length), t.linkWrong(wrong.map((w) => w.text).join('", "')));
    if (mine.some((l) => !guidOf(l.href) && own(l.href))) out.push(`  i ${t.commentNote}`);
  }

  // the Aanpak comment: at most one of yours, short. A story that needs no approach has none
  const named = s.comments.filter((c) => [LABELS.nl.approach, LABELS.en.approach].some((n) => commentName(c.text).toLowerCase() === n.toLowerCase()));
  // the signed-in user's own when there is one (only that one is updated in place); else every one of that name
  const mine = s.me ? named.filter((c) => sameUser(c.by, s.me)) : [];
  const approaches = mine.length ? mine : named;
  if (named.length > approaches.length) out.push(`  i ${t.approachOthers(L.approach, named.length - approaches.length)}`);
  if (approaches.length) ok(approaches.length === 1, t.approachOne(L.approach), t.approachMany(L.approach, approaches.length));
  for (const a of approaches) {
    const n = chars(htmlText(a.text).replace(/\s+/g, " "));
    if (n > limits.approach) warn(t.tooLong(t.blocks.approach, n, limits.approach, t.toAttachment));
  }

  // the criteria in their own field, 2 to 4, a numbered list, one line each
  const items = [...s.criteria.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => htmlText(m[1]));
  const lines = items.length ? items : linesOf(s.criteria);
  const boxed = lines.some((l) => /^(?:[-*]\s*)?\[[ xX]\]/.test(l));
  const criteria = lines.map((l) => l.replace(/^(?:[-*]\s*)?\[[ xX]\]\s*/, ""));
  if (/<h[1-6][^>]*>\s*(acceptatiecriteria|acceptance criteria)\s*<\/h/i.test(s.description)) ok(false, "", t.criteriaInside);
  if (!criteria.length) ok(false, "", t.criteriaEmpty);
  else {
    ok(criteria.length >= limits.criteriaMin && criteria.length <= limits.criteriaMax, t.criteria(criteria.length), t.criteriaCount(criteria.length, limits.criteriaMin, limits.criteriaMax));
    ok(/<ol\b/i.test(s.criteria) && !boxed, t.numbered, t.notNumbered);
  }
  for (const [i, c] of criteria.entries()) if (chars(c) > limits.criterion) warn(t.tooLong(`${t.blocks.criterion} ${i + 1}`, chars(c), limits.criterion, t.shorten));

  // the Definition of Done: in its own field, never inside the description
  if (/<h[1-6][^>]*>\s*(definition of done|dod)\s*<\/h/i.test(s.description)) ok(false, "", t.dodInside);
  const dod = [...(s.dod ?? "").matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => htmlText(m[1])).filter(Boolean);
  const dodLines = dod.length ? dod : linesOf(s.dod ?? "");
  out.push(dodLines.length ? `  ✓ ${t.dod(dodLines.length)}` : `  i ${t.dodNone}`);

  // two or more open questions: not ready to size, said, never blocked
  const open = openOf(s.description);
  if (open.count >= 2) out.push(`  i ${t.open(open.count)}`);
  // a criterion that depends on an open question says so: "(na open vraag)"
  for (const d of dependsOnOpen(criteria, open.questions)) out.push(`  i ${t.afterOpen(d.criterion, d.question)}`);
  return out;
}

type Stored = { fields?: Record<string, unknown>; relations?: { rel: string; url: string; attributes?: { name?: string } }[] };

/** The story as Azure DevOps holds it, for the checks: its two text fields, its comments and its attachments. */
export async function readStored(c: AdoClient, id: number): Promise<StoredStory & { fields: Record<string, unknown>; relations: NonNullable<Stored["relations"]> }> {
  const w = await c.get<Stored>(`wit/workitems/${id}`, { $expand: "relations" });
  const f = w.fields ?? {};
  return {
    id,
    url: c.workItemUrl(id),
    description: String(f["System.Description"] ?? ""),
    criteria: String(f["Microsoft.VSTS.Common.AcceptanceCriteria"] ?? ""),
    comments: await commentsOf(c, id),
    me: await signedIn(c),
    attachments: (w.relations ?? []).filter((r) => r.rel === "AttachedFile").map((r) => ({ name: String(r.attributes?.name ?? ""), url: r.url })),
    // the Definition of Done field, under whatever reference name the process gave it
    dod: String(Object.entries(f).find(([k]) => /definition[\s_.-]?of[\s_.-]?done|(?:^|[._])dod$/i.test(k))?.[1] ?? ""),
    fields: f,
    relations: w.relations ?? [],
  };
}

const COMMENTS = { "api-version": "7.1-preview.4" };

/** The comments of a work item (the newest 200) with who wrote each; none when they cannot be read. */
export async function commentsOf(c: AdoClient, id: number): Promise<{ id: number; text: string; by?: Who }[]> {
  try {
    const r = await c.get<{ comments?: { id: number; text?: string; createdBy?: Who }[] }>(`wit/workItems/${id}/comments`, { ...COMMENTS, $top: 200 });
    return (r.comments ?? []).map((x) => ({ id: x.id, text: String(x.text ?? ""), by: x.createdBy }));
  } catch {
    return [];
  }
}
