import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { trace } from "./trace.js";
import { configHome, readUserSettings } from "./configHome.js";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { configFile, defaultAgentWanted, ensureCompaction, ensureDefaultAgent, ensureFormatter, removeFormatter, ensureNeverTouchShellDeny, ensureSkillsPermission, neverTouchShellPattern, removeDefaultAgent, removeSkillsPermission } from "./opencodePermission.js";
import { neverTouchList } from "./never-touch.js";
import { loadTeamNear } from "./team.js";
import { clientDirs, CLIENTS, DEFAULT_CLIENTS, forgetOpencodeFormat, rememberOpencodeFormat, opencodeAgentSource, opencodeHasCopilotLogin, type AgentSource, type Client, type ClientDirs } from "./clients.js";
import { cliPackageName, cliVersion, listFiles, packRoot, readPackFile, sha256, stamp } from "./pack.js";
import { DpekError } from "./errors.js";
import { RETIRED_SKILLS, sweepRetired } from "./retiredSkills.js";
import { withOwnCommands, withOwnSkills } from "./own.js";
import { managedPathProblem, managedRelativePath } from "./installPath.js";
import { renameInPlace, withFileLock } from "./fileLock.js";

// --dry-run: the same code path runs, but nothing is written and every planned write is printed.
const wf = (p: string, c: string) => (trace.dryRun ? trace.plan(`would write ${p}`) : writeFileSync(p, c, "utf8"));
const wq = (p: string, c: string) => (trace.dryRun ? undefined : writeFileSync(p, c, "utf8"));
const mk = (p: string) => (trace.dryRun ? undefined : void mkdirSync(p, { recursive: true }));
const rm = (p: string) => (trace.dryRun ? trace.plan(`would delete ${p}`) : unlinkSync(p));

export const MANIFEST = ".dpek-manifest.json";
const PREVIOUS_AGENTS_KEPT = "replacement agent set was not fully installed; previous agents kept";

interface Manifest {
  version: string;
  /** relative path -> sha256 of the content as dpek wrote it */
  files: Record<string, string>;
}

export interface Entry {
  rel: string;
  content: string;
  /** Relative path of an entry already placed by this installation. */
  requires?: string;
}

export type Action = "created" | "updated" | "unchanged" | "removed" | "skipped";
export interface Result {
  action: Action;
  path: string;
  reason?: string;
}

export function readManifest(dir: string): Manifest {
  try {
    if (managedPathProblem(dir, MANIFEST)) return { version: "", files: {} };
    const m = JSON.parse(readFileSync(join(dir, MANIFEST), "utf8")) as Manifest;
    return { version: typeof m.version === "string" ? m.version : "", files: Object.fromEntries(
      Object.entries(m.files ?? {}).filter(([, sum]) => typeof sum === "string"),
    ) };
  } catch {
    return { version: "", files: {} };
  }
}

export const readNorm = (p: string): string => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

