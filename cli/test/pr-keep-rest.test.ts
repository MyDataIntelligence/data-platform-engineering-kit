import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cachedFetch, newAdoCacheProcess, setAdoCacheMode } from "../src/lib/adoCache.js";
import { getPr } from "../src/lib/ado.js";
import { repoClient } from "../src/lib/context.js";
import { main } from "../src/router.js";
import { editSectionInPlace, LAST_MARK, overflowPointer, sectionInput } from "../src/lib/templates.js";
import { ctxFor, fakeFetch, sh, tmp, write } from "./helpers.js";

const prefix = "\uFEFF## Samenvatting   ##\r\n\r\nBehoud   deze regel.\r\n\r\n\r\n## Testen\r\n";
const suffix = "## Commits\r\n\r\n  - 0a2e3bf  \r\n\r\n## Links ##\r\n\r\nn.v.t.";
const old = prefix + "\r\nEerste proef geslaagd.\r\n\r\n" + suffix;

async function update(description: string, args: string[], status = "active", duringPolicy?: (pr: {
  description: string; sourceRefName: string; status: string;
}) => void) {
  const dir = tmp();
  sh(dir, ["init", "-b", "main"]);
  sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
  write(dir, "note.md", "## Testen\n\nEen tweede proef is geslaagd.\n");
  const pr = { pullRequestId: 42, repository: { project: { id: "22222222-2222-2222-2222-222222222222" } }, title: "Zelf gekozen titel", status, description, sourceRefName: "refs/heads/feature/1234-order", targetRefName: "refs/heads/main" };
  const http = fakeFetch([
    { match: /pullrequests\/42\?/i, respond: () => ({ body: pr }) },
    { method: "PATCH", match: /pullrequests\/42\?/i, respond: c => ({ body: Object.assign(pr, c.body) }) },
    { match: /policy\/evaluations/, respond: () => {
      duringPolicy?.(pr);
      return { body: { value: [] } };
    } },
    { match: /pullrequests\/42\/threads/i, respond: () => ({ body: { value: [] } }) },
  ]);
  const { ctx, errs, lines } = ctxFor(dir, http.fn);
  const rc = await main(["pr", "update", "--pr", "42", "--section", "Testen", ...args.map((arg) => arg === "note.md" ? join(dir, arg) : arg)], ctx);
  return { rc, errs, lines, calls: http.calls, writes: http.calls.filter((c) => c.method !== "GET") };
}

