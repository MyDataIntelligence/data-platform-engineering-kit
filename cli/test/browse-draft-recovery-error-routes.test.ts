import { describe, expect, it } from "vitest";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";
import { routeJson } from "./route-output.js";

const sha = "a".repeat(40);
const branch = "feature/draft-orders";
const ref = `refs/heads/${branch}`;
const args = ["browse", "draft-delete", "--project", "test-project", "--pipeline", "21", "--json"];
const denied = { status: 403, body: { message: "Synthetic refusal" } };

function world(o: {
  badLeaseRead?: boolean;
  foreignLease?: boolean;
  wrongDefinition?: boolean;
  incompleteRuns?: boolean;
  rejectBranch?: boolean;
  failRepoRead?: boolean;
  failPipelineDelete?: boolean;
  uncertainRunDelete?: boolean;
  advanceBranch?: boolean;
  folder?: string;
  tip?: string;
} = {}) {
  const state = { runs: new Set([1, 2]), refs: new Set([ref]), definition: true, tip: o.tip ?? sha };
  const f = fakeFetch([
    { match: /\/_apis\/connectionData\?/, respond: () => ({ body: { authenticatedUser: { id: "self", providerDisplayName: "Test User" } } }) },
    { match: /build\/definitions\/21\?/, respond: () => ({ body: {
      id: o.wrongDefinition ? 99 : 21, name: "draft-orders", path: o.folder ?? "\\Drafts", authoredBy: { id: "self" },
      process: { type: 2, yamlFilename: "pipelines/draft-orders.yml" },
      repository: { id: "r1", name: "test-repo", type: "TfsGit", defaultBranch: ref },
    } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [
      { id: 1, definition: { id: 21 } }, { id: 2, definition: { id: 21 } },
    ] }, ...(o.incompleteRuns ? { headers: { "x-ms-continuationtoken": "more" } } : {}) }) },
    { match: /build\/builds\/1\/leases\?/, respond: () => {
      if (o.badLeaseRead) return denied;
      return { body: { value: [{ leaseId: 31, ownerId: o.foreignLease ? "Branch:other-repo:refs/heads/main" : `Branch:r1:${ref}`, definitionId: 21 }] } };
    } },
    { match: /build\/builds\/2\/leases\?/, respond: () => ({ body: { value: [] } }) },
    { method: "DELETE", match: /build\/retention\/leases\?/, respond: () => ({ body: {} }) },
    { method: "DELETE", match: /build\/builds\/(1|2)\?/, respond: (c) => {
      const id = Number(/builds\/(\d+)/.exec(c.url)![1]);
      if (o.uncertainRunDelete && id === 1) return { status: 502, body: { message: "Synthetic response lost" } };
      state.runs.delete(id);
      return { body: {} };
    } },
    { method: "DELETE", match: /build\/definitions\/21\?/, respond: () => {
      if (o.failPipelineDelete) return denied;
      state.definition = false;
      if (o.advanceBranch) state.tip = "b".repeat(40);
      return { body: {} };
    } },
    { match: /git\/repositories\/r1\?/, respond: () => o.failRepoRead ? denied
      : { body: { id: "r1", defaultBranch: "refs/heads/main" } } },
    { match: /git\/repositories\/r1\/refs\?/, respond: () => ({ body: { value: [...state.refs].map((name) => ({ name, objectId: state.tip })) } }) },
    { method: "POST", match: /git\/repositories\/r1\/refs\?/, respond: (c) => {
      if (o.rejectBranch || c.body[0].oldObjectId !== state.tip) return { body: { value: [{ name: ref, success: false, updateStatus: "staleOldObjectId" }] } };
      state.refs.delete(ref);
      return { body: { value: [{ name: ref, success: true }] } };
    } },
  ]);
  return { ...ctxFor(makeRepo().dir, f.fn), calls: f.calls, state };
}

