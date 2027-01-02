import { lstatSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { globToRegExp } from "./glob.js";
import { spawnSync } from "./proc.js";
import { readUtf8, TEAM_FILE } from "./team.js";
import { isDocOnly, isTest, planTests } from "./testChanged.js";

interface PrFiles {
  id: number;
  source: string;
  target: string;
  iteration: number;
  head: string | null;
  lastMergeSource?: string;
  sourceHead?: string;
  checkout: string | null;
  files: { type: string; path: string }[];
}

const MAX_CHANGED = 32, MAX_TESTS = 160, MAX_RESULTS = 8;
const SCRIPT = /\.(?:py|[cm]?[jt]sx?|ps1|sh|robot)$/i;
const FLOW = /(^|[./_ -])(integration|integratie|e2e|end[-_ ]?to[-_ ]?end|acceptance|smoke)([./_ -]|$)/i;
const namedTest = (file: string) => SCRIPT.test(file) && (isTest(file) || FLOW.test(file) ||
  /(?:^|[./_ -])tests?(?:[._ -]|$)|\.robot$/i.test(file));
// A utility under tests/ or a check script is only a possible test when it also contains assertions.
const script = (file: string) => SCRIPT.test(file) && /(?:^|\/)(?:tests?\/|(?:check|verify)[._-])/i.test(file);

/** Azure paths have one leading slash. Reject unsafe paths before joining or echoing them, including Windows paths. */
function safe(file: string): boolean {
  return file.length <= 240 && /^[\p{L}\p{N}._@+ /-]+$/u.test(file) && !file.startsWith("-") &&
    file.split("/").every(p => p && !/[. ]$/.test(p) && !/^(?:\.git|(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?)$/i.test(p));
}

/** Check each component in order. A symlink or junction at any level stops the read there. */
function localFile(root: string, file: string, limit: number): { path: string; size: number } | undefined {
  const parts = file.split("/");
  let path = root;
  for (const [i, part] of parts.entries()) {
    path = join(path, part);
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st) return;
    if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile() || st.size > limit) throw new Error();
    if (i === parts.length - 1) return { path, size: st.size };
  }
}

/** Only the checkout's map. Never follow a team repository fallback, load commands or print YAML errors. */
function rules(root: string, changed: string[], unknown: string[]) {
  const globs = (value: unknown) => {
    const list = Array.isArray(value) ? value : [value];
    if (!list.length || list.length > 8) throw new Error();
    return list.map(g => {
      if (typeof g !== "string" || !g || g.length > 240 || /\*{3}/.test(g) || (g.match(/\*\*?/g)?.length ?? 0) > 3) throw new Error();
      return globToRegExp(g);
    });
  };
  try {
    const local = localFile(root, TEAM_FILE, 128 * 1024);
    if (!local) return [];
    const team = parse(readUtf8(local.path), { logLevel: "silent", maxAliasCount: 0 });
    if (team != null && (typeof team !== "object" || Array.isArray(team))) throw new Error();
    const map: unknown = team?.tests?.map ?? [];
    if (!Array.isArray(map) || map.length > 32) throw new Error();
    return map.map(rule => {
      const sources = globs(rule.source);
      return { sources: changed.filter(f => sources.some(g => g.test(f))), tests: globs(rule.tests) };
    }).filter(rule => rule.sources.length);
  } catch {
    unknown.push("Local team.yaml or tests.map is unsafe, unreadable or too large. No team mappings used.");
    return [];
  }
}

/** One bounded index listing. No directory walk, untracked dependency trees, Git filters or lazy object fetches. */
function indexed(root: string, unknown: string[]): string[] {
  const r = spawnSync("git", ["-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--sparse"], {
    cwd: root, encoding: "utf8", maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0" },
  });
  if (r.error || r.status !== 0) {
    unknown.push("Cannot list tracked files within the size limit. Only PR paths checked.");
    return [];
  }
  const names = r.stdout.split("\0", 20_001).filter(Boolean);
  if (names.length > 20_000 || names.some(p => p.endsWith("/"))) unknown.push("Large or sparse index. Some paths were skipped.");
  return names.slice(0, 20_000).filter(safe);
}

