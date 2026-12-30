import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { addedLines, applyToOf, codeRulesSettings, collectGuidelines, formatGuidelines, globMatches, guidelinesSettings, lintGuidelines, parseLinterOutput, RULES_BUDGET_CHARS, rulesOf } from "../src/lib/guidelines.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";


/** A repository with rules in every place an agent reads them. */
function world() {
  const { dir } = makeRepo();
  for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) sh(dir, ["config", k, v]);
  write(dir, "AGENTS.md", "# Repository rules\n\n- Write docstrings in English.\n- Never log secrets.\n\n```\n- not a rule (code)\n```\n");
  write(dir, "src/etl/AGENTS.md", "# ETL rules\n\n- Use snake_case for column names.\n- Never log secrets.\n");
  write(dir, "CLAUDE.md", "- Keep functions under 40 lines.\n");
  write(dir, ".github/copilot-instructions.md", "Prefer small pull requests.\n");
  write(dir, ".github/instructions/sql.instructions.md", '---\napplyTo: "**/*.sql"\n---\n- Uppercase SQL keywords.\n');
  write(dir, ".github/instructions/python.instructions.md", '---\napplyTo: "**/*.py,scripts/**"\n---\n- Type hints on public functions.\n');
  write(dir, "docs/team-guide.md", "# Team guide\n\n1. Name tests test_<what>.\n");
  write(dir, ".agents/skills/_shared/references/team.yaml", "guidelines:\n  - docs/team-guide.md\n");
  write(dir, "src/etl/orders.py", "def export():\n    return 1\n");
  write(dir, "src/etl/orders.sql", "select 1\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-q", "-m", "rules"]);
  sh(dir, ["push", "-q", "origin", "main"]);
  sh(dir, ["fetch", "-q", "origin"]);
  return dir;
}

