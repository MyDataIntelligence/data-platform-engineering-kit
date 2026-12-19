import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addedComments, commentNote, commentNoteOnce, noCommentsRule } from "../src/lib/commentNote.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

const prefs = (home: string, rules: { text: string; status: string; contradictedBy?: number }[]) => {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "prefs.json"), JSON.stringify({ schema: 1, nextId: rules.length + 1, rules: rules.map((r, i) => ({ id: i + 1, key: r.text.toLowerCase(), said: [], ...r })) }));
};

const PATCH = [
  "diff --git a/src/schedules.py b/src/schedules.py",
  "--- a/src/schedules.py",
  "+++ b/src/schedules.py",
  "@@ -10,2 +10,6 @@ def plan():",
  "     x = 1",
  "+    # align the schedule to a quarter hour",
  "+    y = 2  # trailing text is code, not a comment line",
  "+    # noqa: E501",
  "+#!/usr/bin/env python",
  "     return x",
  "diff --git a/web/app.ts b/web/app.ts",
  "--- a/web/app.ts",
  "+++ b/web/app.ts",
  "@@ -1,1 +1,3 @@",
  "+// keep this until the API is fixed",
  "+// eslint-disable-next-line no-console",
  " export const a = 1;",
  "diff --git a/docs/README.md b/docs/README.md",
  "--- a/docs/README.md",
  "+++ b/docs/README.md",
  "@@ -1,1 +1,2 @@",
  "+# A heading, not a comment",
  " text",
].join("\n");

describe("the user's rule against comments, checked at the commit (analysis 4-12: 'geen comments' was said in three chats)", () => {
  it("names the whole-line comments a diff adds, with their line; directives, shebangs, trailing text and markdown are no comments", () => {
    expect(addedComments(PATCH)).toEqual([
      { file: "src/schedules.py", line: 11, text: "# align the schedule to a quarter hour" },
      { file: "web/app.ts", line: 1, text: "// keep this until the API is fixed" },
    ]);
  });

  it("only with a rule of the user that is not rejected or taken back; one note that lets the commit go on", () => {
    const home = tmp("dpek-comments-");
    const env = { DPEK_CONFIG_HOME: home };
    expect(commentNote(env, { patch: PATCH })).toBeUndefined();
    prefs(home, [{ text: "aub geen comments in de code", status: "rejected" }]);
    expect(noCommentsRule(env)).toBeUndefined();
    prefs(home, [{ text: "aub geen comments er in zetten", status: "seen" }]);
    expect(commentNote(env, { patch: PATCH })).toBe('note: this commit adds 2 comment line(s) (src/schedules.py:11, web/app.ts:1); your rule: "aub geen comments er in zetten". Take them out, or keep one that is needed and say why (the commit goes on).');
    prefs(home, [{ text: "geen comments", status: "accepted", contradictedBy: 2 }, { text: "comments mogen wel", status: "seen" }]);
    expect(noCommentsRule(env)).toBeUndefined();
  });

  it("dpek commit says it and commits", async () => {
    const { dir } = makeRepo();
    sh(dir, ["config", "user.name", "Test"]);
    sh(dir, ["config", "user.email", "test@example.invalid"]);
    sh(dir, ["checkout", "-b", "feature/77-export"]);
    write(dir, "src/export.py", "def export():\n    # explain the export\n    return 1\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    prefs(ctx.env.DPEK_CONFIG_HOME!, [{ text: "geen comments toevoegen", status: "proposed" }]);
    expect(await main(["commit", "--type", "feat", "--subject", "export", "--no-verify"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain('note: this commit adds 1 comment line(s) (src/export.py:2); your rule: "geen comments toevoegen"');
    expect(sh(dir, ["log", "-1", "--format=%s"])).toContain("export");
  });

  it("once per rule per branch: the next commits of the branch do not quote the old rule again; another branch or another rule does (opencode chat 7-12: quoted three times on what the user had asked for)", async () => {
    const { dir } = makeRepo();
    sh(dir, ["config", "user.name", "Test"]);
    sh(dir, ["config", "user.email", "test@example.invalid"]);
    sh(dir, ["checkout", "-b", "feature/78-export"]);
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    prefs(ctx.env.DPEK_CONFIG_HOME!, [{ text: "geen comments toevoegen", status: "proposed" }]);
    const commit = async (file: string) => {
      lines.length = 0;
      write(dir, file, "def export():\n    # explain the export\n    return 1\n");
      expect(await main(["commit", "--type", "feat", "--subject", `add ${file}`, "--no-verify"], ctx)).toBe(0);
      return lines.join("\n");
    };
    expect(await commit("src/a.py")).toContain('your rule: "geen comments toevoegen"');
    expect(await commit("src/b.py")).not.toContain("your rule");
    expect(await commit("src/c.py")).not.toContain("your rule");
    // a newer rule of the user on the same branch is said once too
    prefs(ctx.env.DPEK_CONFIG_HOME!, [{ text: "geen comments toevoegen", status: "proposed" }, { text: "nooit commentaar in yaml of python", status: "seen" }]);
    expect(await commit("src/d.py")).toContain('your rule: "nooit commentaar in yaml of python"');
    expect(await commit("src/e.py")).not.toContain("your rule");
    // another branch: once again
    sh(dir, ["checkout", "-q", "-b", "feature/79-other"]);
    expect(await commit("src/f.py")).toContain('your rule: "nooit commentaar in yaml of python"');
    expect(await commit("src/g.py")).not.toContain("your rule");

    // the function itself, with the same memory
    const patch = "+++ b/src/h.py\n@@ -0,0 +1 @@\n+# a comment";
    expect(commentNoteOnce(dir, "feature/80-new", ctx.env, { patch })).toContain("this commit adds 1 comment line(s) (src/h.py:1)");
    expect(commentNoteOnce(dir, "feature/80-new", ctx.env, { patch })).toBeUndefined();
    expect(commentNoteOnce(dir, "feature/80-new", ctx.env, { patch: "+++ b/src/h.py\n@@ -0,0 +1 @@\n+x = 1" })).toBeUndefined();
  });
});