describe("browse draft deletion and partial results", () => {
  it.each(["\\DraftsArchive", "/Drafts-old", "\\Drafts\\..\\Archived"])("refuses a name match outside the Drafts folder (%j)", async (folder) => {
    const t = world({ folder });
    expect(await routeJson(t, args, 1)).toMatchObject({ error: { kind: "badInput" } });
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
    expect(t.state.definition).toBe(true);
  });

  it("accepts a real Drafts subfolder and an exact expected branch commit without extra calls", async () => {
    const opts = { folder: "/drafts/Team/Checks" };
    const unpinned = world(opts);
    expect(await routeJson(unpinned, args)).toMatchObject({ deleted: { pipeline: { id: 21 }, branch } });
    const pinned = world(opts);
    expect(await routeJson(pinned, [...args, "--commit", sha.toUpperCase()])).toMatchObject({ deleted: { pipeline: { id: 21 }, branch } });
    expect(pinned.calls.map((c) => [c.method, c.url])).toEqual(unpinned.calls.map((c) => [c.method, c.url]));
  });

  it.each([{ tip: "b".repeat(40) }, { failRepoRead: true }])("refuses --commit when the previously known tip cannot be verified (%j)", async (opts) => {
    const t = world(opts);
    expect(await routeJson(t, [...args, "--commit", sha], 1)).toMatchObject({ error: {
      message: expect.stringMatching(/expected branch commit.*nothing was removed/is),
    } });
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
    expect(t.state.definition).toBe(true);
    expect([...t.state.runs]).toEqual([1, 2]);
  });

  it("validates the pin in dry-run without sending any writes", async () => {
    const t = world();
    expect(await routeJson(t, [...args, "--commit", sha, "--dry-run"])).toMatchObject({
      deleted: { pipeline: { id: 21 }, branch }, dryRun: true,
    });
    expect(t.state.definition).toBe(true);
    expect(t.state.refs.has(ref)).toBe(true);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it.each([["--commit", ""], ["--commit", "abc"], ["--commit", "0".repeat(40)], ["--commit", sha, "--keep-branch"]])("rejects unsafe commit options before any requests (%j)", async (...flags) => {
    const t = world();
    expect(await routeJson(t, [...args, ...flags], 1)).toMatchObject({ error: { kind: "badInput" } });
    expect(t.calls).toEqual([]);
  });

  it("stops every deletion when any run's leases are unreadable and can retry the same draft", async () => {
    const options = { badLeaseRead: true };
    const t = world(options);
    expect(await routeJson(t, args, 1)).toMatchObject({ error: {
      message: expect.stringMatching(/leases could not be verified.*nothing was removed/),
    } });
    expect([...t.state.runs]).toEqual([1, 2]);
    expect(t.state.definition).toBe(true);
    expect(t.state.refs.has(ref)).toBe(true);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
    options.badLeaseRead = false;
    expect(await routeJson(t, [...args, "--refresh"])).toMatchObject({
      deleted: { pipeline: { id: 21 }, runs: 2, branch }, runsKept: 0,
    });
    expect(t.state.definition).toBe(false);
    expect(t.state.runs.size).toBe(0);
  });

  it("stops further run and definition writes after an uncertain deletion", async () => {
    const t = world({ uncertainRunDelete: true });
    expect(await routeJson(t, args, 1)).toMatchObject({ error: {
      message: expect.stringMatching(/run 1 removal was not confirmed.*no further deletion/is),
    } });
    expect(t.state.definition).toBe(true);
    expect(t.state.refs.has(ref)).toBe(true);
    expect(t.calls.filter((c) => c.method === "DELETE").map((c) => new URL(c.url).pathname)).toEqual([
      "/ferron-org/test-project/_apis/build/retention/leases", "/ferron-org/test-project/_apis/build/builds/1",
    ]);
  });

  it("retains a branch advanced while the definition was being removed", async () => {
    const t = world({ advanceBranch: true });
    expect(await routeJson(t, args)).toMatchObject({
      deleted: { pipeline: { id: 21 }, branch: null }, branchKept: expect.stringContaining("staleOldObjectId"),
    });
    expect(t.state.tip).toBe("b".repeat(40));
    expect(t.state.refs.has(ref)).toBe(true);
    expect(t.calls.find((c) => c.method === "POST")?.body).toEqual([{ name: ref, oldObjectId: sha, newObjectId: "0".repeat(40) }]);
  });

  it("keeps a lease owned by a different branch and only deletes the unretained run", async () => {
    const t = world({ foreignLease: true });
    expect(await routeJson(t, args)).toMatchObject({ deleted: { runs: 1 }, runsKept: 1 });
    expect([...t.state.runs]).toEqual([1]);
    expect(t.calls.some((c) => c.method === "DELETE" && /retention|builds\/1\?/.test(c.url))).toBe(false);
  });

  it.each([{ wrongDefinition: true }, { incompleteRuns: true }])("verifies the definition and full bounded run list before deletion (%j)", async (opts) => {
    const t = world(opts);
    expect(await routeJson(t, args, 1)).toMatchObject({ error: {
      message: opts.wrongDefinition ? expect.stringContaining("does not match pipeline") : expect.stringContaining("run list is incomplete"),
    } });
    expect(t.state.definition).toBe(true);
    expect([...t.state.runs]).toEqual([1, 2]);
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it.each([{ rejectBranch: true }, { failRepoRead: true }])("retains the successful pipeline result after branch cleanup fails (%j)", async (opts) => {
    const t = world(opts);
    expect(await routeJson(t, args)).toMatchObject({
      deleted: { pipeline: { id: 21 }, runs: 2, branch: null }, branchKept: expect.stringContaining(opts.rejectBranch ? "staleOldObjectId" : "not removed"),
    });
    expect([...t.state.refs]).toEqual([ref]);
    expect(t.state.definition).toBe(false);
    expect(t.calls.filter((c) => c.method === "POST")).toHaveLength(opts.rejectBranch ? 1 : 0);
  });

  it("names completed run deletions when definition deletion fails and never touches refs", async () => {
    const t = world({ failPipelineDelete: true });
    expect(await routeJson(t, args, 1)).toMatchObject({ error: { message: expect.stringMatching(/2 run\(s\) removed.*branch was not changed/i) } });
    expect(t.state.definition).toBe(true);
    expect(t.state.runs.size).toBe(0);
    expect(t.calls.some((c) => c.method === "POST" && c.url.includes("/refs?"))).toBe(false);
  });
});
