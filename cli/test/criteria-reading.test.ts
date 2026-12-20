import { makeRepo } from "./helpers.js";
import { describe, expect, it } from "vitest";
import { mdToHtml, htmlToMd } from "../src/lib/story.js";
import { parseCriteria } from "../src/lib/e2e/criteria.js";
import { prCriteria } from "../src/lib/e2e/prSection.js";
import { criteriaRecord, criteriaStatus, plainCriteria, readCriteria, writeCriteria } from "../src/lib/e2e/workitem.js";
import { setup } from "./storiesWorld.js";

const AC = "Microsoft.VSTS.Common.AcceptanceCriteria";
const CRITERIA_TABLE = "<table><tr><td>Criterium</td><td>Hoe getest</td><td>Bewijs</td></tr><tr><td>De export heeft een kopregel</td><td>Unit-test: test_header</td><td>groen</td></tr><tr><td>Testorders staan er niet in</td><td>-</td><td></td></tr><tr><td>&lt;criterium&gt;</td><td></td><td></td></tr></table>";
const COLUMNS = "<ul><li>The export has a header</li></ul><table><tr><td>Column</td><td>Type</td></tr><tr><td>order_id</td><td>int</td></tr><tr><td>amount</td><td>decimal</td></tr></table>";

describe("criteria typed as separate lines, without a list", () => {
  it("lines typed with Enter in the editor (blocks, paragraphs or line breaks) are one criterion each", () => {
    for (const html of ["<div>The file has a header</div><div>Test orders are not in it</div><div>The file is named orders.csv</div>", "<p>The file has a header</p><p>Test orders are not in it</p><p>The file is named orders.csv</p>", "<div>The file has a header<br>Test orders are not in it<br>The file is named orders.csv</div>"]) {
      expect(parseCriteria(htmlToMd(html)).map((c) => [c.n, c.text]), html).toEqual([
        [1, "The file has a header"],
        [2, "Test orders are not in it"],
        [3, "The file is named orders.csv"],
      ]);
    }
  });

  it("lines typed below a list are criteria of their own, not the end of its last item", () => {
    const three = ["Header row", "No test orders", "File named orders.csv"];
    // the editor: a numbered list, then two lines typed with Enter
    expect(parseCriteria(htmlToMd("<ol><li>Header row</li></ol><div>No test orders</div><div>File named orders.csv</div>")).map((c) => c.text)).toEqual(three);
    // dpek's own round trip of a list followed by paragraphs
    expect(parseCriteria(htmlToMd(mdToHtml("- Header row\n\nNo test orders\n\nFile named orders.csv"))).map((c) => c.text)).toEqual(three);
    // markdown: a blank line ends the list item
    expect(parseCriteria("1. Header row\n\nNo test orders\nFile named orders.csv").map((c) => c.text)).toEqual(three);
    // without a blank line the line still goes on in the item, and an indented one or a step after a blank line too
    expect(parseCriteria("1. Als ik een datum kies, bevat het bestand\nalle orders van die dag.").length).toBe(1);
    expect(parseCriteria("- Header row\n\n  with the column names").length).toBe(1);
    expect(parseCriteria("- Given an export without orders\n\nWhen I open the file\n\nThen it has only the header").length).toBe(1);
  });

  it("writing the criteria back keeps the picture of the criteria field, and never adds its table a second time", async () => {
    const t = setup();
    const img = '<img src="https://dev.azure.com/ferron-test/_apis/wit/attachments/3?fileName=c.png">';
    t.items[101].fields[AC] = `<ul><li>The file has a header</li></ul><table><tr><td>order_id</td><td>int</td></tr></table><div>${img}</div>`;
    const s = t.s();
    for (let i = 0; i < 2; i++) {
      const cur = await readCriteria(s, 101);
      expect(cur.criteria.map((c) => c.text)).toEqual(["The file has a header", "order_id | int"]);
      expect((await writeCriteria(s, 101, cur.rev, cur.criteria)).status).toBe("saved");
    }
    expect(String(t.items[101].fields[AC]).split("<img").length - 1).toBe(1);
    expect(String(t.items[101].fields[AC])).not.toContain("<table>");
  });

  it("criteria in a table: a row each; a header that names the columns gives how tested and proof, and is no criterion itself", () => {
    expect(parseCriteria(htmlToMd(CRITERIA_TABLE))).toEqual([
      { n: 1, text: "De export heeft een kopregel", how: "Unit-test: test_header", proof: "groen" },
      { n: 2, text: "Testorders staan er niet in" },
    ]);
    // without such a header every row is a criterion; a list after the table goes on counting
    expect(parseCriteria(htmlToMd("<table><tr><td>The file has a header</td></tr><tr><td>Test orders are not in it</td></tr></table><ul><li>The name has the date</li></ul>")).map((c) => [c.n, c.text])).toEqual([
      [1, "The file has a header"],
      [2, "Test orders are not in it"],
      [3, "The name has the date"],
    ]);
    // the first row of a table of more columns names them: it is no criterion
    expect(parseCriteria(htmlToMd(COLUMNS)).map((c) => c.text)).toEqual(["The export has a header", "order_id | int", "amount | decimal"]);
  });

  it("criteria read from a table and written back are written once: the table goes, no row comes back a second time", async () => {
    for (const [field, want] of [
      [COLUMNS, ["The export has a header", "order_id | int", "amount | decimal"]],
      [CRITERIA_TABLE, ["De export heeft een kopregel", "Testorders staan er niet in"]],
    ] as const) {
      const t = setup();
      t.items[101].fields[AC] = field;
      const s = t.s();
      for (let i = 0; i < 2; i++) {
        const cur = await readCriteria(s, 101);
        expect(cur.criteria.map((c) => c.text)).toEqual(want);
        expect((await writeCriteria(s, 101, cur.rev, cur.criteria)).status).toBe("saved");
      }
      expect(String(t.items[101].fields[AC])).not.toContain("<table>");
    }
  });

  it("a heading above the criteria is not a criterion", () => {
    expect(parseCriteria(htmlToMd("<h2>Acceptatiecriteria</h2><ul><li>Het bestand heeft een kopregel</li></ul>")).map((c) => c.text)).toEqual(["Het bestand heeft een kopregel"]);
    expect(parseCriteria("## Acceptance criteria\nThe file has a header\nTest orders are not in it").length).toBe(2);
  });

  it("one criterion over more lines stays one: a list item that goes on, an indented line, the steps of a Given/When/Then", () => {
    expect(parseCriteria("1. Als ik een datum kies, bevat het bestand\nalle orders van die dag.\n2. Het bestand heeft een kopregel").map((c) => c.text)).toEqual(["Als ik een datum kies, bevat het bestand alle orders van die dag.", "Het bestand heeft een kopregel"]);
    expect(parseCriteria("Given an export without orders\n  When I open the file\n  Then it has only the header").length).toBe(1);
    expect(parseCriteria(htmlToMd("<div>Given an export without orders</div><div>When I open the file</div><div>Then it has only the header</div><div>And the file name has the date</div><div>The file uses ; as separator</div>")).map((c) => c.text)).toEqual(["Given an export without orders When I open the file Then it has only the header And the file name has the date", "The file uses ; as separator"]);
    expect(parseCriteria("Gegeven een export zonder orders\nAls ik het bestand open\nDan staat er alleen de kopregel in\nAls ik een datum kies, bevat het bestand de orders van die dag").length).toBe(2);
    // how tested and proof still close a criterion written as a line
    expect(parseCriteria("The file has a header\nHow tested: Unit-test: test_header\nProof: green run\nTest orders are not in it").map((c) => [c.text, c.how])).toEqual([
      ["The file has a header", "Unit-test: test_header"],
      ["Test orders are not in it", undefined],
    ]);
  });

  it("one proof is then not 'all proven': the status counts every line", async () => {
    const t = setup();
    t.items[101].fields[AC] = "<div>The file has a header</div><div>Test orders are not in it</div><div>The file is named orders.csv</div>";
    const s = t.s();
    t.ctx.cwd = makeRepo().dir;
    const st = await criteriaRecord(t.ctx, s, { id: 101, criterion: 1, result: "pass", evidence: "test_header, green" });
    expect([st.proven, st.total]).toEqual([1, 3]);
    expect((await prCriteria(t.ctx, s.c, 101, "en"))?.status.total).toBe(3);
  });
});

