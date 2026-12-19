import { spawnSync } from "./proc.js";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { venvFolders } from "./commit.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { findProjects, targetChoice, type DbtProject, type ProfileTarget, type Route, type TargetChoice } from "./fabric-dbt.js";
import { redact } from "./fabric-redact.js";
import { git, mergeBase, repoRoot } from "./git.js";
import { setFolderOf } from "./e2e/state.js";
import { readSetFile } from "./setFile.js";
import { targetHere } from "./baseBranch.js";

/** Local dbt: find the project, find the CLI (project venv first), run it without a shell and read its output. */
export const READ_VERBS = ["test", "compile", "show", "ls", "deps", "debug", "parse", "freshness", "docs"] as const;
/** Verbs that write to the warehouse; on a Fabric adapter they stay behind `dpek fabric dbt run` (workspace guard). */
export const WRITE_VERBS = ["build", "run", "seed", "snapshot", "run-operation", "retry"] as const;
export const VERBS: readonly string[] = [...WRITE_VERBS, ...READ_VERBS];

export interface Spawned {
  status: number;
  stdout: string;
  stderr: string;
}
export type SpawnFn = (cmd: string, args: string[], cwd: string, timeoutMs: number) => Spawned;

const ANSI = /\u001b\[[0-9;]*m/g;
export const clean = (s: string): string => redact(s.replace(ANSI, "").replace(/\r\n/g, "\n"));

/** `.env` next to the project: passed to dbt, never printed. */
export function dotEnv(dir: string): Record<string, string> {
  const f = join(dir, ".env");
  if (!existsSync(f)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith("#")) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

export function spawnWith(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): SpawnFn {
  return (cmd, args, cwd, timeoutMs) => {
    const r = spawnSync(cmd, args, {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      shell: false,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...env, ...extra, DO_NOT_TRACK: "1", DBT_SEND_ANONYMOUS_USAGE_STATS: "False", DBT_USE_COLORS: "False" },
    });
    // the code says which kind it was (ENOENT: no such program, ETIMEDOUT: stopped at the time limit)
    if (r.error) throw Object.assign(new DpekError(`could not run ${cmd}: ${(r.error as Error).message}`), { code: (r.error as NodeJS.ErrnoException).code });
    return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };
}

/** How to give a project its own dbt, as one line this platform's shells take (PowerShell 5.1 has no `&&`). */
export function installHint(adapter?: string, platform: NodeJS.Platform = process.platform): string {
  const packages = `dbt-core dbt-${adapter && adapter !== "?" ? adapter : "<adapter>"}`;
  return platform === "win32" ? `python -m venv .venv; .venv/Scripts/pip install ${packages}` : `python3 -m venv .venv && .venv/bin/pip install ${packages}`;
}

/** The dbt CLI: the project's virtual environment (`.venv`, `venv`, `.venv-dbt`, also in the repository root), then PATH. */
export function locateDbt(dirs: string[]): string {
  const win = process.platform === "win32";
  for (const d of dirs) {
    for (const venv of [".venv", "venv", ".venv-dbt"]) {
      for (const sub of win ? ["Scripts"] : ["bin"]) {
        const p = join(d, venv, sub, win ? "dbt.exe" : "dbt");
        if (existsSync(p)) return p;
      }
    }
  }
  return "dbt";
}

export interface Project {
  /** repository root (or the working folder outside a repository) */
  root: string;
  /** absolute project folder */
  dir: string;
  info: DbtProject;
}

/** Another project's dbt: the repositories of the set this folder is in (dbt often lives in the `.venv` of the central repo). */
function setRepoDirs(cwd: string): string[] {
  const set = setFolderOf(cwd);
  if (!set) return [];
  return [set, ...(readSetFile(set)?.top.repos ?? []).map((r) => r.path).filter((p): p is string => !!p).map((p) => resolve(set, p))];
}

/** Files this branch changed (committed since its target, uncommitted, untracked), relative to the repository. */
function changedHere(ctx: Ctx, root: string): string[] {
  const out = new Set<string>();
  const add = (s: string) => s.split("\n").filter(Boolean).forEach((f) => out.add(f.replace(/\\/g, "/")));
  try {
    const base = mergeBase(root, targetHere(ctx, root).target);
    if (base) add(git(root, ["diff", "--name-only", base], { allowFail: true }));
    add(git(root, ["diff", "--name-only", "HEAD"], { allowFail: true }));
    add(git(root, ["ls-files", "--others", "--exclude-standard"], { allowFail: true }));
  } catch {
    /* no git: nothing changed */
  }
  return [...out];
}

/** A project that only holds a template or shared components for other projects: never the one meant when there is a choice. */
const TEMPLATE_PROJECT = /(^|[\/_-])(project[_-]?template|templates?|sjabloon|shared[_-]?components?|shared)([\/_-]|$)/i;

/** The dbt project: --project, else the one the working folder is in, else the only one in the repository. */
export function resolveProject(ctx: Ctx, projectArg?: string): Project {
  let root = ctx.cwd;
  try {
    root = repoRoot(ctx.cwd);
  } catch {
    /* outside a repository: the working folder is the root */
  }
  const projects = findProjects(root);
  if (projectArg) {
    const dir = resolve(ctx.cwd, projectArg);
    if (dir !== resolve(root) && !dir.startsWith(resolve(root) + sep)) throw new DpekError("--project must be a folder inside the repository");
    if (!existsSync(join(dir, "dbt_project.yml"))) throw new DpekError(`no dbt_project.yml in ${projectArg}`);
    const info = projects.find((p) => resolve(root, p.path) === dir) ?? findProjects(dir)[0];
    return { root, dir, info: info! };
  }
  let up = resolve(ctx.cwd);
  while (up.startsWith(resolve(root)) && up !== dirname(up)) {
    const hit = projects.find((p) => resolve(root, p.path) === up);
    if (hit) return { root, dir: up, info: hit };
    up = dirname(up);
  }
  if (projects.length === 1) return { root, dir: resolve(root, projects[0].path), info: projects[0] };
  if (!projects.length) throw new DpekError("no dbt project (dbt_project.yml) found in this repository");
  // several: the one holding this branch's changes; a template or shared-components project only when nothing else is left
  const changed = changedHere(ctx, root);
  const inside = (p: DbtProject) => changed.some((f) => p.path === "." || f === p.path || f.startsWith(`${p.path.replace(/\\/g, "/")}/`));
  const real = projects.filter((p) => !TEMPLATE_PROJECT.test(p.path));
  const touched = real.filter(inside);
  const pick = touched.length === 1 ? touched[0] : real.length === 1 ? real[0] : undefined;
  if (pick) return { root, dir: resolve(root, pick.path), info: pick };
  throw new DpekError(`several dbt projects: pass --project <folder> (${projects.map((p) => p.path).join(", ")})`);
}

export interface Runner {
  run: (args: string[], timeoutMs?: number) => Spawned;
  /** dbt without --project-dir (top-level flags such as --version) */
  raw: (args: string[], timeoutMs?: number) => Spawned;
  bin: string;
}

/**
 * The checkouts a worktree borrows from: the main checkout of a linked worktree and the set's source clone. A worktree
 * is made without what git ignores there: the `.venv` with dbt, the project's profiles.yml and its `.env`.
 */
const lenders = (p: Project): string[] => venvFolders(p.root).slice(1);

/** The folder that holds a git-ignored file of the project (profiles.yml, .env): this project folder, else the same one in a lender. */
export function setupDir(p: Project, file: string): string | undefined {
  const rel = relative(p.root, p.dir);
  return [p.dir, ...lenders(p).map((o) => join(o, rel))].find((d) => existsSync(join(d, file)));
}

/** The line that says a borrowed profiles.yml is used, or undefined when the project has its own (or none). */
export function borrowedProfiles(p: Project): string | undefined {
  const dir = setupDir(p, "profiles.yml");
  return dir && dir !== p.dir ? `profiles: ${join(dir, "profiles.yml")} (of the main checkout or source clone: this worktree has none)` : undefined;
}

/** The project's `.env` as dbt gets it. */
export const projectEnv = (p: Project): Record<string, string> => dotEnv(setupDir(p, ".env") ?? p.dir);

/** A runner bound to one project: dbt with --project-dir, the project's profiles.yml and `.env`, and no tracking. `again`: the dpek command a time-out names. */
export function dbtRunner(ctx: Ctx, p: Project, again: (verb: string) => string = (verb) => `dpek dbt ${verb}`): Runner {
  const rel = relative(p.root, p.dir);
  const dirs = [...new Set([p.dir, p.root, ...lenders(p).flatMap((o) => [join(o, rel), o]), ...setRepoDirs(ctx.cwd)].map((d) => resolve(d)))];
  const bin = locateDbt(dirs);
  const start = ctx.spawn ?? spawnWith(ctx.env, projectEnv(p));
  // no dbt, or one that was stopped at the time limit: a sentence with the next step instead of the raw error of the spawn
  const spawn: SpawnFn = (cmd, args, cwd, timeoutMs) => {
    try {
      return start(cmd, args, cwd, timeoutMs);
    } catch (e) {
      const code = (e as { code?: string }).code;
      // the dpek verb of this call, when it has one (`dbt source freshness` is `dpek dbt freshness`)
      const first = args.find((a) => !a.startsWith("-"));
      const verb = first === "source" ? "freshness" : first;
      if (code === "ENOENT") throw new DpekError(`dbt was not found: no .venv, venv or .venv-dbt with dbt in ${dirs.join(", ")}, and no dbt on the PATH. Install it once: ${installHint(selectedTarget(ctx, p).adapter)} (in ${resolve(lenders(p)[0] ?? p.root)}), then run this again`);
      if (code === "ETIMEDOUT") throw new DpekError(`dbt ${verb ?? args.join(" ")} did not finish within ${Math.round(timeoutMs / 1000)} s and was stopped.${verb ? ` Give it longer: ${again(verb)} --timeout <seconds>` : ""}`);
      throw e;
    }
  };
  return {
    bin,
    raw: (args, timeoutMs = 30_000) => spawn(bin, args, p.dir, timeoutMs),
    run: (args, timeoutMs = 600_000) => {
      const dir = setupDir(p, "profiles.yml");
      return spawn(bin, [...args, "--project-dir", p.dir, ...(dir ? ["--profiles-dir", dir] : [])], p.dir, timeoutMs);
    },
  };
}

/**
 * `dpek fabric dbt` on the project folder `dir` of the repository `root`, set up as `dpek dbt` is: the dbt of the project or
 * of a lender, the folder of profiles.yml (for --profiles-dir) and the environment dbt gets (with the project's `.env`).
 */
export function fabricDbtSetup(ctx: Ctx, root: string, dir: string): { runner: Runner; profilesDir?: string; env: NodeJS.ProcessEnv; borrowed?: string } {
  const p: Project = { root, dir, info: findProjects(dir).find((x) => x.path === ".") ?? { path: ".", name: "?", modelPaths: [], models: 0, dataTests: 0 } };
  return { runner: dbtRunner(ctx, p, () => "dpek fabric dbt run"), profilesDir: setupDir(p, "profiles.yml") ?? ctx.env.DBT_PROFILES_DIR, env: { ...ctx.env, ...projectEnv(p) }, borrowed: borrowedProfiles(p) };
}

export interface Selected {
  profile?: string;
  target?: ProfileTarget;
  adapter: string;
  /** the route of the target; while the target is not known (`name` absent), the Fabric route it can turn out to be */
  route: Route;
  /** the target's name, passed to dbt as --target so dbt uses the one that was checked */
  name?: string;
  from?: TargetChoice["from"];
  /** why the target is not known, and what to do */
  unknown?: string;
  /** the profile's outputs it can be while it is not known */
  candidates: ProfileTarget[];
}

/**
 * The profile target dbt will use: `--target`, DBT_TARGET (the shell, or the project's `.env` that goes to dbt), else the
 * profile's default. Not known (Jinja dpek does not render): the route is that of a Fabric output of the profile, if any.
 */
export function selectedTarget(ctx: Ctx, p: Project, target?: string): Selected {
  const c = targetChoice(setupDir(p, "profiles.yml") ?? p.dir, p.info.profile, { ...ctx.env, ...projectEnv(p) }, target);
  const t = c.target;
  const fabric = c.name ? undefined : c.candidates.find((x) => x.route !== "other");
  return { profile: c.profile ?? p.info.profile, target: t, adapter: t?.adapter ?? "?", route: t?.route ?? fabric?.route ?? "other", name: c.name, from: c.from, unknown: c.unknown, candidates: c.candidates };
}

export const CAPACITY = /TooManyRequestsForCapacity|HTTP.{0,12}\b430\b|status code 430/i;
export const CAPACITY_NOTE = "the Fabric capacity is full (a trial capacity runs one Spark session at a time): list and stop idle sessions with `dpek fabric spark sessions --workspace <ws>` and `dpek fabric spark stop --workspace <ws> --all-mine --dry-run`, then run again";

/** Split a selector into arguments: `a+ b+` selects two sets. A word that looks like a flag is refused. */
export function selectorArgs(value: string | undefined, flag: string): string[] {
  if (!value?.trim()) return [];
  const words = value.trim().split(/\s+/);
  if (words.some((w) => w.startsWith("-"))) throw new DpekError(`--${flag} must not look like a flag`);
  return words;
}

export interface Version {
  core?: string;
  plugins: Record<string, string>;
  raw: string;
}

/** Packages of dbt itself that are no adapter (dbt --version does not list them as plugins). */
const NOT_ADAPTERS = new Set(["core", "adapters", "common", "extractor", "semantic_interfaces", "protos"]);

/**
 * The versions of a dbt in a virtual environment, from the names of its installed packages (dbt_core-1.9.4.dist-info,
 * dbt_fabric-1.9.1.dist-info): no dbt start, which is seconds on a work laptop and also asks PyPI. Undefined for a dbt on the
 * PATH, a venv whose packages cannot be read or whose Python is gone: then dbt --version is asked (and says it cannot start).
 */
export function venvVersion(bin: string): Version | undefined {
  const venv = dirname(dirname(bin));
  if (bin === "dbt" || !venvPythonThere(venv)) return undefined;
  try {
    const libs = process.platform === "win32" ? [join(venv, "Lib", "site-packages")] : readdirSync(join(venv, "lib")).filter((d) => d.startsWith("python")).map((d) => join(venv, "lib", d, "site-packages"));
    const plugins: Record<string, string> = {};
    let core: string | undefined;
    for (const lib of libs.filter(existsSync)) {
      for (const d of readdirSync(lib)) {
        const m = /^dbt_(\w+?)-([\w.+!-]+?)\.dist-info$/i.exec(d);
        if (!m) continue;
        const name = m[1].toLowerCase();
        if (name === "core") core = m[2];
        else if (!NOT_ADAPTERS.has(name)) plugins[name] = m[2];
      }
    }
    return core ? { core, plugins, raw: `core ${core}` } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Python the venv was made from (pyvenv.cfg `executable`, else `home`) is still there: after a Python upgrade or a Store
 * update it is not, and the venv's dbt no longer starts although its packages are all in place.
 */
function venvPythonThere(venv: string): boolean {
  try {
    const cfg = readFileSync(join(venv, "pyvenv.cfg"), "utf8");
    const key = (k: string) => new RegExp(`^\\s*${k}\\s*=\\s*(.+?)\\s*$`, "mi").exec(cfg)?.[1];
    const exe = key("executable");
    if (exe) return existsSync(exe);
    const home = key("home");
    return !!home && (process.platform === "win32" ? ["python.exe"] : ["python3", "python"]).some((n) => existsSync(join(home, n)));
  } catch {
    return false;
  }
}

export function parseVersion(text: string): Version {
  const t = clean(text);
  const core = /Core:[\s\S]*?installed:\s*([\w.\-]+)/.exec(t)?.[1];
  const plugins: Record<string, string> = {};
  const block = /Plugins:\n([\s\S]*?)(?:\n\S|$)/.exec(t)?.[1] ?? "";
  for (const m of block.matchAll(/^\s*-\s*([\w-]+):\s*([\w.\-]+)/gm)) plugins[m[1]] = m[2];
  return { core, plugins, raw: t.split("\n").slice(0, 8).join(" ").trim() };
}
