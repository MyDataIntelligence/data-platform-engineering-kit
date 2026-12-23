import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main } from "../src/router.js";
import { beatSpec, diffSnapshots, isLive, isWatcherOf, listWatches, logEvent, notifyCommand, readSpecs, removeOwnSpec, runWatch, startWatch, stopWatches, writeSpec, type Snapshot, type WatchSpec } from "../src/lib/watch.js";
import { registerAtLogon, startMine } from "../src/lib/watchMine.js";
import { ctxFor, fakeFetch, makeRepo, tmp, type Route } from "./helpers.js";

const SOURCE = "2".repeat(40);
const MERGE = "a".repeat(40);
const verified = { lastMergeSourceCommit: { commitId: SOURCE }, lastMergeCommit: { commitId: MERGE }, repository: { id: "r1", project: { id: "p1" } } };
const liveRoutes: Route[] = [
  { match: /\/refs\?.*filter=heads%2Ff/, respond: () => ({ body: { value: [{ name: "refs/heads/f", objectId: SOURCE }] } }) },
  { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
];

const build = (id: number, status: string, result?: string) => ({
  id,
  sourceBranch: "refs/pull/5/merge",
  sourceVersion: MERGE,
  buildNumber: `1.${id}`,
  status,
  result,
  queueTime: "2026-01-01T10:00:00Z",
  definition: { id: 3, name: "ci" },
});

/** A PR whose state is driven by the test: each poll of the builds endpoint advances `tick`. */
function world(script: { pushed?: boolean; builds: object[][]; comments?: number[]; votes?: number[]; status?: string[] }) {
  let tick = 0;
  const at = <T>(a: T[] | undefined, d: T): T => (a ? a[Math.min(tick, a.length - 1)] : d);
  const routes: Route[] = [
    ...(script.pushed ? [] : liveRoutes),
    { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: Array.from({ length: at(script.comments, 0) }, (_, i) => ({ id: i + 1, status: "active", comments: [{ id: 1, author: { displayName: "A" }, content: "c" }] })) } }) },
    {
      match: /pullrequests\/5\?/,
      respond: () => ({
        body: { ...(script.pushed ? {} : verified), pullRequestId: 5, status: at(script.status, "active"), sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main", reviewers: [{ displayName: "Anna", vote: at(script.votes, 0) }] },
      }),
    },
    { match: /build\/builds\?/, respond: () => ({ body: { value: at(script.builds, [] as object[]) } }) },
  ];
  // tick advances when a poll finishes: the sleep hook below
  return { routes, next: () => tick++ };
}

function spec(over: Partial<WatchSpec> = {}): WatchSpec {
  return { id: "t1", pr: 5, until: "done", notify: true, timeoutMs: 600_000, intervalMs: 1000, started: 0, ...over };
}

function run(script: Parameters<typeof world>[0], s: WatchSpec) {
  const { dir } = makeRepo();
  const w = world(script);
  const { ctx, lines } = ctxFor(dir, fakeFetch(w.routes).fn);
  let t = 0;
  ctx.now = () => t;
  ctx.sleep = async (ms) => {
    t += ms;
    w.next();
  };
  const notes: string[] = [];
  return { dir, ctx, lines, notes, go: () => runWatch(ctx, s, { notifier: (title, m) => (notes.push(`${title}|${m}`), true) }) };
}

