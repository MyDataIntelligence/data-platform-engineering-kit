import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route, write } from "./helpers.js";
import { routeJson } from "./route-output.js";

const denied = { status: 403, body: { message: "Synthetic refusal" } };
function world(...routes: Route[]) {
  const f = fakeFetch(routes);
  return { ...ctxFor(makeRepo().dir, f.fn), calls: f.calls };
}

describe("test plans", () => {
  it("reports a refused area without claiming to have created a plan", async () => {
    let area = "test-project\\Former";
    const plans: unknown[] = [];
    const t = world({ method: "POST", match: /testplan\/plans\?/, respond: (c) => {
      if (c.body.areaPath !== "test-project\\Orders") return { status: 400, body: { message: "Area path no longer exists" } };
      plans.push(c.body);
      return { body: { id: 5, rootSuite: { id: 6 } } };
    } });
    const args = ["testplan", "create-plan", "--name", "Orders", "--json", "--area"];
    expect(await main([...args, area], t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("Area path no longer exists");
    expect(plans).toEqual([]);
    area = "test-project\\Orders";
    expect(await routeJson(t, [...args, area])).toEqual({ id: 5, name: "Orders", rootSuite: 6 });
    expect(plans).toEqual([{ name: "Orders", areaPath: area }]);
    expect(t.calls.map((c) => c.method)).toEqual(["POST", "POST"]);
  });

  it("waits for the selected plan's root before creating a suite and then posts exactly once", async () => {
    let rootReady = false;
    const suites: unknown[] = [];
    const t = world(
      { match: /testplan\/plans\/5\?/, respond: () => ({ body: { id: 5, ...(rootReady ? { rootSuite: { id: 6 } } : {}) } }) },
      { method: "POST", match: /testplan\/Plans\/5\/suites\?/, respond: (c) => (suites.push(c.body), { body: { id: 7 } }) },
    );
    const args = ["testplan", "create-suite", "--plan", "5", "--name", "Orders", "--json"];
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("could not find the root suite of plan 5");
    expect(t.calls.map((c) => c.method)).toEqual(["GET"]);
    rootReady = true;
    expect(await routeJson(t, [...args, "--fresh"])).toEqual({ plan: 5, id: 7, name: "Orders", parent: 6 });
    expect(suites).toEqual([{ name: "Orders", suiteType: "staticTestSuite", parentSuite: { id: 6 } }]);
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "GET", "POST"]);
  });

  it("refuses to show a passing total when later results are unavailable and shows the delayed failure on retry", async () => {
    let blocked = true;
    const t = world({ match: /test\/runs\/49\/results\?/, respond: (c) => {
      const skip = new URL(c.url).searchParams.get("$skip");
      if (skip === "0") return { body: { value: Array.from({ length: 1000 }, (_, id) => ({ id, outcome: "Passed" })) } };
      return blocked ? denied : { body: { value: [{ id: 1000, outcome: "Failed", testCaseTitle: "Orders include a header" }] } };
    } });
    const args = ["testplan", "results", "--run", "49", "--json", "--fresh"];
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("Synthetic refusal");
    blocked = false;
    expect(await routeJson(t, args)).toEqual({ run: 49, counts: { Passed: 1000, Failed: 1 }, results: [
      { id: 1000, outcome: "Failed", testCaseTitle: "Orders include a header" },
    ] });
    expect(t.calls.map((c) => [c.method, new URL(c.url).searchParams.get("$skip")])).toEqual([
      ["GET", "0"], ["GET", "1000"], ["GET", "0"], ["GET", "1000"],
    ]);
  });
});

