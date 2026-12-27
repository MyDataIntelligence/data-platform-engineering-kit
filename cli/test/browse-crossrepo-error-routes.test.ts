import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp, type Route } from "./helpers.js";
import { routeJson } from "./route-output.js";

const sha = "a".repeat(40);
const project = "test-project";
const denied = { status: 403, body: { message: "Synthetic refusal" } };
function world(...routes: Route[]) {
  const f = fakeFetch(routes);
  const t = ctxFor(makeRepo().dir, f.fn);
  return { ...t, calls: f.calls };
}
afterEach(() => vi.unstubAllEnvs());

describe("browse workflow reads", () => {
  it("reports an unavailable YAML ref without planning or queuing from the default branch", async () => {
    let allowed = false;
    const t = world(
      { match: /build\/definitions\/21\?/, respond: () => ({ body: {
        id: 21, name: "Orders", repository: { id: "r1", name: "test-repo", defaultBranch: "refs/heads/main" },
        process: { type: 2, yamlFilename: "/tests/check.yml" },
      } }) },
      { match: /repositories\/r1\/items\?/, respond: () => allowed
        ? { body: { content: "stages:\n  - stage: Validate\n", commitId: sha } } : denied },
      { match: /repositories\/r1\/commits\//, respond: () => ({ body: { comment: "Update pipeline" } }) },
    );
    const args = ["browse", "run-plan", "--project", project, "--pipeline", "21", "--ref", "feature/sandbox", "--json"];
    expect(await routeJson(t, args, 1)).toMatchObject({ error: {
      kind: "failed", message: expect.stringMatching(/check\.yml.*feature\/sandbox.*Synthetic refusal/),
    } });
    expect(t.calls.filter((c) => c.url.includes("/commits/"))).toHaveLength(0);
    allowed = true;
    expect(await routeJson(t, [...args, "--refresh"])).toMatchObject({
      ref: { name: "feature/sandbox", kind: "branch", commit: sha, message: "Update pipeline" },
      stages: [expect.objectContaining({ identifier: "Validate" })], dependencySource: "yaml",
    });
    const queried = t.calls.filter((c) => c.url.includes("/items?"));
    expect(queried.map((c) => new URL(c.url).searchParams.get("versionDescriptor.version"))).toEqual(["feature/sandbox", "feature/sandbox"]);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("does not cache a denied artifact download; successful retry extracts the exact entry without opening an app", async () => {
    const dir = tmp("dpek-artifact-temp-");
    for (const key of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(key, dir);
    const zip = new JSZip();
    zip.file("results/orders.log", "All orders verified\n");
    const bytes = await zip.generateAsync({ type: "uint8array" });
    let allowed = false;
    const t = world(
      { match: /build\/builds\/339\/artifacts\?/, respond: () => ({ body: { value: [
        { name: "results", resource: { type: "PipelineArtifact", downloadUrl: "https://dev.azure.com/ferron-org/_apis/artifact/test" } },
      ] } }) },
      { match: /\/_apis\/artifact\/test\?/, respond: () => allowed ? { bytes } : denied },
    );
    const base = ["--project", project, "--run", "339", "--artifact", "results", "--json"];
    expect(await routeJson(t, ["browse", "artifact-files", ...base], 1)).toMatchObject({ error: {
      message: expect.stringContaining("(403)"),
    } });
    expect(existsSync(join(dir, "dpek-artifacts"))).toBe(false);
    allowed = true;
    expect(await routeJson(t, ["browse", "artifact-files", ...base, "--refresh"])).toMatchObject({
      files: [{ path: "orders.log", bytes: 20 }], tooLarge: false,
    });
    const opened = await routeJson<{ file: string }>(t, ["browse", "artifact-open", ...base, "--path", "orders.log"]);
    expect(opened).toMatchObject({ path: "orders.log", content: "All orders verified\n", kind: "log" });
    const localPath = relative(dir, opened.file);
    expect(isAbsolute(localPath) || localPath.startsWith("..")).toBe(false);
    expect(readFileSync(opened.file, "utf8")).toBe("All orders verified\n");
    expect(t.calls.filter((c) => c.url.includes("/artifact/test?"))).toHaveLength(2);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("refuses draft deletion when the signed-in user no longer owns the definition", async () => {
    const t = world(
      { match: /\/_apis\/connectionData\?/, respond: () => ({ body: { authenticatedUser: { id: "self", providerDisplayName: "Test User" } } }) },
      { match: /build\/definitions\/21\?/, respond: () => ({ body: {
        id: 21, name: "draft-orders", path: "\\Drafts", authoredBy: { id: "other", displayName: "Other owner" },
      } }) },
    );
    expect(await routeJson(t, ["browse", "draft-delete", "--project", project, "--pipeline", "21", "--json"], 1))
      .toMatchObject({ error: { kind: "noAccess", message: expect.stringContaining("only the one who made a draft") } });
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
    expect(t.calls.some((c) => /builds|leases|refs/.test(c.url))).toBe(false);
  });
});

describe("crossrepo status", () => {
  it("does not stand in a sibling PR for an unreadable linked PR, and reads both once access returns", async () => {
    let allow = false;
    const branch = "feature/7-orders";
    const rel = (repo: string, id: number) => ({ rel: "ArtifactLink", url: `vstfs:///Git/PullRequestId/p1%2F${repo}%2F${id}` });
    const pull = (repo: string, id: number) => ({
      pullRequestId: id, title: `Orders ${id}`, status: "active", sourceRefName: `refs/heads/${branch}`, targetRefName: "refs/heads/main",
      repository: { id: `r${id}`, name: repo, project: { id: "p1" } },
    });
    const t = world(
      { match: /\/wit\/workitems\/7\?/, respond: () => ({ body: { relations: [rel("r11", 11), rel("r12", 12)] } }) },
      { match: /\/git\/pullrequests\/11\?/, respond: () => ({ body: pull("test-repo", 11) }) },
      { match: /\/git\/pullrequests\/12\?/, respond: () => allow ? { body: pull("repo-b", 12) } : denied },
      { match: /\/stats\/branches\?/, respond: () => ({ body: { aheadCount: 1, behindCount: 0 } }) },
      { match: /\/build\/builds\?/, respond: () => ({ body: { value: [] } }) },
    );
    const args = ["crossrepo", "status", "--story", "7", "--json", "--fresh"];
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("Synthetic refusal");
    expect(t.calls.some((c) => c.url.includes("/builds?"))).toBe(false);
    allow = true;
    expect(await routeJson(t, args)).toMatchObject({ story: 7, repos: [
      { repo: "test-repo", pr: 11, branch, ahead: 1 },
      { repo: "repo-b", pr: 12, branch, ahead: 1 },
    ] });
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });
});
