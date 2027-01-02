import type { AdoClient } from "../ado.js";
import { repoClientAt, type Ctx } from "../context.js";
import { refuseNeverTouchPipeline } from "../never-touch.js";
import { repoBuildFilter, type Build } from "../pipeline.js";
import { reasonOf, recState, runState, runUrl } from "../pipelineView.js";
import { clean, entry, fail, guardTarget, iso, problem, sha, uuid, yamlPath, type Pipeline, type Run, type Step, type Target } from "./model.js";
import { featureStage } from "./pipeline.js";
import { queueRefs } from "../pipelineRefs.js";

export type OnlineBuild = Build & { project?: { id: string } };
type RecordInfo = {
  id: string; type: string; name: string; parentId?: string; identifier?: string; state?: string; result?: string;
  order?: number; startTime?: string; finishTime?: string; issues?: { type: string; message: string }[]; log?: { id: number };
};
const branchOf = (t: Target) => "refs/heads/" + t.branch;
export const matches = (b: OnlineBuild, t: Target, p: Pipeline, snapshot?: string) =>
  b.definition?.id === p.definition && b.repository?.id === p.repositoryId && b.project?.id === p.projectId &&
  b.sourceBranch === branchOf(t) && !!b.sourceVersion && sha.test(b.sourceVersion) && (!snapshot || b.sourceVersion === snapshot) &&
  Number.isSafeInteger(b.id) && b.id > 0 && reasonOf(b.reason) !== "pullRequest";

export function deploymentSucceeded(records: RecordInfo[]) {
  const relevant = records.filter(r => r.type === "Stage" && (r.identifier === featureStage || r.name === featureStage));
  return relevant.length === 1 && relevant[0].state === "completed" && relevant[0].result === "succeeded";
}

export class Online {
  readonly client: AdoClient;
  private readonly siblings = new Map<number, Pipeline[]>();
  constructor(private readonly ctx: Ctx, readonly target: Target) {
    this.client = repoClientAt(ctx, target.root).client;
    if (JSON.stringify(this.client.remote) !== JSON.stringify(target.remote)) fail("The repository origin changed.");
  }
  async definitions(): Promise<Pipeline[]> {
    guardTarget(this.target);
    const c = this.client;
    const r = await c.get(c.repoPath());
    if (!uuid.test(r?.id) || !uuid.test(r.project?.id) || r.name !== this.target.repo || r.project.name.toLowerCase() !== this.target.remote.project.toLowerCase())
      fail("Azure DevOps returned a different project or repository. Check origin.");
    const all = await c.list("build/definitions", { ...repoBuildFilter(r.id), includeAllProperties: true });
    return all.filter(d => d.repository?.id === r.id && d.repository.type === "TfsGit" && d.project?.id === r.project.id &&
      typeof d.process?.yamlFilename === "string" && Number.isSafeInteger(d.id) && d.queueStatus === "enabled").flatMap(d => {
        try {
          const yaml = yamlPath(d.process.yamlFilename.replace(/^\/+/, ""));
          return [{ definition: d.id, ...(Number.isSafeInteger(d.revision) ? { revision: d.revision } : {}),
            name: clean(d.name), yaml, projectId: r.project.id, repositoryId: r.id }];
        } catch { return []; }
      });
  }
  async resolve(id?: number, path = entry): Promise<Pipeline> {
    const candidates = (await this.definitions()).filter(d => d.yaml === path);
    const chosen = id ? candidates.filter(d => d.definition === id) : candidates;
    if (chosen.length !== 1) fail(candidates.length
      ? `Choose the pipeline with --definition ${candidates.map(d => d.definition).join(" or ")}.`
      : `No enabled Azure Repos pipeline for ${path} in ${this.target.repo}. Check definition access and use the authorised online route.`);
    const d = chosen[0];
    this.siblings.set(d.definition, candidates.filter(s => s.definition !== d.definition));
    refuseNeverTouchPipeline("starts or monitors", d.name, d.definition);
    return d;
  }

  async head(p: Pipeline): Promise<string | undefined> {
    const refs = (await this.client.list(`git/repositories/${p.repositoryId}/refs`, { filter: "heads/" + this.target.branch }))
      .filter(x => x.name === branchOf(this.target));
    if (refs.length > 1 || (refs.length && !sha.test(refs[0].objectId))) fail("Ambiguous remote branch");
    return refs[0]?.objectId;
  }

