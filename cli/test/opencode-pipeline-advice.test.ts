import { describe, expect, it, vi } from "vitest";
import { pipelineAdvice } from "../../plugins/opencode2-sidebar/pipeline-advice.ts";
import { actions } from "../../plugins/opencode2-sidebar/view.ts";
import { shortcut } from "../../plugins/opencode2-sidebar/panel.ts";

const finding = {
  line: 8, rule: "failed-test-evidence", evidence: "Publication uses the default success condition.",
  suggestion: "Consider succeededOrFailed().", verify: "Check cancellation.",
  source: "https://learn.microsoft.com/en-us/azure/devops/pipelines/process/conditions?view=azure-devops",
};
const file = "cicd/templates/checks.yml";
const report = { files: [{ file, findings: [finding] }], unavailable: ["nested.yml → template.yml@shared (external)"] };
const here = "/work";
const id = "ses_test";
function setup(data: unknown = report) {
  const run = vi.fn(async (): Promise<string | undefined> => JSON.stringify(data));
  const current = vi.fn(() => true);
  const select = vi.fn(async (_options: { options: { value: number; title: string; category: string }[] }): Promise<number | undefined> => undefined);
  const alert = vi.fn(async (_options: { title: string; message: string }) => {});
  const ui = { dialog: { alert, select } } as unknown as Parameters<typeof pipelineAdvice>[0];
  const branch = vi.fn(() => "main");
  return { run, current, select, alert, branch, show: pipelineAdvice(ui, run, current, branch) };
}

describe("OpenCode pipeline advice", () => {
  it("is a local work action even outside feature branches, never a chat command", () => {
    const menu = actions({ repo: true, branch: "main" });
    expect(shortcut("werk", menu, "q")).toMatchObject({ label: "Pipelineadvies", command: "pipeline-advise", local: true });
    expect(shortcut("visual", menu, "q")).toBeUndefined();
    expect(shortcut("werk", actions({ repo: false }), "q")).toBeUndefined();
  });
  it("reads just once per explicit request and displays file, line, suggestion, verification, source and unavailable templates", async () => {
    const p = setup();
    expect(p.run).not.toHaveBeenCalled();
    p.select.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await Promise.all([p.show(here, id), p.show(here, id)]);
    expect(p.run.mock.calls).toEqual([[here, ["pipeline", "advise", "--all", "--json"]]]);
    expect(p.select.mock.calls[0][0].options[0]).toMatchObject({ category: file, title: "Rapporten bij fouten bewaren", value: 0 });
    expect(p.select.mock.calls[0][0]).toMatchObject({ placeholder: expect.stringContaining("1 niet beoordeeld") });
    const details = JSON.stringify(p.alert.mock.calls[0][0]);
    for (const part of [file, "regel 8", finding.evidence, finding.suggestion, finding.verify, finding.source]) expect(details).toContain(part);
    expect(p.alert.mock.calls[1][0].message).toContain(report.unavailable[0]);
  });
  it("never displays a late report in another session or a different checkout", async () => {
    const p = setup();
    p.current.mockReturnValueOnce(true).mockReturnValue(false);
    await p.show(here, id);
    expect(p.run).toHaveBeenCalledTimes(1);
    expect(p.alert).not.toHaveBeenCalled();
    expect(p.select).not.toHaveBeenCalled();
  });
  it("drops a stale result after switching branches and allows immediate retry", async () => {
    const p = setup({ files: [{ file, findings: [{ ...finding, rule: "future-tip" }] }], unavailable: [] });
    p.branch.mockReturnValueOnce("feature/old");
    await p.show(here, id);
    expect(p.select).not.toHaveBeenCalled();
    await p.show(here, id);
    expect(p.select.mock.calls[0][0].options[0].title).toBe(finding.evidence);
  });
  it("distinguishes no pipelines from no findings and does not misread malformed reports as a clean scan", async () => {
    for (const [data, message] of [
      [{ files: [], unavailable: [] }, "Geen Azure"],
      [{ files: [{ file, findings: [] }], unavailable: [] }, "Geen voorstellen"],
      [{ files: [{ file, findings: [{ ...finding, line: -1 }] }], unavailable: [] }, "DPEK"],
      [{ files: [{}] }, "DPEK"],
      [null, "DPEK"],
    ] as const) {
      const p = setup(data);
      await p.show(here, id);
      expect(p.alert.mock.calls[0][0].message).toContain(message);
      expect(p.select).not.toHaveBeenCalled();
    }
  });
  it("renders local output as text and masks credentials and untrusted reference URLs", async () => {
    const p = setup({ files: [{ file, findings: [{ ...finding, source: "https://other.invalid", evidence: "token=abc123\x1b[31m" }] }], unavailable: [] });
    p.select.mockResolvedValueOnce(0);
    await p.show(here, id);
    expect(JSON.stringify([p.alert.mock.calls, p.select.mock.calls])).not.toMatch(/other\.invalid|abc123|31m/);
  });
});
