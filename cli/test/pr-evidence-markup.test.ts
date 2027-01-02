import { describe, expect, it } from "vitest";
import { addTestRow, type Evidence } from "../src/lib/prGold.js";
import { atCommit, recordedTests } from "../src/lib/prTestRows.js";
import { integrationCheck } from "../src/lib/prTldr.js";
import { appendEvidenceInPlace, parseSections } from "../src/lib/templates.js";

const observation = "Order 42: expected 42, observed 42.";
const genericPending = ["Not run yet."];
const ev: Evidence = { name: "Real test", result: "pass", link: "https://example.invalid/build/42", commit: "a".repeat(40) };
const functional = { ...ev, checked: "Order 42", expected: "42", actual: "42" };
const exampleTable = "| Test | Result | Evidence |\n|---|---|---|\n| Example | pass | [run](https://example.invalid/example) |";
const hidden = `<!--\n${exampleTable}\nNot run yet.\n-->`;
const nested = `\`\`\`\`markdown\n\`\`\`\n## Example heading\n${exampleTable}\nNot run yet.\n\`\`\`\n\`\`\`\``;
const html = `<pre><code>\n${exampleTable}\nNot run yet.\n</code></pre>`;

const visible = (s: string) => s.replace(/<!--[\s\S]*?-->/g, "").replace(/\`\`\`\`[\s\S]*?\`\`\`\`/g, "").replace(/<pre>[\s\S]*?<\/pre>/gi, "");

describe("PR evidence outside examples and comments", () => {
  it.each([hidden, nested, html])("ignores protected examples when reading the integration result", markup => {
    const body = `## Tests\n\n${markup}\n`;
    expect(recordedTests(body)).toEqual([]);
    expect(integrationCheck(body, false)).toBeUndefined();
    const visibleRow = addTestRow(body, functional, "en").description;
    expect(recordedTests(visibleRow)).toMatchObject([{ link: functional.link, commit: "a".repeat(10) }]);
    expect(integrationCheck(visibleRow, false, "en", "b".repeat(40))?.state).toBe("waiting");
  });

  it("ignores a link that is only an inline comment or code example", () => {
    const body = "## Tests\n\n| Test | Result | Evidence |\n|---|---|---|\n" +
      "| Demo | pass | <!-- [run](https://example.invalid/demo) --> |\n" +
      "| Example | pass | `[run](https://example.invalid/example)` |";
    expect(recordedTests(body)).toEqual([]);
  });

  it.each([`<!--\n${observation}\n-->`, `\`\`\`text\n${observation}\n\`\`\``])("does not mistake an example for an already recorded observation", markup => {
    const old = `## Tests\n\n${markup}\n`;
    const result = appendEvidenceInPlace(old, observation, genericPending).description;
    expect(result).toBe(`${old}\n${observation}\n`);
    expect(appendEvidenceInPlace(result, observation, genericPending).description).toBe(result);
  });

  it.each([
    "~~~json\n{\"order_id\":42}\n~~~",
    "Observed order 42.\n\n<!-- local note -->\n\n~~~json\n{\"order_id\":42}\n~~~",
  ])("matches an exact submitted multi-line block only in its own markup context", evidence => {
    const example = `\`\`\`\`markdown\n${evidence}\n\`\`\`\``;
    const old = `## Tests\n\n${example}\n`;
    const result = appendEvidenceInPlace(old, evidence, genericPending).description;
    expect(result).toBe(`${old}\n${evidence}\n`);
    expect(appendEvidenceInPlace(result, evidence, genericPending).description).toBe(result);
  });

  it.each(["# Summary", "  ## Summary", "Summary\n---"])("keeps unlabelled evidence within Tests before %s", boundary => {
    const old = `## Tests\n\nPrevious test.\n\n${boundary}\n\nOther section.`;
    expect(appendEvidenceInPlace(old, observation, genericPending).description).toBe(old.replace(`\n\n${boundary}`, `\n\n${observation}\n\n${boundary}`));
  });

  it("does not interpret a thematic rule after an ATX heading as a second heading", () => {
    const old = "## Tests\n---\n\nAC-12: Prior observation.\n";
    expect(appendEvidenceInPlace(old, observation, genericPending, "AC-12").description).toBe(old.replace("Prior observation.", `Prior observation. — ${observation}`));
  });

  it.each([ev, functional])("keeps protected test tables and appends/refreshed visible proof", evidence => {
    const protectedText = [hidden, nested, html].join("\n\n");
    const old = `## Tests\n\nNot run yet.\n\n${protectedText}\n\nPrevious observation.\n`;
    const result = addTestRow(old, evidence, "en");
    expect(result.replaced).toBe(false);
    expect(result.description).toContain(protectedText);
    expect(visible(result.description)).toContain(evidence.link);
    expect(visible(result.description)).not.toContain("Not run yet.");
    expect(visible(result.description)).toContain("Previous observation.");
    const repeated = addTestRow(result.description, evidence, "en");
    expect(repeated.replaced).toBe(true);
    expect(repeated.description).toBe(result.description);
  });

  it("selects a real table after a hidden example and keeps its inline commit marker readable", () => {
    const initial = addTestRow(`## Tests\n\n${hidden}\n`, functional, "en").description;
    const changed = addTestRow(initial, { ...functional, actual: "43", result: "fail", commit: "b".repeat(40) }, "en");
    expect(changed.replaced).toBe(true);
    expect(changed.description).toContain(hidden);
    expect(visible(changed.description)).toContain("❌ Expected 42. 43");
    expect(changed.description).toContain(atCommit("b".repeat(40)));
    expect(changed.description).not.toContain(atCommit("a".repeat(40)));
  });

  it("does not insert the next row before a multiline comment has closed", () => {
    const old = `## Tests\n\n| Test | Result | Evidence |\n|---|---|---|\n| Prior | pass | [run](https://example.invalid/prior) | <!--\nReviewer note\n-->\n`;
    const result = addTestRow(old, functional, "en");
    expect(result.description).toContain(old.trimEnd());
    expect(visible(result.description)).toContain(functional.link);
  });

  it("does not interpret protected example headings as separate PR sections", () => {
    const old = `## Tests\n\n${nested}\n\n<!--\n## Hidden heading\n-->\n\n## Summary\n\nManual summary.`;
    expect(parseSections(old).sections.map(s => s.heading)).toEqual(["Tests", "Summary"]);
    const result = addTestRow(old, functional, "en");
    expect(result.description).toContain(nested);
    expect(visible(result.description)).toContain(functional.link);
    expect(result.description).toContain("## Summary\n\nManual summary.");
  });

  it("refuses an unclosed markup block instead of writing hidden evidence", () => {
    expect(() => addTestRow("## Tests\n\n<!--\n" + exampleTable, functional, "en")).toThrow(/closed code blocks and comments/);
  });
});
