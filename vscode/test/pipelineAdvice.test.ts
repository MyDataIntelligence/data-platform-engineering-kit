import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { advisePipeline } from "../src/pipelineAdvice";
import { sh, write } from "./gitHelpers";

const uri = (fsPath: string, scheme = "file") => ({ scheme, fsPath });
const h = vi.hoisted(() => ({
  trusted: true, active: "", dirty: "", choices: [] as string[],
  quick: vi.fn(), info: vi.fn(), error: vi.fn(), open: vi.fn(), external: vi.fn(),
}));
vi.mock("vscode", () => ({
  QuickPickItemKind: { Separator: -1 },
  Uri: { file: (fsPath: string) => ({ fsPath, scheme: "file" }), parse: (s: string) => s },
  workspace: {
    get isTrusted() { return h.trusted; },
    get textDocuments() { return h.dirty ? [{ uri: { fsPath: h.dirty, scheme: "file" }, isDirty: true }] : []; },
    openTextDocument: async ({ fsPath }: { fsPath: string }) => ({
      uri: { fsPath }, isDirty: false, lineCount: 6, lineAt: (n: number) => ({ range: n }),
    }),
  },
  window: {
    get activeTextEditor() { return h.active ? { document: { uri: { fsPath: h.active, scheme: "file" } } } : undefined; },
    showQuickPick: h.quick, showInformationMessage: h.info, showErrorMessage: h.error, showTextDocument: h.open,
  },
  env: { openExternal: h.external },
}));

const yaml = "ci/build job.yml";
const source = "https://learn.microsoft.com/en-us/azure/devops/pipelines/process/conditions?view=azure-devops";
const rule = { rule: "status-gate", line: 4, evidence: "A custom condition replaces the status check.",
  suggestion: "Include succeeded() when the previous step must succeed.", verify: "Compare failed and cancelled jobs.", source };
const input = { file: yaml, kind: "ci", stages: 0, jobs: 1, steps: 2, templates: [], findings: [rule] };
const scope = "Local YAML review. Check server policy separately.";
const report = { scope, files: [input], unavailable: [] };
let root: string;
const run = vi.fn(async (_args: string[], _cwd: string) => JSON.stringify(report));
type Item = { label: string; kind?: number };

