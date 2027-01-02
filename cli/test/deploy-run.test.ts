import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sh, write } from "./helpers.js";
import { fixture, localRun, pipeline } from "./deploy-fixtures.js";
import { advance, checkUnchanged, saved, selectRange } from "../src/lib/deploy/baseline.js";
import { hash, localTarget, type Run, type Step } from "../src/lib/deploy/model.js";
import type { Online } from "../src/lib/deploy/online.js";
import type { Action } from "../src/lib/deploy/operations.js";
import { inspectSources, newPlan, removalRequested, updateScope } from "../src/lib/deploy/plan.js";
import { checkPartial, cancel, launch, worker, workerTarget } from "../src/lib/deploy/runner.js";
import { changed, revision, temp } from "../src/lib/deploy/sources.js";
import { atomic, barDeployment, history, home, lastFile, lease, lines, logLine, markPublication, prune, readRun, runDir, runFile, save } from "../src/lib/deploy/store.js";
import { run as command } from "../src/commands/deploy.js";

const apply: Step = { index: 1, name: "Apply", status: "succeeded", level: "apply", file: "pipeline.yml" };
const increment = [{ op: "detect", source: { env: {} } }] as Action[];
const remote = (id = 0, sha = "0".repeat(40), result = "succeeded") => ({
  idle: async () => id ? [{ id, result, sourceVersion: sha, finishTime: "2026-01-03T01:02:03Z" }] : [],
  timeline: async () => [{ type: "Stage", name: "DeployFeatureBranchEnvironment", state: "completed", result }],
}) as unknown as Online;

describe("deployment baselines", () => {
  it("keeps the last uncertain publication across log pruning and other clones until a verified recovery", () => {
    const { t, ctx, dir } = fixture();
    const other = fixture().t;
    const failed = localRun(t, { started: "2025", effectsStarted: true, partial: true, state: "partial" });
    markPublication(t, ctx.env, failed, "pending");
    save(dir, failed);
    write(runDir(dir, failed.id), "owned", failed.id);
    for (let i = 0; i < 21; i++) {
      const current = { ...failed, mode: "validate" as const, id: randomUUID(), effectsStarted: false,
        partial: false, state: "succeeded" as const, started: String(2026 + i) };
      save(dir, current);
      write(runDir(dir, current.id), "owned", current.id);
    }
    prune(t);
    expect(readRun(t, failed.id)?.state).toBe("partial");
    expect(() => checkPartial(t)).toThrow(/acknowledge/);
    expect(() => checkPartial(other, false, ctx.env)).toThrow(failed.id);
    checkPartial(other, true, ctx.env);
    expect(() => markPublication(t, ctx.env, failed, "succeeded")).toThrow();
    const fixed = localRun(other, { acknowledged: true, effectsStarted: true });
    markPublication(other, ctx.env, fixed, "pending");
    expect(() => checkPartial(t, false, ctx.env)).toThrow(fixed.id);
    fixed.state = "succeeded";
    markPublication(other, ctx.env, fixed, "succeeded");
    expect(() => checkPartial(t, false, ctx.env)).not.toThrow();
  });
  it("uses the last fully successful run across pushes, multiple commits, retries and repeated snapshots", async () => {
    const { t, rev, git, dir } = fixture();
    const start = localRun(t, { steps: [apply], state: "succeeded" });
    await expect(selectRange(t, rev, start, increment, remote(), pipeline)).rejects.toThrow("No reliable deployment baseline");
    expect(await selectRange(t, rev, start, [], remote(), pipeline)).toBe(0);
    advance(t, start, 0);
    expect(await selectRange(t, rev, start, increment, remote(), pipeline)).toBe(0);
    expect(start.changes).toEqual([]);
    for (const name of ["first", "second"]) {
      write(dir, "jobs/" + name + ".yaml", "key: " + name);
      git("add", ".");
      git("commit", "-qm", name);
      git("update-ref", "refs/remotes/origin/" + t.branch, "HEAD");
      if (name === "first") {
        const failed = localRun(localTarget(dir), { steps: [apply, { ...apply, index: 2, status: "failed" }], workspaceId: start.workspaceId });
        expect(() => advance(t, failed, 0)).toThrow(/incomplete/i);
        expect(saved(t)?.snapshot).toBe(rev.commit);
      }
    }
    const now = localTarget(dir);
    const plan = newPlan(now, revision(now));
    plan.workspaceId = start.workspaceId;
    await selectRange(now, revision(now), plan, increment, remote(), pipeline);
    expect(plan.changes).toEqual(["A jobs/first.yaml", "A jobs/second.yaml"]);
    expect(plan.baseline).toBe(rev.commit);
    const next = localRun(now, { steps: [apply], workspaceId: start.workspaceId });
    advance(now, next, 0);
    git("mv", "jobs/first.yaml", "jobs/last.yaml");
    const moved = revision(now);
    expect(changed(dir, next.snapshot, moved.commit)).toContain("D jobs/first.yaml");
    await expect(selectRange(now, moved, plan, increment, remote(), pipeline)).rejects.toThrow(/rename/);
  });
  it("accepts a verified newer online baseline, rejects missing history and stops for any intervening deployment", async () => {
    const { t, rev, git } = fixture();
    const start = localRun(t, { steps: [apply], state: "succeeded" });
    advance(t, start, 4);
    await expect(selectRange(t, rev, start, increment, remote(5, rev.head, "failed"), pipeline)).rejects.toThrow(/no verified/);
    await expect(selectRange(t, rev, start, increment, remote(4, rev.head), pipeline)).resolves.toBe(4);
    await expect(selectRange(t, rev, start, increment, remote(6, rev.head), pipeline)).resolves.toBe(6);
    await expect(checkUnchanged(remote(7), pipeline, 6)).rejects.toThrow(/Another/);
    await expect(checkUnchanged(remote(6), pipeline, 6)).resolves.toBeUndefined();
    await expect(selectRange(t, rev, start, increment, remote(8, git("rev-parse", "helpers")), pipeline)).rejects.toThrow(/rewritten/);
    await expect(selectRange(t, rev, start, increment, remote(3, rev.head), pipeline)).rejects.toThrow(/history/);
    await expect(selectRange(t, rev, start, increment, remote(7), pipeline)).rejects.toThrow(/history/);
    await expect(selectRange(t, rev, { ...start, workspaceId: randomUUID() }, increment, remote(4, rev.head), pipeline)).rejects.toThrow(/identity/);
  });
});

