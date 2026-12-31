import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Ctx } from "./context.js";
import { configHome } from "./configHome.js";

/** Only this OpenCode chat's local watchers. No process signals and no remote cancellation. */
export async function sessionWatch(ctx: Ctx, id: string | undefined, work: (child: Ctx) => Promise<void>, turn?: AbortSignal): Promise<void> {
  if (!id || !/^[\w-][\w.-]{0,79}$/.test(id)) return work(ctx);
  const dir = join(configHome(ctx.env), "sessions");
  const marker = join(dir, `handed-off-${id}.json`);
  if (existsSync(marker)) return;
  const leases = join(dir, "watching-" + id);
  mkdirSync(leases, { recursive: true });
  const lease = join(leases, String(process.pid));
  writeFileSync(lease, "", { mode: 0o600 });
  const controller = new AbortController();
  const signal = turn ? AbortSignal.any([controller.signal, turn]) : controller.signal;
  const poll = setInterval(() => { if (existsSync(marker)) controller.abort(); }, 200);
  try {
    if (existsSync(marker)) return;
    await work({
      ...ctx,
      sleep: ctx.sleep ?? (ms => sleep(ms, undefined, { signal })),
      fetch: (input, init) => ctx.fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal }),
    });
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    clearInterval(poll);
    rmSync(lease, { force: true });
  }
}
