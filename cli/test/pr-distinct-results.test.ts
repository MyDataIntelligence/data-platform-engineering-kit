import { describe, expect, it } from "vitest";
import { addTestRow, type Evidence } from "../src/lib/prGold.js";
import { parseSections } from "../src/lib/templates.js";

const ev: Evidence = { name: "Export check", result: "pass", link: "https://example.invalid/runs/1", checked: "Producer output", expected: "order_id=17", actual: "order_id=17", criterion: "R7" };
const base = "## Verification\n\nManual note.\n";
const body = (description: string): string => parseSections(description).sections.find((s) => s.heading === "Verification")!.body;

describe("independent test evidence", () => {
  it("keeps distinct criteria, tests, checked scopes and evidence links, refreshing only the same check", () => {
    let d = addTestRow(base, ev, "en").description;
    for (const extra of [
      { criterion: "R8", actual: "consumer=17" },
      { name: "Different check", actual: "other result" },
      { checked: "Second scope", actual: "scope result" },
      { link: "https://example.invalid/runs/2", actual: "new measurement" },
    ]) {
      const result = addTestRow(d, { ...ev, ...extra }, "en");
      expect(result.replaced).toBe(false);
      d = result.description;
    }
    const result = addTestRow(d, { ...ev, actual: "updated result", result: "fail" }, "en");
    expect(result.replaced).toBe(true);
    expect(body(result.description)).toContain("❌ Expected order_id=17. updated result");
    for (const fact of ["consumer=17", "other result", "scope result", "new measurement"]) expect(body(result.description)).toContain(fact);
    expect(body(result.description).match(/\| Export check · Producer output \(criterion R7\)/g)).toHaveLength(2);
    expect(addTestRow(result.description, { ...ev, actual: "updated result", result: "fail" }, "en").description).toBe(result.description);
  });

  it("preserves unrelated tables and notes and selects a subsequent actual test result table", () => {
    const criteria = "| Criterion | How tested | Outcome | Link |\n|---|---|---|---|\n| R7 | inspect | existing | https://example.invalid/spec |";
    const example = "```md\n| Test | Result |\n|---|---|\n| example | literal |\n```";
    const table = "| Test | What was checked | Expected | Actual | Evidence | Owner note |\n|---|---|---|---|---|:---:|\n| Export check | Producer output (criterion R7) | expected sample | old | [run](https://example.invalid/runs/1) · handwritten note | Keep me |";
    const d = `${base}\n${criteria}\n\n${example}\n\n${table}\n\nFinal manual paragraph.\n`;
    const result = addTestRow(d, { ...ev, expected: undefined, actual: "new" }, "en");
    expect(result.replaced).toBe(true);
    for (const preserved of [criteria, example, "Final manual paragraph.", "Owner note", "Keep me", "handwritten note", "expected sample", ":---:"]) expect(result.description).toContain(preserved);
    expect(result.description).toContain("| new | [run]");
    const appended = addTestRow(`${base}\n${criteria}\n`, ev, "en");
    expect(appended.description).toContain(criteria);
    expect(appended.description).toContain("| Functional test | Observed result | Evidence |");
  });

  it("preserves legacy values and extra columns when upgrading a result table", () => {
    const d = `${base}\n| Test | Result | Duration | Owner |\n|---|---|---|---|\n| Manual | pass | 12s | Planner |`;
    const out = addTestRow(d, ev, "en").description;
    expect(out).toContain("| Test | What was checked | Expected | Actual | Evidence | Duration | Owner |");
    expect(out).toContain("| Manual | - | - | pass | - | 12s | Planner |");
  });

  it("keeps distinct status-only tests sharing a link and preserves manually filled cells", () => {
    const simple: Evidence = { name: "One", result: "pass", link: ev.link };
    const d = `${base}\n| Test | Result | Evidence | Owner |\n|---|---|---|---|\n| One | pass | [run](${ev.link}) | Planner |`;
    const two = addTestRow(d, { ...simple, name: "Two" }, "en");
    expect(two.replaced).toBe(false);
    const update = addTestRow(two.description, { ...simple, result: "fail" }, "en");
    expect(update.replaced).toBe(true);
    expect(update.description).toContain(`| One | fail | [run](${ev.link}) | Planner |`);
    expect(update.description).toContain(`| Two | pass | [run](${ev.link}) | - |`);
  });
});
