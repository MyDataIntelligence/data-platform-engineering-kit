import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import { parseRemote, type AdoClient, type AdoRemote } from "./ado.js";
import { withLiveReads } from "./adoCache.js";
import { repoClientAt, type Ctx } from "./context.js";
import { renameInPlace, withFileLock } from "./fileLock.js";
import { freshBranchRef, freshRefSha, git, remoteUrl, repoRoot } from "./git.js";
import { pipelineFile } from "./pipelineAdvice.js";
import { resolveRepoDirs } from "./repos.js";
import { loadTeam, refuseNeverTouchPipelineAt } from "./team.js";
import { trace } from "./trace.js";
import { clean, fail, hash, inside, problem, sha, yamlPath, type PipelineRef } from "./deploy/model.js";
import { branchName, resource, type Resource } from "./deploy/sources.js";

type Selection = Record<string, string>;
interface Options {
  set?: string[];
  branches?: boolean;
  noFetch?: boolean;
  write?: boolean;
  expect?: string;
  preview?: boolean;
  definition?: number;
}
interface Ref extends PipelineRef {
  line: number;
  branches: string[];
  suggested?: string;
  editable: boolean;
  issue?: string;
}
interface Change { alias: string; from: string; to: string; line: number }
export interface RefReport {
  file: string;
  branch: string;
  refs: Ref[];
  issues: string[];
  changes: Change[];
  fingerprint: string;
  written: boolean;
  previewed?: boolean;
  notes: string[];
}

export { branchName } from "./deploy/sources.js";
export function selections(values: string[], allowSelf = false, current?: string): Selection {
  const out: Selection = Object.create(null);
  for (const raw of values) {
    const at = raw.indexOf("=");
    const alias = raw.slice(0, at);
    if (at <= 0 || !/^[\w.-]+$/.test(alias) || (!allowSelf && alias.toLowerCase() === "self"))
      fail("Use alias=branch for a declared repository. The active branch belongs to self.");
    if (Object.keys(out).some(k => k.toLowerCase() === alias.toLowerCase())) fail("Choose one branch per alias.");
    const branch = raw.slice(at + 1);
    out[alias] = branchName(branch === "@current" ? current ?? "" : branch);
  }
  return out;
}

interface Declared {
  alias: string;
  name: string;
  ref: string;
  externalRef?: string;
  line: number;
  resource?: Resource;
  start?: number;
  end?: number;
  issue?: string;
}

// Replace just the scalar. Preserve indentation, BOM, line endings, comments and quote style.
function declarations(file: string, text: string, origin: AdoRemote): Declared[] {
  const counter = new LineCounter();
  const doc = parseDocument(text, { prettyErrors: false, lineCounter: counter });
  const first = doc.errors[0] ?? doc.warnings[0];
  if (first) fail(`${file}:${counter.linePos(first.pos[0]).line} · invalid pipeline YAML (${first.code}).`);
  if (!isMap(doc.contents)) fail(`${file}: expected a YAML mapping.`);
  const items = doc.getIn(["resources", "repositories"], true);
  if (items === undefined) return [];
  if (!isSeq(items)) fail(`${file}: expected a resources.repositories list.`);
  if (items.items.length > 100) fail("Too many repository resources to inspect.");
  const found = new Set(["self"]);
  return items.items.map(item => {
    if (!isMap(item)) fail("Expected a repository mapping.");
    const node = item.get("ref", true);
    const line = counter.linePos(isScalar(node) && node.range ? node.range[0] : item.range?.[0] ?? 0).line;
    const alias = item.get("repository");
    const name = item.get("name");
    if (typeof alias !== "string" || !/^[\w.-]+$/.test(alias) || found.has(alias.toLowerCase()))
      fail(`${file}:${line} · duplicate, missing or unsupported repository alias.`);
    found.add(alias.toLowerCase());
    const ref = node === undefined ? "refs/heads/main" : isScalar(node) && typeof node.value === "string" ? node.value : "";
    const d: Declared = { alias, name: typeof name === "string" && /^[\p{L}\d_ ./-]+$/u.test(name) ? name : "(dynamic)", ref: "", line };
    if (item.get("type") !== "git" || item.has("endpoint") || d.name === "(dynamic)") {
      // Display only an explicit literal. Never assume a provider's default or use this value for a selection.
      if (node !== undefined) {
        try { branchName(ref); d.externalRef = ref; } catch { /* No known branch to display. */ }
      }
      d.issue = "External, dynamic or non-Azure repository. Inspect its provider.";
      return d;
    }
    try {
      const current = branchName(ref);
      d.resource = resource(alias, d.name, current, { remote: origin });
      d.ref = ref;
    } catch {
      d.ref = /^refs\/tags\/[\w./-]+$/.test(ref) || sha.test(ref) ? ref : "(dynamic)";
      d.issue = "Tag, commit, variable or unsupported ref. Review the template and its caller.";
      return d;
    }
    if (!isScalar(node) || !node.range || node.anchor || node.tag || !["PLAIN", "QUOTE_DOUBLE", "QUOTE_SINGLE"].includes(node.type ?? "")) {
      d.issue = node === undefined ? "Implicit main. Add an explicit ref before editing." : "Only an explicit, unaliased scalar ref can be edited.";
    } else {
      d.start = node.range[0];
      d.end = node.range[1];
    }
    return d;
  });
}

