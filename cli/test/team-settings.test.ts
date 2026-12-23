import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import * as proc from "../src/lib/proc.js";
import { closestKey, explainOf, parseSchema, teamSchema } from "../src/lib/teamSchema.js";
import { validateTeamText } from "../src/lib/teamValidate.js";
import { fixLocalTeamTypo, repairTeamTypo } from "../src/lib/teamTypo.js";
import { display, flatten, teamShow } from "../src/lib/teamSettings.js";
import { parseTeamRepo, setTeamRepo, teamRepoFor, writeCopy } from "../src/lib/teamSource.js";
import { fillTitle } from "../src/lib/teamPreview.js";
import { branchTargetFor, loadTeam, TEAM_FILE, teamTargetFor, type TeamConfig } from "../src/lib/team.js";
import type { Ctx } from "../src/lib/context.js";
import { main } from "../src/router.js";
import { savedLine } from "../src/commands/team-settings.js";

const TEAM = `version: 1
language: nl
teamName: Synthetic Team
azureDevOps:
  organization: ferron-test
  project: test-project
repositories:
  - name: repo-a
    defaultTarget: main
    releaseBranches: ["release/*"]
  - name: repo-b
    defaultTarget: staging
pullRequest:
  template: .azuredevops/pull_request_template.md
  title: "{storyId}: {storyTitle}"
  emptySection: "n.v.t."
workItems:
  storyType: User Story
  states:
    active: Active
    finished: Done
branches:
  feature: "feature/{storyId}-{slug}"
  protected: [main, "release/*"]
cherryPick:
  groups:
    supported: ["release/1.2", "release/1.3"]
pipelines:
  - repository: repo-a
    name: repo-a-ci
    required: true
robot:
  pipeline: orders-robot
  targets:
    feature:
      branch: "feature/*"
      mergeMyBranchFirst: true
`;

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString();

function repo(dir: string, team?: string) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "feature/4711-x");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  if (team) {
    mkdirSync(join(dir, ".agents/skills/_shared/references"), { recursive: true });
    writeFileSync(join(dir, TEAM_FILE), team);
  }
  writeFileSync(join(dir, "a.txt"), "a");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "first");
}

const ctxAt = (cwd: string, env: NodeJS.ProcessEnv): Ctx => ({ cwd, env, fetch: (async () => { throw new Error("no network in tests"); }) as never, out: () => {}, err: () => {} });

describe("team schema", () => {
  it("reads explanations, required keys, lists and placeholders", () => {
    const s = teamSchema();
    expect(explainOf(s, "branches.feature")).toMatch(/pattern for feature branches/i);
    expect(explainOf(s, "repositories[0].defaultTarget")).toMatch(/branch a new PR targets/i);
    expect(explainOf(s, "robot.targets.feature.mergeMyBranchFirst")).toMatch(/^True: merge my current branch/);
    const top = s.children.map((c) => c.key);
    expect(top).toContain("teamName");
    expect(s.children.find((c) => c.key === "repositories")?.kind).toBe("objectList");
    expect(s.children.find((c) => c.key === "branches")!.children.find((c) => c.key === "protected")?.kind).toBe("list");
    expect(s.children.filter((c) => c.key === "pullRequest")).toHaveLength(1); // the second block is merged
    expect(s.children.find((c) => c.key === "pullRequest")!.children.map((c) => c.key)).toContain("afterCreate");
  });

  it("parses a small schema", () => {
    const s = parseSchema("a: 1   # integer, one (required)\nb:   # group (optional)\n  c: true  # flag (optional)\n  <name>: []  # any (optional)\n");
    expect(s.children.map((c) => [c.key, c.kind, c.required])).toEqual([
      ["a", "integer", true],
      ["b", "object", false],
    ]);
    expect(s.children[1].children.map((c) => [c.path, c.kind])).toEqual([
      ["b.c", "boolean"],
      ["b.*", "list"],
    ]);
  });

  it("finds the closest key for a typo only", () => {
    expect(closestKey("branchs", ["version", "branches", "robot"])).toBe("branches");
    expect(closestKey("zzzz", ["version", "branches"])).toBeUndefined();
  });
});

