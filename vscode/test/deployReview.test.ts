import { mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeployReview, reviewable } from "../src/deployReview";
import { deployPlan, expectedSnapshot, type DeployPlan } from "../src/deployModel";
import { sh, write } from "./gitHelpers";

const h = vi.hoisted(() => ({
  html: "", trusted: true, dirty: "", warning: vi.fn(), editor: vi.fn(), create: vi.fn(),
  receive: async (_msg: unknown) => {}, closed: false,
}));
vi.mock("vscode", () => ({
  ViewColumn: { Active: 1, Beside: 2 },
  Uri: { file: (fsPath: string) => ({ fsPath }) },
  workspace: {
    get isTrusted() { return h.trusted; },
    get textDocuments() { return [{ uri: { scheme: "file", fsPath: h.dirty }, isDirty: true }]; },
  },
  window: {
    showWarningMessage: h.warning, showTextDocument: h.editor,
    createWebviewPanel(...args: unknown[]) {
      h.create(...args);
      let close: () => void;
      return {
        webview: {
          set html(value: string) { h.html = value; },
          onDidReceiveMessage(f: typeof h.receive) { h.receive = f; },
        },
        onDidDispose(f: () => void) { close = f; },
        dispose() { h.closed = true; close(); },
      };
    },
  },
}));

const yaml = "ci/checks.yml";
const shared = "c".repeat(40);
const step = { index: 1, name: "Check <changes>", status: "pending", level: "local", file: "ci/job.yaml", script: "shared/scripts/validate.py" };
const plan = {
  repo: "consumer", branch: "feature/one", supported: true, kind: "ci" as const, yaml, snapshot: "a".repeat(40),
  reviewRequired: true as const, fingerprint: "b".repeat(64), targetBranch: "staging", overrides: { shared: "feature/one" },
  dependencies: { shared }, route: ["lab/consumer/ci/checks.yml", "lab/shared/ci/tests.yaml"],
  refs: [{ alias: "shared", name: "lab/shared", ref: "main", selected: "feature/one", source: "ci/checks.yml:6", commit: shared }],
  steps: [step], changes: [], issues: ["first use"], remaining: ["Remote CI"],
  notes: ["Observe the branch policy.", "<script>unsafe()</script>", "token=hideMePlease"],
};
const accepted: DeployPlan = { ...plan, reviewRequired: undefined, issues: [] };
const viewId = () => h.html.match(/nonce="([a-f0-9]+)"/)?.[1];
const send = (action: string, view = viewId()) => h.receive({ view, action, args: ["--remote"], yaml: "/other.yml" });

