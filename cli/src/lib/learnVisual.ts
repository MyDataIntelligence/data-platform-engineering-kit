// Local evidence for a picture. Read on demand only. Never send source, row values or a diff to a side question.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse } from "./args.js";
import { targetHere } from "./baseBranch.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { git, repoRoot } from "./git.js";
import { ARTIFACT_EXCLUDES } from "./gitx.js";
import { forcedAdds, isProseForCli, looksLikeSecretFile } from "./commitLeftOut.js";
import { prLanguage, teamLanguage } from "./language.js";
import { loadTeam } from "./team.js";
import { isTestPath } from "./learn.js";
import { notebookLineage } from "./learnMore.js";
import { isPartialClone } from "./partialClone.js";
import { spawnSync } from "./proc.js";
import { findSet } from "./setInfo.js";
import { adviceField, adviceSection, localTips } from "./pipelineAdvice.js";

type Scope = "solution" | "item" | "repo" | "chain";
interface Request { scope?: Scope; repos?: string[]; file?: string }
interface Snapshot { name: string; inputs: string[]; outputs: string[]; details: string[] }
interface Change { path: string; status: string; before?: Snapshot; after?: Snapshot }
interface Repo {
  name: string;
  base: string;
  files: number;
  tests: number;
  folders: { name: string; count: number }[];
  items: string[];
  flows: string[][];
  changed: number;
  changes: Change[];
  limited: boolean;
}
interface Visual { scope: Scope; file?: string; repos: Repo[]; links: string[][] }

const unique = (values: string[]) => [...new Set(values)].slice(0, 10);
const fabric = /^(.*\.(?:Notebook|DataPipeline|Report|Lakehouse|SemanticModel|Warehouse))\//i;
const unit = (file: string) => file.match(fabric)?.[1] ?? file;
const MAX_SIZE = 256 * 1024;
const MAX_BYTES = 4 * 1024 * 1024;
const usable = (path: string) => !!path && path.length <= 512 && !/[\p{Cc}\p{Cf}]/u.test(path) && !/(^|\/)(?:\.env(?:\..*)?|\.git|\.dpek|(?:credentials|secrets?)(?:\..*)?|.*\.(?:key|pem|pfx))($|\/)/i.test(path);
const source = (path: string) => /\.(sql|py|scala|js|ts|jsx|tsx|yaml|yml)$|\.DataPipeline\/pipeline-content\.json$/i.test(path);
const safeName = (s: string) => /^[\w.-]{1,90}$/.test(s);

