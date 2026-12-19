import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { execFile, hiddenOptions, spawn } from "../src/proc";

describe("every process of the extension starts hidden (src/proc.ts)", () => {
  it("windowsHide is on unless the caller asks for a window", () => {
    expect(hiddenOptions(undefined)).toEqual({ windowsHide: true });
    expect(hiddenOptions({ cwd: "x" })).toEqual({ cwd: "x", windowsHide: true });
    // the terminal of "Open chat" is a window on purpose: detached and visible stay as they are
    expect(hiddenOptions({ detached: true, stdio: "ignore", windowsHide: false })).toEqual({ detached: true, stdio: "ignore", windowsHide: false });
  });

  it("a hidden detached child keeps detached (without it Windows ends it when VS Code closes)", () => {
    expect(hiddenOptions({ detached: true, stdio: "ignore", shell: true })).toEqual({ detached: true, stdio: "ignore", shell: true, windowsHide: true });
  });

  it("spawn and execFile run through it", async () => {
    const out = await new Promise<string>((res, rej) => execFile(process.execPath, ["-e", "process.stdout.write('ok')"], {}, (e, so) => (e ? rej(e) : res(so))));
    expect(out).toBe("ok");
    const code = await new Promise<number | null>((res) => spawn(process.execPath, ["-e", "0"]).on("exit", res));
    expect(code).toBe(0);
  });

  it("no file in src reaches child_process except src/proc.ts", () => {
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && p !== join(__dirname, "..", "src", "proc.ts") && /from\s+["'](node:)?child_process["']|require\(\s*["'](node:)?child_process["']\s*\)|import\(\s*["'](node:)?child_process["']\s*\)/.test(readFileSync(p, "utf8"))) bad.push(p);
      }
    };
    walk(join(__dirname, "..", "src"));
    expect(bad).toEqual([]);
  });
});
