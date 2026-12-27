import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AdoHttpError, AdoWriteUncertain, type AdoClient } from "../ado.js";
import { branchOf, checkSkips, mergeParameters, mergeVariables, planStages, readChanges, runState, seconds, variablesOf, yamlFacts, type PlanStage, type RawBuild, type RunState, type VarRow } from "../pipelineView.js";
import { BrowseError, cached, guarded, meOf, normPath, parseRef, repoClientOf, TTL, versionQuery, type Browse, type ReadMeta } from "./core.js";
import { NEVER_PUSH } from "./push.js";
import { UnsupportedZipError, zipEntries, zipRead } from "./zip.js";
import { ADO_PARALLEL, pool } from "../pool.js";
import { trace } from "../trace.js";

/**
 * The pipeline browser: the pipelines of a project as a folder tree with their latest run, one pipeline with its latest
 * runs, the run form read from the YAML on a branch, a run, the artifacts of a run, and draft pipelines (`draft-<name>` in
 * `\Drafts`, on their own branch) that the one who made them can remove again. Reads are cached like the repository
 * browser; nothing polls.
 */

const ZERO = "0".repeat(40);
export const DRAFT_FOLDER = "\\Drafts";
export const DRAFT_PREFIX = "draft-";

interface DefRaw {
  id: number;
  name: string;
  createdDate?: string;
  path?: string;
  repository?: { id?: string; name?: string; type?: string; defaultBranch?: string };
  process?: { type?: number; yamlFilename?: string };
  authoredBy?: { id?: string; displayName?: string; uniqueName?: string };
  latestBuild?: RawBuild;
  queue?: { id?: number; name?: string };
  variables?: Record<string, { value?: string; isSecret?: boolean; allowOverride?: boolean }>;
}

export interface LatestRun {
  id: number;
  number: string | null;
  state: RunState;
  branch: string;
  /** a pull request run: its number (branch is then the PR's source branch when known, else refs/pull/N/merge) */
  pr: number | null;
  queuedAt: string | null;
  finishedAt: string | null;
}

export interface PipelineRow {
  id: number;
  name: string;
  folder: string;
  repo: string | null;
  yamlPath: string | null;
  defaultBranch: string | null;
  isDraft: boolean;
  mine: boolean;
  latestRun: LatestRun | null;
  webUrl: string;
}

export interface FolderRow {
  path: string;
  name: string;
  parent: string | null;
  pipelines: number;
}

