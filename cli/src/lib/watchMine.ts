import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "./proc.js";
import { basename, join } from "node:path";
import type { AdoClient, AdoRemote } from "./ado.js";
import { configHome } from "./configHome.js";
import { dpekDir, ensureDir } from "./dpekDir.js";
import { repoClient, repoClientAt, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { deliver, type ToastItem } from "./notifyPolicy.js";
import { actUrl, detectClient, storeEvent, takeDueLater, toastOf, type AgentAsk, type OpenEvent, type Verb } from "./open.js";
import { psQuote, tagOf } from "./toast.js";
import { parseDuration } from "./pipeline.js";
import { loadTeam } from "./team.js";
import { clientForRepo } from "./crossRepo.js";
import { prLanguage } from "./language.js";
import { isNeverStoryBranch } from "./workitems.js";
import { backoffRounds, beatSpec, cloneWatches, isAlive, isLive, logEvent, noteClone, osClearToast, osNotify, readSpecs, removeOwnSpec, spawnDetached, watchTimes, writeSpec, type Notifier, type Spawner, type ToastClearer, type WatchSpec } from "./watch.js";

/**
 * `dpek watch --mine`: one poller over every active pull request where the signed-in user is author or reviewer,
 * plus work-item comments that mention them. It raises an event (log line, stored event, optional toast) for
 * everything that needs a reaction, once per event id.
 */
export const MINE_ID = "mine";

export type MineKind = "thread" | "mention" | "workitem-mention" | "review" | "vote" | "policy" | "pr" | "build" | "ready" | "agent";

export interface MineEvent {
  /** Stable id: the same thing is never reported twice. */
  id: string;
  kind: MineKind;
  message: string;
  /** First message of the chat the toast button opens (default: the message and "ga verder"). */
  prompt?: string;
  /** Toast button label (default Open). */
  label?: string;
  /** Agent the chat starts with. */
  agent?: string;
  /** Needs a reaction from me. Default by kind: mention, workitem-mention, review and my red build do; a plain comment does not. */
  needed?: boolean;
  /** The web page of its pull request (Open PR; pr requeue's --pr). */
  prUrl?: string;
  /** A pipeline run (Herstart, Logs). */
  run?: { id: number; url?: string };
  /** The "where" line of the toast: repository, branch or story. */
  where?: string;
  /** The thing it is about (a PR, a run, a chat): one toast per thing, a new state replaces the old one. */
  thing?: string;
  /** An agent that waits: its folder and chat, and the question when the toast may answer it. */
  folder?: string;
  session?: string;
  ask?: AgentAsk;
}

const NEEDED_KINDS: MineKind[] = ["mention", "workitem-mention", "review", "build", "policy", "ready", "agent"];
export const isNeeded = (e: MineEvent): boolean => e.needed ?? NEEDED_KINDS.includes(e.kind);
const WHAT: Partial<Record<MineKind, string>> = { thread: "comment", mention: "vermelding", review: "review gevraagd", vote: "stem", policy: "policy", pr: "PR gesloten", build: "build rood", "workitem-mention": "vermelding", ready: "klaar", agent: "agent wacht" };

/** The kind of the toast: a thread event that needs me is a reply to my comment. */
const toastKind = (e: MineEvent): string => (e.kind === "thread" && isNeeded(e) ? "reply" : e.kind);

/** The toast buttons an event may have besides open, quiet and later (open.ts VERBS). */
function verbsOf(e: MineEvent): Verb[] {
  const base: Verb[] = ["open", "quiet", "later"];
  if (e.kind === "build" && e.run) return [...base, "logs", "rerun"];
  if (e.kind === "policy" && e.prUrl) return [...base, "requeue"];
  if (e.kind === "agent" && e.ask) return [...base, ...e.ask.choices.slice(0, 5).map((_, i) => `answer${i + 1}` as Verb)];
  return base;
}

export interface MineState {
  version: 1;
  /** event id -> epoch ms when it was reported (or silently recorded by the first look) */
  seen: Record<string, number>;
  /** my active PRs, "<repoId>/<prId>" -> status, to notice completed/abandoned */
  prs: Record<string, string>;
  started: number;
}

export interface Me {
  id: string;
  name: string;
}

const VOTE_NAME: Record<number, string> = { 10: "approved", 5: "approved with suggestions", [-5]: "is waiting for you (waiting for the author)", [-10]: "rejected" };
const PREVIEW = { "api-version": "7.1-preview.1" };
const KEEP_MS = 30 * 24 * 3_600_000;
const MAX_WORK_ITEMS = 25;
/** One look is dozens of requests: never more often than this. */
const MINE_FLOOR_MS = 60_000;

// ---- state -------------------------------------------------------------------------------------

export const stateFile = (root: string) => join(dpekDir(root, "watch-state"), `${MINE_ID}.json`);

export function readState(root: string): MineState | undefined {
  const f = stateFile(root);
  if (!existsSync(f)) return undefined;
  try {
    const s = JSON.parse(readFileSync(f, "utf8")) as MineState;
    return s.version === 1 ? s : undefined;
  } catch {
    return undefined;
  }
}

export function writeState(root: string, s: MineState): void {
  ensureDir(dpekDir(root, "watch-state"));
  writeFileSync(stateFile(root), JSON.stringify(s), "utf8");
}

// ---- Azure DevOps shapes (only what is used) ---------------------------------------------------------

interface Identity {
  id?: string;
  displayName?: string;
}
interface RawPr {
  pullRequestId: number;
  title: string;
  /** the list gives its first 400 characters: enough to see the TL;DR on top */
  description?: string;
  status: string;
  isDraft?: boolean;
  createdBy?: Identity;
  reviewers?: (Identity & { vote?: number })[];
  repository?: { id: string; name: string; project?: { id: string } };
}
interface RawComment {
  id: number;
  content?: string;
  commentType?: string;
  isDeleted?: boolean;
  author?: Identity;
}
interface RawThread {
  id: number;
  status?: string;
  isDeleted?: boolean;
  comments?: RawComment[];
}
interface RawEvaluation {
  evaluationId: string;
  status: string;
  completedDate?: string;
  configuration?: { isEnabled?: boolean; isBlocking?: boolean; type?: { displayName?: string }; settings?: { displayName?: string } };
}

const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const clip = (t: string | undefined, n = 80) => {
  const s = (t ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

export async function whoAmI(client: AdoClient): Promise<Me> {
  const r = await client.getOrg<{ authenticatedUser?: { id?: string; providerDisplayName?: string; customDisplayName?: string } }>("connectionData");
  const u = r.authenticatedUser;
  if (!u?.id) throw new DpekError("could not find who you are in Azure DevOps (sign in with 'az login' or set DPEK_ADO_PAT)");
  return { id: u.id, name: u.customDisplayName || u.providerDisplayName || "" };
}

/** Does this text (PR comment `@<guid>`, work item HTML mention, or `@Name`) mention me? */
export function mentionsMe(text: string | undefined, me: Me): boolean {
  if (!text) return false;
  const t = text.toLowerCase();
  if (t.includes(me.id.toLowerCase())) return true;
  return !!me.name && t.includes(`@${me.name.toLowerCase()}`);
}

// ---- one poll ----------------------------------------------------------------------------------------

interface RawBuild {
  id: number;
  buildNumber?: string;
  sourceBranch?: string;
  result?: string;
  finishTime?: string;
  definition?: { name?: string };
  repository?: { name?: string };
  _links?: { web?: { href?: string } };
}

/** My own builds that failed on a feature branch (never a protected one): the toast offers /fix <run url>. */
export async function buildEvents(client: AdoClient, me: Me, protect: (branch: string) => boolean = (b) => isNeverStoryBranch({}, b)): Promise<MineEvent[]> {
  const r = await client.get<{ value?: RawBuild[] }>("build/builds", { requestedFor: me.id, statusFilter: "completed", resultFilter: "failed", queryOrder: "finishTimeDescending", $top: 10 });
  const out: MineEvent[] = [];
  for (const b of r.value ?? []) {
    const branch = (b.sourceBranch ?? "").replace("refs/heads/", "");
    if (!branch || b.sourceBranch?.startsWith("refs/pull/") || protect(branch)) continue;
    const url = b._links?.web?.href ?? `${client.remote.orgUrl}/${encodeURIComponent(client.remote.project)}/_build/results?buildId=${b.id}`;
    out.push({
      id: `build:${b.id}`,
      kind: "build",
      message: `Build ${b.definition?.name ?? ""} #${b.buildNumber ?? b.id} failed on your branch ${branch}`.replace("Build  ", "Build "),
      prompt: `/fix ${url}`,
      label: "Fix",
      agent: "dpek",
      run: { id: b.id, url },
      where: `${b.repository?.name ? `${b.repository.name} · ` : ""}${branch}`,
      thing: `run:${b.definition?.name ?? b.id}:${branch}`,
    });
  }
  return out;
}

export interface PollOpts {
  /** One of my own pull requests with the policy evaluations this look read: its TL;DR follows them (tldrOfMine). Never throws. */
  onPolicies?: (pr: RawPr, raw: RawEvaluation[]) => Promise<void>;
  /** Branch is protected (default: team.yaml branches.protected plus main, master, develop, staging, release/*). */
  protect?: (branch: string) => boolean;
  /** Only these repositories (names, from team.yaml); empty = every repository of the project. */
  repos?: string[];
}

interface Found {
  pr: RawPr;
  mine: boolean;
  reviewer: boolean;
}

async function myPrs(client: AdoClient, me: Me, repos: string[]): Promise<Found[]> {
  const q = { "searchCriteria.status": "active" };
  const [created, reviewing] = await Promise.all([
    client.list<RawPr>("git/pullrequests", { ...q, "searchCriteria.creatorId": me.id }),
    client.list<RawPr>("git/pullrequests", { ...q, "searchCriteria.reviewerId": me.id }),
  ]);
  const byKey = new Map<string, Found>();
  const add = (pr: RawPr, mine: boolean, reviewer: boolean) => {
    if (repos.length && !repos.some((r) => same(r, pr.repository?.name))) return;
    const key = `${pr.repository?.id}/${pr.pullRequestId}`;
    const cur = byKey.get(key);
    byKey.set(key, { pr, mine: (cur?.mine ?? false) || mine, reviewer: (cur?.reviewer ?? false) || reviewer });
  };
  for (const pr of created) add(pr, true, false);
  for (const pr of reviewing) add(pr, same(pr.createdBy?.id, me.id), true);
  return [...byKey.values()];
}

const prLabel = (pr: RawPr) => `!${pr.pullRequestId} "${clip(pr.title, 50)}" (${pr.repository?.name ?? "?"})`;

/** The web page of a pull request, from the organisation of the client and the repository's name (never from a link). */
export const prWebUrl = (client: AdoClient, pr: Pick<RawPr, "pullRequestId" | "repository">): string | undefined =>
  pr.repository?.name ? `${client.remote.orgUrl}/${encodeURIComponent(client.remote.project)}/_git/${encodeURIComponent(pr.repository.name)}/pullrequest/${pr.pullRequestId}` : undefined;

/** An event of a pull request gets its web page, its repository as "where", and the PR as the thing its toast replaces. */
function onPr(client: AdoClient, pr: RawPr, e: MineEvent): MineEvent {
  const prUrl = prWebUrl(client, pr);
  return { ...e, ...(prUrl ? { prUrl } : {}), where: `${pr.repository?.name ?? "?"} · !${pr.pullRequestId}`, thing: `pr:${pr.repository?.id}/${pr.pullRequestId}`, ...(e.kind === "review" && prUrl ? { prompt: `/explain ${prUrl}` } : {}) };
}

async function threadEvents(client: AdoClient, me: Me, f: Found): Promise<MineEvent[]> {
  const { pr } = f;
  const repo = pr.repository!.id;
  const threads = await client.list<RawThread>(`git/repositories/${repo}/pullRequests/${pr.pullRequestId}/threads`);
  const out: MineEvent[] = [];
  for (const t of threads) {
    if (t.isDeleted) continue;
    const comments = (t.comments ?? []).filter((c) => !c.isDeleted && (c.commentType ?? "text") !== "system");
    if (!comments.length) continue;
    const base = `${repo}:${pr.pullRequestId}:${t.id}`;
    let mentioned = false;
    for (const c of comments) {
      if (same(c.author?.id, me.id) || !mentionsMe(c.content, me)) continue;
      mentioned = mentioned || c.id === comments[comments.length - 1].id;
      out.push({ id: `mention:${base}:${c.id}`, kind: "mention", message: `${c.author?.displayName ?? "Someone"} mentioned you on PR ${prLabel(pr)}: ${clip(c.content)}` });
    }
    const last = comments[comments.length - 1];
    if (same(last.author?.id, me.id) || mentioned) continue;
    const open = !t.status || t.status === "active" || t.status === "pending";
    const iTookPart = comments.some((c) => same(c.author?.id, me.id));
    if (!open || !(f.mine || iTookPart)) continue;
    const verb = iTookPart && comments.length > 1 ? "replied to your comment" : "commented";
    out.push({ id: `thread:${base}:${last.id}`, kind: "thread", needed: verb === "replied to your comment", message: `${last.author?.displayName ?? "Someone"} ${verb} on PR ${prLabel(pr)}: ${clip(last.content)}` });
  }
  return out;
}

async function policyEvents(client: AdoClient, f: Found, seen?: PollOpts["onPolicies"]): Promise<MineEvent[]> {
  const { pr } = f;
  const project = pr.repository?.project?.id;
  if (!project) return [];
  const raw = await client.list<RawEvaluation>("policy/evaluations", { artifactId: `vstfs:///CodeReview/CodeReviewId/${project}/${pr.pullRequestId}`, ...PREVIEW });
  await seen?.(pr, raw);
  const out: MineEvent[] = [];
  for (const e of raw) {
    if (e.configuration?.isEnabled === false || (e.status !== "rejected" && e.status !== "broken")) continue;
    const type = e.configuration?.type?.displayName ?? "Policy";
    const extra = e.configuration?.settings?.displayName;
    const name = extra && extra !== type ? `${type} (${extra})` : type;
    out.push({ id: `policy:${pr.repository!.id}:${pr.pullRequestId}:${e.evaluationId}:${e.completedDate ?? e.status}`, kind: "policy", message: `${name} ${e.status === "broken" ? "is broken" : "failed"} on your PR ${prLabel(pr)}` });
  }
  // green and approved: every blocking policy passed and a reviewer approved, nobody waits or rejects (once per PR)
  const blocking = raw.filter((e) => e.configuration?.isEnabled !== false && e.configuration?.isBlocking !== false);
  const votes = (pr.reviewers ?? []).map((r) => r.vote ?? 0);
  if (blocking.length && blocking.every((e) => e.status === "approved") && votes.some((v) => v >= 5) && !votes.some((v) => v < 0)) {
    out.push({ id: `ready:${pr.repository!.id}:${pr.pullRequestId}`, kind: "ready", message: `Your PR ${prLabel(pr)} is green and approved` });
  }
  return out;
}

function prLevelEvents(me: Me, f: Found): MineEvent[] {
  const { pr } = f;
  const out: MineEvent[] = [];
  const repo = pr.repository!.id;
  const mineReviewer = (pr.reviewers ?? []).find((r) => same(r.id, me.id));
  if (!f.mine && mineReviewer && (mineReviewer.vote ?? 0) === 0) {
    // "Leg uit": the chat explains the pull request (/explain); a vote is never given from a toast
    out.push({ id: `review:${repo}:${pr.pullRequestId}`, kind: "review", message: `${pr.createdBy?.displayName ?? "Someone"} requested your review on PR ${prLabel(pr)}`, label: "Leg uit", agent: "dpek" });
  }
  if (f.mine) {
    for (const r of pr.reviewers ?? []) {
      const v = r.vote ?? 0;
      if (!v || same(r.id, me.id)) continue;
      out.push({ id: `vote:${repo}:${pr.pullRequestId}:${r.id}:${v}`, kind: "vote", message: `${r.displayName ?? "A reviewer"} ${VOTE_NAME[v] ?? `voted ${v}`} on your PR ${prLabel(pr)}` });
    }
  }
  return out;
}

async function workItemEvents(client: AdoClient, me: Me): Promise<MineEvent[]> {
  const wiql = await client.post<{ workItems?: { id: number }[] }>("wit/wiql", {
    query:
      "SELECT [System.Id] FROM WorkItems WHERE ([System.AssignedTo] = @Me OR [System.CreatedBy] = @Me) AND [System.ChangedDate] >= @Today - 14 ORDER BY [System.ChangedDate] DESC",
  });
  const out: MineEvent[] = [];
  for (const w of (wiql.workItems ?? []).slice(0, MAX_WORK_ITEMS)) {
    const r = await client.get<{ comments?: { id: number; text?: string; createdBy?: Identity }[] }>(`wit/workItems/${w.id}/comments`, { "api-version": "7.1-preview.4", $top: 50 });
    for (const c of r.comments ?? []) {
      if (same(c.createdBy?.id, me.id) || !mentionsMe(c.text, me)) continue;
      out.push({ id: `wimention:${w.id}:${c.id}`, kind: "workitem-mention", message: `${c.createdBy?.displayName ?? "Someone"} mentioned you on work item ${w.id}: ${clip(c.text)}`, where: `work item ${w.id}`, thing: `wi:${w.id}` });
    }
  }
  return out;
}

/**
 * One look at everything. Returns every event currently true (not yet filtered by what was seen) and the new map of
 * my active PRs. Events about PRs that are no longer active come from `state.prs`.
 */
export async function pollMine(client: AdoClient, me: Me, state: MineState, o: PollOpts = {}): Promise<{ events: MineEvent[]; prs: Record<string, string> }> {
  const found = await myPrs(client, me, o.repos ?? []);
  const events: MineEvent[] = [];
  const prs: Record<string, string> = {};
  for (const f of found) {
    const key = `${f.pr.repository!.id}/${f.pr.pullRequestId}`;
    if (f.mine) prs[key] = "active";
    const of: MineEvent[] = [...prLevelEvents(me, f), ...(await threadEvents(client, me, f)), ...(f.mine ? await policyEvents(client, f, o.onPolicies) : [])];
    events.push(...of.map((e) => onPr(client, f.pr, e)));
  }
  // my PRs that were active last time and are not any more: completed or abandoned
  for (const key of Object.keys(state.prs)) {
    if (prs[key]) continue;
    const [repo, id] = key.split("/");
    try {
      const pr = await client.get<RawPr>(`git/repositories/${repo}/pullrequests/${id}`);
      if (pr.status && pr.status !== "active") events.push({ id: `pr:${key}:${pr.status}`, kind: "pr", message: `Your PR ${prLabel(pr)} is now ${pr.status}` });
      else prs[key] = "active";
    } catch {
      prs[key] = "active"; // cannot tell now: ask again next time
    }
  }
  events.push(...(await workItemEvents(client, me)));
  try {
    events.push(...(await buildEvents(client, me, o.protect)));
  } catch {
    /* no build access: the other events still count */
  }
  return { events, prs };
}

// ---- agents that wait (the opencode 2.0 plugin's status files) ------------------------------------------

/** A status file older than this is a chat the user left: no toast for its question any more. */
const AGENT_FRESH_MS = 12 * 3_600_000;

interface AgentStatusFile {
  directory?: string;
  session?: string;
  state?: string;
  waitingFor?: string;
  question?: { text?: string; kind?: string; choices?: { label?: string }[] };
  updatedAt?: string;
}

/**
 * Every chat that waits for the user now, once per question (`<config home>/sessions/<key>.agent.json`, written by the
 * opencode plugin; local files only). A question with choices can be answered from the toast; an approval or a free answer
 * only opens the chat.
 */
export function agentEvents(env: NodeJS.ProcessEnv, now: number): MineEvent[] {
  const dir = join(configHome(env), "sessions");
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".agent.json"));
  } catch {
    return [];
  }
  const out: MineEvent[] = [];
  for (const n of names) {
    let st: AgentStatusFile;
    try {
      st = JSON.parse(readFileSync(join(dir, n), "utf8").replace(/^\uFEFF/, "")) as AgentStatusFile;
    } catch {
      continue;
    }
    const text = st.question?.text?.trim();
    if (st.state !== "waiting" || !st.session || !st.directory || !text) continue;
    const at = Date.parse(st.updatedAt ?? "");
    if (!Number.isFinite(at) || now - at > AGENT_FRESH_MS) continue;
    const approval = st.waitingFor === "approval" || st.question?.kind === "permission";
    const choices = (st.question?.choices ?? []).map((c) => clip(c.label, 40)).filter(Boolean);
    // only a question of the agent: an approval of a permission is never given from a toast
    const answerable = !approval && st.waitingFor === "input" && (st.question?.kind ?? "question") === "question" && choices.length > 0;
    out.push({
      id: `agent:${st.session}:${tagOf(text)}`,
      kind: "agent",
      message: approval ? `Wacht op goedkeuring: ${clip(text, 120)}` : clip(text, 140),
      prompt: "",
      label: "Open chat",
      where: basename(st.directory.replace(/[\\/]+$/, "")),
      thing: `session:${st.session}`,
      folder: st.directory,
      session: st.session,
      ...(answerable ? { ask: { folder: st.directory, session: st.session, text, choices: choices.slice(0, 5) } } : {}),
    });
  }
  return out;
}