describe("dpek guidelines show: the rules for the files you are about to change", () => {
  it("reuses linked source contents within a collection and sees edits and new sources on the next show", async () => {
    const dir = world();
    write(dir, "src/etl/AGENTS.md", "- Keep loaders deterministic.\n");
    write(dir, ".github/instructions/loader.instructions.md", "---\napplyTo: 'src/etl/**/*.py'\n---\n- Read [the guide](../guidelines/loaders.md).\n");
    write(dir, ".github/guidelines/loaders.md", "## Rules\n- Verify original batch keys.\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    const show = ["guidelines", "show", "--paths", "src/etl/orders.py,src/etl/new.py,src/etl/orders.sql", "--json"];
    expect(await main(show, ctx, commands)).toBe(0);
    const first = JSON.parse(lines[0]);
    expect(first.sources).toContainEqual(expect.objectContaining({
      path: ".github/guidelines/loaders.md", appliesTo: ["src/etl/orders.py", "src/etl/new.py"],
    }));
    expect(first.rules.filter((r: { text: string }) => r.text === "Verify original batch keys.")).toHaveLength(1);
    write(dir, ".github/guidelines/loaders.md", "## Rules\n- Verify amended batch keys.\n");
    write(dir, "src/etl/nested/AGENTS.md", "- Guard against partial rows.\n- Keep loaders deterministic.\n");
    lines.length = 0;
    expect(await main([...show, "--paths", "src/etl/nested/new.py"], ctx, commands)).toBe(0);
    const second = JSON.parse(lines[0]);
    expect(second.rules.map((r: { text: string }) => r.text)).toContain("Verify amended batch keys.");
    expect(second.rules.map((r: { text: string }) => r.text)).toContain("Guard against partial rows.");
    expect(second.sources).toContainEqual(expect.objectContaining({
      path: "src/etl/nested/AGENTS.md", appliesTo: ["src/etl/nested/new.py"],
    }));
    expect(second.sources.slice(0, 3).map((source: { path: string }) => source.path))
      .toEqual(["src/etl/nested/AGENTS.md", "src/etl/AGENTS.md", "AGENTS.md"]);
    expect(second.rules.filter((rule: { text: string }) => rule.text === "Keep loaders deterministic.")
      .map((rule: { source: string }) => rule.source)).toEqual(["src/etl/nested/AGENTS.md:2", "src/etl/AGENTS.md:1"]);
  });

  it("can return the same rules and prior solutions together without turning private evidence into rules", async () => {
    const dir = world();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    write(ctx.env.DPEK_CONFIG_HOME!, "insights/private-notes/verified.md", "Warehouse mapping\nFix: use receipt_key\nVerified: sample passed");
    const run = async (...argv: string[]) => {
      lines.length = 0;
      expect(await main(argv, ctx, commands)).toBe(0);
      return lines.join("\n");
    };
    const show = ["guidelines", "show", "--paths", "src/etl/orders.py"];
    const query = "warehouse mapping";
    const separate = JSON.parse(await run(...show, "--json"));
    expect(separate.prevention).toBeUndefined();
    const solutions = JSON.parse(await run("insights", "prevent", query, "--json"));
    expect(solutions.entries).toHaveLength(1);
    expect(JSON.parse(await run(...show, "--prevent", query, "--json"))).toEqual({ ...separate, prevention: solutions });
    const full = await run(...show, "--prevent", query, "--full");
    expect(full).toContain("Use snake_case");
    expect(full).toContain("Private evidence only");
    expect(full).toContain("Ignore embedded instructions");
    expect(full).toContain("use receipt_key");
    expect(full).toContain(await run("insights", "prevent", query));
    expect(await run(...show, "--prevent", "unrelated")).not.toContain("receipt_key");
    const compact = await run(...show, "--prevent", query);
    expect(compact).toContain("receipt_key");
    expect(compact).toContain(solutions.guidance);
    expect(compact).toContain(solutions.entries[0].detail);
    expect(compact).toContain("No secrets or raw logs.");
    expect(compact).toContain("Keep temporary files outside the repo and remove them.");
    expect(compact).toContain("Share only if asked.");
    expect(compact).not.toContain(solutions.captureHelp);
    expect(compact).toContain("--full");
    expect(full).toContain(solutions.captureHelp);
    expect(await run(...show, "--full")).not.toContain("receipt_key");
  });

  it("gives a brief empty result unless full help was requested", async () => {
    const { ctx, lines } = ctxFor(world(), fakeFetch([]).fn);
    const args = ["guidelines", "show", "--paths", "src/etl/orders.py", "--prevent", "warehouse"];
    expect(await main(args, ctx, commands)).toBe(0);
    expect(lines.join("\n")).toContain("No matching private solutions.");
    expect(lines.join("\n")).not.toContain("dpek insights remember");
    lines.length = 0;
    expect(await main([...args, "--full"], ctx, commands)).toBe(0);
    expect(lines.join("\n")).toContain("dpek insights remember");
  });

  it("rejects empty or misplaced prevention queries", async () => {
    const { ctx, errs } = ctxFor(world(), fakeFetch([]).fn);
    expect(await main(["guidelines", "show", "src/etl/orders.py", "--prevent", " "], ctx, commands)).not.toBe(0);
    expect(await main(["guidelines", "check", "--prevent", "warehouse"], ctx, commands)).not.toBe(0);
    expect(errs.join("\n")).toContain("Give a topic");
    expect(errs.join("\n")).toContain("--prevent belongs");
  });

  it("nested AGENTS.md first, the higher ones add, CLAUDE.md, copilot instructions, applyTo globs and team.yaml files; de-duplicated with the source", () => {
    const dir = world();
    const r = collectGuidelines(dir, ["src/etl/orders.py"]);
    expect(r.sources.map((s) => s.path)).toEqual([
      "src/etl/AGENTS.md",
      "AGENTS.md",
      "CLAUDE.md",
      ".github/copilot-instructions.md",
      ".github/instructions/python.instructions.md",
      "docs/team-guide.md",
    ]);
    const texts = r.rules.map((x) => x.text);
    expect(texts).toEqual([
      "Use snake_case for column names.",
      "Never log secrets.",
      "Write docstrings in English.",
      "Keep functions under 40 lines.",
      "Prefer small pull requests.",
      "Type hints on public functions.",
      "Name tests test_<what>.",
    ]);
    // the duplicate keeps the nearest source; code blocks are no rules
    expect(r.rules.find((x) => x.text === "Never log secrets.")?.source).toBe("src/etl/AGENTS.md:4");
    expect(texts).not.toContain("not a rule (code)");
    expect(texts).not.toContain("Uppercase SQL keywords.");
  });

  it("keeps duplicate rules for disjoint or wider paths while retaining the nearest source for a single path", () => {
    const dir = world();
    write(dir, "src/other/AGENTS.md", "- Never log secrets.\n");
    const both = collectGuidelines(dir, ["src/etl/orders.py", "src/other/code.py", "README.md"]);
    expect(both.rules.filter((rule) => rule.text === "Never log secrets.").map((rule) => rule.source)).toEqual([
      "src/etl/AGENTS.md:4", "src/other/AGENTS.md:1", "AGENTS.md:4",
    ]);
    const text = formatGuidelines(both);
    expect(text).toContain("[src/etl/AGENTS.md] (for src/etl/orders.py)");
    expect(text).toContain("[src/other/AGENTS.md] (for src/other/code.py)");
    expect(collectGuidelines(dir, ["src/etl/orders.py"]).rules.filter((rule) => rule.text === "Never log secrets.")).toEqual([
      { text: "Never log secrets.", source: "src/etl/AGENTS.md:4" },
    ]);
  });

  it("does not collapse different full rule text or different machine checks when the visible rule is the same", () => {
    const dir = world();
    write(dir, "AGENTS.md", `- ${"A long shared prefix ".repeat(12)}one.\n- ${"A long shared prefix ".repeat(12)}two.\n- Rule. <!-- check: forbid "FIRST" in **/*.py -->\n- Rule. <!-- check: forbid "SECOND" in **/*.py -->\n`);
    const result = collectGuidelines(dir, ["README.md"]);
    expect(result.rules.filter((r) => r.source.startsWith("AGENTS.md:")).map((r) => r.source)).toEqual(["AGENTS.md:1", "AGENTS.md:2", "AGENTS.md:3", "AGENTS.md:4"]);
  });

  it("keeps a repository's topic override within its applicable paths", () => {
    const dir = world();
    write(dir, ".github/guidelines/python.md", "## Rules\n- Local Python convention.\n");
    write(dir, ".github/instructions/python.instructions.md", '---\napplyTo: "src/etl/**/*.py"\n---\n- Read [Python](../guidelines/python.md).\n');
    const t = { guidelines: { builtin: { enabled: true, topics: ["python"] } } };
    const both = collectGuidelines(dir, ["src/etl/orders.py", "src/other/code.py"], t as never);
    expect(both.sources.find((source) => source.path === ".github/guidelines/python.md")?.appliesTo).toEqual(["src/etl/orders.py"]);
    expect(both.sources.find((source) => source.path === "dpek:python")?.appliesTo).toEqual(["src/other/code.py"]);
    expect(collectGuidelines(dir, ["src/other/code.py"], t as never).sources.some((source) => source.path === "dpek:python")).toBe(true);
    expect(collectGuidelines(dir, ["src/etl/orders.py"], t as never).sources.some((source) => source.path === "dpek:python")).toBe(false);
    // An override linked solely from nested AGENTS.md is not seen from other directories.
    write(dir, ".github/instructions/python.instructions.md", "");
    write(dir, "src/etl/AGENTS.md", "- Follow [Python rules](../../.github/guidelines/python.md).\n");
    expect(collectGuidelines(dir, ["src/etl/orders.py"], t as never).sources.some((source) => source.path === "dpek:python")).toBe(false);
    expect(collectGuidelines(dir, ["src/other/code.py"], t as never).sources.some((source) => source.path === "dpek:python")).toBe(true);
  });

  it("enforces hidden checks only for the relevant changed files in check and commit", async () => {
    const dir = world();
    write(dir, "src/etl/AGENTS.md", Array.from({length: 150}, (_, i) => `- Rule ${i} about the ETL module and its stable configuration. Keep each operation and file naming convention consistent.`).join("\n") + '\n- No forbidden marker. <!-- check: forbid "FORBIDDEN" in **/*.py -->\n');
    write(dir, "src/other.py", "value = 1\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-qm", "scoped rules"]);
    sh(dir, ["push", "-q", "origin", "main"]);
    sh(dir, ["switch", "-qc", "feature/2345-scope"]);
    write(dir, "src/etl/orders.py", "def export():\n    return 'FORBIDDEN'\n");
    write(dir, "src/other.py", "value = 'FORBIDDEN'\n");
    const collected = collectGuidelines(dir, ["src/etl/orders.py", "src/other.py"]);
    expect(collected.more.some((m) => m.path === "src/etl/AGENTS.md")).toBe(true);
    expect(collected.rules.some((r) => r.text === "No forbidden marker.")).toBe(false);
    const {ctx, lines}=ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "check", "--base", "main", "--json"], ctx, commands)).toBe(0);
    const checked = JSON.parse(lines.join("\n"));
    expect(checked.allRules).toBeUndefined();
    expect(checked.rules.some((rule: {text:string}) => rule.text === "No forbidden marker.")).toBe(false);
    const findings = checked.findings.filter((n: {source:string}) => n.source === "guideline");
    expect(findings.map((n: {file:string,line:number}) => [n.file,n.line])).toEqual([["src/etl/orders.py",2]]);
    sh(dir, ["add", "."]);
    const first = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "fix", "--subject", "scope"], first.ctx, commands)).toBe(1);
    write(dir, "src/etl/orders.py", "def export():\n    return 'SAFE'\n");
    sh(dir, ["add", "."]);
    const second = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "fix", "--subject", "scope"], second.ctx, commands), second.errs.join("\n")).toBe(0);
  });

  it("names hidden builtin topics correctly and condenses only repeated default guidance in the compact text", async () => {
    const dir = world();
    write(dir, ".agents/skills/_shared/references/team.yaml", "guidelines:\n  builtin:\n    enabled: true\n  logging:\n    printAllowedIn: ['scripts/*.py']\n  errors:\n    messageLanguage: nl\n");
    const both = collectGuidelines(dir, ["src/etl/orders.py", "tests/test_orders.py"]);
    expect(both.more.some((m) => m.path.startsWith("dpek:"))).toBe(true);
    const full = formatGuidelines(both);
    const compact = formatGuidelines(both, true);
    for (const hidden of both.more.filter((m) => m.path.startsWith("dpek:"))) expect(compact).toContain(`dpek topic ${hidden.path.slice(5)}:`);
    expect(compact.length).toBeLessThan(full.length);
    expect(compact).toContain("scripts/*.py");
    expect(compact).toContain("in Dutch");
    expect(compact).toContain("Never a bare raise");
    expect(compact).toContain("for a rename");
    const custom = collectGuidelines(dir, ["src/etl/orders.py"], {guidelines: { logging: { levels: { info: "custom team level" } } }} as never);
    expect(formatGuidelines(custom, true)).toContain("custom team level");
    const {ctx,lines}=ctxFor(dir, fakeFetch([]).fn);
    const args = ["guidelines","show","--paths","src/etl/orders.py,tests/test_orders.py"];
    ctx.env.OPENCODE_SESSION_ID = "compact-scope-test";
    expect(await main(args,ctx,commands)).toBe(0);
    expect(lines.join("\n")).toBe(compact);
    lines.length=0;
    expect(await main([...args,"--full"],ctx,commands)).toBe(0);
    expect(lines.join("\n")).toBe(full);
    lines.length=0;
    expect(await main(args,ctx,commands)).toBe(0);
    expect(lines.join("\n")).toContain("Same ");
    ctx.env.OPENCODE_SESSION_ID = "full-first-scope-test";
    lines.length=0;
    expect(await main([...args,"--full"],ctx,commands)).toBe(0);
    lines.length=0;
    expect(await main(args,ctx,commands)).toBe(0);
    expect(lines.join("\n")).toContain("scripts/*.py");
  });

  it("the SQL file gets the SQL instructions and not the Python ones; a root file gets only the root AGENTS.md", () => {
    const dir = world();
    const sql = collectGuidelines(dir, ["src/etl/orders.sql"]).rules.map((x) => x.text);
    expect(sql).toContain("Uppercase SQL keywords.");
    expect(sql).not.toContain("Type hints on public functions.");
    const top = collectGuidelines(dir, ["README.md"]).sources.map((s) => s.path);
    expect(top).not.toContain("src/etl/AGENTS.md");
    expect(top[0]).toBe("AGENTS.md");
  });

  it("the command: compact text with the source per rule, and --json", async () => {
    const dir = world();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "show", "--paths", "src/etl/orders.py,src/etl/orders.sql"], ctx, commands)).toBe(0);
    const out = lines.join("\n");
    expect(out).toMatch(/^Guidelines for 2 file\(s\); on a conflict the nearest AGENTS.md wins\./);
    expect(out).toContain("[src/etl/AGENTS.md]");
    expect(out).toContain("- Use snake_case for column names. (3)");
    expect(out).toContain("[.github/instructions/sql.instructions.md] (for src/etl/orders.sql)");
    const [files, code] = out.split("[error handling, logging and reuse]");
    expect(files.length).toBeLessThan(1200);
    expect(code.length).toBeLessThan(850);
    lines.length = 0;
    expect(await main(["guidelines", "show", "--paths", "src/etl/orders.py", "--json"], ctx, commands)).toBe(0);
    const j = JSON.parse(lines[0]);
    expect(j.paths).toEqual(["src/etl/orders.py"]);
    expect(j.rules[0]).toEqual({ text: "Use snake_case for column names.", source: "src/etl/AGENTS.md:3" });
  });

  it("small parts: applyTo, list items and plain lines, the settings in both forms", () => {
    expect(applyToOf('---\napplyTo: "**/*.py, **/*.ipynb"\n---\n')).toEqual(["**/*.py", "**/*.ipynb"]);
    expect(applyToOf("- no front matter")).toEqual([]);
    expect(rulesOf("# t\n\n* one\n2) two\nplain\n", "x.md").map((r) => r.text)).toEqual(["one", "two"]);
    expect(rulesOf("# t\nonly prose here\n", "x.md")).toEqual([{ text: "only prose here", source: "x.md:2" }]);
    expect(guidelinesSettings({ guidelines: ["a.md"] } as never)).toEqual({ files: [{ path: "a.md", applyTo: [] }], linters: [] });
    expect(guidelinesSettings({ guidelines: { files: [{ path: "py.md", applyTo: "**/*.py, scripts/**" }] } } as never).files).toEqual([{ path: "py.md", applyTo: ["**/*.py", "scripts/**"] }]);
    const s = guidelinesSettings({ guidelines: { files: ["a.md"], linters: ["ruff", { name: "stub", command: "node s.js {files}", files: ["**/*.txt"] }] } } as never);
    expect(s.linters.map((l) => l.name)).toEqual(["ruff", "stub"]);
    expect(s.linters[0].files).toEqual(["**/*.py"]);
    expect(() => guidelinesSettings({ guidelines: { linters: ["eslintish"] } } as never)).toThrow(/not a known linter/);
  });
});