const short = (ref: string | undefined) => (ref ? ref.replace(/^refs\/heads\//, "") : null);
const folderOf = (p: string | undefined) => {
  const s = (p ?? "\\").replace(/\//g, "\\");
  return s.length > 1 ? s.replace(/\\+$/, "") : "\\";
};
export function isDraftDef(d: { name: string; path?: string }): boolean {
  if (typeof d.name !== "string" || !d.name.toLowerCase().startsWith(DRAFT_PREFIX) || typeof d.path !== "string") return false;
  const [root, folder, ...children] = folderOf(d.path).toLowerCase().split("\\");
  return root === "" && `\\${folder}` === DRAFT_FOLDER.toLowerCase() && children.every((part) => part !== "" && part !== "." && part !== "..");
}

const defUrl = (b: Browse, project: string, id: number) => `${b.client.remote.orgUrl}/${encodeURIComponent(project)}/_build?definitionId=${id}`;
const buildUrl = (b: Browse, project: string, id: number) => `${b.client.remote.orgUrl}/${encodeURIComponent(project)}/_build/results?buildId=${id}`;

export const prOf = (x: RawBuild): number | null => {
  const n = Number(x.triggerInfo?.["pr.number"] ?? /^refs\/pull\/(\d+)\//.exec(x.sourceBranch ?? "")?.[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
};

const latestOf = (x: RawBuild | undefined): LatestRun | null =>
  x ? { id: x.id, number: x.buildNumber ?? null, state: runState(x), branch: branchOf(x), pr: prOf(x), queuedAt: x.queueTime ?? null, finishedAt: x.finishTime ?? null } : null;

export function rowOfDef(b: Browse, project: string, d: DefRaw, meId: string): PipelineRow {
  return {
    id: d.id,
    name: d.name,
    folder: folderOf(d.path),
    repo: d.repository?.name ?? null,
    yamlPath: d.process?.type === 2 ? (d.process.yamlFilename ?? "").replace(/^\//, "") || null : null,
    defaultBranch: short(d.repository?.defaultBranch),
    isDraft: isDraftDef(d),
    mine: !!meId && d.authoredBy?.id?.toLowerCase() === meId.toLowerCase(),
    latestRun: latestOf(d.latestBuild),
    webUrl: defUrl(b, project, d.id),
  };
}

/** Every folder that holds a pipeline, with its parents; `pipelines` counts the pipelines in it and below. */
export function foldersOf(rows: { folder: string }[]): FolderRow[] {
  const map = new Map<string, FolderRow>();
  for (const r of rows) {
    let p = r.folder;
    for (;;) {
      const key = p.toLowerCase();
      const parent = p === "\\" ? null : p.lastIndexOf("\\") <= 0 ? "\\" : p.slice(0, p.lastIndexOf("\\"));
      const f = map.get(key) ?? { path: p, name: p === "\\" ? "" : p.slice(p.lastIndexOf("\\") + 1), parent, pipelines: 0 };
      f.pipelines++;
      map.set(key, f);
      if (parent === null) break;
      p = parent;
    }
  }
  return [...map.values()].sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: "base" }));
}

// ---- pipelines of a project ---------------------------------------------------------------------------------------------

export interface PipelinesResult extends ReadMeta {
  project: string;
  folders: FolderRow[];
  pipelines: PipelineRow[];
}

export async function browsePipelines(b: Browse, project: string): Promise<PipelinesResult> {
  const me = await meOf(b);
  const c = b.client.forProject(project);
  const { data, meta } = await guarded(b, project, () =>
    cached(b, `pipes|${b.org}|${project}`, 15 * 60_000, async () => {
      const defs = await c.list<DefRaw>("build/definitions", { includeLatestBuilds: true, includeAllProperties: true, queryOrder: "definitionNameAscending" });
      return defs.map((d) => rowOfDef(b, project, d, me.id));
    }),
  );
  return { project, ...meta, folders: foldersOf(data), pipelines: data };
}

// ---- one pipeline -----------------------------------------------------------------------------------------------------

export interface PipelineRun {
  id: number;
  number: string | null;
  state: RunState;
  branch: string;
  pr: number | null;
  message: string | null;
  requestedFor: { name: string; isMe: boolean };
  queuedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationSeconds: number | null;
  webUrl: string;
}

export interface PipelineResult extends ReadMeta {
  pipeline: PipelineRow & { yaml: { project: string; repo: string; path: string; defaultBranch: string | null } | null };
  runs: PipelineRun[];
  allRunsUrl: string;
}

async function messages(c: AdoClient, repoId: string | undefined, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!repoId || !ids.length) return out;
  try {
    const r = await c.post<{ value?: { commitId: string; comment?: string }[] }>(`git/repositories/${repoId}/commitsbatch`, { ids: [...new Set(ids)], $top: ids.length });
    for (const x of r.value ?? []) out.set(x.commitId, (x.comment ?? "").split("\n")[0].trim());
  } catch {
    /* the runs still show, without their messages */
  }
  return out;
}

export async function browsePipeline(b: Browse, project: string, id: number, top = 8): Promise<PipelineResult> {
  const me = await meOf(b);
  const c = b.client.forProject(project);
  const now = b.now();
  const { data, meta } = await guarded(b, project, () =>
    cached(b, `pipe|${b.org}|${project}|${id}|${top}`, TTL.short, async () => {
      const [d, builds] = await Promise.all([c.get<DefRaw>(`build/definitions/${id}`), c.get<{ value?: RawBuild[] }>("build/builds", { definitions: id, $top: top, queryOrder: "queueTimeDescending" }).then((x) => x.value ?? [])]);
      const msg = await messages(c, d.repository?.id, builds.map((x) => x.sourceVersion ?? "").filter(Boolean));
      const runs: PipelineRun[] = builds.map((x) => {
        const st = runState(x);
        const done = st !== "queued" && st !== "running" && st !== "cancelling";
        return {
          id: x.id,
          number: x.buildNumber ?? null,
          state: st,
          branch: branchOf(x),
          pr: prOf(x),
          message: (x.sourceVersion && msg.get(x.sourceVersion)) || x.triggerInfo?.["ci.message"] || null,
          requestedFor: { name: x.requestedFor?.displayName ?? "", isMe: !!me.id && x.requestedFor?.id?.toLowerCase() === me.id.toLowerCase() },
          queuedAt: x.queueTime ?? null,
          startedAt: x.startTime ?? null,
          finishedAt: x.finishTime ?? null,
          durationSeconds: seconds(x.startTime, x.finishTime, done ? undefined : now),
          webUrl: x._links?.web?.href ?? buildUrl(b, project, x.id),
        };
      });
      const row = rowOfDef(b, project, { ...d, latestBuild: builds[0] }, me.id);
      return { pipeline: { ...row, yaml: row.yamlPath && row.repo ? { project, repo: row.repo, path: `/${row.yamlPath}`, defaultBranch: row.defaultBranch } : null }, runs };
    }),
  );
  return { ...meta, ...data, allRunsUrl: defUrl(b, project, id) };
}

// ---- run form and run -------------------------------------------------------------------------------------------------

export interface RunPlan {
  pipeline: { id: number; name: string; repo: string | null; yamlPath: string | null };
  ref: { name: string; kind: "branch" | "tag" | "commit"; commit: string; message: string | null };
  parameters: { name: string; displayName: string | null; type: string; default: unknown; values: string[] | null; value: string | null }[];
  variables: VarRow[];
  stages: PlanStage[];
  dependencySource: "yaml" | "unknown";
}

const asText = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === "object" ? JSON.stringify(v) : String(v));

