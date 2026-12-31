import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { allowOnce, overrideHint, activity, budgetSummary, composerParts, meter, overview, savedBudget, savedTasks, taskDetails } from "../../plugins/opencode2-sidebar/summary.ts";
import { actions, agentLine, chipLine, storyLink, type Sidebar } from "../../plugins/opencode2-sidebar/view.ts";
import { budgetFile } from "../src/lib/budget.js";
import { pointerFile } from "../src/lib/todo.js";
import { tmp } from "./helpers.js";

function composerLine(info: ReturnType<typeof overview>, cols: number) {
  const { status, extra } = composerParts(info, cols);
  return status + extra;
}

const idle = agentLine({ status: "idle", now: 0, questions: 0, permissions: 0 });
const job = { kind: "build", buildId: 2418, status: "running", blocks: true, name: "Build" };
const demo: Sidebar = {
  repo: true, story: 482, storyTitle: "CSV-export herstellen", pr: { id: 137 },
  checks: { status: "active", draft: true, policies: [job] },
  goal: { text: "CSV", state: "active", criteria: [
    { n: 1, text: "Export", result: "pass" }, { n: 2, text: "Tests", result: "pass" }, { n: 3, text: "Build", result: "open" },
  ] },
};

describe("OpenCode sidebar and composer", () => {
  it("uses the same observed run and criteria above the prompt, with space for the menu, blank chat and handover", () => {
    const info = overview(demo, idle);
    expect(info).toMatchObject({ title: "CSV-export herstellen", next: "Controleer de build", badge: "Draft", count: "2/3", build: job });
    expect(info.progress?.filled).toHaveLength(24);
    expect(composerLine(info, 150)).toBe("Pipeline 2418 draait · 2/3 criteria");
    expect(composerLine(info, 70)).toBe("Pipeline 2418 draait · 2/3");
    for (const cols of [29, 34, 36, 40, 44, 48, 50, 70, 72, 90, 150]) {
      const { status, extra, menu, fresh, transfer } = composerParts(info, cols);
      expect(status).toContain("2418");
      expect(transfer).toBe(cols < 34 ? "[↗]" : cols < 42 ? "[↗ Verder]" : "[+ Overdracht]");
      expect(fresh).not.toEqual(transfer);
      expect(`● ${status}${extra} ${menu} ${fresh} ${transfer}`.length).toBeLessThanOrEqual(cols);
    }
    expect(chipLine(demo, idle, 0, 150, true)).not.toContain("2/3");
    expect(chipLine(demo, idle, 0, 68, true)).not.toContain("2/3");
    expect(composerLine(overview({ ...demo, checks: { policies: [{ ...job, status: "queued" }] } }, idle), 120)).toContain("in de wachtrij");
    expect(overview({ ...demo, checks: { status: "completed", policies: [job] } }, idle)).toMatchObject({ badge: "Gemerged", primary: idle });
    expect(overview({ ...demo, dirty: true }, idle).next).toBe("Bekijk wijzigingen");
  });

  it("never routes to stale checks on a closed PR, and opens an exact Azure story without a PR", () => {
    for (const status of ["completed", "abandoned"]) {
      const s = { ...demo, checks: { status, policies: [job, { ...job, status: "rejected" }] } };
      expect(overview(s, idle).primary).toEqual(idle);
      expect(overview(s, idle).next).toBe("Bekijk open criteria");
      expect(actions(s).map(a => a.command)).not.toContain("pr-update");
      expect(actions(s).map(a => a.command)).not.toContain("fix");
    }
    const url = "https://dev.azure.com/ferron-test/test-project/_workitems/edit/482";
    const state = { ...demo, pr: undefined, storyUrl: url };
    expect(storyLink(state)).toBe(url);
    expect(actions(state).find(a => a.command === "open-url")?.text).toBe(url);
    expect(storyLink({ ...state, story: 381 })).toBeUndefined();
    expect(storyLink({ ...state, storyUrl: "https://example.invalid/_workitems/edit/482" })).toBeUndefined();
  });

  it("preserves questions and failures ahead of a running build and brings late criteria into view", () => {
    const waiting = agentLine({ status: "running", questions: 1, permissions: 0, now: 0 });
    const criteria = [...demo.goal!.criteria, { n: 4, text: "Late failure", result: "fail" }, { n: 5, text: "Late open", result: "open" }];
    const state = { ...demo, goal: { ...demo.goal!, criteria } };
    expect(overview(state, waiting).issue?.kind).toBe("waiting");
    const error = overview(state, idle);
    expect(error.issue?.kind).toBe("criterion");
    expect(error.build).toBeUndefined();
    expect(error.shown.map(c => c.n)).toEqual([3, 4, 5]);
    expect(error.hidden).toBe(2);
    expect(error.count).toBe("2/5");
    expect(overview({ ...demo, checks: { policies: [job, { ...job, status: "rejected" }] } }, idle).issue?.kind).toBe("build");
    expect(overview({ repo: true, jobs: [{ id: "1", state: "running", task: "Test" }] }, idle).primary.text).toContain("Test");
  });

  it("does not claim success for an idle agent or an unknown tool, even with no repository", () => {
    const info = overview({ repo: false }, idle);
    expect(info.primary).toEqual(idle);
    expect(info.count).toBe("");
    expect(info.progress).toBeUndefined();
    expect(activity("shell")).toBe("Opdracht uitvoeren");
    expect(activity("write")).toBe("Bestanden aanpassen");
    expect(activity("token=secret")).toBeUndefined();
  });

  it("keeps local chat tasks distinct from branch acceptance criteria and never follows a pointer", async () => {
    const home = tmp();
    const env = { DPEK_CONFIG_HOME: home };
    const f = pointerFile(env, "ses_A");
    mkdirSync(dirname(f), { recursive: true });
    const todo = { schema: 1, key: "chat-ses_A", sessionID: "ses_A", file: "untrusted", current: { n: 5, text: "private" }, total: 4, done: 1, open: 2, waiting: 1 };
    writeFileSync(f, JSON.stringify(todo));
    const tasks = await savedTasks(home, "ses_A");
    expect(tasks).toEqual({ total: 4, done: 1, open: 2, waiting: 1 });
    writeFileSync(f, JSON.stringify({ ...todo, lines: ["Testen", 3, "Laatste punt"] }));
    expect(await taskDetails(home, "ses_A")).toEqual(["Testen", "Laatste punt"]);
    expect(await taskDetails(home, "ses_B")).toEqual([]);
    const info = overview({ repo: false }, idle, tasks);
    expect(composerLine(info, 120)).toContain("1/4 taken");
    expect(overview(demo, idle, tasks).count).toBe("2/3");
    expect(await savedTasks(home, "ses_B")).toBeUndefined();
    expect(await savedTasks(home, "../ses_A")).toBeUndefined();
    for (const invalid of [{ key: "story-5" }, { sessionID: "ses_B" }, { done: 5 }, { total: -1 }, { schema: 2 }]) {
      writeFileSync(f, JSON.stringify({ ...todo, ...invalid }));
      expect(await savedTasks(home, "ses_A")).toBeUndefined();
    }
  });
});

