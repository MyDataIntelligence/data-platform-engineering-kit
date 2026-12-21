// A release from this PC, for when the release workflow cannot run (docs/release-local.md). It holds the same order as
// .github/workflows/release.yml: the checkout is main as origin has it, the live smoke gate, install, build, tests, the
// skill lint, the packed package installed and started, then the publish, the tag and the GitHub release. What it cannot
// do is said in the docs: it runs on one operating system, and npm's sign-in is the user's own (npm login, a one-time code).
// usage: node cli/scripts/release-local.mjs --help
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkLiveSmoke } from "./live-smoke-status.mjs";
import { PACKAGE, parseArgs, problemsOf, testVerdict, USAGE } from "./release-local-plan.mjs";

const cli = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(cli, "..");
const win = process.platform === "win32";
const o = parseArgs(process.argv.slice(2));
if (o.help) {
  console.log(USAGE);
  process.exit(0);
}
if (o.unknown.length) {
  console.error(`unknown: ${o.unknown.join(" ")}\n\n${USAGE}`);
  process.exit(2);
}

const say = (line) => console.log(line);
const stop = (line) => {
  console.error(`STOP: ${line}\nnothing was published`);
  process.exit(1);
};
/** One command, its output kept; npm and gh are .cmd files on Windows, which only a shell starts. */
const run = (cmd, args, opt = {}) => spawnSync(cmd, args, { cwd: root, encoding: "utf8", shell: win && cmd !== "git" && cmd !== "node", ...opt });
const out = (cmd, args, opt) => {
  const r = run(cmd, args, opt);
  return r.status === 0 ? String(r.stdout).trim() : "";
};
/** One step whose output the user watches; a failure stops the release. */
const step = (title, cmd, args, opt = {}) => {
  say(`\n== ${title}`);
  const r = spawnSync(cmd, args, { cwd: cli, stdio: "inherit", shell: win && cmd !== "git" && cmd !== "node", ...opt });
  if (r.status !== 0) stop(`${title} failed (${cmd} ${args.join(" ")})`);
};