async function planOf(b: Browse, project: string, id: number, ref: string | undefined): Promise<{ plan: RunPlan; def: DefRaw }> {
  const c = b.client.forProject(project);
  const d = await c.get<DefRaw>(`build/definitions/${id}`);
  if (d.process?.type !== 2 || !d.process.yamlFilename || !d.repository?.id) throw new BrowseError("badInput", `pipeline ${d.name} is not a YAML pipeline in Azure Repos; run it in the browser`);
  const spec = parseRef(ref) ?? { name: short(d.repository.defaultBranch) ?? "main", kind: "branch" as const };
  const rc = repoClientOf(b, project, d.repository.id);
  const item = await rc.get<{ content?: string; commitId?: string }>(`${rc.repoPath()}/items`, { path: d.process.yamlFilename, includeContent: true, ...versionQuery(spec) }).catch((e: Error) => {
    throw new BrowseError(/\(404\)|not found/i.test(e.message) ? "notFound" : "failed", `${d.process!.yamlFilename} is not on ${spec.kind} ${spec.name}: ${e.message}`);
  });
  const commit = item.commitId ?? "";
  let message: string | null = null;
  try {
    message = (await rc.get<{ comment?: string }>(`${rc.repoPath()}/commits/${commit}`)).comment?.split("\n")[0].trim() || null;
  } catch {
    message = null;
  }
  const y = yamlFacts(item.content ?? "");
  const stageList = y.stageDeps ? [...y.stageDeps.keys()].map((s) => ({ identifier: s, name: s })) : [];
  return {
    def: d,
    plan: {
      pipeline: { id: d.id, name: d.name, repo: d.repository.name ?? null, yamlPath: d.process.yamlFilename.replace(/^\//, "") },
      ref: { name: spec.name, kind: spec.kind, commit, message },
      parameters: y.parameters.map((p) => ({ ...p, value: asText(p.default) })),
      variables: variablesOf(d.variables, undefined),
      stages: planStages(stageList, y.stageDeps),
      dependencySource: y.stageDeps ? "yaml" : "unknown",
    },
  };
}

export async function browseRunPlan(b: Browse, project: string, id: number, ref?: string): Promise<RunPlan> {
  return guarded(b, project, async () => (await planOf(b, project, id, ref)).plan);
}

export interface RunResult {
  id: number;
  number: string | null;
  pipeline: string;
  branch: string | null;
  tag: string | null;
  commit: string;
  skipped: string[];
  changed: { parameters: string[]; variables: string[] };
  webUrl: string;
}

/** A wrong value, skip or changes file is the user's input: badInput, nothing is queued. */
function checked<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    throw new BrowseError("badInput", (e as Error).message);
  }
}

export async function browseRun(b: Browse, project: string, id: number, o: { branch?: string; tag?: string; commit?: string; changesFile?: string }): Promise<RunResult> {
  if (o.branch && o.tag) throw new BrowseError("badInput", "give --branch or --tag, not both");
  if (o.commit && !/^[0-9a-f]{7,40}$/i.test(o.commit)) throw new BrowseError("badInput", `'${o.commit}' is not a commit id`);
  const changes = checked(() => readChanges(o.changesFile));
  return guarded(b, project, async () => {
    const { plan } = await planOf(b, project, id, o.tag ? `tag:${o.tag}` : o.branch);
    const skipped = checked(() => checkSkips(plan.stages, changes.skipStages ?? []));
    const params = checked(() => mergeParameters(plan.parameters, changes.parameters));
    const vars = checked(() => mergeVariables(plan.variables, changes.variables));
    // the YAML gives the defaults itself: only what the user changed is sent
    const templateParameters = Object.fromEntries(params.changed.map((k) => [k, params.all[k]]));
    const varsChanged = Object.fromEntries(vars.changed.map((k) => [k, vars.send[k]]));
    const refName = plan.ref.kind === "tag" ? `refs/tags/${plan.ref.name}` : `refs/heads/${plan.ref.name}`;
    const body = {
      resources: { repositories: { self: { refName, ...(o.commit ? { version: o.commit } : {}) } } },
      ...(Object.keys(templateParameters).length ? { templateParameters } : {}),
      ...(Object.keys(varsChanged).length ? { variables: varsChanged } : {}),
      ...(skipped.length ? { stagesToSkip: skipped } : {}),
    };
    const r = await b.client.forProject(project).post<{ id: number; name?: string }>(`pipelines/${id}/runs`, body);
    return {
      id: r.id,
      number: r.name ?? null,
      pipeline: plan.pipeline.name,
      branch: plan.ref.kind === "branch" ? plan.ref.name : null,
      tag: plan.ref.kind === "tag" ? plan.ref.name : null,
      commit: o.commit ?? plan.ref.commit,
      skipped,
      changed: { parameters: params.changed, variables: vars.changed },
      webUrl: buildUrl(b, project, r.id),
    };
  });
}

/** After a browse push: can the pipeline run on the new branch (it reads this very file from this repository)? */
export async function runnableOn(b: Browse, project: string, id: number, repo: string, path: string): Promise<{ id: number; name: string; runnable: boolean; reason: string | null }> {
  const d = await b.client.forProject(project).get<DefRaw>(`build/definitions/${id}`);
  const yaml = d.process?.type === 2 ? normPath(d.process.yamlFilename) : undefined;
  const sameRepo = !!d.repository && [d.repository.name, d.repository.id].some((x) => (x ?? "").toLowerCase() === repo.toLowerCase());
  if (!yaml) return { id, name: d.name, runnable: false, reason: `${d.name} is not a YAML pipeline` };
  if (!sameRepo) return { id, name: d.name, runnable: false, reason: `${d.name} reads its YAML from ${d.repository?.name ?? "another repository"}` };
  if (yaml.toLowerCase() !== normPath(path).toLowerCase()) return { id, name: d.name, runnable: true, reason: `${d.name} runs ${yaml}, not this file; it can still run on the new branch` };
  return { id, name: d.name, runnable: true, reason: null };
}

