import { describe, expect, it } from "vitest";
import { git } from "../src/lib/git.js";
import { addJob, boardFor, setState } from "../src/lib/jobs.js";
import { appendJournal } from "../src/lib/journal.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp, write } from "./helpers.js";

describe("dpek sidebar: what opencode's dpek sidebar shows, from local files", () => {
  it("counts all edits and keeps a late failed task and question above the row limits", async () => {
    const { dir } = makeRepo();
    git(dir, ["checkout", "-b", "feature/123-segment"]);
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    const board = boardFor(ctx, { id: "123" });
    const now = Date.now();
    for (let i = 0; i < 10; i++) addJob(board, { task: `check ${i}` }, now);
    setState(board, "T9", "failed", { last: "unexpected result" }, now);
    setState(board, "T10", "waiting", { question: { kind: "question", text: "Which column?" } }, now);
    for (let i = 0; i < 35; i++) write(dir, `models/m${i}.sql`, "select 1\n");
    expect(await main(["sidebar", "--json"], ctx)).toBe(0);
    const row = JSON.parse(lines.join("\n"));
    expect(row).toMatchObject({ story: 123, uncommitted: 35, fileCount: 35, jobCounts: { waiting: 1, failed: 1, queued: 8 } });
    expect(row.jobs).toHaveLength(8);
    expect(row.jobs[0]).toMatchObject({ id: "T10", reason: "Which column?" });
    expect(row.jobs[1]).toMatchObject({ id: "T9", last: "unexpected result" });
    expect(row.files).toHaveLength(30);
  });

  it("links a story before a PR exists without exposing credentials or calling Azure", async () => {
    const { dir } = makeRepo();
    git(dir, ["checkout", "-b", "feature/482-export"]);
    git(dir, ["remote", "set-url", "origin", "https://local-login@dev.azure.com/ferron-test/test%20project/_git/orders"]);
    const network = fakeFetch([]);
    const { ctx, lines } = ctxFor(dir, network.fn);
    expect(await main(["sidebar", "--live", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines.at(-1)!).storyUrl).toBe("https://dev.azure.com/ferron-test/test%20project/_workitems/edit/482");
    expect(lines.join("")).not.toContain("local-login");
    expect(network.calls).toHaveLength(0);
  });

  it("outside a repository: repo false; in one: the branch, the next step and the PR this branch made (the journal)", async () => {
    const out = ctxFor(tmp(), fakeFetch([]).fn);
    expect(await main(["sidebar", "--json"], out.ctx)).toBe(0);
    expect(JSON.parse(out.lines.join("\n"))).toEqual({ repo: false });

    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    appendJournal(dir, "pr", ["create"], true, ["PR !42 created: https://dev.azure.com/org/proj/_git/repo/pullrequest/42"], "", Date.now());
    expect(await main(["sidebar", "--json"], ctx)).toBe(0);
    const s = JSON.parse(lines.join("\n"));
    expect(s).toMatchObject({ repo: true, pr: { id: 42, url: "https://dev.azure.com/org/proj/_git/repo/pullrequest/42" }, jobs: [] });
    expect(typeof s.branch).toBe("string");
    // without --live nothing goes to Azure DevOps
    expect(s.checks).toBeUndefined();
    expect(s.threads).toBeUndefined();
    // an untracked file is a changed file, not committed yet
    expect(s.files).toEqual([]);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(`${dir}/nieuw.py`, "x = 1\n");
    lines.length = 0;
    expect(await main(["sidebar", "--json"], ctx)).toBe(0);
    expect(JSON.parse(lines.join("\n")).files).toEqual([{ path: "nieuw.py", add: 0, del: 0, uncommitted: true }]);
    expect(JSON.parse(lines.join("\n")).fabric).toBeUndefined();
  });
});