describe("watch poller (fake clock)", () => {
  it("ends with a notification and an events.log line when the build finishes", async () => {
    const r = run({ builds: [[build(1, "inProgress")], [build(1, "inProgress")], [build(1, "completed", "succeeded")]] }, spec());
    const res = await r.go();
    expect(res.reason).toContain("ci #1.1 finished: succeeded");
    // a green run the developer follows: level 2, its title says what it is
    expect(r.notes).toEqual(["Run groen|PR !5: ci #1.1 finished: succeeded (commit 2222222)"]);
    const log = readFileSync(join(r.dir, ".git", "dpek", "events.log"), "utf8");
    expect(log).toMatch(/\tpr\/5\tPR !5: ci #1\.1 finished: succeeded \(commit 2222222\)\n$/);
  });

  it("until comment: ignores the build, stops at the first new comment", async () => {
    const r = run({ builds: [[build(1, "inProgress")], [build(1, "completed", "failed")], [build(1, "completed", "failed")]], comments: [1, 1, 3] }, spec({ until: "comment" }));
    const res = await r.go();
    expect(res.events.map((e) => e.kind)).toEqual(["build", "comment"]);
    expect(res.reason).toBe("PR !5: 2 new comment(s)");
  });

  it("until vote: reports who voted what", async () => {
    const r = run({ builds: [[build(1, "inProgress")]], votes: [0, 0, 10] }, spec({ until: "vote", notify: false }));
    const res = await r.go();
    expect(res.reason).toBe("PR !5: Anna voted approved");
    expect(r.notes).toEqual([]);
  });

  it("stops when the PR is closed and when the timeout passes", async () => {
    const closed = run({ builds: [[build(1, "inProgress")]], status: ["active", "completed"] }, spec());
    expect((await closed.go()).reason).toBe("PR !5 is now completed");
    const slow = run({ builds: [[build(1, "inProgress")]] }, spec({ timeoutMs: 5000 }));
    const res = await slow.go();
    expect(res.reason).toBe("timeout");
    expect(slow.notes[0]).toContain("timed out");
  });

  it("an already finished pipeline counts at once", async () => {
    const r = run({ builds: [[build(1, "completed", "succeeded")]] }, spec());
    expect((await r.go()).reason).toContain("already finished");
  });

  /** PR 5 right after a push of NEW: Azure Repos pull request runs, which name only the merge commit they built. */
  const OLD = "1".repeat(40);
  const NEW = "2".repeat(40);
  const of = (id: number, sha: string, status: string, result?: string) => ({
    ...build(id, status, result),
    sourceBranch: "refs/pull/5/merge",
    sourceVersion: `${sha.slice(0, 2)}${"f".repeat(38)}`,
    reason: "pullRequest",
    triggerInfo: { "pr.number": "5", "pr.isFork": "False", "pr.triggerRepository": "r1", "pr.triggerRepository.Type": "TfsGit" },
    repository: { id: "r1", name: "test-repo", type: "TfsGit" },
  });
  function pushed(builds: object[][], policy: string) {
    const w = world({ builds, pushed: true });
    const counts = { refs: 0, policies: 0 };
    w.routes.push(
      { match: /\/refs\?.*filter=heads%2Ff/, respond: () => (counts.refs++, { body: { value: [{ name: "refs/heads/f", objectId: NEW }] } }) },
      // the merge commit: Azure DevOps merged the source (its second parent) into the target
      { match: /git\/repositories\/r1\/commits\//, respond: (c) => ({ body: { parents: ["a".repeat(40), /commits\/(\w)/.exec(c.url)![1].repeat(40)] } }) },
      { match: /policy\/evaluations/, respond: () => (counts.policies++, { body: { value: [{ evaluationId: "e1", status: policy, context: { buildId: policy === "approved" && builds.length > 1 ? 2 : undefined }, configuration: { isBlocking: true, type: { displayName: "Build" }, settings: { displayName: "ci" } } }] } }) },
      { match: /git\/repositories\/[^/?]+\?/, respond: () => ({ body: { id: "r1", project: { id: "p1" } } }) },
    );
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch(w.routes).fn);
    let t = 0;
    ctx.now = () => t;
    ctx.sleep = async (ms) => {
      t += ms;
      w.next();
    };
    const notes: string[] = [];
    return { dir, counts, notes, go: (s: WatchSpec) => runWatch(ctx, s, { notifier: (_t, m) => (notes.push(m), true) }) };
  }

  it("a finished run of the commit before the push is no event; the run of the pushed commit is, with its commit", async () => {
    const p = pushed([[of(1, OLD, "completed", "failed")], [of(1, OLD, "completed", "failed")], [of(2, NEW, "inProgress")], [of(2, NEW, "completed", "succeeded")]], "approved");
    const res = await p.go(spec());
    expect(p.notes).toEqual(["PR !5: ci #1.2 finished: succeeded (commit 2222222)"]);
    expect(res.reason).toBe("PR !5: ci #1.2 finished: succeeded (commit 2222222)");
    // each poll checks the current branch once, including a running build
    expect(p.counts.refs).toBe(4);
  });

  it("in the background: the pushed commit gets no run and no build policy starts one, so after a minute the run before is the event, with both commits", async () => {
    const p = pushed([[of(1, OLD, "completed", "failed")]], "approved");
    const res = await p.go(spec({ intervalMs: 30_000 }));
    expect(p.notes).toEqual(["PR !5: no pipeline run was started for the pushed commit 2222222; the newest: ci failed (commit 1111111)"]);
    expect(res.reason).toBe(p.notes[0]);
    expect(readFileSync(join(p.dir, ".git", "dpek", "events.log"), "utf8")).toContain("no pipeline run was started for the pushed commit 2222222");
  });

  it("in the background: a build policy that stays queued keeps the watch waiting; its time-out names both commits, and the policies are asked at most once a minute", async () => {
    const p = pushed([[of(1, OLD, "completed", "failed")]], "queued");
    const res = await p.go(spec({ intervalMs: 30_000, timeoutMs: 600_000 }));
    expect(res.reason).toBe("timeout");
    expect(p.notes).toEqual(["watch timed out after 10 min without the expected event; no run of the pushed commit 2222222 was listed (the newest run, ci failed, is of commit 1111111)"]);
    expect(p.counts.policies).toBeLessThanOrEqual(10);
  });

  it("prints when no OS notification can be shown", async () => {
    const { dir } = makeRepo();
    const w = world({ builds: [[build(1, "completed", "succeeded")]] });
    const { ctx, lines } = ctxFor(dir, fakeFetch(w.routes).fn);
    let t = 0;
    ctx.now = () => t;
    ctx.sleep = async (ms) => void (t += ms);
    await runWatch(ctx, spec(), { notifier: () => false });
    expect(lines.join("\n")).toContain("already finished");
  });
});

describe("a watch in the background and a network gap", () => {
  /** PR 5 whose build list cannot be read from 30 s to `gapUntil`; the build fails during the gap. */
  function gap(gapUntil: number, fail: () => { status: number; body: object } = () => ({ status: 500, body: { message: "Gateway Timeout" } })) {
    const { dir } = makeRepo();
    let t = 0;
    let reads = 0;
    const routes: Route[] = [
      ...liveRoutes,
      { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [] } }) },
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...verified, pullRequestId: 5, status: "active", sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main", reviewers: [] } }) },
      { match: /build\/builds\?/, respond: () => (reads++, t > 0 && t < gapUntil ? fail() : { body: { value: [t ? build(1, "completed", "failed") : build(1, "inProgress")] } }) },
    ];
    const { ctx } = ctxFor(dir, fakeFetch(routes).fn);
    ctx.now = () => t;
    ctx.sleep = async (ms) => void (t += ms);
    const notes: string[] = [];
    const log = () => readFileSync(join(dir, ".git", "dpek", "events.log"), "utf8").trim().split("\n").map((l) => l.split("\t").slice(1).join("\t"));
    return { ctx, notes, log, reads: () => reads, go: (s: WatchSpec) => runWatch(ctx, s, { notifier: (_t, m) => (notes.push(m), true) }) };
  }

  it("does not end after five failed polls: it waits longer between looks, says so once, and reports the build that failed during the gap", async () => {
    const g = gap(20 * 60_000);
    const res = await g.go(spec({ intervalMs: 30_000, timeoutMs: 2 * 3_600_000 }));
    expect(res.reason).toBe("PR !5: ci #1.1 finished: failed (commit 2222222)");
    expect(g.notes).toEqual(["PR !5: ci #1.1 finished: failed (commit 2222222)"]);
    // 40 polls of 30 s without the back-off; with it a handful
    expect(g.reads()).toBeLessThan(10);
    expect(g.log()).toEqual([
      "pr/5\tthe watch of PR !5 could not read Azure DevOps (Azure DevOps GET build/builds failed (500): Gateway Timeout); it keeps trying",
      expect.stringMatching(/^pr\/5\tthe watch of PR !5 reads Azure DevOps again \(after \d+ min\)$/),
      "pr/5\tPR !5: ci #1.1 finished: failed (commit 2222222)",
    ]);
  });

  it("an answer that stays (the PR is not there) ends it at once, with its line in events.log", async () => {
    const g = gap(Infinity, () => ({ status: 404, body: { message: "The pull request does not exist." } }));
    const res = await g.go(spec({ intervalMs: 30_000 }));
    expect(res.reason).toBe("error");
    expect(g.reads()).toBe(2);
    expect(g.log()).toEqual([expect.stringMatching(/^pr\/5\twatch stopped: .*\(404\)/)]);
  });

  /** az fails while `azDown()` says so: with no network (it cannot reach the sign-in host), or because it has no sign-in. */
  function signIn(azDown: (t: number) => string | undefined) {
    const { dir } = makeRepo();
    let t = 0;
    const routes: Route[] = [
      ...liveRoutes,
      { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [] } }) },
      { match: /pullrequests\/5\?/, respond: () => ({ body: { ...verified, pullRequestId: 5, status: "active", sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main", reviewers: [] } }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [t > 6 * 60_000 ? build(1, "completed", "succeeded") : build(1, "inProgress")] } }) },
    ];
    const { ctx } = ctxFor(dir, fakeFetch(routes).fn);
    delete ctx.env.DPEK_ADO_PAT;
    const base = ctx.exec!;
    ctx.exec = (cmd, args, input) => {
      if (cmd === "git" && args[0] === "credential") throw new Error("no credential helper in a test");
      if (cmd !== "az") return base(cmd, args, input);
      const down = azDown(t);
      if (down) throw new Error(down);
      return JSON.stringify({ accessToken: "synthetic-token", expires_on: Math.floor(t / 1000) + 130 });
    };
    ctx.now = () => t;
    ctx.sleep = async (ms) => void (t += ms);
    return { ctx, dir, go: (s: WatchSpec) => runWatch(ctx, s, { notifier: () => true }) };
  }

  it("a sign-in that fails because az cannot reach the network keeps it going; one that az refuses ends it", async () => {
    const offline = "HTTPSConnectionPool(host='login.microsoftonline.com', port=443): Max retries exceeded (Failed to establish a new connection)";
    const woke = signIn((t) => (t > 0 && t < 5 * 60_000 ? offline : undefined));
    expect((await woke.go(spec({ intervalMs: 30_000 }))).reason).toBe("PR !5: ci #1.1 finished: succeeded (commit 2222222)");
    const out = signIn((t) => (t > 0 ? "Please run 'az login' to setup account." : undefined));
    const res = await out.go(spec({ intervalMs: 30_000 }));
    expect(res).toMatchObject({ reason: "error", error: "not signed in to Azure DevOps: run 'az login' or set DPEK_ADO_PAT" });
  });
});

