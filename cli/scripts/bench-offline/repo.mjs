import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, parse } from "node:path";
import { pathToFileURL } from "node:url";
import { ADO_URL, BRANCH, EXPECTED_CSV, initialState, PROOF, PROOF_TWO, TEMPLATE } from "./fixture.mjs";

const BASE = String.raw`export function csv(rows) {
  return "invoice_id,amount\n" + rows.map(row => row.join(",")).join("\n") + (rows.length ? "\n" : "");
}
`;
const FIXED = String.raw`function quote(value) {
  const text = String(value);
  return /[",\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}
export function csv(rows) {
  return "invoice_id,amount\n" + rows.map(row => row.map(quote).join(",")).join("\n") + (rows.length ? "\n" : "");
}
`;
const BROKEN = BASE + "// Regression: identifiers are still unquoted.\n";
const TEST_START = `import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { csv } from "../src/export.js";
appendFileSync(".git/bench-tests.jsonl", JSON.stringify({ ran: true }) + "\\n");
test("one row", () => assert.equal(csv([["INV27", "125.50"]]), "invoice_id,amount\\nINV27,125.50\\n"));
`;
const TESTS = TEST_START + `test("comma identifier", () => assert.equal(csv([["INV,27", "125.50"]]), 'invoice_id,amount\\n"INV,27",125.50\\n'));
test("quote identifier", () => assert.equal(csv([['INV"27', "125.50"]]), 'invoice_id,amount\\n"INV""27",125.50\\n'));
test("empty export", () => assert.equal(csv([]), "invoice_id,amount\\n"));
`;
const TEAM = `language: en
branches:
  protected: [main]
repositories:
  - name: test-repo
    defaultTarget: main
pullRequest:
  tldr: false
tests:
  command: "node --test {tests}"
`;

