import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { hookEnv, noVenvHint, projectVenv, testEnv, venvFolders, withTestEnv } from "../src/lib/commit.js";
import { observeSpawns } from "../src/lib/proc.js";
import { venvWithXdist } from "../src/lib/testBackground.js";
import { testChanged } from "../src/lib/testChanged.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

const bin = process.platform === "win32" ? "Scripts" : "bin";
const python = process.platform === "win32" ? "python.exe" : "python";

/** A main checkout and a linked worktree of it, as git leaves them on disk (only the files dpek reads). */
function checkoutWithWorktree() {
  const base = tmp("dpek-venv-");
  const main = join(base, "main");
  const wt = join(base, "wt");
  mkdirSync(join(main, ".git", "worktrees", "wt"), { recursive: true });
  writeFileSync(join(main, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(main, ".git", "worktrees", "wt", "commondir"), "../..\n");
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(wt, ".git"), `gitdir: ${join(main, ".git", "worktrees", "wt")}\n`);
  return { main, wt };
}

const venv = (dir: string, name = ".venv") => {
  mkdirSync(join(dir, name, bin), { recursive: true });
  return join(dir, name);
};

describe("the project's virtual environment (analysis 4-12: every test run needed `$env:PATH = .venv\\Scripts;...` first)", () => {
  it("the folder's own .venv or venv; a linked worktree without one borrows the main checkout's; nothing: undefined", () => {
    const { main, wt } = checkoutWithWorktree();
    expect(projectVenv(main)).toBeUndefined();
    expect(projectVenv(wt)).toBeUndefined();
    const theirs = venv(main);
    expect(projectVenv(main)).toEqual({ venv: theirs });
    expect(projectVenv(wt)).toEqual({ venv: theirs, borrowedFrom: main });
    // its own comes first
    const own = venv(wt, "venv");
    expect(projectVenv(wt)).toEqual({ venv: own });
  });

  it("hooks get it first on PATH; a test run with a borrowed one also gets this worktree's code first on PYTHONPATH, and says so", () => {
    const { main, wt } = checkoutWithWorktree();
    const theirs = venv(main);
    mkdirSync(join(wt, "src"));
    const env = { PATH: "/usr/bin", PYTHONPATH: "/extra" };
    expect(hookEnv(wt, { SKIP: "ruff" }, env)).toEqual({ SKIP: "ruff", VIRTUAL_ENV: theirs, PATH: [join(theirs, bin), "/usr/bin"].join(delimiter) });
    const t = testEnv(wt, env)!;
    expect(t.env.PATH).toBe([join(theirs, bin), "/usr/bin"].join(delimiter));
    // an editable install of the main checkout in that environment must not be what the tests import
    expect(t.env.PYTHONPATH).toBe([wt, join(wt, "src"), "/extra"].join(delimiter));
    expect(t.note).toBe(`python: ${join(theirs, bin, python)} (the venv of ${main}; this worktree has none, its own code comes first)`);

    // the folder's own environment: no PYTHONPATH; the line names its Python too
    const own = testEnv(main, env)!;
    expect(own.env.PYTHONPATH).toBeUndefined();
    expect(own.note).toBe(`python: ${join(theirs, bin, python)} (this folder's own .venv)`);
    expect(testEnv(tmp("dpek-novenv-"), env)).toBeUndefined();
  });

  it("a worktree in a set: the venv of the set's source clone when the worktree and the checkout git links it to have none (opencode chat 7-12: the system Python 3.14 ran the tests)", () => {
    const { main, wt: linked } = checkoutWithWorktree();
    // the set folder: <set>/repo-a is the worktree, the set file names the clone the user works in as its source
    const set = tmp("dpek-venv-set-");
    const wt = join(set, "repo-a");
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, ".git"), `gitdir: ${join(main, ".git", "worktrees", "wt")}\n`);
    const source = join(tmp("dpek-venv-src-"), "Repo A");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(set, ".dpek-set.json"), JSON.stringify({ story: 7, branch: "feature/7-x", repos: [{ name: "repo-a", source, path: wt }, { name: "repo-b", source: join(source, "..", "repo-b"), path: join(set, "repo-b") }] }));
    expect(venvFolders(wt)).toEqual([wt, main, source]);
    expect(venvFolders(linked)).toEqual([linked, main]);
    expect(projectVenv(wt)).toBeUndefined();
    const theirs = venv(source);
    expect(projectVenv(wt)).toEqual({ venv: theirs, borrowedFrom: source });
    const t = testEnv(wt, { PATH: "/usr/bin" })!;
    expect(t.env.PATH!.split(delimiter)[0]).toBe(join(theirs, bin));
    expect(t.env.VIRTUAL_ENV).toBe(theirs);
    expect(t.note).toBe(`python: ${join(theirs, bin, python)} (the venv of ${source}; this worktree has none, its own code comes first)`);
    // the main checkout's comes before the source clone's
    const closer = venv(main, "venv");
    expect(projectVenv(wt)).toEqual({ venv: closer, borrowedFrom: main });
  });

  it("no virtual environment: uv runs the Python tools when the repository has a uv.lock and uv is on the PATH; else the PATH's Python, and the hint says where was looked", () => {
    const { main, wt } = checkoutWithWorktree();
    const tools = tmp("dpek-venv-tools-");
    const env = { PATH: tools };
    writeFileSync(join(wt, "uv.lock"), "version = 1\n");
    // uv.lock without uv: nothing
    expect(testEnv(wt, env)).toBeUndefined();
    writeFileSync(join(tools, process.platform === "win32" ? "uv.exe" : "uv"), "");
    const t = testEnv(wt, env)!;
    expect(t.uvRun).toBe(`uv run --project "${wt}"`);
    expect(t.env).toEqual({});
    expect(t.note).toBe(`python: uv run --project ${wt} (uv.lock; no .venv or venv in ${wt}, ${main})`);
    expect(withTestEnv("python -m pytest tests/test_a.py", t)).toBe(`uv run --project "${wt}" python -m pytest tests/test_a.py`);
    expect(withTestEnv("pytest -q", t)).toBe(`uv run --project "${wt}" pytest -q`);
    expect(withTestEnv("ruff check .", t)).toBe(`uv run --project "${wt}" ruff check .`);
    expect(withTestEnv("python -m robot --dryrun tests", t)).toBe(`uv run --project "${wt}" python -m robot --dryrun tests`);
    // not a Python tool: as it is; with a virtual environment: PATH does it, no rewrite
    expect(withTestEnv("npx vitest run a.test.ts", t)).toBe("npx vitest run a.test.ts");
    expect(withTestEnv("pythonic-tool x", t)).toBe("pythonic-tool x");
    venv(main);
    expect(testEnv(wt, env)!.uvRun).toBeUndefined();
    expect(withTestEnv("pytest -q", testEnv(wt, env))).toBe("pytest -q");
    expect(withTestEnv("pytest -q", undefined)).toBe("pytest -q");

    const bare = checkoutWithWorktree();
    expect(noVenvHint(bare.wt)).toBe(
      `no virtual environment was found (looked for .venv and venv in ${bare.wt}, ${bare.main}; no uv.lock with uv on the PATH), so the Python on the PATH ran the tests. Fix: create one in ${bare.main} (python -m venv .venv, then install the project's packages there) or run 'uv sync' there, then run dpek test changed --run again`,
    );
  });

  it("pytest-xdist is looked for in the environment the tests run in", () => {
    const { main, wt } = checkoutWithWorktree();
    const theirs = venv(main);
    expect(venvWithXdist(wt)).toBe(false);
    mkdirSync(join(theirs, "Lib", "site-packages", "xdist"), { recursive: true });
    expect(venvWithXdist(wt)).toBe(true);
  });

  it("dpek test changed --run: every run gets the project's .venv first on PATH, not only a parallel one", () => {
    const { dir } = makeRepo();
    write(dir, ".gitignore", ".venv/\n");
    write(dir, "src/orders/discount.py", "def d(): return 1\n");
    write(dir, "tests/unit/test_discount.py", "from src.orders import discount\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "base"]);
    sh(dir, ["push", "origin", "main"]);
    sh(dir, ["checkout", "-b", "feature/5-x"]);
    write(dir, "src/orders/discount.py", "def d(): return 2\n");
    sh(dir, ["commit", "-am", "feat: change discount"]);
    const mine = venv(dir);
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const seen: (NodeJS.ProcessEnv | undefined)[] = [];
    testChanged(ctx, { base: "main", run: true }, (_c, _cwd, env) => (seen.push(env), { code: 0, output: "===== 1 passed in 0.10s =====" }));
    expect(seen).toHaveLength(1);
    const key = Object.keys(seen[0]!).find((k) => k.toUpperCase() === "PATH")!;
    expect(seen[0]![key]!.split(delimiter)[0]).toBe(join(mine, bin));
    expect(seen[0]!.VIRTUAL_ENV).toBe(mine);
  });

  it("dpek test changed --run in a git worktree: the main clone's .venv is first on PATH for the run and one line names its Python; none anywhere and a missing module: the line says where was looked and the fix", () => {
    const { dir } = makeRepo();
    write(dir, ".gitignore", ".venv/\n");
    write(dir, "src/orders/discount.py", "def d(): return 1\n");
    write(dir, "tests/unit/test_discount.py", "from src.orders import discount\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "base"]);
    sh(dir, ["push", "origin", "main"]);
    const wt = join(tmp("dpek-venv-wt-"), "repo-wt");
    sh(dir, ["worktree", "add", "-b", "feature/5-x", wt, "main"]);
    write(wt, "src/orders/discount.py", "def d(): return 2\n");
    sh(wt, ["commit", "-am", "feat: change discount"]);
    const real = (p: string) => realpathSync.native(p).toLowerCase();

    // no virtual environment anywhere: the PATH's Python; a collection error on a missing module names the places and the fix
    const collect = "ERROR tests/unit/test_discount.py - ModuleNotFoundError: No module named 'fabric_cicd'\n!!! Interrupted: 1 error during collection !!!\n";
    const none = ctxFor(wt, fakeFetch([]).fn);
    const out = testChanged(none.ctx, { base: "main", run: true }, (c, _cwd, env) => {
      expect(env).toBeUndefined();
      return c.includes("--continue-on-collection-errors") ? { code: 1, output: "ERROR tests/unit/test_discount.py - ModuleNotFoundError: No module named 'fabric_cicd'\n===== 1 error in 0.30s =====\n" } : { code: 2, output: collect };
    });
    expect(none.lines.join("\n")).not.toContain("python: ");
    expect(out).toMatch(/module fabric_cicd is not installed on this PC .*; the other tests ran\. no virtual environment was found \(looked for \.venv and venv in .*repo-wt, .*; no uv\.lock with uv on the PATH\), so the Python on the PATH ran the tests\. Fix: create one in .* \(python -m venv \.venv, then install the project's packages there\) or run 'uv sync' there, then run dpek test changed --run again/);

    // the marker of a virtual environment in the main clone (no real Python needed: the runner is the test's)
    mkdirSync(join(dir, ".venv", bin), { recursive: true });
    writeFileSync(join(dir, ".venv", bin, python), "");
    write(wt, "src/orders/discount.py", "def d(): return 3\n");
    sh(wt, ["commit", "-am", "feat: change discount again"]);
    const { ctx, lines } = ctxFor(wt, fakeFetch([]).fn);
    const seen: (NodeJS.ProcessEnv | undefined)[] = [];
    const cmds: string[] = [];
    testChanged(ctx, { base: "main", run: true }, (c, _cwd, env) => (cmds.push(c), seen.push(env), { code: 0, output: "===== 1 passed in 0.10s =====" }));
    expect(cmds).toEqual(["python -m pytest tests/unit/test_discount.py"]);
    const key = Object.keys(seen[0]!).find((k) => k.toUpperCase() === "PATH")!;
    expect(real(seen[0]![key]!.split(delimiter)[0])).toBe(real(join(dir, ".venv", bin)));
    expect(real(seen[0]!.VIRTUAL_ENV!)).toBe(real(join(dir, ".venv")));
    expect(real(seen[0]!.PYTHONPATH!.split(delimiter)[0])).toBe(real(wt));
    const line = lines.find((l) => l.startsWith("python: "))!;
    expect(line).toMatch(/^python: .*[\\/]\.venv[\\/](Scripts[\\/]python\.exe|bin[\\/]python) \(the venv of .*; this worktree has none, its own code comes first\)$/);
  });

  it("dpek test changed --run starts the Python its `python:` line names, not the first python on the caller's PATH", () => {
    const { dir } = makeRepo();
    write(dir, ".gitignore", ".venv/\n");
    write(dir, "src/orders/discount.py", "def d(): return 1\n");
    write(dir, "tests/unit/test_discount.py", "from src.orders import discount\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "base"]);
    sh(dir, ["push", "origin", "main"]);
    sh(dir, ["checkout", "-b", "feature/5-x"]);
    write(dir, "src/orders/discount.py", "def d(): return 2\n");
    sh(dir, ["commit", "-am", "feat: change discount"]);
    // two Pythons that are only a file: the project's own, and another one first on the PATH of the caller
    const fake = (folder: string) => {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, python), process.platform === "win32" ? "" : "#!/bin/sh\nexit 0\n");
      chmodSync(join(folder, python), 0o755);
      return join(folder, python);
    };
    const mine = fake(join(venv(dir), bin));
    const other = fake(tmp("dpek-venv-otherpy-"));
    const key = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    const before = process.env[key];
    process.env[key] = [join(other, ".."), before].join(delimiter);
    const started: string[] = [];
    observeSpawns((command) => started.push(command));
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    try {
      testChanged(ctx, { base: "main", run: true });
    } catch {
      /* a Python that is only a file cannot run the tests; which one was started is the point */
    } finally {
      observeSpawns(undefined);
      process.env[key] = before;
    }
    const real = (p: string) => realpathSync.native(p).toLowerCase();
    expect(lines.find((l) => l.startsWith("python: "))).toBe(`python: ${mine} (this folder's own .venv)`);
    expect(started.filter((c) => /python/i.test(c)).map(real)).toEqual([real(mine)]);
  });
});
