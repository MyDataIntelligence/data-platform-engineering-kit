import { describe, expect, it } from "vitest";
import { budgetEditor, budgetInput } from "../../plugins/opencode2-sidebar/budget.ts";
import { budgetSummary } from "../../plugins/opencode2-sidebar/summary.ts";

function editor(choice: string, input: string[], month: number | null = 200, confirm = true) {
  const calls: string[][] = [], messages: string[] = [], alerts: string[] = [];
  let active = true;
  let refreshed = 0;
  const ui = {
    dialog: {
      select: async () => choice,
      prompt: async () => {
        const answer = input.shift();
        if (answer === "switch") active = false;
        return answer;
      },
      confirm: async () => confirm,
      alert: async ({ message }: { message: string }) => void alerts.push(message),
    },
    toast: { show: ({ message }: { message: string }) => void messages.push(message) },
  };
  const edit = budgetEditor(ui as unknown as Parameters<typeof budgetEditor>[0], async (dir, args) => {
    calls.push([dir, ...args]);
    if (args[1] === "monthly") return JSON.stringify({ monthlyBudgetUsd: args[2] === "--json" ? month : Number(args[2]) });
    return JSON.stringify({ budget: { sessionID: "ses_a" } });
  }, () => active, async () => { refreshed++; });
  const budget = budgetSummary({ sessionID: "ses_a", limitUsd: 10, limit: 5 }, "ses_a");
  return { calls, messages, alerts, edit: (id = "ses_a") => edit("project", id, budget), refreshed: () => refreshed };
}
const read = ["project", "budget", "monthly", "--json"];
describe("OpenCode budget editor", () => {
  it("only sends normalized positive numbers and never raw shell text", () => {
    expect(budgetInput(" $ 1,25 ")).toBe("1.25");
    expect(budgetInput(" 2,5 % ", true)).toBe("2.5");
    for (const raw of ["$0", "-1", "1.234", "5 & dir", "5%USER%", "5; rm", "1e2", "1\n2", "2|x", "1\""]) expect(budgetInput(raw)).toBeUndefined();
    for (const raw of ["0%", "101%", "0.5 & dir", "1e-2", "%HOME%"]) expect(budgetInput(raw, true)).toBeUndefined();
  });

  it("keeps the active tab and only edits the chat even after invalid input", async () => {
    const e = editor("usd", ["200.01", "oops", "$12,50"]);
    await e.edit();
    expect(e.calls).toEqual([read, ["project", "budget", "edit", "--usd", "12.50", "--session", "ses_a", "--json"]]);
    expect(e.alerts).toHaveLength(2);
    expect(e.messages[0]).toContain("6,25%");
    expect(e.refreshed()).toBe(1);
  });

  it("asks for the month when needed, keeps percent mode independent and confirms off", async () => {
    const usd = editor("usd", ["100", "3"], null);
    await usd.edit();
    expect(usd.calls).toEqual([read, ["project", "budget", "monthly", "100", "--json"], ["project", "budget", "edit", "--usd", "3", "--session", "ses_a", "--json"]]);
    const month = editor("month", ["150"]);
    await month.edit();
    expect(month.calls).toEqual([read, ["project", "budget", "monthly", "150", "--json"]]);
    const pct = editor("percent", ["0,75%"], null);
    await pct.edit();
    expect(pct.calls).toEqual([read, ["project", "budget", "edit", "0.75", "--session", "ses_a", "--json"]]);
    const off = editor("off", []);
    await off.edit();
    expect(off.calls).toEqual([read, ["project", "budget", "off", "--session", "ses_a", "--json"]]);
  });

  it("does not commit on cancel, tab change, double click, or an invalid ID", async () => {
    for (const e of [editor("month", []), editor("off", [], 200, false), editor("usd", ["switch"]), editor("usd", [""])]) {
      await e.edit();
      expect(e.calls).toEqual([read]);
      expect(e.refreshed()).toBe(0);
    }
    const e = editor("usd", ["4"]);
    for (const id of ["../wrong", "", "foo & bad", "manual"]) await e.edit(id);
    expect(e.calls).toHaveLength(0);
    await Promise.all([e.edit(), e.edit()]);
    expect(e.calls).toHaveLength(2);
  });
});

it("rechecks an unknown budget without editing its limit, changing tabs or sending a prompt", async () => {
  for (const level of ["ok", "reached", "unmeasured"]) {
    const calls: string[][] = [], messages: string[] = [];
    const ui = {
      dialog: { confirm: async () => true, alert: async ({ title }: { title: string }) => void messages.push(title) },
      toast: { show: ({ message }: { message: string }) => void messages.push(message) },
    };
    const edit = budgetEditor(ui as unknown as Parameters<typeof budgetEditor>[0], async (_, args) => {
      calls.push(args);
      return JSON.stringify({ budget: { sessionID: "ses_a", state: { level } } });
    }, () => true, async () => {});
    await edit("repo", "ses_a", budgetSummary({ sessionID: "ses_a", limit: 5, state: { level: "unmeasured" } }, "ses_a"));
    expect(calls).toEqual([["budget", "check", "--session", "ses_a", "--json"]]);
    expect(messages[0]).toContain(level === "ok" ? "Budget gemeten" : level === "reached" ? "Budget bereikt" : "Budget nog onbekend");
  }
});