describe("branches.targets: the rule for a branch name", () => {
  const team = (targets: unknown) => ({ repositories: [{ name: "repo-a", defaultTarget: "main" }], branches: { targets } }) as TeamConfig;

  it("the first pattern that fits wins, in file order; * is any text, the rest is literal", () => {
    const t = team({ "feature/special-*": "develop", "feature/*": "staging", "hotfix/*": "main", "release/1.*": "release" });
    expect(branchTargetFor(t, "feature/12-x")).toEqual({ pattern: "feature/*", target: "staging" });
    expect(branchTargetFor(t, "feature/special-12")).toEqual({ pattern: "feature/special-*", target: "develop" });
    expect(branchTargetFor(t, "feature/team/12-x")?.target).toBe("staging"); // * also crosses a slash
    expect(branchTargetFor(t, "hotfix/7")?.target).toBe("main");
    expect(branchTargetFor(t, "release/1.2")?.target).toBe("release");
    expect(branchTargetFor(t, "release/1x2")).toBeUndefined(); // a dot is a dot
    expect(branchTargetFor(t, "my-feature/12")).toBeUndefined(); // the whole name must fit
    // the order of the file decides, not the most specific pattern
    expect(branchTargetFor(team({ "feature/*": "staging", "feature/special-*": "develop" }), "feature/special-12")?.target).toBe("staging");
  });

  it("the rule goes before defaultTarget; no rule that fits, or no usable rules, keeps defaultTarget", () => {
    expect(teamTargetFor(team({ "feature/*": "staging" }), "repo-a", "feature/1")).toBe("staging");
    expect(teamTargetFor(team({ "feature/*": "staging" }), "repo-a", "spike")).toBe("main");
    expect(teamTargetFor(team({ "feature/*": "staging" }), "repo-a")).toBe("main"); // the branch is not known
    expect(teamTargetFor(team(undefined), "repo-a", "feature/1")).toBe("main");
    expect(teamTargetFor(team(["feature/*"]), "repo-a", "feature/1")).toBe("main"); // a list is no rule
    expect(teamTargetFor(team({ "feature/*": ["staging"], "feature/1": "" }), "repo-a", "feature/1")).toBe("main"); // a rule without a branch name is skipped
    expect(teamTargetFor({ branches: { targets: { "feature/*": "staging" } } }, "repo-a", "spike")).toBeUndefined();
  });
});

