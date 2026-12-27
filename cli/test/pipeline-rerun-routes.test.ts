import { expect, it, vi } from "vitest";
import { readSpecs } from "../src/lib/watch.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, type Route } from "./helpers.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async importOriginal => {
  const local = await importOriginal<typeof import("node:child_process")>();
  return {
    ...local,
    spawn,
    spawnSync: (bin: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
      if (bin === "reg") return { status: 0, stdout: "", stderr: "" };
      if (bin === "git") return local.spawnSync(bin, args, { ...options, env: { ...process.env, ...options?.env, GIT_ALLOW_PROTOCOL: "file" } });
      throw Error(`Unexpected subprocess: ${bin}`);
    },
  };
});

const owner = { id: "11111111-1111-1111-1111-111111111111", type: "TfsGit", name: "test-repo" };
const other = { ...owner, id: "22222222-2222-2222-2222-222222222222" };
const definition = { id: 3, name: "receipt-ci" };
const branch = "feature/7-receipt";
const ref = `refs/heads/${branch}`;

it.each(["queue", "reuse", "foreign"] as const)("routes pipeline rerun to the verified current revision (%s)", async fixture => {
  const { dir } = makeRepo();
  sh(dir, ["checkout", "-b", branch]);
  const head = sh(dir, ["rev-parse", "HEAD"]);
  const failed = { id: 40, status: "completed", result: "failed", sourceBranch: ref, sourceVersion: "0".repeat(40), repository: owner, definition };
  let reads = 0;
  const f = fakeFetch([
    { match: /repositories\/test-repo\?/, respond: () => ({ body: owner }) },
    { match: /build\/definitions\/3\?/, respond: () => ({ body: { ...definition, repository: fixture === "foreign" ? other : owner } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [
      ...(fixture === "reuse" && ++reads > 1 ? [{ ...failed, id: 42, result: undefined, status: "inProgress", sourceVersion: head }] : []),
      failed,
    ] } }) },
    { method: "POST", match: /build\/builds\?/, respond: () => ({ body: { id: 41 } }) },
  ] satisfies Route[]);
  const { ctx, lines, errs } = ctxFor(dir, f.fn);
  ctx.env.HOME = ctx.env.USERPROFILE = ctx.env.DPEK_HOME;
  ctx.env.DPEK_COMMON_ROOTS = dir;
  const child = { pid: 1001001, unref: vi.fn() };
  spawn.mockReset().mockReturnValue(child);
  const rc = await main(["pipeline", "rerun", "--json"], ctx);
  const posts = f.calls.filter(c => c.method === "POST");
  if (fixture === "foreign") {
    expect(rc).toBe(1);
    expect(errs.join("\n")).toContain("pipeline definition belongs to this repository");
    expect(posts).toHaveLength(0);
    expect(readSpecs(dir)).toEqual([]);
    expect(spawn).not.toHaveBeenCalled();
    return;
  }
  expect(rc, errs.join("\n")).toBe(0);
  const id = fixture === "reuse" ? 42 : 41;
  expect(JSON.parse(lines[0])).toMatchObject({ id, pipeline: definition.name, branch, queued: fixture === "queue", watch: expect.stringContaining("background") });
  expect(posts.map(p => p.body)).toEqual(fixture === "queue" ? [{ definition: { id: 3 }, sourceBranch: ref, sourceVersion: head }] : []);
  const [watch] = readSpecs(dir);
  expect(readSpecs(dir)).toHaveLength(1);
  expect(watch).toMatchObject({ target: { kind: "run", build: id }, notify: true, pid: child.pid });
  expect(spawn).toHaveBeenCalledWith(process.execPath, [expect.any(String), "watch", "_run", "--id", watch.id], expect.objectContaining({ cwd: dir, detached: true }));
  expect(child.unref).toHaveBeenCalledTimes(1);
});
