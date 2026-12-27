import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { budgetFile } from "../src/lib/budget.js";
import { TEAM_PROMPT_DIR } from "../src/lib/e2e/prompts.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp, write } from "./helpers.js";

function world(dir = tmp(), routes: Parameters<typeof fakeFetch>[0] = []) {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes).fn);
  ctx.env.HOME = ctx.env.USERPROFILE = ctx.env.DPEK_HOME;
  ctx.env.DPEK_COMMON_ROOTS = dir;
  ctx.now = () => Date.parse("2026-12-01T10:00:00Z");
  const run = async (...argv: string[]) => {
    lines.length = errs.length = 0;
    const code = await main(argv, ctx);
    return { code, out: lines.join("\n"), error: errs.join("\n") };
  };
  const json = async (...argv: string[]) => {
    const { code, error, out } = await run(...argv, "--json");
    expect(code, error || out).toBe(0);
    return JSON.parse(out);
  };
  return { ctx, run, json, dir };
}

it("takes the next to-do point and clears only completed points from the same chat", async () => {
  const w = world();
  w.ctx.env.OPENCODE_SESSION_ID = "ses_route";
  await w.json("todo", "add", "Verify receipt", "Check totals");
  expect(await w.json("todo", "next")).toMatchObject({ touched: [1], items: [
    { n: 1, text: "Verify receipt", state: "doing" },
    { n: 2, text: "Check totals", state: "open" },
  ] });
  await w.json("todo", "done", "1");
  expect(await w.json("todo", "clear")).toMatchObject({ removed: 1, items: [{ n: 2, text: "Check totals" }] });
  expect(await w.json("todo", "list")).toMatchObject({ total: 1, done: 0 });
});

it("drops just the selected local wish and reports an unknown wish", async () => {
  const w = world();
  await w.json("wish", "add", "Include the retry reason", "--about", "pr");
  await w.json("wish", "add", "Show affected branches", "--about", "branch");
  expect(await w.run("wish", "drop", "1")).toMatchObject({ code: 0, out: expect.stringMatching(/1/) });
  const result = await w.run("wish", "list");
  expect(result.out).toContain("Show affected branches");
  expect(result.out).not.toContain("Include the retry reason");
  expect(await w.run("wish", "drop", "99")).toMatchObject({ code: 1 });
});

it("lists a team prompt, saves a story-only override and resets to the same team prompt", async () => {
  const { dir } = makeRepo();
  const w = world(dir, [
    { match: /wit\/workitems\/42\?/, respond: () => ({ body: { id: 42, fields: { "System.Title": "Verify receipt" }, relations: [] } }) },
  ]);
  const teamFile = join(TEAM_PROMPT_DIR, "story-explain.md");
  const team = "---\ntitle: Team receipt explanation\n---\nDescribe the receipt.\n";
  write(dir, teamFile, team);
  write(dir, "override.md", "Local receipt details.\n");
  expect((await w.json("prompt", "list")).prompts).toContainEqual(expect.objectContaining({
    action: "story-explain", title: "Team receipt explanation", source: "team",
  }));
  const args = ["story-explain", "--id", "42"];
  const saved = await w.json("prompt", "save", ...args, "--text-file", join(dir, "override.md"));
  expect(readFileSync(saved.file, "utf8")).toContain("Local receipt details.");
  expect(await w.json("prompt", "render", ...args)).toMatchObject({ source: "story", text: expect.stringContaining("Local receipt details.") });
  expect(await w.json("prompt", "reset", ...args)).toMatchObject({ reset: true });
  expect(existsSync(saved.file)).toBe(false);
  expect(readFileSync(join(dir, teamFile), "utf8")).toBe(team);
  expect(await w.json("prompt", "render", ...args)).toMatchObject({ source: "team", text: expect.stringContaining("Describe the receipt.") });
});

