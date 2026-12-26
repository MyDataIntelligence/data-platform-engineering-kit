import { expect, it } from "vitest";
import { repoClient } from "../src/lib/context.js";
import { commitsBetween } from "../src/lib/sinceGreen.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const head = "b".repeat(40);
const before = "a".repeat(40);
const older = "c".repeat(40);

function world(first?: "denied" | "capped") {
  let reads = 0;
  const f = fakeFetch([
    { match: /\/commits\?/, respond: () => ({ body: { value: [{ commitId: head, comment: "Retain the rule" }] } }) },
    { match: /\/commits\/[a-f0-9]+\/changes\?/, respond: (call) => {
      reads++;
      if (reads === 1 && first === "denied") return { status: 403 };
      if (reads === 1 && first === "capped") return { body: { changes: Array(500).fill({ item: { path: "/report.sql" } }) } };
      // The second repository does not grant access to this commit, even though its hash is known.
      if (call.url.includes("/other-id/")) return { status: 403 };
      return { body: { changes: [{ item: { path: "/retention.sql" } }] } };
    } },
  ]);
  const { ctx } = ctxFor(makeRepo().dir, f.fn);
  ctx.env.DPEK_ADO_CACHE = "0";
  const { client } = repoClient(ctx);
  return { client, f, files: () => reads };
}

it("shares only the file list of the exact repo and immutable commit across overlapping comparisons", async () => {
  const { client, f, files } = world();
  const observed = new Map<string, string[]>();

  const direct = await commitsBetween(client, before, head, "own-id", observed);
  const proof = await commitsBetween(client, older, head, "own-id", observed);
  const other = await commitsBetween(client, older, head, "other-id", observed);

  expect(direct.commits[0].paths).toEqual(["retention.sql"]);
  expect(proof).toEqual(direct);
  expect(other.commits[0].paths).toEqual([]);
  expect(f.calls.filter(call => call.url.includes("/commits?"))).toHaveLength(3);
  expect(files()).toBe(2);

  // The next report brings a fresh observation, without process-level caching.
  await commitsBetween(client, before, head, "own-id", new Map());
  expect(files()).toBe(3);
});

it.each(["denied", "capped"] as const)("retries unavailable or capped files in the next comparison (%s)", async (first) => {
  const { client, files } = world(first);
  const observed = new Map<string, string[]>();

  const unavailable = await commitsBetween(client, before, head, "own-id", observed);
  const proof = await commitsBetween(client, older, head, "own-id", observed);
  expect(unavailable.commits[0].paths).toHaveLength(first === "denied" ? 0 : 500);
  expect(proof.commits[0].paths).toEqual(["retention.sql"]);
  expect(files()).toBe(2);
});