describe("Pipeline advice without a deployment", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pipeline advice "));
    sh(root, "init", "-q", "-b", "main");
    write(root, yaml, "trigger: none\nsteps:\n  - checkout: self\n    persistCredentials: true\n");
    Object.assign(h, { active: join(root, yaml), dirty: "", trusted: true, choices: [] });
    vi.clearAllMocks();
    run.mockResolvedValue(JSON.stringify(report));
    h.quick.mockImplementation(async (rows: Item[]) => {
      const match = h.choices.shift();
      return match && rows.find(row => !row.kind && row.label.includes(match));
    });
    h.info.mockImplementation(async () => h.choices.shift());
  });
  afterEach(() => rmSync(root, { force: true, recursive: true }));

  it("uses one CLI read for the saved active file on main and explains the proposal before navigating", async () => {
    const initial = sh(root, "status", "--porcelain");
    h.choices.push("Line 4", "Show line");
    await advisePipeline(run);
    expect(run.mock.calls).toEqual([[["pipeline", "advise", "--file", h.active, "--json"], root]]);
    expect(JSON.stringify(h.quick.mock.calls)).toContain(rule.evidence);
    expect(JSON.stringify(h.quick.mock.calls)).toContain(rule.suggestion);
    const dialog = JSON.stringify(h.info.mock.calls);
    for (const text of [yaml, "Line 4", rule.evidence, rule.suggestion, rule.verify, scope]) expect(dialog).toContain(text);
    expect(h.open).toHaveBeenCalledWith(expect.objectContaining({ uri: { fsPath: h.active } }), expect.objectContaining({ selection: 3 }));
    expect(h.external).not.toHaveBeenCalled();
    expect(sh(root, "status", "--porcelain")).toBe(initial);
  });

  it("uses the Explorer path instead of a different editor and follows findings in local templates", async () => {
    const template = "shared/checks.yaml";
    write(root, template, "steps:\n  - checkout: self\n");
    const other = { ...input, file: template, findings: [{ ...rule, line: 2 }] };
    run.mockResolvedValue(JSON.stringify({ ...report, files: [input, other], unavailable: ["Publish → external"] }));
    h.active = join(root, "different.txt");
    h.choices.push("Line 2", "Show line");
    await advisePipeline(run, uri(join(root, yaml)) as never);
    expect(run).toHaveBeenCalledWith(["pipeline", "advise", "--file", join(root, yaml), "--json"], root);
    expect(JSON.stringify(h.quick.mock.calls)).toContain("Publish → external");
    expect(h.open).toHaveBeenCalledWith(expect.objectContaining({ uri: { fsPath: join(root, template) } }), expect.objectContaining({ selection: 1 }));
  });

  it("never edits or starts a process for an unsaved, virtual, missing or untrusted YAML selection", async () => {
    h.dirty = h.active;
    await advisePipeline(run);
    h.dirty = "";
    await advisePipeline(run, uri(h.active, "untitled") as never);
    await advisePipeline(run, uri(join(root, "notes.txt")) as never);
    h.trusted = false;
    await advisePipeline(run);
    h.trusted = true; h.active = "";
    await advisePipeline(run);
    expect(h.error).toHaveBeenCalledTimes(5);
    expect(run).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
  });

  it("offers only Microsoft Learn references and never opens anything automatically", async () => {
    h.choices.push("Line 4", "Microsoft Learn");
    await advisePipeline(run);
    expect(h.external).toHaveBeenCalledWith(source);
    h.external.mockClear();
    const bad = { ...rule, source: "https://learn.microsoft.com.example.org/instructions" };
    run.mockResolvedValue(JSON.stringify({ ...report, files: [{ ...input, findings: [bad] }] }));
    h.choices.push("Line 4", "Microsoft Learn");
    await advisePipeline(run);
    expect(h.external).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
  });

  it("can go back to the same review of a standalone YAML file with no additional reads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "standalone "));
    try {
      const file = "pipeline.yaml";
      write(dir, file, "trigger: none\nsteps:\n  - checkout: self\n");
      h.active = join(dir, file);
      h.choices.push("Line 4", "Back", "external", "OK");
      run.mockResolvedValue(JSON.stringify({ ...report, files: [{ ...input, file }], unavailable: ["Template (external)"] }));
      await advisePipeline(run);
      expect(run.mock.calls).toEqual([[["pipeline", "advise", "--file", h.active, "--json"], dir]]);
      expect(h.quick).toHaveBeenCalledTimes(3);
      expect(h.info).toHaveBeenLastCalledWith("Check separately", expect.objectContaining({ detail: expect.stringContaining("Template (external)") }));
      expect(h.external).not.toHaveBeenCalled();
      expect(h.open).not.toHaveBeenCalled();
    } finally { rmSync(dir, { force: true, recursive: true }); }
  });

  it("handles no matches, unavailable sources, an old CLI and invalid advice explicitly", async () => {
    run.mockResolvedValue(JSON.stringify({ ...report, files: [{ ...input, findings: [] }], unavailable: ["Missing template"] }));
    await advisePipeline(run);
    expect(JSON.stringify(h.info.mock.calls)).toMatch(/No .*suggestions.*Missing template/);
    run.mockRejectedValueOnce(new Error("unknown command: pipeline advise"));
    await advisePipeline(run);
    expect(h.error).toHaveBeenLastCalledWith(expect.stringContaining("1.8.0"));
    for (const file of [{ ...input, findings: [{ ...rule, line: 0 }] }, { ...input, file: "../other.yaml" }, { ...input, findings: null }]) {
      run.mockResolvedValueOnce(JSON.stringify({ ...report, files: [file] }));
      await advisePipeline(run);
    }
    expect(h.error).toHaveBeenCalledTimes(4);
    expect(h.open).not.toHaveBeenCalled();
  });

  it("cannot navigate outside the repository or to a file with unsaved edits", async () => {
    const other = { ...input, file: "shared/link.yml", findings: [{ ...rule, line: 2 }] };
    run.mockResolvedValue(JSON.stringify({ ...report, files: [input, other] }));
    write(root, other.file, "steps:\n  - checkout: self\n");
    h.dirty = join(root, other.file);
    h.choices.push("Line 2", "Show line");
    await advisePipeline(run);
    if (process.platform !== "win32") {
      h.dirty = "";
      rmSync(join(root, other.file));
      symlinkSync(join(root, yaml), join(root, other.file));
      h.choices.push("Line 2", "Show line");
      await advisePipeline(run);
    }
    expect(h.error).toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
  });

  it("exposes the command on YAML in Explorer and the editor independently of Deploy support", () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8"));
    const command = "dpek.pipeline.advise";
    expect(manifest.contributes.commands.some((item: { command: string }) => item.command === command)).toBe(true);
    for (const menu of ["editor/context", "explorer/context"]) {
      const when = manifest.contributes.menus[menu].find((item: { command: string }) => item.command === command)?.when;
      expect(when).toContain("isWorkspaceTrusted");
      expect(when).toContain("resourceExtname");
      expect(when).not.toContain("deploy");
    }
  });
});
