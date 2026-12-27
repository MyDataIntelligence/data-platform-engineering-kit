import { describe, expect, it } from "vitest";
import { main, commands } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const BRANCH = "feature/77-export";
const SOURCE = "refs/heads/" + BRANCH;
const WORK_ITEM = /wit\/workitems\/77\?/i;
const args = ["commit", "--pr", "--target", "main", "--type", "fix", "--subject", "Preserve empty export rows"];
const TEAM = "language: en\npullRequest:\n  draftUntilCriteriaProven: true\n  tldr: false\n";

function remoteMode(change: "unchanged" | "new-criterion" | "access-denied") {
  const { dir, bare } = makeRepo();
  sh(dir, ["switch", "-c", BRANCH]);
  write(dir, ".agents/skills/_shared/references/team.yaml", TEAM);
  write(dir, ".azuredevops/pull_request_template.md", "## Summary\n\n## Tests\n");
  write(dir, "README.md", "Keep empty rows in the exported report.\n");
  const remoteRef = (ref: string) => sh(bare, ["for-each-ref", "--format=%(objectname)", ref]);
  const originalMain = remoteRef("refs/heads/main");
  const workItemReads: ("before-push" | "after-push")[] = [];
  let readyCreates = 0;
  const f = fakeFetch([
    { match: WORK_ITEM, respond: () => {
      // The synthetic work item changes only after the new commit reaches
      // the actual file-only remote. A preliminary read cannot see it.
      const pushed = !!remoteRef(SOURCE);
      workItemReads.push(pushed ? "after-push" : "before-push");
      if (pushed && change === "access-denied") return { status: 403, body: { message: "Synthetic work item access revoked" } };
      return { body: { id: 77, rev: pushed && change === "new-criterion" ? 2 : 1,
        fields: { "System.Title": "Export per day", "System.WorkItemType": "User Story", "System.State": "Active",
          "Microsoft.VSTS.Common.AcceptanceCriteria": pushed && change === "new-criterion"
            ? "<ol><li>Verify the exported totals against the source rows</li></ol>" : "" }, relations: [] } };
    } },
    { match: /pullrequests\?.*searchCriteria/i, respond: () => ({ body: { value: [] } }) },
    { method: "POST", match: /pullrequests\?/i, respond: call => {
      if (call.body.isDraft === false) readyCreates++;
      return { body: { pullRequestId: 42, isDraft: call.body.isDraft } };
    } },
    { match: /pullrequests\/42\/workitems\?/i, respond: () => ({ body: { value: [{ id: "77" }] } }) },
    { method: "PATCH", match: /pullrequests\/42\/properties\?/i, respond: () => ({ body: {} }) },
  ]);
  const { ctx, errs } = ctxFor(dir, f.fn);
  return async () => {
    const exit = await main(args, ctx, commands);
    return {
      exit, errors: errs.join("\n"), workItemReads, readyCreates,
      writes: f.calls.filter(c => c.method !== "GET").map(c => c.method),
      pushedLocalCommit: remoteRef(SOURCE) === sh(dir, ["rev-parse", "HEAD"]),
      mainUnchanged: remoteRef("refs/heads/main") === originalMain,
    };
  };
}

describe("commit --pr verifies the story after pushing the prepared commit", () => {
  it("publishes when no new criterion or access problem appears", async () => {
    const actual = await remoteMode("unchanged")();
    expect(actual, actual.errors).toMatchObject({
      exit: 0, readyCreates: 1, pushedLocalCommit: true, mainUnchanged: true,
    });
    expect(actual.workItemReads[0]).toBe("before-push");
  });

  it.each([
    { change: "new-criterion", exit: 5, diagnostic: /acceptance criteria|proven/i },
    { change: "access-denied", exit: 1, diagnostic: /could not verify the acceptance criteria/i },
  ] as const)("leaves the pushed commit and refuses PR publication for $change", async ({ change, exit, diagnostic }) => {
    const actual = await remoteMode(change)();
    expect(actual).toMatchObject({
      exit, workItemReads: expect.arrayContaining(["before-push", "after-push"]),
      readyCreates: 0, writes: [],
      pushedLocalCommit: true, mainUnchanged: true,
    });
    expect(actual.errors).toMatch(diagnostic);
  });
});
