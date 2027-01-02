import { existsSync, readFileSync, rmSync } from "node:fs";
import { parse } from "yaml";
import type { Ctx } from "../context.js";
import { freshRefSha, git } from "../git.js";
import { loadJob } from "../preflight/pipelineYaml.js";
import { adviceFor, committedKind, pipelineFiles, readPipeline } from "../pipelineAdvice.js";
import { fingerprintRefs, parseRefs, resolveSelection } from "../pipelineRefs.js";
import { qualityPlan, type Quality } from "./ciPlan.js";
import { previewChanges, saved, selectRange } from "./baseline.js";
import { checkBindings } from "./bindings.js";
import { clean, entry, fail, guardTarget, hash, inside, iso, problem, yamlPath, type Plan, type Target } from "./model.js";
import { Online } from "./online.js";
import { actions, type Action } from "./operations.js";
import { pipeline, type Job } from "./pipeline.js";
import { runtime } from "./runtime.js";
import { consumerAt, temp, type Revision } from "./sources.js";
import { atomic, home, read } from "./store.js";
import { Workspace } from "./workspace.js";

export interface Prepared { job: Job; actions: Action[]; ci?: Quality }
export interface Live {
  workspace: Workspace;
  api: Online;
  lastOnline: number;
}
const reviewPath = (ctx: Ctx, t: Target, yaml: string) => home(ctx.env, "reviews", hash(t.key + "/" + yaml));
export function newPlan(t: Target, rev: Revision, yaml = entry): Plan {
  return { supported: true, repo: t.repo, branch: t.branch, workspace: t.workspace, snapshot: rev.commit, yaml: yamlPath(yaml),
    dependencies: Object.create(null), steps: [], changes: [], issues: [], notes: [] };
}

export function inspectSources(ctx: Ctx, t: Target, rev: Revision, dir: string, plan: Plan, fetch: boolean, id: string): Prepared {
  guardTarget(t);
  const snap = consumerAt(t, inside(dir, "s"), rev);
  const path = plan.yaml ?? entry;
  const { kind, data } = readPipeline(snap.dir, path);
  plan.kind = kind;
  plan.refs = parseRefs(path, readFileSync(inside(snap.dir, path), "utf8"), t.remote, t.branch, rev.commit, plan.overrides);
  if (plan.overrides) plan.notes.push("Temporary branch selection for this check only. No checkout or YAML edits.");
  plan.suggestions = adviceFor(snap.dir, path).findings;
  const stages = data.stages;
  const featureCandidate = (kind === "pipeline" || kind === "cd") && Array.isArray(stages) && stages.length === 1 &&
    typeof stages[0]?.template === "string" && stages[0].template.includes("@");
  if (!featureCandidate) {
    const result = qualityPlan(ctx, t, rev, dir, snap, plan, fetch);
    bindRefs(plan);
    return result;
  }
  if (plan.targetBranch) fail("--target-branch only applies to CI checks.");
  const local = saved(t);
  if (local) plan.baseline = local.snapshot;
  plan.changes = previewChanges(t, rev, local?.snapshot);
  let job: Job;
  try { job = pipeline(ctx, t, rev, dir, plan, fetch, id, snap); }
  catch (e) {
    // Keep known revisions and label the range, without confirming a partial selection.
    bindRefs(plan, false);
    markEstimate(plan);
    throw e;
  }
  bindRefs(plan);
  plan.kind = "cd";
  const ops = actions(plan, job);
  checkBindings(job, plan, ops);
  plan.fingerprint = hash(JSON.stringify(["deploy-v2", job.digest, plan.skipLakehouses ?? [], plan.steps.map(s => [s.fingerprint, s.level])]));
  plan.notes.push("Local runs target the existing Git-linked feature workspace. Provisioning, branch policies, governance, shared stages and pipeline artifacts stay online.",
    "Review the shared code, imports, packages and task bindings. Python runs with your OS permissions. No service connection or job token is copied.");
  if (ops.some(a => a.op === "create")) plan.notes.push("The feature generator runs with event delivery disabled. Event credentials are never requested.");
  if (ops.some(a => a.op === "create_update_shortcut.py")) plan.notes.push("Shortcut reconciliation may create, update or remove marked shortcuts in the verified feature workspace.");
  updateScope(plan, job);
  return { job, actions: ops };
}

const estimate = "Estimated changes only. Run dpek deploy doctor to include committed changes since the last deployment and review deletion requests.";

function markEstimate(plan: Plan) {
  plan.scopeStatus = "estimate";
  delete plan.scopeFingerprint;
  plan.notes.push(estimate);
  if (plan.changes.some(c => c.startsWith("D "))) plan.notes.push("File removals and renames require review. Local apply refuses unverified deletions.");
}

/** Inspect resolved YAML values (including aliases) without following cycles.
 * If the document is malformed or exceeds the alias limit, err on the side of review. */
