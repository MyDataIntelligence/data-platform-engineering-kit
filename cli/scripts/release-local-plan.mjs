// What a release from this PC checks before it publishes (scripts/release-local.mjs): the same rules the release workflow
// holds, as functions without side effects so the tests can run them. No code runs on import.

export const PACKAGE = "data-platform-engineering-kit";

/**
 * @typedef {object} Facts what the script read before it does anything
 * @property {string} branch the checked-out branch ("HEAD" when detached)
 * @property {string[]} dirty the lines of git status --porcelain
 * @property {string} head the commit of this checkout
 * @property {string} main the commit of origin/main, "" when it could not be fetched
 * @property {string} version the version in cli/package.json
 * @property {boolean} published whether npm already has this version
 * @property {string} tagAt the commit the tag v<version> points at on origin, "" when there is none
 * @property {string} distTag the npm dist-tag to publish under
 */

/** Why this checkout may not be released as it is: one line each; [] when it may. */
export function problemsOf(/** @type {Facts} */ f) {
  const out = [];
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(f.version)) out.push(`cli/package.json holds no version to release ('${f.version}')`);
  if (f.distTag === "latest" && /-/.test(f.version)) out.push(`${f.version} is a pre-release: publish it under another dist-tag (--tag next), never latest`);
  if (f.branch !== "main") out.push(`this checkout is on ${f.branch}, not on main: only what is merged to main is released (git switch main)`);
  if (f.dirty.length) out.push(`the checkout has ${f.dirty.length} changed or untracked file(s): a release is of one commit, commit or remove them first`);
  if (!f.main) out.push("origin/main could not be fetched: whether this commit is the released state is not known");
  else if (f.head !== f.main) out.push(`this checkout is at ${f.head.slice(0, 8)}, origin/main at ${f.main.slice(0, 8)}: pull first (git pull --ff-only)`);
  if (f.published) out.push(`${PACKAGE}@${f.version} is on npm already: a version is published once, raise the version in cli/package.json`);
  if (f.tagAt && f.tagAt !== f.head) out.push(`the tag v${f.version} exists on origin at ${f.tagAt.slice(0, 8)}, another commit than this one`);
  return out;
}

/**
 * The test files that failed and were not named as allowed, from vitest's JSON report. A file named as allowed that did
 * not fail is said too: the list then no longer says what this PC cannot run.
 * @param {{ testResults?: { name?: string, status?: string }[] }} report
 * @param {string[]} allowed test files, as "test/x.test.ts" or just "x.test.ts"
 */
export function testVerdict(report, allowed) {
  const base = (p) => String(p).replace(/\\/g, "/").split("/").pop();
  const failed = (report.testResults ?? []).filter((r) => r.status === "failed").map((r) => base(r.name ?? ""));
  const ok = new Set(allowed.map(base));
  return {
    failed,
    blocking: failed.filter((f) => !ok.has(f)),
    allowedAndFailed: failed.filter((f) => ok.has(f)),
    allowedButPassed: [...ok].filter((f) => !failed.includes(f)),
    files: (report.testResults ?? []).length,
  };
}

/** The flags of the script; an unknown one stops it. */
export function parseArgs(argv) {
  const o = { dryRun: false, skipSmoke: false, github: true, distTag: "latest", allow: [], help: false, unknown: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") o.dryRun = true;
    else if (a === "--skip-smoke") o.skipSmoke = true;
    else if (a === "--no-github") o.github = false;
    else if (a === "--help" || a === "-h") o.help = true;
    else if (a === "--tag" && argv[i + 1]) o.distTag = argv[++i];
    else if (a === "--allow-test-failure" && argv[i + 1]) o.allow.push(argv[++i]);
    else o.unknown.push(a);
  }
  return o;
}

export const USAGE = `node cli/scripts/release-local.mjs [--dry-run] [--skip-smoke] [--allow-test-failure <test file>]... [--tag <dist-tag>] [--no-github]

Releases the version in cli/package.json from this PC, for when the release workflow cannot run. From a clean checkout of
main at origin/main it runs what the workflow runs (install, build, tests, the skill lint, the packed package installed and
started), publishes to npm, and puts the tag and the GitHub release on that commit.

  --dry-run                    everything but the publish, the tag and the release; a checkout that may not be released is said and the run goes on
  --skip-smoke                 release without a passed live smoke test (docs/live-smoke.md); said in the output
  --allow-test-failure <file>  a test file this PC cannot run (once per file); any other failure stops the release
  --tag <dist-tag>             the npm dist-tag (default latest)
  --no-github                  no git tag and no GitHub release

Sign in to npm yourself first (npm login); npm asks for the one-time code when it publishes.`;