/**
 * The agent waits that are over: a seen `agent:<session>:<question>` that the status files no longer show. Their ids leave
 * `seen` (the same question asked again later in that chat is a new wait and toasts again), and the sessions of them that wait
 * for nothing now are returned: their toast must go (an answer typed in the chat, or a chat that ended).
 */
export function endAgentWaits(state: MineState, waiting: MineEvent[]): string[] {
  const now = new Set(waiting.map((e) => e.id));
  const still = new Set(waiting.map((e) => e.session));
  const done = new Set<string>();
  for (const id of Object.keys(state.seen)) {
    if (!id.startsWith("agent:") || now.has(id)) continue;
    delete state.seen[id];
    const session = id.slice("agent:".length, id.lastIndexOf(":"));
    if (session && !still.has(session)) done.add(session);
  }
  return [...done];
}

/** Marks `events` as seen and returns the ones not seen before. `first` records without reporting (the backlog). */
export function newEvents(state: MineState, events: MineEvent[], now: number, first: boolean): MineEvent[] {
  const fresh: MineEvent[] = [];
  for (const e of events) {
    if (state.seen[e.id] !== undefined) continue;
    state.seen[e.id] = now;
    if (!first) fresh.push(e);
  }
  for (const [id, at] of Object.entries(state.seen)) if (now - at > KEEP_MS) delete state.seen[id];
  return fresh;
}

