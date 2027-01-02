// `dpek pipeline since-green --run <id|link>`: what changed since the last green run of the same pipeline. A failed
// integration test is nearly always explained by that diff, so it is the first step of a fix: the last green run on the
// same branch, else on the target branch (staging), and per repository the run checked out the commits and pull requests
// in between, the ones named in the error first.
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { shortBranch, type AdoClient } from "./ado.js";
import type { Ctx } from "./context.js";
import { redact } from "./fabric-redact.js";
import { errorLines, parseRunRef, pipelineLogsWithClient, runClientFor, type Build } from "./pipeline.js";
import { compareSecrets, displayParam, readParameterFacts, runSecrets } from "./pipelineParameters.js";
import { commitsBetween, groupChanges, pullRequestsOf, short, storyText, type Change } from "./sinceGreen.js";
import { loadTeamNear, teamTargetFor } from "./team.js";

/** How many succeeded runs per branch are read to find the last one before the failed run. */
const LOOK_BACK = 20;

type Variables = Record<string, { isSecret?: boolean }>;
type RunBuild = Build & { variables?: Variables; definition?: Build["definition"] & { revision?: number; variables?: Variables } };

export interface RunRepo {
  alias: string;
  /** repository id (from the run) */
  id?: string;
  name: string;
  version: string;
  /** the branch the run checked out, e.g. refs/heads/staging */
  ref?: string;
}

export interface RepoDiff {
  name: string;
  before: string;
  after: string;
  changed: boolean;
  changes: (Change & { named?: string[] })[];
  capped?: boolean;
  /** why the commits could not be read */
  unread?: string;
}

/** The tests of a run (its published test results). */
export interface RunTests {
  total: number;
  failed: string[];
  passed: string[];
}

export interface GreenRef {
  id: number;
  branch: string;
  commit: string;
  finished?: string;
  why: string;
  /** what else differs from the red run (parameters, repository branches); empty: like for like */
  differs: string[];
  /** Some repository inputs could not be compared. Equal known commits cannot rule out a code change. */
  repositoriesIncomplete?: true;
}

export interface SinceGreen {
  run: { id: number; pipeline: string; branch: string; commit: string };
  green?: GreenRef;
  errors: string[];
  repos: RepoDiff[];
  /** the tests of the red run and of the green run: a smaller test set is no proof for the failing tests */
  tests?: { red: RunTests; green?: RunTests; missing: string[] };
  /** a green run in which the failing tests did pass (another branch or workspace is fine): what differs with that one */
  proof?: GreenRef & { passed: string[]; repos: RepoDiff[] };
  notes: string[];
}

/**
 * The repositories a run checked out with their versions: `self` and every repository resource of the run.
 * @example await runRepos(client, build) // [{ alias: "self", name: "cdp_central_repo", version: "4e1a9b0..." }, { alias: "developers", name: "cdp_developers", ... }]
 */
export async function runRepos(c: AdoClient, b: RunBuild): Promise<RunRepo[]> {
  return (await readCheckouts(c, b)).repos;
}

type RepoBranch = Pick<RunRepo, "name" | "ref" | "id"> & { alias?: string };
interface Checkouts<T extends RepoBranch = RunRepo> {
  repos: T[];
  incomplete?: boolean;
  definition?: { id: number; revision?: number; secrets: string[] };
}

