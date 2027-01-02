import { existsSync } from "node:fs";
import { freshRefSha, git, gitRaw } from "../git.js";
import { fail, hash, inside, iso, sha, type Pipeline, type Plan, type Run, type Target } from "./model.js";
import { deploymentSucceeded, type Online } from "./online.js";
import type { Action } from "./operations.js";
import { changed, type Revision } from "./sources.js";
import { atomic, base, read } from "./store.js";

export interface Baseline {
  snapshot: string;
  head: string;
  tree: string;
  workspaceId: string;
  key: string;
  definition: number;
  lastOnline: number;
  at: string;
}
const file = (t: Target) => inside(base(t.root), "baselines", t.key);
export const saved = (t: Target) => read<Baseline>(file(t));

function ancestor(root: string, from: string, to: string) {
  return sha.test(from) && sha.test(to) && gitRaw(root, ["merge-base", "--is-ancestor", from, to], {}).status === 0;
}

export function previewChanges(t: Target, rev: Revision, baseline?: string) {
  return changed(t.root, baseline ?? rev.head, rev.commit);
}

export async function selectRange(t: Target, rev: Revision, plan: Plan, actions: Action[], api: Online, pipeline: Pipeline) {
  const local = saved(t);
  const builds = await api.idle(pipeline);
  const latest = builds.sort((a, b) => Date.parse(b.finishTime ?? "") - Date.parse(a.finishTime ?? ""))[0];
  const lastOnline = latest?.id ?? 0;
  let previous: string | undefined;
  let head: string | undefined;
  if (local && local.key === t.key && local.workspaceId === plan.workspaceId && local.definition === pipeline.definition && local.lastOnline === lastOnline) {
    previous = local.snapshot;
    head = local.head;
    if (!sha.test(previous) || freshRefSha(t.root, previous + "^{tree}") !== local.tree)
      fail("The previous snapshot is missing or changed. Fetch history and synchronise with a verified online deployment.");
  } else if (latest) {
    if (latest.result !== "succeeded" || !latest.finishTime || !await api.timeline(latest.id).then(deploymentSucceeded))
      fail(`The last online run #${latest.id} has no verified successful feature deployment. Check its changes and synchronise online.`);
    if (local && (local.workspaceId !== plan.workspaceId || local.definition !== pipeline.definition || latest.id < local.lastOnline))
      fail("The workspace identity, pipeline or visible build history changed. Verify the target and synchronise online.");
    previous = head = latest.sourceVersion;
    plan.notes.push(`Using the last successful online deployment #${latest.id}.`);
  } else if (local || actions.some(a => a.source.env.PUSH_OLD_OBJECT_ID || ["detect", "create_ddl_pipeline_artifacts.py", "create_update_shortcut.py"].includes(a.op))) {
    fail("No reliable deployment baseline. First run the feature CD online and fetch its commit. A parent commit is not a deployment baseline.");
  } else {
    plan.notes.push("First publication of the full snapshot. This job has no incremental selectors.");
  }
  if (previous && (!head || !ancestor(t.root, head, rev.head))) fail("Deployment history is incomplete or rewritten. Fetch full history and synchronise online.");
  plan.baseline = previous;
  const parent = plan.changes.filter(c => c.endsWith(" (parent)"));
  plan.changes = [...(previous ? changed(t.root, previous, rev.commit) :
    git(t.root, ["ls-tree", "-r", "--name-only", "-z", rev.commit]).split("\0").filter(Boolean).map(f => "A " + f)), ...parent];
  const deleted = plan.changes.filter(c => c.startsWith("D "));
  if (deleted.length) fail(`The incremental scripts cannot prove deletion or rename handling for ${deleted[0].slice(2)}. Review and deploy online.`);
  return lastOnline;
}

export async function checkUnchanged(api: Online, p: Pipeline, lastOnline: number) {
  const all = await api.idle(p);
  const latest = all.sort((a, b) => Date.parse(b.finishTime ?? "") - Date.parse(a.finishTime ?? ""))[0];
  if ((latest?.id ?? 0) !== lastOnline) fail("Another CD ran after the checks. Review the new baseline.");
}

/** Retain the successful synthetic commit even after normal Git garbage collection. */
export function advance(t: Target, run: Run, lastOnline: number) {
  if (!run.workspaceId || !run.pipeline || !run.steps.some(s => s.level === "apply" && s.status === "succeeded") ||
    run.steps.some(s => s.status !== "succeeded" && s.status !== "skipped")) fail("Deployment incomplete. Retaining the previous baseline.");
  const baseline: Baseline = { key: t.key, workspaceId: run.workspaceId, definition: run.pipeline.definition, head: run.head,
    snapshot: run.snapshot, tree: run.tree, lastOnline, at: iso() };
  git(t.root, ["update-ref", "refs/dpek/deploy/" + hash(t.key), run.snapshot]);
  atomic(file(t), baseline);
}
