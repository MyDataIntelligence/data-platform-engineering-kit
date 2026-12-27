import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ctxFor, fakeFetch, makeRepo, tmp, write } from "./helpers.js";
import { routeJson } from "./route-output.js";

function world() {
  let allowed = false;
  const f = fakeFetch([
    { match: /\/test-project\/_apis\/git\/repositories\?/, respond: () => ({ body: { value: [{ id: "r1", name: "repo-a" }] } }) },
    { match: /\/test-secondary\/_apis\/git\/repositories\?/, respond: () => allowed
      ? { body: { value: [{ id: "r2", name: "repo-b" }] } }
      : { status: 403, body: { message: "Synthetic refusal" } } },
  ]);
  const t = ctxFor(makeRepo().dir, f.fn);
  write(t.ctx.cwd, ".agents/skills/_shared/references/team.yaml", "version: 1\nprojects: [test-project, test-secondary]\n");
  return { ...t, calls: f.calls, recover: () => (allowed = true), clones: tmp("dpek-clones-") };
}

describe("repos ado with incomplete project discovery", () => {
  it("reports a partial list without caching it and recovers on a normal repeat", async () => {
    const t = world();
    const cache = join(t.ctx.env.DPEK_CONFIG_HOME!, "cache", "ado-repos.json");
    const args = ["repos", "ado", "--root", t.clones, "--json"];
    expect(await routeJson(t, args)).toMatchObject({
      cached: false, repos: [{ name: "repo-a" }],
      unavailableProjects: [{ project: "test-secondary", message: expect.stringContaining("Synthetic refusal") }],
    });
    expect(existsSync(cache)).toBe(false);
    t.recover();
    expect(await routeJson(t, args)).toMatchObject({ cached: false, repos: [{ name: "repo-a" }, { name: "repo-b" }] });
    const cached = await routeJson<{ unavailableProjects?: unknown }>(t, args);
    expect(cached).toMatchObject({ cached: true, repos: [{ name: "repo-a" }, { name: "repo-b" }] });
    expect(cached.unavailableProjects).toBeUndefined();
    expect(t.calls).toHaveLength(4);
  });

  it("ignores legacy entries that could already contain a silently partial list", async () => {
    const t = world();
    write(t.ctx.env.DPEK_CONFIG_HOME!, "cache/ado-repos.json", JSON.stringify({
      at: Date.now(), org: "ferron-org", repos: [{ name: "old-incomplete" }],
    }));
    t.recover();
    expect(await routeJson(t, ["repos", "ado", "--root", t.clones, "--json"])).toMatchObject({ cached: false, repos: [
      { name: "repo-a" }, { name: "repo-b" },
    ] });
    expect(t.calls).toHaveLength(2);
  });

  it("does not resolve an unqualified clone while another project is unreadable", async () => {
    const t = world();
    expect(await routeJson(t, ["repos", "clone", "--repos", "repo-a", "--root", t.clones, "--json"])).toEqual([
      expect.objectContaining({ status: "failed", error: expect.stringMatching(/could not verify.*test-secondary/is) }),
    ]);
    expect(existsSync(join(t.clones, "repo-a"))).toBe(false);
  });

  it("can still identify a project-qualified repository in a verified scope", async () => {
    const t = world();
    mkdirSync(join(t.clones, "repo-a"));
    expect(await routeJson(t, ["repos", "clone", "--repos", "test-project/repo-a", "--root", t.clones, "--json"])).toMatchObject([
      { status: "already there", project: "test-project", repo: "repo-a" },
    ]);
  });
});
