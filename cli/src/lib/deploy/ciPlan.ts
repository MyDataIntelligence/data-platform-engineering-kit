import { existsSync } from "node:fs";
import { posix, relative } from "node:path";
import type { Ctx } from "../context.js";
import { freshRefSha, git } from "../git.js";
import { mapping, readPipeline } from "../pipelineAdvice.js";
import { Conditional, compileMapping } from "../preflight/compile.js";
import { evalCondition, type ConditionState } from "../preflight/expr.js";
import type { Checkout } from "../preflight/sources.js";
import { teamTargetFor } from "../team.js";
import { gateScript, installs, qualityTool, ruffSelection } from "./ciTools.js";
import { clean, fail, hash, inside, problem, yamlPath, type Plan, type Step, type Target } from "./model.js";
import { type Job, type Vars } from "./pipeline.js";
import { changed, dependencyAt, resource, type Revision } from "./sources.js";

type Row = Record<string, any>;
type Task = "policy" | "policyScript" | "configs" | "ids" | "dbt" | "ruff" | "pytest" | "docs" | "changes" | "python" | "setup" | "checkout" | "gate";
type Scope = { stage?: string; job?: string };
type ExpandedStep = { row: Row; source: Checkout; file: string; p: Row; reason?: string; unresolved?: [string, string] };
export interface Check { task: Task; step: Step; script?: string; cwd?: string; sources?: string; files?: string[]; }
export interface Quality {
  checks: Check[];
  pythonFiles: string[];
  all: boolean;
  packages: string[];
  upgradePip?: boolean;
  project?: "base" | "dbt" | "docs";
  projectDir?: string;
  requirements?: string;
}
const scalar = (v: unknown) => typeof v === "boolean" ? v ? "True" : "False" : typeof v === "number" || typeof v === "string" ? String(v) : undefined;
const paramRef = /\$\{\{\s*parameters\.([a-zA-Z_][\w.-]*)\s*\}\}/g;

function parameters(p: Row, path: string): any {
  let obj: unknown = p;
  for (const key of path.split(".")) {
    if (!mapping(obj) || !Object.hasOwn(obj, key)) return;
    obj = obj[key];
  }
  return obj;
}
function fill(value: unknown, params: Row): any {
  if (typeof value !== "string") return value;
  const match = /^\$\{\{\s*parameters\.([a-zA-Z_][\w.-]*)\s*\}\}$/.exec(value);
  return match ? parameters(params, match[1]) : value.replace(paramRef, (raw, key) => scalar(parameters(params, key)) ?? raw);
}

function stepEnabled(row: Row, p: Row) {
  if (!Object.hasOwn(row, "enabled")) return true;
  const value = scalar(fill(row.enabled, p))?.trim().toLowerCase();
  return value === "true" ? true : value === "false" ? false : undefined;
}

function argumentsOf(doc: Row, supplied: Row, outer: Row, state: ConditionState, file: string) {
  const values: Row = Object.create(null);
  if (Array.isArray(doc.parameters)) {
    for (const p of doc.parameters) if (p?.name) values[p.name] = p.default;
  } else if (mapping(doc.parameters)) Object.assign(values, doc.parameters);
  for (const [k,v] of Object.entries(compileMapping(supplied, state, file))) values[k] = fill(v, outer);
  return values;
}

/** Never execute an inline script or fabricate a PR token. A missing target means a full
 * read-only quality scan and an explicit pending branch check, not an inferred PR approval. */
function range(t: Target, rev: Revision, plan: Plan, doc: Row) {
  const targets = doc.pr?.branches?.include;
  const target = plan.targetBranch ?? teamTargetFor(t.team, t.repo, t.branch) ??
    (Array.isArray(targets) && targets.length === 1 && typeof targets[0] === "string" && !targets[0].includes("*") ? targets[0] : undefined);
  const files = git(t.root, ["ls-tree", "-r", "--name-only", "-z", rev.commit]).split("\0").filter(Boolean);
  if (target) {
    plan.targetBranch = resource("target", t.repo, target, t).ref;
    const dest = freshRefSha(t.root, "refs/remotes/origin/" + plan.targetBranch);
    const base = dest && git(t.root, ["merge-base", rev.commit, dest], { allowFail: true });
    if (base) {
      plan.baseline = base;
      plan.notes.push(`Comparing with cached origin/${plan.targetBranch} @${dest}. Fetch this ref first to refresh the PR comparison.`);
      plan.changes = changed(t.root, base, rev.commit);
      const names = new Set(plan.changes.map(p => p.slice(2)));
      return { names: files.filter(p => names.has(p)), all: false };
    }
  }
  plan.notes.push("No verified PR merge base. Scanning the full saved snapshot. Set --target-branch and fetch its origin ref for a narrower comparison.");
  return { names: files, all: true };
}

