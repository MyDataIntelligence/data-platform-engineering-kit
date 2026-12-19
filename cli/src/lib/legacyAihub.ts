import { existsSync, readdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { vscodeUserPrompts } from "./clients.js";
import { MANIFEST, readNorm } from "./install.js";
import type { Item, LegacyDeps, Run, Scan } from "./legacy.js";
import { sha256 } from "./pack.js";
import { spawnSync } from "./proc.js";

/**
 * Everything aihub 2.x put on a machine. Data Platform Engineering Kit is that product under a new name (aihub 2.0.69 became Data Platform Engineering Kit 1.0.0) with a hard
 * switch: another npm package, another command, other folders, and no settings are taken over. So an aihub install next to
 * Data Platform Engineering Kit means every skill, agent, command and plugin twice, a second logon watcher and a second link handler. This file finds
 * what aihub installed, by proof of ownership only (its install record with a checksum per file, its exact registry names,
 * its exact hook commands), and `dpek legacy remove` takes it away. A file the user changed stays and is named.
 * The inventory is in docs/legacy-removal.md ("aihub 2.x"); keep both in step.
 */
export const AIHUB_MANIFEST = ".aihub-manifest.json";
export const AIHUB_PACKAGE = "@ferronhooi/aihub";
export const AIHUB_SETTINGS_PREFIX = "aihub.";
export const AIHUB_EXTENSION_NOTE = "the aihub extension (3.x); Data Platform Engineering Kit's own is FerronHooi.data-platform-engineering-kit";
export const AIHUB_RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const AIHUB_RUN_NAME = "aihub-watch-mine";
export const AIHUB_PROTOCOL_KEY = "HKCU\\Software\\Classes\\aihub";
export const AIHUB_AUMID_KEY = "HKCU\\Software\\Classes\\AppUserModelId\\aihub";
export const AIHUB_DEFAULT_AGENT = "aihub";
/** The hooks aihub wrote for Claude Code, Codex and Copilot: `aihub hook <event> --client <client>`. */
export const isAihubHookCommand = (c: string): boolean => /^aihub hook /.test(c);
/** aihub's rule in opencode's `permission.external_directory`: the proposals folder in its own config home. */
const AIHUB_PROPOSALS_RULE = /(?:^|[\\/])aihub[\\/]stories[\\/]proposals\/\*\*$/;

export const AIHUB_FIX = "dpek legacy remove --dry-run";

const read = (p: string): string => readFileSync(p, "utf8").replace(/^﻿/, "");
const isFile = (p: string) => existsSync(p) && statSync(p).isFile();
const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
const list = (p: string): string[] => (isDir(p) ? readdirSync(p) : []);
const same = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

interface Record_ {
  version: string;
  files: Record<string, string>;
}

function record(dir: string, name: string): Record_ | undefined {
  try {
    const m = JSON.parse(read(join(dir, name))) as Partial<Record_>;
    return m && typeof m === "object" && m.files && typeof m.files === "object" ? { version: String(m.version ?? ""), files: m.files } : undefined;
  } catch {
    return undefined;
  }
}

const sumOf = (file: string): string | undefined => {
  try {
    return sha256(readNorm(file));
  } catch {
    return undefined;
  }
};

/** What of one folder's aihub install record is still aihub's own (unchanged), what the user changed, and what Data Platform Engineering Kit took over. */
export function aihubFilesIn(dir: string, isTeams: (rel: string) => boolean = () => false): { version: string; own: string[]; changed: string[]; teams: string[] } | undefined {
  const old = record(dir, AIHUB_MANIFEST);
  if (!old) return undefined;
  const now = record(dir, MANIFEST)?.files ?? {};
  const own: string[] = [];
  const changed: string[] = [];
  const teams: string[] = [];
  for (const [rel, sum] of Object.entries(old.files)) {
    const cur = sumOf(join(dir, rel));
    if (cur === undefined) continue; // gone already
    if (rel in now) continue; // Data Platform Engineering Kit installed this path since: its own record decides about it
    if (cur !== sum) changed.push(rel);
    else if (isTeams(rel)) teams.push(rel); // unchanged, but git tracks it: the team's copy in the repository
    else own.push(rel);
  }
  return { version: old.version, own, changed, teams };
}

/** Deletes aihub's unchanged files of one folder, the folders that emptied, and the record (kept for files the user changed). */
function removeAihubFiles(dir: string, isTeams?: (rel: string) => boolean): void {
  const old = record(dir, AIHUB_MANIFEST);
  const found = aihubFilesIn(dir, isTeams);
  if (!old || !found) return;
  const root = resolve(dir);
  for (const rel of found.own) {
    const abs = join(dir, rel);
    unlinkSync(abs);
    let d = dirname(resolve(abs));
    while (d.startsWith(root) && d !== root) {
      try {
        if (readdirSync(d).length) break;
        rmdirSync(d);
      } catch {
        break;
      }
      d = dirname(d);
    }
  }
  const keep = Object.fromEntries([...found.changed, ...found.teams].map((rel) => [rel, old.files[rel]]));
  const mf = join(dir, AIHUB_MANIFEST);
  if (Object.keys(keep).length) writeFileSync(mf, JSON.stringify({ version: old.version, files: keep }, null, 2) + "\n", "utf8");
  else unlinkSync(mf);
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    /* in use: left */
  }
}

