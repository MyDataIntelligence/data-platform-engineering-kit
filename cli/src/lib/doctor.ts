import { refTemplateSource } from "./prTemplate.js";
import { spawn, spawnSync } from "./proc.js";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configHome } from "./configHome.js";
import { parse } from "yaml";
import { AdoClient, parseRemote, type AdoRemote, type FetchFn } from "./ado.js";
import { cachedDetections, fabricTokenAtHand } from "./team-detect.js";
import { effective, questions } from "./team-guide.js";
import { defaultExec, defaultTokenCache, forgetAzFailures, gitCredentialInput, keepAzToken, makeAuth, type Exec, ADO_RESOURCE, NOT_SIGNED_IN_PREFIX } from "./auth.js";
import { CLIENTS, clientDirs, opencodeAgentSource, opencodeVersion } from "./clients.js";
import type { Ctx } from "./context.js";
import { git as localGit, remoteUrl, repoRoot } from "./git.js";
import { dpekLimits, COMPACT_AT_TOKENS, COMPACTION_SETTING, compactionMode, compactionState, DEFAULT_AGENT, DEFAULT_AGENT_SETTING, defaultAgentState, permissionState } from "./opencodePermission.js";
import { clientHasAgents, compareVersions, COPILOT_CHEAP_MODEL, editedBehind, installedVersion, readManifest, subagentModels } from "./install.js";
import { managedPathProblem } from "./installPath.js";
import { RETIRED_SKILLS, retiredPresent } from "./retiredSkills.js";
import { cliNodeMajor, cliVersion, packRoot } from "./pack.js";
import { requiredPaths, validateTeam } from "./schema.js";
import { defaultTargetFor, loadTeam, readUtf8, TEAM_FILE } from "./team.js";
import { sonarDoctorLine } from "./sonar.js";
import { allowedPrefixes, disallowedPatterns, prefixFor } from "./branchPrefix.js";
import { hasSections, resolveTemplate } from "./templates.js";
import { routeLine, sqlRouteSetting } from "./fabric-sql-route.js";
import { runningFrom, shimsCheck } from "./shims.js";
import { legacyFootprint, LEGACY_FIX } from "./legacy.js";
import { aihubFootprint, aihubSettingsLine, AIHUB_FIX } from "./legacyAihub.js";
import { dpekDir } from "./dpekDir.js";
import { placeOf } from "./repoHere.js";
import { guidelineFilePaths, lintGuidelines } from "./guidelines.js";
import { fallbackTarget } from "./target.js";
import { cliCheck } from "./updateCheck.js";
import { validateTeamText } from "./teamValidate.js";

export interface Check {
  name: string;
  status: "OK" | "FIX";
  detail: string;
  fix?: string;
}

/** Above this a single git start is slow (antivirus); doctor then points to dpek speed check. */
export const SLOW_GIT_START_MS = 300;

const ok = (name: string, detail: string): Check => ({ name, status: "OK", detail });
const fix = (name: string, detail: string, how: string): Check => ({ name, status: "FIX", detail, fix: how });

/** Node against the oldest one this package promises (engines in its package.json); `need` null: that could not be read. */
export function nodeCheck(version: string = process.versions.node, need: number | null = cliNodeMajor()): Check {
  if (need === null) return fix("node", `v${version}; the Node this dpek needs could not be read from its package.json`, "reinstall with 'npm i -g data-platform-engineering-kit'");
  return Number(version.split(".")[0]) >= need
    ? ok("node", `v${version}`)
    : fix("node", `v${version} is too old (needs ${need} or newer)`, `install Node ${need} or newer from nodejs.org`);
}

/** Never prompts: a credential helper that wants a terminal fails instead of hanging. */
const quietExec: Exec = (cmd, args, input) => {
  if (cmd !== "git") return defaultExec(cmd, args, input);
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    input,
    timeout: 10000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
  });
  if (r.error || r.status !== 0) throw new Error(r.error?.message ?? (r.stderr || "").trim());
  return r.stdout;
};

