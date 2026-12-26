// `dpek pipeline since-green --run <id|link>`: what changed since the last green run of the same pipeline. A failed
// integration test is nearly always explained by that diff, so it is the first step of a fix: the last green run on the
// same branch, else on the target branch (staging), and per repository the run checked out the commits and pull requests
// in between, the ones named in the error first.
import { basename } from "node:path";
import { shortBranch, type AdoClient } from "./ado.js";
import type { Ctx } from "./context.js";
import { errorLines, parseRunRef, pipelineLogsWithClient, runClientFor, type Build } from "./pipeline.js";
import { commitsBetween, groupChanges, pullRequestsOf, short, storyText, type Change } from "./sinceGreen.js";
import { loadTeamNear, teamTargetFor } from "./team.js";

/** How many succeeded runs per branch are read to find the last one before the failed run. */
const LOOK_BACK = 20;

type RunBuild = Build & { repository?: { id?: string; name?: string } };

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
  const out: RunRepo[] = [];
  if (b.sourceVersion) out.push({ alias: "self", id: b.repository?.id, name: b.repository?.name ?? "self", version: b.sourceVersion, ref: b.sourceBranch });
  if (!b.definition?.id) return out;
  try {
    type Res = { repository?: { id?: string; fullName?: string; name?: string }; version?: string; refName?: string };
    const r = await c.get<{ resources?: { repositories?: Record<string, Res> } }>(`pipelines/${b.definition.id}/runs/${b.id}`, { "api-version": "7.1" });
    for (const [alias, x] of Object.entries(r.resources?.repositories ?? {})) {
      if (!x?.version) continue;
      if (alias === "self") {
        if (!out.length) out.push({ alias, id: x.repository?.id, name: b.repository?.name ?? "self", version: x.version, ref: x.refName ?? b.sourceBranch });
        continue;
      }
      out.push({ alias, id: x.repository?.id, name: (x.repository?.fullName ?? x.repository?.name ?? alias).split("/").pop()!, version: x.version, ref: x.refName });
    }
  } catch {
    /* the pipelines API does not answer: only the run's own repository */
  }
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
  return out;
}

