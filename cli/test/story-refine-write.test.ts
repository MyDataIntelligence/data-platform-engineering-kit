import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, write } from "./helpers.js";

const DESCRIPTION = "System.Description";
const HISTORY = "System.History";
const OLD = "<p>Existing intro.</p><h2>Technical notes</h2><p>Old note.</p><h2>Risks</h2><p>Old risk.</p>";
const UPDATED = OLD.replace("Old note.", "New note.");
type Fault = "normal" | "race" | "before" | "after" | "denied" | "empty" | "empty_applied" | "wrong_read" | "wrong_receipt";

function world(fault: Fault) {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\n");
  write(dir, "refine.md", "## Technical notes\nNew note.\n");
  const fields: Record<string, unknown> = {
    [DESCRIPTION]: OLD,
    "System.WorkItemType": "User Story",
    "Microsoft.VSTS.Common.AcceptanceCriteria": "<p>Store the result.</p>",
  };
  const path = /wit\/workitems\/55\?/;
  let rev = 5, patches = 0, history = 0;
  const snapshot = () => ({ id: 55, rev, fields: { ...fields } });
  const f = fakeFetch([
    { match: path, respond: () => ({ body: fault === "wrong_read" ? { ...snapshot(), id: 56 } : snapshot() }) },
    { method: "PATCH", match: path, respond: (call) => {
      const first = ++patches === 1;
      if (first && fault === "race") {
        rev++;
        fields[DESCRIPTION] = OLD.replace("Old risk.", "Risk added by a second editor.");
      }
      const body = call.body as { op: string; path: string; value: unknown }[];
      if (body.some(o => o.op === "test" && o.path === "/rev" && o.value !== rev))
        return { status: 412, body: { message: "Revision changed" } };
      if (first && fault === "before") return { status: 504, body: {} };
      if (first && fault === "denied") return { status: 403, body: {} };
      if (first && fault === "empty") return { body: {} };
      for (const op of body) {
        if (op.path === `/fields/${HISTORY}`) history++;
        else if (op.path.startsWith("/fields/")) fields[op.path.slice(8)] = op.value;
      }
      rev++;
      if (first && fault === "after") return { status: 504, body: {} };
      if (first && fault === "empty_applied") return { body: {} };
      if (fault === "wrong_receipt") return { body: { ...snapshot(), id: 56 } };
      return { body: snapshot() };
    } },
  ]);
  return { fields, f, history: () => history, storyCalls: () => f.calls.filter(c => path.test(c.url)),
    invoke: async (...extra: string[]) => {
      const { ctx, lines, errs } = ctxFor(dir, f.fn);
      const rc = await main(["story", "refine", "--id", "55", "--body-file", `${dir}/refine.md`, ...extra], ctx, commands);
      return { rc, out: [...lines, ...errs].join("\n") };
    },
  };
}

