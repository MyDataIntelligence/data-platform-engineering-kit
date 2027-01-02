import { evidenceMarkup, fallbackKindOf, isTableRow, parseSections, tableCells, tableFields, tableStarts, type Section } from "./templates.js";

/**
 * The test table of a pull request description, read back: `dpek pr tests add` writes its rows (prGold.ts), and the TL;DR
 * on top (prTldr.ts) says what they prove. No other record of a test run exists: the row with its evidence link is the fact.
 */

export type Outcome = "pass" | "fail" | "partial";

export type Role = "name" | "result" | "link" | "duration" | "checked" | "expected" | "actual" | "other";

/** Which column of a header holds what; unknown headers are filled with "-". */
export function columnRole(h: string): Role {
  const t = h.toLowerCase();
  if (/gecontroleerd|checked|controle/.test(t)) return "checked";
  if (/verwacht|expected/.test(t)) return "expected";
  if (/werkelijk|actual/.test(t)) return "actual";
  if (/duur|duration|tijd|time/.test(t)) return "duration";
  if (/link|bewijs|evidence|url|run/.test(t)) return "link";
  if (/result|resultaat|status|uitkomst|outcome/.test(t)) return "result";
  if (/test|naam|name|scenario|check/.test(t)) return "name";
  return "other";
}

/** A unit-test or lint run: never a row in the PR's test table (only functional tests the team really did), unless --unit. */
export const UNIT_OR_LINT = /\b(pytest|py\.?test|unit ?tests?|unittest|vitest|jest|mocha|ruff|mypy|flake8|pylint|eslint|tsc|lint(ing)?|yamllint|yaml[- ]?valid\w*|black|isort|prettier)\b/i;

/** The section the test table lives in: "Tests", "Testen", "Functionele tests", "Validatie": the first section about testing. */
export function testSectionOf(sections: Section[]): Section | undefined {
  return sections.find((s) => fallbackKindOf(s.heading) === "tests") ?? sections.find((s) => /test|validatie|verification|verificatie/i.test(s.heading));
}

export interface RecordedTest {
  name: string;
  /** "unknown": the row has its evidence but does not say in dpek's words how it went (typed by hand): never green */
  result: Outcome | "unknown";
  /** the evidence: the run, the Fabric workspace, the query result */
  link: string;
  /** the pipeline run of the evidence, when the link names one */
  run?: number;
  /** Short tested SHA, null for a run with no verified commit, absent on legacy and handwritten rows. */
  commit?: string | null;
  /** a unit-test or lint row (pr tests add --unit): in the table because the user asked, never in a summary of what was tested */
  unit: boolean;
}

// behind the real outcome ("3 rows differ (fail)"), or alone with its detail ("mislukt (11/12 tests)"): never a word of the
// author's own sentence ("Failed rows: 0")
const said = (words: string) => new RegExp(String.raw`\((?:${words})\)\s*$|^(?:${words})(?:\s*\(.*\))?$`, "i");
const FAIL = said("fail|failed|mislukt");
const PARTIAL = said("partial|deels geslaagd");
// the words dpek writes for a pass in a result column ("pass (12/12 tests)", "geslaagd"), and the plain ones a team types
const PASS = /^(?:✅\s*)?(?:pass|passed|geslaagd|succeeded|success|ok|green|groen)(?:\s*\(.*\))?\.?$/i;
// a result cell someone typed that plainly says it went wrong ("Failed: 3 of 12", "❌ rood")
const SAYS_FAIL = /^(?:❌|(?:fail|failed|failure|mislukt|gefaald|rood|red|error)\b)/i;
// a row that waits for its run: no record of a test
const NO_RESULT = /^(?:⏳\s*)?(?:n\/?a|n\.?v\.?t\.?|todo|tbd|not run|not yet|nog niet|niet gedraaid|niet uitgevoerd|still running|running|in progress|pending|queued|loopt|bezig|wacht)\b|^(?:-+|⏳)?$/i;

/**
 * What a row says came out. Green needs a positive fact: in the "actual" column of the table `pr tests add` writes, the real
 * outcome stands alone for a pass and carries "(fail)" or "(partial)" otherwise; in a result column only the words for a
 * pass count. A cell that says neither is "unknown" (never green); one that says the test has yet to run is no record.
 */
