import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TEAM_FILE } from "../src/lib/team.js";
import { setTeamRepo, writeCopy } from "../src/lib/teamSource.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, write } from "./helpers.js";
import { makeNamedRepo, newParent } from "./parity-helpers.js";
import { routeJson } from "./route-output.js";

const source = { project: "test-project", repo: "team-settings" };

function world() {
  const parent = newParent();
  const { dir } = makeNamedRepo(parent, "repo-a");
  const f = fakeFetch([]);
  return {
    ...ctxFor(dir, f.fn), parent, dir, calls: f.calls,
    addSet: () => write(parent, ".dpek-set.json", JSON.stringify({
      story: 71, branch: "feature/71-orders", repos: [{ name: "repo-a", source: dir, path: dir }],
    })),
  };
}

describe("team edit target selection", () => {
  it.each([true, false])("refuses an unknown repository before attempting to save (set=%s)", async (set) => {
    const t = world();
    if (set) t.addSet();
    write(t.dir, TEAM_FILE, "version: 1\nlanguage: en\n");
    write(t.parent, "edited.yml", "version: 1\nlanguage: nl\n");
    expect(await main([
      "team", "edit", "--repo", "repo-misspelled", "--content-file", join(t.parent, "edited.yml"), "--branch", "feature/team",
    ], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toMatch(/repo-misspelled.*(?:not in this set|not the current repository)/);
    expect(t.calls).toEqual([]);
  });

  it("accepts the current repository by name outside a set, also from a subdirectory", async () => {
    const t = world();
    write(t.dir, TEAM_FILE, "pullRequest:\n  template: docs/local-pr.md\n");
    write(t.dir, "nested/file.txt", "fixture");
    t.ctx.cwd = join(t.dir, "nested");
    expect(await routeJson(t, ["team", "edit", "--repo", "repo-a", "--template", "pr", "--json"])).toMatchObject({
      kind: "repo", localPath: t.dir, repo: "repo-a", path: "docs/local-pr.md",
    });
    expect(t.calls).toEqual([]);
  });

  it("uses the explicitly selected repository's own template path and keeps the selector in the save hint", async () => {
    const t = world();
    t.addSet();
    write(t.dir, TEAM_FILE, "pullRequest:\n  template: docs/local-pr.md\n");
    setTeamRepo(t.ctx.env, source, t.parent);
    writeCopy(t.ctx.env, source, { content: "pullRequest:\n  template: docs/shared-pr.md\n", commit: "a".repeat(40), branch: "main", path: TEAM_FILE, readAt: "" });

    const args = ["team", "edit", "--template", "pr"];
    expect(await routeJson(t, [...args, "--repo", "repo-a", "--json"])).toMatchObject({
      kind: "repo", project: "test-project", repo: "repo-a", path: "docs/local-pr.md",
    });
    expect(await main([...args, "--repo", "repo-a"], t.ctx)).toBe(0);
    expect(t.lines.at(-1)).toContain("save with: dpek team edit --template pr --repo repo-a --content-file");
    expect(await routeJson(t, [...args, "--json"])).toMatchObject({ kind: "teamRepo", repo: source.repo, path: "docs/shared-pr.md" });
    expect(t.calls).toEqual([]);
  });

  it("keeps the configured shared source for a selected repository that inherits its rules", async () => {
    const t = world();
    t.addSet();
    setTeamRepo(t.ctx.env, source, t.parent);
    writeCopy(t.ctx.env, source, { content: "pullRequest:\n  template: docs/shared-pr.md\n", commit: "a".repeat(40), branch: "main", path: TEAM_FILE, readAt: "" });
    expect(await routeJson(t, ["team", "edit", "--repo", "repo-a", "--template", "pr", "--json"]))
      .toMatchObject({ kind: "teamRepo", repo: source.repo, path: "docs/shared-pr.md" });
  });

  it("asks the user to refresh if the shared source's template path is unknown", async () => {
    const t = world();
    write(t.dir, TEAM_FILE, "pullRequest:\n  template: docs/local-pr.md\n");
    setTeamRepo(t.ctx.env, source);
    expect(await main(["team", "edit", "--template", "pr", "--json"], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toMatch(/team show --refresh/);
    expect(t.lines).toEqual([]);
    expect(t.calls).toEqual([]);
  });
});
