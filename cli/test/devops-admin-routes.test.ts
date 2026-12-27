import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

function world(routes: Route[]) {
  const { dir } = makeRepo();
  const http = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(dir, http.fn);
  ctx.env.HOME = ctx.env.USERPROFILE = ctx.env.DPEK_HOME;
  const run = async (...argv: string[]) => {
    lines.length = errs.length = 0;
    const code = await main(argv, ctx);
    return { code, out: lines.join("\n"), error: errs.join("\n") };
  };
  const json = async (...argv: string[]) => {
    const { code, out, error } = await run(...argv, "--json");
    expect(code, error || out).toBe(0);
    return JSON.parse(out);
  };
  return { run, json, calls: http.calls, writes: () => http.calls.filter(c => c.method !== "GET") };
}

it("lists project dashboards and shows only the requested dashboard's widgets", async () => {
  const w = world([
    { match: /test-project\/_apis\/dashboard\/dashboards\?/, respond: () => ({ body: {
      dashboardEntries: [{ id: "board-a", name: "Overview" }, { id: "board-b", name: "Validation" }],
    } }) },
    { match: /test-project\/_apis\/dashboard\/dashboards\/board-b\?/, respond: () => ({ body: {
      widgets: [{ name: "Build status", contributionId: "test.build" }],
    } }) },
  ]);
  expect(await w.json("devops", "dashboards")).toEqual([{ id: "board-a", name: "Overview" }, { id: "board-b", name: "Validation" }]);
  expect(await w.json("devops", "dashboards", "--show", "validation")).toEqual({
    name: "Validation", widgets: [{ name: "Build status", type: "test.build" }],
  });
  expect(await w.run("devops", "dashboards", "--show", "Former board")).toMatchObject({
    code: 1, error: expect.stringContaining("not found"),
  });
  expect(w.calls.filter(c => /dashboards\/board/.test(c.url))).toHaveLength(1);
  expect(w.writes()).toEqual([]);
});

it("scopes notification subscriptions to the authenticated user unless --all is explicit", async () => {
  const own = { id: "sub-a", description: "My build", status: "enabled", channel: { type: "Email" }, subscriber: { displayName: "Synthetic self" } };
  const other = { id: "sub-b", description: "Other build", status: "enabled" };
  const w = world([
    { match: /\/_apis\/connectionData\?/i, respond: () => ({ body: { authenticatedUser: { id: "test-user" } } }) },
    { match: /\/_apis\/notification\/subscriptions\?/, respond: c => ({ body: {
      value: new URL(c.url).searchParams.has("targetId") ? [own] : [own, other],
    } }) },
  ]);
  expect(await w.json("devops", "subscriptions")).toEqual([
    { id: "sub-a", description: "My build", status: "enabled", channel: "Email", subscriber: "Synthetic self" },
  ]);
  expect((await w.json("devops", "subscriptions", "--all", "--top", "2")).map((s: { id: string }) => s.id)).toEqual(["sub-a", "sub-b"]);
  const queries = w.calls.filter(c => c.url.includes("/subscriptions?")).map(c => new URL(c.url).searchParams);
  expect(queries.map(q => q.get("targetId"))).toEqual(["test-user", null]);
  expect(queries[1].get("$top")).toBe("2");
  expect(w.writes()).toEqual([]);
});

it("sends a scoped code search to the search service and reports matches without source content", async () => {
  const w = world([
    { method: "POST", match: /\/search\/codesearchresults\?/, respond: () => ({ body: {
      count: 1, results: [{ path: "/src/receipt.py", fileName: "receipt.py", repository: { name: "test-repo" },
        versions: [{ branchName: "main" }], matches: { content: [{ charOffset: 3 }, { charOffset: 5 }] } }],
    } }) },
  ]);
  expect(await w.json("search", "code", "--text", "receipt", "--path", "/src", "--branch", "main", "--top", "5")).toEqual({
    count: 1, results: [{ repository: "test-repo", path: "/src/receipt.py", file: "receipt.py", matches: 2, branch: "main" }],
  });
  const [query] = w.writes();
  expect(new URL(query.url).hostname).toBe("almsearch.dev.azure.com");
  expect(query.body).toEqual({
    searchText: "receipt", $skip: 0, $top: 5, filters: { Project: ["test-project"], Repository: ["test-repo"], Path: ["/src"], Branch: ["main"] }, includeFacets: false,
  });
  expect(await w.run("search", "code", "--text", " ")).toMatchObject({ code: 1, error: expect.stringContaining("--text") });
  expect(w.writes()).toHaveLength(1); // only the read-only search POST above
});