/** Reuse the run response for secret flags. Keep the known commits even when the resource list is unavailable. */
async function readCheckouts(c: AdoClient, b: RunBuild): Promise<Checkouts> {
  const out: RunRepo[] = [];
  const result: Checkouts = { repos: out };
  if (b.sourceVersion) out.push({ alias: "self", id: b.repository?.id, name: b.repository?.name ?? "self", version: b.sourceVersion, ref: b.sourceBranch });
  if (!b.definition?.id) return { ...result, incomplete: true };
  try {
    type Res = { repository?: { id?: string; fullName?: string; name?: string }; version?: string; refName?: string };
    type Run = { id?: number; pipeline?: { id?: number; revision?: number }; resources?: { repositories?: Record<string, Res> }; variables?: Variables };
    const r = await c.get<Run>(`pipelines/${b.definition.id}/runs/${b.id}`, { "api-version": "7.1" });
    const { id, revision } = b.definition;
    const flags = runSecrets(b, r);
    if ((r.id === undefined || r.id === b.id) && (r.pipeline?.id === undefined || r.pipeline.id === id) &&
        (revision === undefined || r.pipeline?.revision === undefined || r.pipeline.revision === revision) &&
        flags) {
      result.definition = { id, revision: revision === undefined ? r.pipeline?.revision : revision, secrets: [...flags] };
    }
    const listed = r.resources?.repositories;
    if (!listed || typeof listed !== "object" || Array.isArray(listed)) result.incomplete = true;
    else for (const [alias, x] of Object.entries(listed)) {
      if (alias === "self" && b.sourceVersion) continue;
      if (typeof x?.version !== "string" || !x.version.trim()) {
        result.incomplete = true;
        continue;
      }
      if (alias === "self") {
        out.unshift({ alias, id: x.repository?.id, name: b.repository?.name ?? "self", version: x.version, ref: x.refName ?? b.sourceBranch });
        continue;
      }
      const ref = typeof x.refName === "string" && x.refName.trim() ? x.refName : undefined;
      out.push({ alias, id: x.repository?.id, name: (x.repository?.fullName ?? x.repository?.name ?? alias).split("/").pop()!, version: x.version, ref });
    }
  } catch {
    result.incomplete = true;
  }
  if (out[0]?.alias !== "self") result.incomplete = true;
  // a resource listed without its name: the repository's name, once
  for (const r of out) {
    if (r.id && (r.name === r.alias || r.name === "self")) {
      try {
        r.name = (await c.get<{ name?: string }>(`git/repositories/${r.id}`)).name ?? r.name;
      } catch {
        /* keep the alias */
      }
    }
  }
  return result;
}

/** Succeeded runs of the definition on `branch`, newest first (only those queued before run `before`). */
async function greenRuns(c: AdoClient, definition: number, branch: string, before: number): Promise<RunBuild[]> {
  const r = await readParameterFacts(c.get<{ value?: RunBuild[] }>("build/builds", { definitions: definition, branchName: branch, resultFilter: "succeeded", queryOrder: "queueTimeDescending", $top: LOOK_BACK }));
  return (r.value ?? []).filter((b) => b.id < before && b.result === "succeeded").sort((x, y) => y.id - x.id);
}

/** The published tests of a run, the latest attempt per test run; undefined when the run published none or the read fails. */
export async function runTests(c: AdoClient, build: number): Promise<RunTests | undefined> {
  try {
    type TR = { id: number; name?: string; totalTests?: number };
    const all = (await c.get<{ value?: TR[] }>("test/runs", { buildUri: `vstfs:///Build/Build/${build}`, "api-version": "7.1" })).value ?? [];
    const latest = new Map<string, TR>();
    for (const r of all) if (!latest.has(r.name ?? `#${r.id}`) || r.id > latest.get(r.name ?? `#${r.id}`)!.id) latest.set(r.name ?? `#${r.id}`, r);
    if (!latest.size) return undefined;
    const out: RunTests = { total: 0, failed: [], passed: [] };
    for (const r of latest.values()) {
      const res = (await c.get<{ value?: { testCaseTitle?: string; automatedTestName?: string; outcome?: string }[] }>(`test/runs/${r.id}/results`, { $top: 2000, detailsToInclude: "None", "api-version": "7.1" })).value ?? [];
      out.total += res.length || (r.totalTests ?? 0);
      for (const x of res) {
        const name = x.automatedTestName ?? x.testCaseTitle;
        if (!name) continue;
        if (/^passed$/i.test(x.outcome ?? "")) out.passed.push(name);
        else if (/^failed|aborted|error/i.test(x.outcome ?? "")) out.failed.push(name);
      }
    }
    return out;
  } catch {
    return undefined;
  }
}

