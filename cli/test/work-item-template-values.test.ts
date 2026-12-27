import { describe, expect, it } from "vitest";
import { repoClientAt } from "../src/lib/context.js";
import { dpekDir } from "../src/lib/dpekDir.js";
import { ACCEPTANCE_FIELD, REPRO_FIELD, layoutFor } from "../src/lib/fieldLayout.js";
import { devopsTemplate, devopsTemplateText } from "../src/lib/workItemTemplate.js";
import { ctxFor, fakeFetch, makeRepo, write } from "./helpers.js";

describe("Azure DevOps template text fields", () => {
  it.each([{}, [], false, 12])("rejects a malformed consumed value (%j)", value => {
    expect(() => devopsTemplateText({ "System.Description": value })).toThrow("Invalid text field");
    expect(() => devopsTemplateText({
      "System.Description": "<h2>Context</h2><p>Read the input.</p>",
      [ACCEPTANCE_FIELD]: value,
    })).toThrow("Invalid text field");
    expect(() => devopsTemplateText({ [REPRO_FIELD]: value }, layoutFor("Bug", undefined))).toThrow("Invalid text field");
  });

  it("accepts absent or null text and ignores non-text metadata outside the selected layout", () => {
    expect(devopsTemplateText({
      "System.Description": null, [ACCEPTANCE_FIELD]: "<p>Use a real example.</p>",
      "System.AssignedTo": { id: "synthetic", displayName: "Synthetic identity" },
      "Microsoft.VSTS.Scheduling.StoryPoints": 3,
    })).toBe("## Acceptance criteria\n\nUse a real example.\n");
    expect(devopsTemplateText({
      [REPRO_FIELD]: "<h2>Steps</h2><p>Reproduce the issue.</p>",
      "System.Description": null,
    }, layoutFor("Bug", undefined))).toBe("## Steps\n\nReproduce the issue.\n");
  });

  it("refreshes old coercive cache and immediately recovers from malformed text; valid results are cached", async () => {
    const { dir } = makeRepo();
    const state = dpekDir(dir, "cache");
    const now = 100_000;
    write(state, "devops-templates.json", JSON.stringify({
      "ferron-org/test-project/test-project Team/User Story": { at: now - 100, ok: true, text: "## Acceptance criteria\n\n[object Object]\n" },
    }));
    let criteria: unknown = { "invalid": "synthetic remote detail" };
    const f = fakeFetch([
      { match: /wit\/templates\?/, respond: () => ({ body: { value: [{ id: "test", name: "Synthetic story" }] } }) },
      { match: /wit\/templates\/test\?/, respond: () => ({ body: { fields: {
        [ACCEPTANCE_FIELD]: criteria,
        "System.AssignedTo": { id: "synthetic", displayName: "Synthetic identity" },
      } } }) },
      { match: /wit\/workitemtypes\/User%20Story\/fields\?/, respond: () => ({ body: { value: [
        { referenceName: "System.Description" }, { referenceName: ACCEPTANCE_FIELD },
      ] } }) },
    ]);
    const { ctx } = ctxFor(dir, f.fn);
    const { client } = repoClientAt(ctx, dir);
    const read = () => devopsTemplate(dir, client, {}, "User Story", now);
    const failed = await read();
    expect(failed).toMatchObject({ failed: true, note: expect.stringContaining("--refresh-template") });
    expect(failed.text).toBeUndefined();
    expect(failed.note).not.toContain("synthetic remote detail");
    expect(f.calls.filter(c => /wit\/templates\?/.test(c.url))).toHaveLength(1);
    criteria = "<p>Use the recovered criterion.</p>";
    const good = await read();
    expect(good.text).toContain("Use the recovered criterion.");
    expect(f.calls.filter(c => /wit\/templates\?/.test(c.url))).toHaveLength(2);
    const calls = f.calls.length;
    expect(await read()).toEqual(good);
    expect(f.calls).toHaveLength(calls);
  });
});
