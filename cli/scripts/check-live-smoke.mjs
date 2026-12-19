// The release workflow runs this for a version tag before anything is published (AGENTS.md, "Branches and releases"): latest
// follows only a build that passed the live smoke test (scripts/live-smoke-status.mjs says which status counts).
// It always runs, as check-release-tag.mjs does: no check whether this file was started directly, which a start through a
// symlink or junction fails, and the gate would then pass without reading anything. The tests import live-smoke-status.mjs.
// usage, in the checkout of the tag: node scripts/check-live-smoke.mjs [<commit>]   (default: git rev-parse HEAD)
// environment: GITHUB_REPOSITORY (owner/name), GITHUB_TOKEN (statuses: read), GITHUB_API_URL (default https://api.github.com)
import { spawnSync } from "node:child_process";
import { checkLiveSmoke, commitId } from "./live-smoke-status.mjs";

// one line per message: no value from the command line or GitHub's answer starts a line of its own in the job log, where a
// line that starts with :: is a workflow command
const oneLine = (text) => String(text).replace(/[\r\n]/g, " ");
const stop = (line) => {
  console.error(oneLine(line));
  process.exit(1);
};

const repository = process.env.GITHUB_REPOSITORY ?? "";
const token = process.env.GITHUB_TOKEN ?? "";
let api = process.env.GITHUB_API_URL || "https://api.github.com";
while (api.endsWith("/")) api = api.slice(0, -1);
if (!/^[^/\s]+\/[^/\s]+$/.test(repository) || !token) stop("GITHUB_REPOSITORY (owner/name) and GITHUB_TOKEN are needed to read the commit statuses; nothing is published");
let sha = process.argv[2];
if (!sha) {
  // git as PATH finds it, as in check-release-tag.mjs: the checkout of the tag holds that one commit
  const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }); // NOSONAR: S4036, PATH is the runner's
  if (head.status !== 0) stop(`the commit of this checkout could not be read (${(head.error?.message ?? head.stderr ?? "").trim().split("\n")[0]}); nothing is published`);
  sha = head.stdout.trim();
}
try {
  sha = commitId(sha, process.argv[2] ? "the commit given" : "the commit of this checkout");
} catch (e) {
  stop(`${e.message}; nothing is published`);
}
const get = async (path) => {
  const r = await fetch(`${api}/repos/${repository}/${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } });
  if (r.ok) return r.json();
  // GitHub answers 404 as well as 403 for a token that may not read the statuses; a 5xx is GitHub's own trouble
  const permission = r.status === 403 || r.status === 404 ? ": the publish job needs permissions statuses: read" : "";
  throw new Error(`GitHub API ${r.status} on ${path}${permission}`);
};
let result;
try {
  // The exemption belongs only to the workflow checkout. An explicit commit
  // (including test fixtures) must never inherit the surrounding tag.
  const ref = !process.argv[2] && process.env.GITHUB_SHA === sha && process.env.GITHUB_EVENT_NAME === "push"
    ? process.env.GITHUB_REF : undefined;
  result = await checkLiveSmoke(sha, get, ref);
} catch (e) {
  stop(`the live smoke status of ${String(sha).slice(0, 8)} could not be read (${e.message}); nothing is published`);
}
if (!result.ok) stop(result.line);
console.log(oneLine(result.line));
