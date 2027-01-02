import { branchRef, findActivePr, repoDefaultBranch, type AdoClient, type PullRequest } from "./ado.js";
import { ensureBranch, findStoryBranchNames } from "./branches.js";
import { allowedBranch, allowedPrefixes, hasAllowedPrefix } from "./branchPrefix.js";
import { repoClient, type Ctx } from "./context.js";
import { DpekError, PrSelectionError } from "./errors.js";
import { currentBranch, freshBranchRef, freshRefSha, gitRaw, workItemFromBranch } from "./git.js";
import { findSet } from "./setInfo.js";
import { siblingTargets, targetOf } from "./target.js";
import { hasTrackedChanges, isAncestor, isDirty, listWorktrees, mustGit, refSha, samePath, tryGit, unpushedCount } from "./gitx.js";
import { clientForDir, resolveRepoDirs, type RepoDir } from "./repos.js";
import { fetchOrigins } from "./parallel.js";
import { branchTargetFor, loadTeam, type TeamConfig } from "./team.js";
import { detectGroup, pickState, type Detection } from "./team-detect.js";
import { missingSetting } from "./team-guide.js";
import { linkBranch, storyWorktreesFileFor, updateStoryWorktrees } from "./storyWorktrees.js";
import { trace } from "./trace.js";
import {
  addArtifactLink,
  branchArtifact,
  getWorkItem,
  isNeverStoryBranch,
  prArtifact,
  readWorkItem,
  repoInfo,
  setWorkItemState,
  storyBranchName,
  storyStates,
  workItemOf,
  workItemTypeStates,
  type StoryStates,
  type WorkItem,
} from "./workitems.js";

/**
 * The base of a branch by the one rule of target.ts: the given one, else team.yaml (the `branches.targets` rule for `branch`,
 * then the repository's defaultTarget), else the target of the other repositories of the story, else `staging` when origin
 * has it, else the default branch (origin/HEAD, then what Azure DevOps says).
 */
export async function baseFor(dir: string, client: AdoClient, team: TeamConfig, override?: string, branch?: string, siblings: string[] = []): Promise<string> {
  const t = targetOf(dir, { flag: override, repo: client.remote.repo, branch, team, siblings, setFolder: findSet(dir)?.folder });
  // nothing local names a branch (no origin/HEAD in this clone): Azure DevOps knows the default branch
  return t.how === "fallback" ? ((await repoDefaultBranch(client)) ?? t.target) : t.target;
}

function targets(ctx: Ctx, repos: string[] | undefined, root: string, team: TeamConfig, extraRoot?: string): RepoDir[] {
  const list = repos?.length ? repos : [];
  if (!list.length) return [{ name: clientForDir(ctx, root).remote.repo, dir: root }];
  return resolveRepoDirs(list, root, team, extraRoot ? [extraRoot] : [], ctx.env);
}

const stateIs = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

type StateKey = "active" | "finished";
type ProcessStates = ReturnType<typeof processStates>;

/** What team.yaml names, else what the process of this work item type says (cached by detectGroup), without asking. */
async function stateHint(ctx: Ctx, root: string, team: TeamConfig, wi: WorkItem, key: StateKey, states: ProcessStates): Promise<{ named?: string; found?: Detection }> {
  const named = ((team.workItems as { states?: Partial<StoryStates> } | undefined)?.states ?? {})[key];
  if (named) return { named };
  // a work item from another project of the organisation has that project's process: its states are read there
  if (wi.type && states.foreign) return { found: await statesOfItemProject(states, wi, key) };
  const found = wi.type ? (await detectGroup(ctx, root, "workItems", { storyType: wi.type })).find((d) => d.key === `workItems.states.${key}`) : undefined;
  return { found };
}

const otherProject = (client: AdoClient, wi: WorkItem) => !!wi.project && wi.project.toLowerCase() !== client.remote.project.toLowerCase();

/** The client for the work item's own project (states, types); the repository's client otherwise. */
export const itemClient = (client: AdoClient, wi: WorkItem) => (otherProject(client, wi) ? client.forProject(wi.project!) : client);

