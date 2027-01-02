import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { candidate, check, get } from "./measure.js";
import { ADO_URL, ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

const project = { id: "22222222-2222-2222-2222-222222222222", name: "test-project" };
const repository = { id: "11111111-1111-1111-1111-111111111111", name: "test-repo", project };
const pr = { pullRequestId: 7, title: "Export orders", status: "active", repository };
const repo = new URL(ADO_URL).pathname.replace("/_git/", "/_apis/git/repositories/");
const detail = repo + "/pullrequests/7";
const stale = "1".repeat(40);
const refs = (source: string, head: string) => get(/\/refs\?/, { value: [
  { name: source + "-archive", objectId: stale }, { name: source, objectId: head },
] });

it.each([
  { command: "src-known-iteration", missing: false },
  { command: "src-missing-iteration", missing: true },
])("$command", async ({ command, missing }) => {
  const { dir } = makeRepo();
  const head = sh(dir, ["rev-parse", "HEAD"]);
  const source = "refs/heads/feature/export";
  const live = missing && candidate;
  const file = "tests/test_orders.py";
  write(dir, file, "from app import orders\n");
  const routes = [
    get(/\/pullrequests\/7\?/, { ...pr, sourceRefName: source, targetRefName: "refs/heads/main",
      lastMergeSourceCommit: { commitId: stale } }),
    get(/\/pullrequests\/7\/iterations\?/, { value: [
      { id: 5, sourceRefCommit: missing ? undefined : { commitId: head } },
      { id: 4, sourceRefCommit: { commitId: stale } },
    ] }),
    get(/\/iterations\/5\/changes\?/, { changeEntries: [
      { changeType: "edit", item: { path: "/app/orders.py" } }, { changeType: "add", item: { path: "/" + file } },
    ] }),
    refs(source, head),
  ];
  await check(command, dir, routes, ["pr", "changes", "--pr", "7", "--tests", "--json"], (out, urls, peak) => {
    const requests = urls.map(url => new URL(url));
    const changes = detail + "/iterations/5/changes";
    expect(requests.map(r => r.pathname).sort()).toEqual([detail, detail + "/iterations", changes, ...(live ? [repo + "/refs"] : [])].sort());
    expect(requests.find(r => r.pathname === changes)!.searchParams.get("$skip")).toBe("0");
    if (live) expect(requests.find(r => r.pathname === repo + "/refs")!.searchParams.get("filter")).toBe("heads/feature/export");
    expect(peak).toBe(2);
    const result = JSON.parse(out);
    expect(result).toEqual({
      id: 7, source: "feature/export", target: "main", iteration: 5, ...(missing ? { lastMergeSource: stale } : {}),
      head: missing ? null : head, checkout: head, checkoutMatchesHead: missing ? null : true,
      ...(live ? { checkoutMatchesSource: true } : {}), changed: 2,
      tests: [{ file, reason: "changed test", for: ["app/orders.py", file] }],
      unknown: missing ? ["PR head or checkout unknown. Verify the revision before testing."] : [],
      note: "Local suggestions only. Check uncommitted edits and test scope before running anything.",
    });
    // The local commit varies between synthetic worlds. Only the missing-head case adds a live comparison.
    const { checkoutMatchesSource, ...common } = result;
    return [urls.filter(url => !url.includes("/refs?")), JSON.stringify(common).replaceAll(head, "<checkout>")];
  });
}, 120000);

// Each run starts with the same unedited description so both versions must perform the same single PATCH.
it("src-tested-commit", async () => {
  const command = "src-tested-commit";
  expect(["base", "candidate"]).toContain(process.env.SIDE);
  const { dir } = makeRepo();
  const head = sh(dir, ["rev-parse", "HEAD"]);
  const source = sh(dir, ["symbolic-ref", "HEAD"]);
  const before = { ...pr, sourceRefName: source, targetRefName: "refs/heads/release",
    lastMergeSourceCommit: { commitId: head }, description: "## Summary\n\nExport orders.\n\n## Tests\n\nPrior result.\n" };
  const proof = tmp(), observation = "Order 17: received order_id=17.";
  write(proof, "proof.md", observation);
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\npullRequest:\n  language: en\n");
  const argv = ["pr", "update", "--pr", "7", "--evidence-file", join(proof, "proof.md"), "--json",
    ...(candidate ? ["--tested-commit", head] : ["--verify-head"])];
  for (const delay of [0, 25, 100]) {
    const f = fakeFetch([
      get(/\/pullrequests\/7\?/, before), refs(source, head),
      { method: "PATCH", match: /\/pullrequests\/7\?/, respond: call => ({ body: { ...before, ...call.body } }) },
    ]);
    let active = 0, peak = 0;
    const { ctx, lines, errs } = ctxFor(dir, async (...args) => {
      peak = Math.max(peak, ++active);
      try {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        return await f.fn(...args);
      } finally { active--; }
    });
    ctx.env.HOME = ctx.env.USERPROFILE = ctx.env.DPEK_HOME;
    ctx.env.DPEK_ADO_CACHE = "0";
    ctx.env.DPEK_PARALLEL = "15";
    ctx.now = () => Date.parse("2026-12-29T02:15:00Z");
    for (let i = 0; i < 4; i++) {
      f.calls.length = lines.length = errs.length = peak = 0;
      const start = performance.now();
      const code = await main(argv, ctx);
      const ms = performance.now() - start;
      expect(code, errs.join("\n")).toBe(0);
      expect(errs).toEqual([]);
      expect(active).toBe(0);
      expect(peak).toBe(1);
      expect(f.calls.map(c => c.method + " " + new URL(c.url).pathname)).toEqual([
        "GET " + detail, "GET " + repo + "/refs", "GET " + detail, "PATCH " + detail,
      ]);
      expect(new URL(f.calls[1].url).searchParams.get("filter")).toBe(source.slice(5));
      const patch = f.calls[3].body;
      expect(patch).toEqual({ description: before.description + "\n" + observation + "\n" });
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toEqual({ id: 7, url: ADO_URL + "/pullrequest/7", changed: ["section Tests"], verifiedHead: head });
      const stable = [f.calls.map(c => [c.method, c.url]), patch, lines[0].replace(head, "<checkout>"), errs];
      const hash = createHash("sha256").update(JSON.stringify(stable)).digest("hex");
      const row = { delay, command, i, ms, hash, peak, bytes: Buffer.byteLength(lines[0]), calls: f.calls.length };
      if (i) appendFileSync(process.env.RECORD!, JSON.stringify(row) + "\n");
    }
  }
}, 120000);
