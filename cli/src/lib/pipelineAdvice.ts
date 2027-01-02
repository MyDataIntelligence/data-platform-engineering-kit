import { existsSync, lstatSync, readFileSync } from "node:fs";
import { posix, relative, resolve } from "node:path";
import { isNode, LineCounter, parse, parseDocument } from "yaml";
import { gitFolders } from "./gitFiles.js";
import { git } from "./git.js";
import { clean, fail, inside, yamlPath } from "./deploy/model.js";

export type PipelineKind = "ci" | "cd" | "template" | "pipeline";
type Row = Record<string, unknown>;
export const mapping = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (value: unknown) => Array.isArray(value) ? value.filter(mapping) : [];
const has = (v: Row, ...keys: string[]) => keys.some(k => Object.hasOwn(v, k));
const shape = (d: Row) => !has(d, "apiVersion", "on", "runs-on") && (
  has(d, "trigger", "pr", "schedules") || mapping(d.extends) && has(d.extends, "template") ||
  [d.stages, d.steps, d.jobs].some(Array.isArray) || mapping(d.resources) && Array.isArray(d.resources.repositories));

export function pipelineKind(file: string, doc: Row): PipelineKind {
  if (!has(doc, "trigger", "pr", "schedules", "pool", "resources", "extends") &&
    (has(doc, "parameters") || /(?:^|\/)(?:templates?|tasks|jobs)\//i.test(file) ||
      /(?:^|\/)cicd\//i.test(file) && !list(doc.stages).some(s => s.template))) return "template";
  if (/(?:^|[_.\/-])(?:ci|validation|checks?|quality_gate)(?:[_.\/-]|$)/i.test(file) ||
    list(doc.stages).some(s => /^(?:ValidatePullRequest|PythonQualityGate)$/.test(String(s.stage)))) return "ci";
  if (/(?:^|[_.\/-])cd(?:[_.\/-]|$)/i.test(file) || list(doc.stages).some(s => String(s.stage).startsWith("Deploy"))) return "cd";
  return "pipeline";
}

/** Match the revision Azure will see, even if a different YAML is open in the editor. */
export function committedKind(root: string, commit: string, file: string): PipelineKind {
  const input = git(root, ["show", commit + ":" + yamlPath(file)], { allowFail: true });
  try {
    const doc = parse(input, { maxAliasCount: 20, prettyErrors: false });
    if (mapping(doc) && shape(doc)) return pipelineKind(file, doc);
  } catch { /* Let the server report syntax errors for an explicit online validation. */ }
  return "pipeline";
}

export function readPipeline(root: string, file: string) {
  const path = inside(root, yamlPath(file));
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (!stats?.isFile() || stats.size > 2_000_000) fail(`${file}: missing, oversized or non-regular pipeline file.`);
  return readPipelineText(file, readFileSync(path, "utf8"));
}

/** Catalog entries and definition paths are repository-relative. An explicit ./ selects the current directory. */
export function pipelineFile(root: string, cwd: string, input: string) {
  const path = /^\.[\\/]/.test(input) ? resolve(cwd, yamlPath(input.slice(2).replace(/\\/g, "/"))) : resolve(root, input);
  return yamlPath(relative(root, path).replace(/\\/g, "/"));
}

function readPipelineText(file: string, text: string) {
  if (text.length > 2_000_000) fail("Pipeline YAML exceeds the inspection limit.");
  const counter = new LineCounter();
  const doc = parseDocument(text, { prettyErrors: false, lineCounter: counter });
  const first = doc.errors[0] ?? doc.warnings[0];
  if (first) fail(`${file}:${counter.linePos(first.pos[0]).line} invalid or ambiguous pipeline YAML (${first.code}). Check this line and any duplicate keys.`);
  let data;
  try { data = doc.toJS({ maxAliasCount: 20 }); } catch { fail(`${file}: too many YAML aliases.`); }
  if (!mapping(data) || !shape(data)) fail(`${file}: expected an Azure pipeline or template.`);
  const line = (parts: (number | string)[]) => {
    const node = doc.getIn(parts, true);
    return isNode(node) && node.range ? counter.linePos(node.range[0]).line : 1;
  };
  return { data, kind: pipelineKind(file, data), line };
}

/** Only an explicit picker or analysis traverses YAML. Never run this on a UI refresh. */
export function pipelineFiles(root: string) {
  const files = git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.yml", "*.yaml", "*.YML", "*.YAML"]);
  const kinds: Record<string, PipelineKind> = Object.create(null);
  for (const file of new Set(files.split("\0").filter(Boolean))) {
    if (/^(?:\.|.*\/\.)(?!azuredevops\/|pipelines\/)/i.test(file) || /(?:^|\/)(?:node_modules|\.venv|secrets?)(?:\/|[.])/i.test(file)) continue;
    try {
      const path = inside(root, yamlPath(file));
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info?.isFile() || info.size > 2_000_000) continue;
      if (!pipelineCandidate(file, readFileSync(path, "utf8"))) continue;
      kinds[file] = readPipeline(root, file).kind;
    } catch {
      // A broken pipeline still needs to be selectable for diagnosis.
      if (/(?:^|\/)cicd\/|pipelines?|(?:^|\/)(?:ci|cd)\.ya?ml$/i.test(file)) {
        try { if (existsSync(inside(root, yamlPath(file)))) kinds[file] = "pipeline"; } catch { /* outside the checkout */ }
      }
    }
  }
  return kinds;
}

export interface Recommendation {
  rule: string;
  line: number;
  evidence: string;
  suggestion: string;
  verify: string;
  source: string;
}

export const learn = "https://learn.microsoft.com/en-us/azure/devops/pipelines/";
const priority = ["no-steps", "group-deployments", "coverage-dependency", "duplicate-trigger", "checkout-layout", "status-gate",
  "rolling-target", "checkout-credentials", "failed-test-evidence", "environment", "parallel-limit", "job-capacity", "dependency-cache", "batch"];
const rank = (v: Recommendation) => priority.includes(v.rule) ? priority.indexOf(v.rule) : priority.length;
export function adviceFor(root: string, file: string) {
  return analyse(file, readPipeline(root, file));
}

export function adviceForText(file: string, text: string) {
  return analyse(file, readPipelineText(file, text));
}

function analyse(file: string, { data: doc, line, kind }: ReturnType<typeof readPipelineText>) {
  const findings: Recommendation[] = [];
  const templates = new Set<string>();
  const add = (path: (string | number)[], rule: string, evidence: string, suggestion: string, verify: string, page: string) => {
    if (findings.length >= 50) return;
    findings.push({ rule, line: line(path), evidence, suggestion, verify, source: learn + page + "?view=azure-devops" });
  };
  if (has(doc, "pr")) add(["pr"], "pr-policy", "The file declares pr.", "For Azure Repos Git, verify the target branch build-validation policy.", "Use a test pull request. A manual run cannot prove policy enforcement.", "repos/azure-repos-git");
  if (kind !== "cd" && (Array.isArray(doc.trigger) || mapping(doc.trigger) && !doc.trigger.batch)) add(["trigger"], "batch", "Push CI has no explicit batching.", "For frequent pushes, consider batching independent CI builds per branch.", "Measure queue time and superseded runs. Keep deployment approvals and per-commit publication separate.", "repos/azure-repos-git");
  if (mapping(doc.resources) && list(doc.resources.pipelines).some(p => !!p.trigger) && doc.trigger !== "none")
    add(["resources", "pipelines"], "duplicate-trigger", "Pipeline completion and push triggers can overlap.", "Identify one intended trigger for each event and filter the others.", "Check actual run reasons, branch policies and the default branch before removing a trigger.", "process/pipeline-triggers");
  const repositories = mapping(doc.resources) ? list(doc.resources.repositories) : [];
  for (const [i, param] of list(doc.parameters).entries()) {
    if (mapping(param.default) && param.default.runSonarCloud === true && param.default.runPytest === false)
      add(["parameters", i, "default"], "coverage-dependency", "The default quality gate requests SonarCloud with pytest disabled.",
        "Check whether the template skips analysis without coverage. Enable its test producer or choose a compatible analysis job.",
        "Inspect the expanded conditions and verify that a test run publishes a fresh coverage report and the expected quality gate.", "process/conditions");
  }
  repositories.forEach((r, i) => {
    if (!r.ref || typeof r.ref === "string" && !/^(?:refs\/tags\/|[a-f0-9]{40}$)/i.test(r.ref))
      add(["resources", "repositories", i], "template-version", "A repository can resolve to a different revision on a later run.", "Record its resolved commit. Consider a reviewed version for shared templates.", "Check update ownership and retest security fixes before pinning.", "process/templates");
  });

  let nodes = 0;
  let jobs = 0, stages = 0, steps = 0;
  const walk = (item: unknown, path: (string | number)[], depth: number) => {
    if (++nodes > 50_000 || depth > 64) fail(`${file}: pipeline nesting or size exceeds the inspection limit.`);
    if (Array.isArray(item)) {
      item.forEach((v, i) => walk(v, [...path, i], depth + 1));
      return;
    }
    if (!mapping(item)) return;
    if (typeof item.template === "string" && /^[\w. /@-]+\.ya?ml(?:@[\w.-]+)?$/i.test(item.template)) templates.add(clean(item.template));
    if (has(item, "stage")) stages++;
    if (has(item, "job", "deployment")) jobs++;
    if (has(item, "task", "checkout", "bash", "pwsh", "powershell", "script", "publish", "download")) steps++;
    const condition = typeof item.condition === "string" ? item.condition : "";
    if (/^(?:eq|ne|startsWith|contains|in)\s*\(/i.test(condition.trim()) && !/(?:succeeded|failed|canceled|always)\s*\(/i.test(condition))
      add([...path, "condition"], "status-gate", "A custom predicate replaces the default success check.", "If this step needs prior success, combine its condition with succeeded().", "Test failure and cancellation. Cleanup or diagnostics may need a different condition.", "process/conditions");
    if (item.persistCredentials === true)
      add([...path, "persistCredentials"], "checkout-credentials", "Checkout keeps the job credential in Git configuration.", "Remove persistCredentials when later steps need no authenticated Git operation.", "Check fetch, submodules and writes with a project-scoped identity.", "repos/azure-repos-git");
    if (item.task && /^(PublishTestResults|PublishCodeCoverageResults)@/i.test(String(item.task)) && !condition)
      add(path, "failed-test-evidence", "Publication uses the default success condition.", "Consider succeededOrFailed() so evidence survives failing tests.", "Keep the failed result and check missing report handling and cancellation.", "process/conditions");
    if (mapping(item.strategy) && mapping(item.strategy.matrix) && !item.strategy.maxParallel && Object.keys(item.strategy.matrix).length > 1)
      add([...path, "strategy"], "parallel-limit", "The matrix has multiple legs and no concurrency cap.", "Size maxParallel for available agents and the target's capacity.", "Compare run time, total agent minutes and contention with a single job.", "process/phases");
    if (has(item, "deployment")) {
      if (!item.environment) add(path, "environment", "A deployment job has no visible environment.", "Consider an environment for scoped access, checks and deployment history.", "Verify permissions and pre-create the environment through the approved route.", "process/environments");
      if (mapping(item.strategy) && item.strategy.rolling) add(path, "rolling-target", "Rolling deployment is configured.", "Verify that the target is a VM resource. Use an appropriate job strategy for other targets.", "Test health checks and recovery on disposable targets.", "process/deployment-jobs");
    }
    const group = list(item.jobs);
    const destinations = new Map<string, number>();
    for (const job of group) {
      const env = typeof job.environment === "string" ? job.environment : mapping(job.environment) ? job.environment.name : undefined;
      if (job.deployment && typeof env === "string" && env && !env.includes("$")) {
        const key = env.toLowerCase();
        destinations.set(key, (destinations.get(key) ?? 0) + 1);
      }
    }
    if ([...destinations.values()].some(n => n > 1))
      add([...path, "jobs"], "group-deployments", "Several deployment jobs reference the same environment in one stage.", "If they share a target, identity, approvals and rollback boundary, consider one deployment job with ordered steps. Otherwise keep independent retries and order conflicting writes with dependsOn.", "Test retries, partial failure and concurrent runs. An exclusive resource lock needs a check configured in Azure DevOps.", "process/approvals");
    if (group.filter(j => j.job && !has(j, "dependsOn", "strategy")).length > 1)
      add([...path, "jobs"], "job-capacity", "Multiple jobs have no visible dependencies.", "Keep independent work parallel when slots are available. With one slot compare a shared setup in one job.", "Measure queue and setup time. Preserve agent isolation and separate permissions for privileged work.", "process/phases");
    const tasks = list(item.steps);
    if (tasks.filter(t => t.checkout && t.checkout !== "none").length > 1 && tasks.some(t => !!t.checkout && !t.path))
      add([...path, "steps"], "checkout-layout", "Multiple checkouts rely on implicit paths.", "Declare non-overlapping checkout directories and use those paths in scripts.", "Test the actual multi-repository layout, including repeated use of the same repository.", "repos/multi-repo-checkout");
    if (tasks.some(t => [t.script, t.bash, t.pwsh].some(s => typeof s === "string" && /\b(?:npm ci|pip install|dotnet restore|yarn install)\b/.test(s))) &&
      !tasks.some(t => /^Cache@/.test(String(t.task))))
      add([...path, "steps"], "dependency-cache", "The job restores packages without an explicit Cache task.", "Compare a package cache keyed by OS, tool version and lockfile against a cold restore.", "Time restore plus save. Never cache credentials. Pass required build output as an artifact.", "release/caching");
    for (const [k, child] of Object.entries(item)) {
      if (["variables", "parameters", "env", "inputs", "resources", "matrix"].includes(k)) continue;
      if (child && typeof child === "object") walk(child, [...path, k], depth + 1);
    }
  };
  walk(doc, [], 0);
  const sections = ["steps", "jobs", "stages"].filter(k => has(doc, k));
  if (!has(doc, "extends") && (!sections.length || kind !== "template" && sections.every(k => Array.isArray(doc[k]) && doc[k].length === 0)))
    add(sections.slice(0, 1), "no-steps", "No runnable steps, jobs, stages or extends were found.", "Check the intended entry point and include its actual template.", "Use server validation before queueing anything.", "process/templates");
  findings.sort((a, b) => rank(a) - rank(b));
  return { file, kind, stages, jobs, steps, templates: [...templates], findings };
}

export function advise(cwd: string, file?: string, all?: boolean) {
  if (!!file === !!all) fail("Choose either --file <pipeline.yml> or --all.");
  const root = gitFolders(cwd)?.root ?? cwd;
  const files = file ? [pipelineFile(root, cwd, file)] : Object.keys(pipelineFiles(root)).sort();
  const reports = new Map<string, ReturnType<typeof adviceFor>>();
  const unavailable: string[] = [];
  const visit = (path: string) => {
    if (reports.has(path)) return;
    if (reports.size >= 300) fail("More than 300 pipeline files. Select an entry with --file.");
    const report = adviceFor(root, path);
    reports.set(path, report);
    for (const ref of report.templates) {
      const [name, alias] = ref.split("@");
      if (alias && alias !== "self") { unavailable.push(`${path} → ${ref} (external)`); continue; }
      const target = yamlPath(name.startsWith("/") ? name.slice(1) : posix.join(posix.dirname(path), name));
      if (existsSync(inside(root, target))) visit(target);
      else unavailable.push(`${path} → ${target} (missing)`);
    }
  };
  for (const path of files) {
    try { visit(path); } catch (e) {
      if (!all) throw e;
      unavailable.push(clean(e instanceof Error ? e.message : path));
    }
  }
  return { scope: "Local YAML review. Verify template expansion, policies, permissions and measurements in Azure DevOps before changing the pipeline.",
    files: [...reports.values()], unavailable };
}

export function renderAdvice(a: ReturnType<typeof advise>) {
  return [a.scope, ...a.files.flatMap(r => [
    `\n${r.file} · ${r.kind} · ${r.stages} stages · ${r.jobs} jobs · ${r.steps} steps`,
    ...r.findings.map(f => `  ${f.line} · ${f.evidence}\n    ${f.suggestion}\n    ${f.verify}\n    ${f.source}`),
  ]), ...a.unavailable.map(s => "Check separately · " + s)].join("\n");
}

export interface Tip extends Recommendation { file: string }

/** Reuse the exact PR blob or the submitted YAML, never the developer's unrelated working copy. */
export function yamlTips(file: string, text: string, before?: string): Tip[] {
  if (!/\.ya?ml$/i.test(file) || !pipelineCandidate(file, text)) return [];
  try {
    const report = adviceForText(file, text);
    const previous: string[] = [];
    if (before) try { previous.push(...adviceForText(file, before).findings.map(f => f.rule)); } catch { /* No comparable base. */ }
    return report.findings.filter(f => {
      const old = previous.indexOf(f.rule);
      if (old < 0) return true;
      previous.splice(old, 1);
      return false;
    }).map(f => ({ file: clean(file), ...f }));
  } catch { return []; } // Optional advice must not alter validation or review results.
}

function pipelineCandidate(file: string, text: string) {
  if (/(?:^|\/)(?:\.github|\.circleci|node_modules|\.venv|secrets?)(?:\/|[.])/i.test(file)) return false;
  return /^(?:\uFEFF)?(?:trigger|pr|schedules|extends|stages|jobs|steps|resources)\s*:/m.test(text);
}

/** This path runs only for requested YAML, with no background scan, subprocess or network. */
export function localTips(root: string, files: string[]): Tip[] {
  const found: Tip[] = [];
  let bytes = 0;
  for (const file of files) {
    if (!/\.ya?ml$/i.test(file)) continue;
    try {
      const path = inside(root, yamlPath(file));
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > 2_000_000) continue;
      bytes += stat.size;
      if (bytes > 4_000_000 || found.length >= 50) break;
      found.push(...yamlTips(file, readFileSync(path, "utf8")));
    } catch { /* missing, deleted, excluded or outside the checkout */ }
  }
  return pickTips(found);
}

export function pickTips(tips: Tip[], max = 3) {
  const unique = new Set<string>();
  return [...tips].sort((a,b) => rank(a) - rank(b)).filter(tip => {
    if (unique.has(tip.rule)) return false;
    unique.add(tip.rule);
    return true;
  }).slice(0, max);
}

export function adviceSection(tips: Tip[]) {
  if (!tips.length) return "";
  return "\n\nAzure Pipelines · optional improvements to verify\n" + tips.map(t =>
    `- ${t.file}:${t.line} · ${t.evidence} ${t.suggestion}\n  ${t.verify}`).join("\n");
}

export const adviceField = (tips: Tip[]) => tips.length ? { pipelineAdvice: tips } : {};