function branches(entries: { name: string; objectId: string }[], prefix: string) {
  const values = new Map<string, string>();
  for (const row of entries) {
    if (!row.name?.startsWith(prefix) || !sha.test(row.objectId) || /^0+$/.test(row.objectId)) continue;
    // The provider namespace is already stripped. Normalising a second prefix
    // could silently map a different Git branch to the one the user selected.
    const branch = row.name.slice(prefix.length);
    try { if (branchName(branch) !== branch) continue; } catch { continue; }
    if (values.has(branch) && values.get(branch) !== row.objectId) fail(`Branch changed while reading ${branch}. Refresh the list.`);
    values.set(branch, row.objectId);
  }
  return values;
}

function cached(ctx: Ctx, root: string, origin: AdoRemote, r: Resource) {
  let dir = root;
  if (r.project !== origin.project || r.name !== origin.repo) {
    const sibling = resolveRepoDirs([r.name], root, loadTeam(root), [], ctx.env)[0];
    if (!sibling) fail("Missing local checkout. Refresh branches online.");
    dir = sibling.dir;
    const match = parseRemote(remoteUrl(dir));
    if (match.org.toLowerCase() !== origin.org.toLowerCase() || match.project.toLowerCase() !== r.project.toLowerCase() || match.repo.toLowerCase() !== r.name.toLowerCase())
      fail("The local checkout belongs to another organization, project or repository.");
  }
  const lines = git(dir, ["for-each-ref", "--format=%(refname) %(objectname) %(objecttype) %(symref)", "refs/remotes/origin"]).split("\n");
  return branches(lines.flatMap(row => {
    const [name, objectId, type, link] = row.split(" ");
    return type === "commit" && !link ? [{ name, objectId }] : [];
  }), "refs/remotes/origin/");
}

export async function publishedBranches(client: AdoClient, repo: Resource, selected?: string) {
  const c = client.forProject(repo.project).forRepo(repo.name);
  const rows = await c.list<{ name: string; objectId: string }>(c.repoPath() + "/refs", { filter: "heads/" + (selected ?? "") });
  return branches(rows, "refs/heads/");
}

function applyEdits(original: string, file: string, origin: AdoRemote, inputs: Declared[], changes: Change[]) {
  let content = original;
  for (const change of changes.slice().reverse()) {
    const d = inputs.find(row => row.alias === change.alias)!;
    if (d.start === undefined || d.end === undefined || d.issue) fail("Cannot edit this repository ref.");
    const old = original.slice(d.start, d.end);
    const quote = old[0] === "'" || old[0] === '"' ? old[0] : /^(?:true|false|null|[-+.0-9]+)$/i.test(change.to) ? "'" : "";
    content = content.slice(0, d.start) + quote + change.to + quote + content.slice(d.end);
  }
  const after = declarations(file, content, origin);
  for (const [i, d] of inputs.entries()) {
    const ref = changes.find(c => c.alias === d.alias)?.to ?? d.ref;
    if (after[i]?.alias !== d.alias || after[i].name !== d.name || after[i].ref !== ref)
      fail("The selected ref cannot be represented safely. Check the original YAML.");
  }
  return content;
}

