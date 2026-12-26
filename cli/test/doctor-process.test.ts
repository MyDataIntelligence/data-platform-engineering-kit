import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { spawn } from "../src/lib/proc.js";
import { checkAuthAsync } from "../src/lib/doctor.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

vi.mock("../src/lib/proc.js", async (load) => ({
  ...await load<typeof import("../src/lib/proc.js")>(),
  spawn: vi.fn(),
}));

describe("doctor subprocess stdin", () => {
  it("preserves the auth verdict when either helper exits without reading input", async () => {
    const { ctx } = ctxFor(tmp(), fakeFetch([]).fn);
    ctx.env = {};
    ctx.exec = undefined;
    vi.mocked(spawn).mockImplementation((cmd, _args, options) => {
      const child = new EventEmitter();
      const stdin = new EventEmitter();
      Object.assign(child, {
        stdin: Array.isArray(options?.stdio) && options.stdio[0] === "ignore" ? null : Object.assign(stdin, {
          end: () => queueMicrotask(() => stdin.emit("error", Object.assign(new Error("broken pipe"), { code: "EPIPE" }))),
        }),
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: () => true,
      });
      queueMicrotask(() => child.emit("close", 1));
      return child as unknown as ReturnType<typeof spawn>;
    });
    expect(await checkAuthAsync(ctx)).toMatchObject({ name: "auth", status: "FIX" });
    expect(spawn).toHaveBeenCalledWith("az", expect.any(Array), expect.objectContaining({ stdio: ["ignore", "pipe", "pipe"] }));
    expect(spawn).toHaveBeenCalledWith("git", expect.any(Array), expect.objectContaining({ stdio: ["pipe", "pipe", "pipe"] }));
  });
});