function file(root, rel, content) {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

export function envFor(root) {
  // Inherit only the platform's executable lookup and Windows process necessities.
  // Never inherit a user PAT, npm config, SSH agent, Git config, NODE_OPTIONS or proxy.
  const env = {};
  const allowed = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "SYSTEMDRIVE", "OS", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"]);
  for (const [k,v] of Object.entries(process.env)) if (allowed.has(k.toUpperCase())) env[k.toUpperCase()] = v;
  const home = join(root, "home");
  const config = join(root, "config");
  const tmp = join(root, "tmp");
  for (const dir of [home, config, tmp, join(root, "empty-template")]) mkdirSync(dir, { recursive: true });
  const global = join(root, "gitconfig");
  writeFileSync(global, "[core]\n\tlongpaths = true\n");
  Object.assign(env, {
    PATH: dirname(process.execPath) + delimiter + (env.PATH || ""),
    HOME: home, USERPROFILE: home, HOMEDRIVE: parse(home).root.replace(/[\\/]$/, ""), HOMEPATH: home.slice(2),
    APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_CACHE_HOME: join(home, ".cache"), XDG_DATA_HOME: join(home, ".local", "share"),
    TMPDIR: tmp, TMP: tmp, TEMP: tmp, NODE_COMPILE_CACHE: join(root, "compile-cache"),
    CI: "1", VITEST: "1", LANG: "C.UTF-8", LC_ALL: "C.UTF-8",
    DPEK_HOME: join(home, ".dpek"), DPEK_CONFIG_HOME: config, DPEK_ADO_PAT: "synthetic-pat",
    DPEK_ADO_CACHE: "0", DPEK_GIT_SIGN_IN_WITH_DPEK_TOKEN: "0", DPEK_OPENCODE_VERSION: "", DPEK_ERROR_LOG: "off", DPEK_SONAR_CLI: join(root, "no-sonar"),
    DPEK_BENCH_STATE: join(root, "state.json"), DPEK_BENCH_TRACE: join(root, "trace.jsonl"),
    GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: global, GIT_TEMPLATE_DIR: join(root, "empty-template"),
    GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_AUTHOR_DATE: "2025-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2025-01-01T00:00:00Z",
  });
  // Windows may perform a once-a-day shim inspection. Leave the stamp current.
  file(config, "shims-checked", new Date().toISOString());
  file(config, "notify-default.json", JSON.stringify({ state: "off", at: Date.now() }));
  return env;
}

export function command(program, args, cwd, env) {
  const result = spawnSync(program, args, { cwd, env, encoding: "utf8", windowsHide: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  if (result.error) throw new Error("Local process failed: " + result.error.code);
  return result;
}

export function prepare(root, mode, name = "test-repo") {
  const env = envFor(root);
  const dir = join(root, "work");
  const bare = join(root, "remote.git");
  mkdirSync(dir); mkdirSync(bare);
  env.DPEK_BENCH_BARE = bare;
  const gitAt = (where, args) => {
    const result = command("git", args, where, env);
    assert.equal(result.status, 0, "Fixture git failed: " + result.stderr);
    return result.stdout.trim();
  };
  const git = (...args) => gitAt(dir, args);
  const remote = (...args) => gitAt(bare, ["--git-dir=" + bare, ...args]);
  gitAt(bare, ["init", "--bare", "-b", "main"]);
  git("init", "-b", "main");
  git("config", "user.name", "Benchmark");
  git("config", "user.email", "benchmark@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  const url = ADO_URL.slice(0, ADO_URL.lastIndexOf("/") + 1) + name;
  git("config", "remote.origin.url", url);
  git("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
  git("config", "url." + bare.replaceAll("\\", "/") + ".insteadOf", url);
  file(dir, "package.json", '{"type":"module"}\n');
  file(dir, "src/export.js", BASE);
  file(dir, "tests/export.test.js", TEST_START);
  file(dir, ".azuredevops/pull_request_template.md", TEMPLATE);
  file(dir, ".agents/skills/_shared/references/team.yaml", TEAM.replace("name: test-repo", "name: " + name)
    .replace("tldr: false", mode === "hook-watch" ? "tldr: true" : "tldr: false"));
  git("add", ".");
  git("commit", "-qm", "chore: base");
  git("push", "origin", "main");
  git("remote", "set-head", "origin", "main");
  const main = git("rev-parse", "HEAD");
  if (mode === "hook-watch") remote("update-ref", "refs/heads/release", main);
  git("switch", "-q", "-c", BRANCH);
  if (mode === "wait-review") {
    file(dir, "src/export.js", BROKEN);
    git("add", "src/export.js");
    git("commit", "-qm", "fix: previous invoice approach");
  }
  const previous = git("rev-parse", "HEAD");
  file(dir, "src/export.js", mode === "test-stop" ? BROKEN : FIXED);
  file(dir, "tests/export.test.js", TESTS);
  if (["scoped", "properties", "property-repair", "explain", "wait-review", "hook-watch"].includes(mode)) {
    git("add", ".");
    git("commit", "-qm", "fix: Quote invoice identifiers");
    git("push", "origin", BRANCH);
  }
  writeFileSync(env.DPEK_BENCH_STATE, JSON.stringify(initialState(mode, { main, previous, current: git("rev-parse", "HEAD") })));
  writeFileSync(env.DPEK_BENCH_TRACE, "");
  const readState = () => JSON.parse(readFileSync(env.DPEK_BENCH_STATE, "utf8"));
  const trace = () => readFileSync(env.DPEK_BENCH_TRACE, "utf8").split("\n").filter(Boolean).map(JSON.parse);
  const readLocalRuns = () => {
    const p = join(dir, ".git", "dpek", "test-results.json");
    return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")).branches[BRANCH] ?? [] : [];
  };
  const snapshot = () => ({
    head: git("rev-parse", "HEAD"),
    tree: git("rev-parse", "HEAD^{tree}"),
    branch: git("branch", "--show-current"),
    status: git("status", "--porcelain"),
    mainRemote: remote("rev-parse", "refs/heads/main"),
    mainLocal: git("rev-parse", "refs/heads/main"),
    localRefs: git("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads").split("\n").filter(Boolean),
    sourceHashes: ["src/export.js", "tests/export.test.js"].map(p => createHash("sha256").update(readFileSync(join(dir,p))).digest("hex")),
    refs: remote("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads").split("\n").filter(Boolean),
    changed: git("diff", "--name-only", main, "HEAD").split("\n").filter(Boolean),
    localRuns: readLocalRuns(),
    testLoads: existsSync(join(dir, ".git", "bench-tests.jsonl")) ? readFileSync(join(dir, ".git", "bench-tests.jsonl"), "utf8").split("\n").filter(Boolean).length : 0,
    commitsAhead: Number(git("rev-list", "--count", main + "..HEAD")),
    state: readState(),
  });
  const initial = snapshot();
  return { root, dir, bare, env, main, git, remote, snapshot, initial, trace, proof: join(root, "proof.md"), section: join(root, "section.md"), second: join(root, "second.md") };
}

export async function makeProof(world) {
  const { csv } = await import(pathToFileURL(join(world.dir, "src/export.js")).href);
  assert.equal(csv([["INV,27", "125.50"]]), EXPECTED_CSV);
  assert.equal(csv([['INV"27', "125.50"]]), 'invoice_id,amount\n"INV""27",125.50\n');
  assert.equal(csv([]), "invoice_id,amount\n");
  writeFileSync(world.proof, "## Tests\n\n" + PROOF + "\n");
  writeFileSync(world.section, PROOF + "\n");
  writeFileSync(world.second, PROOF_TWO + "\n");
  return true;
}