  async builds(p: Pipeline): Promise<OnlineBuild[]> {
    const all = await this.client.list<OnlineBuild>("build/builds", {
      definitions: p.definition, ...repoBuildFilter(p.repositoryId), branchName: branchOf(this.target), queryOrder: "queueTimeDescending", $top: 50,
    });
    if (all.some(b => b.sourceBranch === branchOf(this.target) && b.definition?.id === p.definition && (!b.project?.id || !b.repository?.id || !b.sourceVersion || !b.status)))
      fail("Incomplete online build information. Check DevOps before deploying.");
    return all.filter(b => matches(b, this.target, p));
  }

  async idle(p: Pipeline) {
    const all = await this.builds(p);
    const active = all.find(b => b.status !== "completed");
    if (active) fail(`Online run #${active.id} is ${active.status}. Wait for the result before starting another run.`);
    for (const other of this.siblings.get(p.definition) ?? []) {
      const competing = (await this.builds(other)).find(b => b.status !== "completed");
      if (competing) fail(`Run #${competing.id} uses the same YAML in pipeline #${other.definition}. Wait for its result.`);
    }
    return all;
  }

  async timeline(id: number): Promise<RecordInfo[]> {
    const timeline = await this.client.get(`build/builds/${id}/timeline`);
    if (!Array.isArray(timeline.records)) fail(`Incomplete timeline for CD #${id}`);
    return timeline.records;
  }

  async start(p: Pipeline, commit: string, beforeQueue?: (after: number) => void, run?: Run) {
    refuseNeverTouchPipeline("starts", p.name, p.definition);
    await (await import("../tfGuard.js")).guardTfPipeline(this.ctx, this.client, this.target.root,
      { id: p.definition, name: p.name }, { what: "gestart", params: !!run?.overrides });
    if (await this.head(p) !== commit) fail("Remote branch and requested commit differ. Select the exact published revision before queueing.");
    const builds = await this.idle(p);
    const repositories = run?.overrides ? queueRefs(run.refs ?? [], run.overrides) : { self: { refName: branchOf(this.target), version: commit } };
    if (repositories.self?.refName !== branchOf(this.target) || repositories.self.version !== commit)
      fail("The selected source branch or commit changed. Preview again.");
    beforeQueue?.(Math.max(0, ...builds.map(b => b.id)));
    const result = await this.client.post(`pipelines/${p.definition}/runs`, { resources: { repositories } });
    if (!Number.isSafeInteger(result.id) || result.id <= 0) fail("The queue request was sent but no run ID was returned. Check DevOps before any retry.");
    return result.id as number;
  }

  async cancel(p: Pipeline, id: number, commit: string) {
    refuseNeverTouchPipeline("cancels", p.name, p.definition);
    const b = await this.client.get(`build/builds/${id}`);
    if (b.id !== id || !matches(b, this.target, p, commit)) fail("The online build is not the selected deployment.");
    if (b.status !== "completed" && b.status !== "cancelling") await this.client.patch(`build/builds/${id}`, { status: "cancelling" });
  }

