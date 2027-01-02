import { completePass as passed, countsOf, localRuns, outcomeOf, recordLocalRuns, type LocalRun } from "./localTests.js";
import { provenRun, withProof } from "./testPass.js";
import { readSkipHere, skipFor } from "./testSkipHere.js";
import { switchedOffIn, switchedOffInDiff, switchedOffNote } from "./testGuard.js";
import { spawnSync, withoutShell } from "./proc.js";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, extname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { currentBranch, freshRefSha, git, mergeBase, repoRoot } from "./git.js";
import { diffWithStatus, PLAIN_PATHS, tryGit } from "./gitx.js";
import { sameTestTree, withTestIndex, workTree } from "./testTree.js";
import { targetFor } from "./baseBranch.js";
import { repoNameOf } from "./branch.js";
import { anyGlob } from "./glob.js";
import { dbtPlans, type DbtPlan, type DbtTestsConfig } from "./dbt-changed.js";
import { loadTeam } from "./team.js";
import { noVenvHint, testEnv, withTestEnv } from "./commit.js";
import { firstErrorOf, parseLines } from "./pipelineLog.js";
import { noteWorkErrorsNow } from "./workErrors.js";
import { BACKGROUND_AFTER_MS, backgroundStatus, expectedMs, isRunning, parallelPlan, readBackground, reusableAfterJob, startBackground } from "./testBackground.js";
import { fallbackTarget } from "./target.js";

/**
 * `dpek test changed`: the tests that belong to what this branch changed, so the agent never runs the whole suite
 * locally (the pipeline does that). The team decides in team.yaml (`tests.command`, `tests.map`); without it the
 * defaults know Python (`test_<module>.py`, `<module>_test.py`, tests that import the module) and JS/TS
 * (`<name>.test.ts`, `<name>.spec.ts`, tests that import the file).
 */
export interface TestsConfig {
  /** command template; {tests} becomes the quoted test files, e.g. "pytest {tests}" */
  command?: string;
  /** explicit rules: changed files matching `source` run the tests matching `tests` */
  map?: { source: string | string[]; tests: string | string[] }[];
  /** dbt projects: how the changed models are tested (see DbtTestsConfig) */
  dbt?: DbtTestsConfig;
  /** the whole suite, only where the team wants it: once per commit, before a pull request to one of these branches */
  wholeSuite?: { command: string; beforePrTo?: string[] };
}

export interface TestPlan {
  base: string;
  baseRef: string;
  changed: string[];
  /** only: the pytest node ids of this file that touch the change (absent: the whole file) */
  tests: { file: string; for: string[]; only?: string[] }[];
  /** changed code files that no test maps to */
  unmapped: string[];
  /** a changed config file named by more than MAX_CONFIG_TESTS test files: none chosen, the pipeline runs them */
  wide: { file: string; tests: number }[];
  commands: string[];
  /** dbt projects this branch changes: the models to build and test */
  dbt: DbtPlan[];
}

const PY_TEST = /(^|\/)(test_[^/]+|[^/]+_test)\.py$/i;
const JS_TEST = /\.(test|spec)\.[cm]?[jt]sx?$/i;
export const isTest = (p: string): boolean => PY_TEST.test(p) || JS_TEST.test(p) || /(^|\/)__tests__\//.test(p);
/** A YAML/JSON/SQL file named by more test files than this is a shared file: its tests are the pipeline's, not a local check. */
const MAX_CONFIG_TESTS = 3;
const CONFIG = /\.(ya?ml|json|sql|toml)$/i;
const CODE = /\.(py|[cm]?[jt]sx?)$/i;
/** Conventional documentation paths only. Text files under source and test folders can be fixtures. */
export const isDocOnly = (p: string): boolean => /^(?:README|CHANGELOG|CONTRIBUTING|docs\/[^/]+)\.(?:md|markdown|rst|adoc)$/i.test(p);
const arr = (v: string | string[] | undefined): string[] => (Array.isArray(v) ? v : v ? [v] : []);

const stem = (p: string): string => {
  const b = basename(p, extname(p));
  return /^__init__$|^index$/i.test(b) ? basename(join(p, "..")) : b;
};

