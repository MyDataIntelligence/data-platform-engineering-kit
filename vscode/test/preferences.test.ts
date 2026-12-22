import { describe, expect, it } from "vitest";
import { BarLoader } from "../src/data";
import { renderBody, renderError } from "../src/html";
import { buildModel } from "../src/model";
import { popupFor } from "../src/popups";
import { preferenceMenu, type Preferences } from "../src/preferences";

const preferences: Preferences = {
  mode: "ask", after: 2, seen: 1,
  active: [{ id: 1, text: "Use bullet points.", nl: "Gebruik opsommingstekens.", scope: "pipeline", chats: 3, source: "auto" }],
  proposed: [{ id: 2, text: "Use a table.", nl: "Gebruik een tabel.", scope: "pipeline", chats: 2, replaces: 1 }],
};

describe("preferences in the status bar and the command palette", () => {
  it("uses the same combined read and shows counts without putting personal text into the webview", async () => {
    const calls: string[][] = [];
    const loader = new BarLoader(async (args) => {
      calls.push(args);
      return JSON.stringify({ status: { branch: "main" }, preferences });
    }, { cwd: ".", fabric: false, fabricTtlMs: 180_000, combined: true });
    const m = await loader.load();
    expect(calls).toEqual([["bar", "--json"]]);
    const html = renderBody(m);
    expect(html).toContain('data-id="preferences"');
    expect(html).toContain("1 voorstel");
    expect(html).not.toContain("Gebruik een tabel");
    expect(popupFor("menu", m).items.some((item) => item.run.kind === "command" && item.run.id === "dpek.preferences")).toBe(true);
    expect(renderBody(buildModel({ status: {} }))).not.toContain('data-id="preferences"');
    expect(renderBody({ ...m, preferences: { ...preferences, mode: "off" } })).not.toContain("1 voorstel");
  });

  it("explains the reason and replacement, and stages exactly one numbered decision for the chat", () => {
    const m = preferenceMenu(preferences);
    expect(m.title).toContain("1 open · 1 actief");
    const [proposal, active, add, mode] = m.items;
    expect(proposal.label).toContain("Gebruik een tabel.");
    expect(proposal.description).toContain("pipeline");
    expect(proposal.detail).toContain("2 gesprekken · vervangt #1 · Gebruik opsommingstekens.");
    expect(proposal.next?.map((r) => r.prompt)).toEqual(["/voorkeuren accept 2", "/voorkeuren once 2", "/voorkeuren reject 2"]);
    expect(active.detail).toContain("Automatisch");
    expect(active.next?.map((r) => r.prompt)).toEqual(["/voorkeuren edit 1", "/voorkeuren remove 1"]);
    expect(add.prompt).toBe("/voorkeuren add");
    expect(mode.next?.map((r) => r.prompt)).toEqual(["/voorkeuren mode ask", "/voorkeuren mode auto", "/voorkeuren mode off"]);
  });

  it("never pastes the words of a stored rule into chat and ignores invalid identifiers", () => {
    const input = { ...preferences, proposed: [{ id: 0, text: "invalid", chats: 0 }, { id: 42, text: "untrusted words", chats: 2 }] };
    const items = preferenceMenu(input).items;
    expect(items.some((item) => item.label.includes("invalid"))).toBe(false);
    expect(items[0].next?.[0].prompt).toBe("/voorkeuren accept 42");
  });

  it("uses the actual slash command in the decision, including scopes with no CLI equivalent", () => {
    const proposal = { id: 8, scope: "story-explain", scopeLabel: "/story-explain", chats: 2, text: "Explain step by step." };
    const first = preferenceMenu({ ...preferences, proposed: [proposal] }).items[0];
    expect(first.description).toBe("/story-explain · #8");
    expect(first.next?.[0].detail).toBe("Alleen voor /story-explain");
    expect(first.next?.[0].prompt).toBe("/voorkeuren accept 8");
  });
});

it("shows passive progress, with no pending decision until the threshold is met", () => {
  const view = { ...preferences, proposed: [], active: [], observed: [{ id: 8, chats: 1, needed: 3, text: "Use bullet points." }] };
  const row = preferenceMenu(view).items[0];
  expect(row.detail).toContain("Nog niet actief · 1/3 gesprekken");
  expect(row.next?.map((q) => q.prompt)).toEqual(["/voorkeuren accept 8", "/voorkeuren reject 8"]);
  expect(renderBody(buildModel({ status: {}, preferences: view }))).not.toContain("1 voorstel");
});

it("keeps the preference action and count when the folder has no Azure DevOps remote", async () => {
  const loader = new BarLoader(async () => JSON.stringify({ status: { error: "no remote" }, preferences }),
    { cwd: ".", fabric: false, fabricTtlMs: 180_000, combined: true });
  await expect(loader.load()).rejects.toThrow("no remote");
  const html = renderError({ kind: "failed", message: "no remote" }, loader.preferences);
  expect(html).toContain('data-id="preferences"');
  expect(html).toContain("1 voorstel");
});