describe("Review a saved local pipeline", () => {
  let root: string, review: DeployReview;
  const accept = vi.fn(async (_args: string[]) => accepted);
  const next = { label: "Preview changes", open: vi.fn(async () => undefined) };
  const open = () => review.open(root, plan, accept, next);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "deploy-review-"));
    sh(root, "init", "-q", "-b", plan.branch);
    write(root, yaml, "trigger: none");
    review = new DeployReview();
    vi.clearAllMocks();
    Object.assign(h, { html: "", trusted: true, dirty: "", closed: false });
    h.warning.mockResolvedValue("I reviewed this plan");
  });
  afterEach(() => {
    review.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  it("only offers acceptance for the dedicated single review issue on a valid plan", () => {
    expect(reviewable(plan, yaml)).toBe(true);
    expect(reviewable(plan, "elsewhere.yml")).toBe(false);
    for (const patch of [
      { reviewRequired: undefined }, { supported: false }, { issues: [] }, { issues: ["first use", "other"] },
      { fingerprint: "A".repeat(64) }, { fingerprint: "a".repeat(63) }, { snapshot: "a".repeat(39) },
      { yaml: "../job.yml" }, { kind: "template" as const }, { steps: [] }, { steps: [{ ...step, status: "blocked" }] },
      { steps: [{ ...step, script: "code()" }] }, { targetBranch: "--remote" }, { dependencies: { shared: "unpinned" } },
      { overrides: { shared: "unresolved" } }, { refs: [] },
    ]) expect(reviewable({ ...plan, ...patch }, patch.yaml ?? yaml)).toBe(false);
    expect(() => deployPlan({ ...plan, issues: [] })).toThrow("Incomplete");
    expect(() => expectedSnapshot({ ...plan, issues: [] })).toThrow();
  });

  it("displays the source paths, actions, warnings and pins with inert text, never raw code", async () => {
    const deep = "directory/".repeat(36) + "other.yml";
    await review.open(root, { ...plan, route: [deep + " · main"], steps: [{ ...step, file: deep }] }, accept, next);
    expect(h.create.mock.calls[0][3]).toMatchObject({ localResourceRoots: [], enableCommandUris: false });
    for (const fragment of ["default-src 'none'", deep, plan.yaml, step.script, "Check &lt;changes&gt;", "feature/one",
      "Remote CI", plan.fingerprint, plan.snapshot, shared, "OS permissions", "outside a sandbox", "installable dependencies",
      "Observe the branch policy.", "Inspect the actual YAML"]) expect(h.html).toContain(fragment);
    expect(h.html).not.toContain("<script>unsafe()");
    expect(h.html).not.toContain("hideMePlease");
    expect(h.html).not.toContain("trigger: none");
    await send("yaml");
    expect(h.editor).toHaveBeenCalledWith({ fsPath: join(root, yaml) }, { viewColumn: 2, preview: false });
    await send("confirm", "other-view");
    await send("next");
    expect(h.warning).not.toHaveBeenCalled();
    await send("close");
    await send("confirm");
    expect(h.closed).toBe(true);
    expect(accept).not.toHaveBeenCalled();
    expect(next.open).not.toHaveBeenCalled();
  });

  it("requires a separate acknowledgement, pins arguments and never starts after saving", async () => {
    h.warning.mockResolvedValueOnce(undefined);
    await open();
    const id = viewId();
    expect(id).toHaveLength(36);
    await send("confirm");
    expect(accept).not.toHaveBeenCalled();
    expect(h.warning.mock.calls[0][1].modal).toBe(true);
    expect(h.warning.mock.calls[0][1].detail).toContain("code, imports and installable dependencies");
    await send("confirm");
    expect(accept.mock.calls).toEqual([[["accept", "--fingerprint", plan.fingerprint, "--expect-snapshot", plan.snapshot,
      "--yaml", yaml, "--target-branch", "staging", "--repo-ref", "shared=feature/one"]]]);
    expect(h.html).toContain("Review saved on this PC");
    await send("next", id);
    await send("confirm");
    expect(next.open).not.toHaveBeenCalled();
    await send("next");
    expect(next.open).toHaveBeenCalledOnce();
    expect(accept).toHaveBeenCalledOnce();
    expect(h.closed).toBe(true);
  });

  it("rechecks trust, unsaved edits and the Git branch before writing", async () => {
    h.trusted = false;
    await expect(open()).rejects.toThrow("Restricted Mode");
    h.trusted = true;
    await open();
    h.trusted = false;
    await send("confirm");
    expect(h.html).toContain("Restricted Mode");
    h.trusted = true;
    await open();
    h.dirty = join(root, yaml);
    await send("confirm");
    expect(h.html).toContain("Save your YAML changes");
    h.dirty = "";
    await open();
    sh(root, "symbolic-ref", "HEAD", "refs/heads/feature/different");
    await send("confirm");
    expect(h.html).toContain("current branch changed");
    expect(accept).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")("refuses a saved file replaced by a symlink", async () => {
    await open();
    write(root, "new.yml", "trigger: none");
    unlinkSync(join(root, yaml));
    symlinkSync(join(root, "new.yml"), join(root, yaml));
    await send("confirm");
    expect(h.html).toContain("path now contains a link");
    expect(accept).not.toHaveBeenCalled();
  });

  it("ignores a second click and abandons a pending confirmation after closing", async () => {
    let finish!: (button: string) => void;
    h.warning.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    await open();
    const first = send("confirm");
    await send("confirm");
    review.dispose();
    finish("I reviewed this plan");
    await first;
    expect(h.warning).toHaveBeenCalledOnce();
    expect(accept).not.toHaveBeenCalled();
  });

  it("does not claim success after a stale snapshot, changed response or CLI error", async () => {
    for (const answer of [{ ...accepted, snapshot: shared }, { ...accepted, fingerprint: "0".repeat(64) }, plan]) {
      accept.mockResolvedValueOnce(answer);
      await open();
      await send("confirm");
      expect(h.html).toContain("Review could not be confirmed");
      expect(h.html).not.toContain("data-action=\"confirm\"");
    }
    accept.mockRejectedValueOnce(new Error("Snapshot has changed"));
    await open();
    await send("confirm");
    expect(h.html).toContain("Snapshot has changed");
    expect(next.open).not.toHaveBeenCalled();
  });
});
