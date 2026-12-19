import { spawn, type ChildProcess } from "./proc";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, resolve, win32 } from "node:path";
import { perfLog, trackedExecFile } from "./perf/probe";

const perfEnv = (): Record<string, string> => {
  const dir = perfLog()?.dir;
  return dir ? { DPEK_PERF_LOG: dir } : {};
};

/** The oldest CLI that has every `--json` read the extension uses. */
export const MIN_CLI_VERSION = "1.0.0";
export const INSTALL_COMMAND = "npm i -g data-platform-engineering-kit";

/** no-repo: the folder is not a repository (no git, or the folder of a worktree set): nothing to show, not a failure. */
export type CliFailure = "missing" | "old" | "timeout" | "failed" | "no-repo";

export class CliError extends Error {
  constructor(
    readonly kind: CliFailure,
    message: string,
    readonly exitCode?: number,
  ) {
    super(message);
  }
}

export interface CliConfig {
  /** The command, `dpek` by default. */
  command: string;
  /** Arguments put before the real ones (used by the tests to run a stub with node). */
  prefixArgs?: string[];
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}

export type Runner = (args: string[], cwd: string) => Promise<string>;

/** How one dpek call starts. `verbatim`: the arguments are one command line for cmd.exe, already escaped for it. */
export interface CliStart {
  file: string;
  args: string[];
  verbatim?: boolean;
}

/** What `dpek` is on this Windows PC: a program, node with the script of npm's shim (`before`), or a .cmd that needs cmd.exe. */
interface Found {
  file: string;
  before: string[];
  cmd?: boolean;
}

const RUNS = [".com", ".exe", ".bat", ".cmd"];
/** Nothing to look up: not Windows, or a program Windows starts itself. */
const startsItself = (command: string, platform: NodeJS.Platform) => platform !== "win32" || /\.(exe|com)$/i.test(command);
const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);

/**
 * A variable as Windows reads it: names differ only in case and the first in sorted order wins, as node does for a child.
 * Sorted by UTF-16 code unit, as node sorts them (PATH before Path); localeCompare would put Path first.
 */
const envOf = (env: NodeJS.ProcessEnv, name: string) => {
  const key = Object.keys(env).sort((a, b) => (a < b ? -1 : Number(a > b))).find((k) => k.toUpperCase() === name);
  return key ? env[key] : undefined;
};

/** The file cmd.exe would start for `command`: PATH folder by folder, PATHEXT in order. Not the working folder: a repository could carry its own dpek.cmd. */
async function onPath(command: string, cwd: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const listed = (envOf(env, "PATHEXT") ?? "").toLowerCase().split(";").filter((e) => RUNS.includes(e));
  const exts = listed.length ? listed : RUNS;
  const names = RUNS.includes(extname(command).toLowerCase()) ? [command] : exts.map((e) => command + e);
  const dirs = /[\\/]/.test(command) ? [cwd] : (envOf(env, "PATH") ?? "").split(";").map((d) => d.replace(/^"|"$/g, "")).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const file = resolve(dir, name);
      if (await isFile(file)) return file;
    }
  }
  return undefined;
}

/** The script npm's shim starts with node (its last line: `"%_prog%" "%dp0%\node_modules\...\cli.js" %*`), when `file` is that shim. */
async function shimScript(file: string): Promise<string | undefined> {
  const text = await readFile(file, "utf8").catch(() => "");
  const m = /"%_prog%"\s+"%dp0%\\([^"%\r\n]+\.[cm]?js)"\s+%\*\s*$/i.exec(text);
  if (!m || !/SET "_prog=node"/i.test(text)) return undefined;
  const script = join(dirname(file), m[1]);
  return (await isFile(script)) ? script : undefined;
}

async function find(command: string, cwd: string, env: NodeJS.ProcessEnv): Promise<Found | undefined> {
  const file = await onPath(command, cwd, env);
  if (!file) return undefined;
  if (!/\.(cmd|bat)$/i.test(file)) return { file, before: [] };
  const script = await shimScript(file);
  const beside = join(dirname(file), "node.exe");
  const node = !script ? undefined : (await isFile(beside)) ? beside : await onPath("node", cwd, env);
  return script && node && /\.(exe|com)$/i.test(node) ? { file: node, before: [script] } : { file, before: [], cmd: true };
}

const found = new Map<string, Promise<Found | undefined>>();

