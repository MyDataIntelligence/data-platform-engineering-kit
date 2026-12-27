import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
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
