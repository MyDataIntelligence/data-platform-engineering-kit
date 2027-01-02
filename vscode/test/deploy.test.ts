import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CliError } from "../src/cli";
import { BarLoader } from "../src/data";
import {
  buildUrl, deployBadge, deployError, deployItem, deployPlan, deployRead, deployStatus, display, impactCount, inProgress, snapshotFile,
  pipelineChoices, runSummary, startArgs, stepTime, supportDraft, type DeployPlan, type DeployRun, type DeployStatus,
} from "../src/deployModel";
import { DeployWatch, watchDeploySignal } from "../src/deployWatch";
import { renderBody, renderError, renderPage } from "../src/html";
import { Scrubber } from "../src/perf/scrub";

const target = { supported: true, repo: "example", branch: "feature/one", workspace: "Example one", snapshot: "a".repeat(40) };
const step = { index: 1, name: "Check input", file: "check.yaml", level: "read", status: "running" };
const plan: DeployPlan = { ...target, issues: [], changes: ["input.yml"], steps: [step], notes: [] };
const run: DeployRun = { ...target, id: "run-1", mode: "local", source: "worktree", current: 1, state: "running", started: "2027-01-01T10:01:00Z", steps: [step] };
const status: DeployStatus = { ...target, run };
const finished: DeployStatus = { ...target, run: { ...run, state: "succeeded", finished: "2027-01-01T10:03:03Z" } };
const json = (d: unknown) => JSON.stringify(d);

