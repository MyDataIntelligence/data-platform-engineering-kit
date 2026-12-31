import { describe, expect, it } from "vitest";
import { addTestRow, NEEDS_FACTS, prTestsAdd } from "../src/lib/prGold.js";
import { factsLine } from "../src/commands/fabric-deep.js";
import { markLast, parseSections } from "../src/lib/templates.js";

const BLOCK = "Release metadata";
const PR = markLast("## Samenvatting\nEen bestand per dag.\n\n## Testen\nNog niet uitgevoerd.\n\n## Release metadata\n-\n", [BLOCK]);
const ev = {
  name: "Fabric Notebook nb_orders",
  result: "pass" as const,
  link: "https://example.invalid/job/1",
  durationMs: 43_000,
  checked: "rijen in gold.orders voor 27-11, kolom customer_id gevuld",
  expected: "12 rijen, 0 lege customer_id",
  actual: "12 rijen, 0 lege customer_id",
  criterion: "2",
  details: "https://example.invalid/pr/1?_a=overview&discussionId=7",
};

describe("a test result says what was checked and what really came out (PR gold standard)", () => {
  it("shows one observation with linked evidence and no duplicate expected value", () => {
    const d = addTestRow(PR, ev, "nl").description;
    const tests = parseSections(d).sections.find((s) => s.heading === "Testen")!.body;
    expect(tests).toContain("| Functionele test | Waargenomen resultaat | Bewijs |");
    expect(tests).toContain("| Fabric Notebook nb_orders · rijen in gold.orders voor 27-11, kolom customer_id gevuld (criterium 2) | ✅ 12 rijen, 0 lege customer_id | [Bron](https://example.invalid/job/1) · [details](https://example.invalid/pr/1?_a=overview&discussionId=7) |");
    expect(tests).not.toMatch(/Nog niet uitgevoerd/);
    expect(parseSections(d).sections.at(-1)!.heading).toBe(BLOCK);
  });

  it("a failed test contrasts expected and observed values; a second run of the same link refreshes its row", () => {
    let d = addTestRow(PR, ev, "nl").description;
    d = addTestRow(d, { ...ev, result: "fail", actual: "11 rijen, 1 lege customer_id" }, "nl").description;
    const tests = parseSections(d).sections.find((s) => s.heading === "Testen")!.body;
    expect(tests.match(/nb_orders/g)).toHaveLength(1);
    expect(tests).toContain("| ❌ Verwacht 12 rijen, 0 lege customer_id. 11 rijen, 1 lege customer_id |");
  });

  it("an older status-only table gets the gold columns; its rows keep their result and link", () => {
    const old = "## Testen\n| Test | Resultaat | Duur |\n|---|---|---|\n| [Pipeline ci #1](https://example.invalid/b/1) | geslaagd | 1m 2s |\n";
    const d = addTestRow(old, ev, "nl").description;
    expect(d).toContain("| Test | Wat gecontroleerd | Verwacht | Werkelijk | Bewijs |");
    expect(d).toContain("| [Pipeline ci #1](https://example.invalid/b/1) | - | - | geslaagd | - |");
  });

  it("pr tests add refuses a status and a link alone (before any call), unless --as-is", async () => {
    const ctx = { cwd: process.cwd(), env: {}, fetch: async () => { throw new Error("no call expected"); }, out: () => {}, err: () => {} } as never;
    for (const actual of ["passed", "not tested", "✅ green"]) {
      await expect(prTestsAdd(ctx, { fromRun: "379", checked: "Unchanged sync", actual })).rejects.toThrow(NEEDS_FACTS);
    }
    await expect(prTestsAdd(ctx, { fromRun: "379" })).rejects.toThrow(NEEDS_FACTS);
    await expect(prTestsAdd(ctx, { fromRun: "379", checked: "x" })).rejects.toThrow(/--actual/);
    await expect(prTestsAdd(ctx, { link: "https://example.invalid", checked: "x", actual: "y" })).rejects.toThrow(/--name/);
  });

  it("fabric run --wait prints the facts a result can quote", () => {
    expect(factsLine({ durationMs: 43_200, copies: [{ activity: "Copy orders", rowsRead: 12, rowsCopied: 12, status: "Succeeded" }] })).toBe("duration 43s; Copy orders: 12 rows read, 12 copied");
    expect(factsLine({ copies: [{ activity: "Copy x", status: "Failed" }] })).toBe("Copy x: ? rows read, ? copied (Failed)");
  });
});

it("reports independent API outcomes and retains a single table on repeated evidence updates", async () => {
  const { recordedTests } = await import("../src/lib/prTestRows.js");
  const { appendEvidenceInPlace } = await import("../src/lib/templates.js");
  const pr = "## Summary\r\n\r\nProtect orders.\r\n\r\n## Tests\r\n\r\nNot run yet.\r\n\r\n## Actions\r\nNone.";
  const table = "| Functional test | Observed result | Evidence |\n|---|---|---|\n";
  const first = "| POST /orders without customer | ✅ 400 and no order stored | [Log](https://example.invalid/build?buildId=9) |";
  const second = "| POST /orders twice | ❌ Two different IDs | [Log](https://example.invalid/build?buildId=9) |";
  const third = "| GET /orders/42 | ⚠️ 200 only, content unchecked | [Log](https://example.invalid/response) |";
  const add = (d: string, rows: string[]) => appendEvidenceInPlace(d, table + rows.join("\n"), ["Not run yet."]).description;
  const d = add(add(pr, [first]), [first, second, third]);
  expect(d).toBe(add(d, [second, third]));
  expect(d.split("| Functional test |")).toHaveLength(2);
  expect(d).toContain([first, second, third].join("\r\n"));
  expect(d.endsWith("## Actions\r\nNone.")).toBe(true);
  expect(recordedTests(d).map(t => t.result)).toEqual(["pass", "fail", "partial"]);
  expect(recordedTests(d.replace("✅ 400 and no order stored", "Response unavailable"))[0].result).toBe("unknown");
});