/** The dpek version in the marker line of an installed file (after the last digits a suffix starts with no digit: no backtracking). */
const markerVersion = (text: string): string | undefined => /^(?:<!-- |# |\/\/ )dpek (\d+\.\d+\.\d+(?:[^\s\d]\S*)?)(?: -->)?$/m.exec(text)?.[1];

/**
 * Write entries into dir. Files that are not ours (no manifest record) or that the user changed (checksum differs from
 * what we wrote) are never overwritten. Idempotent. Files we installed earlier that left the pack are removed when unmodified.
 */
export function installEntries(dir: string, entries: Entry[], version: string): Result[] {
  const manifestProblem = managedPathProblem(dir, MANIFEST);
  if (manifestProblem) return [{ action: "skipped", path: join(dir, MANIFEST), reason: manifestProblem }];
  const man = readManifest(dir);
  // a pack that lost a folder would otherwise remove every file dpek put here
  if (!entries.length && Object.keys(man.files).length) throw new DpekError(`nothing to install into ${dir} while dpek installed ${Object.keys(man.files).length} file(s) there: the installation is incomplete; reinstall with 'npm i -g ${cliPackageName()}'`);
  const results: Result[] = [];
  const next: Record<string, string> = Object.create(null);
  for (const e of entries) {
    const abs = join(dir, e.rel);
    const required = e.requires && join(dir, e.requires);
    const problem = required && !results.some((r) => r.path === required && r.action !== "skipped")
      ? `requires ${e.requires}; resolve its install conflict and run dpek skills update --client opencode`
      : managedPathProblem(dir, e.rel);
    if (problem) {
      if (Object.hasOwn(man.files, e.rel)) next[e.rel] = man.files[e.rel];
      results.push({ action: "skipped", path: abs, reason: problem });
      continue;
    }
    const want = sha256(e.content);
    if (!existsSync(abs)) {
      mk(dirname(abs));
      wf(abs, e.content);
      next[e.rel] = want;
      results.push({ action: "created", path: abs });
      continue;
    }
    const local = readNorm(abs);
    const cur = sha256(local);
    if (cur === want) {
      next[e.rel] = want;
      results.push({ action: "unchanged", path: abs });
    } else if (man.files[e.rel] === cur) {
      wf(abs, e.content);
      next[e.rel] = want;
      results.push({ action: "updated", path: abs });
    } else {
      // an edited file whose marker you set to this version holds the pack's changes up to it: this text is its base from now on
      if (man.files[e.rel]) next[e.rel] = markerVersion(local) === version ? want : man.files[e.rel];
      results.push({ action: "skipped", path: abs, reason: man.files[e.rel] ? "changed by the user" : "exists and is not a dpek file" });
    }
  }
  for (const [rel, sum] of Object.entries(man.files)) {
    if (entries.some((e) => e.rel === rel)) continue;
    const problem = managedPathProblem(dir, rel);
    if (problem) {
      if (managedRelativePath(rel)) next[rel] = sum;
      results.push({ action: "skipped", path: managedRelativePath(rel) ? join(dir, rel) : join(dir, MANIFEST), reason: problem });
      continue;
    }
    const abs = join(dir, rel);
    if (!existsSync(abs)) continue;
    if (sha256(readNorm(abs)) === sum) {
      rm(abs);
      results.push({ action: "removed", path: abs, reason: "no longer in the pack" });
    } else next[rel] = sum;
  }
  if (Object.keys(next).length) {
    mk(dir);
    wq(join(dir, MANIFEST), JSON.stringify({ version, files: next }, null, 2) + "\n");
  }
  pruneEmpty(results, dir);
  return results;
}

/** Remove only the files dpek wrote and the user did not change. */
export function uninstallDir(dir: string): Result[] {
  const manifestProblem = managedPathProblem(dir, MANIFEST);
  if (manifestProblem) return [{ action: "skipped", path: join(dir, MANIFEST), reason: manifestProblem }];
  const man = readManifest(dir);
  const results: Result[] = [];
  const keep: Record<string, string> = Object.create(null);
  for (const [rel, sum] of Object.entries(man.files)) {
    const problem = managedPathProblem(dir, rel);
    if (problem) {
      if (managedRelativePath(rel)) keep[rel] = sum;
      results.push({ action: "skipped", path: managedRelativePath(rel) ? join(dir, rel) : join(dir, MANIFEST), reason: problem });
      continue;
    }
    const abs = join(dir, rel);
    if (!existsSync(abs)) continue;
    if (sha256(readNorm(abs)) === sum) {
      rm(abs);
      results.push({ action: "removed", path: abs });
    } else {
      keep[rel] = sum;
      results.push({ action: "skipped", path: abs, reason: "changed by the user" });
    }
  }
  const mf = join(dir, MANIFEST);
  if (Object.keys(keep).length) wq(mf, JSON.stringify({ version: man.version, files: keep }, null, 2) + "\n");
  else if (existsSync(mf) && !trace.dryRun) unlinkSync(mf);
  pruneEmpty([...results, { action: "removed", path: mf }], dir);
  return results;
}

/**
 * Delete the folders this run emptied: from the folder of each file it removed upwards, while the folder is empty and inside
 * `top` (`top` included). An empty folder of the user's own (a draft skill, a notes folder) is never touched.
 */
function pruneEmpty(results: Result[], top: string): void {
  if (trace.dryRun) return;
  const root = resolve(top);
  const inside = (d: string) => {
    const r = relative(root, d);
    return r === "" || (!r.startsWith("..") && !isAbsolute(r));
  };
  for (const r of results) {
    if (r.action !== "removed") continue;
    let d = dirname(resolve(r.path));
    while (inside(d) && existsSync(d)) {
      try {
        const rel = relative(root, d).replace(/\\/g, "/");
        if (managedPathProblem(root, rel || undefined, "directory") || readdirSync(d).length) break;
        rmdirSync(d);
      } catch {
        break;
      }
      if (d === root) break;
      d = dirname(d);
    }
  }
}

/**
 * OpenCode 2 includes every description on each model step. Keep the scope, first example and any one-command
 * shortcut in its catalogue. Only the single-line, quoted front matter of our own pack is eligible. An unfamiliar
 * format, a reference, a team skill or an edited local file keeps its full text.
 */
function shortDescription(content: string): string {
  return content.replace(/^(---\nname: [a-z0-9-]+\ndescription: )"([^\n]+)"(?=\n---\n)/, (line, prefix: string, description: string) => {
    const at = description.indexOf(". Use when ");
    if (at < 1) return line;
    const triggers = description.slice(at + 2);
    const example = /(?:^|[ (])('[^']+')(?=[,.; )]|$)/.exec(triggers)?.[1];
    if (!example) return line;
    const command = / \(one command: [^)]+\)/.exec(triggers)?.[0] ?? "";
    return `${prefix}"${description.slice(0, at + 1)} Use when asked, e.g. ${example}${command}."`;
  });
}

export function skillEntries(version = cliVersion(), compact = false): Entry[] {
  const src = join(packRoot(), "skills");
  return listFiles(src).map((rel) => {
    const content = readPackFile(join(src, rel));
    return { rel, content: stamp(rel, compact && /^[a-z0-9-]+\/SKILL\.md$/.test(rel) ? shortDescription(content) : content, version) };
  });
}

/** Installation, diff and the check for edits behind a newer pack must agree on exactly the same bytes. */
export function clientSkills(dirs: ClientDirs, env: NodeJS.ProcessEnv, version = cliVersion()): Entry[] {
  return skillEntries(version, dirs.agents?.source === "opencode2" && env.DPEK_OPENCODE_FULL_DESCRIPTIONS !== "1");
}

export function commandEntries(source: "opencode" | "copilot", version = cliVersion()): Entry[] {
  const src = join(packRoot(), "commands", source);
  // A client may expand a slash command without giving the model its name. Provide the scope, never any personal data.
  return listFiles(src).map((rel) => {
    const command = rel.replace(/(?:\.prompt)?\.md$/, "");
    const content = stamp(rel, readPackFile(join(src, rel)), version);
    return { rel, content: content.replace(`<!-- dpek ${version} -->`, (mark) => `${mark}\nCommand /${command}. Use active personal defaults only where the task leaves a choice.`) };
  });
}

/**
 * The opencode plugins (plugins/opencode, or plugins/opencode2 for opencode 2.0, in the pack): the run state of a story says when
 * opencode waits for the user. Both have the same file names: an update to 2.0 replaces the 1.x plugin, which 2.0 cannot load.
 */
export function pluginEntries(version = cliVersion(), source: "opencode" | "opencode2" = "opencode"): Entry[] {
  const src = join(packRoot(), "plugins", source);
  if (!existsSync(src)) throw new DpekError(`the bundled plugins are missing from this installation (plugins/${source}); reinstall with 'npm i -g ${cliPackageName()}'`);
  const entries: Entry[] = listFiles(src).filter((rel) => !rel.endsWith(".d.mts")).map((rel) => ({ rel, content: stamp(rel, readPackFile(join(src, rel)), version) }));
  if (source === "opencode") {
    // 1.x calls every named export in a top-level .js file. Only expose the 1.x adapter there.
    const shared = join(packRoot(), "plugins", "opencode2", "lib");
    for (const name of ["observations.mjs", "preferences.mjs", "command-scopes.mjs", "agent-rules.mjs", "file-lock.js"]) {
      entries.push({ rel: "lib/" + name, content: stamp(name, readPackFile(join(shared, name)), version) });
    }
    const rel = "dpek-preferences.js";
    entries.push({ rel, content: stamp(rel, 'export { DpekPreferences } from "./lib/observations.mjs";\n', version) });
  } else {
    // The existing watcher must remain loadable if its newly required module cannot be installed.
    const watch = entries.findIndex((e) => e.rel === "dpek-watch.js");
    if (watch >= 0) {
      const [entry] = entries.splice(watch, 1);
      entries.push({ ...entry, requires: "lib/watch-command.mjs" });
    }
  }
  return entries;
}

/** opencode loads `{plugin,plugins}/*.{ts,js}` from its config folder (the folder above `skills`). */
const opencodePluginDir = (skillsDir: string) => join(dirname(skillsDir), "plugin");
/**
 * opencode 2.0's TUI loads a plugin only from a folder of its own under `plugins/` (plural) with a `tui.tsx`: the dpek sidebar,
 * the line under the prompt, the banner above it and the dpek panel (plugins/opencode2-sidebar in the pack). opencode 1.x has none.
 */
const opencodeTuiDir = (skillsDir: string) => join(dirname(skillsDir), "plugins", "dpek");
export function tuiEntries(version = cliVersion()): Entry[] {
  const src = join(packRoot(), "plugins", "opencode2-sidebar");
  return existsSync(src) ? listFiles(src).map((rel) => ({ rel, content: stamp(rel, readPackFile(join(src, rel)), version) })) : [];
}

/**
 * i-have-adhd (third party, MIT, `extras/i-have-adhd/`, copied with two changes, SOURCE.md): answers shaped for an ADHD reader in every opencode
 * chat (the next action first, numbered steps, no preamble or closer). On for everyone, always on; off for one person:
 * `"iHaveAdhd": false` in <config home>/settings.json. Installed as upstream's clone install: `<opencode config>/vendor/i-have-adhd/`,
 * a loader in the plugin folder, and the flag file its plugin reads (`$XDG_CONFIG_HOME/opencode/.i-have-adhd-always`).
 */
export const ADHD_SETTING = "iHaveAdhd";
export const adhdWanted = (env: NodeJS.ProcessEnv): boolean => readUserSettings(env)[ADHD_SETTING] !== false;
const ADHD_LOADER: Entry = { rel: "i-have-adhd.js", content: "export { default } from '../vendor/i-have-adhd/.opencode/plugins/i-have-adhd.mjs';\n" };
const adhdVendorDir = (skillsDir: string) => join(dirname(skillsDir), "vendor", "i-have-adhd");
/** The flag the upstream plugin looks for: always on (it reads XDG_CONFIG_HOME or ~/.config, not OPENCODE_CONFIG_DIR). */
const adhdFlag = (env: NodeJS.ProcessEnv) => join(env.XDG_CONFIG_HOME || join(env.HOME || env.USERPROFILE || homedir(), ".config"), "opencode", ".i-have-adhd-always");

function adhdEntries(): Entry[] {
  const src = join(packRoot(), "extras", "i-have-adhd");
  if (!existsSync(src)) return [];
  // unchanged, without dpek's stamp: the plugin reads the skill's front matter and its own paths
  return listFiles(src).filter((rel) => rel !== "SOURCE.md").map((rel) => ({ rel, content: readPackFile(join(src, rel)) }));
}

function adhdFlagSet(env: NodeJS.ProcessEnv, on: boolean): Result {
  const f = adhdFlag(env);
  const problem = managedPathProblem(dirname(f), basename(f));
  if (problem) return { action: "skipped", path: f, reason: problem };
  if (on === existsSync(f)) return { action: "unchanged", path: f };
  if (trace.dryRun) return { action: on ? "created" : "removed", path: f };
  if (on) {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, "", "utf8");
    return { action: "created", path: f, reason: "i-have-adhd always on" };
  }
  unlinkSync(f);
  return { action: "removed", path: f, reason: "i-have-adhd off (settings.json iHaveAdhd false)" };
}