// ---- the poller --------------------------------------------------------------------------------------

export interface MineDeps {
  notifier?: Notifier;
  /** The agents that wait (default: the opencode plugin's status files in the config home). */
  agents?: (env: NodeJS.ProcessEnv, now: number) => MineEvent[];
  /** Takes a toast away by tag and group (default: Windows' toast history). */
  clear?: ToastClearer;
  /** Stop after this many polls (tests); undefined = run until the process is stopped. */
  maxPolls?: number;
  includeExisting?: boolean;
  /** The detached watcher, before every poll (beatSpec in watch.ts): false when the watch was stopped or replaced. */
  beat?: () => boolean;
}

/** That the watch cannot read: in the log, as an event and (with --notify) a toast. A failure here never ends the watch. */
async function tellUnread(ctx: Ctx, spec: WatchSpec, root: string, notifier: Notifier, at: number, message: string, seq: number): Promise<void> {
  try {
    logEvent(root, at, "mine/error", message);
    const id = `${spec.id}-${at.toString(36)}-${seq}`;
    const ev = storeEvent(ctx.env, { id, repo: spec.repo ?? root, client: spec.client, session: spec.session, message, prompt: `${message} — ga verder`, at, kind: "unread", where: "watch --mine", tag: tagOf("unread"), group: "watch" });
    if (!spec.notify) return;
    const r = await deliver(ctx.env, at, notifier, [{ message, needed: true, url: actUrl(ev, "open"), kind: "unread", toast: toastOf(ev) }], { bundle: true });
    if (r.failed.length) ctx.out(`${message}\n  open it with: dpek open --event ${id}`);
  } catch {
    /* telling is best effort: the watch goes on */
  }
}