describe("artifacts registry", () => {
  it("requires the exact package instead of showing the versions of its name-prefix match", async () => {
    let exact = false;
    const t = world(
      { match: /\/ferron-org\/_apis\/packaging\/feeds\?/, respond: () => ({ body: { value: [{ id: "f1", name: "synthetic-feed" }] } }) },
      { match: /\/test-project\/_apis\/packaging\/feeds\?/, respond: () => ({ body: { value: [] } }) },
      { match: /\/feeds\/f1\/packages\?/, respond: () => ({ body: {
        value: [{ id: "prefix", name: "orders-archive" }, ...(exact ? [{ id: "exact", name: "orders" }] : [])],
      } }) },
      { match: /\/Feeds\/f1\/Packages\/exact\/versions\?/, respond: () => ({ body: { value: [{ version: "2.0.0", isLatest: true }] } }) },
    );
    const args = ["artifacts", "versions", "--feed", "synthetic-feed", "--package", "orders", "--json", "--fresh"];
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("package 'orders' not found");
    expect(t.calls.some((c) => c.url.includes("/versions?"))).toBe(false);
    exact = true;
    expect(await routeJson(t, args)).toMatchObject({ package: "orders", versions: [{ version: "2.0.0", latest: true }] });
    expect(t.calls.filter((c) => c.url.includes("/versions?")).map((c) => new URL(c.url).pathname)).toEqual([
      "/ferron-org/_apis/packaging/Feeds/f1/Packages/exact/versions",
    ]);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });
});

describe("wiki administration", () => {
  it("keeps a failed code-wiki source lookup from creating a wiki for the default repository", async () => {
    const t = world(
      { match: /\/_apis\/projects\/test-project\?/, respond: () => ({ body: { id: "p1" } }) },
      { match: /git\/repositories\/repo-b\?/, respond: () => denied },
    );
    expect(await main(["wiki", "create-wiki", "--name", "Orders", "--code", "--repo", "repo-b", "--folder", "docs", "--json"], t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("Synthetic refusal");
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
    expect(t.calls[1].url).toMatch(/repositories\/repo-b\?/);
  });

  it("does not claim an attachment exists after a denied upload and retries with the original input", async () => {
    let allowed = false;
    const attached: unknown[] = [];
    const t = world(
      { match: /\/wiki\/wikis\?/, respond: () => ({ body: { value: [{ id: "w1", name: "test-project.wiki", type: "projectWiki" }] } }) },
      { method: "PUT", match: /\/wiki\/wikis\/w1\/attachments\?/, respond: (c) => {
        if (!allowed) return denied;
        attached.push(c.body);
        return { body: { name: "orders.txt", path: ".attachments/orders.txt" } };
      } },
    );
    write(t.ctx.cwd, "orders.txt", "Synthetic evidence\n");
    const file = join(t.ctx.cwd, "orders.txt");
    const args = ["wiki", "attach", "--file", file, "--json"];
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("Synthetic refusal");
    expect(attached).toEqual([]);
    allowed = true;
    expect(await routeJson(t, args)).toEqual({ wiki: "test-project.wiki", name: "orders.txt", path: ".attachments/orders.txt", url: expect.stringContaining("path=%2F.attachments%2Forders.txt&") });
    expect(attached).toHaveLength(1);
    const uploads = t.calls.filter((c) => c.method !== "GET");
    expect(uploads.map((c) => c.method)).toEqual(["PUT", "PUT"]);
    expect(uploads[0].body).toEqual(uploads[1].body);
    expect(readFileSync(file, "utf8")).toBe("Synthetic evidence\n");
  });
});

describe("library create", () => {
  it("rejects a damaged input document before reading the project or posting a group", async () => {
    const groups: unknown[] = [];
    const t = world(
      { match: /\/_apis\/projects\/test-project\?/, respond: () => ({ body: { id: "p1", name: "test-project" } }) },
      { method: "POST", match: /distributedtask\/variablegroups\?/, respond: (c) => {
        groups.push(c.body);
        return { body: { id: 8, ...c.body } };
      } },
    );
    write(t.ctx.cwd, "vars.json", '{"RETRIES":');
    const args = ["library", "create", "--group", "vg-dev", "--vars-file", join(t.ctx.cwd, "vars.json"), "--json"];
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toMatch(/vars\.json|JSON/i);
    expect(t.calls).toEqual([]);
    write(t.ctx.cwd, "vars.json", '{"RETRIES":"2"}');
    expect(await routeJson(t, args)).toMatchObject({ id: 8, name: "vg-dev", type: "Vsts" });
    expect(groups).toEqual([expect.objectContaining({ name: "vg-dev", variables: { RETRIES: { value: "2", isSecret: false } } })]);
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
  });
});
