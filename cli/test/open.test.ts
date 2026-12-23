import { readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { actUrl, detectClient, eventFromUrl, eventUrl, listEvents, openEvent, planOpen, protocolCommands, readEvent, storeEvent, type LaunchPlan, type OpenEvent } from "../src/lib/open.js";
import { notifyCommand, readSpecs, runWatch, startWatch, type WatchSpec } from "../src/lib/watch.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const ev = (over: Partial<OpenEvent> = {}): OpenEvent => ({
  id: "e1",
  repo: "C:/work/test-repo",
  client: "opencode",
  message: "PR !553: ci #7 finished: failed in Test / Run tests",
  prompt: "PR 553: pipeline rood in stap Tests — ga verder",
  at: 1,
  ...over,
});

describe("launch plan per client (nothing is launched)", () => {
  it("opencode continues the named session, or starts a new one in the repository, with the first message", () => {
    expect(planOpen(ev(), "linux").text).toBe("cd 'C:/work/test-repo' && 'opencode' '--prompt' 'PR 553: pipeline rood in stap Tests — ga verder'");
    expect(planOpen(ev({ session: "ses_1" }), "linux").text).toContain("'--session' 'ses_1' '--prompt'");
  });

  it("codex and claude resume their session", () => {
    expect(planOpen(ev({ client: "codex" }), "linux").text).toContain("'codex' 'resume' '--last' 'PR 553");
    expect(planOpen(ev({ client: "codex", session: "abc" }), "linux").text).toContain("'codex' 'resume' 'abc' 'PR 553");
    expect(planOpen(ev({ client: "claude" }), "linux").text).toContain("'claude' '--continue' 'PR 553");
    expect(planOpen(ev({ client: "claude", session: "s9" }), "linux").text).toContain("'claude' '--resume' 's9' 'PR 553");
  });

  it("copilot (and an unknown client) opens VS Code in the repository", () => {
    const p = planOpen(ev({ client: "copilot" }), "linux");
    expect(p).toMatchObject({ cmd: "code", args: ["C:/work/test-repo"] });
    expect(planOpen(ev({ client: undefined }), "win32").shell).toBe(true);
  });

  it("windows uses Windows Terminal when present, else a PowerShell window in the repo", () => {
    const wt = planOpen(ev({ message: "it's red", prompt: "it's red — ga verder" }), "win32", true);
    expect(wt.cmd).toBe("wt.exe");
    expect(wt.args.slice(0, 5)).toEqual(["-d", "C:/work/test-repo", "powershell.exe", "-NoExit", "-Command"]);
    expect(wt.args[5]).toBe("& 'opencode' '--prompt' 'it''s red — ga verder'");
    const plain = planOpen(ev(), "win32", false);
    expect(plain.cmd).toBe("cmd.exe");
    expect(plain.args.slice(0, 5)).toEqual(["/c", "start", "", "/D", "C:/work/test-repo"]);
  });

  it("macOS and Linux open a terminal", () => {
    expect(planOpen(ev(), "darwin").cmd).toBe("osascript");
    expect(planOpen(ev(), "linux").cmd).toBe("x-terminal-emulator");
  });
});

