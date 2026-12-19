import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError, WAIT_AGAIN_EXIT } from "../lib/errors.js";
import { parseDuration } from "../lib/pipeline.js";
import type { AdoClient } from "../lib/ado.js";
import type { Board } from "../lib/jobs.js";
import type { RunTarget } from "../lib/watchRun.js";

/** The exit code of "still running" in `dpek chat wait` and `dpek pipeline follow`. `dpek wait` itself says "still running" and ends with 0. */
export { WAIT_AGAIN_EXIT };

/** One thing to wait for. */
type Thing =
  | { kind: "run"; target: RunTarget; place?: { org?: string; project?: string } }
  | { kind: "pr"; pr: number; repo?: string }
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
  /** with "timeout": where the thing stands now (queued, preparing, tests running, why no build runs) */
  state?: string;
  /** a pull request (or a branch that has one) whose runs ended: for the TL;DR on top of its description */
  prId?: number;
  runs?: { id: number; ok: boolean }[];
}

const USAGE =
  "usage: dpek wait --run <id|link> | --robot <build> | --fabric-job <ws/item/job> | --pr <n> | --branch <b> | --id <story> | --board <name> | --tests (each may repeat) [--first | --all] [--until done|comment|vote] [--max 90m] [--background]";

/**
 * dpek wait --run <id|link> | --robot <build> | --fabric-job <ws/item/job> | --pr N | --branch B | --id <story> (each may repeat)
 * [--first | --all] [--until done|comment|vote] [--max 100s] [--interval 30s] [--json]: waits in the foreground until there is an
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
export async function run(argv: string[], ctx: Ctx): Promise<void> {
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
    max: { type: "string" },
    interval: { type: "string" },
    background: { type: "boolean" },
    json: { type: "boolean" },
  }).values;
  const list = (x: unknown) => (Array.isArray(x) ? (x as string[]) : typeof x === "string" ? [x] : []);
  const runs = list(v.run), robots = list(v.robot), fabric = list(v["fabric-job"]), prs = list(v.pr), branches = list(v.branch);
  if (!runs.length && !robots.length && !fabric.length && !prs.length && !branches.length && !v.id && !v.board && !v.tests) throw new DpekError(USAGE);
  if (v.first && v.all) throw new DpekError("--first or --all, not both");
  if (v.until && !prs.length && !branches.length && !v.id) throw new DpekError("--until is for --pr and --branch; a run waits until it ends");
  const until = (v.until ?? "done") as "done" | "comment" | "vote";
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
  const asked = parseDuration(v.interval ?? "30s", 30_000, { flag: "--interval", unitRequired: true });
  const intervalMs = Math.min(maxMs, Math.max(10_000, v.background ? asked : Math.min(asked, Math.ceil(maxMs / 4))));
  const watch = await import("../lib/watch.js");
  if (!watch.UNTILS.includes(until)) throw new DpekError(`--until must be one of ${watch.UNTILS.join(", ")}`);

  // the slice counts from here on the real clock (the shell's limit is real time), also for a story's lookup and a PR's first
  // checks; a test with its own clock (ctx.sleep) keeps the whole slice for its looks
  const endsAt = ctx.sleep ? undefined : Date.now() + maxMs;
  // a read that has not answered a while after the slice (a silent connection after sleep or a VPN switch) is given up then:
  // the answer still comes within the shell limit. A test with its own clock (ctx.sleep) keeps its reads
  if (!v.background && !ctx.sleep) ctx = { ...ctx, fetch: endsWithSlice(ctx.fetch, maxMs + SLICE_GRACE_MS) };
  const wr = await import("../lib/watchRun.js");
  const { parseRunRef, runLinkPlace } = await import("../lib/pipeline.js");
  const { parsePrRef } = await import("../lib/pr.js");
  const things: Thing[] = [
    ...runs.map((r): Thing => ({ kind: "run", target: { kind: "run", build: parseRunRef(r) }, place: runLinkPlace(r) })),
    ...robots.map((r): Thing => ({ kind: "run", target: { kind: "robot", build: parseRunRef(r) } })),
    ...fabric.map((f): Thing => ({ kind: "run", target: wr.parseFabricJob(f) })),
    ...prs.map((p): Thing => ({ kind: "pr", pr: parsePrRef(p) })),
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
    const k = keyOf(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const label = v.id ? `story ${v.id}` : v.board ? `board ${v.board}` : "tests";
  if (!todo.length) return void ctx.out(v.json ? JSON.stringify({ done: true, what: label, failed: false, outcome: "nothing open" }) : `${label}: no open pull request or job to wait for`);

  // the calls of one wait add up: when it started, and the line that says it still runs (exit 0: time passing is no error)
  const now = ctx.now ?? Date.now;
  const waitKey = [ctx.cwd, until, ...todo.map(keyOf).sort()].join("|");
  const since = wm.waitStart(ctx.env, waitKey, now());
  const again = wm.againCommand("wait", argv);
  const stillRunning = (open: Result[]) => {
    const at = now();
    wm.waitGoesOn(ctx.env, waitKey, since, at);
    const total = Math.max(0, at - since);
    const sliced = !!v.max && askedMs > maxMs;
    const long = sliced && total >= askedMs ? `; longer than --max ${v.max}: say so in your report` : "";
    // a wait started in a background shell (the opencode plugin advises that) has no time limit: there the whole --max in one call
    const tip = sliced ? " (in a background shell: add --background, it then waits the whole --max in one call)" : "";
    if (v.json) for (const r of open) ctx.out(JSON.stringify({ done: false, what: r.what, state: r.state ?? "running", waitedSeconds: Math.round(total / 1000), next: again }));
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
    throw new DpekError(`${list.map((r) => r.message).join("; ")}; next: ${again}`);
  };
  if (todo.length === 1) {
    const r = await waitOne(ctx, todo[0], { maxMs, endsAt, intervalMs, until });
    if (r.reason === "timeout") {
      stillRunning([r]);
      return void (await card());
    }
    if (r.reason === "error") unread([r]);
    wm.waitEnded(ctx.env, waitKey, now());
    ctx.out(v.json ? JSON.stringify({ done: true, what: r.what, failed: r.failed, outcome: r.reason === "no-checks" ? "no checks" : r.message }) : r.message);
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
    if (v.json) ctx.out(JSON.stringify({ done: true, what: r.what, failed: r.failed, outcome: r.reason === "no-checks" ? "no checks" : r.message }));
    else ctx.out(r.message.toLowerCase().includes(r.what.toLowerCase()) ? r.message : `${r.what}: ${r.message}`);
  };
  const results = await Promise.all(
    todo.map(async (t) => {
      let r: Result;
      try {
        r = await waitOne(wctx, t, { maxMs, endsAt, intervalMs, until, stop: () => stopped });
      } catch (e) {
        // one pull request this account cannot read (another project, no access) never stops the wait for the others
        if (t.kind === "pr" && (await import("../lib/crossRepo.js")).cannotRead(e)) {
          ctx.err(`warning: PR !${t.pr}${t.repo ? ` (${t.repo})` : ""} cannot be read (another project or no access): skipped`);
          return { what: `PR !${t.pr}`, reason: "stopped" as const, message: "", failed: false };
        }
        // anything else that cannot be read ends the whole wait now: the others stop too, so nothing polls on after the answer
        stopAll();
        if (!watch.cannotHeal(e)) throw e;
        const what = whatOf(t, wr.targetLabel);
        return { what, reason: "error" as const, message: `could not read ${what} (${watch.errorLine(e)})`, failed: false };
      }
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

/** Where a run stands when the slice ends: queued, preparing, tests running (one read of the run and one of its timeline). */
async function runStateNow(ctx: Ctx, client: AdoClient, t: RunTarget, lastError?: string): Promise<string> {
  if (lastError) return notRead(lastError);
  if (t.kind === "fabric") return "running";
  try {
    return await (await import("../lib/pipelineView.js")).runPhase(client, t.build, (ctx.now ?? Date.now)());
  } catch (e) {
    // the last look read it running; only the phase after it found no time left
    if (e instanceof SliceEnded) return "running";
    return notRead((await import("../lib/watch.js")).errorLine(e));
  }
}