/**
 * One of my pull requests whose TL;DR (lib/prTldr.ts) says something else of the pipeline than its build policies say now:
 * the block is made fresh. No read of its own while the start of the description shows the right state, and nothing at all
 * for a pull request without the block or without a build policy. Never throws: the watch goes on.
 */
async function tldrOfMine(ctx: Ctx, client: AdoClient, root: string, team: ReturnType<typeof loadTeam>, pr: RawPr, raw: RawEvaluation[]): Promise<void> {
  try {
    const tl = await import("./prTldr.js");
    const shown = tl.readTldr(pr.description ?? "").block;
    if (!shown || !pr.repository?.name) return;
    const { viewOf } = await import("./policy.js");
    const policies = raw.map((e) => viewOf(e as Parameters<typeof viewOf>[0])).filter((v): v is NonNullable<ReturnType<typeof viewOf>> => !!v);
    const now = tl.pipelineCheck(tl.pipelineFromPolicies(policies, { draft: pr.isDraft }), prLanguage(team));
    const said = shown.checks.find((c) => c.kind === "pipeline");
    if (!now || (said?.state === now.state && said.text === now.text)) return;
    await tl.refreshTldr(ctx, clientForRepo(ctx, client.remote, pr.repository.name), pr.pullRequestId, { root, team, policies });
  } catch {
    /* the block is a convenience */
  }
}

