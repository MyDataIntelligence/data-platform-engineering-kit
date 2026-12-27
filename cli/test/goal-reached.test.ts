import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { mdToHtml } from "../src/lib/story.js";
import { setup } from "./storiesWorld.js";
import { makeRepo, sh } from "./helpers.js";

const CRIT = "1. Het bestand bevat alle orders van die dag.\n   Hoe getest: unit test\n   Bewijs: testnaam\n\n2. Testorders staan er niet in.\n   Hoe getest: unit test\n   Bewijs: testnaam";

function world(prStatus: string) {
  const t = setup();
  t.items[101].fields["Microsoft.VSTS.Common.AcceptanceCriteria"] = mdToHtml(CRIT);
  t.items[101].relations = [{ rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/p1%2Fr1%2F77" }]; // only this PR
  t.routes.unshift({ match: /\/_apis\/git\/pullrequests\/77\?/, respond: () => ({ body: { pullRequestId: 77, status: prStatus } }) });
  const set = join(t.empty, "101-export");
  mkdirSync(set, { recursive: true });
  const { dir } = makeRepo();
  sh(dir, ["checkout", "-b", "feature/101-export"]);
  writeFileSync(join(set, ".dpek-set.json"), JSON.stringify({ story: 101, branch: "feature/101-export", repos: [{ name: "test-repo", source: dir, path: dir }] }));
  t.ctx.cwd = set;
  return t;
}

describe("goal check: the work itself reaches the goal (a linked PR open and every criterion proven)", () => {
  it("both criteria proven and PR !77 open: reached and marked done, without dpek goal done", async () => {
    const t = world("active");
    expect(await main(["goal", "set", "--id", "101", "--text", "PR with both criteria proven"], t.ctx)).toBe(0);
    for (const n of ["1", "2"]) expect(await main(["criteria", "record", "--id", "101", "--criterion", n, "--result", "pass", "--evidence", "test_orders"], t.ctx)).toBe(0);
    t.lines.length = 0;
    t.calls.length = 0;
    expect(await main(["goal", "check", "--json"], t.ctx)).toBe(0);
    expect(JSON.parse(t.lines[0])).toMatchObject({ reached: true, state: "done", by: "PR !77 open and 2/2 criteria proven" });
    const story = t.calls.filter((c) => /\/wit\/workitems\/101\?/.test(c.url));
    expect(story).toHaveLength(1);
    expect(new URL(story[0].url).searchParams.get("$expand")).toBe("relations");
  });

  it("one criterion still open, or the PR abandoned: not reached", async () => {
    for (const [status, proven] of [["active", ["1"]], ["abandoned", ["1", "2"]]] as const) {
      const t = world(status);
      await main(["goal", "set", "--id", "101", "--text", "x"], t.ctx);
      for (const n of proven) await main(["criteria", "record", "--id", "101", "--criterion", n, "--result", "pass", "--evidence", "e"], t.ctx);
      t.lines.length = 0;
      await main(["goal", "check", "--json"], t.ctx);
      expect(JSON.parse(t.lines[0]), status).toMatchObject({ reached: false, state: "active" });
    }
  });

  it("reads a repeated PR link in its own project once and verifies the returned identity", async () => {
    const t = world("active");
    t.items[101].relations = Array(2).fill({ rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/p2%2Fr2%2F77" });
    let pr = 78;
    t.routes.unshift({
      match: /\/p2\/_apis\/git\/pullrequests\/77\?/,
      respond: () => ({ body: { pullRequestId: pr, status: "active", repository: { id: "r2", project: { id: "p2" } } } }),
    });
    await main(["goal", "set", "--id", "101", "--text", "Verify export"], t.ctx);
    for (const n of ["1", "2"]) await main(["criteria", "record", "--id", "101", "--criterion", n, "--result", "pass", "--evidence", "test_orders"], t.ctx);
    const check = async () => {
      t.calls.length = t.lines.length = 0;
      expect(await main(["goal", "check", "--json"], t.ctx)).toBe(0);
      const reads = t.calls.filter(c => c.url.includes("/git/pullrequests/"));
      expect(reads.map(c => new URL(c.url).pathname)).toEqual(["/ferron-test/p2/_apis/git/pullrequests/77"]);
      return JSON.parse(t.lines[0]);
    };
    expect(await check()).toMatchObject({ reached: false, state: "active", facts: [expect.stringContaining("could not read")] });
    pr = 77;
    expect(await check()).toMatchObject({ reached: true, by: "PR !77 open and 2/2 criteria proven" });
  });

  it("what the story still misses is said per item, with the command (it only said 'goal not reached: <text>')", async () => {
    const open = world("active");
    await main(["goal", "set", "--id", "101", "--text", "PR with both criteria proven"], open.ctx);
    await main(["criteria", "record", "--id", "101", "--criterion", "1", "--result", "pass", "--evidence", "test_orders"], open.ctx);
    open.lines.length = 0;
    expect(await main(["goal", "check"], open.ctx)).toBe(0);
    expect(open.lines[0].split("\n")).toEqual([
      "goal not reached: PR with both criteria proven",
      'missing: acceptance criterion 2 of story 101 not proven: Testorders staan er niet in. -> dpek criteria record --id 101 --criterion 2 --result pass --evidence "<test name, run link or query with its outcome>"',
    ]);
    const noPr = world("abandoned");
    await main(["goal", "set", "--id", "101", "--text", "x"], noPr.ctx);
    for (const n of ["1", "2"]) await main(["criteria", "record", "--id", "101", "--criterion", n, "--result", "pass", "--evidence", "e"], noPr.ctx);
    noPr.lines.length = 0;
    await main(["goal", "check"], noPr.ctx);
    expect(noPr.lines[0].split("\n")).toEqual(["goal not reached: x", "missing: no open pull request linked to story 101 -> dpek pr create"]);
  });
});

describe("goal check of a story when Azure DevOps cannot be read: the cause, not only 'goal not reached'", () => {
  it("not signed in: one note with the cause and what was not checked, also in --json; exit 0 and the goal stays active", async () => {
    const t = world("active");
    await main(["goal", "set", "--id", "101", "--text", "PR with all criteria proven"], t.ctx);
    t.routes.unshift({ match: /./, respond: () => ({ status: 401, body: {} }) });
    t.lines.length = 0;
    expect(await main(["goal", "check"], t.ctx)).toBe(0);
    const out = t.lines[0].split("\n");
    expect(out[0]).toBe("goal not reached: PR with all criteria proven");
    expect(out[1]).toMatch(/^note: could not read story 101 from Azure DevOps \(not signed in to Azure DevOps: .*\): its acceptance criteria and pull request were not checked; solve that, then run dpek goal check --id 101 again$/);
    t.lines.length = 0;
    await main(["goal", "check", "--json"], t.ctx);
    const j = JSON.parse(t.lines[0]);
    expect(j).toMatchObject({ id: 101, reached: false, state: "active" });
    expect(j.facts[0]).toContain("could not read story 101 from Azure DevOps (not signed in");
  });

  it("the linked pull request cannot be read: the unproven criterion is still named, and the pull request is 'not checked', not 'no pull request'", async () => {
    const t = world("active");
    await main(["goal", "set", "--id", "101", "--text", "x"], t.ctx);
    await main(["criteria", "record", "--id", "101", "--criterion", "1", "--result", "pass", "--evidence", "test_orders"], t.ctx);
    t.routes.unshift({ match: /\/_apis\/git\/pullrequests\/77\?/, respond: () => ({ status: 404, body: { message: "not found" } }) });
    t.lines.length = 0;
    expect(await main(["goal", "check"], t.ctx)).toBe(0);
    const out = t.lines[0].split("\n");
    expect(out[1]).toMatch(/^missing: acceptance criterion 2 of story 101 not proven/);
    expect(out[2]).toBe("note: could not read the linked pull request !77 of story 101 (another project, no access or no network): whether one is open was not checked");
    expect(t.lines[0]).not.toContain("no open pull request");
  });
});