export function parseRefs(file: string, text: string, origin: AdoRemote, branch: string, commit: string, choices: Selection = {}): PipelineRef[] {
  const inputs = declarations(file, text, origin);
  for (const alias of Object.keys(choices)) {
    const d = inputs.find(r => r.alias === alias);
    if (!d?.resource || d.issue) fail(`${alias} has no editable Azure Repos branch in ${file}. Check resources.repositories.`);
  }
  return [{ alias: "self", name: origin.repo, selected: branch, ref: branch, commit, source: "Git snapshot" },
    ...inputs.map(d => ({
      alias: d.alias, name: d.name, ref: d.ref, selected: Object.hasOwn(choices, d.alias) ? choices[d.alias] : d.resource?.ref ?? d.ref,
      source: Object.hasOwn(choices, d.alias) ? "Temporary selection" : d.issue ?? `${file}:${d.line}`,
    }))];
}

export function fingerprintRefs(refs: PipelineRef[]) {
  return hash(JSON.stringify(refs.map(r => [r.alias, r.name, r.ref, r.selected, r.commit])));
}

export async function resolveSelection(client: AdoClient, refs: PipelineRef[], choices: Selection) {
  for (const ref of refs) {
    if (!Object.hasOwn(choices, ref.alias)) continue;
    const r = resource(ref.alias, ref.name, ref.selected, { remote: client.remote });
    ref.commit = (await publishedBranches(client, r, r.ref)).get(r.ref);
    if (!ref.commit) fail(`Cannot verify ${ref.alias} at ${ref.selected}. Check repository access and branch name.`);
  }
}

export function queueRefs(refs: PipelineRef[], choices: Selection) {
  for (const alias of Object.keys(choices))
    if (!refs.some(r => r.alias === alias && r.selected === choices[alias])) fail(`No verified selection for ${alias}.`);
  return Object.fromEntries(refs.filter(r => r.alias === "self" || Object.hasOwn(choices, r.alias)).map(r => {
    if (!r.commit || !sha.test(r.commit)) fail(`Missing verified commit for ${r.alias}.`);
    return [r.alias, { refName: "refs/heads/" + branchName(r.selected), version: r.commit }];
  }));
}

export function showRefs(refs?: PipelineRef[]) {
  return (refs ?? []).map(r =>
    `${r.alias} · ${r.name} · ${r.selected}${r.commit ? " @" + r.commit : ""} (${r.source})` +
    (r.actualCommit ? ` · Azure ${r.actual ?? "ref unavailable"} @${r.actualCommit}` : ""));
}

async function previewAzure(client: AdoClient, id: number, root: string, report: RefReport, choices: Selection) {
  const definition = await client.get(`build/definitions/${id}`);
  refuseNeverTouchPipelineAt(root, "previews", id, definition?.name);
  if (definition?.id !== id || definition.repository?.type !== "TfsGit" || definition.repository?.name !== client.remote.repo ||
      definition.project?.name?.toLowerCase() !== client.remote.project.toLowerCase() ||
      definition.process?.yamlFilename?.replace(/^\/+/, "") !== report.file)
    fail("The selected definition does not use this repository, project and YAML file.");
  const repositories = queueRefs(report.refs, choices);
  report.fingerprint = hash(JSON.stringify([report.fingerprint, definition.id, definition.revision, definition.repository.id, repositories]));
  const result = await client.request<{ finalYaml?: string }>("POST", `pipelines/${id}/runs`,
    { body: { previewRun: true, resources: { repositories } }, query: { "api-version": "7.1" } });
  if (!result.data?.finalYaml?.trim()) fail("Azure DevOps did not return an expanded YAML document.");
  report.previewed = true;
  report.notes.push(`Azure DevOps expanded ${result.data.finalYaml.split(/\r?\n/).length} lines of published YAML. No build was queued. Verify actual revisions on a real run.`);
}

