import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/commands/pipeline.js";
import * as pipelines from "../src/lib/pipeline.js";
import * as views from "../src/lib/pipelineView.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

afterEach(() => vi.restoreAllMocks());

describe("pipeline actions keep the stated scope", () => {
  const start = ["run", "--name", "12", "--branch", "feature/topic"];
  const again = ["run-again", "--run", "12"];
  const retry = ["retry", "--run=12"];
  const rerun = ["rerun", "--run", "12"];

  it.each([
    [...start, "--plan"],
    [...start, "--name", "15", "--plan"],
    [...retry, "--plan"],
    [...rerun, "--plan"],
    [...start, "--set", "shared=feature/example"],
    [...start, "--expect-refs", "1".repeat(64), "--set=shared=feature/example"],
    [...rerun, "--set=variable=value"],
    [...retry, "--commit", "latest"],
    [...start, "--changes-file", "edits.json"],
    [...start, "--project", "test-project"],
    [...again, "--name", "different"],
    [...again, "--plan", "--set", "target=other"],
    [...again, "--plan", "--commit", "latest"],
    [...again, "--plan", "--changes-file", "edits.json"],
    [...again, "--plan", "--allow-apply"],
    [...retry, "--stage="],
    [...again, "--changes-file", " "],
    ["run", "--name", "12", "--branch="],
    [...start, "--branch=other"],
    [...start, "--params-file=one.json", "--params-file", "two.json"],
    [...start, "--expect-refs=abc", "--expect-refs", "def"],
    [...retry, "--stage=Test", "--stage", "Publish"],
    [...again, "--commit=same", "--commit", "latest"],
    [...again, "--changes-file=one.json", "--changes-file", "two.json"],
  ].map(args => ({ args, command: args.join(" ") })))("refuses $command before handing off", async ({ args }) => {
    const api = fakeFetch([]);
    const { ctx } = ctxFor(tmp(), api.fn);
    const stop = new Error("unexpected handoff");
    const calls = [
      vi.spyOn(pipelines, "pipelineRun").mockRejectedValue(stop),
      vi.spyOn(pipelines, "pipelineRunMany").mockRejectedValue(stop),
      vi.spyOn(pipelines, "pipelineRetry").mockRejectedValue(stop),
      vi.spyOn(pipelines, "pipelineRerun").mockRejectedValue(stop),
      vi.spyOn(views, "pipelineRunAgain").mockRejectedValue(stop),
    ];
    const error = await run(args, ctx).then(() => "", e => e.message);
    for (const call of calls) expect(call).not.toHaveBeenCalled();
    expect(api.calls).toEqual([]);
    expect(error).toContain(args.filter(a => a.startsWith("--")).at(-1)!.split("=")[0]);
  });

  it("explains how to inspect a run or choose branches without queueing one", async () => {
    const { ctx } = ctxFor(tmp(), fakeFetch([]).fn);
    const queue = vi.spyOn(pipelines, "pipelineRun").mockResolvedValue("mocked");
    await expect(run([...start, "--plan"], ctx)).rejects.toThrow("pipeline run-again --run <id> --plan");
    await expect(run([...start, "--set", "shared=feature/example"], ctx)).rejects.toThrow(/--repo-ref.*--expect-refs/);
    expect(queue).not.toHaveBeenCalled();
  });
});