/**
 * The models of the dpek agents: orchestrator (the main `dpek` agent; default the strong model), cheap (most subagents) and
 * strong (a red pipeline, a second try). DPEK_MODEL_ORCHESTRATOR, DPEK_MODEL_CHEAP and DPEK_MODEL_STRONG, else
 * `subagentModels: { orchestrator, cheap, strong }` in <config home>/settings.json. Not set: the agent uses the model of the chat
 * (opencode's own default), except with GitHub Copilot as opencode's provider: then the main agent and the cheap subagents get
 * Luna (COPILOT_MAIN_MODEL, COPILOT_CHEAP_MODEL; the user: "standaard op Luna in plaats van Terra"). A model the user chose stays: the settings above,
 * and a chat model in opencode's config that is not the cheap one. A flex-tier model is never used.
 */
export type ModelTier = "orchestrator" | "cheap" | "strong";
export const isFlexModel = (m: string): boolean => /(^|[^a-z])flex([^a-z]|$)/i.test(m);
export const COPILOT_CHEAP_MODEL = "github-copilot/gpt-6-luna";
export const COPILOT_MAIN_MODEL = "github-copilot/gpt-6-luna";
/** the second try (a red pipeline) with GitHub Copilot: the stronger Terra, now the main agent is Luna */
export const COPILOT_STRONG_MODEL = "github-copilot/gpt-6.1-terra";

