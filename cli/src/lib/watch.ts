import { spawn, spawnSync } from "./proc.js";
import { sessionWatch } from "./sessionWatch.js";
import { deliver } from "./notifyPolicy.js";
import { appendFileSync, closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { uptime } from "node:os";
import { join, resolve } from "node:path";
import { branchRef, findActivePr, type AdoClient, type AdoRemote } from "./ado.js";
import { getRequestedPr, matchesPrRepository, prIdIn, uniqueActiveBranchPr, verifiedBranchPr } from "./prRef.js";
import { sawActivePr } from "./prTarget.js";
import { configHome } from "./configHome.js";
import { dpekDir, ensureDir } from "./dpekDir.js";
import { getThreads, type ThreadView } from "./comments.js";
import { repoClient, repoClientAt, type Ctx } from "./context.js";
import { DpekError, PrSelectionError } from "./errors.js";
import { currentBranch } from "./git.js";
import { actUrl, detectClient, storeEvent, toastOf, type Client, type Verb } from "./open.js";
import { AUMID, clearScript, psQuote, tagOf, toastScript, type ToastSpec } from "./toast.js";
import {
  currentBuildPolicy, currentBuildSelection, failedTimeline, NO_RUN_FOR_HEAD_MS,
  parseDuration, selectBuilds, sha7, type Build, type BuildPolicyState, type CurrentSelection, type PipelinePr, type RunFreshness,
} from "./pipeline.js";

export type Until = "done" | "comment" | "vote";
export const UNTILS: Until[] = ["done", "comment", "vote"];

import { parseFabricJob, sameTarget, targetLabel, type RunTarget } from "./watchRun.js";
import { parseRunAddress } from "./pipeline.js";
import { ADO_PARALLEL, pool } from "./pool.js";
import { NOT_SIGNED_IN_PREFIX } from "./auth.js";
import { heartbeat } from "./jobs.js";
import { agentOf } from "./trace.js";

export interface WatchSpec {
  /** `watch --run|--robot|--fabric-job`: one long run to follow, not a PR or branch. */
  target?: RunTarget;
  /** The project of a new pipeline or Robot watch, fixed before detaching. */
  runProject?: Pick<AdoRemote, "org" | "project">;
  id: string;
  pr?: number;
  branch?: string;
  until: Until;
  /** `dpek watch --mine`: everything that needs me, not one PR or branch. */
  mine?: boolean;
  /** `--mine` only: report what already exists on the first look instead of just recording it. */
  includeExisting?: boolean;
  /** An agent requested this PR or branch watch. Its detached process may lack the same environment markers. */
  skipTldr?: boolean;
  notify: boolean;
  timeoutMs: number;
  intervalMs: number;
  started: number;
  pid?: number;
  /** When the watcher last said it runs (every poll). A pid alone proves nothing: after a restart of the PC another program has it. */
  beat?: number;
  /** Where to come back to: the repository, the agent client and (when known) its session id. */
  repo?: string;
  client?: Client;
  session?: string;
}

export interface Snapshot {
  prId?: number;
  prStatus?: string;
  draft?: boolean;
  policy?: BuildPolicyState;
  /** IDs, not user text. A removal and a new comment can leave the same count. */
  commentIds?: string[];
  openThreads?: number[];
  /** `commit`: the commit the run was started for, when it says; `earlier`: it is not the commit that was pushed last (`head`) */
  builds: { id: number; name: string; number: string; state: string; done: boolean; bad: boolean; failed?: string; commit?: string; earlier?: boolean; freshness?: RunFreshness }[];
  /** The current source commit when verifying which results can count. */
  head?: string;
  /** The merge can change when the target moves, even with no new source commit. */
  merge?: string;
  target?: string;
  mergeTarget?: string;
  targetRef?: string;
  projectId?: string;
  /** the branch the runs are of (a pull request's source branch) */
  source?: string;
  comments: number;
  votes: Record<string, number>;
}

export interface WatchEvent {
  kind: "build" | "comment" | "vote" | "pr" | "timeout" | "no-run" | "policy";
  message: string;
  /** a run that ended red: the toast is level 1 with Herstart and Logs of this run */
  bad?: boolean;
  run?: number;
}

const VOTE_NAME: Record<number, string> = { 10: "approved", 5: "approved with suggestions", 0: "no vote", [-5]: "waiting for the author", [-10]: "rejected" };

// ---- storage ------------------------------------------------------------------

export const watchDir = (root: string) => dpekDir(root, "watches");
export const eventsLog = (root: string) => dpekDir(root, "events.log");

export function writeSpec(root: string, spec: WatchSpec): void {
  ensureDir(watchDir(root));
  writeFileSync(join(watchDir(root), `${spec.id}.json`), JSON.stringify(spec), "utf8");
}

/** Reserve the id before spawning. Concurrent starts can pick the same suffix in the same millisecond. */
function createSpec(root: string, values: Omit<WatchSpec, "id">): WatchSpec {
  const dir = watchDir(root);
  ensureDir(dir);
  const slots = 36 ** 2;
  const first = Math.floor(Math.random() * slots);
  for (let i = 0; ; i++) {
    const id = values.started.toString(36) + ((first + i) % slots).toString(36);
    const spec = { id, ...values };
    try {
      writeFileSync(join(dir, `${id}.json`), JSON.stringify(spec), { flag: "wx" });
      return spec;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || i + 1 === slots) throw e;
    }
  }
}

export function readSpecs(root: string): WatchSpec[] {
  const d = watchDir(root);
  if (!existsSync(d)) return [];
  const out: WatchSpec[] = [];
  for (const f of readdirSync(d).filter((x) => x.endsWith(".json"))) {
    try {
      out.push(JSON.parse(readFileSync(join(d, f), "utf8")) as WatchSpec);
    } catch {
      /* ignore a half written file */
    }
  }
  return out.sort((a, b) => a.started - b.started);
}

export const removeSpec = (root: string, id: string) => rmSync(join(watchDir(root), `${id}.json`), { force: true });

// ---- every clone of the repository on this PC -------------------------------------------------

type RepoKey = Pick<AdoRemote, "org" | "project" | "repo">;

/** The clones a watch was started in, with their repository: list and stop in another clone of the same one find it. */
const clonesFile = (env: NodeJS.ProcessEnv) => join(configHome(env), "watch-clones.json");

function readClones(env: NodeJS.ProcessEnv): Record<string, RepoKey> {
  try {
    return JSON.parse(readFileSync(clonesFile(env), "utf8")) as Record<string, RepoKey>;
  } catch {
    return {};
  }
}

