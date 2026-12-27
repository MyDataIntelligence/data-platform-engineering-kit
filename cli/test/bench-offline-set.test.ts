import { describe, expect, it, vi } from "vitest";
import { BRANCH } from "../scripts/bench-offline/fixture.mjs";
import { dispatchSet, SET_REPOS } from "../scripts/bench-offline/set-fixture.mjs";

const api = "https://dev.azure.com/ferron-test/test-project/_apis/";
const branch = "heads/" + BRANCH;
const filter = encodeURIComponent(branch);

function setup() {
  const name = SET_REPOS[0];
  const bare = "first-bare";
  const setBares = { [name]: bare, [SET_REPOS[1]]: "second-bare" };
  const state = { setBares, original: {}, prs: [] };
  const readHead = vi.fn((ref: string) => ref === branch ? "a".repeat(40) : "b".repeat(40));
  const call = (path: string, method = "GET", data?: object) => dispatchSet(state, method, api + path, data, readHead);
  const repo = "git/repositories/" + name;
  const { body: pr } = call(repo + "/pullrequests", "POST", {
    title: "Test", description: "Proof", isDraft: true, sourceRefName: "refs/" + branch, targetRefName: "refs/heads/main",
  });
  call("git/repositories/" + SET_REPOS[1] + "/pullrequests", "POST", {
    title: "Also valid", description: "Proof", isDraft: true, sourceRefName: "refs/" + branch, targetRefName: "refs/heads/main",
  });
  const artifact = `vstfs:///CodeReview/CodeReviewId/${pr.repository.project.id}/${pr.pullRequestId}`;
  readHead.mockClear();
  return { call, readHead, repo, bare, artifact };
}

describe("offline pr-set benchmark", () => {
  it("reads the current ref from the right bare repository even when the PR is behind", () => {
    const { call, readHead, repo, bare } = setup();
    const moved = "c".repeat(40);
    readHead.mockReturnValueOnce(moved);
    expect(call(repo + "/refs?filter=" + filter)).toMatchObject({
      route: "source-ref", body: { count: 1, value: [{ name: "refs/" + branch, objectId: moved }] },
    });
    expect(readHead.mock.calls).toEqual([[branch, bare]]);
  });

  it("never passes foreign or ambiguous filters to the local ref reader", () => {
    const { call, readHead, repo } = setup();
    for (const path of [repo + "/refs", repo + "/refs?filter=heads/main", repo + "/refs?filter=" + filter + "&filter=heads/main",
      repo + "/refs?filter=" + filter + "%2F..", "git/repositories/other/refs?filter=" + filter,
      "git/repositories/" + SET_REPOS[1] + "/refs?filter=" + filter]) {
      expect(() => call(path)).toThrow();
    }
    expect(() => call(repo + "/refs?filter=" + filter, "PATCH")).toThrow();
    expect(readHead).not.toHaveBeenCalled();
  });

  it("only evaluates policies for the matching green draft in the specified project", () => {
    const { call, artifact } = setup();
    const policy = "policy/evaluations?artifactId=";
    const path = policy + encodeURIComponent(artifact);
    expect(call(path)).toMatchObject({ route: "policies", body: { count: 0, value: [] } });
    for (const bad of [policy, policy + artifact.replace(/\d+$/, "43"), policy + artifact.replace(/\d+$/, "99"),
      policy + artifact.replace("0000", "1111"), path + "&artifactId=other"])
      expect(() => call(bad)).toThrow();
    expect(() => call(path, "PATCH")).toThrow();
  });
});
