import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { targetHere } from "./baseBranch.js";
import type { Ctx } from "./context.js";
import { crossRepoConfig, findRepoEntry, mapPaths } from "./crossRepo.js";
import { filesImpact } from "./dbt-impact.js";
import { parseManifest } from "./dbt-manifest.js";
import { storySetFolder } from "./e2e/state.js";
import { DpekError } from "./errors.js";
import { buildTestPlan } from "./fabric-testplan.js";
import { git, mergeBase, repoRoot } from "./git.js";
import { anyGlob } from "./glob.js";
import { findSet } from "./setInfo.js";
import { storyIdFromBranch } from "./storyWorktrees.js";
import { repoNameOf } from "./target.js";
import { loadTeam, teamProblem, type TeamConfig } from "./team.js";
import { planTests } from "./testChanged.js";

export interface RepoImpact {
  name: string;
  branch: string;
  head: string;
  target: string;
  base: string;
  files: string[];
  deleted: string[];
  contracts: string[];
  mapped: { map: string; repo: string; from: string; to: string }[];
  tests: { file: string; for: string[] }[];
  fabric: { folder: string; via?: string; activity?: string }[];
  dbt: { project: string; files: string[]; selector: string[]; downstream: string[]; exposures: string[]; fabricItems: string[]; tests: string[] }[];
}

export interface ChangeImpact {
  story?: number;
  risk: "low" | "medium" | "high" | "unknown";
  reasons: string[];
  unknown: string[];
  order: string[];
  tests: string[];
  repos: RepoImpact[];
}

const unique = (xs: string[]) => [...new Set(xs)].sort();
const split = (s: string) => s.split("\0").filter(Boolean);
const docs = (p: string) => /\.(md|rst|txt|png|jpg|svg)$/i.test(p) && !/requirements.*\.txt$/i.test(p);

/** Use existing manifests only. Parsing dbt projects can run user macros and is a separate, explicit action. */
function dbtImpact(root: string, r: RepoImpact, all: string[], warn: (s: string) => void) {
  const projects = all.filter(f => /(^|\/)dbt_project\.yml$/.test(f)).map(f => f.slice(0, -"dbt_project.yml".length)).sort((a,b) => b.length-a.length);
  for (const dir of projects) {
    const paths = r.files.filter(f => /\.(sql|csv|py|ya?ml)$/i.test(f) && projects.find(d => f.startsWith(d)) === dir);
    if (!paths.length) continue;
    const project = dir.slice(0,-1) || ".";
    const file = join(root, dir, "target", "manifest.json");
    if (!existsSync(file)) {
      warn(`dbt ${project}: no target/manifest.json, refresh the manifest to resolve downstream models`);
      continue;
    }
    try {
      const mtime = statSync(file).mtimeMs;
      if (paths.some(f => !r.deleted.includes(f) && statSync(join(root, f)).mtimeMs > mtime)) warn(`dbt ${project}: files newer than manifest`);
      const json = JSON.parse(readFileSync(file, "utf8"));
      const m = parseManifest(json, json.metadata?.project_name ?? project);
      const impact = filesImpact({
        m, project, baseRef: r.target, base: r.base,
        changed: paths.filter(f => !r.deleted.includes(f)).map(f => f.slice(dir.length)),
        removed: paths.filter(f => r.deleted.includes(f)).map(f => f.slice(dir.length)),
        yml: f => ({ before: git(root, ["show", r.base + ":" + dir + f], { allowFail: true }), after: readFileSync(join(root, dir, f), "utf8") }),
      });
      if (impact.projectWide.length || impact.removed.length || !impact.selector.length) warn(`dbt ${project}: verify full project scope, selector may be incomplete`);
      const matched = impact.changed.map(n => dir + n.file);
      r.dbt.push({ project, files: matched, selector: impact.selector, downstream: impact.downstream.map(n => n.name), exposures: impact.exposures.map(n => n.name),
        fabricItems: impact.fabricItems, tests: [...impact.tests.names, ...impact.unitTests] });
    } catch {
      warn(`dbt ${project}: could not analyse manifest or project files`);
    }
  }
}

