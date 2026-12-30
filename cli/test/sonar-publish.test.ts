import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { rememberPrTarget } from "../src/lib/prTarget.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";

const branch = "feature/report";
const teamPath = ".agents/skills/_shared/references/team.yaml";
const push = ["commit", "--type", "fix", "--subject", "report", "--push"];
const pr = ["commit", "--pr", "--subject", "report", "--draft"];
// A worktree can have CRLF even when the file in the commit and the original fixture use LF.
const checkReadme = String.raw`if (fs.readFileSync("README.md", "utf8").replace(/\r\n/g, "\n") !== "x\n") process.exit(1);`;
const clean = { secrets: { issues: [] }, agentic: { files: [{ path: "report.py", issues: [] }] } };
const issue = { ...clean, agentic: { files: [{ path: "report.py", issues: [{ ruleKey: "python:S1481", line: 2, message: "Unused variable" }] }] } };
const secret = { secrets: { issues: [{ file: "report.py", ruleKey: "secrets:S6706", description: "Private key", maskedSecret: "private-value" }] }, agentic: null };

// Only Sonar and the Azure API are simulated. The push goes to the test's own bare repository.
function setup(answer: unknown = clean, extra = "", script = "") {
  const { dir, bare } = makeRepo();
  const bin = tmp();
  const log = join(bin, "calls");
  const reply = join(bin, "reply");
  write(dir, teamPath, "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: staging\nsonar:\n  projectKey: test-org_report\n" + extra);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "team"]);
  sh(dir, ["push", "origin", "main", "main:staging"]);
  sh(dir, ["switch", "-c", branch]);
  write(dir, "report.py", "def report():\n    a = 1\n    return 2\n");
  const api = fakeFetch([
    { match: /build\/definitions/, respond: () => ({ body: { value: [{ id: 77, name: "test-project-robot" }] } }) },
    { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [] } }) },
    { method: "POST", match: /pullrequests\?/, respond: () => ({ body: { pullRequestId: 31 } }) },
    { method: "PATCH", match: /pullRequests\/31\/properties\?/, respond: () => ({ body: {} }) },
  ]);
  const { ctx, lines, errs } = ctxFor(dir, api.fn);
  ctx.env.DPEK_SONAR_CLI = join(bin, "sonar.js");
  ctx.env.PATH = process.env.PATH;
  writeFileSync(reply, JSON.stringify(answer));
  writeFileSync(ctx.env.DPEK_SONAR_CLI, `
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(log)}, args.join(" ") + "\\n");
    if (args.includes("--staged")) console.log(JSON.stringify(${JSON.stringify(clean)}));
    else {
      ${script}
      console.log(fs.readFileSync(${JSON.stringify(reply)}, "utf8"));
    }`);
  const refs = () => sh(bare, ["show-ref"]);
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  const run = (...args: string[]) => main(args, ctx, commands);
  return { dir, bare, ctx, lines, errs, refs, calls, run, reply, writes: () => api.calls.filter(c => c.method !== "GET") };
}