// ---- 1. the checkout -----------------------------------------------------------------------------------------------------
const version = JSON.parse(readFileSync(join(cli, "package.json"), "utf8")).version;
run("git", ["fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
const head = out("git", ["rev-parse", "HEAD"]);
const facts = {
  branch: out("git", ["rev-parse", "--abbrev-ref", "HEAD"]),
  dirty: out("git", ["status", "--porcelain"]).split("\n").filter(Boolean),
  head,
  main: out("git", ["rev-parse", "refs/remotes/origin/main"]),
  version,
  published: out("npm", ["view", `${PACKAGE}@${version}`, "version"], { cwd: tmpdir() }) === version,
  tagAt: (out("git", ["ls-remote", "origin", `refs/tags/v${version}^{}`]) || out("git", ["ls-remote", "origin", `refs/tags/v${version}`])).split(/\s/)[0] ?? "",
  distTag: o.distTag,
};
say(`${PACKAGE} ${version} from ${facts.branch} at ${head.slice(0, 8)}${o.dryRun ? "  (dry run: nothing is published)" : ""}`);
const problems = problemsOf(facts);
if (problems.length) {
  if (!o.dryRun) stop(problems.join("\n      "));
  for (const p of problems) say(`would stop: ${p}`);
}

// ---- 2. the live smoke gate ------------------------------------------------------------------------------------------------
if (o.skipSmoke) say("WARNING: released without a passed live smoke test against Azure DevOps (--skip-smoke)");
else {
  const repo = out("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]);
  const get = async (path) => {
    const r = run("gh", ["api", `repos/${repo}/${path}`]);
    if (r.status !== 0) throw new Error(String(r.stderr).trim().split("\n")[0] || "gh api failed");
    return JSON.parse(r.stdout);
  };
  let smoke;
  try {
    if (!repo) throw new Error("gh could not name the repository (gh auth login)");
    smoke = await checkLiveSmoke(head, get, `refs/tags/v${version}`);
  } catch (e) {
    smoke = { ok: false, line: `the live smoke status could not be read (${e.message})` };
  }
  if (smoke.ok) say(smoke.line);
  else if (o.dryRun) say(`would stop: ${smoke.line} (or --skip-smoke)`);
  else stop(`${smoke.line}\n      or release without it: --skip-smoke`);
}

// ---- 3. what the workflow runs ---------------------------------------------------------------------------------------------
step("install (npm ci)", "npm", ["ci", "--ignore-scripts"]);
step("build", "npm", ["run", "build"]);
say("\n== tests");
const tests = spawnSync("npm", ["test"], { cwd: cli, stdio: ["ignore", "ignore", "inherit"], shell: win });
const reportFile = join(cli, "node_modules", ".dpek", "test-report.json");
if (!existsSync(reportFile)) stop("the tests left no report (node_modules/.dpek/test-report.json): they did not run");
const verdict = testVerdict(JSON.parse(readFileSync(reportFile, "utf8")), o.allow);
if (verdict.blocking.length) stop(`${verdict.blocking.length} test file(s) failed: ${verdict.blocking.join(", ")}\n      a file this PC cannot run: --allow-test-failure <file>`);
if (!verdict.failed.length && tests.status !== 0) stop("npm test failed without a failed test file (the check that every test ran?)");
say(`${verdict.files} test files ran${verdict.allowedAndFailed.length ? `; failed and allowed: ${verdict.allowedAndFailed.join(", ")}` : ", all passed"}`);
for (const f of verdict.allowedButPassed) say(`note: ${f} was allowed to fail but passed: leave it out next time`);
step("skill lint", "npm", ["run", "lint:skills"]);

// ---- 4. the package as a user gets it: packed, installed into a folder of its own, started ----------------------------------
say("\n== the packed package, installed and started");
const work = mkdtempSync(join(tmpdir(), "dpek-release-"));
let packed = "";
try {
  const pack = run("npm", ["pack", "--pack-destination", work], { cwd: cli });
  if (pack.status !== 0) stop(`npm pack failed: ${String(pack.stderr).trim().split("\n").pop()}`);
  packed = readdirSync(work).find((f) => f.endsWith(".tgz")) ?? "";
  if (!packed) stop("npm pack made no tarball");
  const prefix = join(work, "prefix");
  const inst = run("npm", ["install", "-g", "--prefix", prefix, "--engine-strict", "--ignore-scripts", join(work, packed)], { cwd: work });
  if (inst.status !== 0) stop(`the packed package does not install: ${String(inst.stderr).trim().split("\n").pop()}`);
  const dpek = win ? join(prefix, "dpek.cmd") : join(prefix, "bin", "dpek");
  // its own homes and no sign-in of the user's: the run changes nothing on this PC and asks Azure DevOps nothing
  const env = { ...process.env, DPEK_ADO_PAT: "synthetic", DPEK_HOME: join(work, "home"), DPEK_CONFIG_HOME: join(work, "config"), DPEK_LEARN_HOME: join(work, "learn") };
  const repo = join(work, "repo");
  run("git", ["init", "-q", "-b", "main", repo], { cwd: work });
  run("git", ["-C", repo, "remote", "add", "origin", "https://dev.azure.com/ferron-test/test-project/_git/test-repo"], { cwd: work });
  const said = out(dpek, ["--version"], { cwd: repo, env, shell: win });
  if (said !== version) stop(`the installed package says version '${said}', not ${version}`);
  const doctor = run(dpek, ["doctor", "--json", "--offline"], { cwd: repo, env, shell: win });
  let checks = [];
  try {
    checks = JSON.parse(String(doctor.stdout).slice(String(doctor.stdout).indexOf("{"))).checks ?? [];
  } catch {
    stop("dpek doctor --json --offline of the installed package gave no JSON");
  }
  const need = ["node", "git", "remote", "auth", ...(win ? ["shims"] : [])];
  const bad = need.filter((n) => checks.find((c) => c.name === n)?.status !== "OK");
  if (bad.length) stop(`dpek doctor of the installed package: not OK: ${bad.join(", ")}`);
  say(`${packed}: installs, dpek --version says ${said}, doctor says OK for ${need.join(", ")} (on ${process.platform} only)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

// ---- 5. publish --------------------------------------------------------------------------------------------------------------
if (o.dryRun) {
  step("npm publish --dry-run", "npm", ["publish", "--access", "public", "--tag", o.distTag, "--dry-run"]);
  say(`\ndry run done: ${problems.length ? `${problems.length} thing(s) would stop a real release (above)` : "a real release would go on from here"}; nothing was published, tagged or released`);
  process.exit(0);
}
const who = out("npm", ["whoami"], { cwd: tmpdir() });
if (!who) stop("you are not signed in to npm: run npm login, then start again (the checks run again)");
say(`\n== publish ${PACKAGE}@${version} to npm as ${who}, dist-tag ${o.distTag} (npm asks for your one-time code)`);
const pub = spawnSync("npm", ["publish", "--access", "public", "--tag", o.distTag], { cwd: cli, stdio: "inherit", shell: win });
if (pub.status !== 0) stop("npm publish failed");
// the registry can take a few minutes to serve a version it has just accepted
let served = false;
for (let i = 0; i < 20 && !served; i++) {
  served = out("npm", ["view", `${PACKAGE}@${version}`, "version"], { cwd: tmpdir() }) === version;
  if (!served) spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 15000)"]);
}
say(served ? `npm serves ${PACKAGE}@${version}` : `npm accepted the publish but does not serve ${version} yet: check npm view ${PACKAGE} dist-tags in a few minutes`);

// ---- 6. the tag and the GitHub release -----------------------------------------------------------------------------------------
if (!o.github) say("no tag and no GitHub release (--no-github)");
else {
  const tag = `v${version}`;
  if (!facts.tagAt) {
    const made = run("git", ["tag", "-a", tag, head, "-m", `Data Platform Engineering Kit ${version}`]);
    const pushed = made.status === 0 ? run("git", ["push", "origin", tag]) : made;
    say(pushed.status === 0 ? `tag ${tag} is on ${head.slice(0, 8)} and pushed` : `the tag ${tag} could not be made or pushed (${String(pushed.stderr).trim().split("\n").pop()}): git tag -a ${tag} ${head.slice(0, 8)} && git push origin ${tag}`);
  } else say(`tag ${tag} was on this commit already`);
  const has = run("gh", ["release", "view", tag]).status === 0;
  const rel = has ? { status: 0 } : run("gh", ["release", "create", tag, "--title", `Data Platform Engineering Kit ${version}`, "--generate-notes"]);
  say(rel.status === 0 ? `GitHub release ${tag} ${has ? "was there already" : "created"}` : `the GitHub release could not be created (${String(rel.stderr).trim().split("\n").pop()}): gh release create ${tag} --generate-notes`);
}
say(`\nreleased: ${PACKAGE}@${version}${o.skipSmoke ? " (without a live smoke test)" : ""}. Colleagues get it with dpek update.`);