/** The `model` in opencode's global config (provider/model), if one is set. */
export function opencodeChatModel(env: NodeJS.ProcessEnv): string | undefined {
  try {
    const text = readFileSync(configFile(env), "utf8");
    let m: unknown;
    try {
      m = (JSON.parse(text) as { model?: unknown }).model;
    } catch {
      m = /^\s{0,4}"model"\s*:\s*"([^"]+)"/m.exec(text)?.[1]; // opencode.jsonc with comments
    }
    return typeof m === "string" && m.trim() ? m.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function subagentModels(env: NodeJS.ProcessEnv): Partial<Record<ModelTier, string>> & { refused?: string[]; cheapIsCopilotDefault?: boolean; orchestratorIsCopilotDefault?: boolean; chat?: string } {
  let file: { orchestrator?: unknown; cheap?: unknown; strong?: unknown } = {};
  try {
    file = (JSON.parse(readFileSync(join(configHome(env), "settings.json"), "utf8")) as { subagentModels?: typeof file }).subagentModels ?? {};
  } catch {
    /* no settings file */
  }
  const refused: string[] = [];
  const pick = (v: unknown) => {
    if (typeof v !== "string" || !v.trim()) return undefined;
    if (isFlexModel(v)) return void refused.push(v.trim());
    return v.trim();
  };
  const own = pick(env.DPEK_MODEL_CHEAP) ?? pick(file.cheap);
  const strong = pick(env.DPEK_MODEL_STRONG) ?? pick(file.strong);
  const ownMain = pick(env.DPEK_MODEL_ORCHESTRATOR) ?? pick(file.orchestrator) ?? strong;
  // without a cheap model of the user's own, every subagent would follow the chat's (expensive) model: with GitHub Copilot use Luna
  const chat = opencodeChatModel(env);
  const provider = chat ? /^(github-copilot(?:-enterprise)?)\//.exec(chat)?.[1] : opencodeHasCopilotLogin(env) ? "github-copilot" : undefined;
  const copilot = !own && !!provider;
  const of = (model: string) => model.replace(/^github-copilot/, provider!);
  const cheap = own ?? (provider ? of(COPILOT_CHEAP_MODEL) : undefined);
  // the main agent: Luna with GitHub Copilot, unless the user chose a chat model of their own (one that is not the cheap model)
  const chatIsOwnChoice = !!chat && !!provider && chat !== of(COPILOT_CHEAP_MODEL);
  const mainDefault = !ownMain && !!provider && !chatIsOwnChoice;
  const orchestrator = ownMain ?? (mainDefault ? of(COPILOT_MAIN_MODEL) : undefined);
  const strongModel = strong ?? (provider && !chatIsOwnChoice ? of(COPILOT_STRONG_MODEL) : undefined);
  return { orchestrator, cheap, strong: strongModel, ...(copilot ? { cheapIsCopilotDefault: true } : {}), ...(mainDefault ? { orchestratorIsCopilotDefault: true } : {}), ...(chat ? { chat } : {}), ...(refused.length ? { refused } : {}) };
}

/** An agent file's `model: "{{dpek.model.orchestrator|cheap|strong}}"` line: the configured model, or no line at all. */
export function withModels(content: string, models: Partial<Record<ModelTier, string>>): string {
  return content.replace(/^model: "\{\{dpek\.model\.(orchestrator|cheap|strong)\}\}"\r?\n/m, (_m, tier: ModelTier) => (models[tier] ? `model: ${JSON.stringify(models[tier])}\n` : ""));
}

/**
 * team.yaml fabric.neverTouchWorkspaces in an opencode agent file: a deny for every shell command that names such a workspace,
 * last in the agent's rules (opencode: the last matching rule wins, and the agent's own "*": allow comes after the global config).
 */
export function withNeverTouch(content: string, workspaces: string[]): string {
  if (!workspaces.length) return content;
  const nl = content.includes("\r\n") ? "\r\n" : "\n";
  const patterns = workspaces.map((w) => JSON.stringify(neverTouchShellPattern(w)));
  const lines = content.split(/\r?\n/);
  const end = lines.indexOf("---", 1);
  if (end < 0) return content;
  // opencode 2.x: the permissions list is the last key of the front matter
  if (lines.slice(1, end).includes("permissions:")) {
    lines.splice(end, 0, ...patterns.flatMap((p) => ["  - action: shell", `    resource: ${p}`, "    effect: deny"]));
    return lines.join(nl);
  }
  // opencode 1.x: after the last rule of permission.bash
  const bash = lines.indexOf("  bash:");
  if (bash < 0 || bash > end) return content;
  let last = bash;
  while (last + 1 < end && lines[last + 1].startsWith("    ")) last++;
  lines.splice(last + 1, 0, ...patterns.map((p) => `    ${p}: deny`));
  return lines.join(nl);
}