function replaceRef(root: string, path: string, before: string, after: string, branch: string) {
  withFileLock(path + ".dpek.lock", "Pipeline ref edit", () => {
    const file = inside(root, path);
    if (freshBranchRef(root) !== "refs/heads/" + branch || readFileSync(file, "utf8") !== before)
      fail("The branch or YAML changed since the preview. Review the change again.");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) fail("Select a single regular pipeline file.");
    const temp = file + "." + randomUUID();
    try {
      writeFileSync(temp, after, { flag: "wx", mode: stat.mode & 0o777 });
      chmodSync(temp, stat.mode & 0o777);
      if (freshBranchRef(root) !== "refs/heads/" + branch || readFileSync(inside(root, path), "utf8") !== before)
        fail("The branch or YAML changed during the edit. Review again.");
      renameInPlace(temp, file);
    } finally { rmSync(temp, { force: true }); }
  });
}

export async function pipelineRefs(ctx: Ctx, input: string, o: Options = {}): Promise<RefReport> {
  if (!input) fail("Select a pipeline YAML file with --file.");
  if (o.write && (!o.set?.length || !o.expect || o.preview || trace.dryRun))
    fail("Review --set alias=branch first. Apply that exact proposal with --write --expect <fingerprint>.");
  if (o.expect && !o.write) fail("--expect applies only to a reviewed --write.");
  if (o.preview !== undefined && o.preview && (!o.definition || o.noFetch || o.write || trace.dryRun))
    fail("A server preview needs --preview --definition <id>, without --write or --no-fetch.");
  if (o.definition !== undefined && !o.preview) fail("--definition belongs to --preview.");
  const root = repoRoot(ctx.cwd);
  const file = pipelineFile(root, ctx.cwd, input);
  const path = inside(root, file);
  const branch = freshBranchRef(root)?.slice(11) || "HEAD";
  const head = freshRefSha(root, "HEAD");
  const selectionsByAlias = selections(o.set ?? [], true, branch);
  const online = !o.noFetch && !!(o.branches || o.set?.length || o.preview);
  let origin: AdoRemote;
  try { origin = parseRemote(remoteUrl(root)); }
  catch {
    if (online || o.write) fail("Use a verified Azure Repos origin to refresh branches, preview on Azure or change a ref.");
    origin = { org: "", repo: basename(root), project: "local", orgUrl: "" };
  }
  const client = online ? repoClientAt(ctx, root).client.limited(3) : undefined;
  const report: RefReport = { file, branch, refs: [], issues: [], changes: [], fingerprint: "", written: false, notes: [] };
  const lookup = new Map<string, Promise<Map<string, string>>>();
  async function resolveBranches(r: Resource) {
    const key = r.project + "/" + r.name;
    if (!lookup.has(key)) {
      const entries = client ? withLiveReads(() => publishedBranches(client, r)) : Promise.resolve(cached(ctx, root, origin, r));
      lookup.set(key, entries);
    }
    return lookup.get(key)!;
  }
  const self = { name: origin.repo, alias: "self", ref: branch, project: origin.project };
  const selfRef: Ref = { name: origin.repo, alias: "self", ref: branch, line: 1, selected: selectionsByAlias.self ?? branch, source: "Active checkout", editable: false, branches: [], commit: head };
  report.refs.push(selfRef);
  try {
    const list = await resolveBranches(self);
    selfRef.branches = [...list.keys()].sort();
    if (selectionsByAlias.self || o.preview) {
      selfRef.commit = list.get(selfRef.selected);
      selfRef.source = online ? "Published branch" : "Cached origin ref";
      if (!selfRef.commit) fail("The selected source branch is not available.");
    } else if (head && list.has(branch) && head !== list.get(branch)) {
      report.notes.push("The active commit differs from the published or cached branch. Check the commit before running online.");
    }
  } catch (e) {
    if (selectionsByAlias.self || o.preview) throw e;
    selfRef.issue = problem(e);
  }
  if (selectionsByAlias.self && o.write) fail("self is the source branch. Select it for a preview or a manual run. It is not a YAML ref.");
  let text: string;
  if (o.preview || selectionsByAlias.self) {
    if (client) text = await withLiveReads(() => client.getText(client.repoPath() + "/items",
      { path: "/" + file, "versionDescriptor.version": selfRef.commit!, "versionDescriptor.versionType": "commit", $format: "text" }));
    else text = git(root, ["show", selfRef.commit! + ":" + file]);
    report.notes.push("Using the selected committed YAML. Working copy edits are excluded.");
  } else {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 2_000_000) fail("Select an existing, regular YAML file under 2 MB.");
    const bytes = readFileSync(path);
    text = bytes.toString("utf8");
    if (!Buffer.from(text).equals(bytes)) fail("The YAML must be UTF-8 before ref editing.");
  }
  if (text.length > 2_000_000) fail("The pipeline YAML exceeds the inspection limit.");
  const inputs = declarations(file, text, origin);
  for (const alias of Object.keys(selectionsByAlias)) if (alias !== "self" && !inputs.some(r => r.alias === alias))
    fail(`Unknown repository alias ${alias}. Inspect ${file} first.`);
  for (const d of inputs) {
    const value = selectionsByAlias[d.alias];
    const current = d.resource?.ref;
    const declared = d.externalRef ?? d.ref;
    const ref: Ref = { alias: d.alias, name: d.name, ref: declared, selected: value ?? current ?? declared,
      line: d.line, editable: !d.issue && !!d.resource, branches: [], issue: d.issue,
      source: value ? "Temporary selection" : `${file}:${d.line}` };
    report.refs.push(ref);
    if (value && !ref.editable) fail(`${d.alias} · ${d.issue ?? "Cannot edit this ref."}`);
    if (!d.resource) continue;
    try {
      const list = await resolveBranches(d.resource);
      ref.branches = [...list.keys()].sort();
      ref.commit = list.get(ref.selected);
      if (!ref.commit) ref.issue ??= online ? "No matching branch visible in Azure DevOps." : "No matching cached origin ref. Refresh branches online.";
    } catch (e) { ref.issue = problem(e); }
    if (value && !ref.commit) fail(`Cannot verify ${d.alias}=${value}. ${ref.issue}`);
    if (value && value !== current)
      report.changes.push({ alias: d.alias, line: d.line, from: d.ref, to: (d.ref.startsWith("refs/heads/") ? "refs/heads/" : "") + value });
  }
  for (const ref of report.refs) {
    if (ref.branches.includes(branch) && (ref.editable || ref.alias === "self")) {
      ref.suggested = branch;
      ref.branches = [branch, ...ref.branches.filter(b => b !== branch)];
    }
  }
  if (!inputs.length) report.notes.push("No repository resources declared here. Check the pipeline that imports this template.");
  report.notes.push(online ? "Branch list from Azure DevOps." : "Cached origin refs only. Use --branches for a fresh read.");
  const content = applyEdits(text, file, origin, inputs, report.changes);
  report.fingerprint = hash(JSON.stringify([origin.org, origin.project, file, branch, head, hash(text), hash(content), fingerprintRefs(report.refs), online, o.definition]));
  if (o.preview) {
    await previewAzure(client!, o.definition!, root, report, selectionsByAlias);
    report.notes.push(`For a requested manual run use the same definition and branches with --expect-refs ${report.fingerprint}.`);
  }
  if (o.write) {
    if (o.expect !== report.fingerprint) fail("The branch, YAML, ref or resolved revision changed. Review the proposal again.");
    if (!report.changes.length) fail("There is no ref change to apply.");
    replaceRef(root, path, text, content, branch);
    report.written = true;
    report.notes.push("Updated the saved YAML only. Review the diff and validate it. No staging, push or queue.");
  } else if (report.changes.length && !o.preview && !selectionsByAlias.self)
    report.notes.push("Review the changes. Repeat this selection with --write --expect " + report.fingerprint + " to edit the YAML.");
  return report;
}

