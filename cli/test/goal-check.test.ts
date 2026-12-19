import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { autopilotOn, criterionLines, isSelfReferential } from "../src/lib/goal.js";
import { progress } from "../src/lib/e2e/run.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

/** A clone on a pushed story branch, with a config home that another clone may share. */
function storyClone(env?: NodeJS.ProcessEnv) {
  const { dir } = makeRepo();
  sh(dir, ["checkout", "-b", "feature/77-export"]);
  sh(dir, ["push", "-u", "origin", "feature/77-export"]);
  const c = ctxFor(dir, fakeFetch([]).fn);
  c.ctx.env = { ...(env ?? c.ctx.env), DPEK_AUTOPILOT: "" };
  return { dir, ...c };
}

describe("goal check: every criterion with its state, and what to run for an open one", () => {
  it("a story goal with criteria of its own: open ones with the exact command; all passed and pushed is reached", async () => {
    const t = storyClone();
    expect(await main(["goal", "set", "--id", "77", "--text", "Commit and push the fix, start the integration test", "--criterion", "the fix is committed and pushed", "--criterion", "the integration test is started"], t.ctx)).toBe(0);
    await main(["goal", "criterion", "--id", "77", "--n", "1", "--result", "pass", "--evidence", "commit 3f9a2c1 on origin"], t.ctx);
    t.lines.length = 0;
    expect(await main(["goal", "check"], t.ctx)).toBe(0);
    expect(t.lines[0].split("\n")).toEqual([
      "goal not reached: Commit and push the fix, start the integration test (1/2 criteria passed)",
      "1. [pass] the fix is committed and pushed -> commit 3f9a2c1 on origin",
      "2. [open] the integration test is started",
      '   missing: no result recorded; when it is proven: dpek goal criterion --id 77 --n 2 --result pass --evidence "<run link, test name or query with its outcome>"',
    ]);
    // a failed one says so, with the same command
    await main(["goal", "criterion", "--id", "77", "--n", "2", "--result", "fail", "--reason", "the run was refused"], t.ctx);
    t.lines.length = 0;
    await main(["goal", "check"], t.ctx);
    expect(t.lines[0].split("\n").slice(2)).toEqual(["2. [fail] the integration test is started (the run was refused)", '   missing: it failed; fix it, then: dpek goal criterion --id 77 --n 2 --result pass --evidence "<run link, test name or query with its outcome>"']);
    t.lines.length = 0;
    await main(["goal", "check", "--json"], t.ctx);
    expect(JSON.parse(t.lines[0])).toMatchObject({
      reached: false,
      criteria: [
        { n: 1, result: "pass", evidence: "commit 3f9a2c1 on origin" },
        { n: 2, result: "fail", record: 'dpek goal criterion --id 77 --n 2 --result pass --evidence "<run link, test name or query with its outcome>"' },
      ],
    });
    // every criterion passed, nothing unpushed: the goal IS reached (it said "not reached" three times with all of them passed)
    await main(["goal", "criterion", "--id", "77", "--n", "2", "--result", "pass", "--evidence", "run 124 started"], t.ctx);
    t.lines.length = 0;
    expect(await main(["goal", "check"], t.ctx)).toBe(0);
    expect(t.lines[0].split("\n")).toEqual([
      "goal reached: Commit and push the fix, start the integration test (2/2 criteria passed, pushed)",
      "1. [pass] the fix is committed and pushed -> commit 3f9a2c1 on origin",
      "2. [pass] the integration test is started -> run 124 started",
      "the goal is reached and closed (the same as dpek goal done): report the result to the user; nothing left to run for it",
    ]);
    expect(autopilotOn(t.ctx)).toBe(false);
  });

  it("all criteria passed but a commit is not pushed: that is what is missing, with its command", async () => {
    const t = storyClone();
    await main(["goal", "set", "--id", "77", "--text", "The export has a header", "--criterion", "the header is there"], t.ctx);
    await main(["goal", "criterion", "--id", "77", "--n", "1", "--result", "pass", "--evidence", "test_header"], t.ctx);
    write(t.dir, "a.txt", "x\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "local"]);
    t.lines.length = 0;
    await main(["goal", "check"], t.ctx);
    const lines = t.lines[0].split("\n");
    expect(lines[0]).toBe("goal not reached: The export has a header (1/1 criteria passed)");
    expect(lines[1]).toBe("1. [pass] the header is there -> test_header");
    expect(lines[2]).toMatch(/^missing: .*: 1 commit\(s\) not pushed -> dpek commit --push$/);
  });

  it("goal set leaves out a criterion that names goal check itself, and says so", async () => {
    expect(isSelfReferential("dpek goal check confirms this limited request is complete")).toBe(true);
    expect(isSelfReferential("Goal check says reached")).toBe(true);
    expect(isSelfReferential("the pipeline check is green")).toBe(false);
    const t = storyClone();
    expect(await main(["goal", "set", "--id", "77", "--text", "Push it", "--criterion", "pushed", "--criterion", "dpek goal check confirms this limited request is complete"], t.ctx)).toBe(0);
    expect(t.lines[0]).toContain("1. [open] pushed");
    expect(t.lines[0]).not.toContain("2. [open]");
    expect(t.lines[0]).toContain('note: left out 1 criterion(s) that name goal check itself ("dpek goal check confirms this limited request is complete"): goal check is what reads the criteria, it cannot be one; the goal is reached when every other criterion is passed');
    // so one passed criterion reaches it
    await main(["goal", "criterion", "--id", "77", "--n", "1", "--result", "pass", "--evidence", "origin has it"], t.ctx);
    t.lines.length = 0;
    await main(["goal", "check", "--json"], t.ctx);
    expect(JSON.parse(t.lines[0])).toMatchObject({ reached: true, by: "1/1 criteria passed, pushed" });
  });

  it("no goal for the story of this branch: one line with the command to set one (not 'goal no goal')", async () => {
    const t = storyClone();
    expect(await main(["goal", "check"], t.ctx)).toBe(0);
    expect(t.lines[0]).toBe('no goal set for story 77: nothing to check. Set one: dpek goal set --id 77 --text "<what is done when it is reached>"');
  });

  it("the lines per criterion", () => {
    expect(criterionLines(7, [{ text: "pushed", result: "pass", evidence: "abc" }, { text: "PR made" }])).toEqual(["1. [pass] pushed -> abc", "2. [open] PR made", '   missing: no result recorded; when it is proven: dpek goal criterion --id 7 --n 2 --result pass --evidence "<run link, test name or query with its outcome>"']);
  });
});

describe("a story's goal is found from every repository of the story", () => {
  it("set in one clone, checked and closed from the other one (the same story branch): not 'no goal'", async () => {
    const a = storyClone();
    const b = storyClone(a.ctx.env);
    expect(await main(["goal", "set", "--id", "77", "--text", "Both repositories pushed", "--criterion", "repo-a pushed", "--criterion", "repo-b pushed"], a.ctx)).toBe(0);
    // the other repository of the story: its own .git/dpek has no run state
    expect(autopilotOn(b.ctx)).toBe(true);
    expect(await main(["goal", "check", "--json"], b.ctx)).toBe(0);
    expect(JSON.parse(b.lines[0])).toMatchObject({ id: 77, reached: false, state: "active", goal: "Both repositories pushed" });
    // a criterion recorded from there lands in the one goal
    expect(await main(["goal", "criterion", "--n", "2", "--result", "pass", "--evidence", "origin/feature/77-export"], b.ctx)).toBe(0);
    const stored = JSON.parse(readFileSync(join(a.dir, ".git", "dpek", "run-77.json"), "utf8")).goal;
    expect(stored.criteria[1]).toMatchObject({ result: "pass", evidence: "origin/feature/77-export" });
    a.lines.length = 0;
    await main(["goal", "show", "--id", "77"], a.ctx);
    expect(a.lines[0]).toContain("2. [pass] repo-b pushed");
    // clear from the other clone: gone for both
    expect(await main(["goal", "clear", "--id", "77"], b.ctx)).toBe(0);
    expect(autopilotOn(a.ctx)).toBe(false);
    expect(autopilotOn(b.ctx)).toBe(false);
  });

  it("another story's branch does not see it", async () => {
    const a = storyClone();
    await main(["goal", "set", "--id", "77", "--text", "x"], a.ctx);
    const { dir } = makeRepo();
    sh(dir, ["checkout", "-b", "feature/78-other"]);
    const other = ctxFor(dir, fakeFetch([]).fn);
    other.ctx.env = { ...a.ctx.env };
    expect(autopilotOn(other.ctx)).toBe(false);
    await main(["goal", "check"], other.ctx);
    expect(other.lines[0]).toMatch(/^no goal set for story 78/);
  });
});

describe("story progress never shows a step past the total", () => {
  it("a step beyond the announced total raises the total: 'step 3/3', not 'step 3/1'", async () => {
    const t = storyClone();
    progress(t.ctx, { id: 77, step: 1, total: 1, label: "Plan" });
    const r = progress(t.ctx, { id: 77, step: 3, label: "Testen" });
    expect([r.step, r.total]).toEqual([3, 3]);
    t.lines.length = 0;
    expect(await main(["story", "progress", "--id", "77"], t.ctx)).toBe(0);
    expect(t.lines[0]).toMatch(/^story 77: step 3\/3 Testen/);
  });
});
