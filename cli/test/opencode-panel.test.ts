import { describe, expect, it } from "vitest";
import {
  caption, draft, evidence, finishAnswer, followUp, newPanel, newPicture, panelKey, parseDiagram, pictureText,
  plain, routes, scopes, shortcut, views, visualPrompt, type Facts, type Lens, type Panel, type Picture, type Selection,
} from "../../plugins/opencode2-sidebar/panel.ts";
import { actions } from "../../plugins/opencode2-sidebar/view.ts";
import { COMMANDS, expectedCommand } from "../src/tools/lintSkills.js";

const sidebar = { repo: true, story: 123, branch: "feature/123-segment", dirty: true };
const answer = { question: "Wat gebeurt er met een lege regio?", text: "De koppeling houdt de klant in beeld." };
const repo = {
  name: "models", base: "HEAD", files: 2, tests: 1, items: ["models/segment.sql"], limited: false, folders: [{ name: "models", count: 2 }],
  flows: [["raw", "segment"]], changed: 1,
  changes: [{ path: "models/segment.sql", status: "M", before: { name: "segment", inputs: ["old"], outputs: [], details: [] }, after: { name: "segment", inputs: ["raw"], outputs: [], details: ["LEFT JOIN"] } }],
};
const facts: Facts = { scope: "solution", links: [], repos: [repo] };
const proposal = (label: string) => ({ label, steps: ["Klant", label], before: ["Klant", "Leeg"], after: ["Klant", label], risk: "Controle nodig", benefit: "Zichtbaar", detail: "Voorstel" });
const diagram = { title: "Regio", options: [proposal("Onbekend"), proposal("Uitval"), proposal("Herstel")] };

