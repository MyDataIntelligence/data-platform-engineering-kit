import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { isJournaled } from "../src/lib/journal.js";
import { isNaturalPoint } from "../src/lib/newChat.js";
import { formatCommit, inferScope } from "../src/lib/commit.js";
import { hasWorkToCommit } from "../src/lib/gitx.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

function setup(team: string) {
  const { dir, bare } = makeRepo();
  sh(dir, ["config", "user.name", "Test"]);
  sh(dir, ["config", "user.email", "test@example.invalid"]);
  write(dir, ".agents/skills/_shared/references/team.yaml", team);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: team"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", "feature/77-export"]);
  return { dir, bare };
}

const TEAM = 'branches:\n  protected: [main]\ncommits:\n  format: "{type}({scope}): {subject} (AB#{storyId})"\n  types: [feat, fix, docs]\n';

describe("formatCommit", () => {
  it("fills the team format and drops unknown optional parts", () => {
    expect(formatCommit("{type}({scope}): {subject} (AB#{storyId})", { type: "feat", scope: "orders", subject: "toon korting", storyId: 5 })).toBe("feat(orders): toon korting (AB#5)");
    expect(formatCommit("{type}({scope}): {subject} (AB#{storyId})", { type: "fix", subject: "x" })).toBe("fix: x");
    expect(formatCommit("{subject} (AB#{storyId})", { subject: "x", storyId: 9 })).toBe("x (AB#9)");
  });
  it("infers the scope from the most common top-level folder", () => {
    expect(inferScope(["bench/a.py", "bench/b.py", "docs/x.md", "README.md"])).toBe("bench");
    expect(inferScope(["README.md"])).toBeUndefined();
    expect(inferScope([".dpek-jobs-7/T1.json", ".dpek-jobs-7/T2.json", "src/a.py"])).toBe("src");
  });
});