/** The stored event of a mine event: where it leads back to, its kind, its buttons' data, and its tag. */
function eventOf(spec: WatchSpec, root: string, e: MineEvent, id: string, at: number): OpenEvent {
  return {
    id,
    repo: e.folder ?? spec.repo ?? root,
    client: e.kind === "agent" ? "opencode" : spec.client,
    session: e.kind === "agent" ? e.session : spec.session,
    message: e.message,
    prompt: e.prompt ?? `${e.message} — ga verder`,
    agent: e.agent,
    at,
    kind: toastKind(e),
    ...(e.label ? { openLabel: e.label } : {}),
    ...(e.where ? { where: e.where } : {}),
    ...(e.thing ? { tag: tagOf(e.thing), group: e.thing.split(":")[0] } : {}),
    verbs: verbsOf(e),
    ...(e.run ? { run: e.run } : {}),
    ...(e.prUrl ? { prUrl: e.prUrl } : {}),
    ...(e.ask ? { ask: e.ask } : {}),
  };
}

/** Looks that failed this long in a row (three at least) are told once: an event and a toast. */
const TELL_AFTER_MS = 30 * 60_000;

/**
 * Polls until the watch is stopped. A look that fails (no network, not signed in, no answer) never ends it: the next look
 * waits longer, signs in as a new command would, and when nothing could be read for half an hour the user is told once.
 */