// ---- artifacts -------------------------------------------------------------------------------------------------------

interface ArtifactRaw {
  id?: number;
  name: string;
  resource?: { type?: string; downloadUrl?: string; properties?: { artifactsize?: string } };
}

export const MAX_ARTIFACT_ZIP = 100 * 1024 * 1024;

async function artifactList(b: Browse, project: string, run: number): Promise<ArtifactRaw[]> {
  return (await b.client.forProject(project).get<{ value?: ArtifactRaw[] }>(`build/builds/${run}/artifacts`)).value ?? [];
}

export async function browseArtifacts(b: Browse, project: string, run: number): Promise<{ run: number; artifacts: { name: string; type: string | null; bytes: number | null; files: null }[] }> {
  return guarded(b, project, async () => ({
    run,
    artifacts: (await artifactList(b, project, run)).map((a) => ({ name: a.name, type: a.resource?.type ?? null, bytes: a.resource?.properties?.artifactsize ? Number(a.resource.properties.artifactsize) : null, files: null })),
  }));
}

const safe = (s: string) => s.replace(/[^\w.-]+/g, "_");
/** One part of a path inside the artifact as a folder name: `.` and `..` (a zip may name them) never leave the artifact's folder. */
const safePart = (s: string) => (/^\.*$/.test(s) ? "_" : safe(s));
export const artifactDir = (b: Browse, project: string, run: number, name: string) => join(tmpdir(), "dpek-artifacts", safe(`${b.org}-${project}-${run}-${name}`));

/** The artifact as a zip in a temporary folder; a finished run's artifact does not change, so a zip already there is used again. */
async function artifactZip<T>(b: Browse, project: string, run: number, name: string, inspect: (buf: Buffer) => T): Promise<{ zip: string; result: T } | { tooLarge: number }> {
  const a = (await artifactList(b, project, run)).find((x) => x.name === name);
  if (!a) throw new BrowseError("notFound", `run ${run} has no artifact '${name}'`);
  const size = Number(a.resource?.properties?.artifactsize ?? 0);
  if (size > MAX_ARTIFACT_ZIP) return { tooLarge: size };
  const zip = join(artifactDir(b, project, run, name), `${safe(name)}.zip`);
  if (!b.refresh && existsSync(zip) && statSync(zip).size > 0) {
    try {
      return { zip, result: inspect(readFileSync(zip)) };
    } catch (e) {
      if (e instanceof UnsupportedZipError) throw e;
      // A damaged download from an older CLI does not make the artifact permanently unavailable.
    }
  }
  const url = a.resource?.downloadUrl;
  if (!url) throw new BrowseError("failed", `artifact '${name}' has no download address (type ${a.resource?.type ?? "unknown"})`);
  const zipUrl = /format=zip/i.test(url) ? url : `${url}${url.includes("?") ? "&" : "?"}%24format=zip`;
  const bytes = Buffer.from(await b.client.fetchBytes(zipUrl, MAX_ARTIFACT_ZIP));
  const result = inspect(bytes);
  mkdirSync(dirname(zip), { recursive: true });
  // written aside and then renamed: a half-written zip (the CLI stopped) would otherwise be used again for good
  const part = `${zip}.${process.pid}.tmp`;
  writeFileSync(part, bytes);
  renameSync(part, zip);
  return { zip, result };
}

/** Paths inside the artifact, without the artifact's own top folder. */
const inside = (name: string, p: string) => (p.startsWith(`${name}/`) ? p.slice(name.length + 1) : p);

export async function browseArtifactFiles(b: Browse, project: string, run: number, name: string): Promise<{ run: number; artifact: string; files: { path: string; bytes: number }[] | null; tooLarge: boolean }> {
  return guarded(b, project, async () => {
    const z = await artifactZip(b, project, run, name, zipEntries);
    if ("tooLarge" in z) return { run, artifact: name, files: null, tooLarge: true };
    return { run, artifact: name, files: z.result.map((e) => ({ path: inside(name, e.path), bytes: e.bytes })), tooLarge: false };
  });
}

const TEXT_EXT = /\.(txt|log|xml|json|md|ya?ml|csv|tsv|py|sql|sh|ps1|trx|ini|cfg|toml|out|err|js|ts|css)$/i;

export function kindOfFile(path: string, data: Buffer): "text" | "html" | "log" | "binary" {
  if (/\.html?$/i.test(path)) return "html";
  if (/\.log$/i.test(path)) return "log";
  if (TEXT_EXT.test(path)) return "text";
  return data.subarray(0, 8000).includes(0) ? "binary" : "text";
}

