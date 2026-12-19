import * as cp from "node:child_process";

/**
 * The only way the extension starts a process. VS Code's extension host has no console, so on Windows every console program it
 * starts without `windowsHide` (git, dpek, node, taskkill) opened a console window for as long as it ran. Every child here is
 * hidden unless the caller asks for a window with `windowsHide: false` (the terminal that "Open chat" starts). `detached`
 * stays as the caller says, as in the CLI's lib/proc.ts: without it libuv puts the child in a job object that ends it when VS
 * Code closes. A hidden detached start never goes through a `.cmd` shim with a console program behind it (cmd.exe without a
 * console gives that program a visible window).
 */
export function hiddenOptions<T extends object>(options?: T): T & { windowsHide: boolean } {
  const o = { ...(options ?? {}) } as T & { windowsHide?: boolean };
  if (o.windowsHide === undefined) o.windowsHide = true;
  return o as T & { windowsHide: boolean };
}

export type { ChildProcess, ExecFileOptions } from "node:child_process";

/** child_process.spawn with hiddenOptions (the same overloads: pipes when stdio is not said). */
export function spawn(command: string, args: readonly string[], options?: cp.SpawnOptionsWithoutStdio): cp.ChildProcessWithoutNullStreams;
export function spawn(command: string, args: readonly string[], options: cp.SpawnOptions): cp.ChildProcess;
export function spawn(command: string, args: readonly string[], options: cp.SpawnOptions = {}): cp.ChildProcess {
  return cp.spawn(command, args, hiddenOptions(options));
}

type ExecFileCallback = (error: cp.ExecFileException | null, stdout: string, stderr: string) => void;

/** child_process.execFile (text output) with hiddenOptions. */
export function execFile(file: string, args: readonly string[], options: cp.ExecFileOptions, callback: ExecFileCallback): cp.ChildProcess {
  return cp.execFile(file, args, { encoding: "utf8", ...hiddenOptions(options) }, (e, so, se) => callback(e, String(so), String(se)));
}
