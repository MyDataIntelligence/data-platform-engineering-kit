import { parallelOf } from "./pool.js";
import { adviceField, adviceSection, pickTips, yamlTips, type Tip } from "./pipelineAdvice.js";
import { presentation } from "./personalOutput.js";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { parse, stringify } from "yaml";
import { branchRef, closedPrLine, type AdoClient, type PullRequest, shortBranch } from "./ado.js";
import { readLiveState } from "./adoCache.js";
import { dpekDir, ensureDir } from "./dpekDir.js";
import { getThreads, type ThreadView } from "./comments.js";
import { repoClient, type Ctx } from "./context.js";
import { diffLines } from "./diff.js";
import { addedCustomLines, type CustomLine } from "./fabricCicd.js";
import { DpekError } from "./errors.js";
import { neverDeleted, removeLocalAfterComplete } from "./branchCleanup.js";
import { currentBranch, originDefaultBranch, workItemFromBranch } from "./git.js";
import { evaluations } from "./policy.js";
import { projectIdOf } from "./pr.js";
import { getRequestedPr, parsePrRef, prIdIn, readPrPair, uniqueActiveBranchPr, verifiedBranchPr } from "./prRef.js";
import { summaryBuilds, summaryWarning, type Build } from "./pipeline.js";
import { loadTeam, readUtf8, type TeamConfig } from "./team.js";
import { untrustedBlock } from "./untrusted.js";
import { stripSignature } from "./noSignature.js";

interface PrFull extends PullRequest {
  createdBy?: { displayName?: string; id?: string };
  creationDate?: string;
  mergeStatus?: string;
  reviewers?: { displayName?: string; vote?: number }[];
  autoCompleteSetBy?: { displayName?: string };
  workItemRefs?: { id: string }[];
}

interface Iteration {
  id: number;
  sourceRefCommit?: { commitId: string };
  commonRefCommit?: { commitId: string };
}

export interface FileChange {
  path: string;
  type: string;
  added?: number;
  removed?: number;
  diff?: string;
}

const getFull = (c: AdoClient, id: number) => getRequestedPr(c, id) as Promise<PrFull>;

export async function latestIteration(c: AdoClient, id: number): Promise<Iteration | undefined> {
  const its = await c.list<Iteration>(`${c.repoPath()}/pullrequests/${id}/iterations`);
  return its.sort((a, b) => b.id - a.id)[0];
}

export async function changesOf(c: AdoClient, id: number, it: Iteration | undefined): Promise<FileChange[]> {
  if (!it) return [];
  const files: FileChange[] = [];
  for await (const entries of changePages(c, id, it.id)) {
    for (const e of entries) {
      if (e.item?.path && !e.item.isFolder) files.push({ path: e.item.path, type: String(e.changeType ?? "edit").split(",")[0].trim() });
    }
  }
  return files;
}

interface IterationChange {
  item?: { path?: string; isFolder?: boolean };
  changeType?: string;
  changeTrackingId?: number;
}

/** All changes against the target, including those past Azure DevOps' first page. */
export async function* changePages(c: AdoClient, id: number, iteration: number) {
  let skip = 0;
  for (let page = 0; page < 25; page++) {
    const r = await c.get<{ changeEntries?: IterationChange[]; nextSkip?: number }>(`${c.repoPath()}/pullrequests/${id}/iterations/${iteration}/changes`, { $top: 2000, $skip: skip });
    // A missing continuation page must never look like the end of a complete review.
    if (!Array.isArray(r?.changeEntries)) break;
    yield r.changeEntries;
    if (r.nextSkip == null || r.nextSkip === 0) return;
    if (!Number.isSafeInteger(r.nextSkip) || r.nextSkip <= skip) break;
    skip = r.nextSkip;
  }
  throw new DpekError(`could not read all changes of PR !${id}`);
}

/**
 * Every file of the PR's last iteration, lower case, page by page (Azure DevOps gives 100 changes per call unless asked for
 * more); undefined when the list could not be read whole.
 */
async function allChangedPaths(c: AdoClient, id: number): Promise<Set<string> | undefined> {
  try {
    const it = await latestIteration(c, id);
    if (!it) return undefined;
    const out = new Set<string>();
    for await (const entries of changePages(c, id, it.id))
      for (const e of entries) if (e.item?.path && !e.item.isFolder) out.add(e.item.path.toLowerCase());
    return out;
  } catch {
    return undefined;
  }
}

