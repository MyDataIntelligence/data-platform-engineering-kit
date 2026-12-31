import { describe, expect, it } from "vitest";
import { AdoClient, parseRemote } from "../src/lib/ado.js";
import { ensureStoryLink } from "../src/lib/pr.js";
import { branchPr } from "../src/lib/prOpen.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const remote = parseRemote("https://dev.azure.com/ferron-test/test-project/_git/test-repo");
type Reply = ReturnType<Route["respond"]>;

/** Use the real HTTP error classes, including AdoWriteUncertain on a lost PATCH response. */
function client(linkedAfter: number, read?: (n: number) => Reply | undefined, write?: (n: number) => Reply) {
  let reads = 0;
  const patches: unknown[] = [];
  const { fn, calls } = fakeFetch([
    { match: /pullrequests\/1444\/workitems\?/i, respond: () => {
      const n = reads++;
      return read?.(n) ?? { body: { value: n >= linkedAfter ? [{ id: "4088" }] : [] } };
    } },
    { method: "PATCH", match: /wit\/workitems\/4088\?/, respond: (call) => {
      patches.push(call.body);
      return write?.(patches.length) ?? { body: {} };
    } },
  ]);
  return { patches, calls, c: new AdoClient(remote, async () => "Basic synthetic", fn) };
}
const pr = { pullRequestId: 1444, repository: { id: "r2", project: { id: "p1" } } } as never;
const sleep = async () => {};

