import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { repoClient } from "../src/lib/context.js";
import { findActivePr } from "../src/lib/ado.js";
import { knownPrTarget, rememberPrTarget } from "../src/lib/prTarget.js";
import { ctxFor, fakeFetch, makeRepo, sh, type Route } from "./helpers.js";

const source = "feature/1234-example";
const row = (n: number, status = "active") => ({
  pullRequestId: n, status, title: "Test", sourceRefName: "refs/heads/" + source,
  targetRefName: n === 41 ? "refs/heads/main" : "refs/heads/staging",
});

function world(routes: Route[]) {
  const { dir } = makeRepo();
  sh(dir, ["switch", "-c", source]);
  const f = fakeFetch(routes);
  const c = ctxFor(dir, f.fn);
  c.ctx.env.DPEK_ADO_CACHE = "0";
  rememberPrTarget(dir, source, "main", 41);
  return { ...c, dir, calls: f.calls, client: repoClient(c.ctx).client };
}

const list = /\/pullrequests\?/;
const next = { "x-ms-continuationtoken": "page2" };
const split: Route = { match: list, respond: ({ url }) => {
  const q = new URL(url).searchParams;
  const status = q.get("searchCriteria.status") ?? "active";
  return q.get("continuationToken") === "page2"
    ? { body: { value: [row(42, status)] } }
    : { body: { value: [row(41, status)] }, headers: next };
} };

describe("one implicit PR per source branch", () => {
  it.each([
    "pr abandon", "pr publish", "pr reactivate", "pr show", "pr checks", "pr requeue",
    "pr tldr", "pr changes", "review show", "pipeline status", "pipeline logs --failed",
  ])("rejects a second match on another page before using either PR for %s", async (command) => {
    const t = world([split]);
    expect(await main(command.split(" "), t.ctx)).toBe(1);
    expect(t.errs.join(" ")).toMatch(/more than one (active|abandoned) pull request.*--pr/);
    expect(t.calls.map(c => c.method)).toEqual(["GET", "GET"]);
    expect(t.calls.every(c => list.test(c.url))).toBe(true);
    expect(new URL(t.calls[1].url).searchParams.get("continuationToken")).toBe("page2");
    if (command !== "pr reactivate") expect(knownPrTarget(t.dir, source)).toBeUndefined();
  });

  it.each([[41, 42], [42, 41]])("never infers a target from the order %i, %i", async (first, last) => {
    const t = world([{ match: list, respond: () => ({ body: { value: [row(first), row(last)] } }) }]);
    await expect(findActivePr(t.client, source)).rejects.toThrow("more than one active pull request");
    expect(t.calls).toHaveLength(1);
    expect(knownPrTarget(t.dir, source)).toBeUndefined();
  });

  it("does not mistake an incomplete response for a unique match or for an absent PR", async () => {
    for (const data of [{}, { value: [null] }, { value: [{ pullRequestId: 0 }] }]) {
      const t = world([{ match: list, respond: () => ({ body: data }) }]);
      await expect(findActivePr(t.client, source)).rejects.toThrow("cannot verify");
      expect(knownPrTarget(t.dir, source)).toBeUndefined();
    }
    const t = world([{ match: list, respond: () => ({ body: { value: [] }, headers: next }) }]);
    await expect(findActivePr(t.client, source)).rejects.toThrow("cannot verify");
    expect(t.calls).toHaveLength(2);
  });

  it("retains a single PR after pagination and the one-read fast path for an empty list", async () => {
    const t = world([{ match: list, respond: ({ url }) => url.includes("continuationToken")
      ? { body: { value: [row(42)] } } : { body: { value: [] }, headers: next } }]);
    expect(await findActivePr(t.client, source)).toMatchObject({ pullRequestId: 42 });
    expect(knownPrTarget(t.dir, source)).toMatchObject({ target: "staging", pr: 42 });
    expect(t.calls).toHaveLength(2);
    const none = world([{ match: list, respond: () => ({ body: { value: [] } }) }]);
    expect(await findActivePr(none.client, source)).toBeUndefined();
    expect(none.calls).toHaveLength(1);
    expect(knownPrTarget(none.dir, source)).toBeUndefined();
  });

  it("keeps an explicit number independent of the branch list", async () => {
    const t = world([split,
      { match: /\/pullrequests\/42\?/, respond: () => ({ body: row(42, "abandoned") }) },
    ]);
    expect(await main(["pr", "abandon", "--pr", "42"], t.ctx)).toBe(0);
    expect(t.calls.some(c => list.test(c.url))).toBe(false);
  });
});
