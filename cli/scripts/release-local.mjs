// A release from this PC, for when the release workflow cannot run (docs/release-local.md). It holds the same order as
// .github/workflows/release.yml: the checkout is main as origin has it, install, build, tests, the
// skill lint, the packed package installed and started, then the publish, the tag and the GitHub release. What it cannot
// do is said in the docs: it runs on one operating system, and npm's sign-in is the user's own (npm login, a one-time code).
// usage: node cli/scripts/release-local.mjs --help
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGE, parseArgs, problemsOf, testVerdict, USAGE } from "./release-local-plan.mjs";
import { REGISTRY, awaitPublished, packageVersions, probePublished } from "./release-registry.mjs";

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
// npm's .cmd needs quoted file arguments in a Windows shell, including paths in a user profile with spaces.
const fileArg = (path) => win ? `"${path}"` : path;
const work = mkdtempSync(join(tmpdir(), "dpek-release-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

// An existing public package must return its actual version list. An error (including a masked 404) is not proof
// of an absent version. Use a new cache, even when the user's npm configuration prefers old or offline data.
const readVersions = () => {
  try {
    return packageVersions(mkdtempSync(join(work, "registry-cache-")), (args, opts) => run("npm", args, { cwd: cli, ...opts }));
  } catch { /* an unexpected reply is not proof of absence */ }
};

const readTag = (version) => {
  const name = `refs/tags/v${version}`;
  const result = run("git", ["ls-remote", "origin", name, name + "^{}"]);
  if (result.status !== 0) return undefined;
  const refs = new Map();
  for (const line of String(result.stdout).split(/\r?\n/).filter(Boolean)) {
    const [sha, ref, extra] = line.split("\t");
    if (extra !== undefined || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) || ![name, name + "^{}"].includes(ref) || refs.has(ref)) return undefined;
    refs.set(ref, sha);
  }
  if (refs.has(name + "^{}") && !refs.has(name)) return undefined;
  return refs.get(name + "^{}") ?? refs.get(name) ?? "";
};

// ---- 1. the checkout -----------------------------------------------------------------------------------------------------
const version = JSON.parse(readFileSync(join(cli, "package.json"), "utf8")).version;
const readFacts = () => {
  const fetched = run("git", ["fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  const status = run("git", ["status", "--porcelain", "--untracked-files=all"]);
  const versions = readVersions();
  const tagAt = readTag(version);
  const facts = {
    branch: out("git", ["rev-parse", "--abbrev-ref", "HEAD"]),
    dirty: status.status === 0 ? String(status.stdout).split("\n").filter(Boolean) : [],
    head: out("git", ["rev-parse", "HEAD"]),
    main: fetched.status === 0 ? out("git", ["rev-parse", "refs/remotes/origin/main"]) : "",
    version,
    published: versions?.includes(version) ?? false,
    tagAt: tagAt ?? "",
    distTag: o.distTag,
  };
  const problems = problemsOf(facts);
  if (status.status !== 0) problems.push("the checkout status could not be read");
  if (!versions) problems.push("the package's current versions could not be read from npm");
  if (tagAt === undefined) problems.push(`whether tag v${version} exists on origin could not be verified`);
  return { facts, problems };
};
const { facts, problems } = readFacts();
const { head } = facts;
say(`${PACKAGE} ${version} from ${facts.branch} at ${head.slice(0, 8)}${o.dryRun ? "  (dry run: nothing is published)" : ""}`);
if (problems.length) {
  if (!o.dryRun) stop(problems.join("\n      "));
  for (const p of problems) say(`would stop: ${p}`);
}

// ---- 2. what the workflow runs ---------------------------------------------------------------------------------------------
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
step("offline release regression", "node", ["scripts/release-check.mjs"]);

// ---- 3. the package as a user gets it: packed, installed into a folder of its own, started ----------------------------------
say("\n== the packed package, installed and started");
let archive;
let archiveDigest;
{
  // The build has already run. Validate the actual npm payload and publish this same tested archive, without a second
  // prepack which could copy ignored local files into the public package.
  const pack = run("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", fileArg(work)], { cwd: cli });
  if (pack.status !== 0) stop(`npm pack failed: ${String(pack.stderr).trim().split("\n").pop()}`);
  let manifest;
  try { manifest = JSON.parse(String(pack.stdout)); } catch { stop("npm pack did not return a JSON manifest"); }
  const packed = manifest?.[0]?.filename;
  const files = manifest?.[0]?.files;
  if (manifest?.length !== 1 || manifest[0].name !== PACKAGE || manifest[0].version !== version ||
      typeof packed !== "string" || !/^[\w.-]+\.tgz$/.test(packed) || !Array.isArray(files) || !files.length ||
      files.some((f) => typeof f?.path !== "string") || !readdirSync(work).includes(packed)) stop("npm pack made no verifiable tarball");
  archive = join(work, packed);
  const trackedResult = run("git", ["ls-files", "-z", "--cached"]);
  if (trackedResult.status !== 0) stop("the package's tracked source files could not be read");
  const tracked = new Set(String(trackedResult.stdout).split("\0").filter(Boolean));
  const generated = new Set(["dist/cli.js", "dist/run.js", "dist/tools/lintSkills.js"]);
  // Only the source trees copied by copy-pack.mjs, its named metadata and tracked package files may cross this boundary.
  const packRoots = new Set(["skills", "commands", "agents", "team-pack", "prompts", "plugins", "guidelines", "extras"]);
  const sourceOf = (path) => {
    if (!path.startsWith("pack/")) return path.startsWith("dist/") ? undefined : `cli/${path}`;
    const source = path.slice(5);
    if (source === "dpek.png") return "vscode/resources/icon.png";
    if (source === "CHANGELOG.md" || source === "LICENSE" || packRoots.has(source.split("/")[0])) return source;
  };
  const unexpected = files.map((f) => f.path).filter((path) => !generated.has(path) && !tracked.has(sourceOf(path)));
  if (unexpected.length) stop(`the package contains untracked files: ${unexpected.join(", ")}. Remove them from the package source and try again`);
  archiveDigest = createHash("sha256").update(readFileSync(archive)).digest("hex");
  const prefix = join(work, "prefix");
  const inst = run("npm", ["install", "-g", "--prefix", fileArg(prefix), "--engine-strict", "--ignore-scripts", fileArg(archive)], { cwd: work });
  if (inst.status !== 0) stop(`the packed package does not install: ${String(inst.stderr).trim().split("\n").pop()}`);
  const dpek = win ? join(prefix, "dpek.cmd") : join(prefix, "bin", "dpek");
  // its own homes and no sign-in of the user's: the run changes nothing on this PC and asks Azure DevOps nothing
  const env = { ...process.env, CI: "true", DPEK_ADO_PAT: "synthetic", DPEK_OPENCODE_VERSION: "", DPEK_HOME: join(work, "home"), DPEK_CONFIG_HOME: join(work, "config"), DPEK_LEARN_HOME: join(work, "learn") };
  const repo = join(work, "repo");
  run("git", ["init", "-q", "-b", "main", repo], { cwd: work });
  run("git", ["-C", repo, "remote", "add", "origin", "https://dev.azure.com/ferron-test/test-project/_git/test-repo"], { cwd: work });
  const said = out(fileArg(dpek), ["--version"], { cwd: repo, env, shell: win });
  if (said !== version) stop(`the installed package says version '${said}', not ${version}`);
  const doctor = run(fileArg(dpek), ["doctor", "--json", "--offline"], { cwd: repo, env, shell: win });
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
}

// ---- 4. publish --------------------------------------------------------------------------------------------------------------
// The build and tests can take a long time. Check again rather than publishing an older checkout or a version
// another release has meanwhile published. The second registry read has its own new cache too.
const fresh = readFacts();
if (fresh.facts.head !== head) fresh.problems.push("HEAD changed while building the release");
if (fresh.problems.length) {
  if (!o.dryRun) stop(fresh.problems.join("\n      "));
  for (const p of fresh.problems.filter((p) => !problems.includes(p))) {
    say(`would stop: ${p}`);
    problems.push(p);
  }
}
facts.tagAt = fresh.facts.tagAt;
if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== archiveDigest) stop("the tested archive changed before publish");
if (o.dryRun) {
  step("npm publish --dry-run", "npm", ["publish", "--registry", REGISTRY, "--access", "public", "--tag", o.distTag, "--ignore-scripts", "--dry-run", fileArg(archive)]);
  say(`\ndry run done: ${problems.length ? `${problems.length} thing(s) would stop a real release (above)` : "a real release would go on from here"}; nothing was published, tagged or released`);
  process.exit(0);
}
const who = out("npm", ["whoami", "--registry", REGISTRY], { cwd: cli });
if (!who) stop("you are not signed in to npm: run npm login, then start again (the checks run again)");
say(`\n== publish ${PACKAGE}@${version} to npm as ${who}, dist-tag ${o.distTag} (npm asks for your one-time code)`);
const pub = spawnSync("npm", ["publish", "--registry", REGISTRY, "--access", "public", "--tag", o.distTag, "--ignore-scripts", fileArg(archive)], { cwd: cli, stdio: "inherit", shell: win });
if (pub.status !== 0) stop("npm publish failed");
// A successful publish may not be visible on all registry reads yet. Verify
// the exact tested bytes before writing the tag or announcing the release.
try {
  await awaitPublished(probePublished(version, work, archiveDigest, (args, opts) => run("npm", args, opts)));
  say(`npm serves the tested ${PACKAGE}@${version} archive (SHA256 ${archiveDigest})`);
} catch (error) {
  console.error(`npm accepted ${PACKAGE}@${version}, but registry verification did not finish: ${error.message}
` +
    `Do not publish again. Verify with: node cli/scripts/release-registry.mjs download ${version} ./verified-release ${archiveDigest}
` +
    `No new tag or GitHub release was attempted. Release commit: ${head}`);
  process.exit(1);
}

// ---- 5. the tag and the GitHub release -----------------------------------------------------------------------------------------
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
say(`\nreleased: ${PACKAGE}@${version}. Colleagues get it with dpek update.`);
