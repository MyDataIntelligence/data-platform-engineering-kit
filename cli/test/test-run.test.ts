import { spawnSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { guardTestRun } from "./run-guard.js";
import { tmp } from "./helpers.js";

describe("the test run (vitest.config.ts)", () => {
  it("rejects overlapping runs, watches the launcher and releases the slot on teardown", async () => {
    const pipe = process.platform === "win32" ? `\\\\.\\pipe\\dpek-test-guard-${process.pid}` : join(tmp(), "guard.sock");
    const stop = vi.fn((): never => { throw new Error("launcher exited"); });
    let alive = true;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const release = await guardTestRun(pipe, () => alive, stop);
      try {
        await expect(guardTestRun(pipe)).rejects.toThrow("already active");
        vi.advanceTimersByTime(15_000);
        expect(stop).not.toHaveBeenCalled();
        alive = false;
        expect(() => vi.advanceTimersByTime(15_000)).toThrow("launcher exited");
      } finally {
        release();
      }
      vi.advanceTimersByTime(15_000);
      const releaseNext = await guardTestRun(pipe);
      releaseNext();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives a test more time than vitest's own 5 seconds: a test world is 10-25 git calls, slow on Windows", async () => {
    const started = performance.now();
    await new Promise((done) => setTimeout(done, 5_200));
    // past 5 seconds and not stopped: with vitest's own limit this test would have failed at 5 seconds
    expect(performance.now() - started).toBeGreaterThan(5_000);
  });

  it("has a temp folder of its own: what a test leaves there goes with the run, and the CLI's files in the real temp folder are not touched", () => {
    expect(basename(tmpdir())).toMatch(/^dpek-test-/);
    for (const name of ["TEMP", "TMP", "TMPDIR"]) expect(process.env[name]).toBe(tmpdir());
    expect(tmp().startsWith(tmpdir())).toBe(true);
    // no short name (RUNNER~1) and no link in it: a path git prints for a test repository compares equal to the path the test made
    expect(realpathSync.native(tmpdir())).toBe(tmpdir());
  });

  it("uses the test identity for author and committer unless the fixture sets its own user", () => {
    const dir = tmp();
    const git = (...args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    expect(git("init", "-q").status).toBe(0);
    writeFileSync(join(dir, "a.txt"), "x\n");
    expect(git("add", ".").status).toBe(0);
    const commit = git("commit", "-q", "-m", "x");
    expect(commit.stderr).toBe("");
    expect(commit.status).toBe(0);
    const identities = () => git("log", "-1", "--format=%an <%ae>%n%cn <%ce>").stdout.trim().split(/\r?\n/);
    expect(identities()).toEqual(["Test <test@example.com>", "Test <test@example.com>"]);

    expect(git("config", "user.name", "Fixture").status).toBe(0);
    expect(git("config", "user.email", "fixture@example.com").status).toBe(0);
    expect(git("commit", "-q", "--allow-empty", "-m", "local user").status).toBe(0);
    expect(identities()).toEqual(["Fixture <fixture@example.com>", "Fixture <fixture@example.com>"]);
  });
});
