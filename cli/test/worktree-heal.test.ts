import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { brokenWorktree, healWorktree } from "../src/lib/worktreeHeal.js";
import { listWorktrees, samePath } from "../src/lib/gitx.js";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

// Synthetic: a worktree with local work whose folder in <clone>/.git/worktrees is gone (pruned or cleaned). git says
// "not a git repository"; dpek makes the link again and the work stays as it was.

function brokenWorld(folderName = "1059046-package-integration-local") {
  const { dir } = makeRepo();
  sh(dir, ["branch", "feature/1059046-package-integration-local"]);
  const wt = join(dir, "..", folderName);
  sh(dir, ["worktree", "add", wt, "feature/1059046-package-integration-local"]);
  write(wt, "README.md", "local work, not committed\n");
  write(wt, "new.py", "x = 1\n");
  const admin = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(wt, ".git"), "utf8"))![1];
  rmSync(admin, { recursive: true, force: true });
  return { dir, wt };
}

describe("a worktree that lost its link to its clone", () => {
  it("is recognised; a normal clone or a healthy worktree is not", () => {
    const { dir, wt } = brokenWorld();
    expect(brokenWorktree(wt)).toMatchObject({ root: wt });
    expect(brokenWorktree(dir)).toBeUndefined();
  });

  it("is linked again on its branch; the files are not touched and local changes stay changes", () => {
    const { dir, wt } = brokenWorld();
    const r = healWorktree(wt)!;
    expect(r.ok).toBe(true);
    expect(r.line).toContain("is on feature/1059046-package-integration-local again");
    expect(r.line).toContain("your files were not touched, 2 local change(s) kept");
    expect(sh(wt, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("feature/1059046-package-integration-local");
    expect(readFileSync(join(wt, "README.md"), "utf8")).toBe("local work, not committed\n");
    const status = sh(wt, ["status", "--porcelain"]);
    expect(status).toContain("M README.md");
    expect(status).toContain("?? new.py");
    expect(existsSync(`${wt}.dpek-relink`)).toBe(false);
    // registered as git registers it, so cleanup and remove find it (git strips only a trailing "/.git")
    const admin = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(wt, ".git"), "utf8"))![1];
    expect(readFileSync(join(admin, "gitdir"), "utf8")).not.toContain("\\");
    expect(listWorktrees(dir).some((w) => samePath(w.path, wt) && w.branch === "feature/1059046-package-integration-local")).toBe(true);
  });

  it("one an earlier repair registered as <folder>\\.git is listed as its folder and registered again, so git can remove it", () => {
    const { dir } = makeRepo();
    sh(dir, ["branch", "feature/950-three"]);
    const wt = join(dir, "..", "beta");
    sh(dir, ["worktree", "add", wt, "feature/950-three"]);
    const admin = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(wt, ".git"), "utf8"))![1];
    writeFileSync(join(admin, "gitdir"), `${wt}\\.git\n`, "utf8");
    expect(listWorktrees(dir).filter((w) => !w.main).map((w) => samePath(w.path, wt))).toEqual([true]);
    expect(readFileSync(join(admin, "gitdir"), "utf8")).toBe(`${join(wt, ".git").replace(/\\/g, "/")}\n`);
    sh(dir, ["worktree", "remove", wt]);
    expect(existsSync(wt)).toBe(false);
  });

  it("any dpek command in it repairs it first and goes on; dpek worktree repair says what it did", async () => {
    const { wt } = brokenWorld();
    const { ctx, lines } = ctxFor(wt, fakeFetch([]).fn);
    expect(await main(["worktree", "repair"], ctx, commands)).toBe(0);
    expect(lines.join("\n")).toContain("worktree link repaired:");
    const again = brokenWorld();
    const c2 = ctxFor(again.wt, fakeFetch([]).fn);
    // a command that needs the repository: no "not a git repository", it works on the repaired worktree
    await main(["status", "--json"], c2.ctx, commands);
    expect(sh(again.wt, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("feature/1059046-package-integration-local");
  });

  it("is still repaired after a dpek command wrote its journal where the link was (a folder with only dpek's files is no link)", () => {
    const { dir, wt } = brokenWorld();
    const admin = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(wt, ".git"), "utf8"))![1];
    write(admin, "dpek/journal.md", "- 2026-01-01T00:00:00Z | - | dpek status | failed | x | next: dpek status\n");
    expect(brokenWorktree(wt)).toMatchObject({ root: wt });
    expect(healWorktree(wt)!.ok).toBe(true);
    expect(sh(wt, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("feature/1059046-package-integration-local");
    // one registration, that git can remove
    expect(listWorktrees(dir).filter((w) => samePath(w.path, wt))).toHaveLength(1);
    sh(dir, ["worktree", "remove", "--force", wt]);
  });

  it("a branch that is not clear from the folder: one line with what to do, nothing changed", () => {
    const { wt } = brokenWorld("some-folder");
    const r = healWorktree(wt)!;
    expect(r.ok).toBe(false);
    expect(r.line).toContain("its branch is not clear");
    expect(readFileSync(join(wt, "README.md"), "utf8")).toBe("local work, not committed\n");
  });
});