describe("Sonar before publication", () => {
  it.each([{ args: push }, { args: pr }])("blocks $args on code findings before publication, even from a subagent", async ({ args }) => {
    const t = setup(issue);
    t.ctx.env.DPEK_AGENT = "dpek-repo";
    const before = t.refs();
    expect(await t.run(...args, "--json"), t.errs.join("\n")).toBe(51);
    expect(t.errs.join("\n")).toContain("report.py:2: python:S1481: Unused variable");
    expect(t.refs()).toBe(before);
    expect(t.writes()).toEqual([]);
    expect(t.calls()).toEqual(["analyze --staged --format json", "analyze --base origin/staging -p test-org_report --format json"]);
  });

  it("checks a push-only retry again, including earlier commits, and never prints a secret value", async () => {
    const t = setup(secret);
    const before = t.refs();
    expect(await t.run(...push)).toBe(51);
    const head = sh(t.dir, ["rev-parse", "HEAD"]);
    expect(await t.run("commit", "--push")).toBe(51);
    expect(t.refs()).toBe(before);
    expect(t.errs.join("\n")).toContain("secrets:S6706");
    expect([...t.lines, ...t.errs].join("\n")).not.toContain("private-value");
    writeFileSync(t.reply, JSON.stringify(clean));
    expect(await t.run("commit", "--push")).toBe(0);
    expect(sh(t.bare, ["rev-parse", branch])).toBe(head);
    expect(t.calls().filter(c => c.includes("--base"))).toHaveLength(3);
  });

  it("rechecks a corrected PR request after a refusal and reuses only the successful publication scan", async () => {
    const t = setup(issue);
    const file = join(tmp(), "report.md");
    const args = [...pr, "--target", "main", "--body-file", file, "--json"];
    const refs = t.refs();
    const scan = "analyze --base origin/main -p test-org_report --format json";
    expect(await t.run(...args)).toBe(1);
    expect(t.errs.join("\n")).toContain("Write a regular file outside the repository first");
    expect(t.calls()).toEqual([]);
    expect(t.refs()).toBe(refs);
    expect(t.writes()).toEqual([]);

    writeFileSync(file, "## Tests\n\nInput: report(). Result: 2.\n");
    expect(await t.run(...args), t.errs.join("\n")).toBe(51);
    expect(t.errs.join("\n")).toMatch(/Not pushed: Sonar found.*origin\/main/);
    expect(t.calls()).toEqual(["analyze --staged --format json", scan]);
    expect(t.refs()).toBe(refs);
    expect(t.writes()).toEqual([]);
    const head = sh(t.dir, ["rev-parse", "HEAD"]);

    writeFileSync(t.reply, JSON.stringify(clean));
    expect(await t.run(...args), t.errs.join("\n")).toBe(0);
    expect(JSON.parse(t.lines.at(-1)!)).toMatchObject({ id: 31, target: "main" });
    expect(sh(t.bare, ["rev-parse", branch])).toBe(head);
    expect(t.calls()).toEqual(["analyze --staged --format json", scan, scan]);
    const writes = t.writes();
    expect(writes.map(w => w.method)).toEqual(["POST", "PATCH"]);
    expect(writes[0].url).toMatch(/\/pullrequests\?/i);
    expect(writes[0].body.description).toContain("Result: 2.");
    expect(writes[1].url).toMatch(/\/pullRequests\/31\/properties\?/);
    expect(writes[1].body).toEqual([{ op: "add", path: "/dpek.title", value: writes[0].body.title }]);
  });

  it("uses the chosen PR target once and respects team exceptions", async () => {
    const t = setup(issue, "  wontFix:\n    'python:S1481': intentional\n");
    expect(await t.run(...pr, "--target", "main", "--json"), t.errs.join("\n")).toBe(0);
    expect(JSON.parse(t.lines.join("\n"))).toMatchObject({ id: 31, target: "main" });
    expect(t.calls().filter(c => c.includes("--base"))).toEqual(["analyze --base origin/main -p test-org_report --format json"]);
  });

  it("uses the active PR target on a normal push, even with no staged secret check", async () => {
    const t = setup(issue, "  secretsOnCommit: false\n");
    rememberPrTarget(t.dir, branch, "main", 22);
    expect(await t.run(...push)).toBe(51);
    expect(t.calls()).toEqual(["analyze --base origin/main -p test-org_report --format json"]);
  });

  it("checks --only in the tested checkout before installing its commit on the user's branch", async () => {
    const python = process.platform === "win32" ? "python" : "python3";
    const t = setup(issue, `tests:\n  command: "${python} -B -m unittest -q {tests}"\n`,
      checkReadme + 'if (!fs.readFileSync("report.py", "utf8").includes("return 2")) process.exit(1);');
    write(t.dir, "tests/__init__.py", "");
    write(t.dir, "tests/test_report.py", "import unittest\nfrom report import report\nclass TestReport(unittest.TestCase):\n    def test_return(self): self.assertEqual(report(), 2)\n");
    sh(t.dir, ["add", "tests"]);
    sh(t.dir, ["commit", "-m", "add test"]);
    sh(t.dir, ["push", "origin", branch]);
    write(t.dir, "README.md", "other work\n");
    sh(t.dir, ["add", "README.md"]);
    const state = () => [sh(t.dir, ["rev-parse", "HEAD"]), sh(t.dir, ["ls-files", "--stage"]), t.refs()];
    const before = state();
    expect(await t.run(...push, "--only", "report.py"), t.errs.join("\n")).toBe(51);
    expect(state()).toEqual(before);
    expect(t.errs.join("\n")).toContain("python:S1481");
  });

  it.each([true, false])("checks a standalone PR before any write, already pushed = %s", async pushed => {
    const t = setup(issue);
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "report"]);
    if (pushed) sh(t.dir, ["push", "origin", branch]);
    const before = t.refs();
    expect(await t.run("pr", "create", "--target", "main", "--draft"), t.errs.join("\n")).toBe(51);
    expect(t.refs()).toBe(before);
    expect(t.writes()).toEqual([]);
    expect(t.calls()).toEqual(["analyze --base origin/main -p test-org_report --format json"]);
  });

  it("preserves the staged check on a local commit and leaves dry runs alone", async () => {
    const t = setup(issue);
    expect(await t.run(...push.slice(0, -1))).toBe(0);
    expect(await t.run("pr", "create", "--dry-run", "--target", "main")).toBe(0);
    expect(t.calls()).toEqual(["analyze --staged --format json"]);
    expect(t.writes()).toEqual([]);
  });

  it("reports unavailable code analysis without claiming success or breaking JSON", async () => {
    const t = setup({ ...clean, agentic: { globalError: { kind: "forbidden" } } });
    expect(await t.run(...push, "--json")).toBe(0);
    expect(JSON.parse(t.lines.join("\n")).pushed).toBe(true);
    expect(t.errs.join("\n")).toMatch(/Sonar.*code analysis.*plan.*dpek sonar issues/i);
    expect(t.errs.join("\n")).not.toMatch(/nothing found|passed/i);
  });

  it.each([
    ["no CLI", /not checked.*dpek sonar setup/],
    ["not signed in", /not checked.*sonar auth login/],
    ["invalid response", /not checked.*dpek doctor/],
    ["file failure", /incomplete.*dpek sonar check/],
  ] as const)("makes a missing analysis visible (%s), keeping details out of the PR", async (why, message) => {
    const t = setup({ ...clean, agentic: { ...clean.agentic, failures: [{ path: "other.py", message: "private-server-info" }] } }, "",
      why === "not signed in" ? 'console.error("Not authenticated. private-server-info"); process.exit(1);'
      : why === "invalid response" ? 'console.log("private-server-info"); process.exit(1);' : "");
    if (why === "no CLI") t.ctx.env.DPEK_SONAR_CLI = join(tmp(), "missing");
    expect(await t.run(...pr)).toBe(0);
    expect(t.errs.filter(l => l.includes("Sonar"))).toHaveLength(1);
    expect(t.errs.join("\n")).toMatch(message);
    expect(JSON.stringify(t.writes())).not.toMatch(/Sonar|private-server-info/);
    expect(t.errs.join("\n")).not.toContain("private-server-info");
  });

  it("stops on Sonar's findings exit even if the report cannot be parsed", async () => {
    const t = setup(clean, "", 'console.log("private-server-info"); process.exit(51);');
    const before = t.refs();
    expect(await t.run(...push)).toBe(51);
    expect(t.refs()).toBe(before);
    expect(t.errs.join("\n")).not.toContain("private-server-info");
  });

  it.each([
    { ...clean, agentic: { globalError: { message: "private-server-info" } } },
    { ...clean, agentic: { files: {} } },
    { ...clean, agentic: { ...clean.agentic, skipped: ["report.py"] } },
    { ...clean, agentic: { files: [{ path: "report.py", issues: [null] }] } },
    { ...clean, secrets: { issues: ["private-server-info"] } },
    { ...clean, secrets: null },
  ])("warns about an incomplete scan without relaying private diagnostics", async answer => {
    const t = setup(answer);
    expect(await t.run(...push), t.errs.join("\n")).toBe(0);
    expect(t.errs.join("\n")).toContain("incomplete analysis");
    expect(t.errs.join("\n")).not.toMatch(/private-server-info|no findings/);
  });

  it.each([
    { ...clean, agentic: { summary: { totalIssues: 1 }, files: [] } },
    { ...secret, agentic: { files: {} } },
  ])("does not waive missing findings or secrets even with a team exception", async answer => {
    const t = setup(answer, "  wontFix:\n    'secrets:S6706': ignored\n");
    const before = t.refs();
    expect(await t.run(...push), t.errs.join("\n")).toBe(51);
    expect(t.refs()).toBe(before);
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])("isolates untracked files even when hidden, tracked edits = %s, autocrlf = %s", async (tracked, crlf) => {
    const t = setup(issue, "", checkReadme + 'if (fs.existsSync("local.txt")) process.exit(1);');
    commitReport(t.dir);
    sh(t.dir, ["config", "core.autocrlf", String(crlf)]);
    sh(t.dir, ["config", "status.showUntrackedFiles", "no"]);
    write(t.dir, "local.txt", "untracked\n");
    if (tracked) {
      write(t.dir, "README.md", "staged\n");
      sh(t.dir, ["add", "README.md"]);
      write(t.dir, "README.md", "not staged\n");
    }
    const state = () => ["worktree list", "status --porcelain", "diff", "diff --cached"].map(cmd => sh(t.dir, cmd.split(" ")));
    const before = state();
    expect(await t.run("pr", "create", "--target", "main"), t.errs.join("\n")).toBe(51);
    expect(state()).toEqual(before);
    expect(readFileSync(join(t.dir, "local.txt"), "utf8")).toBe("untracked\n");
    expect(t.writes()).toEqual([]);
  });

  it("stops if HEAD changes during analysis", async () => {
    const t = setup(clean, "", 'require("node:child_process").execFileSync("git", ["update-ref", "HEAD", "HEAD^"]);');
    const before = t.refs();
    expect(await t.run(...push)).toBe(1);
    expect(t.errs.join("\n")).toMatch(/changed during the Sonar check/);
    expect(t.refs()).toBe(before);
  });

  it.each([true, false])("rechecks the PR when its target advances during the push, combined = %s", async combined => {
    const t = setup(clean);
    if (!combined) commitReport(t.dir);
    const hook = join(t.dir, ".git", "hooks", "pre-push");
    write(t.dir, ".git/hooks/pre-push", `#!/bin/sh
git update-ref refs/remotes/origin/staging HEAD
echo '${JSON.stringify(issue)}' > '${t.reply.replaceAll("\\", "/")}'
`);
    chmodSync(hook, 0o755);
    const args = combined ? pr : ["pr", "create", "--target", "staging", "--draft"];
    expect(await t.run(...args), t.errs.join("\n")).toBe(51);
    expect(t.calls().filter(c => c.includes("--base"))).toHaveLength(2);
    expect(t.errs.join("\n")).toMatch(/commits pushed.*Sonar found/i);
    expect(sh(t.bare, ["rev-parse", branch])).toBe(sh(t.dir, ["rev-parse", "HEAD"]));
    expect(t.writes()).toEqual([]);
  });

  it.each([["--skip-hooks", "sonar"], ["--no-verify"]])("respects an explicit %s on a combined command", async (...flags) => {
    const t = setup(issue);
    expect(await t.run(...pr, ...flags), t.errs.join("\n")).toBe(0);
    expect(t.calls()).toEqual([]);
  });
});