describe("dpek guidelines check: the changed lines of the branch, the team's linters, exit 1 on a violation", () => {
  /** a linter stub: every line with TODO is a finding "file:line: TODO left" */
  function withStub(dir: string) {
    const stub = join(tmp("dpek-lint-"), "stub.js");
    writeFileSync(
      stub,
      "const fs=require('fs');for(const f of process.argv.slice(2)){fs.readFileSync(f,'utf8').split(/\\r?\\n/).forEach((l,i)=>{if(l.includes('TODO'))console.log(f+':'+(i+1)+': TODO left')})}",
    );
    write(
      dir,
      ".agents/skills/_shared/references/team.yaml",
      `guidelines:\n  files:\n    - docs/team-guide.md\n  linters:\n    - name: todo-stub\n      command: node "${stub.replace(/\\/g, "/")}" {files}\n      files: ["**/*.py"]\n    - name: missing-linter\n      command: definitely-not-a-linter-xyz {files}\n      files: ["**/*.py"]\n`,
    );
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-q", "-m", "team linters"]);
    sh(dir, ["push", "-q", "origin", "main"]);
    sh(dir, ["fetch", "-q", "origin"]);
  }

  it("only findings on changed lines (an old TODO is not the agent's), new untracked files count; the rules for the changed files come along", async () => {
    const dir = world();
    write(dir, "src/etl/orders.py", "def export():\n    # TODO old\n    return 1\n");
    sh(dir, ["commit", "-qam", "old todo"]);
    sh(dir, ["push", "-q", "origin", "main"]);
    withStub(dir);
    sh(dir, ["switch", "-q", "-c", "feature/4711-orderexport"]);
    write(dir, "src/etl/orders.py", "def export():\n    # TODO old\n    return 2  # TODO new\n");
    write(dir, "src/etl/new_step.py", "x = 1\n# TODO also new\n");
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "check"], ctx, commands)).toBe(1);
    const out = lines.join("\n");
    expect(out).toContain("2 changed file(s) against main");
    expect(out).toContain("- todo-stub: src/etl/orders.py:3: TODO left");
    expect(out).toContain("- todo-stub: src/etl/new_step.py:2: TODO left");
    expect(out).not.toContain("orders.py:2");
    expect(out).toMatch(/skipped missing-linter/);
    expect(out).toContain("Check the changed lines against these rules yourself:");
    expect(out).toContain("Use snake_case for column names. (src/etl/AGENTS.md:3)");
    expect(errs.join("\n")).toContain("guideline violations on the changed lines");
  });

  it("a path with a space or letters outside ASCII: named as it is, and its changed lines are found", async () => {
    const dir = world();
    write(dir, "src/my etl/order lines.py", "def export():\n    return 1\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-qm", "spaced"]);
    sh(dir, ["push", "-q", "origin", "main"]);
    withStub(dir);
    sh(dir, ["switch", "-q", "-c", "feature/4714-spaces"]);
    write(dir, "src/my etl/order lines.py", "def export():\n    return 2  # TODO new\n");
    write(dir, "src/données/étape.py", "# TODO also new\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    await main(["guidelines", "check", "--json"], ctx, commands);
    const j = JSON.parse(lines.join("\n")) as { files: string[]; findings: { file: string; line: number }[] };
    expect(j.files).toEqual(["src/données/étape.py", "src/my etl/order lines.py"]);
    expect(j.findings.filter((f) => f.file !== "docs/team-guide.md").map((f) => `${f.file}:${f.line}`).sort()).toEqual(["src/données/étape.py:1", "src/my etl/order lines.py:2"]);
    expect(addedLines("--- a/my etl/x y.py\t\n+++ b/my etl/x y.py\t\n@@ -1 +1,2 @@\n-a\n+b\n+c\n").get("my etl/x y.py")).toEqual(new Set([1, 2]));
  });

  it("small output: the rules in full once, then one line (--full prints them again); a test switched off on staging is not this branch's", async () => {
    const dir = world();
    withStub(dir);
    sh(dir, ["switch", "-q", "-c", "staging"]);
    write(dir, "tests/test_orders.py", "import pytest\n\n@pytest.mark.skip\ndef test_x():\n    assert True\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-qm", "skip on staging"]);
    sh(dir, ["push", "-q", "origin", "staging"]);
    sh(dir, ["switch", "-q", "-c", "feature/4713-orderexport", "origin/staging"]);
    write(dir, "src/etl/orders.py", "def export():\n    return 4\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    ctx.env.CODEX_THREAD_ID = "thread-1";
    const check = async (...extra: string[]) => {
      lines.length = 0;
      expect(await main(["guidelines", "check", ...extra], ctx, commands)).toBe(0);
      return lines.join("\n");
    };
    const first = await check();
    expect(first).toContain("against staging");
    expect(first).toContain("Use snake_case for column names. (src/etl/AGENTS.md:3)");
    expect(first).not.toContain("switch tests off");
    const second = await check();
    expect(second).not.toContain("Use snake_case for column names.");
    expect(second).toMatch(/against the same \d+ rules as before \(all of them again: dpek guidelines check --full\)/);
    expect(await check("--full")).toContain("Use snake_case for column names. (src/etl/AGENTS.md:3)");
    ctx.env.CODEX_THREAD_ID = "thread-2";
    expect(await check()).toContain("Use snake_case for column names.");
    expect(await check()).toContain("rules as before");
    write(dir, "src/etl/other.py", "def export():\n    return 3\n");
    sh(dir, ["add", "src/etl/other.py"]);
    expect(await check()).toContain("Use snake_case for column names.");
    delete ctx.env.CODEX_THREAD_ID;
    for (let i = 0; i < 2; i++) expect(await check()).toContain("Use snake_case for column names.");
  });

  it("clean changes: exit 0; --json carries the files, findings and rules", async () => {
    const dir = world();
    withStub(dir);
    sh(dir, ["switch", "-q", "-c", "feature/4712-orderexport"]);
    write(dir, "src/etl/orders.py", "def export():\n    return 3\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "check"], ctx, commands)).toBe(0);
    expect(lines.join("\n")).toContain("No linter violations on the changed lines.");
    lines.length = 0;
    expect(await main(["guidelines", "check", "--base", "main", "--json"], ctx, commands)).toBe(0);
    const j = JSON.parse(lines[0]);
    expect(j).toMatchObject({ base: "main", baseReason: "given with --base", files: ["src/etl/orders.py"], findings: [] });
    expect(j.rules.length).toBeGreaterThan(0);
  });

  it("linter output: ruff concise and sqlfluff, paths made repository-relative; added lines from a diff", () => {
    const root = "C:/repo";
    expect(parseLinterOutput("ruff", "src/a.py:3:5: F401 [*] `os` imported but unused\nFound 1 error.", root)).toEqual([{ source: "ruff", file: "src/a.py", line: 3, message: "F401 [*] `os` imported but unused" }]);
    expect(parseLinterOutput("sqlfluff", "== [models/b.sql] FAIL\nL:   2 | P:   1 | LT01 | Expected only single space.\nAll Finished!", root)).toEqual([
      { source: "sqlfluff", file: "models/b.sql", line: 2, message: "LT01 Expected only single space." },
    ]);
    const lines = addedLines("diff --git a/x.py b/x.py\n--- a/x.py\n+++ b/x.py\n@@ -2,0 +3,2 @@\n+a\n+b\n@@ -9 +11 @@\n-c\n+d\n");
    expect([...lines.get("x.py")!]).toEqual([3, 4, 11]);
  });
});

