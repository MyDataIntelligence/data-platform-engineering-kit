import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GlobalSetupContext } from "vitest/node";
import { buildRepo } from "./world.js";

/**
 * The world every makeRepo() of a run copies, built once in the run's temp folder (it goes with that folder), with the
 * environment the tests get (the run's git identity and config), not with the one of the process that starts them.
 */
export default function setup({ config, provide }: GlobalSetupContext): void {
  const base = mkdtempSync(join(config.env.TEMP ?? tmpdir(), "dpek-world-"));
  buildRepo(base, { ...process.env, ...config.env });
  provide("dpekWorld", base);
}
