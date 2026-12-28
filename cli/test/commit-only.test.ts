import { chmodSync, copyFileSync, existsSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main } from "../src/router.js";
import { nextHint } from "../src/lib/journal.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const BRANCH = "feature/41-quantities";
const REF = `refs/heads/${BRANCH}`;
const FILE = "src/units.py";
const TEST = "tests/test_units.py";
const CHANGE = "def units(value):\n    return max(0, value)\n";
const COMMIT = ["commit", "--type", "fix", "--subject", "Preserve fractional units"];
const ONLY = ["--only", FILE];
const TEAM = `branches:
  protected: [main]
commits:
  format: "{type}: {subject} (AB#{storyId})"
  types: [fix]
tests:
  command: "${process.platform === "win32" ? "python" : "python3"} -B -m unittest -q {tests}"
`;

const read = (file: string) => readFileSync(file, "utf8");
const quote = (file: string) => "'" + file.replaceAll("\\", "/").replaceAll("'", "'\\''") + "'";
const head = (dir: string) => sh(dir, ["rev-parse", "HEAD"]);
const remote = (bare: string) => sh(bare, ["rev-parse", REF]);
const paths = (dir: string) => sh(dir, ["diff", "--name-only", "HEAD^", "HEAD"]).split("\n");

function setup() {
  const { dir, bare } = makeRepo();
  const ran = join(dirname(dir), "tested-in");
  const hooks = join(dirname(dir), "hooks");
  write(dir, ".agents/skills/_shared/references/team.yaml", TEAM);
  write(dir, "src/__init__.py", "");
  write(dir, FILE, "def units(value):\n    return max(0, int(value))\n");
  write(dir, "tests/__init__.py", "");
  write(dir, TEST, `from pathlib import Path
import unittest
from src.units import units

class UnitsTest(unittest.TestCase):
    def test_non_negative(self):
        Path(${JSON.stringify(ran)}).write_text(str(Path.cwd()), encoding="utf-8")
        self.assertEqual(units(-1), 0)
`);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "Set up quantity tests"]);
  sh(dir, ["checkout", "-b", BRANCH]);
  sh(dir, ["push", "-u", "origin", "main", BRANCH]);
  const base = head(dir);
  write(dir, FILE, CHANGE);

  function hook(name: string, body = "") {
    write(dir, ".git/hooks/" + name, `#!/bin/sh\nset -eu\necho ${name} >> ${quote(hooks)}\n${body}\n`);
    chmodSync(join(dir, ".git/hooks", name), 0o755);
  }
  const state = () => ({
    branch: sh(dir, ["symbolic-ref", "HEAD"]), refs: sh(dir, ["show-ref", "--heads"]),
    remote: sh(bare, ["show-ref"]), index: sh(dir, ["ls-files", "--stage"]),
    edits: sh(dir, ["diff", "--binary"]), files: sh(dir, ["status", "--porcelain"]),
  });
  return { dir, bare, base, ran, hooks, hook, state };
}

async function commit(dir: string, ...args: string[]) {
  const api = fakeFetch([]);
  const { ctx, lines, errs } = ctxFor(dir, api.fn);
  if (process.env.GIT_INDEX_FILE) ctx.env.GIT_INDEX_FILE = process.env.GIT_INDEX_FILE;
  const code = await main([...COMMIT, ...args, "--json"], ctx);
  expect(api.calls).toEqual([]);
  return { code, lines, error: errs.join("\n") };
}

async function refused(t: ReturnType<typeof setup>, ...args: string[]) {
  const before = t.state();
  expect((await commit(t.dir, ...args)).code).not.toBe(0);
  expect(t.state()).toEqual(before);
}

