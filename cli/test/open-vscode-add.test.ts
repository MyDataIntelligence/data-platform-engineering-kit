import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addToVscode, openManyInVscode } from "../src/lib/open.js";
import { idleWorktrees } from "../src/lib/repoSet.js";
import { ctxFor, fakeFetch, makeRepo, sh } from "./helpers.js";

// Synthetic: "zet deze folder in mijn Explorer" and "open deze twee", in a set's window and outside one.

describe("dpek open vscode --add / --folder a --folder b", () => {
  it("in a set's window the folder goes into its workspace file (kept, with its branch), once; comments in the file are fine", () => {
    const { dir } = makeRepo();
    sh(dir, ["checkout", "-b", "feature/1059046-package-integration-local"]);
    const setFolder = join(dir, "..");
    const ws = join(setFolder, "set.code-workspace");
    writeFileSync(ws, '{\n  // the set\n  "folders": [{ "path": "other" }],\n  "settings": { "x": "https://example.invalid/a" },\n}\n', "utf8");
    const { ctx } = ctxFor(setFolder, fakeFetch([]).fn);
    ctx.env.DPEK_WORKSPACE = ws;
    const calls: string[][] = [];
    const out = addToVscode(ctx, [dir], (a) => (calls.push(a), true));
    expect(out).toContain("in the Explorer of this window now (set.code-workspace, kept after a restart)");
    const json = JSON.parse(readFileSync(ws, "utf8"));
    expect(json.folders[1]).toEqual({ name: "work (feature/1059046-package-integration-local)", path: "work" });
    expect(json.settings.x).toBe("https://example.invalid/a");
    expect(calls).toEqual([]);
    expect(addToVscode(ctx, [dir], () => true)).toContain("already in this window");
  });

  it("outside a set: code --add; a folder that does not exist is refused; two folders: one new window", () => {
    const { dir } = makeRepo();
    const other = join(dir, "..", "second");
    mkdirSync(other);
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    delete ctx.env.DPEK_WORKSPACE;
    const calls: string[][] = [];
    expect(addToVscode(ctx, [other], (a) => (calls.push(a), true))).toContain("added to the VS Code window you used last (code --add)");
    expect(calls[0]).toEqual(["--add", other]);
    expect(() => addToVscode(ctx, ["nope"], () => true)).toThrow("not found");
    expect(openManyInVscode(ctx, [dir, other], (a) => (calls.push(a), true))).toContain("one new window with 2 folder(s)");
    expect(calls[1]).toEqual(["-n", dir, other]);
  });
});

const outside = {
  inSet: () => false,
  addToSet: () => [],
  clones: (): { name: string; dir: string }[] => [],
  candidates: () => undefined,
  adopt: () => { throw new Error("not asked"); },
  others: (): { path: string; branch?: string }[] => [],
};

describe("dpek open vscode --add <project name> ('attach project X')", () => {
  it("in a set: the project joins the set on its branch, then goes into this window's workspace file", () => {
    const { dir } = makeRepo();
    const setFolder = join(dir, "..");
    const wt = join(setFolder, "repo-b");
    mkdirSync(wt);
    const ws = join(setFolder, "set.code-workspace");
    writeFileSync(ws, '{ "folders": [{ "path": "work" }] }\n', "utf8");
    const { ctx } = ctxFor(setFolder, fakeFetch([]).fn);
    ctx.env.DPEK_WORKSPACE = ws;
    const asked: string[][] = [];
    const deps = {
      inSet: () => true,
      addToSet: (_c: unknown, names: string[]) => (asked.push(names), [{ repo: "repo-b", ok: true, branch: "feature/1-x", path: wt, note: "new worktree" }]),
      clones: () => [],
      candidates: () => ({ repo: "repo-b", branch: "feature/1-x", idle: [] }),
      adopt: () => { throw new Error("not asked"); },
      others: () => [],
    };
    const out = addToVscode(ctx, ["Repo B"], () => true, deps);
    expect(asked).toEqual([["Repo B"]]);
    expect(out).toContain("repo-b: in this set on feature/1-x (new worktree)");
    expect(out).toContain("in the Explorer of this window now");
    expect(JSON.parse(readFileSync(ws, "utf8")).folders.map((f: { path: string }) => f.path)).toEqual(["work", "repo-b"]);
  });

  it("outside a set: the project's clone goes to the window with code --add; an unknown name says to pass a folder", () => {
    const { dir } = makeRepo();
    const other = join(dir, "..", "repo-c");
    mkdirSync(other);
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    delete ctx.env.DPEK_WORKSPACE;
    const calls: string[][] = [];
    const deps = { ...outside, clones: () => [{ name: "repo-c", dir: other }], others: () => [{ path: "C:/wt/repo-c-old", branch: "feature/9-old" }] };
    const out = addToVscode(ctx, ["repoc"], (a) => (calls.push(a), true), deps);
    expect(out).toContain(`repo-c: the clone ${other} (also open: C:/wt/repo-c-old on feature/9-old; that one instead: dpek open vscode --add <its folder>)`);
    expect(calls[0]).toEqual(["--add", other]);
    const none = { ...outside, clones: (): { name: string; dir: string }[] => { throw new Error("repository nope not found"); } };
    expect(() => addToVscode(ctx, ["nope"], () => true, none)).toThrow("Pass the folder: dpek open vscode --add <path>");
  });
});