/** A thing in a line, as its answers name it. */
function whatOf(t: Thing, label: (r: RunTarget) => string): string {
  if (t.kind === "pr") return `PR !${t.pr}${t.repo ? ` (${t.repo})` : ""}`;
  if (t.kind === "branch") return `branch ${t.branch}`;
  if (t.kind === "job") return `job ${t.id} (${t.task})`;
  if (t.kind === "tests") return "the background tests";
  return label(t.target);
}

function keyOf(t: Thing): string {
  if (t.kind === "pr") return `pr:${t.pr}`;
  if (t.kind === "branch") return `branch:${t.branch}`;
  if (t.kind === "job") return `job:${t.id}`;
  if (t.kind === "tests") return `tests:${t.root}`;
  return `run:${JSON.stringify(t.target)}`;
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
  endsAt?: number;
  intervalMs: number;
  until: "done" | "comment" | "vote";
  stop?: () => boolean;
}

/** What is left of the slice: a story's lookup or a PR's first checks came out of it. */
const left = (o: WaitOpts): number => (o.endsAt === undefined ? o.maxMs : Math.max(0, Math.min(o.maxMs, o.endsAt - Date.now())));

/** Follows one thing until its outcome, --max, or (with several things and --first) another answer. */
async function waitOne(ctx: Ctx, t: Thing, o: WaitOpts): Promise<Result> {
  // a pull request whose TL;DR still says green while a new run started (a push after it) says so before the wait
  if (t.kind === "pr" || t.kind === "branch") await tldrFresh(ctx, t, t.kind === "pr" ? t.pr : undefined, undefined, true);
  let r = await waitOnce(ctx, t, o);
  // ... and what came out once its runs ended: the block is dpek's, and this is where dpek learns the outcome
  const ended = r.reason !== "timeout" && r.reason !== "stopped" && r.reason !== "error";
  const prId = t.kind === "pr" ? t.pr : t.kind === "branch" ? r.prId : undefined;
  if (ended && prId) {
    const line = await tldrFresh(ctx, t, prId, r.runs);
    if (line) r = { ...r, message: `${r.message}\n${line}` };
  }
  if (t.kind !== "pr" || r.reason === "timeout" || r.reason === "stopped" || r.reason === "error") return r;
  // an outcome on a pull request: its new review threads become to-do points (one read of the threads)
  const { repoClient } = await import("../lib/context.js");
  let client: AdoClient = repoClient(ctx).client;
  if (t.repo) client = (await import("../lib/crossRepo.js")).clientForRepo(ctx, client.remote, t.repo);
  const review = await (await import("../lib/reviewTodos.js")).reviewTodosFor(ctx, client, t.pr, t.repo);
  return review ? { ...r, message: `${r.message}\n${review}` } : r;
}

