import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { parseInlineReply, parseReplies } from "../src/lib/comments.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const ORG = "/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests/42";
const text = "The exported row now preserves both fields.";
const me = { id: "synthetic-author" };
const reviewer = { id: "synthetic-reviewer" };
const root = { id: 1, content: "Check the exported row.", author: reviewer };
type Comment = {
  id: number;
  content: string;
  author?: { id: string };
  parentCommentId?: number;
  commentType?: string;
  isDeleted?: boolean;
};

function world(options: {
  comments?: Comment[];
  receipt?: "empty" | "stale-id" | "wrong-content" | "wrong-parent" | "system" | "lost" | "id-only";
  save?: boolean;
  continuation?: "repeat" | "bad-page" | "duplicate" | "complete";
  newestReviewer?: boolean;
  editedReviewer?: boolean;
  feedbackDuringLookup?: "answer" | "edit";
  feedbackAtStatus?: boolean;
  feedbackDuringOtherWrite?: boolean;
  statusResponse?: "different" | "other-thread" | "deleted";
} = {}) {
  const thread = { id: 7, status: "active", comments: options.comments ? [...options.comments] : [root] };
  const sibling = { id: 9, status: "active", comments: [root] };
  let lose = options.receipt === "lost";
  const f = fakeFetch([
    { match: new RegExp(ORG + "\\?"), respond: () => ({ body: {
      pullRequestId: 42, status: "active", sourceRefName: "refs/heads/topic", targetRefName: "refs/heads/main",
    } }) },
    { match: new RegExp(ORG + "/threads\\?"), respond: c => {
      const page = new URL(c.url).searchParams.get("continuationToken");
      if (options.continuation === "repeat")
        return { body: { value: page ? [] : [thread] }, headers: { "x-ms-continuationtoken": "next" } };
      if (options.continuation === "bad-page" || options.continuation === "duplicate" || options.continuation === "complete") {
        if (!page) return { body: { value: [thread] }, headers: { "x-ms-continuationtoken": "next" } };
        return { body: options.continuation === "bad-page" ? {} : { value: [options.continuation === "duplicate" ? thread : sibling] } };
      }
      return { body: { value: [thread, sibling] } };
    } },
    { match: /_apis\/connectionData\?/, respond: () => {
      if (options.feedbackDuringLookup === "answer") thread.comments.push({ ...root, id: 3, content: "Check the header too." });
      if (options.feedbackDuringLookup === "edit") thread.comments[0] = { ...root, content: "Check both rows." };
      return { body: { authenticatedUser: me } };
    } },
    { method: "POST", match: new RegExp(ORG + "/threads/9/comments\\?"), respond: c => {
      if (options.feedbackDuringOtherWrite) thread.comments.push({ ...root, id: 2, content: "The scope changed." });
      return { body: { id: 2, content: c.body.content } };
    } },
    { method: "POST", match: new RegExp(ORG + "/threads/7/comments\\?"), respond: c => {
      const reply = { id: Math.max(...thread.comments.map(comment => comment.id)) + 1,
        content: c.body.content, author: me, parentCommentId: 1, commentType: "text" };
      if (options.save !== false) thread.comments.push(reply);
      if (options.newestReviewer) thread.comments.push({ id: reply.id + 1, content: "Please also verify the header.", author: reviewer });
      if (options.editedReviewer) thread.comments[0] = { ...root, content: "The scope changed." };
      if (lose) {
        lose = false;
        return { status: 504, body: { message: "Synthetic lost reply" } };
      }
      if (options.receipt === "empty") return { body: {} };
      if (options.receipt === "stale-id") return { body: { id: 1 } };
      if (options.receipt === "wrong-content") return { body: { ...reply, content: "Different answer." } };
      if (options.receipt === "wrong-parent") return { body: { ...reply, parentCommentId: 9 } };
      if (options.receipt === "system") return { body: { ...reply, commentType: "system" } };
      if (options.receipt === "id-only") return { body: { id: reply.id } };
      return { body: { ...reply, _links: { self: { href: "https://example.invalid/synthetic-metadata" } } } };
    } },
    { method: "PATCH", match: new RegExp(ORG + "/threads/7\\?"), respond: c => {
      if (options.statusResponse === "different") return { body: thread };
      if (options.statusResponse === "other-thread") return { body: { ...sibling, status: c.body.status } };
      if (options.statusResponse === "deleted") return { body: { ...thread, status: c.body.status, isDeleted: true } };
      if (options.feedbackAtStatus) thread.comments.push({ id: 8, content: "Another question", author: reviewer });
      thread.status = c.body.status;
      return { body: thread };
    } },
  ]);
  const { ctx, errs, lines } = ctxFor(makeRepo().dir, f.fn);
  const run = (answer = text, status = "fixed") => main(["comments", "reply", "--pr", "42",
    "--reply", `7:${status}:${answer}`], ctx);
  const read = async (): Promise<string> => {
    expect(await main(["comments", "get", "--pr", "42", "--json"], ctx)).toBe(0);
    const ref = JSON.parse(lines.at(-1)!).threads[0].replyRef;
    expect(ref).toMatch(/^7@[a-f0-9]{12}$/);
    return ref;
  };
  const guarded = (ref: string, status = "fixed", before: string[] = []) =>
    main(["comments", "reply", "--pr", "42", ...before, "--reply", `${ref}:${status}:${text}`], ctx);
  return { thread, errs, lines, run, read, guarded, calls: f.calls, methods: () => f.calls.map(c => c.method),
    writes: () => f.calls.filter(c => c.method !== "GET").map(c => c.method) };
}