export function renderRefs(r: RefReport) {
  return [`${r.file} · ${r.branch}`, ...r.refs.flatMap(ref => [
    `${ref.alias} · ${ref.name} · ${ref.selected}${ref.commit ? " @" + ref.commit : ""} (${ref.source})`,
    ...(ref.issue ? ["  " + ref.issue] : []),
    ...(ref.suggested && ref.suggested !== ref.selected ? [`  Current branch also available · --set ${ref.alias}=@current`] : []),
    ...(ref.branches.length ? ["  " + ref.branches.join(", ")] : []),
  ]), ...r.changes.map(c => `${r.file}:${c.line} · ${c.alias} · ${c.from} → ${c.to}`), ...r.issues, ...r.notes].join("\n");
}

/** Read actual revisions, including on an old build that predates the current YAML or checkout. */
export async function observedRefs(ctx: Ctx, id: number) {
  const root = repoRoot(ctx.cwd);
  const c = repoClientAt(ctx, root).client;
  return withLiveReads(async () => {
    const build = await c.get(`build/builds/${id}`);
    const definition = build?.definition?.id;
    if (build?.id !== id || !Number.isSafeInteger(definition) || definition < 1 ||
        build.project?.name?.toLowerCase() !== c.remote.project.toLowerCase() ||
        build.repository?.type !== "TfsGit" || build.repository?.name?.toLowerCase() !== c.remote.repo.toLowerCase())
      fail("This run does not belong to the current Azure repository and project.");
    const actual = await c.get(`pipelines/${definition}/runs/${id}`);
    if (actual.id !== id || actual.pipeline?.id !== definition) fail("Unverified pipeline resource report.");
    const refs: PipelineRef[] = [];
    const issues: string[] = [];
    for (const [alias, v] of Object.entries(actual.resources?.repositories ?? {})) {
      const row = v as { refName?: string; version?: string; repository?: { name?: string; id?: string } };
      if (!/^[\w.-]+$/.test(alias) || !row?.refName || typeof row.refName !== "string" ||
          !row.version || !sha.test(row.version) || /^0+$/.test(row.version)) {
        issues.push("Azure returned an incomplete repository revision.");
        continue;
      }
      const selected = clean(row.refName.replace(/^refs\/heads\//, ""));
      const name = alias === "self" || row.repository?.id && row.repository.id === build.repository.id
        ? c.remote.repo : clean(String(row.repository?.name ?? row.repository?.id ?? alias));
      refs.push({ alias, name, ref: clean(row.refName), selected, commit: row.version, source: `Azure run #${id}` });
      if (alias === "self" && (row.version !== build.sourceVersion || row.refName !== build.sourceBranch))
        issues.push("The reported self revision differs from the build source. Inspect the checkout log.");
    }
    if (!refs.some(r => r.alias === "self")) issues.push("Azure did not return a verified source revision.");
    return { run: id, definition, refs, issues };
  });
}

/** An explicit selection never changes working files, branch defaults, triggers or the pipeline definition. */
export async function runWithRefs(ctx: Ctx, client: AdoClient, id: number, branch: string, values: string[], expect: string) {
  const choices = selections(values, false, freshBranchRef(repoRoot(ctx.cwd))?.slice(11));
  const definition = await client.get(`build/definitions/${id}`);
  refuseNeverTouchPipelineAt(ctx.cwd, "starts", id, definition?.name);
  if (!definition?.process?.yamlFilename || definition.queueStatus !== "enabled") fail("Expected an enabled Azure YAML pipeline.");
  const file = yamlPath(definition.process.yamlFilename.replace(/^\/+/, ""));
  if (!/^[a-f0-9]{64}$/.test(expect))
    fail(`Preview the selected branches first with dpek pipeline refs --file ${file} --preview --definition ${id} --set self=<branch> [--set alias=branch]. Then use --expect-refs with the returned fingerprint.`);
  const report = await pipelineRefs(ctx, file, { preview: true, definition: id, set: ["self=" + branch, ...values] });
  if (report.fingerprint !== expect) fail("The definition, source or repository refs differ from the preview. Review the current selection.");
  const repositories = queueRefs(report.refs, choices);
  const run = await client.request<{ id?: number }>("POST", `pipelines/${id}/runs`,
    { body: { resources: { repositories } }, query: { "api-version": "7.1" } });
  if (!run.data.id || !Number.isSafeInteger(run.data.id) || run.data.id < 1)
    fail("The queue request was sent but no run ID was returned. Check DevOps before any retry.");
  return { id: run.data.id, pipeline: clean(definition.name), branch, repositories };
}
