import { createRequire } from "node:module";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { afterAll } from "vitest";

/**
 * Every folder a test file makes with mkdtempSync in the temp folder is removed after that file: the repositories the
 * tests leave behind add up to thousands, and they slow the antivirus and the tests themselves.
 */
const fs = createRequire(import.meta.url)("node:fs") as typeof import("node:fs");
const made: string[] = [];
const mkdtemp = fs.mkdtempSync;
fs.mkdtempSync = ((prefix: string, options?: Parameters<typeof mkdtemp>[1]) => {
  const dir = mkdtemp(prefix, options) as string;
  if (dir.startsWith(tmpdir())) made.push(dir);
  return dir;
}) as typeof fs.mkdtempSync;
syncBuiltinESMExports();

afterAll(() => {
  for (const dir of made.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      /* still in use by a process of the test: the temp folder's own cleanup takes it */
    }
  }
});
