import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, posix, relative } from "node:path";
import { parse } from "yaml";
import type { Ctx } from "../context.js";
import { git } from "../git.js";
import { compileMapping } from "../preflight/compile.js";
import { expand } from "../preflight/expr.js";
import { loadJob, type PipelineStep } from "../preflight/pipelineYaml.js";
import type { Checkout } from "../preflight/sources.js";
import { entry, fail, hash, inside, problem, safeName, type Plan, type Target } from "./model.js";
import { consumerAt, dependencyAt, resource, type Resource, type Revision } from "./sources.js";

export type Vars = Record<string, string>;
type Mapping = Record<string, any>;
type TemplateParameters = { scalars: Vars; lists: Record<string, string[]> };
export const featureStage = "DeployFeatureBranchEnvironment";
export const valueOf = <T>(v: Record<string, T>, k: string): T | undefined => v[Object.keys(v).find(n => n.toLowerCase() === k.toLowerCase()) ?? ""];
export interface Job {
  wheel?: ReturnType<typeof import("./wheel.js").stageSnapshotWheel>;
  skipLakehouses?: string[];
  dir: string;
  sources: string;
  consumer: Checkout;
  central: Checkout;
  parent?: Checkout & { project?: string };
  dependencies: Vars;
  parameters: Vars;
  vars: Vars;
  steps: PipelineStep[];
  digest: string;
}

const mapping = (v: unknown): v is Mapping => v !== null && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown, where: string): Mapping[] => {
  if (!Array.isArray(v) || !v.every(mapping)) fail(`${where}: expected a sequence of mappings`);
  return v;
};
function yaml(file: string, dir: string): Mapping {
  const path = inside(dir, file);
  if (!existsSync(path)) fail(`${file} is missing in ${basename(dir)}. Check the template and its ref.`);
  let doc;
  try { doc = parse(readFileSync(path, "utf8"), { maxAliasCount: 20, prettyErrors: false }); }
  catch { fail(`${file}: invalid or ambiguous pipeline YAML. Check the syntax and duplicate keys.`); }
  if (!mapping(doc)) fail(`${file}: expected a pipeline mapping`);
  return doc;
}

function template(t: unknown, from: string, alias?: string) {
  if (typeof t !== "string" || !/^[\w. /-]+(?:@[\w.-]+)?$/.test(t) || t.includes("..") || t.startsWith("//")) fail(`${from}: unsupported template path`);
  const [path, name = alias] = t.split("@");
  if (!name || (alias && alias !== name)) fail(`${from}: unresolved template alias for ${t}`);
  return { alias: name, file: path.startsWith("/") ? path.slice(1) : posix.join(posix.dirname(from), path) };
}

