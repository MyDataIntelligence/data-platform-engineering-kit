import { describe, expect, it, vi } from "vitest";
import { pipelineBranches } from "../../plugins/opencode2-sidebar/pipeline-refs.ts";
import { pipelineInfo, validPlan, type DeployPlan } from "../../plugins/opencode2-sidebar/deploy.ts";
import { actions } from "../../plugins/opencode2-sidebar/view.ts";
import { shortcut } from "../../plugins/opencode2-sidebar/panel.ts";

const file = "cicd/ci_pipeline.yaml";
const branch = "feature/checkout";
const selected = "feature/alternate";
const id = "ses_test";
const dir = "/demo/subfolder";
const fingerprint = "a".repeat(64), refFingerprint = "b".repeat(64);
const sha = "1".repeat(40), commit = "2".repeat(40);
const shared = { alias: "shared", name: "test/templates", line: 7, ref: "refs/heads/main", selected: "main", editable: true, source: "yaml", branches: ["main", selected], commit };
const self = { ...shared, alias: "self", name: "test/demo", line: 0, selected: branch, ref: "refs/heads/" + branch, source: "checkout", editable: false, branches: [branch] };
const initial = { branch, file, refs: [self, shared], changes: [], issues: [], notes: [], fingerprint, written: false };
const change = { alias: "shared", line: 7, from: shared.ref, to: "refs/heads/" + selected };
const preview = { ...initial, changes: [change], refs: [self, { ...shared, selected, source: "override" }] };
const plan: DeployPlan = { repo: "demo", yaml: file, branch, supported: true, steps: [], issues: [], notes: [], refs: preview.refs, snapshot: sha, refFingerprint };
const read = ["pipeline", "refs", "--file", file];
const flags = ["--set", "shared=" + selected, "--no-fetch"];
const validate = ["--yaml", file, "--repo-ref", "shared=" + selected, "--no-fetch"];
const choose = ["ref:shared", "branch:" + selected];
const options = { files: [{ file, kind: "ci" }], unavailable: [] };

function setup(sequence: (string | undefined)[] = [], outputs: unknown[] = []) {
  const cli = vi.fn(async (_dir: string, _args: string[]) => JSON.stringify(outputs.shift()));
  const select = vi.fn(async (_q: { current?: string; placeholder?: string; options: { value: string; title: string; category?: string }[] }) => sequence.shift());
  const confirm = vi.fn(async (_q: { message: string }) => true);
  const prompt = vi.fn(async (): Promise<string | undefined> => undefined);
  const alert = vi.fn(async (_q: { message: string }) => {});
  const toast = vi.fn();
  const ui = { dialog: { select, confirm, prompt, alert }, toast: { show: toast } } as unknown as Parameters<typeof pipelineBranches>[0]["ui"];
  const current = vi.fn(() => true);
  const active = vi.fn(() => branch);
  const inspectCode = vi.fn(async (_rows: unknown) => true);
  const saved = vi.fn(), validated = vi.fn();
  const open = pipelineBranches({ ui, cli, current, branch: active, saved, validated, inspectCode });
  const commands = () => cli.mock.calls.map(([cwd, args]) => {
    expect(cwd).toBe(dir);
    expect(args.at(-1)).toBe("--json");
    return args.slice(0, -1);
  });
  return { cli, select, prompt, alert, confirm, toast, current, active, saved, validated, commands, inspectCode, show: () => open(dir, id) };
}