export interface OpenResult {
  run: number;
  artifact: string;
  path: string | null;
  file: string;
  bytes: number;
  kind: "text" | "html" | "log" | "binary" | "zip";
  content: string | null;
}

export async function browseArtifactOpen(b: Browse, project: string, run: number, name: string, path?: string, maxBytes = 2 * 1024 * 1024): Promise<OpenResult> {
  return guarded(b, project, async () => {
    const want = path?.replace(/^\/+/, "") ?? "";
    if (!path) {
      const z = await artifactZip(b, project, run, name, (buf) => {
        try {
          zipEntries(buf);
        } catch (e) {
          if (!(e instanceof UnsupportedZipError)) throw e; // zip64 is still downloadable as a raw archive
        }
        return buf.length;
      });
      if ("tooLarge" in z) throw new BrowseError("badInput", `artifact '${name}' is ${Math.round(z.tooLarge / 1048576)} MB; open it in the browser`);
      return { run, artifact: name, path: null, file: z.zip, bytes: z.result, kind: "zip", content: null };
    }
    const z = await artifactZip(b, project, run, name, (buf) => {
      const entry = zipEntries(buf).find((x) => inside(name, x.path) === want);
      return entry ? zipRead(buf, entry) : undefined;
    });
    if ("tooLarge" in z) throw new BrowseError("badInput", `artifact '${name}' is ${Math.round(z.tooLarge / 1048576)} MB; open it in the browser`);
    const data = z.result;
    if (!data) throw new BrowseError("notFound", `artifact '${name}' has no file '${want}'`);
    const file = join(artifactDir(b, project, run, name), "files", ...want.split("/").map(safePart));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
    const kind = kindOfFile(want, data);
    return { run, artifact: name, path: want, file, bytes: data.length, kind, content: kind !== "binary" && data.length <= maxBytes ? data.toString("utf8") : null };
  });
}

// ---- drafts ----------------------------------------------------------------------------------------------------------

export function draftName(name: string): string {
  const n = name.trim().replace(/^draft-/i, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,60}$/.test(n)) throw new BrowseError("badInput", `'${name}' is not a draft name: letters, digits and - only (the prefix draft- is added)`);
  return `${DRAFT_PREFIX}${n}`;
}

export function emptyDraftYaml(full: string): string {
  return [
    `# ${full}: a draft pipeline to try things out; remove it with Clean up Drafts`,
    "trigger: none",
    "pr: none",
    "",
    "pool:",
    "  vmImage: ubuntu-latest",
    "",
    "stages:",
    "  - stage: Draft",
    "    jobs:",
    "      - job: run",
    "        steps:",
    `          - script: echo "Hello from ${full}"`,
    "            displayName: Run script",
    "",
  ].join("\n");
}