describe("a reply tied to the reviewed discussion", () => {
  it("accepts a versioned thread in either input form without changing ordinary IDs", () => {
    const ref = "7@abcdef012345";
    const expected = { threadId: 7, replyRef: ref, text: "Result: works", status: "fixed" };
    expect(parseInlineReply(`${ref}:fixed:Result: works`)).toEqual(expected);
    expect(parseReplies(`- threadId: "${ref}"\n  text: "Result: works"\n  status: fixed`)).toEqual([expected]);
    for (const bad of ["7@", "7@0", "7@abcdef01234g", "7@abc1234567890", "7@ABCDEF012345", "-1@abcdef012345"]) {
      expect(() => parseInlineReply(`${bad}:fixed:test`)).toThrow();
      expect(() => parseReplies(`- threadId: "${bad}"\n  status: fixed`)).toThrow();
    }
    expect(() => parseReplies(`- threadId: "${ref}"\n  thread: 7\n  status: fixed`)).toThrow(/disagree/);
  });

  it("accepts consistent resolve aliases without reopening a thread for resolve: false", () => {
    const parse = (fields: string) => parseReplies(`- thread: 7\n  text: Answer\n  resolve: ${fields}`)[0].status;
    expect(parse("true")).toBe("fixed");
    expect(parse('"true"\n  status: fixed')).toBe("fixed");
    expect(parse("false")).toBeUndefined();
    expect(parse("false\n  status:")).toBeUndefined();
    expect(parse('"false"\n  status: active')).toBe("active");
  });

  it.each(["new reply", "edit", "author", "status", "other thread"] as const)("checks all targets before writing if a %s changed the discussion", async change => {
    const w = world();
    const ref = await w.read();
    if (change === "new reply") w.thread.comments.push({ ...root, id: 2 });
    if (change === "edit") w.thread.comments[0] = { ...root, content: "The scope changed." };
    if (change === "author") w.thread.comments[0] = { ...root, author: me };
    if (change === "status") w.thread.status = "closed";
    const other = change === "other thread";
    expect(await w.guarded(other ? ref.replace("7@", "9@") : ref, "fixed",
      ["--reply", other ? "7:active:First answer" : "9:closed:"])).toBe(1);
    expect(w.writes()).toEqual([]);
    expect(w.errs.join(" ")).toMatch(/changed.*inspect/i);
  });

  it.each([undefined, "empty", "id-only"] as const)("checks new feedback between posting and resolving with a %s receipt", async receipt => {
    const w = world({ newestReviewer: true, receipt });
    const ref = await w.read();
    expect(await w.guarded(ref)).toBe(1);
    expect(w.writes()).toEqual(["POST"]);
    expect(w.thread.status).toBe("active");
    expect(w.errs.join(" ")).toMatch(/inspect|check/i);
    expect(await w.guarded(ref)).toBe(1);
    expect(w.writes()).toEqual(["POST"]);
  });

  it.each(["answer", "edit"] as const)("keeps the thread open if feedback arrives during the author lookup after a blank receipt (%s)", async feedbackDuringLookup => {
    const w = world({ receipt: "empty", feedbackDuringLookup });
    expect(await w.guarded(await w.read())).toBe(1);
    expect(w.calls.slice(-3).map(c => new URL(c.url).pathname.split("/").at(-1))).toEqual(["comments", "connectionData", "threads"]);
    expect(w.writes()).toEqual(["POST"]);
    expect(w.thread.status).toBe("active");
    expect(w.errs.join(" ")).toMatch(/inspect/i);
  });

  it("rechecks the original text as well as the latest comment ID", async () => {
    const w = world({ editedReviewer: true });
    expect(await w.guarded(await w.read())).toBe(1);
    expect(w.writes()).toEqual(["POST"]);
    expect(w.errs.join(" ")).toContain("reply only");
  });

  it.each([undefined, "empty", "id-only"] as const)("closes an unchanged thread with a %s receipt and a single readback", async receipt => {
    const w = world({ receipt });
    const ref = await w.read();
    const start = w.calls.length;
    expect(await w.guarded(ref)).toBe(0);
    const calls = w.calls.slice(start);
    expect(calls.filter(c => c.method === "GET" && c.url.includes("/threads?"))).toHaveLength(2);
    expect(calls.filter(c => c.url.includes("/connectionData?"))).toHaveLength(receipt === "empty" ? 1 : 0);
    expect(w.writes()).toEqual(["POST", "PATCH"]);
    expect(w.thread.status).toBe("fixed");
    expect(w.thread.comments).toHaveLength(2);
  });

  it("leaves a question open, and needs no additional read when only answering it", async () => {
    const w = world();
    const ref = await w.read();
    const start = w.calls.length;
    expect(await w.guarded(ref, "")).toBe(0);
    expect(w.methods().slice(start)).toEqual(["GET", "GET", "POST"]);
    expect(w.thread.status).toBe("active");
  });

  it("reports feedback in the PATCH response without trying another write", async () => {
    const w = world({ feedbackAtStatus: true });
    expect(await w.guarded(await w.read())).toBe(1);
    expect(w.writes()).toEqual(["POST", "PATCH"]);
    expect(w.errs.join(" ")).toMatch(/status.*may already|changed.*status/i);
  });

  it("rejects mixed guarded and unguarded replies to a single thread before mutation", async () => {
    const w = world();
    expect(await w.guarded(await w.read(), "fixed", ["--reply", "7::Earlier answer"])).toBe(1);
    expect(w.writes()).toEqual([]);
    expect(w.errs.join(" ")).toMatch(/one reply/i);
  });

  it("does not post a stale answer when feedback arrives while handling another discussion", async () => {
    const w = world({ feedbackDuringOtherWrite: true });
    expect(await w.guarded(await w.read(), "fixed", ["--reply", "9::Other answer"])).toBe(1);
    expect(w.writes()).toEqual(["POST"]);
    expect(w.thread.status).toBe("active");
    expect(w.errs.join(" ")).toContain("confirmed 9");
    expect(w.errs.join(" ")).toMatch(/thread 7 changed/i);
  });

  it("processes different threads in one request while the references still agree", async () => {
    const w = world();
    expect(await w.guarded(await w.read(), "fixed", ["--reply", "9::Other answer"])).toBe(0);
    expect(w.writes()).toEqual(["POST", "POST", "PATCH"]);
  });

  it.each([false, true])("never resends a posted answer after a lost response (--return-threads=%s)", async returnThreads => {
    const w = world({ receipt: "lost" });
    const reply = (ref: string) => w.guarded(ref, "fixed", returnThreads ? ["--return-threads"] : []);
    const ref = await w.read();
    expect(await reply(ref)).toBe(1);
    expect(await reply(ref)).toBe(1);
    expect(w.errs.join(" ")).toMatch(/inspect.*already posted/i);
    expect(w.writes()).toEqual(["POST"]);
    const fresh = await w.read();
    const start = w.calls.length;
    expect(await reply(fresh)).toBe(0);
    expect(w.methods().slice(start)).toEqual(["GET", "GET", "GET", "GET", "PATCH"]);
    expect(w.lines.at(-1)).toBe("!42: nothing posted; status set: 7=fixed (the reply was in the thread already)");
    expect(w.writes()).toEqual(["POST", "PATCH"]);
  });

  it("does not close newer feedback by replaying an older answer with a fresh reference", async () => {
    const w = world({ newestReviewer: true });
    expect(await w.guarded(await w.read())).toBe(1);
    expect(await w.guarded(await w.read())).toBe(1);
    expect(w.errs.join(" ")).toMatch(/newer feedback/i);
    expect(w.writes()).toEqual(["POST"]);
    expect(w.thread.status).toBe("active");
  });

  it("keeps a different author's identical answer distinct", async () => {
    const w = world({ comments: [root, { ...root, id: 2, content: text }, { ...root, id: 3 }] });
    expect(await w.guarded(await w.read())).toBe(0);
    expect(w.writes()).toEqual(["POST", "PATCH"]);
  });
});

