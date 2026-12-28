import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dpekDir } from "../src/lib/dpekDir.js";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, sh, tmp, write, type Route } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";


/** A team rule with a machine check: function names start with a verb. */
const TEAM_RULES = '# Python\n\n## Rules\n- Function names start with a verb (get_, make_, load_, save_, export_). <!-- check: forbid "^def (?!(get|make|load|save|export)_)" in **/*.py -->\n';

function teamRepo() {
  const parent = newParent();
  const { dir } = makeNamedRepo(parent, "test-repo");
  for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.invalid"], ["commit.gpgsign", "false"]]) sh(dir, ["config", k, v]);
  write(dir, ".github/guidelines/python.md", TEAM_RULES);
  write(dir, ".agents/skills/_shared/references/team.yaml", "guidelines:\n  files:\n    - path: .github/guidelines/python.md\n      applyTo: ['**/*.py']\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-q", "-m", "team rules"]);
  sh(dir, ["push", "-q", "origin", "main"]);
  return dir;
}

const configHome = tmp("dpek-cfg-");
const run = async (dir: string, argv: string[], routes: Route[] = [], env: Record<string, string> = {}) => {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes).fn);
  ctx.env = { ...ctx.env, DPEK_CONFIG_HOME: configHome, OPENCODE_SESSION_ID: "ses_initial", ...env };
  const code = await main(argv, ctx, commands);
  return { code, out: lines.join("\n"), err: errs.join("\n") };
};

