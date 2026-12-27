import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { byTopic, pathsIn, prSummary, statusLine, wentTo, withKeptRule } from "../src/lib/guidelinesKeep.js";
import { prefKey, writePrefs } from "../src/lib/prefs.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const ARCH = ".github/guidelines/architecture.md";

function world(files: Record<string, string> = {}) {
  const { dir } = makeRepo();
  for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) sh(dir, ["config", k, v]);
  for (const [f, body] of Object.entries(files)) write(dir, f, body);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-q", "-m", "start", "--allow-empty"]);
  sh(dir, ["push", "-q", "origin", "main"]);
  sh(dir, ["fetch", "-q", "origin"]);
  sh(dir, ["checkout", "-q", "-b", "feature/1-x"]);
  const { ctx, lines: out, errs: err } = ctxFor(dir, fakeFetch([]).fn);
  const run = async (...argv: string[]) => {
    out.length = err.length = 0;
    const code = await main(argv, ctx, commands);
    return { code, text: out.join("\n"), err: err.join("\n") };
  };
  return { dir, ctx, run, body: (f: string) => readFileSync(join(dir, f), "utf8") };
}
const rules = (...r: string[]) => `# Architecture\n\nScope.\n\n## Rules\n\n${r.map((x) => `- ${x}`).join("\n")}\n\n## Why\n\n- an explanation\n`;
const linked = { ".github/instructions/architecture.instructions.md": '---\napplyTo: "**"\n---\n\nRead and follow [architecture](../guidelines/architecture.md).\n' };

describe("dpek guidelines keep: a decided rule goes into the repository and reaches the agents", () => {
  it("makes the topic and its instruction, and show gives the rule for any file", async () => {
    const w = world({ "src/a.ts": "x\n" });
    const r = await w.run("guidelines", "keep", "Logic lives in lib, never in commands", "--topic", "architecture");
    expect(r.code).toBe(0);
    expect(r.text).toContain(`kept: ${ARCH}:7`);
    expect((await w.run("guidelines", "show", "--paths", "src/a.ts")).text).toContain("Logic lives in lib, never in commands");
    expect((await w.run("guidelines", "lint")).code).toBe(0);
  });

  it("adds at the end of ## Rules, keeps what stands after it, and CRLF", async () => {
    const w = world({ [ARCH]: rules("One boundary").replace(/\n/g, "\r\n"), ...linked });
    await w.run("guidelines", "keep", "Screens never read files", "--topic", "architecture");
    expect(w.body(ARCH)).toBe(rules("One boundary", "Screens never read files").replace(/\n/g, "\r\n"));
    expect(withKeptRule("# T\n\nText.\n", "- a")).toBe("# T\n\nText.\n\n## Rules\n\n- a\n");
  });

  it("names a rule that is there already or says the opposite; --replaces keeps its check, --separate keeps both", async () => {
    const w = world({ [ARCH]: rules('Never call the network from a screen <!-- check: forbid "fetch" in src/** -->'), ...linked });
    const same = await w.run("guidelines", "keep", "never call the network from a screen please", "--topic", "architecture");
    expect(same.code).not.toBe(0);
    expect(same.err).toContain("there already");
    expect((await w.run("guidelines", "keep", "Call the network from a screen", "--topic", "architecture")).err).toContain("opposite");
    await w.run("guidelines", "keep", "Screens use the cache only", "--replaces", `${ARCH}:7`);
    expect(w.body(ARCH)).toContain('- Screens use the cache only <!-- check: forbid "fetch" in src/** -->\n\n## Why');
    await w.run("guidelines", "drop", `${ARCH}:7`);
    expect(w.body(ARCH)).not.toContain("cache");
  });

  it("a topic dpek ships gets its own file beside it, so the shipped rules stay on", async () => {
    const w = world({ "src/a.py": "x = 1\n", ".agents/skills/_shared/references/team.yaml": "guidelines:\n  builtin:\n    enabled: true\n" });
    await w.run("guidelines", "keep", "Dates are UTC strings", "--topic", "python");
    expect(existsSync(join(w.dir, ".github/guidelines/python.md"))).toBe(false);
    expect(w.body(".github/instructions/python-repo.instructions.md")).toContain('applyTo: "**/*.py"');
    const shown = (await w.run("guidelines", "show", "--paths", "src/a.py")).text;
    expect(shown).toContain("Dates are UTC strings");
    expect(shown).toContain("[dpek:python]");
  });

  it("principles only: one about a single file is refused, a full topic asks to merge", async () => {
    const eight = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];
    const w = world({ [ARCH]: rules(...eight), ...linked });
    expect((await w.run("guidelines", "keep", "`src/tf.ts` reads Terraform", "--topic", "architecture")).err).toContain("one file");
    const full = await w.run("guidelines", "keep", "India", "--topic", "architecture");
    expect(full.err).toContain("at most 8");
    const id = (name: string) => new RegExp(`- ([0-9a-f]{6}) ${name}`).exec(full.err)![1];
    expect((await w.run("guidelines", "keep", "Bravo and India", "--replaces", `${id("Bravo")},${id("Hotel")}`)).code).toBe(0);
    expect(w.body(ARCH)).toBe(rules("Alpha", "Bravo and India", ...eight.slice(2, 7)));
  });

  it("refuses a long rule, no topic and a check that is no check", async () => {
    const w = world();
    expect((await w.run("guidelines", "keep", "x".repeat(201), "--topic", "architecture")).err).toContain("at most 200");
    expect((await w.run("guidelines", "keep", "A rule")).err).toContain("--topic");
    expect((await w.run("guidelines", "keep", "A rule", "--topic", "python", "--check", 'forbid "(" in src/**')).err).toContain("--check reads");
    expect(existsSync(join(w.dir, ".github/guidelines"))).toBe(false);
  });
});