describe("dpek open", () => {
  it("opens an event by id, by link and the newest one", async () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    storeEvent(ctx.env, ev({ id: "w1-1" }));
    await new Promise((r) => setTimeout(r, 20));
    storeEvent(ctx.env, ev({ id: "w1-2", client: "claude", message: "newer", at: Date.now() }));
    const plans: LaunchPlan[] = [];
    const launcher = (p: LaunchPlan) => (plans.push(p), true);
    expect(await openEvent(ctx, { event: "w1-1" }, launcher, "linux")).toContain("opened opencode in C:/work/test-repo");
    expect(await openEvent(ctx, { url: actUrl(readEvent(ctx.env, "w1-2"), "open") }, launcher, "linux")).toContain("opened claude");
    expect(await openEvent(ctx, { last: true }, launcher, "linux")).toContain("newer");
    expect(plans.map((p) => p.cmd)).toEqual(["x-terminal-emulator", "x-terminal-emulator", "x-terminal-emulator"]);
    expect(await openEvent(ctx, { event: "w1-1", print: true }, launcher, "linux")).toContain("'opencode' '--prompt'");
    expect(plans).toHaveLength(3);
    expect(await openEvent(ctx, { last: true }, () => false, "linux")).toContain("could not launch a terminal here; run: cd");
  });

  it("answers clearly for unknown events and bad links", async () => {
    const { dir } = makeRepo();
    const { ctx, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["open", "--event", "nope"], ctx)).toBe(1);
    expect(errs[0]).toContain("no event 'nope'");
    expect(await main(["open", "--last"], ctx)).toBe(1);
    expect(errs[1]).toContain("no watch events recorded");
    expect(await main(["open", "--url", "https://x"], ctx)).toBe(1);
    expect(await main(["open"], ctx)).toBe(1);
    expect(eventFromUrl("dpek://open?event=a-1")).toBe("a-1");
  });
});

describe("client detection and protocol", () => {
  it("takes the flag, else the environment", () => {
    expect(detectClient({}, "Codex")).toBe("codex");
    expect(detectClient({ OPENCODE: "1" })).toBe("opencode");
    expect(detectClient({ CLAUDECODE: "1" })).toBe("claude");
    expect(detectClient({ TERM_PROGRAM: "vscode" })).toBe("copilot");
    expect(detectClient({})).toBeUndefined();
    expect(() => detectClient({}, "emacs")).toThrow(/--client must be one of/);
  });

  it("registers dpek:// under HKCU only", () => {
    const cmds = protocolCommands("C:\\node.exe", "C:\\dpek\\cli.js");
    expect(cmds.every((c) => c[1].startsWith("HKCU\\Software\\Classes\\dpek"))).toBe(true);
    expect(cmds[1]).toContain("URL Protocol");
    expect(cmds[2][4]).toBe('conhost.exe --headless "C:\\node.exe" "C:\\dpek\\cli.js" open --url "%1"');
  });

  it("the toast gets an Open button that activates the protocol link (with its code); an old link without one is left out", () => {
    const url = `dpek://act?event=w1-1&do=open&n=${"c".repeat(32)}`;
    const script = notifyCommand("win32", "dpek", "red <&>", { label: "Open", url })!.args.at(-1)!;
    expect(script).toContain('activationType="protocol"');
    expect(script).toContain(`<action content="Open" arguments="${url.replace(/&/g, "&amp;")}"`);
    expect(script).toContain("red &lt;&amp;&gt;");
    expect(notifyCommand("win32", "dpek", "x", { label: "Open", url: eventUrl("w1-1") })!.args.at(-1)).not.toContain("dpek://open");
  });
});

