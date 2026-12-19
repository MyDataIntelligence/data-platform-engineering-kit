import { describe, expect, it } from "vitest";
import { prLinkOf } from "../src/lib/prRef.js";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp, type Route } from "./helpers.js";

// What went wrong (2026-12-07): `dpek pr abandon --pr N` gave a 404 for a PR of another repository (it only looked in the
// repository of the folder) and the agent went on with `az`; `dpek pr status --pr N` was "Unexpected argument".

const LINK = "https://dev.azure.com/ferron-org/other-project/_git/repo-b/pullrequest/9";
const OTHER = "/ferron-org/other-project/_apis/git/repositories/repo-b";
const HERE = "/ferron-org/test-project/_apis/git/repositories/test-repo";
const NL = "\n";

const pr9 = (status = "active") => ({
  pullRequestId: 9,
  title: "Export per day",
  status,
  isDraft: false,
  description: "## Summary\n\nThe export writes one file per day.\n",
  sourceRefName: "refs/heads/feature/export",
  targetRefName: "refs/heads/staging",
  createdBy: { displayName: "Anna" },
  creationDate: "2026-11-30T08:00:00Z",
  repository: { name: "repo-b", project: { id: "proj-2", name: "other-project" } },
  reviewers: [],
});

/** Only the other repository answers: a call to the repository of the folder would be a 404 (no route). */
function otherRoutes(patched: any[] = [], requeued: string[] = [], status = "active"): Route[] {
  return [
    { match: new RegExp(OTHER + "/pullrequests/9\\?"), respond: () => ({ body: pr9(status) }) },
    { method: "PATCH", match: new RegExp(OTHER + "/pullrequests/9\\?"), respond: (c) => (patched.push(c.body), { body: {} }) },
    { match: new RegExp(OTHER + "\\?"), respond: () => ({ body: { id: "repo-b-id", project: { id: "proj-2" } } }) },
    { match: /other-project\/_apis\/policy\/evaluations\?.*proj-2/, respond: () => ({ body: { value: [{ evaluationId: "ev-1", status: "rejected", configuration: { isEnabled: true, isBlocking: true, type: { displayName: "Build" }, settings: { displayName: "PR validation" } } }] } }) },
    { method: "PATCH", match: /other-project\/_apis\/policy\/evaluations\/ev-1/, respond: () => (requeued.push("ev-1"), { body: {} }) },
    { match: new RegExp(OTHER + "/pullrequests/9/threads", "i"), respond: () => ({ body: { value: [{ id: 3, status: "active", comments: [{ id: 1, author: { displayName: "Bob" }, content: "Why this name?" }] }] } }) },
    { match: new RegExp(OTHER + "/pullrequests/9/iterations", "i"), respond: () => ({ body: { value: [] } }) },
    { match: /other-project\/_apis\/build\/builds/, respond: () => ({ body: { value: [] } }) },
  ];
}

