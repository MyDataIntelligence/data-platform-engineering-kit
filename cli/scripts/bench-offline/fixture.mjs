// Synthetic Azure DevOps state. No server, no credential lookup, no fallback.
export const ADO_URL = "https://dev.azure.com/ferron-test/test-project/_git/test-repo";
export const BRANCH = "feature/invoice-export";
export const TITLE = "Quote invoice identifiers";
export const SUMMARY = "Invoice identifiers with a comma or quote are exported without losing the amount.";
export const TEMPLATE = "## Summary\n\n## Tests\n";
export const EXISTING = "## Summary\n\n" + SUMMARY + "\n\n## Tests\n\nFirst check passed.\n\n## Notes\n\nRetain this note verbatim.\n";
export const EXISTING_TITLE = SUMMARY.slice(0, -1);
export const PROOF = 'Observed CSV output for INV,27 and 125.50:\n\n```csv\ninvoice_id,amount\n"INV,27",125.50\n```\n\nThe invoice identifier is quoted and the amount is unchanged.';
export const PROOF_TWO = PROOF + "\n\nThe second check passed as well.";
export const EXPECTED_CSV = 'invoice_id,amount\n"INV,27",125.50\n';

const REPO = { id: "repo-guid", name: "test-repo", defaultBranch: "refs/heads/main", project: { id: "project-guid", name: "test-project" } };
const PR = { pullRequestId: 42, status: "active", isDraft: true, sourceRefName: "refs/heads/" + BRANCH, targetRefName: "refs/heads/main", title: EXISTING_TITLE, description: EXISTING, repository: REPO, createdBy: { displayName: "Example author" }, reviewers: [], mergeStatus: "succeeded", workItemRefs: [] };

export const LOST_CASES = ["lost-pr", "lost-pr-wrong-head"];
export const OLD_MERGE = "4".repeat(40);
export const CURRENT_MERGE = "3".repeat(40);
export const LATE_REVIEW = "Keep the amount unchanged when escaping an invoice identifier.";
const reviewThread = (id, content) => ({ id, status: "active", comments: [{ id: 1, content, author: { displayName: "Example reviewer" } }] });

export function initialState(mode, heads = {}) {
  const hasPr = ["scoped", "properties", "property-repair", "explain", "wait-review", "hook-watch"].includes(mode);
  const pr = structuredClone(PR);
  if (mode === "explain") {
    pr.workItemRefs = [{ id: "1234" }];
    pr.lastMergeCommit = { commitId: CURRENT_MERGE };
  }
  if (mode === "wait-review" || mode === "hook-watch") Object.assign(pr, {
    isDraft: false,
    lastMergeSourceCommit: { commitId: heads.current },
    lastMergeTargetCommit: { commitId: heads.main },
    lastMergeCommit: { commitId: CURRENT_MERGE },
  });
  if (mode === "hook-watch") pr.description =
    "<!-- dpek:tldr -->\n> **TL;DR** Previous verification.\n> ✅ pipeline green\n\n" + EXISTING;
  return {
    ...(mode === "hook-watch" ? { hookWatch: true } : {}),
    ...(LOST_CASES.includes(mode) ? { lost: { mode, previousHead: heads.previous } } : {}),
    ...(mode === "wait-review" ? { monitor: { reads: 0, oldHead: heads.previous } } : {}),
    prs: hasPr ? [pr] : [],
    properties: hasPr && mode !== "property-repair" ? { "dpek.title": EXISTING_TITLE } : {},
    threads: mode === "explain" ? [{ id: 1, status: "active", comments: [{ id: 1, content: "Check quoting." }] }] : mode === "wait-review" ? [reviewThread(1, "Earlier review note.")] : [],
  };
}

function value(rows) { return { count: rows.length, value: rows }; }