describe("dpek commit --preview", () => {
  it("reports only the current working changes, their names and language, without staging or running hooks", async () => {
    const { dir } = setup(TEAM + "language: nl\npullRequest:\n  language: en\n");
    write(dir, "lib/orders.py", "def existing(): pass\n");
    sh(dir, ["add", "lib"]);
    sh(dir, ["commit", "-m", "Earlier work"]);
    const head = sh(dir, ["rev-parse", "HEAD"]);
    write(dir, "lib/orders.py", "def existing(): pass\ndef total_with_discount(): return 'private text'\n");
    sh(dir, ["add", "lib"]);
    write(dir, "lib/new file.py", "import csv\ndef export_invoice(): pass\n");
    write(dir, ".env.local", "password=private\n");
    write(dir, "lib/__pycache__/cached.pyc", "no");
    const before = sh(dir, ["status", "--porcelain"]);
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--preview"], ctx)).toBe(0);
    const text = lines.join("\n");
    expect(text).toContain("Commit language: nl. PR language: en");
    expect(text).toContain("M lib/orders.py +total_with_discount");
    expect(text).toContain("A lib/new file.py +export_invoice, +csv");
    expect(text).not.toMatch(/existing|private|\.env|__pycache__/);
    expect(sh(dir, ["status", "--porcelain"])).toBe(before);
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(head);
  });

  it("uses the current folder for new CLI prose and preserves tracked prose and sample file names", async () => {
    const { dir } = setup(TEAM);
    write(dir, "report.md", "old");
    write(dir, "known.code-workspace", "{}");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "docs"]);
    write(dir, "report.md", "new");
    write(dir, "known.code-workspace", "{ }");
    write(dir, "new.code-workspace", "{}");
    write(dir, ".env.example", "DO_NOT_DISPLAY=example");
    write(dir, "docs/report.md", "scratch");
    write(dir, "pr.md", "scratch");
    const { ctx, lines } = ctxFor(join(dir, "docs"), fakeFetch([]).fn);
    expect(await main(["commit", "--preview", "--json"], ctx)).toBe(0);
    expect(lines[0]).not.toContain("DO_NOT_DISPLAY");
    const view = JSON.parse(lines[0]);
    expect(view.files).toBe(3);
    expect(view.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ".env.example", status: "A" }),
      expect.objectContaining({ path: "report.md", status: "M" }),
      expect.objectContaining({ path: "known.code-workspace", status: "M" }),
    ]));
  });

  it("names staged artefacts and force-added prose but keeps staged private files out", async () => {
    const { dir } = setup(TEAM);
    write(dir, ".gitignore", "report.md\n*.pyc\n.env\n");
    write(dir, "report.md", "manual");
    write(dir, "foo.pyc", "artifact");
    write(dir, ".env", "private");
    sh(dir, ["add", "-f", "report.md", "foo.pyc", ".env"]);
    const before = sh(dir, ["diff", "--cached", "--name-status"]);
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--preview"], ctx)).toBe(0);
    const result = lines.join("\n");
    expect(result).toContain("A report.md");
    expect(result).toContain("A foo.pyc");
    expect(result).not.toMatch(/\.env|private/);
    expect(result).toContain("Partial list");
    expect(sh(dir, ["diff", "--cached", "--name-status"])).toBe(before);
  });

  it("distinguishes unchanged and modified files removed from the index but still present", async () => {
    const { dir } = setup(TEAM);
    write(dir, "demo.py", "def old(): pass\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "demo"]);
    sh(dir, ["rm", "--cached", "demo.py"]);
    const before = sh(dir, ["status", "--porcelain"]);
    const first = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--preview", "--json"], first.ctx)).toBe(0);
    expect(JSON.parse(first.lines[0]).files).toBe(0);
    write(dir, "demo.py", "def replacement(): pass\n");
    const second = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--preview"], second.ctx)).toBe(0);
    expect(second.lines.join("\n")).toContain("M demo.py +replacement, -old");
    expect(second.lines.join("\n")).toContain("Partial list");
    expect(sh(dir, ["status", "--porcelain"])).toBe(before);
  });

  it("does not journal or suggest a new chat for a preview, and never fans out a local preview", async () => {
    const { dir } = setup(TEAM);
    for (const extra of [[], ["--json"], ["--all-repos"]]) {
      const fixture = ctxFor(dir, fakeFetch([]).fn);
      expect(isJournaled("commit", ["--preview", ...extra])).toBe(false);
      expect(isNaturalPoint("commit", ["--preview", ...extra])).toBe(false);
      expect(await main(["commit", "--preview", ...extra], fixture.ctx)).toBe(extra.includes("--all-repos") ? 1 : 0);
      expect(existsSync(join(dir, ".git/dpek/journal.md"))).toBe(false);
    }
    for (const args of [["--body-file", "proof.md"], ["--body-file=proof.md"]]) {
      const fixture = ctxFor(dir, fakeFetch([]).fn);
      expect(await main(["commit", "--pr", "--all-repos", ...args], fixture.ctx)).toBe(1);
      expect(fixture.errs.join(" ")).toContain("per repository");
    }
  });

  it("bounds large previews and rejects write options", async () => {
    const { dir } = setup(TEAM);
    for (let i = 0; i < 20; i++) write(dir, `src/${i}.py`, "def addition(): pass\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--preview", "--json"], ctx)).toBe(0);
    const preview = JSON.parse(lines[0]);
    expect(preview).toMatchObject({ files: 20, limited: true });
    expect(preview.changes).toHaveLength(12);
    const before = sh(dir, ["status", "--porcelain"]);
    for (const extra of [["--push"], ["--subject", "something"], ["--pr"], ["--no-verify"]]) {
      const fixture = ctxFor(dir, fakeFetch([]).fn);
      expect(await main(["commit", "--preview", ...extra], fixture.ctx)).toBe(1);
      expect(fixture.errs.join(" ")).toContain("--preview accepts only");
    }
    expect(sh(dir, ["status", "--porcelain"])).toBe(before);
  });
});

