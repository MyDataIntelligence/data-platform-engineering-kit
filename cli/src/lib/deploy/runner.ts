import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type { Ctx } from "../context.js";
import { freshRefSha, git, gitRaw } from "../git.js";
import { spawn } from "../proc.js";
import { committedKind } from "../pipelineAdvice.js";
import { noteWorkErrorsNow } from "../workErrors.js";
import { advance, checkUnchanged } from "./baseline.js";
import { executeQuality } from "./ciRun.js";
import { active, entry, fail, guardTarget, hash, inside, iso, localTarget, problem, type Mode, type Run, type Target } from "./model.js";
import { follow, Online } from "./online.js";
import { environmentName, validationOp, type Action } from "./operations.js";
import { assertReady, inspectSources, newPlan, publishedRefs, review, verify, type Live, type Prepared } from "./plan.js";
import { executePython, verifyArtifacts, type Events } from "./python.js";
import { preparePython } from "./runtime.js";
import { revision, type Revision } from "./sources.js";
import { atomic, history, lastFile, lease, logLine, markPublication, publication, prune, read, readRun, runDir, runFile, save } from "./store.js";

export interface Start {
  mode: Mode;
  source: Run["source"];
  yaml?: string;
  targetBranch?: string;
  overrides?: Record<string, string>;
  expectedRefs?: string;
  expectedScope?: string;
  definition?: number;
  noFetch?: boolean;
  pushed?: boolean;
  buildId?: number;
  monitor?: boolean;
  afterBuild?: number;
  expected?: Run["expected"];
  previous?: Run;
  acknowledged?: boolean;
  confirm?: string;
  skipLakehouses?: string[];
}

export function checkPartial(t: Target, acknowledged?: boolean, env?: NodeJS.ProcessEnv) {
  const prior = (env && publication(t, env)) ?? history(t).find(r => r.mode === "local" && (r.effectsStarted || r.partial));
  if (prior && prior.state !== "succeeded" && !acknowledged)
    fail(`Run ${prior.id} may have changed Fabric. Verify items and any remote jobs first, then use --acknowledge-partial.`);
}

export async function launch(ctx: Ctx, t: Target, rev: Revision, o: Start): Promise<Run> {
  guardTarget(t);
  if (o.mode === "local") {
    if (o.overrides || o.previous?.overrides) fail("Temporary repository refs cannot be used for local publication.");
    if (o.yaml && o.yaml !== entry) fail("Alternate YAML is for preview, validation or a selected online pipeline only.");
    if (o.confirm !== t.workspace) fail(`Review the preview, then supply --confirm-workspace "${t.workspace}" for this local deployment.`);
    if (o.noFetch) fail("Local apply requires fresh dependency refs.");
  }
  if (o.mode === "online" && o.source !== "commit") fail("Only committed revisions can run online.");
  const old = o.previous;
  const id = randomUUID();
  const dir = runDir(t.root, id);
  const skipLakehouses = o.skipLakehouses ?? old?.skipLakehouses;
  const run: Run = { ...newPlan(t, rev, o.yaml ?? old?.yaml), id, key: t.key, mode: o.mode, source: o.source, head: rev.head, tree: rev.tree,
    overrides: o.overrides ?? old?.overrides, expectedRefs: o.expectedRefs ?? old?.expectedRefs,
    skipLakehouses: skipLakehouses?.length ? [...new Set(skipLakehouses.map(name => name.trim().toLowerCase()))].sort() : undefined,
    expectedScope: o.expectedScope ?? old?.expectedScope,
    state: "queued", started: iso(), user: hash(ctx.env.USER ?? ctx.env.USERNAME ?? "local"), log: inside(dir, "output.log"),
    definition: o.definition ?? old?.pipeline?.definition ?? old?.definition, retryOf: old?.id, pushed: o.pushed, targetBranch: o.targetBranch ?? old?.targetBranch,
    afterBuild: o.afterBuild, monitor: o.monitor, buildId: o.buildId, acknowledged: o.acknowledged, noFetch: o.noFetch, expected: o.expected };
  if (o.mode === "online") {
    run.kind = committedKind(t.root, run.snapshot, run.yaml!);
    if (o.monitor && old?.mode === "online") {
      run.refs = old.refs;
      run.refFingerprint = old.refFingerprint;
    }
  }
  const other = lease(t, ctx.env, run, "claim");
  if (other) {
    const current = readRun(t, other);
    if (current && current.snapshot === rev.commit && current.mode === o.mode && current.yaml === run.yaml &&
      current.definition === run.definition && current.targetBranch === run.targetBranch && current.expectedScope === run.expectedScope &&
      isDeepStrictEqual({ ...current.overrides }, { ...run.overrides }) && current.expectedRefs === run.expectedRefs &&
      current.buildId === (o.buildId ?? current.buildId)) return current;
    fail(`Another deployment is active for ${t.workspace}. Wait for ${other}.`);
  }
  try {
    if (o.mode === "local") checkPartial(t, o.acknowledged, ctx.env);
    // Keep offsets and the corresponding log together when resuming an existing build.
    const prior = o.monitor && old?.buildId && old.buildId === run.buildId ? inside(runDir(t.root, old.id), "output.log") : undefined;
    const previousLog = prior && existsSync(prior) && lstatSync(prior).isFile() ? readFileSync(prior) : undefined;
    prune(t);
    const secret = randomUUID();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(inside(dir, "owned"), id, { mode: 0o600, flag: "wx" });
    if (previousLog) {
      writeFileSync(run.log, previousLog, { mode: 0o600, flag: "wx" });
      run.logOffsets = old!.logOffsets;
    }
    writeFileSync(inside(dir, "handoff"), hash(secret), { mode: 0o600, flag: "wx" });
    save(t.root, run);
    atomic(lastFile(t), id);
    // Retain a selected worktree snapshot until its log is pruned, including after a cancelled run.
    if (rev.commit !== rev.head) git(t.root, ["update-ref", "refs/dpek/runs/" + id, rev.commit]);
    const child = spawn(process.execPath, [process.argv[1], "deploy", "_run", "--id", id], {
      cwd: t.root, detached: true, stdio: "ignore", env: { ...ctx.env, DPEK_DEPLOY_CHILD: secret },
    });
    await new Promise<void>((ok, bad) => { child.once("error", bad); child.once("spawn", ok); });
    child.unref();
    if (child.pid && existsSync(inside(dir, "handoff"))) lease(t, ctx.env, run, "transfer", child.pid);
    return run;
  } catch (e) {
    if (existsSync(inside(dir, "owned"))) {
      run.state = "failed";
      run.error = problem(e);
      run.finished = iso();
      save(t.root, run);
    }
    lease(t, ctx.env, run, "release");
    throw e;
  }
}