/** The folders aihub installed into, per client (global, per user). No program is started to find them. */
export function aihubInstallDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Array<{ client: string; kind: string; dir: string }> {
  const home = env.HOME || env.USERPROFILE || homedir();
  const out: Array<{ client: string; kind: string; dir: string }> = [];
  const opencodeHomes = [...new Set([env.OPENCODE_CONFIG_DIR, join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode")].filter((x): x is string => !!x).map((x) => resolve(x)))];
  for (const oc of opencodeHomes) {
    out.push({ client: "opencode", kind: "skills", dir: join(oc, "skills") }, { client: "opencode", kind: "commands", dir: join(oc, "command") });
    out.push({ client: "opencode", kind: "agents", dir: join(oc, "agent") }, { client: "opencode", kind: "agents", dir: join(oc, "agents") });
    out.push({ client: "opencode", kind: "plugins", dir: join(oc, "plugin") }, { client: "opencode", kind: "sidebar plugin", dir: join(oc, "plugins", "aihub") });
    out.push({ client: "opencode", kind: "i-have-adhd", dir: join(oc, "vendor", "i-have-adhd") });
  }
  const codex = env.CODEX_HOME || join(home, ".codex");
  out.push({ client: "codex", kind: "skills", dir: join(codex, "skills") }, { client: "codex", kind: "commands", dir: join(codex, "prompts") }, { client: "codex", kind: "agents", dir: join(codex, "agents") });
  const claude = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  out.push({ client: "claude", kind: "skills", dir: join(claude, "skills") }, { client: "claude", kind: "commands", dir: join(claude, "commands") }, { client: "claude", kind: "agents", dir: join(claude, "agents") });
  const copilot = env.COPILOT_HOME || join(home, ".copilot");
  out.push({ client: "copilot", kind: "skills", dir: join(copilot, "skills") }, { client: "copilot", kind: "agents", dir: join(copilot, "agents") });
  const prompts = vscodeUserPrompts(env, platform);
  if (prompts) out.push({ client: "copilot", kind: "commands", dir: prompts });
  return out;
}

/** The folders `aihub skills install --project` / `--into-repo` wrote in a repository, per client. */
export function aihubProjectDirs(root: string): Array<{ client: string; kind: string; dir: string }> {
  const at = (client: string, kind: string, ...rel: string[]) => ({ client, kind, dir: join(root, ...rel) });
  return [
    at("opencode", "skills", ".opencode", "skills"), at("opencode", "commands", ".opencode", "command"), at("opencode", "agents", ".opencode", "agent"), at("opencode", "agents", ".opencode", "agents"),
    at("opencode", "plugins", ".opencode", "plugin"), at("opencode", "sidebar plugin", ".opencode", "plugins", "aihub"),
    at("copilot", "skills", ".github", "skills"), at("copilot", "commands", ".github", "prompts"), at("copilot", "agents", ".github", "agents"),
    at("claude", "skills", ".claude", "skills"), at("claude", "commands", ".claude", "commands"), at("claude", "agents", ".claude", "agents"),
    at("codex", "skills", ".agents", "skills"), at("codex", "agents", ".codex", "agents"),
  ];
}

/** The repository a folder is in (the folder with `.git`), without starting git. */
function repoRootOf(dir: string): string | undefined {
  let d = resolve(dir);
  for (;;) {
    if (existsSync(join(d, ".git"))) return d;
    const up = dirname(d);
    if (up === d) return undefined;
    d = up;
  }
}

/** The files git tracks below a folder of a repository, relative to that folder (forward slashes). The real git, read-only. */
function trackedBelow(root: string, dir: string): Set<string> {
  const r = spawnSync("git", ["-C", dir, "ls-files", "-z"], { encoding: "utf8", cwd: root });
  return new Set(r.status === 0 ? (r.stdout ?? "").split("\0").filter(Boolean) : []);
}

export const AIHUB_GOKJE_FILE = "aihub-gokje.md";
const GOKJE_BEGIN = "<!-- aihub gokje begin -->";
const GOKJE_END = "<!-- aihub gokje einde -->";
const PREFS_START = /^<!-- aihub personal rules: written by `aihub prefs`/m;

/** A text without aihub's block of the game (Codex's AGENTS.md) and without the line that imports its rule (CLAUDE.md). */
export function withoutAihubGokje(text: string): { text: string; removed: number } {
  const out: string[] = [];
  let inside = false;
  let removed = 0;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (line.trim() === GOKJE_BEGIN) {
      inside = true;
      removed++;
    } else if (line.trim() === GOKJE_END) inside = false;
    else if (inside) continue;
    else if (line.startsWith("@") && line.trim().endsWith(AIHUB_GOKJE_FILE)) removed++;
    else out.push(line);
  }
  if (!removed) return { text, removed };
  while (out.length && !out[0].trim()) out.shift();
  while (out.length && !out[out.length - 1].trim()) out.pop();
  return { text: out.length ? out.join("\n").replace(/\n{3,}/g, "\n\n") + "\n" : "", removed };
}

/** opencode.json without what aihub put there: `default_agent: "aihub"` and its proposals rule. Null: not plain JSON. */
export function withoutAihubConfig(text: string): { text: string; changes: string[] } | null {
  let cfg: Record<string, any>;
  try {
    cfg = JSON.parse(text.replace(/^﻿/, "")) as Record<string, any>;
  } catch {
    return null;
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return null;
  const changes: string[] = [];
  if (cfg.default_agent === AIHUB_DEFAULT_AGENT) {
    delete cfg.default_agent;
    changes.push('"default_agent": "aihub"');
  }
  if (Array.isArray(cfg.instructions) && cfg.instructions.some((x: unknown) => typeof x === "string" && /(?:^|[\\/])aihub-gokje\.md$/.test(x))) {
    cfg.instructions = cfg.instructions.filter((x: unknown) => !(typeof x === "string" && /(?:^|[\\/])aihub-gokje\.md$/.test(x)));
    if (!cfg.instructions.length) delete cfg.instructions;
    changes.push(`the rule file ${AIHUB_GOKJE_FILE} from "instructions"`);
  }
  const ext = cfg.permission?.external_directory;
  if (ext && typeof ext === "object") {
    for (const k of Object.keys(ext)) {
      if (!AIHUB_PROPOSALS_RULE.test(k)) continue;
      delete ext[k];
      changes.push(`the external_directory rule ${k}`);
    }
    if (Object.keys(ext).length === 0) delete cfg.permission.external_directory;
    if (Object.keys(cfg.permission).length === 0) delete cfg.permission;
  }
  return { text: changes.length ? JSON.stringify(cfg, null, 2) + "\n" : text, changes };
}

type HookGroup = { hooks?: Array<Record<string, unknown>> };

/** A Claude Code settings.json or Codex hooks.json without aihub's hook groups; the user's own stay. Null: not plain JSON. */
export function withoutAihubHooks(text: string): { text: string; removed: number } | null {
  let root: Record<string, any>;
  try {
    root = JSON.parse(text.replace(/^﻿/, "")) as Record<string, any>;
  } catch {
    return null;
  }
  if (!root || typeof root !== "object" || Array.isArray(root) || !root.hooks || typeof root.hooks !== "object") return root && typeof root === "object" ? { text, removed: 0 } : null;
  let removed = 0;
  const ours = (g: HookGroup) => Array.isArray(g?.hooks) && g.hooks.length > 0 && g.hooks.every((h) => isAihubHookCommand(String(h.command ?? h.bash ?? "")));
  for (const event of Object.keys(root.hooks)) {
    const groups = root.hooks[event];
    if (!Array.isArray(groups)) continue;
    const kept = (groups as HookGroup[]).filter((g) => {
      if (!ours(g)) return true;
      removed++;
      return false;
    });
    if (kept.length) root.hooks[event] = kept;
    else delete root.hooks[event];
  }
  if (Object.keys(root.hooks).length === 0) delete root.hooks;
  return { text: removed ? JSON.stringify(root, null, 2) + "\n" : text, removed };
}

/** The global npm installs of the old package, found from the PATH (the folder of the `aihub` shim, or `../lib` of it). */
export function aihubNpmInstalls(env: NodeJS.ProcessEnv): Array<{ dir: string; version: string }> {
  const out = new Map<string, string>();
  for (const d of (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean)) {
    for (const dir of [join(d, "node_modules", "@ferronhooi", "aihub"), join(d, "..", "lib", "node_modules", "@ferronhooi", "aihub")]) {
      try {
        const pkg = JSON.parse(read(join(dir, "package.json"))) as { name?: string; version?: string };
        if (pkg.name === AIHUB_PACKAGE) out.set(resolve(dir), String(pkg.version ?? ""));
      } catch {
        /* not here */
      }
    }
  }
  return [...out].map(([dir, version]) => ({ dir, version }));
}

/** Where aihub kept its settings and state. Nothing of it is taken over (a hard switch) and nothing of it is removed. */
export function aihubSettingsPlaces(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME || env.USERPROFILE || homedir();
  return [env.AIHUB_CONFIG_HOME || join(env.XDG_CONFIG_HOME || join(home, ".config"), "aihub"), env.AIHUB_HOME || join(home, ".aihub")].filter((p) => isDir(p));
}

/** One line: the old settings are not taken over, and where they still are. Undefined when aihub left none. */
export function aihubSettingsLine(env: NodeJS.ProcessEnv): string | undefined {
  const places = aihubSettingsPlaces(env);
  if (!places.length) return undefined;
  return `aihub's settings and state are not taken over and not removed; they are still in ${places.join(" and ")} (per repository: .git/aihub, per worktree set: .aihub-set.json)${aihubSecretsNote(env)}`;
}

export const AIHUB_SECRET_SERVICE = "aihub-fabric-sp";

/**
 * The secrets of the service principals `aihub fabric auth sp add` stored. On Windows they are files in aihub's home
 * (sp-secrets), named with it; on macOS and Linux they are in the keychain, which no folder shows: said, with the command.
 */
export function aihubSecretsNote(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = (env.DPEK_LEGACY_PLATFORM || process.platform) as NodeJS.Platform): string {
  if (platform === "win32") return "";
  const home = env.HOME || env.USERPROFILE || homedir();
  let names: string[] = [];
  try {
    names = Object.keys((JSON.parse(read(join(env.AIHUB_HOME || join(home, ".aihub"), "fabric-sp.json"))) as { principals?: Record<string, unknown> }).principals ?? {});
  } catch {
    /* no service principals */
  }
  if (!names.length) return "";
  const cmd = platform === "darwin" ? `security delete-generic-password -s ${AIHUB_SECRET_SERVICE} -a <name>` : `secret-tool clear service ${AIHUB_SECRET_SERVICE} account <name>`;
  return `; the secrets of its service principal${names.length === 1 ? "" : "s"} (${names.join(", ")}) are still in the keychain under service ${AIHUB_SECRET_SERVICE}: delete one with ${cmd}`;
}

export interface AihubDeps extends LegacyDeps {
  /** false: no registry and no npm are asked (a fast look; the files and folders only). */
  programs?: boolean;
  /** true: in a repository also aihub's unchanged files that git tracks go (the user commits the deletion). */
  tracked?: boolean;
}

export function scanAihub(deps: AihubDeps): Scan {
  const { env } = deps;
  const platform = (env.DPEK_LEGACY_PLATFORM || process.platform) as NodeJS.Platform;
  const home = env.HOME || env.USERPROFILE || homedir();
  const out: Scan = { items: [], kept: [], notes: [] };
  const add = (i: Item) => out.items.push(i);
  const exec = (cmd: string, args: string[]): Run => {
    if (deps.spawn) return deps.spawn(cmd, args, deps.cwd, 120000);
    const winShell = platform === "win32" && cmd === "npm";
    const r = spawnSync(winShell ? [cmd, ...args].join(" ") : cmd, winShell ? [] : args, { encoding: "utf8", shell: winShell, timeout: 120000 });
    return { status: r.error ? 127 : (r.status ?? 1), stdout: r.stdout ?? "", stderr: r.stderr ?? (r.error ? String(r.error) : "") };
  };

  // ---- 1. skills, commands, agents and plugins per client: the files of aihub's install record that are unchanged
  for (const { client, kind, dir } of aihubInstallDirs(env, platform)) {
    const found = aihubFilesIn(dir);
    if (!found) continue;
    for (const rel of found.changed) out.kept.push(`${join(dir, rel)}: an aihub file you changed, so it is yours`);
    const names = [...new Set(found.own.map((rel) => rel.split("/")[0].replace(/\.(md|toml|js|tsx?|json)$/, "").replace(/\.(agent|prompt)$/, "")))];
    const shown = names.length > 8 ? `${names.slice(0, 8).join(", ")}, ...` : names.join(", ");
    const what = found.own.length
      ? `delete ${found.own.length} aihub ${found.version ? `${found.version} ` : ""}file${found.own.length === 1 ? "" : "s"} (${kind}: ${shown})`
      : `delete aihub's install record (${kind}; its files are gone or Data Platform Engineering Kit's now)`;
    if (found.own.length || !found.changed.length) add({ group: "Skills, agents and rules", client, what, where: dir, apply: () => removeAihubFiles(dir) });
  }

  // ---- 2. opencode's config: aihub as the agent a new chat starts with, and its proposals rule
  const opencodeHomes = [...new Set([env.OPENCODE_CONFIG_DIR, join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode")].filter((x): x is string => !!x).map((x) => resolve(x)))];
  for (const oc of opencodeHomes)
    for (const name of ["opencode.jsonc", "opencode.json"]) {
      const config = join(oc, name);
      if (!isFile(config)) continue;
      const text = read(config);
      const cut = withoutAihubConfig(text);
      if (cut === null) {
        if (/"default_agent"\s*:\s*"aihub"/.test(text)) out.kept.push(`${config}: has comments or is not plain JSON; remove "default_agent": "aihub" yourself (that agent is gone)`);
      } else if (cut.changes.length)
        add({ group: "Skills, agents and rules", client: "opencode", what: `remove ${cut.changes.join(" and ")} from ${name}`, where: config, apply: () => {
          const again = withoutAihubConfig(read(config));
          if (again?.changes.length) writeFileSync(config, again.text, "utf8");
        } });
    }

  // ---- 3. hooks: `aihub hook ...` in Copilot's own file, and aihub's groups in Claude Code's and Codex's files
  const hooksAt = (group: Item["group"], copilotHooks: string, hookFiles: Array<[string, string]>, teams: (file: string) => boolean) => {
    const team = (file: string) => {
      if (!teams(file)) return false;
      out.kept.push(`${file}: holds aihub's hooks and git tracks it, so it is the team's; dpek legacy remove --tracked removes them (you commit that)`);
      return true;
    };
    if (isFile(copilotHooks) && !team(copilotHooks)) {
      try {
        const j = JSON.parse(read(copilotHooks)) as { hooks?: Record<string, Array<Record<string, unknown>>> };
        const cmds = Object.values(j.hooks ?? {}).flatMap((g) => g.flatMap((h) => [h.bash, h.powershell].filter((c): c is string => typeof c === "string")));
        if (cmds.length > 0 && cmds.every(isAihubHookCommand)) add({ group, client: "copilot", what: "delete aihub's hooks file", where: copilotHooks, apply: () => unlinkSync(copilotHooks) });
      } catch {
        /* not JSON: not aihub's own text */
      }
    }
    for (const [client, file] of hookFiles) {
      if (!isFile(file)) continue;
      const cut = withoutAihubHooks(read(file));
      if (cut === null) {
        if (/"aihub hook /.test(read(file))) out.kept.push(`${file}: has comments or is not plain JSON; remove the "aihub hook ..." entries yourself`);
      } else if (cut.removed && !team(file))
        add({ group, client, what: `remove ${cut.removed} aihub hook entr${cut.removed === 1 ? "y" : "ies"} (your own hooks stay)`, where: file, apply: () => {
          const again = withoutAihubHooks(read(file));
          if (again?.removed) writeFileSync(file, again.text, "utf8");
        } });
    }
  };
  const claudeHome = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
  const codexHome = env.CODEX_HOME || join(home, ".codex");
  hooksAt("Hooks", join(env.COPILOT_HOME || join(home, ".copilot"), "hooks", "aihub.json"), [["claude", join(claudeHome, "settings.json")], ["codex", join(codexHome, "hooks.json")]], () => false);

  // ---- 3b. the rule of the game (`aihub gokje aan`): its file, the line that imports it, Codex's block; and the personal rules
  for (const [client, dir] of [["claude", claudeHome], ...opencodeHomes.map((oc) => ["opencode", oc])] as Array<[string, string]>) {
    const rule = join(dir, AIHUB_GOKJE_FILE);
    if (isFile(rule)) add({ group: "Skills, agents and rules", client, what: "delete the rule of aihub's game (gokje)", where: rule, apply: () => unlinkSync(rule) });
  }
  const ruleFiles: Array<[string, string]> = [["claude", join(claudeHome, "CLAUDE.md")], ["codex", join(codexHome, "AGENTS.md")], ...opencodeHomes.map((oc) => ["opencode", join(oc, "AGENTS.md")] as [string, string])];
  for (const [client, file] of ruleFiles) {
    if (!isFile(file)) continue;
    const text = read(file);
    if (withoutAihubGokje(text).removed)
      add({ group: "Skills, agents and rules", client, what: client === "codex" ? "remove the block of aihub's game (gokje); the rest of the file stays" : `remove the line that imports ${AIHUB_GOKJE_FILE}; the rest of the file stays`, where: file, apply: () => {
        const again = withoutAihubGokje(read(file));
        if (!again.removed) return;
        if (again.text) writeFileSync(file, again.text, "utf8");
        else unlinkSync(file);
      } });
    if (PREFS_START.test(text)) out.kept.push(`${file}: holds your personal rules, written by aihub prefs; they are yours and stay (Data Platform Engineering Kit writes its own block when you add a rule with dpek prefs)`);
  }

  // ---- 3c. repositories: what `aihub skills install --project` / `--into-repo` and `aihub hooks install --project` left there
  const repoRoots = new Set<string>();
  const here = repoRootOf(deps.cwd);
  if (here) repoRoots.add(here);
  for (const given of deps.repos) {
    const dir = resolve(deps.cwd, given);
    if (!isDir(dir)) continue;
    if (existsSync(join(dir, ".git"))) repoRoots.add(dir);
    for (const name of list(dir)) if (existsSync(join(dir, name, ".git"))) repoRoots.add(join(dir, name));
  }
  for (const root of repoRoots) {
    if (same(root, home)) continue; // a home folder under git: its folders are the per-user ones above
    for (const { client, kind, dir } of aihubProjectDirs(root)) {
      if (!record(dir, AIHUB_MANIFEST)) continue;
      const inGit = deps.tracked ? new Set<string>() : trackedBelow(root, dir);
      const isTeams = (rel: string) => inGit.has(rel);
      const found = aihubFilesIn(dir, isTeams)!;
      for (const rel of found.changed) out.kept.push(`${join(dir, rel)}: an aihub file you changed, so it is yours`);
      if (found.teams.length) out.kept.push(`${dir}: ${found.teams.length} aihub file${found.teams.length === 1 ? "" : "s"} (${kind}) that git tracks, so the team's; dpek legacy remove --tracked removes them (you commit that), then: dpek skills install --into-repo`);
      if (found.own.length || (!found.changed.length && !found.teams.length))
        add({ group: "Per-repo leftovers", client, what: found.own.length ? `delete ${found.own.length} aihub ${found.version ? `${found.version} ` : ""}file${found.own.length === 1 ? "" : "s"} (${kind}) of this repository` : `delete aihub's install record (${kind}; its files are gone or Data Platform Engineering Kit's now)`, where: dir, apply: () => removeAihubFiles(dir, isTeams) });
    }
    const inGit = (file: string) => !deps.tracked && spawnSync("git", ["-C", root, "ls-files", "--", file], { encoding: "utf8" }).stdout?.trim() !== "" ;
    hooksAt("Per-repo leftovers", join(root, ".github", "hooks", "aihub.json"), [["claude", join(root, ".claude", "settings.json")], ["codex", join(root, ".codex", "hooks.json")]], inGit);
  }

  // ---- 4. registry (Windows, per user): the logon watcher, the aihub:// handler, the identity of its notifications
  if (platform === "win32" && deps.programs !== false) {
    const del = (args: string[], what: string) => () => {
      const r = exec("reg", args);
      if (r.status !== 0) throw new Error(`reg ${args[0]} ${what} failed (exit ${r.status}): ${r.stderr.trim()}`);
    };
    // reg.exe answers with the key and the value it found: both are looked for, not the exit code alone
    const has = (args: string[], mark: string) => {
      const r = exec("reg", ["query", ...args]);
      return r.status === 0 && r.stdout.toLowerCase().includes(mark.toLowerCase());
    };
    if (has([AIHUB_RUN_KEY, "/v", AIHUB_RUN_NAME], AIHUB_RUN_NAME))
      add({ group: "Registry", client: "windows", what: `delete the logon watcher of aihub (Run entry ${AIHUB_RUN_NAME}); one that runs now ends when you sign out`, where: `HKCU\\...\\Run\\${AIHUB_RUN_NAME}`, apply: del(["delete", AIHUB_RUN_KEY, "/v", AIHUB_RUN_NAME, "/f"], AIHUB_RUN_NAME) });
    if (has([AIHUB_PROTOCOL_KEY, "/ve"], "\\Software\\Classes\\aihub"))
      add({ group: "Registry", client: "windows", what: "delete the aihub:// link handler", where: AIHUB_PROTOCOL_KEY, apply: del(["delete", AIHUB_PROTOCOL_KEY, "/f"], AIHUB_PROTOCOL_KEY) });
    if (has([AIHUB_AUMID_KEY], "\\AppUserModelId\\aihub"))
      add({ group: "Registry", client: "windows", what: "delete the notification identity of aihub (AppUserModelId)", where: AIHUB_AUMID_KEY, apply: del(["delete", AIHUB_AUMID_KEY, "/f"], AIHUB_AUMID_KEY) });
  }

  // ---- 5. the global npm package
  for (const p of deps.programs === false ? [] : aihubNpmInstalls(env))
    add({ group: "CLI package", client: "npm", what: `uninstall the global npm package ${AIHUB_PACKAGE}${p.version ? `@${p.version}` : ""} (npm uninstall -g ${AIHUB_PACKAGE})`, where: p.dir, apply: () => {
      const r = exec("npm", ["uninstall", "-g", AIHUB_PACKAGE]);
      if (r.status !== 0) throw new Error(`npm uninstall -g ${AIHUB_PACKAGE} failed (exit ${r.status}): ${(r.stderr || r.stdout).trim().split("\n")[0]}`);
    } });

  return out;
}

export interface AihubFootprint {
  /** One short phrase per kind of leftover, for example "112 skill, agent and command files (opencode, codex)". Empty: no aihub found. */
  found: string[];
}

/**
 * Is aihub 2.x still installed next to Data Platform Engineering Kit? `dpek doctor` and `dpek skills install` say so, once. Read-only. On Windows it
 * asks reg.exe three times (the Run entry, the link handler, the identity); it never starts `code` or npm.
 */
export function aihubFootprint(env: NodeJS.ProcessEnv, cwd = process.cwd(), opts: { spawn?: LegacyDeps["spawn"]; programs?: boolean } = {}): AihubFootprint {
  const home = env.HOME || env.USERPROFILE || homedir();
  // the registry and the global npm folder are this user's own: an environment with another home (a test world) never asks them
  const programs = opts.programs ?? (opts.spawn !== undefined || resolve(home) === resolve(homedir()));
  const s = scanAihub({ env, cwd, repos: [], spawn: opts.spawn, programs });
  const found: string[] = [];
  const files = s.items.filter((i) => i.group === "Skills, agents and rules" && /^delete \d+ aihub/.test(i.what));
  const count = files.reduce((n, i) => n + Number(/^delete (\d+)/.exec(i.what)?.[1] ?? 0), 0);
  if (count) found.push(`${count} skill, agent, command and plugin file${count === 1 ? "" : "s"} (${[...new Set(files.map((i) => i.client))].join(", ")})`);
  const config = s.items.filter((i) => i.group === "Skills, agents and rules" && /^remove .* from opencode\.jsonc?$/.test(i.what));
  if (config.some((i) => i.what.includes("default_agent"))) found.push("the aihub default agent in opencode's config");
  else if (config.length) found.push("its lines in opencode's config");
  if (s.items.some((i) => i.group === "Skills, agents and rules" && /gokje/.test(i.what))) found.push("the rule of its game (gokje)");
  const hooks = s.items.filter((i) => i.group === "Hooks");
  if (hooks.length) found.push(`its hooks (${[...new Set(hooks.map((i) => i.client))].join(", ")})`);
  const repo = s.items.filter((i) => i.group === "Per-repo leftovers");
  const repoKept = s.kept.filter((k) => /git tracks/.test(k));
  if (repo.length || repoKept.length) found.push("its skills, agents or hooks in this repository");
  const reg = s.items.filter((i) => i.group === "Registry");
  if (reg.some((i) => i.where.endsWith(AIHUB_RUN_NAME))) found.push("its logon watcher");
  if (reg.some((i) => i.where === AIHUB_PROTOCOL_KEY)) found.push("the aihub:// link handler");
  if (reg.some((i) => i.where === AIHUB_AUMID_KEY)) found.push("its notification identity");
  const npm = s.items.filter((i) => i.group === "CLI package");
  if (npm.length) found.push(`the npm package ${AIHUB_PACKAGE}`);
  // the extension by its folder: `code --list-extensions` starts VS Code's CLI, which takes seconds
  const extDirs = [join(home, ".vscode", "extensions"), join(home, ".vscode-insiders", "extensions")];
  if (extDirs.some((d) => list(d).some((n) => Number(/^ferronhooi\.ai-context-hub-(\d+)\./i.exec(n)?.[1] ?? 0) >= 3))) found.push("the aihub VS Code extension");
  return { found };
}