describe("watch records where to come back to", () => {
  it("stores repo, client and session in the spec, registers the link when notifying, and stores events", async () => {
    const { dir } = makeRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    let registered = 0;
    startWatch(ctx, { pr: "5", notify: true, client: "codex", session: "sess-1" }, () => 1, () => true, () => (registered++, true));
    const [s] = readSpecs(dir);
    expect(registered).toBe(1);
    expect(s).toMatchObject({ client: "codex", session: "sess-1" });
    expect(s.repo?.replace(/\\/g, "/")).toBe(dir.replace(/\\/g, "/"));

    const head = "2".repeat(40), merge = "3".repeat(40);
    const routes = [
      { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [] } }) },
      { match: /pullrequests\/5\?/, respond: () => ({ body: { pullRequestId: 5, status: "active", sourceRefName: "refs/heads/f", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: head }, lastMergeCommit: { commitId: merge } } }) },
      { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: "refs/heads/f", objectId: head }] } }) },
      { match: /build\/builds\/9\/timeline/, respond: () => ({ body: { records: [{ id: "s", type: "Stage", name: "Test" }, { id: "t", parentId: "s", type: "Task", name: "Run tests", result: "failed", order: 1 }] } }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [{ id: 9, buildNumber: "1.9", status: "completed", result: "failed", sourceBranch: "refs/pull/5/merge", sourceVersion: merge, definition: { id: 1, name: "ci" } }] } }) },
    ];
    const c2 = ctxFor(dir, fakeFetch(routes).fn);
    const seen: { m: string; url?: string }[] = [];
    const spec: WatchSpec = { ...s, until: "done", notify: true, timeoutMs: 1000, intervalMs: 10 };
    await runWatch(c2.ctx, spec, { notifier: (_t, m, a) => (seen.push({ m, url: a?.url }), true) });
    expect(seen[0].m).toContain("ci failed in Test / Run tests");
    expect(seen[0].url).toBe(actUrl(readEvent(c2.ctx.env, `${s.id}-1`), "open"));
    const stored = readEvent(c2.ctx.env, `${s.id}-1`);
    expect(stored).toMatchObject({ client: "codex", session: "sess-1" });
    expect(stored.prompt).toContain("— ga verder");
  });
});

describe("the event store stays small", () => {
  it("over 300 events it removes those older than 30 days, but keeps the newest 200 whatever their age", () => {
    const { ctx } = ctxFor(makeRepo().dir, fakeFetch([]).fn);
    const dir = join(ctx.env.DPEK_HOME!, "events");
    const old = (Date.now() - 40 * 24 * 3_600_000) / 1000;
    // what a year of watching left: 320 events from more than a month ago
    storeEvent(ctx.env, ev({ id: "first", at: 0 }));
    for (let i = 0; i < 320; i++) {
      writeFileSync(join(dir, `old${i}.json`), JSON.stringify(ev({ id: `old${i}`, at: i })));
      utimesSync(join(dir, `old${i}.json`), old + i, old + i);
    }
    utimesSync(join(dir, "first.json"), old - 1, old - 1);
    storeEvent(ctx.env, ev({ id: "new1", at: 999 }));
    const left = readdirSync(dir);
    expect(left).toHaveLength(200);
    expect(left).not.toContain("first.json");
    expect(left).toContain("new1.json");
    expect(left).toContain("old319.json");
    expect(left).not.toContain("old0.json");
    expect(listEvents(ctx.env, { limit: 1 })[0].id).toBe("new1");
  });

  it("events of the last 30 days all stay", () => {
    const { ctx } = ctxFor(makeRepo().dir, fakeFetch([]).fn);
    for (let i = 0; i < 310; i++) storeEvent(ctx.env, ev({ id: `e${i}`, at: i }));
    expect(readdirSync(join(ctx.env.DPEK_HOME!, "events"))).toHaveLength(310);
  });

  it("the newest few (the bar, at each refresh) are read from the newest files only, not from every event kept", () => {
    const { ctx } = ctxFor(makeRepo().dir, fakeFetch([]).fn);
    const dir = join(ctx.env.DPEK_HOME!, "events");
    for (let i = 0; i < 60; i++) storeEvent(ctx.env, ev({ id: `e${i}`, at: 1000 + i }));
    const t = Date.now() / 1000;
    for (let i = 0; i < 60; i++) utimesSync(join(dir, `e${i}.json`), t - 60 + i, t - 60 + i);
    // a file written long ago is not opened for the newest five, whatever it says inside
    utimesSync(join(dir, "e59.json"), t - 3600, t - 3600);
    writeFileSync(join(dir, "broken.json"), "{");
    expect(listEvents(ctx.env, { limit: 5 }).map((r) => r.id)).toEqual(["e58", "e57", "e56", "e55", "e54"]);
    // all of them when asked for all
    expect(listEvents(ctx.env).map((r) => r.id).slice(0, 2)).toEqual(["e59", "e58"]);
  });
});
