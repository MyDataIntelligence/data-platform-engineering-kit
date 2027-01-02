import { mkdtempSync } from "node:fs";
import { createHash } from "node:crypto";
import { userInfo, tmpdir } from "node:os";
import { join } from "node:path";
import type { GlobalSetupContext } from "vitest/node";
import { buildRepo } from "./world.js";
import { guardTestRun } from "./run-guard.js";

/**
 * The world every makeRepo() of a run copies, built once in the run's temp folder (it goes with that folder), with the
 * environment the tests get (the run's git identity and config), not with the one of the process that starts them.
 */
export default async function setup({ config, provide }: GlobalSetupContext) {
  // The worker limit is per Vitest process, not per PC. Share one slot across local Windows worktrees.
  let release: (() => void) | undefined;
  if (process.platform === "win32" && !config.watch && !process.env.CI) {
    const user = createHash("sha256").update(userInfo().homedir.toLowerCase()).digest("hex");
    release = await guardTestRun(`\\\\.\\pipe\\dpek-cli-vitest-${user}`);
  }
  try {
    const base = mkdtempSync(join(config.env.TEMP ?? tmpdir(), "dpek-world-"));
    buildRepo(base, { ...process.env, ...config.env });
    provide("dpekWorld", base);
    return release;
  } catch (error) {
    release?.();
    throw error;
  }
}