export async function fileAt(c: AdoClient, path: string, commit: string): Promise<string | undefined> {
  try {
    return await c.getText(`${c.repoPath()}/items`, { path, "versionDescriptor.version": commit, "versionDescriptor.versionType": "commit", $format: "text" });
  } catch {
    return undefined;
  }
}

export interface ShowOpts {
  pr: string;
  maxFiles?: number;
  maxDiffLines?: number;
  noDiff?: boolean;
  json?: boolean;
}

export async function reviewShow(ctx: Ctx, o: ShowOpts): Promise<string> {
  const { client, root } = repoClient(ctx);
  const id = prIdIn(client, o.pr);
  const parallel = parallelOf(ctx.env.DPEK_PARALLEL);
  const [pr, it] = await readPrPair(client, parallel, c => getFull(c, id), c => latestIteration(c, id));
  const changes = await changesOf(client, id, it);
  const maxFiles = o.maxFiles ?? 25;
  // deploy code that does by hand what fabric-cicd does (find and replace, JSON edits, id look-ups): one line per added line
  const cicd: CustomLine[] = [];
  const pipelineTips: Tip[] = [];
  // pipeline YAML of an infra repository: always high risk for the review (the guards around apply live there)
  const tf = await import("./tfRepo.js");
  const infra = changes.some((c) => /\.tf$/i.test(c.path)) || tf.isTerraformRepo(root);
  const tfRisk: { file: string; flags: string[] }[] = [];
  const iterationCommit = it?.sourceRefCommit?.commitId;
  const baseCommit = it?.commonRefCommit?.commitId;
  // Text shows the discussion and line numbers. Only JSON includes source snippets for the threads.
  const sourceCommit = o.json ? iterationCommit || pr.lastMergeSourceCommit?.commitId : undefined;
  // The diff and inline context use the same immutable text for this client and
  // iteration. Only successful source reads can answer the second consumer.
  const sourceFiles = o.json && !o.noDiff && iterationCommit && /^[a-f0-9]{40}$/i.test(iterationCommit) ? new Map<string, string>() : undefined;
  let sourceBudget = 1_000_000; // keep at most this many source characters for inline context
  // An incomplete iteration must never turn a diff into an unversioned read.
  if (!o.noDiff && iterationCommit && baseCommit) {
    const blobReads = parallel > 1 ? client.limited(2) : undefined;
    for (const ch of changes.slice(0, maxFiles)) {
      const readBase = () => ch.type === "add" ? "" : fileAt(blobReads ?? client, ch.path, baseCommit);
      const readSource = () => ch.type === "delete" ? undefined : fileAt(blobReads ?? client, ch.path, iterationCommit);
      // Do not start reads for another file before processing this pair.
      const [base, source] = blobReads
        ? await Promise.all([readBase(), readSource()])
        : [await readBase(), await readSource()];
      const before = base?.replace(/^\uFEFF/, "");
      if (sourceFiles && source !== undefined && source.length <= sourceBudget) {
        sourceFiles.set(ch.path, source);
        sourceBudget -= source.length;
      }
      const after = ch.type === "delete" ? "" : source?.replace(/^\uFEFF/, "");
      if (before === undefined || after === undefined) continue;
      const d = diffLines(before, after, o.maxDiffLines ?? 120);
      ch.added = d.added;
      ch.removed = d.removed;
      ch.diff = d.text;
      for (const c of addedCustomLines(ch.path, before, after)) cicd.push(c);
      pipelineTips.push(...yamlTips(ch.path, after, before));
      if (tf.isInfraPipelineYaml(ch.path, before, after, infra)) tfRisk.push({ file: ch.path, flags: tf.pipelineRisk(before, after) });
    }
  }
  // without the contents (no diff, or more files than shown): an infra repository's pipeline YAML is named all the same
  if (infra) for (const ch of changes) if (/(^|\/)[^/]*\.ya?ml$/i.test(ch.path) && /pipeline|azure-pipelines|\.azuredevops|cicd|deploy|infra|terraform/i.test(ch.path) && !tfRisk.some((r) => r.file === ch.path)) tfRisk.push({ file: ch.path, flags: [] });
  const threads = await getThreads(client, id, sourceCommit, true, sourceFiles && sourceCommit ? { commit: sourceCommit, files: sourceFiles } : undefined, parallel);
  const wi = pr.workItemRefs?.[0]?.id ?? workItemFromBranch(shortBranch(pr.sourceRefName));
  const tips = pickTips(pipelineTips);
  if (o.json) return JSON.stringify({ pr: id, title: pr.title, status: pr.status, author: pr.createdBy?.displayName, source: shortBranch(pr.sourceRefName), target: shortBranch(pr.targetRefName), story: wi, description: pr.description ?? "", changes, threads, ...(cicd.length ? { fabricCicd: cicd } : {}), ...(tfRisk.length ? { highRisk: tfRisk } : {}), ...adviceField(tips) });
  return formatShow(id, pr, wi, changes, threads, maxFiles, cicd, tfRisk, presentation(ctx, "review")) + adviceSection(tips);
}

