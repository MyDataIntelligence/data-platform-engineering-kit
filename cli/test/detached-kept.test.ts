import { afterEach, describe, expect, it, vi } from "vitest";

const calls: unknown[][] = [];
vi.mock("node:child_process", async (orig) => {
  const real = (await orig()) as typeof import("node:child_process");
  const fake = { pid: 1, unref: () => {}, on: () => fake, once: () => fake };
  return { ...real, spawn: (...a: unknown[]) => (calls.push(a), fake), spawnSync: (...a: unknown[]) => (calls.push(a), { pid: 1, status: 0, signal: null, stdout: "", stderr: "", output: [] }) };
});

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  calls.length = 0;
});

describe("a detached background start keeps detached, also on Windows (lib/proc.ts)", () => {
  // Without `detached`, libuv puts the child in its job object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: the watcher, the token
  // refresh, the weekly insights and the Livy reaper would die as soon as the dpek command that started them exits.
  for (const os of ["win32", "linux", "darwin"] as const) {
    it(`on ${os}: watch _run, token refresh, insights and the reaper start detached, hidden and unref'd`, async () => {
      Object.defineProperty(process, "platform", { ...platform, value: os });
      const { spawn } = await import("../src/lib/proc.js");
      spawn(process.execPath, ["cli.js", "watch", "_run", "--id", "mine"], { cwd: "/x", detached: true, stdio: "ignore", windowsHide: true }).unref();
      spawn(process.execPath, ["cli.js", "test", "background-run"], { detached: true, stdio: ["ignore", 5, 5], windowsHide: true });
      // `dpek open vscode`: code.cmd through cmd.exe, and dpek exits right after; detached keeps cmd.exe alive until Code.exe runs
      spawn("code", ["-n", "x"], { detached: true, stdio: "ignore", shell: os === "win32", windowsHide: true });
      expect(calls).toHaveLength(3);
      for (const c of calls) expect(c.at(-1)).toMatchObject({ detached: true, windowsHide: true });
    });
  }
});
