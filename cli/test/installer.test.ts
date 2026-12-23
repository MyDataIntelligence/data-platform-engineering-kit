import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tmp } from "./helpers.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const has = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: "utf8" }).status === 0;
const ps = ["powershell", "pwsh"].find((c) => has(c, ["-NoProfile", "-Command", "exit 0"]));
const sh = has("sh", ["-c", "exit 0"]);

/**
 * An environment whose only node prints `version` (no node at all without one), for the scripts of `kind`. Its npm fails, so a
 * check that let the installer through would still install nothing.
 */
function fakeNode(kind: "cmd" | "sh", version?: string): NodeJS.ProcessEnv {
  const bin = tmp("dpek-fake-node-");
  const script = (name: string, out: string, code: number) =>
    kind === "cmd"
      ? writeFileSync(join(bin, `${name}.cmd`), `@echo ${out}\r\n@exit /b ${code}\r\n`)
      : writeFileSync(join(bin, name), `#!/bin/sh\necho "${out}"\nexit ${code}\n`, { mode: 0o755 });
  if (version) script("node", version, 0);
  script("npm", "npm must not run in this test", 1);
  const path = Object.entries(process.env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
  const dirs = path.split(delimiter).filter(Boolean);
  const rest = dirs.filter((d) => !["node", "node.exe", "node.cmd"].some((n) => existsSync(join(d, n))));
  // Linux packages can put Node, the shell and sed in the same directory. Keep only the installer dependencies,
  // not the real Node, when that directory was removed from the fake machine's PATH.
  if (process.platform !== "win32") {
    for (const name of ["sh", "sed", "pwsh", "powershell"]) {
      const source = dirs.find((d) => existsSync(join(d, name)));
      if (source && !rest.includes(source)) symlinkSync(join(source, name), join(bin, name));
    }
  }
  return { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH")), PATH: [bin, ...rest].join(delimiter) };
}

const PLAN = ["check that Node 22 or newer", "npm i -g data-platform-engineering-kit@latest", "dpek skills install --global --client all", "dpek sonar setup", "dpek doctor", "dpek speed check (advice only)"];

describe("installers", () => {
  it.skipIf(!ps)("install.ps1 -WhatIf prints the plan and runs nothing", () => {
    const r = spawnSync(ps!, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "install.ps1"), "-WhatIf"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    for (const p of PLAN) expect(r.stdout).toContain(`PLAN: ${p}`);
    expect(r.stdout).not.toContain("==>");
  });

  it.skipIf(!ps)("install.ps1 -WhatIf -Next -Uninstall, and a team package from the environment", () => {
    const run = (args: string[], env: Record<string, string> = {}) =>
      spawnSync(ps!, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "install.ps1"), ...args], { encoding: "utf8", env: { ...process.env, ...env } }).stdout;
    expect(run(["-WhatIf", "-Next"])).toContain("npm i -g data-platform-engineering-kit@next");
    expect(run(["-WhatIf"], { DPEK_PACKAGE: "@org/data-platform-engineering-kit" })).toContain("PLAN: npm i -g @org/data-platform-engineering-kit@latest");
    const un = run(["-WhatIf", "-Uninstall"]);
    expect(un).toContain("PLAN: dpek skills uninstall");
    expect(un).toContain("PLAN: npm rm -g data-platform-engineering-kit");
  });

  it.skipIf(!sh)("install.sh --dry-run prints the same plan and runs nothing", () => {
    const r = spawnSync("sh", [join(root, "install.sh"), "--dry-run"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    for (const p of PLAN) expect(r.stdout).toContain(`PLAN: ${p}`);
    expect(r.stdout).not.toContain("==>");
    expect(spawnSync("sh", [join(root, "install.sh"), "--dry-run", "--next"], { encoding: "utf8" }).stdout).toContain("@next");
    expect(spawnSync("sh", [join(root, "install.sh"), "--dry-run", "--uninstall"], { encoding: "utf8" }).stdout).toContain("PLAN: dpek skills uninstall");
    expect(spawnSync("sh", [join(root, "install.sh"), "--bogus"], { encoding: "utf8" }).status).toBe(2);
  });

  // the same check in both installers, each run by its own shell where that shell is. PowerShell starts the node of the
  // platform it runs on: a node.cmd on Windows, an executable script elsewhere (pwsh on Linux and macOS runs no .cmd)
  const installers = [
    { file: "install.ps1", kind: process.platform === "win32" ? "cmd" : "sh", shell: ps, args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"] },
    { file: "install.sh", kind: "sh", shell: sh ? "sh" : undefined, args: [] },
  ] as const;
  for (const { file, kind, shell, args } of installers) {
    it.skipIf(!shell)(`${file} names the Node it found when that one is too old, says when there is none, and installs nothing`, () => {
      const run = (env: NodeJS.ProcessEnv) => spawnSync(shell!, [...args, join(root, file)], { encoding: "utf8", env });
      const old = run(fakeNode(kind, "v20.11.1"));
      expect(old.stdout).toContain("Node v20.11.1 was found; dpek needs Node 22 or newer.");
      const none = run(fakeNode(kind));
      expect(none.stdout).toContain("Node was not found; dpek needs Node 22 or newer.");
      for (const r of [old, none]) {
        expect(r.status).toBe(1);
        expect(r.stdout).toContain("Install Node 22 or newer yourself");
        expect(r.stdout).not.toContain("==>");
      }
    });
  }

  it("the cmd launcher runs install.ps1 with the execution policy bypassed and passes the flags on", () => {
    const cmd = readFileSync(join(root, "Install-dpek.cmd"), "utf8");
    expect(cmd).toContain("-ExecutionPolicy Bypass");
    expect(cmd).toContain("install.ps1");
    expect(cmd).toContain("%*");
  });

  /** A PC with a fresh Node: npm installs into a prefix whose folder is not on the PATH; npm.ps1 is what `npm` finds first. */
  function freshPc(withShim: boolean) {
    const bin = tmp("dpek-fake-bin-");
    const prefix = join(tmp("dpek-fake-npm-"), "npm prefix");
    mkdirSync(prefix, { recursive: true });
    writeFileSync(join(bin, "node.cmd"), "@echo v22.1.0\r\n");
    // under the default execution policy PowerShell refuses npm.ps1; here it says it was used
    writeFileSync(join(bin, "npm.ps1"), "Write-Host 'npm.ps1 was started'; exit 3\r\n");
    writeFileSync(join(bin, "npm.cmd"), `@if "%1"=="prefix" (echo ${prefix}) else (echo added 1 package)\r\n`);
    if (withShim) writeFileSync(join(prefix, "dpek.cmd"), "@echo dpek %*\r\n@if \"%1\"==\"doctor\" echo FIX  auth: no way to sign in\r\n");
    const run = spawnSync(ps!, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "install.ps1")], {
      encoding: "utf8",
      env: { ...process.env, PATH: [bin, join(process.env.SystemRoot ?? "C:\\Windows", "System32"), join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0")].join(";"), Path: undefined },
    });
    return { prefix, run, out: run.stdout + run.stderr };
  }

  it.skipIf(!ps || process.platform !== "win32")("install.ps1 uses npm.cmd and the dpek of npm's prefix, and says how to put that folder on the PATH (live: three 'not recognized', then Next steps)", () => {
    const { prefix, run, out } = freshPc(true);
    expect(out).not.toContain("npm.ps1 was started");
    expect(out).not.toMatch(/is not recognized/);
    expect(out).toContain("dpek skills install --global --client all");
    expect(out).toContain(`${prefix} is not on your PATH`);
    expect(out).toContain("Sign in: az login");
    expect(out).toContain("In your team repository run: dpek doctor");
    expect(out).not.toContain("run: dpek init");
    expect(run.status).toBe(0);
  });

  it.skipIf(!ps || process.platform !== "win32")("install.ps1 stops with one line and exit 1 when npm left no dpek command; no Next steps", () => {
    const { run, out } = freshPc(false);
    expect(run.status).toBe(1);
    expect(out).toContain("dpek was not installed completely:");
    expect(out).not.toContain("Next steps");
  });

  it("never installs Node silently", () => {
    for (const f of ["install.ps1", "install.sh"]) {
      const t = readFileSync(join(root, f), "utf8");
      expect(t).not.toMatch(/^\s*&?\s*(winget|brew)\s+install/m);
    }
  });
});