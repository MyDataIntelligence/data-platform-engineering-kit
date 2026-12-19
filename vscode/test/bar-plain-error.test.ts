import { describe, expect, it } from "vitest";
import { plainError } from "../src/bar/plainError";

describe("failures in plain words (persona 5)", () => {
  it("a missing source clone, local changes, sign-in, network: one sentence, no flag, no fatal:", () => {
    expect(plainError("fatal: not a git repository: C:/x/.git/worktrees/repo-c").text).toContain("source clone is not where it was");
    expect(plainError("orders-api: skipped - uncommitted changes in C:/x; Commit or stash them first, or add --mode worktree for a second worktree").text).toContain("not committed");
    expect(plainError("remote: TF401019: authentication failed").text).toContain("not signed in");
    expect(plainError("fatal: unable to access 'https://x/': Could not resolve host: x").text).toContain("no connection");
  });

  it("a number with 401 or 403 in it, or another TF code, is not a sign-in problem", () => {
    const notSignIn = [
      "dpek: Azure DevOps POST git/repositories/orders-api/pullrequests failed (409): TF401179: An active pull request for the source and target branch already exists.",
      "remote: TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch.\n ! [remote rejected] main -> main (TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch.)",
      "dpek: Azure DevOps POST git/pullrequests failed (400): TF401398: The pull request cannot be activated because the source and/or the target branch no longer exists",
      "dpek: branch 'feature/14037-orders' has no upstream yet",
      "dpek: nothing to commit in C:/work/worktrees/4031-export/orders-api",
      "dpek: story 4031 has no acceptance criteria yet",
      "dpek: pipeline run 240312 is still running",
    ];
    for (const raw of notSignIn) expect(plainError(raw).text, raw).not.toContain("not signed in");
    expect(plainError(notSignIn[0]).text).toBe("a pull request for this branch already exists; open that one instead of creating a new one");
    expect(plainError(notSignIn[1]).text).toBe("this branch only takes changes through a pull request; push your own branch and create a pull request");
    expect(plainError(notSignIn[3]).text).toBe("branch 'feature/14037-orders' has no upstream yet");
  });

  it("a real sign-in or permission failure still says sign in", () => {
    const signIn = [
      "dpek: Azure DevOps denied access (403): your account needs access to this repository",
      "dpek: Azure DevOps GET wit/workitems/7 failed (401)",
      "fatal: unable to access 'https://dev.azure.com/ferron-test/test-project/_git/orders-api/': The requested URL returned error: 403",
      "dpek: not signed in to Azure DevOps: run az login",
      "fatal: could not read Username for 'https://dev.azure.com': terminal prompts disabled",
      "HTTP 401 Unauthorized",
      "remote: TF401027: You need the Git 'GenericContribute' permission to perform this action.",
      "TF400813: The user is not authorized to access this resource.",
    ];
    for (const raw of signIn) expect(plainError(raw).text, raw).toMatch(/^you are not signed in/);
  });

  it("an unknown failure: the first line without dpek:/fatal: and without flags; the original text stays for Show Details", () => {
    const e = plainError("dpek: the branch frobnicates with --mode worktree today\nsecond line");
    expect(e.text).toBe("the branch frobnicates with today");
    expect(e.details).toContain("second line");
    expect(plainError("").text).toBe("something went wrong");
  });
});