export function removalRequested(text: string) {
  const pending: unknown[] = [];
  try { pending.push(parse(text, { maxAliasCount: 20, prettyErrors: false, logLevel: "error" })); }
  catch { return /\bis_deleted\b/i.test(text); }
  const seen = new WeakSet<object>();
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    for (const [key, value] of Object.entries(node)) {
      if (key.toLowerCase() === "is_deleted" && (value === true || value === 1 ||
          typeof value === "string" && /^(?:true|yes|1|on)$/i.test(value.trim()))) return true;
      if (value && typeof value === "object") pending.push(value);
    }
  }
  return false;
}

/** Recompute the warnings after selecting the real baseline, including changes already in HEAD. */
export function updateScope(plan: Plan, job: Job, lastOnline?: number) {
  plan.notes = plan.notes.filter(note => note !== estimate && !note.startsWith("Deletion requested by "));
  plan.removals = [];
  for (const change of plan.changes) {
    const parent = change.endsWith(" (parent)");
    const dir = parent ? job.parent?.dir : job.consumer.dir;
    const file = change.slice(2).replace(/ \(parent\)$/, "");
    if (!dir || !/\.ya?ml$/i.test(file) || change.startsWith("D ")) continue;
    const path = inside(dir, file);
    if (existsSync(path) && removalRequested(readFileSync(path, "utf8"))) {
      plan.removals.push(change.slice(2));
      plan.notes.push(`Deletion requested by ${change.slice(2)}. Check DDL and shortcut impact before confirming.`);
    }
  }
  if (lastOnline === undefined) return markEstimate(plan);
  plan.scopeStatus = "verified";
  plan.scopeFingerprint = hash(JSON.stringify(["scope-v1", plan.repo, plan.branch, plan.workspaceId, plan.snapshot,
    plan.fingerprint, plan.dependencies, plan.pipeline, lastOnline, plan.baseline, plan.changes, plan.removals]));
}

function bindRefs(plan: Plan, complete = true) {
  for (const ref of plan.refs ?? []) {
    if (ref.alias === "self") continue;
    if (Object.hasOwn(plan.dependencies, ref.alias)) ref.commit = plan.dependencies[ref.alias];
    else if (complete && plan.overrides && Object.hasOwn(plan.overrides, ref.alias)) plan.issues.push(`${ref.alias} is not used by this local plan. Select the calling pipeline or use an Azure preview.`);
  }
  if (complete) plan.refFingerprint = fingerprintRefs(plan.refs ?? []);
}

export async function publishedRefs(t: Target, plan: Plan, api: Online) {
  const file = plan.yaml ?? entry;
  const text = git(t.root, ["show", plan.snapshot + ":" + file]);
  plan.refs = parseRefs(file, text, t.remote, t.branch, plan.snapshot, plan.overrides);
  plan.refs[0].source = "Published revision";
  if (plan.overrides) await resolveSelection(api.client, plan.refs, plan.overrides);
  const p = plan.pipeline;
  plan.refFingerprint = hash(JSON.stringify([p?.projectId, p?.repositoryId, p?.definition, p?.revision, file,
    fingerprintRefs(plan.refs), Object.keys(plan.overrides ?? {}).sort()]));
}

// A worker carries noFetch on its run. A preview supplies it separately.
export function review(ctx: Ctx, t: Target, plan: Plan & { noFetch?: boolean }, fingerprint?: string, noFetch = plan.noFetch) {
  if (!fingerprint && (plan.issues.length || !plan.fingerprint)) return;
  const file = reviewPath(ctx, t, plan.yaml!);
  const old = read<{ fingerprint: string; dependencies: Record<string, string> }>(file);
  if (fingerprint !== undefined) {
    if (plan.issues.length || !/^[a-f0-9]{64}$/.test(fingerprint) || fingerprint !== plan.fingerprint)
      fail("Review fingerprint mismatch or blocked steps. Inspect the exact YAML and dependencies again.");
    atomic(file, { fingerprint, dependencies: plan.dependencies, reviewed: iso() });
    plan.notes.push("Saved this review locally. Changed task semantics or dependencies require a fresh review.");
  } else if (old?.fingerprint !== plan.fingerprint || !plan.fingerprint) {
    const change = old ? "Shared code or pipeline inputs changed" : "First use of this pipeline";
    const arg = (plan.yaml === entry ? "" : ` --yaml "${plan.yaml}"`) + (plan.targetBranch ? ` --target-branch "${plan.targetBranch}"` : "") +
      Object.entries(plan.overrides ?? {}).map(([alias, branch]) => ` --repo-ref ${alias}=${branch}`).join("") + (noFetch ? " --no-fetch" : "");
    plan.reviewRequired = true;
    plan.issues.push(`${change}. Review all task bindings, imports and dependency revisions before running dpek deploy accept${arg} --fingerprint ${plan.fingerprint} --expect-snapshot ${plan.snapshot}`);
  }
}

export function assertReady(plan: Plan) {
  if (plan.issues.length) fail(plan.issues.join(" · "));
}