describe("dpek guidelines review: what is worth a question", () => {
  it("a moved file: the commit stays quiet, review proposes the new text, --yes writes it", async () => {
    const w = world({ [ARCH]: rules("`src/tf.ts` reads Terraform; `origin/main` is the target", "Screens only draw"), ...linked, "src/tf.ts": "export const a = 1;\nexport const b = 2;\n" });
    sh(w.dir, ["mv", "src/tf.ts", "src/terraform.ts"]);
    const c = await w.run("commit", "--type", "chore", "--subject", "move it");
    expect(c.err).toBe("");
    expect(c.text).not.toContain("guidelines:"); // asked after the pull request, not per commit
    const r = await w.run("guidelines", "review");
    expect(r.text).toContain("+ `src/terraform.ts` reads Terraform; `origin/main` is the target");
    expect((await w.run("guidelines", "status")).text).toContain("1 thing(s) to settle");
    const id = /--yes ([0-9a-f]{6})/.exec(r.text)![1];
    expect((await w.run("guidelines", "review", "--yes", id)).code).toBe(0);
    expect(w.body(ARCH)).toContain("- `src/terraform.ts` reads Terraform");
    expect((await w.run("guidelines", "review")).text).toContain("Nothing to settle");
  });

  it("finds an older move in git's history, and a deleted file without a proposal; no is never asked again", async () => {
    const w = world({ [ARCH]: rules("`src/a.ts` starts it", "`src/gone.ts` ends it"), ...linked, "src/a.ts": "one\ntwo\nthree\n", "src/gone.ts": "bye\nbye\n" });
    renameSync(join(w.dir, "src/a.ts"), join(w.dir, "src/b.ts"));
    rmSync(join(w.dir, "src/gone.ts"));
    sh(w.dir, ["add", "-A"]);
    sh(w.dir, ["commit", "-q", "-m", "plain git"]);
    sh(w.dir, ["push", "-q", "origin", "HEAD:main"]);
    sh(w.dir, ["fetch", "-q", "origin"]);
    const r = JSON.parse((await w.run("guidelines", "review", "--json")).text);
    expect(r.items.map((i: { proposal?: string }) => i.proposal)).toEqual(["`src/b.ts` starts it", undefined]);
    expect((await w.run("guidelines", "review", "--yes", r.items[1].id)).err).toContain("no proposed text");
    await w.run("guidelines", "review", "--no", r.items[1].id);
    expect(JSON.parse((await w.run("guidelines", "review", "--json")).text).items).toHaveLength(1);
  });

  it("a check that looks at files there are none of any more", async () => {
    const w = world({ [ARCH]: rules('No fetch in screens <!-- check: forbid "fetch" in screens/** -->'), ...linked });
    expect((await w.run("guidelines", "review")).text).toContain("no file fits that any more");
    write(w.dir, "screens/a.ts", "1\n");
    expect((await w.run("guidelines", "review")).text).toContain("Nothing to settle");
  });

  it("a correction from two chats, one of them here, until it is answered", async () => {
    const w = world();
    const said = (folder: string) => ["1", "2"].map((session) => ({ at: "2026-01-01T00:00:00Z", session, folder }));
    const pref = (id: number, text: string, folder: string) => ({ id, text, key: prefKey(text), status: "proposed" as const, said: said(folder) });
    writePrefs(w.ctx.env, { schema: 1, nextId: 3, rules: [pref(1, "geen print gebruiken", w.dir), pref(2, "nooit tabs", "/elsewhere")] });
    const r = JSON.parse((await w.run("guidelines", "review", "--json")).text);
    expect(r.items.map((i: { what: string }) => i.what)).toEqual(['said in 2 chats: "geen print gebruiken"']);
    await w.run("guidelines", "keep", "Log through the team logger", "--topic", "logging", "--answers", r.items[0].id);
    expect(JSON.parse((await w.run("guidelines", "review", "--json")).text).items).toEqual([]);
  });

  it("reads paths and moves", () => {
    expect(pathsIn("`cli/src/lib/` and `src/a.ts:12`, not `src/**`, `feat/<topic>`, `npm test`, `https://x/y`, `name`")).toEqual(["cli/src/lib", "src/a.ts"]);
    expect(wentTo("a", [["a/x.ts", "b/x.ts"], ["a/y.ts", "b/y.ts"], ["a/z.ts"]])).toBe("b");
    expect(wentTo("a", [["a/x.ts"]])).toBe("");
    expect(wentTo("a", [["ab/x.ts", "c/x.ts"]])).toBeUndefined();
  });
});