function checkAuth(ctx: Ctx, remote?: AdoRemote): Check {
  const how = "run 'az login', set DPEK_ADO_PAT, or sign in once with git (git credential manager)";
  const pat = ctx.env.DPEK_ADO_PAT ? "DPEK_ADO_PAT" : ctx.env.AZURE_DEVOPS_EXT_PAT ? "AZURE_DEVOPS_EXT_PAT" : "";
  if (pat) return ok("auth", `PAT from environment (${pat})`);
  const exec = ctx.exec ?? quietExec;
  try {
    const j = JSON.parse(exec("az", ["account", "get-access-token", "--resource", ADO_RESOURCE, "--output", "json"])) as { accessToken?: string; expires_on?: number | string; expiresOn?: string };
    if (j.accessToken) {
      // kept for the request to the organisation that follows (and the next command): az is not started a second time
      if (!ctx.exec || ctx.tokenCache) keepAzToken(ctx.tokenCache ?? defaultTokenCache(ctx.env), j, ctx.now);
      // az answers now: a failure remembered from a moment ago no longer holds for the commands that follow
      if (!ctx.exec) forgetAzFailures(ctx.env);
      return ok("auth", "Azure CLI token (az login)");
    }
  } catch {
    /* next method */
  }
  try {
    if (/^password=.+$/m.test(exec("git", ["credential", "fill"], gitCredentialInput(remote?.org, remote)))) {
      return ok("auth", "git credential");
    }
  } catch {
    /* none */
  }
  return fix("auth", "no way to sign in to Azure DevOps works", how);
}

/** A process that answers with its output; `signal` ends it. */
export type AsyncExec = (cmd: string, args: string[], input: string | undefined, signal: AbortSignal) => Promise<string>;

const spawnText: AsyncExec = (cmd, args, input, signal) =>
  new Promise((resolve, reject) => {
    const git = cmd === "git";
    // never prompts: a credential helper that wants a terminal fails instead of hanging
    const child = spawn(cmd, args, {
      shell: process.platform === "win32" && cmd === "az",
      windowsHide: true,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      env: git ? { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" } : process.env,
    });
    let out = "";
    let err = "";
    const stop = () => child.kill();
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`${cmd} gave no answer in time`));
    }, git ? 10_000 : 30_000);
    signal.addEventListener("abort", stop, { once: true });
    child.stdout?.on("data", (d) => (out += String(d)));
    child.stderr?.on("data", (d) => (err += String(d)));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (code === 0) resolve(out);
      else reject(new Error(err.trim() || `exit ${code}`));
    });
    // A helper can exit before it reads stdin. The pipe emits its own error,
    // independently of the child process's error and close events.
    child.stdin?.on("error", (e) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      stop();
      reject(e);
    });
    child.stdin?.end(input);
  });

/**
 * checkAuth with az and git's credential manager asked side by side: when neither is signed in the wait is the slower of the
 * two, not both added up (about 26 s on a Windows laptop). az still comes first: its token is kept for the request that follows.
 */
export async function checkAuthAsync(ctx: Ctx, run?: AsyncExec, remote?: AdoRemote): Promise<Check> {
  const how = "run 'az login', set DPEK_ADO_PAT, or sign in once with git (git credential manager)";
  const pat = ctx.env.DPEK_ADO_PAT ? "DPEK_ADO_PAT" : ctx.env.AZURE_DEVOPS_EXT_PAT ? "AZURE_DEVOPS_EXT_PAT" : "";
  if (pat) return ok("auth", `PAT from environment (${pat})`);
  const exec: AsyncExec = run ?? (ctx.exec ? async (cmd, args, input) => ctx.exec!(cmd, args, input) : spawnText);
  const stop = new AbortController();
  const az = exec("az", ["account", "get-access-token", "--resource", ADO_RESOURCE, "--output", "json"], undefined, stop.signal).then(
    (text) => JSON.parse(text) as { accessToken?: string; expires_on?: number | string; expiresOn?: string },
    () => undefined,
  );
  const gc = exec("git", ["credential", "fill"], gitCredentialInput(remote?.org, remote), stop.signal).then(
    (text) => /^password=.+$/m.test(text),
    () => false,
  );
  const j = await az.catch(() => undefined);
  if (j?.accessToken) {
    stop.abort();
    if (!ctx.exec || ctx.tokenCache) keepAzToken(ctx.tokenCache ?? defaultTokenCache(ctx.env), j, ctx.now);
    if (!ctx.exec) forgetAzFailures(ctx.env);
    return ok("auth", "Azure CLI token (az login)");
  }
  return (await gc) ? ok("auth", "git credential") : fix("auth", "no way to sign in to Azure DevOps works", how);
}

/** What runChecks found on the way, for the check that needs the network (checkOrgAccess). */
export interface Found {
  remote?: AdoRemote;
}

/** How long doctor waits for the organisation's answer. */
const ORG_PROBE_MS = 8000;