export async function verify(ctx: Ctx, t: Target, rev: Revision, plan: Plan, prepared: Prepared, definition?: number): Promise<Live> {
  const api = new Online(ctx, t);
  const pipeline = plan.pipeline = await api.resolve(definition, plan.yaml);
  const workspace = new Workspace(ctx, t, prepared.actions, prepared.job.skipLakehouses);
  const id = await workspace.verify();
  if (plan.workspaceId && id !== plan.workspaceId) fail("The workspace ID changed after verification.");
  plan.workspaceId = id;
  const lastOnline = await selectRange(t, rev, plan, prepared.actions, api, pipeline);
  updateScope(plan, prepared.job, lastOnline);
  Object.assign(prepared.job.vars, { "Build.Repository.ID": pipeline.repositoryId, WORKSPACE_ID: id, PUSH_OLD_OBJECT_ID: plan.baseline ?? "" });
  plan.notes.push("Read access verified. A read cannot prove permission to publish. The local lock covers only this PC. Check that nobody else is publishing.");
  return { workspace, api, lastOnline };
}

export async function remotePreview(ctx: Ctx, t: Target, rev: Revision, plan: Plan, definition?: number) {
  const api = new Online(ctx, t);
  const p = plan.pipeline = await api.resolve(definition, plan.yaml);
  if (!freshRefSha(t.root, rev.commit + ":" + p.yaml)) fail(`${p.yaml} is absent from the requested commit.`);
  plan.kind = committedKind(t.root, rev.commit, p.yaml);
  await publishedRefs(t, plan, api);
  plan.route = [`${t.remote.project}/${t.repo}/${p.yaml} · ${t.branch} @${rev.commit}`, `Azure DevOps #${p.definition} · ${p.name}`];
  plan.notes.push("An explicit online run executes the entire selected pipeline on the server, including its configured triggers, checks and side effects. Local changes are excluded.");
  if (await api.head(p) !== rev.commit) plan.issues.push("Only the exact published branch commit may be queued. Push your changes or verify the remote first.");
  await api.idle(p);
}

export async function preview(ctx: Ctx, t: Target, rev: Revision, options: {
  doctor?: boolean; noFetch?: boolean; definition?: number; accept?: string; remote?: boolean; yaml?: string; targetBranch?: string; overrides?: Record<string, string>; skipLakehouses?: string[];
} = {}) {
  const plan = newPlan(t, rev, options.yaml);
  const skipLakehouses = [...new Set((options.skipLakehouses ?? []).map(name => name.trim().toLowerCase()))].sort();
  if (skipLakehouses.some(name => !/^[a-z][a-z0-9_-]*$/.test(name))) fail("Use simple Lakehouse names with --skip-lakehouse.");
  plan.skipLakehouses = skipLakehouses.length ? skipLakehouses : undefined;
  if (skipLakehouses.length) plan.notes.push(`Explicitly skip Lakehouse item(s) and their dependent ID bindings: ${skipLakehouses.join(", ")}.`);
  plan.targetBranch = options.targetBranch;
  plan.overrides = options.overrides;
  const dir = temp(t.root);
  try {
    if (options.remote) await remotePreview(ctx, t, rev, plan, options.definition);
    else {
      const prepared = inspectSources(ctx, t, rev, dir, plan, !options.noFetch, "preview");
      review(ctx, t, plan, options.accept, options.noFetch);
      if (options.doctor) {
        const r = runtime(ctx.env, dir);
        plan.notes.push(`Git and Python ${r.version} found. PowerShell ${r.shell ? "available" : "not on PATH"} (known inline tasks use local adapters).`);
        if (!prepared.ci) await verify(ctx, t, rev, plan, prepared, options.definition);
      } else if (!prepared.ci) plan.notes.push("No live workspace or permission check in this preview. Run dpek deploy doctor to check access.");
    }
  } catch (e) {
    plan.issues.push(problem(e));
    if (plan.yaml !== entry && !options.remote && !plan.steps.length && existsSync(inside(dir, "s", t.repo, plan.yaml!))) {
      // A standalone job may be inspected even when it is not a local feature deployment.
      try {
        const root = inside(dir, "s", t.repo);
        const doc = loadJob(root, plan.yaml!);
        for (const s of doc.steps) plan.steps.push({ index: s.index, name: clean(s.name), status: "blocked", file: s.file, level: "unknown", reason: "Static overview only. Use its registered online pipeline." });
      } catch (err) { plan.issues.push(problem(err)); }
    }
  } finally {
    if (plan.issues.length !== 1) delete plan.reviewRequired;
    for (const step of plan.steps) { delete step.sourcePath; delete step.scriptPath; }
    rmSync(dir, { recursive: true, force: true });
  }
  return plan;
}

export async function choices(ctx: Ctx, t: Target) {
  const kinds = pipelineFiles(t.root);
  const result = { files: Object.keys(kinds).sort(), kinds, pipelines: [] as { definition: number; name: string; yaml: string }[], issue: undefined as string | undefined };
  try { result.pipelines = (await new Online(ctx, t).definitions()).map(({ definition, name, yaml }) => ({ definition, name, yaml })); }
  catch (e) { result.issue = problem(e); }
  return result;
}
