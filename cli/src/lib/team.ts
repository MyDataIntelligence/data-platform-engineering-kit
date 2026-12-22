import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { gitFolders } from "./dpekDir.js";
import { DpekError } from "./errors.js";
import { originDefaultBranch } from "./git.js";
import { findSet } from "./setInfo.js";
import { hasTeamSources, readCopy, teamRepoFor } from "./teamSource.js";
import { neverTouchUnknown, refuseNeverTouchPipeline, registerNeverTouch } from "./never-touch.js";
import { trace } from "./trace.js";

export interface TeamConfig {
  repositories?: { name?: string; defaultTarget?: string; releaseBranches?: string[] }[];
  /** new clones dpek makes; `fetchOldFileVersionsOnlyWhenNeeded` (default true): partial clones, see partialClone.ts */
  clones?: { fetchOldFileVersionsOnlyWhenNeeded?: boolean };
  pullRequest?: {
    /** the language of the pull request text dpek writes; default "en" whatever `language` says (lib/language.ts prLanguage) */
    language?: string;
    template?: string;
    /** title pattern: {storyId} {storyTitle} {branch}; used by dpek pr create (a pattern naming the story only when the story is known) */
    title?: string;
    emptySection?: string;
    /** false: the story's acceptance-criteria table and its count line stay out of the PR description */
    criteriaInDescription?: boolean;
    /** false: no TL;DR block on top of the PR description (lib/prTldr.ts); default on */
    tldr?: boolean;
    /** true: `dpek pr create` stops (exit 5: test first, --draft or --anyway) while criteria of the story are not proven; default: no stop */
    draftUntilCriteriaProven?: boolean;
    optionalSections?: string[];
    /** headings of template sections that list what readers must do themselves after the merge; the CLI refuses vague text there (--as-is overrides) */
    actionSections?: string[];
    /** who the action sections are for, the platform contract (globs; a change there touches users) and where users keep their files (globs per repository); `dpek pr impact` reads it */
    userImpact?: { audience?: string; contractPaths?: string[]; userFiles?: { repository?: string; paths?: string[] }[] };
    /** done by `dpek pr create` right after a new PR exists: story state, auto-complete (only when the target branch has a blocking policy) */
    afterCreate?: { storyState?: string; autoComplete?: boolean };
    /** the release level in the PR title ("[Release minor] ..."), set by pr create/update/fill when missing (lib/prTitleLevel.ts) */
    titleReleaseLevel?: { enabled?: boolean; format?: string; levels?: string[]; targetBranches?: string[]; levelPerChangeType?: Record<string, string> };
  };
  workItems?: {
    storyType?: string;
    /** the Azure DevOps project of the team's stories when it is not the repository's (same organisation) */
    project?: string;
    storyTemplate?: string;
    /** template path per work item type, e.g. Bug and Task (dpek workitem create) */
    templates?: Record<string, string>;
    emptySection?: string;
    /** heading -> ADO field reference name, merged over the defaults */
    sectionFields?: Record<string, string>;
    /** the team's Definition of Done: the same list on every new story (the nu-straks build-up), in the type's DoD field */
    definitionOfDone?: string[];
    areaPath?: string;
    iterationPath?: string;
    tags?: string[];
  };
  /**
   * `allowedPrefixes`: the only prefixes of branches dpek makes (default feature/, hotfix/, release/; lib/branchPrefix.ts).
   * `targets`: branch-name pattern -> the branch it goes to (branchTargetFor).
   */
  branches?: { feature?: string; bugfix?: string; allowedPrefixes?: string[]; protected?: string[]; targets?: Record<string, string> };
  commits?: { format?: string; types?: string[]; scope?: string };
  tests?: { command?: string; /** run once in the temporary copy of `browse change verify` before the tests (a venv, pip install -r requirements.txt) */ setup?: string; map?: { source: string | string[]; tests: string | string[] }[]; /** the whole suite, once per commit, only before a PR to these branches */ wholeSuite?: { command: string; beforePrTo?: string[] } };
  cherryPick?: { groups?: Record<string, string[]> };
  /** wiki updates (dpek wiki update): `pageTemplate` is the path of the markdown template a NEW wiki page follows */
  wiki?: { pageTemplate?: string; links?: { page: string; title?: string; paths?: string[]; words?: string[]; repo?: string }[] };
  /**
   * workshops (dpek workshop): `slides` is the team's PowerPoint (.pptx or .potx) the slides of a session are made in;
   * `examples` are wiki pages in the team's own form (links or wiki paths), which the agent reads before it writes a new one
   */
  workshop?: { slides?: string; examples?: string[] };
  /** the wiki page with the team's wishes for dpek (dpek wish share), default /Wensen voor dpek */
  wishes?: { wikiPage?: string };
  pipelines?: { repository?: string; name?: string; required?: boolean; purpose?: string; yaml?: string; validates?: string[]; requiredTemplates?: string[] }[];
  [k: string]: unknown;
}

