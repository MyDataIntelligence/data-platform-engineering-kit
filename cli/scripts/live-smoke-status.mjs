// The commit status "live-smoke" between the live smoke test and the release workflow (AGENTS.md, "Branches and releases";
// docs/live-smoke.md): scripts/live-smoke.mjs --report-status posts it for the commit it tested, and the release workflow
// (scripts/check-live-smoke.mjs) publishes latest only when it passed. The tag sits on the merge commit of the release branch
// into main: its own status counts, and so does the status of the release branch head it merged (its second parent) when both
// hold the same tree, because the merge then changed no file and the tested build is the released one.
// No code runs on import: the tests import this module, the scripts above are its entries.

export const STATUS_CONTEXT = "live-smoke";
export const RUN_FIRST =
  "run node cli/scripts/live-smoke.mjs <organisation> <project> --report-status on the release branch head (or on the tagged commit), then re-run the failed job; nothing is published";
const short = (sha) => String(sha).slice(0, 8);
// GitHub's states of a commit status: any other value in its answer is said as "unknown", never as it came
const STATES = ["success", "failure", "error", "pending"];
const stateName = (state) => (state === undefined ? "none" : (STATES.find((s) => s === state) ?? "unknown"));

/**
 * The commit id as it goes into an API path and a line: 40 hexadecimal digits (SHA-1) or 64 (SHA-256). An id from the command
 * line or from GitHub's answer that is anything else could point the token at another API path, so it stops the check.
 * @param {unknown} value
 * @param {string} what the commit, as the error names it
 * @returns {string}
 */
export function commitId(value, what) {
  const id = String(value ?? "").toLowerCase();
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(id)) throw new Error(`${what} is not a commit id of 40 or 64 hexadecimal digits`);
  // hexadecimal digits come out unchanged: the encoding is what code scanners know as a value made safe for a URL path
  return encodeURIComponent(id);
}

/**
 * Whether the commit, or the release branch head it merged with the same tree, has a passed live smoke test.
 * @param {string} tagged the tagged commit
 * @param {(path: string) => Promise<any>} get a GET of the repository's API, path relative to repos/<owner>/<name>/
 * @param {string} [ref] exact GitHub ref, only used for the releases the owner exempted (EXEMPT)
 * @returns {Promise<{ ok: boolean, line: string }>}
 */
/**
 * The releases the owner let through without a live smoke run, one decision per tag: v1.0.0 (the first release of the new
 * repository), v1.0.1 (adds dpek learn lesson and a panel button; the owner chose to skip the run), v1.0.6 (demo and
 * wishes; no sign-in to the test organisation on the release PC, the owner chose to release without the run), v1.0.7
 * (principles and architecture kept up to date), v1.0.8 (OpenCode Browse screenshots and the panel), v1.0.9 (the Browse button and
 * /browse command), v1.1.0 (personal preferences) v1.1.1 (/presentatie, texts only),
 * v1.1.2 (where a preference is kept, texts only) and v1.2.0 (the workshop form, and the explain skill split into six)
 * each had a separate decision for the same reason.
 * Every other tag needs a passed run.
 * The exemption still refuses a run that failed or is pending, and a merge that changed files.
 */
const EXEMPT = ["refs/tags/v1.0.0", "refs/tags/v1.0.1", "refs/tags/v1.0.6", "refs/tags/v1.0.7", "refs/tags/v1.0.8", "refs/tags/v1.0.9", "refs/tags/v1.1.0", "refs/tags/v1.1.1", "refs/tags/v1.1.2", "refs/tags/v1.2.0"];

export async function checkLiveSmoke(tagged, get, ref = "") {
  const approvedTag = EXEMPT.includes(ref);
  const sha = commitId(tagged, "the tagged commit");
  // the combined status holds the newest status of each context: a run that failed after one that passed counts as failed.
  // GitHub gives 30 contexts per page by default: 100, so a commit with many checks still shows its live-smoke status
  const stateOf = async (commit) => {
    const page = await get(`commits/${commit}/status?per_page=100`);
    const status = page.statuses?.find((s) => s.context === STATUS_CONTEXT);
    if (approvedTag && !status && (!Array.isArray(page.statuses) || page.statuses.length >= 100 || page.total_count !== page.statuses.length)) return "unknown";
    return status && status.state === undefined ? "unknown" : stateName(status?.state);
  };
  const own = await stateOf(sha);
  if (approvedTag && own !== "success" && own !== "none") return { ok: false, line: `live smoke is ${own} on ${short(sha)}: ${RUN_FIRST}` };
  if (own === "success") return { ok: true, line: `the live smoke passed on commit ${short(sha)}` };
  const found = [`${own} on it`];
  const commit = await get(`git/commits/${sha}`);
  const parent = commit.parents?.[1]?.sha;
  if (!parent) found.push("no second parent");
  else {
    const second = commitId(parent, "the second parent GitHub names");
    if ((await get(`git/commits/${second}`)).tree?.sha !== commit.tree?.sha) found.push(`its second parent ${short(second)} holds other files`);
    else {
      const merged = await stateOf(second);
      if (merged === "success") return { ok: true, line: `the live smoke passed on ${short(second)}, the release branch head that ${short(sha)} merged with the same files` };
      // Owner-approved one-release exception. No successful Azure status is recorded.
      if (approvedTag && own === "none" && merged === "none" && commit.tree?.sha && commit.parents.length === 2) {
        return { ok: true, line: `WARNING: ${ref.slice("refs/tags/".length)} - Azure DevOps live smoke NOT run. Release exception approved by the owner for this tag only.` };
      }
      found.push(`${merged} on its second parent ${short(second)}`);
    }
  }
  return { ok: false, line: `no passed live smoke for ${short(sha)} (${found.join("; ")}): ${RUN_FIRST}` };
}
