import { describe, expect, it, vi } from "vitest";
import { ctxFor, fakeFetch } from "./helpers.js";
import { fixture, localRun, pipeline } from "./deploy-fixtures.js";
import { Online, deploymentSucceeded, follow, matches, taskFailure, timelineSteps, triggeredBuild, type OnlineBuild } from "../src/lib/deploy/online.js";
import { entry, type Run } from "../src/lib/deploy/model.js";
import { featureStage } from "../src/lib/deploy/pipeline.js";

function monitor(data: Partial<Run> = {}) {
  const { t } = fixture();
  const run = localRun(t, { mode: "online", source: "commit", ...data });
  const build: OnlineBuild = { id: 8, definition: { id: pipeline.definition, name: pipeline.name }, project: { id: pipeline.projectId },
    repository: { id: pipeline.repositoryId }, sourceBranch: "refs/heads/" + t.branch, sourceVersion: t.head, reason: "individualCI",
    status: "completed", result: "succeeded", finishTime: "2026-03-03T11:00:00Z" };
  const stage = { id: "s", type: "Stage", name: featureStage, state: "completed", result: "succeeded" };
  const task = { id: "a", type: "Task", name: "Send", state: "completed", result: "succeeded", log: { id: 3 } };
  const api = { target: t, client: { remote: t.remote, get: vi.fn(async () => build), getText: vi.fn(async () => "item ready\n") },
    start: vi.fn(async (_pipeline: unknown, _commit: string, before: (n: number) => void) => { before(7); return build.id; }),
    builds: vi.fn(async () => [build]), timeline: vi.fn(async () => [stage, task]) };
  let clock = 0;
  const events = { log: vi.fn(), save: vi.fn(), stopped: vi.fn(() => false), now: () => clock, sleep: vi.fn(async (ms: number) => { clock += ms; }) };
  const watch = () => follow(api as unknown as Online, run, events);
  return { t, run, build, stage, task, api, events, watch };
}