describe("last known chat budget in OpenCode", () => {
  const dollars = { sessionID: "ses_a", limitUsd: 10, limit: 5, state: { level: "ok", chatUsedUsd: 4.2, chatPercent: 2.1, measuredBy: "endpoint" } };
  it("uses the chat limit as denominator, preserves percentages and marks estimates", () => {
    const view = budgetSummary(dollars, "ses_a");
    expect(view).toMatchObject({ line: "$4,20 van $10", share: "42%", tone: "info", source: "Copilot-account" });
    expect(view?.progress?.filled).toHaveLength(15);
    expect(budgetSummary({ ...dollars, limitUsd: 12.5 }, "ses_a")?.share).toBe("33,6%");
    expect(budgetSummary({ ...dollars, limitUsd: 4.20001 }, "ses_a")?.share).toBe("99,9%");
    expect(budgetSummary({ ...dollars, limitUsd: undefined }, "ses_a")).toMatchObject({ line: "2,1% van 5%", share: "42%" });
    expect(budgetSummary({ ...dollars, state: { measuredBy: "opencode", chatUsedUsd: 8 } }, "ses_a")).toMatchObject({ line: "≈ $8 van $10", source: "Schatting OpenCode", tone: "warning", share: "80%" });
    const over = budgetSummary({ ...dollars, state: { chatUsedUsd: 11 } }, "ses_a");
    expect(over).toMatchObject({ tone: "error", share: "110%" });
    expect(over?.progress?.rest).toBe("");
    expect(meter(9.9999, 10).rest).toHaveLength(1);
    expect(budgetSummary({ ...dollars, state: { chatUsedUsd: 0.001 } }, "ses_a")).toMatchObject({ line: "<$0,01 van $10", share: "<1%" });
  });
  it("never substitutes zero for unknown usage, an inactive budget or a corrupt file", async () => {
    for (const state of [undefined, { chatUsedUsd: -2 }, { chatUsedUsd: Infinity }, { level: "unmeasured", chatUsedUsd: 2 }]) {
      const result = budgetSummary({ ...dollars, state }, "ses_a");
      expect(result?.line).toBe("Niet gemeten · limiet $10");
      expect(result?.progress).toBeUndefined();
    }
    expect(budgetSummary({ ...dollars, state: { chatUsedUsd: 0 } }, "ses_a")?.share).toBe("0%");
    expect(budgetSummary({ ...dollars, off: true }, "ses_a")).toBeUndefined();
    expect(budgetSummary({ ...dollars, limitUsd: 0 }, "ses_a")).toBeUndefined();
    expect(budgetSummary({ ...dollars, limitUsd: NaN }, "ses_a")).toBeUndefined();
    const home = tmp();
    const folder = join(home, "space in worktree");
    const f = budgetFile({ DPEK_CONFIG_HOME: home }, folder);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, "\uFEFF" + JSON.stringify(dollars));
    expect((await savedBudget(home, folder, "ses_a"))?.share).toBe("42%");
    expect(await savedBudget(home, folder, "ses_b")).toBeUndefined();
    expect(await savedBudget(home, folder + "2", "ses_a")).toBeUndefined();
    writeFileSync(f, "{");
    expect(await savedBudget(home, folder, "ses_a")).toBeUndefined();
    writeFileSync(f, JSON.stringify({ ...dollars, sessionID: "ses_b" }));
    const saved = join(dirname(f), "budget-ses_a.json");
    writeFileSync(saved, JSON.stringify({ ...dollars, limitUsd: 12.5 }));
    expect((await savedBudget(home, folder, "ses_a"))?.share).toBe("33,6%");
    expect((await savedBudget(home, folder, "ses_b"))?.share).toBe("42%");
    expect(await savedBudget(home, folder, "../ses_a")).toBeUndefined();
    writeFileSync(saved, JSON.stringify({ ...dollars, off: true }));
    expect(await savedBudget(home, folder, "ses_a")).toBeUndefined();
  });
});

