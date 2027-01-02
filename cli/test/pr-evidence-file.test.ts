import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { appendEvidenceInPlace, overflowPointer } from "../src/lib/templates.js";
import { notRunLine } from "../src/lib/prPendingTest.js";
import { atCommit, recordedTests } from "../src/lib/prTestRows.js";
import { integrationCheck } from "../src/lib/prTldr.js";
import { ctxFor, fakeFetch, sh, tmp, write } from "./helpers.js";

const observation = "Order 17: expected order_id=17; observed `order_id=17` on revision 482ffd7.";
const generic = [notRunLine(false), notRunLine(true)];
const prefix = "\uFEFF<!-- aihub:tldr -->\r\nManual summary.\r\n<!-- /aihub:tldr -->\r\n\r\n## Summary ##\r\n\r\n  Untouched.  \r\n\r\n## Verification\r\n";
const suffix = "## Commits\r\n\r\n  - 0a2e3bf  \r\n\r\n## Links ##\r\n\r\nOriginal link.";
const table = "| Test | Actual |\r\n|---|---|\r\n| Prior test | Prior result |";
const pending = "Not run yet: the deployment check.";
const document = prefix + "\r\nNot run yet.\r\n\r\n" + table + "\r\n\r\n" + pending + "\r\n\r\n" + suffix;

async function world(description: string, text = observation, { status = "active", patchFault = "" } = {}) {
  const dir = tmp();
  const input = tmp();
  sh(dir, ["init", "-b", "main"]);
  sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-test/test-project/_git/test-repo"]);
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
  write(input, "observation.md", text);
  const pr = { pullRequestId: 42, repository: { project: { id: "22222222-2222-2222-2222-222222222222" } }, title: "Manual title", status, description, sourceRefName: "refs/heads/feature/1234-order", targetRefName: "refs/heads/main" };
  const http = fakeFetch([
    { match: /pullrequests\/42\?/i, respond: () => ({ body: pr }) },
    { method: "PATCH", match: /pullrequests\/42\?/i, respond: (call) => {
      if (patchFault !== "unapplied") pr.description = call.body.description;
      if (patchFault) return { status: 503 };
      return { body: pr };
    } },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
    { match: /pullrequests\/42\/threads/i, respond: () => ({ body: { value: [] } }) },
  ]);
  const { ctx, errs, lines } = ctxFor(dir, http.fn);
  const file = join(input, "observation.md");
  const run = (extra: string[] = [], explicit = false) => main(["pr", "update", "--pr", "42", "--json", ...(explicit ? ["--section", "Verification", "--keep-rest", "--append-file", file] : ["--evidence-file", file]), ...extra], ctx);
  return { run, pr, file, calls: http.calls, errs, lines, writes: () => http.calls.filter((c) => c.method !== "GET") };
}