/** How many green runs per branch are considered, including parameter mismatches. */
const LIKE_FOR_LIKE = 8;

type TemplateParameters = RunBuild["templateParameters"];

/** An empty optional input and an omitted one are equivalent. Compare typed values before formatting or masking. */
const param = (values: TemplateParameters, key: string) =>
  values && Object.hasOwn(values, key) && values[key] !== "" ? values[key] : undefined;

function changedParameters(red: TemplateParameters, green: TemplateParameters): string[] {
  const keys = [...new Set([...Object.keys(red ?? {}), ...Object.keys(green ?? {})])];
  return keys.filter(k => !isDeepStrictEqual(param(red, k), param(green, k))).sort();
}

function parameterDifference(key: string, a: unknown, b: unknown, secrets: Set<string>): string {
  const show = (v: unknown) => v === undefined ? "(none)" : typeof v === "string" ? v : JSON.stringify(v);
  const left = displayParam(key, a, secrets), right = displayParam(key, b, secrets);
  // Distinguish e.g. false and "false" without quoting ordinary workspace names used by run-again.
  const ambiguous = typeof left !== typeof right && show(left) === show(right);
  const text = (v: unknown) => ambiguous && typeof v === "string" ? JSON.stringify(v) : show(v);
  return `parameter ${redact(key)}: ${text(left)} in the red run, ${text(right)} in the green run`;
}

/**
 * What differs between two runs besides the code: their parameters (a workspace, an environment) and the branch each
 * other repository was checked out from (the first repository is the run's own). Empty: like for like.
 * @example runDifferences({ workspace: "integration_test" }, { workspace: "feature_x" }, [{ name: "cdp_central_repo" }, { name: "cdp_developers", ref: "refs/heads/staging" }], [{ name: "cdp_central_repo" }, { name: "cdp_developers", ref: "refs/heads/feature/1" }])
 * // ["parameter workspace: integration_test in the red run, feature_x in the green run", "cdp_developers branch: staging in the red run, feature/1 in the green run"]
 */
export function runDifferences(red: TemplateParameters, green: TemplateParameters, redRepos: RepoBranch[], greenRepos: RepoBranch[]): string[] {
  return [...parameterDifferences(red, green, changedParameters(red, green), new Set()),
    ...checkoutDifferences({ repos: redRepos }, { repos: greenRepos }).differs];
}

function sameRepo(a: RepoBranch, b: RepoBranch): boolean {
  if ((a.alias === "self") !== (b.alias === "self")) return false;
  if (a.id && b.id) return a.id === b.id;
  return a.name === b.name || !!a.alias && a.alias === b.alias && (a.name === a.alias || b.name === b.alias);
}

/** Use the same pairing for the branch check and the commit comparison. A checkout can only be used once. */
function takeCheckout<T extends RepoBranch>(r: T, remaining: T[]): T | undefined {
  let i = r.alias ? remaining.findIndex(g => sameRepo(r, g) && r.alias === g.alias) : -1;
  if (i < 0) i = remaining.findIndex(g => sameRepo(r, g) && r.ref === g.ref);
  if (i < 0) i = remaining.findIndex(g => sameRepo(r, g));
  return i < 0 ? undefined : remaining.splice(i, 1)[0];
}

type Differences = Pick<GreenRef, "differs" | "repositoriesIncomplete">;

function parameterDifferences(red: TemplateParameters, green: TemplateParameters, keys: string[], secrets: Set<string> | undefined): string[] {
  // Only verified values may have the format that run-again saves for reuse warnings.
  if (!secrets) return keys.map(k => `parameter ${redact(k)} changed (values hidden)`);
  return keys.map(k => parameterDifference(k, param(red, k), param(green, k), secrets));
}

