import { describe, expect, it } from "vitest";
import { parseCriteria } from "../src/lib/e2e/criteria.js";
import { currentValue, templateSpecs } from "../src/lib/prFill.js";
import { addResultRow } from "../src/lib/prGold.js";
import { isGap } from "../src/lib/story.js";
import { editSection, isEmptyText } from "../src/lib/templates.js";

// One rule for "this section is empty" (templates.ts isEmptyText), used by the criteria reader, the PR filler and the story
// gap check.
const field = templateSpecs("## R (required)\n\n- Release summary: <one sentence>\n")[0].fields[0];

// [text, the team's empty-section text it is written under]
const EMPTY: [string, string][] = [
  ["-", "n.v.t."],
  ["—", "n.v.t."],
  ["n.v.t.", "-"],
  ["N/A", "-"],
  ["TODO", "n.v.t."],
  ["TODO: fill this in", "-"],
  ["todo later", "-"],
  ["tbd", "-"],
  ["<observable result 1>", "-"],
  ["Niets ingevuld", "Niets ingevuld"],
];
const REAL = ["TODO-lijst toont de open punten", "Todoist sync is faster.", "Todo items are sorted by due date", "The export file has a header line."];

describe("one rule for an empty section", () => {
  it("the criteria reader, the PR filler and the story gap check agree on what says 'empty'", () => {
    for (const [text, empty] of EMPTY) {
      expect(isEmptyText(text, empty), text).toBe(true);
      expect(parseCriteria(text, empty), text).toEqual([]);
      expect(parseCriteria(`- [ ] ${text}`, empty), text).toEqual([]);
      expect(isGap(text, empty), text).toBe(true);
      expect(currentValue(`- Release summary: ${text}`, field, empty), text).toBe("");
    }
    for (const text of REAL) {
      expect(isEmptyText(text, "-"), text).toBe(false);
      expect(parseCriteria(text, "-").length, text).toBe(1);
      expect(isGap(text, "-"), text).toBe(false);
      expect(currentValue(`- Release summary: ${text}`, field, "-"), text).toBe(text);
    }
    // a value of signs only is still a value; a picture, a closing tag or a link in angle brackets is no template hint
    for (const text of ["✅", "❌", "?", '<img src="https://example.test/a.png" width="400">', "<https://example.test/x>", "</details>"]) {
      expect(isEmptyText(text, "-"), text).toBe(false);
      expect(currentValue(`- Release summary: ${text}`, field, "-"), text).toBe(text);
    }
  });

  it("a section is empty only when every line says so: a TODO above real text is not a gap", () => {
    expect(isGap("- <criterion 1>\n- TODO\n-", "n.v.t.")).toBe(true);
    expect(isGap("TODO: more detail\nThe export runs once a day.", "n.v.t.")).toBe(false);
    expect(isGap("<!-- what and why -->\n", "n.v.t.")).toBe(true);
  });

  it("text appended to a section that holds only the empty text takes its place", () => {
    for (const empty of ["-", "n.v.t.", "TODO"]) expect(editSection(`## Context\n\n${empty}\n`, "Context", { append: "Why it changed." }), empty).toBe("## Context\n\nWhy it changed.\n");
    expect(editSection("## Context\n\nThe old why.\n", "Context", { append: "More." })).toBe("## Context\n\nThe old why.\n\nMore.\n");
  });

  it("text appended below a picture, a link in angle brackets or a TODO that names what is left never takes its place", () => {
    for (const old of ['<img src="https://example.test/a.png" width="400">', "<https://example.test/_workitems/edit/1>", "TODO: add screenshots after deploy", "- TODO: ask the team", "✅"]) {
      expect(editSection(`## Evidence\n\n${old}\n`, "Evidence", { append: "![b](https://example.test/b.png)" }), old).toBe(`## Evidence\n\n${old}\n\n![b](https://example.test/b.png)\n`);
    }
  });

  it("a test table row that only says 'empty' goes when a real result is added", () => {
    const d = "## Tests\n\n| Test | Result |\n|---|---|\n| — | n.v.t. |\n";
    const r = addResultRow(d, { name: "integration run 15", result: "pass", link: "https://example.test/run/15" }, "en");
    expect(r.description).not.toContain("n.v.t.");
    expect(r.description).toContain("integration run 15");
  });
});
