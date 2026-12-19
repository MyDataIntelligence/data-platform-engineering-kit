import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { bucket, buildFacts, effectLines, median, summarize, weekOf, type PrFacts } from "../src/lib/insightsEffect.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const pr = (id: number, created: string, closed: string, o: Partial<PrFacts> = {}): PrFacts => ({ id, repo: "r", created, closed, iterations: 1, threads: 2, redBeforeGreen: 0, firstGreen: true, ...o });

describe("dpek insights effect: does the work reach the target faster and better", () => {
  it("the figures: medians per week, newest first; red runs before the first green one", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(weekOf("2026-12-17T15:00:00Z")).toBe("2026-12-14");
    expect(buildFacts([{ result: "failed" }, { result: "canceled" }, { result: "partiallySucceeded" }, { result: "succeeded" }, { result: "failed" }])).toEqual({ redBeforeGreen: 2, firstGreen: false });
    expect(buildFacts([{ status: "inProgress" }])).toEqual({ redBeforeGreen: 0, firstGreen: null });
    const s = summarize([pr(1, "2026-12-14T08:00:00Z", "2026-12-15T08:00:00Z"), pr(2, "2026-12-01T08:00:00Z", "2026-12-02T20:00:00Z", { firstGreen: false, redBeforeGreen: 2 }), pr(3, "2026-12-14T08:00:00Z", "2026-12-16T08:00:00Z", { firstGreen: null })]);
    expect(s.weeks.map((w) => [w.label, w.prs, w.leadHours, w.firstGreenPct])).toEqual([
      ["2026-12-14", 2, 36, 100],
      ["2026-11-30", 1, 36, 0],
    ]);
    expect(s.total).toMatchObject({ prs: 3, iterations: 1, threads: 2, redBeforeGreen: 1, firstGreenPct: 50 });
  });

  it("before and after a date; under twenty pull requests it says there is too little to conclude; no names", () => {
    const prs = [pr(1, "2026-11-01T08:00:00Z", "2026-11-02T08:00:00Z"), pr(2, "2026-12-10T08:00:00Z", "2026-12-10T20:00:00Z")];
    const s = summarize(prs, "2026-12-01");
    expect(s.split!.map((b) => [b.label, b.prs])).toEqual([
      ["voor 2026-12-01", 1],
      ["vanaf 2026-12-01", 1],
    ]);
    const text = effectLines(s, 90, ["cherry-pick"]).join("\n");
    expect(text).toContain("| voor 2026-12-01 | 1 | 24u |");
    expect(text).toContain("Te weinig om iets te concluderen: voor 2026-12-01 (1), vanaf 2026-12-01 (1)");
    expect(text).toContain("Niet gebruikt op deze pc in 90 dagen");
    expect(text).not.toMatch(/Anna|createdBy/);
    expect(() => summarize(prs, "gisteren")).toThrow(/--split/);
    expect(bucket("x", []).leadHours).toBeNull();
  });

  it("reads the completed pull requests of the team's repositories from Azure DevOps, three reads each", async () => {
    const { dir } = makeRepo();
    const repo = { id: "repo-a", name: "test-repo" };
    const routes = [
      { match: /\/_apis\/git\/pullrequests\?/, respond: () => ({ body: { value: [{ pullRequestId: 7, repository: repo, creationDate: "2026-12-14T08:00:00Z", closedDate: "2026-12-15T08:00:00Z" }] } }) },
      { match: /pullRequests\/7\/iterations/, respond: () => ({ body: { value: [{ id: 1 }, { id: 2 }, { id: 3 }] } }) },
      { match: /pullRequests\/7\/threads/, respond: () => ({ body: { value: [{ comments: [{ commentType: "text" }] }, { comments: [{ commentType: "system" }] }] } }) },
      { match: /\/_apis\/build\/builds\?.*branchName=refs%2Fpull%2F7%2Fmerge/, respond: () => ({ body: { value: [{ status: "completed", result: "failed" }, { status: "completed", result: "succeeded" }] } }) },
    ];
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes).fn);
    ctx.now = () => Date.parse("2026-12-17T12:00:00Z");
    expect(await main(["insights", "effect", "--days", "30", "--json"], ctx)).toBe(0);
    const out = JSON.parse(lines.join("\n"));
    expect(out.total).toMatchObject({ prs: 1, leadHours: 24, iterations: 2, threads: 1, redBeforeGreen: 1, firstGreenPct: 0 });
    expect(Array.isArray(out.unused)).toBe(true);
  });
});