/** Succeeded runs of the definition on `branch`, newest first (only those queued before run `before`). */
async function greenRuns(c: AdoClient, definition: number, branch: string, before: number): Promise<RunBuild[]> {
  const r = await c.get<{ value?: RunBuild[] }>("build/builds", { definitions: definition, branchName: branch, resultFilter: "succeeded", queryOrder: "queueTimeDescending", $top: LOOK_BACK });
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

/** How many green runs per branch are compared in detail (each costs one read). */
const LIKE_FOR_LIKE = 8;

/**
 * What differs between two runs besides the code: their parameters (a workspace, an environment) and the branch each
 * other repository was checked out from (the first repository is the run's own). Empty: like for like.
 * @example runDifferences({ workspace: "integration_test" }, { workspace: "feature_x" }, [{ name: "cdp_central_repo" }, { name: "cdp_developers", ref: "refs/heads/staging" }], [{ name: "cdp_central_repo" }, { name: "cdp_developers", ref: "refs/heads/feature/1" }])
 * // ["parameter workspace: integration_test in the red run, feature_x in the green run", "cdp_developers branch: staging in the red run, feature/1 in the green run"]
 */
export function runDifferences(red: Record<string, unknown> | undefined, green: Record<string, unknown> | undefined, redRepos: Pick<RunRepo, "name" | "ref">[], greenRepos: Pick<RunRepo, "name" | "ref">[]): string[] {
  const out: string[] = [];
  const show = (v: unknown) => (v === undefined || v === "" ? "(none)" : typeof v === "string" ? v : JSON.stringify(v));
  for (const k of [...new Set([...Object.keys(red ?? {}), ...Object.keys(green ?? {})])].sort()) {
    if (show(red?.[k]) !== show(green?.[k])) out.push(`parameter ${k}: ${show(red?.[k])} in the red run, ${show(green?.[k])} in the green run`);
  }
  // the run's own branch is what is compared (the same branch, else the target); the other repositories' branches must match
  for (const r of redRepos.slice(1)) {
    const g = greenRepos.find((x) => x.name === r.name);
    if (!g) out.push(`${r.name}: not checked out in the green run`);
    else if (r.ref && g.ref && r.ref !== g.ref) out.push(`${r.name} branch: ${shortBranch(r.ref)} in the red run, ${shortBranch(g.ref)} in the green run`);
  }
  return out;
}

type Picked = { green: RunBuild; repos: RunRepo[]; why: string; differs: string[] };

/**
 * The green run to compare with: like for like first (same parameters, same branch per repository) on the same branch, then
 * on the target branch; else the newest green run on the same branch, else on the target, with what differs.
 */
async function pickGreen(c: AdoClient, run: RunBuild, runRepoList: Promise<RunRepo[]>, target: string): Promise<Picked | undefined> {
  const branch = shortBranch(run.sourceBranch ?? "");
  const places = [
    ...(run.sourceBranch ? [{ ref: run.sourceBranch, before: run.id, why: `green run on ${branch}` }] : []),
    ...(branch !== target ? [{ ref: `refs/heads/${target}`, before: Number.MAX_SAFE_INTEGER, why: `green run on ${target}` }] : []),
  ];
  let fallback: Picked | undefined;
  for (const p of places) {
    for (const g of (await greenRuns(c, run.definition!.id, p.ref, p.before)).slice(0, LIKE_FOR_LIKE)) {
      const repos = await runRepos(c, g);
      const differs = runDifferences(run.templateParameters, g.templateParameters, await runRepoList, repos);
      if (!differs.length) return { green: g, repos, why: `last like-for-like ${p.why} (same parameters and repository branches)`, differs };
      fallback ??= { green: g, repos, why: `no like-for-like green run found: the last ${p.why}`, differs };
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
  const run = await client.get<RunBuild>(`build/builds/${parseRunRef(o.run)}`);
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
  const resources = runRepos(client, run);
  const [lines, inputs, baseline] = await Promise.allSettled([log, resources, pickGreen(client, run, resources, target)]);
  const errors = readResult(lines);
  const after = readResult(inputs);
  const picked = readResult(baseline);
  const data: SinceGreen = { run: info, errors, repos: [], notes: [] };
  if (!picked) return { ...data, notes: [`no green run of ${pipeline} on ${branch}${branch !== target ? ` or ${target}` : ""} in the last ${LOOK_BACK}: nothing to compare`] };
  const { green, repos: before } = picked;
  data.green = { id: green.id, branch: shortBranch(green.sourceBranch ?? ""), commit: green.sourceVersion ?? "", finished: green.finishTime, why: picked.why, differs: picked.differs };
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
  if (evidence?.best) {
    const { b, passed } = evidence.best;
    const repos = await runRepos(client, b);
    data.proof = {
      id: b.id,
      branch: shortBranch(b.sourceBranch ?? ""),
      commit: b.sourceVersion ?? "",
      finished: b.finishTime,
      why: `the failing tests passed here (${passed.length}/${evidence.tests.missing.length})`,
      differs: runDifferences(run.templateParameters, b.templateParameters, after, repos),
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
    const candidates = (await client.get<{ value?: RunBuild[] }>("build/builds", { definitions: definition, resultFilter: "succeeded", queryOrder: "queueTimeDescending", $top: LOOK_BACK })).value ?? [];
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
async function diffRepos(client: AdoClient, before: RunRepo[], after: RunRepo[], words: string[], observedFiles: Map<string, string[]>): Promise<RepoDiff[]> {
  const out: RepoDiff[] = [];
  for (const a of after) {
    const b = before.find((x) => (a.id && x.id === a.id) || x.alias === a.alias || x.name === a.name);
    const diff: RepoDiff = { name: a.name, before: b?.version ?? "", after: a.version, changed: !!b && b.version !== a.version, changes: [] };
    out.push(diff);
    if (!b) {
      diff.unread = "not in the green run";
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

const notAlike = (g: GreenRef, pad = "") => (g.differs.length ? [`${pad}NOT like for like, besides the code: ${g.differs.join("; ")}. Say this before blaming a change; these can be the cause themselves`] : []);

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
  if (!d.repos.some((r) => r.changed)) lines.push(`no repository changed since the green run: the cause is outside the code (${d.green.differs.length ? "the differences above, " : ""}data, environment${d.tests?.missing.length ? ", the larger test set" : ""}); compare the two runs' logs. Running the red run again only helps against flakiness`);
  if (d.proof) {
    lines.push(`the failing tests passed in run ${d.proof.id} on ${d.proof.branch} (${when(d.proof)}): ${list(d.proof.passed)}; compare with it too`);
    lines.push(...notAlike(d.proof, "  "), ...repoLines(d.proof.repos, "  "));
  } else if (d.tests?.missing.length) lines.push(`no green run in the last ${LOOK_BACK} passed the failing tests: they may never have been green in this pipeline`);
  if (d.repos.some((r) => r.changed) || d.proof?.repos.some((r) => r.changed)) lines.push("start with the changes named in the error, then the rest; fix every error of this run in one go");
  return [...lines, ...d.notes].join("\n");
}
