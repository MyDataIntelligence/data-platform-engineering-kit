import { describe, expect, it } from "vitest";
import { preferenceBrowser, preferenceEntries, visiblePreferences } from "../../plugins/opencode2-sidebar/preference-browser.ts";

const profile = {
  mode: "ask" as const, after: 2, seen: 1,
  active: [
    { id: 1, nl: "Kort graag", included: true, chats: 0 },
    { id: 2, nl: "Gebruik een tabel", scope: "pipeline", included: true, chats: 1 },
    { id: 3, nl: "Toon altijd voorbeelden", included: false, chats: 0 },
  ],
  proposed: [{ id: 4, nl: "Liever uitgebreid", chats: 2, replaces: 1 }],
  observed: [{ id: 5, nl: "Opsomming", chats: 1, needed: 2 }],
  project: [{ file: ".github/guidelines/workflow.md", line: 7, text: "Controleer de invoer", patterns: ["*.py", "src/**"] }],
};
const entries = preferenceEntries(profile);

describe("searching preferences", () => {
  it("counts active personal and project entries separately from proposals and observations", () => {
    expect(visiblePreferences(entries, "Alle voorkeuren")).toHaveLength(4);
    expect(visiblePreferences(entries, "Algemeen")).toHaveLength(2);
    expect(visiblePreferences(entries, "Per opdracht")).toMatchObject([{ when: "Bij pipeline" }]);
    expect(visiblePreferences(entries, "Openstaande voorstellen")).toMatchObject([{ when: "Nog niet actief", id: 4 }]);
    expect(visiblePreferences(entries, "Alle voorkeuren", "uitgebreid")).toHaveLength(0);
    expect(visiblePreferences(entries, "Dit project", "WORKFLOW.py")).toHaveLength(0);
    expect(visiblePreferences(entries, "Dit project", "workflow.md *.PY")).toHaveLength(1);
    expect(visiblePreferences(entries, "Alle voorkeuren", "PIPELINE tabel")).toMatchObject([{ id: 2 }]);
    expect(visiblePreferences(entries, "Algemeen", "pipeline")).toHaveLength(0);
  });

  it("distinguishes instruction presence, actual scope, inactive proposals and missing project links", () => {
    expect(entries[0].details).toContain("alle chats");
    expect(entries[1].details).toContain("Alleen bij pipeline");
    expect(entries[1].details).toContain("AGENTS.md");
    expect(entries[2].details).toContain("Niet aangetroffen");
    expect(entries[3].details).toContain("workflow.md:7");
    expect(entries[4].details).toContain("pas na acceptatie");
    const unknown = preferenceEntries({ ...profile, project: [{ ...profile.project[0], patterns: [] }] });
    expect(unknown[3].when).toBe("Bereik onbekend");
  });

  it("does not mutate when the session changes or removal is cancelled", async () => {
    for (const switched of [true, false]) {
      const options = ["0", "remove"];
      let here = true;
      const ui = { dialog: { select: async () => options.shift(), confirm: async () => { here = !switched; return switched; } } };
      const changes: number[] = [];
      const open = preferenceBrowser(ui as unknown as Parameters<typeof preferenceBrowser>[0],
        async () => JSON.stringify(profile), () => here, async id => { changes.push(id); });
      await open("repo", "chat");
      expect(changes).toEqual([]);
    }
  });

  it("keeps actions bound to the selected proposal after filtering, with no reads for individual keystrokes", async () => {
    const choices = ["filter", "Openstaande voorstellen", "0", "accept"];
    let reads = 0;
    const changes: string[] = [];
    const ui = { dialog: { select: async () => choices.shift() } };
    const open = preferenceBrowser(ui as unknown as Parameters<typeof preferenceBrowser>[0],
      async () => { reads++; return JSON.stringify(profile); }, () => true, async (id, action) => { changes.push(id + action); });
    await open("repo", "chat");
    expect(changes).toEqual(["4accept"]);
    expect(reads).toBe(2);
  });
});