describe("the summary after a pull request", () => {
  it("says which topics deviate and what waits, and asks one question; clean: no question; nothing changed: nothing", async () => {
    const w = world({ [ARCH]: rules('Never call fetch in src <!-- check: forbid "fetch\\(" in src/** -->', "`src/a.ts` starts it"), ...linked, "src/a.ts": "one\ntwo\n" });
    expect(await prSummary(w.ctx)).toEqual([]);
    write(w.dir, "src/b.ts", "ok\n");
    const clean = (await prSummary(w.ctx)).join("\n");
    expect(clean).toMatch(/1 changed file\(s\), no deviation found by the checks, nothing to settle/);
    expect(clean).toContain("none: no question");
    expect(clean).toContain("Chat only, never in the PR. Up to 5 short lines, one per topic");
    expect(clean).toContain("known unchecked deviations, invalidated principles and lasting whole-layer decisions");
    write(w.dir, "src/b.ts", "fetch(1)\n");
    sh(w.dir, ["mv", "src/a.ts", "src/start.ts"]);
    const s = (await prSummary(w.ctx)).join("\n");
    expect(s).toContain("- architecture: Never call fetch in src (1 file(s))");
    expect(s).toContain("- to settle: 1 rule out of date");
    expect(s).toContain("ONE question with one option per topic: apply its guidelines now");
    expect(s).toContain("Change nothing before the answer.");
    expect(s).not.toContain("src/b.ts");
  });

  it("stays as short with many deviations as with one", async () => {
    const w = world({ "src/a.py": "x = 1\n" });
    for (let i = 0; i < 12; i++) write(w.dir, `src/new${i}.py`, "print(1)\n".repeat(20) + "raise ValueError()\n");
    const s = await prSummary(w.ctx);
    expect(s.length).toBeLessThanOrEqual(7);
    expect(s.join("\n")).toContain("- logging: not through the team logger (12 file(s))");
    expect(byTopic([{ source: "guideline", file: "a", message: "One (dpek:python:3)" }, { source: "guideline", file: "a", message: "Two (.github/guidelines/python-repo.md:4)" }])).toEqual([{ topic: "python", why: "2 rules not followed", files: 1 }]);
  });

  it("pr create prints it, --json stays clean", async () => {
    const w = world({ [ARCH]: rules("Screens only draw"), ...linked });
    write(w.dir, "src/b.ts", "ok\n");
    sh(w.dir, ["add", "."]);
    sh(w.dir, ["commit", "-q", "-m", "work"]);
    sh(w.dir, ["push", "-q", "-u", "origin", "HEAD"]);
    w.ctx.fetch = fakeFetch([
      { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [] } }) },
      { method: "POST", match: /pullrequests\?/, respond: () => ({ body: { pullRequestId: 9 } }) },
    ]).fn;
    const r = await w.run("pr", "create", "--summary-text", "Shows the total.");
    expect(r.err).toBe("");
    expect(r.text).toContain("guidelines for this pull request:");
    expect((await w.run("pr", "create", "--summary-text", "Shows the total.", "--json")).text).not.toContain("guidelines for this");
  });
});

describe("the rules are visible", () => {
  it("status says whether an agent read them, in one line for a status bar", async () => {
    const w = world({ [ARCH]: rules("One", "Two"), ...linked, "src/a.ts": "1\n" });
    const before = JSON.parse((await w.run("guidelines", "status", "--json")).text);
    expect(before.read).toBe(false);
    await w.run("guidelines", "show", "--paths", "src/a.ts");
    expect(JSON.parse((await w.run("guidelines", "status", "--json")).text)).toEqual({ ...before, read: true });
    expect(JSON.parse((await w.run("sidebar", "--json")).text).rules).toEqual({ ...before, read: true });
    expect((await w.run("guidelines", "status", "--line")).text).toMatch(/^dpek · \d+ /);
    expect(statusLine({ rules: 14, read: true, open: 2 }, "nl")).toBe("dpek · 14 regels ✓ gelezen · 2 te beslissen (/regels)");
    expect(statusLine({ rules: 0, read: false, open: 0 }, "nl")).toContain("nog geen regels");
  });
});
