import { describe, expect, it } from "vitest";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";
import { routeJson } from "./route-output.js";

const base = "1".repeat(40);
const sha = "2".repeat(40);
const branch = "feature/draft-orders";
const ref = `refs/heads/${branch}`;
const args = [
  "browse", "draft-create", "--project", "test-project", "--repo", "repo-a", "--name", "orders",
  "--branch", branch, "--empty", "--json",
];

function world(o: { reply: Route["respond"]; pushReply?: unknown; rejectRollback?: boolean }) {
  const state = { branch: false };
  const f = fakeFetch([
    { match: /git\/repositories\/repo-a\?/, respond: () => ({ body: { id: "r1", name: "repo-a", defaultBranch: "refs/heads/main" } }) },
    { match: /git\/repositories\/repo-a\/refs\?/, respond: (c) => ({ body: {
      value: new URL(c.url).searchParams.get("filter") === "heads/main" ? [{ name: "refs/heads/main", objectId: base }] : [],
    } }) },
    { match: /build\/definitions\?/, respond: () => ({ body: { value: [] } }) },
    { match: /distributedtask\/queues\?/, respond: () => ({ body: { value: [{ id: 9 }] } }) },
    { method: "POST", match: /git\/repositories\/repo-a\/pushes\?/, respond: () => {
      state.branch = true;
      return { body: o.pushReply ?? { commits: [{ commitId: sha }] } };
    } },
    { method: "POST", match: /build\/definitions\?/, respond: o.reply },
    { method: "POST", match: /git\/repositories\/repo-a\/refs\?/, respond: () => {
      if (o.rejectRollback) return { body: { value: [{ name: ref, success: false, updateStatus: "staleOldObjectId" }] } };
      state.branch = false;
      return { body: { value: [{ name: ref, success: true }] } };
    } },
  ]);
  return { ...ctxFor(makeRepo().dir, f.fn), calls: f.calls, state };
}

describe("draft creation after an uncertain definition write", () => {
  it.each([
    { name: "gateway failure", reply: () => ({ status: 502, body: { message: "Synthetic gateway failure" } }) },
    { name: "response lost", reply: () => { throw new Error("Synthetic connection loss"); } },
    { name: "empty successful response", reply: () => ({ body: {} }) },
    { name: "unreadable successful response", reply: () => ({ text: "not JSON" }) },
    { name: "foreign definition in response", reply: () => ({ body: { id: 42, name: "different-draft" } }) },
  ])("keeps the branch on $name and reports what to read before retrying", async ({ reply }) => {
    const t = world({ reply });
    const answer = await routeJson<{ error: { message: string } }>(t, args, 1);
    expect(answer.error.message).toMatch(/pipeline creation could not be confirmed.*branch.*kept.*dpek browse drafts/is);
    expect(answer.error.message).toContain(sha);
    expect(t.state.branch).toBe(true);
    expect(t.calls.filter((c) => c.method !== "GET").map((c) => new URL(c.url).pathname.split("/").at(-1))).toEqual(["pushes", "definitions"]);
  });

  it.each([
    { body: {} },
    { body: { commits: [{ commitId: sha }], refUpdates: [{ name: ref, newObjectId: base }] } },
  ])("stops after an unusable push response and shows how to verify the branch (%j)", async ({ body }) => {
    const t = world({ pushReply: body, reply: () => ({ body: { id: 21, name: "draft-orders" } }) });
    expect(await routeJson(t, args, 1)).toMatchObject({ error: {
      message: expect.stringMatching(/branch.*could not be confirmed.*dpek browse branches/is),
    } });
    expect(t.state.branch).toBe(true);
    expect(t.calls.filter((c) => c.method !== "GET").map((c) => new URL(c.url).pathname.split("/").at(-1))).toEqual(["pushes"]);
  });

  it.each([false, true])("confirms compensating ref deletion after a hard refusal (ref rejects=%s)", async (rejectRollback) => {
    const t = world({ rejectRollback, reply: () => ({ status: 400, body: { message: "Queue denied" } }) });
    const result = await routeJson<{ error: { message: string } }>(t, args, 1);
    expect(result.error.message).toContain("Queue denied");
    expect(result.error.message).toContain(rejectRollback ? "staleOldObjectId" : "branch rollback confirmed");
    expect(t.state.branch).toBe(rejectRollback);
    const rollback = t.calls.filter((c) => c.method === "POST" && c.url.includes("/refs?"));
    expect(rollback.map((c) => c.body)).toEqual([[{ name: ref, oldObjectId: sha, newObjectId: "0".repeat(40) }]]);
  });

  it("retains the successful answer and the same request count, with no writes in dry-run", async () => {
    const setup = () => world({ reply: () => ({ body: { id: 21, name: "draft-orders" } }) });
    const t = setup();
    expect(await routeJson(t, args)).toMatchObject({ pipeline: { id: 21, name: "draft-orders" }, branch, commit: sha });
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "GET", "GET", "GET", "GET", "POST", "POST"]);
    const dry = setup();
    expect(await routeJson(dry, [...args, "--dry-run"])).toMatchObject({ branch });
    expect(dry.calls.every((c) => c.method === "GET")).toBe(true);
    expect(dry.state.branch).toBe(false);
  });
});