export async function runMine(ctx: Ctx, spec: WatchSpec, deps: MineDeps = {}): Promise<{ polls: number; reported: MineEvent[] }> {
  const rc = repoClient(ctx);
  const root = rc.root;
  let client = rc.client;
  const now = ctx.now ?? Date.now;
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const notifier = deps.notifier ?? osNotify;
  const team = loadTeam(root);
  const repos = ((team.repositories ?? []) as { name?: string }[]).map((r) => r.name).filter((n): n is string => !!n);
  let me: Me | undefined;
  let state = readState(root);
  const first = !state;
  state ??= { version: 1, seen: {}, prs: {}, started: now() };
  const reported: MineEvent[] = [];
  let polls = 0;
  let seq = 0;
  // a look worked: from then on what appears is new (the first look that works only records the backlog)
  let read = false;
  let failures = 0;
  let failingSince = 0;
  let told = false;
  // the rounds to wait before the next look, after a failed one
  let skip = 0;
  /** Logs, stores and toasts new events: level 1 at once, the rest in one toast per round (the rest is in `dpek watch events`). */
  const report = async (fresh: MineEvent[]) => {
    const toasts: (ToastItem & { eventId: string })[] = [];
    for (const e of fresh) {
      reported.push(e);
      logEvent(root, now(), `mine/${e.kind}`, e.message);
      const ev = storeEvent(ctx.env, eventOf(spec, root, e, `${spec.id}-${now().toString(36)}-${++seq}`, now()));
      const pr = /!(\d+)/.exec(e.message)?.[1];
      toasts.push({ eventId: ev.id, message: e.message, pr: pr ? Number(pr) : undefined, what: WHAT[e.kind], needed: isNeeded(e), label: e.label, url: actUrl(ev, "open"), kind: toastKind(e), toast: toastOf(ev) });
    }
    await show(toasts);
  };
  const show = async (toasts: (ToastItem & { eventId: string })[]) => {
    if (!spec.notify || !toasts.length) return;
    const r = await deliver(ctx.env, now(), notifier, toasts, { bundle: true });
    for (const f of r.failed as (ToastItem & { eventId: string })[]) ctx.out(`${f.message}\n  open it with: dpek open --event ${f.eventId}`);
  };
  for (;;) {
    if (deps.beat && !deps.beat()) return { polls, reported };
    // local, no network: an agent that waits and a toast the user put off ("Later") also while Azure DevOps cannot be read
    try {
      const all = (deps.agents ?? agentEvents)(ctx.env, now());
      const ended = endAgentWaits(state, all);
      // a chat that waits no more: its "Agent wacht" toast (urgent, it stays) goes off the screen and out of the action centre
      if (spec.notify) for (const s of ended) (deps.clear ?? osClearToast)(tagOf(`session:${s}`), "session");
      const waiting = newEvents(state, all, now(), false);
      if (waiting.length || ended.length) writeState(root, state);
      if (waiting.length) await report(waiting);
      const again = takeDueLater(ctx.env, now());
      await show(again.map((ev) => ({ eventId: ev.id, message: ev.message, needed: true, url: actUrl(ev, "open"), kind: ev.kind, label: ev.openLabel, toast: toastOf(ev) })));
    } catch {
      /* a convenience: the poll of Azure DevOps goes on */
    }
    if (skip > 0) {
      skip--;
      await sleep(spec.intervalMs);
      continue;
    }
    try {
      me ??= await whoAmI(client);
      // the TL;DR of my own pull requests follows their pipeline also when no dpek command looks at them
      const { events, prs } = await pollMine(client, me, state, { repos, protect: (b) => isNeverStoryBranch(team, b), onPolicies: (pr, raw) => tldrOfMine(ctx, client, root, team, pr, raw) });
      const fresh = newEvents(state, events, now(), first && !read && !(deps.includeExisting ?? spec.includeExisting));
      read = true;
      state.prs = prs;
      writeState(root, state);
      if (failures) logEvent(root, now(), "mine/error", `watch --mine reads Azure DevOps again (after ${Math.round((now() - failingSince) / 60_000)} min)`);
      failures = 0;
      told = false;
      await report(fresh);
    } catch (e) {
      const at = now();
      const why = String((e as Error)?.message ?? e).split("\n")[0];
      if (!failures++) {
        failingSince = at;
        logEvent(root, at, "mine/error", `watch --mine could not read Azure DevOps (${why}); it keeps trying`);
      }
      skip = backoffRounds(failures, spec.intervalMs);
      if (!told && failures >= 3 && at - failingSince >= TELL_AFTER_MS) {
        told = true;
        await tellUnread(ctx, spec, root, notifier, at, `dpek watch --mine has not read Azure DevOps since ${new Date(failingSince).toTimeString().slice(0, 5)} (${why}); it keeps trying and goes on by itself once it can read again`, ++seq);
      }
      // a sign-in that failed stays failed for the life of a client (one command): the next look signs in afresh
      try {
        client = repoClientAt(ctx, root).client;
      } catch {
        /* the next look uses the client it had */
      }
    }
    polls++;
    if (deps.maxPolls !== undefined && polls >= deps.maxPolls) return { polls, reported };
    await sleep(spec.intervalMs);
  }
}