describe("pr create makes sure its PR is linked to the story (--all-repos dropped one of three)", () => {
  it("linked already: nothing to do", async () => {
    const t = client(0);
    expect(await ensureStoryLink(t.c, pr, 4088, sleep)).toBeUndefined();
    expect(t.patches).toHaveLength(0);
    expect(t.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("missing: the link is added on the work item and checked again", async () => {
    const t = client(2);
    expect(await ensureStoryLink(t.c, pr, 4088, sleep)).toBe("story AB#4088 linked (again)");
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "PATCH", "GET", "GET"]);
    expect(JSON.stringify(t.patches[0])).toContain("vstfs:///Git/PullRequestId/p1%2Fr2%2F1444");
  });

  it("does not recommend a second write when an accepted link stays invisible", async () => {
    const t = client(99);
    const note = await ensureStoryLink(t.c, pr, 4088, sleep);
    expect(note).toContain("unconfirmed");
    expect(note).toContain("not visible yet");
    expect(note).toContain("dpek pr workitems list --pr 1444 --fresh");
    expect(note).not.toContain("story link --id");
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "PATCH", "GET", "GET", "GET"]);
  });

  it("reports a missing link after three rejected attempts and a final live check", async () => {
    const t = client(99, undefined, () => ({ status: 409 }));
    expect(await ensureStoryLink(t.c, pr, 4088, sleep)).toBe("story AB#4088 not linked after 3 tries; link it with dpek story link --id 4088");
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "PATCH", "GET", "PATCH", "GET", "PATCH", "GET"]);
  });

  it.each([0, 1, 3])("a denied GET at read %i reports uncertainty without another write or the service text", async (at) => {
    const t = client(99, (n) => n === at ? { status: 403, body: { message: "private-marker\nextra" } } : undefined);
    const note = await ensureStoryLink(t.c, pr, 4088, sleep);
    expect(note).toContain("story AB#4088 link to PR !1444 unconfirmed");
    expect(note).toContain("HTTP 403");
    expect(note).toContain("dpek pr workitems list --pr 1444 --fresh");
    expect(note).not.toMatch(/private-marker|\n|story link --id/);
    expect(t.calls.map((c) => c.method)).toEqual(at ? ["GET", "PATCH", ...Array(at).fill("GET")] : ["GET"]);
  });

  it.each([{}, { value: [null] }, { value: [{ id: ["4088"] }] }, { value: [], count: 1 }])("an incomplete answer never justifies a repair (%j)", async (body) => {
    const t = client(99, () => ({ body }));
    expect(await ensureStoryLink(t.c, pr, 4088, sleep)).toContain("unconfirmed");
    expect(t.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("checks a continuation before writing and stops if the token repeats", async () => {
    for (const found of [true, false]) {
      const t = client(99, (n) => n && found ? { body: { value: [{ id: 4088 }] } } : { body: { value: [] }, headers: { "x-ms-continuationtoken": "more" } });
      const result = await ensureStoryLink(t.c, pr, 4088, sleep);
      if (found) expect(result).toBeUndefined();
      else expect(result).toContain("unconfirmed");
      expect(t.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
      expect(t.calls[1].url).toContain("continuationToken=more");
    }
  });

  it("checks a lost write once without replaying it or leaking its error", async () => {
    for (const linkedAfter of [1, 99]) {
      const t = client(linkedAfter, undefined, () => ({ status: 504, text: "private-marker" }));
      const result = await ensureStoryLink(t.c, pr, 4088, sleep);
      if (linkedAfter === 1) expect(result).toBe("story AB#4088 linked (again)");
      else {
        expect(result).toContain("unconfirmed");
        expect(result).not.toMatch(/private-marker|story link --id/);
      }
      expect(t.calls.map((c) => c.method)).toEqual(["GET", "PATCH", "GET"]);
    }
  });

  it("keeps the existing warning when the PR does not identify a destination", async () => {
    const t = client(99);
    expect(await ensureStoryLink(t.c, { pullRequestId: 1444 } as never, 4088, sleep)).toBe("story AB#4088 not linked: the pull request has no repository id");
    expect(t.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("stops after a refused write", async () => {
    const t = client(99, undefined, () => ({ status: 403, text: "private-marker" }));
    const result = await ensureStoryLink(t.c, pr, 4088, sleep);
    expect(result).toContain("link request failed (HTTP 403)");
    expect(result).not.toContain("private-marker");
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "PATCH"]);
  });

  it("rechecks after each definite conflict, including the last repair", async () => {
    const t = client(3, undefined, (n) => ({ status: [409, 412, 200][n - 1] }));
    expect(await ensureStoryLink(t.c, pr, 4088, sleep)).toBe("story AB#4088 linked (again)");
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "PATCH", "GET", "PATCH", "GET", "PATCH", "GET"]);
  });

  it("an invalid confirmation after a conflict stops the next repair", async () => {
    const t = client(99, (n) => n ? { body: {} } : undefined, () => ({ status: 409 }));
    expect(await ensureStoryLink(t.c, pr, 4088, sleep)).toContain("unconfirmed");
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "PATCH", "GET"]);
  });

  it("a new branch PR keeps its summary and confirms the story without reading policy configuration", async () => {
    const { dir } = makeRepo();
    const { fn, calls } = fakeFetch([
      { match: /pullrequests\?/i, respond: () => ({ body: { value: [] } }) },
      { match: /wit\/workitems\/4088\?/, respond: () => ({ body: { id: 4088, fields: { "System.Title": "New export" } } }) },
      { method: "POST", match: /pullrequests\?/i, respond: () => ({ body: pr }) },
      { match: /pullrequests\/1444\/workitems\?/i, respond: () => ({ body: { value: [{ id: "4088" }] } }) },
      { method: "PATCH", match: /pullrequests\/1444\/properties/i, respond: () => ({ body: {} }) },
    ]);
    const result = await branchPr({
      ctx: ctxFor(dir, fn).ctx, client: new AdoClient(remote, async () => "Basic synthetic", fn), root: dir, team: {},
      branch: "feature/4088", target: "main", commits: [], files: [], stories: [4088], title: "Test", summaryText: "Include the export date.",
    });
    expect(result.id).toBe(1444);
    const post = calls.find(c => c.method === "POST")!;
    expect(post.body.description).toContain("> **TL;DR** Include the export date.");
    expect(calls.slice(calls.indexOf(post) + 1).some(c => /pullrequests\/1444\/workitems/i.test(c.url))).toBe(true);
    expect(calls.filter(c => /policy\/configurations|repositories\/test-repo\?/.test(c.url))).toHaveLength(0);
  });

  it("a reused branch PR keeps its ID and reports the failure through notes", async () => {
    const { fn, calls } = fakeFetch([
      { match: /pullrequests\?/i, respond: () => ({ body: { value: [{ pullRequestId: 1444, status: "active", sourceRefName: "refs/heads/feature/4088", targetRefName: "refs/heads/main" }] } }) },
      { match: /pullrequests\/1444\/workitems\?/i, respond: () => ({ status: 401 }) },
    ]);
    const result = await branchPr({
      ctx: ctxFor(".", fn).ctx, client: new AdoClient(remote, async () => "Basic synthetic", fn), root: ".", team: {},
      branch: "feature/4088", target: "main", commits: [], files: [], stories: [4088], title: "Test",
    });
    expect(result).toMatchObject({ id: 1444, reused: true, notes: [expect.stringContaining("unconfirmed")] });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
});
