import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentLine } from "../../plugins/opencode2-sidebar/view.ts";
import { composerParts, overview } from "../../plugins/opencode2-sidebar/summary.ts";
import { deployment } from "../../plugins/opencode2-sidebar/deploy-controller.ts";
import {
  changed, deployActions, deployButton, devOpsLink, display, live, safeSha, safeWorkspace, shownRun, unavailable,
  pipelineInfo, safeYaml, validPlan, validRun, validStatus, type DeployPlan, type DeployRun, type DeployStatus, type DeployView,
} from "../../plugins/opencode2-sidebar/deploy.ts";
import { watched } from "../../plugins/opencode2/lib/watch-command.mjs";

vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>(), stat: vi.fn() }));

const sha = "7".repeat(40);
const dir = resolve("project");
const session = "ses_test";
const target = { supported: true, repo: "demo", branch: "feature/example", workspace: "Fabric demo example", snapshot: sha };
const plan: DeployPlan = {
  ...target, changes: ["edited.yaml"], issues: [], notes: [],
  steps: [{ name: "Validate", index: 1, status: "running", level: "local", file: "pipeline.yaml" }],
};
const run: DeployRun = {
  ...plan, id: "run-1", mode: "local", source: "worktree", current: 1, state: "running", started: "2026-01-01T10:00:00Z",
};
const failed: DeployRun = { ...run, state: "failed", source: "commit", pushed: true };
const online: DeployRun = {
  ...run, mode: "online", source: "commit", buildId: 12, url: "https://dev.azure.com/org/proj/_build/results?buildId=12",
};
const fingerprint = "c".repeat(64);
const unreviewed: DeployPlan = {
  ...plan, yaml: "cicd/cd_pipeline.yaml", reviewRequired: true, fingerprint,
  steps: [{ ...plan.steps[0], status: "pending", script: "scripts/test.py", fingerprint: "e".repeat(64) }],
  issues: ["First use. Run dpek deploy accept --fingerprint " + fingerprint],
  route: ["cicd/cd_pipeline.yaml", "shared/jobs.yaml"], dependencies: { shared: "d".repeat(40) },
  notes: ["Warning: installs dependencies", "Bearer private-value"],
};
const accepted = { ...unreviewed, reviewRequired: undefined, issues: [] };