it("recalls a verified local lesson without matching arbitrary text", async () => {
  const w = world();
  await w.json("insights", "remember", "Missing receipt column", "--cause", "Old schema", "--fix", "Refresh metadata", "--proof", "Fixture passed");
  const result = await w.json("insights", "recall", "Refresh metadata");
  expect(result.entries).toEqual([expect.objectContaining({ detail: expect.stringContaining("Refresh metadata") })]);
  expect(await w.json("insights", "recall", "unrelated-symbol")).toMatchObject({ entries: [] });
});

it("persists weekly report settings independently of reading the last report", async () => {
  const w = world();
  expect(await w.run("insights", "show")).toMatchObject({ code: 1, error: expect.stringContaining("no report made yet") });
  expect(await w.run("insights", "weekly", "on")).toMatchObject({ code: 0, out: expect.stringContaining("weekly report on") });
  expect(await w.run("insights", "weekly", "status")).toMatchObject({ code: 0, out: expect.stringContaining("not made yet") });
  expect(await w.run("insights", "weekly", "off")).toMatchObject({ code: 0, out: expect.stringContaining("weekly report off") });
  expect(await w.run("insights", "weekly", "status")).toMatchObject({ code: 0, out: expect.stringContaining("weekly report off") });
});

it("reports a synthetic story set in the inbox and reads the saved local insights report", async () => {
  const w = world();
  const branch = "feature/42-receipt";
  write(w.dir, "sets/receipt/.dpek-set.json", JSON.stringify({ story: 42, branch, repos: [] }));
  expect(await w.json("insights", "inbox")).toMatchObject({ items: [expect.objectContaining({
    id: 42, branch, next: "Review criteria", checks: [],
  })] });

  const folder = join(w.dir, "exports");
  const started = Date.parse("2026-11-30T10:00:00Z");
  write(folder, "receipt.json", JSON.stringify({
    info: { id: "ses_synthetic", title: "Verify receipt", time: { created: started, updated: started + 3000 } },
    messages: [
      { type: "user", text: "Verify the date.", time: { created: started } },
      { type: "assistant", content: [{ type: "text", text: "Receipt date confirmed." }],
        time: { created: started + 1000, completed: started + 3000 }, finish: "stop" },
    ],
  }));
  const made = await w.json("insights", "--from", folder, "--lang", "en");
  expect(made.report).toMatchObject({ conversations: 1 });
  expect(await w.json("insights", "show")).toMatchObject({ report: made.file, summary: made.summary });
  expect(existsSync(made.file)).toBe(true);
});

it("lists a recorded improvement and persists only an explicit ignore or restore", async () => {
  const w = world();
  const local = w.ctx.env.DPEK_CONFIG_HOME!;
  write(local, "insights/ideas.json", JSON.stringify({
    at: w.ctx.now!(), repeated: [{ text: "Check receipt schema", count: 5, conversations: 2 }],
  }));
  const shown = await w.json("insights", "improve");
  expect(shown).toMatchObject({ open: 1, items: [expect.objectContaining({ title: "Check receipt schema" })] });
  const id = shown.items[0].id;
  expect(await w.json("insights", "improve", "--ignore", id)).toMatchObject({ open: 0 });
  expect(await w.json("insights", "improve")).toMatchObject({ open: 0 });
  expect(await w.json("insights", "improve", "--restore", id)).toMatchObject({ open: 1 });
});

it.each(["start", "done", "wait", "drop"])("rejects a mixed todo %s batch without changing its first point or revision", async (sub) => {
  const w = world();
  w.ctx.env.OPENCODE_SESSION_ID = "ses_route";
  await w.json("todo", "add", "Verify receipt", "Check totals");
  const before = await w.json("todo", "list");
  expect(await w.run("todo", sub, "1", "98", "--why", "Await review")).toMatchObject({
    code: 1, error: expect.stringContaining("no point 98"),
  });
  expect(await w.json("todo", "list")).toEqual(before);
  expect(await w.json("todo", sub, "1", "--why", "Await review")).toMatchObject({ touched: [1] });
});