function checkoutDifferences(after: Checkouts<RepoBranch>, before: Checkouts<RepoBranch>): Differences {
  const differs: string[] = [];
  let incomplete = after.incomplete || before.incomplete;
  if (after.incomplete) differs.push("repository checkouts could not be verified for the red run");
  if (before.incomplete) differs.push("repository checkouts could not be verified for the green run");
  const remaining = [...before.repos];
  for (const [i, r] of after.repos.entries()) {
    const g = takeCheckout(r, remaining);
    if (!g) {
      incomplete = true;
      if (!before.incomplete) differs.push(`${r.name}: not checked out in the green run`);
      continue;
    }
    // The branch of the pipeline's own repository may differ when comparing with the target.
    if (r.alias === "self" || !r.alias && i === 0) continue;
    if (!r.ref || !g.ref) {
      incomplete = true;
      differs.push(`${r.name}: checkout branch could not be verified`);
    } else if (r.ref !== g.ref) differs.push(`${r.name} branch: ${shortBranch(r.ref)} in the red run, ${shortBranch(g.ref)} in the green run`);
  }
  if (remaining.length) incomplete = true;
  if (!after.incomplete) for (const g of remaining) differs.push(`${g.name}: not checked out in the red run`);
  return incomplete ? { differs, repositoriesIncomplete: true } : { differs };
}

type Picked = { green: RunBuild; before: Checkouts; keys: string[]; why: string } & Differences;

/**
 * The green run to compare with: like for like first (same parameters, same branch per repository) on the same branch, then
 * on the target branch; else the newest green run on the same branch, else on the target, with what differs.
 */
async function pickGreen(c: AdoClient, run: RunBuild, runRepoList: Promise<Checkouts>, target: string): Promise<Picked | undefined> {
  const branch = shortBranch(run.sourceBranch ?? "");
  const places = [
    ...(run.sourceBranch ? [{ ref: run.sourceBranch, before: run.id, why: `green run on ${branch}` }] : []),
    ...(branch !== target ? [{ ref: `refs/heads/${target}`, before: Number.MAX_SAFE_INTEGER, why: `green run on ${target}` }] : []),
  ];
  let fallback: Picked | undefined;
  for (const p of places) {
    for (const g of (await greenRuns(c, run.definition!.id, p.ref, p.before)).slice(0, LIKE_FOR_LIKE)) {
      // Only the first fallback needs its repository differences even when the parameters already differ.
      const keys = changedParameters(run.templateParameters, g.templateParameters);
      if (fallback && keys.length) continue;
      const before = await readCheckouts(c, g);
      const after = await runRepoList;
      const diff = checkoutDifferences(after, before);
      if (!keys.length && !diff.differs.length) return { green: g, before, keys, why: `last like-for-like ${p.why} (same parameters and repository branches)`, ...diff };
      fallback ??= { green: g, before, keys, why: `no like-for-like green run found: the last ${p.why}`, ...diff };
      // Another green run cannot fill in missing checkout information for the red run.
      if (after.incomplete || after.repos.some(r => r.alias !== "self" && !r.ref)) return fallback;
    }
  }
  return fallback;
}

/**
 * The words of the error that can name a file: identifiers of 4+ characters, lower case.
 * @example errorWords(["KeyError: 'subscription_date' in nb_standardize.py"]) // ["keyerror", "subscription_date", "nb_standardize.py", "nb_standardize"]
 */
export function errorWords(errors: string[]): string[] {
  const out = new Set<string>();
  for (const e of errors)
    for (const w of e.toLowerCase().match(/[a-z_][a-z0-9_.\-/]{3,}/g) ?? []) {
      const t = w.replace(/[.\-/]+$/, "");
      out.add(t);
      const stem = basename(t).replace(/\.[a-z0-9]+$/, "");
      if (stem.length >= 4) out.add(stem);
    }
  return [...out];
}

/**
 * The files of a change the error names (its file name, or the file name without extension, appears in an error word).
 * @example namedIn(["notebooks/nb_standardize.py", "README.md"], ["nb_standardize"]) // ["notebooks/nb_standardize.py"]
 */