describe("team validate", () => {
  it("accepts the team pack and the synthetic file", () => {
    expect(validateTeamText(TEAM).errors).toBe(0);
  });

  it("reports an unknown key with a rename fix, a wrong boolean with a fix, and a missing template as a warning", () => {
    const text = TEAM.replace("branches:\n", "branchs:\n").replace("mergeMyBranchFirst: true", "mergeMyBranchFirst: ja");
    const r = validateTeamText(text.replace("  storyType: User Story\n", "  storyType: User Story\n  templates:\n    Bug: .agents/skills/_shared/assets/bug-template.md\n"), {
      fileExists: (p) => !p.includes("bug-template"),
      packHas: () => true,
    });
    expect(r.ok).toBe(false);
    expect(r.errors).toBe(2);
    const unknown = r.problems.find((p) => p.code === "unknownKey")!;
    expect(unknown.message).toBe('Unknown key "branchs". Did you mean "branches"?');
    expect(unknown.line).toBe(text.split("\n").indexOf("branchs:") + 3);
    expect(unknown.fix?.replace).toMatchObject({ from: "branchs:", to: "branches:" });
    const bool = r.problems.find((p) => p.code === "type")!;
    expect(bool.message).toBe('mergeMyBranchFirst must be true or false, found "ja"');
    expect(bool.fix?.label).toBe("Use true");
    const warn = r.problems.find((p) => p.code === "missingFile")!;
    expect(warn.severity).toBe("warning");
    expect(warn.fix?.createFromPack).toContain("bug-template.md");
  });

  it("accepts branches.targets with any pattern as a key, and explains it from the schema", () => {
    const text = TEAM.replace("  protected: [main", '  targets:\n    "feature/*": staging\n    "hotfix/*": main\n  protected: [main');
    expect(validateTeamText(text).errors).toBe(0);
    expect(explainOf(teamSchema(), "branches.targets")).toMatch(/^Where a branch goes by its name/);
    expect(explainOf(teamSchema(), "branches.targets.feature/*")).toMatch(/^Branch-name pattern/);
    // a typo next to it is still found
    expect(validateTeamText(text.replace("  targets:", "  targetz:")).problems[0]).toMatchObject({ code: "unknownKey", closest: "targets" });
  });

  it("reports YAML syntax errors with a line", () => {
    const r = validateTeamText("version: 1\nbranches:\n  feature: [a\n");
    expect(r.ok).toBe(false);
    expect(r.problems[0].code).toBe("yaml");
    expect(r.problems[0].line).toBeGreaterThan(1);
  });

  it("dpek team validate exits 1 on errors and 0 on warnings only; --json exits 0 and says ok: false", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dpek-validate-"));
    const bad = join(dir, "bad team.yaml");
    writeFileSync(bad, "language: [nl\n");
    const run = async (argv: string[]) => {
      const out: string[] = [];
      const errs: string[] = [];
      const ctx: Ctx = { cwd: dir, env: { DPEK_HOME: join(dir, "home"), DPEK_CONFIG_HOME: join(dir, "config"), DPEK_REPEAT_FILE: join(dir, "repeat.json") }, fetch: fetch, out: (l) => out.push(l), err: (l) => errs.push(l) };
      return { code: await main(argv, ctx), out, errs };
    };
    const exitCodeBefore = process.exitCode;
    const text = await run(["team", "validate", "--file", bad]);
    expect(text.code).toBe(1);
    expect(text.out.join("\n")).toMatch(/bad team\.yaml:\d+:\d+ error: /);
    expect(text.out.at(-1)).toMatch(/^1 error\(s\), 0 warning\(s\); fix the errors before saving$/);
    expect(text.errs).toEqual([`dpek: 1 error(s) in ${bad} (listed above): fix them, then run dpek team validate again`]);
    // the exit code comes from main(), never from a process-wide value another answer could overwrite
    expect(process.exitCode).toBe(exitCodeBefore);
    const json = await run(["team", "validate", "--file", bad, "--json"]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out.join("\n"))).toMatchObject({ ok: false, errors: 1 });
    expect(json.errs).toEqual([]);
    const warn = join(dir, "warn.yaml");
    writeFileSync(warn, "language: nl\n"); // required keys are missing: warnings, an older file still works
    const warned = await run(["team", "validate", "--file", warn]);
    expect(warned.out.at(-1)).toMatch(/^0 error\(s\), [1-9]\d* warning\(s\)$/);
    expect(warned.code).toBe(0);
    const good = join(dir, "good.yaml");
    writeFileSync(good, TEAM);
    expect((await run(["team", "validate", "--file", good])).code).toBe(0);
    // the same errors again: said as the same findings of a check, not as a team.yaml block to fill or go on without
    const again = await run(["team", "validate", "--file", bad]);
    expect(again.errs).toHaveLength(1);
    expect(again.errs[0]).toMatch(/\(listed above\): fix them, then run dpek team validate again \(the same answer 2x since \d\d:\d\d: change the cause first\)$/);
    // another error in the same file is a new answer
    writeFileSync(bad, "languag: nl\n");
    expect((await run(["team", "validate", "--file", bad])).errs).toEqual([`dpek: 1 error(s) in ${bad} (listed above): fix them, then run dpek team validate again`]);
  });
});