/** The never-touch workspaces of the team file of the folder dpek runs in (no file: none). */
export const neverTouchHere = (cwd = process.cwd()): string[] => neverTouchList(loadTeamNear(cwd));

/** The optional dpek agents of one client (agents/<source> in the pack). */
export function agentEntries(source: AgentSource, version = cliVersion(), env: NodeJS.ProcessEnv = {}, neverTouch: string[] = neverTouchHere()): Entry[] {
  const src = join(packRoot(), "agents", source);
  if (!existsSync(src)) throw new DpekError(`the bundled agents are missing from this installation (agents/${source}); reinstall with 'npm i -g ${cliPackageName()}'`);
  const models = subagentModels(env);
  return listFiles(src).map((rel) => ({ rel, content: stamp(rel, withNeverTouch(withModels(readPackFile(join(src, rel)), models), neverTouch), version) }));
}

/** The old skills (RETIRED_SKILLS) whose folder a skills install removed: from the removed files and the sweep. */
export function removedOldSkills(r: ClientReport): string[] {
  const names = new Set<string>();
  for (const x of r.results) {
    if (x.action !== "removed" || !x.path.startsWith(r.dir)) continue;
    const top = x.path.slice(r.dir.length).replace(/^[\\/]+/, "").split(/[\\/]/)[0];
    if (top in RETIRED_SKILLS && !existsSync(join(r.dir, top))) names.add(top);
  }
  return [...names].sort();
}

export interface ClientReport {
  client: Client;
  dir: string;
  results: Result[];
}

export function parseClients(value: string | undefined): Client[] {
  if (!value || value === "all") return [...DEFAULT_CLIENTS];
  if ((CLIENTS as string[]).includes(value)) return [value as Client];
  if (value === "copilot") return ["github-copilot"];
  throw new Error(`unknown client '${value}'; use opencode, github-copilot (or copilot), codex, claude or all`);
}

/** Does this client already have dpek agents in its global folder? */
export function clientHasAgents(env: NodeJS.ProcessEnv, client: Client): boolean {
  const a = clientDirs(client, env, { global: true }).agents;
  return !!a && [a.dir, a.other].some((d) => !!d && Object.keys(readManifest(d).files).length > 0);
}

/** After `dpek team set fabric.neverTouchWorkspaces`: the opencode shell net right away (global config, and the dpek agents when installed). */
export function applyNeverTouchToOpencode(env: NodeJS.ProcessEnv, workspaces: string[]): Result[] {
  const out: Result[] = [];
  if (existsSync(configFile(env))) out.push(ensureNeverTouchShellDeny(env, workspaces));
  const a = clientHasAgents(env, "opencode") ? clientDirs("opencode", env, { global: true }).agents : undefined;
  if (a) out.push(...installEntries(a.dir, agentEntries(a.source, cliVersion(), env, workspaces), cliVersion()).filter((r) => r.action !== "unchanged"));
  return out;
}

