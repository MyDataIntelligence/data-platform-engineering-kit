import { fallbackKindOf, isTableRow, parseSections, tableCells, tableStarts, type Section } from "./templates.js";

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
  /** the commit the pull request was at when `pr tests add` recorded the row (short); older rows and rows typed by hand have none */
  commit?: string;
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

/** Behind the evidence link of a row: the commit the pull request was at when the test was recorded (hidden in the page). */
export const atCommit = (sha: string): string => `<!-- dpek:at ${sha.slice(0, 10).toLowerCase()} -->`;
const AT = /<!-- dpek:at ([0-9a-f]{7,40}) -->/i;

/**
 * The tests recorded in the description with their evidence: every row of the test section's tables that links to it. A row
 * without a link (a local run, a line typed by hand, the template's placeholder), or one that says its test has yet to run,
 * is no record.
 */
export function recordedTests(description: string): RecordedTest[] {
  const sec = testSectionOf(parseSections(description).sections);
  if (!sec) return [];
  const out: RecordedTest[] = [];
  const lines = sec.body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!tableStarts(lines[i], lines[i + 1])) continue;
    const roles = tableCells(lines[i]).map(columnRole);
    for (i += 2; isTableRow(lines[i]); i++) {
      const cells = tableCells(lines[i]);
      const by = (r: Role) => (roles.includes(r) ? (cells[roles.indexOf(r)] ?? "") : "");
      const link = /\]\((https?:\/\/[^)\s]+)\)/.exec(by("link") || lines[i])?.[1];
      if (!link) continue;
      const name = (by("name") || cells[0] || "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim();
      const run = /[?&]buildId=(\d+)/i.exec(by("link") || link)?.[1];
      const result = by("actual") && by("actual") !== "-" ? outcomeOf(by("actual"), "actual") : outcomeOf(by("result"), "result");
      if (!result) continue;
      const commit = AT.exec(lines[i])?.[1]?.toLowerCase();
      out.push({ name: name.replace(/<!--[\s\S]*?-->/g, "").trim(), result, link, ...(run ? { run: Number(run) } : {}), ...(commit ? { commit } : {}), unit: UNIT_OR_LINT.test(`${name} ${by("checked")}`) });
    }
    i--;
  }
  return out;
}
