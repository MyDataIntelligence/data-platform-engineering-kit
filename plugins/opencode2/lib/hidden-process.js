// dpek (opencode 2.0): the only way the dpek plugins start a process. Every child is hidden on Windows (`windowsHide: true`)
// unless the caller asks for a window with `windowsHide: false`. A hidden `detached` child with nothing inherited starts
// without `detached` on Windows: DETACHED_PROCESS gives it no console at all, so the node.exe that cmd.exe starts for
// `dpek.cmd` got a new, visible console (a "node" window for a second or two). Without it, `windowsHide` is CREATE_NO_WINDOW:
// one hidden console for the whole tree. `unref()` still lets opencode go on without waiting, but such a child now ends when
// opencode ends: without `detached` it is in the job object of opencode's process, which ends its children when it closes. Fine
// for what the plugins start this way (`dpek chats close-idle --auto`, `opencode api ... compact`: short, and of no use without
// the opencode service); a start that must outlive opencode needs `detached` and no cmd.exe shim (node.exe with dpek's cli.js
// itself). The CLI's lib/proc.ts keeps `detached` for that reason (its background starts outlive the command).
// plugins/opencode2/lib/hidden-process.js and plugins/opencode2-sidebar/hidden-process.js are the same file (a test keeps them
// so), one for each folder opencode loads from. Not a plugin itself: opencode loads only the files directly in its
// plugin folder, and only tui.tsx from the sidebar folder.
import * as cp from "node:child_process";

/** stdio that leaves the child no handle of the parent: "pipe", "ignore" or nothing said. */
export function nothingInherited(stdio) {
  const own = (x) => x === undefined || x === null || x === "pipe" || x === "ignore" || x === "overlapped" || x === "ipc";
  return Array.isArray(stdio) ? stdio.every(own) : own(stdio);
}

/** The options a child starts with: hidden unless `windowsHide: false`; on Windows no `detached` for a hidden child. */
export function hiddenOptions(options, platform = process.platform) {
  const o = { ...(options || {}) };
  if (o.windowsHide === undefined) o.windowsHide = true;
  if (platform === "win32" && o.detached && o.windowsHide && nothingInherited(o.stdio)) delete o.detached;
  return o;
}

/** child_process.spawn(command, args?, options?) with hiddenOptions. */
export function spawn(command, args, options) {
  if (!Array.isArray(args)) return cp.spawn(command, hiddenOptions(args));
  return cp.spawn(command, args, hiddenOptions(options));
}

/** child_process.execFile(file, args?, options?, callback?) with hiddenOptions. */
export function execFile(file, args, options, callback) {
  if (typeof args === "function") return cp.execFile(file, [], hiddenOptions(undefined), args);
  if (!Array.isArray(args)) return cp.execFile(file, [], hiddenOptions(args), options);
  if (typeof options === "function") return cp.execFile(file, args, hiddenOptions(undefined), options);
  return cp.execFile(file, args, hiddenOptions(options), callback);
}