function outcomeOf(cell: string, column: "actual" | "result"): Outcome | "unknown" | undefined {
  const c = cell.replace(/<!--[\s\S]*?-->/g, "").trim();
  if (NO_RESULT.test(c)) return undefined;
  if (column === "result") {
    if (/^❌/.test(c)) return "fail";
    if (/^⚠/.test(c)) return "partial";
    if (/^✅\s+\S/.test(c)) return "pass";
  }
  if (FAIL.test(c)) return "fail";
  if (PARTIAL.test(c)) return "partial";
  // "11/12 tests" (a run recorded without its real outcome): not all of them passed
  const counts = /^(\d+)\/(\d+) tests\b/.exec(c);
  if (counts) return counts[1] === counts[2] ? "pass" : "partial";
  // "Failed: 3 of 12", "❌ ...": the word itself is the result ("Failed rows: 0" is a sentence of the author's)
  if (/^❌|^(?:fail|failed|mislukt)\s*[:–—-]/i.test(c)) return "fail";
  if (column === "actual") return "pass";
  return PASS.test(c) ? "pass" : SAYS_FAIL.test(c) ? "fail" : "unknown";
}

/** A handwritten status such as "red" or "see log" would become a passing observation in Actual. */
export const canPromoteResult = (cell: string): boolean => outcomeOf(cell, "result") === outcomeOf(cell, "actual");

// A reader may emphasize the link without moving its hidden marker.
const AT = /^((?:\*{1,3}|_{1,3}|~~)?\s*)<!-- (?:dpek|aihub):at ([0-9a-f]{7,40}|unknown) -->/i;

/** Replace only the marker immediately behind the evidence link, keeping notes and additional links. */
export function atCommit(sha: string | null, suffix = ""): string {
  const marker = `<!-- dpek:at ${sha?.slice(0, 10).toLowerCase() ?? "unknown"} -->`;
  return AT.test(suffix) ? suffix.replace(AT, `$1${marker}`) : marker + suffix;
}

interface EvidenceLink {
  start: number;
  end: number;
  link: string;
  commit?: string | null;
  ambiguous?: boolean;
}

