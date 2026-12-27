import { describe, expect, it } from "vitest";
import { ctxFor, fakeFetch, sh } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";
import { routeJson } from "./route-output.js";

describe("story browser branch routes", () => {
  it.each([
    { sub: "start", id: 101, title: "Export orders", branch: "feature/101-export-orders", args: ["--set", "none", "--no-assign"] },
    { sub: "fix-branch", id: 301, title: "Repair totals", branch: "feature/301-repair-totals", args: [] },
  ])("$sub pushes the expected branch from main, links it, and leaves the checkout in place", async ({ sub, id, title, branch, args }) => {
    const { dir, bare } = makeNamedRepo(newParent(), "repo-a");
    const patches: Parameters<typeof storyRoutes>[2] = [];
    const fixture = ctxFor(dir, fakeFetch([
      { match: /workitemtypes\/User%20Story\/states/, respond: () => ({ body: { value: [
        { name: "New", category: "Proposed" }, { name: "Active", category: "InProgress" }, { name: "Closed", category: "Completed" },
      ] } }) },
      ...storyRoutes(id, { title, state: "Active", project: "test-project" }, patches),
    ]).fn);
    const result = await routeJson(fixture, ["stories", sub, "--id", String(id), "--base", "main", ...args]);

    if (sub === "fix-branch") expect(result).toMatchObject({ id, branch, base: "main", created: true, pushed: true, linked: true });
    else expect(result).toMatchObject({ story: id, repos: [{ branch, base: "main", created: true, pushed: true, linked: true }] });
    expect(sh(dir, ["branch", "--show-current"])).toBe("main");
    expect(sh(bare, ["rev-parse", `refs/heads/${branch}`])).toBe(sh(bare, ["rev-parse", "refs/heads/main"]));
    expect(patches).toHaveLength(1);
    expect(patches[0].ops).toContainEqual({ op: "add", path: "/relations/-", value: {
      rel: "ArtifactLink", url: `vstfs:///Git/Ref/proj-1%2Frepo-repo-a%2FGB${encodeURIComponent(branch)}`, attributes: { name: "Branch" },
    } });
  });
});
