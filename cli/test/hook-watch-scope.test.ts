import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp } from "./helpers.js";

const args = ["hook", "watch", "--command", "dpek commit --push", "--delay", "1"];

function pair(firstDir: string, secondDir: string) {
  const first = ctxFor(firstDir, fakeFetch([]).fn);
  const second = ctxFor(secondDir, fakeFetch([]).fn);
  const config = tmp();
  for (const { ctx } of [first, second]) {
    ctx.env.DPEK_CONFIG_HOME = config;
    ctx.stdin = () => "{}";
  }
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  first.ctx.sleep = async () => {
    entered.resolve();
    await finish.promise;
    throw new Error("End synthetic watch before any polling");
  };
  let admitted = false;
  second.ctx.sleep = async () => {
    admitted = true;
    throw new Error("End synthetic watch before any polling");
  };

  return async (between?: () => void) => {
    const running = main(args, first.ctx);
    try {
      expect(await Promise.race([entered.promise.then(() => "delay"), running.then(() => "exited")])).toBe("delay");
      between?.();
      expect(await main(args, second.ctx)).toBe(0);
      return admitted;
    } finally {
      finish.resolve();
      await running;
    }
  };
}

it("allows a watcher in another checkout with the same branch", async () => {
  const a = makeRepo().dir, b = makeRepo().dir;
  sh(a, ["switch", "-c", "topic/retention"]);
  sh(b, ["switch", "-c", "topic/retention"]);
  expect(await pair(a, b)()).toBe(true);
});

it("deduplicates the same branch even from a checkout subdirectory", async () => {
  const dir = makeRepo().dir;
  const nested = join(dir, "nested");
  mkdirSync(nested);
  expect(await pair(dir, nested)()).toBe(false);
});

it("keeps the same watcher when a tag has the branch name", async () => {
  const dir = makeRepo().dir;
  sh(dir, ["switch", "-c", "topic/retention"]);
  expect(await pair(dir, dir)(() => sh(dir, ["tag", "topic/retention"]))).toBe(false);
});

it.each([
  ["topic/retention", "topic-retention"],
  [`topic-${"x".repeat(81)}-a`, `topic-${"x".repeat(81)}-b`],
])("keeps distinct branches separate (%s, %s)", async (a, b) => {
  const dir = makeRepo().dir;
  sh(dir, ["switch", "-c", a]);
  expect(await pair(dir, dir)(() => sh(dir, ["switch", "-c", b]))).toBe(true);
});