describe("a pull request link names its own repository", () => {
  it("prLinkOf reads organisation, project, repository and number from a full link; a number is no link", () => {
    expect(prLinkOf(LINK)).toEqual({ remote: { org: "ferron-org", project: "other-project", repo: "repo-b", orgUrl: "https://dev.azure.com/ferron-org" }, id: 9 });
    expect(prLinkOf("https://ferron-org.visualstudio.com/other%20project/_git/repo-b/pullrequest/9?_a=files")?.remote).toMatchObject({ org: "ferron-org", project: "other project", repo: "repo-b" });
    expect(prLinkOf("9")).toBeUndefined();
    expect(prLinkOf("!9")).toBeUndefined();
    expect(prLinkOf(undefined)).toBeUndefined();
  });

  it("pr show, checks, explain and comments get read the PR of the link's repository, not the one of the folder", async () => {
    const { dir } = makeRepo();
    const f = fakeFetch(otherRoutes());
    const show = ctxFor(dir, f.fn);
    expect(await main(["pr", "show", "--pr", LINK], show.ctx, commands)).toBe(0);
    expect(show.lines.join(NL)).toContain("!9 Export per day (active) by Anna");
    expect(show.lines.join(NL)).toContain(LINK);
    const checks = ctxFor(dir, f.fn);
    expect(await main(["pr", "checks", "--pr", LINK], checks.ctx, commands)).toBe(0);
    expect(checks.lines.join(NL)).toContain("PR !9 [active]: 1 policy, 1 open thread(s)");
    expect(checks.lines.join(NL)).toContain("BLOCKS Build (PR validation): rejected");
    const explain = ctxFor(dir, f.fn);
    expect(await main(["pr", "explain", "--pr", LINK], explain.ctx, commands)).toBe(0);
    expect(explain.lines.join(NL)).toContain("feature/export -> staging");
    const comments = ctxFor(dir, f.fn);
    expect(await main(["comments", "get", "--pr", LINK], comments.ctx, commands)).toBe(0);
    expect(comments.lines.join(NL)).toContain("Why this name?");
    // not one call went to the repository of the folder
    expect(f.calls.filter((c) => c.url.includes(HERE))).toEqual([]);
    expect(f.calls.every((c) => c.url.includes("/other-project/"))).toBe(true);
  });

  it("pr abandon and pr requeue change the PR of the link's repository; it also works from a folder that is no repository", async () => {
    const { dir } = makeRepo();
    const patched: any[] = [];
    const requeued: string[] = [];
    const a = ctxFor(dir, fakeFetch(otherRoutes(patched, requeued)).fn);
    expect(await main(["pr", "abandon", "--pr", LINK], a.ctx, commands)).toBe(0);
    expect(patched).toEqual([{ status: "abandoned" }]);
    expect(a.lines.join(NL)).toContain(`PR !9: abandoned (${LINK})`);
    const r = ctxFor(dir, fakeFetch(otherRoutes(patched, requeued)).fn);
    expect(await main(["pr", "requeue", "--pr", LINK], r.ctx, commands)).toBe(0);
    expect(requeued).toEqual(["ev-1"]);
    const outside = ctxFor(tmp(), fakeFetch(otherRoutes(patched, requeued)).fn);
    expect(await main(["pr", "abandon", "--pr", LINK], outside.ctx, commands)).toBe(0);
    expect(patched).toHaveLength(2);
  });

  it("a bare number is a PR of this repository; not found here: the message says to pass the link", async () => {
    const { dir } = makeRepo();
    const want = "PR !9 is not in repository 'test-repo' (project test-project): pass the PR's link when it is in another repository (--pr <the full pull request link>)";
    for (const args of [["pr", "abandon", "--pr", "9"], ["pr", "show", "--pr", "9"], ["pr", "explain", "--pr", "9"], ["pr", "checks", "--pr", "9"], ["comments", "get", "--pr", "9"]]) {
      const t = ctxFor(dir, fakeFetch(otherRoutes()).fn);
      expect(await main(args, t.ctx, commands), args.join(" ")).toBe(1);
      expect(t.errs.join(NL), args.join(" ")).toContain(want);
    }
    // requeue: no policy at all for the number, so the PR is looked up and the same message comes
    const none: Route = { match: /test-project\/_apis\/policy\/evaluations\?/, respond: () => ({ body: { value: [] } }) };
    const repo: Route = { match: new RegExp(HERE + "\\?"), respond: () => ({ body: { id: "repo-a-id", project: { id: "proj-1" } } }) };
    const t = ctxFor(dir, fakeFetch([none, repo]).fn);
    expect(await main(["pr", "requeue", "--pr", "9"], t.ctx, commands)).toBe(1);
    expect(t.errs.join(NL)).toContain(want);
  });

  it("pr update with a link of another repository says where to run it (it needs that repository's template)", async () => {
    const { dir } = makeRepo();
    const t = ctxFor(dir, fakeFetch(otherRoutes()).fn);
    expect(await main(["pr", "update", "--pr", LINK, "--title", "x"], t.ctx, commands)).toBe(1);
    expect(t.errs.join(NL)).toContain(`PR !9 is in repository 'repo-b' (project other-project), not in 'test-repo' of this folder: run this command in a clone of 'repo-b' (to read it from here: dpek pr show --pr ${LINK})`);
  });
});

describe("dpek pr status", () => {
  const here = (): Route[] => [
    { match: new RegExp(HERE + "/pullrequests/9\\?"), respond: () => ({ body: { ...pr9(), repository: { name: "test-repo", project: { id: "proj-1" } } } }) },
    { match: new RegExp(HERE + "/pullrequests/9/iterations", "i"), respond: () => ({ body: { value: [] } }) },
    { match: new RegExp(HERE + "/pullrequests/9/threads", "i"), respond: () => ({ body: { value: [] } }) },
    { match: new RegExp(HERE + "/pullrequests/9/statuses", "i"), respond: () => ({ body: { value: [{ state: "succeeded", context: { genre: "dpek", name: "lint" }, description: "ok" }] } }) },
    { match: /build\/builds/, respond: () => ({ body: { value: [] } }) },
  ];

  it("is pr explain; `pr status list` stays the PR's status checks", async () => {
    const { dir } = makeRepo();
    const status = ctxFor(dir, fakeFetch(here()).fn);
    expect(await main(["pr", "status", "--pr", "9"], status.ctx, commands)).toBe(0);
    const explain = ctxFor(dir, fakeFetch(here()).fn);
    expect(await main(["pr", "explain", "--pr", "9"], explain.ctx, commands)).toBe(0);
    expect(status.lines).toEqual(explain.lines);
    expect(status.lines.join(NL)).toContain("!9 Export per day (active) by Anna");
    const list = ctxFor(dir, fakeFetch(here()).fn);
    expect(await main(["pr", "status", "list", "--pr", "9"], list.ctx, commands)).toBe(0);
    expect(list.lines.join(NL)).toContain("dpek/lint");
  });
});