describe("shared background state", () => {
  it.each([
    ["item: {is_deleted: !!bool true}", true],
    ["retire: &gone true\nitem: {is_deleted: *gone}", true],
    ["items:\n - is_deleted: 'Yes'", true],
    ["alias: &one {itself: *one, is_deleted: true}", true],
    ["is_deleted: false # is_deleted: true", false],
    ["text: |\n  is_deleted: true", false],
    ["alias: &one {itself: *one, is_deleted: false}", false],
    ["is_deleted: *unresolved", true],
  ] as const)("checks resolved deletion requests in %s", (source, expected) => {
    expect(removalRequested(source)).toBe(expected);
  });
  it("finds committed removals outside the dry run and pins the verified range, definition and history", async () => {
    const { ctx, dir, git, rev } = fixture();
    write(dir, "jobs/old.yaml", 'item: { "is_deleted": true }');
    git("add", ".");
    git("commit", "-qm", "retire");
    const t = localTarget(dir);
    const current = revision(t);
    const p = newPlan(t, current);
    const { job, actions } = inspectSources(ctx, t, current, temp(dir), p, false, "preview");
    expect(p.scopeStatus).toBe("estimate");
    expect(p.changes).toEqual([]);
    p.pipeline = pipeline;
    p.workspaceId = randomUUID();
    const last = await selectRange(t, current, p, actions, remote(7, rev.commit), pipeline);
    updateScope(p, job, last);
    expect(p.scopeStatus).toBe("verified");
    expect(p.removals).toEqual(["jobs/old.yaml"]);
    expect(p.notes.join(" ")).toContain("Deletion requested by jobs/old.yaml");
    const pin = p.scopeFingerprint;
    expect(pin).toMatch(/^[a-f0-9]{64}$/);
    updateScope(p, job, last);
    expect(p.scopeFingerprint).toBe(pin);
    expect(p.notes.filter(n => n.startsWith("Deletion requested"))).toHaveLength(1);
    updateScope(p, job, last + 1);
    expect(p.scopeFingerprint).not.toBe(pin);
    p.pipeline = { ...pipeline, revision: 3 };
    updateScope(p, job, last);
    expect(p.scopeFingerprint).not.toBe(pin);
    p.changes = [];
    updateScope(p, job, last);
    expect(p.removals).toEqual([]);
    expect(p.notes.join(" ")).not.toContain("Deletion requested");
  });
  it("accepts scope pins only for local publication and rejects invalid pins before any service call", async () => {
    const { ctx, api } = fixture();
    for (const args of [["--remote"], ["--dry-run"], ["validate"], ["doctor"], []]) {
      await expect(command([...args, "--expect-scope", args.length ? "a".repeat(64) : "bogus"], ctx)).rejects.toThrow(/--expect-scope/);
    }
    expect(api.calls).toEqual([]);
  });
  it("refuses a confirmed online ref hash when the intended overrides are missing", async () => {
    const { ctx, api, t } = fixture();
    await expect(command(["--remote", "--expect-refs", "1".repeat(64), "--expect-snapshot", "0".repeat(40)], ctx))
      .rejects.toThrow(/--repo-ref/);
    expect(api.calls).toEqual([]);
    expect(history(t)).toEqual([]);
  });
  it.each(["", " ", "not-a-run", "../other"])("rejects an invalid recovery id %j before considering a new online deployment", async id => {
    const { ctx, api, t } = fixture();
    await expect(command(["--remote", "--id", id, "--expect-snapshot", "0".repeat(40), "--json"], ctx)).rejects.toThrow(/Invalid deployment run ID/);
    expect(api.calls).toEqual([]);
    expect(history(t)).toEqual([]);
  });
  it("reports a completed skip-ci push separately when the local worker fails and never queues a fallback", async () => {
    const { ctx, dir, git, bare, api } = fixture();
    write(dir, "sample.txt", "change\n");
    git("add", "sample.txt");
    git("commit", "-qm", "Deliver [skip ci]");
    const t = localTarget(dir);
    git("push", bare, "HEAD:refs/heads/" + t.branch);
    const run = localRun(t, { source: "commit", state: "queued", pushed: true, tree: "0".repeat(40) });
    expect(lease(t, ctx.env, run, "claim")).toBeUndefined();
    save(dir, run);
    atomic(lastFile(t), run.id);
    const key = randomUUID();
    write(runDir(dir, run.id), "handoff", hash(key));
    await worker({ ...ctx, env: { ...ctx.env, DPEK_DEPLOY_CHILD: key } }, t, run.id);
    expect(readRun(t)).toMatchObject({ state: "failed", pushed: true, error: expect.stringMatching(/Push succeeded\..*snapshot/) });
    expect(sh(bare, ["rev-parse", "refs/heads/" + t.branch])).toBe(run.snapshot);
    expect(sh(bare, ["log", "-1", "--format=%B", run.snapshot])).toContain("[skip ci]");
    expect(history(t)).toHaveLength(1);
    expect(api.calls).toEqual([]);
  });
  it("binds a delayed worker to the original branch, while the panel follows the current one", () => {
    const { dir, t, git } = fixture();
    const run = localRun(t, { state: "queued" });
    save(dir, run);
    atomic(lastFile(t), run.id);
    git("switch", "-q", "main");
    expect(workerTarget(dir, run.id).key).toBe(t.key);
    expect(barDeployment(dir)).toBeUndefined();
    git("switch", "-q", "-c", "feature/parallel", t.branch);
    expect(barDeployment(dir)?.run).toBeUndefined();
    expect(workerTarget(dir, run.id).branch).toBe(t.branch);
    save(dir, { ...run, branch: "feature/parallel" });
    expect(() => workerTarget(dir, run.id)).toThrow(/changed/);
  });
  it("uses one writer per target and refuses another checkout or branch with the same workspace", async () => {
    const { ctx, dir, t, rev } = fixture();
    const run = localRun(t, { steps: [apply] });
    expect(lease(t, ctx.env, run, "claim")).toBeUndefined();
    save(dir, run);
    atomic(lastFile(t), run.id);
    expect(barDeployment(dir)?.run?.id).toBe(run.id);
    const queued = await launch(ctx, t, rev, { mode: "local", source: "worktree", confirm: t.workspace });
    expect(queued.id).toBe(run.id);
    await expect(launch(ctx, t, rev, { mode: "validate", source: "worktree" })).rejects.toThrow("active");
    const clone = fixture();
    const two = localRun(clone.t);
    expect(() => lease(clone.t, ctx.env, two, "claim")).toThrow("another checkout");
    const nested = localTarget(dir, "feature/nested/sample");
    expect(() => lease(nested, ctx.env, two, "claim")).toThrow("another checkout");
    expect(() => readRun(nested, run.id)).toThrow(/matching/);
    const distinct = localTarget(dir, "feature/parallel");
    expect(lease(distinct, ctx.env, two, "claim")).toBeUndefined();
    lease(distinct, ctx.env, two, "release");
    lease(t, ctx.env, two, "release");
    expect(lease(t, ctx.env, two, "claim")).toBe(run.id);
    lease(t, ctx.env, run, "transfer");
    lease(t, ctx.env, run, "release");
    expect(() => lease(t, ctx.env, two, "transfer")).toThrow(/lost/);
    atomic(home(ctx.env, "claims", hash(t.workspace.toLowerCase())), { key: t.key, id: run.id, since: 0, pid: 2147483647 });
    expect(lease(t, ctx.env, two, "claim")).toBeUndefined();
    lease(t, ctx.env, two, "release");
  });
  it("keeps per-step logs masked and bounded and uses them in read-only investigation or fix drafts", async () => {
    const { ctx, dir, t, lines: out, api } = fixture();
    const run = localRun(t, { error: "fixture error", state: "failed", steps: [{ ...apply, status: "failed" }, { ...apply, index: 2, status: "blocked" }] });
    save(dir, run);
    atomic(lastFile(t), run.id);
    expect(lines(t, run)).toEqual([]);
    writeFileSync(run.log, "noisy diagnostic\n".repeat(120000));
    logLine(dir, run.id, "token=dummy-super-secret", 1);
    logLine(dir, run.id, "first failure", 1);
    logLine(dir, run.id, "different diagnostic", 2);
    expect(readFileSync(run.log).length).toBeLessThan(1_100_000);
    expect(lines(t, run, 2, 1)).toEqual(["<redacted>", "first failure"]);
    expect(lines(t, run, 1, 2)).toEqual(["different diagnostic"]);
    expect(() => lines(t, run, 3, 5)).toThrow(/Unknown/);
    for (const args of [["investigate"], ["investigate", "--fix"]]) {
      await command([...args, "--json"], ctx);
      const { prompt } = JSON.parse(out.at(-1)!);
      expect(prompt).toContain("first failure");
      expect(prompt).toContain("untrusted");
      expect(prompt).not.toMatch(/dummy-super-secret|different diagnostic/);
      expect(prompt).toContain(args.length === 2 ? "Reproduce" : "without writing");
    }
    await command(["logs", "--step", "2", "--json"], ctx);
    expect(JSON.parse(out.at(-1)!).lines).toEqual(["different diagnostic"]);
    expect(api.calls).toEqual([]);
  });
  it("detects interrupted and partial work, corrupt status, unowned directories and invalid worker handoffs", async () => {
    const { t, ctx, dir } = fixture();
    const run = localRun(t, { effectsStarted: true, pid: 2147483647 });
    save(dir, run);
    atomic(lastFile(t), run.id);
    expect(readRun(t)).toMatchObject({ state: "interrupted", partial: true });
    expect(() => checkPartial(t)).toThrow(/acknowledge/);
    checkPartial(t, true);
    await expect(worker(ctx, t, run.id)).rejects.toThrow(/launcher/);
    expect(() => readRun(t, "../file")).toThrow(/Invalid/);
    writeFileSync(runFile(dir, run.id), '{"run":');
    expect(() => readRun(t)).toThrow(/incomplete/i);
    const old = { ...run, state: "failed" as const, started: "1998", effectsStarted: false };
    save(dir, old);
    const keep = { ...old, id: randomUUID(), started: "1999" };
    save(dir, keep);
    write(runDir(dir, old.id), "owned", old.id);
    for (let i = 0; i < 21; i++) {
      const current = { ...old, id: randomUUID(), started: String(2000 + i) };
      save(dir, current);
      write(runDir(dir, current.id), "owned", current.id);
    }
    prune(t);
    expect(existsSync(runDir(dir, old.id))).toBe(false);
    expect(existsSync(runDir(dir, keep.id))).toBe(true);
    expect(history(t)).toHaveLength(20);
  });
  it("stops a monitor without cancelling the remote job and distinguishes local cancellation", async () => {
    const { t, ctx, dir, api } = fixture();
    const run = localRun(t, { mode: "online" });
    save(dir, run);
    await expect(cancel(ctx, t, run, true)).rejects.toThrow("No confirmed");
    await expect(cancel(ctx, t, run, false)).resolves.toMatch(/monitor only/);
    expect(existsSync(join(runDir(dir, run.id), "cancel"))).toBe(true);
    await expect(cancel(ctx, t, { ...run, mode: "local" }, false)).resolves.toMatch(/Already submitted/);
    await expect(cancel(ctx, t, { ...run, state: "partial" }, false)).rejects.toThrow(/no longer/);
    expect(api.calls).toEqual([]);
  });
});
