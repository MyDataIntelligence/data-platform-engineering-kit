import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";
import { routeJson } from "./route-output.js";

const project = "test-project";
const unavailable = { status: 403, body: { message: "Synthetic read denied" } };
function world(...routes: Route[]) {
  const f = fakeFetch(routes);
  return { ...ctxFor(makeRepo().dir, f.fn), calls: f.calls };
}

describe("Azure discovery commands through the router", () => {
  it.each([
    { args: ["devops", "teams", "--members", "Release"], match: /\/projects\/test-project\/teams\?/, forbidden: /\/members\?/ },
    { args: ["devops", "pools", "--agents", "Release"], match: /\/_apis\/distributedtask\/pools\?/, forbidden: /\/agents\?/ },
    { args: ["devops", "permissions", "actions", "--namespace", "Git"], match: /\/_apis\/securitynamespaces\?/, forbidden: /\/_apis\/permissions\// },
    { args: ["policy", "types"], match: /\/_apis\/policy\/types\?/ },
    { args: ["policy", "list", "--all-repos"], match: /\/_apis\/policy\/configurations\?/ },
    { args: ["library", "list", "--filter", "orders"], match: /\/_apis\/distributedtask\/variablegroups\?/ },
    { args: ["library", "show", "--group", "8"], match: /\/_apis\/distributedtask\/variablegroups\/8\?/ },
  ])("$args propagates a refusal before output or dependent requests", async ({ args, match, forbidden }) => {
    const t = world({ match, respond: () => unavailable });
    expect(await main([...args, "--json"], t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("Synthetic read denied");
    expect(t.calls.map((c) => c.method)).toEqual(["GET"]);
    expect(t.calls[0].url).toMatch(match);
    if (forbidden) expect(t.calls[0].url).not.toMatch(forbidden);
  });

  it("discards a partial project listing when a continuation fails and returns both pages after retry", async () => {
    let blocked = true;
    const t = world({ match: /\/_apis\/projects\?/, respond: (c) => {
      if (!new URL(c.url).searchParams.has("continuationToken"))
        return { body: { value: [{ id: "p1", name: project }] }, headers: { "x-ms-continuationtoken": "p2" } };
      return blocked ? unavailable : { body: { value: [{ id: "p2", name: "test-project-next" }] } };
    } });
    const args = ["devops", "projects", "--json"];
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("Synthetic read denied");
    blocked = false;
    expect(await routeJson(t, args)).toEqual([{ id: "p1", name: project }, { id: "p2", name: "test-project-next" }]);
    expect(t.calls.filter((c) => c.url.includes("continuationToken=p2"))).toHaveLength(2);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it.each([
    { sub: "wiki", resource: "wikisearchresults", key: "Project", extra: [],
      hit: { path: "/Orders", wiki: { name: "Synthetic Wiki" } }, row: { path: "/Orders", wiki: "Synthetic Wiki" } },
    { sub: "items", resource: "workitemsearchresults", key: "System.TeamProject", extra: ["--type", "Bug"],
      hit: { fields: { "system.id": 71, "system.workitemtype": "Bug" } }, row: { id: 71, type: "Bug" } },
  ])("search $sub retries the identical scoped read without pretending there were no results", async ({ sub, resource, key, extra, hit, row }) => {
    let blocked = true;
    const t = world({ method: "POST", match: new RegExp(`/search/${resource}\\?`), respond: () =>
      blocked ? unavailable : { body: { count: 1, results: [hit] } } });
    const args = ["search", sub, "--text", "orders", ...extra, "--json"];
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("Synthetic read denied");
    blocked = false;
    expect(await routeJson(t, args)).toMatchObject({ count: 1, results: [row] });
    expect(t.calls.map((c) => [c.method, new URL(c.url).hostname, c.body.filters[key]])).toEqual([
      ["POST", "almsearch.dev.azure.com", [project]], ["POST", "almsearch.dev.azure.com", [project]],
    ]);
    expect(t.calls[0].body).toEqual(t.calls[1].body);
  });
});
