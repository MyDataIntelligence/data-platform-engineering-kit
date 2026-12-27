import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, it } from "vitest";
import { backgroundFile } from "../src/lib/testBackground.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

function fixture(dir = makeRepo().dir) {
  const f = fakeFetch([]);
  const { ctx, lines, errs } = ctxFor(dir, f.fn);
  const home = ctx.env.DPEK_CONFIG_HOME!;
  Object.assign(ctx.env, { HOME: home, USERPROFILE: home, AZURE_CONFIG_DIR: join(home, "az"), DPEK_COMMON_ROOTS: dir });
  const run = async (...argv: string[]) => {
    lines.length = errs.length = 0;
    const code = await main([...argv, "--json"], ctx);
    expect(f.calls).toEqual([]);
    return { code, out: lines.join("\n"), error: errs.join("\n") };
  };
  return { dir, home, ctx, run };
}

it("robot needed names a missing target and leaves selection unavailable", async () => {
  const w = fixture();
  expect(await w.run("robot", "needed", "--target", "missing-target")).toMatchObject({
    code: 1, out: "", error: expect.stringContaining("target branch 'missing-target' not found"),
  });
});

it("robot logs refuses to create a report without output.xml; a truncated result remains incomplete", async () => {
  const w = fixture();
  const report = join(w.dir, "report.txt");
  expect(await w.run("robot", "logs", "--file", join(w.dir, "missing-output.xml"), "--out", report)).toMatchObject({
    code: 1, out: "", error: expect.stringContaining("no output.xml"),
  });
  expect(existsSync(report)).toBe(false);
  write(w.dir, "output.xml", '<robot generator="Robot"><suite name="Receipt"><test name="Check date">');
  const result = await w.run("robot", "result", "--dir", w.dir);
  expect(result.code, result.error).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ status: "incomplete", output: join(w.dir, "output.xml") });
});

it("test status preserves a failed completed run and background-run rejects a corrupt state without changing the saved result", async () => {
  const w = fixture();
  const saved = backgroundFile(w.dir);
  const state = JSON.stringify({ schema: 1, state: "failed", exit: 2, root: w.dir, outcome: "dependency check failed", startedAt: "2026-03-01T10:00:00Z", log: join(w.dir, "log"), run: [] });
  // Use the real path selected by the background runner.
  write(dirname(saved), basename(saved), state);
  const status = await w.run("test", "status");
  expect(status.code, status.error).toBe(0);
  expect(JSON.parse(status.out)).toMatchObject({ state: "failed", exit: 2, outcome: "dependency check failed" });
  write(w.dir, "broken.json", "{");
  expect(await w.run("test", "background-run", "--state", join(w.dir, "broken.json"))).toMatchObject({ code: 1, out: "" });
  expect(readFileSync(saved, "utf8")).toBe(state);
  expect(readFileSync(join(w.dir, "broken.json"), "utf8")).toBe("{");
});

it("refuses to assign an existing worktree set to another story", async () => {
  const w = fixture();
  const metadata = JSON.stringify({ story: 42, branch: "feature/42-receipt", repos: [] });
  write(w.dir, ".dpek-set.json", metadata);
  expect(await w.run("worktree", "link-story", "--folder", w.dir, "--id", "43")).toMatchObject({
    code: 1, out: "", error: expect.stringContaining("belongs to story 42 already"),
  });
  expect(readFileSync(join(w.dir, ".dpek-set.json"), "utf8")).toBe(metadata);
});

it("offline branch cleanup retains even a fully merged local branch when the PR is unverifiable", async () => {
  const w = fixture();
  sh(w.dir, ["branch", "feature/42-receipt"]);
  const before = sh(w.dir, ["rev-parse", "feature/42-receipt"]);
  const result = await w.run("branch", "cleanup", "--offline");
  expect(result.code, result.error).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ deleted: 0, branches: [
    expect.objectContaining({ branch: "feature/42-receipt", local: before, deleted: { local: false, remote: false } }),
  ] });
  expect(sh(w.dir, ["rev-parse", "feature/42-receipt"])).toBe(before);
});

it("preflight steps names the missing local source without fetching or executing", async () => {
  const w = fixture();
  expect(await w.run("preflight", "steps", "--no-fetch", "--source", "missing-repository", "--job", "ci.yml")).toMatchObject({
    code: 1, out: "", error: expect.stringContaining("missing-repository"),
  });
});

it("tf where requires a clone and tf whoami distinguishes profile presence from verified role information", async () => {
  const w = fixture(tmp());
  expect(await w.run("tf", "where")).toMatchObject({ code: 1, out: "", error: expect.stringContaining("inside a clone") });
  write(w.home, "az/azureProfile.json", JSON.stringify({ subscriptions: [{ id: "synthetic" }] }));
  let attempts = 0;
  w.ctx.exec = () => { attempts++; throw Error("synthetic token refusal"); };
  const roles = await w.run("tf", "whoami");
  expect(roles.code, roles.error).toBe(0);
  expect(JSON.parse(roles.out)).toMatchObject({
    signedIn: true, rolesError: expect.stringContaining("Azure Resource Manager"), writeRoles: [],
  });
  expect(JSON.parse(roles.out)).not.toHaveProperty("rolesRead");
  expect(attempts).toBe(1);
});

it("robot local refuses an unknown configured environment rather than generating a command for the default", async () => {
  const w = fixture();
  write(w.dir, ".agents/skills/_shared/references/team.yaml", "robot:\n  environments:\n    dev: { VERSION: dev }\n");
  expect(await w.run("robot", "local", "--command", "--env", "missing")).toMatchObject({
    code: 1, out: "", error: expect.stringContaining("missing is not a test environment"),
  });
});

it.each([["rename", "--name", "Temporary"], ["add", "--repos", "test-other"], ["repair"]])(
  "worktree %s without a valid local set does not modify the original folder",
  async (...args) => {
    const w = fixture();
    const file = join(w.dir, ".dpek-set.json");
    write(w.dir, ".dpek-set.json", "{");
    const result = await w.run("worktree", ...args);
    expect(result).toMatchObject({ code: 1, out: "", error: expect.stringMatching(/set/i) });
    expect(readFileSync(file, "utf8")).toBe("{");
    expect(sh(w.dir, ["worktree", "list", "--porcelain"]).match(/^worktree /gm)).toHaveLength(1);
  },
);
