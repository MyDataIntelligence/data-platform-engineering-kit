// The same source ref exists in every fixture repository. A project build page
// also includes a fourth run to exercise the CLI's response-side ownership check.
import { BRANCH } from "./fixture.mjs";

export const SET_CASE = "pr-set";
export const SET_REPOS = ["test-repo", "test-repo-audit", "test-repo-web"];
export const SET_CHECKS = ["green", "red", "running"];
const PROJECT = { id: "00000000-0000-0000-0000-000000000001", name: "test-project" };
const API = "/ferron-test/test-project/_apis/";
const SOURCE = "refs/heads/" + BRANCH;
const TARGET = "refs/heads/main";
const idOf = n => "00000000-0000-0000-0000-" + String(n).padStart(12, "0");
const value = rows => ({ count: rows.length, value: rows });
const ok = (route, body) => ({ route, status: 200, body });
const repository = i => ({ id: idOf(10 + i), name: SET_REPOS[i], project: PROJECT, defaultBranch: TARGET });
const greenRepo = SET_REPOS[SET_CHECKS.indexOf("green")];

export function dispatchSet(state, method, input, body, readHead) {
  const url = new URL(input);
  const path = decodeURIComponent(url.pathname);
  if (url.origin !== "https://dev.azure.com" || url.username || url.password || url.hash || !path.startsWith(API))
    throw new Error("offline set fixture: foreign host or project");
  const route = path.slice(API.length);
  // A green summary needs the actual branch tip and policies, even if the
  // build and the last PR snapshot still agree with each other.
  if (route === "policy/evaluations" && method === "GET") {
    const ids = url.searchParams.getAll("artifactId");
    const pr = state.prs.find(p => p.repository.name === greenRepo);
    if (!pr || ids.length !== 1 || ids[0] !== `vstfs:///CodeReview/CodeReviewId/${PROJECT.id}/${pr.pullRequestId}`)
      throw new Error("offline set fixture: unknown PR policy artifact");
    return ok("policies", value([]));
  }
  const refs = /^git\/repositories\/([^/]+)\/refs$/.exec(route);
  if (refs && method === "GET") {
    const filters = url.searchParams.getAll("filter");
    if (refs[1] !== greenRepo || !state.setBares[greenRepo] || filters.length !== 1 || filters[0] !== "heads/" + BRANCH)
      throw new Error("offline set fixture: unknown repository or ref");
    const objectId = readHead("heads/" + BRANCH, state.setBares[greenRepo]);
    return ok("source-ref", value([{ name: SOURCE, objectId }]));
  }
  if (route === "build/builds" && method === "GET") {
    const branch = url.searchParams.get("branchName");
    if (state.prs.some(pr => branch === `refs/pull/${pr.pullRequestId}/merge`)) return ok("merge-builds", value([]));
    if (branch !== SOURCE) throw new Error("offline set fixture: unknown build branch");
    const scoped = url.searchParams.get("repositoryId");
    if (scoped && !SET_REPOS.some((_, i) => repository(i).id === scoped))
      throw new Error("offline set fixture: unknown repository filter");
    const builds = state.prs.map(pr => {
      const i = SET_REPOS.indexOf(pr.repository.name);
      return {
        id: 100 + i, definition: { id: 1, name: pr.repository.name + " CI" },
        repository: pr.repository, sourceBranch: SOURCE, sourceVersion: pr.lastMergeSourceCommit.commitId,
        status: i === 2 ? "inProgress" : "completed", ...(i === 2 ? {} : { result: i === 0 ? "succeeded" : "failed" }),
      };
    });
    const other = { id: 199, definition: { id: 1, name: "Unrelated CI" }, repository: { id: idOf(99), name: "test-repo-other" },
      sourceBranch: SOURCE, sourceVersion: "9".repeat(40), status: "completed", result: "succeeded" };
    // Deliberately return unscoped rows even for a scoped request.
    return ok("source-builds", value([other, ...builds]));
  }
  const match = /^git\/repositories\/([^/]+)(?:\/pullrequests(?:\/(\d+)(?:\/(properties|threads))?)?)?$/i.exec(route);
  const i = SET_REPOS.indexOf(match?.[1]);
  if (i < 0) throw new Error("offline set fixture: unknown route");
  const repo = repository(i);
  if (route === "git/repositories/" + repo.name && method === "GET") return ok("repository", repo);
  const pr = state.prs.find(p => p.repository.id === repo.id);
  if (!match[2] && method === "GET") {
    const source = url.searchParams.get("searchCriteria.sourceRefName");
    const status = url.searchParams.get("searchCriteria.status");
    if (source !== SOURCE || !["all", "active"].includes(status)) throw new Error("offline set fixture: wrong PR-list filter");
    return ok("pr-list", value(pr ? [pr] : []));
  }
  if (!match[2] && method === "POST") {
    if (pr || body?.sourceRefName !== SOURCE || body.targetRefName !== TARGET || body.isDraft !== true ||
        typeof body.title !== "string" || typeof body.description !== "string")
      throw new Error("offline set fixture: invalid or duplicate draft");
    const source = readHead("heads/" + BRANCH, state.setBares[repo.name]);
    const target = readHead("heads/main", state.setBares[repo.name]);
    if (source === target) throw new Error("offline set fixture: unchanged branch");
    const created = { ...body, pullRequestId: 42 + i, repository: repo, status: "active", reviewers: [],
      lastMergeSourceCommit: { commitId: source }, lastMergeTargetCommit: { commitId: target } };
    state.prs.push(created);
    state.original[repo.name] = body.description;
    return ok("pr-create", created);
  }
  if (!pr || +match[2] !== pr.pullRequestId) throw new Error("offline set fixture: wrong PR");
  if (match[3] === "threads" && method === "GET") return ok("threads", value([]));
  if (match[3] === "properties" && method === "PATCH" && Array.isArray(body) &&
      body.length > 0 && body.every(p => p.op === "add" && ["/dpek.title", "/dpek.titleNote"].includes(p.path)))
    return ok("properties", {});
  if (!match[3] && method === "GET") return ok("pr", pr);
  if (!match[3] && method === "PATCH" && Object.keys(body ?? {}).length === 1 && typeof body.description === "string") {
    pr.description = body.description;
    return ok("pr-patch", pr);
  }
  throw new Error("offline set fixture: unexpected operation");
}
