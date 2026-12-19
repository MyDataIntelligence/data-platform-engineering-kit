// The release workflow runs this for a version tag before anything is published: the tag must be the version in
// cli/package.json, and the tagged commit must be on main (only a release merged to main is released, see AGENTS.md).
// usage, in the checkout of the tag: node scripts/check-release-tag.mjs [<tag>]   (default: GITHUB_REF_NAME)
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const stop = (line) => {
  console.error(`${line}; nothing is published`);
  process.exit(1);
};
// git as PATH finds it: the release workflow runs this as its first step that runs anything (before npm ci, the build and the
// tests), so only the runner image and setup-node have put folders on PATH and nothing of the repository has run that could
// add one; a fixed path would not find the developer's git when the tests run this
const git = (...args) => spawnSync("git", args, { encoding: "utf8" }); // NOSONAR: S4036, PATH is the runner's, see above
const said = (r) => (r.error?.message ?? r.stderr ?? "").trim().split("\n")[0];

const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME ?? "";
if (!/^v\d/.test(tag)) stop(`'${tag}' is not a version tag (vX.Y.Z)`);
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
if (tag !== `v${version}`) stop(`tag ${tag} is not the version in cli/package.json (${version}): tag the commit whose package.json says ${tag.slice(1)}`);

const head = git("rev-parse", "HEAD");
if (head.status !== 0) stop(`the commit of tag ${tag} could not be read (${said(head)})`);
const commit = head.stdout.trim();
// the checkout of a tag holds that one commit: main is fetched to see whether the commit is part of it
const fetched = git("fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main");
if (fetched.status !== 0) stop(`main could not be fetched (${said(fetched)}): whether tag ${tag} is on main is not known`);
const onMain = git("merge-base", "--is-ancestor", commit, "refs/remotes/origin/main");
if (onMain.status === 1) stop(`tag ${tag} is on commit ${commit.slice(0, 8)}, which is not on main: merge the release into main and tag that commit`);
if (onMain.status !== 0) stop(`git could not say whether commit ${commit.slice(0, 8)} is on main (${said(onMain)})`);
console.log(`tag ${tag} is the version in cli/package.json and its commit ${commit.slice(0, 8)} is on main`);