describe("verified replies on the existing comments command", () => {
  it("does not mistake the actor's identical root comment for a reply", async () => {
    const w = world({ comments: [{ id: 1, content: text, author: me }] });
    expect(await w.run()).toBe(0);
    expect(w.thread.comments).toHaveLength(2);
    expect(w.methods()).toEqual(["GET", "GET", "POST", "PATCH"]);
  });

  it.each(["different", "other-thread", "deleted"] as const)("does not announce success on a contradictory status receipt (%s)", async statusResponse => {
    const w = world({ statusResponse });
    expect(await w.run()).not.toBe(0);
    expect(w.thread.status).toBe("active");
    expect(w.methods()).toEqual(["GET", "GET", "POST", "PATCH"]);
    expect(w.errs.join("\n")).toContain("unexpected status response");
  });

  it.each([false, true])("distinguishes chronological repetition from an older reply presented as latest (shuffled=%s)", async shuffled => {
    const own = { id: 2, content: text, author: me };
    const recent = { id: 3, content: "Please also verify the header.", author: reviewer };
    const w = world({ comments: shuffled ? [root, recent, own] : [root, own, recent] });
    expect(await w.run()).toBe(shuffled ? 1 : 0);
    expect(w.writes()).toEqual(shuffled ? [] : ["POST", "PATCH"]);
  });

  it.each([false, true])("rejects a repeated latest ID that obscures a reviewer reply (reversed=%s)", async reverse => {
    const replies = [{ id: 2, content: text, author: me }, { id: 2, content: "Check another case.", author: reviewer }];
    const w = world({ comments: [root, ...(reverse ? replies.reverse() : replies)] });
    expect(await w.run()).not.toBe(0);
    expect(w.writes()).toEqual([]);
  });

  it("still answers a reviewer whose reply has the same wording", async () => {
    const w = world({ comments: [root, { id: 2, content: text, author: reviewer }] });
    expect(await w.run()).toBe(0);
    expect(w.writes()).toEqual(["POST", "PATCH"]);
    expect(w.thread.comments.at(-1)?.author).toEqual(me);
  });

  it("orders visible replies by ID, preserves a prior reply with signature text and ignores deleted/system comments", async () => {
    const own = { id: 2, content: text + "\r\n\r\n*Written by AI*", author: me };
    const w = world({ comments: [
      { id: 3, content: "A status event", commentType: "system" }, own,
      { id: 4, content: "Deleted content", isDeleted: true, author: reviewer }, root,
    ] });
    expect(await w.run()).toBe(0);
    expect(w.writes()).toEqual(["PATCH"]);
  });

  it("uses the exact text of a stored Markdown link and ignores optional receipt link metadata", async () => {
    const answer = "See [the checked export](https://example.invalid/export?kind=proof).";
    const w = world();
    expect(await w.run(answer)).toBe(0);
    expect(await w.run(answer + "\n\nWritten by AI")).toBe(0);
    expect(w.thread.comments).toHaveLength(2);
    expect(w.thread.comments[1].content).toBe(answer);
    expect(w.writes()).toEqual(["POST", "PATCH"]);
  });

  it.each(["wrong-content", "wrong-parent", "system", "stale-id"] as const)(
    "reports uncertainty and leaves the status alone on a contradictory %s receipt", async receipt => {
      const w = world({ receipt, save: false });
      expect(await w.run()).not.toBe(0);
      expect(w.thread.status).toBe("active");
      expect(w.methods()).toEqual(["GET", "GET", "POST"]);
    },
  );

  it("keeps the normal route fast when a new ID alone acknowledges the reply", async () => {
    const w = world({ receipt: "id-only" });
    expect(await w.run()).toBe(0);
    expect(w.methods()).toEqual(["GET", "GET", "POST", "PATCH"]);
  });

  it("confirms a reply with a blank receipt only from a new latest answer by the actor", async () => {
    const w = world({ receipt: "empty" });
    expect(await w.run()).toBe(0);
    expect(w.methods()).toEqual(["GET", "GET", "POST", "GET", "GET", "PATCH"]);
    expect(w.thread.comments).toHaveLength(2);
  });

  it.each([{ save: false }, { newestReviewer: true }])(
    "leaves the status alone when a blank receipt cannot be confirmed (%j)", async options => {
      const w = world({ receipt: "empty", ...options });
      expect(await w.run()).not.toBe(0);
      expect(w.thread.status).toBe("active");
      expect(w.writes()).toEqual(["POST"]);
    },
  );

  it("recovers a lost reply on the next explicit attempt without another POST", async () => {
    const w = world({ receipt: "lost" });
    expect(await w.run()).not.toBe(0);
    expect(w.thread.status).toBe("active");
    expect(await w.run()).toBe(0);
    expect(w.writes()).toEqual(["POST", "PATCH"]);
  });

  it.each(["repeat", "bad-page", "duplicate"] as const)(
    "refuses any mutation for an incomplete or ambiguous list (%s)", async continuation => {
      const w = world({ continuation });
      expect(await w.run()).not.toBe(0);
      expect(w.writes()).toEqual([]);
      expect(w.calls).toHaveLength(3);
    },
  );

  it("accepts a complete page sequence with distinct thread IDs", async () => {
    const w = world({ continuation: "complete" });
    expect(await w.run()).toBe(0);
    expect(w.methods()).toEqual(["GET", "GET", "GET", "POST", "PATCH"]);
  });
});
