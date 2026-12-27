import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";
import { routeJson } from "./route-output.js";

function world() {
  let forbidden = true;
  const f = fakeFetch([
    { match: /\/ferron-org\/_apis\/packaging\/feeds\?/, respond: () => ({ body: { value: [{ id: "org-feed", name: "shared" }] } }) },
    { match: /\/test-project\/_apis\/packaging\/feeds\?/, respond: () => forbidden
      ? { status: 403, body: { message: "Synthetic refusal" } }
      : { body: { value: [{ id: "project-feed", name: "shared", project: { name: "test-project" } }] } } },
    { match: /\/feeds\/(org-feed|project-feed)\/packages\?/, respond: (c) => ({ body: { value: [
      { id: c.url.includes("project-feed") ? "intended" : "different", name: "orders" },
    ] } }) },
    { match: /\/Feeds\/project-feed\/Packages\/intended\/versions\?/, respond: () => ({ body: { value: [{ version: "2.0.0" }] } }) },
  ]);
  return { ...ctxFor(makeRepo().dir, f.fn), calls: f.calls, recover: () => (forbidden = false) };
}

describe("Azure Artifacts requires a verified feed scope", () => {
  it("lists visible feeds while marking the refused scope and keeps the existing JSON array", async () => {
    const t = world();
    expect(await routeJson(t, ["artifacts", "feeds", "--json"], 1)).toEqual([
      { id: "org-feed", name: "shared", scope: "organisation", upstream: false },
    ]);
    expect(t.errs.join("\n")).toMatch(/project feeds.*Synthetic refusal/is);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it.each(["packages", "versions"])("does not default %s to a same-name feed in another scope", async (sub) => {
    const t = world();
    const args = ["artifacts", sub, "--feed", "shared", ...(sub === "versions" ? ["--package", "orders"] : []), "--json", "--fresh"];
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toMatch(/project feeds.*feed id/is);
    expect(t.calls.some((c) => c.url.includes("/packages?"))).toBe(false);
    t.recover();
    expect(await routeJson(t, args)).toMatchObject(sub === "versions"
      ? { package: "orders", versions: [{ version: "2.0.0" }] }
      : { packages: [{ id: "intended" }] });
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("uses a verified exact feed ID even when only one scope can be read", async () => {
    const t = world();
    expect(await routeJson(t, ["artifacts", "packages", "--feed", "org-feed", "--json"])).toMatchObject({ packages: [{ id: "different" }] });
    expect(t.calls.filter((c) => c.url.includes("/packages?")).map((c) => new URL(c.url).pathname)).toEqual([
      "/ferron-org/_apis/packaging/feeds/org-feed/packages",
    ]);
  });
});
