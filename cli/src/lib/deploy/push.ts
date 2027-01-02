import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import type { Ctx } from "../context.js";
import { DpekError } from "../errors.js";
import { freshBranchRef, freshRefSha, git, gitRaw, originSha } from "../git.js";
import { gitFolders, headBranch } from "../gitFiles.js";
import type { parsePrArgs } from "../prArgs.js";
import { bindOrigin, checkPrPushTarget, type PrPushTarget } from "../prPushTarget.js";
import { trace } from "../trace.js";
import { active, entry, fail, guardTarget, inside, iso, localTarget, problem, type Pipeline, type Run, type Target } from "./model.js";
import { Online } from "./online.js";
import { assertReady, inspectSources, newPlan, review, verify } from "./plan.js";
import { checkPartial, execute, launch } from "./runner.js";
import { revision, temp, type Revision } from "./sources.js";
import { lease, readRun } from "./store.js";

export interface PushOptions {
  deploy?: string;
  "confirm-workspace"?: string;
  "marker-commit"?: boolean;
  definition?: string;
  json?: boolean;
  "no-verify"?: boolean;
  "skip-hooks"?: string;
  "no-add"?: boolean;
  subject?: string;
  only?: string[];
}
export const pushFlags = {
  deploy: { type: "string" }, definition: { type: "string" }, "confirm-workspace": { type: "string" }, "marker-commit": { type: "boolean" },
} as const;

/** A later deployment choice must never replace a cancellation or redirect the push. */
export function singlePushOptions(tokens: ReturnType<typeof parsePrArgs>["tokens"]): void {
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || !Object.hasOwn(pushFlags, token.name)) continue;
    if (seen.has(token.name)) throw new DpekError(`pass --${token.name} only once for a deployment push`);
    seen.add(token.name);
  }
}

export const skip = /\[(?:skip\s+(?:ci|azp|azpipelines|azurepipelines)|(?:ci|azp|azpipelines|azurepipelines)\s+skip)\]|skip-checks:\s*true|\*\*\*NO_CI\*\*\*/gi;
export const hasSkip = (message: string) => !!message.match(skip)?.length;

export function deploymentMessage(message: string, mode?: string): string {
  if (mode === "local") return message.replace(skip, "").trimEnd() + " [skip ci]";
  if (mode === "online" && hasSkip(message)) fail("The message skips CI. Remove the marker before committing or explicitly choose a manual online run.");
  return message;
}

export function checkRange(t: Target, base: string | undefined, head: string, mode: string, final: boolean) {
  if (base && gitRaw(t.root, ["merge-base", "--is-ancestor", base, head], {}).status !== 0) fail("Remote history differs. Fetch the branch and review it before pushing.");
  if (mode === "online") {
    const range = base ? [base + ".." + head] : [head, "--not", "--remotes=origin"];
    if (hasSkip(git(t.root, ["log", "--format=%B", ...range])))
      fail("An outgoing commit would skip Azure CI. No push. Review the range and use a deliberate manual online run for a published commit.");
  } else if (final) {
    const msg = git(t.root, ["log", "-1", "--format=%B", head]);
    if (msg.match(skip)?.length !== 1 || !msg.includes("[skip ci]")) fail("The final commit must contain exactly one [skip ci]. Check the commit hook or explicitly allow --marker-commit for existing commits.");
  }
}

function answer(ctx: Ctx, json: boolean | undefined, data: object, text: string) {
  ctx.out(json ? JSON.stringify(data) : text);
}

export class DeploymentChoice extends DpekError {
  readonly quiet = true;
  readonly exitCode = 5;
}

export function required(ctx: Ctx, json: boolean | undefined, targets: { repo: string; branch: string; workspace: string }[]): never {
  const effects = "Local pushes the commit with [skip ci], then publishes that commit to Fabric from this PC. This can suppress all ordinary CI triggers for the push. PR checks may still run. Online pushes without adding a marker and watches the triggered CD. Cancel changes nothing.";
  const message = `Choose --deploy local, online or cancel before pushing ${targets.map(x => x.repo + " · " + x.branch + " → " + x.workspace).join(", ")}. ${effects}`;
  if (json) ctx.out(JSON.stringify({ kind: "deploymentChoiceRequired", targets, choices: ["local", "online", "cancel"], effects, error: message }));
  throw new DeploymentChoice(message);
}

export function pushCandidate(root: string, planned?: string) {
  const f = gitFolders(root);
  if (!f) return;
  const branch = planned || headBranch(f.gitDir);
  if (!branch?.startsWith("feature/")) return;
  if (!existsSync(inside(f.root, entry)) && !freshRefSha(f.root, "HEAD:" + entry)) return;
  return localTarget(root, planned);
}

