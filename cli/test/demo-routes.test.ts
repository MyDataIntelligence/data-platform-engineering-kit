import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { demoFile, demoFolder } from "../src/lib/demo.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp, write } from "./helpers.js";
import { routeJson } from "./route-output.js";

const slug = "order-review";
const workspace = { id: "11111111-1111-1111-1111-111111111111", name: "Synthetic workspace" };
const origin = `https://app.fabric.microsoft.com/groups/${workspace.id}`;

function world(interrupted = false) {
  let unavailable = interrupted;
  const f = fakeFetch([
    { match: new RegExp(`/v1/workspaces/${workspace.id}$`), respond: () => ({ body: { id: workspace.id, displayName: workspace.name } }) },
    { match: new RegExp(`/v1/workspaces/${workspace.id}/items(?:\\?|$)`), respond: () => unavailable
      ? { status: 403, body: { message: "workspace denied" } }
      : { body: { value: [
        { id: "n1", displayName: "Orders", type: "Notebook" },
        { id: "l1", displayName: "Staging", type: "Lakehouse" },
        { id: "s1", displayName: "Staging", type: "SQLEndpoint" },
      ] } } },
  ]);
  const t = ctxFor(tmp(), f.fn);
  t.ctx.env.DPEK_FABRIC_TOKEN = "synthetic-token";
  const config = t.ctx.env.DPEK_CONFIG_HOME!;
  const seed = (id: string, story: number, ws?: typeof workspace) => write(config, join("demos", id, "demo.json"), JSON.stringify({
    slug: id, title: `Review ${story}`, lang: "en", workspace: ws,
    allowWords: [], numbers: [], stories: [{ id: story, title: "Verify orders", facts: { state: "Closed", done: true } }],
  }));
  seed(slug, 71, workspace);
  seed("another-review", 72);
  return { ...t, calls: f.calls, recover: () => (unavailable = false) };
}

describe("demo discovery routes", () => {
  it("lists saved demos in order from this config and never contacts Fabric", async () => {
    const t = world();
    expect(await routeJson(t, ["demo", "list", "--json"])).toEqual([
      { id: "another-review", title: "Review 72", stories: [72], folder: demoFolder(t.ctx.env, "another-review") },
      { id: slug, title: "Review 71", stories: [71], folder: demoFolder(t.ctx.env, slug) },
    ]);
    expect(t.calls).toEqual([]);
  });

  it("uses the saved workspace, links notebook and lakehouse, and omits the SQL endpoint", async () => {
    const t = world();
    expect(await routeJson(t, ["demo", "items", "--id", slug, "--json"])).toEqual({ workspace, items: [
      { id: "l1", name: "Staging", type: "Lakehouse", url: `${origin}/lakehouses/l1?experience=data-engineering`, verified: false },
      { id: "n1", name: "Orders", type: "Notebook", url: `${origin}/synapsenotebooks/n1?experience=data-engineering`, verified: true },
    ] });
    expect(t.calls.filter((c) => c.url.includes("/items")).map((c) => c.method)).toEqual(["GET"]);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("fails clearly without a workspace or access and can read the same demo after access returns", async () => {
    const t = world(true);
    const args = ["demo", "items", "--id", slug, "--json"];
    const before = readFileSync(demoFile(t.ctx.env, slug), "utf8");
    expect(await main(["demo", "items", "--id", "another-review"], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("has no workspace yet");
    expect(t.calls).toEqual([]);
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toMatch(/items of the workspace.*denied/is);
    expect(t.lines).toEqual([]);
    t.recover();
    expect(await routeJson(t, args)).toMatchObject({ workspace, items: [expect.objectContaining({ id: "l1" }), expect.objectContaining({ id: "n1" })] });
    expect(readFileSync(demoFile(t.ctx.env, slug), "utf8")).toBe(before);
  });
});