describe("dpek commit --only", () => {
  it("uses repository-relative paths from a subfolder and keeps the commit local by default", async () => {
    const t = setup();
    write(t.dir, "README.md", "Still editing\n");
    const r = await commit(join(t.dir, "src"), ...ONLY);
    expect(r.code, r.error).toBe(0);
    const result = JSON.parse(r.lines.join("\n"));
    expect(result).toMatchObject({ branch: BRANCH, files: 1, pushed: false });
    expect(sh(t.dir, ["rev-parse", result.sha])).toBe(head(t.dir));
    expect(sh(t.dir, ["log", "-1", "--format=%s"])).toBe("fix: Preserve fractional units (AB#41)");
    expect(paths(t.dir)).toEqual([FILE]);
    expect(sh(t.dir, ["diff", "--name-only"])).toBe("README.md");
    expect(remote(t.bare)).toBe(t.base);
  });

  it("pushes exactly the staged source and named new test, keeping both other versions intact", async () => {
    const t = setup();
    const added = "tests/test_fraction.py";
    write(t.dir, "README.md", "Staged note\n");
    sh(t.dir, ["add", FILE, "README.md"]);
    write(t.dir, "README.md", "Later note\n");
    write(t.dir, "scratch.txt", "Local draft\n");
    const index = sh(t.dir, ["ls-files", "--stage", "--", "README.md"]);
    write(t.dir, added, `from pathlib import Path
import unittest
from src.units import units

class FractionTest(unittest.TestCase):
    def test_fraction(self):
        self.assertEqual(units(1.5), 1.5)
        self.assertEqual(Path("README.md").read_text().strip(), "x")
        self.assertFalse(Path("scratch.txt").exists())
        self.assertEqual(Path(${JSON.stringify(join(t.dir, "README.md"))}).read_text().strip(), "Later note")
`);
    t.hook("pre-commit", `test "$(cat README.md)" = x
test ! -f scratch.txt
test "$(cat ${quote(join(t.dir, "README.md"))})" = "Later note"
unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE
test "$(git -C ${quote(t.dir)} show :README.md)" = "Staged note"`);
    t.hook("pre-push");
    const r = await commit(t.dir, ...ONLY, "--only", added, "--push");
    expect(r.code, r.error).toBe(0);
    const result = JSON.parse(r.lines.join("\n"));
    expect(result).toMatchObject({ branch: BRANCH, pushed: true, files: 2, pushHooks: ["pre-push"] });
    expect(sh(t.dir, ["rev-parse", result.sha])).toBe(remote(t.bare));
    expect(sh(t.bare, ["rev-list", "--parents", "-1", REF])).toBe(`${head(t.dir)} ${t.base}`);
    expect(sh(t.bare, ["rev-parse", "main"])).toBe(t.base);
    expect(paths(t.dir)).toEqual([FILE, added]);
    expect(sh(t.bare, ["show", `${REF}:${FILE}`])).toBe(CHANGE.trim());
    expect(sh(t.bare, ["show", `${REF}:${added}`])).toBe(read(join(t.dir, added)).trim());
    expect(sh(t.dir, ["ls-files", "--stage", "--", "README.md"])).toBe(index);
    expect(read(join(t.dir, "README.md"))).toBe("Later note\n");
    expect(read(join(t.dir, "scratch.txt"))).toBe("Local draft\n");
    expect(sh(t.dir, ["status", "--porcelain"]).split("\n")).toEqual(["MM README.md", "?? scratch.txt"]);
    expect(resolve(read(t.ran))).not.toBe(resolve(t.dir));
    expect(read(t.hooks).trim().split(/\r?\n/)).toEqual(["pre-commit", "pre-push"]);
  });

  it("preserves a distinct staged revision of the selected file", async () => {
    const t = setup();
    sh(t.dir, ["add", FILE]);
    write(t.dir, FILE, CHANGE + "# Still editing\n");
    await refused(t, ...ONLY, "--push");
    expect(sh(t.dir, ["show", ":" + FILE])).toBe(CHANGE.trim());
  });

  it("cannot use an unselected local test edit to turn a failing change green", async () => {
    const t = setup();
    write(t.dir, FILE, "def units(value):\n    return value\n");
    write(t.dir, TEST, read(join(t.dir, TEST)).replace("units(-1), 0", "units(-1), -1"));
    sh(t.dir, ["add", TEST]);
    await refused(t, ...ONLY, "--push");
    expect(resolve(read(t.ran))).not.toBe(resolve(t.dir));
  });

  it("requires a real pass even if the test command exits successfully", async () => {
    const t = setup();
    write(t.dir, TEST, read(join(t.dir, TEST)).replace("class UnitsTest", '@unittest.skip("pending")\nclass UnitsTest'));
    await refused(t, ...ONLY, "--only", TEST, "--push");
    expect(existsSync(t.ran)).toBe(false);
  });

  it("discards a passing test run that rewrites the selected source", async () => {
    const t = setup();
    write(t.dir, TEST, read(join(t.dir, TEST)) + '        Path("src/units.py").write_text("# replaced during tests")\n');
    await refused(t, ...ONLY, "--only", TEST, "--push");
    expect(existsSync(t.ran)).toBe(true);
    expect(read(join(t.dir, FILE))).toBe(CHANGE);
  });

  it("leaves refs, tests, hooks and the index alone during a dry run", async () => {
    const t = setup();
    t.hook("pre-commit");
    t.hook("pre-push");
    const before = t.state();
    const r = await commit(t.dir, ...ONLY, "--push", "--dry-run");
    expect(r.code, r.error).toBe(0);
    expect(t.state()).toEqual(before);
    expect(existsSync(t.ran)).toBe(false);
    expect(existsSync(t.hooks)).toBe(false);
  });

  it("rejects incompatible options before any work, including in an actual repository set", async () => {
    const t = setup();
    write(dirname(t.dir), ".dpek-set.json", JSON.stringify({
      story: 41, branch: BRANCH, repos: [{ name: "test-repo", path: t.dir, source: t.dir }],
    }));
    t.hook("pre-commit");
    const before = t.state();
    for (const flags of [["--pr"], ["--all-repos"], ["--no-add"], ["--no-verify"], ["--skip-hooks", "lint"], ["--preview"]]) {
      expect((await commit(t.dir, ...ONLY, ...flags)).code, flags.join(" ")).not.toBe(0);
    }
    expect(t.state()).toEqual(before);
    expect(existsSync(t.hooks)).toBe(false);
    expect(existsSync(t.ran)).toBe(false);
  });

  it("rejects directories, patterns, outside paths, symlinks and unsafe additions", async () => {
    const t = setup();
    write(dirname(t.dir), "outside.py", CHANGE);
    write(t.dir, ".env", "SAMPLE=value\n");
    symlinkSync(join(t.dir, "src"), join(t.dir, "alias"), process.platform === "win32" ? "junction" : "dir");
    const before = t.state();
    for (const path of ["src", "src/*.py", ":(glob)src/*.py", "../outside.py", "alias/units.py"]) {
      expect((await commit(t.dir, "--only", path)).code, path).not.toBe(0);
    }
    expect((await commit(t.dir, ...ONLY, "--only", ".env")).code).not.toBe(0);
    expect(t.state()).toEqual(before);
    expect(read(join(dirname(t.dir), "outside.py"))).toBe(CHANGE);
  });

  it("keeps a foreign index and the repository index untouched", async () => {
    const t = setup();
    const other = join(dirname(t.dir), "other-index");
    copyFileSync(join(t.dir, ".git/index"), other);
    const original = readFileSync(other);
    const before = t.state();
    vi.stubEnv("GIT_INDEX_FILE", other);
    try {
      expect((await commit(t.dir, ...ONLY)).code).not.toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(readFileSync(other)).toEqual(original);
    expect(t.state()).toEqual(before);
  });

  it("allows a normal discovery setting and an empty index variable", async () => {
    const t = setup();
    vi.stubEnv("GIT_DISCOVERY_ACROSS_FILESYSTEM", "0");
    vi.stubEnv("GIT_INDEX_FILE", "");
    try {
      const r = await commit(t.dir, ...ONLY);
      expect(r.code, r.error).toBe(0);
    } finally { vi.unstubAllEnvs(); }
    expect(paths(t.dir)).toEqual([FILE]);
  });

  it("checks a newly included secret name even when local ignore rules differ from the committed rules", async () => {
    const t = setup();
    write(t.dir, ".gitignore", ".env\n");
    sh(t.dir, ["add", ".gitignore"]);
    sh(t.dir, ["commit", "-m", "Ignore local settings"]);
    write(t.dir, ".gitignore", "# work in progress\n");
    write(t.dir, ".env", "SAMPLE=value\n");
    await refused(t, ...ONLY, "--only", ".env");
    expect(existsSync(t.ran)).toBe(false);
  });

  it("respects branch protection and leaves a pending merge for its owner", async () => {
    const t = setup();
    sh(t.dir, ["switch", "main"]);
    await refused(t, ...ONLY);
    sh(t.dir, ["restore", "--", FILE]);
    write(t.dir, "incoming.txt", "New on main\n");
    sh(t.dir, ["add", "incoming.txt"]);
    sh(t.dir, ["commit", "-m", "Add incoming work"]);
    sh(t.dir, ["switch", BRANCH]);
    sh(t.dir, ["merge", "--no-ff", "--no-commit", "main"]);
    write(t.dir, FILE, CHANGE);
    await refused(t, ...ONLY);
    expect(sh(t.dir, ["rev-parse", "MERGE_HEAD"])).toBe(sh(t.dir, ["rev-parse", "main"]));
  });

  it("refuses a missing remote branch even with a stale tracking ref", async () => {
    const t = setup();
    sh(t.bare, ["update-ref", "-d", REF]);
    await refused(t, ...ONLY, "--push");
  });

  it("cannot push earlier local commits along with the selection", async () => {
    const t = setup();
    write(t.dir, "other.txt", "Private work\n");
    sh(t.dir, ["add", "other.txt"]);
    sh(t.dir, ["commit", "-m", "Local only"]);
    await refused(t, ...ONLY, "--push");
  });

  it.each([FILE, "README.md"])("blocks a hook that adds untested content to %s", async path => {
    const t = setup();
    t.hook("pre-commit", `echo '# hook edit' >> ${path}\ngit add -- ${path}`);
    await refused(t, ...ONLY, "--push");
    expect(read(t.hooks).trim()).toBe("pre-commit");
  });

  it("retains a concurrent edit to the source checkout after the isolated commit", async () => {
    const t = setup();
    t.hook("post-commit", `echo '# concurrent edit' >> ${quote(join(t.dir, FILE))}`);
    expect((await commit(t.dir, ...ONLY, "--push")).code).not.toBe(0);
    expect(head(t.dir)).toBe(t.base);
    expect(remote(t.bare)).toBe(t.base);
    expect(sh(t.dir, ["diff", "--cached", "--name-only"])).toBe("");
    expect(read(join(t.dir, FILE))).toBe(CHANGE + "# concurrent edit\n");
  });

  it("preserves a concurrent branch advance even when the new tree is identical", async () => {
    const t = setup();
    const advanced = sh(t.dir, ["commit-tree", "HEAD^{tree}", "-p", t.base, "-m", "Concurrent commit"]);
    t.hook("post-commit", `unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE
git -C ${quote(t.dir)} update-ref ${REF} ${advanced} ${t.base}`);
    expect((await commit(t.dir, ...ONLY, "--push")).code).not.toBe(0);
    expect(head(t.dir)).toBe(advanced);
    expect(remote(t.bare)).toBe(t.base);
    expect(read(join(t.dir, FILE))).toBe(CHANGE);
  });

  it("rechecks the destination after hooks and never writes to the replacement remote", async () => {
    const t = setup();
    const second = join(dirname(t.dir), "second.git");
    sh(t.dir, ["clone", "--bare", t.bare, second]);
    t.hook("post-commit", `git config --file ${quote(join(t.dir, ".git/config"))} remote.origin.pushurl ${quote(second)}`);
    expect((await commit(t.dir, ...ONLY, "--push")).code).not.toBe(0);
    expect(read(t.hooks).trim()).toBe("post-commit");
    expect(remote(t.bare)).toBe(t.base);
    expect(remote(second)).toBe(t.base);
  });

  it("does not commit twice or silently push a previous commit after a push hook rejects it", async () => {
    const t = setup();
    t.hook("pre-commit");
    t.hook("pre-push", "exit 1");
    expect((await commit(t.dir, ...ONLY, "--push")).code).not.toBe(0);
    expect(sh(t.dir, ["rev-parse", "HEAD^"])).toBe(t.base);
    expect(remote(t.bare)).toBe(t.base);
    await refused(t, ...ONLY, "--push");
    expect(read(t.hooks).trim().split(/\r?\n/)).toEqual(["pre-commit", "pre-push"]);
  });

  it("uses repository-relative files from a subdirectory and never follows configured tags", async () => {
    const t = setup();
    sh(t.dir, ["tag", "-a", "private", "-m", "Local tag"]);
    sh(t.dir, ["config", "push.followTags", "true"]);
    sh(t.dir, ["config", "remote.origin.push", "refs/tags/*:refs/tags/*"]);
    const r = await commit(join(t.dir, "src"), "--only=" + FILE, "--push");
    expect(r.code, r.error).toBe(0);
    expect(remote(t.bare)).toBe(head(t.dir));
    expect(sh(t.bare, ["tag", "--list"])).toBe("");
  });

  it("never redirects a selection made from the parent folder of a set", async () => {
    const t = setup();
    write(dirname(t.dir), ".dpek-set.json", JSON.stringify({
      story: 41, branch: BRANCH, repos: [{ name: "test-repo", path: t.dir, source: t.dir }],
    }));
    const before = t.state();
    expect((await commit(dirname(t.dir), "--only=" + FILE, "--push")).code).not.toBe(0);
    expect(t.state()).toEqual(before);
    expect(existsSync(t.ran)).toBe(false);
  });

  it("respects another writer's index lock", async () => {
    const t = setup();
    write(t.dir, ".git/index.lock", "busy");
    await refused(t, ...ONLY, "--push");
    expect(read(join(t.dir, ".git/index.lock"))).toBe("busy");
    expect(existsSync(t.ran)).toBe(false);
  });

  it("keeps a colleague's new staging during checks and stops before updating the branch", async () => {
    const t = setup();
    write(t.dir, "README.md", "Colleague's edit\n");
    t.hook("post-commit", `unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE
git -C ${quote(t.dir)} add -- README.md`);
    expect((await commit(t.dir, ...ONLY, "--push")).code).not.toBe(0);
    expect(head(t.dir)).toBe(t.base);
    expect(remote(t.bare)).toBe(t.base);
    expect(sh(t.dir, ["show", ":README.md"])).toBe("Colleague's edit");
    expect(read(join(t.dir, FILE))).toBe(CHANGE);
  });

  it("keeps a remote branch that changes after the initial check", async () => {
    const t = setup();
    const advanced = sh(t.dir, ["commit-tree", "HEAD^{tree}", "-p", t.base, "-m", "Advance"]);
    sh(t.dir, ["push", "origin", advanced + ":refs/heads/side"]);
    t.hook("post-commit", `unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE
git -C ${quote(t.bare)} update-ref ${REF} ${advanced} ${t.base}`);
    const result = await commit(t.dir, ...ONLY, "--push");
    expect(result.code).not.toBe(0);
    expect(remote(t.bare)).toBe(advanced);
    expect(result.error).toContain(head(t.dir));
    expect(result.error).not.toContain("dpek commit --push");
  });

  it("gives a scoped handoff even if a local commit exists but the push failed", () => {
    for (const ok of [true, false]) for (const args of [ONLY, ["--only=" + FILE]]) {
      const tip = nextHint("commit", [...args, "--push"], ok, "committed abc on feature/41");
      expect(tip).not.toMatch(/dpek commit|pr create|run the same/i);
    }
  });

  it("reports the push hook and the confirmed commit when a source edit arrives during the push", async () => {
    const t = setup();
    t.hook("pre-push", `echo '# new work' >> ${quote(join(t.dir, FILE))}`);
    const r = await commit(t.dir, ...ONLY, "--push");
    expect(r.code).not.toBe(0);
    const published = remote(t.bare);
    expect(published).toBe(head(t.dir));
    expect(r.error).toContain(`Pushed ${published}`);
    expect(r.error).not.toMatch(/nothing pushed|not pushed/i);
    expect(read(join(t.dir, FILE))).toBe(CHANGE + "# new work\n");
    expect(sh(t.bare, ["show", REF + ":" + FILE])).toBe(CHANGE.trim());
  });

  it("detects uncommitted changes made to the temporary copy by the pre-push hook", async () => {
    const t = setup();
    t.hook("pre-push", `echo '# changed' >> ${FILE}`);
    const r = await commit(t.dir, ...ONLY, "--push");
    expect(r.code).not.toBe(0);
    expect(r.error).toContain(`Pushed ${head(t.dir)}`);
    expect(remote(t.bare)).toBe(head(t.dir));
    expect(read(join(t.dir, FILE))).toBe(CHANGE);
  });

  it("retains ordinary staging behavior without a file selection", async () => {
    const t = setup();
    write(t.dir, "other.txt", "Additional change\n");
    const r = await commit(t.dir);
    expect(r.code, r.error).toBe(0);
    expect(paths(t.dir)).toEqual(["other.txt", FILE]);
    expect(remote(t.bare)).toBe(t.base);
  });
});