export function suggestPrTests(root: string, pr: PrFiles, json = false): string {
  const { files, head, sourceHead, checkout, ...meta } = pr;
  const matchesCheckout = (sha?: string | null) => sha && checkout ? sha.toLowerCase() === checkout.toLowerCase() : null;
  const checkoutMatchesHead = matchesCheckout(head);
  const checkoutMatchesSource = head ? undefined : matchesCheckout(sourceHead);
  const unknown: string[] = [];
  if (checkoutMatchesHead === null) unknown.push("PR head or checkout unknown. Verify the revision before testing.");
  else if (!checkoutMatchesHead) unknown.push("Checkout differs from the PR head. Suggestions use local files.");
  const paths = new Set<string>(), deleted = new Set<string>();
  for (const f of files) {
    const p = typeof f.path === "string" ? f.path.replace(/^\//, "") : "";
    if (!safe(p)) continue;
    paths.add(p);
    if (/^delete$/i.test(f.type)) deleted.add(p);
  }
  if (paths.size < files.length) unknown.push("Unsafe or duplicate PR paths skipped.");
  if (paths.size > MAX_CHANGED) unknown.push("Only the first " + MAX_CHANGED + " changed paths checked, tests first.");
  const changed = [...paths].sort((a, b) => Number(namedTest(b)) - Number(namedTest(a))).slice(0, MAX_CHANGED);
  const map = rules(root, changed, unknown);
  const mapped = new Map<string, Set<string>>();
  const candidates = [...new Set([...changed, ...indexed(root, unknown)])].filter(file => {
    if (deleted.has(file)) return false;
    for (const rule of map) if (rule.tests.some(g => g.test(file))) {
      const sources = mapped.get(file) ?? new Set<string>();
      for (const f of rule.sources) sources.add(f);
      mapped.set(file, sources);
    }
    return mapped.has(file) || namedTest(file) || script(file);
  });
  const priority = (p: string) => paths.has(p) ? 0 : mapped.has(p) ? 1 : FLOW.test(p) ? 2 : 3;
  candidates.sort((a, b) => priority(a) - priority(b));
  if (candidates.length > MAX_TESTS) unknown.push("Only the first " + MAX_TESTS + " local candidates checked.");
  const contents = new Map<string, string>();
  let remaining = 2 * 1024 * 1024;
  for (const file of candidates.slice(0, MAX_TESTS)) {
    try {
      const local = localFile(root, file, Math.min(remaining, 64 * 1024));
      if (!local) continue;
      remaining -= local.size;
      contents.set(file, namedTest(file) || script(file) ? readUtf8(local.path) : "");
    } catch { /* missing, linked, oversized or unreadable */ }
  }
  if (contents.size < Math.min(candidates.length, MAX_TESTS)) unknown.push("Skipped missing, linked, unreadable or oversized local candidates.");
  if (map.some(rule => ![...contents.keys()].some(p => rule.tests.some(g => g.test(p))))) unknown.push("A matching tests.map rule has no available local test.");
  const testFile = (p: string) => namedTest(p) || (script(p) && /\b(?:assert\b|assert_|expect\()/.test(contents.get(p) ?? ""));
  const plan = planTests(root, changed, [...contents.keys()], {}, f => contents.get(f) ?? "", undefined, testFile);
  if (plan.wide.length) unknown.push("Shared configuration has too many matching tests for a focused suggestion.");
  const matches = new Map(plan.tests.map(t => [t.file, t.for]));
  const found = [...contents].flatMap(([file, text]) => {
    // Shell, PowerShell and Robot tests can run a changed script by path rather than importing its module.
    const body = /\.(?:ps1|sh|robot)$/i.test(file) && testFile(file) ? text.replace(/\\/g, "/") : "";
    const refs = body ? changed.filter(f => f.includes("/") && body.includes(f)) : [];
    const sources = [...new Set([...(mapped.get(file) ?? []), ...(matches.get(file) ?? []), ...refs])];
    if (!sources.length) return [];
    const reason = paths.has(file) && testFile(file) ? "changed test" : mapped.has(file) ? "team tests.map" :
      sources.length > 1 ? "matches multiple changed files" : "name, import or file reference";
    return [{ file, reason, for: sources }];
  });
  found.sort((a, b) => Number(mapped.has(b.file)) - Number(mapped.has(a.file)) ||
    Number(paths.has(b.file)) - Number(paths.has(a.file)) || b.for.length - a.for.length ||
    Number(FLOW.test(b.file)) - Number(FLOW.test(a.file)) || a.file.localeCompare(b.file));
  const tests = found.slice(0, MAX_RESULTS).map(t => ({ ...t, for: t.for.slice(0, 4) }));
  if (found.length > tests.length || found.some(t => t.for.length > 4)) unknown.push("Showing a limited selection of tests and matching paths.");
  const missed = changed.filter(f => !deleted.has(f) && !isDocOnly(f) && !found.some(t => t.for.includes(f)));
  if (missed.length) unknown.push("No local match for " + missed.slice(0, 4).join(", ") + (missed.length > 4 ? " and more" : ""));
  if (!tests.length) unknown.push("No local test identified.");
  const note = "Local suggestions only. Check uncommitted edits and test scope before running anything.";
  if (json) return JSON.stringify({ ...meta, head, checkout, checkoutMatchesHead, checkoutMatchesSource, changed: files.length, tests, unknown, note });
  return [
    "PR !" + meta.id + " (iteration " + meta.iteration + "), " + files.length + " changed file(s)",
    "head " + (head ?? "unknown") + "  checkout " + (checkout ?? "unknown"),
    ...(head ? [] : [checkoutMatchesSource === null ? "Current source branch comparison unavailable." :
      "Checkout " + (checkoutMatchesSource ? "matches" : "differs from") + " the current source branch. The iteration may be older."]),
    note,
    ...tests.map(t => t.file + " (" + t.reason + " for " + t.for.join(", ") + ")"),
    ...unknown.map(s => "! " + s),
  ].join("\n");
}