export function namedIn(paths: string[], words: string[]): string[] {
  return paths.filter((p) => {
    const file = basename(p).toLowerCase();
    const stem = file.replace(/\.[a-z0-9]+$/, "");
    return stem.length >= 4 && words.some((w) => w === file || w === stem || w.endsWith(`/${file}`) || w.includes(stem));
  });
}

/** The changes named in the error first (most named files first), the rest in their order. */
export function rankByError(changes: Change[], words: string[]): (Change & { named?: string[] })[] {
  const marked = changes.map((ch, i) => ({ ch: { ...ch, ...(words.length && namedIn(ch.paths, words).length ? { named: namedIn(ch.paths, words) } : {}) }, i }));
  return marked.sort((a, b) => (b.ch.named?.length ?? 0) - (a.ch.named?.length ?? 0) || a.i - b.i).map((x) => x.ch);
}

/** Finish the other reads before reporting a failure. Unwrap in the original diagnostic order. */
function readResult<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

export async function pipelineSinceGreen(ctx: Ctx, o: { run: string; project?: string; org?: string; target?: string }): Promise<SinceGreen> {
  const { client } = await runClientFor(ctx, o);
  const run = await readParameterFacts(client.get<RunBuild>(`build/builds/${parseRunRef(o.run)}`));
  return compareSinceGreen(ctx, client.limited(), run, undefined, o.target);
}

/** Once the run is known, the log, its resources and the first green lookup are independent.
 * The logs command supplies its existing errors, including an empty list. All reads share the caller's limit. */
export async function compareSinceGreen(ctx: Ctx, client: AdoClient, run: Build, knownErrors: string[] | undefined, targetOverride?: string): Promise<SinceGreen> {
  const pipeline = run.definition?.name ?? "?";
  const branch = shortBranch(run.sourceBranch ?? "");
  const info = { id: run.id, pipeline, branch, commit: run.sourceVersion ?? "" };
  const log = knownErrors ?? pipelineLogsWithClient(client, { run: run.id }).catch(() => "").then(text => errorLines(text, 5));
  if (!run.definition?.id) return { run: info, errors: await log, repos: [], notes: [`run ${run.id} has no pipeline definition: nothing to compare`] };

  // like for like first: the same parameters and repository branches (a run in another workspace is apples and pears)
  const target = targetOverride ?? teamTargetFor(loadTeamNear(ctx.cwd), run.repository?.name ?? client.remote.repo, branch) ?? "staging";
  const resources = readCheckouts(client, run);
  const [lines, inputs, baseline] = await Promise.allSettled([log, resources, pickGreen(client, run, resources, target)]);
  const errors = readResult(lines);
  const after = readResult(inputs);
  const picked = readResult(baseline);
  const data: SinceGreen = { run: info, errors, repos: [], notes: [] };
  if (!picked) return { ...data, notes: [`no green run of ${pipeline} on ${branch}${branch !== target ? ` or ${target}` : ""} in the last ${LOOK_BACK}: nothing to compare`] };
  const { green, before, keys, ...comparison } = picked;
  const words = errorWords(errors);
  // The comparison and the proof run can share exact Git objects in this report.
  // Build/test state, PR links and failed file reads still have their own reads.
  const observedFiles = new Map<string, string[]>();
  const [changes, tests] = await Promise.allSettled([
    diffRepos(client, before, after, words, observedFiles),
    testEvidence(client, run.id, run.definition.id, green.id),
  ]);
  data.repos = readResult(changes);
  const evidence = readResult(tests);
  if (evidence) data.tests = evidence.tests;
  // Only the selected runs can expose parameter values. Share all their flags and one definition
  // check, including a refusal, between the main comparison and the independent test evidence.
  const repos = evidence?.best && await readCheckouts(client, evidence.best.b);
  const proofKeys = evidence?.best ? changedParameters(run.templateParameters, evidence.best.b.templateParameters) : [];
  const selected = (repos ? [after, before, repos] : [after, before]).map(s => s.definition);
  const secrets = selected.every(d => d?.id === run.definition?.id)
    ? await compareSecrets(client, selected, [...keys, ...proofKeys], new Set(selected.flatMap(d => d?.secrets ?? [])))
    : undefined;
  const differences = (b: RunBuild, names: string[], diff: Differences) =>
    [...parameterDifferences(run.templateParameters, b.templateParameters, names, secrets), ...diff.differs];
  data.green = {
    id: green.id, branch: shortBranch(green.sourceBranch ?? ""), commit: green.sourceVersion ?? "", finished: green.finishTime,
    ...comparison, differs: differences(green, keys, comparison),
  };
  if (evidence?.best && repos) {
    const { b, passed } = evidence.best;
    const proof = checkoutDifferences(after, repos);
    data.proof = {
      id: b.id,
      branch: shortBranch(b.sourceBranch ?? ""),
      commit: b.sourceVersion ?? "",
      finished: b.finishTime,
      why: `the failing tests passed here (${passed.length}/${evidence.tests.missing.length})`,
      ...proof, differs: differences(b, proofKeys, proof),
      passed,
      repos: await diffRepos(client, repos, after, words, observedFiles),
    };
  }
  return data;
}

