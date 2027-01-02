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

it("attaches one approved detail and records the row after a prior interrupted write", async () => {
  const side = process.env.SIDE;
  expect(["base", "candidate"]).toContain(side);
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\npullRequest:\n  language: en\n");

  write(dir, "detail.md", "Exported 2 orders.");
  const content = "**Test: orders #1.55**\n\nExported 2 orders.";
  const candidate = side === "candidate";
  for (const delay of [0, 25, 100]) for (const command of ["detail-new", "detail-after-interruption"]) {
    const previous = command === "detail-after-interruption";
    const id = 55;
    const posted = !previous || !candidate;
    const target = posted && previous ? 32 : 31;
    const href = `${ADO_URL.split("/_git/")[0]}/_build/results?buildId=${id}`;
    const build = {
      id, buildNumber: `1.${id}`, status: "completed", result: "succeeded", definition: { name: "orders" },
      sourceBranch: source, sourceVersion: head, project, repository, _links: { web: { href } },
      startTime: "2026-11-18T10:00:00Z", finishTime: "2026-11-18T10:03:12Z",
    };
    for (let i = 0; i <= 3; i++) {
      const f = fakeFetch([
        { match: /\/pullrequests\/7\/threads\?/, respond: () => ({ body: { value: previous
          ? [{ id: 31, status: "closed", comments: [{ content }] }] : [] } }) },
        { method: "POST", match: /\/pullrequests\/7\/threads\?/, respond: () => ({ body: { id: target } }) },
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
      const code = await main([...argv, "--yes-comment", "--details-file", join(dir, "detail.md")], ctx);
      const ms = performance.now() - start;

      const calls = f.calls.length;
      expect(code, errs.join()).toBe(0);
      expect(active).toBe(0);
      expect(errs).toHaveLength(0);
      const posts = f.calls.filter(c=>c.method==="POST");
      expect(posts).toHaveLength(Number(posted));
      if(posted) expect(posts[0].body).toMatchObject({status: "closed", comments:[{content}]});
      expect(f.calls.filter(c=>c.method==="PATCH")).toHaveLength(1);
      expect(f.calls.at(-1)!.method).toBe("PATCH");
      expect(calls).toBe(candidate ? previous ? 7 : 9 : 6);
      const row = JSON.parse(lines.join(""));
      expect(row).toMatchObject({pr:7, evidence:{ result:"pass", commit:head, link:href, name:"orders #1.55"}});
      expect(row.evidence.details).toContain("discussionId=" + target);
      const desc = f.calls.at(-1)!.body.description;
      expect(desc).toContain("Export two orders");
      expect(desc).toContain("discussionId=" + target);
      expect(desc).toContain("dpek:at " + head.slice(0,10));
      const stable = JSON.stringify([row,desc]).replaceAll("discussionId=32","discussionId=31");
      const hash = createHash("sha256").update(stable).digest("hex");
      const bytes = Buffer.byteLength(lines.join("\n"));
      if (i) appendFileSync(process.env.RECORD!,JSON.stringify({delay,command,i,ms,hash,peak,bytes,calls})+"\n");
    }
  }
}, 160000);