function commitReport(dir: string): string {
  sh(dir, ["add", "report.py"]);
  sh(dir, ["commit", "-m", "fix: report"]);
  return sh(dir, ["rev-parse", "HEAD"]);
}

describe("Sonar when an agent resumes story work", () => {
  const story = "feature/40-existing";
  const work = ["story", "start", "--id", "40", "--work", "--json"];
  const publish = [...work, "--branch", story];
  const scan = "analyze --base origin/staging -p test-org_report --format json";

  function localStory() {
    const t = setup(issue);
    sh(t.dir, ["switch", "-c", story]);
    const head = commitReport(t.dir);
    const api = fakeFetch(storyRoutes(40, { title: "Report", state: "Active" }));
    t.ctx.fetch = api.fn;
    t.ctx.env.DPEK_AGENT = "dpek-repo";
    return { ...t, head, writes: () => api.calls.filter(c => c.method !== "GET") };
  }

  it("keeps local work private and checks the named branch on every publication attempt", async () => {
    const t = localStory();
    const refs = t.refs();
    expect(await t.run(...work), t.errs.join("\n")).toBe(0);
    expect(JSON.parse(t.lines[0])).toMatchObject({ readOnly: true, repos: [{ branch: story, resumed: true, pushed: false }] });
    expect(t.calls()).toEqual([]);
    expect(t.refs()).toBe(refs);
    expect(t.writes()).toEqual([]);

    expect(await t.run(...publish), t.errs.join("\n")).toBe(51);
    expect(t.errs.join("\n")).toContain("python:S1481");
    expect(t.errs.join("\n")).not.toMatch(/--no-verify|--skip-hooks/);
    expect(t.calls()).toEqual([scan]);
    expect(t.refs()).toBe(refs);
    expect(t.writes()).toEqual([]);

    writeFileSync(t.reply, JSON.stringify(clean));
    expect(await t.run(...publish), t.errs.join("\n")).toBe(0);
    expect(JSON.parse(t.lines.at(-1)!).repos[0]).toMatchObject({ branch: story, pushed: true, linked: true });
    expect(t.calls()).toEqual([scan, scan]);
    expect(sh(t.bare, ["rev-parse", story])).toBe(t.head);
    expect(t.writes()).toHaveLength(1);
  });

  it("warns once when the CLI is missing and repairs a failed link without another scan or push", async () => {
    const t = localStory();
    const { fetch, env } = t.ctx;
    const cli = env.DPEK_SONAR_CLI;
    env.DPEK_SONAR_CLI = join(tmp(), "missing");
    t.ctx.fetch = fakeFetch([
      { method: "PATCH", match: /wit\/workitems\/40\?/, respond: () => ({ status: 400, body: { message: "link refused" } }) },
      ...storyRoutes(40, { title: "Report", state: "Active" }),
    ]).fn;
    expect(await t.run(...publish), t.errs.join("\n")).toBe(1);
    expect(JSON.parse(t.lines[0]).done.join("\n")).toContain("pushed");
    expect(t.errs.join("\n")).toMatch(/Sonar: not checked.*dpek sonar setup/);
    expect(t.errs.join("\n")).not.toMatch(/no findings|passed/i);
    expect(sh(t.bare, ["rev-parse", story])).toBe(t.head);

    t.ctx.fetch = fetch;
    env.DPEK_SONAR_CLI = cli;
    expect(await t.run(...work, "--verbose"), t.errs.join("\n")).toBe(0);
    expect(JSON.parse(t.lines.at(-1)!).repos[0]).toMatchObject({ branch: story, pushed: false, linked: true });
    expect(t.errs.filter(l => l.includes("Sonar:"))).toHaveLength(1);
    expect(t.errs.join("\n")).not.toContain("+ git push");
    expect(t.calls()).toEqual([]);
    expect(t.writes()).toHaveLength(1);
    expect(t.writes()[0].body[0].path).toBe("/relations/-");
    expect(sh(t.bare, ["rev-parse", story])).toBe(t.head);
  });
});

