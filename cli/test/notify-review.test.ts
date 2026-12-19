import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run as openCommand } from "../src/commands/open.js";
import { actUrl, claimUse, openEvent, planTerminal, readEvent, storeEvent, type LaunchPlan, type OpenEvent } from "../src/lib/open.js";
import { psQuote, tagOf, toastScript, toastXml, URGENT_BUILD, type ToastSpec } from "../src/lib/toast.js";
import { plainText, teamsCard } from "../src/lib/teams.js";
import { readChoice, switchOnByDefault } from "../src/lib/notifySetup.js";
import { runMine, type MineEvent } from "../src/lib/watchMine.js";
import { readSpecs, writeSpec, type Notifier } from "../src/lib/watch.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

/**
 * The findings of the review of the notifications: curly quotes into PowerShell, a bent `open --url` line, a double click,
 * Markdown links in a Teams card, a repeated agent wait, a toast that outlived its wait, a watcher without notifications,
 * a failing switch-on, and the urgent scenario on a Windows that does not know it.
 */
const NOW = Date.parse("2026-12-18T10:00:00Z");

function world() {
  const { dir } = makeRepo();
  const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
  ctx.now = () => NOW;
  return { dir, ctx, lines };
}

const ev = (over: Partial<OpenEvent> = {}): OpenEvent => ({ id: "w-1", repo: "/r", client: "opencode", message: "Build ci #7 failed", prompt: "/fix", at: NOW, ...over });

/** The quote characters PowerShell ends a '...' literal at. */
const Q = new Set(["'", "\u2018", "\u2019", "\u201a", "\u201b"]);

/** Where a PowerShell single-quoted literal that starts at `i` ends (the index after its closing quote), as PowerShell reads it. */
function literalEnd(s: string, i: number): number {
  expect(Q.has(s[i])).toBe(true);
  for (let j = i + 1; j < s.length; j++) {
    if (!Q.has(s[j])) continue;
    if (Q.has(s[j + 1] ?? "")) {
      j++;
      continue;
    }
    return j + 1;
  }
  throw new Error("literal never ends");
}