/** `find`, remembered per command and PATH. Each later call costs one stat (no process): a dpek that was updated, moved or removed while the window is open is looked up again. */
async function located(command: string, cwd: string, env: NodeJS.ProcessEnv): Promise<Found | undefined> {
  const key = [/[\\/]/.test(command) ? resolve(cwd, command) : command, envOf(env, "PATH"), envOf(env, "PATHEXT")].join("\n");
  const look = () => {
    const p = find(command, cwd, env);
    found.set(key, p);
    return p;
  };
  let f = await (found.get(key) ?? look());
  if (f && !(await isFile(f.before[0] ?? f.file))) f = await look();
  // not found is not remembered: the user may install dpek while the window is open
  if (!f) found.delete(key);
  return f;
}

// cmd.exe reads these as syntax, also inside quotes once a quote of the text itself closes them
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/**
 * One argument for a .cmd file: quoted as the program behind it reads it (backslashes before a quote doubled), then every
 * character cmd.exe reads as syntax escaped, twice, because the .cmd file hands `%*` to cmd.exe once more. A line break
 * cannot be carried: it becomes a space.
 */
function cmdArgument(arg: string): string {
  const quoted = `"${argvText(arg.replace(/[\r\n]+/g, " "))}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

/** Text inside quotes as a program's C runtime reads it back: backslashes before a quote and at the end doubled, the quote escaped. A loop, not a regular expression: one pass also over a long run of backslashes. */
function argvText(text: string): string {
  let out = "";
  let run = 0;
  for (const ch of text) {
    if (ch === "\\") {
      run++;
      continue;
    }
    out += ch === '"' ? `${"\\".repeat(2 * run + 1)}"` : "\\".repeat(run) + ch;
    run = 0;
  }
  return out + "\\".repeat(2 * run);
}

/**
 * How `dpek <args>` starts. On Windows npm installs dpek as dpek.cmd, which only cmd.exe can run, and cmd.exe reads
 * & | < > % ^ and quotes in a search text or a branch name as its own syntax. So the shim is read once and node starts
 * its script directly: no cmd.exe, one process less per call. Any other .cmd or .bat still goes through cmd.exe, with
 * every argument escaped for it. Throws a CliError of kind missing when the command is not on PATH.
 */
export async function cliStart(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<CliStart> {
  if (startsItself(command, platform)) return { file: command, args };
  const f = await located(command, cwd, env);
  if (!f) throw new CliError("missing", `dpek was not found. Install it with: ${INSTALL_COMMAND}`);
  if (!f.cmd) return { file: f.file, args: [...f.before, ...args] };
  return { file: envOf(env, "COMSPEC") || "cmd.exe", args: ["/d", "/s", "/c", `"${[f.file.replace(CMD_META, "^$1"), ...args.map(cmdArgument)].join(" ")}"`], verbatim: true };
}

/** Hands `use` how the CLI starts: at once where nothing is looked up (not Windows, an .exe), else after the look on PATH. */
export function withCliStart(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, use: (start: CliStart) => void, fail: (e: Error) => void, platform: NodeJS.Platform = process.platform): void {
  if (startsItself(command, platform)) return use({ file: command, args });
  cliStart(command, args, cwd, env, platform).then(use).catch(fail);
}

/**
 * taskkill by its full path, worked out once, as dpek and node are by `located`: it comes with Windows in System32, so
 * no folder on PATH can put another taskkill first.
 */
const TASKKILL = win32.join(envOf(process.env, "SYSTEMROOT") || "C:\\Windows", "System32", "taskkill.exe");

/**
 * Stops a timed-out CLI with everything it started. Through a launcher the child is cmd.exe: killing only it leaves node
 * and its git running, and they keep the output pipes open, so the call never ended (a git push waiting for a sign-in
 * made "Create Pull Requests" do nothing, without a message). taskkill finds that tree through the child, so the child
 * itself is killed only once taskkill is done: killed first, the rest ran on and still made the pull request.
 */
export function killTree(child: Pick<ChildProcess, "pid" | "kill">, platform: NodeJS.Platform = process.platform): void {
  const kill = () => {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  };
  if (platform !== "win32" || !child.pid) return kill();
  try {
    spawn(TASKKILL, ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true, stdio: "ignore" }).on("error", kill).on("exit", kill);
  } catch {
    // taskkill is missing: the child itself still ends
    kill();
  }
}