const protectedBranch = (branch: string) => {
  const s = branch.replace(/^refs\/heads\//, "").toLowerCase();
  return NEVER_PUSH.includes(s) || s.startsWith("release/");
};

const fullCommit = (sha: unknown): sha is string =>
  typeof sha === "string" && /^[0-9a-f]{40}$/i.test(sha) && sha !== ZERO;

async function deleteDraftRef(client: AdoClient, name: string, sha: string): Promise<void> {
  const changed = await client.post<{ value?: { name?: string; success?: boolean; updateStatus?: string }[] }>(
    `${client.repoPath()}/refs`, [{ name, oldObjectId: sha, newObjectId: ZERO }],
  );
  if (trace.dryRun) return;
  const results = changed?.value;
  const confirmation = Array.isArray(results) && results.length === 1 ? results[0] : undefined;
  if (confirmation?.success !== true || (confirmation.name !== undefined && confirmation.name !== name))
    throw new Error(`Azure DevOps did not confirm the ref update: ${confirmation?.updateStatus ?? "unknown"}`);
}

export interface DraftCreated {
  pipeline: { id: number; name: string; folder: string };
  repo: string;
  branch: string;
  startedFrom: string;
  yamlPath: string;
  commit: string;
  webUrl: string;
}

export async function browseDraftCreate(b: Browse, o: { project: string; repo: string; name: string; branch: string; fromPipeline?: number; empty?: boolean }): Promise<DraftCreated> {
  const full = draftName(o.name);
  const branch = o.branch.trim().replace(/^refs\/heads\//, "");
  if (!branch || protectedBranch(branch)) throw new BrowseError("protectedBranch", `a draft never goes on ${branch || "an empty branch name"}; give a new feature branch`);
  if (!o.fromPipeline && !o.empty) throw new BrowseError("badInput", "give --from-pipeline <id> (a copy of its YAML) or --empty (one stage, one script step)");
  const c = b.client.forProject(o.project);
  return guarded(b, o.project, async () => {
    const rc = repoClientOf(b, o.project, o.repo);
    const repo = await rc.get<{ id: string; name: string; defaultBranch?: string }>(rc.repoPath());
    const base = short(repo.defaultBranch) ?? "main";
    const refs = (await rc.get<{ value?: { name: string; objectId: string }[] }>(`${rc.repoPath()}/refs`, { filter: `heads/${branch}` })).value ?? [];
    if (refs.some((r) => r.name === `refs/heads/${branch}`)) throw new BrowseError("branchExists", `branch ${branch} already exists; pick another name`);
    const baseRef = ((await rc.get<{ value?: { name: string; objectId: string }[] }>(`${rc.repoPath()}/refs`, { filter: `heads/${base}` })).value ?? []).find((r) => r.name === `refs/heads/${base}`);
    if (!baseRef) throw new BrowseError("notFound", `the default branch ${base} of ${repo.name} was not found`);
    const existing = (await c.get<{ value?: { id: number; name: string }[] }>("build/definitions", { name: full })).value ?? [];
    if (existing.some((d) => d.name.toLowerCase() === full)) throw new BrowseError("badInput", `a pipeline named ${full} already exists`);
    let content = emptyDraftYaml(full);
    let queue: { id?: number } | undefined;
    if (o.fromPipeline) {
      const src = await c.get<DefRaw>(`build/definitions/${o.fromPipeline}`);
      if (src.process?.type !== 2 || !src.process.yamlFilename || !src.repository?.id) throw new BrowseError("badInput", `pipeline ${src.name} is not a YAML pipeline in Azure Repos; start from the empty template`);
      const sc = repoClientOf(b, o.project, src.repository.id);
      // the pipeline's own default branch first, then the repository's (a pipeline's branch may be gone)
      const srcRepo = await sc.get<{ defaultBranch?: string }>(sc.repoPath());
      const tries = [...new Set([short(src.repository.defaultBranch), short(srcRepo.defaultBranch)].filter((x): x is string => !!x))];
      let text: string | undefined;
      for (const br of tries) {
        try {
          text = (await sc.get<{ content?: string }>(`${sc.repoPath()}/items`, { path: src.process.yamlFilename, includeContent: true, ...versionQuery({ name: br, kind: "branch" }) })).content ?? "";
          break;
        } catch {
          /* try the next branch */
        }
      }
      if (text === undefined) throw new BrowseError("notFound", `${src.process.yamlFilename} of ${src.name} is not on ${tries.join(" or ")}; start from the empty template or another pipeline`);
      content = `# ${full}: a copy of ${src.name} (${src.process.yamlFilename}) to try things out\n${text}`;
      queue = src.queue;
    }
    if (!queue?.id) queue = ((await c.get<{ value?: { id: number }[] }>("distributedtask/queues", { queueNames: "Azure Pipelines" })).value ?? [])[0];
    const yamlPath = `pipelines/${full}.yml`;
    const ref = `refs/heads/${branch}`;
    const inspectBranch = "Check dpek browse branches --project <project> --repo <repo> --filter <branch> --refresh before trying another write.";
    const push = await rc.post<{
      commits?: { commitId: string }[];
      refUpdates?: { name?: string; newObjectId?: string }[];
    }>(`${rc.repoPath()}/pushes`, {
      refUpdates: [{ name: ref, oldObjectId: ZERO }],
      commits: [{ comment: `ci: draft pipeline ${full}`, parents: [baseRef.objectId], changes: [{ changeType: "add", item: { path: `/${yamlPath}` }, newContent: { content, contentType: "rawtext" } }] }],
    }).catch((e: Error) => {
      if (!(e instanceof AdoWriteUncertain)) throw e;
      throw new Error(`the push of branch ${branch} could not be confirmed: ${e.message}. No pipeline or rollback was attempted. ${inspectBranch}`);
    });
    const commit = Array.isArray(push?.commits) && push.commits.length === 1 ? push.commits[0]?.commitId ?? "" : "";
    const updates = push?.refUpdates;
    const updated = Array.isArray(updates) && updates.length === 1 ? updates[0] : undefined;
    const matchesRef = updates === undefined || (updated?.name === ref && fullCommit(updated.newObjectId) && updated.newObjectId.toLowerCase() === commit.toLowerCase());
    if (!trace.dryRun && (!fullCommit(commit) || !matchesRef))
      throw new Error(`the commit on branch ${branch} could not be confirmed. No pipeline or rollback was attempted. ${inspectBranch}`);
    const unknownCreation = (reason: string) => new Error(
      `pipeline creation could not be confirmed for ${full}: ${reason}. Branch ${branch} at ${commit} was kept. Check dpek browse drafts --project <project> --refresh and inspect the branch before trying another write.`,
    );
    let made: { id: number; name: string };
    try {
      made = await c.post<{ id: number; name: string }>("build/definitions", {
        name: full,
        path: DRAFT_FOLDER,
        type: "build",
        quality: "definition",
        queueStatus: "enabled",
        process: { type: 2, yamlFilename: yamlPath },
        repository: { id: repo.id, name: repo.name, type: "TfsGit", defaultBranch: ref },
        ...(queue?.id ? { queue: { id: queue.id } } : {}),
      });
    } catch (e) {
      // A conflict may identify another definition. An uncertain reply may have created this one.
      if (!(e instanceof AdoHttpError) || e.status < 400 || e.status >= 500 || e.status === 409)
        throw unknownCreation((e as Error).message);
      const refusal = `pipeline creation was refused for ${full}: ${e.message}`;
      try {
        await deleteDraftRef(rc, ref, commit);
      } catch (rollback) {
        throw new Error(`${refusal}. Rollback of branch ${branch} at ${commit} was not confirmed: ${(rollback as Error).message}. ${inspectBranch}`);
      }
      throw new Error(`${refusal}; branch rollback confirmed for ${branch}`);
    }
    if (!trace.dryRun && (!Number.isSafeInteger(made?.id) || made.id <= 0 || made.name !== full))
      throw unknownCreation("Azure DevOps did not return this pipeline's id and name");
    return { pipeline: { id: made.id, name: made.name, folder: DRAFT_FOLDER }, repo: repo.name, branch, startedFrom: base, yamlPath, commit, webUrl: defUrl(b, o.project, made.id) };
  });
}

export interface DraftRow {
  id: number;
  name: string;
  repo: string | null;
  branch: string | null;
  yamlPath: string | null;
  runs: number;
  latestRun: LatestRun | null;
  branchAhead: number | null;
  /** when the pipeline's newest revision was saved: for a draft (never edited here) when it was made */
  createdAt: string | null;
  mine: boolean;
  webUrl: string;
}

async function runCount(c: AdoClient, id: number): Promise<number> {
  return ((await c.get<{ value?: unknown[] }>("build/builds", { definitions: id, $top: 1000 })).value ?? []).length;
}

async function aheadOf(b: Browse, project: string, repoId: string | undefined, branch: string | null): Promise<number | null> {
  if (!repoId || !branch) return null;
  try {
    const rc = repoClientOf(b, project, repoId);
    const r = await rc.get<{ aheadCount?: number }>(`${rc.repoPath()}/stats/branches`, { name: branch });
    return r.aheadCount ?? null;
  } catch {
    return null;
  }
}

export async function browseDrafts(b: Browse, project: string): Promise<{ project: string; drafts: DraftRow[] }> {
  const me = await meOf(b);
  const c = b.client.forProject(project);
  return guarded(b, project, async () => {
    const defs = (await c.list<DefRaw>("build/definitions", { path: DRAFT_FOLDER, includeLatestBuilds: true, includeAllProperties: true })).filter(isDraftDef);
    // every draft at the same time, its run count and its branch's lead together; the rows keep the order of the definitions
    const drafts = await pool(defs, ADO_PARALLEL, async (d): Promise<DraftRow> => {
      const row = rowOfDef(b, project, d, me.id);
      const [runs, branchAhead] = await Promise.all([runCount(c, d.id), aheadOf(b, project, d.repository?.id, row.defaultBranch)]);
      return { id: d.id, name: d.name, repo: row.repo, branch: row.defaultBranch, yamlPath: row.yamlPath, runs, latestRun: row.latestRun, branchAhead, createdAt: d.createdDate ?? null, mine: row.mine, webUrl: row.webUrl };
    });
    return { project, drafts };
  });
}

export interface DraftDeleted {
  deleted: { pipeline: { id: number; name: string }; runs: number; branch: string | null; repo: string | null };
  runsKept: number;
  branchKept: string | null;
  dryRun?: true;
}

/** Removes an owned draft pipeline, its unretained runs, and its own unprotected branch. */
export async function browseDraftDelete(b: Browse, project: string, id: number, o: { keepBranch?: boolean; commit?: string } = {}): Promise<DraftDeleted> {
  const expected = o.commit;
  if (expected !== undefined && (!fullCommit(expected) || o.keepBranch))
    throw new BrowseError("badInput", "--commit needs a full 40-character branch commit and cannot be combined with --keep-branch");
  const me = await meOf(b);
  const c = b.client.forProject(project);
  return guarded(b, project, async () => {
    const d = await c.get<DefRaw>(`build/definitions/${id}`);
    if (d.id !== id) throw new BrowseError("failed", `the definition returned does not match pipeline ${id}; nothing was removed`);
    if (!isDraftDef(d)) throw new BrowseError("badInput", `${d.name} is not a draft (only pipelines named draft-... in ${DRAFT_FOLDER} or its subfolders are removed here)`);
    if (!me.id || d.authoredBy?.id?.toLowerCase() !== me.id.toLowerCase()) throw new BrowseError("noAccess", `${d.name} was made by ${d.authoredBy?.displayName ?? "someone else"}; only the one who made a draft removes it here`);
    const branch = short(d.repository?.defaultBranch);
    const refName = branch ? `refs/heads/${branch}` : undefined;
    const listed = await c.request<{ value?: { id: number; definition?: { id?: number } }[] }>(
      "GET", "build/builds", { query: { definitions: id, $top: 1000 } },
    );
    if (!Array.isArray(listed.data.value) || listed.headers.has("x-ms-continuationtoken"))
      throw new BrowseError("failed", `the run list is incomplete for pipeline ${id}; nothing was removed`);
    const ids = [...new Set(listed.data.value.map((x) => {
      if (!Number.isSafeInteger(x?.id) || x.id < 1 || (x.definition?.id !== undefined && x.definition.id !== id))
        throw new BrowseError("failed", `the run list contains an unverified run for pipeline ${id}; nothing was removed`);
      return x.id;
    }))];
    // Preflight every run before the first deletion. Only the exact pipeline and branch can own leases we may remove.
    const expectedOwners = new Set([`pipeline:${id}`]);
    if (d.repository?.id && refName) expectedOwners.add(`branch:${d.repository.id}:${refName}`.toLowerCase());
    const plans = await pool(ids, ADO_PARALLEL, async (run) => {
      try {
        const response = await c.request<{ value?: { leaseId: number; ownerId?: string; definitionId?: number }[] }>("GET", `build/builds/${run}/leases`);
        const leases = response.data.value;
        if (!Array.isArray(leases) || response.headers.has("x-ms-continuationtoken") ||
            leases.some((l) => !Number.isSafeInteger(l?.leaseId) || l.leaseId < 1 || typeof l.ownerId !== "string" || !l.ownerId))
          throw new Error("the list is incomplete");
        const own = leases.every((l) => expectedOwners.has(l.ownerId!.toLowerCase()) && (l.definitionId === undefined || l.definitionId === id));
        return { run, leaseIds: own ? leases.map((l) => l.leaseId) : undefined };
      } catch (e) {
        return { run, error: (e as Error).message };
      }
    });
    const unknown = plans.find((plan) => plan.error !== undefined);
    if (unknown) throw new Error(`retention leases could not be verified for run ${unknown.run}; nothing was removed: ${unknown.error}`);

    let candidate: { client: AdoClient; name: string; sha: string } | undefined;
    let kept: string | null = null;
    const unconfirmed = (e: unknown) => `branch ${branch} was not removed or its removal could not be confirmed: ${(e as Error).message}`;
    if (branch && o.keepBranch) kept = `branch ${branch} is kept, as asked`;
    else if (branch && !branch.split("/").at(-1)?.toLowerCase().startsWith(DRAFT_PREFIX))
      kept = `branch ${branch} is kept: its name does not say it was made for the draft`;
    else if (branch && protectedBranch(branch)) kept = `branch ${branch} is protected and is kept`;
    else if (branch && refName) {
      try {
        if (!d.repository?.id || !d.repository.defaultBranch?.startsWith("refs/heads/"))
          throw new Error("the draft's repository or branch could not be verified");
        const rc = repoClientOf(b, project, d.repository.id);
        const repo = await rc.get<{ id?: string; defaultBranch?: string }>(rc.repoPath());
        if (!repo.defaultBranch?.startsWith("refs/heads/") || (repo.id !== undefined && repo.id !== d.repository.id))
          throw new Error("the repository's identity or default branch could not be verified");
        if (repo.defaultBranch === refName) kept = `branch ${branch} is the default branch of the repository and is kept`;
        else {
          const refs = await rc.get<{ value?: { name: string; objectId: string }[] }>(`${rc.repoPath()}/refs`, { filter: `heads/${branch}` });
          if (!Array.isArray(refs.value)) throw new Error("the branch list could not be verified");
          const matching = refs.value.filter((r) => r?.name === refName);
          if (!matching.length) kept = `branch ${branch} was already absent`;
          else {
            const [ref] = matching;
            if (matching.length !== 1 || !fullCommit(ref.objectId))
              throw new Error("the branch commit could not be verified");
            candidate = { client: rc, name: ref.name, sha: ref.objectId };
          }
        }
      } catch (e) {
        kept = unconfirmed(e);
      }
    }

    if (expected !== undefined && candidate?.sha.toLowerCase() !== expected.toLowerCase()) {
      const current = candidate ? `the current tip of ${branch} is ${candidate.sha}` : kept ?? "the draft branch could not be verified";
      throw new BrowseError("failed", `could not verify the expected branch commit ${expected}: ${current}; nothing was removed`);
    }

    // Start no further destructive action once an outcome is uncertain.
    let runs = 0;
    for (const { run, leaseIds } of plans) {
      if (!leaseIds) continue; // a verified external lease intentionally keeps this run
      if (leaseIds.length) {
        try {
          await c.del("build/retention/leases", { ids: leaseIds.join(",") });
        } catch (e) {
          throw new Error(`removal of retention leases for run ${run} was not confirmed after ${runs} run(s) removed; no further deletion was attempted: ${(e as Error).message}`);
        }
      }
      try {
        await c.del(`build/builds/${run}`);
        runs++;
      } catch (e) {
        throw new Error(`run ${run} removal was not confirmed${leaseIds.length ? " after removing its leases" : ""}; ${runs} earlier run(s) removed; no further deletion was attempted: ${(e as Error).message}`);
      }
    }
    const runsKept = ids.length - runs;
    try {
      await c.del(`build/definitions/${id}`);
    } catch (e) {
      throw new Error(`draft pipeline ${id} removal was not confirmed: ${runs} run(s) removed, ${runsKept} kept; the branch was not changed: ${(e as Error).message}`);
    }

    let branchGone: string | null = null;
    if (candidate) {
      const { client: rc, name, sha } = candidate;
      try {
        // Compare and swap the tip read before the first mutation. A newer push must keep the branch.
        await deleteDraftRef(rc, name, sha);
        branchGone = branch ?? null;
      } catch (e) {
        kept = unconfirmed(e);
      }
    }
    return {
      deleted: { pipeline: { id: d.id, name: d.name }, runs, branch: branchGone, repo: d.repository?.name ?? null },
      runsKept, branchKept: kept, ...(trace.dryRun ? { dryRun: true } : {}),
    };
  });
}
