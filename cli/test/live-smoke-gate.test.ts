import { spawn, spawnSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkLiveSmoke, RUN_FIRST } from "../scripts/live-smoke-status.mjs";
import { tmp } from "./helpers.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("scripts/check-live-smoke.mjs and live-smoke-status.mjs (the release workflow, before latest is published)", () => {
  const TAG = "a".repeat(40);
  const HEAD = "b".repeat(40);
  const MAIN = "c".repeat(40);
  /** The GitHub API of a merge commit TAG on main (parents MAIN, HEAD) and the release branch head HEAD. */
  function api(o: { tag?: string; head?: string; sameTree?: boolean; parents?: string[] }) {
    const statuses = (state?: string) => ({ total_count: state ? 2 : 1, state: state ?? "pending", statuses: state ? [{ context: "ci", state: "success" }, { context: "live-smoke", state }] : [{ context: "ci", state: "success" }] });
    const answers: Record<string, unknown> = {
      [`commits/${TAG}/status?per_page=100`]: statuses(o.tag),
      [`commits/${HEAD}/status?per_page=100`]: statuses(o.head),
      [`git/commits/${TAG}`]: { sha: TAG, tree: { sha: "t1" }, parents: (o.parents ?? [MAIN, HEAD]).map((sha) => ({ sha })) },
      [`git/commits/${HEAD}`]: { sha: HEAD, tree: { sha: o.sameTree === false ? "t2" : "t1" }, parents: [{ sha: MAIN }] },
    };
    const asked: string[] = [];
    const get = async (path: string) => {
      asked.push(path);
      if (!(path in answers)) throw new Error(`GitHub API 404 on ${path}`);
      return answers[path];
    };
    return { get, asked, answers };
  }

  it("allows missing smoke only for the approved release with identical files and no pending or failed test", async () => {
    const ref = "refs/tags/v1.0.0";
    const result = await checkLiveSmoke(TAG, api({}).get, ref);
    expect(result.ok).toBe(true);
    expect(result.line).toContain("NOT run");
    // the owner exempted v1.0.1 as well; the line names the tag it lets through
    expect(await checkLiveSmoke(TAG, api({}).get, "refs/tags/v1.0.1")).toMatchObject({ ok: true, line: expect.stringContaining("WARNING: v1.0.1 - Azure DevOps live smoke NOT run") });
    expect((await checkLiveSmoke(TAG, api({ head: "failure" }).get, "refs/tags/v1.0.1")).ok).toBe(false);
    // and v1.0.6 to v1.0.9; the versions around them still need a passed run
    expect(await checkLiveSmoke(TAG, api({}).get, "refs/tags/v1.0.6")).toMatchObject({ ok: true, line: expect.stringContaining("WARNING: v1.0.6 - Azure DevOps live smoke NOT run") });
    expect(await checkLiveSmoke(TAG, api({}).get, "refs/tags/v1.0.7")).toMatchObject({ ok: true, line: expect.stringContaining("WARNING: v1.0.7 - Azure DevOps live smoke NOT run") });
    expect(await checkLiveSmoke(TAG, api({}).get, "refs/tags/v1.0.8")).toMatchObject({ ok: true, line: expect.stringContaining("WARNING: v1.0.8 - Azure DevOps live smoke NOT run") });
    expect(await checkLiveSmoke(TAG, api({}).get, "refs/tags/v1.0.9")).toMatchObject({ ok: true, line: expect.stringContaining("WARNING: v1.0.9 - Azure DevOps live smoke NOT run") });
    for (const v of ["v1.0.5", "v1.0.10"]) expect((await checkLiveSmoke(TAG, api({}).get, `refs/tags/${v}`)).ok, v).toBe(false);
    for (const other of ["refs/heads/v1.0.0", "refs/tags/v0.9.9", "refs/tags/v1.0.2", "refs/tags/v1.1.3", "refs/tags/v1.0.0-rc", "refs/tags/v1.0.9-rc"]) {
      expect((await checkLiveSmoke(TAG, api({}).get, other)).ok).toBe(false);
    }
    for (const config of [{ tag: "failure", head: "success" }, { head: "error" }, { tag: "failure" }, { head: "pending" }, { sameTree: false }, { parents: [MAIN] }]) {
      for (const tag of [ref, "refs/tags/v1.0.9"]) expect((await checkLiveSmoke(TAG, api(config).get, tag)).ok, tag).toBe(false);
    }
  });

  it("only exempts the exact 1.1.0 release tag for an absent Azure run on the identical merge tree", async () => {
    expect(await checkLiveSmoke(TAG, api({}).get, "refs/tags/v1.1.1")).toMatchObject({ ok: true, line: expect.stringContaining("WARNING: v1.1.1 - Azure DevOps live smoke NOT run") });
    expect(await checkLiveSmoke(TAG, api({}).get, "refs/tags/v1.1.2")).toMatchObject({ ok: true, line: expect.stringContaining("WARNING: v1.1.2 - Azure DevOps live smoke NOT run") });
    expect(await checkLiveSmoke(TAG, api({}).get, "refs/tags/v1.2.0")).toMatchObject({ ok: true, line: expect.stringContaining("WARNING: v1.2.0 - Azure DevOps live smoke NOT run") });
    const ref = "refs/tags/v1.1.0";
    expect(await checkLiveSmoke(TAG, api({}).get, ref)).toMatchObject({ ok: true, line: expect.stringContaining("WARNING: v1.1.0 - Azure DevOps live smoke NOT run") });
    for (const other of ["refs/heads/v1.1.0", "refs/tags/v1.1.0-rc", "refs/tags/v1.1.3", "refs/tags/v1.2.1"]) {
      expect((await checkLiveSmoke(TAG, api({}).get, other)).ok, other).toBe(false);
    }
    for (const config of [{ head: "pending" }, { tag: "pending" }, { tag: "failure", head: "success" }, { head: "failure" }, { head: "error" }, { sameTree: false }, { parents: [MAIN] }]) {
      expect((await checkLiveSmoke(TAG, api(config).get, ref)).ok).toBe(false);
    }
  });

  it("requires complete status pages to establish that no smoke was run", async () => {
    for (const sha of [TAG, HEAD]) {
      for (const page of [{}, { statuses: [] }, { statuses: [], total_count: 2 }, { statuses: [{context: "live-smoke"}], total_count: 1 }]) {
        const a = api({});
        a.answers[`commits/${sha}/status?per_page=100`] = page;
        expect((await checkLiveSmoke(TAG, a.get, "refs/tags/v1.0.0")).ok).toBe(false);
      }
    }
  });

  it("passes with a live-smoke success on the tagged commit itself", async () => {
    const a = api({ tag: "success" });
    expect(await checkLiveSmoke(TAG, a.get)).toEqual({ ok: true, line: `the live smoke passed on commit ${TAG.slice(0, 8)}` });
    // every context of the commit on one page: GitHub gives 30 by default
    expect(a.asked).toEqual([`commits/${TAG}/status?per_page=100`]);
  });

  it("passes with a success on the release branch head the tagged merge commit merged, when both hold the same files", async () => {
    const r = await checkLiveSmoke(TAG, api({ head: "success" }).get);
    expect(r).toEqual({ ok: true, line: `the live smoke passed on ${HEAD.slice(0, 8)}, the release branch head that ${TAG.slice(0, 8)} merged with the same files` });
  });

  it("stops when the release branch head that passed holds other files than the tagged commit", async () => {
    const r = await checkLiveSmoke(TAG, api({ head: "success", sameTree: false }).get);
    expect(r.ok).toBe(false);
    expect(r.line).toBe(`no passed live smoke for ${TAG.slice(0, 8)} (none on it; its second parent ${HEAD.slice(0, 8)} holds other files): ${RUN_FIRST}`);
  });

  it("stops without any live smoke, and on a failed one, with one line that says to run it on the release branch first", async () => {
    const none = await checkLiveSmoke(TAG, api({}).get);
    expect(none).toEqual({ ok: false, line: `no passed live smoke for ${TAG.slice(0, 8)} (none on it; none on its second parent ${HEAD.slice(0, 8)}): ${RUN_FIRST}` });
    const failed = await checkLiveSmoke(TAG, api({ tag: "failure", parents: [MAIN] }).get);
    expect(failed).toEqual({ ok: false, line: `no passed live smoke for ${TAG.slice(0, 8)} (failure on it; no second parent): ${RUN_FIRST}` });
    for (const r of [none, failed]) expect(r.line).not.toContain("\n");
    // what to do: the smoke on the release branch head or the tagged commit itself (the branch may be gone), then the job again
    expect(RUN_FIRST).toBe("run node cli/scripts/live-smoke.mjs <organisation> <project> --report-status on the release branch head (or on the tagged commit), then re-run the failed job; nothing is published");
  });

  it("puts only commit ids into an API path and GitHub's own states into the line, also when its answer holds something else", async () => {
    // a second parent that is a path would send the token to another API call: the check stops before that call
    const odd = api({ parents: [MAIN, "../../../user"] });
    await expect(checkLiveSmoke(TAG, odd.get)).rejects.toThrow("the second parent GitHub names is not a commit id of 40 or 64 hexadecimal digits");
    expect(odd.asked).toEqual([`commits/${TAG}/status?per_page=100`, `git/commits/${TAG}`]);
    await expect(checkLiveSmoke("HEAD~1", odd.get)).rejects.toThrow("the tagged commit is not a commit id");
    const strange = api({ tag: "passed\n::error::forged", parents: [MAIN] });
    expect((await checkLiveSmoke(TAG.toUpperCase(), strange.get)).line).toBe(`no passed live smoke for ${TAG.slice(0, 8)} (unknown on it; no second parent): ${RUN_FIRST}`);
  });

  it("reads the statuses with the token and repository of the workflow, and fails the job with that one line", async () => {
    const a = api({});
    const seen: { url: string; auth?: string }[] = [];
    let answer: number | undefined;
    const server = createServer((req, res) => {
      seen.push({ url: req.url ?? "", auth: req.headers.authorization });
      const path = (req.url ?? "").replace(/^\/repos\/example-owner\/example-repo\//, "");
      const body = a.answers[path];
      res.writeHead(answer ?? (body ? 200 : 404), { "content-type": "application/json" });
      res.end(JSON.stringify(answer ? { message: "GitHub says no" } : (body ?? { message: "Not Found" })));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    // Reproduce a release runner: even under this tag an explicit test SHA must fail closed.
    const env = { ...process.env, GITHUB_REF: "refs/tags/v1.0.0", GITHUB_SHA: TAG, GITHUB_EVENT_NAME: "push", GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, GITHUB_REPOSITORY: "example-owner/example-repo", GITHUB_TOKEN: "synthetic-token" };
    const gate = (sha: string, scripts = join(cli, "scripts")) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
        const p = spawn(process.execPath, [join(scripts, "check-live-smoke.mjs"), sha], { env });
        let stdout = "";
        let stderr = "";
        p.stdout.on("data", (d) => (stdout += d));
        p.stderr.on("data", (d) => (stderr += d));
        p.on("close", (code) => done({ code, stdout, stderr }));
      });
    try {
      const stopped = await gate(TAG);
      expect(stopped.code).toBe(1);
      expect(stopped.stdout).toBe("");
      expect(stopped.stderr.trimEnd().split("\n")).toHaveLength(1);
      expect(stopped.stderr).toContain("then re-run the failed job; nothing is published");
      expect(seen[0]).toEqual({ url: `/repos/example-owner/example-repo/commits/${TAG}/status?per_page=100`, auth: "Bearer synthetic-token" });
      a.answers[`commits/${HEAD}/status?per_page=100`] = { state: "success", statuses: [{ context: "live-smoke", state: "success" }] };
      const passed = await gate(TAG);
      expect(passed.code).toBe(0);
      expect(passed.stdout).toContain(`the live smoke passed on ${HEAD.slice(0, 8)}`);
      // only a 403 or 404 is blamed on the permission; a 5xx is said as it is
      answer = 503;
      const down = await gate(TAG);
      expect([down.code, down.stdout]).toEqual([1, ""]);
      expect(down.stderr.trim()).toBe(`the live smoke status of ${TAG.slice(0, 8)} could not be read (GitHub API 503 on commits/${TAG}/status?per_page=100); nothing is published`);
      answer = 403;
      expect((await gate(TAG)).stderr.trim()).toBe(`the live smoke status of ${TAG.slice(0, 8)} could not be read (GitHub API 403 on commits/${TAG}/status?per_page=100: the publish job needs permissions statuses: read); nothing is published`);
      // a commit that is not an id stops before any call, in one line
      const before = seen.length;
      const notAnId = await gate("../../user\n::error::x");
      expect([notAnId.code, notAnId.stdout, notAnId.stderr.trim()]).toEqual([1, "", "the commit given is not a commit id of 40 or 64 hexadecimal digits; nothing is published"]);
      expect(seen).toHaveLength(before);
    } finally {
      server.close();
    }
  });

  it("runs when it is started through a symlink or junction: the gate never passes without reading a status", () => {
    const link = join(tmp("dpek-gate-link-"), "scripts");
    symlinkSync(join(cli, "scripts"), link, "junction");
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.GITHUB_REPOSITORY;
    delete env.GITHUB_TOKEN;
    const r = spawnSync(process.execPath, [join(link, "check-live-smoke.mjs"), "a".repeat(40)], { env, encoding: "utf8" });
    expect(r.stderr.trim()).toBe("GITHUB_REPOSITORY (owner/name) and GITHUB_TOKEN are needed to read the commit statuses; nothing is published");
    expect(r.status).toBe(1);
  });
});
