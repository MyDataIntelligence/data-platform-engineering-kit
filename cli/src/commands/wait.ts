import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError, PrSelectionError, WAIT_AGAIN_EXIT } from "../lib/errors.js";
import { parseDuration, parseRunAddress, type PipelinePr } from "../lib/pipeline.js";
import type { AdoClient, AdoRemote } from "../lib/ado.js";
import type { Snapshot, SnapshotReads } from "../lib/watch.js";
import type { reviewSummary } from "../lib/waitReview.js";
import type { Board } from "../lib/jobs.js";
import type { RunPhaseObservation, RunTarget } from "../lib/watchRun.js";

/** The exit code of "still running" in `dpek chat wait` and `dpek pipeline follow`. `dpek wait` itself says "still running" and ends with 0. */
export { WAIT_AGAIN_EXIT };

/** One thing to wait for. */
type Thing =
  | { kind: "run"; target: RunTarget; place?: { org?: string; project?: string } }
  | { kind: "pr"; pr: number; repo?: string; link?: { ref: string; remote: AdoRemote; foreign: boolean } }
  | { kind: "branch"; branch: string }
  | { kind: "job"; board: Board; id: string; task: string }
  | { kind: "tests"; root: string };

/**
 * What one thing came to. "timeout" and "stopped" are not an outcome: the agent waits again, or another thing answered first.
 * "error": the thing could not be read at all; that is never "still running" and never a failed run (exit 1, the cause named).
 */
interface Result {
  what: string;
  reason: "done" | "failed" | "no-checks" | "no-run" | "timeout" | "error" | "stopped";
  message: string;
  failed: boolean;
  /** Only a terminal --until merged observation has a merge verdict. */
  merged?: boolean;
  /** with "timeout": where the thing stands now (queued, preparing, tests running, why no build runs) */
  state?: string;
  /** A bounded wait can explain a pending build policy without reporting a completed outcome. */
  notice?: string;
  /** The caller must choose a PR before this wait can be repeated. */
  needsPr?: boolean;
  /** a pull request (or a branch that has one) whose runs ended: for the TL;DR on top of its description */
  prId?: number;
  runs?: { id: number; ok: boolean }[];
  review?: ReturnType<typeof reviewSummary>;
  branchPipeline?: BranchPipelineOutcome;
}

/** The final, verified branch snapshot for the hook. It has no pipeline names or event history. */
export interface BranchPipelineOutcome {
  state: "succeeded" | "failed" | "partial" | "canceled" | "blocked" | "unknown";
  commit?: string;
  run?: number;
}

const USAGE =
  "usage: dpek wait --run <id|link> | --robot <build> | --fabric-job <ws/item/job> | --pr <n|link> | --branch <b> | --id <story> | --board <name> | --tests (each may repeat) [--first | --all] [--until done|comment|vote|merged] [--review [--failed-log] | --after-push] [--max 90m] [--background]";

/**
 * dpek wait --run <id|link> | --robot <build> | --fabric-job <ws/item/job> | --pr N | --branch B | --id <story> (each may repeat)
 * [--first | --all] [--until done|comment|vote|merged] [--review] [--max 100s] [--interval 30s] [--json]: waits in the foreground until there is an
 * outcome the agent can act on (a run ended, a Fabric job ended, a comment or vote on the PR, a job on the story's board ended)
 * and prints it in one line. With several things (or --id: every open pull request of the story and every open job on its
 * board) they are followed side by side: one line per outcome as it comes; --all (the default) waits for every one, --first
 * stops at the first. Nothing is recorded or notified: the answer is the output. One call waits at most 100 s (under the 120 s
 * shell limit of the agent clients), whatever --max says: without an outcome it prints "still running: <what> (<state>,
 * <how long in total>); next: <the same command>" and ends with 0, never with an error because time passed. The calls of one
 * wait add up (lib/waitMemory.ts). --background: this call runs in a shell without a time limit and waits the whole --max.
 * A thing that cannot be read (not signed in, no such run, no network at the first look) ends the wait with exit 1 and the
 * cause; with --json also `{ done: false, what, error }`.
 */