describe("opencode panel, isolated side questions", () => {
  it("keys that start or change real work are unreachable while exploring", () => {
    const menu = actions(sidebar);
    expect(shortcut("werk", menu, "1")?.command).toBe("commit");
    expect(shortcut("meer", menu, "t")).toMatchObject({ command: "leer", text: "rondleiding" });
    for (const page of ["btw", "visual"] as const) {
      for (const key of ["1", "2", "3", "a", "n", "t", "e", "z"]) expect(shortcut(page, menu, key)).toBeUndefined();
      expect(shortcut(page, menu, "v")).toMatchObject({ command: "btw", aside: true });
    }
  });

  it("Browse starts a tool-enabled inspection in the main conversation, also outside a repository", () => {
    for (const repo of [undefined, { repo: false }, sidebar]) {
      const item = shortcut("werk", actions(repo), "z");
      expect(item).toEqual({ label: "Browse", command: "browse", group: "werk", key: "z" });
    }
    const browse = COMMANDS.find((c) => c.name === "browse")!;
    const prompt = expectedCommand("opencode", browse);
    for (const part of ["OpenCode Browse", "current conversation", "readOnly: true", "snapshot", "handoff", "Do not change data", "Arguments: $ARGUMENTS"]) {
      expect(prompt).toContain(part);
    }
    expect(expectedCommand("copilot", browse)).toContain("${input:args:");
    expect(prompt).not.toContain("dpek browse ");
  });

  it("separates chats, branches and working folders, discards late answers and keeps ten in memory", () => {
    const key = panelKey("one", "a", sidebar);
    expect(key).not.toBe(panelKey("two", "a", sidebar));
    expect(key).not.toBe(panelKey("one", "b", sidebar));
    expect(key).not.toBe(panelKey("one", "a", { ...sidebar, branch: "other" }));
    let p: Panel = newPanel();
    for (let id = 1; id <= 11; id++) {
      p = { ...p, pending: { id, page: "btw", message: "..." } };
      expect(finishAnswer(p, id - 1, answer)).toBe(p);
      p = finishAnswer(p, id, { ...answer, question: String(id) });
    }
    expect(p.history).toHaveLength(10);
    expect(p.history[0].question).toBe("2");
    expect(p.history[p.index].question).toBe("11");
    expect(p.page).toBe("werk");
    expect(finishAnswer(p, 11, answer)).toBe(p);
  });

  it("keeps a follow-up grounded in the selected answer or picture and out of the main prompt", () => {
    const picture = { ...newPicture(), facts, diagram, option: 1, focus: "K017" };
    const q = followUp("En dan?", sidebar, answer, picture);
    expect(q).toContain("Do not call any tools");
    expect(q).toContain("<<<data-");
    expect(q).toContain(answer.text);
    expect(q).toContain("B · Uitval");
    expect(q).not.toContain("C · Herstel");
    expect(q).toContain("K017");
    expect(q.endsWith("En dan?")).toBe(true);
    expect(draft(picture)).toContain("B · Uitval");
    expect(draft(answer)).toContain("Wacht met wijzigingen");
    expect(plain("  a\u001b\u200bb  ")).toBe("ab");
  });

  it("accepts a fenced model answer, bounds the output and rejects broken or duplicate alternatives", () => {
    const json = JSON.stringify(diagram);
    expect(parseDiagram("```json\n" + json + "\n```", "options")).toEqual(diagram);
    expect(parseDiagram(json, "overview")?.options).toHaveLength(1);
    expect(parseDiagram("no JSON", "options")).toBeUndefined();
    for (const options of [null, [], [null, 14], [proposal("A")], [proposal("A"), proposal("A")], [proposal("A"), proposal("B"), proposal("B")], [proposal("A"), { ...proposal("B"), risk: [] }]]) {
      expect(parseDiagram(JSON.stringify({ options }), "options")).toBeUndefined();
    }
  });

  it("keeps the selected alternative when focusing a before/after picture, even when the model sorts it differently", () => {
    const picture: Picture = { ...newPicture(), lens: "delta", diagram, option: 1, focus: "K017", facts };
    const prompt = visualPrompt(picture, sidebar);
    expect(prompt).toContain("exact label");
    expect(prompt).not.toContain("Draw one solution");
    const changed = { ...proposal("Uitval"), after: ["K017", "Uitval"] };
    const reply = (options: typeof diagram.options) => parseDiagram(JSON.stringify({ options }), "delta", diagram);
    const focused = reply([changed, proposal("Herstel"), proposal("Onbekend")]);
    expect(focused?.options[picture.option]).toEqual(changed);
    expect(draft({ ...picture, diagram: focused })).toContain("B · Uitval");
    expect(reply([proposal("Onbekend"), proposal("Herstel")])).toBeUndefined();
    expect(reply([proposal("Onbekend"), proposal("Anders"), proposal("Herstel")])).toBeUndefined();
  });

  it("keeps scope and presentation independent for all twelve combinations", () => {
    const count: string[] = [];
    for (const scope of Object.keys(scopes) as Selection["scope"][]) {
      for (const lens of Object.keys(views) as Lens[]) {
        const selection: Selection = { scope, file: scope === "item" ? "models/segment.sql" : undefined, repos: scope === "chain" ? ["models", "source"] : undefined };
        const picture: Picture = { selection, lens, facts: { ...facts, scope }, option: 1, diagram, origin: answer, focus: "K017" };
        const prompt = visualPrompt(picture, sidebar);
        expect(prompt).toContain("Do not call any tools");
        expect(prompt).toContain(answer.question);
        expect(prompt).toContain("K017");
        expect(prompt).toContain(`"scope":"${scope}"`);
        expect(prompt).not.toContain('"items"');
        expect(caption(picture)).toContain(views[lens]);
        expect(pictureText(picture)).toContain("B · Uitval");
        count.push(caption(picture));
      }
    }
    expect(new Set(count).size).toBe(12);
  });

  it("draws factual diagrams without a model, labels missing links and never guesses a previous state", () => {
    expect(routes([["a", "b"], ["b", "c"], ["b", "c"]])).toEqual(["a → b → c"]);
    expect(routes([["a", "b"], ["b", "a"]])).toEqual(["a → b", "b → a"]);
    expect(routes([["a", "b"], ["b", "c"], ["b", "d"]])).toEqual(["a → b", "b → c", "b → d"]);
    expect(evidence(facts, "overview")[0].lines).toContain("raw → segment");
    const delta = evidence(facts, "delta")[0].lines.join("\n");
    expect(delta).toContain("old → segment");
    expect(delta).toContain("raw → segment · LEFT JOIN");
    const empty = { ...facts, scope: "chain" as const, repos: [repo, { ...repo, name: "input" }] };
    expect(evidence(empty, "overview")[0].lines[0]).toMatch(/Geen expliciete/);
    const link = { ...empty, links: [["input/raw", "models/segment"]] };
    expect(evidence(link, "overview")[0].lines).toEqual(["input/raw → models/segment"]);
    expect(evidence({ ...facts, repos: [{ ...repo, changes: [{ path: "models/added.sql", status: "A" }] }] }, "delta")[0].lines.join(" ")).toContain("niet aanwezig");
  });
});