// ---- start / stop -------------------------------------------------------------------------------------

export interface StartMineOpts {
  notify?: boolean;
  interval?: string;
  client?: string;
  session?: string;
  includeExisting?: boolean;
  json?: boolean;
  /** Why the watch cannot read now (no sign-in): said with the start; the watch starts anyway and keeps trying. */
  warning?: string;
}

export function startMine(
  ctx: Ctx,
  o: StartMineOpts,
  spawner: Spawner = spawnDetached,
  alive: (pid?: number) => boolean = isAlive,
  register: () => boolean = () => false,
): string {
  const { root, client } = repoClient(ctx);
  const now = (ctx.now ?? Date.now)();
  const times = watchTimes({ interval: o.interval }, { timeoutMs: Number.MAX_SAFE_INTEGER, intervalMs: 120_000, floorMs: MINE_FLOOR_MS });
  // one watch --mine per project: another clone's counts as well (it would report everything a second time)
  const dup = cloneWatches(ctx.env, root, client.remote).find((w) => w.spec.id === MINE_ID && isLive(w.spec, now, alive));
  if (dup) {
    return o.json ? JSON.stringify({ id: MINE_ID, existing: true }) : `already watching everything that needs you (watch ${MINE_ID}${dup.root === root ? "" : ` in ${dup.root}`}); stop it with: dpek watch stop --id ${MINE_ID}`;
  }
  const spec: WatchSpec = {
    id: MINE_ID,
    mine: true,
    includeExisting: !!o.includeExisting,
    until: "done",
    notify: !!o.notify,
    timeoutMs: Number.MAX_SAFE_INTEGER,
    intervalMs: times.intervalMs,
    started: now,
    beat: now,
    repo: root,
    client: detectClient(ctx.env, o.client),
    session: o.session ?? ctx.env.DPEK_SESSION_ID,
  };
  if (spec.notify) register();
  writeSpec(root, spec);
  spec.pid = spawner(root, spec.id);
  writeSpec(root, spec);
  noteClone(ctx.env, root, client.remote);
  const how = `every ${Math.round(spec.intervalMs / 1000)} s${spec.notify ? ", with notification" : ""}; events go to .git/dpek/events.log`;
  if (o.json) return JSON.stringify({ id: MINE_ID, pid: spec.pid, ...(o.warning ? { warning: o.warning } : {}), ...(times.note ? { note: times.note } : {}) });
  const line = `watching your pull requests and mentions in the background (${how}). List: dpek watch list. Stop: dpek watch stop --id ${MINE_ID}`;
  return [line, ...(o.warning ? [`note: ${o.warning}; until then the watch reads nothing (it goes on by itself once signed in)`] : []), ...(times.note ? [`note: ${times.note}`] : [])].join("\n");
}

