import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Online } from "../src/lib/deploy/online.js";
import * as runtime from "../src/lib/deploy/runtime.js";
import { REPOSITORY_VARIABLES } from "../src/lib/gitEnv.js";
import { observeSpawns, spawn } from "../src/lib/proc.js";
import { main } from "../src/router.js";
import { pipeline } from "./deploy-fixtures.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

// Exercise the real launcher up to its handoff. No worker or validator can start.
vi.mock("../src/lib/proc.js", async load => ({
  ...await load<typeof import("../src/lib/proc.js")>(),
  spawn: vi.fn(),
}));

const yaml = "ci.yaml";
const target = ["--yaml", yaml, "--target-branch", "main"];
const validator = "# Static fixture\n";

function world() {
  for (const key of REPOSITORY_VARIABLES) vi.stubEnv(key, undefined);
  vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_COUNT", "0");
  const { dir } = makeRepo();
  const api = fakeFetch([]);
  vi.stubGlobal("fetch", api.fn);
  const { ctx, lines, errs } = ctxFor(dir, api.fn);
  ctx.exec = vi.fn(() => { throw Error("Unexpected external command"); });
  observeSpawns((cmd, args) => {
    if (cmd !== "git" || args.some(a => /^(fetch|pull|push|clone|ls-remote|credential)$/.test(a)))
      throw Error("Only local Git operations are allowed");
  });
  const definitions = vi.spyOn(Online.prototype, "definitions").mockRejectedValue(Error("Offline"));
  const tools = vi.spyOn(runtime, "runtime").mockReturnValue({ git: "git", python: "python", version: "3.12.1" });
  sh(dir, ["switch", "-q", "-c", "feature/sample"]);
  write(dir, yaml, "trigger: none\nsteps:\n  - task: PythonScript@0\n    inputs: {scriptPath: validate_configs.py}\n");
  write(dir, "validate_configs.py", validator);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-qm", "CI checks"]);
  const head = sh(dir, ["rev-parse", "HEAD"]);

  async function json(argv: string[], status = 0) {
    lines.length = errs.length = 0;
    const code = await main([...argv, "--json"], ctx);
    expect(api.calls).toEqual([]);
    expect(ctx.exec).not.toHaveBeenCalled();
    expect(code, errs.join("\n")).toBe(status);
    expect(lines).toHaveLength(1);
    const result = JSON.parse(lines[0]);
    expect(errs).toEqual(status ? [`dpek: ${result.error}`] : []);
    if (status) expect(result.issue).toBe(result.error);
    return result;
  }
  return { dir, json, head, definitions, tools };
}

afterEach(() => {
  observeSpawns(undefined);
  vi.mocked(spawn).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("deploy through the CLI router", () => {
  it("inspects the committed CI entry while the picker reflects a saved template, even offline", async () => {
    const { dir, json, head, definitions } = world();
    write(dir, yaml, "parameters: []\nsteps: []\n");
    expect(await json(["deploy", "inspect", "--yaml", yaml])).toMatchObject({
      kind: "ci", snapshot: head, issues: [], refs: [{ alias: "self", commit: head }],
    });
    expect((await json(["deploy", "inspect", "--yaml", "../outside.yml"], 1)).error).toMatch(/repository-relative/);
    expect(definitions).not.toHaveBeenCalled();
    definitions.mockResolvedValueOnce([{ ...pipeline, yaml }]);
    const local = { files: [yaml], kinds: { [yaml]: "template" } };
    expect(await json(["deploy", "pipelines"])).toEqual({
      ...local, pipelines: [{ definition: pipeline.definition, name: pipeline.name, yaml }],
    });
    expect(await json(["deploy", "pipelines"])).toEqual({ ...local, pipelines: [], issue: "Offline" });
    expect((await json(["--dry-run", "deploy", "ci", "--no-fetch"], 1)).error).toMatch(/No matching CI/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each(["ci", "validate"])("deploy %s passes the reviewed CI inputs to validation only", async sub => {
    const { dir, json, head, definitions, tools } = world();
    const plan = await json(["deploy", "ci", "--dry-run", "--no-fetch", "--target-branch", "main"]);
    expect(plan).toMatchObject({ yaml, kind: "ci", snapshot: head, reviewRequired: true,
      steps: [{ level: "local", status: "pending" }], refFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const accept = ["deploy", "accept", "--no-fetch", "--fingerprint", plan.fingerprint, "--expect-snapshot", head];
    expect((await json([...accept, "--yaml", yaml, "--target-branch", "staging"], 1)).error).toMatch(/fingerprint mismatch/);
    expect(await json([...accept, ...target])).toMatchObject({ issues: [], fingerprint: plan.fingerprint });
    const doctor = await json(["deploy", "doctor", ...target]);
    expect(doctor).toMatchObject({ issues: [], snapshot: head, fingerprint: plan.fingerprint });
    expect(doctor.notes).toContainEqual(expect.stringContaining("Python 3.12.1"));
    expect(tools).toHaveBeenCalledTimes(1);

    const validate = ["deploy", sub, ...target, "--no-fetch", "--expect-snapshot", head, "--expect-refs", plan.refFingerprint];
    write(dir, "validate_configs.py", "# Changed after review\n");
    expect((await json(validate, 1)).error).toMatch(/snapshot changed/);
    expect(spawn).not.toHaveBeenCalled();
    write(dir, "validate_configs.py", validator);
    vi.mocked(spawn).mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
      queueMicrotask(() => child.emit("spawn"));
      return child as unknown as ReturnType<typeof spawn>;
    });
    const { run } = await json(validate);
    expect(run).toMatchObject({ mode: "validate", source: "worktree", state: "queued", yaml, targetBranch: "main",
      snapshot: head, noFetch: true, expectedRefs: plan.refFingerprint });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith(process.execPath, [process.argv[1], "deploy", "_run", "--id", run.id],
      expect.objectContaining({ cwd: dir, detached: true }));
    expect(definitions).not.toHaveBeenCalled();
  });
});