/** Runs `dpek <args>` once, with a time limit. The extension has no other way to read data. */
export function makeRunner(cfg: CliConfig, platform: NodeJS.Platform = process.platform): Runner {
  return (args, cwd) =>
    new Promise((resolve, reject) => {
      // DPEK_PERF_LOG: the CLI appends its network calls and child processes to the performance log (src/perf)
      const env = { ...process.env, ...perfEnv(), ...cfg.env, NO_COLOR: "1" };
      // our own time limit: it settles the call at the limit, also when a grandchild keeps the pipes open
      let settled = false;
      let child: ChildProcess | undefined;
      const settle = (f: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        f();
      };
      const timer = setTimeout(() => settle(() => {
        if (child) killTree(child, platform);
        reject(new CliError("timeout", `dpek ${args.join(" ")} took longer than ${Math.round(cfg.timeoutMs / 1000)} s`));
      }), cfg.timeoutMs);
      const begin = (start: CliStart) => {
        if (settled) return;
        child = trackedExecFile(
          start.file,
          start.args,
          { cwd, windowsHide: true, maxBuffer: 8 * 1024 * 1024, windowsVerbatimArguments: start.verbatim, env },
          (err, stdout, stderr) => settle(() => {
            if (!err) return resolve(stdout);
            const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: number | string };
            if (e.code === "ENOENT") {
              // what was remembered is gone (node moved): the next call looks on PATH again
              found.clear();
              return reject(new CliError("missing", `dpek was not found. Install it with: ${INSTALL_COMMAND}`));
            }
            if (e.killed) return reject(new CliError("timeout", `dpek ${args.join(" ")} took longer than ${Math.round(cfg.timeoutMs / 1000)} s`));
            const text = `${stderr || ""}${stdout || ""}`.trim();
            // only a shell in between says this about dpek; from a dpek that node started it is the CLI's own line (az or git is missing)
            const viaShell = start.verbatim || platform !== "win32";
            if (viaShell && /not recognized as an internal or external command|command not found/i.test(text)) return reject(new CliError("missing", `dpek was not found. Install it with: ${INSTALL_COMMAND}`));
            reject(new CliError("failed", text.split(/\r?\n/).filter(Boolean).slice(-3).join(" ") || `dpek ${args.join(" ")} failed`, typeof e.code === "number" ? e.code : undefined));
          }),
          { cmd: cfg.prefixArgs?.length ? "dpek" : cfg.command, args },
        );
      };
      // a stub run with prefix args (node, in the tests) starts as it is
      if (cfg.prefixArgs?.length) begin({ file: cfg.command, args: [...cfg.prefixArgs, ...args] });
      else withCliStart(cfg.command, args, cwd, env, begin, (e) => settle(() => reject(e)), platform);
    });
}

/** Runs a `--json` read and parses it. */
export async function readJson<T>(run: Runner, args: string[], cwd: string): Promise<T> {
  const out = await run([...args, "--json"], cwd);
  const text = out.trim();
  const start = text.search(/[[{]/);
  try {
    return JSON.parse(start > 0 ? text.slice(start) : text) as T;
  } catch {
    throw new CliError("failed", `dpek ${args.join(" ")} did not print JSON`);
  }
}

const num = (s: string) => s.split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);

/** true when `version` (like 1.0.2 or 1.1.0-next.5) is at least `min`. */
export function versionAtLeast(version: string, min: string): boolean {
  const a = num(version);
  const b = num(min);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

export const CLI_VERSION_KEY = "dpek.cliVersion";
const CLI_VERSION_TTL_MS = 24 * 3_600_000;

/** The version `checkCli` found, per CLI command, kept in the extension's global state. */
export interface CachedCliVersion {
  command: string;
  version: string;
  at: number;
}

/** True when the same command was checked less than a day ago and was new enough: no `dpek --version` needed. */
export function cliVersionStillKnown(known: CachedCliVersion | undefined, command: string, now: number): boolean {
  return !!known && known.command === command && now - known.at < CLI_VERSION_TTL_MS && now >= known.at && versionAtLeast(known.version, MIN_CLI_VERSION);
}

/** Throws a CliError of kind missing or old with the one clear message. */
export async function checkCli(run: Runner, cwd: string): Promise<string> {
  const out = (await run(["--version"], cwd)).trim();
  const m = out.match(/\d+\.\d+\.\d+\S*/);
  if (!m) throw new CliError("failed", `dpek --version printed '${out.slice(0, 60)}'`);
  if (!versionAtLeast(m[0], MIN_CLI_VERSION)) throw new CliError("old", `dpek ${m[0]} is too old (need ${MIN_CLI_VERSION} or newer). Update it with: ${INSTALL_COMMAND}`);
  return m[0];
}
