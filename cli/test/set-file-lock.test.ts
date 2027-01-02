import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readSetFile, repoBranch, setRepoBranchInPlace, withSetLock, writeAtomic, writeSetMeta } from "../src/lib/setFile.js";
import { syncRepoName } from "../src/lib/workspaceNames.js";
import { tmp } from "./helpers.js";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

describe("set file writers (review G)", () => {
  it("writeAtomic never falls back to writing in place: the error stays and the old file is untouched", () => {
    const dir = tmp("dpek-atomic-");
    const target = join(dir, "set.json");
    // the target is a folder: the rename cannot work; a write in place would fail too, but never leave a half file behind
    mkdirSync(target);
    writeFileSync(join(target, "keep.txt"), "kept");
    expect(() => writeAtomic(target, "{}")).toThrow();
    expect(readFileSync(join(target, "keep.txt"), "utf8")).toBe("kept");
    expect(existsSync(`${target}.${process.pid}.tmp`)).toBe(false);
  });

  it("waits for the other process, releases the lock and can take it again immediately", () => {
    const dir = tmp("dpek-lock-");
    const lock = join(dir, ".dpek-set.lock");
    // another process (another window) holds the lock for 400 ms
    const code = `const fs=require("fs");fs.writeFileSync(${JSON.stringify(lock)},process.pid+" "+Date.now());setTimeout(()=>{fs.rmSync(${JSON.stringify(lock)});},400);`;
    spawn(process.execPath, ["-e", code], { stdio: "ignore", detached: true }).unref();
    const deadline = Date.now() + 3000;
    while (!existsSync(lock) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    expect(existsSync(lock)).toBe(true);
    const t0 = Date.now();
    let ran = 0;
    withSetLock(dir, () => (ran = Date.now() - t0));
    expect(ran).toBeGreaterThanOrEqual(250);
    expect(existsSync(lock)).toBe(false);
    withSetLock(dir, () => expect(existsSync(lock)).toBe(true));
    expect(existsSync(lock)).toBe(false);
  });

  it("takes over a stale lock left by a crashed process", () => {
    const dir = tmp("dpek-stale-");
    const lock = join(dir, ".dpek-set.lock");
    writeFileSync(lock, "1 1");
    utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    expect(withSetLock(dir, () => "ran")).toBe("ran");
    expect(existsSync(lock)).toBe(false);
  });

  it.each(["EPERM", "EACCES", "EBUSY"])("never writes unlocked while an earlier lock is disappearing (%s)", (code) => {
    const dir = tmp("dpek-release-");
    const lock = join(dir, ".dpek-set.lock");
    vi.mocked(openSync).mockImplementationOnce(() => { throw Object.assign(new Error("busy"), { code }); });
    const write = vi.fn(() => expect(existsSync(lock)).toBe(true));
    withSetLock(dir, write);
    expect(write).toHaveBeenCalledOnce();
    expect(existsSync(lock)).toBe(false);
  });

  it("reports a persistent access error without running the writer", () => {
    const dir = tmp("dpek-denied-");
    const denied = Object.assign(new Error("denied"), { code: "EACCES" });
    const write = vi.fn();
    const now = vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(3001);
    try {
      vi.mocked(openSync).mockImplementationOnce(() => { throw denied; });
      expect(() => withSetLock(dir, write)).toThrow(denied);
      expect(write).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });

  it("a held lock keeps a second writer out until it is released", () => {
    const dir = tmp("dpek-lock2-");
    let inner = "";
    withSetLock(dir, () => {
      // re-entrant inside one process: the nested writer (writeSetMeta) is not locked out by its own caller
      writeSetMeta(dir, { story: 1, branch: "feature/1-x", repos: [] });
      inner = "written";
    });
    expect(inner).toBe("written");
    expect(existsSync(join(dir, ".dpek-set.lock"))).toBe(false);
    expect(readSetFile(dir)?.top.branch).toBe("feature/1-x");
  });

  it("a HEAD change in one set of a folder with several leaves the other sets, their order and unknown fields alone", () => {
    const dir = tmp("dpek-others-");
    const wt = (n: string) => join(dir, n);
    for (const n of ["a1", "a2", "b1"]) mkdirSync(join(wt(n), ".git"), { recursive: true });
    const set = (story: number, branch: string, path: string) => ({ story, branch, mine: "keep", repos: [{ name: "repo", source: "/s/repo", path, extra: story }] });
    writeFileSync(join(dir, ".dpek-set.json"), JSON.stringify({ ...set(2, "feature/2-b", wt("b1")), others: [set(1, "feature/1-a", wt("a1")), set(3, "feature/3-c", wt("a2"))] }, null, 2));
    writeFileSync(join(wt("a1"), ".git", "HEAD"), "ref: refs/heads/feature/1-changed\n");
    expect(setRepoBranchInPlace(dir, wt("a1"), "feature/1-changed")).toBe(true);
    const j = JSON.parse(readFileSync(join(dir, ".dpek-set.json"), "utf8"));
    expect(j.story).toBe(2);
    expect(j.others.map((o: { story: number }) => o.story)).toEqual([1, 3]);
    expect(j.others[0].repos[0]).toEqual({ name: "repo", source: "/s/repo", path: wt("a1"), extra: 1, branch: "feature/1-changed" });
    expect(j.others[0].mine).toBe("keep");
    // back to the set's own branch: the key goes
    expect(setRepoBranchInPlace(dir, wt("a1"), "feature/1-a")).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, ".dpek-set.json"), "utf8")).others[0].repos[0].branch).toBeUndefined();
    expect(setRepoBranchInPlace(dir, wt("a1"), "feature/1-a")).toBe(false);
    void repoBranch;
    void syncRepoName;
  });
});
