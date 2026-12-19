import { describe, expect, it } from "vitest";
import { appendJournal } from "../src/lib/journal.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp } from "./helpers.js";

describe("dpek sidebar: what opencode's dpek sidebar shows, from local files", () => {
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
