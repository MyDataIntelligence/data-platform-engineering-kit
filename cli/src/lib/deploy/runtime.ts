import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { pathShells, runCommand } from "../preflight/exec.js";
import { spawnSync } from "../proc.js";
import type { Quality } from "./ciPlan.js";
import { fail, hash, inside } from "./model.js";
import type { Job, Vars } from "./pipeline.js";
import { atomic, home, read } from "./store.js";

export interface Runtime {
  python: string;
  version: string;
  git: string;
  shell?: string;
}

export function systemEnv(env: NodeJS.ProcessEnv, dir: string): Vars {
  const clean: Vars = {};
  for (const key of ["SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "SYSTEMDRIVE", "ProgramFiles", "ProgramFiles(x86)", "LANG", "LC_ALL"])
    if (env[key]) clean[key] = env[key]!;
  const path = (env.PATH ?? env.Path ?? "").split(delimiter).filter(isAbsolute);
  return { ...clean, PATH: path.join(delimiter), HOME: dir, USERPROFILE: dir, TEMP: dir, TMP: dir, TMPDIR: dir, XDG_CONFIG_HOME: dir,
    PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1", PYTHONNOUSERSITE: "1", PIP_DISABLE_PIP_VERSION_CHECK: "1",
    PIP_NO_INPUT: "1", PIP_CONFIG_FILE: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: "0" };
}

export function runtime(env: NodeJS.ProcessEnv, dir: string): Runtime {
  const minimal = systemEnv(env, dir);
  const shells = pathShells(minimal);
  const git = shells.which("git");
  if (!git) fail("Git is missing from PATH.");
  for (const name of ["python3.12", "python3", "python", ...(process.platform === "win32" ? ["py"] : [])]) {
    const exe = shells.which(name);
    if (!exe || /[\\/]WindowsApps[\\/]/i.test(exe)) continue;
    const r = spawnSync(exe, [...(name === "py" ? ["-3.12"] : []), "-I", "-S", "-c",
      "import sys; print(sys.version.split()[0]); print(sys.executable)"], { cwd: dir, env: minimal, encoding: "utf8", timeout: 10_000 });
    const [version, python] = String(r.stdout || "").trim().split(/\r?\n/);
    if (r.status === 0 && /^3\.12\.\d+$/.test(version) && python && isAbsolute(python))
      return { python, version, git, shell: shells.which("pwsh") };
  }
  fail("Python 3.12 is required. Install it with venv support and check PATH.");
}

export function cacheKey(r: Runtime, digest: string, install: boolean, platform = process.platform) {
  return hash(JSON.stringify([platform, process.arch, r.version, realpathSync(r.python), digest, install]));
}

/** Use one cache component so nested Windows site-packages stay below the legacy path limit. */
export function buildPythonCachePath(env: NodeJS.ProcessEnv, targetKey: string, key: string) {
  return home(env, "python", hash(JSON.stringify(["venv-cache-v2", targetKey, key])));
}

/** A private venv in its final location. Its readiness file is published last, after pip check.
 * Incomplete installs can be rebuilt under the same workspace lease. */
export async function preparePython(env: NodeJS.ProcessEnv, job: Job, targetKey: string, install: boolean, signal: AbortSignal, log: (msg: string) => void, quality?: Quality) {
  const dir = inside(job.dir, "tmp");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const clean = systemEnv(env, dir);
  const r = runtime(env, dir);
  const key = cacheKey(r, job.digest, install);
  const root = buildPythonCachePath(env, targetKey, key);
  const ready = inside(root, "ready.json");
  const marker = inside(root, "owned");
  const python = join(root, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const check = () => {
    if (!existsSync(python) || !existsSync(join(root, "pyvenv.cfg"))) return false;
    const p = spawnSync(python, ["-I", "-c", "import sys,pip; print(sys.prefix); print(sys.version.split()[0])"],
      { cwd: dir, env: clean, encoding: "utf8", timeout: 12_000 });
    const [prefix, version] = String(p.stdout || "").trim().split(/\r?\n/);
    return p.status === 0 && resolve(prefix) === resolve(root) && version === r.version;
  };
  async function execute(file: string, args: string[], label: string, cwd = dir) {
    const run = await runCommand({ file, args, display: label }, { cwd, env: clean, signal, onLine: line => {
      if (/^(error|fatal|warning):/i.test(line)) log(line);
    }, timeoutMs: 15 * 60_000 });
    if (run.code !== 0) fail(`${label} failed (exit ${run.code}). Check Python 3.12 venv, space and package sources.`);
  }
  if (existsSync(root)) {
    if (!existsSync(marker) || !statSync(marker).isFile()) fail("The Python cache is not owned by DPEK. Inspect its path.");
    let warm = false;
    try {
      if (read<{ key: string }>(ready)?.key === key && check()) {
        await execute(python, ["-I", "-m", "pip", "check"], "Cached dependency check");
        warm = true;
      }
    } catch { /* Do not reuse a damaged environment. */ }
    if (warm) { log(`Using cached Python ${r.version} environment`); return python; }
    if (signal.aborted) fail("Cancelled during setup");
    log("Repairing an incomplete Python environment");
    rmSync(root, { force: true, recursive: true });
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
  log(`Preparing isolated Python ${r.version}`);
  await execute(r.python, ["-I", "-m", "venv", root], "Python 3.12 venv");
  if (!check()) fail("The new virtual environment did not pass the isolation check.");
  if (install) {
    const wheelDir = env.DPEK_DEPLOY_WHEELS;
    if (wheelDir && (!isAbsolute(wheelDir) || !statSync(wheelDir).isDirectory())) fail("DPEK_DEPLOY_WHEELS must be an absolute local wheel directory");
    const pip = ["-I", "-m", "pip", "install", "--disable-pip-version-check", "--no-cache-dir",
      ...(wheelDir ? ["--no-index", "--find-links", wheelDir] : [])];
    async function project(from: string, specs: string[], label: string) {
      const build = inside(dir, "package");
      cpSync(from, build, { recursive: true, filter: path => basename(path) !== ".git" });
      try { await execute(python, [...pip, ...specs], label, build); }
      finally { rmSync(build, { recursive: true, force: true }); }
    }
    if (quality?.upgradePip || job.steps.some(s => s.inline?.includes("pip install --upgrade pip"))) await execute(python, [...pip, "--upgrade", "pip"], "venv pip upgrade");
    if (!quality || quality.project) {
      const extra = quality?.project;
      if (quality && !quality.projectDir) fail("Missing CI installation directory.");
      await project(quality?.projectDir ?? job.central.dir, [extra && extra !== "base" ? `.[${extra}]` : "."],
        quality ? "CI project installation" : "Shared project installation");
    }
    if (quality?.requirements) {
      const path = inside(job.consumer.dir, quality.requirements);
      for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        if (!/^(?:\.(?:\[[\w,-]+\])?|[\w.-]+(?:\[[\w,-]+\])?(?:\s*(?:==|~=|>=|<=|!=|>|<)\s*[\w.*+-]+(?:,\s*(?:==|~=|>=|<=|!=|>|<)\s*[\w.*+-]+)*)?)(?:\s*;\s*[\w'" ()=<>.!-]+)?$/.test(line))
          fail("The requirements file contains a custom source or unsupported option. Use the online job.");
      }
      await project(job.consumer.dir, ["-r", quality.requirements], "CI project requirements");
    }
    if (quality?.packages.length) await execute(python, [...pip, ...new Set(quality.packages)], "CI tools");
    await execute(python, ["-I", "-m", "pip", "check"], "Installed dependency check");
  }
  atomic(ready, { key, version: r.version });
  return python;
}