describe("PR local functional evidence file", () => {
  const header = "| Functionele test | Waargenomen resultaat | Bewijs |\n|---|---|---|";
  const log = "[Log](https://example.invalid/order(17))";
  const row = `| Order 17 | ✅ Waarde a\\|b | **${log}** |`;

  it("appends only new linked rows after handwritten and marked rows, preserving CRLF and retries", async () => {
    const manual = `| Order 16 | ✅ Waarde 16 | ${log} |`;
    const prior = `| Order 15 | ✅ Waarde 15 | ${log}${atCommit("a".repeat(40))} |`;
    const before = [header.replace("\n", "\r\n"), manual, prior].join("\r\n");
    const w = await world("## Testen\r\n\r\n" + before + "\r\n\r\n" + suffix, [header, manual, row, row].join("\n"));
    for (let i = 0; i < 2; i++) expect(await w.run(), w.errs.join("\n")).toBe(0);
    expect(w.pr.description).toBe("## Testen\r\n\r\n" + before + "\r\n" + row.replace(log, log + atCommit(null)) + "\r\n\r\n" + suffix);
    expect(recordedTests(w.pr.description).map(r => r.commit)).toEqual([undefined, "aaaaaaaaaa", null]);
    expect(w.calls.map(c => c.method)).toEqual(["GET", "PATCH", "GET"]);
  });

  it("marks compact rows in a mixed file while keeping example tables, unlinked observations and pending rows literal", async () => {
    const compact = "| Test | Result |\n|---|---|\n";
    const link = `| ${log} | pass |`;
    const sample = "~~~md\n" + compact + link + "\n~~~\n\n<!--\n" + compact + link + "\n-->";
    const keep = `| Order | pending |\n| Manual | pass |\n| \`${log}\` | pass |`;
    const w = await world("## Tests", sample + "\n\n" + compact + keep + "\n" + link);
    expect(await w.run(), w.errs.join("\n")).toBe(0);
    expect(w.pr.description).toBe("## Tests\n\n" + sample + "\n\n" + compact + keep + "\n" + link.replace(log, log + atCommit(null)));
    expect(integrationCheck(w.pr.description, false)?.state).toBe("waiting");
    expect(await w.run()).toBe(0);
    expect(w.writes()).toHaveLength(1);
  });

  it("includes the generated marker in the 4000 character limit before any write", async () => {
    const text = header + "\n" + row;
    const old = "## Tests\n\n" + "x".repeat(4000 - "## Tests\n\n\n\n".length - text.length);
    expect(appendEvidenceInPlace(old, text, generic).description).toHaveLength(4000);
    const w = await world(old, text);
    expect(await w.run()).toBe(1);
    expect(w.errs.join("\n")).toContain("cannot move evidence");
    expect(w.calls.map(c => c.method)).toEqual(["GET"]);
    expect(w.pr.description).toBe(old);
  });

  it("preserves literally all other text, old evidence and named pending tests, only removing the generic paragraph", async () => {
    const w = await world(document);
    expect(await w.run(), w.errs.join("\n")).toBe(0);
    const expected = document.replace("Not run yet.\r\n", "").replace(pending + "\r\n", pending + "\r\n\r\n" + observation + "\r\n");
    expect(w.pr.description).toBe(expected);
    expect(w.writes().map((c) => c.body)).toEqual([{ description: expected }]);
    expect(w.calls.map((c) => c.method)).toEqual(["GET", "PATCH"]);
    expect(await w.run(), w.errs.join("\n")).toBe(0);
    expect(w.pr.description).toBe(expected);
    expect(w.calls.map((c) => c.method)).toEqual(["GET", "PATCH", "GET"]);
    expect(JSON.parse(w.lines.at(-1)!)).toMatchObject({ changed: [], notes: ["evidence already present"] });
  });

  it.each([
    ["UTF-8 BOM", Buffer.from("\ufeff" + observation)],
    ["UTF-16LE", Buffer.from("\ufeff" + observation, "utf16le")],
    ["UTF-16BE", Buffer.from("\ufeff" + observation, "utf16le").swap16()],
  ] as const)("preserves observations in %s without the leading marker", async (_, bytes) => {
    const w = await world(document);
    writeFileSync(w.file, bytes);
    expect(await w.run(), w.errs.join("\n")).toBe(0);
    expect(w.pr.description).toBe(document.replace("Not run yet.\r\n", "").replace(pending + "\r\n", pending + "\r\n\r\n" + observation + "\r\n"));
  });

  it.each([
    ["invalid UTF-8", Buffer.from([0xff, 0xfd]), 1],
    ["truncated UTF-16", Buffer.from([0xff, 0xfe, 0x41]), 1],
    ["invalid UTF-16", Buffer.from([0xfe, 0xff, 0xd8, 0x01]), 1],
    ["control character", Buffer.from("Actual \0result"), 1],
    ["open inline code", Buffer.from("Actual `result"), 1],
    ["test counts", Buffer.from("10 unit tests passed"), 4],
  ] as const)("refuses %s locally without suggesting incompatible flags", async (_, bytes, exit) => {
    const w = await world(document);
    writeFileSync(w.file, bytes);
    expect(await w.run()).toBe(exit);
    expect(w.calls).toHaveLength(0);
    expect(w.errs.join("\n")).toContain("--evidence-file");
    expect(w.errs.join("\n")).not.toMatch(/--as-is|--body-file|--append-file|--replace-file/);
    expect(w.pr.description).toBe(document);
  });

  it("needs fewer API calls than the equivalent explicit keep-rest append", async () => {
    const old = "## Summary\n\nManual.\n\n## Verification\n\nPrevious observation.\n\n## Commits\n\nManual commit.\n";
    const a=await world(old), b=await world(old);
    expect(await a.run()).toBe(0);
    expect(await b.run([], true),b.errs.join("\n")).toBe(0);
    expect(a.pr.description).toBe(b.pr.description);
    expect(a.calls).toHaveLength(2);
    expect(b.calls).toHaveLength(5);
    expect(a.writes()).toHaveLength(1);
    expect(b.writes()).toHaveLength(1);
  });

  it("appends evidence to the exact named test, not to the section as a whole, and is idempotent", async () => {
    const target = "- AC-12: Not run yet. Original observation.  \r\n";
    const old = prefix + "\r\nNot run yet.\r\n\r\n" + table + "\r\n\r\n- AC-123: Unchanged.\r\n" + target
      + "- AC-13: " + observation + "\r\n\r\n" + suffix;
    const w = await world(old, observation + "\r\n");
    const args = ["--evidence-for", "AC-12:"];
    expect(await w.run(args), w.errs.join("\n")).toBe(0);
    const result = old.replace(target, "- AC-12: Not run yet. Original observation. — " + observation + "  \r\n");
    expect(w.pr.description).toBe(result);
    expect(w.writes().map((c) => c.body)).toEqual([{ description: result }]);
    expect(await w.run(args)).toBe(0);
    expect(w.calls.map((c) => c.method)).toEqual(["GET", "PATCH", "GET"]);
    expect(JSON.parse(w.lines.at(-1)!)).toMatchObject({ changed: [], notes: ["evidence already present"] });
  });

  it("accepts a copied complete criterion only at the unique visible label and repeats the same append idempotently", async () => {
    const target = "- [ ] AC-12: order total: cents  \r\n";
    const old = prefix + "\r\n- AC-123: order total: euros\r\n" + target + "\r\n" + suffix;
    const w = await world(old);
    const args = ["--evidence-for", "AC-12: order total: cents"];
    expect(await w.run(args), w.errs.join("\n")).toBe(0);
    const expected = old.replace(target, target.trimEnd() + " — " + observation + "  \r\n");
    expect(w.pr.description).toBe(expected);
    expect(w.writes().map(c => c.body)).toEqual([{ description: expected }]);
    expect(await w.run(args), w.errs.join("\n")).toBe(0);
    expect(w.calls.map(c => c.method)).toEqual(["GET", "PATCH", "GET"]);
    expect(JSON.parse(w.lines.at(-1)!)).toMatchObject({ changed: [], notes: ["evidence already present"] });
    expect(appendEvidenceInPlace(expected, "Observed order 18.", generic, "AC-12: order total: cents — " + observation).description)
      .toBe(expected.replace(observation, observation + " — Observed order 18."));
  });

  it.each([
    "AC-12: order",
    "AC-12: order total: different currency",
    "AC-12: Order total",
    "AC-12:  order total",
    "AC-12: order total — earlier result",
  ])("does not discard a differing criterion suffix (%j)", async selector => {
    const old = "## Verification\n\n- AC-12: order total — earlier observation\n";
    const w = await world(old);
    expect(await w.run(["--evidence-for", selector])).not.toBe(0);
    expect(w.pr.description).toBe(old);
    expect(w.calls.map(c => c.method)).toEqual(["GET"]);
    expect(w.errs.join("\n")).toContain('--evidence-for "AC-12"');
    expect(w.errs.join("\n")).toContain("nothing written");
  });

  it.each([
    ["duplicate labels", "## Tests\nAC-12: order total\nAC-12: other"],
    ["protected code", "## Tests\n```md\nAC-12: order total\n```"],
    ["protected comment", "## Tests\n<!--\nAC-12: order total\n-->"],
    ["table", "## Tests\nAC-12: order total | Actual\n--- | ---"],
    ["table ambiguity", "## Tests\nAC-12: order total\n\n| Test | Result |\n|---|---|\n| AC-12 | Prior |"],
    ["setext heading", "## Tests\nAC-12: order total\n---"],
    ["other section", "## Tests\nPrior test\n## Summary\nAC-12: order total"],
  ])("a full criterion does not bypass %s protection", async (_, old) => {
    const w = await world(old);
    expect(await w.run(["--evidence-for", "AC-12: order total"])).not.toBe(0);
    expect(w.pr.description).toBe(old);
    expect(w.writes()).toHaveLength(0);
  });

  it("rejects a multiline copied criterion and accepts the old trailing-colon syntax", async () => {
    const old = "## Tests\n- AC-12: order total\n";
    const w = await world(old);
    expect(await w.run(["--evidence-for", "AC-12: order total\nsecond line"])).not.toBe(0);
    expect(await w.run(["--evidence-for", "AC-12: order total\n"])).not.toBe(0);
    expect(w.writes()).toHaveLength(0);
    expect(await w.run(["--evidence-for", "AC-12:"], false)).toBe(0);
    expect(w.pr.description).toBe(old.trimEnd() + " — " + observation + "\n");
  });

  it("help recommends the label and explains exact matching of a complete criterion", async () => {
    const w = await world("## Tests\nAC-12: order total");
    expect(await w.run(["--help"])).toBe(0);
    expect(w.lines.join("\n")).toContain("(label e.g. AC-12)");
    expect(await w.run(["--help", "--full"])).toBe(0);
    expect(w.lines.join("\n")).toContain('--evidence-for "AC-12"');
    expect(w.lines.join("\n")).toContain("must match the existing line exactly");
    expect(w.calls).toHaveLength(0);
  });

  it.each(["AC-12:", "- AC-12:", "- AC-12", "2. AC-12:", "- [ ] AC-12:"])("preserves the label and list marker %s", line => {
    const old = "## Testen\n\n" + line + "  ";
    const next = appendEvidenceInPlace(old, observation, generic, "AC-12").description;
    expect(next).toBe("## Testen\n\n" + line + (line.endsWith(":") ? " " : ": ") + observation + "  ");
    const more = appendEvidenceInPlace(next, "Observed order 18.", generic, "AC-12").description;
    expect(more).toBe(next.trimEnd() + " — Observed order 18.  ");
    expect(appendEvidenceInPlace(more, observation, generic, "AC-12").description).toBe(more);
  });

  it("distinguishes plain text from a labelled point without falling back to an unrequested edit", () => {
    const old = "## Tests\nExport check\n";
    expect(() => appendEvidenceInPlace(old, observation, generic, "Export check"))
      .toThrow(/found 0.*nothing written.*whole bullet.*general observation.*omit --evidence-for/i);
    const next = appendEvidenceInPlace(old, observation, generic).description;
    expect(next).toContain(old);
    expect(next).toContain(observation);
    expect(next).not.toContain("Export check:");
  });

  it("does not interpret the same label inside protected markup as a test line", () => {
    const protectedText = "```md\nAC-12: Example\n```\n<!--\nAC-12: Hidden\n-->\n";
    const old = "## Tests\n\n" + protectedText + "\nAC-12: Original\n";
    expect(appendEvidenceInPlace(old, observation, generic, "AC-12").description).toBe(old.trimEnd() + " — " + observation + "\n");
  });

  it("supports an exact multiword label with no change to links or checkbox status", () => {
    const old = "## Testen\n\n- [ ] Export controle: [prior evidence](https://example.test/17)\n";
    expect(appendEvidenceInPlace(old, observation, generic, "Export controle").description).toBe(old.trimEnd() + " — " + observation + "\n");
  });

  it.each([
    ["prefix only", "## Tests\nAC-123: Other"],
    ["case mismatch", "## Tests\nac-12: Other"],
    ["duplicate labels", "## Tests\nAC-12: First\n- AC-12: Second"],
    ["code only", "## Tests\n```md\nAC-12: Example\n```"],
    ["comment only", "## Tests\n<!--\nAC-12: Hidden\n-->"],
    ["indented code", "## Tests\n\n    AC-12: Code"],
    ["table only", "## Tests\n| Test | Result |\n|---|---|\n| AC-12 | Prior |"],
    ["table ambiguity", "## Tests\nAC-12: Prior\n\n| Test | Result |\n|---|---|\n| AC-12 | Prior |"],
    ["table without leading pipe", "## Tests\nTest | Result\n---|---\nAC-12: Prior | Pass"],
    ["other section", "## Tests\nUnknown\n## Summary\nAC-12: Other"],
    ["level one boundary", "## Tests\nUnknown\n# Summary\nAC-12: Other"],
    ["indented heading boundary", "## Tests\nUnknown\n  ## Summary\nAC-12: Other"],
    ["setext heading boundary", "## Tests\nUnknown\n\nSummary\n---\nAC-12: Other"],
    ["setext target", "## Tests\nAC-12: Header\n---\nPrior"],
    ["duplicate test sections", "## Tests\nAC-12: First\n  ## Testen\nOther"],
    ["setext test section", "## Tests\nAC-12: First\n\nTesten\n---\nOther"],
  ])("rejects an unclear labelled line (%s) without PATCH", async (_, old) => {
    const w = await world(old);
    expect(await w.run(["--evidence-for", "AC-12"])).not.toBe(0);
    expect(w.pr.description).toBe(old);
    expect(w.writes()).toHaveLength(0);
  });

  it.each(["Result one.\nResult two.", "Actual: a | b", "<!-- Hidden result -->", "` ```", "Result.\\"])("rejects unsuitable inline evidence %j", async text => {
    const w = await world("## Tests\nAC-12: Prior", text);
    expect(await w.run(["--evidence-for", "AC-12"])).not.toBe(0);
    expect(w.writes()).toHaveLength(0);
  });

  it("refuses the label option without the evidence file before any API call", async () => {
    const w = await world("## Verification\nAC-12: Prior");
    expect(await w.run(["--evidence-for", "AC-12"], true)).not.toBe(0);
    expect(w.calls).toHaveLength(0);
  });

  it("refuses repeated label options before any API call", async () => {
    const w = await world("## Verification\nAC-12: Prior\nAC-13: Other");
    expect(await w.run(["--evidence-for", "AC-12", "--evidence-for", "AC-13"])).not.toBe(0);
    expect(w.calls).toHaveLength(0);
  });

  it("never removes a line in a code example, comment, named subsection or indented block", () => {
    const inside = "```md\n~~~\nNot run yet.\n## Tests\n~~~\n```\n\n<!--\nNog niet uitgevoerd.\n-->\n\n<pre><code>\nNot run yet.\n</code>\nNog niet uitgevoerd.\n</pre>\n\n    Not run yet.\n\n### Integration test\n\nNot run yet.";
    const old = "## Testen\n\n" + inside + "\n\n## Summary\nOther text.\n";
    const next = appendEvidenceInPlace(old, observation, generic).description;
    expect(next).toContain(inside);
    expect(next).toContain(observation);
    expect(next.endsWith("## Summary\nOther text.\n")).toBe(true);
  });

  it("preserves a bare pending marker associated with an earlier plain-text label", () => {
    const old = "## Verification\n\nDeployment acceptance test\n\nNot run yet.\n";
    expect(appendEvidenceInPlace(old, observation, generic).description).toContain(old.trimEnd());
  });

  it("normalizes evidence line endings before checking for hidden headings", async () => {
    const w=await world(document,"Observation\r## Other section\rUnexpected change");
    expect(await w.run()).not.toBe(0);
    expect(w.writes()).toHaveLength(0);
    expect(() => appendEvidenceInPlace("## Tests\rOriginal", observation, generic)).toThrow(/line endings/);
  });

  it("handles an empty section, final-newline style and a code example in the new evidence", () => {
    expect(appendEvidenceInPlace("## Tests", observation, generic).description).toBe("## Tests\n\n" + observation);
    expect(appendEvidenceInPlace("## Tests\r\n", observation, generic).description).toBe("## Tests\r\n\r\n" + observation + "\r\n");
    const code = "Observed:\n```json\n{\"order_id\": \"17\"}\n```";
    expect(appendEvidenceInPlace("## Testen\n\nNog niet uitgevoerd.\n", code, generic).description).toContain(code);
  });

  it.each([
    ["duplicate", "## Tests\nA\n## Tests\nB"],
    ["ambiguous kinds", "## Tests\nA\n## Verification\nB"],
    ["qualified only", "## Tests (integration)\nA"],
    ["no heading", "## Summary\nA"],
    ["overflow pointer", document + overflowPointer("nl")],
    ["overflow length", "## Tests\n" + "x".repeat(3990)],
    ["signature", document + "\n\nWritten by AI"],
    ["unclosed fence", "## Tests\n```\nold"],
  ])("refuses %s without a write", async (_, old) => {
    const w=await world(old);
    expect(await w.run()).not.toBe(0);
    expect(w.writes()).toHaveLength(0);
  });

  it.each(["", "   ", "Not run yet.", "## Verification\nActual result", "### Subheading\nActual", "Result `broken", "10 unit tests passed", "```\nResult"])("refuses unsafe or empty evidence %j", async text => {
    const w=await world(document,text);
    expect(await w.run()).not.toBe(0);
    expect(w.writes()).toHaveLength(0);
  });

  it.each([["--title", "Changed"], ["--as-is"], ["--section", "Verification"], ["--append-text", "x"], ["--replace-text", ""], ["--no-criteria"], ["--keep-rest"], ["--draft", "true"], ["--target", "other"], ["--remove-section", "Commits"]])("refuses combining %j before any API call", async (...args) => {
    const w=await world(document);
    expect(await w.run(args)).not.toBe(0);
    expect(w.calls).toHaveLength(0);
  });

  it("refuses closed PRs and never resends an uncertain PATCH", async () => {
    const closed=await world(document,observation,{status:"completed"});
    expect(await closed.run()).not.toBe(0);
    expect(closed.writes()).toHaveLength(0);
    for (const patchFault of ["applied", "unapplied"]) {
      const w=await world(document,observation,{patchFault});
      expect(await w.run(),w.errs.join("\n")).toBe(patchFault==="applied" ? 0 : 1);
      expect(w.calls.map((c)=>c.method)).toEqual(["GET","PATCH","GET"]);
      expect(w.writes()).toHaveLength(1);
    }
  });
});
