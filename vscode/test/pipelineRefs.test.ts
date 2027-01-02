import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { managePipelineRefs } from "../src/pipelineRefs";
import { sh, write } from "./gitHelpers";

const h = vi.hoisted(() => ({
  file: "", trusted: true, dirty: false, choices: [] as string[],
  quick: vi.fn(), input: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
}));
vi.mock("vscode", () => ({
  ProgressLocation: { Window: 1 },
  workspace: {
    get isTrusted() { return h.trusted; },
    get textDocuments() { return [{ uri: { fsPath: h.file, scheme: "file" }, isDirty: h.dirty }]; },
  },
  window: {
    get activeTextEditor() { return { document: { uri: { fsPath: h.file, scheme: "file" } } }; },
    withProgress: (_: unknown, task: () => Promise<unknown>) => task(),
    showQuickPick: h.quick, showInputBox: h.input, showInformationMessage: h.info, showWarningMessage: h.warn, showErrorMessage: h.error,
  },
}));
const file = "ci/build job.yml";
const shared = { alias: "shared", name: "lab/templates", ref: "refs/heads/main", selected: "main", line: 6, editable: true,
  source: file + ":6", branches: ["main", "feature/try"], commit: "a".repeat(40) };
const self = { ...shared, alias: "self", name: "consumer", editable: false, line: 1, source: "Active checkout" };
const external = { ...shared, alias: "vendor", editable: false, ref: "refs/tags/v1", selected: "", issue: "External repository." };
const selection = "feature/try";
const next = { ...shared, selected: selection, source: "Temporary selection", commit: "b".repeat(40) };
const change = { alias: "shared", line: shared.line, from: shared.ref, to: "refs/heads/feature/try" };
const state = { file, branch: "main", notes: [], issues: [], refs: [self, shared, external], changes: [], fingerprint: "a".repeat(64), written: false };
const preview = { ...state, refs: [self, next, external], changes: [change], fingerprint: "c".repeat(64) };
const validate = vi.fn();
const read = vi.fn(async (_args: string[], _cwd: string) => JSON.stringify(state));
let root: string;
const command = (...flags: string[]) => [["pipeline", "refs", "--file", h.file, ...flags, "--json"], root];
const select = ["--set", "shared=" + selection];
const pick = (...items: string[]) => { h.choices.push(...items); return managePipelineRefs(read, validate); };
const save = () => pick("shared", selection, "Preview YAML");

