// The `dpek` command on Windows is three small files npm writes next to its global node_modules: dpek (sh), dpek.cmd and
// dpek.ps1. An `npm i -g` that is stopped half-way (an update while dpek runs, a shell timeout that kills npm) leaves them
// moved aside as `.dpek-XXXXXXXX`, `.dpek.cmd-XXXXXXXX`, `.dpek.ps1-XXXXXXXX` and the command is gone from the PATH in the
// middle of a chat. This module sees that state and puts the three files back. Files only: one readdir, no process.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { configHome } from "./configHome.js";

export const SHIM_NAMES = ["dpek", "dpek.cmd", "dpek.ps1"] as const;
export type ShimName = (typeof SHIM_NAMES)[number];

/** What every shim starts: the CLI inside the global package, relative to the folder of the shims. */
const TARGET = "node_modules/data-platform-engineering-kit/dist/cli.js";

/** npm's name for a file it moved aside during an install: `.<name>-<8 letters or digits>`. */
const LEFTOVER = /^\.(dpek(?:\.cmd|\.ps1)?)-[A-Za-z0-9]{6,10}$/;

/**
 * The three shims exactly as npm (cmd-shim) writes them for `"bin": { "dpek": "dist/cli.js" }`.
 * The .cmd file has Windows line ends, the other two Unix ones, like npm's.
 */