function sameInputs(run: Run, live?: Live) {
  if (live && run.expectedScope && run.expectedScope !== run.scopeFingerprint)
    fail("The verified deployment range, pipeline or workspace changed. Review dpek deploy doctor again before publishing.");
  if (run.expectedRefs && run.expectedRefs !== run.refFingerprint) fail("The selected repository revisions changed. Preview the refs again.");
  const pin = run.expected;
  if (!pin) return;
  if (!isDeepStrictEqual({ ...run.dependencies }, { ...pin.dependencies }) || pin.fingerprint !== run.fingerprint ||
    (live && (pin.baseline !== run.baseline || pin.workspaceId !== run.workspaceId || (pin.lastOnline !== undefined && pin.lastOnline !== live.lastOnline))))
    fail("The pinned dependencies, pipeline, baseline or workspace changed. Review a new deployment instead of retrying.");
}

function unchanged(prepared: Prepared) {
  for (const dir of Object.values(prepared.job.dependencies)) {
    const r = gitRaw(dir, ["status", "--porcelain", "--untracked-files=all", "--ignored"], { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_CONFIG_COUNT: "0" });
    if (r.status || r.stdout) fail("A deployment dependency changed inside the isolated checkout. No further writes will start.");
  }
}

async function adapter(action: Action, prepared: Prepared, live: Live | undefined, events: Events) {
  const { job } = prepared;
  switch (action.op) {
    case "manualPublication":
      events.log("Manual feature publication after read-only initial deployment check.");
      break;
    case "wheel":
      if (!job.wheel) fail("Missing snapshot wheel");
      events.log(`Pinned snapshot wheel ${job.wheel.file}: ${job.wheel.sha256}`);
      break;
    case "localArtifact": {
      const profiles = (action.source.raw?.inputs as Record<string, unknown>)?.artifact === "dbt-local-profiles-$(Build.BuildId)";
      const path = profiles ? inside(job.dir, "tmp", "local-artifacts", "dbt-local-profiles") : inside(job.consumer.dir, "parameter.yml");
      const stat = lstatSync(path);
      if (profiles ? !stat.isDirectory() : !stat.isFile() || !stat.size) fail("Missing local artifact");
      events.log("Verified private output for this run; not uploaded to Azure DevOps.");
      break;
    }
    case "environment":
      job.vars.FABRIC_ENVIRONMENT_NAME = environmentName(job.consumer.dir);
      break;
    case "get_workspace_and_git_id.py":
    case "connect_feature_workspace_git.py":
      await live!.workspace.verify();
      events.log("Already connected and initialized. The workspace and Git connection are unchanged.");
      break;
    case "artifacts":
      events.log(`${verifyArtifacts(job, job.vars)} DDL payloads kept in the private run directory.`);
      break;
    case "parent":
      if (!job.parent) fail("Missing verified utility template checkout");
      break;
    case "trigger":
      events.log(`Manual feature deployment. Parent utilities changed: ${job.vars.PARENT_UTILS_CHANGED}`);
      break;
    case "login":
      events.log("Using the verified personal sign-in. Each authorised step receives only its requested audience.");
      break;
    case "checkout":
      events.log(`Pinned ${action.source.checkout}`);
      break;
  }
}