/** Read the same inline links for a refresh and for the summary. Parentheses inside the URL must balance. */
function evidenceLinks(text: string): EvidenceLink[] {
  const links: EvidenceLink[] = [];
  // Mask inline examples too, keeping offsets for a later in-place marker refresh.
  const visible = text.replace(/<!--.*?-->|`[^`]*`/g, span => " ".repeat(span.length));
  const open = /\]\(https?:\/\//ig;
  let match: RegExpExecArray | null;
  while ((match = open.exec(visible))) {
    let end = open.lastIndex, depth = 1;
    for (; end < text.length && !/\s/.test(text[end]); end++) {
      if (text[end] === "(") depth++;
      if (text[end] === ")" && --depth === 0) break;
    }
    if (depth) continue;
    const marker = AT.exec(text.slice(end + 1))?.[2]?.toLowerCase();
    links.push({ start: match.index, end: end + 1, link: text.slice(match.index + 2, end),
      ...(marker ? { commit: marker === "unknown" ? null : marker } : {}) });
    open.lastIndex = end + 1;
  }
  return links;
}

/** One marked link identifies the source even with notes or other links before it. */
export function evidenceSource(text: string): EvidenceLink | undefined {
  const links = evidenceLinks(text);
  if (!links.length) return undefined;
  const marked = links.filter(l => l.commit !== undefined);
  if (marked.length > 1 || (!marked.length && /<!-- dpek:at /i.test(text)))
    return { ...links[0], commit: null, ambiguous: true };
  return marked[0] ?? links[0];
}

/** Older tables keep evidence in the name or a notes column. An explicit marker takes priority. */
export function rowEvidence(cells: string[], roles: Role[]) {
  const sources = cells.map(evidenceSource);
  const evidence = sources[roles.indexOf("link")];
  const named = sources[roles.indexOf("name")];
  const source = evidence?.commit !== undefined ? evidence : named?.commit !== undefined ? named :
    evidence ?? named ?? sources.find(Boolean);
  if (!source) return;
  return { ...source, column: sources.indexOf(source), separateLinks: !!named && !!evidence && named.link !== evidence.link };
}

/** Only a query parameter of this link names its run. Ignore fragments and URLs embedded in other parameters. */
export function evidenceRun(link: string): number | undefined {
  try {
    const ids = [...new URL(link).searchParams].filter(([key]) => key.toLowerCase() === "buildid");
    if (ids.length !== 1 || !/^\d+$/.test(ids[0][1])) return undefined;
    const id = Number(ids[0][1]);
    return Number.isSafeInteger(id) && id > 0 ? id : undefined;
  } catch { return undefined; }
}

/** The visible name of a compact row, without its link destination or hidden marker. */
export function evidenceName(text: string): string {
  for (const { start, end } of evidenceLinks(text).reverse()) {
    const open = text.lastIndexOf("[", start);
    if (open >= 0) text = text.slice(0, open) + text.slice(open + 1, start) + text.slice(end);
  }
  return text.replace(/<!--[\s\S]*?-->/g, "").trim();
}

/**
 * The tests recorded in the description with their evidence: every row of the test section's tables that links to it. A row
 * without a link (a local run, a line typed by hand, the template's placeholder), or one that says its test has yet to run,
 * is no record.
 */
export function recordedTests(description: string): RecordedTest[] {
  const sec = testSectionOf(parseSections(description).sections);
  return sec ? Array.from(testRows(sec.body.split("\n")), row => row.record) : [];
}

function* testRows(lines: string[]) {
  const { insideLines } = evidenceMarkup(lines);
  for (let i = 0; i < lines.length; i++) {
    if (insideLines.has(i) || insideLines.has(i + 1) || !tableStarts(lines[i], lines[i + 1])) continue;
    const roles = tableCells(lines[i]).map(columnRole);
    for (i += 2; isTableRow(lines[i]) && !insideLines.has(i); i++) {
      const cells = tableCells(lines[i]);
      const by = (r: Role) => (roles.includes(r) ? (cells[roles.indexOf(r)] ?? "") : "");
      const source = rowEvidence(cells, roles);
      if (!source) continue;
      const { link, commit } = source;
      const name = evidenceName(by("name") || cells[0] || "");
      const run = source.ambiguous ? undefined : evidenceRun(link);
      const result = by("actual") && by("actual") !== "-" ? outcomeOf(by("actual"), "actual") : outcomeOf(by("result"), "result");
      if (!result) continue;
      const record: RecordedTest = { name, result, link, ...(run ? { run } : {}), ...(commit !== undefined ? { commit } : {}), unit: UNIT_OR_LINT.test(`${name} ${by("checked")}`) };
      yield { i, record, column: source.column };
    }
    i--;
  }
}

/** Project only rows the summary reads. Compare without supplied link markers, write only the new rows.
 * A tested checkout can attest to a manual observation on this PR. It cannot date an external run. */
export function evidenceFileRows(lines: string[], prUrl: string, testedCommit?: string) {
  const rows = new Map<number, { key: string; text: string }>();
  for (const { i, record, column } of testRows(lines)) {
    if (record.unit) continue;
    let count = 0;
    const fields = tableFields(lines[i]).map(field => {
      const links = evidenceLinks(field);
      count += links.length;
      for (const { end } of links.reverse()) {
        let suffix = field.slice(end);
        while (AT.test(suffix)) suffix = suffix.replace(AT, "$1");
        field = field.slice(0, end) + suffix;
      }
      return field;
    });
    const key = fields.join("|");
    const cell = fields[column + 1]; // field zero precedes the opening pipe
    const source = evidenceSource(cell)!;
    const local = count === 1 && !/<!--\s*(?:dpek|aihub):at\s/i.test(lines[i]) && !source.ambiguous && source.link.startsWith(prUrl) &&
      /^\?_a=overview&discussionId=[1-9]\d*$/.test(source.link.slice(prUrl.length));
    fields[column + 1] = cell.slice(0, source.end) + atCommit(local && testedCommit ? testedCommit : null, cell.slice(source.end));
    rows.set(i, { key, text: fields.join("|") });
  }
  return rows;
}
