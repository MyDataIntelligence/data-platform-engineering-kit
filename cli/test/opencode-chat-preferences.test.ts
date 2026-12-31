import { describe, expect, it } from "vitest";
import { preferenceReview, userMessages } from "../../plugins/opencode2-sidebar/chat-preferences.ts";

function review(choices: string[], confirm = true, input = "") {
  const writes: string[][] = [], alerts: string[] = [];
  let current = true;
  const ui = {
    dialog: {
      select: async () => choices.shift(),
      prompt: async () => input,
      confirm: async () => {
        if (input === "switch") current = false;
        return confirm;
      },
      alert: async ({ message }: { message: string }) => void alerts.push(message),
    },
    toast: { show: () => {} },
  };
  const run = preferenceReview(ui as unknown as Parameters<typeof preferenceReview>[0], async (_, args, text) => {
    if (args[1] === "scan") return JSON.stringify({ suggestions: [
      { source: "korter", text: "Kort", reason: "Stijlkeuze", conflict: "Actief #2" }, { text: "Andere regel" },
    ] });
    writes.push([...args, text]);
    return JSON.stringify({ active: [], file: "workflow.md" });
  }, () => current, () => {});
  return { writes, alerts, start: () => run("project", "chat", ["korter"], true) };
}

describe("review preferences from the active conversation", () => {
  it("uses only the user's messages, skipping handovers and attachments", () => {
    expect(userMessages([{ type: "assistant", text: "a" }, { type: "synthetic", text: "b" }, { type: "user", text: "Overdracht van het vorige gesprek." },
      { type: "user", text: "korter" }, { type: "user" }])).toEqual(["korter"]);
  });

  it("shows source and conflict, saves just the selection via stdin", async () => {
    const r = review(["0", "source", "command", "toggle", "save"], true, "/pr");
    expect(await r.start()).toBe(true);
    expect(r.alerts[0]).toContain("korter");
    expect(r.alerts[0]).toContain("Actief #2");
    expect(r.writes).toEqual([["prefs", "add", "--for", "pr", "--stdin", "--json", "Kort"]]);
  });

  it("edits a project rule and never puts user input on the command line", async () => {
    const r = review(["0", "project", "edit", "toggle", "save"], true, "Gebruik A & B.");
    await r.start();
    expect(r.writes).toEqual([["guidelines", "keep", "--topic", "workflow", "--stdin", "--json", "Gebruik A & B."]]);
  });

  it("does not save on cancel, changed tab, skip or invalid command", async () => {
    for (const r of [review(["0", "toggle", "save"], false), review(["0", "toggle", "save"], true, "switch"),
      review(["0", "command"], true, "pr & echo test"), review(["0", "toggle", "skip"]), review([])]) {
      await r.start();
      expect(r.writes).toEqual([]);
    }
  });
});
