import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { refinementFile } from "../src/lib/refinement.js";
import { fakeFetch } from "./helpers.js";
import { routeJson } from "./route-output.js";
import { setup } from "./storiesWorld.js";

const AC = "Microsoft.VSTS.Common.AcceptanceCriteria";
const denied = { status: 403, body: { message: "Synthetic work item denied" } };

describe("story and criteria failures at the CLI router", () => {
  it.each([
    ["story", "check"], ["story", "related"], ["stories", "show"], ["stories", "activate"],
    ["stories", "refine-ask"], ["criteria", "show"], ["criteria", "proposal-file"],
  ])("%s %s stops when the work item cannot be read", async (entry, sub) => {
    const t = setup();
    const f = fakeFetch([{ match: /wit\/workitems\/101\?/i, respond: () => denied }]);
    t.ctx.fetch = f.fn;
    const scope = entry === "story" && sub === "check" ? ["--project", "test-project"] : [];
    expect(await main([entry, sub, "--id", "101", ...scope, "--json"], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("Synthetic work item denied");
    expect(f.calls.length).toBeGreaterThan(0);
    expect(f.calls.every(c => c.method === "GET" && /wit\/workitems\/101\?/i.test(c.url))).toBe(true);
    for (const line of t.lines) expect(JSON.parse(line)).toHaveProperty("error");
  });

  it("does not move the item when its exact board column is gone, then applies the corrected choice", async () => {
    const t = setup();
    const intent = ["stories", "move", "--id", "101", "--rev", "4", "--column"];
    const refused = await routeJson(t, [...intent, "Removed column", "--json"], 1);
    expect(refused).toMatchObject({ error: { message: expect.stringMatching(/has no column 'Removed column'/) } });
    expect(t.written).toEqual([]);
    expect(t.items[101].fields["WEF_X_Kanban.Column"]).toBe("Review");
    expect(await routeJson(t, [...intent, "Active", "--json"])).toMatchObject({ status: "saved", id: 101, state: "Active", column: "Active" });
    expect(t.written[0].body[0]).toEqual({ op: "test", path: "/rev", value: 4 });
    expect(t.items[101].fields["WEF_X_Kanban.Column"]).toBe("Active");
  });

  it("never creates a child task under an inaccessible parent", async () => {
    const t = setup();
    const f = fakeFetch([{ match: /wit\/workitems\/101\?/i, respond: () => denied }]);
    t.ctx.fetch = f.fn;
    const out = await routeJson(t, ["stories", "add-task", "--parent", "101", "--title", "Test the export", "--json"], 1);
    expect(out).toMatchObject({ error: { message: expect.stringContaining("Synthetic work item denied") } });
    expect(f.calls.map(c => c.method)).toEqual(["GET"]);
  });

  it("treats a bug status as a bounded exception and rejects creating criteria for it", async () => {
    const t = setup();
    const status = await routeJson(t, ["criteria", "status", "--id", "103", "--json"]);
    expect(status).toMatchObject({ bug: true, proven: 0, total: 0, note: expect.stringMatching(/repro steps/i) });
    expect(await routeJson(t, ["criteria", "proposal-file", "--id", "103", "--json"], 1))
      .toMatchObject({ error: { message: expect.stringMatching(/bugs have no acceptance criteria/i) } });
    expect(t.written).toEqual([]);
  });

  it("reports a missing local proposal and preserves criteria on revoked PATCH access", async () => {
    const t = setup();
    const read = ["criteria", "proposal", "--id", "101", "--json"];
    expect(await routeJson(t, read, 1)).toMatchObject({ error: { message: expect.stringMatching(/no criteria proposal yet/) } });
    const { proposalFile } = await routeJson<{ proposalFile: string }>(t, ["criteria", "proposal-file", "--id", "101", "--json"]);
    writeFileSync(proposalFile, "1. The export shows the date in its header.\n");
    expect(await routeJson(t, read)).toMatchObject({ rows: [{ n: 1, changed: true }] });
    const initialField = t.items[101].fields[AC];
    const currentFetch = t.ctx.fetch!;
    const rejected = fakeFetch([{ method: "PATCH", match: /wit\/workitems\/101\?/i, respond: () => denied }]);
    t.ctx.fetch = (input, init) => init?.method === "PATCH" ? rejected.fn(input, init) : currentFetch(input, init);
    const apply = ["criteria", "apply", "--id", "101", "--rev", "4", "--take", "1", "--json"];
    expect(await routeJson(t, apply, 1)).toMatchObject({ error: { message: expect.stringContaining("Synthetic work item denied") } });
    expect(t.items[101].fields[AC]).toBe(initialField);
    expect(rejected.calls).toHaveLength(1);
    expect(rejected.calls[0].body[0]).toEqual({ op: "test", path: "/rev", value: 4 });
    t.ctx.fetch = currentFetch;
    expect(await routeJson(t, apply)).toMatchObject({ status: "saved", rev: 5, criteria: 1 });
    expect(t.items[101].fields[AC]).toContain("date in its header");
  });
});

describe("local refine failures through the public router", () => {
  it("reports inaccessible feature context and still allows a local question round", async () => {
    const t = setup();
    const f = fakeFetch([{ match: /wit\/workitems\/101\?/i, respond: () => denied }]);
    t.ctx.fetch = f.fn;
    const id = ["--id", "101", "--json"];
    expect(await routeJson(t, ["refine", "context", ...id], 1))
      .toMatchObject({ error: { message: expect.stringContaining("Synthetic work item denied") } });
    expect(await routeJson(t, ["refine", "ask", "--title", "Daily report", ...id])).toMatchObject({
      story: { status: "waiting_agent", title: "Daily report" },
      instructions: expect.stringMatching(/could not be read: .*Synthetic work item denied/),
    });
    expect(f.calls.every(c => c.method === "GET" && /wit\/workitems\/101\?/i.test(c.url))).toBe(true);
  });

  it("rejects stale targets, preserves the review file and accepts a corrected answer", async () => {
    const t = setup();
    const proposal = join(t.ctx.cwd, "review.json");
    writeFileSync(proposal, JSON.stringify({ sections: {
      summary: ["Daily export with a date header."],
      criteria: [{ id: "ac-1", text: "The heading names the export date." }],
      questions: [{ id: "q-1", text: "Which date format?" }],
    } }));
    const answerFile = join(t.ctx.cwd, "review-answer.md");
    writeFileSync(answerFile, "Use ISO dates.");
    const id = ["--id", "101"];
    await routeJson(t, ["refine", "write", ...id, "--file", proposal, "--json"]);
    const state = refinementFile(t.ctx.env, 101);
    const before = readFileSync(state, "utf8");
    for (const action of [
      ["comment", "--item", "ac-removed", "--text-file", answerFile],
      ["verdict", "--item", "ac-removed", "--verdict", "approve"],
      ["answer", "--item", "q-removed", "--text-file", answerFile],
      ["reopen"],
    ]) {
      expect(await routeJson(t, ["refine", ...action, ...id, "--json"], 1))
        .toMatchObject({ error: { message: expect.stringMatching(/ac-removed|q-removed|nothing to reopen/) } });
      expect(readFileSync(state, "utf8")).toBe(before);
    }
    expect(await routeJson(t, ["refine", "answer", ...id, "--item", "q-1", "--text-file", answerFile, "--json"]))
      .toMatchObject({ comments: [{ itemId: "q-1", kind: "answer", text: "Use ISO dates.", status: "open" }] });
    expect(t.calls).toEqual([]);
  });
});
