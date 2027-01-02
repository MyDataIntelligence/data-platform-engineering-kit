import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { streamCli } from "../src/bar/searchAll";
import { cliStart, makeRunner } from "../src/cli";

/** The file npm writes for `dpek` on Windows (cmd-shim), next to its global node_modules. */
const NPM_SHIM = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  "",
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ") ELSE (",
  '  SET "_prog=node"',
  "  SET PATHEXT=%PATHEXT:;.JS;=;%",
  ")",
  "",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\data-platform-engineering-kit\\dist\\cli.js" %*',
  "",
].join("\r\n");

/** Stands in for the CLI: prints the arguments it was given. */
const ECHO_ARGS = "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n";

/** Text a user can type as a search, a branch name, a folder or a prompt: none of it may be read by cmd.exe. */
const HOSTILE = [
  '"Sales & Marketing"',
  '"a|b"',
  '"<div>"',
  'x"&echo>pwned.txt&"',
  '"x & echo INJECTED> injected.txt & rem "',
  "C:\\git\\repos\\",
  "C:\\git\\my repos\\",
  'a\\"b',
  'a\\\\"b',
  '\\"\\\\',
  "100%TEMP%",
  "a^b",
  "it's (new) !now!",
  "",
];

describe.runIf(process.platform === "win32")("dpek on Windows: arguments never go through cmd.exe as text", () => {
  let root: string;
  let work: string;
  let env: NodeJS.ProcessEnv;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "dpek win shell "));
    const script = join(root, "npm", "node_modules", "data-platform-engineering-kit", "dist", "cli.js");
    mkdirSync(dirname(script), { recursive: true });
    writeFileSync(script, ECHO_ARGS);
    writeFileSync(join(root, "npm", "dpek.cmd"), NPM_SHIM);
    // a team's own launcher: not npm's shim, so it still needs cmd.exe
    mkdirSync(join(root, "my tools"));
    writeFileSync(join(root, "my tools", "echo.js"), ECHO_ARGS);
    writeFileSync(join(root, "my tools", "dpek-wrap.cmd"), '@echo off\r\nnode "%~dp0echo.js" %*\r\n');
    work = join(root, "work");
    mkdirSync(work);
    env = { PATH: `${join(root, "npm")};${process.env.PATH}` };
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("starts npm's shim as node with the CLI's script, without cmd.exe", async () => {
    const start = await cliStart("dpek", ["status", "--json"], work, { ...process.env, ...env });
    expect(start.file.toLowerCase()).toMatch(/node\.exe$/);
    expect(start.args).toEqual([join(root, "npm", "node_modules", "data-platform-engineering-kit", "dist", "cli.js"), "status", "--json"]);
    expect(start.verbatim).toBeFalsy();
  });

  it("hands every argument over as it was typed, and runs nothing from it", async () => {
    const run = makeRunner({ command: "dpek", timeoutMs: 30_000, env });
    for (const text of [...HOSTILE, "line 1\nline 2"]) {
      const out = await run(["search", "all", "--text", text, "--json"], work);
      expect(JSON.parse(out), text).toEqual(["search", "all", "--text", text, "--json"]);
    }
    expect(readdirSync(work)).toEqual([]);
  });

  it("the same for a search that is read while it runs", async () => {
    for (const text of ['"Sales & Marketing"', 'x"&echo>pwned.txt&"', "C:\\git\\my repos\\", "100%TEMP%"]) {
      const r = await streamCli("dpek", ["search", "all", "--text", text, "--stream", "--json"], work, () => undefined, undefined, { ...process.env, ...env }).done;
      expect(JSON.parse(r.stdout), text).toEqual(["search", "all", "--text", text, "--stream", "--json"]);
    }
    expect(readdirSync(work)).toEqual([]);
  });

  it("a search that is stopped while dpek is still looked up starts no process", async () => {
    let started = 0;
    const s = streamCli("dpek", ["search", "all"], work, () => undefined, (() => started++) as never, { ...process.env, ...env });
    s.stop();
    expect(await s.done).toMatchObject({ stopped: true });
    expect(started).toBe(0);
  });

  it("a launcher that is not npm's shim still runs through cmd.exe, with every argument escaped for it", async () => {
    const run = makeRunner({ command: join(root, "my tools", "dpek-wrap.cmd"), timeoutMs: 30_000 });
    for (const text of HOSTILE) {
      const out = await run(["search", "all", "--text", text, "--json"], work);
      expect(JSON.parse(out), text).toEqual(["search", "all", "--text", text, "--json"]);
    }
    // cmd.exe cannot carry a line break in an argument: it becomes a space, the rest of the call stays
    expect(JSON.parse(await run(["--title", "line 1\r\nline 2", "--json"], work))).toEqual(["--title", "line 1 line 2", "--json"]);
    expect(readdirSync(work)).toEqual([]);
  });

  it("says missing, with the install command, when dpek is not on PATH (no process, no sentence of cmd.exe)", async () => {
    const run = makeRunner({ command: "dpek-does-not-exist-xyz", timeoutMs: 5000 });
    await expect(run(["--version"], work)).rejects.toMatchObject({ kind: "missing", message: expect.stringContaining("npm i -g data-platform-engineering-kit") });
  });

  it("finds a dpek that was installed after the first look", async () => {
    const late = join(root, "late");
    mkdirSync(late);
    const run = makeRunner({ command: "dpek-late", timeoutMs: 30_000, env: { PATH: `${late};${process.env.PATH}` } });
    await expect(run(["--version"], work)).rejects.toMatchObject({ kind: "missing" });
    writeFileSync(join(late, "dpek-late.cmd"), '@echo off\r\nnode "%~dp0..\\my tools\\echo.js" %*\r\n');
    expect(JSON.parse(await run(["--version"], work))).toEqual(["--version"]);
  });
});