function resolveArguments(doc: Mapping, passed: unknown, vars: Vars, outer: TemplateParameters | undefined, file: string): TemplateParameters {
  const defaults = Array.isArray(doc.parameters)
    ? Object.fromEntries(list(doc.parameters, file).map(p => [p.name, p.default]))
    : doc.parameters ?? {};
  if (!mapping(defaults) || !mapping(passed ?? {})) fail(`${file}: expected a parameter mapping`);
  const variable = (name: string) => valueOf(vars, name);
  const parameter = (name: string) => outer && valueOf(outer.scalars, name);
  const params = compileMapping((passed ?? {}) as Mapping, { succeeded: true, parameter, variable }, file);
  const scalars: Vars = Object.create(null);
  const lists: Record<string, string[]> = Object.create(null);
  for (const [k, raw] of Object.entries({ ...defaults, ...params })) {
    if (Array.isArray(raw) && raw.every(v => typeof v === "string" && !/\$\[|\$\{\{|\$\(/.test(v))) {
      lists[k] = raw;
      continue;
    }
    if (raw === undefined || raw === null || typeof raw === "object") fail(`${file}: missing or complex parameter ${k}`);
    // Only support containsValue over a declared string list and a literal needle.
    const membership = /^\$\{\{\s*containsValue\(\s*parameters\.([\w-]+)\s*,\s*'((?:[^']|'')*)'\s*\)\s*\}\}$/i.exec(String(raw).trim());
    if (membership) {
      const values = outer && valueOf(outer.lists, membership[1]);
      if (!values) fail(`${file}: containsValue for ${k} requires a declared string list (${membership[1]})`);
      const needle = membership[2].replace(/''/g, "'").toLowerCase();
      scalars[k] = String(values.some(value => value.toLowerCase() === needle));
      continue;
    }
    const v = expand(String(raw), { variable, parameter });
    if (v.cannot.length || v.missing.length || /\$\[|\$\{\{|\$\(/.test(v.text)) fail(`${file}: unresolved parameter ${k} (${v.missing.join(", ")})`);
    scalars[k] = v.text;
  }
  return { scalars, lists };
}

/** One-way utility sync. Existing platform identities belong to the consumer. */
function utilities(parent: Checkout, consumer: Checkout): string[] {
  const root = inside(parent.dir, "utils");
  if (!existsSync(root)) fail(`${parent.name}: no utils directory in the selected parent`);
  const changes: string[] = [];
  function visit(dir: string) {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      const source = inside(root, dir, file.name);
      if (file.isDirectory()) { visit(source); continue; }
      const path = relative(parent.dir, source).replace(/\\/g, "/");
      const dest = inside(consumer.dir, path);
      if (!existsSync(dest)) changes.push(`A ${path} (parent)`);
      else if (file.name !== ".platform" && !readFileSync(source).equals(readFileSync(dest))) changes.push(`M ${path} (parent)`);
    }
  }
  visit(root);
  return changes;
}

function addStatic(vars: Vars, raw: unknown, file: string) {
  if (raw === undefined) return;
  const entries = Array.isArray(raw) ? list(raw, file).filter(v => !v.group).map(v => [v.name, v.value])
    : mapping(raw) ? Object.entries(raw) : fail(`${file}: unsupported variables`);
  for (const [key, val] of entries) {
    if (!key || val == null || typeof val === "object") fail(`${file}: unsupported variable template`);
    if (/^\s*\$\[/.test(String(val))) continue; // Only the locally verified equivalents are provided below.
    if (/^(?:Build\.|System\.|Pipeline\.|Agent\.|WORKSPACE|NEW_FBW|PUSH_|.*TOKEN|.*SECRET)/i.test(key)) fail(`${file}: reserved deployment variable ${key}`);
    vars[key] = String(val);
  }
}

function resolveLeadingUtilitiesRepositoryName(central: Checkout): string | undefined {
  const file = inside(central.dir, "scripts", "configs", "cdp_repos.py");
  if (!existsSync(file)) return undefined; // Minimal synthetic pipeline fixtures may omit platform configuration.
  const matches = [...readFileSync(file, "utf8").matchAll(/^CDP_DEVELOPERS_REPO_NAME\s*=\s*['\"]([^'\"]+)['\"]\s*$/gm)];
  if (!matches.length) return undefined;
  if (matches.length !== 1 || !matches[0][1].trim()) fail("The pinned CD template's leading utilities repository is ambiguous.");
  return matches[0][1].trim();
}

/** Ignore cosmetic labels, but include nested templates, the entire helper/package tree, inputs,
 * conditions, bindings and extra dependency trees. Never grant the consumer itself code execution. */
function semantics(doc: Mapping): string {
  return JSON.stringify(doc, (k, v) => k === "displayName" ? undefined : v);
}
function content(c: Checkout, templates: Set<string>) {
  return git(c.dir, ["ls-tree", "-r", "-z", c.commit]).split("\0").filter(Boolean).map(line => {
    const file = line.slice(line.indexOf("\t") + 1);
    return templates.has(file) ? [file, hash(semantics(yaml(file, c.dir)))] : line;
  });
}

export function pipeline(ctx: Ctx, t: Target, rev: Revision, dir: string, plan: Plan, fetch: boolean, id: string, snapshot?: Checkout): Job {
  const entry = plan.yaml ?? "cicd/cd_pipeline.yaml";
  const sources = inside(dir, "s");
  const consumer = snapshot ?? consumerAt(t, sources, rev);
  plan.route = [`${t.remote.project}/${t.repo}/${entry} · ${t.branch} @${rev.commit}`];
  const root = yaml(entry, consumer.dir);
  const stages = list(root.stages, entry);
  if (stages.length !== 1 || !stages[0].template) fail(`${entry}: expected one stage template from a shared repository`);
  const spec = template(stages[0].template, entry);
  const resources = new Map<string, Resource>();
  for (const r of list(root.resources?.repositories, entry)) {
    if (r.type !== "git" || typeof r.name !== "string" || typeof r.repository !== "string" || typeof r.ref !== "string" || r.endpoint) fail(`${entry}: use an Azure Repos resource in this organisation with an explicit ref`);
    const key = r.repository.toLowerCase();
    if (key === "self" || resources.has(key)) fail(`${entry}: duplicate alias ${r.repository}`);
    const ref = plan.overrides && Object.hasOwn(plan.overrides, r.repository) ? plan.overrides[r.repository] : r.ref;
    resources.set(key, resource(r.repository, r.name, ref, t));
  }
  const lookup = (alias: string) => resources.get(alias.toLowerCase()) ?? fail(`${entry}: no resource for ${alias}`);
  const shared = lookup(spec.alias);
  const folder = shared.name.toLowerCase() === t.repo.toLowerCase() ? shared.alias : shared.name;
  const central = dependencyAt(ctx, t, sources, shared, folder, fetch);
  plan.dependencies[shared.alias] = central.commit;
  const dependencies: Vars = { [shared.alias]: central.dir };
  plan.route.push(`${shared.project}/${shared.name}/${spec.file} · ${shared.ref} @${central.commit}`);
  const orchestration = yaml(spec.file, central.dir);
  const leadingUtilitiesRepository = resolveLeadingUtilitiesRepositoryName(central);
  const utilitiesAreLeading = !!leadingUtilitiesRepository && t.repo.toLowerCase() === leadingUtilitiesRepository.toLowerCase();
  if (utilitiesAreLeading) plan.notes.push(`${t.repo} is the pinned template's leading utilities repository; local deployment keeps its utils authoritative and skips parent synchronization.`);
  const feature = list(orchestration.stages, spec.file).filter(s => s.stage === featureStage);
  if (feature.length !== 1) fail(`${spec.file}: expected exactly one ${featureStage} stage`);
  const stage = feature[0];
  const vars: Vars = Object.assign(Object.create(null), {
    "Build.Repository.Name": t.repo, "Build.SourceBranch": "refs/heads/" + t.branch, "Build.SourceBranchName": t.branch.split("/").at(-1)!,
    "Build.SourceVersion": rev.commit, "Build.BuildId": id, "Build.SourcesDirectory": sources, "Pipeline.Workspace": dir,
    "System.DefaultWorkingDirectory": sources, "Agent.TempDirectory": join(dir, "tmp"), "System.StageName": featureStage,
    "System.StageAttempt": "1", "System.Debug": "false", "System.TeamProject": t.remote.project, "System.CollectionUri": t.remote.orgUrl + "/",
    ADO_REPO_NAME: t.repo,
  });
  addStatic(vars, root.variables, entry);
  addStatic(vars, orchestration.variables, spec.file);
  addStatic(vars, stage.variables, spec.file);
  if (vars.ENVIRONMENT !== "dev") fail(`${spec.file}: the feature stage must explicitly target dev`);
  const rootParameters = resolveArguments(root, undefined, vars, undefined, entry);
  const outer = resolveArguments(orchestration, stages[0].parameters, vars, rootParameters, spec.file);
  const jobs = list(stage.jobs, spec.file);
  const deploy = jobs.filter(j => j.parameters?.workspaceName && !/\/?update_governance\.ya?ml(?:@|$)/i.test(j.template));
  if (deploy.length !== 1 || jobs.some(j => j !== deploy[0] && !/\/?update_governance\.ya?ml(?:@|$)/i.test(j.template)))
    fail(`${spec.file}: ambiguous deployment job or unsupported feature-stage job. Use online CD.`);
  const call = deploy[0];
  const { file } = template(call.template, spec.file, spec.alias);
  plan.route.push(`${featureStage} → ${shared.alias}/${file}`);
  const definition = yaml(file, central.dir);
  for (const j of definition.jobs ? list(definition.jobs, file) : []) {
    if (j.condition || j.template || (j.strategy && (!j.strategy.runOnce?.deploy?.steps || Object.keys(j.strategy).length !== 1 ||
      Object.keys(j.strategy.runOnce).length !== 1))) fail(`${file}: unsupported job, lifecycle hook or job condition`);
  }
  const jobParameters = resolveArguments(definition, call.parameters, vars, outer, file);
  if (Object.keys(jobParameters.lists).length) fail(`${file}: job parameters must be scalar`);
  const parameters = jobParameters.scalars;
  if (parameters.workspaceName !== t.workspace) fail(`${file}: workspaceName differs from the selected feature workspace`);
  const parentAlias = parameters.parentRepositoryAlias ?? "";
  Object.assign(vars, {
    WORKSPACE: t.workspace, WORKSPACE_EXISTS: "FOUND", NEW_FBW: "FALSE", SKIP_DEPLOYMENT: "FALSE",
    HAS_PARENT_REPOSITORY: parentAlias && !utilitiesAreLeading ? "TRUE" : "FALSE", PARENT_UTILS_CHANGED: "FALSE", PUSH_NEW_OBJECT_ID: rev.commit,
  });
  const doc = loadJob(central.dir, file, { parameters, variables: vars, alias: shared.alias });
  if (doc.notes.length) plan.issues.push(...doc.notes);
  const seen = new Set<string>();
  const extra: unknown[] = [];
  let parent: Job["parent"];
  for (const s of doc.steps) {
    if (!s.checkout) continue;
    const alias = s.checkout;
    if (seen.has(alias.toLowerCase())) fail(`${s.file}: duplicate checkout ${alias}`);
    seen.add(alias.toLowerCase());
    const raw = s.raw!;
    const path = raw.path as string | undefined;
    if (path !== undefined && (typeof path !== "string" || !/^s\/[^/\\]+$/.test(path))) fail(`${s.file}: invalid checkout path for ${alias}`);
    if (raw.persistCredentials) plan.notes.push(`${alias}: no pipeline credentials are stored locally. The snapshot already contains its Git history.`);
    if (raw.submodules || raw.lfs || raw.sparseCheckoutDirectories || raw.sparseCheckoutPatterns || !s.enabled)
      fail(`${s.file}: unsupported checkout option for ${alias}`);
    if (alias === "self" || alias === shared.alias) {
      const name = alias === "self" ? t.repo : folder;
      if ((path ?? "s/" + (alias === "self" ? t.repo : shared.name)) !== "s/" + name) fail(`${s.file}: checkout ${alias} must use s/${name}`);
      continue;
    }
    const match = /^git:\/\/([^@]+)@(.+)$/.exec(alias);
    const r = match ? resource(match[1].split("/").at(-1)!, match[1], match[2], t) : lookup(alias);
    const name = safeName(path ? path.slice(2) : r.name);
    try {
      if (Object.hasOwn(plan.dependencies, r.alias)) fail(`Duplicate dependency ${r.alias}`);
      const c = dependencyAt(ctx, t, sources, r, name, fetch);
      plan.dependencies[r.alias] = c.commit;
      dependencies[r.alias] = c.dir;
      extra.push([r, name, git(c.dir, ["rev-parse", "HEAD^{tree}"])]);
      if (alias === parentAlias) {
        if (!utilitiesAreLeading) {
          parent = { ...c, project: r.project };
          const changes = utilities(parent, consumer);
          vars.PARENT_UTILS_CHANGED = changes.length ? "TRUE" : "FALSE";
          vars.PARENT_REPOSITORY_URL = `${t.remote.orgUrl}/${encodeURIComponent(r.project)}/_git/${encodeURIComponent(r.name)}`;
          vars.PARENT_REPOSITORY_BRANCH = r.ref;
          plan.changes.push(...changes);
        }
      }
    } catch (e) { plan.issues.push(`${file}, checkout ${r.name}: ${problem(e)}`); }
  }
  if (!seen.has("self") || !seen.has(shared.alias.toLowerCase())) plan.issues.push(`${file}: both self and ${shared.alias} must be checked out`);
  if (parentAlias && !parent && !utilitiesAreLeading) plan.issues.push(`${file}: parent ${parentAlias} is not available`);
  const templates = new Set([spec.file, file, ...doc.steps.map(s => s.file)]);
  const digest = hash(JSON.stringify([semantics(root), shared, content(central, templates), extra, plan.skipLakehouses ?? []]));
  return { dir, sources, consumer, central, parent, dependencies, parameters, vars, steps: doc.steps, digest,
    skipLakehouses: [...(plan.skipLakehouses ?? [])] };
}
