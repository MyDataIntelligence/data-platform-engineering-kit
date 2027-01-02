import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DeployController, choosePushes } from "../src/deployUi";
import { DeployReview } from "../src/deployReview";
import { sh, write } from "./gitHelpers";

type Item = { label: string; description?: string; detail?: string; mode?: string; kind?: number };
const h = vi.hoisted(() => ({
  commands: new Map<string, () => Promise<void>>(),
  choices: [] as string[],
  shown: [] as Item[][],
  calls: [] as string[][],
  errors: [] as string[],
  confirm: false,
  detail: "",
  trust: true,
  cli: vi.fn(),
  command: vi.fn(),
  documents: [] as string[],
}));

vi.mock("../src/bar/runner", () => ({ cli: h.cli }));
vi.mock("vscode", () => {
  const disposable = () => ({ dispose() {} });
  let log: { provideTextDocumentContent(uri: unknown): string };
  return {
    EventEmitter: class { event = disposable; fire() {} dispose() {} },
    Uri: { from: ({ path }: { path: string }) => ({ toString: () => path }), file: (fsPath: string) => ({ fsPath, scheme: "file" }) },
    QuickPickItemKind: { Separator: -1 },
    ProgressLocation: { Window: 1 },
    languages: { createDiagnosticCollection: () => ({ clear() {}, set() {}, dispose() {} }) },
    commands: { executeCommand: h.command, registerCommand(id: string, f: () => Promise<void>) { h.commands.set(id, f); return disposable(); } },
    workspace: {
      textDocuments: [],
      get isTrusted() { return h.trust; },
      getConfiguration: () => ({ get: () => true }),
      onDidChangeConfiguration: disposable,
      registerTextDocumentContentProvider: (scheme: string, value: typeof log) => {
        if (scheme === "dpek-deploy") log = value;
        return disposable();
      },
    },
    window: {
      showTextDocument: async (uri: unknown) => {
        h.documents.push(log.provideTextDocumentContent(uri));
        return { document: { lineCount: 1, lineAt: () => ({}) }, revealRange() {} };
      },
      state: { focused: false },
      visibleTextEditors: [],
      onDidChangeVisibleTextEditors: disposable,
      withProgress: (_: unknown, task: () => Promise<unknown>) => task(),
      showQuickPick: async (items: Item[]) => {
        h.shown.push(items);
        const choice = h.choices.shift();
        return choice && items.find(i => !i.kind && i.label.includes(choice));
      },
      showWarningMessage: async (_message: string, options: { detail?: string }, button?: string) => {
        h.detail = options?.detail ?? "";
        return h.confirm ? button : undefined;
      },
      showInformationMessage: async (_message: string, options?: { detail?: string }) => {
        if (options?.detail) h.detail = options.detail;
      },
      showErrorMessage: async (err: string) => { h.errors.push(err); },
    },
  };
});

const root = mkdtempSync(join(tmpdir(), "deploy-menu-"));
const branch = "feature/one";
const target = { supported: true, repo: "example", branch, workspace: "Example one", snapshot: "a".repeat(40) };
const apply = { index: 1, name: "Publish", status: "pending", level: "apply", file: "job.yaml" };
const plan = { ...target, steps: [apply], changes: ["file"], issues: [], notes: [] };
const run = { ...target, id: "run1", state: "running", mode: "online", source: "commit", started: "2027-01-01T10:01:00Z", steps: [], buildId: 7 };
const invoke = (...choices: string[]) => { h.choices.push(...choices); return h.commands.get("dpek.deploy")!(); };
const answer = (value: unknown) => JSON.stringify(value);