/** Search for additional proof only for tests missing from the first green run. Visit candidates
 * newest first and stop as soon as all failing tests are covered. */
async function testEvidence(client: AdoClient, run: number, definition: number, green: number) {
  const red = await runTests(client, run);
  if (!red?.failed.length) return;
  const g = await runTests(client, green);
  const missing = red.failed.filter((t) => !g?.passed.includes(t));
  const tests = { red, ...(g ? { green: g } : {}), missing };
  let best: { b: RunBuild; passed: string[] } | undefined;
  if (missing.length) {
    const candidates = (await readParameterFacts(client.get<{ value?: RunBuild[] }>("build/builds", { definitions: definition, resultFilter: "succeeded", queryOrder: "queueTimeDescending", $top: LOOK_BACK }))).value ?? [];
    for (const b of candidates.filter((x) => x.id < run && x.id !== green).slice(0, LIKE_FOR_LIKE)) {
      const t = await runTests(client, b.id);
      const passed = missing.filter((m) => t?.passed.includes(m));
      if (passed.length > (best?.passed.length ?? 0)) best = { b, passed };
      if (best && best.passed.length === missing.length) break;
    }
  }
  return { tests, best };
}

/** Per repository of the red run: the commits and pull requests since the green run, the ones named in the error first. */
async function diffRepos(client: AdoClient, before: Checkouts, after: Checkouts, words: string[], observedFiles: Map<string, string[]>): Promise<RepoDiff[]> {
  const out: RepoDiff[] = [];
  const remaining = [...before.repos];
  for (const a of after.repos) {
    const b = takeCheckout(a, remaining);
    const diff: RepoDiff = { name: a.name, before: b?.version ?? "", after: a.version, changed: !!b && b.version !== a.version, changes: [] };
    out.push(diff);
    if (!b) {
      diff.unread = before.incomplete ? "green checkout could not be verified" : "not in the green run";
      continue;
    }
    if (!diff.changed) continue;
    try {
      const repoId = a.id ?? (a.alias === "self" ? undefined : a.name);
      const between = await commitsBetween(client, b.version, a.version, repoId, observedFiles);
      const prs = await pullRequestsOf(client, between.commits, repoId);
      diff.changes = rankByError(groupChanges(between.commits, prs.prs, prs.byCommit), words);
      if (between.capped) diff.capped = true;
    } catch (e) {
      diff.unread = String((e as Error).message).split("\n")[0];
    }
  }
  return out;
}

const when = (g: GreenRef) => `${short(g.commit)}${g.finished ? `, ${g.finished.slice(0, 16).replace("T", " ")} UTC` : ""}`;
const list = (xs: string[], n = 4) => `${xs.slice(0, n).join(", ")}${xs.length > n ? ` +${xs.length - n}` : ""}`;

