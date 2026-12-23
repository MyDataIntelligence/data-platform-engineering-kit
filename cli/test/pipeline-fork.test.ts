import { describe, expect, it } from "vitest";
import { main, commands } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const FORK_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE = "refs/heads/topic";
const TARGET = "refs/heads/main";
const HEAD = "1".repeat(40);
const MOVED = "2".repeat(40);
const BASE = "3".repeat(40);
const MERGE = "4".repeat(40);
const REPO = { id: "target-repo-id", name: "test-repo", project: { id: "project-1" } };
const FORK = { name: SOURCE, repository: { id: FORK_ID, url: "https://external.invalid/never" } };
const PR = {
  pullRequestId: 5, status: "active", sourceRefName: SOURCE, targetRefName: TARGET, repository: REPO,
  lastMergeSourceCommit: { commitId: HEAD }, lastMergeTargetCommit: { commitId: BASE },
  lastMergeCommit: { commitId: MERGE }, forkSource: FORK,
};
const BUILD = {
  id: 8, status: "completed", result: "succeeded", sourceBranch: "refs/pull/5/merge",
  sourceVersion: MERGE, repository: REPO, definition: { id: 1, name: "CI" },
};
function world(pr: object = PR, build: object = BUILD, refs: Route["respond"] = () => ({
  body: { value: [{ name: SOURCE, objectId: HEAD }] },
}), extra: Route[] = []) {
  const f = fakeFetch([
    ...extra,
    { match: /pullrequests\/5\?/, respond: () => ({ body: pr }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [build] } }) },
    { match: new RegExp(`/ferron-org/_apis/git/repositories/${FORK_ID}/refs\\?`), respond: refs },
    { match: /repositories\/test-repo\/refs\?/, respond: c => ({
      body: { value: new URL(c.url).searchParams.get("filter") === "heads/main"
        ? [{ name: TARGET, objectId: BASE }] : [{ name: SOURCE, objectId: HEAD }] },
    }) },
    { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
  ]);
  const c = ctxFor(makeRepo().dir, f.fn);
  c.ctx.env.DPEK_ADO_CACHE = "0";
  let now = 0;
  c.ctx.now = () => now;
  c.ctx.sleep = async ms => { now += ms; };
  return { ...c, f };
}
async function status(w: ReturnType<typeof world>) {
  expect(await main(["pipeline", "status", "--pr", "5", "--json"], w.ctx, commands)).toBe(0);
  return JSON.parse(w.lines.join("\n"))[0];
}

describe("fork pipeline freshness", () => {
  it("verifies the live fork branch by UUID in its own organization and the exact target ref", async () => {
    const w = world();
    expect(await status(w)).toMatchObject({ state: "succeeded", target: BASE });
    const refs = w.f.calls.filter(c => c.url.includes("/refs?"));
    expect(refs).toHaveLength(2);
    expect(refs.map(c => new URL(c.url).searchParams.get("filter"))).toEqual(["heads/topic", "heads/main"]);
    expect(refs[0].url).toContain(`/_apis/git/repositories/${FORK_ID}/refs?`);
    expect(w.f.calls.every(c => c.method === "GET" && !c.url.includes("external.invalid"))).toBe(true);
    expect(w.f.calls.some(c => c.url.includes("/commits/"))).toBe(false);
  });

  it("a pushed fork commit invalidates the previously green merge even while PR metadata lags", async () => {
    const w = world(PR, BUILD, () => ({ body: { value: [{ name: SOURCE, objectId: MOVED }] } }));
    expect(await status(w)).toMatchObject({ state: "stale", head: MOVED, commit: HEAD });
    w.lines.length = 0;
    expect(await main(["pipeline", "follow", "--pr", "5", "--timeout", "2m"], w.ctx, commands)).not.toBe(0);
    expect(w.lines.join("\n")).not.toContain("finished green");
  });

  it("a move of the target invalidates a fork merge with an unchanged source", async () => {
    const w = world(PR, BUILD, undefined, [
      { match: /repositories\/test-repo\/refs\?/, respond: () => ({ body: { value: [{ name: TARGET, objectId: MOVED }] } }) },
    ]);
    expect(await status(w)).toMatchObject({ state: "stale", target: MOVED });
  });

  it("contradictory identity of the target repository as the fork stays unknown", async () => {
    const w = world({ ...PR, repository: { ...REPO, id: FORK_ID } }, { ...BUILD, repository: { ...REPO, id: FORK_ID } });
    expect(await status(w)).toMatchObject({ state: "unknown" });
    expect(w.f.calls.filter(c => c.url.includes("/refs?"))).toHaveLength(0);
  });

  it.each([
    { name: SOURCE },
    { name: SOURCE, repository: { id: 12 } },
    { name: SOURCE, repository: { id: "https://external.invalid" } },
    { name: "refs/heads/wrong", repository: { id: FORK_ID } },
    false,
  ])("incomplete or malformed fork metadata stays unknown without a ref request (%j)", async forkSource => {
    const w = world({ ...PR, forkSource });
    expect(await status(w)).toMatchObject({ state: "unknown" });
    expect(w.f.calls.filter(c => c.url.includes("/refs?"))).toHaveLength(0);
  });

  it.each([
    () => ({ status: 403 }),
    () => ({ body: { value: [{ name: SOURCE + "-other", objectId: HEAD }] } }),
    () => ({ body: { value: [{ name: SOURCE, objectId: HEAD }, { name: SOURCE, objectId: MOVED }] } }),
  ])("unreadable or ambiguous exact fork ref stays unknown", async refs => {
    const w = world(PR, BUILD, refs);
    expect(await status(w)).toMatchObject({ state: "unknown" });
    expect(w.f.calls.filter(c => c.url.includes("/refs?"))).toHaveLength(1);
    w.lines.length = 0;
    await main(["pipeline", "status", "--pr", "5"], w.ctx, commands);
    expect(w.lines.join("\n")).toContain("check read access to the exact fork source ref");
  });

  it.each(["lastMergeTargetCommit", "lastMergeSourceCommit", "lastMergeCommit"])("missing merge proof (%s) stays unknown", async key => {
    const w = world({ ...PR, [key]: undefined });
    expect(await status(w)).toMatchObject({ state: "unknown" });
  });

  it.each([{ id: 42, name: "test-repo" }, { id: "target-repo-id", name: 7 }, { id: "" }])
  ("malformed build repository identity stays unknown (%j)", async repository => {
    const w = world(PR, { ...BUILD, repository });
    expect(await status(w)).toMatchObject({ state: "unknown" });
  });

  it("malformed PR repository id stays unknown", async () => {
    expect(await status(world({ ...PR, repository: { ...REPO, id: 42 } }))).toMatchObject({ state: "unknown" });
  });

  it("malformed resolved repository id stays unknown on ordinary PRs", async () => {
    const w = world({ ...PR, forkSource: undefined, repository: undefined }, BUILD, undefined, [
      { match: /repositories\/test-repo\?/, respond: () => ({ body: { id: 42 } }) },
    ]);
    expect(await status(w)).toMatchObject({ state: "unknown" });
  });
});