function mapConsumers(r: RepoImpact, team: TeamConfig, warn: (s: string) => void) {
  const other = (team.repositories ?? []).flatMap(x => x.name && x.name.toLowerCase() !== r.name.toLowerCase() ? [x.name] : []);
  const covered = new Set<string>();
  const named = new Set<string>();
  for (const [map, rules] of Object.entries(crossRepoConfig(team).pathMaps ?? {})) {
    const entry = findRepoEntry(team, map)?.name;
    if (entry?.toLowerCase() === r.name.toLowerCase()) continue;
    const destinations = entry ? [entry] : other;
    if (!destinations.length) warn(`no destination for path map ${map}`);
    for (const repo of destinations) {
      named.add(repo);
      for (const pair of mapPaths(r.files, rules).mapped) {
        covered.add(pair.from);
        r.mapped.push({ map, repo, ...pair });
      }
    }
  }
  for (const name of other) if (!named.has(name)) warn(`no path map for ${name}`);
  const missed = r.files.filter(f => !docs(f) && !covered.has(f));
  if (named.size && missed.length) warn(`outside path maps: ${missed.join(", ")}`);
}

function analyse(ctx: Ctx, root: string, name: string, baseRef: string | undefined, warn: (s: string) => void): RepoImpact {
  const team = loadTeam(root);
  if (teamProblem(root)) warn("team configuration unreadable");
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const head = git(root, ["rev-parse", "--verify", "HEAD"]);
  const { target } = targetHere(ctx, root, { flag: baseRef, branch, team });
  const base = mergeBase(root, target);
  if (!base) throw new DpekError(`cannot resolve merge base with ${target}, specify --base <local ref>`);
  const diff = (filter: string) => split(git(root, ["diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", "--diff-filter=" + filter, base, "--"]));
  const deleted = diff("D");
  const untracked = split(git(root, ["ls-files", "-z", "--others", "--exclude-standard"]));
  const files = unique([...diff("d"), ...deleted, ...untracked]);
  const contracts = files.filter(f => anyGlob(team.pullRequest?.userImpact?.contractPaths ?? [], f));
  const r: RepoImpact = { name, branch, head, target, base, files, deleted, contracts, mapped: [], tests: [], fabric: [], dbt: [] };
  if (!files.length) return r;
  const all = unique([...split(git(root, ["ls-files", "-z", "--cached"])), ...untracked]).filter(f => !deleted.includes(f) && existsSync(join(root, f)));
  mapConsumers(r, team, warn);
  const local = planTests(root, files, all, team.tests ?? {});
  r.tests = local.tests.filter(t => all.includes(t.file));
  for (const w of local.wide) warn(`shared config ${w.file}: run pipeline (${w.tests} tests)`);
  const fabric = buildTestPlan(root, all, files);
  r.fabric = fabric.steps.map(s => ({ folder: s.item.folder, via: s.via?.folder, activity: s.activity }));
  for (const step of fabric.steps) {
    if (!step.item.logicalId && step.changedFiles.length) warn(`Fabric ${step.item.folder}: no logical ID to resolve callers`);
  }
  if (r.fabric.length >= 25) warn("Fabric plan reached its 25 item limit");
  for (const i of fabric.skipped) warn(`manual Fabric check: ${i.folder}`);
  dbtImpact(root, r, all, warn);
  const uncovered = files.filter(f => !docs(f) && !r.tests.some(t => t.for.includes(f)) && !r.fabric.some(i => f.startsWith(i.folder + "/"))
    && !r.dbt.some(d => d.selector.length && d.files.includes(f)));
  if (uncovered.length) warn(`no targeted test identified: ${uncovered.join(", ")}`);
  return r;
}

/** Topological order for validating mapped files. A port map is not a deployment contract. */
function validationOrder(repos: RepoImpact[], unknown: string[]): string[] {
  const graph = new Map<string, Set<string>>();
  const canonical = new Map(repos.map(r => [r.name.toLowerCase(), r.name]));
  for (const r of repos.filter(r => r.files.length)) {
    if (!graph.has(r.name)) graph.set(r.name, new Set());
    for (const mapping of r.mapped) {
      const repo = canonical.get(mapping.repo.toLowerCase()) ?? mapping.repo;
      if (!graph.has(repo)) graph.set(repo, new Set());
      graph.get(repo)!.add(r.name);
    }
  }
  const done: string[] = [];
  while (graph.size) {
    const ready = [...graph.keys()].filter(k => !graph.get(k)!.size).sort();
    if (!ready.length) {
      unknown.push(`cyclic or blocked path maps: ${[...graph.keys()].sort().join(", ")}`);
      break;
    }
    for (const k of ready) {
      graph.delete(k);
      for (const deps of graph.values()) deps.delete(k);
      done.push(k);
    }
  }
  return done;
}