/**
 * The auth check proves that a credential exists, not that the organisation accepts it. This asks the organisation of the
 * repository (one small request). The usual cause of "doctor is green and every command says not signed in" is az's
 * default sign-in being of another tenant than the organisation's: the client then uses az's sign-in of that tenant by
 * itself, and when az has none the check names the tenant and the command. Not reachable (offline, a proxy): no verdict.
 */
export async function checkOrgAccess(ctx: Ctx, checks: Check[], remote: AdoRemote | undefined): Promise<void> {
  const i = checks.findIndex((c) => c.name === "auth");
  if (!remote || i < 0 || checks[i].status !== "OK") return;
  const had = checks[i].detail;
  const fetchFn = ((input: Parameters<FetchFn>[0], init?: Parameters<FetchFn>[1]) => ctx.fetch(input, { ...init, signal: AbortSignal.timeout(ORG_PROBE_MS) })) as FetchFn;
  const client = new AdoClient(remote, makeAuth({ env: ctx.env, exec: ctx.exec, cacheFile: ctx.tokenCache }), fetchFn);
  try {
    const d = await client.getOrg<{ authenticatedUser?: { providerDisplayName?: string } }>("connectionData");
    const who = d.authenticatedUser?.providerDisplayName;
    checks[i] = ok("auth", `${had}; ${remote.org} accepts it${who ? ` (${who})` : ""}`);
  } catch (e) {
    const m = (e as Error).message.replace(/\s+/g, " ").trim();
    if (!m.startsWith(NOT_SIGNED_IN_PREFIX)) {
      checks[i] = ok("auth", `${had}; not checked with ${remote.org} (${m.slice(0, 140)})`);
      return;
    }
    const how = m.slice(NOT_SIGNED_IN_PREFIX.length).replace(/^:\s*/, "");
    checks[i] = fix("auth", `${remote.org} refuses the sign-in (${had})`, /git credential/.test(had) ? "the saved git credential is refused: sign in again with git (git credential manager), run 'az login' or set DPEK_ADO_PAT" : how);
  }
}

/**
 * The checks with the sign-in probes started side by side with the rest (checkAuthAsync). They start after git's start time is
 * measured: three process starts at once would make that look slow on a laptop with antivirus.
 */
export async function runChecksAsync(ctx: Ctx, found: Found = {}): Promise<Check[]> {
  let auth: Promise<Check> | undefined;
  const waiting: Check = { name: "auth", status: "FIX", detail: "" };
  const checks = runChecks(ctx, undefined, found, (remote) => ((auth = checkAuthAsync(ctx, undefined, remote)), waiting));
  const i = checks.indexOf(waiting);
  if (i >= 0 && auth) checks[i] = await auth;
  return checks;
}

/** Only check skill entry points recorded as installed, never optional clients, agents or unmanaged files. */
function missingManagedSkills(dir: string): string[] {
  return Object.keys(readManifest(dir).files).filter((rel) => {
    const name = /^([a-z0-9][a-z0-9-]*)\/SKILL\.md$/.exec(rel)?.[1];
    if (!name || Object.hasOwn(RETIRED_SKILLS, name)) return false;
    try {
      return !managedPathProblem(dir, rel) && !lstatSync(join(dir, rel), { throwIfNoEntry: false });
    } catch {
      return false; // Permission problems are not proof that a file is missing.
    }
  });
}