describe("OpenCode pipeline branches", () => {
  it("offers a local work shortcut outside deploy and lists the current checkout and YAML refs without a network request", async () => {
    expect(shortcut("werk", actions({ repo: true, branch: "main" }), "=")).toMatchObject({ command: "pipeline-refs", local: true });
    expect(shortcut("visual", actions({ repo: true }), "=")).toBeUndefined();
    const h = setup([file, "ref:self"], [options, initial]);
    expect(h.cli).not.toHaveBeenCalled();
    await Promise.all([h.show(), h.show()]);
    expect(h.commands()).toEqual([["pipeline", "advise", "--all"], read]);
    expect(JSON.stringify(h.select.mock.calls)).toContain("ref:shared");
    expect(h.alert.mock.calls[0][0].message).toContain(branch);
    expect(h.confirm).not.toHaveBeenCalled();
  });
  it("suggests the exact current branch first, retains the declared ref and waits for an explicit action", async () => {
    const ref = { ...shared, branches: ["main", selected, branch] };
    const h = setup([file, "ref:shared", "branch:" + branch, "ref:shared", "keep"], [options, { ...initial, refs: [self, ref] }]);
    await h.show();
    const picker = h.select.mock.calls[2][0];
    expect(picker.placeholder).toContain(shared.ref);
    expect(picker.current).toBe("branch:" + branch);
    expect(picker.options[0]).toMatchObject({ title: branch, value: picker.current, category: "Huidige branch · voorgesteld" });
    expect(picker.options.map(o => o.value)).toContain("branch:" + selected);
    expect(h.select.mock.calls[3][0].options.map(o => o.value)).toContain("review");
    expect(h.select.mock.calls[4][0].options[0].category).toBe("Huidige branch · al gekozen");
    expect(h.select.mock.calls[5][0].options.map(o => o.value)).not.toContain("review");
    expect(h.commands()).toHaveLength(2);
    expect(h.confirm).not.toHaveBeenCalled();
  });
  it("identifies an existing match without inventing a pending change", async () => {
    const ref = { ...shared, ref: "refs/heads/" + branch, selected: branch, suggested: branch, branches: [branch, "main"] };
    const h = setup([file, "ref:shared", "branch:" + branch], [options, { ...initial, refs: [self, ref] }]);
    await h.show();
    expect(h.select.mock.calls[2][0].options[0]).toMatchObject({ title: branch, category: "Huidige branch · al in YAML" });
    expect(h.select.mock.calls[3][0].options.map(o => o.value)).not.toContain("review");
    expect(h.commands()).toHaveLength(2);
  });
  it("offers to retain YAML when short names, case, prefixes or stale suggestions do not match", async () => {
    const ref = { ...shared, suggested: branch, branches: ["main", "checkout", "Feature/checkout", branch + "-other"] };
    for (const choice of ["keep", "branch:" + branch, undefined]) {
      const h = setup([file, "ref:shared", choice], [options, { ...initial, refs: [self, ref] }]);
      await h.show();
      const picker = h.select.mock.calls[2][0];
      expect(picker.current).toBeUndefined();
      expect(picker.options[0]).toMatchObject({ value: "keep", category: "Niet in lijst · " + branch });
      expect(picker.options.map(o => o.value)).not.toContain("branch:" + branch);
      expect(h.select.mock.calls[3][0].options.map(o => o.value)).not.toContain("test");
      expect(h.commands()).toHaveLength(2);
    }
  });
  it("suggests self only when listed and never starts a preview on an absent branch", async () => {
    for (const match of [true, false]) {
      const ref = { ...self, branches: match ? ["main", branch] : ["main"] };
      const h = setup([file, "server", match ? "branch:" + branch : "keep"], [options, { ...initial, refs: [ref, shared] }]);
      await h.show();
      const picker = h.select.mock.calls[2][0];
      expect(picker.current).toBe(match ? "branch:" + branch : undefined);
      expect(picker.options[0].value).toBe(match ? "branch:" + branch : "keep");
      expect(picker.options[0].category).toBe(match ? "Huidige branch · self" : "Niet in lijst · " + branch);
      expect(h.prompt).toHaveBeenCalledTimes(match ? 1 : 0);
      expect(h.commands()).toHaveLength(2);
    }
  });
  it("reviews the exact YAML change and writes only the approved fingerprint", async () => {
    const h = setup([file, ...choose, "review"], [options, initial, preview, { ...preview, written: true }]);
    await h.show();
    expect(h.commands().slice(2)).toEqual([[...read, ...flags], [...read, ...flags, "--write", "--expect", fingerprint]]);
    for (const text of [file, "shared", "regel 7", change.from, change.to, commit]) expect(h.confirm.mock.calls[0][0].message).toContain(text);
    expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: "YAML opslaan?", label: { confirm: "Opslaan" } });
    expect(h.saved).toHaveBeenCalledOnce();
    expect(h.validated).not.toHaveBeenCalled();
  });
  it("leaves files unchanged after cancel or a checkout change during review", async () => {
    for (const moved of [false, true]) {
      const h = setup([file, ...choose, "review"], [options, initial, preview]);
      h.confirm.mockImplementation(async () => { if (moved) h.active.mockReturnValue("main"); return moved; });
      await h.show();
      expect(h.commands().at(-1)).toEqual([...read, ...flags]);
      expect(h.saved).not.toHaveBeenCalled();
    }
  });
  it("reviews multiple choices together and never retries a write rejected due to concurrent edits", async () => {
    const second = { ...shared, alias: "build", name: "test/other", line: 12 };
    const proposed = { ...preview, refs: [...preview.refs, { ...second, selected }],
      changes: [...preview.changes, { ...change, alias: "build", line: 12 }] };
    const h = setup([file, ...choose, "ref:build", "branch:" + selected, "review"], [
      options, { ...initial, refs: [...initial.refs, second] }, proposed, { error: "The branch or YAML changed since the preview." },
    ]);
    await h.show();
    const args = [...read, "--set", "shared=" + selected, "--set", "build=" + selected, "--no-fetch"];
    expect(h.commands().slice(2)).toEqual([args, [...args, "--write", "--expect", fingerprint]]);
    expect(h.confirm.mock.calls[0][0].message).toContain("build · regel 12");
    expect(h.alert.mock.calls[0][0].message).toContain("YAML changed");
    expect(h.saved).not.toHaveBeenCalled();
  });
  it("forgets provisional choices on clear and never changes the active checkout", async () => {
    const h = setup([file, ...choose, "clear", "review"], [options, initial]);
    await h.show();
    expect(h.select.mock.calls.at(-1)?.[0].options.map(o => o.value)).not.toContain("review");
    expect(h.commands()).toHaveLength(2);
    expect(h.confirm).not.toHaveBeenCalled();
  });
  it("starts only a one-off local validation pinned to the reviewed snapshot and repository refs", async () => {
    const run = { ...plan, id: "run", state: "running", mode: "validate", source: "worktree", started: "2027-01-01" };
    const h = setup([file, ...choose, "test"], [options, initial, plan, { ...plan, run }]);
    await h.show();
    expect(h.commands().slice(2)).toEqual([["deploy", "--dry-run", ...validate],
      ["deploy", "validate", ...validate, "--expect-snapshot", sha, "--expect-refs", refFingerprint]]);
    for (const text of [file, "shared", selected, commit, sha]) expect(h.confirm.mock.calls[0][0].message).toContain(text);
    expect(h.saved).not.toHaveBeenCalled();
    expect(h.validated).toHaveBeenCalledWith(id);
  });
  it("carries the exact offline temporary refs through review and asks for a new action before validation", async () => {
    const gated = { ...plan, reviewRequired: true, fingerprint, overrides: { shared: selected }, issues: ["first use"],
      steps: [{ name: "check", status: "pending", level: "local", index: 1, file }], dependencies: { shared: commit } };
    for (const allowed of [true, false]) {
      const current = allowed ? gated : { ...gated, overrides: { shared: "other" } };
      const h = setup([file, ...choose, "test"], [options, initial, current, { ...gated, reviewRequired: false, issues: [] }]);
      await h.show();
      expect(h.commands().slice(2)).toEqual([["deploy", "--dry-run", ...validate],
        ...(allowed ? [["deploy", "accept", "--fingerprint", fingerprint, "--expect-snapshot", sha, ...validate]] : [])]);
      expect(h.inspectCode).toHaveBeenCalledTimes(allowed ? 1 : 0);
      if (allowed) expect(h.select.mock.calls.at(-1)?.[0].options[0].value).toBe("test");
      expect(h.validated).not.toHaveBeenCalled();
      expect(h.saved).not.toHaveBeenCalled();
    }
  });
  it("can request published branches and type a branch with no implicit write", async () => {
    const h = setup([file, "refresh", "ref:shared", "type", "review"], [options, initial, initial, preview]);
    h.prompt.mockResolvedValueOnce("refs/heads/" + selected);
    h.confirm.mockResolvedValue(false);
    await h.show();
    expect(h.commands().slice(2)).toEqual([[...read, "--branches"], [...read, "--set", "shared=" + selected]]);
  });
  it("never runs on cancelled, missing, mismatched, blocked or malformed validation previews", async () => {
    for (const data of [plan, { ...plan, snapshot: "" }, { ...plan, refs: [] }, { ...plan, refs: [self, shared] },
      { ...plan, issues: ["Review required"] }, { ...plan, refFingerprint: "abc%TOKEN%" }]) {
      const h = setup([file, ...choose, "test"], [options, initial, data]);
      h.confirm.mockResolvedValue(false);
      await h.show();
      expect(h.commands().slice(2)).toEqual([["deploy", "--dry-run", ...validate]]);
      expect(h.confirm).toHaveBeenCalledTimes(data === plan ? 1 : 0);
      expect(h.validated).not.toHaveBeenCalled();
    }
  });
  it("uses a separate Azure preview for a different self and never queues a run", async () => {
    const h = setup([file, ...choose, "server", "type"], [options, initial, { ...preview, previewed: true }]);
    h.prompt.mockResolvedValueOnce("other").mockResolvedValueOnce("21");
    await h.show();
    expect(h.commands().slice(2)).toEqual([[...read, "--set", "shared=" + selected, "--set", "self=other", "--preview", "--definition", "21"]]);
    expect(h.alert.mock.calls[0][0].message).toContain("Geen run gestart");
    expect(h.saved).not.toHaveBeenCalled();
  });
  it("keeps unsupported refs and self read-only and ignores unlisted or unsafe choices", async () => {
    const blocked = { ...shared, issue: "Not editable", editable: false };
    const h = setup([file, "ref:shared"], [options, { ...initial, refs: [self, blocked] }]);
    await h.show();
    expect(h.alert.mock.calls[0][0].message).toContain("Not editable");
    for (const input of ["feature/test && echo", "refs/tags/a", "../path", sha, "feature/%PATH%", "HEAD"]) {
      const m = setup([file, "ref:shared", "type", "review"], [options, initial]);
      m.prompt.mockResolvedValueOnce(input);
      await m.show();
      expect(m.commands()).toHaveLength(2);
      expect(m.confirm).not.toHaveBeenCalled();
    }
    const unknown = setup(["../other.yml"], [options]);
    await unknown.show();
    expect(unknown.commands()).toHaveLength(1);
  });
  it("rejects stale targets, mismatched previews, unexpected changes and missing fingerprints before confirmation", async () => {
    for (const data of [{ ...preview, branch: "main" }, { ...preview, file: "other.yml" }, { ...preview, fingerprint: "" },
      { ...preview, changes: [] }, { ...preview, changes: [change, { ...change, alias: "self" }] },
      { ...preview, changes: [{ ...change, to: "other" }] }, { ...preview, issues: ["Branch not found"] }]) {
      const h = setup([file, ...choose, "review"], [options, initial, data]);
      await h.show();
      expect(h.commands()).toHaveLength(3);
      expect(h.confirm).not.toHaveBeenCalled();
    }
  });
  it("renders YAML, selected and observed branch and full commits without treating data as terminal markup", () => {
    const observed = { ...shared, selected, actual: "refs/heads/release", actualCommit: sha, source: "\x1b[31mtemporary" };
    const details = pipelineInfo({ ...plan, refs: [self, observed] });
    expect(validPlan({ ...plan, refs: [{ ...observed, selected: 1 }] } as unknown as DeployPlan)).toBe(false);
    for (const part of [shared.ref, selected, observed.actual, commit, sha, "temporary"]) expect(JSON.stringify(details.refs)).toContain(part);
    expect(JSON.stringify(details.refs)).not.toContain("31m");
  });
});