export const TEAM_FILE = ".agents/skills/_shared/references/team.yaml";

/** Read a UTF-8 file, dropping a BOM and normalising CRLF. */
/** A text file without BOM and with \n line ends; UTF-16 files (Windows PowerShell `>` and Out-File) are decoded too. */
export function readUtf8(path: string): string {
  const b = readFileSync(path);
  const utf16 = b[0] === 0xff && b[1] === 0xfe ? b.subarray(2) : b[0] === 0xfe && b[1] === 0xff ? Buffer.from(b.subarray(2)).swap16() : undefined;
  return (utf16 ? utf16.toString("utf16le") : b.toString("utf8")).replace(/^﻿/, "").replace(/\r\n/g, "\n");
}

export function loadTeam(repoRoot: string): TeamConfig {
  const team = readTeam(repoRoot);
  // a team file that is there and cannot be read: its settings are unknown, not none; said once on stderr, the command goes on
  const problem = teamProblem(repoRoot);
  if (problem && !warned.has(resolve(repoRoot))) {
    warned.add(resolve(repoRoot));
    process.stderr.write(`dpek: ${unreadable(problem)}: the team's settings are not applied. Repair the file (dpek team validate names the lines)\n`);
  }
  // the workspaces dpek never touches (fabric.neverTouchWorkspaces) hold for the rest of this command, whatever reads Fabric
  registerNeverTouch(team);
  return team;
}

/**
 * The team's settings for a command that writes under the team's rules (dpek commit, pr create, branch update). A team file
 * that cannot be read stops it: the protected branches are unknown then, not lifted. `lead` says what was not done ("not
 * committed"), `rules` what is unknown for this command.
 */
export function teamOrStop(repoRoot: string, lead: string, rules = "protected branches and commit rules"): TeamConfig {
  const team = readTeam(repoRoot);
  const problem = teamProblem(repoRoot);
  if (problem) throw new DpekError(`${lead}: ${unreadable(problem)}, so the team's ${rules} are unknown. Repair the file (dpek team validate names the lines), then run the same command again`);
  registerNeverTouch(team);
  return team;
}

export interface TeamProblem {
  /** the file as a message names it */
  file: string;
  /** the parser's first line (it names the line), or why the file could not be opened */
  message: string;
}

const problems = new Map<string, TeamProblem>();
const warned = new Set<string>();
const unreadable = (p: TeamProblem): string => `${p.file} cannot be read (${p.message})`;

/** Why the team file for this folder could not be read at its last load; undefined when it was read or there is none. */
export const teamProblem = (repoRoot: string): TeamProblem | undefined => problems.get(resolve(repoRoot));

/**
 * The settings in the text of a team file. A text that is no YAML mapping is remembered for this folder (teamProblem) and
 * makes the never-touch list unknown: Fabric is refused until the file reads again. An empty file is no settings.
 */