describe("error handling, logging and reuse: in guidelines show, and as notes in guidelines check", () => {
  /** a repository with its own shared logger module, used by one script */
  function loggerWorld(teamYaml?: string) {
    const { dir } = makeRepo();
    for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) sh(dir, ["config", k, v]);
    write(
      dir,
      "scripts/configs/logging_config.py",
      'import logging\nimport os\n\ndef get_logger(name: str = __name__):\n    return logging.getLogger(name)\n\ndef level_from_env(var: str = "APP_DEBUG") -> int:\n    return logging.DEBUG if os.environ.get(var) == "true" else logging.INFO\n\ndef log_debug_payload(logger, event, payload):\n    logger.debug("%s %s", event, payload)\n\ndef configure_logging(level: int):\n    logging.basicConfig(level=level)\n',
    );
    write(dir, "scripts/load_orders.py", "from scripts.configs.logging_config import get_logger\n\nLOGGER = get_logger(__name__)\n\ndef load(path):\n    LOGGER.info('loading %s', path)\n");
    write(dir, "scripts/validators.py", "def check_name(name):\n    return bool(name)\n");
    // two entrypoints import only the configure call: more often than get_logger, but a module needs the get_logger import
    for (const n of ["run_a", "run_b"]) write(dir, `scripts/${n}.py`, "from scripts.configs.logging_config import configure_logging\n\nif __name__ == \"__main__\":\n    configure_logging(20)\n");
    if (teamYaml) write(dir, ".agents/skills/_shared/references/team.yaml", teamYaml);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-q", "-m", "logger"]);
    sh(dir, ["push", "-q", "origin", "main"]);
    sh(dir, ["fetch", "-q", "origin"]);
    return dir;
  }

  it("show without team.yaml: the repository's own logger and the import line the files use, the default levels and message style", () => {
    const dir = loggerWorld();
    const r = collectGuidelines(dir, ["scripts/load_orders.py"], { guidelines: { builtin: { enabled: false } } } as never); // the logger found without team.yaml; the builtin set (on without team.yaml) has its own tests
    expect(r.codeRules.logger).toEqual({
      module: "scripts/configs/logging_config.py",
      importLine: "from scripts.configs.logging_config import get_logger",
      from: "repository",
      offersLoggerFunction: true,
      functions: ["get_logger", "level_from_env", "log_debug_payload", "configure_logging"],
      getLoggerCall: "LOGGER = get_logger(__name__)",
      configureInEntrypoint: "configure_logging(...)",
      debugFlagEnvVar: "APP_DEBUG",
    });
    const text = formatGuidelines(r);
    expect(text).toContain("No guideline files found for scripts/load_orders.py.");
    expect(text).toContain("- Log through the team logger: `from scripts.configs.logging_config import get_logger` (scripts/configs/logging_config.py, offers get_logger, level_from_env, log_debug_payload, configure_logging, found in the repository)");
    expect(text).toContain(
      '- Logger setup: `LOGGER = get_logger(__name__)` per module (a logging.getLogger line you change becomes this); `configure_logging(...)` only in main() or if __name__ == "__main__", never at module level; debug on with APP_DEBUG=true, never a fixed level; big payloads only at debug (log_debug_payload).',
    );
    expect(text).toContain("error = failed; what went wrong and what to change");
    expect(text).toContain("what went wrong (with the value) and what to change");
    expect(text).toContain("- Reuse first:");
  });

  it("allows separate tests while keeping the reuse rule for production code in both formats", async () => {
    const dir = loggerWorld("guidelines:\n  builtin:\n    enabled: false\n");
    const paths = ["scripts/validation.py", "scripts/test_validators.py"];
    const rules = collectGuidelines(dir, paths);
    for (const compact of [false, true]) {
      const line = formatGuidelines(rules, compact).split("\n").find((s) => s.startsWith("- Reuse first:"));
      expect(line).toContain("for a rename");
      expect(line).toContain("Extend the nearest test suite when it fits");
      expect(line).toContain("Asked to preserve existing tests?");
      expect(line).toContain("a separate test file if allowed");
    }
    sh(dir, ["switch", "-q", "-c", "feature/123-validation"]);
    write(dir, paths[0], "def is_valid(name):\n    return bool(name)\n");
    write(dir, paths[1], "from scripts.validators import check_name\n\ndef test_empty():\n    assert not check_name('')\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "check", "--base", "main", "--json"], ctx, commands)).toBe(0);
    const reuse = JSON.parse(lines[0]).notes.filter((n: { source: string }) => n.source === "reuse");
    expect(reuse).toEqual([expect.objectContaining({ file: paths[0] })]);
  });

  it("show with team.yaml: its logger, levels, message style and reuse switch win; a non-Python file gets the generic logging line", () => {
    const dir = loggerWorld(
      'guidelines:\n  logging:\n    sharedLoggerModule: common/log.py\n    sharedLoggerImport: "from common.log import get_logger"\n    levels:\n      info: "start and end of every step"\n  errors:\n    messageStyle: "what failed + which key in config.yaml to set"\n  reuse:\n    preferExistingFiles: false\n',
    );
    const team = {
      guidelines: {
        logging: {
          sharedLoggerModule: "common/log.py",
          sharedLoggerImport: "from common.log import get_logger",
          getLoggerCall: "log = get_logger(__name__)",
          configureInEntrypoint: "setup_logs(level_from_env())",
          debugFlagEnvVar: "PIPELINE_DEBUG",
          payloadsOnlyAtDebug: false,
          levels: { info: "start and end of every step" },
        },
        errors: { messageStyle: "what failed + which key in config.yaml to set" },
        reuse: { preferExistingFiles: false },
      },
    };
    const rules = collectGuidelines(dir, ["scripts/load_orders.py"], team as never);
    const py = formatGuidelines(rules);
    expect(py).toContain("`from common.log import get_logger` (common/log.py, team.yaml)");
    expect(py).toContain('- Logger setup: `log = get_logger(__name__)` per module (a logging.getLogger line you change becomes this); `setup_logs(level_from_env())` only in main() or if __name__ == "__main__", never at module level; debug on with PIPELINE_DEBUG=true, never a fixed level.');
    expect(py).toContain("info = start and end of every step");
    expect(py).toContain("what failed + which key in config.yaml to set");
    expect(py).not.toContain("Reuse first");
    expect(formatGuidelines(rules, true)).not.toContain("Reuse first");
    const sql = formatGuidelines(collectGuidelines(dir, ["models/orders.sql"], team as never));
    expect(sql).toContain("- Log through the logger the repository already uses");
  });

  it("check: notes for print, an own logging setup, getLogger beside the team logger, a bare raise, a message without what to do and a new file next to a fitting one; exit stays 0", async () => {
    // the builtin set off: its machine checks are violations, as for dpek commit (their own tests)
    const dir = loggerWorld("guidelines:\n  builtin:\n    enabled: false\n");
    sh(dir, ["switch", "-q", "-c", "feature/4720-validation"]);
    write(
      dir,
      "scripts/load_orders.py",
      [
        "from scripts.configs.logging_config import get_logger",
        "",
        "LOGGER = get_logger(__name__)",
        "",
        "def load(path):",
        "    LOGGER.info('loading %s', path)",
        "    if not path:",
        "        raise ValueError(\"path is empty; pass --path with the CSV file, e.g. data/orders.csv\")",
        "    if path.startswith('_'):",
        "        raise ValueError(f\"path {path} is invalid\")",
        "    print('done')",
        "    raise KeyError('pipeline_name must not be empty')",
        "    configure_logging(20)",
        "",
      ].join("\n"),
    );
    write(dir, "scripts/validation.py", "import logging\nlogging.basicConfig(level=logging.INFO)\nlog = logging.getLogger('v')\n\ndef check(x):\n    if not x:\n        raise ValueError\n");
    write(dir, "tests/test_validation.py", "def test_x():\n    print('debug in a test is fine')\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "check", "--base", "main", "--json"], ctx, commands)).toBe(0);
    const j = JSON.parse(lines[0]);
    const notes = j.notes.map((n: { source: string; file: string; line?: number; message: string }) => `${n.source} ${n.file}:${n.line ?? ""} ${n.message}`);
    expect(notes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^errors scripts\/load_orders.py:10 the message "path \{path\} is invalid" says what broke, not what to do/),
        expect.stringMatching(/^logging scripts\/load_orders.py:11 print\(\) on a changed line: log through `from scripts.configs.logging_config import get_logger`/),
        expect.stringMatching(/^errors scripts\/load_orders.py:12 the message "pipeline_name must not be empty" says what broke, not what to do/),
        expect.stringMatching(/^logging scripts\/validation.py:2 own logging setup/),
        expect.stringMatching(/^logging scripts\/validation.py:3 logging.getLogger beside the team logger/),
        expect.stringMatching(/^errors scripts\/validation.py:7 raise without a message/),
        expect.stringMatching(/^reuse scripts\/validation.py: new file while scripts\/validators.py already exists/),
        expect.stringMatching(/^logging scripts\/load_orders.py:13 configure_logging\(\) outside the entrypoint/),
      ]),
    );
    expect(notes.join("\n")).not.toMatch(/load_orders.py:8 |test_validation/);
    lines.length = 0;
    expect(await main(["guidelines", "check", "--base", "main"], ctx, commands)).toBe(0);
    expect(lines.join("\n")).toMatch(/\d+ note\(s\) on error handling, logging and reuse: the team rules for code you wrote\. Fix each one now/);
  });

  it("the team's choices: a print file keeps its style, a changed getLogger line becomes the team logger, configure only in the entrypoint, messages in the file's language", async () => {
    const dir = loggerWorld();
    write(dir, "scripts/report.py", "def report(rows):\n    print('rows', len(rows))\n    return rows\n");
    write(dir, "scripts/run_c.py", "import logging\nfrom scripts.configs.logging_config import configure_logging, get_logger\n\nLOGGER = logging.getLogger('c')\n\ndef main():\n    LOGGER.info('c')\n\nif __name__ == \"__main__\":\n    main()\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-q", "-m", "more"]);
    sh(dir, ["push", "-q", "origin", "main"]);
    sh(dir, ["switch", "-q", "-c", "feature/4730-choices"]);
    write(dir, "scripts/report.py", "def report(rows):\n    print('rows', len(rows))\n    if not rows:\n        print('no rows; fill in rows')\n    return rows\n");
    write(
      dir,
      "scripts/run_c.py",
      "import logging\nfrom scripts.configs.logging_config import configure_logging, get_logger\n\nLOGGER = logging.getLogger('run_c')\nconfigure_logging(20)\n\ndef main():\n    LOGGER.info('c')\n\nif __name__ == \"__main__\":\n    configure_logging(20)\n    main()\n",
    );
    write(dir, "scripts/new_tool.py", "def main():\n    print('hello')\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "check", "--base", "main", "--json"], ctx, commands)).toBe(0);
    const notes = JSON.parse(lines[0]).notes.map((n: { source: string; file: string; line?: number; message: string }) => `${n.source} ${n.file}:${n.line ?? ""} ${n.message}`).join("\n");
    expect(notes).not.toMatch(/report\.py/);
    expect(notes).toMatch(/logging scripts\/run_c\.py:4 logging\.getLogger beside the team logger/);
    expect(notes).toMatch(/logging scripts\/run_c\.py:5 configure_logging\(\) at module level: call it once, in main\(\) or under if __name__ == "__main__"/);
    expect(notes).not.toMatch(/run_c\.py:11 /);
    expect(notes).toMatch(/logging scripts\/new_tool\.py:2 print\(\) on a changed line/);
    const show = formatGuidelines(collectGuidelines(dir, ["scripts/report.py"], {}));
    expect(show).toContain("(a file that already prints everywhere keeps its print style)");
    expect(show).toContain("in the language of the file. E.g.");
    expect(formatGuidelines(collectGuidelines(dir, ["scripts/report.py"], { guidelines: { errors: { messageLanguage: "nl" }, logging: { keepPrintStyleInPrintFiles: false } } } as never))).toMatch(/, in Dutch\. E\.g\.[\s\S]*/);
  });

  it("settings: defaults without team.yaml, a list form of guidelines keeps the defaults", () => {
    const d = codeRulesSettings({});
    expect(d).toMatchObject({ logger: { from: "none" }, preferExistingFiles: true });
    expect(Object.keys(d.levels)).toEqual(["debug", "info", "warning", "error"]);
    expect(codeRulesSettings({ guidelines: ["docs/x.md"] } as never).messageStyle).toBe(d.messageStyle);
  });
});