describe("Sonar on other dpek pushes", () => {
  it("reports each repository's result and stops only the affected push in a set", async () => {
    const t = setup(clean, "", `if (args.includes("test-org_b")) { fs.writeSync(1, JSON.stringify(${JSON.stringify(issue)})); process.exit(51); }`);
    const parent = newParent();
    const folder = join(parent, "worktrees", "story-5");
    const setBranch = "feature/5-report";
    const repos = ["a", "b"].map(key => {
      const name = "repo-" + key;
      const { dir, bare } = makeNamedRepo(parent, name);
      const path = join(folder, name);
      sh(dir, ["worktree", "add", "-b", setBranch, path]);
      write(path, teamPath, `sonar:\n  projectKey: test-org_${key}\n`);
      write(path, "report.py", "x = 0\n");
      return { name, source: dir, path, bare };
    });
    write(folder, ".dpek-set.json", JSON.stringify({ story: 5, branch: setBranch, repos }));
    t.ctx.cwd = repos[0].path;
    expect(await t.run(...push, "--all-repos")).toBe(1);
    expect(t.lines.join("\n")).toMatch(/repo-a: note: Sonar: no findings/);
    expect(t.lines.join("\n")).toMatch(/repo-b:[\s\S]*python:S1481/);
    expect(sh(repos[0].bare, ["branch", "--list"])).toContain(setBranch);
    expect(sh(repos[1].bare, ["branch", "--list"])).not.toContain(setBranch);
  });

  it.each([false, true])("only checks a story branch that publishes local work, reused = %s", async reused => {
    const t = setup(issue, "", 'if (!fs.existsSync("report.py")) process.exit(1);');
    const story = "feature/40-existing";
    if (reused) {
      commitReport(t.dir);
      sh(t.dir, ["branch", story]);
    }
    sh(t.dir, ["switch", "main"]);
    const api = fakeFetch(storyRoutes(40, { title: "Report" }));
    t.ctx.fetch = api.fn;
    const before = t.refs();
    const result = await t.run("story", "start", "--id", "40", "--branch", story);
    if (reused) {
      expect(result).not.toBe(0);
      expect(t.errs.join("\n")).toContain("python:S1481");
      expect(t.refs()).toBe(before);
      expect(sh(t.dir, ["branch", "--show-current"])).toBe("main");
    } else {
      expect(result, t.errs.join("\n")).toBe(0);
      expect(t.calls()).toEqual([]);
      expect(sh(t.bare, ["rev-parse", story])).toBe(sh(t.bare, ["rev-parse", "staging"]));
    }
  });

  it("checks the team pack before the init push", async () => {
    const t = setup(issue);
    commitReport(t.dir);
    sh(t.dir, ["switch", "main"]);
    const before = t.refs();
    expect(await t.run("init", "--language", "en", "--into-repo")).not.toBe(0);
    expect(t.errs.join("\n")).toContain("python:S1481");
    expect(t.refs()).toBe(before);
    expect(t.writes()).toEqual([]);
  });

  it("scans the actual release branch on a retry, including a manual fix made after picking", async () => {
    const t = setup(issue, "", 'if (!fs.existsSync("fix.py")) process.exit(1);');
    const head = commitReport(t.dir);
    sh(t.dir, ["switch", "-c", "release/t1", "origin/staging"]);
    sh(t.dir, ["cherry-pick", "-x", head]);
    write(t.dir, "fix.py", "x = 0\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "manual fix"]);
    sh(t.dir, ["push", "origin", "release/t1"]);
    sh(t.dir, ["switch", branch]);
    const plan = join(tmp(), "plan.yaml");
    writeFileSync(plan, `version: 1\nrepo: test-repo\nname: release/t1\ntargets: [staging]\nitems:\n  - {pr: 41, title: "fix: report", commit: ${head}}\n`);
    const before = t.refs();
    expect(await t.run("release", "run", "--plan-file", plan)).toBe(1);
    expect(t.errs.join("\n")).toContain("python:S1481");
    expect(t.refs()).toBe(before);
    expect(t.writes()).toEqual([]);
  });

  it.each([false, true])("restores a refused update without losing a concurrent push, rebase = %s", async rebase => {
    const t = rebase ? setup(clean, "", `require("node:child_process").execFileSync("git", ["push", "origin", "other:refs/heads/${branch}"]);`) : setup(issue);
    const head = commitReport(t.dir);
    sh(t.dir, ["push", "origin", branch]);
    sh(t.dir, ["switch", "-c", "other"]);
    write(t.dir, "other.txt", "other work\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "other"]);
    sh(t.dir, ["switch", "-c", "staging", "origin/staging"]);
    write(t.dir, "README.md", "updated\n");
    sh(t.dir, ["commit", "-am", "update"]);
    sh(t.dir, ["push", "origin", "staging"]);
    sh(t.dir, ["switch", branch]);
    const result = await t.run("branch", "update", "--target", "staging", ...(rebase ? ["--rebase"] : []));
    expect(result, t.errs.join("\n")).toBe(rebase ? 1 : 51);
    expect(sh(t.dir, ["rev-parse", "HEAD"])).toBe(head);
    expect(sh(t.bare, ["rev-parse", branch])).toBe(rebase ? sh(t.dir, ["rev-parse", "other"]) : head);
    expect(t.errs.join("\n")).toContain("local branch restored");
  });

  it.each(["cherry-pick", "release"])("stops a %s in the temporary checkout before its push and PR", async command => {
    const t = setup(issue);
    const head = commitReport(t.dir);
    const plan = join(tmp(), "plan.yaml");
    writeFileSync(plan, `version: 1\nrepo: test-repo\nname: release/t1\ntargets: [staging]\nitems:\n  - {pr: 41, title: "fix: report", commit: ${head}}\n`);
    const args = command === "release" ? ["run", "--plan-file", plan] : ["--from", head, "--to", "staging"];
    const before = t.refs();
    expect(await t.run(command, ...args)).toBe(1); // per-target reporting keeps the aggregate exit
    expect([...t.lines, ...t.errs].join("\n")).toContain("python:S1481");
    expect(t.calls()).toEqual(["analyze --base origin/staging -p test-org_report --format json"]);
    expect(t.refs()).toBe(before);
    expect(t.writes()).toEqual([]);
  });

  it.each([false, true])("protects the Robot push and never queues a build on refusal, feature already pushed = %s", async pushed => {
    const t = setup(issue, "robot:\n  pipeline: test-project-robot\n  integrationBranch: integration\n");
    commitReport(t.dir);
    sh(t.dir, ["push", "origin", "main:integration"]);
    if (pushed) sh(t.dir, ["push", "origin", branch]);
    const before = t.refs();
    expect(await t.run("robot", "run", "--no-wait"), t.errs.join("\n")).toBe(51);
    expect(t.calls()).toEqual([`analyze --base origin/${pushed ? "integration" : "staging"} -p test-org_report --format json`]);
    expect(t.refs()).toBe(before);
    expect(t.writes()).toEqual([]);
  });

  it.each(["port", "crossrepo"])("checks the destination project for %s", async command => {
    const t = setup(issue);
    const head = commitReport(t.dir);
    const other = makeRepo();
    write(other.dir, teamPath, "sonar:\n  projectKey: test-org_other\n");
    sh(other.dir, ["add", "."]);
    sh(other.dir, ["commit", "-m", "team"]);
    sh(other.dir, ["push", "origin", "main:integration"]);
    write(t.dir, teamPath, `repositories:\n  - name: test-other\n    path: ${JSON.stringify(other.dir)}\n`);
    const before = sh(other.bare, ["show-ref"]);
    const args = command === "port" ? ["--from", head, "--to-branch", "integration"]
      : ["test-resources", "--paths", "report.py", "--target", "integration"];
    expect(await t.run(command, ...args, "--from-repo", "test-repo", "--to-repo", "test-other")).not.toBe(0);
    expect([...t.lines, ...t.errs].join("\n")).toContain("python:S1481");
    expect(t.calls()).toEqual(["analyze --base origin/integration -p test-org_other --format json"]);
    expect(sh(other.bare, ["show-ref"])).toBe(before);
  });
});