/** One execution path for background runs and the validation phase of an explicit local push. */
export async function execute(ctx: Ctx, t: Target, prepared: Prepared, run: Run, events: Events, live?: Live) {
  const { job, actions } = prepared;
  const validate = run.mode === "validate";
  if (!validate && (!live || !actions.some(a => a.step.level === "apply"))) fail("This job has no verified apply route. Use deploy validate.");
  const stop = () => { if (events.signal.aborted) fail("Cancelled"); };
  const install = actions.some(a => a.op === "install");
  let python: string | undefined;
  run.state = "running";
  for (const action of actions) {
    const { step, op } = action;
    stop();
    if (validate && !validationOp(op)) {
      step.status = "skipped";
      step.reason = "Validation only";
      continue;
    }
    if (op === "sync_template_utils.py" && job.vars.PUBLISH_FABRIC_ITEMS === "TRUE") {
      if (!live) {
        step.status = "skipped";
        step.reason = "Offline validation uses the consumer utils; fork ownership is checked before publication";
        continue;
      }
      const client = live.api.client;
      const repo = await client.get(client.repoPath(), { includeParent: true });
      if (!repo?.id || repo.id !== run.pipeline?.repositoryId || repo.name !== t.repo) fail("Cannot verify utility ownership for this repository");
      if (!repo.parentRepository && repo.isFork !== true) {
        step.status = "skipped";
        step.reason = "Not a fork: keep repository-owned utilities";
        continue;
      }
      if (!job.parent || repo.parentRepository?.name !== job.parent.name || repo.parentRepository?.project?.name !== job.parent.project)
        fail("The verified fork parent differs from the utility template checkout");
    }
    run.current = step.index;
    step.status = "running";
    step.started = iso();
    events.save();
    events.log(`[${step.index}/${run.steps.length}] ${step.name}`);
    try {
      if (["version", "verify", "install"].includes(op) || step.level !== "adapter") {
        python ??= await preparePython(ctx.env, job, t.key, install, events.signal, events.log);
        stop();
      }
      if (step.level === "apply") {
        guardTarget(t);
        unchanged(prepared);
        if (await live!.workspace.verify() !== run.workspaceId || job.vars.WORKSPACE_ID !== run.workspaceId) fail("Workspace binding changed.");
        await checkUnchanged(live!.api, run.pipeline!, live!.lastOnline);
        stop();
        if (!run.effectsStarted) {
          run.effectsStarted = true;
          markPublication(t, ctx.env, run, "pending");
          events.save();
        }
      }
      if (step.level === "adapter") await adapter(action, prepared, live, events);
      else await executePython(ctx.env, python!, job, action, events, live?.workspace);
      stop();
      step.status = "succeeded";
    } catch (e) {
      step.status = events.signal.aborted ? "cancelled" : "failed";
      step.reason = problem(e);
      throw e;
    } finally {
      step.finished = iso();
      events.save();
    }
  }
  stop();
  if (!validate) {
    await checkUnchanged(live!.api, run.pipeline!, live!.lastOnline);
    stop();
    advance(t, run, live!.lastOnline);
  }
  run.state = "succeeded";
}

async function local(ctx: Ctx, t: Target, run: Run, events: Events) {
  const rev = { head: run.head, tree: run.tree, commit: run.snapshot };
  const prepared = inspectSources(ctx, t, rev, runDir(t.root, run.id), run, !run.noFetch, run.id);
  review(ctx, t, run);
  assertReady(run);
  sameInputs(run);
  events.save();
  if (events.signal.aborted) fail("Cancelled");
  if (prepared.ci) {
    if (run.mode !== "validate" || run.kind !== "ci") fail("This entry point is not a feature deployment. Select CI validation or use its online definition.");
    return executeQuality(ctx, t, prepared.job, prepared.ci, run, events);
  }
  const live = run.mode === "local" ? await verify(ctx, t, rev, run, prepared, run.definition) : undefined;
  if (live) {
    sameInputs(run, live);
    run.user = live.workspace.user!;
    if (run.pushed && await live.api.head(run.pipeline!) !== run.snapshot) fail("The pushed branch moved. Review the exact published revision first.");
  }
  await execute(ctx, t, prepared, run, events, live);
}

