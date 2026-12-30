import { describe, expect, it, vi } from "vitest";
import { ensureBranch } from "../src/lib/branches.js";
import * as gitx from "../src/lib/gitx.js";
import { ctxFor, fakeFetch, sh } from "./helpers.js";
import { makeNamedRepo, newParent } from "./parity-helpers.js";

const branch = "feature/123-report";
const ref = `refs/heads/${branch}`;

function setup() {
  const parent = newParent();
  const { dir, bare } = makeNamedRepo(parent, "test-repo");
  const { ctx } = ctxFor(dir, fakeFetch([]).fn);
  const old = sh(dir, ["rev-parse", "HEAD"]);
  sh(dir, ["commit", "--allow-empty", "-m", "published work"]);
  sh(dir, ["push", "origin", "main"]);
  const base = sh(dir, ["rev-parse", "HEAD"]);
  sh(dir, ["branch", branch, base]);
  sh(dir, ["commit", "--allow-empty", "-m", "unpublished changes"]);
  const local = sh(dir, ["rev-parse", "HEAD"]);
  const start = () => ensureBranch(ctx, dir, branch, "main", { baseOnly: true });
  const remote = () => sh(bare, ["for-each-ref", "--format=%(objectname)", ref]);
  return { dir, bare, parent, ctx, old, base, local, start, remote };
}

// Act after DPEK has chosen its source and immediately before Git reads the refspec.
async function atPush(action: () => void, run: () => Promise<unknown>) {
  const original = gitx.mustGit;
  let calls = 0;
  const spy = vi.spyOn(gitx, "mustGit").mockImplementation((cwd, args) => {
    if (args[0] === "push") { calls++; action(); }
    return original(cwd, args);
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
    expect(calls).toBe(1);
  }
}

describe("publishing only the checked story commit", () => {
  it.each([true, false])("keeps a concurrent local commit private (base only %s)", async (baseOnly) => {
    const t = setup();
    await atPush(() => sh(t.dir, ["update-ref", ref, t.local, t.base]), async () => {
      const result = await ensureBranch(t.ctx, t.dir, branch, "main", { baseOnly }).catch((e: Error) => e.message);
      expect(t.remote()).toBe(t.base);
      expect(sh(t.dir, ["rev-parse", ref])).toBe(t.local);
      expect(result).toMatch(/pushed.*changed/i);
    });
  });

  it("does not advance an unseen remote story even by fast-forward", async () => {
    const t = setup();
    await atPush(() => sh(t.bare, ["update-ref", ref, t.old]), async () => {
      const result = await t.start().catch((e: Error) => e.message);
      expect(t.remote()).toBe(t.old);
      expect(result).toMatch(/failed|rejected/i);
    });
  });

  it("keeps the expected tracking branch after a successful setup", async () => {
    const t = setup();
    expect(await t.start()).toMatchObject({ created: false, pushed: true });
    expect(t.remote()).toBe(t.base);
    expect(sh(t.dir, ["rev-parse", "--symbolic-full-name", `${branch}@{upstream}`])).toBe(`refs/remotes/origin/${branch}`);
    expect(await t.start()).toMatchObject({ created: false, pushed: false });
  });

  it("rejects multiple push destinations before publishing anywhere", async () => {
    const t = setup();
    const other = makeNamedRepo(t.parent, "other-repo");
    for (const dir of [t.bare, other.bare]) sh(t.dir, ["config", "--add", "remote.origin.pushurl", dir]);
    const result = await t.start().catch((e: Error) => e.message);
    expect(t.remote()).toBe("");
    expect(sh(other.bare, ["for-each-ref", "--format=%(objectname)", ref])).toBe("");
    expect(result).toMatch(/Cannot verify the origin repository\. Nothing pushed\./);
  });

  it("reports a completed push if the local upstream cannot be recorded", async () => {
    const t = setup();
    const original = gitx.mustGit;
    const spy = vi.spyOn(gitx, "mustGit").mockImplementation((cwd, args) => {
      if (args[0] === "branch" && args[1].startsWith("--set-upstream-to=")) throw new Error("local config unavailable");
      return original(cwd, args);
    });
    try {
      await expect(t.start()).rejects.toThrow(/Pushed .*could not set its upstream/);
      expect(t.remote()).toBe(t.base);
      expect((await t.start()).pushed).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});