/** `agents: false` is --no-agents; "installed" (update) refreshes agents only for clients that already have them. */
/** `neverTouch`: team.yaml fabric.neverTouchWorkspaces of the folder the install runs in (opencode denies shell commands naming them). */
/** `files`: only dpek's own files; opencode's config (default agent, permission, compaction) is left as it is. */
export function installClients(clients: Client[], env: NodeJS.ProcessEnv, opts: { global: boolean; root?: string; agents?: boolean | "installed"; neverTouch?: string[]; files?: boolean; defaultAgent?: boolean }): ClientReport[] {
  const version = cliVersion();
  const neverTouch = opts.neverTouch ?? neverTouchHere();
  const out: ClientReport[] = [];
  for (const c of clients) {
    const d = clientDirs(c, env, opts);
    const bundled = clientSkills(d, env, version);
    const skills = installEntries(d.skills, opts.global ? withOwnSkills(bundled, env) : bundled, version);
    // old dpek skills the manifest no longer knows (an install without its record): dpek's when stamped and named so
    const swept = managedPathProblem(d.skills, MANIFEST) ? { removed: [], kept: [] } : sweepRetired(d.skills, Object.keys(readManifest(d.skills).files));
    for (const n of swept.removed) skills.push({ action: "removed", path: join(d.skills, n), reason: "old dpek skill" });
    for (const k of swept.kept) skills.push({ action: "skipped", path: join(d.skills, k.name), reason: `old dpek skill kept: ${k.reason}` });
    out.push({ client: c, dir: d.skills, results: skills });
    if (d.commands) out.push({ client: c, dir: d.commands.dir, results: installEntries(d.commands.dir, opts.global ? withOwnCommands(commandEntries(d.commands.source, version), d.commands.source, env) : commandEntries(d.commands.source, version), version) });
    const wantAgents = opts.agents === "installed" ? clientHasAgents(env, c) : opts.agents !== false;
    let agentsInstalled = true;
    let previousFormat: "opencode" | "opencode2" | undefined;
    if (d.agents && wantAgents) {
      const { dir: agentDir, source: agentSource, other } = d.agents;
      const hasOther = !!other && Object.keys(readManifest(other).files).length > 0;
      // Preserve the last installed format even when a blocked migration creates a partial new manifest.
      if (c === "opencode" && opts.global && hasOther) previousFormat = opencodeAgentSource({ ...env, DPEK_OPENCODE_VERSION: "" });
      const entries = agentEntries(agentSource, version, env, neverTouch);
      const results = installEntries(agentDir, entries, version);
      out.push({ client: c, dir: agentDir, results });
      const accepted = new Set(results.filter(r => r.action === "created" || r.action === "updated" || r.action === "unchanged").map(r => r.path));
      const hasMain = entries.some(e => e.rel === "dpek.md");
      const replacementReady = hasMain && entries.every(e => accepted.has(join(agentDir, e.rel)));
      agentsInstalled = replacementReady;
      // On an ordinary reinstall, an edited, previously installed agent is still the user's agent.
      // During a format migration we cannot assume such an agent matches the replacement format.
      if (!agentsInstalled && (!hasOther || previousFormat === agentSource)) {
        const edited = new Set(results.filter(r => r.action === "skipped" && r.reason === "changed by the user").map(r => r.path));
        agentsInstalled = hasMain && entries.every(e => accepted.has(join(agentDir, e.rel)) || edited.has(join(agentDir, e.rel)));
      }
      // Only remove the unmodified files of the other format once the replacement set is in place.
      if (other && hasOther) out.push({ client: c, dir: other, results: replacementReady
        ? uninstallDir(other)
        : [{ action: "skipped", path: other, reason: PREVIOUS_AGENTS_KEPT }] });
      // Respect an explicit choice to switch off, but don't set an unverified agent as the default.
      if (c === "opencode" && opts.global && !opts.files) {
        const wanted = opts.defaultAgent ?? defaultAgentWanted(env);
        out.push({ client: c, dir: "default agent", results: [agentsInstalled || !wanted
          ? ensureDefaultAgent(env, opts.defaultAgent)
          : { action: "skipped", path: `${configFile(env)} default_agent`, reason: "agent set was not fully installed" }] });
      }
    }
    if (c === "opencode" && opts.global && !opts.files) out.push({ client: c, dir: "permission", results: [ensureSkillsPermission(env), ...(neverTouch.length ? [ensureNeverTouchShellDeny(env, neverTouch)] : [])] });
    if (c === "opencode" && opts.global && !opts.files && opencodeAgentSource(env) === "opencode2") {
      const m = subagentModels(env);
      out.push({ client: c, dir: "compaction", results: [ensureCompaction(env, [m.orchestrator, m.cheap, m.strong])] });
      out.push({ client: c, dir: "formatter", results: [ensureFormatter(env)] });
    }
    if (c === "opencode" && opts.global) {
      const adhd = adhdWanted(env);
      out.push({ client: c, dir: adhdVendorDir(d.skills), results: adhd ? installEntries(adhdVendorDir(d.skills), adhdEntries(), version) : uninstallDir(adhdVendorDir(d.skills)) });
      out.push({ client: c, dir: "i-have-adhd", results: [adhdFlagSet(env, adhd)] });
      out.push({ client: c, dir: opencodePluginDir(d.skills), results: installEntries(opencodePluginDir(d.skills), [...pluginEntries(version, opencodeAgentSource(env)), ...(adhd ? [ADHD_LOADER] : [])], version) });
      const tui = opencodeTuiDir(d.skills);
      const source = opencodeAgentSource(env);
      out.push({ client: c, dir: tui, results: source === "opencode2" ? installEntries(tui, tuiEntries(version), version) : uninstallDir(tui) });
      if (!trace.dryRun) {
        if (agentsInstalled) rememberOpencodeFormat(env, source);
        else if (previousFormat) rememberOpencodeFormat(env, previousFormat);
      }
    }
  }
  return out;
}

export function uninstallClients(clients: Client[], env: NodeJS.ProcessEnv, opts: { global: boolean; root?: string }): ClientReport[] {
  const out: ClientReport[] = [];
  for (const c of clients) {
    const d = clientDirs(c, env, opts);
    out.push({ client: c, dir: d.skills, results: uninstallDir(d.skills) });
    if (d.commands) out.push({ client: c, dir: d.commands.dir, results: uninstallDir(d.commands.dir) });
    if (d.agents) out.push({ client: c, dir: d.agents.dir, results: uninstallDir(d.agents.dir) });
    if (d.agents?.other && existsSync(join(d.agents.other, MANIFEST))) out.push({ client: c, dir: d.agents.other, results: uninstallDir(d.agents.other) });
    if (c === "opencode" && opts.global) out.push({ client: c, dir: "permission", results: [removeSkillsPermission(env)] });
    if (c === "opencode" && opts.global) out.push({ client: c, dir: "default agent", results: [removeDefaultAgent(env)] });
    if (c === "opencode" && opts.global) out.push({ client: c, dir: "formatter", results: [removeFormatter(env)] });
    if (c === "opencode" && opts.global) out.push({ client: c, dir: opencodePluginDir(d.skills), results: uninstallDir(opencodePluginDir(d.skills)) });
    if (c === "opencode" && opts.global) out.push({ client: c, dir: opencodeTuiDir(d.skills), results: uninstallDir(opencodeTuiDir(d.skills)) });
    if (c === "opencode" && opts.global) out.push({ client: c, dir: adhdVendorDir(d.skills), results: [...uninstallDir(adhdVendorDir(d.skills)), adhdFlagSet(env, false)] });
    if (c === "opencode" && opts.global && !trace.dryRun) forgetOpencodeFormat(env);
  }
  return out;
}