describe("a watch in the background and a night of sleep", () => {
  const NIGHT = 14 * 3_600_000;
  /** PR 5: the laptop sleeps 14 h after the look at 30 s; the build fails in the night; no network until `netBack` after waking. */
  function night(netBack: number) {
    const { dir } = makeRepo();
    let t = 0;
    const offline = () => {
      if (t > NIGHT && t < NIGHT + netBack) throw new TypeError("fetch failed");
    };
    const routes: Route[] = [
      ...liveRoutes,
      { match: /pullrequests\/5\/threads/, respond: () => (offline(), { body: { value: [] } }) },
      { match: /pullrequests\/5\?/, respond: () => (offline(), { body: { ...verified, pullRequestId: 5, status: "active", sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main", reviewers: [] } }) },
      { match: /build\/builds\?/, respond: () => (offline(), { body: { value: [t > NIGHT ? build(1, "completed", "failed") : build(1, "inProgress")] } }) },
    ];
    const { ctx } = ctxFor(dir, fakeFetch(routes).fn);
    ctx.now = () => t;
    ctx.sleep = async (ms) => void (t += t === 30_000 ? NIGHT : ms);
    const notes: string[] = [];
    return { notes, go: (over: Partial<WatchSpec> = {}) => runWatch(ctx, spec({ intervalMs: 30_000, timeoutMs: 2 * 3_600_000, ...over }), { notifier: (_t, m) => (notes.push(m), true) }) };
  }

  it("the first look after waking fails (no network yet): it looks again before it says timed out, and reports the build that failed in the night", async () => {
    const n = night(60_000);
    const res = await n.go();
    expect(res.reason).toBe("PR !5: ci #1.1 finished: failed (commit 2222222)");
    expect(n.notes).toEqual(["PR !5: ci #1.1 finished: failed (commit 2222222)"]);
  });

  it("when the last looks fail as well it says the PR could not be read, never that nothing happened", async () => {
    const n = night(Infinity);
    const res = await n.go();
    expect(res.reason).toBe("timeout");
    expect(n.notes).toEqual([expect.stringMatching(/^watch timed out after 120 min; PR !5 could not be read at the end \(.+\); look with: dpek pipeline status --pr 5$/)]);
    // a watch for a comment or a vote points to the PR itself: its runs do not show them
    const vote = night(Infinity);
    await vote.go({ until: "vote" });
    expect(vote.notes).toEqual([expect.stringMatching(/; look with: dpek pr show --pr 5$/)]);
  });
});

describe("diffSnapshots", () => {
  const base: Snapshot = { prId: 5, prStatus: "active", builds: [], comments: 0, votes: {} };
  it("reports votes and comments only after the first look", () => {
    expect(diffSnapshots(undefined, { ...base, comments: 4, votes: { A: -10 } })).toEqual([]);
    const ev = diffSnapshots(base, { ...base, comments: 1, votes: { A: -5 } });
    expect(ev.map((e) => e.message)).toEqual(["PR !5: 1 new comment(s)", "PR !5: A voted waiting for the author"]);
  });
});

describe("notification commands", () => {
  it("uses the platform's own tool and quotes the text", () => {
    expect(notifyCommand("darwin", 'a "t"', "m")!.args[1]).toBe('display notification "m" with title "a \\"t\\""');
    expect(notifyCommand("linux", "t", "m")).toEqual({ cmd: "notify-send", args: ["t", "m"] });
    const w = notifyCommand("win32", "t", "it's done")!;
    expect(w.cmd).toBe("powershell.exe");
    expect(w.args.at(-1)).toContain("'it''s done'");
    expect(notifyCommand("aix", "t", "m")).toBeUndefined();
  });
});

describe("dpek watch --interval / --timeout units", () => {
  it("accepts 30s, 5m and 1h and refuses a bare number with a hint (live: 5 meant 5 minutes)", () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const spawner = () => 1;
    const alive = () => true;
    expect(() => startWatch(ctx, { pr: "5", interval: "5" }, spawner, alive)).toThrow(/--interval '5' needs a unit: 5s, 5m or 5h/);
    expect(() => startWatch(ctx, { pr: "5", timeout: "3" }, spawner, alive)).toThrow(/--timeout '3' needs a unit/);
    for (const [i, ms] of [["30s", 30_000], ["5m", 300_000], ["1h", 3_600_000]] as const) {
      startWatch(ctx, { pr: String(10 + ms / 1000), interval: i }, spawner, alive);
    }
    expect(readSpecs(dir).map((x: any) => x.intervalMs).sort((a: number, b: number) => a - b)).toEqual([30_000, 300_000, 3_600_000]);
  });

  it("an interval under 10 s (60 s for --mine) is raised with a note; a timeout that ends before the next look is refused", () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const spawner = () => 1;
    const alive = () => true;
    expect(startWatch(ctx, { pr: "5", interval: "0s" }, spawner, alive)).toMatch(/\nnote: --interval 0s is raised to 10 s \(a shorter one only adds requests\)$/);
    expect(JSON.parse(startWatch(ctx, { run: "77", interval: "1s", json: true }, spawner, alive))).toMatchObject({ note: "--interval 1s is raised to 10 s (a shorter one only adds requests)" });
    expect(startMine(ctx, { interval: "5s" }, spawner, alive)).toContain("every 60 s");
    expect(readSpecs(dir).map((x) => x.intervalMs).sort((a, b) => a - b)).toEqual([10_000, 10_000, 60_000]);
    expect(() => startWatch(ctx, { pr: "6", timeout: "0s" }, spawner, alive)).toThrow("--timeout 0s ends the watch before it looks again (every 30 s): give a longer one, e.g. --timeout 2h");
    expect(() => startWatch(ctx, { pr: "6", timeout: "20s", interval: "30s" }, spawner, alive)).toThrow(/--timeout 20s ends the watch before it looks again/);
    expect(() => startWatch(ctx, { run: "78", interval: "5h" }, spawner, alive)).toThrow("the default --timeout of 4h ends the watch before it looks again (every 18000 s): give a longer one, e.g. --timeout 10h");
    const written: string[][] = [];
    registerAtLogon(ctx, "5s", "win32", "node", "cli.js", (a) => (written.push(a), { status: 0 }));
    expect(written[0].join(" ")).toContain("watch --mine --notify --interval 60s");
  });
});

describe("dpek watch start, list, stop", () => {
  it("keeps every PR and run when starts in the same millisecond pick the same id", () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    ctx.now = () => 1_780_000_000_000;
    const spawned: string[] = [];
    const spawner = (_root: string, id: string) => 5000 + spawned.push(id);
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      startWatch(ctx, { pr: "17" }, spawner, () => true);
      startWatch(ctx, { run: "200" }, spawner, () => true);
      startWatch(ctx, { pr: "18" }, spawner, () => true);
    } finally {
      random.mockRestore();
    }
    const specs = readSpecs(dir).sort((a, b) => a.pid! - b.pid!);
    expect(new Set(spawned).size).toBe(3);
    expect(specs.map((s) => s.id)).toEqual(spawned);
    expect(specs[0].pr).toBe(17);
    expect(specs[1].target).toEqual({ kind: "run", build: 200 });
    expect(specs[2].pr).toBe(18);
  });

  it("a second clone of the same repository lists and stops a watch of the first, and starts no second watch --mine", () => {
    const one = makeRepo().dir;
    const two = makeRepo().dir; // the same remote
    const c1 = ctxFor(one, fakeFetch([]).fn).ctx;
    const c2 = { ...ctxFor(two, fakeFetch([]).fn).ctx, env: c1.env };
    const spawned: string[] = [];
    const spawner = (_root: string, id: string) => (spawned.push(id), 4242);
    const alive = () => true;
    startWatch(c1, { pr: "7" }, spawner, alive);
    startMine(c1, {}, spawner, alive);
    const [pr7] = readSpecs(one).filter((s) => s.pr === 7);
    const list = listWatches(c2, {}, alive);
    expect(list).toContain(`${pr7.id}  PR !7  until done  pid 4242`);
    expect(list).toMatch(/pid 4242 {2}since \S+ \S+ {2}in \S.*work$/m);
    expect(JSON.parse(listWatches(c2, { json: true }, alive))).toHaveLength(2);
    expect(startMine(c2, {}, spawner, alive)).toMatch(/^already watching everything that needs you \(watch mine in \S.*work\); stop it with: dpek watch stop --id mine$/);
    expect(startWatch(c2, { pr: "7" }, spawner, alive)).toContain("already watching PR !7");
    expect(spawned).toHaveLength(2);
    const killed: number[] = [];
    expect(stopWatches(c2, { id: pr7.id }, (p) => killed.push(p), alive, () => `node cli.js watch _run --id ${pr7.id}`)).toBe(`stopped 1 watch(es): ${pr7.id}`);
    expect(killed).toEqual([4242]);
    expect(readSpecs(one).map((s) => s.id)).toEqual(["mine"]);
  });

  it("starts one detached watcher per target, lists and stops it", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    const spawned: string[] = [];
    const spawner = (_root: string, id: string) => (spawned.push(id), 4242);
    const alive = () => true;
    const first = startWatch(ctx, { pr: "5", notify: true, timeout: "30m" }, spawner, alive);
    expect(first).toContain("watching PR !5 in the background");
    expect(startWatch(ctx, { pr: "5" }, spawner, alive)).toContain("already watching PR !5");
    expect(spawned).toHaveLength(1);
    const [s] = readSpecs(dir);
    expect(s).toMatchObject({ pr: 5, until: "done", notify: true, timeoutMs: 1_800_000, pid: 4242 });
    expect(listWatches(ctx, {}, alive)).toContain(`${s.id}  PR !5  until done  notify  pid 4242`);
    const killed: number[] = [];
    // the process is stopped by its pid only when its command line is this watcher's
    expect(stopWatches(ctx, { id: s.id }, (p) => killed.push(p), alive, () => `"C:\\Program Files\\nodejs\\node.exe" C:\\dpek\\cli.js watch _run --id ${s.id}`)).toBe(`stopped 1 watch(es): ${s.id}`);
    expect(killed).toEqual([4242]);
    expect(readSpecs(dir)).toEqual([]);
    expect(lines).toEqual([]);
  });

  /** What a restart of the PC leaves: the entry of a watch that ran a day ago, and its pid is another program's by now. */
  const NOW = Date.parse("2026-12-07T10:00:00Z");
  function leftover(over: Partial<WatchSpec> = {}) {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    ctx.now = () => NOW;
    const day = 24 * 3_600_000;
    writeSpec(dir, { id: "oldwatch01", pr: 5, until: "done", notify: false, timeoutMs: 2 * day, intervalMs: 30_000, started: NOW - day, beat: NOW - day, pid: 4242, ...over });
    return { dir, ctx, now: NOW };
  }
  const foreign = () => true; // the pid lives: it is some other program

  it("an entry left by a restart whose pid another program has: not listed, no reason to refuse a new watch, and that program is never stopped", () => {
    const { dir, ctx } = leftover();
    expect(listWatches(ctx, {}, foreign)).toBe("no running watches");
    const spawned: string[] = [];
    expect(startWatch(ctx, { pr: "5" }, (_r, id) => (spawned.push(id), 99), foreign)).toContain("watching PR !5 in the background");
    expect(spawned).toHaveLength(1);
    const killed: number[] = [];
    const out = stopWatches(ctx, { id: "oldwatch01" }, (p) => killed.push(p), foreign, () => "C:\\Windows\\System32\\svchost.exe -k netsvcs");
    expect(killed).toEqual([]);
    expect(out).toBe("no running watches; removed 1 entry of a watch that no longer ran (its process was not touched): oldwatch01");
    expect(readSpecs(dir).map((x) => x.id)).toEqual(spawned);
  });

  it("a running watch whose pid cannot be told apart from another program is not signalled: its entry goes and the watcher ends itself", () => {
    const { dir, ctx } = leftover({ beat: NOW - 10_000 });
    expect(listWatches(ctx, {}, foreign)).toContain("oldwatch01  PR !5  until done  pid 4242");
    const killed: number[] = [];
    const out = stopWatches(ctx, {}, (p) => killed.push(p), foreign, () => undefined);
    expect(killed).toEqual([]);
    expect(out).toContain("stopped 1 watch(es): oldwatch01; oldwatch01: its process could not be told apart from another program, so it was not signalled; the watcher ends itself at its next poll");
    expect(readSpecs(dir)).toEqual([]);
  });

  it("the watcher's beat: it writes the time and its own pid, and says no when its entry is gone or is another watcher's", async () => {
    const { dir, ctx, now } = leftover({ pid: undefined });
    expect(beatSpec(dir, "oldwatch01", now, 31)).toBe(true);
    expect(readSpecs(dir)[0]).toMatchObject({ pid: 31, beat: now });
    // a newer watcher took the entry over (watch --mine started again): this one stops, and leaves the entry alone
    expect(beatSpec(dir, "oldwatch01", now, 32)).toBe(false);
    removeOwnSpec(dir, "oldwatch01", 32);
    expect(readSpecs(dir)).toHaveLength(1);
    // the poller ends without an event when its beat says no (dpek watch stop removed the entry)
    const res = await runWatch(ctx, spec(), { beat: () => false, notifier: () => true });
    expect(res).toEqual({ reason: "stopped", events: [] });
    removeOwnSpec(dir, "oldwatch01", 31);
    expect(readSpecs(dir)).toEqual([]);
    expect(beatSpec(dir, "oldwatch01", now, 31)).toBe(false);
  });

  it("an entry that cannot be read for a moment (a virus scanner holds it) skips one beat: the watch goes on, says so once, and its entry is not removed", () => {
    const { dir, now } = leftover();
    // in place of the entry something that cannot be read as one: what EBUSY or a half-written file does to the read
    const entry = join(dir, ".git", "dpek", "watches", "oldwatch01.json");
    rmSync(entry);
    mkdirSync(entry);
    expect(beatSpec(dir, "oldwatch01", now, 31)).toBe(true);
    expect(beatSpec(dir, "oldwatch01", now + 30_000, 31)).toBe(true);
    const log = readFileSync(join(dir, ".git", "dpek", "events.log"), "utf8").trim().split("\n");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(/\twatch\/oldwatch01\tthe watch could not mark its entry as running \(.+\); it keeps watching$/);
    removeOwnSpec(dir, "oldwatch01", 31);
    expect(existsSync(entry)).toBe(true);
  });

  it("isLive and isWatcherOf: a fresh beat counts, an entry without one only when it was started after this PC was", () => {
    const base: WatchSpec = { id: "w", pr: 5, until: "done", notify: false, timeoutMs: 1, intervalMs: 30_000, started: 1_000_000, pid: 7 };
    expect(isLive({ ...base, beat: 1_000_000 }, 1_000_000 + 5 * 60_000, foreign)).toBe(true);
    expect(isLive({ ...base, beat: 1_000_000 }, 1_000_000 + 5 * 60_000 + 1, foreign)).toBe(false);
    expect(isLive({ ...base, beat: 1_000_000, intervalMs: 3_600_000 }, 1_000_000 + 3 * 3_600_000, foreign)).toBe(true);
    expect(isLive({ ...base, beat: 1_000_000 }, 1_000_000, () => false)).toBe(false);
    expect(isLive(base, 9_000_000, foreign, 999_999)).toBe(true);
    expect(isLive(base, 9_000_000, foreign, 1_000_001)).toBe(false);
    expect(isWatcherOf('"C:\\Program Files\\nodejs\\node.exe" "C:\\my tools\\cli.js" watch _run --id mine', "mine")).toBe(true);
    expect(isWatcherOf("/usr/bin/node /opt/dpek/cli.js watch _run --id m3x9k2a", "m3x9k2a")).toBe(true);
    expect(isWatcherOf("/usr/bin/node /opt/dpek/cli.js watch _run --id m3x9k2ab", "m3x9k2a")).toBe(false);
    expect(isWatcherOf("C:\\Windows\\System32\\svchost.exe -k netsvcs", "mine")).toBe(false);
    expect(isWatcherOf(undefined, "mine")).toBe(false);
  });

  it("drops entries of watchers that are gone and rejects bad flags", async () => {
    const { dir } = makeRepo();
    const { ctx, errs } = ctxFor(dir, fakeFetch([]).fn);
    startWatch(ctx, { branch: "feature/1-x" }, () => 99, () => true);
    expect(listWatches(ctx, {}, () => false)).toBe("no running watches");
    expect(existsSync(join(dir, ".git", "dpek", "watches"))).toBe(true);
    expect(readSpecs(dir)).toEqual([]);
    expect(await main(["watch", "--pr", "5", "--until", "never"], ctx)).toBe(1);
    expect(errs[0]).toContain("--until must be one of");
    expect(await main(["watch", "stop", "--id", "nope"], ctx)).toBe(1);
  });
});