/** The detached process: dpek watch _run --id mine. */
export async function runDetachedMine(ctx: Ctx): Promise<void> {
  const { root } = repoClient(ctx);
  const spec = readSpecs(root).find((s) => s.id === MINE_ID);
  if (!spec) throw new DpekError("watch 'mine' not found (start it with 'dpek watch --mine')");
  try {
    await runMine(ctx, spec, { beat: () => beatSpec(root, MINE_ID, (ctx.now ?? Date.now)()) });
  } finally {
    removeOwnSpec(root, MINE_ID);
  }
}

// ---- start at logon (Windows, per user, no admin) --------------------------------------------------------

export const LOGON_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export const LOGON_NAME = "dpek-watch-mine";
export type RegRunner = (args: string[]) => { status: number | null };

const psq = psQuote;

export function logonCommand(root: string, node: string, cli: string, interval: string): string {
  return `conhost.exe --headless powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command "Set-Location -LiteralPath ${psq(root)}; & ${psq(node)} ${psq(cli)} watch --mine --notify --interval ${interval}"`;
}

const defaultReg: RegRunner = (args) => spawnSync("reg", args, { stdio: "ignore" });

export function registerAtLogon(ctx: Ctx, interval = "2m", platform: NodeJS.Platform = process.platform, node = process.execPath, cli = process.argv[1], reg: RegRunner = defaultReg): string {
  if (platform !== "win32") throw new DpekError("--at-logon registers a Windows Run entry; on macOS/Linux start 'dpek watch --mine --notify' from a login item, cron @reboot or a systemd user unit");
  const { root } = repoClient(ctx);
  if (parseDuration(interval, 0, { flag: "--interval", unitRequired: true }) < MINE_FLOOR_MS) interval = `${MINE_FLOOR_MS / 1000}s`;
  const r = reg(["add", LOGON_KEY, "/v", LOGON_NAME, "/t", "REG_SZ", "/d", logonCommand(root, node, cli, interval), "/f"]);
  if (r.status !== 0) throw new DpekError("could not write the Run entry (HKCU\\...\\Run)");
  markLogon(ctx.env, root);
  return `will start at logon (Run entry ${LOGON_NAME}); remove it with: dpek watch --remove-at-logon`;
}

/** `env`: also forget the mark that the entry was written (dpek status reads it). */
export function removeAtLogon(platform: NodeJS.Platform = process.platform, reg: RegRunner = defaultReg, env?: NodeJS.ProcessEnv): string {
  if (platform !== "win32") throw new DpekError("--remove-at-logon only applies to the Windows Run entry");
  const r = reg(["delete", LOGON_KEY, "/v", LOGON_NAME, "/f"]);
  if (env) markLogon(env, undefined);
  return r.status === 0 ? `removed the Run entry ${LOGON_NAME}` : `no Run entry ${LOGON_NAME} to remove`;
}

/** That the Run entry was written, and for which clone: a file, so dpek status needs no reg.exe to know it. */
const logonMark = (env: NodeJS.ProcessEnv) => join(configHome(env), "watch-at-logon.json");

function markLogon(env: NodeJS.ProcessEnv, root: string | undefined): void {
  try {
    if (!root) return void rmSync(logonMark(env), { force: true });
    mkdirSync(configHome(env), { recursive: true });
    writeFileSync(logonMark(env), JSON.stringify({ root }), "utf8");
  } catch {
    /* only dpek status's line depends on it */
  }
}

/**
 * One line for `dpek status` when `watch --mine` is set to start at logon but does not run now (it ended, or the logon start
 * failed): undefined when no entry was written by dpek, or when it runs in a clone of this project.
 */
export function logonWatchIdle(env: NodeJS.ProcessEnv, root: string, remote: AdoRemote, now: number, alive: (pid?: number) => boolean = isAlive): string | undefined {
  let marked: { root?: string };
  try {
    marked = JSON.parse(readFileSync(logonMark(env), "utf8")) as { root?: string };
  } catch {
    return undefined;
  }
  const specs = cloneWatches(env, root, remote).map((w) => w.spec);
  if (marked.root && marked.root !== root && existsSync(marked.root)) {
    try {
      specs.push(...readSpecs(marked.root));
    } catch {
      /* that clone is gone */
    }
  }
  if (specs.some((s) => s.id === MINE_ID && isLive(s, now, alive))) return undefined;
  // the entry starts it in the clone it was written in: started here it would watch this clone's project, maybe another one
  const elsewhere = marked.root && marked.root.replace(/\\/g, "/").toLowerCase() !== root.replace(/\\/g, "/").toLowerCase() ? marked.root : undefined;
  return `watch --mine is set to start at logon but does not run now: start it${elsewhere ? ` in ${elsewhere}` : ""} with dpek watch --mine --notify (or remove the entry: dpek watch --remove-at-logon)`;
}