function formatShow(id: number, pr: PrFull, wi: string | number | undefined, changes: FileChange[], threads: ThreadView[], maxFiles: number, cicd: CustomLine[] = [], tfRisk: { file: string; flags: string[] }[] = [], style?: ReturnType<typeof presentation>): string {
  const l: string[] = [];
  l.push(`!${id} ${pr.title} (${pr.status}${pr.isDraft ? ", draft" : ""}) by ${pr.createdBy?.displayName ?? "?"}`);
  l.push(`${shortBranch(pr.sourceRefName)} -> ${shortBranch(pr.targetRefName)}${wi ? `, story AB#${wi}` : ""}`);
  // Only the two lines we built. Leave risk warnings, descriptions, thread content and diffs intact.
  if (style?.format) l.splice(0, 2, style.table(["Review", "Details"], [["PR", l[0]], ["Branch", l[1]]], l.join("\n")));
  // the description is what its author wrote: data, hidden parts out (lib/untrusted.ts)
  if (pr.description?.trim()) l.push("", ...untrustedBlock("Description", pr.createdBy?.displayName, pr.description));
  if (tfRisk.length) {
    // first, before the diffs: a human looks at these, always (a finding of severity major at least)
    l.push("", "HOOG RISICO: pipeline-YAML van een infra-repo gewijzigd; een mens beoordeelt dit, altijd (minstens een major finding):");
    for (const r of tfRisk) l.push(`- ${r.file}: ${r.flags.length ? r.flags.join("; ") : "gewijzigd (kijk naar environment:, -auto-approve, service connection, destroy- of apply-stappen)"}`);
  }
  l.push("", `Changes: ${changes.length} file(s)`);
  for (const c of changes.slice(0, maxFiles)) {
    l.push(`### ${c.type} ${c.path}${c.added !== undefined ? ` (+${c.added} -${c.removed})` : ""}`);
    if (c.diff) l.push(c.diff);
  }
  if (changes.length > maxFiles) l.push(`... ${changes.length - maxFiles} more file(s) not shown (raise --max-files)`);
  if (cicd.length) {
    l.push("", "fabric-cicd already does this (a finding unless the PR says why it cannot; dpek fabric cicd --need \"<what>\"):");
    for (const c of cicd) l.push(`- ${c.file}:${c.line} ${c.text} -> ${c.instead}`);
  }
  l.push("", `Threads: ${threads.length}`);
  for (const t of threads) {
    const where = t.file ? `${t.file}${t.line ? `:${t.line}` : ""}` : "(general)";
    l.push(`[${t.threadId}] ${where} (${t.status}) ${t.comments.map((c) => `${c.author}: ${c.text.replace(/\s*\n\s*/g, " / ")}`).join(" | ")}`);
  }
  return l.join("\n");
}

export interface ReviewComment {
  file?: string;
  line?: number;
  text: string;
}

export function parseReviewComments(yamlText: string): ReviewComment[] {
  const doc = parse(yamlText) as unknown;
  const list = Array.isArray(doc) ? doc : (doc as { comments?: unknown })?.comments;
  if (!Array.isArray(list) || !list.length) throw new DpekError("comments file must be a yaml list of {file, line, text}");
  return list.map((r: Record<string, unknown>, i) => {
    const text = r.text === undefined || r.text === null ? "" : String(r.text).trim();
    if (!text) throw new DpekError(`comments[${i}]: text is missing`);
    const file = r.file === undefined || r.file === null ? undefined : String(r.file).replace(/\\/g, "/");
    let line: number | undefined;
    if (r.line !== undefined && r.line !== null) {
      line = Number(r.line);
      if (!Number.isInteger(line) || line <= 0) throw new DpekError(`comments[${i}]: line must be a positive number`);
      if (!file) throw new DpekError(`comments[${i}]: a line needs a file`);
    }
    return { file: file ? (file.startsWith("/") ? file : `/${file}`) : undefined, line, text };
  });
}

interface PostedThread {
  id: number;
  isDeleted?: boolean;
  comments?: { content?: string; isDeleted?: boolean }[];
  threadContext?: { filePath?: string; rightFileStart?: { line?: number } };
}

/**
 * One thread per comment, on the right file and line when it has them. A comment that is on the PR already, same text on
 * the same place (a run before that failed later, or --pick all after --pick 1), is not posted again: `there` holds it.
 */
async function postThreads(client: AdoClient, id: number, comments: (ReviewComment & { n?: number })[]): Promise<{ created: { threadId: number; where: string }[]; there: { threadId: number; n?: number }[] }> {
  const path = `${client.repoPath()}/pullrequests/${id}/threads`;
  const threads = (await client.list<PostedThread>(path)).filter((t) => !t.isDeleted);
  const where = (c: ReviewComment) => (c.file ? `${c.file}${c.line ? `:${c.line}` : ""}` : "(general)");
  const created: { threadId: number; where: string }[] = [];
  const there: { threadId: number; n?: number }[] = [];
  for (const [k, c] of comments.entries()) {
    const old = threads.find((t) => {
      const first = t.comments?.[0];
      return !!first && !first.isDeleted && (first.content ?? "").trim() === c.text.trim() && (t.threadContext?.filePath ?? undefined) === c.file && (!c.line || t.threadContext?.rightFileStart?.line === c.line);
    });
    if (old) {
      there.push({ threadId: old.id, n: c.n });
      continue;
    }
    const body: Record<string, unknown> = { comments: [{ parentCommentId: 0, content: stripSignature(c.text), commentType: 1 }], status: 1 };
    if (c.file) {
      const pos = { line: c.line ?? 1, offset: 1 };
      body.threadContext = { filePath: c.file, rightFileStart: pos, rightFileEnd: c.line ? { line: c.line, offset: 200 } : pos };
    }
    try {
      const r = await client.post<{ id?: number }>(path, body);
      created.push({ threadId: r.id ?? 0, where: where(c) });
    } catch (e) {
      const done = created.map((x) => `${x.threadId} ${x.where}`).join(", ");
      const rest = comments.slice(k).map((x) => (x.n ? `finding ${x.n}` : where(x))).join(", ");
      throw new DpekError(`!${id}: ${done ? `posted ${done}` : "nothing was posted"}; NOT posted: ${rest} (${(e as Error).message.split("\n")[0]}); run the same command again: what is on the PR already is not posted twice`);
    }
  }
  return { created, there };
}

export async function reviewPost(ctx: Ctx, o: { pr: string; commentsFile: string; json?: boolean }): Promise<string> {
  const comments = parseReviewComments(readUtf8(o.commentsFile));
  const { client } = repoClient(ctx);
  const id = prIdIn(client, o.pr);
  await getFull(client, id);
  const { created, there } = await postThreads(client, id, comments);
  const again = there.length ? `; on the PR already, not posted again: thread ${there.map((t) => t.threadId).join(", ")}` : "";
  const made = created.length ? `${created.length} thread(s) created (${created.map((c) => `${c.threadId} ${c.where}`).join(", ")})` : "nothing new posted";
  return o.json ? JSON.stringify({ pr: id, created, ...(there.length ? { alreadyThere: there } : {}) }) : `!${id}: ${made}${again}`;
}

// ---- pre-review: prepare, numbered findings, post only the picked ones ---------------------------------

export const SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface Finding {
  n: number;
  severity: Severity;
  file?: string;
  line?: number;
  text: string;
  suggestion?: string;
}

/** Where the agent writes its numbered findings for a PR (local, never committed). */
export const findingsPath = (root: string, pr: number): string => dpekDir(root, "review", `pr-${pr}.yaml`);

/** `dpek review prepare --pr N`: the PR compactly (description, changed files with numbered diff lines, open threads) and where to write the findings. */
export async function reviewPrepare(ctx: Ctx, o: { pr: string; maxFiles?: number; maxDiffLines?: number; json?: boolean }): Promise<string> {
  const { root, client } = repoClient(ctx);
  const id = prIdIn(client, o.pr);
  const path = findingsPath(root, id);
  // the folder exists, so writing the findings file right away works
  ensureDir(dirname(path));
  const show = await reviewShow(ctx, { pr: o.pr, maxFiles: o.maxFiles ?? 15, maxDiffLines: o.maxDiffLines ?? 60, json: o.json });
  if (o.json) return JSON.stringify({ ...(JSON.parse(show) as object), findingsFile: path, format: "yaml list of {n, severity: blocker|major|minor|nit, file, line, text, suggestion}" });
  return [
    `PRE-REVIEW !${id}: nothing is posted until the developer picks findings.`,
    `Write your findings to ${path} as a YAML list, numbered from 1: {n, severity: blocker|major|minor|nit, file, line, text, suggestion}.`,
    "Use the new-file line numbers of the diff below. Then show the numbered list and ask which to post: dpek review post --pr " + id + " --pick 1,3 (the user asked to post them right away: --pick all).",
    "",
    show,
  ].join("\n");
}

export function parseFindings(yamlText: string): Finding[] {
  const doc = parse(yamlText) as unknown;
  const list = Array.isArray(doc) ? doc : (doc as { findings?: unknown })?.findings;
  if (!Array.isArray(list) || !list.length) throw new DpekError("findings file must be a yaml list of {n, severity, file, line, text, suggestion}");
  const seen = new Set<number>();
  return list.map((r: Record<string, unknown>, i) => {
    const text = r.text === undefined || r.text === null ? "" : String(r.text).trim();
    if (!text) throw new DpekError(`findings[${i}]: text is missing`);
    const n = r.n === undefined || r.n === null ? i + 1 : Number(r.n);
    if (!Number.isInteger(n) || n <= 0) throw new DpekError(`findings[${i}]: n must be a positive number`);
    if (seen.has(n)) throw new DpekError(`findings[${i}]: number ${n} is used twice`);
    seen.add(n);
    const severity = String(r.severity ?? "minor").toLowerCase() as Severity;
    if (!SEVERITIES.includes(severity)) throw new DpekError(`findings[${i}]: severity must be ${SEVERITIES.join(", ")}`);
    const c = parseReviewComments(stringify([{ file: r.file, line: r.line, text }]))[0];
    const suggestion = r.suggestion === undefined || r.suggestion === null ? undefined : String(r.suggestion).trim() || undefined;
    return { n, severity, file: c.file, line: c.line, text, suggestion };
  });
}

/** "1,3,5", "2-4", "all" -> numbers; a number that is not a finding is an error (nothing is posted). */
export function parsePick(pick: string, findings: Finding[]): number[] {
  const have = new Set(findings.map((f) => f.n));
  if (pick.trim().toLowerCase() === "all") return [...have];
  const out: number[] = [];
  for (const part of pick.split(",").map((s) => s.trim()).filter(Boolean)) {
    const range = /^(\d+)-(\d+)$/.exec(part);
    const nums = range ? Array.from({ length: Math.max(0, Number(range[2]) - Number(range[1]) + 1) }, (_, k) => Number(range[1]) + k) : [Number(part)];
    for (const n of nums) {
      if (!Number.isInteger(n) || !have.has(n)) throw new DpekError(`--pick ${part}: there is no finding ${Number.isInteger(n) ? n : part} (have ${[...have].join(", ")}); nothing was posted`);
      if (!out.includes(n)) out.push(n);
    }
  }
  if (!out.length) throw new DpekError("--pick is empty; nothing was posted");
  return out;
}

const findingText = (f: Finding): string => `[${f.severity}] ${f.text}${f.suggestion ? `\n\nSuggestion: ${f.suggestion}` : ""}`;

/** `dpek review post --pr N [--findings-file f] [--pick 1,3,5]`: without --pick it lists the findings and posts nothing. */
export async function reviewPostPicked(ctx: Ctx, o: { pr: string; findingsFile?: string; pick?: string; json?: boolean }): Promise<string> {
  const { root, client } = repoClient(ctx);
  const id = prIdIn(client, o.pr);
  const file = o.findingsFile ?? findingsPath(root, id);
  if (!existsSync(file)) throw new DpekError(`no findings file at ${file}; run 'dpek review prepare --pr ${id}' and write the findings there`);
  const findings = parseFindings(readUtf8(file));
  if (!o.pick) {
    const rows = findings.map((f) => `${f.n}. [${f.severity}] ${f.file ? `${f.file.replace(/^\//, "")}${f.line ? `:${f.line}` : ""}` : "(general)"} ${f.text}`);
    return o.json ? JSON.stringify({ pr: id, posted: false, findings }) : `!${id}: nothing posted (no --pick). Findings:\n${rows.join("\n")}\nPost with: dpek review post --pr ${id} --pick 1,3`;
  }
  const picked = parsePick(o.pick, findings);
  await getFull(client, id);
  const chosen = picked.map((n) => findings.find((f) => f.n === n)!);
  // a thread on a file the PR does not change is not shown with the PR's files: refused before anything is posted, but
  // only on the whole list of its files (a list that could not be read whole proves nothing)
  const changed = chosen.some((f) => f.file) ? await allChangedPaths(client, id) : new Set<string>();
  const off = changed?.size ? chosen.filter((f) => f.file && !changed.has(f.file.toLowerCase())) : [];
  if (off.length)
    throw new DpekError(`${off.map((f) => `finding ${f.n} is on ${f.file!.replace(/^\//, "")}`).join(", ")}, a file PR !${id} does not change: nothing was posted; correct the file in ${file} (or take file and line out for a general comment) and run the same command again`);
  const unchecked = changed ? "" : "; the files of the findings were not checked against the PR (its list of changed files could not be read whole)";
  const { created, there } = await postThreads(client, id, chosen.map((f) => ({ n: f.n, file: f.file, line: f.line, text: findingText(f) })));
  const thereN = there.map((t) => t.n);
  const posted = picked.filter((n) => !thereN.includes(n));
  const again = there.map((t) => `finding ${t.n} is on the PR already (thread ${t.threadId}), not posted again`).join("; ");
  if (o.json) return JSON.stringify({ pr: id, posted: true, picked, created, ...(there.length ? { alreadyThere: there } : {}) });
  const made = created.length ? `${created.length} thread(s) created for finding(s) ${posted.join(", ")} (${created.map((c) => `${c.threadId} ${c.where}`).join(", ")})` : "nothing new posted";
  return `!${id}: ${made}${again ? `; ${again}` : ""}; the other findings were not posted${unchecked}`;
}

// ---- pr explain ------------------------------------------------------------

export async function prExplain(ctx: Ctx, o: { pr?: string; json?: boolean }): Promise<string> {
  readLiveState();
  // a full link: the PR of the repository it names (any project of the organisation); a number: of this repository
  const { prClient, inPlace } = await import("./prRef.js");
  const place = prClient(ctx, o.pr);
  const { client } = place;
  // no --pr: the open pull request of the current branch
  const branch = o.pr ? undefined : currentBranch(ctx.cwd);
  const selected = branch ? await uniqueActiveBranchPr(client, branchRef(branch)) : undefined;
  const id = o.pr ? parsePrRef(o.pr) : selected?.pullRequestId;
  if (!id) throw new DpekError(`no open pull request for ${branch}: pass --pr <number or link>`);
  const pr: PrFull = await inPlace(place, id, () => selected ? verifiedBranchPr(client, selected, selected.sourceRefName) : getFull(client, id));
  // After the PR itself is known, only its changes need the latest iteration first. Read the other facts beside them.
  const changesP = latestIteration(client, id).then((it) => changesOf(client, id, it));
  const storyP = (async () => {
    const wiId = pr.workItemRefs?.[0]?.id ?? workItemFromBranch(shortBranch(pr.sourceRefName));
    if (!wiId) return undefined;
    try {
      const w = await client.get<{ fields?: Record<string, string> }>(`wit/workitems/${wiId}`, { fields: "System.Title,System.State" });
      return `AB#${wiId} ${w.fields?.["System.Title"] ?? ""} (${w.fields?.["System.State"] ?? "?"})`;
    } catch {
      return `AB#${wiId}`;
    }
  })();
  const buildsP = (async () => {
    try {
      const queriedBranch = `refs/pull/${id}/merge`;
      const b = await client.get<{ value?: Build[] }>("build/builds", {
        branchName: queriedBranch,
        queryOrder: "queueTimeDescending",
        $top: 5,
      });
      if (!Array.isArray(b?.value)) throw new Error("missing build list");
      // Explain the PR snapshot, using only the five merge runs requested above.
      // A branch build cannot stand in for the merge or a different repository.
      const scoped = await summaryBuilds(client, {
        builds: b.value, prId: id, pr, source: shortBranch(pr.sourceRefName),
        prHead: pr.lastMergeSourceCommit?.commitId, queriedBranch, label: `PR !${id}`,
      });
      const builds: { name: string; state: string }[] = [];
      const seen = new Set<string>();
      for (const x of scoped.builds) {
        const name = x.definition?.name ?? "?";
        if (seen.has(name)) continue;
        seen.add(name);
        builds.push({ name, state: x.status === "completed" ? (x.result ?? "completed") : (x.status ?? "?") });
      }
      return { builds, pipelineWarning: summaryWarning(scoped) };
    } catch {
      return { builds: [], pipelineWarning: "build list unavailable" };
    }
  })();
  const threadsP = getThreads(client, id, undefined, true);
  // Await the reads in their former order: an earlier failing changes read stays the error even if threads fail sooner.
  storyP.catch(() => undefined);
  threadsP.catch(() => undefined);
  const changes = await changesP;
  const story = await storyP;
  const byType: Record<string, number> = {};
  for (const c of changes) byType[c.type] = (byType[c.type] ?? 0) + 1;
  const { builds, pipelineWarning } = await buildsP;
  const threads = await threadsP;
  const open = threads.filter((t) => ["active", "pending"].includes(t.status)).length;
  const facts = {
    pr: id,
    title: pr.title,
    status: pr.status,
    draft: !!pr.isDraft,
    author: pr.createdBy?.displayName,
    source: shortBranch(pr.sourceRefName),
    target: shortBranch(pr.targetRefName),
    story,
    description: (pr.description ?? "").trim(),
    files: changes.length,
    changeTypes: byType,
    changedFiles: changes.slice(0, 40).map((c) => `${c.type} ${c.path}`),
    pipelines: builds,
    pipelineWarning,
    threads: { total: threads.length, open },
    reviewers: (pr.reviewers ?? []).map((r) => `${r.displayName}: ${voteName(r.vote)}`),
    mergeStatus: pr.mergeStatus,
    autoComplete: pr.autoCompleteSetBy?.displayName,
    // template fields without a value (also a TODO or the template's own text); only for an open PR of this repository
    emptyTemplateFields: !place.linked && place.root && pr.status === "active" ? await (await import("./prFillRun.js")).openTemplateFields(place.root, pr).catch(() => [] as string[]) : [],
  };
  if (o.json) return JSON.stringify(facts);
  const l = [`!${id} ${facts.title} (${facts.status}${facts.draft ? ", draft" : ""}) by ${facts.author ?? "?"}`, `${facts.source} -> ${facts.target}`];
  // said at once, so nobody asks the user three times whether a closed PR may be changed
  const closed = closedPrLine(id, pr.status);
  if (closed) l.push(closed);
  if (story) l.push(`Story: ${story}`);
  if (facts.description) l.push("", ...untrustedBlock("Description", facts.author, facts.description));
  l.push("", `Files: ${facts.files} (${Object.entries(byType).map(([k, v]) => `${v} ${k}`).join(", ") || "none"})`, ...facts.changedFiles.map((f) => `  ${f}`));
  l.push(`Pipelines: ${builds.length ? builds.map((b) => `${b.name} ${b.state}`).join(", ") : pipelineWarning ? "unconfirmed" : "none found"}`);
  if (pipelineWarning) l.push(pipelineWarning);
  l.push(`Threads: ${facts.threads.total} (${open} open)`);
  if (facts.reviewers.length) l.push(`Reviewers: ${facts.reviewers.join(", ")}`);
  if (facts.emptyTemplateFields.length) l.push(`Template fields still empty (${facts.emptyTemplateFields.length}): ${facts.emptyTemplateFields.join("; ")}. Fill them: dpek pr fill --pr ${id}`);
  return l.join("\n");
}

const voteName = (v?: number) => (v === 10 ? "approved" : v === 5 ? "approved with suggestions" : v === -5 ? "waiting" : v === -10 ? "rejected" : "no vote");

// ---- pr complete -----------------------------------------------------------

export interface CompleteOpts {
  pr: string;
  auto?: boolean;
  /** leave the source branch on origin and the local branch (default: both go when the PR completes) */
  keepBranch?: boolean;
  squash?: boolean;
  json?: boolean;
}

function teamOrNone(root: string): TeamConfig {
  try {
    return loadTeam(root);
  } catch {
    return {};
  }
}

export async function prComplete(ctx: Ctx, o: CompleteOpts): Promise<string> {
  const { client, root } = repoClient(ctx);
  const id = prIdIn(client, o.pr);
  // in a Terraform repository merging is applying: only a person completes a PR there, also not auto-complete
  (await import("./tfGuard.js")).refuseAgentComplete(root, id, !!o.auto);
  const pr = await getFull(client, id);
  if (pr.status !== "active") throw new DpekError(`PR !${id} is ${pr.status}, not active`);
  if (pr.isDraft) throw new DpekError(`PR !${id} is a draft; mark it ready first (dpek pr update --draft false)`);
  const source = shortBranch(pr.sourceRefName);
  // a release PR (staging -> main) completes too: a protected or default branch is never deleted with it
  const deleteSource = !o.keepBranch && !neverDeleted(teamOrNone(root), source, [originDefaultBranch(root)]);
  const completionOptions: Record<string, unknown> = { deleteSourceBranch: deleteSource, bypassPolicy: false };
  // the local branch goes with it when nothing is lost; what happened is part of the answer
  const local = (commit?: string) => (deleteSource && commit ? removeLocalAfterComplete(root, source, commit, true) : "");
  if (o.squash) completionOptions.mergeStrategy = "squash";
  const url = client.prUrl(id);
  const path = `${client.repoPath()}/pullrequests/${id}`;
  if (o.auto) {
    let userId: string | undefined;
    try {
      userId = (await client.getOrg<{ authenticatedUser?: { id?: string } }>("connectionData")).authenticatedUser?.id;
    } catch {
      userId = undefined;
    }
    userId ??= pr.createdBy?.id;
    if (!userId) throw new DpekError("could not find your Azure DevOps user id for auto-complete");
    await client.patch(path, { autoCompleteSetBy: { id: userId }, completionOptions });
    const after = await settle(ctx, client, id);
    if (after.status === "completed") {
      const gone = local(after.lastMergeSourceCommit?.commitId);
      return o.json
        ? JSON.stringify({ pr: id, autoComplete: false, status: "completed", ...(gone ? { localBranch: gone } : {}), url })
        : `PR !${id}: completed immediately, nothing was waiting on it (no blocking policies)${gone ? `; ${gone}` : ""} (${url})`;
    }
    const waits = await waitingFor(client, id, after);
    return o.json
      ? JSON.stringify({ pr: id, autoComplete: true, status: after.status, waitsFor: waits, url })
      : `PR !${id}: auto-complete set, it merges when: ${waits.length ? waits.join("; ") : "the policies pass"} (${url})`;
  }
  const commit = pr.lastMergeSourceCommit?.commitId;
  if (!commit) throw new DpekError(`PR !${id} has no source commit yet`);
  await client.patch<PrFull>(path, { status: "completed", lastMergeSourceCommit: { commitId: commit }, completionOptions });
  const done = await settle(ctx, client, id);
  if (done.status === "completed") {
    const gone = local(commit);
    return o.json ? JSON.stringify({ pr: id, status: "completed", ...(gone ? { localBranch: gone } : {}), url }) : `PR !${id}: completed${gone ? `; ${gone}` : ""} (${url})`;
  }
  const why = await waitingFor(client, id, done);
  return o.json
    ? JSON.stringify({ pr: id, status: done.status, waitsFor: why, url })
    : `PR !${id}: completion requested but the PR is still ${done.status}${why.length ? `, waiting for: ${why.join("; ")}` : ""} (${url})`;
}


/** Azure DevOps completes a PR asynchronously: look again for a few seconds before saying what happened. */
async function settle(ctx: Ctx, client: AdoClient, id: number): Promise<PrFull> {
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let pr = await getFull(client, id);
  for (let i = 0; i < 4 && pr.status === "active"; i++) {
    await sleep(1500);
    pr = await getFull(client, id);
  }
  return pr;
}

async function waitingFor(client: AdoClient, id: number, pr: PrFull & { mergeStatus?: string }): Promise<string[]> {
  const out: string[] = [];
  try {
    for (const p of await evaluations(client, id, projectIdOf(pr))) if (p.blocks) out.push(`${p.name} is ${p.status}`);
  } catch {
    /* policies are a hint only */
  }
  if (pr.mergeStatus === "conflicts") out.push("merge conflicts");
  return out;
}
