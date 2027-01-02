import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { entry, hash, localTarget, type Run } from "../src/lib/deploy/model.js";
import { newPlan } from "../src/lib/deploy/plan.js";
import { atomic, lastFile, logLine, readRun, runDir, runFile, save } from "../src/lib/deploy/store.js";
import { TEAM_FILE } from "../src/lib/team.js";
import { main } from "../src/router.js";
import { pipeline } from "./deploy-fixtures.js";
import { ADO_URL, ctxFor, tmp, write } from "./helpers.js";

// The router, store and launcher run normally. All process starts stop at this double.
const children = vi.hoisted(() => ({ spawn: vi.fn(), spawnSync: vi.fn() }));
vi.mock("node:child_process", () => children);
const blocked = vi.fn((): never => { throw Error("Unexpected external operation"); });
const head = "a".repeat(40);
const snapshot = "b".repeat(40);
const tree = "c".repeat(40);
const yaml = "trigger: none\nsteps: []\n";

afterEach(() => {
  try { expect(blocked).not.toHaveBeenCalled(); }
  finally {
    children.spawn.mockReset();
    children.spawnSync.mockReset();
    blocked.mockClear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

function world(withEntry = true) {
  vi.stubGlobal("fetch", blocked);
  vi.spyOn(process, "kill").mockImplementation(blocked);
  vi.stubEnv("DPEK_GIT_SIGN_IN_WITH_DPEK_TOKEN", "0");
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_REPLACE_REF_BASE", "GIT_GRAFT_FILE", "GIT_SHALLOW_FILE"])
    vi.stubEnv(key, "");
  const dir = realpathSync(tmp("dpek-deploy-"));
  const { ctx, lines, errs } = ctxFor(dir, blocked);
  ctx.exec = blocked;
  delete ctx.env.DPEK_ADO_PAT;
  ctx.env.HOME = ctx.env.USERPROFILE = ctx.env.DPEK_HOME;
  ctx.env.DPEK_COMMON_ROOTS = dir;
  ctx.env.DPEK_REPEAT_FILE = join(dir, "repeat.json");
  write(dir, ".git/HEAD", "ref: refs/heads/feature/sample\n");
  write(dir, ".git/refs/heads/feature/sample", head + "\n");
  write(dir, ".git/config", `[remote "origin"]\n  url = ${ADO_URL}\n`);
  write(dir, TEAM_FILE, "language: en\n");
  if (withEntry) write(dir, entry, yaml);
  const reads = new Map([
    ["config --get remote.origin.url", ADO_URL],
    ["rev-parse --verify --quiet HEAD", head],
    [`rev-parse --verify --quiet ${snapshot}^{commit}`, snapshot],
    [`rev-parse ${snapshot}^{tree}`, tree],
    [`show ${snapshot}:${entry}`, yaml],
  ]);
  children.spawn.mockImplementation(blocked);
  children.spawnSync.mockImplementation((bin: string, args: string[], opts: { cwd: string }) => {
    const stdout = bin === "git" && opts.cwd === dir ? reads.get(args.join(" ")) : undefined;
    if (stdout === undefined) return blocked();
    return { status: 0, stdout, stderr: "" };
  });
  const t = localTarget(dir);
  function record(extra: Partial<Run> = {}) {
    const id = randomUUID();
    const run: Run = { ...newPlan(t, { head: snapshot, commit: snapshot, tree }), id, key: t.key, head: snapshot, tree,
      started: "2026-11-01T10:00:00Z", user: hash("example"), mode: "local", source: "commit", state: "failed",
      log: join(runDir(dir, id), "output.log"), pipeline, ...extra };
    save(dir, run);
    return run;
  }
  async function deploy(args: string[], refusal?: RegExp) {
    lines.length = errs.length = 0;
    const code = await main(["deploy", ...args, "--json"], ctx);
    expect(code, errs.join("\n") || args.join(" ")).toBe(refusal ? 1 : 0);
    expect(lines).toHaveLength(1);
    const result = JSON.parse(lines[0]);
    if (refusal) {
      expect(result.error).toMatch(refusal);
      expect(result.issue).toBe(result.error);
      expect(errs).toEqual([`dpek: ${result.error}`]);
    } else expect(errs).toEqual([]);
    return result;
  }
  return { dir, t, record, deploy };
}

// Only a retry can reach this double. It has no PID and never enters the worker.
function simulateWorkerStart() {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  children.spawn.mockImplementationOnce(() => {
    queueMicrotask(() => child.emit("spawn"));
    return child;
  });
  return (id: string) => {
    expect(children.spawn).toHaveBeenCalledTimes(1);
    expect(children.spawn.mock.calls[0][1].slice(1)).toEqual(["deploy", "_run", "--id", id]);
    expect(child.unref).toHaveBeenCalledOnce();
  };
}

it("lists this branch newest first and keeps explicit status reads independent of the latest pointer", async () => {
  const { dir, t, record, deploy } = world();
  const old = record();
  const latest = record({ state: "succeeded", started: "2026-11-02T10:00:00Z", snapshot: head, head });
  const foreign = record({ branch: "feature/other" });
  write(runDir(dir, randomUUID()), "run.json", "{");
  atomic(lastFile(t), latest.id);
  logLine(dir, old.id, "earlier");
  logLine(dir, old.id, "last diagnostic");
  expect((await deploy(["history"])).runs.map((r: Run) => r.id)).toEqual([latest.id, old.id]);
  expect(await deploy(["status", "--id", old.id, "--tail", "1"])).toMatchObject({
    snapshot, run: { id: old.id, state: "failed", lines: ["last diagnostic"] },
  });
  await deploy(["status", "--id", foreign.id], /No matching deployment/);
  await deploy(["history", "--id", old.id], /--id does not apply to history/);
  expect(await deploy(["status"])).toMatchObject({ supported: true, snapshot: head, run: { id: latest.id } });
  expect(readRun(t, old.id)).not.toHaveProperty("lines");
});

it("still reports the last run and its tail when the default pipeline has disappeared", async () => {
  const { dir, t, record, deploy } = world(false);
  const run = record();
  atomic(lastFile(t), run.id);
  logLine(dir, run.id, "before");
  logLine(dir, run.id, "after");
  expect(await deploy(["status", "--tail", "1"])).toMatchObject({
    supported: false, issue: expect.stringContaining(entry), run: { id: run.id, lines: ["after"] },
  });
});

it("filters online logs by the selected step's log ID before taking the tail", async () => {
  const { dir, t, record, deploy } = world();
  const run = record({ mode: "online", steps: [
    { index: 1, name: "Check", status: "failed", level: "online", file: entry, logId: 37 },
    { index: 2, name: "Skipped", status: "skipped", level: "online", file: entry },
  ] });
  atomic(lastFile(t), run.id);
  logLine(dir, run.id, "first", 37);
  logLine(dir, run.id, "selected", 37);
  logLine(dir, run.id, "other task", 1);
  expect(await deploy(["logs", "--step", "1", "--tail", "1"])).toEqual({ id: run.id, step: 1, lines: ["selected"] });
  expect(await deploy(["logs", "--step", "2"])).toEqual({ id: run.id, step: 2, lines: [] });
  await deploy(["logs", "--step", "37"], /Unknown deployment step/);
});

it("writes a stop marker only for the chosen monitor and refuses unconfirmed remote cancellation", async () => {
  const { dir, t, record, deploy } = world();
  const monitor = record({ mode: "online", state: "waiting" });
  const latest = record({ state: "running" });
  atomic(lastFile(t), latest.id);
  const marker = (id: string) => existsSync(join(runDir(dir, id), "cancel"));
  await deploy(["cancel", "--id", monitor.id, "--remote"], /No confirmed online build/);
  expect(marker(monitor.id)).toBe(false);
  expect(await deploy(["cancel", "--id", monitor.id])).toMatchObject({
    message: expect.stringMatching(/monitor only/), run: { id: monitor.id, state: "waiting" },
  });
  expect(marker(monitor.id)).toBe(true);
  expect(marker(latest.id)).toBe(false);
  expect(readRun(t)?.id).toBe(latest.id);
});

it("requires confirmation and partial acknowledgement before retrying the original local inputs", async () => {
  const { t, record, deploy } = world();
  const pins = { fingerprint: hash("plan"), dependencies: { support: "d".repeat(40) }, workspaceId: randomUUID(), baseline: "e".repeat(40) };
  const prior = record({ ...pins, state: "partial", effectsStarted: true, partial: true, pushed: true });
  atomic(lastFile(t), prior.id);
  await deploy(["retry"], /--confirm-workspace/);
  const args = ["retry", "--confirm-workspace", t.workspace];
  await deploy(args, /--acknowledge-partial/);
  expect(readRun(t)?.id).toBe(prior.id);
  expect(children.spawn).not.toHaveBeenCalled();
  const started = simulateWorkerStart();
  const { run } = await deploy([...args, "--acknowledge-partial"]);
  started(run.id);
  expect(run.id).not.toBe(prior.id);
  expect(readRun(t)).toMatchObject({ id: run.id, retryOf: prior.id, state: "queued", mode: "local", head: snapshot,
    snapshot, tree, pushed: true, acknowledged: true, expected: pins });
  await deploy(["retry"], /unsuccessful or stopped/);
});

it("resumes a known build with its log and offsets and rejects an unknown starting point", async () => {
  const { dir, t, record, deploy } = world();
  const unknown = record({ mode: "online", state: "unknown" });
  await deploy(["retry", "--id", unknown.id], /no verified starting build/);
  const prior = record({ mode: "online", state: "stopped", buildId: 42, logOffsets: { 37: 1 } });
  logLine(dir, prior.id, "already seen", 37);
  const started = simulateWorkerStart();
  const { run } = await deploy(["retry", "--id", prior.id]);
  started(run.id);
  expect(readRun(t)).toMatchObject({ id: run.id, retryOf: prior.id, mode: "online", monitor: true,
    buildId: 42, definition: pipeline.definition, logOffsets: { 37: 1 }, snapshot });
  expect(await deploy(["logs"])).toEqual({ id: run.id, lines: ["already seen"] });
});

it("drafts a fix from a blocked step without exposing the checkout or changing the selected record", async () => {
  const { dir, t, record, deploy } = world();
  const prior = record({ notes: ["Known solution from validation", "unrelated note"], steps: [
    { index: 2, name: "Validate", file: entry, level: "local", status: "blocked", reason: "Missing input" },
  ] });
  logLine(dir, prior.id, `Check ${t.root} for input`, 2);
  logLine(dir, prior.id, "other output", 1);
  atomic(lastFile(t), record({ state: "succeeded" }).id);
  const file = runFile(dir, prior.id);
  const before = readFileSync(file, "utf8");
  await deploy(["investigate", "--fix"], /Choose an unsuccessful run/);
  const { prompt } = await deploy(["investigate", "--fix", "--id", prior.id]);
  expect(prompt).toContain("Diagnose and fix");
  expect(prompt).toContain("Step 2 · Validate");
  expect(prompt).toContain("> Missing input");
  expect(prompt).toContain("> Known solution from validation");
  expect(prompt).toContain("> Check <repository> for input");
  expect(prompt).toContain("A new deployment requires a separate choice");
  expect(prompt).not.toContain(t.root);
  expect(prompt).not.toMatch(/unrelated note|other output/);
  expect(readFileSync(file, "utf8")).toBe(before);
});