/** One state decision for this work item. Keep a successful list only, so a failed read can be retried. */
function processStates(client: AdoClient, wi: WorkItem) {
  let known: Awaited<ReturnType<typeof workItemTypeStates>>;
  return {
    foreign: otherProject(client, wi),
    read: async () => {
      if (!wi.type) return undefined;
      return known ??= await workItemTypeStates(itemClient(client, wi), wi.type);
    },
  };
}

async function statesOfItemProject(states: ProcessStates, wi: WorkItem, key: StateKey): Promise<Detection | undefined> {
  const list = await states.read();
  if (!list) return undefined;
  const cat = key === "active" ? "InProgress" : "Completed";
  const names = list.filter((x) => x.category === cat).map((x) => x.name);
  if (!names.length) return undefined;
  const pick = pickState(`workItems.states.${key}`, names);
  return { key: `workItems.states.${key}`, value: pick ?? names[0], confidence: names.length === 1 || pick ? "sure" : "guess", source: `states of ${wi.type} in ${wi.project}`, choices: names };
}

/**
 * The state to set, checked before anything is created.
 * Named in team.yaml (workItems.states): must exist for the work item type. Not named: the only state of the category
 * InProgress (active) or Completed (finished) of the type; more than one is a question for the user (exit 3,
 * "dpek team set ..."). When Azure DevOps does not answer, the default name is used as before.
 */
export async function resolveStoryState(ctx: Ctx, root: string, client: AdoClient, team: TeamConfig, wi: WorkItem, key: StateKey, states = processStates(client, wi)): Promise<string> {
  const { named, found } = await stateHint(ctx, root, team, wi, key, states);
  if (named) {
    const list = await states.read();
    if (!list) return named;
    const hit = list.find((x) => stateIs(x.name, named));
    if (!hit) {
      throw new DpekError(
        `workItems.states.${key} '${named}' in team.yaml does not exist for ${wi.type} (this project uses: ${list.map((x) => x.name).join(", ")}); nothing was created`,
      );
    }
    return hit.name;
  }
  if (!found) return storyStates(team)[key];
  if (found.confidence === "guess") throw missingSetting(`workItems.states.${key}`, found.choices ?? [String(found.value)]);
  return String(found.value);
}

/** True when the work item already is in one of the states of this kind (named, detected or a candidate): nothing to set. */
async function alreadyIn(ctx: Ctx, root: string, team: TeamConfig, wi: WorkItem, key: StateKey, states: ProcessStates): Promise<boolean> {
  if (stateIs(wi.state, storyStates(team)[key])) return true;
  const { named, found } = await stateHint(ctx, root, team, wi, key, states);
  const names = named ? [named] : [...(found?.choices ?? []), ...(found ? [String(found.value)] : [])];
  return names.some((n) => stateIs(wi.state, n));
}

/** A state the user chose for this start: the name as the process writes it, or a clear error with the states there are. */
async function checkedState(states: ProcessStates, wi: WorkItem, state: string): Promise<string> {
  const list = await states.read();
  if (!list) return state;
  const hit = list.find((x) => stateIs(x.name, state));
  if (!hit) throw new DpekError(`state '${state}' does not exist for ${wi.type} (this project uses: ${list.map((x) => x.name).join(", ")}); nothing was created`);
  return hit.name;
}

/**
 * The branch the user named for this start (--branch), checked before anything is made: a story branch with an allowed
 * prefix, never a protected one and never one that carries another story's number.
 */