function settingsOf(repoRoot: string, file: string, text: () => string): TeamConfig {
  const key = resolve(repoRoot);
  try {
    const v = parse(text()) as unknown;
    if (v !== null && v !== undefined && (typeof v !== "object" || Array.isArray(v))) throw new Error("not a mapping of settings");
    problems.delete(key);
    neverTouchUnknown(key, undefined);
    return (v as TeamConfig) ?? {};
  } catch (e) {
    const problem = { file, message: (e as Error).message.split("\n")[0].trim().replace(/:$/, "") };
    problems.set(key, problem);
    neverTouchUnknown(key, unreadable(problem));
    return {};
  }
}

function readTeam(repoRoot: string): TeamConfig {
  const p = join(repoRoot, TEAM_FILE);
  if (existsSync(p)) return settingsOf(repoRoot, TEAM_FILE, () => readUtf8(p));
  problems.delete(resolve(repoRoot));
  neverTouchUnknown(resolve(repoRoot), undefined);
  return teamRepoTeam(repoRoot);
}

/**
 * The team file for a folder without starting git: the nearest parent with .git, else the team repository's copy. For the
 * never-touch list in commands that may run outside a repository (no team file: {}).
 */
export function loadTeamNear(cwd: string): TeamConfig {
  for (let d = resolve(cwd), i = 0; i < 40; i++) {
    if (existsSync(join(d, ".git"))) return loadTeam(d);
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  const team = teamRepoTeam(cwd);
  registerNeverTouch(team);
  return team;
}

/**
 * A repository without its own team.yaml uses the team repository set with `dpek team init --team-repo` (for its set,
 * else for every repository): the copy kept in the config folder, read without a call. Nothing set: {} (the defaults).
 */
function teamRepoTeam(repoRoot: string, env: NodeJS.ProcessEnv = process.env): TeamConfig {
  if (!hasTeamSources(env)) return {}; // the usual case: one file check, no folder walk
  let content: string | undefined;
  try {
    const r = teamRepoFor(env, findSet(repoRoot)?.folder);
    content = r ? readCopy(env, r)?.content : undefined;
  } catch {
    return {};
  }
  return content === undefined ? {} : settingsOf(repoRoot, "the team repository's copy of team.yaml", () => content as string);
}

/**
 * An agent never starts, retries or approves a pipeline that deploys a workspace in team.yaml fabric.neverTouchWorkspaces
 * (as far as fabric.environments.<ENV>.deployedBy says). Only under an agent; reads the team file of the folder, no process.
 */
export function refuseNeverTouchPipelineAt(cwd: string, what: string, ...refs: (string | number | undefined)[]): void {
  if (!trace.agent) return;
  loadTeamNear(cwd);
  refuseNeverTouchPipeline(what, ...refs);
}

export function defaultTargetFor(team: TeamConfig, repoName: string): string | undefined {
  const repos = team.repositories ?? [];
  const r = repos.find((x) => x.name?.toLowerCase() === repoName.toLowerCase()) ?? (repos.length === 1 && !repos[0].name ? repos[0] : undefined);
  return r?.defaultTarget;
}

/**
 * team.yaml `branches.targets`: the first pattern, in file order, that fits the whole branch name, with its target. In a
 * pattern `*` is any text (also across `/`); everything else is literal.
 * @example branchTargetFor({ branches: { targets: { "feature/*": "staging", "hotfix/*": "main" } } }, "hotfix/7-x") // { pattern: "hotfix/*", target: "main" }
 */
export function branchTargetFor(team: TeamConfig, branch: string | undefined): { pattern: string; target: string } | undefined {
  const rules = team.branches?.targets;
  if (!branch || !rules || typeof rules !== "object" || Array.isArray(rules)) return undefined;
  for (const [pattern, target] of Object.entries(rules)) {
    if (typeof target !== "string" || !target.trim()) continue;
    const literal = pattern.split(/\*+/).map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
    if (new RegExp(`^${literal.join(".*")}$`).test(branch)) return { pattern, target: target.trim() };
  }
  return undefined;
}

/** Where `branch` goes by team.yaml: its `branches.targets` rule, else the repository's `defaultTarget`. */
export function teamTargetFor(team: TeamConfig, repoName: string, branch?: string): string | undefined {
  return branchTargetFor(team, branch)?.target ?? defaultTargetFor(team, repoName);
}

/** The options of a new clone made from `dir` (in or outside a repository): a partial clone (partialClone.ts) unless the team switched it off. */
export function newCloneOptions(dir: string): string[] {
  return loadTeam(gitFolders(dir)?.root ?? dir).clones?.fetchOldFileVersionsOnlyWhenNeeded === false ? [] : ["--filter=blob:none"];
}

export function globToRegExp(glob: string): RegExp {
  const esc = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "@@")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/@@/g, ".*");
  return new RegExp(`^${esc}$`);
}