/** Return only an exact allowed response, or throw. The driver treats every unknown route as a failed benchmark. */
export function dispatch(state, method, input, body, readHead) {
  const u = new URL(input);
  if (u.origin !== "https://dev.azure.com" || u.username || u.password || u.hash) throw new Error("offline fixture: foreign host");
  const path = decodeURIComponent(u.pathname).toLowerCase();
  const repo = "/ferron-test/test-project/_apis/git/repositories/test-repo";
  const knownPr = repo + "/pullrequests";
  const prPath = knownPr + "/42";
  const read = method === "GET";
  if ((path === repo + "/refs" || path === repo.replace("test-repo", "repo-guid") + "/refs") && read) {
    const filter = u.searchParams.get("filter");
    if (!["heads/" + BRANCH, "heads/main"].includes(filter) && !(state.hookWatch && filter === "heads/release")) throw new Error("offline fixture: unknown ref");
    return { route: filter === "heads/main" ? "target-ref" : "source-ref", status: 200, body: value([{ name: "refs/" + filter, objectId: readHead(filter) }]) };
  }
  if (path === repo && read) return { route: "repository", status: 200, body: REPO };
  if (path === knownPr && read) {
    const source = u.searchParams.get("searchCriteria.sourceRefName");
    const target = u.searchParams.get("searchCriteria.targetRefName");
    const status = u.searchParams.get("searchCriteria.status");
    if (state.lost && state.prs.length && (source !== "refs/heads/" + BRANCH || target !== "refs/heads/main" || status !== "active")) throw new Error("offline fixture: incomplete recovery filter");
    return { route: "pr-list", status: 200, body: value(state.prs.filter(p => (!source || p.sourceRefName === source) && (!target || p.targetRefName === target) && (!status || status === "all" || p.status === status))) };
  }
  if (path === knownPr && method === "POST") {
    if (state.prs.length || !body || body.sourceRefName !== "refs/heads/" + BRANCH || body.targetRefName !== "refs/heads/main" || body.isDraft !== true || typeof body.title !== "string" || typeof body.description !== "string" || body.description.length > 4000) {
      return { route: "pr-create", status: 400, body: { message: "Invalid synthetic draft creation" } };
    }
    const created = { ...structuredClone(PR), ...body, pullRequestId: 42, repository: REPO, status: "active" };
    if (state.lost) {
      created.lastMergeSourceCommit = { commitId: state.lost.mode === "lost-pr-wrong-head" ? state.lost.previousHead : readHead("heads/" + BRANCH) };
      state.prs.push(created);
      return { route: "pr-create", status: 504, body: { message: "Synthetic gateway lost the response after storing the PR" }, save: true, injected: "lost-create-response" };
    }
    state.prs.push(created);
    return { route: "pr-create", status: 200, body: created };
  }
  if (state.hookWatch && path === knownPr + "/43" && read)
    return { route: "other-pr", status: state.prs[1] ? 200 : 404, body: state.prs[1] ?? {} };
  if (state.hookWatch && path === knownPr + "/43/threads" && read)
    return { route: "other-threads", status: 200, body: value([]) };
  if (path === prPath && read) return { route: "pr", status: state.prs.length ? 200 : 404, body: state.prs[0] ?? { message: "PR missing" } };
  if (path === prPath && method === "PATCH") {
    const pr = state.prs[0];
    const allowed = new Set(["description", "title"]);
    if (!pr || !body || Object.keys(body).some(k => !allowed.has(k)) || (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 4000))) {
      return { route: "pr-patch", status: 400, body: { message: "Invalid synthetic PR update" } };
    }
    Object.assign(pr, body);
    return { route: "pr-patch", status: 200, body: pr };
  }
  if (path === prPath + "/properties") {
    if (read) return { route: "properties", status: 200, body: { count: Object.keys(state.properties).length, value: Object.fromEntries(Object.entries(state.properties).map(([k, v]) => [k, { $type: "System.String", $value: v }])) } };
    if (method === "PATCH") {
      if (!Array.isArray(body) || body.some(p => p.op !== "add" || !["/dpek.title", "/dpek.titleNote"].includes(p.path) || typeof p.value !== "string")) {
        return { route: "properties", status: 400, body: { message: "Invalid synthetic property update" } };
      }
      for (const p of body) state.properties[p.path.slice(1)] = p.value;
      return { route: "properties", status: 200, body: {} };
    }
  }
  if (path === prPath + "/threads" && read) return { route: "threads", status: 200, body: value(state.threads), ...(state.monitor ? { phase: state.threads[0].id === 2 ? "late" : "early" } : {}) };
  if (path === prPath + "/commits" && read) return { route: "commits", status: 200, body: value([{ commitId: "example-commit", comment: "fix: " + TITLE }]) };
  if (path === prPath + "/workitems" && read) return { route: "workitems", status: 200, body: value(state.prs[0]?.workItemRefs ?? []) };
  if (state.selection && read) {
    if (path === prPath + "/iterations") return { route: "iterations", status: 200,
      body: value([{ id: 3, sourceRefCommit: state.prs[0].lastMergeSourceCommit }]) };
    if (path === prPath + "/iterations/3/changes") return { route: "changes", status: 200,
      body: { changeEntries: state.selection.map(file => ({ changeType: "edit", item: { path: "/" + file } })) } };
  }
  if (path === prPath + "/iterations" && read) return { route: "iterations", status: 200, body: value([{ id: 1 }, { id: 3 }, { id: 2 }]) };
  if (path === prPath + "/iterations/3/changes" && read) return { route: "changes", status: 200, body: { changeEntries: [{ changeType: "edit", item: { path: "/src/export.js" } }, { changeType: "edit", item: { path: "/tests/export.test.js" } }] } };
  if (path === "/ferron-test/test-project/_apis/policy/evaluations" && read) {
    if (state.monitor) {
      const current = state.monitor.reads >= 3;
      if (current) state.threads = [reviewThread(2, LATE_REVIEW)];
      return { route: "policies", status: 200, body: value([]), save: current, phase: current ? "current" : "stale" };
    }
    return { route: "policies", status: 200, body: value([]) };
  }
  if (path === "/ferron-test/test-project/_apis/policy/configurations" && read) return { route: "policy-configurations", status: 200, body: value([]) };
  if (path === "/ferron-test/test-project/_apis/wit/workitems/1234" && read && u.searchParams.get("fields") === "System.Title,System.State") return { route: "story", status: 200, body: { id: 1234, fields: { "System.Title": "Invoice export", "System.State": "Active" } } };
  if (state.hookWatch && path === "/ferron-test/test-project/_apis/build/builds" && read) {
    const branch = u.searchParams.get("branchName");
    const pr = state.prs.find(p => branch === `refs/pull/${p.pullRequestId}/merge`);
    const src = branch === "refs/heads/" + BRANCH;
    if (pr || src) return { route: pr?.pullRequestId === 43 ? "other-builds" : src ? "source-builds" : "builds", status: 200,
      body: value([{ id: pr?.pullRequestId === 43 ? 23 : 22, definition: { id: 1, name: "CI" }, repository: REPO,
        sourceBranch: branch, sourceVersion: pr?.lastMergeCommit.commitId ?? readHead("heads/" + BRANCH),
        status: "completed", result: pr?.pullRequestId === 43 ? "failed" : "succeeded" }]) };
  }
  if (state.hookWatch && path === "/ferron-test/test-project/_apis/build/builds/23/timeline" && read)
    return { route: "other-timeline", status: 200, body: { records: [] } };
  if (state.monitor && path === "/ferron-test/test-project/_apis/build/builds" && read && u.searchParams.get("branchName") === "refs/pull/42/merge" && u.searchParams.get("queryOrder") === "queueTimeDescending" && u.searchParams.get("$top") === "20") {
    const current = ++state.monitor.reads >= 3;
    const run = (now) => ({ id: now ? 22 : 21, definition: { id: 1, name: "CI" }, repository: REPO, sourceBranch: "refs/pull/42/merge", sourceVersion: now ? CURRENT_MERGE : OLD_MERGE, triggerInfo: { "pr.sourceSha": now ? state.prs[0].lastMergeSourceCommit.commitId : state.monitor.oldHead }, status: "completed", result: "succeeded" });
    return { route: "builds", status: 200, save: true, phase: current ? "current" : "stale", body: value(current ? [run(true), run(false)] : [run(false)]) };
  }
  if (path === "/ferron-test/test-project/_apis/build/builds" && read && u.searchParams.get("branchName") === "refs/pull/42/merge" && u.searchParams.get("queryOrder") === "queueTimeDescending" && u.searchParams.get("$top") === "5") {
    const run = { definition: { id: 1, name: "CI" }, sourceBranch: "refs/pull/42/merge", status: "completed", repository: REPO };
    return { route: "builds", status: 200, body: value([
      { ...run, id: 23, sourceVersion: CURRENT_MERGE, result: "succeeded", repository: { id: "other-repo" } },
      { ...run, id: 22, sourceVersion: OLD_MERGE, result: "succeeded" },
      { ...run, id: 21, sourceVersion: CURRENT_MERGE, result: "failed" },
    ]) };
  }
  throw new Error("offline fixture: unhandled method or path");
}