describe("curly quotes never end a PowerShell literal (zero-click code from a comment)", () => {
  const evil = "Jan mentioned you: it\u2019;Start-Process calc;\u2019 and \u2018x\u201a\u201b";

  it("psQuote doubles ' and U+2018..U+201B: the literal is the whole text", () => {
    const q = psQuote(evil);
    expect(literalEnd(q, 0)).toBe(q.length);
  });

  it("the toast XML holds no curly single quote (an entity), and the script's literal ends where dpek ends it", () => {
    const t: ToastSpec = { level: 2, title: "Vermelding", what: evil, where: "repo \u2019 x", buttons: [], menu: [] };
    const xml = toastXml(t);
    expect(xml).not.toMatch(/[\u2018-\u201b]/);
    expect(xml).toContain("it&#x2019;;Start-Process calc;&#x2019;");
    const script = toastScript(t);
    const start = script.indexOf("foreach($s in @(") + "foreach($s in @(".length;
    expect(script[literalEnd(script, start)]).toBe(")");
    // level 1 (two or one XML per Windows build): every literal closes right before , or )
    const s1 = toastScript({ ...t, level: 1, buttons: [{ label: "Open \u2019", url: "https://dev.azure.com/o/p/_build/results?buildId=7" }] });
    for (const m of s1.matchAll(/@\(/g)) expect([",", ")"]).toContain(s1[literalEnd(s1, m.index! + 2)]);
  });

  it("the terminal of the open verb on Windows: the prompt with a comment's text stays one argument", () => {
    const plan = planTerminal("C:\\r", ["opencode", "--prompt", `${evil} — ga verder`], "win32", true);
    const line = plan.args.at(-1)!;
    const start = line.indexOf("'--prompt' ") + "'--prompt' ".length;
    expect(literalEnd(line, start)).toBe(line.length);
  });
});

describe("open --url goes alone (the handler line `open --url \"%1\"` cannot be bent to --last or --event)", () => {
  it("a second --url, --last or --event next to --url is refused on the click path and logged; nothing is opened", async () => {
    const w = world();
    storeEvent(w.ctx.env, ev({ repo: w.dir }));
    const bent = [
      ["--url", "dpek://x", "--last", "--print", "--url", ""],
      ["--url", "dpek://x", "--event", "w-1", "--print"],
      ["--url", "", "--print"],
      ["--url=", "--last", "--print"],
    ];
    for (const argv of bent) await expect(openCommand(argv, w.ctx), argv.join(" ")).rejects.toThrow(/refused/);
    expect(w.lines.join("\n")).not.toContain("opencode");
    expect(readFileSync(join(w.ctx.env.DPEK_HOME!, "events.log"), "utf8").match(/\trefused /g)!.length).toBe(bent.length);
    // without --url the doors of a person (--last, --event) still work
    await openCommand(["--event", "w-1", "--print"], w.ctx);
    expect(w.lines.join("\n")).toContain("opencode");
  });

  it("an empty --url reaches the click path (refused), not --last", async () => {
    const w = world();
    storeEvent(w.ctx.env, ev({ repo: w.dir }));
    await expect(openEvent(w.ctx, { url: "", last: true, print: true })).rejects.toThrow(/refused/);
  });
});

describe("one use per action is atomic", () => {
  it("a second handler that read the event before the first one wrote it is still refused", async () => {
    const w = world();
    const stored = storeEvent(w.ctx.env, ev({ repo: w.dir, kind: "build", run: { id: 7 }, verbs: ["open", "quiet", "later", "logs", "rerun"] }));
    const ran: string[][] = [];
    const deps = { notifier: (() => true) as Notifier, run: async (argv: string[]) => (ran.push(argv), { code: 0, out: "ok" }) };
    // the other process claimed rerun a moment ago; this one's event file still says nothing was used
    expect(claimUse(w.ctx.env, readEvent(w.ctx.env, "w-1"), "rerun", NOW)).toBe(true);
    expect(readEvent(w.ctx.env, "w-1").code!.used).toEqual([]);
    await expect(openEvent(w.ctx, { url: actUrl(stored, "rerun") }, () => true, "linux", false, deps)).rejects.toThrow(/'rerun' was used already/);
    expect(ran).toEqual([]);
    // another action of the same toast is its own use
    const plans: LaunchPlan[] = [];
    expect(await openEvent(w.ctx, { url: actUrl(stored, "logs") }, (p) => (plans.push(p), true), "linux", false, deps)).toContain("failed logs");
    expect(claimUse(w.ctx.env, stored, "logs", NOW)).toBe(false);
  });
});

describe("Teams cards carry no links of others", () => {
  it("Markdown links, emphasis and bare web addresses from Azure DevOps text are plain text", () => {
    const card = teamsCard({ title: "Vermelding *nu*", what: "Jan: [Herstart build](https://evil.example/login) of www.evil.example", where: "repo_x", links: [{ title: "Open PR", url: "https://dev.azure.com/o/p/_git/r/pullrequest/5" }] });
    const body = (card.attachments as { content: { body: { text: string }[]; actions: { url: string }[] } }[])[0].content;
    const texts = body.body.map((b) => b.text).join("\n");
    expect(texts).not.toMatch(/(^|[^\\])\[Herstart build/);
    expect(texts).toContain("\\[Herstart build\\]");
    expect(texts).not.toContain("https://");
    expect(texts).not.toMatch(/www\.evil/);
    expect(texts).toContain("Vermelding \\*nu\\*");
    // the card's own button keeps its link
    expect(body.actions[0].url).toBe("https://dev.azure.com/o/p/_git/r/pullrequest/5");
    expect(plainText("feat/x-1.2")).toBe("feat/x-1.2");
  });
});

describe("agent waits: a new wait toasts again, a wait that is over takes its toast away", () => {
  const wait = (): MineEvent => ({ id: `agent:ses_abc:${tagOf("approval: bash npm test")}`, kind: "agent", message: "Wacht op goedkeuring: approval: bash npm test", prompt: "", label: "Open chat", where: "story-12", thing: "session:ses_abc", folder: "/work/story-12", session: "ses_abc" });

  it("waiting, working, the same approval again: two toasts; the toast goes when the chat stops waiting", async () => {
    const w = world();
    w.ctx.sleep = async () => {};
    const shown: ToastSpec[] = [];
    const notifier: Notifier = (_t, _m, _a, toast) => (toast && shown.push(toast), true);
    const cleared: [string, string][] = [];
    let calls = 0;
    // poll 1 waits, poll 2 works (answered in the chat), poll 3 waits for the same approval again, then it works
    const agents = () => (++calls === 1 || calls === 3 ? [wait()] : []);
    await runMine(w.ctx, { id: "mine", mine: true, until: "done", notify: true, timeoutMs: Number.MAX_SAFE_INTEGER, intervalMs: 60_000, started: NOW }, { notifier, agents, clear: (tag, group) => (cleared.push([tag, group]), true), maxPolls: 6 });
    expect(calls).toBeGreaterThanOrEqual(4);
    expect(shown.filter((t) => t.title === "Agent wacht")).toHaveLength(2);
    expect(cleared).toEqual([
      [tagOf("session:ses_abc"), "session"],
      [tagOf("session:ses_abc"), "session"],
    ]);
  });

  it("a chat that waits on a new question keeps its toast (the new one replaces it by tag), nothing is taken away", async () => {
    const w = world();
    w.ctx.sleep = async () => {};
    const cleared: string[] = [];
    let calls = 0;
    const other = { ...wait(), id: `agent:ses_abc:${tagOf("Doorgaan?")}`, message: "Doorgaan?" };
    const agents = () => (++calls === 1 ? [wait()] : [other]);
    await runMine(w.ctx, { id: "mine", mine: true, until: "done", notify: true, timeoutMs: Number.MAX_SAFE_INTEGER, intervalMs: 60_000, started: NOW }, { notifier: () => true, agents, clear: (t) => (cleared.push(t), true), maxPolls: 3 });
    expect(cleared).toEqual([]);
  });
});

describe("the urgent scenario only where Windows knows it", () => {
  it("level 1 asks urgent from build 22546 and reminder before it; levels 2 and 3 have no scenario", () => {
    const t: ToastSpec = { level: 1, title: "Agent wacht", what: "Welke aanpak?", buttons: [{ label: "Open PR", url: "https://dev.azure.com/o/p/_git/r/pullrequest/5" }], menu: [] };
    const s = toastScript(t);
    expect(URGENT_BUILD).toBe(22546);
    const m = /\$\(if\(\[Environment\]::OSVersion\.Version\.Build -ge 22546\)\{@\((.*)\)\}else\{@\((.*)\)\}\)/.exec(s)!;
    expect(m).not.toBeNull();
    expect(m[1]).toContain('scenario="urgent"');
    expect(m[1]).toContain('scenario="reminder"');
    expect(m[2]).toContain('scenario="reminder"');
    expect(m[2]).not.toContain('scenario="urgent"');
    expect(toastScript({ ...t, level: 2 })).not.toContain("scenario=");
  });
});

describe("switching on from the install, the hard cases", () => {
  const deps = () => {
    const reg: string[][] = [];
    const spawned: string[] = [];
    const stopped: string[] = [];
    return { reg, spawned, stopped, d: { platform: "win32" as const, reg: (a: string[]) => (reg.push(a), { status: 0 }), spawner: (_r: string, id: string) => (spawned.push(id), 4321), alive: (pid?: number) => pid === 999, register: () => true, node: "C:\\node.exe", cli: "C:\\dpek\\cli.js" } };
  };

  it("a watch --mine that runs without notifications is restarted with them, not reported as on while it shows nothing", () => {
    const w = world();
    const x = deps();
    writeSpec(w.dir, { id: "mine", mine: true, until: "done", notify: false, timeoutMs: Number.MAX_SAFE_INTEGER, intervalMs: 120_000, started: NOW, beat: NOW, pid: 999, repo: w.dir });
    const stop = () => {
      x.stopped.push("mine");
      rmSync(join(w.dir, ".git", "dpek", "watches", "mine.json"), { force: true });
    };
    const line = switchOnByDefault(w.ctx, { ...x.d, stop }, true)!;
    expect(x.stopped).toEqual(["mine"]);
    expect(x.spawned).toEqual(["mine"]);
    expect(readSpecs(w.dir).find((s) => s.id === "mine")).toMatchObject({ notify: true, pid: 4321 });
    expect(line).toContain("notifications are on");
    expect(readChoice(w.ctx.env)?.state).toBe("on");
  });

  it("a watch without notifications that cannot be stopped: not 'on', the user is told how", () => {
    const w = world();
    const x = deps();
    writeSpec(w.dir, { id: "mine", mine: true, until: "done", notify: false, timeoutMs: Number.MAX_SAFE_INTEGER, intervalMs: 120_000, started: NOW, beat: NOW, pid: 999, repo: w.dir });
    const line = switchOnByDefault(w.ctx, { ...x.d, stop: () => {} }, true)!;
    expect(line).toContain("could not be switched on");
    expect(line).toContain("dpek watch stop --id mine");
    expect(readChoice(w.ctx.env)?.state).toBe("pending");
  });

  it("a switch-on that fails waits an hour before it tries again (no reg.exe and no error line after every command)", () => {
    const w = world();
    const x = deps();
    const fail = { ...x.d, reg: (a: string[]) => (x.reg.push(a), { status: 1 }) };
    expect(switchOnByDefault(w.ctx, fail, true)).toContain("could not be switched on");
    expect(readChoice(w.ctx.env)).toMatchObject({ state: "pending", at: NOW });
    const tries = x.reg.length;
    w.ctx.now = () => NOW + 60_000;
    expect(switchOnByDefault(w.ctx, fail)).toBeUndefined();
    expect(x.reg.length).toBe(tries);
    w.ctx.now = () => NOW + 3_600_001;
    expect(switchOnByDefault(w.ctx, fail)).toContain("could not be switched on");
  });
});