describe("dpek commit", () => {
  it("does not stage build output (__pycache__, .pyc) in a repository without .gitignore, and status ignores it too", async () => {
    const { dir } = setup(TEAM);
    write(dir, "bench/a.py", "x = 1\n");
    write(dir, "bench/__pycache__/a.cpython-312.pyc", "bin\n");
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "feat", "--subject", "iets"], ctx)).toBe(0);
    const files = sh(dir, ["show", "--name-only", "--format=", "HEAD"]);
    expect(files).toContain("bench/a.py");
    expect(files).not.toContain("pycache");
    expect(hasWorkToCommit(dir)).toBe(false);
    write(dir, "bench/new.py", "y = 2\n");
    expect(hasWorkToCommit(dir)).toBe(true);
  });

  it("keeps dpek's own files (set, board, handover, workspace of the set) out of the commit and its scope; a tracked workspace still commits", async () => {
    const { dir } = setup(TEAM);
    write(dir, "team.code-workspace", "{}\n");
    sh(dir, ["add", "team.code-workspace"]);
    sh(dir, ["commit", "-m", "chore: workspace"]);
    write(dir, "team.code-workspace", '{ "folders": [] }\n');
    write(dir, ".dpek-set.json", "{}\n");
    write(dir, ".dpek-handoff-77.md", "x\n");
    write(dir, ".dpek-jobs-77/T1.json", "{}\n");
    write(dir, ".dpek-jobs-77/T2.json", "{}\n");
    write(dir, "story-77.code-workspace", "{}\n");
    write(dir, "src/a.py", "x = 1\n");
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "feat", "--subject", "iets"], ctx)).toBe(0);
    expect(sh(dir, ["log", "-1", "--format=%s"])).toBe("feat(src): iets (AB#77)");
    const files = sh(dir, ["show", "--name-only", "--format=", "HEAD"]).split("\n").filter(Boolean).sort();
    expect(files).toEqual(["src/a.py", "team.code-workspace"]);
    // git itself ignores them too (info/exclude, no global gitignore needed), so a plain git status stays clean
    expect(sh(dir, ["status", "--porcelain"])).toBe("");
    expect(hasWorkToCommit(dir)).toBe(false);
  });

  it("stages everything, builds the message from team.yaml and the branch, and does not push without --push", async () => {
    const { dir, bare } = setup(TEAM);
    write(dir, "bench/a.py", "x = 1\n");
    write(dir, "README.md", "changed\n");
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "feat", "--subject", "toon het totaal van een order"], ctx)).toBe(0);
    expect(errs).toEqual([]);
    expect(sh(dir, ["log", "-1", "--format=%s"])).toBe("feat(bench): toon het totaal van een order (AB#77)");
    expect(sh(dir, ["status", "--porcelain"])).toBe("");
    expect(sh(bare, ["branch", "--list", "feature/77-export"])).toBe("");
    expect(lines[0]).toContain("committed");
  });

  it("pushes with --push", async () => {
    const { dir, bare } = setup(TEAM);
    write(dir, "src/a.py", "x = 1\n");
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "fix", "--subject", "herstel", "--push"], ctx)).toBe(0);
    expect(sh(bare, ["rev-parse", "feature/77-export"])).toBe(sh(dir, ["rev-parse", "HEAD"]));
  });

  it("--push alone pushes the commits that are there (the next step dpek status names); with open changes it asks for the message", async () => {
    const { dir, bare } = setup(TEAM);
    write(dir, "src/a.py", "x = 1\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "feat(src): a (AB#77)"]);
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--push"], ctx)).toBe(0);
    expect(lines[0]).toMatch(/^pushed \w+ on feature\/77-export \(nothing new to commit\)$/);
    expect(sh(bare, ["rev-parse", "feature/77-export"])).toBe(sh(dir, ["rev-parse", "HEAD"]));
    write(dir, "src/a.py", "x = 2\n");
    expect(await main(["commit", "--push"], ctx)).toBe(1);
    expect(errs.join("\n")).toMatch(/--subject "<what changed>" is required/);
    expect(sh(dir, ["log", "-1", "--format=%s"])).toBe("feat(src): a (AB#77)");
    // asked before anything is staged: the index is as it was
    expect(sh(dir, ["diff", "--cached", "--name-only"])).toBe("");
  });

  it("rejects an unknown type, a missing type, nothing to commit and a protected branch", async () => {
    const { dir } = setup(TEAM);
    write(dir, "a.py", "1\n");
    const { ctx, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "wip", "--subject", "x"], ctx)).toBe(1);
    expect(errs.join("\n")).toMatch(/must be one of: feat, fix, docs/);
    expect(await main(["commit", "--subject", "x"], ctx)).toBe(1);
    expect(errs.join("\n")).toMatch(/--type is required/);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "chore: eerst"]);
    expect(await main(["commit", "--type", "feat", "--subject", "x"], ctx)).toBe(1);
    expect(errs.join("\n")).toMatch(/nothing to commit/);
    sh(dir, ["checkout", "main"]);
    write(dir, "b.py", "1\n");
    expect(await main(["commit", "--type", "feat", "--subject", "x"], ctx)).toBe(1);
    expect(errs.join("\n")).toMatch(/protected branch/);
  });

  it("works without a commits block: subject plus the story link", async () => {
    const { dir } = setup("branches:\n  protected: [main]\n");
    write(dir, "a.py", "1\n");
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--subject", "iets"], ctx)).toBe(0);
    expect(sh(dir, ["log", "-1", "--format=%s"])).toBe("iets (AB#77)");
  });
});

