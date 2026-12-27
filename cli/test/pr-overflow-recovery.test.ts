import { describe, expect, it } from "vitest";
import { AdoClient, parseRemote } from "../src/lib/ado.js";
import { postOverflow, writeDescription } from "../src/lib/prWrite.js";
import { overflowOf, prWorld } from "./prWorld.js";

const ID = 52;
const OLD = "**Full description**\n\nOld rest";
const NEXT = "**Full description**\n\nNew rest";
const fit = { description: "New short text with pointer", overflow: "New rest" };
const lost = { status: 504, message: "gateway timeout" };
const prPatch = (c: { method: string; url: string }) => c.method === "PATCH" && /pullrequests\/52\?/.test(c.url);
const commentPatch = (c: { method: string; url: string }) => c.method === "PATCH" && /\/threads\/1\/comments\/1\?/.test(c.url);
const threadPost = (c: { method: string; url: string }) => c.method === "POST" && /\/threads\?/.test(c.url);

function fixture(existing = true) {
  const w = prWorld();
  w.prs.set(ID, { pullRequestId: ID, description: "Old short text", title: "Old title", isDraft: true });
  const add = (content: string) => w.threads.set(ID, [{ id: 1, status: "closed", comments: [{ id: 1, content }] }]);
  if (existing) add(OLD);
  const client = new AdoClient(parseRemote("https://dev.azure.com/ferron-test/test-project/_git/test-repo"), async () => "Basic synthetic", w.fn);
  const root = () => w.threads.get(ID)![0].comments[0];
  const mutations = () => w.calls.filter((c) => c.method !== "GET");
  const write = (fields: Record<string, unknown> = {}) => writeDescription(client, ID, fit, "en", fields);
  return { w, client, add, root, mutations, write, pr: () => w.prs.get(ID), overflow: () => overflowOf(w, ID) };
}

