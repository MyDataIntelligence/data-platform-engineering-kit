import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { parseRemote } from "./ado.js";
import { allowedBranch } from "./branchPrefix.js";
import { browseOf, kindOf, repoClientOf, webRepoUrl, type Browse } from "./browse/core.js";
import { headOf } from "./browse/push.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { remoteUrl, repoRoot } from "./git.js";
import { findSet } from "./setInfo.js";
import { loadTeamNear, TEAM_FILE, type TeamConfig } from "./team.js";
import { parseTeamRepo, readCopy, teamRepoFor, type TeamRepo } from "./teamSource.js";
import { withoutTrailing } from "./trailing.js";
import { entryById, isEnvironmentError, parseTeamIndex, readIndex, readTeamIndex, settingsOf, shareable, showRedacted, teamFiles, updateIndex, writeTeamIndex, type ErrorEntry, type FixedIn, type KnownErrorsSettings, type TeamEntry } from "./workErrors.js";

/**
 * The team side of the work error log: what the user approves goes to the team repository as one pull request (the item,
 * the index of its area, the machine index and the FAQ); the FAQ of the team repository goes onto an existing wiki page
 * when the user asks; the team's approved errors come back to this PC as a small copy. Nothing here runs on its own,
 * except the copy (at most once a day, on a failure path that already talks to Azure DevOps).
 */

export interface TeamPlace {
  org?: string;
  project: string;
  repo: string;
  /** default: the repository's default branch */
  branch?: string;
  /** the team repository is a folder on this PC: its files are read from disk */
  localPath?: string;
  /** the team.yaml dpek already has for it (no call), when there is one */
  team?: TeamConfig;
}

const ZERO = "0".repeat(40);
const SYNC_EVERY_MS = 24 * 3_600_000;
const AUTO_SYNC_TIMEOUT_MS = 5_000;

function fromTeamRepo(r: TeamRepo, team?: TeamConfig, noGit = false): TeamPlace {
  // a copy from a folder needs no remote (and no git process)
  if (r.localPath && noGit) return { project: "", repo: r.localPath, branch: r.branch, localPath: r.localPath, team };
  if (r.localPath) {
    const remote = parseRemote(remoteUrl(r.localPath));
    return { org: remote.org, project: remote.project, repo: remote.repo, branch: r.branch, localPath: r.localPath, team };
  }
  if (!r.project || !r.repo) throw new DpekError("the team repository has no project and repository name; set it again: dpek team init --team-repo <project>/<repository>");
  return { org: r.org, project: r.project, repo: r.repo, branch: r.branch, team };
}

const copyTeam = (env: NodeJS.ProcessEnv, r: TeamRepo): TeamConfig | undefined => {
  try {
    const c = readCopy(env, r);
    return c ? ((parse(c.content) as TeamConfig) ?? undefined) : undefined;
  } catch {
    return undefined;
  }
};

/** The team repository set on this PC (for this worktree set, else for every repository): files only, no process. */
function configuredPlace(ctx: Ctx, noGit = false): TeamPlace | undefined {
  const r = teamRepoFor(ctx.env, findSet(ctx.cwd)?.folder);
  return r ? fromTeamRepo(r, copyTeam(ctx.env, r), noGit) : undefined;
}

/**
 * A wiki's own repository (`<name>.wiki`) is never the team repository: a pull request there puts loose files into the
 * wiki (seen: `errors approve --team-repo <project>/<project>.wiki` opened one). The known errors reach the wiki as pages.
 */
function refuseWikiRepo(p: TeamPlace): TeamPlace {
  if (!p.localPath && /\.wiki$/i.test(p.repo))
    throw new DpekError(
      `'${p.repo}' is a wiki, not a team repository; nothing was changed. The known errors go on the wiki as pages by themselves: dpek errors publish (the page: dpek errors wiki set <link of the page>). A team list needs a normal repository: dpek team init --team-repo <project>/<repo>`,
    );
  return p;
}

/**
 * The team repository, or undefined when there is none: `--team-repo`, else the team repository of this PC (`dpek team
 * init --team-repo`), else this repository when it keeps its own team.yaml. None is a mode of its own, and the default:
 * nothing asks for one, the fixes stay on this PC and the wiki is written from them.
 */
export function teamPlaceOrNone(ctx: Ctx, flag?: string): TeamPlace | undefined {
  if (flag) {
    try {
      return refuseWikiRepo(fromTeamRepo(parseTeamRepo(flag)));
    } catch (e) {
      throw e instanceof DpekError ? e : new DpekError((e as Error).message);
    }
  }
  const set = configuredPlace(ctx);
  if (set) return refuseWikiRepo(set);
  try {
    const root = repoRoot(ctx.cwd);
    if (existsSync(join(root, TEAM_FILE))) {
      const remote = parseRemote(remoteUrl(root));
      return { org: remote.org, project: remote.project, repo: remote.repo, team: (parse(readFileSync(join(root, TEAM_FILE), "utf8").replace(/^﻿/, "")) as TeamConfig) ?? {} };
    }
  } catch {
    /* not in a repository with a team.yaml */
  }
  return undefined;
}