export function shimTexts(): Record<ShimName, string> {
  const sh = [
    "#!/bin/sh",
    `basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")`,
    "",
    "case `uname` in",
    "    *CYGWIN*|*MINGW*|*MSYS*)",
    "        if command -v cygpath > /dev/null 2>&1; then",
    '            basedir=`cygpath -w "$basedir"`',
    "        fi",
    "    ;;",
    "esac",
    "",
    'if [ -x "$basedir/node" ]; then',
    `  exec "$basedir/node"  "$basedir/${TARGET}" "$@"`,
    "else ",
    `  exec node  "$basedir/${TARGET}" "$@"`,
    "fi",
    "",
  ].join("\n");
  const cmd = [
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
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${TARGET.replace(/\//g, "\\")}" %*`,
    "",
  ].join("\r\n");
  const ps1 = [
    "#!/usr/bin/env pwsh",
    "$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent",
    "",
    '$exe=""',
    'if ($PSVersionTable.PSVersion -lt "6.0" -or $IsWindows) {',
    "  # Fix case when both the Windows and Linux builds of Node",
    "  # are installed in the same directory",
    '  $exe=".exe"',
    "}",
    "$ret=0",
    'if (Test-Path "$basedir/node$exe") {',
    "  # Support pipeline input",
    "  if ($MyInvocation.ExpectingInput) {",
    `    $input | & "$basedir/node$exe"  "$basedir/${TARGET}" $args`,
    "  } else {",
    `    & "$basedir/node$exe"  "$basedir/${TARGET}" $args`,
    "  }",
    "  $ret=$LASTEXITCODE",
    "} else {",
    "  # Support pipeline input",
    "  if ($MyInvocation.ExpectingInput) {",
    `    $input | & "node$exe"  "$basedir/${TARGET}" $args`,
    "  } else {",
    `    & "node$exe"  "$basedir/${TARGET}" $args`,
    "  }",
    "  $ret=$LASTEXITCODE",
    "}",
    "exit $ret",
    "",
  ].join("\n");
  return { dpek: sh, "dpek.cmd": cmd, "dpek.ps1": ps1 };
}

/** Is this text a working shim of `name`: it starts the CLI of the global package, in the form of that file type. */
export function isValidShim(name: ShimName, text: string): boolean {
  const t = text.replace(/\\/g, "/");
  if (!t.includes(TARGET)) return false;
  return name === "dpek" ? t.startsWith("#!") && t.includes("exec ") : name === "dpek.cmd" ? /%dp0%/i.test(t) && t.includes("%*") : t.includes("$basedir") && t.includes("$args");
}

/**
 * The folder that holds the global shims on Windows, from a path inside the installed package
 * (`<folder>\node_modules\data-platform-engineering-kit\dist\cli.js`): the parent of that node_modules. Undefined when this is not a
 * global npm install on Windows: another platform (npm links the command there), a checkout, a package inside another
 * node_modules (a project's dependency, pnpm's store) or a folder with its own package.json (a project).
 */
export function globalShimDir(pathInPackage: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== "win32") return undefined;
  const m = /^(.+?)[\\/]node_modules[\\/]data-platform-engineering-kit(?:[\\/].*)?$/i.exec(pathInPackage);
  if (!m) return undefined;
  const dir = m[1];
  if (/(^|[\\/])node_modules([\\/]|$)/i.test(dir)) return undefined;
  if (existsSync(join(dir, "package.json"))) return undefined;
  return dir;
}

/** The path of the running code (dist/run.js in the package; src/lib in a checkout, which is no global install). */
export const runningFrom = (): string => fileURLToPath(import.meta.url);

export interface ShimPlan {
  /** real shims that are not there */
  missing: ShimName[];
  /** a leftover that is a working shim: gets its real name back */
  rename: { from: string; to: ShimName }[];
  /** no usable leftover: written from npm's standard text */
  write: ShimName[];
  /** leftovers that are of no use (their real shim exists, or it is put back from another file) */
  remove: string[];
}

/**
 * What to do in the shim folder, from its file names: pure. `valid(leftover, name)` says whether a leftover file holds a
 * working shim of `name`. With all three shims and no leftover the plan is empty.
 * @example planShims([".dpek-bcIsVXMa", ".dpek.cmd-wHz11ySN", "dpek.ps1", "node_modules"], () => true)
 * // { missing: ["dpek", "dpek.cmd"], rename: [{ from: ".dpek-bcIsVXMa", to: "dpek" }, { from: ".dpek.cmd-wHz11ySN", to: "dpek.cmd" }], write: [], remove: [] }
 */
export function planShims(names: string[], valid: (leftover: string, name: ShimName) => boolean): ShimPlan {
  const have = new Set(names.map((n) => n.toLowerCase()));
  const plan: ShimPlan = { missing: [], rename: [], write: [], remove: [] };
  for (const name of SHIM_NAMES) {
    const leftovers = names.filter((n) => LEFTOVER.exec(n)?.[1] === name).sort();
    if (have.has(name)) {
      plan.remove.push(...leftovers);
      continue;
    }
    plan.missing.push(name);
    const good = leftovers.find((l) => valid(l, name));
    if (good) plan.rename.push({ from: good, to: name });
    else plan.write.push(name);
    plan.remove.push(...leftovers.filter((l) => l !== good));
  }
  return plan;
}

export interface ShimState {
  dir: string;
  plan: ShimPlan;
  /** leftover files of a half-done npm install are in the folder */
  leftovers: boolean;
}

/** The state of the shim folder (one readdir; a leftover is read only when its shim is missing). Undefined: unreadable. */
export function shimState(dir: string): ShimState | undefined {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  const valid = (leftover: string, name: ShimName) => {
    try {
      return isValidShim(name, readFileSync(join(dir, leftover), "utf8"));
    } catch {
      return false;
    }
  };
  return { dir, plan: planShims(names, valid), leftovers: names.some((n) => LEFTOVER.test(n)) };
}

/**
 * Puts the missing shims back (rename a working leftover, else write npm's text) and removes the leftovers that are of no
 * use. Returns the shims put back; a file that cannot be written is skipped (the next run tries again), never an error.
 */
export function repairShims(state: ShimState): ShimName[] {
  const { dir, plan } = state;
  const done: ShimName[] = [];
  const texts = shimTexts();
  for (const r of plan.rename) {
    try {
      renameSync(join(dir, r.from), join(dir, r.to));
      done.push(r.to);
    } catch {
      // a scanner holds the leftover: the standard text does the same
      try {
        writeFileSync(join(dir, r.to), texts[r.to], "utf8");
        done.push(r.to);
      } catch {
        /* next run */
      }
    }
  }
  for (const name of plan.write) {
    try {
      writeFileSync(join(dir, name), texts[name], { encoding: "utf8", mode: 0o755 });
      done.push(name);
    } catch {
      /* next run */
    }
  }
  for (const l of plan.remove) {
    // only when its real shim is there now: a leftover is never the last copy that goes
    const name = LEFTOVER.exec(l)?.[1];
    if (name && existsSync(join(dir, name))) rmSync(join(dir, l), { force: true });
  }
  return SHIM_NAMES.filter((n) => done.includes(n));
}

/** How to start dpek while the command is gone: node with the CLI file of the global package. */
export const nodeCommand = (dir: string): string => `node "${join(dir, ...TARGET.split("/"))}"`;

export const repairedLine = (dir: string, done: ShimName[]): string =>
  `dpek: the dpek command was gone from ${dir} (npm left a half-done update: .dpek-* files); put back ${done.join(", ")}. dpek works again in this shell.`;

/**
 * `dpek doctor`: the shims of a global install on Windows. Undefined when there is nothing to say (no global npm install
 * on Windows). FIX names the one command that repairs it, started through node because `dpek` itself is gone then.
 */
export function shimsCheck(pathInPackage: string, platform: NodeJS.Platform = process.platform): { name: string; status: "OK" | "FIX"; detail: string; fix?: string } | undefined {
  const dir = globalShimDir(pathInPackage, platform);
  const state = dir ? shimState(dir) : undefined;
  if (!dir || !state) return undefined;
  if (!state.plan.missing.length) return { name: "shims", status: "OK", detail: `${SHIM_NAMES.join(", ")} in ${dir}` };
  return {
    name: "shims",
    status: "FIX",
    detail: `the dpek command is gone from ${dir}: ${state.plan.missing.join(", ")} missing${state.leftovers ? " (npm left a half-done update: .dpek-* files)" : ""}`,
    fix: `${nodeCommand(dir)} doctor --fix`,
  };
}

/** `dpek doctor --fix` and `dpek update`: repair now. The line to print, or "" when nothing was missing (or no global install). */
export function fixShims(pathInPackage: string, platform: NodeJS.Platform = process.platform): string {
  const dir = globalShimDir(pathInPackage, platform);
  const state = dir ? shimState(dir) : undefined;
  if (!dir || !state) return "";
  const done = state.plan.missing.length || state.plan.remove.length ? repairShims(state) : [];
  return done.length ? repairedLine(dir, done) : "";
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The end of every dpek run on Windows, at most once a day (a stamp file in the config home): leftovers of a half-done
 * npm update and no real shim => put back, one line for stderr. "" otherwise. Only acts on that state: a folder without
 * leftovers is left alone (dpek doctor --fix repairs that on request). Never throws.
 */
export function dailyShimRepair(env: NodeJS.ProcessEnv, now = Date.now(), pathInPackage = runningFrom(), platform: NodeJS.Platform = process.platform): string {
  try {
    const dir = globalShimDir(pathInPackage, platform);
    if (!dir) return "";
    const stamp = join(configHome(env), "shims-checked");
    try {
      const last = Date.parse(readFileSync(stamp, "utf8").trim());
      if (now - last < DAY_MS && now >= last) return "";
    } catch {
      /* never checked */
    }
    try {
      mkdirSync(dirname(stamp), { recursive: true });
      writeFileSync(stamp, new Date(now).toISOString(), "utf8");
    } catch {
      /* no config home to write: check again next run */
    }
    const state = shimState(dir);
    if (!state || !state.leftovers || !state.plan.missing.length) return "";
    const done = repairShims(state);
    return done.length ? repairedLine(dir, done) : "";
  } catch {
    return "";
  }
}
