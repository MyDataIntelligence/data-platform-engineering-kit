import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { readSpecs, runDetached, startWatch } from "../src/lib/watch.js";
import { ctxFor, fakeFetch, makeRepo, sh } from "./helpers.js";

const local = "https://dev.azure.com/ferron-org/test-project/_build/results?buildId=77";
const remote = "https://dev.azure.com/ferron-org/other-project/_build/results?buildId=77";

function setup() {
  const { dir } = makeRepo();
  const f = fakeFetch([
    { match: /build\/builds\/77\?/, respond: c => ({ body: {
      id: 77,
      status: "completed",
      result: c.url.includes("/other-project/") ? "failed" : "succeeded",
      definition: { name: "Synthetic pipeline" },
    } }) },
    { match: /build\/builds\/77\/timeline/, respond: () => ({ body: { records: [] } }) },
  ]);
  const x = ctxFor(dir, f.fn);
  x.ctx.sleep = async () => {};
  return { dir, f, ...x };
}

describe("scoped foreground run links", () => {
  it.each(["77", local])("does not collapse a different project with the same run number (%s)", async own => {
    const s = setup();
    await main(["wait", "--run", own, "--run", remote, "--all", "--json"], s.ctx);
    const results = s.lines.map(l => JSON.parse(l));
    expect(results).toHaveLength(2);
    expect(results).toEqual(expect.arrayContaining([
      expect.objectContaining({ what: "run 77 (ferron-org/test-project)", failed: false }),
      expect.objectContaining({ what: "run 77 (ferron-org/other-project)", failed: true }),
    ]));
    expect(s.f.calls.filter(c => /\/builds\/77\?/.test(c.url))).toHaveLength(2);
  });

  it("deduplicates a local number and a link that identifies the same project", async () => {
    const s = setup();
    expect(await main(["wait", "--run", "77", "--run", local, "--json"], s.ctx)).toBe(0);
    expect(s.lines).toHaveLength(1);
    expect(s.f.calls.filter(c => /\/builds\/77\?/.test(c.url))).toHaveLength(1);
  });

  it("does not fall back to a green local run after cross-project access is denied", async () => {
    const s = setup();
    const denied = fakeFetch([{ match: /build\/builds\/77\?/, respond: () => ({ status: 403, body: { message: "Synthetic refusal" } }) }]);
    s.ctx.fetch = denied.fn;
    expect(await main(["wait", "--run", remote, "--json"], s.ctx)).toBe(1);
    expect(s.lines).toEqual([]);
    expect(s.errs.join("\n")).toMatch(/403|forbidden/i);
    expect(denied.calls).toHaveLength(1);
    expect(denied.calls[0].url).toContain("/other-project/");
  });

  it("uses the project from a Robot build link and retains numeric behavior", async () => {
    for (const [run, project, failed] of [[remote, "other-project", true], ["77", "test-project", false]] as const) {
      const s = setup();
      await main(["wait", "--robot", run, "--json"], s.ctx);
      expect(JSON.parse(s.lines[0]).failed).toBe(failed);
      expect(s.f.calls.filter(c => c.method === "GET" && /build\/builds/.test(c.url)).every(c => c.url.includes(`/${project}/`))).toBe(true);
    }
  });

  it.each([
    [remote + "&buildId=78"], ["https://example.invalid/_build/results?buildId=77"],
  ])("rejects a malformed run across an entire batch before making any calls (%s)", async invalid => {
    const s = setup();
    expect(await main(["wait", "--run", "77", "--robot", invalid], s.ctx)).toBe(1);
    expect(s.f.calls).toEqual([]);
  });

  it("does not turn a response with a different build ID into success", async () => {
    const s = setup();
    const wrong = fakeFetch([{ match: /build\/builds\/77\?/, respond: () => ({ body: {
      id: 78, status: "completed", result: "succeeded",
    } }) }]);
    s.ctx.fetch = wrong.fn;
    expect(await main(["wait", "--run", "77", "--json"], s.ctx)).toBe(1);
    expect(JSON.parse(s.lines[0])).toMatchObject({ done: false, error: expect.stringContaining("different build") });
  });
});

describe("scoped detached run links", () => {
  it.each(["--run", "--robot"])("rejects an outside-project address without auth or a detached spec (%s)", async option => {
    const s = setup();
    s.ctx.env = { ...s.ctx.env, DPEK_ADO_PAT: undefined };
    expect(await main(["watch", option, remote, "--json"], s.ctx)).toBe(1);
    expect(s.errs.join("\n")).toContain("another project");
    expect(s.f.calls).toEqual([]);
    expect(readSpecs(s.dir)).toEqual([]);
  });

  it("stops a scoped watch before reading a checkout whose origin changed", async () => {
    const s = setup();
    const out = JSON.parse(startWatch(s.ctx, { run: local, json: true }, () => process.pid));
    expect(readSpecs(s.dir)[0]).toMatchObject({ runProject: { org: "ferron-org", project: "test-project" } });
    sh(s.dir, ["remote", "set-url", "origin", "https://dev.azure.com/ferron-org/other-project/_git/test-repo"]);
    await runDetached(s.ctx, out.id);
    expect(s.f.calls).toEqual([]);
    expect(readSpecs(s.dir)).toEqual([]);
  });
});