describe("online build identity, queue and logs", () => {
  it("does not confuse builds from different definitions, repositories, projects, refs, commits or policies", () => {
    const { build, run, t } = monitor({ pushed: true, afterBuild: 7 });
    const variations: Partial<OnlineBuild>[] = [{ definition: { id: 99, name: "Other" } }, { repository: { id: "other" } }, { project: { id: "other" } },
      { sourceBranch: "refs/heads/feature/other" }, { sourceVersion: "1".repeat(40) }, { reason: "pullRequest" }, { id: 0 }];
    for (const change of variations) expect(matches({ ...build, ...change }, t, pipeline, run.snapshot)).toBe(false);
    expect(triggeredBuild([{ ...build, id: 7 }, { ...build, reason: "manual" }, { ...build, reason: "schedule" }], t, pipeline, run)).toBeUndefined();
    expect(triggeredBuild([build], t, pipeline, run)).toBe(8);
    expect(() => triggeredBuild([build, { ...build, id: 9, reason: "batchedCI" }], t, pipeline, run)).toThrow(/--build/);
  });
  it("waits for delayed push registration, follows a queued then running job and never double-queues or repeats a line", async () => {
    const { build, run, api, events, task, watch } = monitor({ pushed: true, monitor: true, afterBuild: 0 });
    api.builds.mockResolvedValueOnce([]);
    api.client.get.mockResolvedValueOnce({ ...build, status: "notStarted" }).mockResolvedValueOnce({ ...build, status: "inProgress" });
    api.timeline.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...task, state: "inProgress" }]);
    api.client.getText.mockResolvedValueOnce("first line\r\n").mockResolvedValueOnce("second line\n");
    await watch();
    expect(run.state).toBe("succeeded");
    expect(api.start).not.toHaveBeenCalled();
    expect(events.sleep).toHaveBeenCalledTimes(3);
    expect(api.client.getText).toHaveBeenLastCalledWith("build/builds/8/logs/3", { startLine: 1 });
    expect(events.log.mock.calls.filter(([v]) => v === "first line")).toHaveLength(1);
    expect(run.url).toContain("buildId=8");
    expect(run.logOffsets).toEqual({ 3: -1 });
  });
  it("queues one exact manual revision, makes a lost response uncertain and never resubmits after resuming", async () => {
    const { api, run, build, watch } = monitor();
    build.reason = "manual";
    api.start.mockImplementationOnce(async (_p, _sha, before) => { before(7); throw new Error("network interrupted"); });
    await watch();
    expect(run).toMatchObject({ state: "unknown", attemptedQueue: true, afterBuild: 7 });
    expect(api.start).toHaveBeenCalledWith(pipeline, run.snapshot, expect.any(Function), run);
    run.monitor = true;
    api.builds.mockResolvedValueOnce([{ ...build, id: 7 }]);
    await watch();
    expect(api.start).toHaveBeenCalledTimes(1);
    expect(api.builds).toHaveBeenCalledTimes(2);
    expect(run.state).toBe("succeeded");
  });
  it("never adopts an old manual build after a refusal before the queue request", async () => {
    const { api, run, build, watch } = monitor();
    build.reason = "manual";
    api.start.mockRejectedValueOnce(new Error("Head changed before queueing"));
    await watch();
    expect(run.state).toBe("failed");
    expect(run.attemptedQueue).toBeUndefined();
    expect(run.afterBuild).toBeUndefined();
    run.monitor = true;
    await watch();
    expect(run.buildId).toBeUndefined();
    expect(run.error).toContain("--build");
    expect(api.builds).not.toHaveBeenCalled();
    expect(api.start).toHaveBeenCalledTimes(1);
  });
  it("refuses a previously interrupted monitor without a measured starting point", async () => {
    const { api, run, watch } = monitor({ monitor: true, attemptedQueue: true });
    await watch();
    expect(run.state).toBe("unknown");
    expect(run.error).toContain("--build");
    expect(api.builds).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
  });
  it.each([["canceled", "cancelled"], ["partiallySucceeded", "partial"], ["failed", "failed"], ["succeeded", "unknown"]])(
    "reports %s and a skipped feature stage safely", async (result, expected) => {
      const { api, run, stage, build, watch } = monitor({ buildId: 8 });
      build.result = result;
      api.timeline.mockResolvedValue([{ ...stage, result: "skipped" }]);
      await watch();
      expect(run.state).toBe(expected);
      expect(run.error).toBeTruthy();
      expect(api.start).not.toHaveBeenCalled();
    });
  it("presents the first concrete failure instead of the wrapper, preserving the selected YAML and task", async () => {
    const { api, run, task, build, watch } = monitor({ pipeline: { ...pipeline, yaml: "ci/alternate.yml" } });
    build.result = task.result = "failed";
    api.client.getText.mockResolvedValue("FileNotFoundError: setup.py\n##[error]Bash exited with code '1'.\n");
    await watch();
    expect(run.error).toContain("FileNotFoundError: setup.py");
    expect(run.steps[0].file).toBe("ci/alternate.yml");
    expect(taskFailure("##[error]Bash exited with code '1'.")).toBeUndefined();
    expect(taskFailure("2026-01-01T00:00:00Z ##[error]Broken config")).toBe("Broken config");
  });
  it("distinguishes transient reads, timeout, ambiguity, lost authorization and stopping a monitor", async () => {
    const { api, run, watch, events, build } = monitor({ monitor: true, pushed: true, afterBuild: 0 });
    api.builds.mockResolvedValue([]);
    await watch();
    expect(run.error).toContain("No matching");
    api.builds.mockResolvedValue([build, { ...build, id: 10 }]);
    await watch();
    expect(run.error).toContain("Select --build");
    api.builds.mockRejectedValue(new Error("403"));
    await watch();
    expect(run.error).toContain("403");
    api.builds.mockRejectedValueOnce(new Error("429")).mockResolvedValue([build]);
    await watch();
    expect(run.state).toBe("succeeded");
    events.stopped.mockReturnValue(true);
    await watch();
    expect(run.state).toBe("stopped");
    expect(api.start).not.toHaveBeenCalled();
  });
  it("orders parallel timeline records by stage/job/task and retains non-success statuses", () => {
    const { stage, task } = monitor();
    const records = ["skipped", "succeededWithIssues", "canceled", "failed", "succeeded"]
      .map((result, order) => ({ ...task, result, order, id: "task" + order, parentId: "job" }));
    const rows = timelineSteps([...records.reverse(), { id: "job", type: "Job", parentId: "s", name: "Job" }, stage], entry);
    expect(rows.map(r => r.status)).toEqual(["skipped", "partial", "cancelled", "failed", "succeeded"]);
    expect(deploymentSucceeded([stage, stage])).toBe(false);
    expect(deploymentSucceeded([{ ...stage, result: "succeededWithIssues" }])).toBe(false);
  });
});