describe("Deployment menu", () => {
  let menu: DeployController;
  const draft = vi.fn(async (_prompt: string) => undefined);
  const responses: unknown[] = [];
  beforeAll(() => {
    sh(root, "init", "-q", "-b", branch);
    write(root, "cicd/cd_pipeline.yaml", "trigger: none");
  });
  beforeEach(() => {
    Object.assign(h, { choices: [], shown: [], calls: [], errors: [], documents: [], confirm: false, detail: "", trust: true });
    h.cli.mockReset().mockResolvedValue(answer(target));
    draft.mockClear();
    menu = new DeployController({ subscriptions: [] } as never, {
      cwd: () => root, deployDir: async () => "", log: () => undefined, redraw: () => undefined, draft,
      runner: () => async args => { h.calls.push(args); return answer(responses.shift() ?? { ...target, run }); },
    });
    menu.bind(root);
  });
  afterEach(() => { menu.dispose(); responses.length = 0; });

  it("makes no CLI call in Restricted Mode", async () => {
    h.trust = false;
    await invoke();
    expect(h.calls).toEqual([]);
    expect(h.errors[0]).toContain("Restricted Mode");
    await expect(choosePushes([{ path: root }], true)).rejects.toThrow("Restricted Mode");
    expect(h.cli).not.toHaveBeenCalled();
  });

  it("treats Escape and a declined marker as a cancel, asks again and keeps online free of markers", async () => {
    const paths = [{ path: root, branch }];
    expect(await choosePushes(paths, true)).toBeUndefined();
    h.choices.push("Local");
    expect(await choosePushes(paths, true)).toBeUndefined();
    expect(h.detail).toContain("existing commits");
    h.confirm = true;
    h.choices.push("Local", "Online");
    expect((await choosePushes(paths, true))!(root)).toContain("--marker-commit");
    expect((await choosePushes(paths, true))!(root)).toEqual(["--deploy", "online"]);
    expect(h.shown[0].map(row => row.mode)).toEqual(["cancel", "online", "local"]);
    expect(h.cli).toHaveBeenCalledTimes(4);
  });

  it("previews the complete set and rechecks the exact snapshot and workspace only after confirmation", async () => {
    responses.push(target, plan, target, plan);
    await invoke("Deploy locally", "Deploy locally");
    expect(h.calls).toEqual([["deploy", "status", "--json"], ["deploy", "--dry-run", "--json"]]);
    for (const rows of h.shown) {
      expect(rows.find(i => i.label.includes("Deploy locally"))?.detail).toContain("Write saved changes to the Fabric workspace. No commit or push.");
    }
    expect(h.shown[0].find(i => i.label.includes("Preview changes"))?.detail).toContain("cicd/cd_pipeline.yaml");
    expect(h.detail).toContain("Write saved changes to the Fabric workspace. No commit or push.");
    expect(h.detail).toContain(target.workspace);
    expect(h.detail).toContain(target.snapshot);
    h.confirm = true;
    await invoke("Deploy locally", "Deploy locally");
    expect(h.calls.at(-1)).toEqual(["deploy", "--confirm-workspace", target.workspace, "--expect-snapshot", target.snapshot, "--json"]);
    expect(h.errors).toEqual([]);
  });

  it("shows and pins the verified selection including committed removal requests", async () => {
    const pin = "f".repeat(64);
    responses.push(target, { ...plan, scopeStatus: "estimate", changes: [] }, { ...plan, scopeStatus: "verified", scopeFingerprint: pin,
      changes: ["A old.yml"], removals: ["old.yml"] });
    h.confirm = true;
    await invoke("Deploy locally", "Deploy locally");
    expect(h.calls[2]).toEqual(["deploy", "doctor", "--json"]);
    expect(h.detail).toContain("old.yml");
    expect(h.detail).toMatch(/removal|deletion/i);
    expect(h.calls.at(-1)).toEqual(["deploy", "--confirm-workspace", target.workspace, "--expect-snapshot", target.snapshot, "--expect-scope", pin, "--json"]);
    expect(h.errors).toEqual([]);
  });

  it("rejects a stale verified scope without publication", async () => {
    responses.push(target, { ...plan, scopeStatus: "estimate" }, { ...plan, scopeStatus: "verified", scopeFingerprint: "a".repeat(64),
      removals: [], snapshot: "b".repeat(40) });
    h.confirm = true;
    await invoke("Deploy locally", "Deploy locally");
    expect(h.calls.at(-1)).toEqual(["deploy", "doctor", "--json"]);
    expect(h.errors.length).toBe(1);
  });

  it("does not offer apply for blocked plans, and the explicit online action previews the pushed commit", async () => {
    responses.push(target, { ...plan, issues: ["blocked"] }, target, plan);
    h.confirm = true;
    await invoke("Deploy locally", "Deploy locally");
    expect(h.shown[1].some(i => i.label.includes("Deploy locally"))).toBe(false);
    expect(h.shown[1].some(i => i.detail === "blocked")).toBe(true);
    await invoke("Deploy online", "Start online deployment");
    expect(h.calls.slice(-2)).toEqual([["deploy", "--remote", "--dry-run", "--json"], ["deploy", "--remote", "--expect-snapshot", target.snapshot, "--json"]]);
  });

  it("distinguishes stopping observation, cancelling the remote build, and cancelling a local worker", async () => {
    h.confirm = true;
    await invoke("Stop following");
    expect(h.calls.at(-1)).toEqual(["deploy", "cancel", "--id", run.id, "--json"]);
    expect(h.detail).toContain("continues running");
    await invoke("Cancel Azure DevOps run");
    expect(h.calls.at(-1)).toEqual(["deploy", "cancel", "--id", run.id, "--remote", "--json"]);
    expect(h.detail).toContain("Build 7");
    responses.push({ ...target, run: { ...run, mode: "local" } });
    await invoke("Cancel local run");
    expect(h.calls.at(-1)).toEqual(["deploy", "cancel", "--id", run.id, "--json"]);
  });

  it("previews the CD definition the user selected and pins it on the explicitly confirmed start", async () => {
    responses.push(target, { ...plan, issues: ["Choose the CD definition with --definition 4 or 9."] }, plan);
    h.confirm = true;
    await invoke("Deploy online", "Choose CD definition", "CD definition 9", "Start online deployment");
    expect(h.calls.slice(-2)).toEqual([
      ["deploy", "--remote", "--dry-run", "--definition", "9", "--json"],
      ["deploy", "--remote", "--expect-snapshot", target.snapshot, "--definition", "9", "--json"],
    ]);
    expect(h.detail).toContain("CD definition 9");
  });

  it("shows the entry, shared revision, stage and job once in preview and on the recorded run", async () => {
    const route = ["pipeline.yaml @ abc1234", "shared/stage.yaml from main @ abc1234", "Stage one · jobs/check.yml"];
    const pipeline = { name: "Example pipeline", definition: 45 };
    responses.push(target, { ...plan, route, pipeline, notes: [route[0], "Read only", "Read only"] });
    await invoke("Preview changes");
    const labels = h.shown[1].map(r => r.label);
    for (const text of [...route, "Example pipeline", "Read only"]) expect(labels.filter(l => l.includes(text))).toHaveLength(1);
    responses.push({ ...target, run: { ...run, pipeline, route } });
    await invoke("Pipeline YAML");
    for (const text of [...route, "Azure DevOps #45", pipeline.name]) expect(h.detail).toContain(text);
    expect(h.errors).toEqual([]);
  });

  const yaml = "ci/alternate job.yml";
  const pipelines = {
    files: [yaml, "check.yml"],
    pipelines: [{ name: "Alternate", definition: 72, yaml: "/" + yaml }, { name: "Elsewhere", definition: 91, yaml: "other.yml" }],
  };
  const alternate = (...items: string[]) => invoke("Andere pipeline kiezen", yaml, ...items);

  const ci = ".azuredevops/pipelines/ci_pipeline.yaml";
  const template = "shared/template.yml";
  const cd = "cicd/cd_pipeline.yaml";
  it("offers a guided review only for a valid local dry run and never for an online or already blocked plan", async () => {
    const open = vi.spyOn(DeployReview.prototype, "open").mockResolvedValue(undefined);
    try {
      const approval = { ...plan, yaml: cd, reviewRequired: true, fingerprint: "a".repeat(64), issues: ["Review required"] };
      for (const patch of [{ reviewRequired: undefined }, { fingerprint: "" }, { issues: ["Review required", "Additional issue"] }]) {
        responses.push(target, { ...approval, ...patch });
        await invoke("Preview changes", "Review local pipeline");
        expect(h.shown.at(-1)?.some(i => i.label.includes("Review local pipeline"))).toBe(false);
      }
      responses.push(target, approval);
      await invoke("Deploy online", "Review local pipeline");
      expect(open).not.toHaveBeenCalled();
      responses.push(target, approval);
      await invoke("Deploy locally", "Review local pipeline");
      expect(h.shown.at(-1)?.[0].label).toContain("Review local pipeline");
      expect(h.shown.at(-1)?.some(i => i.label.includes("Deploy locally") || i.label.includes("Action required"))).toBe(false);
      expect(open).toHaveBeenCalledOnce();
      responses.push(target, approval);
      await invoke("Validate locally");
      expect(open).toHaveBeenCalledTimes(2);
      expect(h.calls.every(a => a[1] === "status" || a.includes("--dry-run"))).toBe(true);
      expect(h.errors).toEqual([]);
    } finally { open.mockRestore(); }
  });
  const resource = { alias: "shared", name: "lab/templates", ref: "refs/heads/main", selected: "feature/try", source: "Temporary selection", commit: "a".repeat(40) };
  const showRefs = () => (h.commands.get("dpek.pipeline.refs") as unknown as (uri: unknown) => Promise<void>)({ scheme: "file", fsPath: join(root, cd) });
  const refs = {
    file: cd, branch, issues: [], notes: [], changes: [], written: false, fingerprint: "a".repeat(64),
    refs: [
      { alias: "self", name: "example", ref: branch, selected: branch, source: "Active checkout", line: 1, editable: false, branches: [] },
      { ...resource, selected: "main", line: 6, editable: true, branches: ["feature/try"] },
    ],
  };
  const previewRefs = { ...plan, yaml: cd, refs: [resource], refFingerprint: "b".repeat(64) };
  it("uses the chosen branch for one validation only and binds both the snapshot and repository revisions", async () => {
    responses.push(refs, previewRefs, { ...target, run: { ...run, mode: "validate", refs: [resource] } });
    h.choices.push("shared", "feature/try", "Validate once");
    h.confirm = true;
    await showRefs();
    const selection = ["--yaml", cd, "--repo-ref", "shared=feature/try"];
    expect(h.calls).toEqual([
      ["pipeline", "refs", "--file", join(root, cd), "--json"],
      ["deploy", "--dry-run", ...selection, "--json"],
      ["deploy", "validate", ...selection, "--expect-snapshot", plan.snapshot, "--expect-refs", previewRefs.refFingerprint, "--json"],
    ]);
    for (const text of ["Once only", "No push", cd, resource.selected, resource.ref, resource.commit]) expect(h.detail).toContain(text);
    expect(h.errors).toEqual([]);
    responses.push(target, { ...plan, yaml: cd });
    await invoke("Validate locally");
    expect(h.calls.at(-1)).toEqual(["deploy", "validate", "--expect-snapshot", plan.snapshot, "--json"]);
  });
  it("never starts after a cancelled validation, changed repository, missing branch or an unconfirmed revision", async () => {
    for (const result of [previewRefs, { ...previewRefs, refs: [{ ...resource, name: "another" }] },
      { ...previewRefs, refs: [] }, { ...previewRefs, refFingerprint: "invalid" }, { ...previewRefs, issues: ["Review required"] }]) {
      responses.push(refs, result);
      h.choices.push("shared", "feature/try", "Validate once");
      await showRefs();
      h.confirm = true;
    }
    expect(h.calls.some(a => a.includes("validate") || a.includes("--write") || a.includes("--remote"))).toBe(false);
    expect(h.errors).toHaveLength(4);
    expect(h.errors.at(-1)).toContain("Review required");
  });
  it("opens the selected file from preview and keeps the declared, selected and observed revisions in run details", async () => {
    h.command.mockClear();
    responses.push(target, previewRefs, { ...target, run: { ...run, yaml: cd,
      refs: [{ ...resource, actual: "refs/heads/result", actualCommit: "b".repeat(40) }] } });
    await invoke("Preview changes", "Pipeline branches");
    expect(h.command).toHaveBeenCalledWith("dpek.pipeline.refs", { scheme: "file", fsPath: join(root, cd) });
    await invoke("Pipeline YAML");
    for (const text of ["Declared", resource.ref, "Selected", resource.selected, resource.commit, "Observed", "refs/heads/result", "b".repeat(40)]) expect(h.detail).toContain(text);
  });
  const ciList = {
    files: [template, "other.yml", cd, ci],
    kinds: { [template]: "template", "other.yml": "pipeline", [cd]: "cd", [ci]: "ci" },
    pipelines: [{ name: "CI", definition: 21, yaml: ci }, { name: "Mistaken template definition", definition: 22, yaml: template }],
  };
  const ciPlan = { ...plan, yaml: ci, kind: "ci", targetBranch: "main", remaining: ["Hosted build", "PR policy"], notes: ["Hosted build"] };
  const selectCi = (...items: string[]) => invoke("Andere pipeline kiezen", ci, ...items);
  it("offers a local advisory review only for a safe preview with suggestions", async () => {
    h.command.mockClear();
    const suggested = { ...ciPlan, suggestions: [{ line: 4, suggestion: "Review" }] };
    responses.push(target, ciList, suggested);
    await selectCi("Preview locally", "Pipeline improvements");
    expect(h.command).toHaveBeenCalledWith("dpek.pipeline.advise", { fsPath: join(root, ci), scheme: "file" });
    expect(h.calls.at(-1)).toEqual(["deploy", "--dry-run", "--yaml", ci, "--json"]);
    for (const item of [plan, { ...suggested, yaml: "../other.yaml" }]) {
      responses.push(target, item);
      await invoke("Preview changes", "Pipeline improvements");
      expect(h.shown.at(-1)!.some(row => row.label.includes("Pipeline improvements"))).toBe(false);
    }
    expect(h.command).toHaveBeenCalledTimes(1);
  });
  it("prioritises CI and CD, keeping templates preview-only even with a matching definition", async () => {
    responses.push({ ...target, supported: false }, ciList);
    await invoke("Andere pipeline kiezen", template);
    const [first, second, third, fourth] = h.shown[1];
    expect(first.label).toContain(ci);
    expect(first.label).toContain("CI");
    expect(second.label).toContain("CD");
    expect(third.label).toContain("other.yml");
    expect(fourth.description).toMatch(/template.*bekijken/i);
    expect(h.shown[2].map(i => i.label)).toEqual(["$(preview) Preview locally"]);
    responses.push(target, ciList, { ...ciPlan, kind: "template" });
    h.confirm = true;
    await selectCi("Validate locally");
    expect(h.calls.at(-1)).toEqual(["deploy", "--dry-run", "--yaml", ci, "--json"]);
    expect(h.errors.at(-1)).toMatch(/template/i);
  });

  it("shows CI target and pending online checks in preview, confirmation and recorded results", async () => {
    const noDefault = { ...target, supported: false };
    responses.push(noDefault, ciList, ciPlan);
    await selectCi("Preview locally", "online checks remain");
    const preview = h.shown.at(-1)!;
    expect(JSON.stringify(preview)).toMatch(/CI.*main/);
    expect(JSON.stringify(preview).match(/Hosted build/g)).toHaveLength(1);
    expect(h.detail).toContain("PR policy");
    h.confirm = true;
    responses.push(noDefault, ciList, ciPlan);
    await selectCi("Validate locally");
    expect(h.calls.at(-1)).toEqual(["deploy", "validate", "--yaml", ci, "--expect-snapshot", target.snapshot, "--json"]);
    expect(h.detail).toMatch(/CI.*main/);
    expect(h.detail).toContain("PR policy");
    responses.push({ ...noDefault, run: { ...run, ...ciPlan, state: "succeeded", mode: "validate" } });
    await invoke("online checks remain");
    expect(h.shown.at(-1)![0].label).toMatch(/Local CI/);
    expect(h.detail).toContain("Hosted build");
    expect(h.detail).toContain("PR policy");
  });

  it("presents online CI separately and binds its run to the previewed SHA and matching definition", async () => {
    responses.push(target, ciList, { ...ciPlan, pipeline: ciList.pipelines[0], remaining: [] });
    h.confirm = true;
    await selectCi("Preview online", "Run CI online");
    expect(h.calls.at(-1)).toEqual(["deploy", "--remote", "--expect-snapshot", target.snapshot, "--definition", "21", "--yaml", ci, "--json"]);
    expect(h.detail).toContain("Azure DevOps");
    expect(h.detail).toContain(target.snapshot);
    expect(h.detail).toContain(ci);
  });

  it("previews the default YAML before validation even when the previous run used a different pipeline", async () => {
    const snapshot = "b".repeat(40);
    const entry = "cicd/cd_pipeline.yaml";
    responses.push({ ...target, run: { ...run, state: "succeeded", yaml } }, { ...plan, yaml: entry, snapshot });
    h.confirm = true;
    await invoke("Validate locally");
    expect(h.calls.slice(-2)).toEqual([["deploy", "--dry-run", "--json"], ["deploy", "validate", "--expect-snapshot", snapshot, "--json"]]);
    expect(h.detail).toContain(entry);
    expect(h.detail).toContain(snapshot);
    expect(h.detail).not.toContain(yaml);
    expect(h.detail).not.toContain(target.snapshot.slice(0, 10));
    responses.push(target, { ...plan, issues: ["Review required"] });
    await invoke("Validate locally");
    expect(h.calls.at(-1)).toContain("--dry-run");
    expect(h.errors.at(-1)).toContain("Review required");
    responses.push(target, { ...plan, yaml: "changed.yml" });
    await invoke("Validate locally");
    expect(h.calls.at(-1)).toContain("--dry-run");
    expect(h.errors.at(-1)).toContain("pipeline YAML changed");
  });

  it("keeps inspection available while the worker is active without offering another start", async () => {
    for (const state of ["queued", "running", "waiting", "checking"]) {
      responses.push({ ...target, run: { ...run, state } });
      await invoke();
      const rows = h.shown.at(-1)!.map(r => r.label).join(" ");
      expect(rows).toContain("Preview changes");
      expect(rows).toContain("Show deployment log");
      expect(rows).not.toMatch(/Deploy locally|Deploy online|Validate locally|Andere pipeline kiezen/);
    }
  });

  it("offers a one-time YAML preview or validator run without enabling arbitrary local apply", async () => {
    responses.push(target, pipelines, plan);
    await alternate("Preview locally");
    expect(h.calls.slice(-2)).toEqual([["deploy", "pipelines", "--json"], ["deploy", "--dry-run", "--yaml", yaml, "--json"]]);
    expect(h.shown[2].some(r => r.label.includes("Elsewhere"))).toBe(false);
    expect(h.shown[3].some(r => r.label.includes("Deploy locally"))).toBe(false);
    const snapshot = "c".repeat(40);
    responses.push(target, pipelines, { ...plan, yaml, snapshot });
    h.confirm = true;
    await alternate("Validate locally");
    expect(h.calls.slice(-2)).toEqual([["deploy", "--dry-run", "--yaml", yaml, "--json"], ["deploy", "validate", "--yaml", yaml, "--expect-snapshot", snapshot, "--json"]]);
    expect(h.detail).toContain(yaml);
    expect(h.detail).toContain(snapshot);
    expect(h.detail).not.toContain(target.snapshot.slice(0, 10));
    responses.push(target, plan);
    await invoke("Preview changes");
    expect(h.calls.at(-1)).toEqual(["deploy", "--dry-run", "--json"]);
  });

  it("pins a matching definition and pushed SHA, confirms server effects, and stops on a changed definition", async () => {
    const chosen = { ...plan, changes: [], yaml, pipeline: pipelines.pipelines[0], route: [`example/${yaml} · ${branch} @${target.snapshot}`, "Azure DevOps #72 · Alternate"] };
    responses.push(target, pipelines, chosen);
    await alternate("Preview online", "Start online deployment");
    expect(h.calls.at(-1)).toEqual(["deploy", "--remote", "--dry-run", "--yaml", yaml, "--definition", "72", "--json"]);
    for (const text of ["Azure DevOps server", yaml, target.snapshot, "Azure DevOps #72"]) expect(h.detail).toContain(text);
    expect(h.detail.match(/Azure DevOps #72/g)).toHaveLength(1);
    expect(h.detail.split(yaml)).toHaveLength(2);
    expect(h.detail.replace(target.snapshot, "")).not.toContain(target.snapshot.slice(0, 10));
    expect(h.detail).not.toContain("0 changes");
    h.confirm = true;
    responses.push(target, pipelines, chosen);
    await alternate("Preview online", "Start online deployment");
    expect(h.calls.at(-1)).toEqual(["deploy", "--remote", "--expect-snapshot", target.snapshot, "--definition", "72", "--yaml", yaml, "--json"]);
    responses.push(target, pipelines, { ...plan, pipeline: pipelines.pipelines[1] });
    await alternate("Preview online", "Start online deployment");
    expect(h.errors[0]).toContain("definition changed");
    expect(h.calls.at(-1)).toContain("--dry-run");
    h.choices = [];
    responses.push(target, pipelines, { ...chosen, yaml: "different.yml" });
    await alternate("Preview online");
    expect(h.errors.at(-1)).toContain("YAML changed");
    expect(h.calls.at(-1)).toContain("--dry-run");
    responses.push(target, pipelines, { ...plan, pipeline: { definition: 72, name: "Alternate" } });
    await alternate("Preview online");
    expect(h.errors.at(-1)).toContain("could not be verified");
    expect(h.calls.at(-1)).toContain("--dry-run");
  });

  it("keeps local validation available if definition access fails, and rejects an unsafe path", async () => {
    responses.push({ ...target, supported: false }, { files: ["check.yml"], pipelines: [], issue: "No access" });
    await invoke("Andere pipeline kiezen", "check.yml");
    expect(h.shown[2].map(r => r.label)).toEqual(["$(preview) Preview locally", "$(beaker) Validate locally…"]);
    responses.push(target, { files: ["../other.yml"], pipelines: [] });
    await invoke("Andere pipeline kiezen", "other.yml");
    expect(h.errors[0]).toContain("Could not verify");
    expect(h.calls.at(-1)).toEqual(["deploy", "pipelines", "--json"]);
  });

  it("shows a running alternate pipeline even when the repository has no default YAML", async () => {
    responses.push({ ...target, supported: false, issue: "No default YAML", run: { ...run, yaml, mode: "validate" } });
    await invoke();
    const rows = h.shown.at(-1)!;
    expect(rows.some(i => i.label.includes("Cancel local run"))).toBe(true);
    expect(rows.some(i => i.label.includes("Pipeline YAML") && i.detail === yaml)).toBe(true);
    expect(rows.some(i => i.label.includes("Andere pipeline kiezen"))).toBe(false);
    expect(menu.badge?.tone).toBe("run");
    responses.push({ ...target, supported: false, run: { ...run, yaml, state: "failed" } });
    await invoke();
    const ended = h.shown.at(-1)!.map(r => r.label).join(" ");
    expect(ended).toContain("Andere pipeline kiezen");
    expect(ended).not.toContain("Deploy locally");
    expect(ended).toContain("Show deployment log");
  });

  it("points a validator-only plan to validation and never offers an impossible Fabric write", async () => {
    responses.push(target, { ...plan, steps: [{ ...apply, level: "local" }], notes: ["No active write step. Use deploy validate to run the validators."] });
    await invoke("Deploy locally");
    expect(h.shown[1].some(r => r.label.includes("Deploy locally"))).toBe(false);
    expect(h.shown[1].some(r => r.label.includes("Validate locally"))).toBe(true);
    expect(JSON.stringify(h.shown[1]).split("No active write step")).toHaveLength(2);
    responses.push(target, { ...plan, changes: [] });
    await invoke("Deploy locally", "Deploy locally");
    expect(h.detail).toContain("HEAD");
    expect(h.detail).not.toContain("Includes saved");
  });

  it("acknowledges earlier writes on retry and offers an exact online fallback only for the pushed commit", async () => {
    const failed = { ...target, run: { ...run, mode: "local", state: "partial", partial: true, pushed: true } };
    responses.push(failed);
    h.confirm = true;
    await invoke("Retry this snapshot");
    expect(h.calls.at(-1)).toEqual(["deploy", "retry", "--id", run.id, "--confirm-workspace", target.workspace, "--acknowledge-partial", "--json"]);
    expect(h.detail).toContain("written data");
    responses.push(failed);
    await invoke("Start online for this pushed commit");
    expect(h.calls.at(-1)).toEqual(["deploy", "--remote", "--id", run.id, "--json"]);
    responses.push({ ...failed, run: { ...failed.run, source: "worktree" } });
    await invoke();
    expect(h.shown.at(-1)?.some(i => i.label.includes("this pushed commit"))).toBe(false);
  });

  it("keeps stopping the monitor distinct from cancelling the server job and resuming its progress", async () => {
    h.confirm = true;
    await invoke("Stop following");
    expect(h.calls.at(-1)).toEqual(["deploy", "cancel", "--id", run.id, "--json"]);
    expect(h.detail).toContain("continues running");
    await invoke("Cancel Azure DevOps run");
    expect(h.calls.at(-1)).toEqual(["deploy", "cancel", "--id", run.id, "--remote", "--json"]);
    expect(h.detail).toContain("Build 7");
    for (const state of ["stopped", "interrupted", "unknown"]) {
      responses.push({ ...target, run: { ...run, state } });
      await invoke("Resume following");
      expect(h.calls.at(-1)).toEqual(["deploy", "retry", "--id", run.id, "--json"]);
      expect(h.detail).toContain("No new build");
    }
    responses.push({ ...target, run: { ...run, state: "failed" } });
    await invoke();
    expect(h.shown.at(-1)?.some(i => i.label.includes("Resume following"))).toBe(false);
  });

  it("makes only the selected run's masked draft available for review", async () => {
    responses.push({ ...target, run: { ...run, state: "failed" } }, { prompt: "Check file, line 2\nAPI_KEY=testPrivateValue\nPropose a change." });
    await invoke("AI help", "Investigate with AI");
    expect(h.calls.at(-1)).toEqual(["deploy", "investigate", "--id", run.id, "--json"]);
    expect(draft).toHaveBeenCalledWith("Check file, line 2 <redacted> Propose a change.");
    expect(h.errors).toEqual([]);
    responses.push({ ...target, run: { ...run, state: "failed" } }, { prompt: "Fix this repo and validate.\nTOKEN=doNotInclude" });
    await invoke("AI help", "Fix and test with AI");
    expect(h.calls.at(-1)).toEqual(["deploy", "investigate", "--id", run.id, "--fix", "--json"]);
    expect(draft).toHaveBeenLastCalledWith("Fix this repo and validate. <redacted>");
    expect(draft).toHaveBeenCalledTimes(2);
    responses.push({ ...target, run: { ...run, state: "failed" } });
    await invoke("AI help");
    expect(draft).toHaveBeenCalledTimes(2);
  });

  it("opens a masked failed-step log, a specific step and the complete deployment as separate commands", async () => {
    const steps = [{ ...apply, status: "succeeded", level: "read", name: "Read input" }, { ...apply, index: 2, status: "failed" }];
    const failed = { ...target, run: { ...run, state: "failed", steps } };
    const log = { id: run.id, step: 2, lines: ["Line two", "token=doNotInclude"] };
    responses.push(failed, log);
    await invoke("Show failed step log");
    expect(h.calls.at(-1)).toEqual(["deploy", "logs", "--id", run.id, "--step", "2", "--json"]);
    expect(h.documents[0]).toContain("Line two");
    expect(h.documents[0]).toContain("Publish");
    expect(h.documents[0]).not.toContain("doNotInclude");
    responses.push(failed, { ...log, step: 1, lines: ["Line one"] });
    await invoke("View steps", "Read input", "Show step log");
    expect(h.calls.at(-1)).toEqual(["deploy", "logs", "--id", run.id, "--step", "1", "--json"]);
    expect(h.documents[1]).toContain("Line one");
    responses.push(failed, { id: run.id, lines: ["Full log"] });
    await invoke("Show deployment log");
    expect(h.calls.at(-1)).toEqual(["deploy", "logs", "--id", run.id, "--json"]);
    expect(h.documents[2]).toContain("Full log");
    responses.push(failed, { ...log, step: 1 });
    await invoke("Show failed step log");
    expect(h.errors.at(-1)).toContain("unavailable");
    expect(h.documents).toHaveLength(3);
  });

  it("opens the local error archive without transferring a log or recording an unverified solution", async () => {
    responses.push({ ...target, run: { ...run, state: "failed" } });
    await invoke("Mijn kennis");
    expect(h.command).toHaveBeenCalledWith("dpek.recall", { kind: "error" });
    expect(h.calls).toEqual([["deploy", "status", "--json"]]);
    expect(draft).not.toHaveBeenCalled();
  });

  it("rejects a branch switch and ignores simultaneous repeated clicks", async () => {
    responses.push({ ...target, branch: "feature/other" });
    h.confirm = true;
    await Promise.all([invoke("Validate locally"), invoke()]);
    expect(h.calls).toEqual([["deploy", "status", "--json"]]);
    expect(h.errors[0]).toContain("current branch changed");
  });
});