function namedBranch(team: TeamConfig, id: number, name: string): string {
  // the name of the branch itself, as the prefix check reads it: "origin/feature/1-x" would make a local branch named so
  const b = name.trim().replace(/^refs\/(?:heads|remotes\/origin)\//, "").replace(/^origin\//, "");
  // only the prefixes a story branch can have: release/ is allowed for releases, but protected
  const usable = allowedPrefixes(team).filter((p) => !isNeverStoryBranch(team, `${p}${id}-x`));
  const prefixes = (usable.length ? usable : allowedPrefixes(team)).join(", ").replace(/, ([^,]*)$/, " or $1");
  if (isNeverStoryBranch(team, b)) throw new DpekError(`'${b}' is a protected branch, not a story branch: leave out --branch (the name then comes from the story's title) or name a branch that starts with ${prefixes}; nothing was created`);
  if (!hasAllowedPrefix(team, b)) throw new DpekError(`'${b}' does not start with ${prefixes}: name it ${allowedBranch(team, b)}; nothing was created`);
  const other = workItemFromBranch(b);
  if (other !== undefined && other !== id) throw new DpekError(`'${b}' carries story number ${other}, not ${id}: name it for story ${id}, or start story ${other}; nothing was created`);
  return b;
}

export interface StartOpts {
  id: number;
  repos?: string[];
  base?: string;
  root?: string;
  /** the branch name the user chose instead of the one made from the story's title */
  branch?: string;
  checkout?: boolean;
  noCheckout?: boolean;
  json?: boolean;
  /** Include implementation context from the same work item read. */
  context?: boolean;
  /** Compact context with local hints when implementing the story. */
  work?: boolean;
  /** the state the user picked for this start (the choice list after a needsSetting answer); must exist for the type */
  activeState?: string;
  /** the state of the work item is left as it is (a rule of the process refuses the change) */
  noState?: boolean;
}

/**
 * `s` without the full stops and white space it ends in. A loop, not `/[.\s]+$/`: that regex starts again at every dot or
 * space of a long run and scans it to its end, which takes quadratic time.
 */
export function withoutEndStops(s: string): string {
  let end = s.length;
  while (end > 0 && /[.\s]/.test(s[end - 1])) end--;
  return s.slice(0, end);
}

/**
 * A start that stops half-way says what it did before: the branch may be made, pushed and linked while the answer is an
 * error. The cause keeps its kind and exit code and gets the done steps in front; `partial` is what --json prints. Nothing
 * done yet: the cause as it is.
 */
function unfinished(e: unknown, o: { story: number; done: string[]; repos: Record<string, unknown>[]; next: string }): unknown {
  // a dry run did nothing: its "would" lines are no steps done
  if (trace.dryRun || !o.done.length || !(e instanceof Error)) return e;
  const cause = e.message;
  e.message = `${o.done.join("; ")}; not finished: ${withoutEndStops(cause)}; ${o.next}`;
  (e as { partial?: unknown }).partial = { story: o.story, repos: o.repos, done: o.done, error: cause };
  return e;
}

/** A matching remote tip lets us finish linking a previous push without
 * running branch setup again. Keep private commits on this branch local. */
function existingStoryWork(ctx: Ctx, root: string, team: TeamConfig, o: StartOpts): { branch: string; published?: string } | undefined {
  if (!trace.agent || !o.work || ctx.storyWorktree || o.repos?.length || o.root || o.branch !== undefined ||
      o.activeState || o.base || o.checkout || o.noCheckout) return;
  const ref = freshBranchRef(root);
  if (!ref) return;
  const branch = ref.slice("refs/heads/".length);
  if (workItemFromBranch(branch) !== o.id) return;
  if (isNeverStoryBranch(team, branch)) throw new DpekError(`'${branch}' is not a story branch; nothing was started`);
  const head = freshRefSha(root, ref);
  if (!head || freshRefSha(root, `refs/remotes/origin/${branch}`) !== head) return { branch };
  // A stale tracking ref can survive a remote deletion. Fetching with --prune
  // and calling ensureBranch would recreate that branch and push local work.
  const remote = gitRaw(root, ["ls-remote", "--refs", "origin", ref], {});
  return remote.status === 0 && remote.stdout === `${head}\t${ref}` ? { branch, published: head } : { branch };
}

export async function startStory(ctx: Ctx, o: StartOpts): Promise<string> {
  const { root, client: mainClient } = repoClient(ctx);
  const team = loadTeam(root);
  const named = o.branch !== undefined ? namedBranch(team, o.id, o.branch) : undefined;
  const resume = existingStoryWork(ctx, root, team, o);
  if (resume && !resume.published) {
    const local = resume.branch;
    const raw = await readWorkItem(mainClient, o.id);
    const wi = workItemOf(o.id, raw);
    if (!wi.title) throw new DpekError(`work item ${o.id} not found or has no title`);
    const repo = mainClient.remote.repo;
    const result = { repo, branch: local, resumed: true, created: false, pushed: false, linked: false, checkedOut: false };
    const { collectStoryContext, formatStoryContext, localWorkHints } = await import("./storyContext.js");
    const details = await collectStoryContext(ctx, raw, {
      id: o.id, root, client: mainClient, storyClient: itemClient(mainClient, wi), team, dirs: [{ name: repo, dir: root }],
    });
    const dry = trace.dryRun;
    if (!dry) details.context.work = localWorkHints(root, team, result);
    if (o.json) return JSON.stringify({
      story: o.id, title: wi.title, state: `state stays ${wi.state}`, readOnly: true, repos: [result], ...(dry ? { dryRun: true } : {}),
      context: { ...details.context, description: details.description, prLanguage: details.language },
    });
    return [`${repo}: ${dry ? "would resume" : "resuming"} local branch '${local}'. No push, link or state change.`,
      formatStoryContext(details, { branches: dry ? [] : [local] })].join("\n");
  }
  // while the work item and its state are read: every repository fetches (async git, at the same time) and each repository's
  // id is read. A fetch makes no branch, so a wrong or unclear state still stops before anything is created
  let repos: RepoDir[] = [];
  let noTargets: unknown;
  try {
    repos = targets(ctx, o.repos, root, team, o.root);
  } catch (e) {
    noTargets = e; // said after the work item, as before
  }
  const fetched = resume ? Promise.resolve() : fetchOrigins(repos.map((r) => r.dir), ctx.env);
  fetched.catch(() => undefined);
  const infos = repos.map((r) => {
    const p = repoInfo(clientForDir(ctx, r.dir));
    p.catch(() => undefined); // awaited in the loop below, where a failure stops the command as before
    return p;
  });
  const raw = o.context || o.work ? await readWorkItem(mainClient, o.id) : undefined;
  const wi = raw ? workItemOf(o.id, raw) : await getWorkItem(mainClient, o.id);
  // addArtifactLink updates the in-memory work item, including in a dry run.
  // Keep the original links for the read-only dry-run context.
  const originalRelations = raw ? [...(raw.relations ?? [])] : [];
  if (!wi.title) throw new DpekError(`work item ${o.id} not found or has no title`);
  // the state first: a wrong or unclear state must stop before a branch is created, pushed or linked
  const states = processStates(mainClient, wi);
  const needsState = !o.noState && !(await alreadyIn(ctx, root, team, wi, "active", states)) && !(await alreadyIn(ctx, root, team, wi, "finished", states));
  const active = needsState ? (o.activeState ? await checkedState(states, wi, o.activeState) : await resolveStoryState(ctx, root, mainClient, team, wi, "active", states)) : undefined;
  const single = !o.repos?.length;
  const lines: string[] = [];
  const results: Record<string, unknown>[] = [];
  // a dry run made nothing: every line of something done says "would", and the answer never says the story is started
  const dry = trace.dryRun;
  const act = (text: string) => lines.push(dry ? `would: ${text}` : text);

  if (noTargets) throw noTargets;
  await fetched;
  // the branches and the links on the one work item stay one after the other
  // one story, one branch name: the branch of the story's set on this PC, else the story branch the first repository has.
  // A second repository got a slug of its own before, so the set had two branch names and Azure DevOps linked the other one
  const fresh = storyBranchName(team, o.id, wi.title);
  const setBranch = await storySetBranch(ctx, o.id, !single);
  let shared = setBranch;
  // a repository without a target of its own starts from the target of the other repositories of the story
  const siblings = single ? [] : siblingTargets(repos, () => shared ?? fresh, team);
  for (const [i, r] of repos.entries()) {
    const got: string[] = []; // what this repository has so far: said also when a later step fails
    try {
      const client = clientForDir(ctx, r.dir);
      const branch = resume?.branch ?? named ?? storyBranchFor(findStoryBranchNames(r.dir, o.id, fresh), { shared, ofSet: !!setBranch, fresh });
      shared ??= branch;
      const base = await baseFor(r.dir, client, team, o.base, branch, siblings);
      const e = resume ? { created: false, pushed: false } :
        await ensureBranch(ctx, r.dir, branch, base, { baseOnly: !!o.work && !named });
      got.push(`${e.created ? "created" : "reused"} '${branch}' from ${base}${e.pushed ? ", pushed" : ""}`);
      const info = await infos[i];
      if (resume && (freshBranchRef(r.dir) !== `refs/heads/${branch}` || freshRefSha(r.dir, "HEAD") !== resume.published)) {
        throw new DpekError("the checkout changed while confirming the previous push; check git status before linking the story");
      }
      const linked = await addArtifactLink(mainClient, wi, branchArtifact(info, branch), "Branch");
      got.push(linked ? "linked to the story" : "already linked");
      // the branch you start a story on is its star in this repository (story-worktrees.json, shared with the extensions)
      if (!dry) markStarted(r.dir, o.id, branch);
      let checkedOut = false;
      if ((o.checkout ?? (single && !o.noCheckout)) && currentBranch(r.dir) !== branch) {
        if (hasTrackedChanges(r.dir)) lines.push(`${r.name}: kept branch '${currentBranch(r.dir)}' checked out (uncommitted changes)`);
        else {
          mustGit(r.dir, ["switch", branch]);
          checkedOut = true;
          got.push("checked out");
        }
      }
      results.push({ repo: r.name, branch, base, created: e.created, pushed: e.pushed, linked, checkedOut });
      act(`${r.name}: ${got.join(", ")}`);
    } catch (e) {
      if (got.length) act(`${r.name}: ${got.join(", ")}`);
      throw unfinished(e, { story: o.id, done: lines, repos: results, next: `the steps before "not finished" are done; run the same command again, it goes on where it stopped` });
    }
  }

  // the other commands find a story's branch by the number in its name
  if (named && workItemFromBranch(named) === undefined) lines.push(`note: '${named}' has no story number in its name: dpek story finish and a later start do not find it by name, pass --branch ${named} again`);

  let stateText = `state stays ${wi.state}${o.noState ? " (--no-state)" : ""}`;
  const moves = !!active && !stateIs(wi.state, active);
  if (moves) {
    try {
      await setWorkItemState(mainClient, o.id, active);
    } catch (e) {
      throw unfinished(e, { story: o.id, done: lines, repos: results, next: `the branch is ready, only the state of story ${o.id} was not set: change what the message names and run the same command again, or run it with --no-state` });
    }
    stateText = `state ${wi.state} -> ${active}`;
    // not named in team.yaml: say where it came from and how to choose another
    if (!o.activeState && !(team.workItems as { states?: { active?: string } } | undefined)?.states?.active) stateText += ` (the active state of the process; to choose another: dpek team set workItems.states.active "<state>")`;
  }
  (moves ? act : (t: string) => lines.push(t))(`story ${o.id} '${wi.title}': ${stateText}`);
  // Without --context or --work a start stops at the branch, link and state.
  if (!o.json && !dry && !o.work) lines.push(o.context ? `Done: story ${o.id} is started.` :
    `Done: story ${o.id} is started. Start only? Stop here. Implementing is a separate request (the user says "pak story ${o.id} op" or "story ${o.id} doen"). Already asked? Read dpek story context --id ${o.id} and implement locally.`);
  let extra: Record<string, unknown> = {};
  if (raw) {
    // The branch, link and state operations have succeeded. Context is a read
    // of their result and must not turn a successful start into a failed one
    // (or make a caller retry its writes).
    try {
      const { collectStoryContext, formatStoryContext, localWorkHints } = await import("./storyContext.js");
      const details = await collectStoryContext(ctx, {
        ...raw,
        fields: { ...raw.fields, "System.State": !dry && moves && active ? active : wi.state },
        relations: dry ? originalRelations : wi.relations,
      }, { id: o.id, root, client: mainClient, storyClient: itemClient(mainClient, wi), team, dirs: repos,
        // Already resolved before linking each branch, in the same order as repos.
        repoInfos: repos.length > 1 ? await Promise.all(infos) : undefined });
      if (o.work && !dry) details.context.work = localWorkHints(root, team, single ? results[0] : undefined);
      extra = { context: { ...details.context, description: details.description, prLanguage: details.language } };
      if (!o.json) lines.push("", dry ? "Current story context (read-only):" : "Implementation context:", formatStoryContext(details, { branches: dry ? [] : results.map((r) => String(r.branch)) }));
    } catch (e) {
      const error = (e instanceof Error ? e.message : String(e)).split("\n")[0];
      const hint = `story context could not be collected: ${error}; read it with: dpek story context --id ${o.id}`;
      extra = { contextError: hint };
      if (!o.json) lines.push(hint);
    }
  }
  return o.json ? JSON.stringify({ story: o.id, title: wi.title, state: stateText, repos: results, ...(dry ? { dryRun: true } : {}), ...extra }) : lines.join("\n");
}

/**
 * The branch of a story in one repository, so that every repository of the story has the same name: the shared name (the set's
 * branch, else the branch of the repository before it) when this repository has it or has no story branch yet; a repository
 * that has its own story branch keeps it, unless the story has a set (a set has one branch name).
 * @example storyBranchFor([], { shared: "feature/7-x", ofSet: false, fresh: "feature/7-a-long-title" }) // "feature/7-x"
 */
export function storyBranchFor(existing: string[], o: { shared?: string; ofSet: boolean; fresh: string }): string {
  if (o.shared && (existing.includes(o.shared) || o.ofSet || !existing.length)) return o.shared;
  return existing[0] ?? o.fresh;
}

/** The branch of the story's set: the set this runs in, else (with `scan`) the story's set on this PC. undefined: no set. */
async function storySetBranch(ctx: Ctx, id: number, scan: boolean): Promise<string | undefined> {
  const here = findSet(ctx.cwd, ctx.env);
  if (here?.story === id && here.branch) return here.branch;
  if (!scan) return undefined;
  try {
    return (await import("./storyBranches.js")).storySetOnThisPc(ctx, id)?.branch || undefined;
  } catch {
    return undefined; // the scan is a convenience: the first repository's branch names the story then
  }
}

/**
 * Is there such a branch: here, or on origin as this clone last saw it. `askOrigin`: when neither is known origin is asked
 * once (a branch pushed since the last fetch); only its clear "no" counts, an origin that does not answer does not.
 */
export function branchExists(dir: string, branch: string, askOrigin = false): boolean {
  if (refSha(dir, `refs/heads/${branch}`) || refSha(dir, `refs/remotes/origin/${branch}`)) return true;
  if (!askOrigin) return false;
  const r = gitRaw(dir, ["ls-remote", "--heads", "origin", `refs/heads/${branch}`]);
  return r.status !== 0 || r.stdout.trim() !== "";
}

/**
 * Before a branch is linked to a story: never the protected branch the checkout happens to be on (`named` false: no --branch
 * was given), and never a name that exists nowhere (a dead link in the story). Throws with what to do; nothing is linked.
 */
export function checkLinkable(dir: string, team: TeamConfig, branch: string, o: { named: boolean; story: number }): void {
  if (!o.named && isNeverStoryBranch(team, branch)) throw new DpekError(`'${branch}' is not a story branch: switch to the story branch or pass --branch <name>; nothing was linked`);
  if (!branchExists(dir, branch, true)) throw new DpekError(`branch '${branch}' does not exist here or on origin: check the name (dpek story branches --id ${o.story} lists the branches of the story); nothing was linked`);
}

export interface LinkOpts {
  id: number;
  branch?: string;
  json?: boolean;
}

export async function linkStory(ctx: Ctx, o: LinkOpts): Promise<string> {
  const { root, client } = repoClient(ctx);
  const branch = o.branch ?? currentBranch(root);
  checkLinkable(root, loadTeam(root), branch, { named: !!o.branch, story: o.id });
  const wi = await getWorkItem(client, o.id);
  const info = await repoInfo(client);
  const out: string[] = [];
  // a dry run links nothing: a new link is a "would" line
  const dry = trace.dryRun;
  const would = (text: string) => (dry ? `would: ${text}` : text);
  out.push((await addArtifactLink(client, wi, branchArtifact(info, branch), "Branch")) ? would(`branch '${branch}' linked to story ${o.id}`) : `branch '${branch}' was already linked to story ${o.id}`);
  const pr = await findActivePr(client, branch).catch((e) => {
    if (!(e instanceof PrSelectionError)) throw e;
    out.push(`PR link skipped (${e.problem}). To link a specific PR, use dpek pr workitems add --pr <number> --work-item ${o.id}`);
    return undefined;
  });
  if (pr) {
    out.push((await addArtifactLink(client, wi, prArtifact(info, pr.pullRequestId), "Pull Request")) ? would(`PR !${pr.pullRequestId} linked`) : `PR !${pr.pullRequestId} was already linked`);
  }
  return o.json ? JSON.stringify({ story: o.id, branch, pr: pr?.pullRequestId, messages: out, ...(dry ? { dryRun: true } : {}) }) : out.join("\n");
}

export interface FinishOpts {
  id: number;
  repos?: string[];
  root?: string;
  dryRun?: boolean;
  noState?: boolean;
  json?: boolean;
}

async function completedPr(client: AdoClient, branch: string): Promise<PullRequest | undefined> {
  const prs = await client.list<PullRequest & { closedDate?: string }>(`${client.repoPath()}/pullrequests`, {
    "searchCriteria.sourceRefName": branchRef(branch),
    "searchCriteria.status": "completed",
  });
  return prs.sort((a, b) => String(b.closedDate ?? "").localeCompare(String(a.closedDate ?? "")))[0];
}

/** Merged = the local/remote tip is contained in the PR's final source commit or in the target branch. */
function containedIn(dir: string, tip: string, mergedSha: string | undefined, base: string): boolean {
  if (!tip) return true;
  if (mergedSha && refSha(dir, mergedSha) && isAncestor(dir, tip, mergedSha)) return true;
  const b = refSha(dir, `refs/remotes/origin/${base}`) ? `origin/${base}` : base;
  return refSha(dir, b) !== "" && isAncestor(dir, tip, b);
}

export async function finishStory(ctx: Ctx, o: FinishOpts): Promise<string> {
  const { root, client: mainClient } = repoClient(ctx);
  const team = loadTeam(root);
  const wi = await getWorkItem(mainClient, o.id);
  const states = processStates(mainClient, wi);
  const done = await alreadyIn(ctx, root, team, wi, "finished", states);
  // resolved before any branch is deleted, so an unclear state stops the run while nothing has changed yet
  const finished = done || o.noState ? wi.state : await resolveStoryState(ctx, root, mainClient, team, wi, "finished", states);
  const lines: string[] = [];
  let allMerged = true;
  let anyBranch = false;
  const dry = !!o.dryRun;
  const act = (text: string) => lines.push(dry ? `would: ${text}` : text);

  const repos = targets(ctx, o.repos, root, team, o.root);
  // all repositories fetch at the same time; the rest (branches, links on the one work item) stays one after the other
  await fetchOrigins(repos.map((r) => r.dir), ctx.env);
  for (const r of repos) {
    const client = clientForDir(ctx, r.dir);
    const repoBase = await baseFor(r.dir, client, team);
    const names = findStoryBranchNames(r.dir, o.id).filter((n) => !isNeverStoryBranch(team, n));
    if (!names.length) {
      lines.push(`${r.name}: no branch for story ${o.id}`);
      continue;
    }
    for (const branch of names) {
      // where this branch went: its branches.targets rule, else the repository's target
      const base = branchTargetFor(team, branch)?.target ?? repoBase;
      anyBranch = true;
      const tag = `${r.name}/${branch}`;
      let active: PullRequest | undefined;
      try {
        active = await findActivePr(client, branch);
      } catch (e) {
        if (!(e instanceof PrSelectionError)) throw e;
        allMerged = false;
        lines.push(`${tag}: kept, ${e.problem}`);
        continue;
      }
      if (active) {
        allMerged = false;
        lines.push(`${tag}: kept, PR !${active.pullRequestId} is still active`);
        continue;
      }
      const pr = await completedPr(client, branch);
      if (!pr) {
        allMerged = false;
        lines.push(`${tag}: kept, no completed pull request (not merged)`);
        continue;
      }
      const mergedSha = pr.lastMergeSourceCommit?.commitId;
      const localTip = refSha(r.dir, `refs/heads/${branch}`);
      const remoteTip = refSha(r.dir, `refs/remotes/origin/${branch}`);
      if (localTip && !containedIn(r.dir, localTip, mergedSha, base)) {
        allMerged = false;
        lines.push(`${tag}: kept, local commits are not in the merged PR !${pr.pullRequestId}`);
        continue;
      }
      if (remoteTip && !containedIn(r.dir, remoteTip, mergedSha, base)) {
        allMerged = false;
        lines.push(`${tag}: kept, the remote branch has commits that are not in the merged PR !${pr.pullRequestId}`);
        continue;
      }

      // worktrees on this branch: remove only when clean and pushed
      let blocked = false;
      for (const w of listWorktrees(r.dir)) {
        if (w.main || w.branch !== branch) continue;
        if (isDirty(w.path)) {
          blocked = true;
          lines.push(`${tag}: worktree ${w.path} kept, it has uncommitted changes`);
        } else if (unpushedCount(w.path) > 0) {
          blocked = true;
          lines.push(`${tag}: worktree ${w.path} kept, it has unpushed commits`);
        } else {
          act(`removed worktree ${w.path}`);
          if (!dry) mustGit(r.dir, ["worktree", "remove", w.path]);
        }
      }
      if (blocked) {
        allMerged = false;
        continue;
      }

      if (localTip) {
        const cur = tryGit(r.dir, ["rev-parse", "--abbrev-ref", "HEAD"]).out.trim();
        if (cur === branch) {
          if (isDirty(r.dir)) {
            allMerged = false;
            lines.push(`${tag}: kept checked out, uncommitted changes`);
            continue;
          }
          act(`switched ${r.name} to ${base}`);
          if (!dry) {
            if (refSha(r.dir, `refs/heads/${base}`)) {
              mustGit(r.dir, ["switch", base]);
              tryGit(r.dir, ["merge", "--ff-only", `origin/${base}`]);
            } else mustGit(r.dir, ["switch", "-c", base, `origin/${base}`]);
          }
        }
        act(`deleted local branch ${branch}`);
        if (!dry) mustGit(r.dir, ["branch", "-D", branch]);
      }
      if (remoteTip) {
        act(`deleted remote branch ${branch}`);
        if (!dry) mustGit(r.dir, ["push", "origin", "--delete", branch]);
      }
      if (!localTip && !remoteTip) lines.push(`${tag}: nothing to delete`);
      lines.push(`${tag}: merged by PR !${pr.pullRequestId}`);
    }
  }

  if (anyBranch && allMerged && !o.noState) {
    if (done) lines.push(`story ${o.id}: already ${wi.state}`);
    else {
      act(`story ${o.id} state ${wi.state} -> ${finished}`);
      if (!dry) await setWorkItemState(mainClient, o.id, finished);
    }
  } else if (anyBranch) lines.push(`story ${o.id}: state not changed (not everything is merged)`);
  return o.json ? JSON.stringify({ story: o.id, dryRun: dry, lines }) : lines.join("\n");
}

export type { WorkItem };
export { samePath };

function markStarted(dir: string, storyId: number, branch: string): void {
  try {
    const file = storyWorktreesFileFor(dir);
    if (file) updateStoryWorktrees(file, (d) => linkBranch(d, { storyId, branch, current: true }, Date.now()));
  } catch {
    /* a newer or broken file is reported by `dpek story branches`; starting the story goes on */
  }
}