describe("Deployment controls", () => {
  it("uses the combined bar read, escapes text, preserves keyboard controls and keeps the button on a service error", async () => {
    const bad = { ...target, issue: '"><script>$(rocket) token=secret1' };
    const cmd = vi.fn(async () => json({ status: target, events: [], deploy: bad }));
    const loader = new BarLoader(cmd, { cwd: "one", combined: true, fabric: false, fabricTtlMs: 2000 });
    const data = await loader.load();
    expect(cmd.mock.calls).toEqual([[["bar", "--json"], "one"]]);
    const badge = deployBadge(loader.deploy);
    const html = renderBody(data, Date.now(), badge);
    expect(html).toContain('data-id="deploy"');
    expect(html).toContain("aria-live");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toMatch(/<script>|\$\(rocket\)|secret1/);
    const page = renderPage(html, "123", "source", "font.css");
    expect(page).toContain("script-src 'nonce-123'");
    expect(page).toContain("keydown");
    expect(renderError(new CliError("failed", "service unavailable"), undefined, badge)).toContain('data-id="deploy"');
    cmd.mockResolvedValueOnce(json({ status: { error: "service unavailable" }, deploy: status }));
    await expect(loader.load()).rejects.toThrow("unavailable");
    expect(loader.deploy).toEqual(status);
    for (const deploy of [undefined, { ...status, branch: "feature/different" }, { ...target, run: 999 }]) {
      cmd.mockResolvedValueOnce(json({ status: target, events: [], deploy }));
      expect((await loader.load()).branch).toBe(target.branch);
      expect(loader.deploy).toBeUndefined();
    }
  });

  it("keeps running, partial, pushed, online and validation states distinct", () => {
    expect(deployBadge({ ...target, supported: false })).toBeUndefined();
    expect(deployBadge(target)?.label).toBe("Deploy");
    expect(deployBadge({ ...target, yaml: "deployment.yml" })?.title).toContain("deployment.yml");
    expect(deployBadge(status)).toMatchObject({ label: "Deploy · 1/1", tone: "run" });
    const badge = deployBadge({ ...target, run: { ...run, state: "partial", pushed: true } })!;
    expect(badge.title).toContain("Push succeeded. Deployment failed.");
    expect(deployItem(badge)).toMatchObject({ command: "dpek.deploy", tone: "bad" });
    expect(deployBadge({ ...target, run: { ...run, mode: "online", state: "queued" } })?.label).toBe("Online · queued");
    expect(deployBadge({ ...target, run: { ...run, mode: "validate", state: "succeeded" } })?.label).toBe("Validate · succeeded");
    expect(deployBadge({ ...target, run: { ...run, state: "unknown" } })?.tone).toBe("warn");
    expect(stepTime(finished.run!)).toBe("2m 3s");
    expect(stepTime({ started: "invalid" })).toBe("");
    expect(inProgress({ ...run, finished: run.started })).toBe(false);
  });

  it("separates local CI success from online checks and keeps the remaining work visible", () => {
    const ci: DeployRun = { ...finished.run!, mode: "validate", kind: "ci", targetBranch: "main", remaining: ["PR policy", "Hosted integration tests", "PR policy"] };
    const badge = deployBadge({ ...target, supported: false, run: ci })!;
    expect(badge).toMatchObject({ label: "Local CI · passed", tone: "warn", icon: "warning" });
    expect(badge.title).toContain("main");
    expect(badge.title).toContain("Hosted integration tests");
    expect(badge.details?.join(" ")).toContain("2 online checks remain");
    expect(runSummary(ci)).toMatch(/Local CI.*2 online checks remain/);
    expect(deployBadge({ ...target, run: { ...ci, mode: "online", remaining: [] } })).toMatchObject({ label: "Online CI · succeeded", tone: "ok" });
    expect(deployBadge({ ...target, run: { ...ci, state: "failed" } })).toMatchObject({ label: "Local CI · failed", tone: "bad" });
    expect(() => startArgs({ ...plan, kind: "ci" }, false)).toThrow();
    expect(() => startArgs({ ...plan, kind: "template" }, true)).toThrow();
  });

  it("rejects malformed CI metadata before displaying pipeline actions", () => {
    for (const other of [{ kind: "unknown" }, { remaining: {} }, { remaining: [false] }, { targetBranch: 4 }]) {
      expect(() => deployPlan({ ...plan, ...other })).toThrow();
      expect(() => deployStatus({ ...target, run: { ...run, ...other } })).toThrow();
    }
    for (const kinds of [[], false, { "test.yaml": "bad" }]) expect(() => pipelineChoices({ files: ["test.yaml"], pipelines: [], kinds })).toThrow();
  });

  it("places the failing step and cause before compact metadata and keeps full IDs in the tooltip", () => {
    const id = "b159722b-7cae-4be6-bde7-30eeca9cdf40";
    const baseline = "f".repeat(40);
    const badge = deployBadge({ ...target, run: { ...run, id, baseline, state: "failed", error: "Unexpected value" } })!;
    const html = renderError(new CliError("failed", "unavailable"), undefined, badge);
    const body = html.split('aria-live="polite"')[1];
    expect(html.indexOf('data-id="deploy"')).toBeLessThan(html.indexOf('data-id="reposet"'));
    expect(body).toContain(step.name);
    expect(body).toContain("Unexpected value");
    expect(body).toContain(id.slice(0, 8));
    expect(body.indexOf("Unexpected value")).toBeLessThan(body.indexOf(id.slice(0, 8)));
    expect(body).not.toContain(id);
    expect(body).not.toContain(baseline);
    expect(badge.title).toContain(id);
    expect(badge.title).toContain(baseline);
  });

  it("refuses a partial preview or a mismatched target or run", () => {
    for (const other of [{ branch: "feature/two" }, { repo: "second" }, { workspace: "other" }, { id: "../x" }, { steps: [{}] }, { pipeline: { name: "Publish", definition: 1, yaml: {} } }]) {
      expect(() => deployStatus({ ...target, run: { ...run, ...other } })).toThrow("Cannot identify");
    }
    expect(() => deployPlan(target)).toThrow("Incomplete");
    expect(startArgs(deployPlan(plan), false)).toEqual(["--confirm-workspace", target.workspace, "--expect-snapshot", target.snapshot]);
    expect(startArgs(plan, true)).toEqual(["--remote", "--expect-snapshot", target.snapshot]);
    for (const invalid of [{ issues: ["blocked"] }, { snapshot: "abc" }, { workspace: "" }, { workspace: "one\nTwo" }, { workspace: "$(rocket)" }, { supported: false }]) {
      expect(() => startArgs({ ...plan, ...invalid }, false)).toThrow();
    }
  });

  it("counts the chosen file or directory in the complete plan, including renames and parent changes", () => {
    const changes = ["file.yml", "M jobs/input one.yml", "A jobs/helpers/check (parent)", "R100\told\tjobs/new", "D jobs-old/other"];
    expect(impactCount(changes, "jobs")).toBe(3);
    expect(impactCount(changes, "jobs/input one.yml")).toBe(1);
    expect(impactCount(changes, "old")).toBe(1);
    expect(impactCount(changes, "missing")).toBe(0);
    expect(impactCount(changes, "")).toBe(changes.length);
  });

  it("accepts only the matched Azure DevOps link, with no fragments, credentials or other parameters", () => {
    const url = "https://dev.azure.com/org/proj/_build/results?buildId=9";
    expect(buildUrl({ ...run, buildId: 9, url: url + "&sig=hidden#x" })).toBe(url);
    for (const bad of [url + "0", url.replace("https:", "http:"), url.replace("dev.azure.com", "dev.azure.com.example"), url.replace("//dev", "//person@dev"), "command:other", "file:///tmp/x"]) {
      expect(buildUrl({ ...run, buildId: 9, url: bad })).toBeUndefined();
    }
  });

  it("uses only real files inside the selected run and refuses redirected snapshots", async () => {
    const dir = mkdtempSync(join(tmpdir(), "deploy test "));
    const root = join(dir, "dpek", "deploy");
    const tree = join(root, "runs", run.id, "s");
    mkdirSync(tree, { recursive: true });
    const file = join(tree, "check.yaml");
    writeFileSync(file, "safe\n");
    expect(await snapshotFile(root, run.id, file)).toBe(realpathSync.native(file));
    for (const bad of ["check.yaml", tree, join(tree, "missing"), join(dir, "check.yaml")]) {
      expect(await snapshotFile(root, run.id, bad)).toBeUndefined();
    }
    expect(await snapshotFile(root, "other", file)).toBeUndefined();
    const redirected = join(root, "runs", "other");
    symlinkSync(tree, redirected, process.platform === "win32" ? "junction" : "dir");
    expect(await snapshotFile(root, "other", join(redirected, "check.yaml"))).toBeUndefined();
  });

  it("scrubs errors, performance flags and chat input, including terminal control characters", async () => {
    const secret = "Authorization: Bearer abcD12345678";
    const prompt = supportDraft("Check line 2\n" + secret + "\r\npassword: hidden\n\u001b[0mSecond\u2028line");
    expect(prompt).toContain("Check line 2");
    expect(prompt).not.toMatch(/abcD|hidden|[\r\n\u001b\u2028]/);
    const long = supportDraft("Review input.\n" + "log ".repeat(1200) + "\nNever push or deploy.");
    expect(long.length).toBeLessThanOrEqual(4000);
    expect(long.startsWith("Review input.")).toBe(true);
    expect(long.endsWith("Never push or deploy.")).toBe(true);
    expect(display("https://name:pass@example.org/run?sig=x")).toBe("https://example.org/run");
    expect(new Scrubber().args(["--subject", "private", "--confirm-workspace=private"])).toEqual(["--subject", "<text>", "--confirm-workspace=<text>"]);
    expect(deployError(new CliError("failed", "dpek: unknown command 'deploy'"))).toContain("1.8.0");
    expect(deployError(new CliError("timeout", "private"))).toContain("history");
    expect(deployError(new Error(json({ error: "failure token=private" })))).not.toContain("private");
    await expect(deployRead(async () => "not json", "one", ["status"])).rejects.toThrow("did not print JSON");
    await expect(deployRead(async () => json({ error: "bad input" }), "one", ["status"])).rejects.toThrow("bad input");
  });
});