/** The lines of the repositories of one comparison. */
function repoLines(repos: RepoDiff[], pad = ""): string[] {
  const lines: string[] = [];
  for (const r of repos) {
    if (r.unread && !r.changes.length) {
      lines.push(`${pad}${r.name}: ${r.changed ? `${short(r.before)} -> ${short(r.after)}, ` : ""}${r.unread}`);
      continue;
    }
    if (!r.changed) {
      lines.push(`${pad}${r.name}: unchanged (${short(r.after)})`);
      continue;
    }
    lines.push(`${pad}${r.name}: ${short(r.before)} -> ${short(r.after)}, ${r.changes.length} change(s)${r.capped ? " (the newest only)" : ""}; locally: git diff ${short(r.before)} ${short(r.after)}`);
    for (const ch of r.changes) {
      const who = ch.pr !== undefined ? `PR ${ch.pr}` : `commit ${short(ch.commits[0])}`;
      const named = ch.named?.length ? ` <- named in the error: ${ch.named.slice(0, 3).join(", ")}` : "";
      const files = ch.paths.length ? ` [${list(ch.paths)}]` : "";
      lines.push(`${pad}  ${who} "${ch.title}"${ch.stories.length ? ` (${storyText(ch.stories)})` : ""}${files}${named}`);
    }
  }
  return lines;
}

function notAlike(g: GreenRef, pad = ""): string[] {
  if (g.repositoriesIncomplete) return [`${pad}The repository comparison is incomplete (${g.differs.join("; ")}). Verify the checkouts before drawing conclusions about the code.`];
  return g.differs.length ? [`${pad}NOT like for like, besides the code: ${g.differs.join("; ")}. Say this before blaming a change; these can be the cause themselves`] : [];
}

/** The text of `dpek pipeline since-green`. */
export function formatSinceGreen(d: SinceGreen): string {
  const lines = [`run ${d.run.id} of ${d.run.pipeline} on ${d.run.branch || "?"} (${short(d.run.commit)}) failed`];
  if (d.errors.length) lines.push(`error (quote it as is): ${d.errors.join(" | ")}`);
  if (!d.green) return [...lines, ...d.notes].join("\n");
  lines.push(`compared with run ${d.green.id} on ${d.green.branch} (${when(d.green)}): ${d.green.why}`);
  lines.push(...notAlike(d.green));
  if (d.tests) {
    const t = d.tests;
    lines.push(`tests: ${t.red.total} in the red run (${t.red.failed.length} failed: ${list(t.red.failed)})${t.green ? `, ${t.green.total} in run ${d.green.id}` : ""}${t.missing.length ? `; not passed in run ${d.green.id} (not in its test set, or not run): ${list(t.missing)}, so it proves nothing for them` : ""}`);
  }
  lines.push(...repoLines(d.repos));
  if (!d.green.repositoriesIncomplete && d.repos.length && d.repos.every(r => !r.changed && !r.unread))
    lines.push(`no repository changed since the green run: the cause is outside the code (${d.green.differs.length ? "the differences above, " : ""}data, environment${d.tests?.missing.length ? ", the larger test set" : ""}); compare the two runs' logs. Running the red run again only helps against flakiness`);
  if (d.proof) {
    lines.push(`the failing tests passed in run ${d.proof.id} on ${d.proof.branch} (${when(d.proof)}): ${list(d.proof.passed)}; compare with it too`);
    lines.push(...notAlike(d.proof, "  "), ...repoLines(d.proof.repos, "  "));
  } else if (d.tests?.missing.length) lines.push(`no green run in the last ${LOOK_BACK} passed the failing tests: they may never have been green in this pipeline`);
  if (d.repos.some((r) => r.changed) || d.proof?.repos.some((r) => r.changed)) lines.push("start with the changes named in the error, then the rest; fix every error of this run in one go");
  return [...lines, ...d.notes].join("\n");
}
