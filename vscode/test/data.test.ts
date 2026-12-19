import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BarLoader } from "../src/data";
import { stubRunner } from "./helpers";

const scratch = () => mkdtempSync(join(tmpdir(), "dpek-ext-"));
const calls = (file: string) => readFileSync(file, "utf8").trim().split("\n");
const opts = (dir: string, fabric = true, ttl = 60_000) => ({ cwd: dir, fabric, fabricTtlMs: ttl });

describe("BarLoader", () => {
  it("reads the whole bar through dpek --json calls only", async () => {
    const dir = scratch();
    const log = join(dir, "calls.txt");
    writeFileSync(log, "");
    const m = await new BarLoader(stubRunner({ FAKE_DPEK_CALLS: log }), opts(dir)).load();
    expect(m.story?.id).toBe(1234);
    expect(m.pr).toMatchObject({ id: 45, votes: { summary: "1 approved, 1 waiting" } });
    expect(m.pr?.reviewers.map((r) => r.name)).toEqual(["Bob", "Ann"]);
    expect(m.events.map((e) => e.message)).toEqual(["New comment on PR !45", "Build (ci) failed on your PR !45"]);
    expect(m.openThreads).toBe(2);
    expect(m.fabric?.failed).toHaveLength(1);
    expect(m.watching).toBe(true);
    const c = calls(log);
    expect(c).toHaveLength(6);
    expect(c).toEqual(expect.arrayContaining(["status", "pr checks --pr 45", "fabric failures", "fabric logs --workspace FEAT 1234 add export --since 24h --top 8", "watch list", "watch events --limit 5"]));
    rmSync(dir, { recursive: true, force: true });
  });

  it("caches the slow Fabric reads between refreshes", async () => {
    const dir = scratch();
    const log = join(dir, "calls.txt");
    writeFileSync(log, "");
    const loader = new BarLoader(stubRunner({ FAKE_DPEK_CALLS: log }), opts(dir));
    await loader.load();
    await loader.load();
    expect(calls(log).filter((c) => c.startsWith("fabric"))).toHaveLength(2);
    expect(calls(log).filter((c) => c === "status")).toHaveLength(2);
    loader.invalidate();
    await loader.load();
    expect(calls(log).filter((c) => c.startsWith("fabric"))).toHaveLength(4);
  });

  it("hides the Fabric section when the branch has no workspace, and keeps the rest", async () => {
    const dir = scratch();
    const m = await new BarLoader(stubRunner({ FAKE_DPEK_FAIL: "fabric" }), opts(dir)).load();
    expect(m.fabric).toBeNull();
    expect(m.pr?.id).toBe(45);
  });

  it("does not call Fabric when it is switched off", async () => {
    const dir = scratch();
    const log = join(dir, "calls.txt");
    writeFileSync(log, "");
    await new BarLoader(stubRunner({ FAKE_DPEK_CALLS: log }), opts(dir, false)).load();
    expect(calls(log).some((c) => c.startsWith("fabric"))).toBe(false);
  });

  it("still shows the bar when pr checks fails", async () => {
    const dir = scratch();
    const m = await new BarLoader(stubRunner({ FAKE_DPEK_FAIL: "pr" }), opts(dir, false, 1)).load();
    expect(m.pr?.id).toBe(45);
    expect(m.pr?.blockers).toEqual([]);
  });
});

describe("events", () => {
  it("come from dpek watch events, and are empty for a CLI without that command", async () => {
    const dir = scratch();
    expect((await new BarLoader(stubRunner(), opts(dir, false)).load()).events).toHaveLength(2);
    expect((await new BarLoader(stubRunner({ FAKE_DPEK_FAIL: "watch" }), opts(dir, false)).load()).events).toEqual([]);
  });
});

