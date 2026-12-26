import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh } from "./helpers.js";

const args = ["hook", "watch", "--client", "opencode", "--command", "dpek commit --push", "--delay", "1"];

function setup() {
  const { dir } = makeRepo();
  sh(dir, ["remote", "remove", "origin"]);
  const branch = sh(dir, ["branch", "--show-current"]);
  const a = ctxFor(dir, fakeFetch([]).fn);
  const b = ctxFor(dir, fakeFetch([]).fn);
  // OpenCode starts the watcher with stdin closed. A Windows test worker can leave its pipe open.
  for (const { ctx } of [a, b]) ctx.stdin = () => "";
  b.ctx.env = a.ctx.env;
  const sessions = join(a.ctx.env.DPEK_CONFIG_HOME!, "sessions");
  mkdirSync(sessions, { recursive: true });
  const key = createHash("sha256").update(JSON.stringify([realpathSync.native(dir), branch])).digest("hex");
  const lease = join(sessions, `watch-${key}.json`);
  return { a, b, lease };
}

describe("hook watcher lease", () => {
  it("reclaims a fresh lease after its own writer process exited", async () => {
    const { a, lease } = setup();
    const previous = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" });
    expect(previous.status).toBe(0);
    writeFileSync(lease, JSON.stringify({ pid: previous.pid }));
    const wait = vi.fn(async () => {});
    a.ctx.sleep = wait;
    expect(await main(args, a.ctx)).toBe(0);
    expect(wait).toHaveBeenCalledOnce();
    expect(existsSync(lease)).toBe(false);
  });

  it("keeps a fresh live lease through another start and releases its own lease on exit", async () => {
    const { a, b, lease } = setup();
    const entered = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    a.ctx.sleep = () => { entered.resolve(); return resumed.promise; };
    const first = main(args, a.ctx);
    try {
      await entered.promise;
      const before = readFileSync(lease, "utf8");
      const wait = vi.fn(async () => {});
      b.ctx.sleep = wait;
      expect(await main(args, b.ctx)).toBe(0);
      expect(wait).not.toHaveBeenCalled();
      expect(readFileSync(lease, "utf8")).toBe(before);
    } finally {
      resumed.resolve();
      await first;
    }
    expect(existsSync(lease)).toBe(false);
  });

  it("does not remove a replacement lease when the expired owner exits", async () => {
    const { a, b, lease } = setup();
    const entered = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    const enteredAgain = Promise.withResolvers<void>();
    const resumedAgain = Promise.withResolvers<void>();
    a.ctx.sleep = () => { entered.resolve(); return resumed.promise; };
    b.ctx.sleep = () => { enteredAgain.resolve(); return resumedAgain.promise; };
    const first = main(args, a.ctx);
    let next;
    try {
      await entered.promise;
      const original = readFileSync(lease, "utf8");
      const ago = new Date(Date.now() - 96 * 60_000);
      utimesSync(lease, ago, ago);
      next = main(args, b.ctx);
      await enteredAgain.promise;
      const replacement = readFileSync(lease, "utf8");
      expect(replacement).not.toBe(original);
      resumed.resolve();
      expect(await first).toBe(0);
      expect(readFileSync(lease, "utf8")).toBe(replacement);
    } finally {
      resumed.resolve();
      resumedAgain.resolve();
      await first;
      await next;
    }
    expect(existsSync(lease)).toBe(false);
  });
});
