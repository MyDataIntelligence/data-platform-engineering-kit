import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const BASE = "1".repeat(40), HEAD = "2".repeat(40), NEXT = "3".repeat(40);
const FIRST = "/src/export.py", SECOND = "/src/other.py";
const files = [FIRST, SECOND];
const comment = (id: number, file: string) => ({ id, status: "active", threadContext: { filePath: file, rightFileStart: { line: 2 } }, comments: [{ id: 1, content: `Check section ${id}`, author: { displayName: "Reviewer" } }] });

function setup(opts: { fail?: boolean; delay?: number; head?: string; missing?: "source" | "base"; bigSource?: boolean; parallel?: string; throttle?: boolean } = {}) {
  const { dir } = makeRepo();
  let head = opts.head ?? HEAD;
  let failure = opts.fail;
  let throttle = opts.throttle;
  let activeBlobs = 0;
  let peakBlobs = 0;
  const f = fakeFetch([
    { match: /pullrequests\/5\?/, respond: () => ({ body: { pullRequestId: 5, title: "Export records", status: "active", sourceRefName: "refs/heads/feature/12-export", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: head } } }) },
    { match: /pullrequests\/5\/iterations\?/, respond: () => ({ body: { value: [{ id: 1, sourceRefCommit: opts.missing === "source" ? {} : { commitId: head }, commonRefCommit: opts.missing === "base" ? {} : { commitId: BASE } }] } }) },
    { match: /pullrequests\/5\/iterations\/1\/changes/, respond: () => ({ body: { changeEntries: files.map(path => ({ changeType: "edit", item: { path } })) } }) },
    { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [comment(7, FIRST), comment(8, FIRST), comment(9, SECOND)] } }) },
    { match: /\/items\?/, respond: c => {
      const p = new URL(c.url).searchParams;
      if (failure && p.get("path") === FIRST && p.get("versionDescriptor.version") === head) {
        failure = false;
        return { status: 404, body: {} };
      }
      const revision = p.get("versionDescriptor.version");
      if (throttle && p.get("path") === FIRST && revision === BASE) {
        throttle = false;
        return { status: 429, headers: { "retry-after": "0.001" }, body: {} };
      }
      const line = revision === BASE ? "old" : revision === NEXT ? "new revision" : "new";
      const tail = opts.bigSource && revision === head && p.get("path") === FIRST ? "\n".repeat(3) + "x".repeat(1_000_000) : "";
      return { text: `\uFEFFheader\r\n${line}\r\ntail\r\n${tail}` };
    } },
  ]);
  const fetchFn: typeof fetch = async (input, init) => {
    const blob = new URL(String(input)).pathname.endsWith("/items");
    if (blob) peakBlobs = Math.max(peakBlobs, ++activeBlobs);
    try {
      if (opts.delay) await new Promise(resolve => setTimeout(resolve, opts.delay));
      return await f.fn(input, init);
    } finally {
      if (blob) activeBlobs--;
    }
  };
  const c = ctxFor(dir, fetchFn);
  c.ctx.env.DPEK_ADO_CACHE = "0";
  c.ctx.env.DPEK_PARALLEL = opts.parallel ?? "15";
  const run = async (...args: string[]) => {
    const offset = f.calls.length;
    c.lines.length = 0;
    peakBlobs = 0;
    const code = await main(["review", "show", "--pr", "5", "--json", ...args], c.ctx);
    expect(code, c.errs.join("\n")).toBe(0);
    const out = JSON.parse(c.lines[0]);
    const requests = f.calls.slice(offset).map(call => {
      expect(call.method).toBe("GET");
      const url = new URL(call.url);
      return url.pathname.endsWith("/items") ? [url.searchParams.get("path"), url.searchParams.get("versionDescriptor.version")] : url.pathname.replace(/^.*\/_apis\//, "");
    });
    return { out, requests, peakBlobs };
  };
  return { run, setHead: (value: string) => (head = value) };
}