export function qualityPlan(ctx: Ctx, t: Target, rev: Revision, dir: string, consumer: Checkout, plan: Plan, fetch: boolean) {
  const file = plan.yaml!;
  const sources = inside(dir, "s");
  const input = readPipeline(consumer.dir, file).data as Row;
  const quality = plan.kind === "ci";
  const { names, all } = quality ? range(t, rev, plan, input) : { names: [], all: false };
  const ci: Quality = { checks: [], pythonFiles: names.filter(p => /\.pyi?$/i.test(p)), all, packages: [] };
  const remaining = new Set<string>();
  const checkouts = new Map<string, Checkout>([["self", consumer]]);
  const dependencies: Vars = {};
  plan.route = [`${t.remote.project}/${t.repo}/${file} · ${t.branch} @${rev.commit}`];
  const vars: Vars = { "Build.Reason": "PullRequest", "Build.SourceBranch": "refs/heads/" + t.branch,
    "System.PullRequest.SourceBranch": "refs/heads/" + t.branch, "Build.Repository.Name": t.repo };
  if (plan.targetBranch) vars["System.PullRequest.TargetBranch"] = "refs/heads/" + plan.targetBranch;
  const dep = (alias: string) => {
    const cached = checkouts.get(alias);
    if (cached) return cached;
    const rows = input.resources?.repositories;
    const found = Array.isArray(rows) ? rows.filter(r => r?.repository === alias) : [];
    if (!quality || found.length !== 1 || found[0].type !== "git" || found[0].endpoint || typeof found[0].name !== "string" || typeof found[0].ref !== "string")
      fail(`${alias} requires a declared Azure Repos resource and ref in a CI entry.`);
    const ref = plan.overrides && Object.hasOwn(plan.overrides, alias) ? plan.overrides[alias] : found[0].ref;
    const r = resource(alias, found[0].name, ref, t);
    const c = dependencyAt(ctx, t, sources, r, r.name === t.repo ? alias : r.name, fetch);
    checkouts.set(alias, c);
    plan.dependencies[alias] = c.commit;
    dependencies[alias] = c.dir;
    return c;
  };
  let helper: Checkout | undefined;
  let visited = 0;
  const outputs = new Map<string, boolean | undefined>();
  const keyOf = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(".");
  function recordOutput(scope: Scope, name: string | undefined, value: boolean) {
    if (!scope.job || !name) return;
    const key = keyOf(scope.stage, scope.job, name);
    outputs.set(key, outputs.has(key) ? undefined : value);
  }
  function setProject(path: string, project: NonNullable<Quality["project"]>) {
    if (ci.projectDir && ci.projectDir !== path) fail("Several CI project directories need separate installations. Use the online jobs.");
    ci.projectDir = path;
    if (project !== "base" || !ci.project) ci.project = project;
  }
  const output = (name: string) => remaining.add(clean(name));


  // Build.SourcesDirectory names the checkout for a single repo and the common
  // sources folder for multiple repos. A template import is not a checkout.
  function sourceRoot(steps: ExpandedStep[]) {
    if (!plan.issues.length && steps.some(s => s.unresolved && !s.reason)) return null;
    const checkout = steps.filter(s => s.row.checkout !== undefined);
    if (!checkout.length) return consumer.dir;
    if (checkout.some(({ row: s, p }) => s.checkout === "none" || s.path || s.workspaceRepo || s.condition !== undefined || !stepEnabled(s, p))) return null;
    if (checkout.length === 1) return checkouts.get(checkout[0].row.checkout)?.dir ?? null;
    return checkout.filter(s => s.row.checkout === "self").length === 1 ? sources : null;
  }

  function task(s: Row, source: Checkout, file: string, p: Row, root: string | null, scope: Scope, reason?: string) {
    const inline = String(fill(s.script ?? s.bash ?? s.pwsh ?? "", p)).trim();
    const title = s.displayName ?? s.task ?? (s.checkout ? "Checkout " + s.checkout : undefined) ?? s.name ?? "Script";
    const step: Step = { index: plan.steps.length + 1, name: clean(String(fill(title, p))), file, level: "online",
      status: "skipped", sourcePath: inside(source.dir, file), condition: s.condition && clean(String(s.condition)) };
    plan.steps.push(step);
    const online = (why: string) => { step.reason = why; output(step.name + " · " + why); };
    const blocked = (why: string) => { step.level = "local"; step.status = "blocked"; step.reason = why; plan.issues.push(why); };
    if (reason) { step.reason = reason; return; }
    if (!quality) return online("Inspect in the calling pipeline");
    if (!root) return online("This checkout layout needs an Azure run");
    const sharedOnly = root !== sources && root !== consumer.dir;
    if (sharedOnly && root !== source.dir) return online("Check the selected template checkout in Azure");
    const prefix = "$(Build.SourcesDirectory)/";
    const location = fill(s.inputs?.workingDirectory ?? s.workingDirectory, p);
    const cwd = location === undefined || location === "$(Build.SourcesDirectory)" ? root :
      location === "$(Build.Repository.LocalPath)" && !sharedOnly ? consumer.dir :
      root !== sources ? undefined :
      location === prefix + "$(Build.Repository.Name)" ? consumer.dir :
      location === prefix + relative(sources, source.dir).replace(/\\/g, "/") ? source.dir : undefined;
    if (!cwd || (s.inputs?.workingDirectory !== undefined && s.workingDirectory !== undefined && s.inputs.workingDirectory !== s.workingDirectory))
      return online("Custom working directory needs an Azure run");
    const add = (task: Task, script?: string, files?: string[]) => {
      step.level = ["python", "checkout", "changes", "policy", "gate"].includes(task) ? "adapter" : "local";
      step.status = "pending";
      ci.checks.push({ task, step, script, cwd, sources: root, files });
    };
    if (s.checkout && (s.checkout === "self" || checkouts.has(s.checkout))) return add("checkout");
    if (s.task === "UsePythonVersion@0") {
      if (String(fill(s.inputs?.versionSpec, p)) !== "3.12") fail(`${file}: this CI job requires another Python version.`);
      return add("python");
    }
    if (/^python --version$/.test(inline)) return add("python");
    if (s.task === "PythonScript@0" || /^python\s+.+?\.py\b/.test(inline)) {
      const single = /^python[ \t]+(?:"([^"\r\n]+\.py)"|'([^'\r\n]+\.py)'|([^\s'";|&<>]+\.py))$/.exec(inline);
      // Only this exact consumer-root argument is supplied by the dbt adapter.
      // Never discard trailing shell commands or interpret arbitrary arguments.
      const logical = inline.replace(/[ \t]+\\\r?\n[ \t]*/g, " ");
      const dbt = /^python[ \t]+((?:[^\s'";|&<>]+\/)?validate_dbt_projects\.py)[ \t]+"\$\(Build\.SourcesDirectory\)\/\$\(Build\.Repository\.Name\)"$/.exec(logical);
      if (s.task !== "PythonScript@0" && !single && !dbt) return online("Additional arguments or commands need a complete Azure run");
      if (s.task === "PythonScript@0" && (s.inputs?.scriptSource === "inline" || s.inputs?.script || inline))
        return online("Inline Python needs the Azure agent");
      const raw = s.task === "PythonScript@0" ? s.inputs?.scriptPath : single?.slice(1).find(Boolean) ?? dbt?.[1];
      if (typeof raw !== "string") return online("Explicit script path required");
      const name = posix.basename(raw);
      const known: Record<string, Task> = { "validate_pr_branch.py": "policyScript", "validate_feature_branch.py": "policyScript", "validate_configs.py": "configs",
        "validate_dbt_projects.py": "dbt", "validate_logical_ids.py": "ids", "detect_changed_files.py": "changes" };
      if (!Object.hasOwn(known, name)) return online("Requires Azure Pipelines");
      if (s.inputs?.arguments && known[name] !== "changes") return online("Custom validator arguments need a complete Azure run");
      const filter = String(s.inputs?.arguments ?? "").trim().replace(/\s+/g, " ");
      if (known[name] === "changes" && filter &&
          !/^--extensions \.py \.pyi(?: \.yaml \.yml)? --output-variable runValidation --changed-python-files-output-variable changedPythonFiles --is-output$/.test(filter))
        return online("Custom change filter needs an Azure run");
      if (name === "validate_pr_branch.py" && !plan.targetBranch) return online("Choose a PR target with --target-branch");
      if (sharedOnly && name !== "validate_feature_branch.py") return online("This validator requires the consumer checkout");
      if (!raw.startsWith(prefix) && cwd !== (sharedOnly ? root : consumer.dir)) return online("Relative validator path needs the repository working directory");
      const file = raw.startsWith(prefix) ? inside(root, raw.slice(prefix.length)) : inside(cwd, raw);
      const repo = sharedOnly || raw.startsWith(prefix) && root === sources ? source : consumer;
      inside(repo.dir, file);
      if (!existsSync(file)) return blocked(`Missing CI validator ${name} in the pinned checkout.`);
      if (helper && helper.dir !== repo.dir) fail("Several CI helper roots were selected. Use online validation.");
      helper = repo;
      step.script = relative(sources, file).replace(/\\/g, "/");
      step.scriptPath = file;
      if (known[name] === "changes") {
        if (filter) recordOutput(scope, s.name, all || plan.changes.some(n => /\.pyi?$/i.test(n) || /\.ya?ml$/i.test(n) && filter.includes(".yaml")));
        step.reason = "Local Git range. No pipeline token or timeline lookup.";
      }
      return add(known[name], file);
    }
    if (sharedOnly && !/python -m pip install\b/.test(inline)) return online("This check requires the consumer checkout");
    const gate = gateScript(inline);
    if (gate === "policy") {
      if (!plan.targetBranch) return online("Choose a PR target with --target-branch");
      return add("policy");
    }
    if (gate === "changes") {
      // Recognise a literal list of top-level folders and a single file, never run
      // a YAML-provided regular expression against a file list.
      const filter = /^\s*if echo "\$CHANGED_FILES" \| grep -Ei '\^\(([\w|-]+)\)\/\|\^([\w.\\-]+)\$'/m.exec(inline);
      if (!filter) return online("Needs the server change filter");
      const folders = new Set(filter[1].toLowerCase().split("|"));
      const inScope = (f: string) => folders.has(f.split("/")[0].toLowerCase()) ||
        f.toLowerCase() === filter[2].replace(/\\\./g, ".").toLowerCase();
      recordOutput(scope, s.name, all || plan.changes.some(c => inScope(c.slice(2))));
      step.reason = "Local Git range and listed folders";
      return add("changes");
    }
    if (gate === "dbt") {
      vars.HAS_DBT_PROJECTS = String(existsSync(inside(consumer.dir, "dbt")));
      step.reason = "dbt project check · " + vars.HAS_DBT_PROJECTS;
      return add("gate");
    }
    if (gate === "sonar") {
      step.reason = "SonarCloud skipped by the template because pytest coverage is disabled. Review this combination.";
      output(step.reason);
      return add("gate");
    }
    const tool = qualityTool(inline);
    const docs = inline === "python -m sphinx -b markdown docs/source docs/_build/markdown";
    if ((tool || docs) && cwd !== consumer.dir) return online("This tool needs the consumer working directory");
    if (tool === "ruff") {
      const files = ruffSelection(inline, ci.pythonFiles);
      if (!files) return online("Custom Ruff file filter needs an Azure run");
      if (!files.length) { step.reason = "No matching Python files"; return; }
      return add("ruff", undefined, files);
    }
    if (tool === "pytest") return add("pytest");
    if (docs) { setProject(cwd, "docs"); return add("docs"); }
    if (/python -m pip install\b/.test(inline)) {
      const setup = installs(inline);
      if (!setup || (setup.requirements && ci.requirements && setup.requirements !== ci.requirements) ||
        (setup.project && setup.project !== "base" && ci.project && ci.project !== "base" && setup.project !== ci.project))
        return online("Custom package installation");
      if ((setup.project && cwd === sources) || (setup.requirements && cwd !== consumer.dir))
        return online("Check dependencies in the selected working directory");
      if (setup.requirements) {
        if (!existsSync(inside(consumer.dir, setup.requirements))) return blocked("Missing CI requirements file in the pinned checkout.");
        ci.requirements = setup.requirements;
      }
      if (setup.project) setProject(cwd, setup.project);
      ci.upgradePip ||= setup.upgradePip;
      ci.packages.push(...setup.packages);
      return add("setup");
    }
    return online("Azure service, publication or unsupported task");
  }


  function condition(row: Row, p: Row, scope: Scope, reason?: string) {
    if (reason || !quality || !Object.hasOwn(row, "condition")) return reason;
    const cond = scalar(fill(row.condition, p));
    if (!cond) return null;
    const ref = /^\s*eq\(\s*dependencies\.([\w-]+)\.outputs\['([\w-]+(?:\.[\w-]+)?)\.runValidation'\],\s*'TRUE'\s*\)\s*$/i.exec(cond);
    if (ref) {
      const key = ref[2].includes(".") ? keyOf(ref[1], ref[2]) : keyOf(scope.stage, ref[1], ref[2]);
      const enabled = outputs.get(key);
      if (enabled === undefined) return null;
      return enabled ? undefined : "No matching changes";
    }
    const test = evalCondition(cond, { succeeded: true, variable: k => vars[k], parameter: k => scalar(parameters(p, k)) });
    if (test.value === undefined) return null;
    return test.value ? undefined : "YAML condition is false";
  }

  function walk(doc: Row, source: Checkout, file: string, p: Row, depth: number, reason?: string, scope: Scope = {}, batch?: ExpandedStep[]) {
    if (depth > 20 || ++visited > 1200) fail("Too many CI templates or nested steps. Check for cycles.");
    const state: ConditionState = { succeeded: true, variable: k => vars[k], parameter: k => scalar(parameters(p, k)) };
    const pending = (name: string, why: string, origin = source, path = file) => {
      plan.steps.push({ index: plan.steps.length + 1, name: clean(name), file: path, level: "online", status: "skipped", reason: clean(why), sourcePath: inside(origin.dir, path) });
      if (!reason) output(`${name} · ${why}`);
    };
    for (const section of ["stages", "jobs", "steps", "extends"]) {
      if (!doc[section]) continue;
      const rows = section === "extends" ? [doc[section]] : doc[section];
      if (!Array.isArray(rows)) fail(`${file}: expected a ${section} list.`);
      const arm = new Conditional(state, file);
      // Resolve checkout directives once for the fully expanded job. A step
      // template can select a different checkout even after a sibling task.
      const steps = section === "steps" ? batch ?? [] : undefined;
      const unresolved = (name: string, why: string) => {
        if (steps) steps.push({ row: {}, source, file, p, reason, unresolved: [name, why] });
        else pending(name, why);
      };
      for (const s of rows as Row[]) {
        if (!mapping(s)) fail(`${file}: expected a ${section} mapping.`);
        const row = s as Row;
        const key = Object.keys(row)[0] ?? "";
        if (key.startsWith("$" + "{{")) {
          try {
            if (arm.include(key)) walk({ [section]: row[key] }, source, file, p, depth + 1, reason, scope, steps);
          } catch (e) { unresolved("Template expression", problem(e)); }
          continue;
        }
        arm.end();
        if (row.template) {
          const ref = String(fill(row.template, p));
          const [name, alias] = ref.split("@");
          if (reason) { unresolved(name, reason); continue; }
          try {
            const c = alias ? dep(alias) : source;
            const path = yamlPath(name.startsWith("/") ? name.slice(1) : posix.join(alias ? "" : posix.dirname(file), name));
            const input = readPipeline(c.dir, path).data;
            const args = argumentsOf(input, row.parameters ?? {}, p, state, file);
            plan.route!.push(`${c.name}/${path} @${c.commit}`);
            walk(input, c, path, args, depth + 1, reason, scope, steps);
          } catch (e) {
            // Keep the remaining graph visible. Never hide a missing declared CI template.
            const why = problem(e);
            if (quality && (!alias || checkouts.has(alias) || input.resources?.repositories?.some((x: Row) => x.repository === alias && x.type === "git" && x.ref))) plan.issues.push(why);
            unresolved(name, why);
          }
          continue;
        }
        if (steps) { steps.push({ row, source, file, p, reason }); continue; }
        const skipped = condition(row, p, scope, reason);
        if (skipped === null) pending(String(row.displayName ?? row.job ?? row.stage ?? "Conditional task"), "Resolve runtime condition online");
        else if (row.deployment || row.strategy || row.pool === "server" || row.environment) {
          pending(String(row.deployment ?? row.job ?? row.stage), skipped ?? "Deployment, matrix or server job");
        } else if (row.jobs || row.steps) {
          if (!skipped && quality && row.job && Array.isArray(row.steps) && row.steps.some((t: Row) => /^AzureCLI@/.test(t.task)))
            pending(String(row.displayName ?? row.job), "Requires its service connection");
          else walk(row, source, file, p, depth + 1, skipped, {
            stage: scalar(fill(row.stage, p)) ?? scope.stage,
            job: scalar(fill(row.job, p)) ?? scope.job,
          });
        } else pending(String(row.job ?? row.stage ?? section), skipped ?? "Review the calling pipeline");
      }
      if (steps && !batch) {
        const root = sourceRoot(steps);
        for (const item of steps) {
          if (item.unresolved) { pending(...item.unresolved, item.source, item.file); continue; }
          const enabled = stepEnabled(item.row, item.p);
          const skipped = enabled === false ? "Disabled in YAML" : condition(item.row, item.p, scope, item.reason);
          if (skipped === null || (!skipped && enabled === undefined)) {
            const name = fill(item.row.displayName, item.p) ?? item.row.task ?? (item.row.checkout ? "Checkout " + item.row.checkout : "Conditional task");
            pending(String(name), enabled === undefined ? "Resolve enabled setting online" : "Resolve runtime condition online", item.source, item.file);
          } else task(item.row, item.source, item.file, item.p, root, scope, skipped);
        }
        delete vars.HAS_DBT_PROJECTS;
      }
    }
  }
  walk(input, consumer, file, argumentsOf(input, {}, {}, { succeeded: true, variable: () => undefined }, file), 0);
  plan.remaining = [...remaining];
  if (!quality) plan.issues.push(plan.kind === "template" ? "This template needs a calling pipeline. Select its entry point to run it." :
    !plan.steps.length ? "No runnable stages, jobs or steps. Check the pipeline definition." : "Static overview only. Use its registered online pipeline.");
  else {
    plan.notes.push("Local CI runs the listed checks in an isolated checkout. No CI trigger, service connection, agent or Fabric login is used.",
      "Review code and dependencies first. Package installers, tests and Python scripts run with your OS permissions.");
    if (!ci.checks.some(c => !["setup", "checkout", "python", "gate", "changes"].includes(c.task))) plan.issues.push("No active local CI checks. Check branch conditions or use the registered online pipeline.");
    if (remaining.size) plan.notes.push("The remaining checks require Azure DevOps or configuration review. Local validation does not replace PR policy.");
  }
  const digest = hash(JSON.stringify(["ci-v2", file, rev.tree, plan.dependencies, plan.targetBranch, plan.baseline, ci.packages,
    ci.requirements, ci.project, ci.projectDir && relative(sources, ci.projectDir).replace(/\\/g, "/"), ci.upgradePip]));
  plan.fingerprint = digest;
  const job: Job = { dir, sources, consumer, central: helper ?? consumer, dependencies, digest, vars, parameters: {}, steps: [] };
  return { job, actions: [], ci };
}