// Inputs and outputs are names actually mentioned in code. Keep only identifiers, never SQL literals, URLs or scripts.
function snapshot(path: string, code: string): Snapshot {
  const name = basename(unit(path)).replace(/\.(?:sql|Notebook|DataPipeline)$/i, "");
  const names = (re: RegExp) => unique([...code.matchAll(re)].map((m) => m[1]).filter(safeName));
  const inputs: string[] = [], outputs: string[] = [], details: string[] = [];
  if (/\.sql$/i.test(path)) {
    const sql = code.replace(/--.*|\/\*[\s\S]*?\*\/|\{#[\s\S]*?#\}/g, " ");
    for (const m of sql.matchAll(/\b(ref|source)\(\s*['"]([\w.-]+)['"](?:\s*,\s*['"]([\w.-]+)['"])?\s*\)/g)) {
      if (m[1] === "source" && !m[3]) continue;
      inputs.push(m[3] ? m[2] + (m[1] === "ref" ? "::" : ".") + m[3] : m[2]);
    }
    for (const m of sql.matchAll(/\b(?:LEFT JOIN|RIGHT JOIN|FULL JOIN|INNER JOIN|GROUP BY|WHERE|QUALIFY|DISTINCT|UNION ALL|MERGE INTO|ROW_NUMBER)\b/gi)) details.push(m[0].toUpperCase());
  } else if (/\.Notebook\//i.test(path)) {
    const lineage = notebookLineage(code);
    inputs.push(...lineage.reads.filter(safeName));
    outputs.push(...lineage.writes.filter(safeName));
  } else if (/\.ya?ml$/i.test(path)) {
    details.push(...names(/^\s*-?\s*(?:stage|job|deployment|name):\s*["']?([\w.-]+)/gm));
  } else if (/\.DataPipeline\//i.test(path)) {
    details.push(...names(/"(?:name|referenceName)"\s*:\s*"([\w.-]+)"/g));
  } else {
    inputs.push(...names(/^\s*(?:from|import)\s+([\w.]+)/gm), ...names(/\b(?:from\s+|require\(\s*)['"]([\w.-]+)['"]/g));
    details.push(...names(/^\s*(?:export\s+)?(?:async\s+)?(?:function|def|class|const)\s+(\w+)/gm));
  }
  return { name, inputs: unique(inputs.filter((s) => s.length <= 100)), outputs: unique(outputs), details: unique(details) };
}

// One bounded batch for all earlier versions. Request known blob ids only, independent of path syntax.
function previous(root: string, base: string, wanted: Set<string>): Map<string, Snapshot> {
  const out = new Map<string, Snapshot>();
  // Listing blob sizes in a partial clone may fetch the entire historical tree. Stay local on older Git versions too.
  if (!wanted.size || isPartialClone(root)) return out;
  const blobs: { path: string; sha: string; size: number }[] = [];
  let budget = MAX_BYTES;
  // Only these paths need their previous contents. A full tree walk scales with the whole repository.
  const paths = [...wanted].map((p) => `./${p}`);
  for (const row of git(root, ["ls-tree", "-rlz", base, "--", ...paths]).split("\0")) {
    const m = /^100\d+ blob ([\da-f]+)\s+(\d+)\t(.+)$/.exec(row);
    if (!m || !wanted.has(m[3]) || Number(m[2]) > Math.min(budget, MAX_SIZE)) continue;
    blobs.push({ path: m[3], sha: m[1], size: Number(m[2]) });
    budget -= Number(m[2]);
  }
  if (!blobs.length) return out;
  const result = spawnSync("git", ["cat-file", "--batch"], { cwd: root, input: blobs.map((b) => b.sha + "\n").join(""), maxBuffer: MAX_BYTES * 2, timeout: 10_000 });
  if (result.status !== 0) return out;
  let start = 0;
  for (const b of blobs) {
    const end = result.stdout.indexOf(10, start);
    if (end < 0 || result.stdout.toString("utf8", start, end) !== `${b.sha} blob ${b.size}`) break;
    out.set(b.path, snapshot(b.path, result.stdout.toString("utf8", end + 1, end + 1 + b.size)));
    start = end + b.size + 2;
  }
  return out;
}

/**
 * The index can record a deletion while the file is still on disk (git rm --cached). The normal commit adds it
 * back. Compare the raw local bytes for these rare pairs only. No -w, clean filter, symlink or network read.
 */
function recreated(root: string, base: string, path: string): "same" | "changed" | "unknown" {
  try {
    const location = join(root, path);
    const st = lstatSync(location);
    if (!st.isFile() || st.size > MAX_SIZE || realpathSync(location) !== join(realpathSync(root), path)) return "unknown";
    const old = git(root, ["ls-tree", "-z", base, "--", `./${path}`]).match(/^100(644|755) blob ([a-f0-9]+)\t/);
    if (!old) return "unknown";
    const hash = git(root, ["hash-object", "--no-filters", "--", path]);
    return old[2] === hash && (old[1] === "755") === !!(st.mode & 0o100) ? "same" : "changed";
  } catch {
    return "unknown";
  }
}

interface Scan { repo: Repo; projects: string[]; models: Set<string>; refs: { project: string; model: string; to: string }[] }
function scan(ctx: Ctx, root: string, name: string, scope: Scope | "working", file?: string): Scan {
  const head = git(root, ["rev-parse", "--verify", "HEAD"], { allowFail: true });
  const working = scope === "working";
  const target = !working && head && targetHere(ctx, root).target;
  const merge = target && git(root, ["merge-base", "HEAD", `refs/remotes/origin/${target}`], { allowFail: true });
  const base = merge || head;
  let partial = false;
  const subfolder = working ? relative(root, resolve(ctx.cwd)).replace(/\\/g, "/") : "";
  const include = (p: string) => {
    if (!working) return usable(p);
    // Example environment files can be named, never read. Keep secret paths and contents out of the preview.
    const safePath = p.replace(/(^|\/)\.env\.(?:example|sample|template|dist|default)$/i, "$1env-example");
    if (usable(safePath) && !looksLikeSecretFile(p)) return true;
    if (p) partial = true;
    return false;
  };
  const filters = working ? [".", ...ARTIFACT_EXCLUDES] : [];
  const list = (...args: string[]) => git(root, [...args, "--", ...filters]).split("\0").filter(include);
  const added = list("ls-files", "--others", "--exclude-standard", "-z").filter((p) => !working || !/^[^/]+\.code-workspace$/.test(p));
  const paths = new Set([...(working && base ? [] : list("ls-files", "--cached", "-z")), ...added]);
  const changes = new Map<string, string>();
  const indexOnly = new Set<string>();
  const diff = (range: string[], specs: string[], stagedOnly = false) => {
    const entries = git(root, ["diff", "--no-ext-diff", "--no-renames", "--name-status", "-z", ...range, "--", ...specs]).split("\0");
    for (let i = 0; i + 1 < entries.length; i += 2) {
      const status = entries[i], path = entries[i + 1];
      if (!include(path)) continue;
      if (working) paths.add(path);
      changes.set(path, status);
      if (stagedOnly) indexOnly.add(path);
      if (status === "D") paths.delete(path);
    }
  };
  if (base) diff([base], filters);
  else for (const path of paths) changes.set(path, "A");
  let pairs = 0;
  for (const path of added) {
    const readded = changes.get(path) === "D";
    if (readded && working) {
      const result = pairs++ < 12 ? recreated(root, base, path) : "unknown";
      if (result === "same") { changes.delete(path); continue; }
      // Raw bytes and executable mode can differ even when git would normalize them on add (e.g. autocrlf).
      // Do not run external clean filters in a preview. Signal that this is a possible modification.
      partial = true;
      paths.add(path);
    }
    changes.set(path, readded ? "M" : "A");
  }
  if (working) {
    // git add -A skips build artefacts but the commit includes any already staged. Only name those files.
    diff(["--cached"], ARTIFACT_EXCLUDES.map((p) => p.replace("exclude,glob", "glob")), true);
    // Like leaveOut: only new scratch files in the root or current folder, except intentionally force-added files.
    const scratch = [...changes].filter(([p, status]) => status === "A" && isProseForCli(p, subfolder)).map(([p]) => p);
    const forced = forcedAdds(root, scratch.slice(0, 24));
    if (scratch.length > 24) partial = true;
    for (const path of scratch) if (!forced.has(path)) { changes.delete(path); paths.delete(path); }
  }
  const selected = (p: string) => scope === "item" ? p === file || unit(p) === file : scope !== "solution" || changes.has(p);
  const all = [...paths];
  const changed = [...changes.keys()].filter(selected);
  const shown = changed.slice(0, working ? 12 : 24);
  const choices = [...new Set([...changed, ...all].map(unit))];
  if (file && !choices.includes(file) && !paths.has(file) && !changes.has(file)) throw new DpekError("Choose a file or Fabric item in this checkout, relative to the repository root.");
  const old = previous(root, base, new Set(shown.filter((p) => source(p) && !indexOnly.has(p) && changes.get(p) !== "A")));
  const candidates = [...new Set(working ? shown : [...shown, ...all.filter(selected)])].filter((p) => paths.has(p) && source(p) && !indexOnly.has(p));
  const now = new Map<string, Snapshot>();
  const projects: string[] = [];
  const models = new Set<string>();
  const refs: Scan["refs"] = [];
  let remaining = MAX_BYTES;
  const here = realpathSync(root);
  for (const path of candidates.slice(0, 400)) {
    const location = join(here, path);
    try {
      const rel = relative(here, realpathSync(location));
      if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) continue;
      const st = lstatSync(location);
      if (!st.isFile() || st.size > Math.min(remaining, MAX_SIZE)) continue;
      const code = readFileSync(location, "utf8");
      remaining -= st.size;
      if (code.includes("\0")) continue;
      const shape = snapshot(path, code);
      now.set(path, shape);
      if (basename(path) === "dbt_project.yml") {
        const project = /^name:\s*["']?([\w.-]+)["']?\s*(?:#.*)?$/m.exec(code)?.[1];
        if (project) projects.push(project);
      }
      if (/\.sql$/i.test(path)) {
        if (/(^|\/)models\//.test(path)) models.add(shape.name);
        for (const ref of shape.inputs) {
          const [project, model] = ref.split("::");
          if (model) refs.push({ project, model, to: shape.name });
        }
      }
    } catch { /* a concurrent edit or unreadable file: report incomplete coverage */ }
  }
  const flows: string[][] = [];
  for (const shape of now.values()) {
    for (const from of shape.inputs) flows.push([from, shape.name]);
    for (const to of shape.outputs) flows.push([shape.name, to]);
    if (!shape.inputs.length && !shape.outputs.length && shape.details.length) flows.push([shape.name, shape.details.slice(0, 4).join(" · ")]);
  }
  const folders = new Map<string, number>();
  for (const path of all.filter(selected)) {
    const folder = path.includes("/") ? path.split("/")[0] : ".";
    folders.set(folder, (folders.get(folder) ?? 0) + 1);
  }
  const repo: Repo = {
    name, base: merge ? `origin/${target} · ${merge.slice(0, 8)}` : base ? `HEAD · ${base.slice(0, 8)}` : "∅",
    files: all.filter(selected).length, tests: all.filter((p) => selected(p) && isTestPath(p)).length,
    folders: [...folders].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 12),
    items: scope === "repo" ? choices.slice(0, 400) : [],
    flows: flows.slice(0, 32), changed: changed.length,
    changes: shown.map((path) => ({ path, status: changes.get(path)!, before: old.get(path), after: now.get(path) })),
    limited: partial || shown.length < changed.length || shown.some((p) => indexOnly.has(p) && source(p)) || candidates.length > now.size || flows.length > 32 || (scope === "repo" && choices.length > 400) || shown.some((p) => source(p) && changes.get(p) !== "A" && !old.has(p)),
  };
  return { repo, projects, models, refs };
}

/**
 * A commit requested in a fresh chat needs a subject based on the actual changes. Use the same local, bounded
 * identifier extraction as the visual view, relative to HEAD instead of the branch target. No stage or hook.
 */
export function commitPreview(ctx: Ctx, json: boolean): string {
  const root = repoRoot(ctx.cwd);
  const team = loadTeam(root);
  const { repo } = scan(ctx, root, basename(root), "working");
  const names = (s?: Snapshot) => s ? [...s.details, ...s.inputs, ...s.outputs] : [];
  const changes = repo.changes.map(({ path, status, before, after }) => {
    const a = names(before), b = names(after);
    const added = b.filter((n) => !a.includes(n));
    const removed = a.filter((n) => !b.includes(n));
    // Missing historical data in a partial clone does not mean all names are new.
    const delta = (!!before || status === "A") && (!!after || status === "D");
    const identifiers = delta ? [...added.map((n) => "+" + n), ...removed.map((n) => "-" + n)] : b;
    return { path, status, names: identifiers.slice(0, 6), limited: identifiers.length > 6 };
  });
  const result = { language: teamLanguage(team), prLanguage: prLanguage(team), files: repo.changed, changes, limited: repo.limited || changes.some((c) => c.limited) };
  const tips = localTips(root, changes.map(c => c.path));
  if (json) return JSON.stringify({ ...result, ...adviceField(tips) });
  const lines = [`Working changes vs HEAD, ${result.files} file(s). Commit language: ${result.language ?? "follow the user"}. PR language: ${result.prLanguage}.`];
  for (const c of changes) lines.push(`${c.status} ${c.path}${c.names.length ? " " + c.names.join(", ") : ""}`.slice(0, 160));
  if (result.limited) lines.push("Partial list. Check the relevant diff if unclear.");
  return lines.join("\n") + adviceSection(tips);
}

export function visualFacts(ctx: Ctx, request: Request): Visual {
  if (!request || typeof request !== "object" || Array.isArray(request)) throw new DpekError("Expected a visual request.");
  const { scope = "solution", repos = [], file } = request;
  if (!["solution", "item", "repo", "chain"].includes(scope)) throw new DpekError("Use --scope solution, item, repo or chain.");
  if (!Array.isArray(repos) || repos.some((v) => typeof v !== "string" || !usable(v)) || new Set(repos).size !== repos.length) throw new DpekError("Choose distinct repository names from this set.");
  if (scope === "chain" ? repos.length < 2 : repos.length > 1 || (scope === "solution" && repos.length)) throw new DpekError("Choose one repository, or at least two with --scope chain.");
  if (scope === "item" ? typeof file !== "string" || !usable(file) : file !== undefined) throw new DpekError("Use --file with --scope item.");
  const root = repoRoot(ctx.cwd);
  const set = findSet(root, ctx.env);
  const members = set?.repos ?? [];
  const local = realpathSync(root);
  const current = members.find((m) => realpathSync(m.path) === local);
  const chosen = repos.length ? repos.map((repo) => {
    const hits = members.filter((m) => m.name === repo);
    if (!current || hits.length !== 1 || realpathSync(repoRoot(hits[0].path)) !== realpathSync(hits[0].path)) throw new DpekError("Choose repositories from the current worktree set.");
    return hits[0];
  }) : [{ name: current?.name ?? basename(root), path: root }];
  if (new Set(chosen.map((m) => realpathSync(m.path))).size !== chosen.length) throw new DpekError("Choose different working copies.");
  const scans = chosen.map((m) => scan(ctx, m.path, m.name, scope, file?.replace(/\\/g, "/").replace(/^\.\//, "")));
  const links: string[][] = [];
  // A set is not evidence of a dependency. Only match explicit, unambiguous two-argument dbt references.
  for (const b of scans) for (const ref of b.refs) {
    const from = scans.filter((a) => a.projects.length === 1 && a.projects[0] === ref.project && a.models.has(ref.model));
    if (from.length === 1 && from[0] !== b) links.push([`${from[0].repo.name}/${ref.model}`, `${b.repo.name}/${ref.to}`]);
  }
  return { scope, file, repos: scans.map((s) => s.repo), links: links.slice(0, 24) };
}

export function runVisual(args: string[], ctx: Ctx): void {
  const v = parse(args, { scope: { type: "string" }, file: { type: "string" }, repo: { type: "string", multiple: true }, stdin: { type: "boolean" }, json: { type: "boolean" } }).values;
  let request: Request = { scope: v.scope as Scope, file: v.file, repos: v.repo };
  if (v.stdin) {
    if (v.file || v.scope || v.repo) throw new DpekError("Give the selection through flags or stdin.");
    try { request = JSON.parse(ctx.stdin?.() ?? readFileSync(0, "utf8")); }
    catch { throw new DpekError("Expected JSON with scope, repos and optionally file."); }
  }
  const data = visualFacts(ctx, request);
  if (v.json) return ctx.out(JSON.stringify(data));
  for (const r of data.repos) {
    ctx.out(`${r.name} · ${r.files} files · ${r.tests} tests · ${r.changed} changes since ${r.base}${r.limited ? " (partial)" : ""}`);
    for (const flow of r.flows) ctx.out("  " + flow.join(" → "));
    for (const c of r.changes) ctx.out(`  ${c.status} ${c.path}`);
  }
  for (const link of data.links) ctx.out(link.join(" → "));
  if (data.scope === "chain" && !data.links.length) ctx.out("No confirmed cross-repository dbt references in the selection.");
}
