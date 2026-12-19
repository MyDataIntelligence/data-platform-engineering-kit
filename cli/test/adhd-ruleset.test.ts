import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The i-have-adhd ruleset (extras/, third party) goes into every opencode chat after the agent text. Where it told the model
 * the opposite of the main agent, the model got two orders: those two places are changed in the copy (SOURCE.md names them).
 */
const root = path.resolve(import.meta.dirname, "../..");
const ruleset = fs.readFileSync(path.join(root, "extras", "i-have-adhd", "skills", "i-have-adhd", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
const agent = fs.readFileSync(path.join(root, "agents", "opencode2", "dpek.md"), "utf8").replace(/\r\n/g, "\n");

describe("the always-on ADHD ruleset does not contradict the main agent", () => {
  it("a to-do list only when asked: the ruleset does not tell the model to use its task or plan tool", () => {
    expect(agent).toContain('To-do list only when asked ("takenlijst")');
    expect(ruleset).not.toMatch(/task or plan tool, use it/);
  });

  it("done is plain facts, no question: no good example of the ruleset ends with a question to the reader", () => {
    expect(agent).toContain("Done: plain facts, no question");
    const good = [...ruleset.matchAll(/^Good: "(.*)"$/gm)].map((m) => m[1]);
    expect(good.length).toBeGreaterThan(3);
    expect(good.filter((g) => /\?$/.test(g))).toEqual([]);
    expect(ruleset).not.toContain("offer the second as a separate question");
  });
});