async function ask(t: Target) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const choice = (await rl.question(`${t.repo} · ${t.branch} → ${t.workspace}\nLocal pushes the commit with [skip ci], then deploys it to Fabric from this PC. All normal CI may be skipped. PR checks may still run.\nOnline pushes the commit and follows the triggered pipeline in Azure DevOps.\nLocal, online or cancel? `)).trim().toLowerCase();
    return choice === "local" || choice === "online" ? choice : "cancel";
  } finally { rl.close(); }
}

export class Push {
  private before?: string;
  private afterBuild = 0;
  private checkedTree?: string;
  private expected?: Run["expected"];
  private transport: PrPushTarget;
  private api: Online;
  private pipeline!: Pipeline;
  result?: Run;

  constructor(private readonly ctx: Ctx, readonly target: Target, readonly mode: "local" | "online", private readonly flags: PushOptions) {
    this.transport = bindOrigin(target.root, target.remote);
    this.api = new Online(ctx, target);
  }

  private async validate(rev: Revision) {
    const t = this.target;
    const id = randomUUID();
    const dir = temp(t.root);
    const run: Run = { ...newPlan(t, rev), id, key: t.key, mode: "validate", head: rev.head, tree: rev.tree, source: "worktree",
      state: "checking", started: iso(), user: "pre-push", log: "" };
    try {
      if (lease(t, this.ctx.env, run, "claim")) fail("A deployment is already running. No push.");
      checkPartial(t, false, this.ctx.env);
      const prepared = inspectSources(this.ctx, t, rev, dir, run, true, id);
      if (prepared.ci || !prepared.actions.some(a => a.step.level === "apply")) fail("This pipeline has no local deployment step. Choose online or validate it separately.");
      review(this.ctx, t, run);
      assertReady(run);
      const live = await verify(this.ctx, t, rev, run, prepared, this.pipeline.definition);
      await execute(this.ctx, t, prepared, run, { signal: new AbortController().signal, save: () => {}, log: () => {} });
      this.checkedTree = rev.tree;
      this.expected = { dependencies: run.dependencies, baseline: run.baseline, fingerprint: run.fingerprint, workspaceId: run.workspaceId, lastOnline: live.lastOnline };
    } finally {
      lease(t, this.ctx.env, run, "release");
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async prepare(pushOnly: boolean) {
    const t = this.target;
    const def = this.flags.definition;
    if (def !== undefined && !/^[1-9]\d*$/.test(def)) fail("--definition must identify one pipeline");
    this.pipeline = await this.api.resolve(def ? Number(def) : undefined);
    this.before = await this.api.head(this.pipeline);
    if (this.before !== originSha(t.root, t.branch) && (this.before || originSha(t.root, t.branch))) fail("Remote tracking information is stale. Fetch origin before pushing.");
    checkRange(t, this.before, t.head, this.mode, false);
    if (this.mode === "online") {
      if (hasSkip(this.flags.subject ?? "")) fail("The subject contains a skip marker. Remove it before choosing online CD.");
    } else {
      if (pushOnly && this.before === t.head) fail("Nothing to push. No marker commit was created.");
      if (pushOnly && this.needsMarker(t.head) && !this.flags["marker-commit"]) fail("Existing commits need an explicit --marker-commit to append an empty [skip ci] commit. Nothing was rewritten.");
      if (pushOnly && this.needsMarker(t.head) && this.flags["marker-commit"] && !this.before)
        fail("No existing feature branch to advance. Provision it through online CD first.");
      await this.validate(revision(t, pushOnly ? { commit: t.head } : { staged: this.flags["no-add"], only: this.flags.only }));
    }
    const builds = await this.api.idle(this.pipeline);
    this.afterBuild = Math.max(0, ...builds.map(b => b.id));
  }

  needsMarker(head: string) {
    return this.mode === "local" && this.before !== head && !git(this.target.root, ["log", "-1", "--format=%B", head]).includes("[skip ci]");
  }

  marker(head: string) {
    if (!this.needsMarker(head)) return false;
    if (!this.flags["marker-commit"]) fail("No new files to commit. Use --marker-commit to authorize a separate empty [skip ci] commit for the outgoing changes.");
    if (!this.before || this.before === head) fail("No existing outgoing history for a marker commit.");
    return true;
  }

  async check(head: string) {
    const t = this.target;
    checkPrPushTarget(t.root, this.transport);
    if (freshRefSha(t.root, "HEAD") !== head || freshBranchRef(t.root) !== "refs/heads/" + t.branch) fail("The branch or HEAD changed before push.");
    if (head !== t.head && freshRefSha(t.root, head + "^") !== t.head) fail("A concurrent commit changed the push range. No push.");
    checkRange(t, this.before, head, this.mode, true);
    if (!freshRefSha(t.root, head + ":" + entry)) fail("The commit no longer contains the pipeline entry point. No push.");
    if (this.mode === "local" && freshRefSha(t.root, head + "^{tree}") !== this.checkedTree) {
      // Hooks can change the tree. Re-run the actual validators after the final commit, before any push.
      await this.validate(revision({ ...t, head }, { commit: head }));
    }
    if (this.before !== await this.api.head(this.pipeline)) fail("Origin changed during checks. Nothing pushed.");
    const builds = await this.api.idle(this.pipeline);
    if (Math.max(0, ...builds.map(b => b.id)) !== this.afterBuild) fail("Another CD ran during the push checks. Review the new baseline.");
    this.guard(head);
  }

  guard(head: string) {
    checkPrPushTarget(this.target.root, this.transport);
    if (freshRefSha(this.target.root, "HEAD") !== head || freshBranchRef(this.target.root) !== "refs/heads/" + this.target.branch) fail("The publication target changed. No push.");
  }

  async confirm(head: string, success: boolean) {
    const t = this.target;
    let actual;
    try { actual = await this.api.head(this.pipeline); }
    catch { fail(`Push not confirmed for ${head}. Inspect origin and the deployment history before retrying. No deployment started.`); }
    if (actual !== head) {
      if (!success) return false;
      fail("The remote SHA differs after push. Inspect origin before retrying. No deployment started.");
    }
    if (this.before === head) return false;
    if (!this.result) {
      try {
        this.result = await launch(this.ctx, t, revision({ ...t, head }, { commit: head }), {
          mode: this.mode, source: "commit", monitor: this.mode === "online", pushed: true, confirm: t.workspace,
          definition: this.pipeline.definition, afterBuild: this.afterBuild, expected: this.expected,
        });
      } catch (e) { fail(`Push of ${head} succeeded, deployment did not start. ${problem(e)}`); }
    }
    return true;
  }
}

export function targetInfo(t: Target) {
  return { repo: t.repo, branch: t.branch, workspace: t.workspace };
}

/** Run exactly once, before staging, hooks or branch creation. A non-interactive caller must return the choice to the user. */
export async function begin(ctx: Ctx, flags: PushOptions, pushOnly: boolean, planned?: string): Promise<Ctx | undefined> {
  const t = pushCandidate(ctx.cwd, planned);
  if (!t) {
    if (!ctx.allRepos && (flags.deploy || flags["marker-commit"] || flags["confirm-workspace"] || flags.definition))
      fail("This branch has no supported deployment entry point.");
    return ctx;
  }
  if (trace.dryRun) {
    answer(ctx, flags.json, { dryRun: true, ...targetInfo(t), pushed: false, choices: ["local", "online", "cancel"] },
      `${t.branch} → ${t.workspace}. Choose local, online or cancel before a real push.`);
    return;
  }
  let mode = flags.deploy;
  const interactive = !mode && !flags.json && !trace.agent && !ctx.allRepos && process.stdin.isTTY && process.stderr.isTTY;
  if (interactive) mode = await ask(t);
  if (!mode) required(ctx, flags.json, [targetInfo(t)]);
  if (mode === "cancel") {
    answer(ctx, flags.json, { cancelled: true, pushed: false, ...targetInfo(t) }, "Cancelled. No changes were made.");
    return;
  }
  if (mode !== "local" && mode !== "online") fail("--deploy must be local, online or cancel.");
  if (flags["no-verify"] || flags["skip-hooks"]) fail("A deployment push requires all normal checks.");
  if (mode === "online" && (flags["marker-commit"] || flags["confirm-workspace"])) fail("Marker commits and workspace confirmation apply only to local deployment.");
  if (mode === "local" && planned) fail("Create the new feature branch with online CD first. No branch was created.");
  if (mode === "local" && !interactive && flags["confirm-workspace"] !== t.workspace) fail(`Check the target. Local deployment requires --confirm-workspace "${t.workspace}".`);
  guardTarget(t);
  if (active(readRun(t)?.state ?? "succeeded")) fail("A deployment is already running. No push.");
  const publication = new Push(ctx, t, mode, flags);
  await publication.prepare(pushOnly);
  return { ...ctx, deployment: publication };
}

export function withRun(ctx: Ctx, text: string, json?: boolean) {
  const run = ctx.deployment?.result;
  if (!run) return text;
  return json ? JSON.stringify({ ...JSON.parse(text), deployment: run })
    : `${text}\n${run.mode} deployment ${run.id} · ${run.workspace} · ${run.snapshot}. Follow with dpek deploy status.`;
}