describe("pr update --keep-rest", () => {
  it("writes just the description, retains unrelated bytes and still checks policy and threads", async () => {
    const { calls, rc, writes, errs } = await update(old, ["--keep-rest", "--append-file", "note.md"]);
    expect(rc, errs.join("\n")).toBe(0);
    expect(writes).toHaveLength(1);
    expect(writes[0].body).toEqual({ description: prefix + "\r\nEerste proef geslaagd.\r\n\r\nEen tweede proef is geslaagd.\r\n\r\n" + suffix });
    expect(calls).toHaveLength(5);
    expect(calls.some((c) => c.url.includes("/policy/evaluations"))).toBe(true);
    expect(calls.some((c) => c.url.includes("/threads"))).toBe(true);
    expect(calls.some((c) => /\/commits|\/properties|\/workitems/.test(c.url))).toBe(false);
  });

  it.each([[[]], [["--json"]]])("skips a byte-identical scoped replacement and still reads review (%j)", async (output) => {
    const { rc, lines, calls, writes } = await update(old, ["--keep-rest", "--replace-text", "Eerste proef geslaagd.", ...output]);
    expect(rc).toBe(0);
    expect(writes).toEqual([]);
    expect(calls.map(c => new URL(c.url).pathname.toLowerCase().split("/pullrequests/42").at(-1)))
      .toEqual(["", "/threads"]);
    if (output.includes("--json"))
      expect(JSON.parse(lines[0])).toMatchObject({ id: 42, changed: [], notes: ["section Testen already up to date"] });
    else expect(lines[0]).toContain("section Testen already up to date");
  });

  it("does not suppress a byte-changing replacement just because the prose is equal", async () => {
    const result = await update(old.replace("Eerste proef geslaagd.", "Eerste proef geslaagd.  "),
      ["--keep-rest", "--replace-text", "Eerste proef geslaagd."]);
    expect(result.rc).toBe(0);
    expect(result.writes.map(w => w.body)).toEqual([{ description: old }]);
  });

  it("compares the live detail, preserves a newer review edit and skips the next repeated update", async () => {
    const dir = tmp();
    sh(dir, ["init", "-b", "main"]);
    sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-org/test-project/_git/test-repo"]);
    const pr = { pullRequestId: 42, status: "active", title: "Zelf gekozen titel",
      description: old, sourceRefName: "refs/heads/feature/1234-order", targetRefName: "refs/heads/main",
      repository: { name: "test-repo", project: { id: "project-one" } } };
    const f = fakeFetch([
      { match: /pullrequests\/42\?/i, respond: () => ({ body: pr }) },
      { method: "PATCH", match: /pullrequests\/42\?/i, respond: c => ({ body: Object.assign(pr, c.body) }) },
      { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
      { match: /pullrequests\/42\/threads/i, respond: () => ({ body: { value: [] } }) },
    ]);
    const { ctx, errs } = ctxFor(dir, f.fn);
    ctx.fetch = cachedFetch(f.fn, ctx.env);
    setAdoCacheMode("all");
    newAdoCacheProcess();
    expect((await getPr(repoClient(ctx).client, 42)).description).toBe(old);

    const liveBefore = old.replace("Behoud   deze regel.", "Een latere reviewwijziging.").replace("Eerste proef geslaagd.", "Ander bewijs.");
    pr.description = liveBefore;
    newAdoCacheProcess();
    const argv = ["pr", "update", "--pr", "42", "--section", "Testen", "--keep-rest",
      "--replace-text", "Eerste proef geslaagd.", "--json"];
    expect(await main(argv, ctx), errs.join("\n")).toBe(0);
    const liveAfter = old.replace("Behoud   deze regel.", "Een latere reviewwijziging.");
    expect(pr.description).toBe(liveAfter);
    newAdoCacheProcess();
    expect(await main(argv, ctx), errs.join("\n")).toBe(0);
    expect(pr.description).toBe(liveAfter);
    expect(f.calls.filter(c => c.method === "PATCH").map(c => c.body)).toEqual([{ description: liveAfter }]);
    expect(f.calls.filter(c => c.method === "GET" && /pullrequests\/42\?/.test(c.url))).toHaveLength(4);
  });

  it("rebases a scoped append when only a different section changed during policy reads", async () => {
    const colleague = "Een opmerking van een collega.";
    const liveBefore = old.replace("Behoud   deze regel.", colleague);
    const { rc, writes, errs } = await update(old, ["--keep-rest", "--append-file", "note.md"], "active",
      pr => { pr.description = liveBefore; });
    expect(rc, errs.join("\n")).toBe(0);
    expect(writes.map(w => w.body)).toEqual([{
      description: liveBefore.replace("Eerste proef geslaagd.", "Eerste proef geslaagd.\r\n\r\nEen tweede proef is geslaagd."),
    }]);
  });

  it.each(["section", "branch", "status"] as const)("stops a scoped write when the %s changed after it was prepared", async changed => {
    const { rc, writes, errs } = await update(old, ["--keep-rest", "--replace-file", "note.md"], "active",
      pr => {
        if (changed === "section") pr.description = old.replace("Eerste proef geslaagd.", "Nieuw bewijs van een collega.");
        if (changed === "branch") pr.sourceRefName = "refs/heads/another";
        if (changed === "status") pr.status = "completed";
      });
    expect(rc).not.toBe(0);
    expect(writes).toEqual([]);
    expect(errs.join("\n")).toContain("Nothing written");
  });

  it("stops a regular description update when a colleague edited it after the first read", async () => {
    const { rc, writes, errs } = await update(old, ["--replace-file", "note.md"], "active",
      pr => { pr.description = old.replace("Behoud   deze regel.", "Een opmerking van een collega."); });
    expect(rc).not.toBe(0);
    expect(writes).toEqual([]);
    expect(errs.join("\n")).toContain("the description changed");
  });

  it("preserves previous-name markers literally with --keep-rest, and still migrates on a normal update", async () => {
    const legacy = "<!-- aihub:tldr -->\r\nEen uitkomst.\r\n<!-- /aihub:tldr -->\r\n\r\n" + old;
    const scoped = await update(legacy, ["--keep-rest", "--append-file", "note.md"]);
    expect(scoped.rc, scoped.errs.join("\n")).toBe(0);
    expect(scoped.writes[0].body.description).toBe(legacy.replace("Eerste proef geslaagd.", "Eerste proef geslaagd.\r\n\r\nEen tweede proef is geslaagd."));
    const ordinary = await update(legacy, ["--replace-file", "note.md"]);
    expect(ordinary.rc, ordinary.errs.join("\n")).toBe(0);
    expect(ordinary.writes[0].body.description).not.toContain("aihub:tldr");
  });

  it("removes a redundant heading from a section file even on the regular update route", async () => {
    const { rc, writes, errs } = await update(old, ["--replace-file", "note.md"]);
    expect(rc, errs.join("\n")).toBe(0);
    expect(writes[0].body.description.match(/^## Testen$/gm)).toHaveLength(1);
    expect(writes[0].body.description).toContain("Een tweede proef is geslaagd.");
  });

  it.each([
    ["no text", ["--keep-rest"]],
    ["another heading", ["--append-text", "Resultaat\n## Commits\nVerberg deze"]],
    ["two operations", ["--keep-rest", "--append-text", "A", "--replace-text", "B"]],
    ["draft state", ["--keep-rest", "--draft", "false", "--append-text", "A"]],
    ["rename", ["--keep-rest", "--title", "B", "--append-text", "A"]],
    ["remove", ["--keep-rest", "--remove-section", "Commits", "--append-text", "A"]],
    ["as-is", ["--keep-rest", "--as-is", "--append-text", "A"]],
    ["criteria", ["--keep-rest", "--no-criteria", "--append-text", "A"]],
    ["too long", ["--keep-rest", "--append-text", "a".repeat(4001)]],
    ["hidden next heading", ["--keep-rest", "--append-text", "~~~\nVerberg dit"]],
  ] as const)("refuses %s before writing", async (_, args) => {
    const { rc, writes } = await update(old, [...args]);
    expect(rc).not.toBe(0);
    expect(writes).toHaveLength(0);
  });

  it.each([["duplicate", old + "\r\n## Testen\nTweede"], ["missing", "## Overzicht\nWerk"], ["overflow", old + overflowPointer("nl")], ["signature", old + "\n\nWritten by AI"]])("refuses a %s that precludes a scoped edit", async (_, text) => {
    const { rc, writes } = await update(text, ["--keep-rest", "--append-file", "note.md"]);
    expect(rc).not.toBe(0);
    expect(writes).toHaveLength(0);
  });

  it("cannot change a completed PR", async () => {
    const { rc, writes } = await update(old, ["--keep-rest", "--append-file", "note.md"], "completed");
    expect(rc).not.toBe(0);
    expect(writes).toHaveLength(0);
  });

  it("preserves fences, end markers, a final newline and team HTML directives", () => {
    const doc = "~~~md\n## Testen\n~~~\n## Testen\n\n" + LAST_MARK + "\n<!-- KEEP -->\nVorige inhoud.\n";
    const updated = editSectionInPlace(doc, "Testen", { replace: "Opnieuw getest." });
    expect(updated).toContain("~~~md\n## Testen\n~~~\n");
    expect(updated).toContain(LAST_MARK);
    expect(updated).toContain("<!-- KEEP -->");
    expect(updated).toMatch(/Opnieuw getest\.\n$/);
    expect(updated).not.toContain("Vorige inhoud.");
  });

  it("accepts fenced headings or subheadings, refuses wrappers for other sections", () => {
    expect(sectionInput("~~~\n## Kop\n~~~", "Tests", "Testen")).toBe("~~~\n## Kop\n~~~");
    expect(sectionInput("## Tests\n### Controle\nBewijs", "Tests", "Testen")).toBe("### Controle\nBewijs");
    expect(() => sectionInput("Proef\n## Testen\nNieuwe data", "Tests", "Testen")).toThrow();
    expect(() => sectionInput("## Testen\n\n", "Tests", "Testen")).toThrow();
    expect(() => sectionInput("## Commits\nNieuw", "Tests", "Testen")).toThrow();
  });
});
