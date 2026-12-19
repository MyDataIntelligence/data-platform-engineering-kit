import { describe, expect, it } from "vitest";
import { appendJournal } from "../src/lib/journal.js";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh } from "./helpers.js";

// Signed out (no PAT, no az, no git credential): the journal of this clone still knows what was done for story 501.
function signedOutWorld(signedIn = false) {
  const { dir } = makeRepo();
  sh(dir, ["checkout", "-q", "-b", "feature/501-export"]);
  appendJournal(dir, "commit", ["--type", "feat", "--subject", "export the orders"], true, ["committed 1a2b3c4 on feature/501-export: feat: export the orders (AB#501)"], "", Date.parse("2026-12-01T10:00:00Z"));
  const run = async (args: string[]) => {
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    if (!signedIn) ctx.env.DPEK_ADO_PAT = "";
    const code = await main(args, ctx, commands);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  return run;
}

describe("story recall and story search give the local facts when Azure DevOps cannot be read", () => {
  it("story recall: the reason on the first line, then the journal of this machine", async () => {
    const r = await signedOutWorld()(["story", "recall", "--id", "501"]);
    expect(r.code, r.err).toBe(0);
    const [first] = r.out.split("\n");
    expect(first).toBe("Story 501 (title and pull requests not read: not signed in to Azure DevOps: run 'az login' or set DPEK_ADO_PAT)");
    expect(r.out).toContain("commit --type feat --subject export the orders -> committed 1a2b3c4");
    expect(r.out).not.toContain("No linked pull requests");
  });

  it("story recall: a story this machine knows nothing of gives the failed read itself (exit 1), not an empty answer", async () => {
    const r = await signedOutWorld()(["story", "recall", "--id", "777"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("not signed in to Azure DevOps");
    expect(r.out).toBe("");
  });

  it("story recall: a work item Azure DevOps does not have (a wrong or deleted id) is an error, also with the journal", async () => {
    const r = await signedOutWorld(true)(["story", "recall", "--id", "501"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("(404)");
    expect(r.out).toBe("");
  });

  it("story search: the titles were not searched, the journal lines were", async () => {
    const r = await signedOutWorld()(["story", "search", "orders"]);
    expect(r.code, r.err).toBe(0);
    expect(r.out.split("\n")[0]).toBe("Story titles not searched (not signed in to Azure DevOps: run 'az login' or set DPEK_ADO_PAT)");
    expect(r.out).toContain("Journal lines on this machine:");
    expect(r.out).toContain("commit --type feat --subject export the orders");
  });
});
