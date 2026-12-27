import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

function fixture(routes: Route[]) {
  const { dir } = makeRepo();
  const http = fakeFetch(routes);
  const c = ctxFor(dir, http.fn);
  c.ctx.env.HOME = c.ctx.env.USERPROFILE = c.ctx.env.DPEK_HOME;
  const run = async (...argv: string[]) => {
    c.lines.length = c.errs.length = 0;
    const code = await main([...argv, "--json"], c.ctx);
    return { code, out: c.lines.join("\n"), error: c.errs.join("\n") };
  };
  return { run, calls: http.calls, writes: () => http.calls.filter(c => c.method !== "GET") };
}

it.each([[[]], [["--show", "Example"]]])("reports an inaccessible dashboard list as a read failure (%j)", async options => {
  const w = fixture([{ match: /dashboard\/dashboards\?/, respond: () => ({ status: 403, body: { message: "Synthetic refusal" } }) }]);
  expect(await w.run("devops", "dashboards", ...options)).toMatchObject({
    code: 1, out: "", error: expect.stringContaining("403"),
  });
  expect(w.calls).toHaveLength(1);
});

it.each([{ dashboardEntries: [] }, { value: [] }])("recognizes a genuine empty dashboard response (%j)", async body => {
  const w = fixture([{ match: /dashboard\/dashboards\?/, respond: () => ({ body }) }]);
  expect(await w.run("devops", "dashboards")).toEqual({ code: 0, out: "[]", error: "" });
});

it.each([false, true])("refuses an ambiguous pipeline name, including another result on page two (%s)", async paged => {
  const definitions = [{ id: 5, name: "receipt-ci", path: "/first" }, { id: 6, name: "Receipt-ci", path: "/second" }];
  const w = fixture([
    { match: /variablegroups\/3\?/, respond: () => ({ body: { id: 3, name: "vg-dev", variables: {} } }) },
    { match: /build\/definitions\?/, respond: c => {
      if (!paged) return { body: { value: definitions } };
      if (new URL(c.url).searchParams.has("continuationToken")) return { body: { value: [definitions[1]] } };
      return { body: { value: [definitions[0]] }, headers: { "x-ms-continuationtoken": "next" } };
    } },
  ]);
  expect(await w.run("library", "authorize", "--group", "3", "--pipeline", "receipt-ci")).toMatchObject({
    code: 1, error: expect.stringContaining("not unique (IDs 5, 6)"),
  });
  expect(w.writes()).toHaveLength(0);
  expect(w.calls.filter(c => c.url.includes("/definitions?"))).toHaveLength(paged ? 2 : 1);
});

it("refuses to infer a unique pipeline from an incomplete definition listing", async () => {
  const w = fixture([
    { match: /variablegroups\/3\?/, respond: () => ({ body: { id: 3, name: "vg-dev", variables: {} } }) },
    { match: /build\/definitions\?/, respond: () => ({
      body: { value: [{ id: 5, name: "receipt-ci" }] }, headers: { "x-ms-continuationtoken": "stuck" },
    }) },
  ]);
  expect(await w.run("library", "authorize", "--group", "3", "--pipeline", "receipt-ci")).toMatchObject({
    code: 1, error: expect.stringContaining("could not verify that pipeline name"),
  });
  expect(w.calls).toHaveLength(3);
  expect(w.writes()).toHaveLength(0);
});

it.each([5, 6])("reads the pipeline by explicit ID and rejects a conflicting receipt (%s)", async returnedId => {
  const w = fixture([
    { match: /variablegroups\/3\?/, respond: () => ({ body: { id: 3, name: "vg-dev", variables: {} } }) },
    { match: /build\/definitions\/5\?/, respond: () => ({ body: { id: returnedId, name: "receipt-ci" } }) },
    { method: "PATCH", match: /pipelinePermissions\/variablegroup\/3\?/, respond: () => ({ body: {} }) },
  ]);
  const result = await w.run("library", "authorize", "--group", "3", "--pipeline", "5");
  expect(w.calls.some(c => /\/definitions\?/.test(c.url))).toBe(false);
  if (returnedId === 5) {
    expect(result.code, result.error).toBe(0);
    expect(JSON.parse(result.out)).toEqual({ group: "vg-dev", pipeline: "receipt-ci", authorized: true });
    expect(w.writes().map(c => c.body)).toEqual([{ pipelines: [{ id: 5, authorized: true }] }]);
  } else {
    expect(result).toMatchObject({ code: 1, error: expect.stringContaining("could not verify pipeline ID 5") });
    expect(w.writes()).toHaveLength(0);
  }
});