describe("team validate --fix-typos", () => {
  // One top-level typo. No other setting may change.
  const correct = `version: 1
language: nl
repositories:
- name: test-project
  defaultTarget: bench-base
commits:
  format: '{type}({scope}): {subject} (AB#{storyId})'
  types:
  - feat
  - fix
branches:
  feature: feature/{storyId}-{slug}
  protected:
  - bench-base
  - main
`;
  const bad = correct.replace("\nbranches:", "\nbranchs:");
  const setup = (text?: string) => {
    const dir = mkdtempSync(join(tmpdir(), "dpek-fix-typo-"));
    repo(dir, text);
    const file = join(dir, TEAM_FILE);
    const env = { DPEK_HOME: join(dir, "home"), DPEK_CONFIG_HOME: join(dir, "config"), DPEK_REPEAT_FILE: join(dir, "repeat.json") };
    const run = async (args: string[]) => {
      const out: string[] = [], errs: string[] = [];
      const ctx = { ...ctxAt(dir, env), out: (l: string) => out.push(l), err: (l: string) => errs.push(l) };
      return { code: await main(["team", "validate", ...args], ctx), out, errs };
    };
    return { dir, file, env, run };
  };

  it("only repairs the explicit key, keeps the full benchmark file, and returns a fresh validation", async () => {
    const w = setup(bad);
    expect((await w.run([])).code).toBe(1);
    expect(readFileSync(w.file, "utf8")).toBe(bad);
    const preview = await w.run(["--fix-typos", "--dry-run", "--json"]);
    expect(preview.code).toBe(0);
    expect(JSON.parse(preview.out.at(-1)!)).toMatchObject({ ok: true, errors: 0, fixed: false, dryRun: true, rename: { from: "branchs", to: "branches" } });
    expect(readFileSync(w.file, "utf8")).toBe(bad);
    const done = await w.run(["--fix-typos"]);
    expect(done.code, done.errs.join("\n")).toBe(0);
    expect(done.out.join("\n")).toContain('Renamed "branchs" -> "branches"');
    expect(done.out.at(-1)).toMatch(/^0 error\(s\), /);
    expect(readFileSync(w.file, "utf8")).toBe(correct);
    expect(git(w.dir, "diff", "--name-only").trim()).toBe(TEAM_FILE);
    expect((await w.run([])).code).toBe(0);
    const again = await w.run(["--fix-typos", "--json"]);
    expect(JSON.parse(again.out[0])).toMatchObject({ ok: true, fixed: false });
    expect(readFileSync(w.file, "utf8")).toBe(correct);
    expect(readdirSync(join(w.dir, ".agents/skills/_shared/references"))).toEqual(["team.yaml"]);
  });

  it("preserves comments, order, flow style, quoted keys, BOM and CRLF, and can correct a swapped pair of letters", async () => {
    const text = "\uFEFF# comment branchs: not a key\r\nversion: 1\r\nlanguage: nl\r\nbranches: { 'protetced': [main, 'release/*'], feature: 'feature/{storyId}-{slug}' } # note\r\n";
    const w = setup(text);
    const result = await w.run(["--fix-typos", "--file", w.file]);
    expect(result.code, result.errs.join("\n")).toBe(0);
    expect(readFileSync(w.file, "utf8")).toBe(text.replace("'protetced'", "'protected'"));
  });

  it.each([
    { name: "duplicate target", text: bad + "\nbranches: {}\n" },
    { name: "duplicate YAML key", text: bad + "\nbranchs: {}\n" },
    { name: "multiple typos", text: bad.replace("language:", "languag:") },
    { name: "not a key typo", text: correct.replace("version: 1", "version: one") },
    { name: "not a one-edit suggestion", text: bad.replace("branchs:", "bran:") },
    { name: "wrong shape of proposed key", text: "version: 1\nbranchs: main\n" },
    { name: "wrong shape in a child", text: "version: 1\nbranchs:\n  protected: main\n" },
    ...["[123]", "[null]", "[true]", "[{name: main}]", "[' ']", "[main, 123]", "['main ']", "[]"].map((list) => ({
      name: `invalid or empty protected branch list ${list}`, text: `version: 1\nbranchs:\n  protected: ${list}\n`,
    })),
    { name: "another setting has wrong shape", text: bad.replace("language: nl", "language: [nl]") },
    { name: "YAML alias", text: "version: 1\nbranchs: &rules { protected: [main] }\nrepositories: *rules\n" },
    { name: "invalid YAML", text: "version: 1\nbranchs: [main\n" },
  ])("refuses $name and leaves the file bytewise unchanged", async ({ text }) => {
    const w = setup(text);
    const result = await w.run(["--fix-typos"]);
    expect(result.code).toBe(1);
    expect(result.errs.join("\n")).toContain("nothing written");
    expect(readFileSync(w.file, "utf8")).toBe(text);
    expect(git(w.dir, "diff", "--name-only")).toBe("");
  });

  it("keeps all settings in the larger existing fixture and fixes a typo inside a list item", () => {
    const text = TEAM.replace("branches:", "branchs:");
    expect(repairTeamTypo(text).text).toBe(TEAM);
    const nested = TEAM.replace("    defaultTarget: main", "    defaultTargt: main");
    expect(repairTeamTypo(nested).text).toBe(TEAM);
  });

  it("refuses a concurrent change during validation and keeps that writer's file", () => {
    const text = bad + "pullRequest:\n  template: .azuredevops/pull_request_template.md\n";
    const w = setup(text);
    const changed = text + "# changed by another writer\n";
    let edited = false;
    const fileExists = () => {
      if (!edited) writeFileSync(w.file, changed);
      edited = true;
      return true;
    };
    expect(() => fixLocalTeamTypo(w.dir, w.dir, undefined, false, { fileExists })).toThrow("changed since it was read");
    expect(readFileSync(w.file, "utf8")).toBe(changed);
    expect(readdirSync(join(w.dir, ".agents/skills/_shared/references"))).toEqual(["team.yaml"]);
  });

  it("does not choose between equally plausible schema keys", () => {
    const schema = parseSchema("cat: value\ncut: value\n");
    expect(() => repairTeamTypo("cot: value\n", { schema })).toThrow("no unique safe rename");
  });

  it("refuses a shared team source or an explicitly named file outside this repository's own team.yaml", async () => {
    const w = setup();
    setTeamRepo(w.env, parseTeamRepo("other-project/team"));
    const absent = await w.run(["--fix-typos"]);
    expect(absent.code).toBe(1);
    expect(absent.errs.join("\n")).toContain("no own team.yaml");
    expect(existsSync(w.file)).toBe(false);
    const other = join(w.dir, "other.yaml");
    writeFileSync(other, bad);
    const denied = await w.run(["--fix-typos", "--file", other]);
    expect(denied.code).toBe(1);
    expect(readFileSync(other, "utf8")).toBe(bad);
  });

  it.skipIf(process.platform === "win32")("refuses symlinked and hardlinked files, and read-only files", async () => {
    const w = setup(bad);
    const other = join(w.dir, "other.yaml");
    renameSync(w.file, other);
    symlinkSync(other, w.file);
    expect((await w.run(["--fix-typos"])).code).toBe(1);
    expect(readFileSync(other, "utf8")).toBe(bad);
    unlinkSync(w.file);
    linkSync(other, w.file);
    expect((await w.run(["--fix-typos"])).code).toBe(1);
    expect(readFileSync(other, "utf8")).toBe(bad);
    unlinkSync(other);
    chmodSync(w.file, 0o400);
    expect((await w.run(["--fix-typos"])).code).toBe(1);
    expect(readFileSync(w.file, "utf8")).toBe(bad);
    expect(statSync(w.file).mode & 0o777).toBe(0o400);
    chmodSync(w.file, 0o600);
    expect((await w.run(["--fix-typos"])).code).toBe(0);
    expect(statSync(w.file).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform !== "linux" || !existsSync("/usr/bin/python3"))("keeps extended attributes on a repaired local file", async () => {
    const w = setup(bad);
    const python = (code: string) => execFileSync("/usr/bin/python3", ["-c", code, w.file], { encoding: "utf8" }).trim();
    python("import os,sys; os.setxattr(sys.argv[1], 'user.dpek_test', b'preserve this synthetic attribute')");
    const before = python("import os,sys; print(os.getxattr(sys.argv[1], 'user.dpek_test').hex())");
    expect((await w.run(["--fix-typos"])).code).toBe(0);
    expect(readFileSync(w.file, "utf8")).toBe(correct);
    expect(python("import os,sys; print(os.getxattr(sys.argv[1], 'user.dpek_test').hex())")).toBe(before);
  });

  it.skipIf(process.platform !== "linux" || !existsSync("/usr/bin/setfacl") || !existsSync("/usr/bin/getfacl"))("keeps a named-user POSIX ACL on the repaired file", async () => {
    const w = setup(bad);
    execFileSync("/usr/bin/setfacl", ["-m", "u:424242:r--", w.file]);
    const acl = () => execFileSync("/usr/bin/getfacl", ["-cpn", w.file], { encoding: "utf8" });
    const before = acl();
    expect(before).toContain("user:424242:r--");
    const result = await w.run(["--fix-typos"]);
    expect(result.code, result.errs.join("\n")).toBe(0);
    expect(readFileSync(w.file, "utf8")).toBe(correct);
    expect(acl()).toBe(before);
  });

  it.skipIf(process.platform !== "linux")("refuses a failed metadata copy and keeps the original file and cleanup guarantees", () => {
    const w = setup(bad);
    const original = proc.spawnSync;
    const failure = vi.spyOn(proc, "spawnSync").mockImplementation((...args: any[]) => {
      if (args[0] === "/usr/bin/cp" || args[0] === "/bin/cp") {
        expect(statSync(args[1].at(-1)).mode & 0o777).toBe(0o600);
        return { status: 1, signal: null, pid: 0, stdout: "", stderr: "synthetic metadata copy failure", output: [] } as any;
      }
      return (original as any)(...args);
    });
    try {
      expect(() => fixLocalTeamTypo(w.dir, w.dir, undefined, true)).not.toThrow();
      expect(failure).not.toHaveBeenCalled();
      expect(() => fixLocalTeamTypo(w.dir, w.dir, undefined, false)).toThrow("could not preserve file permissions");
      expect(readFileSync(w.file, "utf8")).toBe(bad);
      expect(readdirSync(join(w.dir, ".agents/skills/_shared/references"))).toEqual(["team.yaml"]);
    } finally { failure.mockRestore(); }
  });

  for (const protectedAcl of [false, true]) it.skipIf(process.platform !== "win32")(`keeps an ${protectedAcl ? "explicit" : "inherited"} Windows ACL on the repaired file`, async () => {
    const w = setup(bad);
    const system = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
    const ps = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const run = (script: string) => execFileSync(ps, ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop';" + script], {
      encoding: "utf8", env: { ...process.env, DPEK_TEST_FILE: w.file }, windowsHide: true,
    }).trim();
    if (protectedAcl) run("$acl=[System.IO.File]::GetAccessControl($env:DPEK_TEST_FILE); $acl.SetAccessRuleProtection($true,$true); [System.IO.File]::SetAccessControl($env:DPEK_TEST_FILE,$acl)");
    expect(run("[System.IO.File]::GetAccessControl($env:DPEK_TEST_FILE).AreAccessRulesProtected")).toBe(protectedAcl ? "True" : "False");
    const acl = () => run("$sections=[System.Security.AccessControl.AccessControlSections]::Access -bor [System.Security.AccessControl.AccessControlSections]::Owner -bor [System.Security.AccessControl.AccessControlSections]::Group; [System.IO.File]::GetAccessControl($env:DPEK_TEST_FILE).GetSecurityDescriptorSddlForm($sections)");
    const before = acl();
    const streams = [
      { name: "dpek-synthetic", bytes: Buffer.from("Keep this alternate data stream") },
      { name: "dpek-é", bytes: Buffer.from([0, 0xff, 0x80, 0x0a, 0x0d, 0]) },
      { name: "dpek-empty", bytes: Buffer.alloc(0) },
    ];
    for (const stream of streams) writeFileSync(`${w.file}:${stream.name}`, stream.bytes);
    if (!protectedAcl) run("[System.IO.File]::SetAttributes($env:DPEK_TEST_FILE,([System.IO.File]::GetAttributes($env:DPEK_TEST_FILE) -bor [System.IO.FileAttributes]::Hidden))");
    const otherMetadata = () => run("[int][System.IO.File]::GetAttributes($env:DPEK_TEST_FILE); [string]([System.IO.File]::GetCreationTimeUtc($env:DPEK_TEST_FILE).Ticks)");
    const metadataBefore = otherMetadata();
    const result = await w.run(["--fix-typos"]);
    expect(result.code, result.errs.join("\n")).toBe(0);
    expect(readFileSync(w.file, "utf8")).toBe(correct);
    expect(acl()).toBe(before);
    expect(otherMetadata()).toBe(metadataBefore);
    expect(run("[System.IO.File]::GetAccessControl($env:DPEK_TEST_FILE).AreAccessRulesProtected")).toBe(protectedAcl ? "True" : "False");
    for (const stream of streams) expect(readFileSync(`${w.file}:${stream.name}`)).toEqual(stream.bytes);
    expect(readdirSync(join(w.dir, ".agents/skills/_shared/references"))).toEqual(["team.yaml"]);
  });

  it.skipIf(process.platform === "win32")("refuses a symlink in a parent directory", async () => {
    const w = setup(bad);
    const refs = join(w.dir, ".agents/skills/_shared/references");
    const moved = join(w.dir, "other-refs");
    renameSync(refs, moved);
    symlinkSync(moved, refs, "dir");
    expect((await w.run(["--fix-typos"])).code).toBe(1);
    expect(readFileSync(join(moved, "team.yaml"), "utf8")).toBe(bad);
  });
});

describe("team show", () => {
  it("formats values like the page", () => {
    expect(display(["main", "release/*"])).toBe("[main, release/*]");
    expect(display({ supported: ["a", "b"] })).toBe("supported (2)");
    expect(display({ active: "Active", finished: "Done" })).toBe("Active, Done");
    expect(display([{ repository: "r", name: "r-ci", required: true }], "pipelines")).toBe("r-ci, required");
    expect(display({ "feature/*": "staging", "hotfix/*": "main" }, "branches.targets")).toBe("feature/* -> staging, hotfix/* -> main");
  });

  it("flattens per repository with the repository's own values marked", async () => {
    const rows = flatten((await import("yaml")).parse(TEAM), teamSchema(), "repo-a");
    const by = (k: string) => rows.find((r) => r.key === k);
    expect(by("defaultTarget")).toMatchObject({ display: "main", repo: "repo-a", group: "branches" });
    expect(by("pipelines")).toMatchObject({ display: "repo-a-ci, required", repo: "repo-a", group: "pullRequests" });
    expect(by("cherryPick.groups")?.display).toBe("supported (2)");
    expect(by("workItems.states")?.display).toBe("Active, Done");
    expect(by("robot.targets.feature")?.display).toBe("feature/*, mergeMyBranchFirst");
    expect(by("pullRequest.template")).toBeUndefined(); // in the Templates card
    expect(rows.findIndex((r) => r.key === "branches.feature")).toBeLessThan(rows.findIndex((r) => r.key === "defaultTarget"));
  });

  it("reads a set: team repository copy, own files, overrides, templates, where it looked", async () => {
    const base = mkdtempSync(join(tmpdir(), "dpek-teamshow-"));
    const env = { DPEK_CONFIG_HOME: join(base, "cfg") } as NodeJS.ProcessEnv;
    const set = join(base, "set");
    repo(join(set, "repo-a"), TEAM);
    repo(join(set, "repo-b"), TEAM);
    repo(join(set, "repo-c"));
    writeFileSync(
      join(set, ".dpek-set.json"),
      JSON.stringify({ story: 4711, branch: "feature/4711-x", storyTitle: "Orderexport", repos: ["repo-a", "repo-b", "repo-c"].map((n) => ({ name: n, source: join(set, n), path: join(set, n) })) }),
    );
    const ctx = ctxAt(join(set, "repo-a"), env);

    const none = await teamShow(ctx, {});
    expect(none.source.kind).toBe("repo");
    expect(none.looked[1].note).toBe("no team repository is set for #4711");
    expect(none.views["repo-c"]).toEqual([]);

    setTeamRepo(env, { project: "orders", repo: "team-config" }, set);
    const read = async () => ({ content: TEAM, commit: "a41f90c0000000000000000000000000000000ff", date: "2026-11-25T10:00:00Z", branch: "main", path: TEAM_FILE, readAt: "2026-11-27T14:21:00Z", files: { ".azuredevops/pull_request_template.md": true, ".agents/skills/_shared/assets/story-template.md": true } });
    const page = await teamShow(ctx, { read, repo: "repo-a" });
    expect(page.scope).toMatchObject({ kind: "set", story: 4711, current: "repo-a", title: "Orderexport" });
    expect(page.source).toMatchObject({ kind: "teamRepo", team: "Synthetic Team", label: "team-config", branch: "main", short: "a41f90c", schema: 1 });
    expect(page.repos.map((r) => [r.name, r.uses, r.teamFile.sameAsSource])).toEqual([
      ["repo-a", "own", true],
      ["repo-b", "own", true],
      ["repo-c", "teamRepo", undefined],
    ]);
    expect(page.overrides.map((o) => o.key)).toEqual(expect.arrayContaining(["defaultTarget", "releaseBranches", "pipelines"]));
    expect(page.overrides.find((o) => o.key === "defaultTarget")!.values).toEqual([
      { repo: "repo-a", display: "main" },
      { repo: "repo-b", display: "staging" },
      { repo: "repo-c", display: "–" },
    ]);
    expect(page.views["*"].find((r) => r.key === "defaultTarget")?.display).toBe("per repository");
    expect(page.templates.map((t) => [t.kind, t.exists])).toEqual([
      ["pr", true],
      ["story", true],
      ["bug", undefined],
      ["commit", undefined],
    ]);
    expect(page.groups.find((g) => g.id === "tests")?.title).toBe("Tests: Robot");

    // the copy is used without a read for 10 minutes; a repository without its own file loads it too
    const again = await teamShow(ctx, { read: async () => { throw new Error("must not read"); } });
    expect(again.source.short).toBe("a41f90c");
    const prev = process.env.DPEK_CONFIG_HOME;
    process.env.DPEK_CONFIG_HOME = env.DPEK_CONFIG_HOME;
    try {
      expect(loadTeam(join(set, "repo-c")).repositories?.[1]?.defaultTarget).toBe("staging");
    } finally {
      if (prev === undefined) delete process.env.DPEK_CONFIG_HOME;
      else process.env.DPEK_CONFIG_HOME = prev;
    }
  });
});

describe("team source", () => {
  it("parses a team repository and stores it per set or for everything", () => {
    expect(parseTeamRepo("orders/team-config", () => false)).toEqual({ project: "orders", repo: "team-config" });
    expect(parseTeamRepo("org/orders/team-config", () => false)).toEqual({ org: "org", project: "orders", repo: "team-config" });
    expect(parseTeamRepo("orders/team-config@bench-abc123-teamcfg", () => false)).toEqual({ project: "orders", repo: "team-config", branch: "bench-abc123-teamcfg" });
    expect(() => parseTeamRepo("x", () => false)).toThrow(/not a team repository/);
    const env = { DPEK_CONFIG_HOME: mkdtempSync(join(tmpdir(), "dpek-src-")) } as NodeJS.ProcessEnv;
    expect(teamRepoFor(env, "/a")).toBeUndefined();
    setTeamRepo(env, { project: "p", repo: "everywhere" });
    setTeamRepo(env, { project: "p", repo: "only-a" }, "/a");
    expect(teamRepoFor(env, "/a")?.repo).toBe("only-a");
    expect(teamRepoFor(env, "/b")?.repo).toBe("everywhere");
    writeCopy(env, { project: "p", repo: "only-a" }, { content: "x", commit: "c", branch: "main", path: TEAM_FILE, readAt: "" });
  });
});

describe("team source: one writer at a time", () => {
  it("waits for the lock of team-source.json and changes nothing while another process holds it", () => {
    const home = mkdtempSync(join(tmpdir(), "dpek-src-"));
    const env = { DPEK_CONFIG_HOME: home } as NodeJS.ProcessEnv;
    setTeamRepo(env, { project: "p", repo: "everywhere" });
    // a live writer (this process' pid, from outside withFileLock) holds the lock
    writeFileSync(join(home, "team-source.json.lock"), `${process.pid} ${Date.now()} other`);
    expect(() => setTeamRepo(env, { project: "p", repo: "only-a" }, "/a")).toThrow(/being written by another process/);
    expect(teamRepoFor(env, "/a")?.repo).toBe("everywhere");
  });
});

describe("team preview", () => {
  it("fills the title pattern", () => {
    expect(fillTitle("{storyId}: {storyTitle}", { storyId: 4711, storyTitle: "Orderexport", branch: "b" })).toBe("4711: Orderexport");
    expect(fillTitle("{storyId}: {storyTitle}", { storyTitle: "X", branch: "b" })).toBe("X");
  });
});

describe("team edit: the answer of a save", () => {
  const t = { path: "team.yaml", repo: "team-knowledge" };
  it("names the pull request, and what it misses when the rest of its description is in no comment", () => {
    const pr = { id: 31, webUrl: "https://dev.azure.com/ferron-test/test-project/_git/team-knowledge/pullrequest/31" };
    expect(savedLine(t, { status: "pushed", branch: "feature/team", pr })).toBe(`pushed team.yaml to feature/team in team-knowledge; pull request 31: ${pr.webUrl}`);
    const rest = "the rest of the description (over 4000 characters) is NOT in a PR comment: (500) the server did not answer";
    expect(savedLine(t, { status: "pushed", branch: "feature/team", pr: { ...pr, restError: rest } })).toBe(`pushed team.yaml to feature/team in team-knowledge; pull request 31: ${pr.webUrl}; ${rest}`);
    expect(savedLine(t, { status: "pushed", branch: "feature/team", pr: null, prError: "the target is protected" })).toBe("pushed team.yaml to feature/team in team-knowledge; no pull request: the target is protected");
  });
});