export async function run(argv: string[], ctx: Ctx, observeBranch?: (outcome: BranchPipelineOutcome) => void): Promise<void> {
  const v = parse(argv, {
    run: { type: "string", multiple: true },
    robot: { type: "string", multiple: true },
    "fabric-job": { type: "string", multiple: true },
    pr: { type: "string", multiple: true },
    branch: { type: "string", multiple: true },
    id: { type: "string" },
    board: { type: "string" },
    tests: { type: "boolean" },
    first: { type: "boolean" },
    all: { type: "boolean" },
    until: { type: "string" },
    review: { type: "boolean" },
    "failed-log": { type: "boolean" },
    "after-push": { type: "boolean" },
    max: { type: "string" },
    interval: { type: "string" },
    background: { type: "boolean" },
    json: { type: "boolean" },
  }).values;
  const list = (x: unknown) => (Array.isArray(x) ? (x as string[]) : typeof x === "string" ? [x] : []);
  const runs = list(v.run), robots = list(v.robot), fabric = list(v["fabric-job"]), prs = list(v.pr), branches = list(v.branch);
  if (!runs.length && !robots.length && !fabric.length && !prs.length && !branches.length && !v.id && !v.board && !v.tests) throw new DpekError(USAGE);
  const afterPush = v["after-push"];
  const review = v.review || afterPush;
  const failedLog = v["failed-log"] || afterPush;
  const mergeOnly = v.until === "merged";
  if (mergeOnly && (!prs.length || runs.length || robots.length || fabric.length || branches.length || v.id || v.board || v.tests || review || failedLog))
    throw new DpekError("--until merged requires one or more --pr targets without review or build flags");
  if (afterPush && v.until !== undefined && v.until !== "done") throw new DpekError("--after-push waits for completion. Use --review for comment or vote events.");
  if (failedLog && !review) throw new DpekError("--failed-log requires --review and only PR targets");
  if (review && (!prs.length || runs.length || robots.length || fabric.length || branches.length || v.id || v.board || v.tests)) throw new DpekError(`${afterPush ? "--after-push" : "--review"} requires --pr and only PR targets`);
  if (v.first && v.all) throw new DpekError("--first or --all, not both");
  if (v.until && !prs.length && !branches.length && !v.id) throw new DpekError("--until is for --pr and --branch; a run waits until it ends");
  const until = (mergeOnly ? "done" : v.until ?? "done") as "done" | "comment" | "vote";
  (await import("../lib/adoCache.js")).readLiveState();
  // under the shell-tool limit of the agent clients (opencode: 300 s), so the agent gets an answer and calls again
  // 100 s: under the shell timeout an agent sets itself (opencode 2.0, Terra: 120 s), so the answer and the card are never cut off
  const wm = await import("../lib/waitMemory.js");
  const askedMs = parseDuration(v.max ?? "100s", wm.SLICE_MS, { flag: "--max", unitRequired: true });
  // one call is one slice: a --max of 90 minutes was cut off by the shell's 120 s limit, with no answer at all
  const maxMs = v.background ? askedMs : Math.min(askedMs, wm.SLICE_MS);
  // at most one REST call per 10 s per thing (the speed rules): a shorter --interval is raised to 10 s
  // a --max shorter than that: one read at the start and one at the end, so the answer comes after --max, not after the interval
  // a slice ends on a poll: four polls per slice (25 s for 100 s), else a 30 s poll made a 100 s wait come back after 120 s,
  // which is the shell limit itself
  const asked = parseDuration(v.interval ?? (mergeOnly && v.background ? "5m" : "30s"), 30_000, { flag: "--interval", unitRequired: true });
  if (mergeOnly && (!Number.isSafeInteger(askedMs) || !Number.isSafeInteger(asked) || asked > 2_147_483_647))
    throw new DpekError("choose a shorter --max or --interval for the merge wait");
  const intervalMs = Math.min(maxMs, Math.max(10_000, v.background ? asked : Math.min(asked, Math.ceil(maxMs / 4))));
  const watch = await import("../lib/watch.js");
  if (!watch.UNTILS.includes(until)) throw new DpekError(`--until must be one of ${watch.UNTILS.join(", ")}, merged`);

  // the slice counts from here on the real clock (the shell's limit is real time), also for a story's lookup and a PR's first
  // checks; a test with its own clock (ctx.sleep) keeps the whole slice for its looks
  const endsAt = ctx.sleep ? undefined : Date.now() + maxMs;
  // a read that has not answered a while after the slice (a silent connection after sleep or a VPN switch) is given up then:
  // the answer still comes within the shell limit. A test with its own clock (ctx.sleep) keeps its reads
  if (!v.background && !ctx.sleep) ctx = { ...ctx, fetch: endsWithSlice(ctx.fetch, maxMs + SLICE_GRACE_MS) };
  const wr = await import("../lib/watchRun.js");
  const runThing = (kind: "run" | "robot") => (ref: string): Thing => {
    const { run, place } = parseRunAddress(ref);
    return { kind: "run", target: { kind, build: run }, ...(place.project ? { place } : {}) };
  };
  const runThings = [...runs.map(runThing("run")), ...robots.map(runThing("robot"))];
  const { parsePrRef } = await import("../lib/pr.js");
  const { monitoringPrLink } = await import("../lib/prRef.js");
  let localRemote: AdoRemote | undefined;
  const mixed = runThings.some((t) => t.kind === "run" && t.place) && runThings.some((t) => t.kind === "run" && !t.place);
  if (prs.some(monitoringPrLink) || mixed) {
    // Identify local addresses without requiring a clone for external link waits.
    try { localRemote = (await import("../lib/context.js")).repoClient(ctx).client.remote; } catch { /* a full link is enough */ }
  }
  const prThing = (ref: string): Extract<Thing, { kind: "pr" }> => {
    const link = monitoringPrLink(ref);
    if (link) {
      const r = link.remote;
      const canonical = `${r.orgUrl}/${encodeURIComponent(r.project)}/_git/${encodeURIComponent(r.repo)}/pullrequest/${link.id}`;
      return { kind: "pr", pr: link.id, link: { ref: canonical, remote: r, foreign: !localRemote || remoteKey(r) !== remoteKey(localRemote) } };
    }
    // Never strip a malformed/non-Azure link to a local PR number.
    if (!/^!?\d+$/.test(ref.trim())) throw new DpekError("--pr needs a number or a full Azure DevOps pull request link");
    return { kind: "pr", pr: parsePrRef(ref.trim()) };
  };
  const addressedPrs = prs.map(prThing);
  const things: Thing[] = [
    ...runThings,
    ...fabric.map((f): Thing => ({ kind: "run", target: wr.parseFabricJob(f) })),
    ...addressedPrs,
    ...branches.map((b): Thing => ({ kind: "branch", branch: b })),
  ];
  if (v.id) things.push(...(await storyThings(ctx, v.id)));
  // the background test run of this folder (dpek test changed --run): a file on this PC, no process, no network
  if (v.tests) {
    const { gitFolders } = await import("../lib/dpekDir.js");
    things.push({ kind: "tests", root: gitFolders(ctx.cwd)?.root ?? (await import("../lib/git.js")).repoRoot(ctx.cwd) });
  }
  // a named board (a task without a story): the open jobs on it; a file on this PC, no repository needed
  if (v.board) {
    const { boardFor, readJobs } = await import("../lib/jobs.js");
    const board = boardFor(ctx, { board: v.board });
    things.push(...readJobs(board).filter((j) => j.state === "queued" || j.state === "running" || j.state === "waiting").map((j): Thing => ({ kind: "job", board, id: j.id, task: j.task })));
  }
  // the same pull request named twice (by --pr and by --id) is followed once
  const seen = new Set<string>();
  const todo = things.filter((t) => {
    const k = keyOf(t, localRemote);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const label = v.id ? `story ${v.id}` : v.board ? `board ${v.board}` : "tests";
  if (!todo.length) return void ctx.out(v.json ? JSON.stringify({ done: true, what: label, failed: false, outcome: "nothing open" }) : `${label}: no open pull request or job to wait for`);

  // the calls of one wait add up: when it started, and the line that says it still runs (exit 0: time passing is no error)
  const now = ctx.now ?? Date.now;
  const waitKey = [ctx.cwd, mergeOnly ? "merged" : until, ...(review ? ["review"] : []), ...(failedLog ? ["failed-log"] : []), ...todo.map((t) => keyOf(t, localRemote)).sort()].join("|");
  const since = wm.waitStart(ctx.env, waitKey, now());
  // Keep the original flags and their order. Text, JSON and errors repeat only the validated PR addresses.
  let prIndex = 0;
  const again = wm.againCommand("wait", argv.flatMap((arg, i) => {
    if (arg === "--pr") return [];
    if (argv[i - 1] !== "--pr" && !arg.startsWith("--pr=")) return [arg];
    const target = addressedPrs[prIndex++];
    return ["--pr", target.link?.ref ?? String(target.pr)];
  }));
  const stillRunning = (open: Result[]) => {
    const at = now();
    wm.waitGoesOn(ctx.env, waitKey, since, at);
    const total = Math.max(0, at - since);
    const sliced = !!v.max && askedMs > maxMs;
    const long = sliced && total >= askedMs ? `; longer than --max ${v.max}: say so in your report` : "";
    // a wait started in a background shell (the opencode plugin advises that) has no time limit: there the whole --max in one call
    const tip = sliced ? " (in a background shell: add --background, it then waits the whole --max in one call)" : "";
    if (v.json) for (const r of open) ctx.out(JSON.stringify({ done: false, what: r.what, state: r.state ?? "running", review: r.review, waitedSeconds: Math.round(total / 1000), next: again }));
    else if (open.length === 1 && open[0].notice) ctx.out(open[0].notice);
    else ctx.out(`still running: ${open.map((r) => `${r.what} (${r.state ?? "running"}, ${wm.elapsedText(total)})`).join(", ")}${long}; next: ${again}${tip}`);
  };

  // a board in the wait: its status card follows every answer, so the user sees the whole board without asking
  const jobBoard = todo.find((t): t is Extract<Thing, { kind: "job" }> => t.kind === "job")?.board;
  const card = async () => {
    if (!jobBoard || v.json) return;
    const { cardText, view } = await import("../lib/jobs.js");
    const { teamLanguage } = await import("../lib/language.js");
    let lang: string | undefined;
    try {
      lang = teamLanguage((await import("../lib/team.js")).loadTeam((await import("../lib/git.js")).repoRoot(ctx.cwd)));
    } catch {
      lang = undefined;
    }
    const now = (ctx.now ?? Date.now)();
    ctx.out(cardText(view(jobBoard, now), lang, now));
  };

  // ---- one thing: the answer exactly as before --------------------------------------------------------------------------
  // a thing that could not be read: the cause and the same command, exit 1 (with --json the line an agent parses as well)
  const unread = (list: Result[]): never => {
    if (v.json) for (const r of list) ctx.out(JSON.stringify({ done: false, what: r.what, error: r.message }));
    const next = list.some((r) => r.needsPr) ? "" : `; next: ${again}`;
    throw new DpekError(list.map((r) => r.message).join("; ") + next);
  };
  const options: WaitOpts = {
    maxMs, endsAt, intervalMs, until, mergeOnly, review, afterPush, failedLog, json: v.json, background: v.background, again,
    quickReview: !!review && until === "done" && v.interval === undefined && (afterPush || (!v.background && v.max === undefined)),
  };
  if (todo.length === 1) {
    const r = await waitOne(ctx, todo[0], { ...options, automaticBranch: !!observeBranch });
    if (r.reason === "timeout") {
      stillRunning([r]);
      return void (await card());
    }
    if (r.reason === "error") unread([r]);
    wm.waitEnded(ctx.env, waitKey, now());
    if (r.branchPipeline) observeBranch?.(r.branchPipeline);
    ctx.out(v.json ? JSON.stringify({ done: true, what: r.what, failed: r.failed, merged: r.merged, outcome: r.reason === "no-checks" ? "no checks" : r.message, review: r.review }) : r.message);
    await card();
    return;
  }

  // ---- several things side by side: one line per outcome as it comes -----------------------------------------------------
  let stopped = false;
  const wakers = new Set<() => void>();
  const sleep = (ms: number) =>
    new Promise<void>((res) => {
      if (stopped) return res();
      if (ctx.sleep) return void ctx.sleep(ms).then(() => res());
      const w = () => {
        clearTimeout(h);
        wakers.delete(w);
        res();
      };
      const h = setTimeout(w, ms);
      wakers.add(w);
    });
  const stopAll = () => {
    stopped = true;
    for (const w of [...wakers]) w();
  };
  const wctx: Ctx = { ...ctx, sleep };
  const answered: Result[] = [];
  const print = (r: Result) => {
    if (v.json) ctx.out(JSON.stringify({ done: true, what: r.what, failed: r.failed, merged: r.merged, outcome: r.reason === "no-checks" ? "no checks" : r.message, review: r.review }));
    else ctx.out(r.message.toLowerCase().includes(r.what.toLowerCase()) ? r.message : `${r.what}: ${r.message}`);
  };
  const labelCounts = new Map<string, number>();
  for (const t of todo) {
    if (t.kind === "run" && t.target.kind !== "fabric") {
      const label = wr.targetLabel(t.target);
      labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
    }
  }
  const scopeLabel = (t: Thing, label: string) => {
    if (t.kind !== "run" || t.target.kind === "fabric" || (labelCounts.get(wr.targetLabel(t.target)) ?? 0) < 2)
      return label;
    const place = t.place ?? localRemote;
    return place?.org && place.project ? `${label} (${place.org}/${place.project})` : `${label} (current project)`;
  };
  const results = await Promise.all(
    todo.map(async (t) => {
      let r: Result;
      try {
        r = await waitOne(wctx, t, { ...options, stop: () => stopped });
      } catch (e) {
        // one pull request this account cannot read (another project, no access) never stops the wait for the others
        if (!mergeOnly && t.kind === "pr" && !t.link && (await import("../lib/crossRepo.js")).cannotRead(e)) {
          ctx.err(`warning: ${whatOf(t, wr.targetLabel)} cannot be read (another project or no access): skipped`);
          return { what: whatOf(t, wr.targetLabel), reason: "stopped" as const, message: "", failed: false };
        }
        // anything else that cannot be read ends the whole wait now: the others stop too, so nothing polls on after the answer
        stopAll();
        if (!watch.cannotHeal(e)) throw e;
        const what = scopeLabel(t, whatOf(t, wr.targetLabel));
        return { what, reason: "error" as const, message: `could not read ${what} (${watch.errorLine(e)})`, failed: false };
      }
      r.what = scopeLabel(t, r.what);
      if (mergeOnly && r.reason === "error") stopAll();
      if (r.reason === "timeout" || r.reason === "stopped" || r.reason === "error") return r;
      if (stopped) return { ...r, reason: "stopped" as const };
      answered.push(r);
      print(r);
      if (v.first) stopAll();
      return r;
    }),
  );
  const failedReads = v.first && answered.length ? [] : results.filter((r) => r.reason === "error");
  if (v.first ? answered.length : results.every((r) => r.reason !== "timeout" && r.reason !== "error")) {
    wm.waitEnded(ctx.env, waitKey, now());
    return void (await card());
  }
  const open = results.filter((r) => r.reason === "timeout");
  if (open.length) stillRunning(open);
  await card();
  if (failedReads.length) unread(failedReads);
}

/**
 * The last look starts at the end of the slice at the latest: it and the state read after it get this long, and the answer
 * still comes within the shell's 120 s.
 */
const SLICE_GRACE_MS = 12_000;

/** A read given up (or not sent) because this call's time was used. */
class SliceEnded extends DpekError {}

/**
 * Every read through `fetchFn` is given up `endsInMs` from now, also while its body comes (its own time limit still applies
 * before that); a read asked for after that is not sent.
 */
function endsWithSlice(fetchFn: typeof fetch, endsInMs: number): typeof fetch {
  const s = Math.round(endsInMs / 1000);
  // no listener on one shared signal per read: more than ten of them make Node warn on stderr
  const out = new Set<AbortController>();
  let ended = false;
  setTimeout(() => {
    ended = true;
    for (const c of out) c.abort(new SliceEnded(`the read did not answer before the end of this wait (${s} s)`));
  }, endsInMs).unref?.();
  return ((input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
    if (ended) return Promise.reject(new SliceEnded(`this wait had used its ${s} s before the read was sent`));
    const c = new AbortController();
    const own = init.signal;
    if (own) own.aborted ? c.abort(own.reason) : own.addEventListener("abort", () => c.abort(own.reason), { once: true });
    out.add(c);
    return fetchFn(input, { ...init, signal: c.signal }).catch((e) => {
      out.delete(c);
      throw e;
    });
  }) as typeof fetch;
}

/** The state in "still running" when the last look failed: what is known is that the thing had not ended at the look before. */
const notRead = (error: string): string => `not read at the last look: ${error}`;

/** Where a run stood at the final poll: use its status and read the timeline for the phase if needed. */
async function runStateNow(ctx: Ctx, client: AdoClient, t: RunTarget, lastError?: string, observed?: RunPhaseObservation): Promise<string> {
  if (lastError) return notRead(lastError);
  if (t.kind === "fabric") return "running";
  try {
    return await (await import("../lib/pipelineView.js")).runPhase(client, t.build, (ctx.now ?? Date.now)(), observed);
  } catch (e) {
    // the last look read it running; only the phase after it found no time left
    if (e instanceof SliceEnded) return "running";
    return notRead((await import("../lib/watch.js")).errorLine(e));
  }
}

/** A thing in a line, as its answers name it. */
function whatOf(t: Thing, label: (r: RunTarget) => string): string {
  if (t.kind === "pr") return `PR !${t.pr}${t.link?.foreign ? ` (${t.link.ref})` : t.repo ? ` (${t.repo})` : ""}`;
  if (t.kind === "branch") return `branch ${t.branch}`;
  if (t.kind === "job") return `job ${t.id} (${t.task})`;
  if (t.kind === "tests") return "the background tests";
  return label(t.target);
}

const remoteKey = (r: AdoRemote): string => JSON.stringify([r.org.toLowerCase(), r.project.toLowerCase(), r.repo.toLowerCase()]);

function keyOf(t: Thing, local?: AdoRemote): string {
  if (t.kind === "pr") {
    const remote = t.link?.foreign ? t.link.remote : t.repo && local ? { ...local, repo: t.repo } : undefined;
    // A numeric PR and its own-repository link share the original wait key, also across consecutive slices.
    return remote ? `pr:${remoteKey(remote)}:${t.pr}` : t.repo ? `pr:${t.repo.toLowerCase()}:${t.pr}` : `pr:${t.pr}`;
  }
  if (t.kind === "branch") return `branch:${t.branch}`;
  if (t.kind === "job") return `job:${t.id}`;
  if (t.kind === "tests") return `tests:${t.root}`;
  const place = t.place;
  const scoped = place?.project && (!local || place.org?.toLowerCase() !== local.org.toLowerCase() ||
    place.project.toLowerCase() !== local.project.toLowerCase());
  return `run:${JSON.stringify(t.target)}${scoped ? `:${JSON.stringify([place.org?.toLowerCase(), place.project?.toLowerCase()])}` : ""}`;
}

/** --id: the story's open pull requests (any repository) and the open jobs on its board. */
async function storyThings(ctx: Ctx, ref: string): Promise<Thing[]> {
  const m = /^(?:AB#)?(\d+)$/i.exec(ref.trim());
  if (!m) throw new DpekError("--id needs a story number (123 or AB#123)");
  const story = Number(m[1]);
  const { repoClient } = await import("../lib/context.js");
  const { storyPrs } = await import("../lib/crossRepo.js");
  const { boardFor, readJobs } = await import("../lib/jobs.js");
  const { client } = repoClient(ctx);
  const unreachable: number[] = [];
  const prs = (await storyPrs(client, story, { unreachable })).filter((p) => p.status === "active");
  for (const id of unreachable) ctx.err(`warning: PR !${id} linked to story ${story} cannot be read (another project or no access): skipped`);
  const board = boardFor(ctx, { id: String(story) });
  const jobs = readJobs(board).filter((j) => j.state === "queued" || j.state === "running" || j.state === "waiting");
  return [
    ...prs.map((p): Thing => ({ kind: "pr", pr: p.pullRequestId, repo: p.repository?.name && p.repository.name.toLowerCase() !== client.remote.repo.toLowerCase() ? p.repository.name : undefined })),
    ...jobs.map((j): Thing => ({ kind: "job", board, id: j.id, task: j.task })),
  ];
}

/** `endsAt`: when the slice of this call ends on the real clock (the looks of a run, a PR or a branch end then). */
interface WaitOpts {
  maxMs: number;
  again: string;
  endsAt?: number;
  intervalMs: number;
  until: "done" | "comment" | "vote";
  review?: boolean;
  afterPush?: boolean;
  mergeOnly?: boolean;
  quickReview?: boolean;
  failedLog?: boolean;
  json?: boolean;
  background?: boolean;
  automaticBranch?: boolean;
  reads?: SnapshotReads;
  stop?: () => boolean;
}

/** What is left of the slice: a story's lookup or a PR's first checks came out of it. */
const left = (o: WaitOpts): number => (o.endsAt === undefined ? o.maxMs : Math.max(0, Math.min(o.maxMs, o.endsAt - Date.now())));

/** One live GET per open PR per poll. A green build or an approved review is not a merge. */
async function waitForMerge(ctx: Ctx, t: Extract<Thing, { kind: "pr" }>, o: WaitOpts): Promise<Result> {
  const { getRequestedPr, matchesPrRepository, samePrRepositoryIds, prClient } = await import("../lib/prRef.js");
  const { errorLine, endsWatch, BACKOFF_MAX_MS } = await import("../lib/watch.js");
  const { client } = prClient(ctx, t.link?.ref);
  const what = whatOf(t, String);
  const now = ctx.now ?? Date.now;
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + left(o);
  const error = (cause: string): Result => ({ what, reason: "error", message: `could not verify ${what} (${cause})`, failed: false });
  let first: Awaited<ReturnType<typeof getRequestedPr>> | undefined;
  let delay = o.intervalMs;
  let state = "active";
  for (;;) {
    if (o.stop?.()) return { what, reason: "stopped", message: "", failed: false };
    try {
      const pr = await getRequestedPr(client, t.pr);
      if (!matchesPrRepository(client, pr, true) || first && !samePrRepositoryIds(first, pr))
        return error("repository or project changed or could not be verified");
      if (!/^refs\/heads\/.+/.test(pr.targetRefName) || first && first.targetRefName !== pr.targetRefName)
        return error("target branch changed or could not be verified");
      first ??= pr;
      const target = pr.targetRefName.slice("refs/heads/".length);
      if (pr.status === "abandoned") return { what, reason: "failed", failed: true, merged: false, message: `${what} abandoned without merging into ${target}` };
      if (pr.status === "completed") {
        const merge = (pr as { mergeStatus?: string }).mergeStatus;
        if (merge && merge !== "succeeded") return error("completion conflicts with the merge status");
        return { what, reason: "done", failed: false, merged: true, message: `${what} merged into ${target}` };
      }
      if (pr.status !== "active") return error("unknown PR status");
      state = `${pr.isDraft ? "draft" : "active"}, waiting for merge into ${target}`;
      delay = o.intervalMs;
    } catch (e) {
      if (e instanceof PrSelectionError) return error(e.problem);
      if (!first || endsWatch(e) || now() >= deadline) return error(errorLine(e));
      delay = Math.max(o.intervalMs, Math.min(BACKOFF_MAX_MS, delay * 2));
    }
    const remaining = deadline - now();
    if (remaining <= 0) return { what, reason: "timeout", message: what, failed: false, state };
    await sleep(Math.min(delay, remaining));
  }
}

// Only the trailing PR command in noBuildReason (policy.ts) is advice. Names can themselves contain "; next:".
const POLICY_NEXT = /; next: dpek [^;\n]+ --pr \d+(?: --draft false| --policy "[^\n]*"| shows what blocks\))?$/;
const linkedPolicyHint = (text: string, ref: string) => text.replace(POLICY_NEXT, `; next: dpek pr checks --pr "${ref}"`);

/** Follows one thing until its outcome, --max, or (with several things and --first) another answer. */
async function waitOne(ctx: Ctx, t: Thing, o: WaitOpts): Promise<Result> {
  // Merge observation must bypass both TL;DR writes and the build, policy and thread reads.
  if (o.mergeOnly && t.kind === "pr") return waitForMerge(ctx, t, o);
  // a pull request whose TL;DR still says green while a new run started (a push after it) says so before the wait
  const foreign = t.kind === "pr" && t.link?.foreign;
  if (!foreign && !o.review && t.kind === "pr" && o.until !== "done")
    await tldrFresh(ctx, t, t.pr, undefined, true);
  const reads: SnapshotReads | undefined = t.kind === "pr" || (t.kind === "branch" && !o.automaticBranch)
    ? o.failedLog ? { wantFailedLog: true } : {} : undefined;
  if (reads && o.review && !o.background && !o.failedLog && o.until === "done") reads.detailedFailures = new Map();
  let r = await waitOnce(ctx, t, { ...o, reads });
  if (t.kind === "pr" && t.link?.foreign) {
    // Policy messages often contain local-repo "next:" commands. Never suggest applying one to the wrong PR.
    const ref = t.link.ref;
    const message = linkedPolicyHint(r.message, ref);
    r = { ...r, message: message.includes(r.what) ? message : `${r.what}: ${message}`, ...(r.notice && !o.review ? { notice: linkedPolicyHint(r.notice, ref) } : {}) };
  }
  if (o.review && reads) {
    // Read-only: the caller gets the same poll's outcome and open threads, without editing the PR or a to-do list.
    const { reviewSummary, reviewText, reviewFailedLog } = await import("../lib/waitReview.js");
    if (r.reason === "error" || r.reason === "stopped" || r.reason === "timeout" && reads.snapshot === undefined) return r;
    // Only fetch the optional passage once at a completed foreground answer; never delay a pending wait slice.
    const failedLog = o.failedLog && r.reason !== "timeout" && !o.stop?.() ? await reviewFailedLog(reads) : undefined;
    const review = reviewSummary(reads, t.kind === "pr" ? t.link?.ref : undefined, failedLog, o.afterPush && !o.json);
    if (!review) return r;
    if (o.json) return { ...r, review };
    const text = reviewText(review);
    if (r.reason !== "timeout") return { ...r, message: `${r.message}\n${text}` };
    // A single pending PR prints its policy notice instead of the state. Keep the same review and read-only wait there.
    return {
      ...r, state: `${r.state ?? "running"}\n${text}`,
      ...(r.notice ? { notice: `${r.notice}\n${text}` } : {}),
    };
  }
  // A linked foreign PR has no local team/board context for these side effects.
  // An automatic observer has no chosen PR to edit, even when the branch currently has one.
  if (foreign || o.automaticBranch) return r;
  // ... and what came out once its runs ended: the block is dpek's, and this is where dpek learns the outcome
  const ended = r.reason !== "timeout" && r.reason !== "stopped" && r.reason !== "error";
  const prId = t.kind === "pr" ? t.pr : t.kind === "branch" ? r.prId : undefined;
  if (ended && prId && (!reads?.snapshot?.prStatus || reads.snapshot.prStatus === "active")) {
    const line = await tldrFresh(ctx, t, prId, r.runs, false, reads?.pr);
    if (typeof line !== "string")
      return { what: r.what, reason: "error", message: `${line.changed}; pass --pr <number|url>`, needsPr: true, failed: false };
    if (line) r = { ...r, message: `${r.message}\n${line}` };
  }
  if (t.kind !== "pr" || r.reason === "timeout" || r.reason === "stopped" || r.reason === "error" ||
      (reads?.snapshot?.prStatus && reads.snapshot.prStatus !== "active")) return r;
  // an outcome on a pull request: its new review threads become to-do points (one read of the threads)
  const { repoClient } = await import("../lib/context.js");
  let client: AdoClient = repoClient(ctx).client;
  if (t.repo) client = (await import("../lib/crossRepo.js")).clientForRepo(ctx, client.remote, t.repo);
  const review = await (await import("../lib/reviewTodos.js")).reviewTodosFor(ctx, client, t.pr, t.repo, reads?.threads);
  return review ? { ...r, message: `${r.message}\n${review}` } : r;
}

/**
 * The TL;DR on top of a pull request's description made fresh (lib/prTldr.ts): only a block that is there, written only
 * when it changed. A branch uses the PR verified by its snapshot. Returns one line for the answer
 * when the block changed. A failed refresh is optional, but a confirmed change of revision invalidates the branch result.
 * Asks Azure DevOps nothing when the team switched the block off.
 */
async function tldrFresh(ctx: Ctx, t: Thing, prId: number | undefined, runs?: { id: number; ok: boolean }[], takeBackGreen = false, observed?: PipelinePr): Promise<string | { changed: string }> {
  try {
    const { repoClient } = await import("../lib/context.js");
    const { root, client: own } = repoClient(ctx);
    const tl = await import("../lib/prTldr.js");
    const team = (await import("../lib/team.js")).loadTeam(root);
    if (!tl.tldrOn(team, (await import("../lib/configHome.js")).readUserSettings(ctx.env))) return "";
    const client = t.kind === "pr" && t.repo ? (await import("../lib/crossRepo.js")).clientForRepo(ctx, own.remote, t.repo) : own;
    if (!prId || (observed && !tl.hasTldr(observed.description))) return "";
    let current = takeBackGreen ? observed : undefined;
    if (t.kind === "branch") {
      if (!observed || observed.pullRequestId !== prId) return "";
      if (!takeBackGreen) {
        const { branchRef } = await import("../lib/ado.js");
        const { verifiedBranchPr } = await import("../lib/prRef.js");
        // Preserve the fresh detail read for a possible write, but do not switch targets or use runs of an older merge.
        const fresh: PipelinePr = await verifiedBranchPr(client, observed, branchRef(t.branch));
        if (fresh.lastMergeSourceCommit?.commitId !== observed.lastMergeSourceCommit?.commitId ||
            fresh.lastMergeCommit?.commitId !== observed.lastMergeCommit?.commitId ||
            fresh.lastMergeTargetCommit?.commitId !== observed.lastMergeTargetCommit?.commitId)
          return { changed: `PR !${prId} changed revision before the result could be confirmed` };
        current = fresh;
      }
    }
    return tl.refreshedLine(prId, await tl.refreshTldr(ctx, client, prId, { root, team, takeBackGreen, pr: current, observed, ...(runs?.length ? { runs } : {}) }));
  } catch (e) {
    if (t.kind === "branch" && e instanceof PrSelectionError) return { changed: e.problem };
    return "";
  }
}

async function waitOnce(ctx: Ctx, t: Thing, o: WaitOpts): Promise<Result> {
  const watch = await import("../lib/watch.js");
  // the background test run: its state file, read every few seconds (no process, no network)
  if (t.kind === "tests") {
    const { backgroundStatus } = await import("../lib/testBackground.js");
    const now = ctx.now ?? Date.now;
    const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const start = now();
    for (;;) {
      const st = backgroundStatus(t.root, now());
      if (!st) return { what: "tests", reason: "done", message: "no background test run in this folder: nothing to wait for", failed: false };
      if (st.state !== "running") return { what: "tests", reason: st.state === "passed" ? "done" : "failed", message: st.text, failed: st.state !== "passed" };
      if (now() - start >= o.maxMs) return { what: "the background tests", reason: "timeout", message: "tests", failed: false, state: "running" };
      (await import("../lib/jobs.js")).heartbeat(ctx, "waiting for the background tests");
      await sleep(Math.min(3_000, o.maxMs));
      if (o.stop?.()) return { what: "tests", reason: "stopped", message: "tests", failed: false };
    }
  }
  // a job on a board first: a file on this PC, no repository needed
  if (t.kind === "job") {
    const { isStale, readJob } = await import("../lib/jobs.js");
    const what = `job ${t.id} (${t.task})`;
    const now = ctx.now ?? Date.now;
    const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const start = now();
    for (;;) {
      // a file on this PC: no REST call
      const j = readJob(t.board, t.id);
      if (!j) return { what, reason: "done", message: `${what}: removed from the board`, failed: false };
      if (j.state === "done" || j.state === "failed") return { what, reason: j.state, message: `${what} ${j.state}${j.last ? `: ${j.last}` : ""}`, failed: j.state === "failed" };
      // a job that waits with a question: back to the orchestrator, which answers it (it has the user's request) or marks it failed
      if (j.state === "waiting") return { what, reason: "done", message: `${what} waits: ${j.question?.text ?? j.reason ?? "for an answer"}${j.question?.choices?.length ? ` (choices: ${j.question.choices.map((c) => c.label).join(" | ")})` : ""}; answer it in its session, or mark it failed`, failed: false };
      // a running job without an update for its stale time: its subagent hangs or stopped; the orchestrator acts (dpek-retry)
      if (isStale(j, now())) return { what, reason: "failed", message: `${what} stale: no update for ${Math.round((now() - Date.parse(j.updatedAt)) / 60000)} min; start it again with dpek-retry or mark it failed`, failed: true };
      if (now() - start >= o.maxMs) return { what, reason: "timeout", message: what, failed: false, state: j.state };
      await sleep(o.intervalMs);
      if (o.stop?.()) return { what, reason: "stopped", message: what, failed: false };
    }
  }

  // a run link of any project (it names organisation and project): no repository needed
  if (t.kind === "run" && t.place?.project) {
    const wr = await import("../lib/watchRun.js");
    const what = wr.targetLabel(t.target);
    const client = await (await import("../lib/pipelineView.js")).runClient(ctx, { project: t.place.project, org: t.place.org });
    const r = await wr.runTargetWatch(ctx, { id: "wait", notify: false, timeoutMs: left(o), intervalMs: o.intervalMs, started: (ctx.now ?? Date.now)(), until: "done", target: t.target }, { record: false, stop: o.stop, client });
    if (r.reason === "timeout") return { what, reason: r.reason, message: what, failed: false, state: await runStateNow(ctx, client, t.target, r.lastError, r.lastBuild) };
    if (r.reason === "stopped") return { what, reason: r.reason, message: what, failed: false };
    if (r.reason === "error") return { what, reason: "error", message: `could not read ${what} (${r.outcome})`, failed: false };
    return { what, reason: r.reason === "failed" ? "failed" : "done", message: r.outcome ?? what, failed: r.reason === "failed" };
  }

  const { repoClient } = await import("../lib/context.js");
  const linked = t.kind === "pr" && t.link?.foreign ? await import("../lib/prRef.js").then(({ prClient }) => prClient(ctx, t.link!.ref)) : undefined;
  const { root, client: own } = linked ? { root: linked.root ?? ctx.cwd, client: linked.client } : repoClient(ctx);
  const base = { id: "wait", notify: false, intervalMs: o.intervalMs, started: (ctx.now ?? Date.now)(), repo: root };

  if (t.kind === "run") {
    const wr = await import("../lib/watchRun.js");
    const what = wr.targetLabel(t.target);
    const r = await wr.runTargetWatch(ctx, { ...base, timeoutMs: left(o), until: "done", target: t.target }, { record: false, stop: o.stop });
    if (r.reason === "timeout") return { what, reason: r.reason, message: what, failed: false, state: await runStateNow(ctx, own, t.target, r.lastError, r.lastBuild) };
    if (r.reason === "stopped") return { what, reason: r.reason, message: what, failed: false };
    if (r.reason === "error") return { what, reason: "error", message: `could not read ${what} (${r.outcome})`, failed: false };
    return { what, reason: r.reason === "failed" ? "failed" : "done", message: r.outcome ?? what, failed: r.reason === "failed" };
  }

  const pr = t.kind === "pr" ? t.pr : undefined;
  const branch = t.kind === "branch" ? t.branch : undefined;
  const what = whatOf(t, (r) => String(r));
  let client: AdoClient = own;
  if (t.kind === "pr" && t.repo) client = (await import("../lib/crossRepo.js")).clientForRepo(ctx, own.remote, t.repo);
  // a PR without any pipeline run and without a build policy: nothing will run, so nothing to wait for (at once)
  const policy = await import("../lib/policy.js");
  let initial: import("../lib/watch.js").Snapshot | undefined;
  const deferDoneFailedDetails = !!(pr && o.review && o.failedLog && o.until === "done");
  if (pr && o.until === "done") {
    try {
      initial = await watch.takeSnapshot(client, root, { pr }, o.reads, { deferFailedDetails: deferDoneFailedDetails });
    } catch (e) {
      // The first observation precedes runWatch. Use the same error result for JSON and multi-PR waits.
      if (e instanceof PrSelectionError) return { what, reason: "error", message: `could not read ${what} (${e.problem})`, failed: false };
      throw e;
    }
    if (initial.prStatus && initial.prStatus !== "active")
      return { what, reason: "done", message: `${what} is ${initial.prStatus}`, failed: false };
    if (!linked && !o.review) await tldrFresh(ctx, t, pr, undefined, true, o.reads?.pr);
    if (!initial.builds.length) {
      const currentPolicy = initial.policy;
      if (currentPolicy?.state === "ready" && currentPolicy.hasBuildPolicies === false)
        return { what, reason: "no-checks", message: `${what}: no checks or build policies, ready for review`, failed: false };
      if (initial.draft && currentPolicy?.summary && currentPolicy.state === "blocked")
        return { what, reason: "no-run", message: `${what}: no build runs: ${currentPolicy.summary}`, failed: false };
    }
  }
  // no pipeline run at all after a minute (a build policy that has not started yet, a branch): nothing to wait for; only runs
  // of the commit before after a minute: those are the answer, unless a build policy still starts one (runWatch)
  // The local job/board belongs to the current checkout, not to an arbitrary foreign PR.
  const pollCtx = linked ? { ...ctx, env: { ...ctx.env, DPEK_BOARD: undefined, DPEK_JOB: undefined, OPENCODE_SESSION_ID: undefined } } : ctx;
  const explicitBranch = t.kind === "branch" && !o.automaticBranch;
  const onFirstSnapshot = explicitBranch ? async () => {
    const selected = o.reads?.pr;
    if (selected) await tldrFresh(ctx, t, selected.pullRequestId, undefined, true, selected);
  } : undefined;
  const w = await watch.runWatch(pollCtx, { ...base, timeoutMs: left(o), pr, branch, until: o.until }, {
    earlyRecheck: o.quickReview && !!initial?.head && initial.builds.length > 0 && initial.builds.every(b => b.freshness === "earlier"),
    record: false, noChecksAfterMs: 60_000, waitPending: o.background, automaticBranch: o.automaticBranch,
    explicitBranch, onFirstSnapshot, client, initial, reads: o.reads, stop: o.stop, deferDoneFailedDetails,
  });
  const { sha7 } = await import("../lib/pipeline.js");
  // the newest run is of an earlier commit than the one that was pushed: its outcome is not the answer, the line names both
  const earlierRun = (snap: typeof w.last) => {
    const b = snap?.head ? snap.builds.find((x) => x.earlier) : undefined;
    if (!b || !snap?.head) return undefined;
    const head = sha7(snap.head);
    const sameSource = b.commit?.toLowerCase() === snap.head.toLowerCase();
    const mixed = watch.currentRuns(snap).length > 0;
    const text = `the newest run, ${b.name} ${b.state}, is ${sameSource ? "for an earlier PR merge" : `of commit ${sha7(b.commit ?? "")}`}`;
    const waiting = mixed ? `not all current runs for commit ${head} are verified yet; ${text}`
      : sameSource && snap.target && snap.mergeTarget && snap.target !== snap.mergeTarget ? `no run for current target ${sha7(snap.target)} yet; the PR merge still names target ${sha7(snap.mergeTarget)}`
      : sameSource ? `no run for the current PR merge yet; ${text}` : `no run for commit ${head} yet; ${text}`;
    return { head, name: b.name, text, mixed, sameSource, waiting };
  };
  if (w.last?.prStatus && w.last.prStatus !== "active")
    return { what, reason: "done", message: `${what} is ${w.last.prStatus}`, failed: false };
  if (w.events.at(-1)?.kind === "no-run") return { what, reason: "no-run", message: w.reason, failed: false };
  if (w.reason === "pending") {
    const old = earlierRun(w.last);
    const why = w.last?.policy?.summary ?? "a current build is not yet verified";
    const summary = why.replace(POLICY_NEXT, "");
    const next = o.review ? o.again : pr ? `dpek pr checks --pr ${pr}` : `dpek wait --branch ${branch}`;
    const missing = old?.mixed ? "not all pipeline runs verified" : old?.sameSource ? "no pipeline run for the current PR merge" : `no pipeline run${old ? ` for commit ${old.head}` : ""}`;
    const advice = o.review || why === summary ? `${summary}; next: ${next}` : why;
    const detail = `${missing} on ${what} after 1 min${old ? ` (${old.text})` : ""}: ${advice}`;
    const state = `${old ? `${old.waiting}; ` : ""}${summary}`;
    return { what, reason: "timeout", message: what, failed: false, state, notice: detail };
  }
  if (w.reason === "no-checks") {
    // the PR's policy evaluations say why nothing runs (queued without an agent, a manual trigger, expired), with the command
    const why = w.last?.policy?.summary ?? (pr ? await policy.whyNoBuild(client, pr) : undefined);
    // only runs of the commit before, and a build policy still has a run to start (or the policies could not be read)
    const old = earlierRun(w.last);
    const next = pr ? `dpek pr checks --pr ${pr}` : `dpek pipeline run --name "${old?.name}"${w.last?.source ? ` --branch ${w.last.source}` : ""}`;
    if (w.last && watch.staleMerge(w.last)) return { what, reason: "no-run", message: watch.noRunForHead(w.last), failed: false };
    if (old) return { what, reason: "no-run", message: `no pipeline run for commit ${old.head} on ${what} after 1 min (${old.text}): ${why ?? `none is listed yet; next: ${next}`}`, failed: false };
    return { what, reason: w.last?.policy?.hasBuildPolicies ? "no-run" : "no-checks", message: why ? `no pipeline run on ${what} after 1 min: ${why}` : `no pipeline run or check on ${what} after 1 min: nothing to wait for`, failed: false };
  }
  if (w.reason === "stopped") return { what, reason: w.reason, message: what, failed: false };
  if (w.reason === "timeout") {
    // where it stands: the runs of the PR or branch that have not ended, else why no build runs
    let state = o.until === "done" ? "no run ended yet" : `no new ${o.until} yet`;
    if (w.lastError) {
      if (o.reads) o.reads.snapshot = undefined;
      return { what, reason: "timeout", message: what, failed: false, state: notRead(w.lastError) };
    }
    try {
      const snap = w.last ?? await watch.takeSnapshot(client, root, { pr, branch }, undefined, { automaticBranch: o.automaticBranch, explicitBranch });
      const open = watch.currentRuns(snap).filter((b) => !b.done);
      const old = earlierRun(snap);
      if (open.length) state = open.map((b) => `${b.name} run ${b.id} ${b.state}`).join(", ");
      else if (snap.policy?.state && snap.policy.state !== "ready") {
        const why = (snap.policy.summary ?? snap.policy.state).replace(POLICY_NEXT, "");
        state = `${old ? `${old.waiting}; ` : ""}${why}`;
      }
      else if (snap.builds.some((b) => b.freshness === "unknown")) state = "could not verify which run belongs to the latest commit";
      else if (old) state = old.waiting;
      else if (watch.staleMerge(snap)) state = "no run for the current PR merge yet";
      else if (pr && o.until === "done") {
        // This is the final poll's policy explanation. A separate lookup would
        // read the PR and policies again after that snapshot's review threads.
        const why = snap.policy?.summary ?? await policy.whyNoBuild(client, pr);
        state = why?.replace(POLICY_NEXT, "") ?? state;
      }
    } catch {
      /* the state is a convenience: the line still says that it runs */
    }
    return { what, reason: "timeout", message: what, failed: false, state };
  }
  if (w.reason === "error" || w.reason === "branch-selection")
    return { what, reason: "error", message: `could not read ${what} (${w.error ?? "error"})`, failed: false, needsPr: w.reason === "branch-selection" };
  // A later comment or vote can follow a policy command. Bind it to the linked PR before joining the events.
  const last = w.events.filter((e) => e.kind !== "timeout").map((e) =>
    e.kind === "policy" && t.kind === "pr" && t.link?.foreign ? linkedPolicyHint(e.message, t.link.ref) : e.message);
  // A pipeline name (for instance "failover") and a previous run are not the outcome of this wait.
  const failed = (o.until === "done" && w.last
    ? watch.currentRuns(w.last).some((b) => b.done && b.bad) || w.last.policy?.state === "blocked"
    : w.events.some((e) => e.kind === "vote" && e.bad));
  const branchPipeline = branch && o.until === "done" && w.last
    ? branchPipelineOutcome(w.last, watch.currentRuns(w.last), watch.unconfirmed(w.last)) : undefined;
  return { what, reason: failed ? "failed" : "done", message: last.length ? last.join("; ") : w.reason, failed, branchPipeline,
    ...(w.last?.prId ? { prId: w.last.prId, runs: watch.finishedRuns(w.last) } : {}) };
}

function branchPipelineOutcome(
  snap: Snapshot, builds: Snapshot["builds"], unconfirmed: boolean,
): BranchPipelineOutcome | undefined {
  if (!builds.length || builds.some((b) => !b.done)) return undefined;
  const commit = snap.head && /^[a-f0-9]{7,64}$/i.test(snap.head) ? snap.head.slice(0, 7) : undefined;
  const failed = builds.find((b) => b.state === "failed");
  if (failed) return { state: "failed", commit, run: Number.isSafeInteger(failed.id) && failed.id > 0 ? failed.id : undefined };
  if (snap.policy?.state === "blocked") return { state: "blocked", commit };
  if (unconfirmed || !commit || builds.some((b) => b.freshness !== "current")) return { state: "unknown", commit };
  const full = builds.every((b) => b.state === "succeeded");
  if (full) return { state: "succeeded", commit };
  if (builds.some((b) => /^(?:canceled|cancelled)$/i.test(b.state))) return { state: "canceled", commit };
  if (builds.every((b) => b.state === "succeeded" || b.state === "partiallySucceeded")) return { state: "partial", commit };
  return { state: "unknown", commit };
}