describe("uncertain overflow or PR description mutation", () => {
  it("verifies the existing comment PATCH after a lost response and writes the description once", async () => {
    const t = fixture();
    t.w.fail = (c) => {
      if (!commentPatch(c)) return;
      t.root().content = c.body.content;
      return lost;
    };
    expect(await t.write()).toContain("discussionId=1");
    expect(t.root().content).toBe(NEXT);
    expect(t.pr().description).toBe(fit.description);
    expect(t.mutations().filter(commentPatch)).toHaveLength(1);
    expect(t.mutations().filter(prPatch)).toHaveLength(1);
  });

  it("verifies a newly POSTed comment after response loss without a second POST", async () => {
    const t = fixture(false);
    t.w.fail = (c) => {
      if (!threadPost(c)) return;
      t.add(c.body.comments[0].content);
      return lost;
    };
    expect(await t.write()).toContain("discussionId=1");
    expect(t.overflow()).toEqual({ text: NEXT, count: 1 });
    expect(t.mutations().filter(threadPost)).toHaveLength(1);
    expect(t.mutations().filter(prPatch)).toHaveLength(1);
  });

  it("keeps the new comment when the description PATCH actually applied despite 504", async () => {
    const t = fixture();
    t.w.fail = (c) => {
      if (!prPatch(c)) return;
      Object.assign(t.pr(), c.body);
      return lost;
    };
    expect(await t.write({ title: "New title", isDraft: false })).toContain("discussionId=1");
    expect(t.pr()).toMatchObject({ description: fit.description, title: "New title", isDraft: false });
    expect(t.root().content).toBe(NEXT);
    expect(t.mutations().filter(commentPatch)).toHaveLength(1);
    expect(t.mutations().filter(prPatch)).toHaveLength(1);
  });

  it("restores the original comment once after an explicit rejection and an unchanged description", async () => {
    const t = fixture();
    t.w.fail = (c) => prPatch(c) ? { status: 409, message: "conflict" } : undefined;
    await expect(t.write()).rejects.toThrow("409");
    expect(t.pr().description).toBe("Old short text");
    expect(t.root().content).toBe(OLD);
    expect(t.mutations().filter(commentPatch)).toHaveLength(2);
    expect(t.mutations().filter(prPatch)).toHaveLength(1);
  });

  it.each([true, false])("preserves evidence when a timed-out PR update lands after stale readback (existing %s)", async (existing) => {
    const t = fixture(existing);
    let pending: Record<string, unknown> | undefined;
    t.w.fail = (c) => {
      if (!prPatch(c)) return;
      pending = c.body;
      return lost;
    };
    await expect(t.write()).rejects.toThrow(/504.*overflow comment was left intact/);
    expect(t.pr().description).toBe("Old short text");
    Object.assign(t.pr(), pending);
    expect(t.pr().description).toBe(fit.description);
    expect(t.overflow()).toEqual({ text: NEXT, count: 1 });
    expect(t.mutations().filter(commentPatch)).toHaveLength(existing ? 1 : 0);
    expect(t.mutations().filter(c => c.method === "DELETE")).toHaveLength(0);
    expect(t.mutations().filter(prPatch)).toHaveLength(1);
  });

  it("does not undo a comment when readback of the PR write fails", async () => {
    const t = fixture();
    let attempted = false;
    t.w.fail = (c) => {
      if (prPatch(c)) { attempted = true; return lost; }
      if (attempted && c.method === "GET" && /pullrequests\/52\?/.test(c.url)) return { status: 403, message: "unavailable" };
    };
    await expect(t.write()).rejects.toThrow("overflow comment was left intact");
    expect(t.root().content).toBe(NEXT);
    expect(t.mutations().filter(commentPatch)).toHaveLength(1);
  });

  it("does not rollback when another writer changed the PR or the comment", async () => {
    for (const change of ["pr", "comment"]) {
      const t = fixture();
      t.w.fail = (c) => {
        if (!prPatch(c)) return;
        if (change === "pr") t.pr().description = "Someone else's description";
        else t.root().content = "**Full description**\n\nSomeone else's evidence";
        return { status: 409, message: "conflict" };
      };
      await expect(t.write()).rejects.toThrow(/Inspect (?:the PR|PR !52) before retrying/);
      expect(t.root().content).toBe(change === "pr" ? NEXT : "**Full description**\n\nSomeone else's evidence");
      expect(t.mutations().filter(commentPatch)).toHaveLength(1);
    }
  });

  it.each(["pr", "comment"] as const)("reports a partial guarded update if the %s changes between separate writes", async change => {
    const t = fixture();
    t.w.fail = (c) => {
      if (!commentPatch(c)) return;
      if (change === "pr") t.pr().description = "Someone else's description";
      t.root().content = change === "comment" ? "**Full description**\n\nSomeone else's evidence" : NEXT;
      return { status: 200, message: "recorded" };
    };
    await expect(writeDescription(t.client, ID, fit, "en", {}, {
      prepare(current) {
        if (current.description !== "Old short text") throw Error("changed");
      },
    })).rejects.toThrow("the description was not updated");
    expect(t.pr().description).toBe(change === "pr" ? "Someone else's description" : "Old short text");
    expect(t.root().content).toBe(change === "pr" ? NEXT : "**Full description**\n\nSomeone else's evidence");
    expect(t.mutations().filter(commentPatch)).toHaveLength(1);
    expect(t.mutations().filter(prPatch)).toHaveLength(0);
  });

  it("restores the original comment after a concurrent title edit, without writing the PR", async () => {
    const t = fixture();
    t.w.fail = (c) => {
      if (commentPatch(c) && c.body.content === NEXT) t.pr().title = "Collaborator title";
    };
    await expect(writeDescription(t.client, ID, fit, "en", {}, {
      prepare(current) {
        if (current.title !== "Old title") throw Error("changed");
      },
    })).rejects.toThrow("The original overflow comment was restored");
    expect(t.pr()).toMatchObject({ title: "Collaborator title", description: "Old short text" });
    expect(t.root().content).toBe(OLD);
    expect(t.mutations().filter(commentPatch)).toHaveLength(2);
    expect(t.mutations().filter(prPatch)).toHaveLength(0);
  });

  it("does not claim restoration when the server only acknowledges a compensating write", async () => {
    const t = fixture();
    t.w.fail = (c) => {
      if (!commentPatch(c)) return;
      if (c.body.content === OLD) return { status: 200, message: "incomplete response" };
      t.pr().title = "Collaborator title";
    };
    await expect(writeDescription(t.client, ID, fit, "en", {}, {
      prepare(current) {
        if (current.title !== "Old title") throw Error("changed");
      },
    })).rejects.toThrow("The overflow comment could not be restored safely");
    expect(t.root().content).toBe(NEXT);
    expect(t.mutations().filter(commentPatch)).toHaveLength(2);
    expect(t.mutations().filter(prPatch)).toHaveLength(0);
  });

  it.each([false, true])("reads back an incomplete successful PATCH once (stored %s)", async stored => {
    const t = fixture();
    t.w.fail = (c) => {
      if (!prPatch(c)) return;
      if (stored) Object.assign(t.pr(), c.body);
      return { status: 200, message: "incomplete response" };
    };
    const update = writeDescription(t.client, ID, { description: "New text" }, "en", { title: "New title" });
    if (stored) await expect(update).resolves.toBeUndefined();
    else await expect(update).rejects.toThrow("description write could not be verified");
    expect(t.pr()).toMatchObject({ description: stored ? "New text" : "Old short text", title: stored ? "New title" : "Old title" });
    expect(t.w.calls.map(c => c.method)).toEqual(["PATCH", "GET"]);
  });

  it("reports uncertainty when the description applied but another edit made the comment unverifiable", async () => {
    const t = fixture();
    t.w.fail = (c) => {
      if (!prPatch(c)) return;
      Object.assign(t.pr(), c.body);
      t.root().content = "**Full description**\n\nOther evidence";
      return lost;
    };
    await expect(t.write()).rejects.toThrow("requested description was read back, but its overflow comment could not be verified");
    expect(t.root().content).toContain("Other evidence");
    expect(t.mutations().filter(commentPatch)).toHaveLength(1);
  });

  it("does not retry a rollback DELETE whose response was lost, even when readback fails", async () => {
    const t = fixture(false);
    let deleting = false;
    t.w.fail = (c) => {
      if (prPatch(c)) return { status: 409, message: "conflict" };
      if (c.method === "DELETE") { deleting = true; return lost; }
      if (deleting && c.method === "GET" && c.url.includes("/threads?")) return { status: 403, message: "unavailable" };
    };
    await expect(t.write()).rejects.toThrow("overflow comment could not be restored safely");
    expect(t.mutations().filter((c) => c.method === "DELETE")).toHaveLength(1);
    expect(t.root().content).toBe(NEXT);
  });

  it("does not POST twice when the first response has no identity or cannot be verified", async () => {
    const t = fixture(false);
    t.w.fail = (c) => {
      if (!threadPost(c)) return;
      t.add(c.body.comments[0].content);
      return { status: 200, message: "response without id" };
    };
    expect(await postOverflow(t.client, ID, fit.overflow, "en")).toContain("discussionId=1");
    expect(t.mutations().filter(threadPost)).toHaveLength(1);
    const unavailable = fixture(false);
    unavailable.w.fail = (c) => threadPost(c) ? lost : undefined;
    await expect(postOverflow(unavailable.client, ID, fit.overflow, "en")).rejects.toThrow("could not be verified");
    expect(unavailable.mutations().filter(threadPost)).toHaveLength(1);
  });

  it("refuses ambiguous or unavailable initial threads without any mutation", async () => {
    const t = fixture();
    t.w.threads.get(ID)!.push({ id: 2, comments: [{ id: 1, content: OLD }] });
    await expect(t.write()).rejects.toThrow("more than one overflow comment");
    expect(t.mutations()).toHaveLength(0);
    t.w.fail = (c) => c.method === "GET" && c.url.includes("/threads?") ? { status: 403, message: "unavailable" } : undefined;
    await expect(postOverflow(t.client, ID, fit.overflow, "en")).rejects.toThrow("403");
    expect(t.mutations()).toHaveLength(0);
  });

  it("omits a redundant comment PATCH when the desired overflow is already present", async () => {
    const t = fixture();
    t.root().content = NEXT;
    expect(await t.write()).toContain("discussionId=1");
    expect(t.w.calls).toHaveLength(3); // prior PR, threads, and new PR description
    expect(t.mutations().filter(commentPatch)).toHaveLength(0);
    expect(t.mutations().filter(prPatch)).toHaveLength(1);
  });

  it("verifies a non-overflowed PATCH with no extra read on the ordinary success path", async () => {
    const t = fixture();
    expect(await writeDescription(t.client, ID, { description: "First" })).toBeUndefined();
    expect(t.w.calls).toHaveLength(1);
    t.w.calls.length = 0;
    t.w.fail = (c) => {
      if (!prPatch(c)) return;
      Object.assign(t.pr(), c.body);
      return lost;
    };
    expect(await writeDescription(t.client, ID, { description: "Second" })).toBeUndefined();
    expect(t.w.calls).toHaveLength(2);
    expect(t.mutations().filter(prPatch)).toHaveLength(1);
  });
});