describe("dpek commit and the repository's git hooks", () => {
  // git only runs executable hooks (the mode matters on Linux)
  const hook = (dir: string, name: string, body: string) => {
    write(dir, `.git/hooks/${name}`, `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, ".git", "hooks", name), 0o755);
  };


  it("says which hooks run before them and how long they took after (live: a pre-commit running the full suite)", async () => {
    const { dir } = setup(TEAM);
    hook(dir, "pre-commit", "exit 0");
    write(dir, ".git/hooks/pre-push.sample", "#!/bin/sh\nexit 1\n");
    write(dir, "src/a.py", "x = 1\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "feat", "--subject", "a"], ctx)).toBe(0);
    expect(lines[0]).toMatch(/^git hooks running: pre-commit \(/);
    expect(lines[0]).not.toContain("pre-push");
    expect(lines[1]).toMatch(/^committed \w+ on feature\/77-export: feat\(src\): a \(AB#77\) \(commit hooks took \d+\.\d s\)\nfiles \(1\): src\/a\.py \(new\)$/);
  });

  it("prints nothing about hooks when the repository has none", async () => {
    const { dir } = setup(TEAM);
    write(dir, "src/a.py", "x = 1\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    await main(["commit", "--type", "feat", "--subject", "a"], ctx);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("hooks");
  });

  it("a failing hook stops the commit with git's message; --no-verify skips it and says so", async () => {
    const { dir } = setup(TEAM);
    hook(dir, "pre-commit", "echo tests failed >&2\nexit 1");
    write(dir, "src/a.py", "x = 1\n");
    const a = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "feat", "--subject", "a"], a.ctx)).toBe(1);
    expect(a.errs.join("\n")).toContain("failed");
    const b = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "feat", "--subject", "a", "--no-verify"], b.ctx)).toBe(0);
    expect(b.lines.join("\n")).not.toContain("git hooks running");
    expect(b.lines.join("\n")).toContain("(all hooks skipped with --no-verify: tell the user; only theirs to ask for)");
  });

  it("names the pre-push hook before the push and skips it with --no-verify", async () => {
    const { dir } = setup(TEAM);
    hook(dir, "pre-push", "exit 1");
    write(dir, "src/a.py", "x = 1\n");
    const a = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "feat", "--subject", "a", "--push"], a.ctx)).toBe(1);
    expect(a.lines.join("\n")).toContain("git hooks running on push: pre-push");
    write(dir, "src/b.py", "y = 1\n");
    const b = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "feat", "--subject", "b", "--push", "--no-verify"], b.ctx)).toBe(0);
    expect(b.lines.join("\n")).toContain("and pushed");
  });

  it("--json carries hooks and timing", async () => {
    const { dir } = setup(TEAM);
    hook(dir, "commit-msg", "exit 0");
    write(dir, "src/a.py", "x = 1\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    await main(["commit", "--type", "feat", "--subject", "a", "--json"], ctx);
    const j = JSON.parse(lines[0]);
    expect(j.hooks).toEqual(["commit-msg"]);
    expect(typeof j.commitMs).toBe("number");
    expect(j.noVerify).toBe(false);
  });
});