/** `auth`: gives the sign-in check's place in the list (runChecksAsync); else it is asked here, one method after the other. */
export function runChecks(ctx: Ctx, platform: NodeJS.Platform = process.platform, found: Found = {}, auth?: (remote?: AdoRemote) => Check): Check[] {
  const checks: Check[] = [];
  // Windows, global npm install: the three files behind the dpek command (a half-done npm update leaves them moved aside)
  const shims = shimsCheck(ctx.installPath ?? runningFrom(), platform);
  if (shims) checks.push(shims);
  checks.push(nodeCheck());
  // the newest dpek on the registry, from the last daily read (lib/updateCheck.ts): an old CLI and its old skills show here
  const cli = cliCheck(ctx.env);
  checks.push(cli);
  const t0 = performance.now();
  const g = spawnSync("git", ["--version"], { encoding: "utf8" });
  const gitMs = Math.round(performance.now() - t0);
  checks.push(g.status === 0 ? ok("git", g.stdout.trim()) : fix("git", "git is not available", "install git and make sure it is on the PATH"));
  // an antivirus that scans every process start makes every git call slow: dpek speed check measures it and says what helps
  if (g.status === 0 && gitMs > SLOW_GIT_START_MS) checks.push(fix("speed", `git needs ${gitMs} ms to start (normal < 80 ms)`, "dpek speed check"));

  let root: string | undefined;
  try {
    root = repoRoot(ctx.cwd);
  } catch {
    // not a problem by itself: dpek finds or clones the repository and uses or makes its worktree (repos clone, story start <link>)
    const p = placeOf(ctx.cwd);
    checks.push(ok("repository", p.kind === "bare" ? `${p.clone} is a clone without a work tree: dpek runs in one of its worktrees (or makes one)` : "not in a repository: fine, dpek finds or clones the repository itself (dpek repos clone <name>, dpek story start <story link>)"));
  }
  let repoName = "";
  let remote: AdoRemote | undefined;
  if (root) {
    try {
      const r = parseRemote(remoteUrl(root));
      remote = r;
      found.remote = r;
      repoName = r.repo;
      checks.push(ok("remote", `${r.org}/${r.project}/${r.repo}`));
    } catch (e) {
      const hasOrigin = localGit(root, ["remote"], { allowFail: true }).split("\n").includes("origin");
      checks.push(fix("remote", (e as Error).message, hasOrigin
        ? "set origin to the Azure DevOps clone URL: git remote set-url origin <url>"
        : "add origin with the Azure DevOps clone URL: git remote add origin <url>"));
    }
  }
  checks.push(auth ? auth(remote) : checkAuth(ctx, remote));

  if (root) {
    const teamPath = join(root, TEAM_FILE);
    if (!existsSync(teamPath)) {
      // no work for the agent: dpek runs on its defaults (or the team repository's file); the team is set up only on request
      checks.push(
        Object.keys(loadTeam(root)).length
          ? ok("team.yaml", `the team's ${TEAM_FILE} from the team repository`)
          : ok("team.yaml", `none in this repository: dpek uses its defaults; only when the user asks to set up the team, in a repository of the team: dpek team setup`),
      );
    } else {
      try {
        const text = readUtf8(teamPath);
        const data = parse(text);
        const schemaFile = join(packRoot(), "skills", "_shared", "references", "team.schema.yaml");
        // the required keys, and what dpek team validate calls an error (a misspelled or unknown key, a wrong value)
        const errors = validateTeamText(text).problems.filter((p) => p.severity === "error");
        const problems = [...validateTeam(data, requiredPaths(readFileSync(schemaFile, "utf8"))), ...errors.map((p) => `line ${p.line}: ${p.message}`)];
        // a key with no near match may be one a colleague's newer dpek knows: then the team's file is right and this CLI is old
        const newer = errors.filter((p) => p.code === "unknownKey" && !p.closest).map((p) => p.key);
        const edit = `edit ${TEAM_FILE} (dpek team validate lists each problem, docs/team-yaml.md explains the keys) and open a pull request`;
        const how = !newer.length
          ? edit
          : cli.status === "FIX"
            ? `dpek update first (a newer dpek may know ${newer.join(", ")}); what is still unknown after that: ${edit}`
            : `a newer dpek may know ${newer.join(", ")}: dpek update --check; a typo or an old key: ${edit}`;
        checks.push(problems.length ? fix("team.yaml", problems.join("; "), how) : ok("team.yaml", `${TEAM_FILE} is valid`));
      } catch (e) {
        checks.push(fix("team.yaml", `cannot be read: ${(e as Error).message.split("\n")[0]}`, `repair ${TEAM_FILE} (valid YAML). To recreate it, move the invalid file to a backup outside the repository first, then run 'dpek init --no-pr'`));
      }
    }
    const team = loadTeam(root);
    if (existsSync(teamPath)) {
      // keys team.yaml leaves open that dpek could only guess: from the detection cache, no network
      const found = remote ? cachedDetections(ctx.env, remote, (ctx.now ?? Date.now)()) : [];
      const open = questions(effective(team, found), 99).filter((q) => q.key !== "language");
      for (const q of open) checks.push(fix(`team:${q.key}`, `not in team.yaml and not sure (found: ${q.choices.join(", ")})`, `ask the user, then: ${q.command}`));
      // the language is never assumed: without it stories, PR sections and prompts are English, also for a Dutch team
      const lang = String(team.language ?? "").toLowerCase();
      if (lang !== "nl" && lang !== "en")
        checks.push(fix("team:language", "no language in team.yaml: English is used for stories, PR text, prompts and empty sections", "add language: nl for Dutch (or en): dpek team set language nl"));
      // the branches dpek makes take only the team's prefixes (branches.allowedPrefixes, default feature/ hotfix/ release/)
      const bad = disallowedPatterns(team);
      if (bad.length)
        checks.push(
          fix(
            "team:branches",
            `${bad.map((b) => `${b.key} "${b.pattern}"`).join(", ")} makes branches outside branches.allowedPrefixes (${allowedPrefixes(team).join(", ")}); dpek uses ${prefixFor(team)} instead`,
            `change the pattern (dpek team set ${bad[0].key} "${prefixFor(team)}{storyId}-{slug}") or add its prefix to branches.allowedPrefixes`,
          ),
        );
    }
    // which route `dpek fabric sql` takes on this PC (lakehouse data through the SQL endpoint or Livy): only for a team with Fabric
    if ((team as { fabric?: unknown }).fabric || ctx.env.DPEK_FABRIC_SQL_ROUTE) checks.push(ok("fabric-sql-route", routeLine(sqlRouteSetting(team, ctx.env), ctx.env, (ctx.now ?? Date.now)())));
    // the SonarQube CLI (dpek sonar check, the secrets check before a commit): only when the repository uses Sonar or the CLI is here
    const sonar = sonarDoctorLine(root, team, ctx.env);
    if (sonar) checks.push(sonar.ok ? ok("sonar", sonar.text) : fix("sonar", sonar.text, sonar.fix ?? "dpek sonar check"));
    const guidelines = guidelineFilePaths(team); // a list, or { files: [path | { path, applyTo }], linters }
    if (guidelines.length) {
      const missing = guidelines.filter((g) => !existsSync(join(root, g)));
      checks.push(
        missing.length
          ? fix("guidelines", `listed in team.yaml but not found: ${missing.join(", ")}`, "add the files or remove them from guidelines: in team.yaml")
          : ok("guidelines", `${guidelines.length} guideline file(s) found`),
      );
    }
    // the repository's own guidance files: links that go nowhere, applyTo that fits no file, rules an agent cannot read
    const lint = lintGuidelines(root, team);
    if (lint.length) checks.push(fix("guidelines-lint", `${lint.length} problem(s) in the guidance files, e.g. ${lint[0].file}${lint[0].line ? `:${lint[0].line}` : ""}: ${lint[0].message}`, "see all: dpek guidelines lint"));
    // the guidelines that ship with dpek: a team.yaml from before they existed keeps them off; say once how to switch them on
    const g = (team as Record<string, unknown>).guidelines;
    const hasBuiltinKey = !!g && typeof g === "object" && !Array.isArray(g) && "builtin" in (g as Record<string, unknown>);
    if (existsSync(join(root, TEAM_FILE)) && !hasBuiltinKey)
      checks.push(ok("guidelines-builtin", "tip: dpek ships a generic guidelines set (python, logging, testing, pipelines, ...), off for this team.yaml; switch it on with guidelines: { builtin: { enabled: true } } (dpek team set guidelines.builtin.enabled true), see docs/team-yaml.md"));
    const target = defaultTargetFor(team, repoName) || fallbackTarget(root);
    const tpl = resolveTemplate(target, refTemplateSource(root!));
    checks.push(
      tpl
        ? ok("pr-template", `${tpl.path} (${tpl.from === "ref" ? `on origin/${target}` : "in the working tree only"})${!tpl.content.trim() || hasSections(tpl.content) ? "" : '; it has no "## " sections: dpek uses it as it is and puts the PR text after it'}`)
        : fix("pr-template", "no pull request template found", "run 'dpek init' or add .azuredevops/pull_request_template.md"),
    );
  }

  const fabricToken = fabricTokenAtHand(ctx.env, (ctx.now ?? Date.now)(), ctx.tokenCache && `${ctx.tokenCache}.fabric`);
  checks.push(ok("fabric", fabricToken ? "token at hand (Fabric commands and workspace detection work)" : "no token at hand; Fabric commands sign in with 'az login' or DPEK_FABRIC_TOKEN when used"));

  const current = cliVersion();
  for (const c of CLIENTS) {
    const copies = [
      { label: "global", dir: clientDirs(c, ctx.env, { global: true }).skills },
      ...(root ? [{ label: "project", dir: clientDirs(c, ctx.env, { global: false, root }).skills }] : []),
    ].map((p) => ({ ...p, version: installedVersion(p.dir), missing: missingManagedSkills(p.dir) }));
    const found = copies.filter((p) => p.version !== undefined);
    const incomplete = copies.filter((p) => p.missing.length);
    // Claude Code is opt-in: nothing to report until it has been installed
    if (c === "claude" && !found.length && !incomplete.length && !clientHasAgents(ctx.env, c)) continue;
    const stale = found.filter((p) => compareVersions(p.version!, current) < 0);
    const where = found.map((p) => `${p.label} ${p.dir} (dpek ${p.version})`).join(", ");
    checks.push(
      incomplete.length
        ? fix(`skills:${c}`,
            incomplete.map((p) => `${p.label} copy missing ${p.missing.length} managed skill(s): ${p.missing.slice(0, 3).join(", ")}`).join("; "),
            incomplete.map((p) => p.label === "global"
              ? `run 'dpek skills update --client ${c}'`
              : `run 'dpek skills install --client ${c} --into-repo'`).join("; "))
        : !found.length
          ? fix(`skills:${c}`, "dpek skills not installed", `dpek skills install --client ${c}`)
          : stale.length
            ? fix(`skills:${c}`, `stale copy, older than the CLI ${current}: ${where}`, "run 'dpek skills update'")
            : ok(`skills:${c}`, where),
    );
    // a skill you edited stays at the version of your copy; named while the pack changed it since (lib/install.ts editedBehind)
    const edited = found.some((p) => p.label === "global") ? editedBehind(ctx.env, c, current) : [];
    if (edited.length)
      checks.push(
        fix(
          `edited:${c}`,
          `${edited.length} skill file(s) you edited stay at an older dpek while the pack changed them: ${edited.slice(0, 3).map((f) => `${f.rel} (dpek ${f.version})`).join(", ")}${edited.length > 3 ? ", ..." : ""}`,
          `ask the user: keep the edit (add what 'dpek skills diff --client ${c}' shows, set the file's marker to dpek ${current}, then 'dpek skills update') or take the pack's version (delete the file, then 'dpek skills update')`,
        ),
      );
    // skills that left the pack: `dpek skills install` removes them where dpek put them
    const old = [
      { label: "global", dir: clientDirs(c, ctx.env, { global: true }).skills },
      ...(root ? [{ label: "project", dir: clientDirs(c, ctx.env, { global: false, root }).skills }] : []),
    ].flatMap((p) => retiredPresent(p.dir).map((n) => `${n} (${p.label}, now ${RETIRED_SKILLS[n]})`));
    if (old.length) checks.push(fix(`old-skills:${c}`, `old dpek skills still installed: ${old.join(", ")}`, `run 'dpek skills install --client ${c}' (a skill you changed yourself stays: remove it by hand when you no longer need it)`));
    const agents = clientDirs(c, ctx.env, { global: true }).agents;
    if (agents) {
      // the agents are optional: not installed is fine, a stale copy or the wrong opencode format is not
      const where = [agents.dir, agents.other].find((d) => d && agentsVersion(d) !== undefined);
      const v = where ? agentsVersion(where) : undefined;
      const want = c === "opencode" ? ` (opencode ${opencodeVersion(ctx.env) ?? "not found, 1.x format"}: ${agents.source === "opencode2" ? "2.x format, agents/ with permissions" : "1.x format, agent/ with a permission map"})` : "";
      checks.push(
        !where
          ? ok(`agents:${c}`, `optional dpek agents not installed (dpek skills install --client ${c} adds them)${want}`)
          : where !== agents.dir
            ? fix(`agents:${c}`, `agents are in ${where}, the format of the other opencode version${want}`, "run 'dpek skills update'")
            : v && compareVersions(v, current) < 0
              ? fix(`agents:${c}`, `stale agents, older than the CLI ${current}: ${where} (dpek ${v})`, "run 'dpek skills update'")
              : ok(`agents:${c}`, `${where} (dpek ${v ?? current})${want}`),
      );
    }
    if (c === "opencode" && opencodeAgentSource(ctx.env) === "opencode2") {
      // opencode 2: dpek in its screen (sidebar, the line under the prompt, the banner, the panel)
      const tui = join(dirname(clientDirs("opencode", ctx.env, { global: true }).skills), "plugins", "dpek", "tui.tsx");
      checks.push(
        existsSync(tui)
          ? ok("tui:opencode", `dpek in opencode's screen: sidebar, the line under the prompt, the banner and /dpek (${tui})`)
          : fix("tui:opencode", "opencode 2 without dpek's plugin for its screen (sidebar, banner, /dpek panel)", "run 'dpek skills install' in a shell where 'opencode --version' works"),
      );
    }
    if (c === "opencode" && agents) {
      // the models of the dpek agents: a flex tier is refused; a cheap model equal to the chat's makes every subagent expensive
      const m = subagentModels(ctx.env);
      const settings = join(configHome(ctx.env), "settings.json");
      const setCheap = `set "subagentModels": { "cheap": "<provider>/<cheap model>" } in ${settings} (with GitHub Copilot: ${COPILOT_CHEAP_MODEL}), then run 'dpek skills install'`;
      // the main agent runs on its own model, else on the chat's: a cheap model equal to that one saves nothing
      // Luna for the main agent and the subagents is the GitHub Copilot default on purpose (the user's choice): no warning then
      const sameAsChat = !!m.cheap && m.cheap === (m.orchestrator ?? m.chat) && !(m.cheapIsCopilotDefault && m.orchestratorIsCopilotDefault);
      checks.push(
        m.refused?.length
          ? fix("models:opencode", `flex-tier model refused (never used): ${m.refused.join(", ")}`, "set a model without flex: DPEK_MODEL_CHEAP / DPEK_MODEL_STRONG / DPEK_MODEL_ORCHESTRATOR or subagentModels in settings.json")
          : !m.cheap
            ? fix("models:opencode", "no cheap model for the subagents: every subagent runs on the chat's model", setCheap)
            : sameAsChat
              ? fix("models:opencode", `the cheap model of the subagents (${m.cheap}) is the chat's model: every subagent runs on it`, setCheap)
              : ok("models:opencode", `main agent ${m.orchestrator ?? `the chat's model${m.chat ? ` (${m.chat})` : ""}`}${m.orchestratorIsCopilotDefault ? " (default for GitHub Copilot; subagentModels.orchestrator in settings.json wins)" : ""}, subagents ${m.cheap}${m.cheapIsCopilotDefault ? " (default for GitHub Copilot; subagentModels.cheap in settings.json wins)" : ""}, second try ${m.strong ?? m.orchestrator ?? "the chat's model"}`),
      );
      // the agent a new chat starts with (opencode's global config); the user's own choice stays
      const d = defaultAgentState(ctx.env);
      const off = `off: dpek skills install --default-agent off`;
      checks.push(
        !d.wanted
          ? ok("default-agent:opencode", `a new chat starts with ${d.agent && d.state !== "dpek" ? `your agent "${d.agent}"` : "opencode's own agent"}: dpek as the default agent is switched off ("${DEFAULT_AGENT_SETTING}": false in ${settings}; on: dpek skills install --default-agent on)`)
          : d.state === "dpek"
            ? ok("default-agent:opencode", `a new chat starts with the ${DEFAULT_AGENT} agent (default_agent in ${d.file}; ${off})`)
            : d.state === "own"
              ? ok("default-agent:opencode", `a new chat starts with your own default agent "${d.agent}" (${d.file}); it stays. For dpek: set "default_agent": "${DEFAULT_AGENT}" there`)
              : fix("default-agent:opencode", d.state === "unreadable" ? `${d.file} has comments, dpek cannot edit it: a new chat starts with opencode's own agent` : "a new chat starts with opencode's own agent, not with dpek", d.state === "unreadable" ? `add "default_agent": "${DEFAULT_AGENT}" to ${d.file} (${off})` : `run 'dpek skills install' (${off})`),
      );
    }
    if (c === "opencode" && found.some((p) => p.label === "global")) {
      const s = permissionState(ctx.env);
      checks.push(
        s.state === "allowed"
          ? ok("permission:opencode", `skills folder may be read without a prompt (${s.file})`)
          : s.manual
            ? fix("permission:opencode", "the current policy controls access to the skill files", `review permission.external_directory in ${s.file} if you want to allow these paths: ${s.patterns.join(", ")}`)
            : fix("permission:opencode", s.state === "unreadable" ? `${s.file} has comments, dpek cannot edit it` : "opencode will ask before a skill reads its templates (and 'opencode run' rejects that)", s.state === "unreadable" ? `add "permission": {"external_directory": {${s.patterns.map((p) => `"${p}": "allow"`).join(", ")}}}` : "dpek skills install --client opencode"),
      );
      const mode = compactionMode(ctx.env);
      if (opencodeAgentSource(ctx.env) === "opencode2" && mode !== "150k") {
        // late (default): opencode's own moment near the model's window; manual: only /compact. dpek's old 150K limit is gone
        const l = dpekLimits(ctx.env);
        const how = mode === "manual" ? "only when you ask (/compact)" : "near the model's window (about 1M tokens); /compact any time";
        checks.push(
          l.unreadable
            ? fix("compaction:opencode", `${l.file} has comments, dpek cannot check it`, mode === "manual" ? 'set "compaction": {"auto": false}' : "remove an input limit dpek set on your models")
            : l.models.length
            ? fix("compaction:opencode", `${l.models.join(", ")} still ${l.models.length === 1 ? "summarises" : "summarise"} at about 150K tokens (dpek's old limit)`, "dpek skills install --client opencode")
            : mode === "manual" && !l.autoOff
            ? fix("compaction:opencode", "opencode still summarises by itself", "dpek skills install --client opencode")
            : ok("compaction:opencode", `opencode summarises ${how} (settings.json ${COMPACTION_SETTING}: late, manual or 150k)`),
        );
      } else if (opencodeAgentSource(ctx.env) === "opencode2") {
        // 150k: opencode 2.0 summarises near the model's window (about 1M): dpek sets about 150K per model
        const m = subagentModels(ctx.env);
        const c = compactionState(ctx.env, [m.orchestrator, m.cheap, m.strong]);
        const by = (st: string) => c.rows.filter((r) => r.state === st).map((r) => r.model);
        const done = [...by("set"), ...by("own").map((x) => `${x} (own limit)`)];
        const other = by("small").map((x) => `${x} (window too small, left alone)`);
        checks.push(
          by("unknown").length
            ? // a model opencode does not know has no limit: never OK, the chat would grow to the model's window
              fix(
                "compaction:opencode",
                `no 150K limit for ${by("unknown").join(", ")}: ${c.catalogFound ? "not in opencode's model list" : "opencode's model list could not be read (no models.json, no answer from 'opencode api GET /api/model')"}, so the window is unknown and opencode summarises only near the model's window`,
                `start opencode once (opencode service start) and run: dpek skills install --client opencode. Still unknown: check the model name (opencode models), or set "limit": {"input": ${COMPACT_AT_TOKENS + 20_000}} for it under provider.<provider>.models.<model> in ${c.file}`,
              )
            : by("missing").length
            ? fix("compaction:opencode", `opencode summarises ${by("missing").join(", ")} only near the model's window, not at about 150K tokens`, "dpek skills install --client opencode")
            : ok("compaction:opencode", done.length || other.length ? `summarised at about 150K tokens: ${[...done, ...other].join(", ") || "none"}` : "no model known yet (set subagentModels or a chat model, then dpek skills install)"),
        );
      }
    }
  }
  try {
    const old = legacyFootprint(ctx.env, ctx.cwd);
    checks.push(
      old.found.length
        ? fix("legacy-hub", `the old AI Context Hub is still installed (${old.found.join(", ")}); its skills and rules make agents run 'hub call' instead of dpek`, LEGACY_FIX)
        : ok("legacy-hub", "no old AI Context Hub found"),
    );
  } catch {
    /* an unreadable folder must not fail the doctor */
  }
  try {
    const aihub = aihubFootprint(ctx.env, ctx.cwd);
    const settings = aihubSettingsLine(ctx.env);
    checks.push(
      aihub.found.length
        ? fix("legacy-aihub", `aihub (Data Platform Engineering Kit's name until 2.0.69) is still installed (${aihub.found.join(", ")}): its skills, agents and watcher are there next to Data Platform Engineering Kit's${settings ? `; ${settings}` : ""}`, AIHUB_FIX)
        : ok("legacy-aihub", "no aihub install found"),
    );
  } catch {
    /* an unreadable folder must not fail the doctor */
  }
  if (root) {
    const perf = vscodePerf(root);
    if (perf) checks.push(perf);
  }
  return checks;
}

/** The VS Code extension's performance log: where it is and its summary of the last 24 h (written by the extension). */
function vscodePerf(root: string): Check | undefined {
  try {
    const j = JSON.parse(readFileSync(dpekDir(root, "vscode-perf.json"), "utf8")) as { logDir?: string; updated?: string; summary?: string };
    if (!j.logDir) return undefined;
    return ok("vscode-perf", `log in ${j.logDir}; ${j.summary ?? "no summary yet"}${j.updated ? ` (as of ${j.updated})` : ""}`);
  } catch {
    return undefined;
  }
}

/** The dpek version in the marker of the installed dpek agent file. */
function agentsVersion(dir: string): string | undefined {
  for (const f of ["dpek.md", "dpek.agent.md", "dpek.toml"]) {
    try {
      return /(?:<!-- |^# )dpek (\S+?)(?: -->|$)/m.exec(readFileSync(join(dir, f), "utf8"))?.[1];
    } catch {
      /* try the next name */
    }
  }
  return undefined;
}

export function formatChecks(checks: Check[]): string[] {
  return checks.map((c) => `${c.status.padEnd(4)} ${c.name}: ${c.detail}${c.fix ? ` -> ${c.fix}` : ""}`);
}