/** A branch switch between spawn and worker startup must not retarget or orphan the pinned run. */
export function workerTarget(root: string, id: string) {
  const record = read<Run>(runFile(root, id));
  if (!record || record.id !== id || typeof record.branch !== "string") fail("No matching deployment record.");
  const t = localTarget(root, record.branch);
  if (record.key !== t.key || record.workspace !== t.workspace || record.repo !== t.repo) fail("Deployment repository or target changed.");
  return t;
}

function finishPublication(ctx: Ctx, t: Target, run: Run) {
  if (run.mode === "local" && run.state === "succeeded" && run.effectsStarted)
    markPublication(t, ctx.env, run, "succeeded");
}

export async function worker(ctx: Ctx, t: Target, id: string) {
  const dir = runDir(t.root, id);
  const proof = inside(dir, "handoff");
  const key = ctx.env.DPEK_DEPLOY_CHILD;
  if (!key || !existsSync(proof) || readFileSync(proof, "utf8") !== hash(key)) fail("No matching deployment launcher.");
  rmSync(proof);
  const run = readRun(t, id);
  if (!run || run.state !== "queued") fail("This deployment is no longer queued.");
  lease(t, ctx.env, run, "transfer");
  run.pid = process.pid;
  run.state = "checking";
  const saveNow = () => save(t.root, run);
  const log = (msg: string, key?: number) => logLine(t.root, id, msg, run.mode === "online" ? key : run.current);
  const abort = new AbortController();
  const stopped = () => abort.signal.aborted || existsSync(inside(dir, "cancel"));
  const stop = () => abort.abort();
  const timer = setInterval(() => { if (stopped()) stop(); }, 250);
  const pulse = setInterval(saveNow, 12_000);
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    saveNow();
    if (stopped()) { stop(); fail("Cancelled"); }
    guardTarget(t);
    if (freshRefSha(t.root, run.snapshot + "^{tree}") !== run.tree) fail("The requested Git snapshot is unavailable.");
    if (run.mode === "online") {
      const api = new Online(ctx, t);
      run.pipeline = await api.resolve(run.definition, run.yaml);
      run.route = [`${t.repo}/${run.pipeline.yaml} · ${run.branch} @${run.snapshot}`, `Azure DevOps #${run.pipeline.definition} · ${run.pipeline.name}`];
      if (!freshRefSha(t.root, run.snapshot + ":" + run.pipeline.yaml)) fail("The selected YAML file is missing at this commit.");
      if (!run.refs) {
        try { await publishedRefs(t, run, api); }
        catch (e) {
          if (run.overrides) throw e;
          run.notes.push("Could not inspect declared repository refs. " + problem(e));
        }
        if (!run.monitor && (run.overrides || run.expectedRefs) && run.expectedRefs !== run.refFingerprint)
          fail("The selected repository revisions changed. Preview them before queueing.");
      }
      await follow(api, run, { save: saveNow, log, stopped });
    } else await local(ctx, t, run, { save: saveNow, log, signal: abort.signal });
  } catch (e) {
    run.partial = Boolean(run.effectsStarted);
    run.state = stopped() ? (run.mode === "online" ? "stopped" : "cancelled") : run.partial ? "partial" : "failed";
    run.error = [run.pushed ? "Push succeeded." : "", problem(e), run.partial ? "Fabric may have changed. Check remote jobs and results before retrying." : ""].filter(Boolean).join(" ");
    for (const step of run.steps) if (step.status === "pending") {
      step.status = "blocked";
      step.reason = "Stopped before this step";
    }
  } finally {
    clearInterval(timer);
    clearInterval(pulse);
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    run.finished ??= iso();
    try {
      if (run.error) {
        log(run.error);
        try {
          const notes = noteWorkErrorsNow(ctx, [{ source: "pipeline", message: run.error, ref: `deploy ${id}`, branch: t.branch, repo: t.repo }]);
          run.notes.push(...notes.map(s => problem(s)));
        } catch { /* Local knowledge storage is optional. */ }
      }
      saveNow();
      finishPublication(ctx, t, run);
    } finally { lease(t, ctx.env, run, "release"); }
  }
}

export async function cancel(ctx: Ctx, t: Target, run: Run, remote: boolean) {
  if (!active(run.state)) fail("This deployment is no longer active.");
  if (remote) {
    if (run.mode !== "online" || !run.buildId || !run.pipeline) fail("No confirmed online build to cancel. Stop watching or select the exact build in DevOps.");
    const api = new Online(ctx, t);
    const p = await api.resolve(run.pipeline.definition, run.yaml);
    await api.cancel(p, run.buildId, run.snapshot);
    return "Cancellation requested in Azure DevOps. Monitoring continues until the result is known.";
  }
  writeFileSync(inside(runDir(t.root, run.id), "cancel"), iso(), { mode: 0o600 });
  return run.mode === "online" ? "Stopping this monitor only. The online job may continue." : "Cancellation requested. Already submitted jobs may still be running.";
}
