import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { startWatch } from "../src/lib/watch.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp, write } from "./helpers.js";

const LOCAL = "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/5";
const FOREIGN = "https://dev.azure.com/other-org/test-project/_git/test-repo/pullrequest/5";
const pr = { pullRequestId: 5, title: "Initial title", status: "active", sourceRefName: "refs/heads/feature/7-csv", targetRefName: "refs/heads/main", description: "## Tests\n\nEarlier proof.\n" };

function setup(prId = 5, repository?: { name?: string; project?: { name?: string } }) {
  const { dir } = makeRepo();
  const http = fakeFetch([
    { match: /pullrequests\/5\?/, respond: () => ({ body: { ...pr, pullRequestId: prId, repository } }) },
    { method: "PATCH", match: /pullrequests\/\d+\?/, respond: c => ({ body: { pullRequestId: prId, repository, ...c.body } }) },
    { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [] } }) },
  ]);
  return { ...ctxFor(dir, http.fn), calls: http.calls };
}

describe("PR references retain the full intended target", () => {
  it.each([
    FOREIGN,
    LOCAL.replace("/test-project/", "/other-project/"),
    LOCAL.replace("/test-repo/", "/other-repo/"),
  ])("rejects foreign clone-bound PR %s before the first request", async ref => {
    const { ctx, errs, calls } = setup();
    expect(await main(["pr", "update", "--pr", ref, "--title", "Updated title"], ctx)).toBe(1);
    expect(errs.join("\n")).toContain("run this command in a clone");
    expect(calls).toEqual([]);
  });

  it.each([LOCAL + "bad", LOCAL + "/more", "https://example.invalid/x/_git/y/pullrequest/5",
           LOCAL.replace("/pullrequest/5", "?ref=/pullrequest/5"), "!0", "9007199254740993"])(
    "rejects a malformed PR %s without falling back to an id", async ref => {
      const { ctx, calls } = setup();
      expect(await main(["pr", "update", "--pr", ref, "--title", "Updated title"], ctx)).toBe(1);
      expect(calls).toEqual([]);
    },
  );

  it.each(["!5", LOCAL + "/?view=files#top",
           "https://ferron-org.visualstudio.com/DefaultCollection/Test-Project/_git/TEST-REPO/pullrequest/5?_a=files"])(
    "updates the verified same-repository reference %s", async ref => {
      const { ctx, calls } = setup();
      expect(await main(["pr", "update", "--pr", ref, "--title", "Updated title"], ctx)).toBe(0);
      expect(calls.filter(c => c.method === "PATCH").map(c => [new URL(c.url).pathname, c.body])).toEqual([
        ["/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests/5", { title: "Updated title" }],
      ]);
    },
  );

  it("writes no evidence when the detail response returns another PR id", async () => {
    const { ctx, calls } = setup(51);
    const dir = tmp();
    write(dir, "evidence.md", "Example confirmed locally.");
    expect(await main(["pr", "update", "--pr", LOCAL, "--evidence-file", join(dir, "evidence.md")], ctx)).toBe(1);
    expect(calls.map(c => c.method)).toEqual(["GET"]);
  });

  it.each([{ name: "another-repo" }, { project: { name: "another-project" } }])(
    "stops before changing a PR when its response identifies a different repository or project (%o)", async repository => {
      const { ctx, calls } = setup(5, repository);
      expect(await main(["pr", "update", "--pr", LOCAL, "--title", "Updated title"], ctx)).toBe(1);
      expect(calls.map(c => c.method)).toEqual(["GET"]);
    },
  );

  it("refuses a conflicting project before posting a reply", async () => {
    const { ctx, calls } = setup(5, { project: { name: "another-project" } });
    expect(await main(["comments", "reply", "--pr", LOCAL, "--reply", "3:fixed:Handled."], ctx)).toBe(1);
    expect(calls.map(c => c.method)).toEqual(["GET"]);
  });

  it("retains a matching response even if its names use different case", async () => {
    const { ctx, calls } = setup(5, { name: "TEST-REPO", project: { name: "Test-Project" } });
    expect(await main(["pr", "update", "--pr", LOCAL, "--title", "Updated title"], ctx)).toBe(0);
    expect(calls.filter(c => c.method === "PATCH")).toHaveLength(1);
  });

  it.each([["review", "show", "--no-diff"], ["pr", "complete", "--auto"]])(
    "guards another clone-bound PR consumer (%s %s)", async (...pre) => {
      const { ctx, calls } = setup();
      expect(await main([...pre, "--pr", FOREIGN], ctx)).toBe(1);
      expect(calls).toEqual([]);
    },
  );

  it("does not start a detached watch for a foreign PR", () => {
    const { ctx, calls } = setup();
    const spawn = vi.fn(() => 123);
    expect(() => startWatch(ctx, { pr: FOREIGN }, spawn)).toThrow(/run this command in a clone/);
    expect(spawn).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("does not upload an attachment for a foreign PR", async () => {
    const { ctx, calls } = setup();
    const png = join(tmp(), "export.png");
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(await main(["evidence", "add", "--pr", FOREIGN, "--file", png], ctx)).toBe(1);
    expect(calls).toEqual([]);
  });

  it("does not echo credentials or query values when refusing a link", async () => {
    const { ctx, calls, errs } = setup();
    const ref = FOREIGN.replace("://", "://synthetic-user:synthetic-password@") + "?ticket=synthetic-ticket";
    expect(await main(["pr", "update", "--pr", ref, "--title", "Updated title"], ctx)).toBe(1);
    expect(calls).toEqual([]);
    expect(errs.join("\n")).toContain(FOREIGN);
    expect(errs.join("\n")).not.toMatch(/synthetic-(?:password|user|ticket)/);
  });

  it("still reads the correct foreign PR for commands that support links", async () => {
    const { ctx, calls } = setup();
    expect(await main(["comments", "get", "--pr", FOREIGN, "--json"], ctx)).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls.every(c => new URL(c.url).pathname.startsWith("/other-org/test-project/"))).toBe(true);
    expect(calls.every(c => c.method === "GET")).toBe(true);
  });
});
