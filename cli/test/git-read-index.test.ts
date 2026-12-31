import { existsSync, readFileSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { git } from "../src/lib/git.js";
import { copyIndex, diffWithStatus, repoState } from "../src/lib/gitx.js";
import { gitRawAsync } from "../src/lib/parallel.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

afterEach(() => vi.unstubAllEnvs());

/** A real edit beside a stat-only change. Stage with an old timestamp to avoid racy Git. */
function staleIndex() {
  const { dir } = makeRepo();
  const stable = join(dir, "stable.ts");
  write(dir, "stable.ts", "export const n = 1;\n");
  utimesSync(stable, 1_600_000_000, 1_600_000_000);
  sh(dir, ["add", "stable.ts"]);
  sh(dir, ["commit", "-m", "stable"]);
  utimesSync(stable, 1_600_000_010, 1_600_000_010);
  write(dir, "README.md", "updated\n");
  const index = join(dir, ".git", "index");
  utimesSync(index, 1_600_000_005, 1_600_000_005);
  const before = readFileSync(index);
  const stamp = statSync(index, { bigint: true }).mtimeNs;
  return { dir, unchanged: () => readFileSync(index).equals(before) && statSync(index, { bigint: true }).mtimeNs === stamp };
}

describe("Git reads leave the index untouched", () => {
  it("reports real changes through repoState and still lets add update the index", () => {
    const { dir, unchanged } = staleIndex();
    expect(repoState(dir)).toMatchObject({ dirty: true, changed: 1 });
    expect(unchanged()).toBe(true);
    git(dir, ["add", "README.md"]);
    expect(unchanged()).toBe(false);
    expect(sh(dir, ["diff", "--cached", "--name-only"])).toBe("README.md");
  });

  it("covers asynchronous status with leading Git options", async () => {
    const { dir, unchanged } = staleIndex();
    const r = await gitRawAsync(dir, ["-c", "core.quotepath=false", "status", "--porcelain"]);
    expect(r.stdout).toBe(" M README.md");
    expect(unchanged()).toBe(true);
  });

  it("keeps the original index time and finds no work on a stat-only change", () => {
    const { dir, unchanged } = staleIndex();
    write(dir, "README.md", "x\n");
    const copy = join(tmp(), "index");
    copyIndex(dir, copy);
    expect(statSync(copy).mtime.getTime()).toBe(statSync(join(dir, ".git", "index")).mtime.getTime());
    expect(diffWithStatus(dir, ["HEAD"]).files).toEqual([]);
    expect(repoState(dir).dirty).toBe(false);
    expect(unchanged()).toBe(true);
  });

  it("uses the linked worktree's split index, including staged and unstaged edits, even inside another Git hook", () => {
    const { dir } = makeRepo();
    const wt = join(tmp(), "linked");
    sh(dir, ["worktree", "add", "-b", "linked", wt]);
    write(wt, "new.ts", "staged\n");
    sh(wt, ["add", "new.ts"]);
    sh(wt, ["update-index", "--split-index"]);
    write(wt, "new.ts", "unstaged\n");
    const index = resolve(wt, sh(wt, ["rev-parse", "--git-path", "index"]));
    const before = readFileSync(index);
    vi.stubEnv("GIT_INDEX_FILE", join(dir, ".git", "index"));
    const diff = diffWithStatus(wt, ["HEAD"]);
    expect(diff.files).toEqual([{ status: "A", path: "new.ts" }]);
    expect(diff.patch).toContain("+unstaged");
    expect(readFileSync(index)).toEqual(before);
    expect(diffWithStatus(wt, ["--cached"]).patch).toContain("+staged");
  });

  it("keeps a missing index missing and reports the deletion Git sees", () => {
    const { dir } = makeRepo();
    const index = join(dir, ".git", "index");
    rmSync(index);
    expect(diffWithStatus(dir, ["HEAD"]).files).toEqual([{ status: "D", path: "README.md" }]);
    expect(existsSync(index)).toBe(false);
  });

  it("cleans up after an invalid index and never reports an empty diff on error", () => {
    const { dir } = makeRepo();
    const scratch = tmp();
    for (const key of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(key, scratch);
    write(dir, ".git/index", "invalid");
    expect(() => diffWithStatus(dir, ["HEAD"])).toThrow(/git diff failed/);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it.each(["test changed", "guidelines check", "guidelines show"])("%s reads the worktree", async command => {
    const { dir, unchanged } = staleIndex();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    const args = command === "guidelines show" ? ["--paths", "stable.ts"] : ["--base", sh(dir, ["rev-parse", "HEAD"])];
    expect(await main([...command.split(" "), ...args, "--json"], ctx)).toBe(0);
    const result = JSON.parse(lines[0]);
    if (command !== "guidelines show") expect(result.changed ?? result.files).toEqual(["README.md"]);
    expect(unchanged()).toBe(true);
  });
});