  async observed(run: Run) {
    const id = run.buildId!;
    const p = run.pipeline!;
    const actual = await this.client.get(`pipelines/${p.definition}/runs/${id}`);
    if (actual.id !== id || actual.pipeline?.id !== p.definition) fail("Unverified pipeline resource report.");
    const repositories = actual.resources?.repositories;
    for (const ref of run.refs ?? []) {
      const row = repositories && Object.hasOwn(repositories, ref.alias) && repositories[ref.alias];
      if (!row || typeof row.refName !== "string" || !sha.test(row.version) || /^0+$/.test(row.version)) {
        run.notes.push(`Azure did not report a branch and commit for ${ref.alias}.`);
        if (run.overrides && Object.hasOwn(run.overrides, ref.alias)) fail(`Cannot verify the temporary branch for ${ref.alias}.`);
        continue;
      }
      ref.actual = clean(row.refName.replace(/^refs\/heads\//, ""));
      ref.actualCommit = row.version;
      if (ref.selected !== ref.actual || ref.commit && ref.commit !== ref.actualCommit) {
        run.notes.push(`Azure resolved ${ref.alias} to a different revision. Check the actual branch and commit.`);
        if (ref.alias === "self" || run.overrides && Object.hasOwn(run.overrides, ref.alias))
          fail(`The actual ${ref.alias} branch or commit differs from the selection.`);
      }
    }
  }
}

function statusOf(r: RecordInfo): Step["status"] {
  const state = recState(r);
  if (state === "partiallySucceeded") return "partial";
  if (state === "canceled") return "cancelled";
  if (state === "cancelling" || state === "queued") return "pending";
  return state;
}
export function timelineSteps(records: RecordInfo[], yaml = entry): Step[] {
  const byId = new Map(records.map(r => [r.id, r]));
  const order = (x: RecordInfo) => {
    const keys = [x.order ?? 0];
    let parent = x.parentId && byId.get(x.parentId);
    while (parent && keys.length < 10) {
      keys.unshift(parent.order ?? 0);
      parent = parent.parentId && byId.get(parent.parentId);
    }
    return keys.map(k => String(k).padStart(6, "0")).join(".");
  };
  const tasks = records.filter(r => r.type === "Task");
  return (tasks.length ? tasks : records.filter(r => r.type === "Job")).sort((a, b) => order(a).localeCompare(order(b))).map((r, i) => ({
    index: i + 1, name: clean(r.name), file: yaml, status: statusOf(r), level: "online", logId: r.log?.id, started: r.startTime, finished: r.finishTime,
    reason: clean(r.issues?.find(i => i.type === "error")?.message ?? "") || undefined,
  }));
}

const missingRange = "No verified starting build. Check Azure DevOps and select an exact --build to monitor.";
export function hasBuildRange(run: Pick<Run, "afterBuild">) {
  return run.afterBuild !== undefined && Number.isSafeInteger(run.afterBuild) && run.afterBuild >= 0;
}

export function triggeredBuild(rows: OnlineBuild[], t: Target, p: Pipeline, run: Run) {
  if (!hasBuildRange(run)) fail(missingRange);
  const matchesPush = rows.filter(b => matches(b, t, p, run.snapshot) && b.id > run.afterBuild! &&
    (run.pushed ? reasonOf(b.reason) === "ci" : reasonOf(b.reason) === "manual"));
  if (matchesPush.length > 1) fail(`Several CD runs match. Select --build ${matchesPush.map(b => b.id).join(" or ")}.`);
  return matchesPush[0]?.id;
}

export interface Watch {
  save: () => void;
  log: (line: string, logId?: number) => void;
  stopped: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Prefer a concrete task failure to the agent's exit-code wrapper. Keep the line as data. */
export function taskFailure(line: string) {
  const raw = clean(line).replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s+/, "");
  const text = raw.replace(/^##\[error\]\s*/i, "");
  if (!text || /\b(?:exited with code|exit code|returned non-zero|failed with exit)\b/i.test(text)) return;
  if (/^(?:[\w.]+(?:Error|Exception)|error|fatal)\s*:\s*\S/i.test(text) || /^##\[error\]/i.test(raw)) return text.slice(0, 500);
}

async function tail(client: AdoClient, run: Run, records: RecordInfo[], events: Watch, errors: Map<string, string>) {
  const offsets = run.logOffsets ??= {};
  for (const r of records) {
    const id = r.log?.id;
    if (r.type !== "Task" || !id || !Number.isSafeInteger(id) || offsets[id] === -1) continue;
    try {
      const start = offsets[id] || 0;
      const text = await client.getText(`build/builds/${run.buildId}/logs/${id}`, { startLine: start });
      const lines = text.split(/\r?\n/);
      if (!lines.at(-1)) lines.pop();
      if (lines.length) events.log(`#${run.buildId} ${r.name}`, id);
      for (const line of lines) {
        events.log(line, id);
        const cause = !errors.has(r.id) && taskFailure(line);
        if (cause) errors.set(r.id, cause);
      }
      offsets[id] = r.state === "completed" ? -1 : start + lines.length;
    } catch (e) {
      // Logs can lag the timeline. Keep the cursor and retry on the next active poll.
      if (r.state === "completed") events.log(`Log ${id} unavailable: ${problem(e)}`, id);
    }
    if (events.stopped()) return;
  }
}

/** A push and a resumed monitor perform only GETs. Lost queue responses can never cause another POST. */
export async function follow(api: Online, run: Run, events: Watch) {
  const now = events.now ?? Date.now;
  const sleep = events.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const p = run.pipeline!;
  const started = now();
  const causes = new Map<string, string>();
  const permit = "Waiting for resource authorization in Azure DevOps. Open the run to check the requested permission.";
  let errors = 0;
  let delay = 1200;
  run.state = "waiting";
  events.save();
  if (!run.monitor && !run.buildId && !run.attemptedQueue && !events.stopped()) {
    try {
      run.buildId = await api.start(p, run.snapshot, after => {
        if (events.stopped()) fail("Stopped before queueing.");
        run.afterBuild = after;
        run.attemptedQueue = true;
        events.save();
      }, run);
    }
    catch (e) {
      run.state = run.attemptedQueue ? "unknown" : events.stopped() ? "stopped" : "failed";
      run.error = (run.attemptedQueue ? "Queue not confirmed. Check DevOps before retrying. " : "No build queued. ") + problem(e);
      return;
    }
  }
  if (!run.buildId && !hasBuildRange(run) && !events.stopped()) {
    run.state = "unknown";
    run.error = missingRange;
    return;
  }
  while (!events.stopped()) {
    if (now() - started > (run.buildId ? 6 * 3600_000 : 5 * 60_000)) {
      run.state = "unknown";
      run.error = run.buildId ? "Monitoring timed out. Check DevOps and resume this run." : "No matching CD appeared. Check the trigger, push range and skip markers. No additional build was queued.";
      return;
    }
    try {
      if (!run.buildId) run.buildId = triggeredBuild(await api.builds(p), api.target, p, run);
      if (run.buildId) {
        const id = run.buildId;
        run.url = runUrl(api.client, id);
        events.save();
        const build = await api.client.get<OnlineBuild>(`build/builds/${id}`);
        if (build.id !== id || !matches(build, api.target, p, run.snapshot)) fail(`Build #${id} does not match the project, pipeline, branch and commit.`);
        const state = runState(build);
        if (state === "queued") {
          // A run can remain queued before an agent is assigned. Its timeline may not exist yet.
          const records = await api.timeline(id).catch(() => []);
          if (records.some(r => r.type === "Checkpoint.Authorization" && r.state === "inProgress") && !run.notes.includes(permit))
            run.notes.push(permit);
        } else {
          run.notes = run.notes.filter(n => n !== permit);
          run.state = "running";
          const timeline = await api.timeline(id);
          await tail(api.client, run, timeline, events, causes);
          for (const r of timeline) {
            const message = causes.get(r.id);
            if (message && r.result === "failed") r.issues = [{ type: "error", message }, ...(r.issues ?? [])];
          }
          run.steps = timelineSteps(timeline, p.yaml);
          run.current = run.steps.find(s => s.status === "running")?.index;
          if (build.status === "completed") {
            run.state = state === "succeeded" && (p.yaml === entry ? deploymentSucceeded(timeline) :
              run.steps.some(s => s.status === "succeeded") && run.steps.every(s => s.status === "succeeded" || s.status === "skipped")) ? "succeeded" :
              state === "canceled" ? "cancelled" : state === "partiallySucceeded" ? "partial" : state === "failed" ? "failed" : "unknown";
            run.partial = run.state === "partial" || run.state === "unknown";
            const failed = run.steps.find(s => s.status === "failed" && s.reason);
            if (run.state !== "succeeded") run.error = (failed && `${failed.name} · ${failed.reason}`) ||
              clean(timeline.flatMap(r => r.issues ?? []).find(i => i.type === "error")?.message || "") ||
              (state === "succeeded" ? "The feature deployment stage was skipped or not verified." : `CD #${id}: ${state}`);
            run.finished = build.finishTime || iso();
            if (run.refs?.length) {
              try { await api.observed(run); }
              catch (e) {
                const reason = problem(e);
                run.notes.push("Could not verify the Azure repository selection. " + reason);
                if (run.state === "succeeded" && (run.overrides || /differs from the selection/.test(reason))) {
                  run.state = "unknown";
                  run.partial = true;
                  run.error = reason;
                }
              }
            }
            return;
          }
        }
      }
      events.save();
      errors = 0;
    } catch (e) {
      const message = problem(e);
      if (++errors >= 5 || /Select --build|does not match|401|403/.test(message)) {
        run.state = "unknown";
        run.error = `Cannot confirm online status. ${message}`;
        return;
      }
      events.log(`Checking again after a read failure: ${message}`);
    }
    await sleep(delay);
    delay = Math.min(errors ? 30_000 : run.state === "running" ? 6000 : 12_000, Math.floor(delay * 1.45));
  }
  run.state = "stopped";
  run.error = "Stopped watching. Check DevOps for the actual result.";
}