describe("Pipeline branches on a checkout without Deploy support", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pipeline refs "));
    sh(root, "init", "-q", "-b", "main");
    write(root, file, "trigger: none\n");
    Object.assign(h, { file: join(root, file), trusted: true, dirty: false, choices: [] });
    vi.resetAllMocks();
    read.mockResolvedValue(JSON.stringify(state));
    h.quick.mockImplementation(async (rows: { label: string }[]) => {
      const match = h.choices.shift();
      return match && rows.find(row => row.label.includes(match));
    });
    h.warn.mockResolvedValue("Save YAML change");
  });
  afterEach(() => rmSync(root, { force: true, recursive: true }));

  it("uses only cached refs on open, shows the source and hash, and refreshes only on request", async () => {
    await pick("shared", "View current");
    expect(read.mock.calls).toEqual([command()]);
    const details = JSON.stringify(h.info.mock.calls);
    for (const item of [shared.name, shared.ref, shared.source, shared.commit]) expect(details).toContain(item);
    await pick("Refresh branches");
    expect(read.mock.calls).toEqual([command(), command(), command("--branches")]);
    expect(h.warn).not.toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
  });

  it("suggests the exact checkout branch first, even with an older unsorted list, without silently starting a test", async () => {
    const active = "feature/123/updates";
    const repo = { ...shared, branches: ["updates", "main", "feature/123/Updates", active] };
    const local = { ...self, ref: active, selected: active, branches: ["main", active] };
    read.mockResolvedValue(JSON.stringify({ ...state, branch: active, refs: [local, repo] }));
    await pick("shared", active);
    const options = h.quick.mock.calls[1][0];
    expect(options[0]).toMatchObject({ label: "$(git-branch) " + active, value: active, description: "Suggested · current Git branch" });
    expect(options[0].detail).toContain(shared.ref);
    expect(options.filter((r: { value?: string }) => r.value === active)).toHaveLength(1);
    expect(read.mock.calls).toEqual([command()]);
    expect(validate).not.toHaveBeenCalled();
    expect(h.warn).not.toHaveBeenCalled();
    await pick("shared", active, "Validate once");
    expect(validate).toHaveBeenCalledWith(root, active, file, expect.objectContaining({ alias: "shared", selected: active, ref: shared.ref }));
    expect(read.mock.calls).toEqual([command(), command()]);
  });

  it("shows an exact match as already selected for both self and an existing YAML ref without changing either", async () => {
    const branch = "feature/try";
    const local = { ...self, ref: branch, selected: branch, suggested: branch };
    const dependency = { ...shared, ref: "refs/heads/" + branch, selected: branch, suggested: branch };
    read.mockResolvedValue(JSON.stringify({ ...state, branch, refs: [local, dependency] }));
    for (const ref of [local, dependency]) {
      await pick(ref.alias, branch);
      const options = h.quick.mock.calls.at(-1)![0];
      expect(options[0].description).toContain("already selected");
      expect(options[0].label).toContain(branch);
      expect(options[0].detail).toContain(ref === local ? "Active checkout" : dependency.ref);
      expect(options[0].value).toBeNull();
    }
    expect(read.mock.calls).toEqual([command(), command()]);
    expect(validate).not.toHaveBeenCalled();
    expect(h.warn).not.toHaveBeenCalled();
  });

  it("keeps the existing ref when the exact branch is unavailable, even with a stale CLI suggestion or a similar name", async () => {
    const branch = "feature/try";
    const local = { ...self, ref: branch, selected: branch, branches: ["main"] };
    const dependency = { ...shared, selected: "staging", ref: "refs/heads/staging", suggested: branch,
      branches: ["main", "try", "Feature/try", "feature/try-old", "staging"] };
    read.mockResolvedValue(JSON.stringify({ ...state, branch, refs: [local, dependency] }));
    await pick("shared", "Keep staging");
    const first = h.quick.mock.calls[1][0][0];
    expect(first).toMatchObject({ label: "$(check) Keep staging", value: null });
    expect(first.description).toContain(dependency.ref);
    expect(first.detail).toContain("feature/try is not cached");
    await pick("Refresh branches", "shared", "Keep staging");
    expect(h.quick.mock.calls.at(-1)![0][0].detail).toContain("feature/try is not visible in Azure DevOps");
    expect(read.mock.calls).toEqual([command(), command(), command("--branches")]);
    expect(h.warn).not.toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
    await pick("shared", "main", "Validate once");
    expect(validate).toHaveBeenCalledWith(root, branch, file, expect.objectContaining({ alias: "shared", selected: "main" }));
  });

  it("applies a refreshed suggestion only through the usual review and explicit confirmation", async () => {
    const branch = selection;
    const local = { ...self, ref: branch, selected: branch };
    const first = { ...state, branch, refs: [local, { ...shared, branches: ["main"] }] };
    const fresh = { ...first, refs: [local, { ...shared, suggested: branch }] };
    const proposed = { ...preview, branch, refs: [local, next] };
    read.mockResolvedValueOnce(JSON.stringify(first)).mockResolvedValueOnce(JSON.stringify(fresh))
      .mockResolvedValueOnce(JSON.stringify(proposed));
    h.warn.mockResolvedValueOnce(undefined);
    await pick("Refresh branches", "shared", branch, "Preview YAML");
    expect(h.quick.mock.calls[2][0][0].value).toBe(branch);
    expect(h.warn.mock.calls[0][1].detail).toContain(change.to);
    expect(read.mock.calls).toEqual([command(), command("--branches"), command(...select)]);
    expect(validate).not.toHaveBeenCalled();
  });

  it("checks a typed branch in the selected file and sends the exact preview fingerprint only on explicit save", async () => {
    read.mockResolvedValueOnce(JSON.stringify(state)).mockResolvedValueOnce(JSON.stringify(preview))
      .mockResolvedValueOnce(JSON.stringify({ ...preview, written: true }));
    h.input.mockResolvedValueOnce("refs/heads/" + selection);
    await pick("shared", "Enter a branch", "Preview YAML");
    expect(read.mock.calls).toEqual([command(), command(...select), command(...select, "--write", "--expect", preview.fingerprint)]);
    const detail = h.warn.mock.calls[0][1].detail;
    for (const item of [file, "Line 6", shared.name, change.from, change.to, next.commit, "No checkout"]) expect(detail).toContain(item);
    expect(h.error).not.toHaveBeenCalled();
    expect(h.info).toHaveBeenCalledWith(expect.stringContaining("Updated"));
    expect(validate).not.toHaveBeenCalled();
  });

  it("leaves files alone when cancelling at every stage, including the final dialog", async () => {
    await pick();
    await pick("shared");
    await pick("shared", "Enter a branch");
    await pick("shared", selection);
    h.warn.mockResolvedValueOnce(undefined);
    read.mockResolvedValueOnce(JSON.stringify(state)).mockResolvedValueOnce(JSON.stringify(preview));
    await save();
    expect(read.mock.calls).toEqual([command(), command(), command(), command(), command(), command(...select)]);
    expect(h.error).not.toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
  });

  it("keeps self out of local validation and editing and previews the published pipeline only with a valid ID", async () => {
    h.input.mockResolvedValueOnce("41");
    read.mockResolvedValueOnce(JSON.stringify(state)).mockResolvedValueOnce(JSON.stringify({ ...state,
      refs: [{ ...self, selected: selection }, shared], previewed: true, notes: ["No build was queued."] }));
    await pick("self", selection, "Preview on Azure");
    expect(read.mock.calls).toEqual([command(), command("--set", "self=feature/try", "--preview", "--definition", "41")]);
    expect(h.quick.mock.calls[2][0]).toHaveLength(1);
    expect(JSON.stringify(h.info.mock.calls)).toMatch(/#41.*No build was queued/);
    h.input.mockResolvedValueOnce("--write");
    await pick("self", selection, "Preview on Azure");
    expect(read).toHaveBeenCalledTimes(3);
    expect(h.warn).not.toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
  });

  it("blocks unsupported refs, invalid names, stale reports and injected options", async () => {
    await pick("vendor");
    expect(JSON.stringify(h.info.mock.calls)).toContain(external.issue);
    for (const invalid of ["--write", "../other", "refs/tags/v1", "a".repeat(40), "HEAD", "feat\nure", "x=y"]) {
      h.input.mockResolvedValueOnce(invalid);
      await pick("shared", "Enter a branch");
    }
    for (const stale of [{ file: "elsewhere.yml" }, { refs: [self, { ...shared, alias: "shared=other" }] },
      { refs: [self, { ...shared, alias: "Self" }] }, { refs: [{ ...self, editable: true }] }]) {
      read.mockResolvedValueOnce(JSON.stringify({ ...state, ...stale }));
      await pick();
    }
    expect(h.error).toHaveBeenCalledTimes(4);
    expect(read.mock.calls.every(([args]) => args.length === 5)).toBe(true);
    expect(h.warn).not.toHaveBeenCalled();
  });

  it("rejects changed source, line, resource, amount, destination, policy or fingerprint before displaying Save", async () => {
    const bad = [{ branch: "other" }, { changes: [{ ...change, line: 7 }] }, { changes: [{ ...change, from: "other" }] },
      { changes: [change, change] }, { changes: [{ ...change, to: "unexpected" }] }, { refs: [self, { ...next, name: "other" }] },
      { refs: [self, { ...next, commit: "" }] }, { written: true }, { fingerprint: "" }, { issues: ["Review required"] }];
    for (const patch of bad) {
      read.mockResolvedValueOnce(JSON.stringify(state)).mockResolvedValueOnce(JSON.stringify({ ...preview, ...patch }));
      await save();
    }
    expect(h.error).toHaveBeenCalledTimes(bad.length);
    expect(read).toHaveBeenCalledTimes(2 * bad.length);
    expect(h.warn).not.toHaveBeenCalled();
  });

  it("checks trust, unsaved edits and a newly dirty buffer before calling the CLI again", async () => {
    h.trusted = false;
    await pick();
    h.trusted = true; h.dirty = true;
    await pick();
    expect(read).not.toHaveBeenCalled();
    h.dirty = false;
    read.mockResolvedValueOnce(JSON.stringify(state)).mockResolvedValueOnce(JSON.stringify(preview));
    h.warn.mockImplementation(async () => { h.dirty = true; return "Save YAML change"; });
    await save();
    expect(read.mock.calls).toEqual([command(), command(...select)]);
    expect(h.error).toHaveBeenCalledTimes(3);
    expect(validate).not.toHaveBeenCalled();
  });

  it("reports CLI conflicts and unsupported versions without retrying a write or rendering secrets", async () => {
    read.mockResolvedValueOnce(JSON.stringify(state)).mockResolvedValueOnce(JSON.stringify(preview))
      .mockResolvedValueOnce(JSON.stringify({ error: "Changed revision · token=testPrivateValue" }));
    await save();
    expect(read).toHaveBeenCalledTimes(3);
    expect(h.error).toHaveBeenCalledWith(expect.stringContaining("Changed revision"));
    expect(JSON.stringify(h.error.mock.calls)).not.toContain("testPrivateValue");
    read.mockRejectedValueOnce(new Error("unknown option: --file"));
    await pick();
    expect(h.error).toHaveBeenLastCalledWith(expect.stringContaining("1.8.0"));
  });

  it("makes the command available from the palette, Explorer and editor for trusted local YAML files", () => {
    const { contributes } = JSON.parse(readFileSync(join(__dirname, "..", "package.json"), "utf8"));
    const command = "dpek.pipeline.refs";
    expect(contributes.commands.some((item: { command: string }) => item.command === command)).toBe(true);
    for (const menu of ["editor/context", "explorer/context"]) {
      const when = contributes.menus[menu].find((item: { command: string }) => item.command === command)?.when;
      for (const key of ["isWorkspaceTrusted", "resourceScheme == file", "resourceExtname"]) expect(when).toContain(key);
      expect(when).not.toContain("deploy");
    }
  });
});