describe("review show shares immutable source text within one observation", () => {
  it.each([0, 20])("reads two diffs and multiple inline snippets without duplicate blob GETs (%s ms mock latency)", async delay => {
    const s = setup({ delay });
    const { out, requests } = await s.run();
    expect(out.changes.map((c: { diff: string }) => c.diff)).toEqual(expect.arrayContaining([expect.stringMatching(/\+ +2 new/)]));
    expect(out.threads.map((t: {code: {text: string}[]}) => t.code[1].text)).toEqual(["new", "new", "new"]);
    expect(requests.filter(Array.isArray)).toEqual([[FIRST, BASE], [FIRST, HEAD], [SECOND, BASE], [SECOND, HEAD]]);
  });

  it.each([["1", 1], ["15", 2]] as const)("bounds distinct source reads without a diff with DPEK_PARALLEL=%s", async (parallel, peak) => {
    const s = setup({ parallel, delay: 5 });
    const { out, requests, peakBlobs } = await s.run("--no-diff");
    expect(requests.filter(Array.isArray)).toEqual([[FIRST, HEAD], [SECOND, HEAD]]);
    expect(out.threads.map((t: { threadId: number }) => t.threadId)).toEqual([7, 8, 9]);
    expect(peakBlobs).toBe(peak);
  });

  it("keeps independent snippets when the diff is skipped or capped", async () => {
    const s = setup();
    const no = await s.run("--no-diff");
    expect(no.requests.filter(Array.isArray)).toEqual([[FIRST, HEAD], [SECOND, HEAD]]);
    expect(no.out.threads).toHaveLength(3);
    const capped = await s.run("--max-files", "1");
    expect(capped.requests.filter(Array.isArray)).toEqual([[FIRST, BASE], [FIRST, HEAD], [SECOND, HEAD]]);
    expect(capped.out.changes[1]).not.toHaveProperty("diff");
    expect(capped.out.threads[2].code[1].text).toBe("new");
  });

  it("a failed original blob read is retried for an independent inline snippet", async () => {
    const s = setup({fail:true});
    const { out, requests } = await s.run("--max-files", "1");
    expect(requests.filter(Array.isArray)).toEqual([[FIRST, BASE], [FIRST, HEAD], [FIRST, HEAD], [SECOND, HEAD]]);
    expect(out.changes[0]).not.toHaveProperty("diff");
    expect(out.threads[0].code[1].text).toBe("new");
  });

  it("does not share unresolved commit tokens or carry text across commands", async () => {
    const unspecified = setup({head:"not-a-sha"});
    expect((await unspecified.run("--max-files", "1")).requests.filter(Array.isArray)).toEqual([[FIRST, BASE], [FIRST, "not-a-sha"], [FIRST, "not-a-sha"], [SECOND, "not-a-sha"]]);
    const s = setup();
    await s.run("--no-diff");
    s.setHead(NEXT);
    const { out, requests } = await s.run("--max-files", "1");
    expect(out.threads[0].code[1].text).toBe("new revision");
    expect(requests.filter(Array.isArray)).toEqual([[FIRST, BASE], [FIRST, NEXT], [SECOND, NEXT]]);
  });

  it("does not reuse text beyond its bounded observation budget", async () => {
    const s = setup({ bigSource: true });
    const { out, requests } = await s.run("--max-files", "1", "--max-diff-lines", "1");
    expect(out.threads[0].code[1].text).toBe("new");
    expect(requests.filter(Array.isArray)).toEqual([[FIRST, BASE], [FIRST, HEAD], [FIRST, HEAD], [SECOND, HEAD]]);
  });

  it.each(["source", "base"] as const)("skips unversioned diffs when the %s commit is missing", async missing => {
    const s = setup({ missing });
    const { out, requests } = await s.run("--max-files", "1");
    expect(out.threads[0].code[1].text).toBe("new");
    expect(out.changes[0]).not.toHaveProperty("diff");
    expect(requests.filter(Array.isArray)).toEqual([[FIRST, HEAD], [SECOND, HEAD]]);
  });

  it.each([["1", 1], ["15", 2]] as const)("bounds per-file transport overlap with DPEK_PARALLEL=%s", async (parallel, peak) => {
    const s = setup({ parallel, delay: 5 });
    const { out, requests, peakBlobs } = await s.run();
    expect(out.threads[0].code[1].text).toBe("new");
    expect(requests.filter(Array.isArray)).toEqual([[FIRST, BASE], [FIRST, HEAD], [SECOND, BASE], [SECOND, HEAD]]);
    expect(peakBlobs).toBe(peak);
  });

  it("uses the normal throttling retry without dropping the concurrent source text", async () => {
    const s = setup({ throttle: true, delay: 10 });
    const { out, requests } = await s.run("--max-files", "1");
    expect(out.changes[0].diff).toMatch(/\+ +2 new/);
    expect(out.threads[0].code[1].text).toBe("new");
    const items = requests.filter(Array.isArray);
    expect(items).toHaveLength(4);
    expect(items.filter(([path, sha]) => path === FIRST && sha === BASE)).toHaveLength(2);
    expect(items.filter(([path, sha]) => path === FIRST && sha === HEAD)).toHaveLength(1);
    expect(items[3]).toEqual([SECOND, HEAD]);
  });
});
