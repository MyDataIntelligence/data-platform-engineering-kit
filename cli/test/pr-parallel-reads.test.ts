import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const link = "https://dev.azure.com/ferron-test/test-project/_git/other/pullrequest/7";
type Options = { parallel?: string; wrong?: boolean; deny?: "details" | "list" | "both" };

function setup({ parallel = "15", wrong, deny }: Options = {}) {
  const { dir } = makeRepo();
  const fail = (message: string) => ({ status: 403, body: { message } });
  const denied = (what: "details" | "list") => deny === "both" || deny === what;
  const f = fakeFetch([
    { match: /pullrequests\/7\?/, respond: () => denied("details") ? fail("detail denied") : { body: {
      pullRequestId: wrong ? 8 : 7, title: "Export", status: "active", sourceRefName: "refs/heads/feature/export",
      targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: "c".repeat(40) },
    } } },
    { match: /pullrequests\/7\/iterations\?/, respond: () => denied("list") ? fail("list denied") : { body: { value: [
      { id: 2, sourceRefCommit: { commitId: "b".repeat(40) } },
    ] } } },
    { match: /pullrequests\/7\/iterations\/2\/changes\?/, respond: () => ({ body: { changeEntries: [] } }) },
    { match: /pullrequests\/7\/threads\?/, respond: () => denied("list") ? fail("list denied") : { body: { value: [{
      id: 4, threadContext: { filePath: "/sample.py", rightFileStart: { line: 2 } }, comments: [{ id: 1, content: "Check" }],
    }] } } },
    { match: /\/items\?/, respond: () => ({ text: "header\nhere\ntail" }) },
  ]);
  let active = 0, peak = 0;
  const c = ctxFor(dir, async (input, init) => {
    peak = Math.max(peak, ++active);
    try {
      await new Promise(resolve => setImmediate(resolve));
      return await f.fn(input, init);
    } finally { active--; }
  });
  c.ctx.env.DPEK_PARALLEL = parallel;
  c.ctx.env.DPEK_ADO_CACHE = "0";
  return { ...c, calls: f.calls, peak: () => peak, pending: () => active };
}

for (const [command, reads, commit] of [
  ["comments get", 3, "c"],
  ["review show --no-diff", 5, "b"],
] as const) {
  describe(command, () => {
    const run = (s: ReturnType<typeof setup>, ref = "!7") => main([...command.split(" "), "--pr", ref, "--json"], s.ctx);

    it.each([["1", 1], ["2", 2], ["15", 2]] as const)("bounds reads at parallelism %s and keeps the selected source", async (parallel, peak) => {
      const s = setup({ parallel });
      expect(await run(s), s.errs.join("\n")).toBe(0);
      expect(s.peak()).toBe(peak);
      expect(s.pending()).toBe(0);
      expect(s.calls).toHaveLength(reads);
      expect(s.calls.every(call => call.method === "GET")).toBe(true);
      expect(s.calls[reads - 1].url).toContain(commit.repeat(40));
      expect(JSON.parse(s.lines[0]).threads[0].code[1].text).toBe("here");
    });

    it("validates the reference before reading anything", async () => {
      const s = setup();
      expect(await run(s, "0")).not.toBe(0);
      expect(s.calls).toEqual([]);
    });

    it("waits for both failures and keeps the detail error", async () => {
      const s = setup({ deny: "both" });
      expect(await run(s)).not.toBe(0);
      expect(s.pending()).toBe(0);
      expect(s.peak()).toBe(2);
      expect(s.calls).toHaveLength(2);
      expect(s.errs.join("\n")).toContain("detail denied");
      expect(s.errs.join("\n")).not.toContain("list denied");
      expect(s.lines).toEqual([]);
    });

    it("reports a list error without a partial result", async () => {
      const s = setup({ deny: "list" });
      expect(await run(s)).not.toBe(0);
      expect(s.calls).toHaveLength(2);
      expect(s.errs.join("\n")).toContain("list denied");
      expect(s.lines).toEqual([]);
    });

    it.each([["1", 1], ["15", 2]] as const)("does not load files or changes for a mismatched PR at parallelism %s", async (parallel, reads) => {
      const s = setup({ parallel, wrong: true });
      expect(await run(s)).not.toBe(0);
      expect(s.calls).toHaveLength(reads);
      expect(s.pending()).toBe(0);
      expect(s.errs.join("\n")).toContain("did not return PR !7");
      expect(s.lines).toEqual([]);
    });
  });
}

it("reads comments from the linked repository for the entire request", async () => {
  const s = setup();
  expect(await main(["comments", "get", "--pr", link], s.ctx), s.errs.join("\n")).toBe(0);
  expect(s.calls).toHaveLength(3);
  expect(s.calls.every(call => call.url.includes("/repositories/other/"))).toBe(true);
});

it("rejects a review link outside the checkout before either request", async () => {
  const s = setup();
  expect(await main(["review", "show", "--pr", link], s.ctx)).not.toBe(0);
  expect(s.calls).toEqual([]);
});