describe("the text of an empty section is never an acceptance criterion", () => {
  it("a lone dash, the empty-section texts, a TODO and the template's own hint lines give no criterion", () => {
    for (const text of ["-", "n.v.t.", "N/A", "TODO", "(empty)", "- [ ] <observable result 1>\n- [ ] <observable result 2>", "<waarneembaar resultaat 1>"]) {
      expect(parseCriteria(htmlToMd(mdToHtml(text))), text).toEqual([]);
    }
    expect(parseCriteria("Niet van toepassing", "Niet van toepassing")).toEqual([]);
    // a hint line with its own how-tested line goes as a whole; the real criterion after it is number 1
    expect(parseCriteria("1. <observable result 1>\n   How tested: <how>\n2. The file has a header").map((c) => [c.n, c.text, c.how])).toEqual([[1, "The file has a header", undefined]]);
    // a real criterion that only starts with such a word stays
    expect(parseCriteria("- TODO-lijst toont de open punten\n- N/A is shown for an empty cell").length).toBe(2);
  });

  it("a story whose criteria field holds only the empty-section text has no criteria: none to show, none for the pull request", async () => {
    const t = setup();
    t.items[101].fields[AC] = "<p>-</p>";
    const s = t.s();
    const c = await readCriteria(s, 101);
    expect(c.criteria).toEqual([]);
    const st = await criteriaStatus(t.ctx, s, 101);
    expect([st.proven, st.total]).toEqual([0, 0]);
    expect(await prCriteria(t.ctx, s.c, 101, "en")).toBeUndefined();
  });

  it("the team's own empty-section text in the criteria field is no criterion either, in the story and in the pull request", async () => {
    const t = setup();
    t.items[101].fields[AC] = "<p>Not filled in yet</p>";
    const s = t.s();
    s.teamCfg = { ...s.teamCfg, workItems: { ...s.teamCfg.workItems, emptySection: "Not filled in yet" } };
    expect((await readCriteria(s, 101)).criteria).toEqual([]);
    expect(await prCriteria(t.ctx, s.c, 101, "en", s.teamCfg)).toBeUndefined();
  });

  it("the empty-section text in the criteria field and the real criteria under the other language's heading in the description: the real ones are read", async () => {
    const t = setup();
    t.items[101].fields[AC] = "<p>-</p>";
    t.items[101].fields["System.Description"] = mdToHtml("-\n\n## Technical notes\n\n-\n\n## Beschrijving\n\nAls planner wil ik een export.\n\n## Acceptatiecriteria\n\n- Het bestand heeft een kopregel\n- Testorders staan er niet in");
    const s = t.s();
    expect(parseCriteria(plainCriteria(t.items[101].fields)).map((c) => c.text)).toEqual(["Het bestand heeft een kopregel", "Testorders staan er niet in"]);
    expect((await readCriteria(s, 101)).criteria.map((c) => c.text)).toEqual(["Het bestand heeft een kopregel", "Testorders staan er niet in"]);
    expect((await prCriteria(t.ctx, s.c, 101, "en"))?.status.total).toBe(2);
  });
});