function panel(initial: DeployStatus = target, restricted = false) {
  let view: DeployView = {};
  const confirm = vi.fn(async (_options: { message: string }) => true);
  const select = vi.fn(async (_options: unknown): Promise<string | undefined> => undefined);
  const prompt = vi.fn(async (): Promise<string | undefined> => undefined);
  const toast = vi.fn();
  const ui = { dialog: { confirm, select, prompt }, toast: { show: toast } } as unknown as Parameters<typeof deployment>[0]["ui"];
  const cli = vi.fn(async (_dir: string, args: string[]): Promise<string | undefined> => JSON.stringify(
    ["--dry-run", "inspect", "doctor"].some(flag => args.includes(flag)) ? plan :
    args[1] === "status" ? initial : { ...target, run }
  ));
  const commit = vi.fn(async () => {});
  const draft = vi.fn(async () => {});
  const link = vi.fn();
  const advice = vi.fn(async () => {});
  const branches = vi.fn(async () => {});
  const refresh = vi.fn();
  const visible = vi.fn(() => true);
  const inspectCode = vi.fn(async (_rows: unknown) => true);
  const host = { ui, cli, visible, commit, draft, link, advice, branches, refresh, inspectCode: restricted ? undefined : inspectCode,
    current: () => true, show: (v: DeployView) => { view = v; } };
  const controller = deployment(host);
  controller.attach(dir, session, target.branch, initial);
  const keys = () => deployActions(view).map(a => a.key);
  const act = (key: string, marker = false) => controller.act(session, key, marker);
  const commands = () => cli.mock.calls.map(([cwd, args]) => {
    expect(cwd).toBe(dir);
    expect(args[0]).toBe("deploy");
    expect(args.at(-1)).toBe("--json");
    return args.slice(1, -1);
  });
  return { ...controller, act, view: () => view, keys, cli, commands, select, confirm, prompt, toast, commit, draft, link, advice, branches, refresh, visible, inspectCode };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("OpenCode deployments", () => {
  it.each(["1", "2", "3"])("offers a local code review before %s and never runs after approval", async key => {
    const p = panel();
    p.cli.mockResolvedValueOnce(JSON.stringify(unreviewed)).mockResolvedValueOnce(JSON.stringify(accepted));
    await p.act(key);
    const body = JSON.stringify(p.inspectCode.mock.calls);
    for (const value of [unreviewed.yaml!, ...unreviewed.route!, "Validate", "scripts/test.py", sha, fingerprint,
      "e".repeat(64), "shared", "d".repeat(40), "Warning: installs dependencies"]) expect(body).toContain(value);
    expect(body).not.toContain("private-value");
    expect(body).not.toContain("dpek deploy accept");
    expect(p.inspectCode.mock.invocationCallOrder[0]).toBeLessThan(p.confirm.mock.invocationCallOrder[0]);
    const message = p.confirm.mock.calls[0][0].message;
    for (const part of ["code", "imports", "pakketten", "rechten", "sandbox", "geen run", fingerprint, sha]) expect(message).toContain(part);
    expect(p.commands()).toEqual([["--dry-run"], ["accept", "--fingerprint", fingerprint, "--expect-snapshot", sha, "--yaml", unreviewed.yaml]]);
    expect(p.view().plan).toEqual(accepted);
    expect(p.view().review).toBe("saved");
    expect(p.view().target?.run).toBeUndefined();
    expect(p.draft).not.toHaveBeenCalled();
    expect(p.commit).not.toHaveBeenCalled();
  });
  it("only requests trust after inspecting and explicitly confirming a current plan", async () => {
    for (const exit of ["dismiss", "deny", "switched", "restricted"]) {
      const p = panel(target, exit === "restricted");
      p.cli.mockResolvedValue(JSON.stringify(unreviewed));
      p.inspectCode.mockResolvedValue(exit !== "dismiss");
      p.confirm.mockImplementation(async () => { if (exit === "switched") p.visible.mockReturnValue(false); return exit !== "deny"; });
      await p.act("2");
      expect(p.commands()).toEqual([["--dry-run"]]);
      expect(p.inspectCode).toHaveBeenCalledTimes(exit === "restricted" ? 0 : 1);
      expect(p.confirm).toHaveBeenCalledTimes(["deny", "switched"].includes(exit) ? 1 : 0);
      if (exit === "restricted") expect(p.view().error).toContain("dpek deploy accept");
      if (exit === "deny" || exit === "dismiss") expect(p.view().review).toBe("declined");
    }
  });
  it("never offers approval for online, diagnosis, malformed, old or blocked plans", async () => {
    for (const patch of [
      { supported: false }, { kind: "template" }, { reviewRequired: undefined }, { reviewRequired: "true" },
      { issues: [...unreviewed.issues, "blocked"] }, { fingerprint: "a".repeat(40) }, { fingerprint: "A".repeat(64) },
      { snapshot: fingerprint }, { targetBranch: "main;%PATH%" }, { yaml: "../bad.yml" }, { steps: [] },
      { overrides: { shared: "unexpected" } }, { dependencies: { shared: "unresolved" } },
    ]) {
      const p = panel();
      p.cli.mockResolvedValue(JSON.stringify({ ...unreviewed, ...patch }));
      await p.act("3");
      expect(p.commands()).toEqual([["--dry-run"]]);
      expect(p.inspectCode).not.toHaveBeenCalled();
      expect(p.confirm).not.toHaveBeenCalled();
    }
    for (const key of ["4", "5"]) {
      const p = panel();
      p.cli.mockResolvedValue(JSON.stringify(unreviewed));
      await p.act(key);
      expect(p.commands()).toHaveLength(1);
      expect(p.inspectCode).not.toHaveBeenCalled();
    }
  });
  it("preserves the alternate YAML and CI target in a review without selecting it permanently", async () => {
    const yaml = "ci/checks.yml";
    const ci = { ...unreviewed, yaml, kind: "ci", targetBranch: "release/2027", remaining: ["Integration tests"] };
    const p = panel();
    p.select.mockResolvedValueOnce(yaml).mockResolvedValueOnce("local-validate");
    p.cli.mockResolvedValueOnce(JSON.stringify({ files: [yaml], pipelines: [], kinds: { [yaml]: "ci" } }))
      .mockResolvedValueOnce(JSON.stringify(ci)).mockResolvedValueOnce(JSON.stringify({ ...ci, reviewRequired: false, issues: [] }));
    await p.act("y");
    expect(p.commands().at(-1)).toEqual(["accept", "--fingerprint", fingerprint, "--expect-snapshot", sha, "--yaml", yaml, "--target-branch", ci.targetBranch]);
    expect(JSON.stringify(p.inspectCode.mock.calls)).toContain("Integration tests");
    expect(p.keys()).not.toContain("3");
    expect(p.keys()).toContain("2");
    expect(p.view().alternate).toBe(yaml);
    p.cli.mockResolvedValueOnce(JSON.stringify({ ...ci, reviewRequired: false, issues: [] }));
    p.confirm.mockResolvedValueOnce(false);
    await p.act("2");
    expect(p.commands().at(-1)).toEqual(["--yaml", yaml, "--dry-run"]);
    expect(p.confirm.mock.calls.at(-1)?.[0].message).toContain(yaml);
    expect(p.keys()).not.toContain("3");
    expect(p.view().review).toBeUndefined();
    await p.act("t");
    expect(p.view().alternate).toBeUndefined();
    expect(p.keys()).toContain("3");
  });
  it("reports CLI rejection and changed acceptance responses without retrying or running", async () => {
    for (const result of [{ error: "Review changed during approval" }, { ...accepted, fingerprint: "b".repeat(64) },
      { ...accepted, snapshot: "6".repeat(40) }, { ...accepted, dependencies: {} }, unreviewed]) {
      const p = panel();
      p.cli.mockResolvedValueOnce(JSON.stringify(unreviewed)).mockResolvedValueOnce(JSON.stringify(result));
      await p.act("2");
      expect(p.commands().map(row => row[0])).toEqual(["--dry-run", "accept"]);
      expect(p.view().error).toBeTruthy();
      expect(p.view().target?.run).toBeUndefined();
    }
  });
  it("keeps Deploy immediately before Stop at each composer width, including with a long deployment label", () => {
    const info = overview({ repo: true }, agentLine({ status: "running", questions: 0, permissions: 0, now: 0 }));
    for (const cols of [29, 34, 36, 38, 40, 42, 44, 46, 48, 50, 70, 72, 76, 80, 90, 100, 150]) {
      for (const label of ["Deploy", "Deploy 12/24", "Online 88/134", "Controle…", "Deploy mislukt", "Online deels uitgevoerd"]) {
        const { status, extra, menu, fresh, transfer, deploy, stop } = composerParts(info, cols, label);
        expect(deploy).toMatch(/^\[.+\]$/);
        expect(deploy).not.toEqual(fresh);
        if (cols >= 42 || label !== "Controle…") expect(deploy).toContain(label.split(" ")[0]);
        expect(stop).toBe(cols < 34 ? "[■]" : "[Stop]");
        if (cols >= 72) expect(deploy).toBe(`[${label}]`);
        const row = [`● ${status}${extra}`, menu, fresh, transfer, deploy, stop].filter(Boolean).join(" ");
        expect(row.length, row).toBeLessThanOrEqual(cols);
      }
    }
  });

  it("leaves monitoring of deployment pushes to their worker while preserving other watches", () => {
    for (const command of [
      "dpek commit --push --deploy online", "dpek commit --deploy=local --push",
      "dpek commit --push --deploy cancel", 'dpek commit --push --deploy local --confirm-workspace "Demo"',
    ]) expect(watched(command), command).toBeUndefined();
    expect(watched("dpek commit --subject '--deploy' --push")).toBe("dpek commit --push");
    expect(watched("dpek commit --push --deploy online && dpek pr create")).toBe("dpek pr create");
  });

  it("distinguishes idle, checking, local, online, validation, failed, uncertain and done", () => {
    expect(deployButton({}).label).toBe("Deploy");
    expect(deployButton({ checking: true }).label).toContain("Controle");
    for (const [mode, title] of [["local", "Deploy"], ["online", "Online"], ["validate", "Test"]] as const) {
      expect(deployButton({ target: { ...target, run: { ...run, mode } } }).label).toBe(title + " 1/1");
    }
    expect(deployButton({ target: { ...target, run: failed } }).tone).toBe("error");
    const done = { ...run, state: "succeeded" };
    expect(deployButton({ target: { ...target, run: done } }).tone).toBe("success");
    expect(deployButton({ target: { ...target, run: { ...done, partial: true } } }).tone).toBe("warning");
    expect(deployButton({ target: { ...target, run: done }, error: "expired" }).tone).toBe("warning");
    expect(live({ ...run, finished: run.started })).toBe(false);
  });

  it("rejects malformed, mismatched and unsafe data, including shell characters in forwarded arguments", () => {
    for (const value of ["", "a\nb", "%HOME%", "a|b", "abc&def", "a!", "a^b", 'a"b', "..", "--id", [sha]]) {
      expect(safeWorkspace(value as string)).toBe(false);
      expect(safeSha(value as string)).toBe(false);
    }
    expect(validStatus({ ...target, run })).toBe(true);
    for (const patch of [{ repo: "other" }, { branch: "other" }, { workspace: "other" }, { snapshot: "8".repeat(40) }]) {
      expect(validStatus({ ...target, run: { ...run, ...patch } })).toBe(false);
    }
    for (const patch of [{ id: "--push" }, { id: "a;b" }, { current: 2 }, { steps: [{}] }, { steps: [{ ...plan.steps[0], index: "1" }] },
      { state: "accepted" }, { source: "other" }, { lines: [3] }, { buildId: -1 }, { started: {} }, { dependencies: "malformed" }]) {
      expect(validRun({ ...run, ...patch } as DeployRun)).toBe(false);
    }
    expect(validPlan({ ...plan, changes: [null] } as unknown as DeployPlan)).toBe(false);
  });

  it("opens only an Azure DevOps results link bound to the displayed build", async () => {
    const p = panel({ ...target, run: { ...online, url: online.url + "&sig=discard#fragment" } });
    await p.act("p");
    expect(p.link).toHaveBeenCalledWith(online.url);
    for (const url of ["https://dev.azure.com@other.example/_build/results?buildId=12", "file:///tmp", online.url + "3",
      online.url?.replace("results", "redirect"), online.url + "&buildId=13"]) {
      expect(devOpsLink({ ...online, url })).toBeUndefined();
    }
  });

  it("debounces static inspection and follows an external start from the marker without idle CLI polling", async () => {
    let stamp = Date.now() - 10_000;
    vi.mocked(stat).mockImplementation(async () => ({ mtimeMs: stamp }) as Awaited<ReturnType<typeof stat>>);
    const initial = { ...target, updated: resolve("repo/.git/dpek/deploy/updated") };
    const p = panel(initial);
    p.attach(dir, session, target.branch, initial);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(p.commands()).toEqual([["inspect"]]);
    expect(p.view().plan).toEqual(plan);
    stamp = Date.now();
    p.cli.mockResolvedValue(JSON.stringify({ ...initial, run }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(p.view().target?.run).toEqual(run);
    expect(p.view().plan).toBeUndefined();
    expect(p.commands()).toEqual([["inspect"], ["status"]]);
    p.focus(false);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(p.cli).toHaveBeenCalledTimes(2);
    p.focus(true);
    p.focus(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(p.cli).toHaveBeenCalledTimes(3);
    p.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(p.cli).toHaveBeenCalledTimes(3);
  });

  it("rechecks compatibility on the half-hour and stays quiet where unsupported", async () => {
    const inactive = panel({ ...target, supported: false });
    const p = panel();
    await vi.advanceTimersByTimeAsync(30 * 60_000 + 500);
    expect(p.commands()).toEqual([["inspect"], ["inspect"]]);
    expect(inactive.cli).not.toHaveBeenCalled();
    expect(inactive.keys()).not.toContain("3");
  });

  it("does not stat a URL or a path outside the marker format, run scripts or call Azure for automatic checks", async () => {
    const panels = ["https://example.invalid/dpek/deploy/updated", "//network/dpek/deploy/updated",
      "../dpek/deploy/updated", resolve("repo/.git/HEAD")].map(updated => panel({ ...target, updated }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stat).not.toHaveBeenCalled();
    for (const p of panels) expect(p.commands()).toEqual([["inspect"]]);
  });

  it("ignores a slow read after a tab switch without ever overlapping active reads", async () => {
    const p = panel({ ...target, run });
    const deferred = Promise.withResolvers<string>();
    p.cli.mockReturnValueOnce(deferred.promise);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(p.commands()).toEqual([["status"]]);
    p.attach(dir, "ses_other", "feature/other");
    deferred.resolve(JSON.stringify({ ...target, run }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(p.commands()).toEqual([["status"]]);
    expect(p.view()).toEqual({});
  });

  it("backs off a failing status read and resumes one worker without launching a second one", async () => {
    const p = panel({ ...target, run });
    p.cli.mockResolvedValueOnce('{"error":"temporarily unavailable"}');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(p.commands()).toEqual([["status"]]);
    expect(p.view().error).toBe("temporarily unavailable");
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.commands()).toEqual([["status"], ["status"]]);
    expect(p.view().error).toBeUndefined();
  });

  it("previews and diagnoses without a model or writes, and stops on drift or a missing snapshot", async () => {
    const p = panel();
    await p.act("1");
    await p.act("5");
    expect(p.commands()).toEqual([["--dry-run"], ["doctor"]]);
    expect(p.view().plan).toEqual(plan);
    for (const patch of [{ branch: "changed" }, { workspace: "changed" }, { snapshot: "" }, { issues: ["unknown template"] }]) {
      const request = panel();
      request.cli.mockResolvedValueOnce(JSON.stringify({ ...plan, ...patch }));
      await request.act("3");
      expect(request.view().error).toBeTruthy();
      expect(request.confirm).not.toHaveBeenCalled();
      expect(request.commands()).toEqual([["--dry-run"]]);
      if ("branch" in patch || "workspace" in patch) expect(request.keys()).toEqual(["r"]);
    }
    expect(p.confirm).not.toHaveBeenCalled();
    expect(p.draft).not.toHaveBeenCalled();
    expect(p.commit).not.toHaveBeenCalled();
  });

  it.each([
    ["2", ["validate", "--expect-snapshot", sha]],
    ["3", ["--expect-snapshot", sha, "--confirm-workspace", target.workspace]],
    ["4", ["--remote", "--expect-snapshot", sha]],
  ] as const)("pins the preview, requires consent and coalesces double click for %s", async (key, args) => {
    const p = panel();
    p.confirm.mockResolvedValueOnce(false);
    await p.act(key);
    const preview = key === "4" ? ["--remote", "--dry-run"] : ["--dry-run"];
    expect(p.commands()).toEqual([preview]);
    await Promise.all([p.act(key), p.act(key)]);
    expect(p.commands()).toEqual([preview, preview, [...args]]);
    expect(p.confirm.mock.calls[0][0].message).toContain(target.workspace);
    expect(p.confirm.mock.calls[0][0].message).toContain(target.branch);
    expect(p.view().target?.run?.id).toBe(run.id);
    expect(p.keys()).not.toContain("3");
  });

  it("shows a committed removal from the verified range and pins that range on confirmation", async () => {
    const fingerprint = "c".repeat(64);
    const p = panel();
    p.cli.mockResolvedValueOnce(JSON.stringify({ ...plan, scopeStatus: "estimate", changes: [] }));
    p.cli.mockResolvedValueOnce(JSON.stringify({ ...plan, scopeStatus: "verified", scopeFingerprint: fingerprint,
      removals: ["old.yml"], changes: ["A old.yml"] }));
    await p.act("3");
    expect(p.commands()).toEqual([["--dry-run"], ["doctor"], ["--expect-snapshot", sha, "--confirm-workspace", target.workspace, "--expect-scope", fingerprint]]);
    expect(p.confirm.mock.calls[0][0].message).toContain("old.yml");
    expect(p.confirm.mock.calls[0][0].message).toMatch(/verwijder/i);
    expect(p.view().plan?.changes).not.toEqual([]);
  });
  it("never confirms a changed or unverified deployment range", async () => {
    for (const patch of [{ snapshot: "c".repeat(40) }, { scopeFingerprint: undefined }, { issues: ["stale"] }]) {
      const p = panel();
      p.cli.mockResolvedValueOnce(JSON.stringify({ ...plan, scopeStatus: "estimate" }));
      p.cli.mockResolvedValueOnce(JSON.stringify({ ...plan, scopeStatus: "verified", scopeFingerprint: "a".repeat(64), removals: [], ...patch }));
      await p.act("3");
      expect(p.confirm).not.toHaveBeenCalled();
      expect(p.commands()).toEqual([["--dry-run"], ["doctor"]]);
    }
  });

  it("forwards a pipeline number only on a fresh preview after explicit disambiguation", async () => {
    const p = panel();
    p.cli.mockResolvedValueOnce(JSON.stringify({ error: "Choose --definition 8 or 10" }));
    p.prompt.mockResolvedValueOnce("8");
    await p.act("4");
    expect(p.commands()).toEqual([["--remote", "--dry-run"], ["--remote", "--definition", "8", "--dry-run"],
      ["--remote", "--definition", "8", "--expect-snapshot", sha]]);
    const q = panel();
    q.cli.mockResolvedValueOnce(JSON.stringify({ ...plan, issues: ["Choose --definition"] }));
    q.prompt.mockResolvedValueOnce("1 && echo");
    await q.act("4");
    expect(q.cli).toHaveBeenCalledTimes(1);
    expect(q.confirm).not.toHaveBeenCalled();
  });

  it("shows the YAML route, selected definition and unique notes without leaking credentials", () => {
    const route = ["ci/main.yaml@" + sha, "shared/steps.yml@abc", "Shared · stage", "Shared · stage"];
    const notes = [...route, "Extra check", "Extra check", "Authorization: Bearer privateValue"];
    const pipeline = { name: "Custom", definition: 33 };
    const info = pipelineInfo({ ...run, pipeline, route, notes });
    expect(info.route).toEqual(route.slice(0, 3));
    expect(info.name).toMatch(/Custom.*33/);
    expect(info.notes).toEqual(["Extra check", "***"]);
    expect(pipelineInfo({ ...plan, route, notes }).route).toEqual(info.route);
    expect(validPlan({ ...plan, route: [{}] } as unknown as DeployPlan)).toBe(false);
  });

  const file = "pipelines/other test.yml";
  const catalog = { files: [file], pipelines: [{ name: "Custom", definition: 17, yaml: file }, { name: "Unrelated", definition: 18, yaml: "elsewhere.yml" }] };
  const ciFile = ".azuredevops/pipelines/ci_pipeline.yaml";
  const cdFile = "cicd/cd_pipeline.yaml";
  const template = "cicd/steps.yml";
  const kinds = { [file]: "pipeline", [ciFile]: "ci", [cdFile]: "cd", [template]: "template" };
  const ciPlan = { ...plan, yaml: ciFile, kind: "ci", targetBranch: "main", remaining: ["Hosted Linux", "Review approval"] } as const;
  const ciCatalog = {
    files: [template, file, cdFile, ciFile], kinds,
    pipelines: [{ name: "Check", definition: 19, yaml: ciFile }, { name: "Shared", definition: 20, yaml: template }],
  };
  it("prioritises CI and CD, clearly identifies local checks and keeps outstanding online checks visible", async () => {
    const p = panel();
    const ciRun = { ...run, ...ciPlan, mode: "validate", state: "succeeded" };
    p.cli.mockResolvedValueOnce(JSON.stringify(ciCatalog)).mockResolvedValueOnce(JSON.stringify(ciPlan))
      .mockResolvedValueOnce(JSON.stringify({ ...target, run: ciRun }));
    p.select.mockResolvedValueOnce(ciFile).mockResolvedValueOnce("local-validate");
    await p.act("y");
    const first = p.select.mock.calls[0][0] as { options: { value: string; title: string }[] };
    expect(first.options.map(x => x.value)).toEqual([ciFile, cdFile, file, template]);
    expect(first.options[0].title).toContain("CI · ");
    expect(first.options[1].title).toContain("CD · ");
    expect(first.options[3].title).toContain("Template · bekijken");
    expect(p.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "CI lokaal valideren?" }));
    expect(p.confirm.mock.calls[0][0].message).toContain("main");
    expect(p.confirm.mock.calls[0][0].message).toContain("Nog online");
    expect(p.commands()).toEqual([["pipelines"], ["--yaml", ciFile, "--dry-run"], ["validate", "--yaml", ciFile, "--expect-snapshot", sha]]);
    expect(deployButton(p.view())).toEqual({ label: "CI 2 open", tone: "warning" });
    const info = pipelineInfo(p.view().target?.run);
    expect(info.kind).toBe("CI");
    expect(info.baselineLabel).toBe("Vergelijkingsbasis");
    expect(pipelineInfo(plan).baselineLabel).toBe("Laatste geslaagde snapshot");
    expect(info.remaining).toEqual(ciPlan.remaining);
    expect(info.remainingSummary).toBe("Hosted Linux · Review approval");
    const remaining = ["Results · Azure publication needs a server", "Coverage · Azure publication needs a server"];
    expect(pipelineInfo({ ...plan, kind: "ci", remaining })).toMatchObject({ remaining, remainingSummary: "Results · Coverage" });
    expect(info.targetBranch).toBe("main");
    expect(validPlan({ ...ciPlan, remaining: [12] } as unknown as DeployPlan)).toBe(false);
    expect(validRun({ ...ciRun, kind: "unknown" } as unknown as DeployRun)).toBe(false);
  });

  it("offers a template for inspection only, even when registered online", async () => {
    const p = panel();
    p.cli.mockResolvedValueOnce(JSON.stringify(ciCatalog)).mockResolvedValueOnce(JSON.stringify({ ...plan, yaml: template, kind: "template" }));
    p.select.mockResolvedValueOnce(template);
    await p.act("y");
    expect(p.commands()).toEqual([["pipelines"], ["--yaml", template, "--dry-run"]]);
    expect(p.keys()).toEqual(["t", "y"]);
    expect(p.confirm).not.toHaveBeenCalled();
  });

  it("can request an explicitly selected registered CI run online on the remote snapshot", async () => {
    const p = panel();
    p.cli.mockResolvedValueOnce(JSON.stringify(ciCatalog)).mockResolvedValueOnce(JSON.stringify({ ...ciPlan, remaining: [] }))
      .mockResolvedValueOnce(JSON.stringify({ ...target, run: { ...online, ...ciPlan, state: "running" } }));
    p.select.mockResolvedValueOnce(ciFile).mockResolvedValueOnce("online-start-19");
    await p.act("y");
    expect(p.commands().at(-1)).toEqual(["--remote", "--definition", "19", "--yaml", ciFile, "--expect-snapshot", sha]);
    expect(deployButton(p.view()).label).toMatch(/CI.+online|Online.+CI/i);
    expect(p.confirm.mock.calls[0][0].message).toContain("Azure DevOps-server");
  });
  it("keeps a one-off validation accessible without a default YAML on a feature branch", async () => {
    const missing = { ...target, supported: false, issue: "No default YAML" };
    const p = panel(missing);
    expect(p.keys()).toEqual(["y", "q", "=", "5", "6"]);
    await p.act("q");
    expect(p.advice).toHaveBeenCalledWith(dir, session);
    await p.act("=");
    expect(p.branches).toHaveBeenCalledWith(dir, session);
    expect(p.commands()).toEqual([]);
    p.cli.mockResolvedValueOnce(JSON.stringify(catalog))
      .mockResolvedValueOnce(JSON.stringify({ ...plan, yaml: file }))
      .mockResolvedValueOnce(JSON.stringify({ ...target, run: { ...run, mode: "validate", yaml: file } }))
      .mockResolvedValueOnce(JSON.stringify({ ...missing, run: { ...run, mode: "validate", yaml: file, state: "succeeded" } }));
    p.select.mockResolvedValueOnce(file).mockResolvedValueOnce("local-validate");
    await p.act("y");
    expect(deployButton(p.view()).label).toBe("Test 1/1");
    expect(p.keys()).not.toContain("1");
    expect(p.keys()).not.toContain("y");
    await vi.advanceTimersByTimeAsync(3100);
    expect(deployButton(p.view()).label).toBe("Test ✓");
    expect(p.commands()).toEqual([["pipelines"], ["--yaml", file, "--dry-run"], ["validate", "--yaml", file, "--expect-snapshot", sha], ["status"]]);
    expect(p.keys()).toEqual(["y", "q", "=", "5", "6", "7"]);
    const main = panel(missing);
    main.attach(dir, session, "main", { ...missing, branch: "main" });
    expect(main.keys()).not.toContain("y");
  });

  it("distinguishes the run YAML from default actions and moves general advice behind steps", () => {
    const info = pipelineInfo({ ...run, yaml: file, notes: ["Deletion requested by x.yml.", "Run dpek deploy doctor to check access."] });
    expect(info.alternate).toBe(file);
    expect(info.warnings).toEqual(["Deletion requested by x.yml."]);
    expect(info.notes).toEqual(["Run dpek deploy doctor to check access."]);
    expect(pipelineInfo({ ...run, yaml: "cicd/cd_pipeline.yaml" }).alternate).toBeUndefined();
  });

  it.each([
    ["local-preview", [], []],
    ["local-validate", [], ["validate"]],
    ["online-preview-17", ["--remote", "--definition", "17"], []],
    ["online-start-17", ["--remote", "--definition", "17"], ["--remote", "--definition", "17"]],
  ] as const)("uses the selected YAML once for %s without changing the default or offering local apply", async (choice, flags, launch) => {
    const p = panel();
    p.cli.mockResolvedValueOnce(JSON.stringify(catalog));
    p.select.mockResolvedValueOnce(file).mockResolvedValueOnce(choice);
    await p.act("y");
    const commands = [["pipelines"], [...flags, "--yaml", file, "--dry-run"]];
    if (launch.length) {
      expect(p.confirm).toHaveBeenCalledTimes(1);
      expect(p.confirm.mock.calls[0][0].message).toContain(file);
      expect(p.confirm.mock.calls[0][0].message).toContain(sha);
      commands.push([...launch, "--yaml", file, "--expect-snapshot", sha]);
    } else {
      expect(p.confirm).not.toHaveBeenCalled();
      expect(p.keys()).not.toContain("3");
      await p.act("3");
      await p.act("t");
      await p.act("1");
      commands.push(["--dry-run"]);
    }
    expect(JSON.stringify(p.select.mock.calls)).not.toContain("Unrelated");
    expect(p.commands()).toEqual(commands);
  });

  it("blocks paths or definitions outside the returned files, supports offline previews and cancels before writes", async () => {
    for (const path of ["../file.yml", "a/../b.yml", ".git/test.yml", "C:\\file.yml", "//host/job.yaml", "bad&arg.yml", "%TEMP%.yml", "-custom.yml", "a.json"]) {
      expect(safeYaml(path)).toBe(false);
    }
    for (const choice of ["online-start-18", "online-start-999", "local-apply", undefined]) {
      const p = panel();
      p.cli.mockResolvedValueOnce(JSON.stringify(catalog));
      p.select.mockResolvedValueOnce(file).mockResolvedValueOnce(choice);
      await p.act("y");
      expect(p.commands()).toEqual([["pipelines"]]);
    }
    const off = panel();
    off.cli.mockResolvedValueOnce(JSON.stringify({ files: [file], pipelines: [], issue: "No connection" }));
    off.select.mockResolvedValueOnce(file).mockResolvedValueOnce("local-preview");
    await off.act("y");
    expect(off.toast).toHaveBeenCalled();
    expect(off.commands()).toEqual([["pipelines"], ["--yaml", file, "--dry-run"]]);
    const login = panel();
    login.cli.mockResolvedValueOnce(JSON.stringify({ files: [file], pipelines: [], issue: "not signed in to Azure DevOps: run 'az login'" }));
    await login.act("y");
    expect(login.toast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/Online.+az login.+Lokaal/) }));
    const p = panel();
    p.cli.mockResolvedValueOnce(JSON.stringify(catalog));
    p.select.mockResolvedValueOnce(file).mockResolvedValueOnce("online-start-17");
    p.confirm.mockResolvedValueOnce(false);
    await p.act("y");
    expect(p.commands()).toHaveLength(2);
  });

  it("respects review blockers and rejects a different definition or YAML in a returned preview", async () => {
    for (const [choice, patch] of [
      ["local-validate", { issues: ["Review task bindings first"] }],
      ["local-validate", { yaml: "different.yml" }],
      ["online-start-17", { pipeline: { definition: 18, name: "Other", yaml: file } }],
    ] as const) {
      const p = panel();
      p.cli.mockResolvedValueOnce(JSON.stringify(catalog)).mockResolvedValueOnce(JSON.stringify({ ...plan, ...patch }));
      p.select.mockResolvedValueOnce(file).mockResolvedValueOnce(choice);
      await p.act("y");
      expect(p.confirm).not.toHaveBeenCalled();
      expect(p.commands()).toHaveLength(2);
      expect(p.view().error).toBeTruthy();
    }
  });

  it("never applies a late confirmation after switching sessions, branches or closing the panel", async () => {
    for (const transition of ["session", "branch", "panel"]) {
      const p = panel();
      p.confirm.mockImplementation(async () => {
        if (transition === "panel") p.visible.mockReturnValue(false);
        else p.attach(dir, transition === "session" ? "ses_new" : session, transition === "branch" ? "feature/new" : target.branch);
        return true;
      });
      await p.act("3");
      expect(p.commands()).toEqual([["--dry-run"]]);
      expect(p.view().pending).toBeUndefined();
    }
  });

  it("only requests live logs while visible and distinguishes stop following from cancelling the remote build", async () => {
    const p = panel({ ...target, run: online });
    p.cli.mockResolvedValueOnce(JSON.stringify({ id: online.id, lines: ["first"] }));
    await p.act("7");
    p.cli.mockResolvedValueOnce(JSON.stringify({ ...target, run: { ...online, lines: ["second"] } }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(p.view().log?.lines).toEqual(["second"]);
    p.visible.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(p.commands()).toEqual([["logs", "--id", online.id], ["status", "--id", online.id, "--tail", "60"], ["status"]]);
    for (const [key, flags] of [["9", []], ["c", ["--remote"]]] as const) {
      const q = panel({ ...target, run: online });
      q.confirm.mockResolvedValueOnce(false);
      await q.act(key);
      expect(q.cli).not.toHaveBeenCalled();
      await q.act(key);
      expect(q.commands()).toEqual([["cancel", "--id", online.id, ...flags]]);
    }
  });

  it("does not offer an Azure cancel before a build ID exists or retry online as a local run", () => {
    expect(panel({ ...target, run: { ...online, buildId: undefined } }).keys()).not.toContain("c");
    expect(panel({ ...target, run: { ...online, state: "failed" } }).keys()).not.toContain("8");
    expect(panel({ ...target, run: { ...failed, source: "worktree" } }).keys()).not.toContain("o");
  });

  it("reports cancellation as requested until status confirms it and resumes a stopped monitor without requeueing", async () => {
    const p = panel({ ...target, run: online });
    const message = "Waiting for cancellation";
    p.cli.mockResolvedValueOnce(JSON.stringify({ ...target, run: online, message }));
    await p.act("c");
    expect(p.view().cancelling?.message).toBe(message);
    expect(p.keys()).not.toContain("c");
    expect(p.view().target?.run?.state).toBe("running");
    p.cli.mockResolvedValueOnce(JSON.stringify({ ...target, run: { ...online, state: "cancelled" } }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(p.view().cancelling).toBeUndefined();
    expect(p.view().target?.run?.state).toBe("cancelled");
    const q = panel({ ...target, run: { ...online, state: "stopped" } });
    expect(q.keys()).toContain("8");
    await q.act("8");
    expect(q.commands()).toEqual([["retry", "--id", online.id]]);
    expect(q.confirm.mock.calls[0][0].message).toContain("geen nieuwe run");
  });

  it("rejoins the latest worker after a pinned log reaches a terminal state", async () => {
    const p = panel({ ...target, run });
    const next = { ...run, id: "successor" };
    p.cli.mockResolvedValueOnce(JSON.stringify({ id: run.id, lines: [] }))
      .mockResolvedValueOnce(JSON.stringify({ ...target, run: { ...failed, lines: ["final"] } }))
      .mockResolvedValueOnce(JSON.stringify(plan))
      .mockResolvedValueOnce(JSON.stringify({ ...target, run: next }));
    await p.act("7");
    await vi.advanceTimersByTimeAsync(3000);
    expect(p.view().log?.lines).toEqual(["final"]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(p.view().target?.run).toEqual(next);
    expect(p.view().log).toBeUndefined();
    expect(p.commands().at(-1)).toEqual(["status"]);
  });

  it("shows historical runs without replacing the current target or selecting a foreign run", async () => {
    const p = panel({ ...target, run });
    const old = { ...failed, id: "previous" };
    p.cli.mockResolvedValueOnce(JSON.stringify({ runs: [old, { ...old, repo: "other", id: "wrong" }] }))
      .mockResolvedValueOnce(JSON.stringify({ ...target, run: old }));
    p.select.mockResolvedValueOnce(old.id);
    await p.act("6");
    expect(JSON.stringify(p.select.mock.calls)).not.toContain("wrong");
    expect(p.select).toHaveBeenCalledWith(expect.objectContaining({ options: [
      expect.objectContaining({ title: expect.stringMatching(/^\d{2}:\d{2}:\d{2} · Lokaal/) }),
    ] }));
    expect(shownRun(p.view())).toEqual(old);
    expect(p.view().target?.run).toEqual(run);
    expect(p.keys()).not.toContain("8");
    await p.act("t");
    expect(shownRun(p.view())).toEqual(run);
  });

  it("requires a separate decision for retry of a partial run and pins online fallback to a pushed commit", async () => {
    const p = panel({ ...target, run: { ...failed, partial: true } });
    p.confirm.mockResolvedValueOnce(false);
    await p.act("8");
    expect(p.confirm.mock.calls[0][0].message).toContain("Controleer");
    expect(p.cli).not.toHaveBeenCalled();
    await p.act("8");
    expect(p.commands()).toEqual([["retry", "--id", failed.id, "--confirm-workspace", target.workspace, "--acknowledge-partial"]]);
    const q = panel({ ...target, run: failed });
    await q.act("o");
    expect(q.commands()).toEqual([["--remote", "--id", failed.id, "--dry-run"], ["--remote", "--id", failed.id, "--expect-snapshot", sha]]);
    const drift = panel({ ...target, run: failed });
    drift.cli.mockResolvedValueOnce(JSON.stringify({ ...plan, snapshot: "8".repeat(40) }));
    await drift.act("o");
    expect(drift.confirm).not.toHaveBeenCalled();
    expect(drift.view().error).toBe(changed);
  });

  it("masks credentials and terminal controls in a draft for the selected run", async () => {
    const p = panel({ ...target, run: failed });
    const raw = ["Bearer privateValue", "API_KEY=privateValue", "authorization: Basic privateValue", "sig=privateValue",
      "https://user:privateValue@example.invalid", "token: privateValue", "eyJaa.privateValue.yy", "\x1b[31m\u202e"].join("\n");
    expect(display(raw)).not.toMatch(/privateValue|\x1b|\u202e/);
    const prompt = "Check this\n" + raw;
    p.cli.mockResolvedValueOnce(JSON.stringify({ prompt }));
    p.select.mockResolvedValueOnce("analyse");
    await p.act("a");
    expect(p.commands()).toEqual([["investigate", "--id", failed.id]]);
    expect(p.draft).toHaveBeenCalledWith(session, display(prompt), false);
    expect(p.commit).not.toHaveBeenCalled();
  });

  it("only prepares a fix draft on explicit selection and never runs a push or retry", async () => {
    const p = panel({ ...target, run: failed });
    await p.act("a");
    expect(p.select).toHaveBeenCalledWith(expect.objectContaining({ title: "AI-concept voor de chat" }));
    expect(JSON.stringify(p.select.mock.calls)).toMatch(/Onderzoek met AI.+Laat AI oplossen en testen/);
    expect(p.cli).not.toHaveBeenCalled();
    p.select.mockResolvedValueOnce("fix");
    const prompt = "Investigate the failure.\nBearer hidden-value\nDo not publish.";
    p.cli.mockResolvedValueOnce(JSON.stringify({ prompt }));
    await p.act("a");
    expect(p.commands()).toEqual([["investigate", "--id", failed.id, "--fix"]]);
    expect(p.draft).toHaveBeenCalledWith(session, display(prompt), true);
    expect(p.commit).not.toHaveBeenCalled();
    expect(p.confirm).not.toHaveBeenCalled();
    expect(JSON.stringify(p.draft.mock.calls)).not.toContain("hidden-value");
    const left = panel({ ...target, run: failed });
    left.select.mockImplementationOnce(async () => { left.visible.mockReturnValue(false); return "fix"; });
    await left.act("a");
    expect(left.cli).not.toHaveBeenCalled();
  });

  it("shows a separate log for the first failed step and refuses a mismatched reply", async () => {
    const step = { ...failed.steps[0], status: "failed" };
    const r = { ...failed, steps: [step, { ...step, index: 2 }] };
    const p = panel({ ...target, run: r });
    expect(p.keys()).toContain("e");
    p.cli.mockResolvedValueOnce(JSON.stringify({ id: r.id, step: 1, lines: ["first"] }));
    await p.act("e");
    expect(p.view().log).toEqual({ id: r.id, step: 1, lines: ["first"] });
    p.cli.mockResolvedValueOnce(JSON.stringify({ id: r.id, lines: ["first", "other"] }));
    await p.act("7");
    expect(p.view().log?.step).toBeUndefined();
    expect(p.view().log?.lines).toEqual(["first", "other"]);
    p.cli.mockResolvedValueOnce(JSON.stringify({ id: r.id, step: 2, lines: ["unrelated"] }));
    await p.act("e");
    expect(p.view().log?.lines).not.toContain("unrelated");
    expect(p.view().error).toBeTruthy();
    expect(p.commands()).toEqual([["logs", "--id", r.id, "--step", "1"], ["logs", "--id", r.id], ["logs", "--id", r.id, "--step", "1"]]);
    expect(panel({ ...target, run: failed }).keys()).not.toContain("e");
  });

  it("explicitly offers validation when the CLI found no local write steps", async () => {
    const p = panel();
    const checksOnly = { ...plan, notes: ["No active write step. Use deploy validate to run the validators."] };
    p.cli.mockResolvedValueOnce(JSON.stringify(checksOnly));
    p.confirm.mockResolvedValueOnce(false);
    await p.act("3");
    expect(p.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Werkmap valideren?", message: expect.stringContaining("geen schrijfstap") }));
    expect(p.commands()).toEqual([["--dry-run"]]);
    p.cli.mockResolvedValueOnce(JSON.stringify(checksOnly));
    await p.act("3");
    expect(p.commands().at(-1)).toEqual(["validate", "--expect-snapshot", sha]);
  });

  it("keeps sign-in and CLI errors visible without rerunning a launch or reporting success", async () => {
    for (const [reply, expected] of [["bad", unavailable], [undefined, unavailable], ['{"error":"log in"}', "log in"],
      ['{"error":{"message":"upgrade"}}', "upgrade"], [JSON.stringify({ ...target, branch: "other" }), changed]]) {
      const p = panel();
      p.cli.mockResolvedValueOnce(reply);
      await p.act("refresh");
      expect(p.view().error).toBe(expected);
      expect(p.cli).toHaveBeenCalledTimes(1);
    }
    const p = panel();
    p.cli.mockResolvedValueOnce(JSON.stringify(plan)).mockResolvedValueOnce(undefined);
    await p.act("3");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(p.commands().filter(args => args.includes("--expect-snapshot"))).toHaveLength(1);
    expect(deployButton(p.view()).tone).toBe("warning");
  });

  it("asks on each push and defaults to no mutation, with marker opt-in only after the warning", async () => {
    const p = panel();
    p.select.mockResolvedValueOnce("stop").mockResolvedValueOnce("local").mockResolvedValueOnce("online");
    await p.act("push");
    expect(p.commit).not.toHaveBeenCalled();
    expect(JSON.stringify(p.select.mock.calls)).toMatch(/Push \+ lokale deploy.+skip ci.+Push \+ online deploy/i);
    await p.act("push", true);
    expect(p.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Push + lokale deploy?" }));
    expect(p.confirm.mock.calls[0][0].message).toMatch(/Azure DevOps.+deze pc.+gepushte commit.+Fabric/);
    expect(p.confirm.mock.calls[0][0].message).toMatch(/skip ci.+CI.+PR.+markercommit/);
    expect(p.commit).toHaveBeenCalledWith(session, `--push --deploy local --confirm-workspace "${target.workspace}" --marker-commit`);
    await p.act("push");
    expect(p.commit).toHaveBeenCalledWith(session, "--push --deploy online");
    expect(p.select).toHaveBeenCalledTimes(3);
    const q = panel();
    q.select.mockResolvedValueOnce("local");
    q.cli.mockResolvedValueOnce(JSON.stringify(target)).mockResolvedValueOnce(JSON.stringify({ ...target, snapshot: "8".repeat(40) }));
    await q.act("push");
    expect(q.commit).not.toHaveBeenCalled();
    expect(q.toast).toHaveBeenCalled();
  });

  it("requires a fresh read before offering commands for a stale target after the CLI disappears", async () => {
    const p = panel({ ...target, run: failed });
    p.cli.mockResolvedValueOnce(undefined);
    await p.act("refresh");
    expect(p.view().stale).toBe(true);
    expect(p.keys()).toEqual(["r"]);
    await p.act("8");
    expect(p.commands()).toEqual([["status"]]);
    await p.act("r");
    expect(p.view().stale).toBeFalsy();
    expect(p.keys()).toContain("8");
  });

  it("does not infer permission for an empty marker or forward an untrusted workspace into a chat command", async () => {
    const p = panel();
    p.select.mockResolvedValueOnce("local");
    await p.act("push");
    expect(p.commit).toHaveBeenCalledWith(session, `--push --deploy local --confirm-workspace "${target.workspace}"`);
    const q = panel({ ...target, workspace: 'target" --marker-commit' });
    q.select.mockResolvedValueOnce("local");
    await q.act("push");
    expect(q.commit).not.toHaveBeenCalled();
    expect(q.toast).toHaveBeenCalled();
  });
});