it("returns the push summaries for the requested repo branch and the exact requested policy", async () => {
  const policy = { id: 17, isEnabled: true, isBlocking: true, type: { displayName: "Minimum reviewers" }, settings: {
    minimumApproverCount: 2, scope: [{ refName: "refs/heads/main", matchKind: "Exact", repositoryId: "test-repo-id" }],
  } };
  const w = world([
    { match: /repositories\/test-repo\/pushes\?/, respond: () => ({ body: {
      value: [{ pushId: 13, date: "2026-12-01T10:00:00Z", pushedBy: { displayName: "Synthetic author" } }],
    } }) },
    { match: /policy\/configurations\/17\?/, respond: () => ({ body: policy }) },
  ]);
  expect(await w.json("repo", "pushes", "--branch", "feature/receipts", "--top", "2")).toEqual([
    { pushId: 13, date: "2026-12-01", by: "Synthetic author" },
  ]);
  const query = new URL(w.calls[0].url).searchParams;
  expect(query.get("searchCriteria.refName")).toBe("refs/heads/feature/receipts");
  expect(query.get("$top")).toBe("2");
  expect(await w.json("policy", "show", "--id", "17")).toEqual(policy);
  expect(await w.run("policy", "show", "--id", "0")).toMatchObject({ code: 1 });
  expect(w.calls).toHaveLength(2);
  expect(w.writes()).toEqual([]);
});

it("removes one variable while preserving the other and refuses removing a missing variable", async () => {
  let group = { id: 3, name: "vg-dev", type: "Vsts", variables: {
    REMOVE: { value: "temporary" }, KEEP: { value: "permanent" }, MASKED: { isSecret: true, value: null },
  } };
  const w = world([
    { match: /variablegroups\/3\?/, respond: () => ({ body: group }) },
    { match: /projects\/test-project\?/, respond: () => ({ body: { id: "test-project-id", name: "test-project" } }) },
    { method: "PUT", match: /variablegroups\/3\?/, respond: c => { group = c.body; return { body: group }; } },
  ]);
  expect(await w.json("library", "unset", "--group", "3", "--name", "REMOVE")).toEqual({ group: "vg-dev", removed: "REMOVE" });
  expect(group.variables).toEqual({ KEEP: { value: "permanent" }, MASKED: { isSecret: true, value: null } });
  expect(w.writes()[0].body.variableGroupProjectReferences).toEqual([
    { projectReference: { id: "test-project-id", name: "test-project" }, name: "vg-dev", description: "" },
  ]);
  expect(await w.run("library", "unset", "--group", "3", "--name", "REMOVE")).toMatchObject({
    code: 1, error: expect.stringContaining("has no variable"),
  });
  expect(w.writes()).toHaveLength(1);
});

it("authorizes and revokes just the named pipeline and never writes when selection fails", async () => {
  const permissions = new Map<number, boolean>([[6, true]]);
  const w = world([
    { match: /variablegroups\/3\?/, respond: () => ({ body: { id: 3, name: "vg-dev", type: "Vsts", variables: {} } }) },
    { match: /build\/definitions\?/, respond: () => ({ body: { value: [{ id: 6, name: "receipt-ci-other" }, { id: 5, name: "receipt-ci" }] } }) },
    { method: "PATCH", match: /pipelinePermissions\/variablegroup\/3\?/, respond: c => {
      for (const p of c.body.pipelines) permissions.set(p.id, p.authorized);
      return { body: {} };
    } },
  ]);
  const args = ["library", "authorize", "--group", "3", "--pipeline"];
  expect(await w.json(...args, "receipt-ci")).toEqual({ group: "vg-dev", pipeline: "receipt-ci", authorized: true });
  expect(permissions.get(5)).toBe(true);
  expect(await w.json(...args, "receipt-ci", "--revoke")).toEqual({ group: "vg-dev", pipeline: "receipt-ci", authorized: false });
  expect(permissions.get(5)).toBe(false);
  expect(permissions.get(6)).toBe(true);
  expect(await w.run(...args, "receipt-missing")).toMatchObject({ code: 1, error: expect.stringContaining("not found") });
  expect(w.writes().map(c => c.body)).toEqual([
    { pipelines: [{ id: 5, authorized: true }] }, { pipelines: [{ id: 5, authorized: false }] },
  ]);
});