export function changeImpact(ctx: Ctx, opts: {story?: number; base?: string} = {}): ChangeImpact {
  if (opts.base !== undefined && (!opts.base.trim() || /^-|[\s\0]/.test(opts.base))) throw new DpekError("invalid --base ref");
  let set = findSet(ctx.cwd, ctx.env);
  if (opts.story && set?.story !== opts.story) {
    const folder = storySetFolder(ctx, opts.story);
    if (folder) set = findSet(folder, ctx.env);
    if (set && set.story !== opts.story) throw new DpekError(`wrong worktree set for story ${opts.story}`);
  }
  const unknown: string[] = [];
  if (set && set.total !== set.repos.length) unknown.push(`${set.total - set.repos.length} missing worktree(s)`);
  const root = set ? undefined : repoRoot(ctx.cwd);
  const entries = set?.repos ?? [{ name: repoNameOf(root!), path: root!, branch: "" }];
  const repos: RepoImpact[] = [];
  for (const entry of entries) {
    const warn = (s: string) => unknown.push(entry.name + ": " + s);
    try {
      const r = analyse(ctx, entry.path, entry.name, opts.base, warn);
      if (entry.branch && r.branch !== entry.branch) warn(`checked out ${r.branch}, expected ${entry.branch}`);
      if (!set && opts.story && storyIdFromBranch(r.branch) !== opts.story) {
        warn(`cannot link current branch ${r.branch} to story ${opts.story}, excluded from analysis`);
        continue;
      }
      repos.push(r);
    } catch (e) {
      warn((e as Error).message);
    }
  }
  if (!repos.length) unknown.push("no repository could be analysed");
  const tests: string[] = [];
  const reasons: string[] = [];
  for (const r of repos) {
    for (const file of r.contracts) reasons.push(`${r.name}: public contract touched: ${file}`);
    for (const file of r.deleted.filter(f => !docs(f))) reasons.push(`${r.name}: removed path: ${file}`);
    for (const t of r.tests) tests.push(`${r.name}: ${t.file}`);
    for (const d of r.dbt) {
      if (d.exposures.length) reasons.push(`${r.name}: dbt exposures: ${d.exposures.join(", ")}`);
      if (d.selector.length) tests.push(`${r.name}: dbt ${d.project} build selection ${d.selector.join(" ")}`);
    }
    for (const s of r.fabric) tests.push(`${r.name}: validate Fabric ${s.folder}${s.via ? " via " + s.via : ""}`);
    for (const m of r.mapped) {
      if (!repos.some(other => other.name.toLowerCase() === m.repo.toLowerCase())) unknown.push(`${m.repo}: mapped destination outside analysed repositories`);
      tests.push(`${m.repo}: verify ${m.to} against ${r.name}/${m.from}`);
    }
  }
  const order = validationOrder(repos, unknown);
  const changed = repos.some(r => r.files.some(f => !docs(f)) || r.mapped.length);
  const risk = reasons.length ? "high" : unknown.length ? "unknown" : changed ? "medium" : "low";
  return { story: opts.story ?? (set?.story || undefined), risk, reasons, unknown: unique(unknown), order, tests: [...new Set(tests)], repos };
}

export function formatChangeImpact(i: ChangeImpact): string {
  const out = [`Impact${i.story ? " AB#" + i.story : ""}: ${i.risk} risk`];
  for (const r of i.repos) {
    out.push(`${r.name} (${r.branch} vs ${r.target} at ${r.base.slice(0,8)}): ${r.files.length} changed`);
    for (const path of r.files) out.push("  " + path);
    for (const d of r.dbt) if (d.downstream.length) out.push(`  downstream in ${d.project}: ${d.downstream.join(", ")}`);
  }
  if (i.order.length) out.push("Validation order: " + i.order.join(" -> "));
  for (const reason of i.reasons) out.push("Risk: " + reason);
  for (const t of i.tests) out.push("Suggested: " + t);
  for (const u of i.unknown) out.push("Unknown: " + u);
  return out.join("\n");
}