// only the command line is built here, no process starts: this runs on every platform
describe("a launcher through cmd.exe: the command line it gets", () => {
  let dir: string;
  let launcher: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "dpek-cmd-line-"));
    launcher = join(dir, "wrap.cmd");
    writeFileSync(launcher, "@echo off\r\n");
    mkdirSync(join(dir, "empty"));
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  /** The line cmd.exe gets, without its ^ escapes (two rounds for an argument, one for the launcher). */
  const line = async (command: string, args: string[], env: NodeJS.ProcessEnv = {}) => {
    const start = await cliStart(command, args, dir, env, "win32");
    expect(start.verbatim).toBe(true);
    return start.args[3].replace(/\^(.)/g, "$1").replace(/\^(.)/g, "$1");
  };
  /** One argument as it stands in that line, in its quotes. */
  const quoted = async (arg: string) => (await line(launcher, [arg])).slice(`"${launcher} `.length, -1);

  it("doubles backslashes only before a quote and at the end, as the program's C runtime reads them back", async () => {
    expect(await quoted("a\\b\\c")).toBe('"a\\b\\c"');
    expect(await quoted('a\\"b')).toBe('"a\\\\\\"b"');
    expect(await quoted('a\\\\"b')).toBe('"a\\\\\\\\\\"b"');
    expect(await quoted('"')).toBe('"\\""');
    expect(await quoted("C:\\git\\my repos\\")).toBe('"C:\\git\\my repos\\\\"');
    expect(await quoted("\\\\")).toBe('"\\\\\\\\"');
    expect(await quoted('\\"\\')).toBe('"\\\\\\"\\\\"');
    expect(await quoted("line 1\r\n\r\nline 2")).toBe('"line 1 line 2"');
    expect(await quoted("")).toBe('""');
  });

  it("a long run of backslashes is quoted in one pass", async () => {
    const long = `${"\\".repeat(100_000)}x`;
    const t0 = Date.now();
    expect(await quoted(long)).toBe(`"${long}"`);
    expect(await quoted(`${"\\".repeat(100_000)}"`)).toBe(`"${"\\".repeat(200_001)}""`);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("of PATH and Path it reads the one node hands to a child: the first by code unit, PATH", async () => {
    for (const env of [{ Path: join(dir, "empty"), PATH: dir }, { PATH: dir, Path: join(dir, "empty") }]) {
      expect(await line("wrap", [], env)).toBe(`"${launcher}"`);
    }
  });
});

/** Stands in for a CLI that hangs: writes its own process id and that of a process it started, then waits. */
const HANG = [
  'const { spawn } = require("node:child_process");',
  'const kid = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "inherit" });',
  'require("node:fs").writeFileSync(process.env.PIDS_FILE, JSON.stringify([process.pid, kid.pid]));',
  "setTimeout(() => {}, 120000);",
  "",
].join("\n");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ok: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end && !ok(); ) await new Promise((r) => setTimeout(r, 100));
  return ok();
};

describe.runIf(process.platform === "win32")("dpek on Windows: a stopped call ends the CLI and everything it started", () => {
  let root: string;
  let pidsFile: string;
  let env: NodeJS.ProcessEnv;
  const pids = (): number[] => (existsSync(pidsFile) ? JSON.parse(readFileSync(pidsFile, "utf8")) : []);

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "dpek-win-kill-"));
    const script = join(root, "npm", "node_modules", "data-platform-engineering-kit", "dist", "cli.js");
    mkdirSync(dirname(script), { recursive: true });
    writeFileSync(script, HANG);
    writeFileSync(join(root, "npm", "package.json"), "{}");
    writeFileSync(join(root, "npm", "dpek.cmd"), NPM_SHIM);
    writeFileSync(join(root, "npm", "hang.js"), HANG);
    writeFileSync(join(root, "npm", "dpek-wrap.cmd"), '@echo off\r\nnode "%~dp0hang.js" %*\r\n');
    pidsFile = join(root, "pids.json");
    env = { PATH: `${join(root, "npm")};${process.env.PATH}`, PIDS_FILE: pidsFile };
  });

  afterEach(() => {
    for (const pid of pids()) if (alive(pid)) process.kill(pid);
    rmSync(pidsFile, { force: true });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  for (const command of ["dpek", "dpek-wrap"]) {
    it(`a call at its time limit (${command === "dpek" ? "npm's shim" : "a launcher through cmd.exe"})`, async () => {
      const run = makeRunner({ command, timeoutMs: 5000, env });
      await expect(run(["pr", "create"], root)).rejects.toMatchObject({ kind: "timeout" });
      const started = pids();
      expect(started).toHaveLength(2);
      expect(await until(() => !started.some(alive), 10_000), `still running: ${started.filter(alive)}`).toBe(true);
    });
  }

  it("a search that a newer one replaced", async () => {
    const s = streamCli("dpek", ["search", "all"], root, () => undefined, undefined, { ...process.env, ...env });
    expect(await until(() => pids().length === 2, 20_000)).toBe(true);
    const started = pids();
    s.stop();
    expect(await s.done).toMatchObject({ stopped: true });
    expect(await until(() => !started.some(alive), 10_000), `still running: ${started.filter(alive)}`).toBe(true);
  });
});