describe("one dpek bar read per refresh", () => {
  const combined = (dir: string, extra: Record<string, unknown> = {}) => ({ ...opts(dir), combined: "auto" as const, ...extra });

  it("reads the whole bar with one process and asks for Fabric again only after its TTL", async () => {
    const dir = scratch();
    const log = join(dir, "calls.txt");
    writeFileSync(log, "");
    let t = 1_000_000;
    const loader = new BarLoader(stubRunner({ FAKE_DPEK_CALLS: log, FAKE_DPEK_BAR: "1" }), combined(dir, { now: () => t }));
    const m = await loader.load();
    expect(m.story?.id).toBe(1234);
    expect(m.pr).toMatchObject({ id: 45 });
    expect(m.fabric?.failed).toHaveLength(1);
    expect(m.watching).toBe(true);
    expect(m.events).toHaveLength(2);
    expect((await loader.load()).fabric?.failed).toHaveLength(1); // from the cache
    t += 61_000;
    await loader.load();
    expect(calls(log)).toEqual(["bar --fabric", "bar", "bar --fabric"]);
  });

  it("falls back to the separate reads once for a CLI without bar", async () => {
    const dir = scratch();
    const log = join(dir, "calls.txt");
    writeFileSync(log, "");
    const loader = new BarLoader(stubRunner({ FAKE_DPEK_CALLS: log }), combined(dir));
    expect((await loader.load()).pr?.id).toBe(45);
    await loader.load();
    expect(calls(log).filter((c) => c.startsWith("bar"))).toEqual(["bar --fabric"]);
    expect(calls(log).filter((c) => c === "status")).toHaveLength(2);
  });

  it("asks Fabric once per branch when the branch has no workspace, until a refresh or branch change invalidates", async () => {
    for (const mode of ["combined", "separate"] as const) {
      const dir = scratch();
      const log = join(dir, "calls.txt");
      writeFileSync(log, "");
      let t = 1_000_000;
      const env = { FAKE_DPEK_CALLS: log, FAKE_DPEK_FAIL: "fabric", ...(mode === "combined" ? { FAKE_DPEK_BAR: "1" } : {}) };
      const loader = new BarLoader(stubRunner(env), mode === "combined" ? combined(dir, { now: () => t }) : { ...opts(dir), now: () => t });
      for (let i = 0; i < 4; i++) {
        expect((await loader.load()).fabric).toBeNull();
        t += 10 * 60_000; // far past the 60 s TTL
      }
      const fabricAsks = () => calls(log).filter((c) => c === "bar --fabric" || c === "fabric failures").length;
      expect(fabricAsks(), mode).toBe(1);
      loader.invalidate();
      await loader.load();
      expect(fabricAsks(), mode).toBe(2);
    }
  });
});

describe("status answers that are not a repository", () => {
  const answering = (status: unknown, combined: boolean) => {
    const run = async (args: string[]) => {
      if (args[0] === "bar") {
        if (!combined) throw new (await import("../src/cli")).CliError("failed", "unknown command 'bar'");
        return JSON.stringify({ status, checks: null, fabric: null, watching: null, events: [] });
      }
      return JSON.stringify(args[0] === "status" ? status : []);
    };
    return new BarLoader(run, { cwd: "x", fabric: false, fabricTtlMs: 60_000, combined: "auto" });
  };

  it("a folder without git is no repository, not a branch called (no branch) with Start story", async () => {
    const none = { repository: null, folder: "C:/notes", next: "dpek repos local" };
    for (const combined of [true, false]) {
      await expect(answering(none, combined).load()).rejects.toMatchObject({ kind: "no-repo", message: "Not a git repository: open a repository to see its story, pull request and pipeline." });
    }
  });

  it("the folder of a worktree set names the set and sends the user to one of its repositories", async () => {
    const set = { set: { folder: "C:/wt/202-set", story: 202, branch: "feature/202-set-demo", repos: [{ name: "ra", path: "C:/wt/202-set/ra", branch: "feature/202-set-demo" }, { name: "rb", path: "C:/wt/202-set/rb", branch: "feature/202-set-demo" }] } };
    for (const combined of [true, false]) {
      await expect(answering(set, combined).load()).rejects.toMatchObject({ kind: "no-repo", message: "Worktree set: open one of its 2 repositories (feature/202-set-demo) to see its story, pull request and pipeline." });
    }
    // what to do comes first, whatever the length of the branch name (the bar shows the start of the sentence)
    const long = { set: { ...set.set, branch: "feature/4711-orders-reconciliation-export-for-the-finance-team" } };
    await expect(answering(long, true).load()).rejects.toMatchObject({ message: expect.stringMatching(/^Worktree set: open one of its 2 repositories \(/) });
  });
});