describe("checkout story refine write receipts", () => {
  it("rejects a stale proposal before fields, title, comments or attachments are written", async () => {
    for (const extra of [[], ["--title", "New title"]]) {
      const w = world("normal");
      const result = await w.invoke("--rev", "4", ...extra);
      expect(result.rc).not.toBe(0);
      expect(result.out).toMatch(/revision.*4.*5/i);
      expect(w.f.calls.every(c => c.method === "GET")).toBe(true);
    }
  });

  it("pins a reviewed draft to the stored revision, including a dry run", async () => {
    const w = world("normal");
    const plan = await w.invoke("--rev", "5", "--dry-run");
    expect(plan.rc, plan.out).toBe(0);
    expect(plan.out).toMatch(/nothing was changed/);
    expect(w.f.calls.every(c => c.method === "GET")).toBe(true);
    expect((await w.invoke("--rev", "5")).rc).toBe(0);
    expect((await w.invoke("--rev", "5")).rc).not.toBe(0);
    expect(w.history()).toBe(1);
  });

  it("refuses ambiguous or malformed reviewed revisions", async () => {
    for (const flags of [["--rev", "0"], ["--rev", "1.5"], ["--rev", "5", "--rev=4"], ["--rev", "1e2"]]) {
      const w = world("normal");
      expect((await w.invoke(...flags)).rc).not.toBe(0);
      expect(w.f.calls.every(c => c.method === "GET")).toBe(true);
    }
  });

  it("uses the observed revision and leaves unrelated sections and fields alone with no extra read", async () => {
    const w = world("normal");
    expect(await w.invoke()).toMatchObject({ rc: 0 });
    expect(w.fields[DESCRIPTION]).toBe(UPDATED);
    expect(w.fields["Microsoft.VSTS.Common.AcceptanceCriteria"]).toBe("<p>Store the result.</p>");
    expect(w.storyCalls().map(c => c.method)).toEqual(["GET", "PATCH"]);
    expect(w.storyCalls()[1].body).toEqual([
      { op: "test", path: "/rev", value: 5 },
      { op: "add", path: `/fields/${DESCRIPTION}`, value: UPDATED },
      { op: "add", path: `/fields/${HISTORY}`, value: "Refined: Technical notes" },
    ]);
  });

  it("does not overwrite a concurrent edit and preserves it when explicitly retried", async () => {
    const w = world("race");
    expect(await w.invoke()).toMatchObject({ rc: 1, out: expect.stringContaining("check its history or comments before retrying") });
    expect(w.fields[DESCRIPTION]).toContain("Old note.");
    expect(w.fields[DESCRIPTION]).toContain("Risk added by a second editor.");
    expect(w.history()).toBe(0);
    expect(await w.invoke()).toMatchObject({ rc: 0 });
    expect(w.fields[DESCRIPTION]).toBe(UPDATED.replace("Old risk.", "Risk added by a second editor."));
  });

  it("stops before writing on the wrong read identity, and stops on a conflicting write receipt", async () => {
    const read = world("wrong_read");
    expect(await read.invoke()).toMatchObject({ rc: 1, out: expect.stringContaining("Nothing written") });
    expect(read.storyCalls().map(c => c.method)).toEqual(["GET"]);
    const patch = world("wrong_receipt");
    expect(await patch.invoke()).toMatchObject({ rc: 1, out: expect.stringContaining("refinement is uncertain") });
    expect(patch.storyCalls().map(c => c.method)).toEqual(["GET", "PATCH"]);
  });

  it.each(["after", "empty_applied"] as const)("reads back a %s write and makes an explicit repeat a no-op", async fault => {
    const w = world(fault);
    expect(await w.invoke()).toMatchObject({ rc: 0, out: expect.stringContaining("requested values verified") });
    expect(w.storyCalls().map(c => c.method)).toEqual(["GET", "PATCH", "GET"]);
    const repeated = await w.invoke("--json");
    expect(repeated.rc).toBe(0);
    expect(JSON.parse(repeated.out)).toMatchObject({ changed: [], fields: [] });
    expect(w.history()).toBe(1);
    expect(w.storyCalls().map(c => c.method)).toEqual(["GET", "PATCH", "GET", "GET"]);
  });

  it.each(["before", "empty", "denied"] as const)("reports %s without asserting or retrying a write that did not happen", async fault => {
    const w = world(fault);
    expect((await w.invoke()).rc).toBe(1);
    expect(w.fields[DESCRIPTION]).toBe(OLD);
    expect(w.history()).toBe(0);
    expect(w.storyCalls().map(c => c.method)).toEqual(fault === "denied" ? ["GET", "PATCH"] : ["GET", "PATCH", "GET"]);
    expect(await w.invoke()).toMatchObject({ rc: 0 });
    expect(w.history()).toBe(1);
    expect(w.fields[DESCRIPTION]).toBe(UPDATED);
  });
});

describe("explicit refinement comments", () => {
  it.each(["normal", "lost", "incomplete"] as const)("handles a %s response without deduplicating future explicit requests", async fault => {
    const { dir } = makeRepo();
    write(dir, "comment.md", "An intentional note.\n");
    let posted = 0;
    const f = fakeFetch([
      { method: "POST", match: /wit\/workItems\/55\/comments\?/i, respond: () => {
        posted++;
        if (posted === 1 && fault === "lost") return { status: 504, body: {} };
        if (posted === 1 && fault === "incomplete") return { body: {} };
        return { body: { id: posted } };
      } },
      { match: /wit\/workitems\/55\?/i, respond: () => ({ body: { id: 55, fields: {} } }) },
    ]);
    const { ctx } = ctxFor(dir, f.fn);
    const { devopsClient } = await import("../src/lib/devops.js");
    const { refineWithExtras } = await import("../src/lib/refineExtras.js");
    const { client } = devopsClient(ctx, {});
    const invoke = () => refineWithExtras(client, 55, { attachments: [], commentFiles: [`${dir}/comment.md`] },
      undefined, async () => { throw new Error("No body or further write expected"); });
    if (fault === "normal") await expect(invoke()).resolves.toContain("comment comment: 1");
    else await expect(invoke()).rejects.toThrow("Check the existing comments");
    expect(posted).toBe(1);
    expect(f.calls.filter(c => c.method === "POST")).toHaveLength(1);
    if (fault === "normal") {
      await expect(invoke()).resolves.toContain("comment comment: 2");
      expect(posted).toBe(2);
    }
  });
});
