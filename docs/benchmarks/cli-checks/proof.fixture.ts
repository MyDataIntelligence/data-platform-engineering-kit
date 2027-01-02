import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ADO_URL, ctxFor, fakeFetch, makeRepo, write } from "./helpers.js";

const source = "refs/heads/feature/12-export";
const head = "2".repeat(40);
const project = { id: "22222222-2222-2222-2222-222222222222", name: "test-project" };
const repository = { id: "11111111-1111-1111-1111-111111111111", name: "test-repo", project };
const pr = {
  pullRequestId: 7, status: "active", title: "Export orders", repository,
  sourceRefName: source, targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: head },
  description: "## Summary\n\nExport orders to a single file.\n\n## Tests\n\nNot run yet.\n",
};
const argv = ["pr", "tests", "add", "--pr", "7", "--from-run", "55", "--checked", "Export two orders",
  "--expected", "2 rows", "--actual", "2 rows", "--json"];

it("checks which build produced green evidence before updating the PR", async () => {
  const side = process.env.SIDE;
  expect(["base", "candidate"]).toContain(side);
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\npullRequest:\n  language: en\n");

  for (const delay of [0, 25, 100]) for (const command of ["proof-current-run", "proof-conflicting-build-id"]) {
    // Both sides request run 55. In the second case the server returns a different completed build.
    const conflict = command === "proof-conflicting-build-id";
    const id = conflict ? 56 : 55;
    const href = `${ADO_URL.split("/_git/")[0]}/_build/results?buildId=${id}`;
    const build = {
      id, buildNumber: `1.${id}`, status: "completed", result: "succeeded", definition: { name: "orders" },
      sourceBranch: source, sourceVersion: head, project, repository, _links: { web: { href } },
      startTime: "2026-11-18T10:00:00Z", finishTime: "2026-11-18T10:03:12Z",
    };
    for (let i = 0; i <= 3; i++) {
      const f = fakeFetch([
        { match: /\/pullrequests\/7\?/, respond: () => ({ body: pr }) },
        { match: /\/build\/builds\/55\?/, respond: () => ({ body: build }) },
        { match: /\/test\/runs\?/, respond: () => ({ body: { value: [{ totalTests: 12, passedTests: 12 }] } }) },
        { match: /\/refs\?/, respond: () => ({ body: { value: [
          { name: source + "-archive", objectId: "1".repeat(40) }, { name: source, objectId: head },
        ] } }) },
        { method: "PATCH", match: /\/pullrequests\/7\?/, respond: call => ({ body: { ...pr, ...call.body } }) },
      ]);
      let active = 0, peak = 0;
      const { ctx, lines, errs } = ctxFor(dir, async (input, init) => {
        peak = Math.max(peak, ++active);
        try {
          if (delay) await new Promise(resolve => setTimeout(resolve, delay));
          return await f.fn(input, init);
        } finally { active--; }
      });
      ctx.env.DPEK_ADO_CACHE = "0";
      ctx.env.DPEK_REPEAT_FILE = join(ctx.env.DPEK_HOME!, "repeat.json");
      const start = performance.now();
      const code = await main(argv, ctx);
      const ms = performance.now() - start;

      const calls = f.calls.length;
      const rejected = side === "candidate" && conflict;
      const verifyRef = side === "candidate" && !conflict;
      const detail = "GET git/repositories/test-repo/pullrequests/7";
      const common = [detail, "GET build/builds/55"];
      const actions = f.calls.map(c => c.method + " " + new URL(c.url).pathname.split("/_apis/")[1]);
      expect(actions).toEqual(rejected ? common : [
        ...common, "GET test/runs", detail, ...(verifyRef ? ["GET git/repositories/test-repo/refs"] : []),
        "PATCH git/repositories/test-repo/pullrequests/7",
      ]);
      expect(calls).toBe(rejected ? 2 : verifyRef ? 6 : 5);
      if (rejected) {
        expect(code).toBe(1);
        expect(lines).toHaveLength(0);
        expect(errs.join("\n")).toContain("did not return run 55: nothing recorded");
      } else {
        expect(code).toBe(0);
        expect(errs).toHaveLength(0);
        expect(lines).toHaveLength(1);
        expect(new URL(f.calls[2].url).searchParams.get("buildUri")).toBe("vstfs:///Build/Build/55");
        if (verifyRef) expect(new URL(f.calls[4].url).searchParams.get("filter")).toBe(source.slice(5));
        expect(JSON.parse(lines[0])).toMatchObject({
          pr: 7, section: "Tests", replaced: false,
          evidence: { name: `orders #1.${id}`, result: "pass", detail: "12/12 tests", durationMs: 192000,
            checked: "Export two orders", expected: "2 rows", actual: "2 rows", link: href, commit: head },
        });
        const patch = f.calls.at(-1)!.body;
        expect(Object.keys(patch)).toEqual(["description"]);
        expect(patch.description).toContain("Export orders to a single file.");
        expect(patch.description).toContain(`✅ integration test (run ${id})`);
        expect(patch.description).toContain(`| Export two orders | ✅ 2 rows | [Run ${id}](${href})<!-- dpek:at ${head.slice(0, 10)} -->`);
        expect(patch.description.match(/dpek:at /g)).toHaveLength(1);
      }

      // Rejection intentionally has no shared output. Compare the two requests up to that decision.
      const reads = f.calls.filter(c => c.method === "GET" && !c.url.includes("/refs?")).map(c => c.url);
      const stable = conflict ? reads.slice(0, 2) : [reads, lines, f.calls.at(-1)!.body.description];
      const hash = createHash("sha256").update(JSON.stringify(stable)).digest("hex");
      const bytes = Buffer.byteLength([...lines, ...errs].join("\n"));
      if (i) appendFileSync(process.env.RECORD!, JSON.stringify({ delay, command, i, ms, hash, peak, bytes, calls }) + "\n");
    }
  }
}, 120000);
