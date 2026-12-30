import { deliveryNext } from "../src/lib/delivery.js";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const criteria = "## Acceptance criteria\n\n| Criterion | How tested | Outcome | Link |\n|---|---|---|---|\n| Total | CSV | Passed | - |\n| Sort | UI | Not run yet | - |";
const other = "e".repeat(40);
function world(o: { draft?: boolean; old?: boolean; different?: boolean; denied?: boolean; missing?: boolean; ambiguous?: boolean; moved?: boolean; noThreads?: boolean; noRef?: boolean; completed?: boolean; fork?: boolean; summary?: string } = {}) {
  const { dir } = makeRepo();
  sh(dir, ["checkout", "-b", "feature/report"]);
  const head = sh(dir, ["rev-parse", "HEAD"]).trim();
  const source = "refs/heads/feature/report";
  const pr = { title: "Orders", pullRequestId: 7, status: o.completed ? "completed" : "active", isDraft: !!o.draft,
    sourceRefName: source, targetRefName: "refs/heads/staging", lastMergeSourceCommit: { commitId: o.old ? other : head },
    ...(o.fork ? { forkSource: { name: source } } : {}) };
  const api = fakeFetch([
    { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: o.noRef ? source + "-old" : source, objectId: o.different ? other : head }] } }) },
    { match: /pullrequests\?.*searchCriteria/, respond: () => o.denied ? { status: 403, body: { message: "no read access" } } : { body: { value: o.missing ? [] : o.ambiguous ? [pr, { ...pr, pullRequestId: 10 }] : [pr] } } },
    { match: /pullrequests\/7\/threads/, respond: () => o.noThreads ? { status: 403 } : { body: { value: [{ id: 2, status: "active", comments: [{ id: 1, content: "which order?" }] }] } } },
    { match: /pullrequests\/7\?/, respond: () => ({ body: { ...pr, description: (o.summary ?? "") + criteria, ...(o.moved ? { targetRefName: "refs/heads/other" } : {}) } }) },
    { match: /build\/builds\?/, respond: () => ({ body: { value: [] } }) },
  ]);
  const w = ctxFor(dir, api.fn);
  const run = async (...extra: string[]) => main(["status", "--delivery", ...extra], w.ctx);
  const row = async () => {
    expect(await run("--json"), w.errs.join()).toBe(0);
    return JSON.parse(w.lines[0]).repos[0];
  };
  return { ...w, dir, head, run, row, calls: api.calls };
}

describe("delivery facts are tied to the exact branch of each repository", () => {
  it("reports local edits separately, a draft link, the actual target and what the PR table says", async () => {
    const w = world({ draft: true });
    write(w.dir, "another.txt", "work in progress");
    expect(await w.row()).toMatchObject({
      repo: "test-repo", branch: "feature/report", head: w.head, changed: 1, remote: "matches",
      prState: "draft", pr: { id: 7, target: "staging", url: expect.stringMatching(/pullrequest\/7$/), matchesHead: true, criteria: { proven: 1, total: 2 } }, openThreads: 1,
    });
    expect(w.calls.every(c => c.method === "GET")).toBe(true);
    w.lines.length = 0;
    expect(await w.run()).toBe(0);
    const text = w.lines.join("\n");
    for (const part of ["test-repo", "staging", "draft", "1/2", "pullrequest/7", "1 uncommitted"]) expect(text).toContain(part);
    expect(text).not.toContain("dpek pr create");
  });

  it.each(["**0/2 acceptance criteria proven**", "**2/3 acceptatiecriteria bewezen**"])("flags a stale PR summary without editing it: %s", async summary => {
    const w = world({ summary: summary + "\n\n" });
    const row = await w.row();
    expect(row.pr).toMatchObject({ criteria: { proven: 1, total: 2 }, summaryMismatch: true });
    expect(row.remaining.join(" ")).toContain("PR summary");
    expect(row.remaining.join(" ")).toContain("1/2");
    expect(w.calls.every(c => c.method === "GET")).toBe(true);
  });

  it.each(["**1/2 acceptance criteria proven**", "**0/2 downloads**"])("no warning for matching or unrelated text: %s", async summary => {
    const w = world({ summary: summary + "\n\n" });
    expect((await w.row()).pr.summaryMismatch).toBe(false);
  });

  it.each([
    [{ missing: true }, "none", "matches"], [{ denied: true }, "unknown", "matches"],
    [{ ambiguous: true }, "ambiguous", "matches"], [{ moved: true }, "unknown", "matches"],
    [{ fork: true }, "unknown", "matches"], [{ noRef: true }, "active", "unknown"],
    [{ different: true }, "active", "different"], [{ completed: true }, "completed", "matches"],
  ] as const)("never infers publication or an empty PR list from %j", async (o, prState, remote) => {
    const r = await world(o).row();
    expect(r).toMatchObject({ remote, prState });
    if (prState === "ambiguous") expect(r.activePrIds).toEqual([7, 10]);
    if (["none", "ambiguous", "unknown"].includes(prState)) expect(r.pr).toBeNull();
    if (prState === "completed") expect(r.pr.target).toBe("staging");
  });

  it("does not claim the active PR contains local HEAD or that the threads are resolved", async () => {
    const r = await world({ old: true, noThreads: true }).row();
    expect(r.pr.matchesHead).toBe(false);
    expect(r.openThreads).toBeNull();
    expect(r.remaining.join(" ")).toMatch(/PR source/);
  });

  it("reports unknown remote state offline and keeps --resume local", async () => {
    const w = world();
    w.ctx.env.DPEK_ADO_PAT = "";
    expect(await w.row()).toMatchObject({ remote: "unknown", prState: "unknown", checks: null });
    expect(await w.run("--resume")).not.toBe(0);
    expect(w.calls).toHaveLength(0);
  });

  it("names the next check and who can act, without turning a review request into an approval", async () => {
    const row = await world().row();
    expect(row.next).toMatchObject({ who: "author", action: "review open threads" });
    expect((await world({ missing: true }).row()).next.who).toBe("author");
    expect((await world({ denied: true }).row()).next.who).toBe("unknown");
    expect((await world({ noThreads: true }).row()).next.who).toBe("unknown");
    expect((await world({ completed: true }).row()).next.action).toContain("after merge");
  });

  it("separates changes requested from required reviews, running checks and missing proof", () => {
    const clear = { changed: 0, remote: "matches", prState: "active", pr: { matchesHead: true, summaryMismatch: false, criteria: { proven: 2, total: 2 } }, checks: "green", openThreads: 0 };
    const required = [{ required: true, vote: 0 }];
    expect(deliveryNext(clear, required).who).toBe("reviewer");
    expect(deliveryNext(clear, [{ required: false, vote: -5 }]).who).toBe("author");
    expect(deliveryNext(clear, [{ required: true, vote: -10 }]).who).toBe("author");
    expect(deliveryNext(clear, undefined).who).toBe("unknown");
    expect(deliveryNext(clear, []).who).toBe("owner");
    expect(deliveryNext({ ...clear, checks: "running" }, required).who).toBe("pipeline");
    expect(deliveryNext({ ...clear, checks: "red" }, required).action).toContain("failed");
    expect(deliveryNext({ ...clear, changed: 1 }, required).action).toContain("local");
    expect(deliveryNext({ ...clear, pr: { ...clear.pr, summaryMismatch: true } }, required).action).toContain("evidence");
    expect(deliveryNext({ ...clear, checks: "none" }, required).who).toBe("unknown");
    expect(deliveryNext({ ...clear, prState: "completed", remote: "unknown" }, []).action).toMatch(/after merge/);
  });
});