export const globMatch = (glob: string, name: string): boolean => globToRegExp(glob).test(name);

// Without branches.protected a commit --push on main went straight to main: the owner chose main and master as the default
// for every repository, plus the default branch when it carries one of the usual integration names (a team that releases
// from develop says so in team.yaml). A team list replaces this default, an empty one included.
const PROTECTED_WITHOUT_LIST = ["main", "master"];
const DEFAULT_BRANCH_NAMES_PROTECTED = ["main", "master", "staging"];

/** The team's own `branches.protected` when team.yaml sets it (also an empty list: the team opted out), else undefined. */
export function teamList(team: TeamConfig): string[] | undefined {
  const list = team.branches?.protected;
  return Array.isArray(list) ? list.filter((g): g is string => typeof g === "string") : undefined;
}

/**
 * Is `branch` one the CLI never commits on, pushes to or force-updates? The one rule of every writer (commit, pr create's
 * push, branch update, cherry-pick --direct, crossrepo test-resources, browse push and change). team.yaml
 * `branches.protected` decides when it is set; an empty list protects none. Without it: main, master, and origin's default
 * branch when that is main, master or staging. `root` is the clone whose origin/HEAD names the default branch (one git
 * call, made only for those three names); without it only main and master count.
 */
export function isProtected(team: TeamConfig, branch: string, root?: string): boolean {
  const list = teamList(team);
  if (list) return list.some((g) => globMatch(g, branch));
  if (PROTECTED_WITHOUT_LIST.includes(branch)) return true;
  // only a branch with one of these names can be protected as the default branch: no lookup for any other branch
  return !!root && DEFAULT_BRANCH_NAMES_PROTECTED.includes(branch) && originDefaultBranch(root) === branch;
}

/** Why a branch is protected, with the way a team changes that: the end of every refusal of the rule above. */
export function protectedWhy(team: TeamConfig): string {
  return teamList(team)
    ? "team.yaml branches.protected names it"
    : 'without branches.protected in team.yaml main, master and a default branch named main, master or staging are protected; a team opts out with its own list, or none: dpek team set branches.protected "[]"';
}

/**
 * Where the work goes from a protected branch. A new branch from HEAD takes the uncommitted changes and the commits along;
 * dpek story start alone would not: with modified files it keeps the protected branch checked out, and its branch starts
 * from the target. A branch with the story's number in its name is the one story start reuses and links.
 */
export const MOVE_THE_WORK = "move the work to a new branch: git switch -c feature/<topic> (your changes come along; for a story name it feature/<id>-<topic>, dpek story start --id <id> then links it), then run the same command again";

/**
 * The refusal on a protected branch, one line: what was not done (`lead`), where the work goes instead (`way`), and why the
 * branch is protected with the way a team changes that.
 */
export function protectedRefusal(team: TeamConfig, branch: string, lead: string, way = MOVE_THE_WORK): string {
  return `${lead}: '${branch}' is a protected branch: ${way} (${protectedWhy(team)})`;
}