/** "project / repo" of the team repository, or undefined without one (for `dpek errors status`); never throws. */
export function teamRepoName(ctx: Ctx): string | undefined {
  try {
    const p = teamPlaceOrNone(ctx);
    return p ? (p.project ? `${p.project} / ${p.repo}` : p.repo) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The team repository for a command that only makes sense with one (`what`: sync, the FAQ). Without one it says so and
 * names the way that works without: it never asks which repository.
 */
export function teamPlace(ctx: Ctx, flag?: string, what = "this"): TeamPlace {
  const p = teamPlaceOrNone(ctx, flag);
  if (p) return p;
  throw new DpekError(
    `no team repository is set on this PC, and ${what} reads the team's list: nothing to do. The known errors of this PC go on the wiki without one: dpek errors publish (a team list: dpek team init --team-repo <project>/<repo>)`,
  );
}

/** A text file on a branch (default: the default branch) in one read; null when it is not there. */
async function fileAt(b: Browse, p: TeamPlace, path: string, branch?: string): Promise<string | null> {
  const rc = repoClientOf(b, p.project, p.repo);
  try {
    const x = await rc.get<{ content?: string }>(`${rc.repoPath()}/items`, { path: `/${path.replace(/^\/+/, "")}`, includeContent: true, ...(branch ? { "versionDescriptor.version": branch, "versionDescriptor.versionType": "branch" } : {}) });
    return (x.content ?? "").replace(/\r\n/g, "\n");
  } catch (e) {
    if (kindOf(e) === "notFound") return null;
    throw e;
  }
}

async function remoteTeam(b: Browse, p: TeamPlace, branch: string): Promise<TeamConfig> {
  const text = await fileAt(b, p, TEAM_FILE, branch);
  try {
    return text ? ((parse(text) as TeamConfig) ?? {}) : {};
  } catch {
    return {};
  }
}

// ---- the team's approved errors on this PC ---------------------------------------------------------------------------

export interface SyncResult {
  entries: number;
  from: string;
}

/** Fetches the team repository's index of approved errors into errors/team-index.json. */
export async function syncTeam(ctx: Ctx, o: { teamRepo?: string; place?: TeamPlace } = {}): Promise<SyncResult> {
  // the team repository set on this PC is read as it is (a folder needs no remote); else as for approve
  const p = o.place ?? (o.teamRepo ? undefined : configuredPlace(ctx, true)) ?? teamPlace(ctx, o.teamRepo, "dpek errors sync");
  const now = new Date((ctx.now ?? Date.now)()).toISOString();
  let s: KnownErrorsSettings = settingsOf(p.team);
  let text: string | null;
  if (p.localPath) {
    const f = join(p.localPath, s.folder, "index.json");
    text = existsSync(f) ? readFileSync(f, "utf8") : null;
  } else {
    const b = browseOf(ctx, { org: p.org });
    if (!p.team) s = settingsOf(await remoteTeam(b, p, p.branch ?? ""));
    text = await fileAt(b, p, `${s.folder}/index.json`, p.branch);
  }
  const entries = parseTeamIndex(text);
  writeTeamIndex(ctx.env, { version: 1, entries, syncedAt: now, triedAt: now });
  return { entries: entries.length, from: p.project ? `${p.project} / ${p.repo}` : p.repo };
}

/** True when a team repository is set on this PC and its copy of the approved errors is older than a day. */
export function teamSyncDue(ctx: Ctx): boolean {
  const i = readTeamIndex(ctx.env);
  const last = Date.parse(i.triedAt ?? i.syncedAt ?? "") || 0;
  return (ctx.now ?? Date.now)() - last > SYNC_EVERY_MS;
}

/**
 * On a failure path that already talks to Azure DevOps: refresh the copy when it is older than a day. A failure (offline,
 * no access) is remembered for a day too and never reaches the user; it waits at most five seconds.
 */
export async function autoSync(ctx: Ctx): Promise<void> {
  if (!teamSyncDue(ctx)) return;
  let place: TeamPlace | undefined;
  try {
    place = configuredPlace(ctx, true);
  } catch {
    place = undefined;
  }
  if (!place) return;
  const now = new Date((ctx.now ?? Date.now)()).toISOString();
  writeTeamIndex(ctx.env, { ...readTeamIndex(ctx.env), triedAt: now });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([syncTeam(ctx, { place }), new Promise<void>((_r, reject) => (timer = setTimeout(() => reject(new Error("timeout")), AUTO_SYNC_TIMEOUT_MS)))]);
  } catch {
    /* tomorrow again */
  } finally {
    if (timer) clearTimeout(timer);
  }
  // fixes of merged pull requests to the team list and the wiki (only when one waits, or the team list changed)
  try {
    const w = await import("./errorsWiki.js");
    if (w.publishDue(ctx.env, (ctx.now ?? Date.now)())) await w.publishMerged(ctx);
  } catch {
    /* dpek errors status shows the failure */
  }
}

// ---- approve: one pull request to the team repository ----------------------------------------------------------------

export interface ApproveResult {
  /** notNeeded: no team repository is set, so there is nothing to propose to (the wiki gets the fix without it) */
  status: "proposed" | "unchanged" | "notNeeded";
  repo: string;
  branch?: string;
  pr?: { id: number; webUrl: string };
  items: { id: string; file: string; title: string }[];
  files: string[];
  faq: string;
}

export async function approveErrors(ctx: Ctx, ids: string[], o: { teamRepo?: string } = {}): Promise<ApproveResult> {
  if (!ids.length) throw new DpekError("which error? dpek errors approve <id> (dpek errors list --status draft shows the drafts)");
  const local = readIndex(ctx.env);
  const drafts: ErrorEntry[] = [];
  for (const id of ids) {
    const e = entryById(local, id);
    if (!e) throw new DpekError(`no logged error with id '${id}' (dpek errors list shows them)`);
    if (!e.cause || !e.fix) throw new DpekError(`error ${e.id} has no cause and fix yet; write them down first: dpek errors learn ${e.id} --cause "<why>" --fix "<what to do>"`);
    if (isEnvironmentError(e)) throw new DpekError(`error ${e.id} is one of this PC's setup (a missing module, no virtual environment, not signed in): it stays in this PC's list and is not shared. It is a fix of the work after all: dpek errors learn ${e.id} --area <fabric|cicd|dbt|tests> --cause "..." --fix "..."`);
    if (!drafts.includes(e)) drafts.push(e);
  }
  const p = teamPlaceOrNone(ctx, o.teamRepo);
  // no team repository: nothing to propose to, and no question about one (the caller says how the wiki gets the fix)
  if (!p) return { status: "notNeeded", repo: "", items: drafts.map((e) => ({ id: e.id, file: "", title: e.title || e.message.slice(0, 80) })), files: [], faq: "" };
  const b = browseOf(ctx, { org: p.org });
  const rc = repoClientOf(b, p.project, p.repo);
  const info = await rc.get<{ defaultBranch?: string }>(rc.repoPath());
  const target = p.branch || (info.defaultBranch ?? "").replace(/^refs\/heads\//, "") || "main";
  const team = await remoteTeam(b, p, target);
  const s = settingsOf(team);
  const nl = team.language === "nl";
  // the pull request in the team repository is in the PR language (English by default); its files in the team language
  const prNl = (await import("./language.js")).prLanguage(team) === "nl";
  const head = await headOf(b, p.project, p.repo, target);
  if (!head) throw new DpekError(`branch '${target}' not found in ${p.repo}`);
  const today = new Date((ctx.now ?? Date.now)()).toISOString().slice(0, 10);
  const current = parseTeamIndex(await fileAt(b, p, `${s.folder}/index.json`, target));
  const made = teamFiles(current, drafts, s, nl, today);
  const changes: { changeType: "add" | "edit"; item: { path: string }; newContent: { content: string; contentType: "rawtext" } }[] = [];
  for (const [path, content] of Object.entries(made.files)) {
    const now = await fileAt(b, p, path, target);
    if (now === content) continue;
    changes.push({ changeType: now === null ? "add" : "edit", item: { path: `/${path}` }, newContent: { content, contentType: "rawtext" } });
  }
  const items = made.added.map((t) => ({ id: t.id, file: `${s.folder}/${t.area}/${t.slug}.md`, title: t.title }));
  const label = `${p.project} / ${p.repo}`;
  if (!changes.length) return { status: "unchanged", repo: label, items, files: [], faq: s.faqFile };
  const branch = allowedBranch(team, `feature/known-error-${made.added[0].slug}`);
  if (await headOf(b, p.project, p.repo, branch)) throw new DpekError(`branch '${branch}' already exists in ${p.repo} (an earlier proposal of this error is still open); merge or delete it first`);
  const first = made.added[0].title;
  const more = made.added.length > 1 ? (prNl ? ` en ${made.added.length - 1} meer` : ` and ${made.added.length - 1} more`) : "";
  const title = `${prNl ? "Bekende fout" : "Known error"}: ${first.slice(0, 70)}${more}`;
  await rc.post(`${rc.repoPath()}/pushes`, {
    refUpdates: [{ name: `refs/heads/${branch}`, oldObjectId: ZERO }],
    commits: [{ comment: `docs: known error "${first.slice(0, 60)}"${more}`, parents: [head], changes }],
  });
  const lines = made.added.map((t) => `- ${t.title}: ${t.cause}`);
  const description = prNl
    ? `Goedgekeurd met \`dpek errors approve\`: werkfouten met oorzaak en oplossing voor het team.\n\n${lines.join("\n")}\n\nDe index per gebied en \`${s.faqFile}\` zijn opnieuw gegenereerd.`
    : `Approved with \`dpek errors approve\`: work errors with cause and fix for the team.\n\n${lines.join("\n")}\n\nThe index per area and \`${s.faqFile}\` were generated again.`;
  const pr = await rc.post<{ pullRequestId?: number }>(`${rc.repoPath()}/pullrequests`, { sourceRefName: `refs/heads/${branch}`, targetRefName: `refs/heads/${target}`, title, description });
  const webUrl = pr.pullRequestId ? `${webRepoUrl(b, p.project, p.repo)}/pullrequest/${pr.pullRequestId}` : "";
  if (pr.pullRequestId) {
    updateIndex(ctx.env, (index) => {
      for (const t of made.added) {
        const e = index.entries[t.id];
        if (e) Object.assign(e, { status: "approved", pr: webUrl, area: t.area, title: t.title });
      }
    });
  }
  return { status: "proposed", repo: label, branch, pr: pr.pullRequestId ? { id: pr.pullRequestId, webUrl } : undefined, items, files: changes.map((c) => c.item.path.slice(1)), faq: s.faqFile };
}

// ---- publish: the FAQ onto an existing wiki page ---------------------------------------------------------------------

export interface PublishFaqResult {
  status: "published";
  page: string;
  wiki: string;
  project: string;
  webUrl: string;
  entries: number;
}

export async function publishFaq(ctx: Ctx, o: { page?: string; wikiProject?: string; wikiName?: string; teamRepo?: string }): Promise<PublishFaqResult> {
  const p = teamPlace(ctx, o.teamRepo, "dpek errors publish --wiki (the FAQ of the team repository)");
  const b = browseOf(ctx, { org: p.org });
  const rc = repoClientOf(b, p.project, p.repo);
  const info = await rc.get<{ defaultBranch?: string }>(rc.repoPath());
  const target = p.branch || (info.defaultBranch ?? "").replace(/^refs\/heads\//, "") || "main";
  const s = settingsOf(await remoteTeam(b, p, target));
  const page = o.page?.trim() || s.wikiPage;
  if (!page) throw new DpekError('which wiki page gets the FAQ? Nothing was published. Name it: dpek errors publish --wiki "/Fabric FAQ", or set it once: dpek team set knownErrors.wikiPage "/Fabric FAQ"');
  const project = o.wikiProject || s.wikiProject || p.project;
  const { wikiList } = await import("./wiki/core.js");
  let wiki = o.wikiName || s.wikiName;
  if (!wiki) {
    const here = (await wikiList(b)).wikis.filter((w) => w.project.toLowerCase() === project.toLowerCase() && w.kind === "project");
    if (here.length !== 1) throw new DpekError(`which wiki of project '${project}'? ${here.length ? `There: ${here.map((w) => w.name).join(", ")}. ` : "It has no project wiki. "}Name it: --wiki-name <wiki>, or set it once: dpek team set knownErrors.wikiName <wiki>`);
    wiki = here[0].name;
  }
  const faq = await fileAt(b, p, s.faqFile, target);
  if (faq === null) throw new DpekError(`${s.faqFile} is not on ${target} of ${p.repo} yet: approve an error first (dpek errors approve <id>) and merge its pull request`);
  // links to the items point into the repository: on the wiki they need the whole address. An FAQ an older version
  // wrote may still hold a credential or a person's folder: cleaned before it goes on the wiki
  const content = showRedacted(shareable(faq)).split(`](${s.folder}/`).join(`](${webRepoUrl(b, p.project, p.repo)}?path=/${s.folder}/`);
  const { wikiPublish } = await import("./wiki/write.js");
  let r: Awaited<ReturnType<typeof wikiPublish>>;
  try {
    r = await wikiPublish(b, { project, wiki, path: page, content, force: true, comment: `FAQ from ${p.repo}/${s.faqFile} (dpek errors publish)` });
  } catch (e) {
    if (kindOf(e) === "notFound" && !/^wiki '/.test((e as Error).message)) throw new DpekError(`wiki page '${page}' does not exist in wiki '${wiki}' of ${project}. dpek never creates this page: create it in Azure DevOps, then run the same command again. Nothing was published.`);
    throw e;
  }
  if (r.status !== "published") throw new DpekError(`the wiki page '${page}' changed while publishing; run the same command again`);
  return { status: "published", page: r.path, wiki, project, webUrl: r.webUrl, entries: parseTeamIndex(await fileAt(b, p, `${s.folder}/index.json`, target)).length };
}

// ---- after a merge: the fixes of the pull request, its Bugs, and the wiki tables -----------------------------------------------

/** The state of the pull request a fix rides along with. */
export async function prState(ctx: Ctx, fi: FixedIn): Promise<{ status: string; title: string }> {
  const b = browseOf(ctx, { org: fi.org });
  const rc = repoClientOf(b, fi.project, fi.repo);
  const pr = await rc.get<{ status?: string; title?: string }>(`${rc.repoPath()}/pullrequests/${fi.pr}`);
  return { status: pr.status ?? "active", title: pr.title ?? "" };
}

/** The Bugs linked to a pull request, as draft entries. */
async function bugsOf(ctx: Ctx, fi: FixedIn, prTitle: string, today: string): Promise<ErrorEntry[]> {
  const b = browseOf(ctx, { org: fi.org });
  const rc = repoClientOf(b, fi.project, fi.repo);
  const linked = await rc.get<{ value?: { id: string }[] }>(`${rc.repoPath()}/pullRequests/${fi.pr}/workitems`).catch(() => ({ value: [] as { id: string }[] }));
  const ids = (linked.value ?? []).map((x) => Number(x.id)).filter((n) => n > 0);
  if (!ids.length) return [];
  const pc = b.client.forProject(fi.project);
  const r = await pc.get<{ value?: ({ id: number; fields?: Record<string, string> } | null)[] }>("wit/workitems", {
    ids: ids.slice(0, 50).join(","),
    fields: "System.WorkItemType,System.Title,System.AreaPath,System.Tags,Microsoft.VSTS.TCM.ReproSteps,System.Description",
    errorPolicy: "omit",
  });
  const { bugEntry } = await import("./errorsWiki.js");
  return (r.value ?? []).filter((w): w is { id: number; fields: Record<string, string> } => !!w?.fields && w.fields["System.WorkItemType"] === "Bug").map((w) => bugEntry(w, fi, prTitle, today, b.client.remote.orgUrl));
}

async function targetOf(b: Browse, p: TeamPlace): Promise<string> {
  const rc = repoClientOf(b, p.project, p.repo);
  const info = await rc.get<{ defaultBranch?: string }>(rc.repoPath());
  return p.branch || (info.defaultBranch ?? "").replace(/^refs\/heads\//, "") || "main";
}

/**
 * The fixes of merged pull requests (and their Bugs) into the team repository: one commit on its default branch, the
 * review was the pull request of the fix. A branch policy that refuses the commit: a pull request in the team repository.
 */
export async function publishFixes(ctx: Ctx, merged: { pr: FixedIn; title: string; entries: ErrorEntry[] }[], o: { teamRepo?: string; today: string }): Promise<{ errors: number; bugs: number; bugsPerPr: Record<string, number>; how: string; line: string }> {
  const p = teamPlace(ctx, o.teamRepo);
  const b = browseOf(ctx, { org: p.org });
  const rc = repoClientOf(b, p.project, p.repo);
  const target = await targetOf(b, p);
  const team = await remoteTeam(b, p, target);
  const s = settingsOf(team);
  const nl = team.language === "nl";
  // the pull request in the team repository is in the PR language (English by default); its files in the team language
  const prNl = (await import("./language.js")).prLanguage(team) === "nl";
  const drafts: ErrorEntry[] = [];
  const bugsPerPr: Record<string, number> = {};
  for (const m of merged) {
    for (const e of m.entries) drafts.push({ ...e, links: [...new Set([...(e.links ?? []), m.pr.url])] });
    const bugs = await bugsOf(ctx, m.pr, m.title, o.today).catch(() => []);
    bugsPerPr[m.pr.url] = bugs.length;
    drafts.push(...bugs.filter((x) => !drafts.some((d) => d.id === x.id)));
  }
  const head = await headOf(b, p.project, p.repo, target);
  if (!head) throw new DpekError(`branch '${target}' not found in ${p.repo}`);
  const current = parseTeamIndex(await fileAt(b, p, `${s.folder}/index.json`, target));
  const made = teamFiles(current, drafts, s, nl, o.today);
  const changes: { changeType: "add" | "edit"; item: { path: string }; newContent: { content: string; contentType: "rawtext" } }[] = [];
  for (const [path, content] of Object.entries(made.files)) {
    const now = await fileAt(b, p, path, target);
    if (now === content) continue;
    changes.push({ changeType: now === null ? "add" : "edit", item: { path: `/${path}` }, newContent: { content, contentType: "rawtext" } });
  }
  const errors = drafts.filter((d) => d.source !== "bug").length;
  const bugs = drafts.length - errors;
  const prs = merged.map((m) => `!${m.pr.pr}`).join(", ");
  const what = `${errors} error(s)${bugs ? ` + ${bugs} bug(s)` : ""} of PR ${prs}`;
  writeTeamIndex(ctx.env, { version: 1, entries: made.entries, syncedAt: new Date((ctx.now ?? Date.now)()).toISOString() });
  if (!changes.length) return { errors, bugs, bugsPerPr, how: "already in the team repository", line: `known errors: ${what} were already in the team repository` };
  const comment = `docs: known errors of PR ${prs} (dpek, after the merge)`;
  try {
    await rc.post(`${rc.repoPath()}/pushes`, { refUpdates: [{ name: `refs/heads/${target}`, oldObjectId: head }], commits: [{ comment, parents: [head], changes }] });
    return { errors, bugs, bugsPerPr, how: `commit on ${target} of ${p.repo}`, line: `known errors: ${what} added to the team repository (${p.repo}, ${target})` };
  } catch (e) {
    // a branch policy (or a newer head): a pull request in the team repository instead, never a lost fix
    const branch = allowedBranch(team, `feature/known-errors-${merged[0].pr.pr}`);
    if (await headOf(b, p.project, p.repo, branch)) throw new DpekError(`the team repository refused a direct commit (${(e as Error).message.slice(0, 120)}) and branch '${branch}' already exists there; merge or delete it, then: dpek errors publish`);
    await rc.post(`${rc.repoPath()}/pushes`, { refUpdates: [{ name: `refs/heads/${branch}`, oldObjectId: ZERO }], commits: [{ comment, parents: [head], changes }] });
    const pr = await rc.post<{ pullRequestId?: number }>(`${rc.repoPath()}/pullrequests`, {
      sourceRefName: `refs/heads/${branch}`,
      targetRefName: `refs/heads/${target}`,
      title: `${prNl ? "Bekende fouten" : "Known errors"} van PR ${prs}`.replace(/ van /, prNl ? " van " : " of "),
      description: prNl ? `Na de merge van PR ${prs} door dpek: de opgeloste fouten en bugs, al gereviewd in die PR. De wiki volgt na deze merge.` : `After the merge of PR ${prs}, by dpek: the fixed errors and bugs, already reviewed in that PR. The wiki follows after this merge.`,
    });
    const url = pr.pullRequestId ? `${webRepoUrl(b, p.project, p.repo)}/pullrequest/${pr.pullRequestId}` : "";
    return { errors, bugs, bugsPerPr, how: `PR ${url} in the team repository (a policy refused a direct commit)`, line: `known errors: ${what} proposed in the team repository: ${url} (a branch policy refused a direct commit); the wiki follows after its merge` };
  }
}

/**
 * The wiki tables from the team repository's index: the main page and one page per category, made when missing. Only
 * when the index changed since the last update (or `force`). No page set: one line that says how to set it.
 */
export async function refreshWiki(ctx: Ctx, o: { teamRepo?: string; force?: boolean; today: string }): Promise<{ ok: boolean; rows: number; pages: string[]; url?: string; hash?: string; line?: string; page?: string; from: string; local?: boolean }> {
  const { indexHash, readStatus, wikiSetting } = await import("./errorsWiki.js");
  const p = teamPlaceOrNone(ctx, o.teamRepo);
  if (!p) return refreshWikiLocal(ctx, o);
  const b = browseOf(ctx, { org: p.org });
  const target = await targetOf(b, p);
  const team = await remoteTeam(b, p, target);
  const w = wikiSetting(ctx.env, team as Record<string, unknown>);
  const s = settingsOf(team);
  const entries = parseTeamIndex(await fileAt(b, p, `${s.folder}/index.json`, target));
  writeTeamIndex(ctx.env, { version: 1, entries, syncedAt: new Date((ctx.now ?? Date.now)()).toISOString() });
  const hash = indexHash(entries);
  if (w.off) return { ok: false, rows: entries.length, pages: [], hash, from: w.from };
  if (!entries.length) return { ok: false, rows: 0, pages: [], hash, page: w.page, from: w.from };
  if (!o.force && readStatus(ctx.env).lastOk?.indexHash === hash) return { ok: true, rows: entries.length, pages: [], hash, page: w.page, from: w.from };
  // the wiki may live in another organisation than the team repository (a link from the browser names it)
  const wb = w.org && w.org.toLowerCase() !== (p.org ?? b.client.remote.org).toLowerCase() ? browseOf(ctx, { org: w.org }) : b;
  const r = await writeKnownErrorPages(wb, w, entries, { project: w.project || p.project, nl: () => team.language === "nl", teamRepoUrl: webRepoUrl(b, p.project, p.repo), folder: s.folder, today: o.today });
  return { ok: true, rows: entries.length, hash, from: w.from, ...r };
}

/** The project of the repository in this folder; undefined outside one. */
function projectHere(ctx: Ctx): string | undefined {
  try {
    return parseRemote(remoteUrl(repoRoot(ctx.cwd))).project || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Without a team repository: the same pages, written from this PC's own errors that have a cause and a fix. Only when
 * asked (`dpek errors publish`) or after a merge (`force`): never a call for nothing, and never a question about a team
 * repository. The wiki is the page's own (a link names project and wiki), else the project wiki of this repository.
 */
async function refreshWikiLocal(ctx: Ctx, o: { force?: boolean; today: string }): Promise<Awaited<ReturnType<typeof refreshWiki>>> {
  const { indexHash, localEntries, pagesInDutch, wikiSetting } = await import("./errorsWiki.js");
  const team = (() => {
    try {
      return loadTeamNear(ctx.cwd) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  })();
  const w = wikiSetting(ctx.env, team);
  if (w.off) return { ok: false, rows: 0, pages: [], from: w.from, local: true, ...(o.force ? { line: "the known errors are off the wiki on this PC: nothing written (on again: dpek errors wiki set default)" } : {}) };
  if (!o.force) return { ok: true, rows: 0, pages: [], page: w.page, from: w.from, local: true };
  const entries = localEntries(ctx.env);
  if (!entries.length) return { ok: false, rows: 0, pages: [], page: w.page, from: w.from, local: true, line: 'nothing to put on the wiki yet: no error on this PC has a cause and a fix (dpek errors learn <id> --cause "..." --fix "...")' };
  const project = w.project || projectHere(ctx);
  if (!project) throw new DpekError("which wiki gets the known errors? This folder is no repository of an Azure DevOps project. Name the page by its link, once: dpek errors wiki set <link of the page>");
  const r = await writeKnownErrorPages(browseOf(ctx, { org: w.org }), w, entries, { project, nl: (page) => pagesInDutch(team, page), folder: "", today: o.today, local: true });
  return { ok: true, rows: entries.length, hash: indexHash(entries), from: w.from, local: true, ...r };
}

/**
 * Writes the overview page and one page per category, made when missing (missing parent pages too). A page dpek did not
 * make (an existing Fabric page, a team's home page) is never overwritten: the pages go below it, and a page there that
 * is not dpek's either stops the run before anything is written. A page whose content stays the same is not written.
 */
async function writeKnownErrorPages(
  wb: Browse,
  w: { page?: string; pageId?: number; wiki?: string },
  entries: TeamEntry[],
  o: { project: string; nl: (page: string) => boolean; teamRepoUrl?: string; folder: string; today: string; local?: boolean },
): Promise<{ pages: string[]; url?: string; page: string; line: string }> {
  const { isOwnPage, defaultPage, samePage, wikiPages } = await import("./errorsWiki.js");
  const { webPageUrl, wikiList, wikiOf } = await import("./wiki/core.js");
  const project = o.project;
  let wiki = w.wiki;
  if (!wiki) {
    const here = (await wikiList(wb)).wikis.filter((x) => x.project.toLowerCase() === project.toLowerCase() && x.kind === "project");
    if (here.length !== 1) throw new DpekError(`which wiki of project '${project}'? ${here.length ? `There: ${here.map((x) => x.name).join(", ")}. ` : "It has no project wiki. "}Name the page by its link: dpek errors wiki set <link of the page>`);
    wiki = here[0].name;
  }
  const pc = wb.client.forProject(project);
  let page = w.page;
  if (!page && w.pageId) page = await (await import("./wiki.js")).pagePathOfId(pc, wiki, w.pageId);
  if (!page) throw new DpekError("which wiki page? dpek errors wiki set <link of the page>");
  const nl = o.nl(page);
  // one read per page, before the first write. Only "not there" is a missing page: a read that failed stops the run here
  const read = (path: string): Promise<{ content: string; etag: string | null } | undefined> =>
    pc.request<{ content?: string }>("GET", `wiki/wikis/${encodeURIComponent(wiki)}/pages`, { query: { path, includeContent: true } }).then(
      (r) => ({ content: r.data.content ?? "", etag: r.headers.get("etag") }),
      (e) => {
        if (kindOf(e) === "notFound") return undefined;
        throw e;
      },
    );
  const notOurs = (path: string) => new DpekError(`nothing written to the wiki: page '${path}' was not made by dpek and is never overwritten. Move it, or name another page: dpek errors wiki set <link of the page>`);
  const there = new Map<string, Awaited<ReturnType<typeof read>>>();
  const set = await read(page);
  there.set(page, set);
  if (set && !isOwnPage(set.content)) {
    page = `${withoutTrailing(page, "/")}${defaultPage(nl)}`;
    there.set(page, await read(page));
  }
  const pages = wikiPages(page, entries, nl, { teamRepoUrl: o.teamRepoUrl, folder: o.folder, today: o.today, local: o.local });
  for (const path of Object.keys(pages)) {
    if (!there.has(path)) there.set(path, await read(path));
    const now = there.get(path);
    if (now && !isOwnPage(now.content)) throw notOurs(path);
  }
  const { wikiEnsureParents, wikiPublish } = await import("./wiki/write.js");
  // a page set as /Team/Known errors while /Team is not there yet: Azure DevOps refuses a page without its parent
  if (!set) await wikiEnsureParents(wb, { project, wiki, path: page, comment: "known errors (dpek)" });
  const written: string[] = [];
  for (const [path, content] of Object.entries(pages)) {
    const now = there.get(path);
    if (now && samePage(now.content, content)) continue;
    // on the version just read (a new page: without one), so a page that changed or appeared meanwhile is refused
    const r = await wikiPublish(wb, { project, wiki, path, content, ...(now?.etag ? { etag: now.etag } : now ? { force: true } : { create: true }), comment: "known errors (dpek, after a merge)" });
    if (r.status !== "published") throw new DpekError(`the wiki page '${path}' changed while publishing; again: dpek errors publish`);
    written.push(path);
  }
  const all = Object.keys(pages);
  const url = webPageUrl(wb, await wikiOf(wb, project, wiki), page);
  const what = !written.length ? `wiki already up to date: ${all.length} page(s)` : written.length < all.length ? `wiki updated: ${written.length} of ${all.length} page(s) changed` : `wiki updated: ${all.length} page(s)`;
  return { pages: all, url, page, line: `${what}, ${entries.length} row(s): ${url}` };
}

/**
 * `dpek errors wiki set`: does the page exist? Asked before the setting is saved, so a wrong page is seen now and not as
 * a 404 at the first publish. A path that is not there yet is fine (it is made at the first publish) and said; a link
 * whose page id is in no wiki is refused; offline or signed out: accepted with a note (never a reason to refuse).
 */
export async function checkWikiPage(ctx: Ctx, c: { page?: string; pageId?: number; org?: string; project?: string; wiki?: string; off?: boolean }): Promise<string> {
  if (c.off || (!c.page && !c.pageId)) return "";
  const project = c.project || projectHere(ctx);
  if (!project) return "not checked: this folder is no repository of an Azure DevOps project, so the wiki is not known here (name it: --wiki-project <project>, or set the page's link)";
  let found: boolean;
  let wiki = c.wiki;
  try {
    const b = browseOf(ctx, { org: c.org });
    if (!wiki) {
      const { wikiList } = await import("./wiki/core.js");
      const here = (await wikiList(b)).wikis.filter((x) => x.project.toLowerCase() === project.toLowerCase() && x.kind === "project");
      if (here.length !== 1) return `not checked: project ${project} has ${here.length ? `${here.length} project wikis (${here.map((x) => x.name).join(", ")}): name one with --wiki-name <wiki>` : "no project wiki: set the link of a page of the wiki you mean"}`;
      wiki = here[0].name;
    }
    const pc = b.client.forProject(project);
    if (c.pageId) {
      await pc.request("GET", `wiki/wikis/${encodeURIComponent(wiki)}/pages/${c.pageId}`);
      return `page found in wiki ${wiki} of project ${project}`;
    }
    found = await pc.request("GET", `wiki/wikis/${encodeURIComponent(wiki)}/pages`, { query: { path: c.page } }).then(
      () => true,
      (e) => {
        if (kindOf(e) === "notFound") return false;
        throw e;
      },
    );
  } catch (e) {
    const kind = kindOf(e);
    if (kind === "notFound" && c.pageId) throw new DpekError(`page ${c.pageId} is not in wiki ${wiki ?? "?"} of project ${project}: nothing was set. Open the page in the browser and copy its address again (or its path: dpek errors wiki set "/Page")`);
    if (kind === "notFound") return `not checked: wiki ${wiki ?? "?"} of project ${project} was not found (dpek wiki list --project "${project}" shows its wikis)`;
    return `not checked (${kind === "offline" ? "offline" : kind === "signedOut" ? "not signed in to Azure DevOps" : oneLineOf((e as Error).message)}): the page is used as given`;
  }
  return found ? `page found in wiki ${wiki} of project ${project}` : `page not found in wiki ${wiki} of project ${project}: it is created at the first publish`;
}

const oneLineOf = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 120);