describe("actions for an unresolved block", () => {
  const turn = (command: string, text: string) => ({ type: "assistant", content: [
    { type: "tool", name: "shell", state: { status: "completed", input: { command }, content: [{ type: "text", text }] } },
  ] });
  const blocked = turn("dpek commit --subject demo", "dpek: not committed: guideline violation\n  skip only this check: dpek commit --subject demo --skip-hooks guidelines");
  it("only explains the actual option from the recent blocked DPEK tool", () => {
    expect(overrideHint([blocked, { type: "idle" }])?.detail).toContain("--skip-hooks guidelines");
    expect(overrideHint([blocked, { type: "user" }])).toBeUndefined();
    expect(overrideHint([blocked, turn("dpek commit", "success")])).toBeUndefined();
    expect(overrideHint([turn("dpek commit", "dpek: not committed: secrets --skip-hooks check")])).toBeUndefined();
    expect(overrideHint([turn("echo dpek commit", "dpek: not committed: --skip-hooks check")])).toBeUndefined();
    expect(overrideHint([turn("dpek preflight --apply", 'dpek: workspace is TEST. Blocked: after the user\'s "ga door"/"override" for this run, again with --force')])?.detail).toContain("--force");
    const refusal = 'dpek: Blocked: deleting work items needs the user\'s go for this one delete. After "ga door"/"override" run again with --override.';
    expect(overrideHint([turn("dpek workitem delete --id 123", refusal)])?.detail).toContain("--override");
    expect(overrideHint([turn("dpek fabric delete --workspace PRD", refusal)])).toBeUndefined();
    expect(overrideHint([turn("dpek workitem delete --id 123", refusal + " Refused: protected branch")])).toBeUndefined();
  });

  it("requires a fresh confirmation for exactly one permission and rejects stale requests", async () => {
    const ids: string[] = [];
    let request = { sessionID: "ses_a", id: "p1", action: "read", resources: ["foo.txt"] };
    const reply = async (id: string) => { ids.push(id); };
    await allowOnce("ses_b", () => request, async () => true, reply);
    await allowOnce("ses_a", () => request, async () => false, reply);
    await allowOnce("ses_a", () => request, async () => { request = { ...request, id: "p2" }; return true; }, reply);
    expect(ids).toEqual([]);
    await allowOnce("ses_a", () => request, async message => message.includes("foo.txt"), reply);
    expect(ids).toEqual(["p2"]);
  });
});
