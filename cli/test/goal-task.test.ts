import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { autopilotOn } from "../src/lib/goal.js";
import { observeSpawns } from "../src/lib/proc.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

/** A free task's set (no story): the set file names the task. */
function taskSet() {
  const set = join(tmp("dpek-sets-"), "task-integratie-van-zip-bestand");
  mkdirSync(set, { recursive: true });
  writeFileSync(join(set, ".dpek-set.json"), JSON.stringify({ story: 0, branch: "feature/zip", task: { id: "task-integratie-van-zip-bestand", title: "Integratie van zip-bestand" }, repos: [] }));
  const c = ctxFor(set, fakeFetch([]).fn);
  c.ctx.env = { ...c.ctx.env, DPEK_AUTOPILOT: "" };
  return { set, ...c };
}

describe("a goal without a story (a free task)", () => {
  it("goal set without --id: the task's id; criteria from the command or a file; check never fails for want of a story", async () => {
    const t = taskSet();
    const crit = join(tmp(), "TASK.md");
    writeFileSync(crit, "# Zip\n\n- [ ] the zip is read\n- [ ] the import table is filled\n");
    expect(await main(["goal", "set", "--text", "Integratie van zip-bestand", "--criteria-file", crit], t.ctx)).toBe(0);
    expect(t.lines[0]).toContain("task task-integratie-van-zip-bestand goal (active): Integratie van zip-bestand");
    expect(autopilotOn(t.ctx)).toBe(true);
    t.lines.length = 0;
    expect(await main(["goal", "check", "--json"], t.ctx)).toBe(0);
    const c1 = JSON.parse(t.lines[0]);
    expect(c1).toMatchObject({ id: "task-integratie-van-zip-bestand", reached: false, state: "active" });
    expect(c1.missing).toEqual(["criterion 1 not proven: the zip is read", "criterion 2 not proven: the import table is filled"]);
    // the criteria are recorded with goal criterion (or criteria record --id task-…)
    expect(await main(["goal", "criterion", "--n", "1", "--result", "pass", "--evidence", "test_read_zip"], t.ctx)).toBe(0);
    expect(await main(["criteria", "record", "--id", "task-integratie-van-zip-bestand", "--criterion", "2", "--result", "pass", "--evidence", "test_import"], t.ctx)).toBe(0);
    t.lines.length = 0;
    expect(await main(["goal", "check", "--json"], t.ctx)).toBe(0);
    expect(JSON.parse(t.lines[0])).toMatchObject({ reached: true, state: "done", by: "2/2 criteria passed" });
    expect(autopilotOn(t.ctx)).toBe(false);
  });

  it("no criteria: not reached, with the fact what to do; goal done without --id works on this folder's goal", async () => {
    const t = taskSet();
    await main(["goal", "set", "--text", "Integratie van zip-bestand"], t.ctx);
    t.lines.length = 0;
    expect(await main(["goal", "check"], t.ctx)).toBe(0);
    expect(t.lines[0]).toContain("goal not reached: Integratie van zip-bestand\nnote: the goal has no criteria of its own: when it is done, run dpek goal done");
    expect(await main(["goal", "done"], t.ctx)).toBe(0);
    t.lines.length = 0;
    await main(["goal", "check", "--json"], t.ctx);
    expect(JSON.parse(t.lines[0])).toMatchObject({ reached: true, state: "done" });
  });

  it("in a plain clone without a set: the task id from the text; unpushed commits and changes are what is missing", async () => {
    const { dir } = makeRepo();
    const c = ctxFor(dir, fakeFetch([]).fn);
    c.ctx.env = { ...c.ctx.env, DPEK_AUTOPILOT: "" };
    await main(["goal", "set", "--text", "Fix the CSV export", "--criterion", "the export has a header"], c.ctx);
    expect(c.lines[0]).toContain("task task-fix-the-csv-export goal (active)");
    expect(JSON.parse(readFileSync(join(dir, ".git", "dpek", "run-task-fix-the-csv-export.json"), "utf8")).goal.criteria).toEqual([{ text: "the export has a header" }]);
    write(dir, "a.txt", "x\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "local"]);
    write(dir, "b.txt", "y\n");
    await main(["goal", "criterion", "--n", "1", "--result", "pass", "--evidence", "test_header"], c.ctx);
    c.lines.length = 0;
    await main(["goal", "check", "--json"], c.ctx);
    const r = JSON.parse(c.lines[0]);
    expect(r.reached).toBe(false);
    expect(r.missing.join("; ")).toMatch(/1 commit\(s\) not pushed; .*uncommitted changes/);
  });
});

describe("a second goal after a reached one", () => {
  /** A plain clone with one goal, its criteria all passed and the goal reached by `goal check`. */
  async function reached(idArgs: string[] = []) {
    const { dir } = makeRepo();
    const c = ctxFor(dir, fakeFetch([]).fn);
    c.ctx.env = { ...c.ctx.env, DPEK_AUTOPILOT: "" };
    await main(["goal", "set", ...idArgs, "--text", "Ship the orders fix", "--criterion", "tests green", "--criterion", "branch pushed"], c.ctx);
    await main(["goal", "criterion", ...idArgs, "--n", "1", "--result", "pass", "--evidence", "test_orders"], c.ctx);
    await main(["goal", "criterion", ...idArgs, "--n", "2", "--result", "pass", "--evidence", "abc1234"], c.ctx);
    c.lines.length = 0;
    await main(["goal", "check", ...idArgs, "--json"], c.ctx);
    expect(JSON.parse(c.lines[0])).toMatchObject({ reached: true, state: "done" });
    c.lines.length = 0;
    return c;
  }

  it("a free task: its own id, none of the passed criteria of the earlier goal, and not reached at the first check", async () => {
    const c = await reached();
    expect(await main(["goal", "set", "--text", "Migrate the customers table", "--json"], c.ctx)).toBe(0);
    const set = JSON.parse(c.lines[0]);
    expect(set.id).toBe("task-migrate-the-customers-table");
    expect(JSON.stringify(set.goal)).not.toContain("pass");
    c.lines.length = 0;
    await main(["goal", "check", "--json"], c.ctx);
    expect(JSON.parse(c.lines[0])).toMatchObject({ id: "task-migrate-the-customers-table", reached: false, state: "active" });
  });

  it("the same story with another text: the earlier criteria are not carried over, and the answer says so", async () => {
    const c = await reached(["--id", "77"]);
    expect(await main(["goal", "set", "--id", "77", "--text", "Add the returns report"], c.ctx)).toBe(0);
    expect(c.lines[0]).toContain("story 77 goal (active): Add the returns report");
    expect(c.lines[0]).not.toContain("[pass]");
    expect(c.lines[0]).toContain("note: the 2 criteria of the earlier goal (closed) were not carried over");
    c.lines.length = 0;
    await main(["goal", "check", "--id", "77", "--json"], c.ctx);
    expect(JSON.parse(c.lines[0])).toMatchObject({ id: 77, reached: false, state: "active" });
  });

  it("the same goal set again after it was closed: its criteria stay, each to be proven again", async () => {
    const c = await reached();
    await main(["goal", "set", "--text", "Ship the orders fix"], c.ctx);
    expect(c.lines[0]).toContain("task task-ship-the-orders-fix goal (active): Ship the orders fix\n1. [open] tests green\n2. [open] branch pushed");
    expect(c.lines[0]).toContain("note: the goal was closed: the 2 recorded results of its criteria were reset");
    c.lines.length = 0;
    await main(["goal", "check", "--json"], c.ctx);
    expect(JSON.parse(c.lines[0])).toMatchObject({ reached: false, state: "active" });
  });

  it("a goal that is still open: the same text again keeps what was recorded, another text asks for the proof again", async () => {
    const { dir } = makeRepo();
    const c = ctxFor(dir, fakeFetch([]).fn);
    c.ctx.env = { ...c.ctx.env, DPEK_AUTOPILOT: "" };
    await main(["goal", "set", "--text", "Ship the orders fix", "--criterion", "tests green", "--criterion", "branch pushed"], c.ctx);
    await main(["goal", "criterion", "--n", "1", "--result", "pass", "--evidence", "test_orders"], c.ctx);
    c.lines.length = 0;
    await main(["goal", "set", "--text", " Ship the orders fix ", "--json"], c.ctx);
    expect(JSON.parse(c.lines[0]).goal.criteria).toEqual([{ text: "tests green", result: "pass", evidence: "test_orders" }, { text: "branch pushed" }]);
    c.lines.length = 0;
    await main(["goal", "set", "--text", "Ship the orders fix and the returns fix"], c.ctx);
    expect(c.lines[0]).toContain("1. [open] tests green\n2. [open] branch pushed");
    expect(c.lines[0]).toContain("note: the goal's text changed: the 1 recorded result of its criteria was reset");
    c.lines.length = 0;
    await main(["goal", "check", "--json"], c.ctx);
    expect(JSON.parse(c.lines[0])).toMatchObject({ id: "task-ship-the-orders-fix", reached: false, state: "active" });
  });
});

describe("goal check: the process budget per repository (audit 2026-12-03)", () => {
  it("one git status per repository; origin/<branch> only when the branch has no upstream", async () => {
    const { dir } = makeRepo();
    const c = ctxFor(dir, fakeFetch([]).fn);
    c.ctx.env = { ...c.ctx.env, DPEK_AUTOPILOT: "" };
    await main(["goal", "set", "--text", "Fix the CSV export", "--criterion", "the export has a header"], c.ctx);
    await main(["goal", "criterion", "--n", "1", "--result", "pass", "--evidence", "test_header"], c.ctx);
    write(dir, "a.txt", "x\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "local"]);
    write(dir, "b.txt", "y\n");
    const check = async () => {
      const gits: string[] = [];
      c.lines.length = 0;
      observeSpawns((cmd, a) => void (/(^|[\\/])git(\.exe)?$/i.test(cmd) && gits.push(a.join(" "))));
      try {
        await main(["goal", "check", "--json"], c.ctx);
      } finally {
        observeSpawns(undefined);
      }
      return { r: JSON.parse(c.lines[0]), gits: gits.filter((g) => /^(status|rev-list|branch)\b/.test(g)) };
    };
    const noUpstream = await check();
    expect(noUpstream.r.missing.join("; ")).toMatch(/1 commit\(s\) not pushed; .*uncommitted changes/);
    expect(noUpstream.gits).toEqual(["status --porcelain=v2 --branch", "rev-list --count origin/main..HEAD"]);
    sh(dir, ["branch", "-u", "origin/main"]);
    const withUpstream = await check();
    expect(withUpstream.r.missing.join("; ")).toMatch(/1 commit\(s\) not pushed; .*uncommitted changes/);
    expect(withUpstream.gits).toEqual(["status --porcelain=v2 --branch"]);
  });
});