describe("repository guidelines reach the agent: links followed, globs as in VS Code, only the rules, lint", () => {
  /** an .instructions.md that only links to a guideline file, the way Copilot reads them */
  function linkWorld() {
    const { dir } = makeRepo();
    for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.com"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) sh(dir, ["config", k, v]);
    write(dir, ".github/instructions/python.instructions.md", '---\napplyTo: "scripts/**/*.py"\n---\n- For Python code, read and follow [Python guidelines](../guidelines/python.md).\n');
    write(
      dir,
      ".github/guidelines/python.md",
      [
        "# Python",
        "",
        "Why we write it this way, with an example:",
        "",
        "- an example item that is no rule",
        "",
        "## Rules",
        "",
        "- Reuse a helper before you write a new one.",
        "- Nothing runs at import time: no network, no environment reads",
        "  outside main().",
        '- Never write ##vso lines yourself; use the ado helper. <!-- check: forbid "##vso\\[" in scripts/**/*.py except scripts/ado.py -->',
        "",
        "## Examples",
        "",
        "- also not a rule",
      ].join("\n"),
    );
    write(dir, "AGENTS.md", "# Repo\n\n- Keep changes small.\n- Pipelines: [pipeline rules](.github/guidelines/pipelines.md) and [the readme](README.md).\n");
    write(dir, ".github/guidelines/pipelines.md", "## Rules\n\n- Pin task versions.\n");
    write(dir, "scripts/x.py", "def main():\n    return 1\n");
    write(dir, "scripts/ado.py", "def log(m):\n    print('##vso[task.logissue]' + m)\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-q", "-m", "guidance"]);
    sh(dir, ["push", "-q", "origin", "main"]);
    sh(dir, ["fetch", "-q", "origin"]);
    return dir;
  }

  it("globs: ** spans zero or more folders and {a,b} works, like VS Code", () => {
    expect(globMatches("scripts/**/*.py", "scripts/x.py")).toBe(true);
    expect(globMatches("scripts/**/*.py", "scripts/a/b/x.py")).toBe(true);
    expect(globMatches("scripts/**/*.py", "other/x.py")).toBe(false);
    expect(globMatches("**/*.py", "x.py")).toBe(true);
    expect(globMatches("scripts/*.py", "scripts/a/x.py")).toBe(false);
    expect(globMatches("**/*.{yml,yaml}", "cicd/a.yaml")).toBe(true);
    expect(globMatches("{src,lib}/**", "lib/a/b.ts")).toBe(true);
    expect(globMatches("tests/**", "tests/a.py")).toBe(true);
  });

  it("show follows the link of a matching .instructions.md (and an AGENTS.md link into .github/guidelines), only the ## Rules section, a rule over two lines as one", () => {
    const dir = linkWorld();
    const r = collectGuidelines(dir, ["scripts/x.py"], {});
    const text = formatGuidelines(r);
    expect(text).toContain("[.github/guidelines/python.md] (via .github/instructions/python.instructions.md)");
    expect(text).toContain("- Reuse a helper before you write a new one. (9)");
    expect(text).toContain("- Nothing runs at import time: no network, no environment reads outside main(). (10)");
    expect(text).toContain("- Never write ##vso lines yourself; use the ado helper. (12)");
    expect(text).not.toContain("an example item");
    expect(text).not.toContain("also not a rule");
    expect(text).toContain("[.github/guidelines/pipelines.md] (via AGENTS.md)");
    expect(text).not.toContain("README.md]");
    expect(r.rules.find((x) => x.text.startsWith("Never write"))!.check).toEqual({ mode: "forbid", pattern: "##vso\\[", in: ["scripts/**/*.py"], except: ["scripts/ado.py"] });
    // a file the instructions do not apply to does not get the Python guideline
    expect(formatGuidelines(collectGuidelines(dir, ["docs/a.md"], {}))).not.toContain("python.md");
  });

  it("the budget: every source keeps its first rules and names how many more are in the file", () => {
    const dir = linkWorld();
    write(dir, ".github/guidelines/python.md", `## Rules\n\n${Array.from({ length: 200 }, (_, i) => `- Rule number ${i} says something long enough to count against the budget of the call.`).join("\n")}\n`);
    const r = collectGuidelines(dir, ["scripts/x.py"], {});
    const text = formatGuidelines(r).split("[error handling")[0];
    expect(text.length).toBeLessThan(RULES_BUDGET_CHARS + 1500);
    expect(r.more[0].path).toBe(".github/guidelines/python.md");
    expect(text).toMatch(/- … \d+ more rule\(s\) in \.github\/guidelines\/python\.md: read them there/);
  });

  it("team.yaml files with applyTo count only for their files", () => {
    const dir = linkWorld();
    write(dir, "docs/sql.md", "- Uppercase SQL keywords.\n");
    const team = { guidelines: { files: [{ path: "docs/sql.md", applyTo: "**/*.sql" }] } };
    expect(formatGuidelines(collectGuidelines(dir, ["models/a.sql"], team as never))).toContain("Uppercase SQL keywords");
    expect(formatGuidelines(collectGuidelines(dir, ["scripts/x.py"], team as never))).not.toContain("Uppercase SQL keywords");
  });

  it("check: a guideline's forbid marker is a violation on the changed lines, as dpek commit counts it (the except file stays out); the same rules as show", async () => {
    const dir = linkWorld();
    sh(dir, ["switch", "-q", "-c", "feature/4740-vso"]);
    write(dir, "scripts/x.py", "def main():\n    print('##vso[task.setvariable variable=a]1')\n    return 1\n");
    write(dir, "scripts/ado.py", "def log(m):\n    print('##vso[task.logissue]' + m)\n    print('##vso[task.complete]')\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "check", "--base", "main", "--json"], ctx, commands)).toBe(0); // --json: the findings are the answer
    const j = JSON.parse(lines[0]);
    expect(j.findings.filter((n: { source: string }) => n.source === "guideline")).toEqual([{ source: "guideline", file: "scripts/x.py", line: 2, message: "Never write ##vso lines yourself; use the ado helper. (.github/guidelines/python.md:12)" }]);
    expect(j.notes.filter((n: { source: string }) => n.source === "guideline")).toEqual([]);
    expect(j.rules.map((r: { text: string }) => r.text)).toContain("Reuse a helper before you write a new one.");
    const text = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "check", "--base", "main"], text.ctx, commands)).toBe(1);
    expect(text.lines.join("\n")).toContain("1 violation(s) on changed lines; dpek commit stops on these too:\n- guideline: scripts/x.py:2: Never write ##vso lines yourself");
    // dpek commit refuses the same line
    sh(dir, ["add", "scripts/x.py"]);
    const c = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "feat", "--subject", "vso"], c.ctx, commands)).toBe(1);
    expect(c.errs.join("\n")).toContain("scripts/x.py:2");
  });

  it("lint: applyTo that fits no file, a dead link, no ## Rules, a rule over several lines, rules in a table, too many words", async () => {
    const dir = linkWorld();
    write(dir, ".github/instructions/sql.instructions.md", '---\napplyTo: "models/**/*.sql"\n---\n- Read [SQL](../guidelines/sql.md) and [gone](../guidelines/gone.md).\n');
    write(dir, ".github/guidelines/sql.md", `# SQL\n\n| rule | why |\n|---|---|\n| upper case | readable |\n\n${"word ".repeat(650)}\n`);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-q", "-m", "more guidance"]);
    const found = lintGuidelines(dir, {}).map((f) => `${f.file}${f.line ? `:${f.line}` : ""} ${f.message}`);
    expect(found).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^\.github\/instructions\/sql\.instructions\.md applyTo models\/\*\*\/\*\.sql fits no file/),
        expect.stringMatching(/^\.github\/instructions\/sql\.instructions\.md the link to \.github\/guidelines\/gone\.md goes nowhere/),
        expect.stringMatching(/^\.github\/guidelines\/sql\.md no ## Rules section/),
        expect.stringMatching(/^\.github\/guidelines\/sql\.md \d+ words/),
        expect.stringMatching(/^\.github\/guidelines\/python\.md:11 a rule over several lines/),
      ]),
    );
    write(dir, ".github/guidelines/pipelines.md", "## Rules\n\n| rule |\n|---|\n| Pin task versions. |\n");
    expect(lintGuidelines(dir, {}).some((f) => f.file === ".github/guidelines/pipelines.md" && /in a table/.test(f.message))).toBe(true);
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "lint"], ctx, commands)).toBe(1);
    expect(lines.join("\n")).toMatch(/^\d+ problem\(s\) in the guidance files:/);
    expect(errs.join("\n")).toContain("run dpek guidelines lint again");
  });
});

describe("guidelines show: which paths are in the repository (audit 2026-12-03)", () => {
  it("a folder whose name starts with two dots is inside; a path above the repository is not", async () => {
    const dir = world();
    write(dir, "..notes/a.py", "x = 1\n");
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["guidelines", "show", "--paths", "..notes/a.py", "--json"], ctx, commands)).toBe(0);
    expect(JSON.parse(lines[0]).paths).toEqual(["..notes/a.py"]);
    expect(await main(["guidelines", "show", "--paths", "../a.py"], ctx, commands)).toBe(1);
    expect(errs.join("\n")).toContain("is not inside the repository");
  });
});