describe("guidelines before writing, commit as the safety net", () => {
  it("reuses a complete, identical display across files but checks per-path scopes and restores all output on request", async () => {
    const dir = teamRepo();
    const show = async (paths: string, ...flags: string[]) => (await run(dir, ["guidelines", "show", "--paths", paths, ...flags])).out;
    const rule = "Function names start with a verb";
    expect(await show("src/a.py", "--json")).toContain(rule);
    expect(await show("src/b.py", "--full")).toContain(rule);
    expect(await show("src/a.py")).toContain(rule);
    const other = await show("src/b.py,tests/test_b.py");
    expect(other).toMatch(/^Same .* as before for src\/b\.py, tests\/test_b\.py/);
    for (const path of ["src/b.py", "tests/test_b.py"]) expect(other.split(path)).toHaveLength(2);
    expect(other).not.toContain(rule);
    expect(other).toContain("--full");
    expect(await show("src/b.py", "--full")).toContain(rule);
    expect(JSON.parse(await show("src/c.py", "--json")).paths).toEqual(["src/c.py"]);
    expect(await show("src/a.py,src/b.sql")).toContain("(for src/a.py)");
    expect(await show("src/a.py,src/c.sql")).toContain("(for src/a.py)");
    write(dir, "src/nested/AGENTS.md", "- Use the project registry.\n");
    expect(await show("src/nested/d.py")).toContain("Use the project registry.");
    expect(await show("src/e.py")).toContain(rule);
    write(dir, ".github/guidelines/python.md", TEAM_RULES + "- Prefer named parameters.\n");
    expect(await show("src/f.py")).toContain("Prefer named parameters.");
    const receipts = readFileSync(dpekDir(dir, "guidelines-shown.json"), "utf8");
    expect(receipts).not.toContain("src/f.py");
    expect(receipts).not.toContain(rule);
  });

  it("never transfers a partial display, another worktree's receipt or a display without a session to a different file", async () => {
    const dir = teamRepo();
    const other = tmp("dpek-guidelines-copy-");
    sh(dir, ["worktree", "add", "--detach", other, "HEAD"]);
    const show = async (cwd: string, path: string, env: Record<string, string> = {}) =>
      (await run(cwd, ["guidelines", "show", "--paths", path], [], env)).out;
    const rule = "Function names start with a verb";
    expect(await show(dir, "src/a.py")).toContain(rule);
    expect(await show(other, "src/b.py")).toContain(rule);
    expect(await show(dir, "src/b.py", { OPENCODE_SESSION_ID: "another" })).toContain(rule);
    const unknown = { OPENCODE_SESSION_ID: "", CODEX_THREAD_ID: "", CODEX_SESSION_ID: "", DPEK_SESSION_ID: "" };
    expect(await show(dir, "src/a.py", unknown)).toContain(rule);
    expect(await show(dir, "src/b.py", unknown)).toContain(rule);
    write(dir, "AGENTS.md", Array.from({ length: 140 }, (_, i) => `- Rule ${i} applies to every file, including the example programs.`).join("\n"));
    expect(await show(dir, "src/c.py")).toContain("more rule(s)");
    expect(await show(dir, "src/d.py")).toContain("more rule(s)");
  });

  it("refreshes private solutions independently on a new path and does not prolong the eight-hour limit", async () => {
    const dir = teamRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    ctx.env.OPENCODE_SESSION_ID = "guideline-reuse";
    let time = Date.UTC(2026, 0, 1, 12);
    ctx.now = () => time;
    const show = async (name: string) => {
      lines.length = 0;
      expect(await main(["guidelines", "show", "--paths", name, "--prevent", "warehouse mapping"], ctx, commands)).toBe(0);
      return lines.join("\n");
    };
    expect(await show("src/a.py")).toContain("Function names start");
    time += 8 * 60 * 60 * 1000 - 1;
    write(ctx.env.DPEK_CONFIG_HOME!, "insights/private-notes/verified.md", "Warehouse mapping\nFix: use receipt_key\nVerified: sample passed");
    const repeat = await show("src/b.py");
    expect(repeat).toMatch(/^Same /);
    expect(repeat).toContain("use receipt_key");
    expect(readFileSync(dpekDir(dir, "guidelines-shown.json"), "utf8")).not.toContain("receipt_key");
    time++;
    expect(await show("src/c.py")).toContain("Function names start");
    time--;
    expect(await show("src/d.py")).toContain("Function names start");
  });

  it("expires a display on rule changes, clock changes and the eight-hour limit", async () => {
    const dir = teamRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    ctx.env.OPENCODE_SESSION_ID = "chat-id-for-guideline-tests";
    let time = Date.UTC(2026, 0, 1, 12);
    ctx.now = () => time;
    const show = async () => {
      lines.length = 0;
      expect(await main(["guidelines", "show", "--paths", "src/a.py"], ctx, commands)).toBe(0);
      return lines.join("\n");
    };
    expect(await show()).toContain("Function names start with a verb");
    expect(await show()).toMatch(/^Same /);
    time += 8 * 60 * 60 * 1000;
    expect(await show()).toContain("Function names start with a verb");
    time--;
    expect(await show()).toContain("Function names start with a verb");
    write(dir, ".github/guidelines/python.md", TEAM_RULES + "- Prefer named parameters.\n");
    expect(await show()).toContain("Prefer named parameters.");
    expect(await show()).toMatch(/^Same /);
    const receipts = readFileSync(dpekDir(dir, "guidelines-shown.json"), "utf8");
    expect(receipts).not.toContain("chat-id-for-guideline-tests");
    expect(receipts).not.toContain("Prefer named parameters.");
  });

  it("only shortens a repeat for the same known client and conversation", async () => {
    const dir = teamRepo();
    const show = async (env: Record<string, string>) => (await run(dir, ["guidelines", "show", "--paths", "src/a.py"], [], {
      OPENCODE_SESSION_ID: "", CODEX_THREAD_ID: "", CODEX_SESSION_ID: "", DPEK_SESSION_ID: "", ...env,
    })).out;
    for (const env of [
      { OPENCODE_SESSION_ID: "chat" }, { CODEX_THREAD_ID: "chat" }, { CODEX_SESSION_ID: "chat" },
      { CODEX_THREAD_ID: "other", CODEX_SESSION_ID: "chat" }, { DPEK_SESSION_ID: "chat" },
    ]) {
      expect(await show(env)).toContain("Function names start with a verb");
      expect(await show(env)).toMatch(/^Same /);
    }
    for (const env of [{}, { OPENCODE_SESSION_ID: " " }, { CODEX_THREAD_ID: "" }]) {
      expect(await show(env)).toContain("Function names start with a verb");
      expect(await show(env)).toContain("Function names start with a verb");
    }
  });

  it("story start and todo start carry the rules for the planned files; the same files again give one short line", async () => {
    const dir = teamRepo();
    const started = await run(dir, ["story", "start", "--id", "55", "--paths", "src/orders/export.py"], storyRoutes(55, { title: "Orders exporteren" }, []));
    expect(started.code, started.err).toBe(0);
    expect(started.out).toContain("feature/55-orders-exporteren");
    expect(started.out).toContain("Function names start with a verb");

    // a chat with a to-do list (the user asked for one): starting a point with its files gives the rules too
    const chat = { OPENCODE_SESSION_ID: "ses_list" };
    const todo = await run(dir, ["todo", "add", "export the orders"], [], chat);
    expect(todo.code, todo.err).toBe(0);
    const go = await run(dir, ["todo", "start", "1", "--paths", "src/orders/export.py,src/orders/report.sql"], [], chat);
    expect(go.code, go.err).toBe(0);
    expect(go.out).toContain("Function names start with a verb");
    expect(go.out).toContain("now 1, the user's words: export the orders");

    const embedded = await run(dir, ["todo", "add", "check the export", "--paths", "src/orders/export.py,src/orders/report.sql"], [], chat);
    expect(embedded.code, embedded.err).toBe(0);
    expect(embedded.out).toMatch(/Same \d+ rule\(s\) as before .*dpek guidelines show --paths <files> --full/);
    expect(embedded.out).not.toContain("Function names start with a verb");

    const again = await run(dir, ["guidelines", "show", "--paths", "src/orders/export.py,src/orders/report.sql"], [], chat);
    expect(again.out.split("\n")).toHaveLength(1);
    expect(again.out).toMatch(/^Same \d+ rule\(s\) as before for src\/orders\/export\.py, src\/orders\/report\.sql/);
    expect((await run(dir, ["guidelines", "show", "--paths", "src/orders/export.py,src/orders/report.sql", "--full"])).out).toContain("Function names start with a verb");
    // another chat in the same folder has not seen them: it gets them in full
    expect((await run(dir, ["guidelines", "show", "--paths", "src/orders/export.py,src/orders/report.sql"], [], { OPENCODE_SESSION_ID: "ses_other" })).out).toContain("Function names start with a verb");
  });

  it("commit stops on a violation on its own lines, commits after the fix, and an old violation is not the commit's", async () => {
    const dir = teamRepo();
    write(dir, "src/orders/old.py", "def orders():\n    return 1\n"); // an old breach, already on main
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-q", "-m", "old"]);
    sh(dir, ["switch", "-q", "-c", "feature/56-export"]);

    write(dir, "src/orders/export.py", "def orders_to_csv(rows):\n    return rows\n");
    const stopped = await run(dir, ["commit", "--type", "feat", "--subject", "export orders"]);
    expect(stopped.code).not.toBe(0);
    expect(stopped.err).toContain("not committed: 1 guideline violation(s) on the lines of this commit");
    expect(stopped.err).toContain("src/orders/export.py:1: Function names start with a verb");
    expect(stopped.err).toContain("--skip-hooks guidelines");
    expect(sh(dir, ["log", "-1", "--format=%s"])).toBe("old");

    write(dir, "src/orders/export.py", "def export_orders(rows):\n    return rows\n");
    write(dir, "src/orders/old.py", "def orders():\n    return 2\n"); // the old name stays: not a line of this commit
    const ok = await run(dir, ["commit", "--type", "feat", "--subject", "export orders"]);
    expect(ok.code, ok.err).toBe(0);
    expect(ok.out).toMatch(/committed [0-9a-f]+ on feature\/56-export/);

    write(dir, "src/orders/more.py", "def orders_more():\n    return 3\n");
    const skipped = await run(dir, ["commit", "--type", "feat", "--subject", "more", "--skip-hooks", "guidelines"]);
    expect(skipped.code, skipped.err).toBe(0);
  });
});
