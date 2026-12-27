import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";
import { routeJson } from "./route-output.js";

const args = ["crossrepo", "status", "--story", "7", "--fresh"];

function world() {
  let state: "denied" | "missing" | "malformed" | "healthy" = "healthy";
  const f = fakeFetch([
    { match: /wit\/workitems\/7\?/, respond: () => ({ body: { relations: [
      { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/p1%2Fr1%2F11" },
    ] } }) },
    { match: /git\/pullrequests\/11\?/, respond: () => ({ body: {
      pullRequestId: 11, title: "Orders", status: "active", sourceRefName: "refs/heads/feature/7-orders", targetRefName: "refs/heads/main",
      repository: { id: "r1", name: "test-repo", project: { id: "p1" } },
    } }) },
    { match: /stats\/branches\?/, respond: () => {
      if (state === "denied") return { status: 403, body: { message: "Synthetic refusal" } };
      if (state === "missing") return { status: 404, body: { message: "Missing branch" } };
      return { body: state === "healthy" ? { aheadCount: 1, behindCount: 2 } : {} };
    } },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
  ]);
  return { ...ctxFor(makeRepo().dir, f.fn), calls: f.calls, state: (next: typeof state) => (state = next) };
}

describe("crossrepo status branch statistics", () => {
  it("keeps the PR visible and distinguishes access denial from a missing branch", async () => {
    const t = world();
    t.state("denied");
    expect(await main(args, t.ctx)).toBe(0);
    expect(t.lines.join("\n")).toContain("branch statistics not readable");
    expect(t.lines.join("\n")).not.toContain("branch gone");
    const denied = await routeJson<{ repos: object[] }>(t, [...args, "--json"]);
    expect(denied.repos).toEqual([expect.objectContaining({ pr: 11, prStatus: "active", branchStatsError: expect.stringContaining("(403)") })]);
    expect(denied.repos[0]).not.toHaveProperty("ahead");
    t.state("missing");
    expect(await routeJson(t, [...args, "--json"])).toMatchObject({ repos: [{ pr: 11, branchMissing: true }] });
    t.state("healthy");
    const repaired = await routeJson<{ repos: object[] }>(t, [...args, "--json"]);
    expect(repaired.repos).toEqual([expect.objectContaining({ pr: 11, ahead: 1, behind: 2 })]);
    expect(repaired.repos[0]).not.toHaveProperty("branchStatsError");
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("treats a successful response without branch statistics as unknown", async () => {
    const t = world();
    t.state("malformed");
    expect(await routeJson(t, [...args, "--json"])).toMatchObject({ repos: [{
      pr: 11, branchStatsError: expect.stringContaining("incomplete"),
    }] });
  });
});