describe("events.log", () => {
  it("past 1 MB it becomes events.log.1 and a new one starts", () => {
    const { dir } = makeRepo();
    const log = join(dir, ".git", "dpek", "events.log");
    logEvent(dir, 0, "pr/5", "first");
    writeFileSync(log, "x".repeat(1_100_000));
    logEvent(dir, 0, "pr/5", "PR !5: ci #1.1 finished: failed");
    expect(readFileSync(log, "utf8")).toBe("1970-01-01T00:00:00.000Z\tpr/5\tPR !5: ci #1.1 finished: failed\n");
    expect(readFileSync(`${log}.1`, "utf8")).toHaveLength(1_100_000);
  });
});

describe("a start without a sign-in", () => {
  function signedOut() {
    const { dir } = makeRepo();
    const t = ctxFor(dir, fakeFetch([]).fn);
    delete t.ctx.env.DPEK_ADO_PAT;
    t.ctx.exec = () => {
      throw new Error("Please run 'az login' to setup account.");
    };
    t.ctx.tokenCache = join(dir, "..", "az-token.json");
    return { dir, ...t };
  }

  // should the check ever go, the watcher a start spawns is an empty script that ends at once, not this test runner
  async function guarded<T>(fn: () => Promise<T>): Promise<T> {
    const was = process.argv[1];
    const noop = join(tmp(), "noop.cjs");
    writeFileSync(noop, "");
    process.argv[1] = noop;
    try {
      return await fn();
    } finally {
      process.argv[1] = was;
    }
  }

  it("watch --pr says so at once and starts nothing (it said 'watching' and the watcher ended at its first look)", async () => {
    const s = signedOut();
    expect(await guarded(() => main(["watch", "--pr", "5"], s.ctx))).toBe(1);
    expect(s.errs.join("\n")).toContain("not signed in to Azure DevOps: run 'az login' or set DPEK_ADO_PAT (no watch was started)");
    expect(s.lines.join("\n")).not.toContain("watching");
    expect(readSpecs(s.dir)).toEqual([]);
  });

  it("watch --mine starts anyway (at logon the network may not be up yet) and says that it reads nothing until then", async () => {
    const s = signedOut();
    expect(await guarded(() => main(["watch", "--mine"], s.ctx))).toBe(0);
    const out = s.lines.join("\n");
    expect(out).toContain("watching your pull requests and mentions in the background");
    expect(out).toContain("note: not signed in to Azure DevOps: run 'az login' or set DPEK_ADO_PAT; until then the watch reads nothing (it goes on by itself once signed in)");
    expect(readSpecs(s.dir).map((x) => x.id)).toEqual(["mine"]);
  });
});
