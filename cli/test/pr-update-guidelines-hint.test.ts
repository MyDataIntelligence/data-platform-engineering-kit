import { describe, expect, it, vi } from "vitest";
import { prSummary } from "../src/lib/guidelinesKeep.js";
import { appendJournal } from "../src/lib/journal.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

vi.mock("../src/lib/guidelinesKeep.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/lib/guidelinesKeep.js")>(),
  prSummary: vi.fn(),
}));

const PR_URL = "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/";
const HINT = "guidelines for this pull request: synthetic rule summary";

function setup(id: number) {
  const { dir } = makeRepo();
  appendJournal(dir, "pr", ["create"], true, [`PR !5 created: ${PR_URL}5`], "", Date.now());
  const route = new RegExp(`/pullrequests/${id}\\?`);
  const http = fakeFetch([
    { method: "GET", match: route, respond: () => ({ body: {
      pullRequestId: id, title: "Previous title", status: "active",
      sourceRefName: "refs/heads/feature/7-csv", targetRefName: "refs/heads/main",
    } }) },
    { method: "PATCH", match: route, respond: c => ({ body: { pullRequestId: id, ...c.body } }) },
    { match: /pullrequests\/\d+\/threads/, respond: () => ({ body: { value: [] } }) },
  ]);
  vi.mocked(prSummary).mockReset().mockResolvedValue([HINT]);
  return { ...ctxFor(dir, http.fn), calls: http.calls };
}

describe("the optional guidelines hint after PR update", () => {
  it.each([
    { ref: "5", id: 5, show: true },
    { ref: PR_URL + "5?commentId=98#discussion-27", id: 5, show: true },
    { ref: PR_URL + "9?commentId=5", id: 9, show: false },
  ])("matches the updated PR $id by its actual reference $ref", async ({ ref, id, show }) => {
    const { ctx, lines, calls } = setup(id);
    expect(await main(["pr", "update", "--pr", ref, "--title", "Updated title"], ctx)).toBe(0);
    expect(lines[0]).toContain(`PR !${id} updated`);
    expect(lines.includes(HINT)).toBe(show);
    expect(prSummary).toHaveBeenCalledTimes(show ? 1 : 0);
    expect(calls.map(c => [c.method, new URL(c.url).pathname])).toEqual([
      ["GET", `/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests/${id}`],
      ["PATCH", `/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests/${id}`],
      ["GET", `/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests/${id}/threads`],
    ]);
  });

  it("keeps a successful update successful when the optional summary fails", async () => {
    const { ctx, lines, calls } = setup(5);
    vi.mocked(prSummary).mockRejectedValue(new Error("synthetic hint unavailable"));
    expect(await main(["pr", "update", "--pr", "5", "--title", "Updated title"], ctx)).toBe(0);
    expect(lines[0]).toContain("PR !5 updated");
    expect(calls.filter(c => c.method === "PATCH")).toHaveLength(1);
  });

  it("keeps output machine-readable with --json", async () => {
    const { ctx, lines } = setup(5);
    expect(await main(["pr", "update", "--pr", PR_URL + "5?commentId=9", "--title", "Updated title", "--json"], ctx)).toBe(0);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ id: 5 });
    expect(prSummary).not.toHaveBeenCalled();
  });
});

describe("the optional guidelines hint after PR creation", () => {
  it.each(["pr create", "commit --pr"])("reports a published PR when the hint fails after %s", async (command) => {
    const { dir, bare } = makeRepo();
    sh(dir, ["switch", "-c", "feature/safe-change"]);
    write(dir, "change.txt", "a synthetic change\n");
    if (command === "pr create") {
      sh(dir, ["add", "change.txt"]);
      sh(dir, ["commit", "-m", "fix: safe change"]);
    }
    const route = /repositories\/test-repo\/pullrequests\?/;
    const http = fakeFetch([
      { method: "GET", match: route, respond: () => ({ body: { value: [] } }) },
      { method: "POST", match: route, respond: () => ({ body: { pullRequestId: 5 } }) },
      { match: /repositories\/test-repo\?/, respond: () => ({ body: { id: "repo-1", project: { id: "proj-1" } } }) },
    ]);
    const { ctx, lines, errs } = ctxFor(dir, http.fn);
    vi.mocked(prSummary).mockReset().mockRejectedValue(new Error("synthetic hint unavailable"));
    const args = command === "pr create"
      ? ["pr", "create", "--summary-text", "Adds a synthetic change.", "--draft"]
      : ["commit", "--pr", "--subject", "safe change", "--draft"];
    const code = await main(args, ctx);
    expect(http.calls.filter(c => c.method === "POST").map(c => c.body), errs).toMatchObject([
      { isDraft: true, sourceRefName: "refs/heads/feature/safe-change" },
    ]);
    expect(sh(bare, ["rev-parse", "feature/safe-change"])).toBe(sh(dir, ["rev-parse", "HEAD"]));
    expect(prSummary, [...lines, ...errs]).toHaveBeenCalledTimes(1);
    expect(code, errs).toBe(0);
    expect(lines.join("\n")).toContain("PR !5 created");
    expect(errs).toEqual([]);
  });
});