describe("Deployment refresh", () => {
  afterEach(() => vi.useRealTimers());

  it("observes the first worker when the metadata directory does not exist yet, including atomic replacements", async () => {
    const root = mkdtempSync(join(tmpdir(), "deploy watcher "));
    const dir = join(root, "dpek", "deploy");
    const changed = vi.fn();
    const watcher = watchDeploySignal(dir, changed, 0);
    try {
      expect(existsSync(dir)).toBe(false);
      mkdirSync(dir, { recursive: true });
      for (const state of ["running", "failed", "succeeded"]) {
        changed.mockClear();
        writeFileSync(join(dir, "progress"), state);
        renameSync(join(dir, "progress"), join(dir, "updated"));
        await vi.waitFor(() => expect(changed).toHaveBeenCalled(), { timeout: 5000 });
      }
    } finally { watcher.dispose(); }
  });

  function setup() {
    vi.useFakeTimers();
    const visible = { focused: true, visible: true, details: false, logId: undefined as string | undefined };
    const runner = vi.fn(async (_args: string[], _cwd: string) => json(plan));
    const publish = vi.fn();
    const watch = new DeployWatch(() => runner, () => visible, publish);
    watch.bind("one");
    return { watch, visible, runner, publish };
  }

  it("coalesces repeated focus, does a single lightweight check and never polls idle workspaces", async () => {
    const { watch, runner } = setup();
    watch.accept("one", target);
    for (let i = 0; i < 10; i++) watch.visibilityChanged();
    await vi.advanceTimersByTimeAsync(1499);
    expect(runner).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(runner.mock.calls).toEqual([[["deploy", "inspect", "--json"], "one"]]);
    watch.visibilityChanged();
    await vi.advanceTimersByTimeAsync(1600);
    expect(runner).toHaveBeenCalledTimes(2);
    watch.bind();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refreshes from a worker signal only when focused and visible, tails a visible log and stops on completion", async () => {
    const { watch, runner, visible } = setup();
    visible.focused = false;
    watch.accept("one", status);
    runner.mockResolvedValue(json(status));
    for (let i = 0; i < 10; i++) watch.changed();
    await vi.advanceTimersByTimeAsync(90_000);
    visible.focused = true;
    visible.visible = false;
    watch.visibilityChanged();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(runner).not.toHaveBeenCalled();
    visible.visible = true;
    watch.visibilityChanged();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runner.mock.calls).toEqual([[["deploy", "status", "--json"], "one"]]);
    visible.details = true;
    visible.logId = run.id;
    watch.visibilityChanged();
    runner.mockResolvedValueOnce(json(finished)).mockResolvedValue(json(plan));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runner.mock.calls.slice(1)).toEqual([
      [["deploy", "status", "--id", run.id, "--tail", "300", "--json"], "one"],
      [["deploy", "inspect", "--json"], "one"],
    ]);
    watch.accept("one", status, true);
    expect(watch.status?.run?.state).toBe("succeeded");
  });

  it("follows an active alternative without inspecting a missing default pipeline", async () => {
    const { watch, runner, visible } = setup();
    visible.details = true;
    runner.mockResolvedValue(json({ ...finished, supported: false }));
    watch.accept("one", { ...status, supported: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runner.mock.calls).toEqual([[["deploy", "status", "--json"], "one"]]);
    expect(watch.status?.run?.state).toBe("succeeded");
  });

  it("discards late answers after an editor switch and backs off after a slow process", async () => {
    const { watch, runner, visible } = setup();
    visible.details = true;
    let answer!: (s: string) => void;
    runner.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; })).mockResolvedValue(json(status));
    watch.accept("one", status);
    await vi.advanceTimersByTimeAsync(7000);
    answer(json(status));
    await vi.advanceTimersByTimeAsync(1);
    watch.changed();
    await vi.advanceTimersByTimeAsync(19_900);
    expect(runner).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(runner).toHaveBeenCalledTimes(2);
    runner.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    await vi.advanceTimersByTimeAsync(5000);
    watch.bind("two");
    answer(json(status));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(watch.status).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