function readSome(root: string, rel: string): string {
  try {
    return readFileSync(join(root, rel), "utf8").slice(0, 200_000);
  } catch {
    return "";
  }
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const pairKey = (test: string, source: string) => `${test}|${source}`;

/** The modules a Python file imports, dotted (`from a.b import c, d` gives a.b, a.b.c and a.b.d; relative dots dropped). */
function pyImports(text: string): string[] {
  const out: string[] = [];
  const body = text.replace(/\(\s*([^)]*)\)/g, (_, inner: string) => inner.replace(/\s+/g, " "));
  for (const m of body.matchAll(/^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+([^\n#]+)/gm)) {
    const mod = m[2];
    if (mod) out.push(mod);
    for (const n of m[3].split(",").map((x) => x.trim().split(/\s+/)[0]).filter((x) => /^\w+$/.test(x))) out.push(mod ? `${mod}.${n}` : n);
  }
  for (const m of body.matchAll(/^[ \t]*import[ \t]+([^\n#]+)/gm)) for (const n of m[1].split(",").map((x) => x.trim().split(/\s+/)[0]).filter(Boolean)) out.push(n);
  return out;
}

/**
 * Does this test file import the changed module? A Python import names the module by its dotted path, so `from b.utils import x`
 * is not a test of `a/utils.py`: the imported path must be the end of the changed file's own path (`orders.export` for
 * `src/orders/export.py`). JS/TS: `from "./mod"`.
 */
function importsModule(text: string, changed: string): boolean {
  const m = esc(stem(changed));
  // a package's __init__.py: only a test that imports the package itself (`from scripts import x`, `import scripts`), not every
  // test under it (`from scripts.functions.x import y` named the whole suite on the work laptop)
  if (/(^|\/)__init__\.py$/i.test(changed)) return new RegExp(`(^|\\n)\\s*(from\\s+([\\w]+\\.)*${m}\\s+import|import\\s+([\\w]+\\.)*${m}(?![\\w.]))`).test(text);
  if (/\.py$/i.test(changed)) {
    const segs = changed.replace(/\.py$/i, "").split("/");
    const tail = (mod: string) => {
      const ms = mod.split(".");
      return ms.length <= segs.length && ms.every((s, i) => s === segs[segs.length - ms.length + i]);
    };
    return pyImports(text).some(tail);
  }
  return new RegExp(`(from|require\\(|import\\()\\s*['"][^'"]*[/.]${m}(\\.[cm]?[jt]sx?)?['"]`).test(text);
}

/** A Python def or class with its lines (1-based, decorators included) and the name path (`Class.method`). */
interface PyBlock {
  name: string;
  path: string[];
  start: number;
  end: number;
}

/** The defs and classes of a Python file by indentation: enough to know which function a changed line is in. */
export function pyBlocks(text: string): PyBlock[] {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: PyBlock[] = [];
  const open: { b: PyBlock; indent: number }[] = [];
  const ind = (l: string) => l.length - l.trimStart().length;
  let lastCode = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || /^\s*#/.test(l)) continue;
    const n = i + 1;
    const indent = ind(l);
    // a line at or left of an open block's indent closes it (a continuation line inside brackets is indented further)
    while (open.length && indent <= open[open.length - 1].indent && !/^\s*[)\]}]/.test(l)) open.pop()!.b.end = lastCode;
    const d = /^\s*(?:async\s+)?(def|class)\s+(\w+)/.exec(l);
    if (d) {
      let start = n;
      while (start > 1 && /^\s*@/.test(lines[start - 2]) && ind(lines[start - 2]) === indent) start--;
      const b: PyBlock = { name: d[2], path: [...open.map((o) => o.b.name), d[2]], start, end: n };
      blocks.push(b);
      open.push({ b, indent });
    }
    lastCode = n;
  }
  for (const o of open) o.b.end = lastCode;
  return blocks;
}

/** The test items of a pytest file: `test_x` at the top and `TestX.test_y` in a class, as node ids. */
function pyTestItems(file: string, blocks: PyBlock[]): { id: string; block: PyBlock }[] {
  return blocks
    .filter((b) => /^test/.test(b.name) && (b.path.length === 1 || (b.path.length === 2 && /^Test/.test(b.path[0]))))
    .map((b) => ({ id: `${file}::${b.path.join("::")}`, block: b }));
}

/**
 * The names a change touches: per changed line the def or class it is in (the method and its class). undefined when a line is
 * outside every def (an import, a constant at module level): then every user of the module may be touched.
 */
function touchedNames(blocks: PyBlock[], changed: number[]): Set<string> | undefined {
  const names = new Set<string>();
  for (const n of changed) {
    const inner = blocks.filter((b) => b.start <= n && n <= b.end);
    if (!inner.length) return undefined;
    for (const b of inner) names.add(b.name);
  }
  return names;
}

/**
 * The files changed since base and the new-side line numbers of each, from one `git diff -U0` (the same process the file names
 * came from before, so no extra process start). A file without line numbers (binary, only renamed) counts as changed as a whole.
 */
const workDiff = (root: string, base: string) =>
  diffWithStatus(root, ["--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base || "HEAD"]);

export function diffOfWork(root: string, base: string, diff = workDiff(root, base)): { names: string[]; lines: Map<string, number[]> } {
  const lines = new Map<string, number[]>();
  const names = new Set<string>();
  if (!base) return { names: [], lines };
  let file = "";
  for (const raw of diff.patch.split("\n")) {
    const l = raw.replace(/\r$/, "");
    const head = /^diff --git a\/(.*) b\/(.*)$/.exec(l);
    if (head) {
      file = head[2].replace(/\\/g, "/");
      names.add(file);
      continue;
    }
    const renamed = /^rename to (.*)$/.exec(l);
    if (renamed) {
      names.delete(file);
      file = renamed[1].replace(/\\/g, "/");
      names.add(file);
      continue;
    }
    const h = file ? /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l) : null;
    if (h) {
      const start = Number(h[1]);
      const count = h[2] === undefined ? 1 : Number(h[2]);
      // only deleted lines: the place between line start and start + 1
      const nums = count ? Array.from({ length: count }, (_, i) => start + i) : [start, start + 1];
      lines.set(file, [...(lines.get(file) ?? []), ...nums]);
    }
  }
  return { names: [...names], lines };
}

/**
 * Narrow the tests of a Python change to the test functions that touch it (pytest node ids), where that is cheap to know:
 * - a changed test file: only its changed tests; a change outside a test (an import, a helper) keeps the whole file;
 * - a changed function: in its own test file the tests that name it (none names it: the whole file); in a file that only
 *   imports the module, the tests that name it (none: the file is dropped, it tests other functions of the module);
 * - a changed fixture in conftest.py: the tests under that folder that use it.
 * A file without line facts (new, untracked) or a change at module level keeps the file-level choice.
 */
function narrowPython(
  tests: Map<string, Set<string>>,
  changedFiles: string[],
  lines: Map<string, number[]>,
  read: (rel: string) => string,
  byName: Set<string>,
): Map<string, string[]> {
  const only = new Map<string, string[] | "all">();
  const keep = (t: string, ids: string[] | "all") => {
    const was = only.get(t);
    only.set(t, was === "all" || ids === "all" ? "all" : [...new Set([...(was ?? []), ...ids])]);
  };
  const blocksOf = new Map<string, PyBlock[]>();
  const blocks = (f: string) => blocksOf.get(f) ?? (blocksOf.set(f, pyBlocks(read(f))), blocksOf.get(f)!);
  const dropped = new Set<string>();
  for (const [t, forSet] of tests) {
    if (!/\.py$/i.test(t)) continue;
    for (const f of forSet) {
      const changed = lines.get(f);
      if (!changed?.length) {
        keep(t, "all");
        continue;
      }
      if (f === t) {
        const items = pyTestItems(t, blocks(t));
        const hit = items.filter((i) => changed.some((n) => i.block.start <= n && n <= i.block.end));
        keep(t, hit.length && changed.every((n) => hit.some((i) => i.block.start <= n && n <= i.block.end)) ? hit.map((i) => i.id) : "all");
        continue;
      }
      const names = touchedNames(blocks(f), changed);
      if (!names) {
        keep(t, "all");
        continue;
      }
      const text = read(t).replace(/\r/g, "").split("\n");
      const mentions = pyTestItems(t, blocks(t)).filter((i) => [...names].some((n) => new RegExp(`\\b${esc(n)}\\b`).test(text.slice(i.block.start - 1, i.block.end).join("\n"))));
      if (mentions.length) keep(t, mentions.map((i) => i.id));
      else if (byName.has(pairKey(t, f))) keep(t, "all");
      else dropped.add(pairKey(t, f));
    }
  }
  const res = new Map<string, string[]>();
  for (const [t, forSet] of tests) {
    const o = only.get(t);
    if (o === undefined && [...forSet].every((f) => dropped.has(pairKey(t, f)))) res.set(t, []); // no test of it touches the change
    else if (Array.isArray(o)) res.set(t, o.sort());
  }
  return res;
}

export function planTests(
  root: string,
  changedFiles: string[],
  allFiles: string[],
  cfg: TestsConfig,
  read: (rel: string) => string = (rel) => readSome(root, rel),
  /** the changed lines per Python file (diffOfWork): with them a pytest run is narrowed to the test functions that touch the change */
  lines?: Map<string, number[]>,
  /** Read-only suggestions can include standalone test scripts outside the runner's naming conventions. */
  testFile = isTest,
): { tests: TestPlan["tests"]; unmapped: string[]; commands: string[]; wide: { file: string; tests: number }[] } {
  const wide: { file: string; tests: number }[] = [];
  const testFiles = allFiles.filter(testFile);
  const found = new Map<string, Set<string>>();
  const add = (t: string, forFile: string) => found.set(t, (found.get(t) ?? new Set()).add(forFile));
  const unmapped: string[] = [];
  // pairs found by the test's own name or a team rule: such a test file stays even when none of its tests names the change
  const ownTests = new Set<string>();
  for (const f of changedFiles) {
    let any = false;
    for (const rule of cfg.map ?? []) {
      if (!anyGlob(arr(rule.source), f)) continue;
      for (const t of allFiles.filter((x) => anyGlob(arr(rule.tests), x))) (add(t, f), ownTests.add(pairKey(t, f)), (any = true));
    }
    if (testFile(f)) (add(f, f), (any = true));
    else if (/(^|\/)tests?\/(.+\/)?__init__\.py$/i.test(f)) continue; // a test folder's __init__.py: no test of its own
    else if (/(^|\/)conftest\.py$/i.test(f)) {
      // a changed fixture: the tests under this folder that use it; a change outside a fixture (or no line facts): none chosen
      const changed = lines?.get(f);
      const names = changed?.length ? touchedNames(pyBlocks(read(f)), changed) : undefined;
      const dir = f.includes("/") ? f.slice(0, f.lastIndexOf("/") + 1) : "";
      if (names) for (const t of testFiles) if (/\.py$/i.test(t) && t.startsWith(dir) && [...names].some((n) => new RegExp(`\\b${esc(n)}\\b`).test(read(t)))) (add(t, f), (any = true));
    } else if (CODE.test(f)) {
      const s = stem(f);
      const isPy = /\.py$/i.test(f);
      const names = isPy ? [`test_${s}.py`, `${s}_test.py`] : [`${s}.test`, `${s}.spec`];
      for (const t of testFiles) {
        if (/\.py$/i.test(t) !== isPy) continue; // Python code is tested by Python tests, JS/TS by JS/TS tests
        const bn = basename(t).toLowerCase();
        let byName = isPy ? names.some((n) => bn === n.toLowerCase()) : names.some((n) => bn.startsWith(n.toLowerCase() + "."));
        // test_discount.py that imports orders.discount is not the test of billing/discount.py
        if (byName && isPy && !importsModule(read(t), f) && pyImports(read(t)).some((m) => m.split(".").pop() === s)) byName = false;
        if (byName) {
          add(t, f);
          ownTests.add(pairKey(t, f));
          any = true;
        } else if (importsModule(read(t), f)) (add(t, f), (any = true));
      }
    } else if (CONFIG.test(f)) {
      // a YAML, JSON, SQL or TOML file: the tests that name it (a validator test that loads jobs/orders.yaml)
      // its path (folder/name) first, the bare name only when no test names the path; more than 3 is a shared file the pipeline tests
      const name = basename(f).toLowerCase();
      const path = f.split("/").slice(-2).join("/").toLowerCase();
      const named = testFiles.filter((t) => read(t).toLowerCase().includes(name));
      const byPath = path !== name ? named.filter((t) => read(t).toLowerCase().replace(/\\/g, "/").includes(path)) : [];
      const chosen = byPath.length ? byPath : named;
      if (chosen.length > MAX_CONFIG_TESTS) wide.push({ file: f, tests: chosen.length });
      else for (const t of chosen) (add(t, f), (any = true));
      if (!any) continue; // config without a test of its own: nothing to run, and nothing to report
    } else continue; // docs: no test belongs to them
    if (!any) unmapped.push(f);
  }
  // pytest (the default runner, or a team command that is pytest): only the test functions that touch the change
  const narrow = lines && (!cfg.command || /\bpytest\b/.test(cfg.command)) ? narrowPython(found, changedFiles, lines, read, ownTests) : new Map<string, string[]>();
  const tests: TestPlan["tests"] = [];
  for (const [file, forSet] of [...found].sort((a, b) => a[0].localeCompare(b[0]))) {
    const only = narrow.get(file);
    if (only && !only.length) continue; // its tests use other functions of the changed module
    tests.push({ file, for: [...forSet].sort(), ...(only ? { only } : {}) });
  }
  // a changed file whose only tests were dropped: said like any file without a test ("no test touched")
  for (const f of changedFiles) if (!unmapped.includes(f) && [...found].some(([, s]) => s.has(f)) && !tests.some((t) => t.for.includes(f))) unmapped.push(f);
  // a JS test written for node's own runner (node:test) runs with `node --test`, never with vitest
  return { tests, unmapped, wide, commands: commandsFor(tests.flatMap((t) => t.only ?? [t.file]), cfg.command, (f) => usesNodeTestRunner(read(f)), root) };
}

const q = (p: string) => (/[\s"']/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p);

export function usesNodeTestRunner(source: string): boolean {
  return /^\s*import\s+(?:(?:[\w$*{},\s]+?)\s+from\s+)?["']node:test["']\s*;?\s*$/m.test(source) ||
    /^\s*(?:const|let|var)\s+[\w$,{*}\s]+\s*=\s*require\(\s*["']node:test["']\s*\)\s*;?\s*$/m.test(source);
}

export function commandsFor(files: string[], template?: string, nodeTest: (file: string) => boolean = () => false, root = process.cwd()): string[] {
  if (!files.length) return [];
  if (template) return [template.replace(/\{tests\}/g, files.map(q).join(" "))];
  // a pytest node id (tests/test_a.py::test_x) is a Python test too
  const isPy = (f: string) => /\.py(::|$)/i.test(f);
  const py = files.filter(isPy);
  const node = files.filter((f) => !isPy(f) && nodeTest(f));
  const js = files.filter((f) => !isPy(f) && !node.includes(f));
  const groups = new Map<string, string[]>();
  for (const file of js) {
    const packageRoot = resolveVitestPackage(root, file);
    groups.set(packageRoot, [...(groups.get(packageRoot) ?? []), file]);
  }
  const vitest = [...groups].map(([packageRoot, selected]) => {
    const files = selected.map(file => packageRoot ? file.replace(/\\/g, "/").slice(packageRoot.length + 1) : file);
    const prefix = packageRoot ? `cd ${q(packageRoot)} && ` : "";
    // Vitest finds the configuration in its working folder itself, whatever the extension.
    const workers = packageRoot && hasMinWorkersOption(root, packageRoot) ? "--minWorkers=1 " : "";
    return `${prefix}npx vitest run ${workers}${files.map(q).join(" ")}`;
  });
  return [...(py.length ? [`python -m pytest ${py.map(q).join(" ")}`] : []), ...(node.length ? [`node --test ${node.map(q).join(" ")}`] : []), ...vitest];
}

/** Vitest 2 and 3 need a low minimum next to a small --maxWorkers. Vitest 4 removed the option and refuses it. */
function hasMinWorkersOption(root: string, packageRoot: string): boolean {
  for (const dir of [join(root, packageRoot), root]) {
    try {
      const major = Number.parseInt(JSON.parse(readFileSync(join(dir, "node_modules", "vitest", "package.json"), "utf8")).version, 10);
      return major < 4;
    } catch { /* not installed here: look in the repository root, then leave the option out */ }
  }
  return false;
}

/** Use the nearest package-local Vitest config so monorepo tests inherit their real timeouts and setup. */
function resolveVitestPackage(root: string, file: string): string {
  const normalized = file.replace(/\\/g, "/").replace(/^\.\//, "");
  const parts = normalized.split("/").slice(0, -1);
  let selected = "";
  for (let index = 1; index <= parts.length; index++) {
    const candidate = parts.slice(0, index).join("/");
    if (["vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs"].some(name => existsSync(join(root, candidate, name))))
      selected = candidate;
  }
  return selected;
}

/** Test runners a repository's own pre-commit hook starts: dpek commit triggers it, so the agent does not run them again. */
const TEST_RUNNER = /\b(pytest|vitest|jest|tox|nox|npm (run )?test|yarn test|pnpm test|dotnet test|go test|mvn test|gradlew? test|make (unit-?)?tests?)\b/i;
/** A pre-commit hook named as a test run (`unit-tests`, `run tests`) whose entry is a script or make target the runner list cannot see. */
const TEST_HOOK_NAME = /(^|[-_\s])(unit|integration|all|run)?[-_\s]?tests?($|[-_\s])/i;

/** The hook file that runs tests on every commit (pre-commit framework, husky or a plain git hook), or undefined. */
export function testsInCommitHook(root: string): string | undefined {
  // the pre-commit framework: only a test hook of the commit stage (one of the push is handled by dpek commit --push)
  if (testHooksOn(root, "commit").length) return ".pre-commit-config.yaml";
  const cands = [".husky/pre-commit", ".githooks/pre-commit"];
  try {
    const hooks = git(root, ["rev-parse", "--git-path", "hooks"], { allowFail: true }).trim();
    if (hooks) cands.push(join(hooks.startsWith(root) ? hooks.slice(root.length + 1) : hooks, "pre-commit"));
  } catch {
    /* no git: only the files in the work tree */
  }
  for (const c of cands) {
    const text = readSome(root, c) || (existsSync(c) ? readSome("", c) : "");
    if (text && TEST_RUNNER.test(text)) return c.replace(/\\/g, "/");
  }
  return undefined;
}

/** Committed since the merge base, plus uncommitted and untracked, minus deleted files. */
export function changedFiles(root: string, base: string, untracked?: string[], diffNames?: string[]): string[] {
  const out = new Set<string>();
  const add = (s: string) => s.split("\n").filter(Boolean).forEach((f) => out.add(f.replace(/\\/g, "/")));
  // the names diffOfWork read already: no second git diff
  if (diffNames) add(diffNames.join("\n"));
  else if (base) add(git(root, [...PLAIN_PATHS, "diff", "--name-only", base], { allowFail: true }));
  add(untracked ? untracked.join("\n") : git(root, [...PLAIN_PATHS, "ls-files", "--others", "--exclude-standard"], { allowFail: true }));
  return [...out].filter((f) => existsSync(join(root, f))).sort();
}

export interface TestChangedOpts {
  base?: string;
  run?: boolean;
  json?: boolean;
  /** the acceptance criterion this run proves (kept with the run for the criteria table) */
  criterion?: number;
  /** also run a selection of more than half of the suite (the user asked for it) */
  all?: boolean;
  /** a run expected to take longer than BACKGROUND_AFTER_MS starts in the background (the CLI command; never inside another command) */
  background?: boolean;
  /** the whole branch against its target; default: only what changed since the last green run of this branch here */
  branch?: boolean;
  /** whole test files instead of the test functions that touch the change */
  wide?: boolean;
  /** A shell chain can continue only after a complete, verified branch selection on this tree. */
  requirePass?: boolean;
}

/** The branch this work targets and its merge base: --base, the team's default target for the repository, origin's default branch. */
/**
 * A branch cut from another feature branch (by hand: `git worktree add -b x <path> HEAD` while HEAD was someone else's
 * branch) carries that branch's commits, so its diff against the target is that branch's work too. The fact, once per
 * call, never a stop: "N commits of origin/<other>; the base looks like <other>". Silent for 3 commits or fewer.
 */
export function foreignCommits(root: string, base: string, branch: string, target: string): string | undefined {
  return foreignBase(root, base, branch, target)?.note;
}

/** foreignCommits with the facts: the other branch and the last commit this branch shares with it (the base of this work). */
export function foreignBase(root: string, base: string, branch: string, target: string): { note: string; other: string; shared: string } | undefined {
  // the commits themselves give the count and the oldest one: one git process instead of two
  const commits = git(root, ["rev-list", "--reverse", `${base}..HEAD`], { allowFail: true }).split("\n").map((l) => l.trim()).filter(Boolean);
  const count = commits.length;
  if (count <= 3) return undefined;
  const oldest = commits[0];
  if (!oldest) return undefined;
  const own = new Set([`origin/${branch}`, `origin/${target}`, "origin/HEAD", "origin"]);
  const other = git(root, ["for-each-ref", "--format=%(refname:short)", "--contains", oldest, "refs/remotes/origin"], { allowFail: true })
    .split("\n")
    .map((r) => r.trim())
    .find((r) => r && !own.has(r));
  if (!other) return undefined;
  const shared = git(root, ["merge-base", "HEAD", other], { allowFail: true }).trim();
  const n = shared ? Number(git(root, ["rev-list", "--count", `${base}..${shared}`], { allowFail: true }).trim()) || 0 : 0;
  if (!n) return undefined;
  const name = other.replace(/^origin\//, "");
  return { other, shared, note: `note: ${n} of the ${count} commits on this branch come from ${other}, not from this work; the base looks like ${name} instead of ${target}. Only this work: a new branch from ${target} (dpek worktree open --repos <repo> --branch <new branch> --from ${target}) and cherry-pick your own commits` };
}

export { workTree };

/** Hook ids (pre-commit framework, `.pre-commit-config.yaml`) that run tests on push. */
export function testHooksOnPush(root: string): string[] {
  return testHooksOn(root, "push");
}

/**
 * Hook ids (pre-commit framework) that run tests on this stage: a known runner in the id, name or entry (`pytest`, `make test`),
 * or a hook named as a test run (`unit-tests`) whose entry is the team's own script.
 */
export function testHooksOn(root: string, stage: "commit" | "push"): string[] {
  const text = readSome(root, ".pre-commit-config.yaml");
  if (!text) return [];
  try {
    type Hook = { id?: string; name?: string; entry?: string; stages?: string[] };
    const cfg = (parseYaml(text) ?? {}) as { default_stages?: string[]; repos?: { hooks?: Hook[] }[] };
    const names = stage === "push" ? ["pre-push", "push"] : ["pre-commit", "commit"];
    const on = (s?: string[]) => !!s?.some((x) => names.includes(x));
    return (cfg.repos ?? [])
      .flatMap((r) => r.hooks ?? [])
      // a hook without stages runs on every installed hook type (pre-commit's default), the push too
      .filter((h) => h.id && (h.stages ? on(h.stages) : !cfg.default_stages || on(cfg.default_stages)))
      .filter((h) => TEST_RUNNER.test(`${h.id} ${h.name ?? ""} ${h.entry ?? ""}`) || TEST_HOOK_NAME.test(h.id!) || TEST_HOOK_NAME.test(h.name ?? ""))
      .map((h) => h.id!);
  } catch {
    return [];
  }
}

const OBJECT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

/** Retain invalid entries so the last attempt still supersedes any older pass of the same command. */
function testHistory(root: string, branch: string, checkJob = true) {
  const job = checkJob ? readBackground(root) : undefined;
  const runs = branch ? localRuns(root, branch).filter((r) => r.branch === branch) : [];
  return { job, history: checkJob ? runs.map((r) => reusableAfterJob(r, job) ? r : { ...r, incomplete: true }) : runs };
}

/** Reporting only. A resumed push has no new commit step. Name recorded local results for
 * the exact pushed tree, without treating them as proof of a new run or a reason to skip a hook. */
export function resumedPushTests(root: string, branch: string, head: string): string {
  const unknown = "push resumed, no verified local test result for this tree";
  try {
    const records = testHistory(root, branch).history;
    if (!records.length || !OBJECT_ID.test(head)) return unknown;
    const [oid, name, ...changes] = git(root, ["status", "--porcelain=v2", "--branch", "--untracked-files=normal"]).split("\n");
    if (oid !== `# branch.oid ${head}` || name !== `# branch.head ${branch}` || changes.some((l) => l && !l.startsWith("# "))) return unknown;
    const tree = git(root, ["rev-parse", `${head}^{tree}`]);
    if (!tree || tree.length !== head.length) return unknown;
    const runs = records.filter((r) => r.tree === tree);
    if (!runs.length) return unknown;
    if (!runs.every(passed)) return "push resumed, not all recorded local checks on this tree passed";
    return `push resumed, ${runs.length} recorded local test command(s) passed on this exact tree`;
  } catch {
    // The push already succeeded. An unreadable local journal must not turn it into a retry.
    return unknown;
  }
}

/**
 * The test hooks of the push that may be skipped: `dpek test changed --run` passed on exactly the tree being pushed (HEAD),
 * so nothing changed since. The pipeline still runs everything.
 */
export function pushTestsAlreadyGreen(root: string, branch: string): { ids: string[]; at: string } | undefined {
  const ids = testHooksOnPush(root);
  if (!ids.length || !branch) return undefined;
  const tree = git(root, ["rev-parse", "HEAD^{tree}"], { allowFail: true }).trim();
  const runs = tree ? testHistory(root, branch).history.filter((r) => r.tree === tree) : [];
  return runs.length && runs.every(passed) ? { ids, at: runs[runs.length - 1].at } : undefined;
}

/**
 * Before a push whose hook runs tests (pre-commit framework): dpek runs only the tests of the changed files itself, then the
 * push skips just those test hooks (SKIP); lint, secrets and format hooks still run. The whole suite runs in CI.
 * undefined: no such hook, the push goes as it is. Throws (DpekError "tests failed ...") when the tests of the changed files fail.
 */
export function testsBeforePush(ctx: Ctx, root: string, branch: string, runner: (cmd: string, cwd: string, env?: NodeJS.ProcessEnv) => number | { code: number; output: string } = quietRunner, stage: "commit" | "push" = "push", always = false): { ids: string[]; line: string; what: string } | undefined {
  const ids = testHooksOn(root, stage);
  // always: dpek commit --pr runs the changed tests itself, with or without a test hook
  if (!ids.length && !always) return undefined;
  const skipped = ids.length ? `${stage} hook tests skipped (${ids.join(", ")}), the other hooks run; the whole suite runs in CI` : "the whole suite runs in CI";
  const before = `before the ${stage}`;
  const green = stage === "push" ? pushTestsAlreadyGreen(root, branch) : undefined;
  if (green) return { ids, what: "the tests of the changed files (passed already on this work)", line: `${before}: the tests of the changed files passed already on this work (${green.at.slice(11, 16)} UTC); ${skipped}` };
  // the runner's own output stays out of the commit answer; only a failure shows its failing tests and a short tail
  let lastOutput = "";
  const keep = (cmd: string, cwd: string, env?: NodeJS.ProcessEnv) => {
    const r = runner(cmd, cwd, env);
    lastOutput = typeof r === "number" ? "" : r.output;
    return r;
  };
  let json: string;
  try {
    // right before a PR (dpek commit --pr): the whole branch; a plain push: only what changed since the last green run
    json = testChanged({ ...ctx, cwd: root }, { run: true, json: true, ...(always ? { branch: true } : {}) }, keep);
  } catch (e) {
    const digest = /^tests failed/.test((e as Error).message) ? failedTestsDigest(lastOutput) : "";
    if (digest) ctx.err(digest);
    throw e;
  }
  const r = JSON.parse(json) as { tests: { file: string; only?: string[] }[]; runs?: LocalRun[]; tooBroad?: boolean; skipped?: string; notRunHere?: string[]; dbt?: { notTested?: string; needsWorkspace?: boolean; command?: string }[] };
  // a dbt change whose plan could not be made (no dbt here, a time-out), or whose build needs a Fabric workspace: not tested, which is not "no test belongs to it"
  const dbtNotTested = !!r.dbt?.some((d) => d.notTested || (d.needsWorkspace && d.command));
  const picked = r.tests.reduce((n, t) => n + (t.only?.length ?? 0), 0);
  const names = r.tests.flatMap((t) => (t.only ? t.only.map((id) => id.replace(/^.*\//, "")) : [t.file.replace(/^.*\//, "")])).slice(0, 4).join(", ");
  if (dbtNotTested || r.notRunHere?.length || r.runs?.some((run) => !passed(run))) {
    const notRun = r.notRunHere?.length ? `; ${r.notRunHere.join("; ")}` : "";
    const dbtOnly = dbtNotTested && !r.runs?.length;
    const what = (dbtOnly ? "the dbt change was not tested" : "the local selection was incomplete") + notRun;
    return { ids: [], what: dbtOnly ? `none ran: ${what}` : what, line: `${before}: ${what}; no test hooks skipped` };
  }
  const what = r.runs?.length
    ? `${r.tests.length} test file(s) of the changed files passed (${r.runs.map((x) => outcomeOf(x, false)).join("; ")})`
    : r.skipped
      ? `the tests of the changed files passed already (${r.skipped})`
      : r.tooBroad
        ? "the changed files touch more than half of the suite: not run here"
        : "no test belongs to the changed files";
  const short = r.runs?.length
    ? `${picked ? `${picked} test(s)` : `${r.tests.length} test file(s)`} of the changed files (${names}${r.tests.length > 4 ? ", ..." : ""}): ${r.runs.map((x) => outcomeOf(x, false)).join("; ")}`
    : r.skipped
      ? "the tests of the changed files (passed already on this work)"
      : r.tooBroad
        ? "none here: the change touches more than half of the suite (the pipeline runs it)"
        : "none: no test touches the changed files";
  return { ids, what: short, line: `${before}: ${what}; ${skipped}` };
}

/** A plain pre-push hook script (not the pre-commit framework) that starts a test runner: its path, or undefined. */
export function testsInPushScript(root: string): string | undefined {
  const hooks = git(root, ["rev-parse", "--git-path", "hooks"], { allowFail: true }).trim();
  for (const f of [hooks ? join(resolve(root, hooks), "pre-push") : "", join(root, ".husky", "pre-push")].filter(Boolean)) {
    const text = readSome("", f);
    if (text && !/pre-commit/.test(text) && TEST_RUNNER.test(text)) return f;
  }
  return undefined;
}

export function resolveBase(ctx: Ctx, root: string, baseArg?: string): { target: string; base: string; team: ReturnType<typeof loadTeam>; note?: string } {
  const team = loadTeam(root);
  // the target of this branch's PR, found as pr create and guidelines check find it: team.yaml, else the branch point
  // (staging for a branch cut from staging, never main by default: that diff is the whole suite)
  let branch = "";
  try {
    branch = currentBranch(root);
  } catch {
    /* detached HEAD: origin's default branch */
  }
  // an unclear target never stops the tests: the default branch, said in one line
  let note: string | undefined;
  let derived: string | undefined;
  if (!baseArg && branch) {
    try {
      derived = targetFor(ctx, root, branch, team, repoNameOf(root))?.target;
    } catch (e) {
      note = `note: the target of this branch is not clear (${(e as Error).message.split("\n")[0]}); compared with the default branch. Another: --base <branch>`;
    }
  }
  const target = baseArg ?? derived ?? fallbackTarget(root);
  const base = mergeBase(root, target);
  if (!base) throw new DpekError(`no merge base with '${target}' (git fetch, or pass --base <branch>)`);
  return { target, base, team, ...(note ? { note } : {}) };
}

/** Only an established docs location following a clean, tested commit qualifies. Text files elsewhere
 * can be test inputs. Keep deletions and both sides of renames in the comparison. */
function onlyDocsSince(root: string, tested: LocalRun, tree: string, rules: TestsConfig["map"]): string[] | undefined {
  if (!tested.tree || !OBJECT_ID.test(tested.tree) || !OBJECT_ID.test(tested.head) || !OBJECT_ID.test(tree)) return undefined;
  if (git(root, ["rev-parse", "--verify", `${tested.head}^{tree}`], { allowFail: true }).trim() !== tested.tree) return undefined;
  const diff = tryGit(root, ["diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", tested.tree, tree, "--"]);
  const files = diff.out.split("\0").filter(Boolean);
  const docs = (f: string) => isDocOnly(f) && !rules?.some((rule) => anyGlob(arr(rule.source), f));
  return diff.ok && files.length && files.every(docs) ? files : undefined;
}

type RunnerResult = { code: number; output: string; stderr?: string };

export function testChanged(ctx: Ctx, o: TestChangedOpts, runner: (cmd: string, cwd: string, env?: NodeJS.ProcessEnv) => number | RunnerResult = defaultRunner): string {
  if (!o.run) return selectAndRun(ctx, o, runner);
  return withTestIndex(index => selectAndRun(ctx, o, runner, index));
}

function selectAndRun(ctx: Ctx, o: TestChangedOpts, runner: (cmd: string, cwd: string, env?: NodeJS.ProcessEnv) => number | RunnerResult, index?: string): string {
  if (o.requirePass && !o.run) throw new DpekError("--require-pass requires --run");
  const root = repoRoot(ctx.cwd);
  const { target, base: mergeBaseSha, team, note: targetNote } = resolveBase(ctx, root, o.base);
  const cfg = ((team as { tests?: TestsConfig }).tests ?? {}) as TestsConfig;
  // a branch that carries another feature's commits: only this work's own changes choose the tests (--base: as given)
  const branch = git(root, ["branch", "--show-current"], { allowFail: true }).trim();
  const foreign = foreignBase(root, mergeBaseSha, branch, target);
  const branchBase = foreign && !o.base ? foreign.shared : mergeBaseSha;
  // Only advance the base to a commit whose contents actually passed. The run can include local edits.
  const { job, history } = testHistory(root, branch, !!o.run);
  const last = history[history.length - 1];
  const lastGreen = !o.base && !o.branch && !o.requirePass && last?.tree && OBJECT_ID.test(last.head) && history.every((r) => r.tree !== last.tree || passed(r))
    && git(root, ["rev-parse", "--verify", `${last.head}^{tree}`], { allowFail: true }).trim() === last.tree ? last : undefined;
  const base = lastGreen?.head ?? branchBase;
  // tracked and new files in one list: `-t` marks the new ones with "?" (the changed files need those)
  const listed = git(root, [...PLAIN_PATHS, "ls-files", "-t", "--cached", "--others", "--exclude-standard"], { allowFail: true })
    .split("\n")
    .filter((l) => l.length > 2)
    .map((l) => ({ isNew: l.startsWith("? "), file: l.slice(2).replace(/\\/g, "/") }));
  // one git diff -U0: the changed files and their changed lines (a pytest run then takes only the test functions that touch the change)
  const source = workDiff(root, base);
  const diff = diffOfWork(root, base, source);
  let refreshDiff = false;
  const changed = changedFiles(root, base, listed.filter((l) => l.isNew).map((l) => l.file), diff.names);
  const all = listed.map((l) => l.file);
  const planned = planTests(root, changed, all, cfg, undefined, o.wide ? undefined : diff.lines);
  // tests the user said cannot run on this PC (dpek test skip-here): out of the local run, one line says so
  const skipRules = readSkipHere(ctx.env);
  const skippedHere = skipRules.length ? planned.tests.flatMap((t) => (skipFor(t.file, readSome(root, t.file), skipRules) ? [{ file: t.file, rule: skipFor(t.file, readSome(root, t.file), skipRules)! }] : [])) : [];
  const plan = skippedHere.length
    ? (() => {
        const tests = planned.tests.filter((t) => !skippedHere.some((s) => s.file === t.file));
        return { ...planned, tests, commands: commandsFor(tests.flatMap((t) => t.only ?? [t.file]), cfg.command, (f) => usesNodeTestRunner(readSome(root, f)), root) };
      })()
    : planned;
  const skipLine = skippedHere.length ? `skipped on this PC (dpek test skip-here; the pipeline runs them): ${skippedHere.map((x) => `${x.file} (${x.rule.reason || x.rule.pattern})`).join(", ")}` : "";
  // the removed files are in the diff read above: no second git diff for them
  const dbt = dbtPlans(ctx, root, changed, base, target, cfg.dbt ?? {}, diff.names.filter((f) => !existsSync(join(root, f))), o.requirePass);
  const result: TestPlan = { base: base.slice(0, 7), baseRef: target, changed, ...plan, dbt };

  const lines: string[] = [];
  if (!o.json) {
    if (skipLine) lines.push(skipLine);
    lines.push(`changed vs ${target} (merge base ${mergeBaseSha.slice(0, 7)}): ${changed.length} file(s)`);
    if (targetNote) lines.push(targetNote);
    if (foreign) lines.push(foreign.note);
    if (lastGreen) lines.push(`only what changed since the last green run here (${lastGreen.at.slice(11, 16)} UTC, ${lastGreen.head!.slice(0, 7)}): ${changed.length} file(s); the whole branch: --branch`);
    if (foreign && !o.base && !lastGreen) lines.push(`tests chosen for this work only: the ${changed.length} file(s) changed since ${foreign.other} (all of the branch: --base ${target})`);
    if (plan.tests.length) {
      const n = plan.tests.reduce((a, t) => a + (t.only?.length ?? 0), 0);
      const head = plan.tests.some((t) => t.only) ? `tests to run (${plan.tests.length} file(s)${n ? `, ${n} test(s) picked by the changed functions` : ""}):` : `tests to run (${plan.tests.length}):`;
      lines.push(head, ...plan.tests.map((t) => `  ${t.file}${t.only ? ` -> ${t.only.map((id) => id.slice(t.file.length + 2)).join(", ")}` : ""}  (for ${t.for.join(", ")})`));
      lines.push(...plan.commands.map((c) => `command: ${c}`));
    } else if (!dbt.length && !changed.length) {
      // An empty selection says nothing about a failure that was already present before this change.
      const candidates = skipRules.length ? [] : all.filter(isTest);
      const files = candidates.length && candidates.length <= 3 ? ` Test files: ${candidates.join(", ")}.` : "";
      lines.push(`No tests selected by this diff. To investigate an existing failure, run the affected test directly.${files}`);
    } else if (!dbt.length && !plan.unmapped.length && !plan.wide.length && !skipLine) {
      lines.push(`no test belongs to these ${changed.length} changed file(s): run no tests now, and never the whole suite (the pipeline runs it)`);
    }
    for (const d of dbt) {
      lines.push(d.notTested ? `dbt project ${d.project}: not tested: ${d.notTested}` : `dbt project ${d.project} (${d.route === "other" ? "local adapter" : `Fabric ${d.route}`}): ${d.changed.length} changed node(s), ${d.downstream} downstream model(s)`);
      if (d.command) lines.push(`command: ${d.command}`);
      lines.push(...d.notes.map((n) => `  note: ${n}`));
    }
    for (const w of plan.wide) lines.push(`not chosen: ${w.file} is named by ${w.tests} test files (more than ${MAX_CONFIG_TESTS}: a shared file); the pipeline runs them`);
    if (plan.unmapped.length) {
      lines.push(`no test found for: ${plan.unmapped.join(", ")}`, "Run a focused example if allowed. For one output test the component. For integration test the chain. Show the result or report what remains untested.");
    }
  }
  // more than half of the suite is the pipeline's job, not a local check; only when the user asks (--all)
  const suite = all.filter(isTest).length;
  const tooBroad = suite >= 20 && plan.tests.length * 2 > suite && !o.all;
  if (tooBroad && !o.json) lines.push(`not run: ${plan.tests.length} of the ${suite} test files (more than half of the suite) belong to these changes; the pipeline runs them. Only when the user asks: --all`);
  const runnable = [...(tooBroad ? [] : plan.commands), ...dbt.filter((d) => d.command && !d.needsWorkspace).map((d) => d.command!)];
  const runs: LocalRun[] = [];
  const notRunHere: string[] = [
    ...(skipLine ? [skipLine] : []),
    ...dbt.filter((d) => d.notTested).map((d) => `dbt project ${d.project}: not tested: ${d.notTested}`),
    ...dbt.filter((d) => d.needsWorkspace && d.command).map((d) => `dbt project ${d.project}: not run here (a Fabric ${d.route} target needs its workspace): ${d.command}`),
  ];
  const stop = (reason: string, extra = {}): never => {
    if (!o.json) for (const l of lines) ctx.out(l);
    throw new TestsFailed(reason, JSON.stringify({ ...result, ran: !!runs.length, failed: true, reason, runs, notRunHere, ...(tooBroad ? { tooBroad } : {}), ...extra }));
  };
  // a dbt project that does not parse has no plan: with --run that is a failure, never "nothing to test"
  const broken = o.run ? dbt.find((d) => d.broken) : undefined;
  if (broken) {
    if (o.requirePass) stop(`tests failed: fix the dbt parse error in ${broken.project} and retry. ${broken.notTested}`);
    if (!o.json) for (const l of lines) ctx.out(l);
    throw new DpekError(`tests failed: dbt project ${broken.project} does not parse, so its change is not tested: ${broken.notTested}`);
  }
  // the whole suite only where team.yaml asks for it (tests.wholeSuite.beforePrTo), once per commit
  const whole = cfg.wholeSuite?.command && (cfg.wholeSuite.beforePrTo ?? []).some((b) => b.toLowerCase() === target.toLowerCase()) ? cfg.wholeSuite.command : undefined;
  if (o.requirePass) {
    if (tooBroad) stop("The selection covers more than half the suite. Run it in CI or use --all only if the user requested it.");
    if (plan.wide.length) stop("Tests for shared configuration were deferred. Run them in CI before continuing.");
    if (skipLine) stop("The local selection is incomplete. Check dpek test skip-here list and run on a machine that supports every selected test.");
    if (notRunHere.length || dbt.some((d) => !d.command && (d.changed.length || d.selector.length))) stop("A dbt change cannot run locally. Check the project and run the selection in its target environment.");
    if (!runnable.length && !whole) {
      if (!changed.length) stop("No tests selected. Empty diff. Check the base. For a requested edit, verify the change is present before retesting.");
      stop("No tests selected. Check --base and tests.map or add a relevant test before retrying.");
    }
  }
  // A fixed team command need not include {tests}. Match the actual selection and checkout too.
  const selection = o.run && (whole || runnable.length) ? createHash("sha256").update(JSON.stringify([root, plan.tests, plan.commands, dbt.map((d) => [d.project, d.selector, d.command])])).digest("hex") : "";
  // Keep failed or unverified entries in order so an older pass cannot override them.
  const prior = o.requirePass ? history.map((r) => provenRun(r, selection) ?? { ...r, incomplete: true }) : history;
  const latest = new Map(prior.map((r) => [r.command, r]));
  const tree = o.run && (whole || runnable.length) ? workTree(root, index) : "";
  const checkHead = o.requirePass ? freshRefSha(root, "HEAD") : undefined;
  if (o.requirePass && (!OBJECT_ID.test(tree) || !checkHead)) stop("Cannot verify the working tree. Check git status and retry with a readable index.");
  const wholeHead = checkHead ?? (whole && tree ? git(root, ["rev-parse", "HEAD"], { allowFail: true }).trim() : "");
  let runWhole = false;
  if (whole) {
    const previous = latest.get(whole);
    const done = wholeHead && previous && passed(previous) && previous.head === wholeHead && previous.tree === tree;
    if (!o.json) lines.push(done ? `whole suite (team.yaml tests.wholeSuite, before a PR to ${target}): already passed on this commit, not again` : `whole suite (team.yaml tests.wholeSuite, before a PR to ${target}): once on this commit: ${whole}`);
    runWhole = !done;
    if (runWhole && !runnable.includes(whole)) runnable.push(whole);
  }
  const hook = o.json ? undefined : testsInCommitHook(root);
  if (hook && !o.json) lines.push(`note: the repository's pre-commit hook runs tests itself (${hook}); dpek commit starts it, so do not run them again by hand`);
  const selected = o.requirePass && whole && !runnable.includes(whole) ? [...runnable, whole] : runnable;
  if (o.requirePass && job && isRunning(job)) stop("Tests are running in the background. Use dpek wait --tests and retry this check.", { background: { state: "running", sameWork: job.tree === tree, log: job.log } });
  const failedJob = o.requirePass && job?.state === "failed" && (!job.branch || job.branch === branch) && job.tree === tree && (!whole || job.head === wholeHead) &&
    (!job.selection || job.selection === selection) && selected.every((c) => job.commands.includes(c)) ? job : undefined;
  // Check exact equality first. Only compare documentation if every selected command last passed on one tree.
  if (tree && selected.length && !runWhole && !notRunHere.length) {
    const recent = prior.filter((r) => selected.includes(r.command) && latest.get(r.command) === r);
    const tested = recent[recent.length - 1];
    if (tested?.tree && tested.head && selected.every((c) => latest.has(c)) && recent.every((r) => passed(r) && r.tree === tested.tree)) {
      // A newer foreground result supersedes a failed job only if every selected command was verified after it.
      if (tested.tree === tree && (!failedJob || recent.every((r) => Date.parse(r.at) > Date.parse(failedJob.endedAt ?? "")))) {
        if (o.json) return JSON.stringify({ ...result, ran: false, skipped: "nothing changed since the tests passed", ...(o.requirePass ? { runs: recent } : {}) });
        lines.push(`not run again: nothing changed since these tests passed (${tested.at.slice(11, 16)} UTC)` + (o.requirePass ? ` (${recent.map((r) => outcomeOf(r, false)).join("; ")})` : ""));
        return lines.join("\n");
      }
      const since = !o.requirePass && onlyDocsSince(root, tested, tree, cfg.map);
      if (since) {
        if (o.json) return JSON.stringify({ ...result, ran: false, skipped: "only docs changed since the tests passed", since });
        lines.push(`not run again: since these tests passed (${tested.head.slice(0, 7)}) only docs changed (${since.slice(0, 5).join(", ")}${since.length > 5 ? ", ..." : ""})`);
        return lines.join("\n");
      }
    }
  }
  if (failedJob) stop("These tests failed in the background. Check dpek test status, fix the failure and retry.", { background: { state: "failed", log: failedJob.log } });
  // one run in the background at a time per folder: a running one is followed, not started again; a failure on this same work is shown
  const bg = runnable.length && o.background && !o.requirePass ? job : undefined;
  if (bg && isRunning(bg)) {
    const st = backgroundStatus(root, (ctx.now ?? Date.now)())!;
    const line = bg.tree === tree ? `not started again: these tests already run in the background for this work. ${st.text}` : `not started: the tests of an earlier state of the work still run in the background (one run at a time). ${st.text}; then dpek test changed --run again`;
    if (o.json) return JSON.stringify({ ...result, ran: false, background: { state: "running", sameWork: bg.tree === tree, log: bg.log } });
    lines.push(line);
    return lines.join("\n");
  }
  if (bg && bg.state === "failed" && bg.branch === branch && tree && bg.tree === tree && runnable.every((c) => bg.commands.includes(c))) {
    const st = backgroundStatus(root, (ctx.now ?? Date.now)())!;
    if (o.json) return JSON.stringify({ ...result, ran: false, skipped: "these tests failed on this same work", background: { state: "failed", log: bg.log } });
    lines.push(`not run again: nothing changed since these tests failed. ${st.text}`);
    return lines.join("\n");
  }
  // how long this takes here (the last run of this repository): a long run goes to the background, and runs parallel where it can
  const oneWorker = o.run && runnable.length ? expectedMs(root, runnable) : 0;
  const parallel = o.run && runnable.length ? parallelPlan(root, runnable, oneWorker) : { run: runnable };
  const expected = parallel.workers ? Math.round(oneWorker / parallel.workers) : oneWorker;
  if (o.run && runnable.length) {
    // each outcome is kept on this PC (lib/localTests.ts) for dpek itself (tests.wholeSuite once per commit); never in the PR
    const head = wholeHead || git(root, ["rev-parse", "HEAD"], { allowFail: true }).trim();
    if (o.background && !o.requirePass && expected > BACKGROUND_AFTER_MS) {
      const line = startBackground(ctx, { root, commands: runnable, selection, ...(runWhole ? { requiredSuite: whole } : {}), ...(notRunHere.length ? { incomplete: true } : {}), run: parallel.run, ...(parallel.workers ? { workers: parallel.workers } : {}), ...(parallel.venv ? { venv: true } : {}), startedAt: new Date((ctx.now ?? Date.now)()).toISOString(), expectedMs: expected, tree, head, branch, files: changed, ...(o.criterion ? { criterion: o.criterion } : {}) });
      if (o.json) return JSON.stringify({ ...result, ran: false, background: { state: "running", expectedMs: expected, run: parallel.run } });
      // the same Python as a run in the foreground (testBackground.runBackground), said in the same line
      const bgPy = testEnv(root);
      lines.push(...(bgPy?.note ? [bgPy.note] : []), ...parallel.run.map((c) => `background: ${withTestEnv(c, bgPy)}`), line);
      return lines.join("\n");
    }
    // the plan first (how many tests, which command), then the run: a long run is no silent wait
    if (!o.json) for (const l of lines.splice(0)) ctx.out(l);
    // the project's own Python for every run, not only a parallel one: the shell's first python seldom has the project's
    // packages. The virtual environment of this folder, of the main checkout or of the set's source clone, else uv (uv.lock)
    const py = testEnv(root);
    const env = py ? { ...process.env, ...py.env } : undefined;
    if (py?.note && !o.json) ctx.out(py.note);
    const recorded: LocalRun[] = [];
    for (const [i, c] of runnable.entries()) {
      const exec = withTestEnv(parallel.run[i] ?? c, py);
      // said before the run: the runner's output follows it
      if (!o.json) ctx.out(`running: ${exec}`);
      const started = Date.now();
      const r = env ? runner(exec, root, env) : runner(exec, root);
      let code = typeof r === "number" ? r : r.code;
      let output = typeof r === "number" ? "" : r.output;
      let incomplete = false;
      // a test file that imports a package this PC does not have (fabric_cicd): left out, the rest runs, one line says why
      if (!o.requirePass && code !== 0 && /pytest/.test(exec) && missingModuleErrors(output)) {
        const again = `${exec} --continue-on-collection-errors`;
        const r2 = env ? runner(again, root, env) : runner(again, root);
        const out2 = typeof r2 === "number" ? "" : r2.output;
        const still = missingModuleErrors(out2);
        if (still) {
          code = 0;
          incomplete = true;
          output = out2;
          notRunHere.push(`not run here: ${still.files.join(", ") || "a test file"}: module ${still.modules.join(", ")} is not installed on this PC (pip install ${still.modules.map((m) => m.replace(/_/g, "-")).join(" ")} to run it; it cannot be installed here, another Python: dpek test skip-here add ${still.modules[0]} --reason \"<why>\"); the other tests ran${py ? "" : `. ${noVenvHint(root)}`}`);
          lines.push(notRunHere[notRunHere.length - 1]);
        }
      }
      const run: LocalRun = { command: c, exit: code, ...countsOf(output), durationMs: Date.now() - started, at: new Date((ctx.now ?? Date.now)()).toISOString(), head, branch, files: changed, ...(o.criterion ? { criterion: o.criterion } : {}), ...(tree ? { tree } : {}), ...(parallel.workers ? { workers: parallel.workers } : {}) };
      if (incomplete) run.incomplete = true;
      const saved = withProof(run, output, selection, typeof r === "number" ? undefined : r.stderr);
      recorded.push(saved);
      const current = o.requirePass && code === 0 ? provenRun(saved, selection) : run;
      const lastCommand = i === runnable.length - 1;
      let reason = c === whole && code === 0 && !passed(run) ? "tests failed: the required whole suite did not run completely" : "";
      if (!current) reason = `No verified pass for ${c}. Check failures and skips and enable a supported test summary before retrying.`;
      const partial = !!notRunHere.length || (tooBroad && !runWhole);
      const stale = lastCommand && !reason && !partial && (!!branch || o.requirePass) &&
        recorded.every(passed) && !sameTestTree(root, { head, branch, tree }, index);
      if (lastCommand) refreshDiff = stale || partial || !branch || !recorded.every(passed);
      if (o.requirePass && stale)
        reason = "The working tree changed during testing. Review git status and rerun the tests on the final changes.";
      runs.push(stale || (reason && o.requirePass) ? { ...run, incomplete: true } : current ?? run);
      if (branch && (code !== 0 || reason || lastCommand)) recordLocalRuns(root, recorded, !!reason || partial || stale);
      if (reason) stop(reason);
      if (code !== 0) {
        if (!o.json) for (const l of lines) ctx.out(l);
        // the work error log: the first real error of the test output; seen before? its known cause and fix
        const failure = firstErrorOf(parseLines(output.slice(-200_000)));
        const known = failure ? noteWorkErrorsNow(ctx, [{ source: /\bdbt\b/.test(c) ? "dbt" : /pytest/.test(c) ? "pytest" : /robot/.test(c) ? "robot" : "test", message: failure.text, branch: branch || undefined, ref: `${head} ${c}` }]) : [];
        if (!o.json) for (const l of known) ctx.out(l);
        const reason = `tests failed (exit ${code}): ${c}` + (o.requirePass ? ". Fix the failure and rerun this check." : "");
        throw new TestsFailed(reason, JSON.stringify({ ...result, ran: true, failed: true, runs, ...failedTestsOf(output), ...(notRunHere.length ? { notRunHere } : {}) }));
      }
    }
    if (!o.json) {
      const status = runs.every(passed) ? "changed tests passed" : runs.some((r) => r.passed && !r.failed)
        ? "changed tests passed in part only" : "no verified pass for the changed tests";
      lines.push(`${status} (${runs.map((r) => outcomeOf(r, false)).join("; ")}); this is for you, not for the PR (its test table holds only functional tests)`);
    }
  }
  // a test switched off to get green is a fact the agent and the user see (it stops nothing)
  const off = refreshDiff ? switchedOffIn(root, { base }) : switchedOffInDiff(source);
  const offNote = switchedOffNote(off);
  if (offNote && !o.json) lines.push(offNote);
  return o.json ? JSON.stringify({ ...result, ...(tooBroad ? { tooBroad: true } : {}), ran: !!o.run && runnable.length > 0, ...(runs.length ? { runs } : {}), ...(notRunHere.length ? { notRunHere } : {}), ...(off.length ? { switchedOff: off } : {}) }) : lines.join("\n");
}

/**
 * pytest could not collect test files only because a package is not installed here (no failed test, every collection error
 * an import of a missing module): the files and the modules; undefined for any other failure.
 * @example missingModuleErrors("ERROR tests/test_deploy.py - ModuleNotFoundError: No module named 'fabric_cicd'\n1 error during collection")
 * // { files: ["tests/test_deploy.py"], modules: ["fabric_cicd"] }
 */
export function missingModuleErrors(output: string): { files: string[]; modules: string[] } | undefined {
  const text = output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "");
  if (/^FAILED\s/m.test(text)) return undefined;
  const modules = [...new Set([...text.matchAll(/No module named '([^'.]+)[^']*'/g)].map((m) => m[1]))];
  if (!modules.length) return undefined;
  const errors = [...text.matchAll(/^ERROR\s+(\S+?)(?:\s+-\s+(.*))?$/gm)];
  // an ERROR line with another reason (a fixture, a syntax error) is a real failure
  if (errors.some((e) => e[2] && !/ModuleNotFoundError|ImportError|No module named/.test(e[2]))) return undefined;
  if (!errors.length && !/errors? during collection/.test(text)) return undefined;
  return { files: [...new Set(errors.map((e) => e[1]))], modules };
}

const FAILED_TEST = /^(?:FAILED|ERROR)\s+\S|^\s*(?:FAIL|×|✗|✖)\s+\S/;
const TAIL_LINES = 5;

/** The failing tests the runner names (pytest, vitest, at most 10) and the last lines of its output after them. */
export function failedTestsOf(output: string): { failing: string[]; tail: string[] } {
  const lines = output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "").split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  const failing = [...new Set(lines.filter((l) => FAILED_TEST.test(l)).map((l) => l.trim()))].slice(0, 10);
  const tail = lines.slice(-TAIL_LINES).map((l) => l.trim()).filter((l) => !failing.includes(l));
  return { failing, tail };
}

/** A failed test run in a few lines: the failing tests the runner names (pytest, vitest) and the last lines of its output. */
export function failedTestsDigest(output: string): string {
  const { failing, tail } = failedTestsOf(output);
  return [...(failing.length ? ["failing tests:", ...failing.map((l) => `  ${l}`)] : []), ...(tail.length ? ["last lines of the test output:", ...tail.map((l) => `  ${l}`)] : [])].join("\n");
}

/** Tests that failed; `json` is the answer of `--json` for that run (the command prints it, the message goes to stderr). */
export class TestsFailed extends DpekError {
  constructor(
    message: string,
    readonly json: string,
  ) {
    super(message);
  }
}

/** Like the default runner, without echoing the output (the commit answer holds only dpek's own summary line; --json only its object). */
export function quietRunner(cmd: string, cwd: string, env?: NodeJS.ProcessEnv): { code: number; output: string } {
  return defaultRunner(cmd, cwd, env, false);
}

/** Only complete, ordinary progress lines. Keep skips, warnings, custom output and the runner's totals. */
export function briefProgress(text: string): string {
  let count = 0;
  const kept = text.replace(/^[^\r\n]{1,512}\r?\n/gm, (line) => {
    const row = line.trim();
    if (!/^test\w* \([\w.]+\) \.\.\. ok$/.test(row) &&
        !/^[\w./\\-]+\.py::[\w.:/-]+ PASSED(?: +\[ *\d+%\])?$/.test(row) &&
        !/^--- PASS: [\w./-]+ \(\d+(?:\.\d+)?s\)$/.test(row) &&
        !/^✓ [\w./\\-]+\.(?:test|spec)\.[cm]?[jt]sx? \(\d+ tests?\) \d+ms$/.test(row)) return line;
    count++;
    return "";
  });
  if (count < 2) return text;
  const compact = `[${count} passing lines omitted]\n${kept}`;
  return compact.length < text.length ? compact : text;
}

/** Adjust only what is shown, so counts, retries and the record for a later commit use the original output. */
export function briefRunner(cmd: string, cwd: string, env?: NodeJS.ProcessEnv): { code: number; output: string } {
  return defaultRunner(cmd, cwd, env, "brief");
}

/** Runs a command with its output shown as it comes and kept for the counts (pytest, vitest, dbt). */
function defaultRunner(cmd: string, cwd: string, env?: NodeJS.ProcessEnv, echo: boolean | "brief" = true): RunnerResult {
  const opts = { cwd, ...(env ? { env } : {}), encoding: "utf8" as const, maxBuffer: 64 * 1024 * 1024, stdio: ["inherit", "pipe", "pipe"] as ["inherit", "pipe", "pipe"] };
  // `python -m pytest a.py` needs no shell: one process start less. The program is looked up on the PATH the run gets (the
  // project's .venv first), as the shell would
  const direct = withoutShell(cmd, cwd, env ?? process.env);
  const r = direct ? spawnSync(direct.cmd, direct.args, opts) : spawnSync(cmd, { ...opts, shell: true });
  const output = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  const brief = echo === "brief" && r.status === 0 && !countsOf(output).failed;
  if (echo && r.stdout) process.stdout.write(brief ? briefProgress(r.stdout) : r.stdout);
  if (echo && r.stderr) process.stderr.write(brief ? briefProgress(r.stderr) : r.stderr);
  return { code: r.status ?? 1, output, ...(r.stderr ? { stderr: r.stderr } : {}) };
}