/** The dpek version in the marker of an installed skills folder, or undefined when none is installed. */
export function installedVersion(skillsDir: string): string | undefined {
  try {
    if (managedPathProblem(skillsDir, "start-here/SKILL.md")) return undefined;
    return /dpek (\S+?) (?:-->|$)/m.exec(readFileSync(join(skillsDir, "start-here", "SKILL.md"), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

/** Negative when a is older than b (semver-like; a prerelease is older than its release). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?/.exec(v);
    return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] } : { n: [0, 0, 0], pre: v };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] - y.n[i];
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre.localeCompare(y.pre, undefined, { numeric: true });
}

/** Does this client already have dpek skills in its global folder? */
export function clientHasInstall(env: NodeJS.ProcessEnv, client: Client): boolean {
  const d = clientDirs(client, env, { global: true });
  return installedVersion(d.skills) !== undefined || Object.keys(readManifest(d.skills).files).length > 0;
}

/** The deny rules of an opencode agent text: `"<pattern>": deny` under bash (1.x), or a resource with effect deny (2.x). */
function denyPatterns(text: string): string[] {
  const quoted = [...text.matchAll(/^ {4}("(?:[^"\\]|\\.)*"): deny$/gm), ...text.matchAll(/^ {4}resource: ("(?:[^"\\]|\\.)*")\n {4}effect: deny$/gm)];
  return quoted.flatMap((m) => {
    try {
      return [JSON.parse(m[1]) as string];
    } catch {
      return [];
    }
  });
}

/**
 * The never-touch workspaces in the installed opencode agents (withNeverTouch's deny rules beyond the pack's own). Only the
 * team.yaml of the team's repository names them, so an update that runs in another folder keeps these.
 */
export function installedNeverTouch(env: NodeJS.ProcessEnv): string[] {
  const a = clientDirs("opencode", env, { global: true }).agents;
  if (!a) return [];
  const own = new Set(
    (["opencode", "opencode2"] as const).flatMap((s) => {
      const src = join(packRoot(), "agents", s);
      return existsSync(src) ? listFiles(src).flatMap((rel) => denyPatterns(readPackFile(join(src, rel)))) : [];
    }),
  );
  const out = new Set<string>();
  for (const dir of [a.dir, a.other]) {
    if (!dir) continue;
    for (const rel of Object.keys(readManifest(dir).files)) {
      let text = "";
      try {
        if (managedPathProblem(dir, rel)) continue;
        text = readNorm(join(dir, rel));
      } catch {
        continue;
      }
      for (const p of denyPatterns(text)) if (!own.has(p) && /^\*.+\*$/.test(p)) out.add(p.slice(1, -1));
    }
  }
  return [...out];
}

/** Rewrite the copies of every selected client that has them from the bundled pack. */
export function updateClients(clients: Client[], env: NodeJS.ProcessEnv): ClientReport[] {
  const neverTouch = [...new Set([...neverTouchHere(), ...installedNeverTouch(env)])];
  return installClients(clients.filter((c) => clientHasInstall(env, c)), env, { global: true, agents: "installed", neverTouch });
}

/** `<config home>/cli-version`: the version of the last dpek run; another one means npm put a new CLI here. */
export const CLI_VERSION_FILE = "cli-version";

/**
 * After which commands the skills follow a new CLI: not `skills` (it installs, updates or uninstalls them itself), not `update`
 * (its --after step refreshed them), and not a dry run, help, --json or --auto (a program or a background run reads that).
 */
export function refreshWanted(argv: string[]): boolean {
  const [name] = argv;
  if (!name || name.startsWith("-") || ["help", "skills", "update", "bar"].includes(name)) return false;
  return !argv.some((a) => a === "--json" || a === "--dry-run" || a === "--auto" || a === "--help" || a === "-h");
}

/** The version of dpek's own copy in a skills folder; undefined when what is left there is only files you edited (an uninstall keeps those). */
function ownCopyVersion(dir: string): string | undefined {
  const manifest = readManifest(dir);
  const v = installedVersion(dir) || manifest.version || undefined;
  const files = Object.entries(manifest.files);
  if (!v || !files.length) return v;
  const intact = ([rel, sum]: [string, string]) => {
    try {
      return !managedPathProblem(dir, rel) && sha256(readNorm(join(dir, rel))) === sum;
    } catch {
      return false;
    }
  };
  return files.some(intact) ? v : undefined;
}

interface RefreshCopy { c: Client; v: string }
interface RefreshRetry { version: string; copies: RefreshCopy[] }

function readRefreshRetry(file: string): RefreshRetry | undefined {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.nlink !== 1) return undefined;
    const retry = JSON.parse(readFileSync(file, "utf8")) as RefreshRetry;
    if (typeof retry?.version === "string" && Array.isArray(retry.copies) &&
      retry.copies.every(x => x && CLIENTS.includes(x.c) && typeof x.v === "string")) return retry;
  } catch { /* missing, linked or unrecognised record */ }
  return undefined;
}

/** A file or directory of the wrong type is a failed refresh, not a user's intentionally protected edit or link. */
function refreshConflict(result: Result): boolean {
  return result.action === "skipped" && (result.reason === "not a regular file" || result.reason === "managed directory is not a directory");
}

/** Publish a complete state record so another CLI never reads a partial version or work list. */
function writeRefreshState(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, text + "\n");
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch { /* report the write error even if cleanup failed */ }
    throw e;
  }
  renameInPlace(tmp, file);
}