/**
 * The TL;DR on top of a pull request's description made fresh (lib/prTldr.ts): only a block that is there, written only
 * when it changed. `prId` undefined: the open pull request of the branch that is waited for. Returns one line for the answer
 * when the block changed; never fails the wait, and asks Azure DevOps nothing when the team switched the block off.
 */
async function tldrFresh(ctx: Ctx, t: Thing, prId: number | undefined, runs?: { id: number; ok: boolean }[], takeBackGreen = false): Promise<string> {
  try {
    const { repoClient } = await import("../lib/context.js");
    const { root, client: own } = repoClient(ctx);
    const tl = await import("../lib/prTldr.js");
    const team = (await import("../lib/team.js")).loadTeam(root);
    if (!tl.tldrOn(team, (await import("../lib/configHome.js")).readUserSettings(ctx.env))) return "";
    const client = t.kind === "pr" && t.repo ? (await import("../lib/crossRepo.js")).clientForRepo(ctx, own.remote, t.repo) : own;
    // the branch's open pull request: the list gives the start of its description, enough to see that it has no block
    const open = prId === undefined && t.kind === "branch" ? await (await import("../lib/ado.js")).findActivePr(client, t.branch) : undefined;
    const id = prId ?? (open && tl.hasTldr(open.description) ? open.pullRequestId : undefined);
    if (!id) return "";
    return tl.refreshedLine(id, await tl.refreshTldr(ctx, client, id, { root, team, takeBackGreen, ...(runs?.length ? { runs } : {}) }));
  } catch {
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
    if (r.reason === "timeout") return { what, reason: r.reason, message: what, failed: false, state: await runStateNow(ctx, client, t.target, r.lastError) };
    if (r.reason === "stopped") return { what, reason: r.reason, message: what, failed: false };
    if (r.reason === "error") return { what, reason: "error", message: `could not read ${what} (${r.outcome})`, failed: false };
    return { what, reason: r.reason === "failed" ? "failed" : "done", message: r.outcome ?? what, failed: r.reason === "failed" };
  }

  const { repoClient } = await import("../lib/context.js");
  const { root, client: own } = repoClient(ctx);
  const base = { id: "wait", notify: false, intervalMs: o.intervalMs, started: (ctx.now ?? Date.now)(), repo: root };

  if (t.kind === "run") {
    const wr = await import("../lib/watchRun.js");
    const what = wr.targetLabel(t.target);
    const r = await wr.runTargetWatch(ctx, { ...base, timeoutMs: left(o), until: "done", target: t.target }, { record: false, stop: o.stop });
    if (r.reason === "timeout") return { what, reason: r.reason, message: what, failed: false, state: await runStateNow(ctx, own, t.target, r.lastError) };
    if (r.reason === "stopped") return { what, reason: r.reason, message: what, failed: false };
    if (r.reason === "error") return { what, reason: "error", message: `could not read ${what} (${r.outcome})`, failed: false };
    return { what, reason: r.reason === "failed" ? "failed" : "done", message: r.outcome ?? what, failed: r.reason === "failed" };
  }



  const pr = t.kind === "pr" ? t.pr : undefined;
  const branch = t.kind === "branch" ? t.branch : undefined;
  const what = pr ? `PR !${pr}${t.kind === "pr" && t.repo ? ` (${t.repo})` : ""}` : `branch ${branch}`;
  let client: AdoClient = own;
  if (t.kind === "pr" && t.repo) client = (await import("../lib/crossRepo.js")).clientForRepo(ctx, own.remote, t.repo);
  // a PR without any pipeline run and without a build policy: nothing will run, so nothing to wait for (at once)
  const policy = await import("../lib/policy.js");
  if (pr && o.until === "done") {
    const [snap, policies] = await Promise.all([watch.takeSnapshot(client, root, { pr }), policy.evaluations(client, pr).catch(() => undefined)]);
    if (!snap.builds.length && policies && !policies.some((x) => x.kind === "build")) return { what, reason: "no-checks", message: `${what}: no checks or build policies, ready for review`, failed: false };
    // a draft: its build validation starts when the PR is published, so there is nothing to wait for (said at once, with the command)
    if (!snap.builds.length && policies) {
      const info = await (await import("../lib/ado.js")).getPr(client, pr).catch(() => undefined);
      const why = info?.isDraft ? policy.noBuildReason({ id: pr, draft: true }, policies) : undefined;
      if (why) return { what, reason: "no-checks", message: `${what}: no build runs: ${why}`, failed: false };
    }
  }
  // no pipeline run at all after a minute (a build policy that has not started yet, a branch): nothing to wait for; only runs
  // of the commit before after a minute: those are the answer, unless a build policy still starts one (runWatch)
  const w = await watch.runWatch(ctx, { ...base, timeoutMs: left(o), pr, branch, until: o.until }, { record: false, noChecksAfterMs: 60_000, client, stop: o.stop });
  const { sha7 } = await import("../lib/pipeline.js");
  // the newest run is of an earlier commit than the one that was pushed: its outcome is not the answer, the line names both
  const earlierRun = (snap: typeof w.last) => {
    const b = snap?.head ? snap.builds.find((x) => x.earlier) : undefined;
    return b && snap?.head ? { head: sha7(snap.head), name: b.name, text: `the newest run, ${b.name} ${b.state}, is of commit ${sha7(b.commit ?? "")}` } : undefined;
  };
  if (w.reason === "no-checks") {
    // the PR's policy evaluations say why nothing runs (queued without an agent, a manual trigger, expired), with the command
    const why = pr ? await policy.whyNoBuild(client, pr) : undefined;
    // only runs of the commit before, and a build policy still has a run to start (or the policies could not be read)
    const old = earlierRun(w.last);
    const next = pr ? `dpek pr checks --pr ${pr}` : `dpek pipeline run --name "${old?.name}"${w.last?.source ? ` --branch ${w.last.source}` : ""}`;
    if (old) return { what, reason: "no-run", message: `no pipeline run for commit ${old.head} on ${what} after 1 min (${old.text}): ${why ?? `none is listed yet; next: ${next}`}`, failed: false };
    return { what, reason: "no-checks", message: why ? `no pipeline run on ${what} after 1 min: ${why}` : `no pipeline run or check on ${what} after 1 min: nothing to wait for`, failed: false };
  }
  if (w.reason === "stopped") return { what, reason: w.reason, message: what, failed: false };
  if (w.reason === "timeout") {
    // where it stands: the runs of the PR or branch that have not ended, else why no build runs
    let state = o.until === "done" ? "no run ended yet" : `no new ${o.until} yet`;
    if (w.lastError) return { what, reason: "timeout", message: what, failed: false, state: notRead(w.lastError) };
    try {
      const snap = await watch.takeSnapshot(client, root, { pr, branch }, o.until === "done");
      const open = snap.builds.filter((b) => !b.done);
      const old = earlierRun(snap);
      if (open.length) state = open.map((b) => `${b.name} run ${b.id} ${b.state}`).join(", ");
      else if (old) state = `no run for commit ${old.head} yet; ${old.text}`;
      else if (pr && o.until === "done") state = (await policy.whyNoBuild(client, pr))?.split("; next:")[0] ?? state;
    } catch {
      /* the state is a convenience: the line still says that it runs */
    }
    return { what, reason: "timeout", message: what, failed: false, state };
  }
  if (w.reason === "error") return { what, reason: "error", message: `could not read ${what} (${w.error ?? "error"})`, failed: false };
  const last = w.events.filter((e) => e.kind !== "timeout").map((e) => e.message);
  const failed = w.events.some((e) => /fail|rejected/i.test(e.message));
  return { what, reason: failed ? "failed" : "done", message: last.length ? last.join("; ") : w.reason, failed, ...(w.last?.prId ? { prId: w.last.prId, runs: watch.finishedRuns(w.last) } : {}) };
}