/** Notes the clone a watch starts in (once per clone). */
export function noteClone(env: NodeJS.ProcessEnv, root: string, r: RepoKey): void {
  try {
    const all = readClones(env);
    const key = { org: r.org, project: r.project, repo: r.repo };
    if (JSON.stringify(all[root]) === JSON.stringify(key)) return;
    all[root] = key;
    mkdirSync(configHome(env), { recursive: true });
    writeFileSync(clonesFile(env), JSON.stringify(all), "utf8");
  } catch {
    /* the watch runs; only other clones do not see it */
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The watches of this clone and of the other clones of the same repository on this PC; of a clone of another repository of
 * the same project only `watch --mine` (it covers the project). Worktrees of one clone share their watches: read once.
 */
export function cloneWatches(env: NodeJS.ProcessEnv, root: string, r: RepoKey): { root: string; spec: WatchSpec }[] {
  const out: { root: string; spec: WatchSpec }[] = readSpecs(root).map((spec) => ({ root, spec }));
  const dirs = new Set([watchDir(root)]);
  for (const [other, k] of Object.entries(readClones(env))) {
    if (other === root || !same(k.org, r.org) || !same(k.project, r.project) || !existsSync(other)) continue;
    try {
      if (dirs.has(watchDir(other))) continue;
      dirs.add(watchDir(other));
      for (const spec of readSpecs(other)) if (spec.mine || same(k.repo, r.repo)) out.push({ root: other, spec });
    } catch {
      /* not a clone any more */
    }
  }
  return out;
}

/** One watch's entry: the spec, "gone" (no file: the watch was stopped), or what kept it from being read now. */
const readSpec = (root: string, id: string): WatchSpec | "gone" | Error => {
  try {
    return JSON.parse(readFileSync(join(watchDir(root), `${id}.json`), "utf8")) as WatchSpec;
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? "gone" : (e as Error);
  }
};

/** the watches whose beat could not be written: said once in events.log */
const beatTold = new Set<string>();

/**
 * The watcher's own sign of life, at every poll: its entry with the time and its process id. False only when the entry is
 * gone (`dpek watch stop`) or names another process (a newer watch took over): the watcher then ends without a word. An
 * entry that cannot be read or written now (a virus scanner holds it, a writer is halfway) skips this beat: the watch goes
 * on, and events.log says so once.
 */
export function beatSpec(root: string, id: string, now: number, pid: number = process.pid): boolean {
  const spec = readSpec(root, id);
  if (spec === "gone") return false;
  if (!(spec instanceof Error) && spec.pid !== undefined && spec.pid !== pid) return false;
  try {
    if (spec instanceof Error) throw spec;
    // over the entry that is there, never a new one: a `watch stop` between the read and this write stays a stop
    const fd = openSync(join(watchDir(root), `${id}.json`), "r+");
    try {
      ftruncateSync(fd, 0);
      writeSync(fd, JSON.stringify({ ...spec, pid, beat: now }), 0, "utf8");
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return false;
    if (!beatTold.has(id)) {
      beatTold.add(id);
      try {
        logEvent(root, now, `watch/${id}`, `the watch could not mark its entry as running (${errorLine(e)}); it keeps watching`);
      } catch {
        /* the log is best effort: the watch goes on */
      }
    }
  }
  return true;
}

/** The watcher's last act: its entry goes, unless a newer watch with the same id owns it by now, or it cannot be read now. */
export function removeOwnSpec(root: string, id: string, pid: number = process.pid): void {
  const spec = readSpec(root, id);
  // an entry that cannot be read now stays: `dpek watch list` drops it once its process is gone
  if (spec === "gone" || spec instanceof Error) return;
  if (spec.pid === undefined || spec.pid === pid) removeSpec(root, id);
}

/** events.log is only ever appended to: past this size it becomes events.log.1 (the one before that goes). */
const LOG_MAX_BYTES = 1_000_000;

export function logEvent(root: string, at: number, label: string, message: string): void {
  ensureDir(dpekDir(root));
  const log = eventsLog(root);
  try {
    if (statSync(log).size > LOG_MAX_BYTES) renameSync(log, `${log}.1`);
  } catch {
    /* no log yet, or it is held now: this line goes to the log there is */
  }
  appendFileSync(log, `${new Date(at).toISOString()}\t${label}\t${message}\n`, "utf8");
}

// ---- notification ---------------------------------------------------------------

/**
 * The OS command that shows a notification, or undefined when the platform has none. On Windows with a `toast` (toast.ts):
 * the dpek identity, level, tag, expiry and buttons with their codes; without one the plain two-line toast of before.
 * Exported for tests.
 */
export function notifyCommand(platform: NodeJS.Platform, title: string, message: string, action?: NotifyAction, toast?: ToastSpec): { cmd: string; args: string[] } | undefined {
  const hidden = ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command"];
  if (platform === "win32" && toast) return { cmd: "powershell.exe", args: [...hidden, toastScript(toast)] };
  if (platform === "win32" && action) {
    // a caller without a toast spec: one level-2 toast with its buttons (the links are checked by toastXml)
    const spec: ToastSpec = { level: 2, title, what: message, launch: action.url, buttons: [{ label: action.label, url: action.url }], menu: action.secondary ? [action.secondary] : [] };
    return { cmd: "powershell.exe", args: [...hidden, toastScript(spec)] };
  }
  if (platform === "win32") {
    const script =
      "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;" +
      "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null;" +
      "$x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);" +
      `$n = $x.GetElementsByTagName('text'); $n.Item(0).AppendChild($x.CreateTextNode(${psQuote(title)})) > $null; $n.Item(1).AppendChild($x.CreateTextNode(${psQuote(message)})) > $null;` +
      "$t = [Windows.UI.Notifications.ToastNotification]::new($x);" +
      `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(${psQuote(AUMID)}).Show($t)`;
    return { cmd: "powershell.exe", args: [...hidden, script] };
  }
  if (platform === "darwin") {
    const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    return { cmd: "osascript", args: ["-e", `display notification ${q(message)} with title ${q(title)}`] };
  }
  if (platform === "linux") return { cmd: "notify-send", args: [title, message] };
  return undefined;
}

/** The "Open" button of a notification: clicking it runs `dpek open` through the dpek:// link. */
export interface NotifyAction {
  label: string;
  url: string;
  /** A second button (the toast's "Stil 1 uur"). */
  secondary?: { label: string; url: string };
}

/** Shows a notification; `toast`: the full Windows toast (level, tag, buttons). True when it was shown. */
export type Notifier = (title: string, message: string, action?: NotifyAction, toast?: ToastSpec) => boolean | Promise<boolean>;

/** Takes the toast of one thing (tag + group) away; true when Windows did. Other systems keep no such toast. */
export type ToastClearer = (tag: string, group: string) => boolean;

export const osClearToast: ToastClearer = (tag, group) => {
  if (process.platform !== "win32") return false;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", clearScript(tag, group)], { stdio: "ignore", timeout: 15_000 });
  return !r.error && r.status === 0;
};

/** Shows an OS notification; false when it could not be shown (the caller then prints the line). */
export const osNotify: Notifier = (title, message, action, toast) => {
  const c = notifyCommand(process.platform, title, message, action, toast);
  if (!c) return false;
  const r = spawnSync(c.cmd, c.args, { stdio: "ignore", timeout: 15_000 });
  return !r.error && r.status === 0;
};

// ---- snapshot and events --------------------------------------------------------

const stateOf = (b: Build) => (b.status === "completed" ? (b.result ?? "completed") : (b.status ?? "unknown"));

/** Transient foreground data only. The persisted watcher and event records never receive the PR body or thread text. */
export interface SnapshotReads {
  pr?: PipelinePr;
  threads?: ThreadView[];
  snapshot?: Snapshot;
  /** Foreground review without logs: run IDs and states with a readable failure step in the last poll. */
  detailedFailures?: Map<number, string>;
  /** Only the foreground opt-in keeps the first known failed step's log locator, never its text. */
  wantFailedLog?: boolean;
  failedLogTarget?: { client: AdoClient; run: number; log: number; stage?: string; step?: string };
}

type Revision = Pick<Snapshot, "prId" | "head" | "merge" | "target" | "mergeTarget">;
const revisionChanged = (prev: Revision, cur: Revision) =>
  cur.prId !== prev.prId || cur.head !== prev.head || cur.merge !== prev.merge || cur.target !== prev.target || cur.mergeTarget !== prev.mergeTarget;

interface SnapshotOptions {
  deferFailedDetails?: boolean;
  automaticBranch?: boolean;
  explicitBranch?: boolean;
  /** Once a foreground wait saw a PR, a new PR or another target is a different task. */
  previousBranchPr?: { id: number; target?: string };
}

/** Never present a shortened name as an exact step. */
const stepLabel = (name: string) => name && Buffer.byteLength(name) <= 120 ? name : undefined;

/** Failure details describe a visible event or log. They do not determine
 * build freshness, the outcome of a poll or whether waiting should stop. */
async function readFailedDetails(client: AdoClient, builds: Snapshot["builds"], wantLog = false): Promise<SnapshotReads["failedLogTarget"]> {
  const logs = await pool(builds, ADO_PARALLEL, async (build) => {
    if (!build.bad || !Number.isSafeInteger(build.id) || build.id <= 0) return undefined;
    try {
      const { steps, uniqueLog } = await failedTimeline(client, build.id);
      const first = steps[0];
      // A nonempty summary also records that we already checked this timeline, even if both labels were unsafe.
      if (first) build.failed = [first.stage, first.step].filter(Boolean).join(" / ") || "failed task";
      if (wantLog && build.state === "failed") {
        const source = steps.find(step => Number.isSafeInteger(step.logId) && step.logId! > 0);
        if (source?.logId !== undefined) {
          return { client, run: build.id, log: source.logId,
            ...(uniqueLog(source.logId) ? { stage: stepLabel(source.stage), step: stepLabel(source.step) } : {}) };
        }
      }
    } catch {
      /* the message just has no stage */
    }
    return undefined;
  });
  return logs.find(log => log !== undefined);
}

/** Read the comments after the result for a foreground wait so feedback on the successful build is visible. */
export async function takeSnapshot(client: AdoClient, root: string, spec: Pick<WatchSpec, "pr" | "branch">, reads?: SnapshotReads, o: SnapshotOptions = {}): Promise<Snapshot> {
  let prId = spec.pr;
  const branch = spec.branch ?? (prId ? undefined : currentBranch(root));
  type Pr = PipelinePr & { reviewers?: { displayName?: string; vote?: number }[] };
  const source = !prId && branch && (o.automaticBranch || o.explicitBranch) ? branchRef(branch) : undefined;
  const bound = source ? await uniqueActiveBranchPr(client, source) : undefined;
  const previous = o.previousBranchPr;
  if (previous && (bound?.pullRequestId !== previous.id || bound.targetRefName !== previous.target))
    throw new PrSelectionError("the active pull request for this branch changed", "; pass --pr <number|url>");
  if (!prId && branch) prId = source ? bound?.pullRequestId : (await findActivePr(client, branch))?.pullRequestId;
  // Share the complete PR with the concurrent build query and with foreground consumers.
  const id = prId;
  const detail = (source && bound ? verifiedBranchPr(client, bound, source) : id ? getRequestedPr(client, id) : undefined)?.then(pr => {
    if (!matchesPrRepository(client, pr)) throw new PrSelectionError(`cannot verify the repository of PR !${id}`);
    if (!["active", "completed", "abandoned"].includes(pr.status))
      throw new PrSelectionError(`cannot verify the status of PR !${id}`);
    return pr as Pr;
  });
  const [pr, sel, concurrentThreads] = await Promise.all([
    detail,
    selectBuilds(client, root, id ? { pr: String(id) } : { branch }, detail),
    // The automatic branch hook only reports the build. Foreground review waits still read the threads.
    o.automaticBranch ? [] : id && !reads ? getThreads(client, id, undefined, true) : undefined,
  ]);
  // Keep the existing foreground memo for offline commands, only for the verified selector.
  if (source && o.explicitBranch) sawActivePr(client, source, pr);
  // A watch for replies or votes may emit build notifications too. Apply the same proof to those events.
  // A closed PR is a terminal observation, not a current pipeline target.
  // Avoid ref and policy calls (its source branch may already be gone).
  const selected: CurrentSelection = pr?.status && pr.status !== "active" ? { runs: [] } : await currentBuildSelection(client, sel);
  const relevant = selected.runs.filter((r) => r.freshness !== "foreign");
  const isBad = (b: Build) => b.status === "completed" && b.result !== "succeeded" && b.result !== "partiallySucceeded";
  const current = relevant.filter((r) => r.freshness === "current");
  const verifyPolicy = pr?.status === "active" && (!relevant.length ||
    current.length > 0 && current.every((r) => r.build.status === "completed" && !isBad(r.build)));
  const policy = verifyPolicy ? await currentBuildPolicy(client, sel, relevant, selected.policyProjectId) : undefined;
  const builds: Snapshot["builds"] = relevant.map(({ build: b, freshness, commit }) => ({
    id: b.id,
    name: b.definition?.name ?? "pipeline",
    number: b.buildNumber ?? String(b.id),
    state: stateOf(b),
    done: b.status === "completed",
    bad: isBad(b) && freshness === "current",
    failed: undefined,
    commit,
    freshness,
    ...(freshness === "earlier" ? { earlier: true } : {}),
  }));
  const result = { prId, prStatus: pr?.status, draft: pr?.isDraft, builds,
    merge: pr?.lastMergeCommit?.commitId, target: selected.target, mergeTarget: pr?.lastMergeTargetCommit?.commitId, targetRef: pr?.targetRefName, projectId: pr?.repository?.project?.id, ...(selected.head ? { head: selected.head } : {}),
    ...(sel.source ? { source: sel.source } : {}), ...(policy ? { policy } : {}) };
  // diffSnapshots reports a completed failure only once. Keep the first timeline before the threads,
  // and never carry a step or log into the next poll. A running attempt drops its ID from the map.
  const prev = reads?.snapshot;
  const known = reads?.detailedFailures?.size && !reads.wantFailedLog && prev && prId && result.head && result.merge &&
    !revisionChanged(prev, result) && prev.targetRef === result.targetRef && prev.source === result.source &&
    prev.projectId === result.projectId && reads.pr?.repository?.id === pr?.repository?.id &&
    new Set(prev.builds.map(b => b.id)).size === prev.builds.length ? reads.detailedFailures : undefined;
  const needed = known ? builds.filter(b => known.get(b.id) !== b.state) : builds;
  // The post-push hook uses the verdict and run ID. A user's own --background wait still shows the failed step.
  const failedLogTarget = o.automaticBranch || o.deferFailedDetails ? undefined : await readFailedDetails(client, needed, reads?.wantFailedLog);
  const threads = concurrentThreads ?? (id ? await getThreads(client, id, undefined, true) : []);
  const commentIds = threads.flatMap((t) => t.comments.map((c) => `${t.threadId}:${c.id}`));
  const openThreads = threads.filter((t) => ["active", "pending", ""].includes(t.status)).map((t) => t.threadId);
  const votes: Record<string, number> = {};
  for (const r of pr?.reviewers ?? []) votes[r.displayName ?? "?"] = r.vote ?? 0;
  const snapshot = { ...result, comments: commentIds.length, commentIds, openThreads, votes };
  if (reads) {
    if (reads.detailedFailures) reads.detailedFailures = new Map(builds
      .filter(b => b.bad && (b.failed || known?.get(b.id) === b.state)).map(b => [b.id, b.state]));
    Object.assign(reads, { pr, threads, snapshot });
    if (reads.wantFailedLog) reads.failedLogTarget = failedLogTarget;
  }
  return snapshot;
}

/** Backwards-compatible with snapshots from before freshness was recorded. */
export const currentRuns = (s: Snapshot): Snapshot["builds"] =>
  s.builds.filter((b) => !b.earlier && (!b.freshness || b.freshness === "current"));

const awaitingProof = (s: Snapshot): boolean =>
  s.builds.some((b) => b.freshness === "unknown") || s.policy?.state === "pending" || s.policy?.state === "unknown";

/** A green subset does not complete another definition whose newest run is still from an older source or merge. */
export const unconfirmed = (s: Snapshot): boolean =>
  awaitingProof(s) || currentRuns(s).length > 0 && s.builds.some((b) => b.earlier || b.freshness === "earlier");

function newComments(prev: Snapshot, cur: Snapshot): number {
  if (!prev.commentIds || !cur.commentIds) return Math.max(0, cur.comments - prev.comments);
  const before = new Set(prev.commentIds);
  return cur.commentIds.filter((id) => !before.has(id)).length;
}

/** " (commit abc1234)" when the run says which commit it is of: the answer names what it is about. */
const ofCommit = (b: { commit?: string }): string => (b.commit ? ` (commit ${sha7(b.commit)})` : "");

const runText = (b: Snapshot["builds"][number]): string => `${b.name} ${b.state}${b.failed ? ` in ${b.failed}` : ""}${ofCommit(b)}`;

/** The answer when the pushed commit got no run: the runs of the commit before, named as such. */
export const staleMerge = (s: Snapshot): boolean =>
  !!s.head && s.builds.some((b) => b.earlier && b.commit?.toLowerCase() === s.head?.toLowerCase());

export const noRunForHead = (s: Snapshot): string => {
  const label = s.prId ? `PR !${s.prId}` : "branch";
  const old = s.builds.filter((b) => b.earlier || b.freshness === "earlier").map(runText).join(", ");
  if (s.target && s.mergeTarget && s.target.toLowerCase() !== s.mergeTarget.toLowerCase())
    return `${label}: no verified pipeline run for current target ${sha7(s.target)}; the PR merge still names target ${sha7(s.mergeTarget)}`;
  if (currentRuns(s).length) return `${label}: not all pipeline runs were verified for commit ${sha7(s.head ?? "")}; earlier runs: ${old}`;
  if (staleMerge(s)) return `${label}: no pipeline run was listed for the current merge${s.merge ? ` ${sha7(s.merge)}` : ""} of commit ${sha7(s.head ?? "")}; the latest result is for a previous merge`;
  return `${label}: no pipeline run was started for the pushed commit ${sha7(s.head ?? "")}; the newest: ${old}`;
};

/** What changed between two snapshots. On the first look only an already finished state counts (until done). */
export function diffSnapshots(prev: Snapshot | undefined, cur: Snapshot, until: Until = "done"): WatchEvent[] {
  const ev: WatchEvent[] = [];
  const label = cur.prId ? `PR !${cur.prId}` : "branch";
  if (cur.prStatus && cur.prStatus !== "active") {
    return prev?.prStatus === cur.prStatus ? [] : [{ kind: "pr", message: `${label} is ${prev ? "now " : ""}${cur.prStatus}` }];
  }
  const runs = currentRuns(cur);
  const blocked = cur.policy?.state === "blocked";
  if (blocked && prev?.policy?.state !== "blocked") ev.push({ kind: "policy", bad: true, message: `${label}: ${cur.policy?.summary ?? "build policy blocked"}` });
  if (!prev) {
    if (until === "done" && !blocked && (!unconfirmed(cur) || runs.some((b) => b.bad)) && runs.length && runs.every((b) => b.done)) {
      const red = runs.find((b) => b.bad);
      ev.push({ kind: "build", message: `${label}: pipelines already finished: ${runs.map(runText).join(", ")}`, ...(red ? { bad: true, run: red.id } : {}) });
    }
    return ev;
  }
  for (const b of runs) {
    const was = currentRuns(prev).find((x) => x.id === b.id);
    // A queued policy or an unverifiable run keeps a positive notification pending.
    if (!b.bad && (blocked || unconfirmed(cur))) continue;
    if (b.done && (!was?.done || (unconfirmed(prev) && !b.bad))) ev.push({ kind: "build", message: `${label}: ${b.name} #${b.number} finished: ${b.state}${b.failed ? ` in ${b.failed}` : ""}${ofCommit(b)}`, ...(b.bad ? { bad: true, run: b.id } : {}) });
  }
  const added = newComments(prev, cur);
  if (added) ev.push({ kind: "comment", message: `${label}: ${added} new comment(s)` });
  if (prev.openThreads && cur.openThreads && prev.commentIds) {
    const known = new Set(prev.commentIds.map((id) => Number(id.split(":")[0])));
    const open = new Set(prev.openThreads);
    const reopened = cur.openThreads.filter((id) => known.has(id) && !open.has(id));
    if (reopened.length) ev.push({ kind: "comment", message: `${label}: reopened thread(s): ${reopened.join(", ")}` });
  }
  for (const [who, vote] of Object.entries(cur.votes)) {
    if ((prev.votes[who] ?? 0) !== vote) ev.push({ kind: "vote", ...(vote === -10 ? { bad: true } : {}), message: `${label}: ${who} voted ${VOTE_NAME[vote] ?? vote}` });
  }
  return ev;
}

export function reachedUntil(until: Until, events: WatchEvent[], cur: Snapshot): boolean {
  if (cur.prStatus && cur.prStatus !== "active") return true;
  if (until === "comment") return events.some((e) => e.kind === "comment");
  if (until === "vote") return events.some((e) => e.kind === "vote");
  const runs = currentRuns(cur);
  return runs.length > 0 && runs.every((b) => b.done) && (!unconfirmed(cur) || cur.policy?.state === "blocked" || runs.some((b) => b.bad));
}

// ---- the poller -------------------------------------------------------------------

/**
 * A read error the next poll cannot heal: not signed in, no access (403), no such thing (404). Anything else (no network, no
 * answer in time, 429, 5xx) may be over at the next poll.
 */
export const cannotHeal = (e: unknown): boolean => {
  const m = String((e as Error)?.message ?? "");
  return m.startsWith(NOT_SIGNED_IN_PREFIX) || /\((401|403|404)\)/.test(m);
};

/**
 * What ends a watch in the background: an answer that stays (not signed in, no access, no such thing). A sign-in that failed
 * only because az could not reach the network (after sleep, before the VPN) is not one: the next look signs in afresh.
 */
export const endsWatch = (e: unknown): boolean => cannotHeal(e) && !(e as { transient?: boolean })?.transient;

/** After a failed look the next one waits twice as long, then four times, ..., but never longer than this. */
export const BACKOFF_MAX_MS = 15 * 60_000;

/** A background watch whose last look failed when its time is up looks this many times more, this far apart. */
export const LAST_LOOKS = 3;
export const LAST_LOOK_MS = 10_000;

/** The polls to skip after `failures` failed looks in a row. */
export const backoffRounds = (failures: number, intervalMs: number): number => Math.min(2 ** failures, Math.max(1, Math.floor(BACKOFF_MAX_MS / intervalMs))) - 1;

/**
 * `dpek wait`: the time to the next look on a fixed schedule (start, start + interval, ..., and the end of its time), so a slow
 * read does not push the last look past the slice and the answer past the shell limit.
 */
export const nextLookIn = (start: number, at: number, intervalMs: number, timeoutMs: number): number =>
  intervalMs > 0 ? Math.max(0, Math.min(start + (Math.floor((at - start) / intervalMs) + 1) * intervalMs, start + timeoutMs) - at) : 0;

/** Shift the first look at a lagging build list without adding a round.
 * After four follow-ups a long wait is back on its original clock. */
function waitDelay(start: number, at: number, spec: WatchSpec, early?: boolean): number {
  const { intervalMs, timeoutMs } = spec;
  const windowMs = Math.min(timeoutMs, 4 * intervalMs);
  if (early && timeoutMs >= 90_000 && intervalMs < windowMs && at < start + windowMs) {
    const first = start + 10_000;
    if (at < first) return first - at;
    const remaining = Math.ceil(windowMs / intervalMs) - 1;
    const span = windowMs - 10_000;
    return nextLookIn(first, at, Math.ceil(span / remaining), span);
  }
  return nextLookIn(start, at, intervalMs, timeoutMs);
}

/** An error in one line of at most 200 characters, for a state or an outcome. */
export const errorLine = (e: unknown): string => String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200);

export interface RunDeps {
  notifier?: Notifier;
  /** The caller already checked this exact PR for an empty set of build policies. */
  initial?: Snapshot;
  /** The explicit PR review only needs timelines for visible failures and the final failed log. */
  deferDoneFailedDetails?: boolean;
  /** A requested PR review only saw earlier builds immediately after a push. */
  earlyRecheck?: boolean;
  /** Automatic hooks may not infer just one PR when the branch has several. */
  automaticBranch?: boolean;
  /** A foreground --branch must identify its PR unambiguously, but still reads its review threads. */
  explicitBranch?: boolean;
  /** Use the first verified branch snapshot for the existing take-back-green action. */
  onFirstSnapshot?: () => Promise<void>;
  reads?: SnapshotReads;
  /** false (`dpek wait`): events are only returned, not logged, stored or notified. */
  record?: boolean;
  /** `dpek wait`: a PR or branch without any pipeline run this long is not waited for (reason "no-checks"). */
  noChecksAfterMs?: number;
  /** A background foreground-wait keeps polling an explicitly pending policy until --max. */
  waitPending?: boolean;
  /** `dpek wait` with several things: the PR's repository when it is not this checkout's. */
  client?: AdoClient;
  /** `dpek wait --first`: another thing already answered; stop after the current poll. */
  stop?: () => boolean;
  /** The detached watcher, before every poll (beatSpec): false when the watch was stopped or replaced. */
  beat?: () => boolean;
}

/**
 * Polls until the condition, the PR is closed or the timeout. Logs every event; notifies when asked. A read error that
 * cannot heal ends it at once (`dpek wait`: it is thrown); in the background any other one makes the next look wait
 * longer. `dpek wait` (record false) never calls a failed read an outcome: `error` when nothing was read at all,
 * `lastError` when the last look before the time was up failed.
 */
export async function runWatch(ctx: Ctx, spec: WatchSpec, deps: RunDeps = {}): Promise<{ reason: string; events: WatchEvent[]; last?: Snapshot; error?: string; lastError?: string }> {
  const { root, client: own } = deps.client && deps.record === false ? { root: spec.repo ?? ctx.cwd, client: deps.client } : repoClient(ctx);
  let client = deps.client ?? own;
  const now = ctx.now ?? Date.now;
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const notifier = deps.notifier ?? osNotify;
  const all: WatchEvent[] = [];
  const start = now();
  let prev: Snapshot | undefined;
  let first = deps.initial;
  let failures = 0;
  let failingSince = 0;
  // the polls to skip after a failed look in the background
  let skip = 0;
  let lastLooks = 0;
  let lastError: string | undefined;
  let seq = 0;
  // since when no run of the pushed commit is listed (no run at all, or only runs of the commit before), and when the build
  // policies were last asked whether one is coming (at most once a minute)
  let quietSince: number | undefined;
  let policiesAsked = -Infinity;
  const emit = async (e: WatchEvent, label: string) => {
    all.push(e);
    if (deps.record === false) return;
    logEvent(root, now(), label, e.message);
    // every event can be reopened: dpek open --event <id> (also from the notification button)
    const id = `${spec.id}-${++seq}`;
    // what the developer asked to follow: a red run is level 1 (Herstart, Logs), anything else of it level 2
    const kind = e.kind === "build" ? (e.bad ? "run-failed" : "run-ok") : "followed";
    const ev = storeEvent(ctx.env, {
      id,
      repo: spec.repo ?? root,
      client: spec.client,
      session: spec.session,
      message: e.message,
      prompt: `${e.message} — ga verder`,
      at: now(),
      kind,
      where: what,
      tag: tagOf(`watch:${label}`),
      group: "watch",
      ...(e.run ? { run: { id: e.run }, verbs: ["open", "quiet", "later", "logs", "rerun"] as Verb[] } : {}),
    });
    if (spec.notify) {
      const r = await deliver(ctx.env, now(), notifier, [{ message: e.message, needed: true, url: actUrl(ev, "open"), kind, toast: toastOf(ev) }], { bundle: false });
      if (r.failed.length) ctx.out(`${e.message}\n  open it with: dpek open --event ${id}`);
    }
  };
  const label = spec.pr ? `pr/${spec.pr}` : `branch/${spec.branch ?? "current"}`;
  const what = spec.pr ? `PR !${spec.pr}` : `branch ${spec.branch ?? "current"}`;
  for (;;) {
    if (deps.beat && !deps.beat()) return { reason: "stopped", events: all };
    if (skip > 0) skip--;
    else try {
      const previousBranchPr = deps.explicitBranch && prev?.prId ? { id: prev.prId, target: prev.targetRef } : undefined;
      const deferFailedDetails = deps.deferDoneFailedDetails || !first && spec.until !== "done";
      const cur = first ?? await takeSnapshot(client, root, spec, deps.reads, {
        automaticBranch: deps.automaticBranch, explicitBranch: deps.explicitBranch, previousBranchPr, deferFailedDetails,
      });
      first = undefined;
      if (!prev && deps.onFirstSnapshot) await deps.onFirstSnapshot();
      const changed = prev && revisionChanged(prev, cur);
      const freshPolicy = cur.policy;
      if (changed) {
        quietSince = undefined;
        policiesAsked = -Infinity;
      } else if (!cur.policy && prev?.policy && (prev.policy.state === "pending" || prev.policy.state === "unknown")) {
        // Stale-only selections check the policies at most once a minute.
        // Keep the last known uncertainty between those checks.
        cur.policy = prev.policy;
      }
      if (failures && deps.record !== false) logEvent(root, now(), label, `the watch of ${what} reads Azure DevOps again (after ${Math.round((now() - failingSince) / 60_000)} min)`);
      failures = 0;
      lastError = undefined;
      const prior = deps.explicitBranch && cur.prId !== prev?.prId ? undefined : prev;
      let events = diffSnapshots(prior, cur, spec.until);
      const reached = reachedUntil(spec.until, events, cur);
      if (deferFailedDetails) {
        const failedEvents = new Set(events.filter(e => e.kind === "build" && e.bad).map(e => e.run));
        const wantLog = reached && deps.reads?.wantFailedLog === true;
        // The initial terminal event names every run, but stores only the first failed ID.
        const firstSummary = !prior && spec.until === "done" && failedEvents.size > 0;
        const needed = cur.builds.filter(b => b.bad && (firstSummary || failedEvents.has(b.id) || (wantLog && b.state === "failed")));
        if (needed.length) {
          const log = await readFailedDetails(client, needed, wantLog);
          if (wantLog && deps.reads) deps.reads.failedLogTarget = log;
          if (failedEvents.size) events = diffSnapshots(prior, cur, spec.until);
        }
      }
      for (const e of events) await emit(e, label);
      prev = cur;
      if (reached) return { reason: events.length ? events[events.length - 1].message : "done", events: all, last: cur };
      const runs = currentRuns(cur);
      const stale = cur.builds.some((b) => b.earlier || b.freshness === "earlier");
      const active = runs.some((b) => !b.done);
      quietSince = active || (runs.length && (!stale || awaitingProof(cur))) ? undefined : (quietSince ?? now());
      const quiet = quietSince === undefined ? 0 : now() - quietSince;
      // Give a missing current definition the same grace as a totally absent
      // run; never pass along the green subset as the complete outcome.
      if (spec.until === "done" && quietSince !== undefined && cur.head && stale && quiet >= NO_RUN_FOR_HEAD_MS && now() - policiesAsked >= NO_RUN_FOR_HEAD_MS) {
        policiesAsked = now();
        const state = freshPolicy ?? (cur.prId
          ? await currentBuildPolicy(client, { prId: cur.prId, pr: { isDraft: cur.draft, targetRefName: cur.targetRef ?? "", repository: cur.projectId ? { project: { id: cur.projectId } } : undefined } }, [])
          : { state: "ready" as const });
        cur.policy = state;
        if ((state.state === "ready" || state.state === "blocked") && !cur.builds.some((b) => b.freshness === "unknown")) {
          const message = noRunForHead(cur) + (state.state === "blocked" && state.summary ? `; ${state.summary}` : "");
          const e: WatchEvent = { kind: "no-run", message };
          await emit(e, label);
          return { reason: e.message, events: all, last: cur };
        }
      }
      if (deps.noChecksAfterMs !== undefined && quietSince !== undefined && spec.until === "done" && quiet >= deps.noChecksAfterMs) {
        if (!deps.waitPending && (cur.policy?.state === "pending" || cur.policy?.state === "unknown")) return { reason: "pending", events: all, last: cur };
        if (!unconfirmed(cur)) return { reason: "no-checks", events: all, last: cur };
      }
    } catch (e) {
      const waiting = deps.record === false;
      // The branch verification helpers report these identity errors. Unlike a transient network failure, they
      // require the caller to choose a PR and cannot be reported as a successful result from the previous poll.
      if (waiting && e instanceof PrSelectionError) {
        if (deps.explicitBranch) return { reason: "branch-selection", events: all, error: `${errorLine(e.problem)}; pass --pr <number|url>` };
        // A bad observation must not inherit the previous poll's status, even on timeout.
        return { reason: "error", events: all, error: errorLine(e.problem) };
      }
      if (waiting && cannotHeal(e)) throw e;
      // `dpek wait` ends when it could not read the thing at all (the same call again says the same, or works); a watch in
      // the background only on an answer that stays, else it waits longer before each next look, up to its timeout
      if (waiting ? !prev : endsWatch(e)) {
        if (!waiting) await emit({ kind: "timeout", message: `watch stopped: ${(e as Error).message}` }, label);
        return { reason: "error", events: all, error: errorLine(e) };
      }
      lastError = errorLine(e);
      if (!waiting) {
        if (!failures++) {
          failingSince = now();
          logEvent(root, failingSince, label, `the watch of ${what} could not read Azure DevOps (${lastError}); it keeps trying`);
        }
        skip = backoffRounds(failures, spec.intervalMs);
        // a sign-in that failed stays failed for the life of a client: the next look signs in afresh
        if (!deps.client) {
          try {
            client = repoClientAt(ctx, root).client;
          } catch {
            /* the next look uses the client it had */
          }
        }
      }
    }
    const at = now();
    if (at - start >= spec.timeoutMs) {
      // the last look failed (the PC slept and the network is not back yet): a few more looks before the time-out is the answer
      if (lastError !== undefined && deps.record !== false) {
        if (lastLooks++ < LAST_LOOKS) {
          skip = 0;
          await sleep(LAST_LOOK_MS);
          continue;
        }
        // a comment or a vote is in the PR itself, not in its runs
        const look = spec.pr && spec.until !== "done" ? `dpek pr show --pr ${spec.pr}` : `dpek pipeline status ${spec.pr ? `--pr ${spec.pr}` : `--branch ${spec.branch ?? currentBranch(root)}`}`;
        await emit({ kind: "timeout", message: `watch timed out after ${Math.round(spec.timeoutMs / 60000)} min; ${what} could not be read at the end (${lastError}); look with: ${look}` }, label);
        return { reason: "timeout", events: all, last: prev, lastError };
      }
      // still only runs of the commit before: the line says which commit got no run
      const old = prev?.head ? prev.builds.find((b) => b.earlier) : undefined;
      const why = old && prev && staleMerge(prev) ? "; no run of the current PR merge was listed" : old ? `; no run of the pushed commit ${sha7(prev!.head!)} was listed (the newest run, ${old.name} ${old.state}, is of commit ${sha7(old.commit ?? "")})` : "";
      await emit({ kind: "timeout", message: `watch timed out after ${Math.round(spec.timeoutMs / 60000)} min without the expected event${why}` }, label);
      return { reason: "timeout", events: all, last: prev, lastError };
    }
    // `dpek wait`: the job of the subagent that waits stays fresh on the board (see watchRun.ts)
    if (deps.record === false) heartbeat(ctx, `waiting for ${spec.pr ? `PR !${spec.pr}` : `branch ${spec.branch ?? "current"}`}`);
    await sleep(deps.record !== false ? spec.intervalMs : waitDelay(start, at, spec, deps.earlyRecheck));
    if (deps.stop?.()) return { reason: "stopped", events: all };
  }
}

// ---- start, list, stop ----------------------------------------------------------------

export type Spawner = (root: string, id: string) => number | undefined;

/** Starts `dpek watch _run --id ID` detached; no daemon stays behind (the process ends with the watch). */
export const spawnDetached: Spawner = (root, id) => {
  const child = spawn(process.execPath, [process.argv[1], "watch", "_run", "--id", id], { cwd: resolve(root), detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return child.pid;
};

export const isAlive = (pid: number | undefined): boolean => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * A watch runs when its process lives and the watcher said so lately (its beat, at every poll). A living pid alone is not
 * enough: an entry left by a restart of the PC names a pid that another program has by now. An entry without a beat is of a
 * watcher of an earlier version: it runs when it was started after this PC was.
 */
export function isLive(spec: WatchSpec, now: number, alive: (pid?: number) => boolean = isAlive, bootedAt: number = Date.now() - uptime() * 1000): boolean {
  if (!alive(spec.pid)) return false;
  if (spec.beat === undefined) return spec.started >= bootedAt;
  return now - spec.beat <= Math.max(3 * spec.intervalMs, 5 * 60_000);
}

/** The command line of a process, or undefined when it cannot be read. */
export function commandLineOf(pid: number): string | undefined {
  try {
    if (process.platform === "linux") return readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim() || undefined;
    const r =
      process.platform === "win32"
        ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`], { encoding: "utf8", timeout: 15_000 })
        : spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8", timeout: 5_000 });
    return r.status === 0 ? String(r.stdout).trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

/** The command line is the one `spawnDetached` starts for this watch: only then is the process stopped by its pid. */
export const isWatcherOf = (commandLine: string | undefined, id: string): boolean =>
  !!commandLine && new RegExp(`\\bwatch"?\\s+"?_run"?\\s+"?--id"?\\s+"?${id.replace(/[^\w-]/g, "\\$&")}(?=["\\s]|$)`).test(commandLine);

export const sameRunProject = (a: Pick<AdoRemote, "org" | "project">, b: Pick<AdoRemote, "org" | "project">) =>
  a.org.toLowerCase() === b.org.toLowerCase() && a.project.toLowerCase() === b.project.toLowerCase();

function runInWatchProject(value: string, remote: AdoRemote): number {
  const { run, place } = parseRunAddress(value);
  if (place.org && place.project && !sameRunProject({ org: place.org, project: place.project }, remote))
    throw new DpekError("that build link names another project; run dpek watch in a checkout of that project, or use dpek wait with the full link");
  return run;
}

/** The sign-in message when no credential for this clone's organisation is at hand (no request is made), else undefined. */
export async function signInProblem(ctx: Ctx, run?: string): Promise<string | undefined> {
  const { client } = repoClient(ctx);
  if (run !== undefined) runInWatchProject(run, client.remote);
  try {
    await client.signIn();
    return undefined;
  } catch (e) {
    return String((e as Error)?.message ?? e).split("\n")[0];
  }
}

export interface StartOpts {
  pr?: string;
  branch?: string;
  until?: string;
  notify?: boolean;
  timeout?: string;
  interval?: string;
  client?: string;
  session?: string;
  json?: boolean;
  /** A pipeline run id (or build link), a Robot build id, or `<workspace>/<item>/<job id>`. */
  run?: string;
  robot?: string;
  fabricJob?: string;
}

/**
 * --interval and --timeout of a watch in the background: a look at most every `floorMs` (a shorter interval only adds
 * requests; one look of watch --mine is dozens), and a timeout that leaves room for one look.
 */
export function watchTimes(o: { timeout?: string; interval?: string }, d: { timeoutMs: number; intervalMs: number; floorMs: number }): { timeoutMs: number; intervalMs: number; note?: string } {
  const asked = parseDuration(o.interval ?? `${d.intervalMs / 1000}s`, d.intervalMs, { flag: "--interval", unitRequired: true });
  const intervalMs = Math.max(d.floorMs, asked);
  const timeoutMs = parseDuration(o.timeout, d.timeoutMs, { flag: "--timeout", unitRequired: true });
  if (timeoutMs < intervalMs) {
    const given = o.timeout === undefined ? `the default --timeout of ${flagText(d.timeoutMs)}` : `--timeout ${o.timeout}`;
    throw new DpekError(`${given} ends the watch before it looks again (every ${intervalMs / 1000} s): give a longer one, e.g. --timeout ${flagText(Math.max(2 * 3_600_000, 2 * intervalMs))}`);
  }
  return { timeoutMs, intervalMs, ...(asked < intervalMs ? { note: `--interval ${o.interval} is raised to ${intervalMs / 1000} s (a shorter one only adds requests)` } : {}) };
}

/** A duration as a flag takes it: 30s, 5m, 2h. */
const flagText = (ms: number): string => (ms % 3_600_000 === 0 ? `${ms / 3_600_000}h` : ms % 60_000 === 0 ? `${ms / 60_000}m` : `${Math.round(ms / 1000)}s`);

/** The start line with its note, or the JSON with the note as a field. */
const withNote = (line: string, json: object | undefined, note: string | undefined): string => (json ? JSON.stringify({ ...json, ...(note ? { note } : {}) }) : note ? `${line}\nnote: ${note}` : line);

export function startWatch(
  ctx: Ctx,
  o: StartOpts,
  spawner: Spawner = spawnDetached,
  alive: (pid?: number) => boolean = isAlive,
  register: () => boolean = () => false,
): string {
  if (o.run || o.robot || o.fabricJob) return startRunWatch(ctx, o, spawner, alive, register);
  const { root, client } = repoClient(ctx);
  const until = (o.until ?? "done") as Until;
  if (!UNTILS.includes(until)) throw new DpekError(`--until must be one of ${UNTILS.join(", ")}`);
  if (o.pr && o.branch) throw new DpekError("pass --pr or --branch, not both");
  const pr = o.pr ? prIdIn(client, o.pr) : undefined;
  const branch = pr ? undefined : (o.branch ?? currentBranch(root));
  const now = (ctx.now ?? Date.now)();
  const dup = cloneWatches(ctx.env, root, client.remote).map((w) => w.spec).find((s) => isLive(s, now, alive) && !s.mine && s.pr === pr && s.branch === branch && s.until === until);
  const target = pr ? `PR !${pr}` : `branch ${branch}`;
  const times = watchTimes(o, { timeoutMs: 2 * 3_600_000, intervalMs: 30_000, floorMs: 10_000 });
  // An explicit --client selects an agent. The inferred notification client can also be a developer's VS Code terminal.
  const skipTldr = !!(o.client || agentOf(ctx.env));
  if (dup) {
    const note = skipTldr && !dup.skipTldr ? "the existing watch may update the PR description when it ends" : undefined;
    return withNote(`already watching ${target} (watch ${dup.id}); stop it with: dpek watch stop --id ${dup.id}`, o.json ? { id: dup.id, existing: true } : undefined, note);
  }
  if (o.notify) register(); // dpek:// link for the notification's Open button (per user, no admin)
  const spec = createSpec(root, {
    pr,
    branch,
    until,
    ...(skipTldr ? { skipTldr } : {}),
    notify: !!o.notify,
    timeoutMs: times.timeoutMs,
    intervalMs: times.intervalMs,
    started: now,
    beat: now,
    repo: root,
    client: detectClient(ctx.env, o.client),
    session: o.session ?? ctx.env.DPEK_SESSION_ID ?? ctx.env.OPENCODE_SESSION_ID,
  });
  spec.pid = spawner(root, spec.id);
  writeSpec(root, spec);
  noteClone(ctx.env, root, client.remote);
  const how = `until ${until}${spec.notify ? ", with notification" : ""}; events go to .git/dpek/events.log`;
  return withNote(`watching ${target} in the background (${how}). List: dpek watch list. Stop: dpek watch stop --id ${spec.id}`, o.json ? { id: spec.id, pid: spec.pid, target, until } : undefined, times.note);
}

function startRunWatch(ctx: Ctx, o: StartOpts, spawner: Spawner, alive: (pid?: number) => boolean, register: () => boolean): string {
  const { root, client } = repoClient(ctx);
  if ([o.run, o.robot, o.fabricJob].filter(Boolean).length > 1) throw new DpekError("pass one of --run, --robot or --fabric-job");
  if (o.pr || o.branch) throw new DpekError("--run, --robot and --fabric-job follow one run; do not combine them with --pr or --branch");
  const target: RunTarget = o.fabricJob ? parseFabricJob(o.fabricJob) : { kind: o.robot ? "robot" : "run", build: runInWatchProject((o.robot ?? o.run)!, client.remote) };
  const label = targetLabel(target);
  const times = watchTimes(o, { timeoutMs: 4 * 3_600_000, intervalMs: 30_000, floorMs: 10_000 });
  const now = (ctx.now ?? Date.now)();
  const dup = cloneWatches(ctx.env, root, client.remote).map((w) => w.spec).find((s) => isLive(s, now, alive) && sameTarget(s.target, target) && (!s.runProject || sameRunProject(s.runProject, client.remote)));
  if (dup) return o.json ? JSON.stringify({ id: dup.id, existing: true }) : `already following ${label} (watch ${dup.id}); stop it with: dpek watch stop --id ${dup.id}`;
  if (o.notify) register();
  const spec = createSpec(root, {
    until: "done",
    target,
    ...(target.kind === "fabric" ? {} : { runProject: { org: client.remote.org, project: client.remote.project } }),
    notify: !!o.notify,
    timeoutMs: times.timeoutMs,
    intervalMs: times.intervalMs,
    started: now,
    beat: now,
    repo: root,
    client: detectClient(ctx.env, o.client),
    session: o.session ?? ctx.env.DPEK_SESSION_ID ?? ctx.env.OPENCODE_SESSION_ID,
  });
  spec.pid = spawner(root, spec.id);
  writeSpec(root, spec);
  noteClone(ctx.env, root, client.remote);
  const how = `${spec.notify ? "toast when it ends, with a Fix button on failure" : "no toast"}; events go to .git/dpek/events.log`;
  return withNote(`following ${label} in the background (${how}). List: dpek watch list. Stop: dpek watch stop --id ${spec.id}`, o.json ? { id: spec.id, pid: spec.pid, target: label } : undefined, times.note);
}

export function listWatches(ctx: Ctx, o: { json?: boolean }, alive: (pid?: number) => boolean = isAlive): string {
  const { root, client } = repoClient(ctx);
  const now = (ctx.now ?? Date.now)();
  const rows: { root: string; spec: WatchSpec }[] = [];
  for (const w of cloneWatches(ctx.env, root, client.remote)) {
    const s = w.spec;
    if (isLive(s, now, alive)) rows.push(w);
    // the watch ended without cleaning up: its process is gone, or its time is over. An entry whose pid lives without a
    // fresh beat stays (not listed): its watcher may only be asleep with the PC, and ends itself when its entry is gone
    else if (!alive(s.pid) || (!s.mine && now - s.started > s.timeoutMs + 3 * s.intervalMs)) removeSpec(w.root, s.id);
  }
  if (o.json) return JSON.stringify(rows.map((r) => r.spec));
  if (!rows.length) return "no running watches";
  return rows
    .map(({ root: where, spec: s }) => {
      const what = s.target ? targetLabel(s.target) : s.mine ? `all my PRs, mentions and reviews, every ${Math.round(s.intervalMs / 1000)} s` : `${s.pr ? `PR !${s.pr}` : `branch ${s.branch}`}  until ${s.until}`;
      return `${s.id}  ${what}${s.notify ? "  notify" : ""}  pid ${s.pid}  since ${new Date(s.started).toISOString().slice(0, 16).replace("T", " ")}${where === root ? "" : `  in ${where}`}`;
    })
    .join("\n");
}

/**
 * Stops watches by removing their entries: a watcher ends itself at its next poll when its entry is gone. Its process is
 * stopped at once only when it is provably that watcher: the watch runs (isLive) and the command line of the pid is the
 * watcher's. A pid that is another program by now is never signalled.
 */
export function stopWatches(
  ctx: Ctx,
  o: { id?: string; json?: boolean },
  kill: (pid: number) => void = (p) => process.kill(p),
  alive: (pid?: number) => boolean = isAlive,
  commandLine: (pid: number) => string | undefined = commandLineOf,
): string {
  const { root, client } = repoClient(ctx);
  const now = (ctx.now ?? Date.now)();
  const specs = cloneWatches(ctx.env, root, client.remote).filter((w) => !o.id || w.spec.id === o.id);
  if (o.id && !specs.length) throw new DpekError(`no watch '${o.id}' (see dpek watch list)`);
  const stopped: string[] = [];
  const later: string[] = [];
  const old: string[] = [];
  for (const { root: where, spec: s } of specs) {
    if (!isLive(s, now, alive)) old.push(s.id);
    else if (!isWatcherOf(commandLine(s.pid!), s.id)) later.push(s.id);
    else {
      stopped.push(s.id);
      try {
        kill(s.pid!);
      } catch {
        /* already gone */
      }
    }
    removeSpec(where, s.id);
  }
  if (o.json) return JSON.stringify({ stopped: [...stopped, ...later], ...(old.length ? { removed: old } : {}) });
  const all = [...stopped, ...later];
  const parts = [
    all.length ? `stopped ${all.length} watch(es): ${all.join(", ")}` : "no running watches",
    later.length ? `${later.join(", ")}: its process could not be told apart from another program, so it was not signalled; the watcher ends itself at its next poll` : "",
    old.length ? `removed ${old.length} entr${old.length === 1 ? "y" : "ies"} of a watch that no longer ran (its process was not touched): ${old.join(", ")}` : "",
  ];
  return parts.filter(Boolean).join("; ");
}

/** The runs of a look that ended, for the TL;DR of the pull request: a policy may still say "running" for a moment (prTldr.ts). */
export const finishedRuns = (s: Snapshot | undefined): { id: number; ok: boolean }[] => (s ? currentRuns(s).filter((b) => b.done).map((b) => ({ id: b.id, ok: !b.bad })) : []);

/**
 * A watch of a pull request (or of a branch that has one) saw its runs end: the TL;DR on top of the description says so
 * now, also when nobody is in the chat. Never stops the watch from ending.
 */
async function tldrAfter(ctx: Ctx, r: { reason: string; last?: Snapshot }): Promise<void> {
  if (!r.last?.prId || r.last.prStatus !== "active" || ["timeout", "pending", "stopped", "error"].includes(r.reason) || unconfirmed(r.last)) return;
  try {
    const { root, client } = repoClient(ctx);
    await (await import("./prTldr.js")).refreshTldr(ctx, client, r.last.prId, { root, runs: finishedRuns(r.last) });
  } catch {
    /* the block is a convenience: the watch ends as it would */
  }
}

/** The detached process: dpek watch _run --id ID. */
export async function runDetached(ctx: Ctx, id: string): Promise<void> {
  const { root } = repoClient(ctx);
  const spec = readSpecs(root).find((s) => s.id === id);
  if (!spec) throw new DpekError(`watch '${id}' not found`);
  const beat = () => beatSpec(root, id, (ctx.now ?? Date.now)());
  try {
    await sessionWatch(ctx, spec.session, async (child) => {
      if (spec.target) await (await import("./watchRun.js")).runTargetWatch(child, spec, { beat });
      else {
        const skipTldr = spec.skipTldr || !!agentOf(ctx.env);
        const result = await runWatch(child, spec, { beat });
        if (!skipTldr) await tldrAfter(child, result);
      }
    });
  } finally {
    removeOwnSpec(root, id);
  }
}