function lastCliVersion(file: string): string {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

/**
 * The first run after the CLI changed (`npm i -g`): older global copies follow it, files only.
 * An ordinary run reads only the stamp. On change, serialize, then publish the stamp once the refresh succeeds.
 */
export function refreshAfterCliChange(env: NodeJS.ProcessEnv, current = cliVersion()): string | undefined {
  // a test that starts the built CLI never refreshes the developer's own skills
  if (env.VITEST) return undefined;
  const dir = configHome(env);
  const file = join(dir, CLI_VERSION_FILE);
  if (lastCliVersion(file) === current) return undefined;
  if (managedPathProblem(dir, CLI_VERSION_FILE) || managedPathProblem(dir, CLI_VERSION_FILE + ".lock")) return undefined;
  return withFileLock(file + ".lock", "the CLI skills refresh", () => refreshCopies(env, file, current));
}

function refreshCopies(env: NodeJS.ProcessEnv, file: string, current: string): string | undefined {
  const last = lastCliVersion(file);
  if (last === current) return undefined;
  const retryFile = file + ".retry.json";
  const saved = readRefreshRetry(retryFile);
  const pending = new Map((saved?.version === current ? saved.copies : []).map(x => [x.c, x.v]));
  const complete = () => {
    writeRefreshState(file, current);
    try {
      if (readRefreshRetry(retryFile)) unlinkSync(retryFile);
    } catch { /* the successful version stamp makes a leftover retry record harmless */ }
  };
  // the oldest of a client's skills, commands and agents: a refresh that stopped half-way left the folders after it behind
  const oldest = (c: Client): string | undefined => {
    const d = clientDirs(c, env, { global: true });
    const v = ownCopyVersion(d.skills);
    // An uninstall that kept only user edits must not be undone by a pending refresh.
    if (!v) return undefined;
    return pending.get(c) || [v, ...[d.commands?.dir, d.agents?.dir].map((x) => (x ? readManifest(x).version : ""))].filter(Boolean).sort(compareVersions)[0];
  };
  const older = CLIENTS.map((c) => ({ c, v: oldest(c) })).filter((x): x is RefreshCopy => !!x.v && compareVersions(x.v, current) < 0);
  let reports: ClientReport[];
  let retry = older;
  const save = () => {
    if (lstatSync(retryFile, { throwIfNoEntry: false }) && !readRefreshRetry(retryFile)) {
      throw new DpekError(`${retryFile}: not a dpek refresh record`);
    }
    writeRefreshState(retryFile, JSON.stringify({ version: current, copies: retry }));
  };
  try {
    if (!older.length) {
      complete();
      return undefined;
    }
    // Record work before writing any client files. A process can stop after its manifests are already current.
    save();
    const neverTouch = [...new Set([...neverTouchHere(), ...installedNeverTouch(env)])];
    reports = installClients(older.map((x) => x.c), env, { global: true, agents: "installed", files: true, neverTouch });
    const conflicts = reports.filter(r => r.results.some(refreshConflict));
    if (conflicts.length) {
      retry = older.filter(x => conflicts.some(r => r.client === x.c));
      save();
      const first = conflicts[0].results.find(refreshConflict)!;
      throw new DpekError(`${first.path}: ${first.reason}`);
    }
    complete();
  } catch (e) {
    if (older.length === 0) return undefined; // there was no client work to do
    return `dpek: the skills and agents of ${retry.map((x) => x.c).join(", ")} were not refreshed to ${current} (${(e as Error).message.split("\n")[0]}): run 'dpek skills update'`;
  }
  const changed = reports.flatMap((r) => r.results).filter((r) => r.action === "created" || r.action === "updated" || r.action === "removed").length;
  const kept = reports.flatMap((r) => r.results.filter((x) => x.action === "skipped" && x.reason === "changed by the user").map((x) => `${r.client} ${relative(r.dir, x.path).replace(/\\/g, "/")}`));
  const excluded = reports.flatMap(r => r.results.filter(x => x.action === "skipped" && x.reason !== "changed by the user"));
  const from = last && compareVersions(last, current) < 0 ? last : older[0].v;
  const keptLine = kept.length ? `; kept ${kept.length} file(s) you edited: ${kept.slice(0, 3).join(", ")}${kept.length > 3 ? ", ..." : ""} (they stay at their old version; doctor names a skill among them as edited:<client> while the pack has changes it lacks: dpek skills diff)` : "";
  const migrationIncomplete = excluded.some(x => x.reason === PREVIOUS_AGENTS_KEPT);
  const excludedLine = excluded.length ? `; skipped ${excluded.length} protected or existing path(s): ${excluded.slice(0, 3).map(x => `${x.path} (${x.reason})`).join(", ")}${excluded.length > 3 ? ", ..." : ""}` : "";
  return `dpek: dpek ${from} -> ${current}: skills and agents of ${older.map((x) => x.c).join(", ")} ${migrationIncomplete ? "partially refreshed (previous agents kept)" : "refreshed"} (${changed} files)${keptLine}${excludedLine}`;
}

/**
 * Skill files of a client's global copy that you edited while the pack changed them since the version of your copy: they
 * stay at that version. A copy whose marker you set to the CLI's version counts as brought up to date by you; the next
 * install at that version (installEntries) records that version's text as its base, so a later release names it only
 * when the pack changed it again.
 */
export function editedBehind(env: NodeJS.ProcessEnv, client: Client, current = cliVersion()): { rel: string; version: string }[] {
  const dirs = clientDirs(client, env, { global: true });
  const dir = dirs.skills;
  const man = readManifest(dir);
  if (!Object.keys(man.files).length) return [];
  const packAt = new Map<string, Map<string, string>>();
  const packed = (v: string, rel: string) => {
    if (!packAt.has(v)) packAt.set(v, new Map(clientSkills(dirs, env, v).map((e) => [e.rel, e.content])));
    return packAt.get(v)!.get(rel);
  };
  const out: { rel: string; version: string }[] = [];
  for (const [rel, recorded] of Object.entries(man.files)) {
    const now = packed(current, rel);
    const abs = join(dir, rel);
    if (now === undefined || managedPathProblem(dir, rel) || !existsSync(abs)) continue;
    const local = readNorm(abs);
    const sum = sha256(local);
    if (sum === recorded || sum === sha256(now)) continue;
    const v = markerVersion(local);
    if (v && compareVersions(v, current) >= 0) continue;
    // the pack's text of this file is the same as when your copy was installed: your edit sits on today's text
    if (v && sha256(packed(v, rel) ?? "") === recorded) continue;
    out.push({ rel, version: v ?? "unknown" });
  }
  return out;
}
