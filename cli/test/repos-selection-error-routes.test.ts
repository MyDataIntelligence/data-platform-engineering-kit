import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp, type Route } from "./helpers.js";
import { routeJson } from "./route-output.js";

const sha = "a".repeat(40);
const zero = "0".repeat(40);

function world(...routes: Route[]) {
  const f = fakeFetch(routes);
  return { ...ctxFor(makeRepo().dir, f.fn), calls: f.calls };
}

describe("repository selection and mutations through the router", () => {
  it("respects a per-ref refusal in a successful HTTP response, then creates the tag at the requested commit on retry", async () => {
    let allow = false;
    const tags = new Map<string, string>();
    const t = world({
      method: "POST", match: /\/repositories\/test-repo\/refs\?/,
      respond: ({ body }) => {
        if (allow) tags.set(body[0].name, body[0].newObjectId);
        return { body: { value: [allow ? { success: true } : { success: false, updateStatus: "staleOldObjectId" }] } };
      },
    });
    const args = ["repo", "tag", "create", "--name", "verify-1", "--from", sha, "--lightweight", "--json"];
    expect(await main(args, t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("staleOldObjectId");
    expect(t.lines).toEqual([]);
    expect(tags.size).toBe(0);
    expect(t.calls).toHaveLength(1);
    allow = true;
    expect(await routeJson(t, args)).toMatchObject({ tag: "verify-1", sha, annotated: false });
    expect([...tags]).toEqual([["refs/tags/verify-1", sha]]);
    expect(t.calls.map((c) => c.body)).toEqual(Array(2).fill([{ name: "refs/tags/verify-1", oldObjectId: zero, newObjectId: sha }]));
  });

  it.each([
    { sub: "tree", args: ["--path", "orders"], query: "scopePath", response: { body: { value: [{ path: "/orders/current.py" }] } },
      output: [{ path: "/orders/current.py" }] },
    { sub: "file", args: ["--path", "orders/current.py"], query: "path", response: { text: "current = 7\n" },
      output: { path: "orders/current.py", content: "current = 7\n" } },
  ])("repo $sub preserves the requested version and path across a denied read", async ({ sub, args, query, response, output }) => {
    let denied = true;
    const t = world({ match: /\/repositories\/test-repo\/items\?/, respond: () => denied
      ? { status: 403, body: { message: "No access to that revision" } } : response });
    const argv = ["repo", sub, ...args, "--commit", sha, "--json", "--fresh"];
    expect(await main(argv, t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("No access to that revision");
    denied = false;
    expect(await routeJson(t, argv)).toMatchObject(output);
    expect(t.calls).toHaveLength(2);
    for (const c of t.calls) {
      const q = new URL(c.url).searchParams;
      expect(q.get(query)).toBe("/" + args[1]);
      expect(q.get("versionDescriptor.version")).toBe(sha);
      expect(q.get("versionDescriptor.versionType")).toBe("commit");
      expect(c.method).toBe("GET");
    }
  });

  it("does not fork into the current project when the requested destination cannot be verified", async () => {
    const t = world(
      { match: /\/git\/repositories\/test-repo\?/, respond: () => ({ body: { id: "r1", project: { id: "p1" } } }) },
      { match: /\/_apis\/projects\/test-secondary\?/, respond: () => ({ status: 403, body: { message: "Destination inaccessible" } }) },
    );
    expect(await main(["repo", "forks", "create", "--into-project", "test-secondary", "--name", "fork-orders", "--json"], t.ctx)).toBe(1);
    expect(t.lines).toEqual([]);
    expect(t.errs.join("\n")).toContain("Destination inaccessible");
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
    expect(new URL(t.calls[1].url).pathname).toBe("/ferron-org/_apis/projects/test-secondary");
  });

  it("does not erase a saved preference when a new destination is not a clone", async () => {
    const t = world();
    expect(await routeJson(t, ["repos", "prefer", "test-repo", t.ctx.cwd, "--json"])).toEqual({ "test-repo": t.ctx.cwd });
    const path = join(t.ctx.env.DPEK_CONFIG_HOME!, "repos.json");
    const previous = readFileSync(path, "utf8");
    expect(await main(["repos", "prefer", "test-repo", tmp(), "--json"], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("not a git clone");
    expect(readFileSync(path, "utf8")).toBe(previous);
    expect(await routeJson(t, ["repos", "prefer", "--json"])).toEqual({ "test-repo": t.ctx.cwd });
    expect(t.calls).toEqual([]);
  });
});