it("protects the main agent's list when a subagent tries to advance, clear or take points", async () => {
  const w = world();
  w.ctx.env.OPENCODE_SESSION_ID = "ses_route";
  await w.json("todo", "add", "Verify receipt", "Check totals");
  await w.json("todo", "done", "1");
  const before = await w.json("todo", "list");
  w.ctx.env.DPEK_JOB = "T1";
  for (const sub of ["next", "clear"]) {
    expect(await w.run("todo", sub)).toMatchObject({ code: 1, error: expect.stringContaining("subagent") });
  }
  w.ctx.env.OPENCODE_SESSION_ID = "ses_worker";
  expect(await w.json("todo", "take")).toMatchObject({ taken: 0 });
  delete w.ctx.env.DPEK_JOB;
  w.ctx.env.OPENCODE_SESSION_ID = "ses_route";
  expect(await w.json("todo", "list")).toEqual(before);
});

it("keeps a different chat's saved budget when this chat has no limit to change", async () => {
  const w = world();
  const file = budgetFile(w.ctx.env, w.dir);
  const old = JSON.stringify({ sessionID: "ses_previous", limit: 5, step: 5 });
  write(file, "", old);
  for (const sub of ["raise", "off"]) {
    expect(await w.run("budget", sub)).toMatchObject({ code: 1, error: expect.stringContaining("no budget for this chat") });
  }
  expect(await w.run("budget", "set", "101%")).toMatchObject({ code: 1, error: expect.stringContaining("percentage") });
  expect(readFileSync(file, "utf8")).toBe(old);
});

it("preserves quiet hours and notification mode after invalid changes", async () => {
  const w = world();
  await w.json("watch", "config", "--notify", "needed");
  expect((await w.run("watch", "quiet", "--for", "10m")).code).toBe(0);
  const before = await w.json("watch", "config");
  expect(before).toMatchObject({ notify: "needed", quietUntil: w.ctx.now!() + 600_000 });
  expect((await w.run("watch", "quiet", "--until", "25:90")).code).toBe(1);
  expect((await w.run("watch", "config", "--notify", "sometimes")).code).toBe(1);
  expect(await w.json("watch", "config")).toEqual(before);
});

it("keeps a goal active and all criteria intact after an unreadable handoff, replacement or missing proof", async () => {
  const w = world();
  write(w.dir, ".dpek-set.json", JSON.stringify({ story: 101, branch: "feature/101-export", repos: [] }));
  const id = ["--id", "101"];
  const missing = join(w.dir, "missing.md");
  const before = await w.json("goal", "set", ...id, "--text", "Export receipts", "--criterion", "Check totals");
  expect(before.autopilot).toBe(true);
  for (const args of [
    ["handoff", "--new-chat", ...id, "--text-file", missing, "--user-asked"],
    ["goal", "set", ...id, "--text", "Replacement", "--criteria-file", missing],
    ["goal", "criterion", ...id, "--n", "1", "--result", "pass"],
  ]) {
    expect((await w.run(...args)).code).toBe(1);
    expect(await w.json("goal", "show", ...id)).toEqual(before);
  }
});

it("retains confirmed preferences on a refused reset, unknown edit, or invalid learning request", async () => {
  const w = world();
  await w.json("prefs", "add", "Use a table.");
  const before = await w.json("prefs", "profile");
  expect(before.active).toHaveLength(1);
  for (const args of [["reset"], ["edit", "99", "Use a list."], ["mode", "auto", "--after", "1"],
    ["learn", "Use a list.", "--session", "invalid session"], ["profile", "--for", "unknown-command"]]) {
    expect((await w.run("prefs", ...args)).code).toBe(1);
    expect(await w.json("prefs", "profile")).toEqual(before);
  }
});

it("refuses repository skill changes outside a checkout and leaves the global file alone", async () => {
  const w = world();
  const home = w.ctx.env.HOME!;
  const file = ".codex/skills/story/SKILL.md";
  write(home, file, "Existing skill");
  for (const sub of ["diff", "uninstall"]) {
    expect(await w.run("skills", sub, "--client", "codex", "--into-repo")).toMatchObject({
      code: 1, error: expect.stringContaining("needs a git repository"),
    });
    expect(readFileSync(join(home, file), "utf8")).toBe("Existing skill");
  }
});