describe("attach: an open worktree that is not in use is offered first", () => {
  const inSetDeps = (added: string[][], adopted: string[][]) => ({
    inSet: () => true,
    addToSet: (_c: unknown, names: string[]) => (added.push(names), [{ repo: "repo-b", ok: true, branch: "feature/1-x", note: "new worktree" }]),
    clones: () => [],
    candidates: () => ({ repo: "repo-b", branch: "feature/1-x", idle: [{ path: "C:/wt/repo-b-old", branch: "feature/7-old" }] }),
    adopt: (_c: unknown, name: string, wt: string) => (adopted.push([name, wt]), { repo: "repo-b", ok: true, branch: "feature/1-x", note: "switched (existing branch)" }),
    others: () => [],
  });

  it("asks one question with both commands and changes nothing", () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const added: string[][] = [];
    const adopted: string[][] = [];
    let err: (Error & { exitCode?: number }) | undefined;
    try {
      addToVscode(ctx, ["repo-b"], () => true, inSetDeps(added, adopted));
    } catch (e) {
      err = e as Error & { exitCode?: number };
    }
    expect(err?.exitCode).toBe(3);
    expect(err?.message).toContain("Ask the user which one (one question)");
    expect(err?.message).toContain("switch C:/wt/repo-b-old (on feature/7-old) to feature/1-x and attach it: dpek open vscode --add repo-b --reuse C:/wt/repo-b-old");
    expect(err?.message).toContain("a new worktree in this set instead: dpek open vscode --add repo-b --new");
    expect(added).toEqual([]);
    expect(adopted).toEqual([]);
  });

  it("--reuse switches and attaches that worktree; --new makes a new one", () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    delete ctx.env.DPEK_WORKSPACE;
    const added: string[][] = [];
    const adopted: string[][] = [];
    const out = addToVscode(ctx, ["repo-b"], () => true, inSetDeps(added, adopted), { reuse: "C:/wt/repo-b-old" });
    expect(adopted).toEqual([["repo-b", "C:/wt/repo-b-old"]]);
    expect(out).toContain("repo-b: in this set on feature/1-x (switched (existing branch))");
    addToVscode(ctx, ["repo-b"], () => true, inSetDeps(added, adopted), { fresh: true });
    expect(added).toEqual([["repo-b"]]);
  });
});

describe("idleWorktrees (real git)", () => {
  it("names a clean worktree on another branch; not the main clone, not one with uncommitted work, not one on the set's branch", () => {
    const { dir } = makeRepo();
    const base = join(dir, "..");
    sh(dir, ["branch", "feature/7-old"]);
    sh(dir, ["push", "origin", "feature/7-old"]);
    sh(dir, ["branch", "feature/8-busy"]);
    sh(dir, ["push", "origin", "feature/8-busy"]);
    sh(dir, ["branch", "feature/1-x"]);
    sh(dir, ["worktree", "add", join(base, "old"), "feature/7-old"]);
    sh(dir, ["worktree", "add", join(base, "busy"), "feature/8-busy"]);
    sh(dir, ["worktree", "add", join(base, "same"), "feature/1-x"]);
    writeFileSync(join(base, "busy", "README.md"), "changed\n", "utf8");
    const idle = idleWorktrees(dir, "feature/1-x");
    expect(idle.map((w) => w.branch)).toEqual(["feature/7-old"]);
  });
});