describe("explicit Azure DevOps operations", () => {
  function mocked() {
    const { dir, t } = fixture();
    const repo = { name: t.repo, id: pipeline.repositoryId, type: "TfsGit", project: { name: t.remote.project, id: pipeline.projectId } };
    const definition = { id: pipeline.definition, name: "Example", queueStatus: "enabled", project: repo.project, repository: repo, process: { yamlFilename: "/" + entry } };
    const definitions = [definition];
    const builds: OnlineBuild[] = [];
    const refs = [{ name: "refs/heads/" + t.branch, objectId: t.head }];
    const api = fakeFetch([
      { match: /git\/repositories\/test-repo\?/, respond: () => ({ body: repo }) },
      { match: /build\/definitions\?/, respond: () => ({ body: { value: definitions } }) },
      { match: /\/refs\?/, respond: () => ({ body: { value: refs } }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: builds } }) },
      { match: /build\/builds\/8\?/, respond: () => ({ body: builds[0] }) },
      { method: "POST", match: /pipelines\/2\/runs\?/, respond: () => ({ body: { id: 8 } }) },
      { method: "PATCH", match: /build\/builds\/8\?/, respond: () => ({ body: { status: "cancelling" } }) },
    ]);
    const { ctx } = ctxFor(dir, api.fn);
    ctx.env.DPEK_ADO_CACHE = "0";
    const online = new Online(ctx, t);
    return { online, calls: api.calls, repo, t, definitions, builds, refs, definition };
  }
  it("chooses one exact definition, rejects wrong-project definitions and queues the branch and commit together", async () => {
    const { definitions, definition, online, t, calls, refs, builds, repo } = mocked();
    definitions.push({ ...definition, id: 7 }, { ...definition, id: 9, project: { ...definition.project, id: "other" } });
    await expect(online.resolve()).rejects.toThrow(/2 or 7/);
    await expect(online.resolve(9)).rejects.toThrow();
    const p = await online.resolve(2);
    expect(p.yaml).toEqual(entry);
    builds.push({ id: 5, repository: repo, project: repo.project, definition: definitions[1], sourceBranch: "refs/heads/" + t.branch, sourceVersion: t.head, status: "inProgress" });
    await expect(online.start(p, t.head)).rejects.toThrow("same YAML");
    builds[0].status = "completed";
    await expect(online.start(p, t.head)).resolves.toBe(8);
    expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual([
      { resources: { repositories: { self: { refName: "refs/heads/" + t.branch, version: t.head } } } },
    ]);
    refs[0].objectId = "1".repeat(40);
    await expect(online.start(p, t.head)).rejects.toThrow(/differ/);
    expect(calls.filter(c => c.method === "POST")).toHaveLength(1);
  });
  it("blocks active or incomplete CD information and cancels only a verified exact build on explicit request", async () => {
    const { online, t, calls, builds, repo, definition } = mocked();
    const p = await online.resolve();
    builds.push({ id: 8, repository: repo, project: repo.project, definition, sourceBranch: "refs/heads/" + t.branch,
      sourceVersion: t.head, status: "inProgress" });
    await expect(online.idle(p)).rejects.toThrow(/#8/);
    await expect(online.cancel(p, 8, "2".repeat(40))).rejects.toThrow(/not the selected/);
    await online.cancel(p, 8, t.head);
    expect(calls.filter(c => c.method === "PATCH").map(c => c.body)).toEqual([{ status: "cancelling" }]);
    delete builds[0].sourceVersion;
    await expect(online.idle(p)).rejects.toThrow(/Incomplete/);
  });
});
