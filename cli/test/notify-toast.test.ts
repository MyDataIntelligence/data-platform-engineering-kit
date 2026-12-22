import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { actUrl, CODE_MS, ensureProtocol, LATER_MS, openEvent, readEvent, storeEvent, takeDueLater, toastOf, type ActDeps, type LaunchPlan, type OpenEvent } from "../src/lib/open.js";
import { deliver, readWatchConfig, setNotifyMode, setQuiet, type ToastItem } from "../src/lib/notifyPolicy.js";
import { AUMID_KEY, ensureAumid, toastScript, toastXml, type ToastSpec } from "../src/lib/toast.js";
import { maskWebhook, postTeams, readTeams, setWebhook, teamsCard, TEAMS_MAX_POSTS } from "../src/lib/teams.js";
import { readChoice, switchOnByDefault, watchStatus, writeChoice } from "../src/lib/notifySetup.js";
import { agentEvents, LOGON_NAME, runMine } from "../src/lib/watchMine.js";
import { readSpecs, type Notifier } from "../src/lib/watch.js";
import { folderKey } from "../src/lib/newChat.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const NOW = Date.parse("2026-12-18T10:00:00Z");

function world() {
  const { dir } = makeRepo();
  const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
  ctx.now = () => NOW;
  return { dir, ctx, lines };
}

/** A notifier that only records (no PowerShell, no toast on this PC). */
function recorder() {
  const shown: { title: string; message: string; toast?: ToastSpec }[] = [];
  const fn: Notifier = (title, message, _a, toast) => (shown.push({ title, message, toast }), true);
  return { shown, fn };
}

const ev = (over: Partial<OpenEvent> = {}): OpenEvent => ({ id: "w-1", repo: "/r", client: "opencode", message: "Build ci #7 failed on your branch feature/x", prompt: "/fix https://dev.azure.com/o/p/_build/results?buildId=7", at: NOW, ...over });

describe("the toast: levels, tag, sound, buttons with codes, escaping", () => {
  it("level 1: urgent scenario with a reminder fallback, a sound, tag, group, expiry and actions with the event's code", () => {
    const { ctx } = world();
    const stored = storeEvent(ctx.env, ev({ kind: "build", openLabel: "Fix", tag: "abcdef0123456789", group: "run", run: { id: 7, url: "https://dev.azure.com/o/p/_build/results?buildId=7" }, verbs: ["open", "quiet", "later", "logs", "rerun"] }));
    const t = toastOf(stored);
    expect(t.level).toBe(1);
    expect(t.title).toBe("Pipeline rood");
    expect(t.buttons.map((b) => b.label)).toEqual(["Fix", "Herstart", "Logs"]);
    expect(t.menu.map((b) => b.label)).toEqual(["Stil 1 uur", "Later"]);
    const xml = toastXml(t);
    expect(xml).toContain('scenario="urgent"');
    expect(xml).toContain('<audio src="ms-winsoundevent:Notification.Reminder"/>');
    const code = stored.code!.n;
    expect(code).toMatch(/^[0-9a-f]{32}$/);
    expect(xml).toContain(`arguments="dpek://act?event=w-1&amp;do=rerun&amp;n=${code}"`);
    expect(xml).toContain(`<action content="Stil 1 uur" arguments="dpek://act?event=w-1&amp;do=quiet&amp;n=${code}" activationType="protocol" placement="contextMenu"/>`);
    const script = toastScript(t);
    expect(script).toContain("CreateToastNotifier('dpek')");
    expect(script).toContain("$t.Tag='abcdef0123456789';$t.Group='run';");
    expect(script).toContain("ExpirationTime=[DateTimeOffset]::Now.AddMinutes(1440)");
    // a Windows without the urgent scenario gets the reminder one
    expect(script).toContain('scenario="reminder"');
    expect(script).not.toContain("SuppressPopup");
  });

  it("level 2 soft sound, level 3 no banner and silent; every text from Azure DevOps is escaped and short", () => {
    const base: ToastSpec = { level: 2, title: "Review gevraagd", what: `Anna <b>"x"</b> & 'y' ${"z".repeat(300)}`, where: "repo · !5", buttons: [{ label: "Open PR", url: "https://dev.azure.com/o/p/_git/r/pullrequest/5" }], menu: [] };
    const x2 = toastXml(base);
    expect(x2).toContain('<audio src="ms-winsoundevent:Notification.Default"/>');
    expect(x2).not.toContain("scenario=");
    expect(x2).toContain("Anna &lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; &apos;y&apos;");
    expect(x2).not.toContain("z".repeat(200));
    expect(x2).toContain('<text>repo · !5</text>');
    const s3 = toastScript({ ...base, level: 3 });
    expect(s3).toContain("$t.SuppressPopup=$true;");
    expect(s3).toContain('<audio silent="true"/>');
    // only an act link with a code or a web page may be behind a button
    const bad = toastXml({ ...base, buttons: [{ label: "x", url: "dpek://open?event=1" }, { label: "y", url: "file:///c:/x" }, { label: "z", url: "javascript:alert(1)" }] });
    expect(bad).not.toContain("<actions>");
  });

  it("an agent with a choice question: up to 3 answer buttons and Open chat; an approval only Open chat and Later", () => {
    const { ctx } = world();
    const ask = { folder: "/w", session: "ses_1", text: "Welke aanpak?", choices: ["Snel", "Grondig", "Beide", "Geen"] };
    const q = toastOf(storeEvent(ctx.env, ev({ id: "a-1", kind: "agent", openLabel: "Open chat", ask, verbs: ["open", "quiet", "later", "answer1", "answer2", "answer3", "answer4"] })));
    expect(q.level).toBe(1);
    expect(q.title).toBe("Agent wacht");
    expect(q.buttons.map((b) => b.label)).toEqual(["1 · Snel", "2 · Grondig", "3 · Beide", "Open chat"]);
    const a = toastOf(storeEvent(ctx.env, ev({ id: "a-2", kind: "agent", openLabel: "Open chat", message: "Wacht op goedkeuring: bash rm" })));
    expect(a.buttons.map((b) => b.label)).toEqual(["Open chat", "Later"]);
    expect(a.menu.map((b) => b.label)).toEqual(["Stil 1 uur"]);
  });

  it("policy failed: Opnieuw in de rij and Open PR; review: Open PR and Leg uit, never a vote", () => {
    const { ctx } = world();
    const prUrl = "https://dev.azure.com/o/p/_git/r/pullrequest/5";
    const p = toastOf(storeEvent(ctx.env, ev({ id: "p-1", kind: "policy", prUrl, verbs: ["open", "quiet", "later", "requeue"] })));
    expect(p.buttons.map((b) => [b.label, b.url.startsWith("https://") ? "web" : /do=(\w+)/.exec(b.url)![1]])).toEqual([["Opnieuw in de rij", "requeue"], ["Open PR", "web"]]);
    const r = toastOf(storeEvent(ctx.env, ev({ id: "r-1", kind: "review", prUrl, openLabel: "Leg uit" })));
    expect(r.buttons.map((b) => b.label)).toEqual(["Open PR", "Leg uit"]);
    expect(JSON.stringify(r)).not.toMatch(/vote|approve|complete/i);
  });
});

describe("the dpek identity and the protocol (registry through a fake reg runner only)", () => {
  it("registers DisplayName, icon and ShowInSettings under HKCU, once; nothing on other systems", () => {
    const calls: string[][] = [];
    const reg = (a: string[]) => (calls.push(a), { status: a[0] === "query" ? 1 : 0, stdout: "" });
    expect(ensureAumid("win32", reg, "C:\\dpek\\dpek.png")).toBe(true);
    const adds = calls.filter((c) => c[0] === "add");
    expect(adds.every((c) => c[1] === AUMID_KEY && c[1].startsWith("HKCU\\Software\\Classes\\AppUserModelId\\dpek"))).toBe(true);
    expect(adds.map((c) => c[3])).toEqual(["DisplayName", "IconUri", "ShowInSettings"]);
    const again: string[][] = [];
    expect(ensureAumid("win32", (a) => (again.push(a), { status: 0, stdout: "IconUri REG_SZ C:\\dpek\\dpek.png" }), "C:\\dpek\\dpek.png")).toBe(true);
    expect(again.every((c) => c[0] === "query")).toBe(true);
    expect(ensureAumid("linux", () => ({ status: 0 }))).toBe(false);
  });

  it("ensureProtocol registers the identity and the dpek:// handler that runs open --url", () => {
    const calls: string[][] = [];
    expect(ensureProtocol("win32", "C:\\node.exe", "C:\\dpek\\cli.js", (a) => (calls.push(a), { status: a[0] === "query" ? 1 : 0, stdout: "" }))).toBe(true);
    expect(calls.some((c) => c[1] === AUMID_KEY && c[3] === "DisplayName")).toBe(true);
    expect(calls.some((c) => c.includes('conhost.exe --headless "C:\\node.exe" "C:\\dpek\\cli.js" open --url "%1"'))).toBe(true);
  });
});

describe("the click path: dpek://act?event&do&n, the only entrance", () => {
  const setup = () => {
    const w = world();
    const stored = storeEvent(w.ctx.env, ev({ repo: w.dir, kind: "build", run: { id: 7 }, verbs: ["open", "quiet", "later", "logs", "rerun"], tag: "t1", group: "run" }));
    const plans: LaunchPlan[] = [];
    const ran: { argv: string[]; cwd: string }[] = [];
    const rec = recorder();
    const deps: ActDeps = { notifier: rec.fn, run: async (argv, cwd) => (ran.push({ argv, cwd }), { code: 0, out: "run 8 queued" }) };
    const act = (url: string) => openEvent(w.ctx, { url }, (p) => (plans.push(p), true), "linux", false, deps);
    const log = () => readFileSync(join(w.dir, ".git", "dpek", "events.log"), "utf8");
    return { ...w, stored, plans, ran, rec, deps, act, log };
  };

  it("refuses old links, wrong shapes, extra arguments, unknown actions and events, wrong, expired and used codes, and an action the event does not have; each one is logged", async () => {
    const s = setup();
    const code = s.stored.code!.n;
    const good = actUrl(s.stored, "open");
    const refused: [string, RegExp][] = [
      ["dpek://open?event=w-1", /older dpek without a code/],
      ["dpek://quiet?for=10000h", /older dpek without a code/],
      [`${good}&prompt=rm%20-rf`, /not a dpek:\/\/act/],
      [`${good}/`, /not a dpek:\/\/act/],
      [`dpek://act?do=open&event=w-1&n=${code}`, /not a dpek:\/\/act/],
      [`dpek://act?event=w-1&do=complete&n=${code}`, /unknown action 'complete'/],
      [`dpek://act?event=nope&do=open&n=${code}`, /unknown event 'nope'/],
      [`dpek://act?event=w-1&do=open&n=${"0".repeat(32)}`, /wrong code/],
      [actUrl(s.stored, "requeue"), /'requeue' is not an action of this event/],
      [actUrl(s.stored, "answer1"), /'answer1' is not an action of this event/],
    ];
    for (const [url, why] of refused) await expect(s.act(url), url).rejects.toThrow(why);
    expect(s.plans).toEqual([]);
    expect(s.ran).toEqual([]);
    // the known event's refusals are in its repository's events log, without the code
    const log = s.log();
    expect(log.match(/\topen\/act\trefused /g)!.length).toBe(3);
    expect(log).not.toContain(code);
    // an unknown event: the user's own log
    expect(readFileSync(join(s.ctx.env.DPEK_HOME!, "events.log"), "utf8")).toContain("unknown event 'nope'");
    // one use per action
    expect(await s.act(good)).toContain("opened opencode");
    await expect(s.act(good)).rejects.toThrow(/'open' was used already/);
    // after 24 hours the code is no longer valid
    s.ctx.now = () => NOW + CODE_MS + 1;
    await expect(s.act(actUrl(s.stored, "logs"))).rejects.toThrow(/code expired/);
    expect(s.log()).toMatch(/\topen\/act\topen on event w-1\n/);
  });

  it("Logs opens a terminal with the failed logs of the event's run; Herstart runs pipeline run-again of that run and confirms with the same tag", async () => {
    const s = setup();
    expect(await s.act(actUrl(s.stored, "logs"))).toContain("opened the failed logs of run 7");
    expect(s.plans[0].text).toBe(`cd '${s.dir}' && 'dpek' 'pipeline' 'logs' '--run' '7' '--failed'`);
    expect(await s.act(actUrl(s.stored, "rerun"))).toContain("Herstart gestart");
    expect(s.ran).toEqual([{ argv: ["pipeline", "run-again", "--run", "7"], cwd: s.dir }]);
    expect(s.rec.shown.at(-1)).toMatchObject({ title: "Herstart gestart", toast: { tag: "t1", group: "run", level: 2 } });
  });

  it("a failed action says why in its toast", async () => {
    const s = setup();
    s.deps.run = async () => ({ code: 1, out: "error: no access to pipeline ci" });
    expect(await s.act(actUrl(s.stored, "rerun"))).toBe("failed: error: no access to pipeline ci");
    expect(s.rec.shown.at(-1)!.title).toBe("Mislukt: error: no access to pipeline ci");
  });

  it("Stil 1 uur is always one hour; Later shows the toast again after 30 minutes with a new code, the old links stop working", async () => {
    const s = setup();
    expect(await s.act(actUrl(s.stored, "quiet"))).toContain("quiet until");
    expect(readWatchConfig(s.ctx.env).quietUntil).toBe(NOW + 3_600_000);
    await s.act(actUrl(s.stored, "later"));
    expect(takeDueLater(s.ctx.env, NOW + LATER_MS - 1)).toEqual([]);
    const [again] = takeDueLater(s.ctx.env, NOW + LATER_MS);
    expect(again.id).toBe("w-1");
    expect(again.code!.n).not.toBe(s.stored.code!.n);
    expect(again.code!.used).toEqual([]);
    expect(takeDueLater(s.ctx.env, NOW + LATER_MS + 1)).toEqual([]);
    s.ctx.now = () => NOW + LATER_MS;
    await expect(s.act(actUrl(s.stored, "logs"))).rejects.toThrow(/wrong code/);
    expect(await s.act(actUrl(again, "logs"))).toContain("opened the failed logs");
  });

  it("requeue runs pr requeue with the PR of the event file", async () => {
    const s = setup();
    const p = storeEvent(s.ctx.env, ev({ id: "p-1", repo: s.dir, kind: "policy", prUrl: "https://dev.azure.com/o/p/_git/r/pullrequest/5", verbs: ["open", "quiet", "later", "requeue"] }));
    await s.act(actUrl(p, "requeue"));
    expect(s.ran).toEqual([{ argv: ["pr", "requeue", "--pr", "https://dev.azure.com/o/p/_git/r/pullrequest/5"], cwd: s.dir }]);
  });

  it("the event file is only readable by this user (POSIX), the code in it is 128 bits", () => {
    const s = setup();
    const f = join(s.ctx.env.DPEK_HOME!, "events", "w-1.json");
    if (process.platform !== "win32") expect(statSync(f).mode & 0o077).toBe(0);
    expect(readEvent(s.ctx.env, "w-1").code!.n).toHaveLength(32);
  });
});

describe("an agent that waits", () => {
  const statusDir = (env: NodeJS.ProcessEnv) => join(env.DPEK_CONFIG_HOME!, "sessions");
  // the file name the opencode plugin uses for a folder (only the "a" file is looked up by folder here)
  const writeStatus = (env: NodeJS.ProcessEnv, name: string, st: object) => {
    mkdirSync(statusDir(env), { recursive: true });
    writeFileSync(join(statusDir(env), `${name === "a" ? folderKey("/work/story-12") : name}.agent.json`), JSON.stringify(st));
  };
  const question = (over: object = {}) => ({ schema: 1, directory: "/work/story-12", session: "ses_abc", state: "waiting", waitingFor: "input", question: { text: "Welke aanpak?", kind: "question", choices: [{ label: "Snel" }, { label: "Grondig" }] }, updatedAt: new Date(NOW - 60_000).toISOString(), ...over });

  it("reads the status files: a choice question can be answered, an approval and a free question only open the chat, an old file is skipped", () => {
    const { ctx } = world();
    writeStatus(ctx.env, "a", question());
    writeStatus(ctx.env, "b", question({ session: "ses_b", waitingFor: "approval", question: { text: "approval: bash rm -rf build", kind: "permission", choices: [{ label: "once" }, { label: "reject" }] } }));
    writeStatus(ctx.env, "c", question({ session: "ses_c", question: { text: "Wat is de naam?", kind: "question" } }));
    writeStatus(ctx.env, "d", question({ session: "ses_d", updatedAt: new Date(NOW - 13 * 3_600_000).toISOString() }));
    writeStatus(ctx.env, "e", question({ session: "ses_e", state: "working" }));
    const evs = agentEvents(ctx.env, NOW).sort((x, y) => x.session!.localeCompare(y.session!));
    expect(evs.map((e) => e.session)).toEqual(["ses_abc", "ses_b", "ses_c"]);
    expect(evs[0].ask).toEqual({ folder: "/work/story-12", session: "ses_abc", text: "Welke aanpak?", choices: ["Snel", "Grondig"] });
    expect(evs[1].ask).toBeUndefined();
    expect(evs[1].message).toBe("Wacht op goedkeuring: approval: bash rm -rf build");
    expect(evs[2].ask).toBeUndefined();
    expect(evs[0].where).toBe("story-12");
  });

  it("raises one level-1 toast per question, also on the first look, and answers 2 only while the same question waits", async () => {
    const w = world();
    let polls = 0;
    w.ctx.sleep = async () => void polls++;
    writeStatus(w.ctx.env, "a", question());
    const rec = recorder();
    // Azure DevOps cannot be read here (no route): the agent's toast does not wait for it
    await runMine(w.ctx, { id: "mine", mine: true, until: "done", notify: true, timeoutMs: Number.MAX_SAFE_INTEGER, intervalMs: 60_000, started: NOW }, { notifier: rec.fn, maxPolls: 3 });
    const agent = rec.shown.filter((s) => s.toast?.title === "Agent wacht");
    expect(agent).toHaveLength(1);
    expect(agent[0].toast!.level).toBe(1);
    expect(agent[0].toast!.buttons.map((b) => b.label)).toEqual(["1 · Snel", "2 · Grondig", "Open chat"]);
    const url = agent[0].toast!.buttons[1].url;
    const id = /event=([\w-]+)/.exec(url)![1];
    const stored = readEvent(w.ctx.env, id);
    expect(stored).toMatchObject({ repo: "/work/story-12", client: "opencode", session: "ses_abc", prompt: "" });
    // the question changed in the meantime: nothing is answered
    const ran: string[][] = [];
    const deps: ActDeps = { notifier: rec.fn, run: async (argv) => (ran.push(argv), { code: 0, out: "answered (question) in ses_abc" }) };
    writeStatus(w.ctx.env, "a", question({ question: { text: "Iets anders?", kind: "question", choices: [{ label: "Ja" }] } }));
    expect(await openEvent(w.ctx, { url }, () => true, "linux", false, deps)).toContain("question changed");
    expect(ran).toEqual([]);
    expect(rec.shown.at(-1)!.title).toBe("Vraag is al veranderd");
    // the same question (a new toast for it): answer 2 goes through session answer of that folder
    writeStatus(w.ctx.env, "a", question());
    const fresh = storeEvent(w.ctx.env, { ...stored, id: `${id}-b`, code: undefined, at: NOW });
    expect(await openEvent(w.ctx, { url: actUrl(fresh, "answer2") }, () => true, "linux", false, deps)).toContain("Antwoord 2 verstuurd");
    expect(ran).toEqual([["session", "answer", "--folder", "/work/story-12", "--choice", "2"]]);
    expect(rec.shown.at(-1)!.toast!.tag).toBe(stored.tag);
  });

  it("an approval can never be answered from a toast", async () => {
    const w = world();
    const stored = storeEvent(w.ctx.env, ev({ id: "ap-1", kind: "agent", message: "Wacht op goedkeuring: bash" }));
    await expect(openEvent(w.ctx, { url: actUrl(stored, "answer1") }, () => true, "linux", false, { run: async () => ({ code: 0, out: "" }) })).rejects.toThrow(/not an action of this event/);
  });
});

describe("levels in the policy", () => {
  const item = (message: string, kind: string, needed = true): ToastItem => ({ message, needed, kind, url: "https://x/1", toast: { level: kind === "build" ? 1 : 2, title: kind, what: message, buttons: [], menu: [] } });
  const env = () => ({ DPEK_CONFIG_HOME: mkdtempSync(join(tmpdir(), "dpek-cfg-")) });

  it("level 1 is shown at once, each its own toast, never held by the 2 minute gap, and goes to Teams; a quiet hour keeps its banner away", async () => {
    const e = env();
    const rec = recorder();
    const teams: string[] = [];
    const poster = async (_e: NodeJS.ProcessEnv, m: { title: string }) => (teams.push(m.title), { ok: true });
    await deliver(e, 1_000_000, rec.fn, [item("x", "review")], { bundle: true, teams: poster });
    await deliver(e, 1_000_100, rec.fn, [item("red 1", "build"), item("red 2", "build"), item("y", "review")], { bundle: true, teams: poster });
    expect(rec.shown.map((s) => [s.message, s.toast!.level])).toEqual([["x", 2], ["red 1", 1], ["red 2", 1]]);
    expect(teams).toEqual(["build", "build"]);
    setQuiet(e, 2_000_000);
    await deliver(e, 1_500_000, rec.fn, [item("red 3", "build"), item("z", "review")], { bundle: true, teams: poster });
    expect(rec.shown.at(-1)).toMatchObject({ message: "red 3", toast: { level: 3 } });
    expect(teams).toHaveLength(2);
  });

  it("watch.json levels and teams override per kind", async () => {
    const e = env();
    writeFileSync(join(e.DPEK_CONFIG_HOME, "watch.json"), JSON.stringify({ notify: "needed", levels: { review: 1, build: 9 }, teams: ["mention"] }));
    expect(readWatchConfig(e).levels).toEqual({ review: 1 });
    const rec = recorder();
    const teams: string[] = [];
    await deliver(e, 1_000_000, rec.fn, [item("r", "review"), item("m", "mention")], { bundle: true, teams: async (_e, m) => (teams.push(m.what), { ok: true }) });
    expect(rec.shown.map((s) => [s.message, s.toast!.level])).toEqual([["r", 1], ["m", 2]]);
    expect(teams).toEqual(["r", "m"]);
    setNotifyMode(e, "off");
    expect((await deliver(e, 9_000_000, rec.fn, [item("q", "build")], { bundle: false })).skipped).toBe(1);
  });
});

describe("Teams (one way, a Workflows webhook)", () => {
  const HOOK = "https://prod-12.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?api-version=2016-06-01&sig=SECRETsig1234";
  const env = () => ({ DPEK_CONFIG_HOME: mkdtempSync(join(tmpdir(), "dpek-cfg-")) });
  const msg = { title: "Pipeline rood", what: "Build ci #7 failed", where: "repo · feature/x", links: [{ title: "Open run", url: "https://dev.azure.com/o/p/_build/results?buildId=7" }, { title: "x", url: "dpek://act?event=a&do=open&n=" + "a".repeat(32) }] };

  it("stores the webhook only in the config home, shows it masked, refuses http", () => {
    const e = env();
    expect(setWebhook(e, HOOK)).toBe("https://prod-12.westeurope.logic.azure.com/…1234");
    expect(maskWebhook(HOOK)).not.toContain("SECRET");
    expect(readTeams(e).webhook).toBe(HOOK.replace(":443", ""));
    if (process.platform !== "win32") expect(statSync(join(e.DPEK_CONFIG_HOME, "teams.json")).mode & 0o077).toBe(0);
    expect(() => setWebhook(e, "http://example.test/hook")).toThrow(/https/);
  });

  it("posts an Adaptive Card with title, what, where and only https OpenUrl buttons, never dpek://, within 28 KB", async () => {
    const e = env();
    setWebhook(e, HOOK);
    const f = fakeFetch([{ method: "POST", match: /logic\.azure\.com/, respond: () => ({ status: 202, body: {} }) }]);
    expect((await postTeams(e, msg, NOW, f.fn)).ok).toBe(true);
    const card = f.calls[0].body.attachments[0];
    expect(card.contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(card.content.body.map((b: { text: string }) => b.text)).toEqual(["Pipeline rood", "Build ci #7 failed", "repo · feature/x"]);
    expect(card.content.actions).toEqual([{ type: "Action.OpenUrl", title: "Open run", url: "https://dev.azure.com/o/p/_build/results?buildId=7" }]);
    expect(JSON.stringify(f.calls[0].body)).not.toContain("dpek://");
    const big = teamsCard({ ...msg, what: "x".repeat(60_000) });
    expect(Buffer.byteLength(JSON.stringify(big))).toBeLessThanOrEqual(28_000);
  });

  it("at most 25 posts per 5 minutes", async () => {
    const e = env();
    setWebhook(e, HOOK);
    const f = fakeFetch([{ method: "POST", match: /logic\.azure\.com/, respond: () => ({ status: 202, body: {} }) }]);
    for (let i = 0; i < TEAMS_MAX_POSTS; i++) expect((await postTeams(e, msg, NOW + i, f.fn)).ok).toBe(true);
    expect(await postTeams(e, msg, NOW + 100, f.fn)).toEqual({ ok: false, skipped: "rate" });
    expect(f.calls).toHaveLength(TEAMS_MAX_POSTS);
    expect((await postTeams(e, msg, NOW + 5 * 60_000 + 1, f.fn)).ok).toBe(true);
  });

  it("after 3 failures in a row Teams pauses, says so once in a toast and in the status; the reason never holds the URL", async () => {
    const e = env();
    setWebhook(e, HOOK);
    const down = (async () => {
      throw new TypeError(`fetch failed for ${HOOK}`);
    }) as unknown as typeof fetch;
    const rec = recorder();
    const poster = (en: NodeJS.ProcessEnv, m: typeof msg, at: number) => postTeams(en, m, at, down);
    for (let i = 0; i < 4; i++) await deliver(e, NOW + i * 1000, rec.fn, [{ message: `red ${i}`, needed: true, kind: "build", url: "https://x", toast: { level: 1, title: "Pipeline rood", what: `red ${i}`, buttons: [], menu: [] } }], { bundle: false, teams: poster });
    const paused = rec.shown.filter((s) => s.title.startsWith("Teams-kanaal werkt niet"));
    expect(paused).toHaveLength(1);
    expect(paused[0].title).not.toContain("SECRET");
    const t = readTeams(e);
    expect(t.paused?.reason).toContain("<url>");
    expect(JSON.stringify(t.paused)).not.toContain("sig=");
    // paused: nothing more is sent
    expect(await postTeams(e, msg, NOW + 10_000, down)).toEqual({ ok: false, skipped: "paused" });
  });

  it("dpek watch teams --webhook | --test | --off", async () => {
    const w = world();
    const f = fakeFetch([{ method: "POST", match: /logic\.azure\.com/, respond: () => ({ status: 202, body: {} }) }]);
    w.ctx.fetch = f.fn;
    expect(await main(["watch", "teams", "--test"], w.ctx)).toBe(1);
    expect(await main(["watch", "teams", "--webhook", HOOK], w.ctx)).toBe(0);
    expect(w.lines.join("\n")).not.toContain("SECRET");
    expect(await main(["watch", "teams", "--test"], w.ctx)).toBe(0);
    expect(f.calls).toHaveLength(1);
    expect(await main(["watch", "teams"], w.ctx)).toBe(0);
    expect(w.lines.at(-1)).toBe("Teams: on (https://prod-12.westeurope.logic.azure.com/…1234)");
    expect(await main(["watch", "teams", "--off"], w.ctx)).toBe(0);
    expect(existsSync(join(w.ctx.env.DPEK_CONFIG_HOME!, "teams.json"))).toBe(false);
  });
});

describe("on from the install", () => {
  const deps = () => {
    const reg: string[][] = [];
    const spawned: string[] = [];
    return { reg, spawned, d: { platform: "win32" as const, reg: (a: string[]) => (reg.push(a), { status: 0 }), spawner: (_r: string, id: string) => (spawned.push(id), 4321), alive: () => false, register: () => true, node: "C:\\node.exe", cli: "C:\\dpek\\cli.js" } };
  };

  it("switches watch --mine --notify on at logon and starts it, once, and says how to switch it off", () => {
    const w = world();
    const x = deps();
    const line = switchOnByDefault(w.ctx, x.d, true)!;
    expect(line).toContain("watch --mine --notify");
    expect(line).toContain("dpek watch --remove-at-logon");
    expect(x.reg[0].slice(0, 4)).toEqual(["add", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", LOGON_NAME]);
    expect(x.spawned).toEqual(["mine"]);
    expect(readSpecs(w.dir)[0]).toMatchObject({ id: "mine", notify: true });
    const choice = readChoice(w.ctx.env)!;
    // git names the root with forward slashes on Windows: the same folder
    expect({ state: choice.state, root: resolve(choice.root ?? "") }).toEqual({ state: "on", root: resolve(w.dir) });
    // a second install or the first run after an update: nothing again
    expect(switchOnByDefault(w.ctx, deps().d, true)).toBeUndefined();
  });

  it("a user who switched it off keeps it off; dpek watch --remove-at-logon is that choice", async () => {
    const w = world();
    await main(["watch", "--remove-at-logon"], w.ctx); // on Linux the Run entry part refuses; the choice is written first
    expect(readChoice(w.ctx.env)?.state).toBe("off");
    const x = deps();
    expect(switchOnByDefault(w.ctx, x.d, true)).toBeUndefined();
    expect(x.reg).toEqual([]);
    expect(x.spawned).toEqual([]);
  });

  it("not on CI, not on another system, never from a test without its own registry runner; outside a clone it waits for one", () => {
    const w = world();
    expect(switchOnByDefault({ ...w.ctx, env: { ...w.ctx.env, TF_BUILD: "True" } }, deps().d, true)).toBeUndefined();
    expect(switchOnByDefault(w.ctx, { ...deps().d, platform: "linux" }, true)).toBeUndefined();
    expect(switchOnByDefault(w.ctx, { platform: "win32" }, true)).toBeUndefined();
    expect(readChoice(w.ctx.env)).toBeUndefined();
    const outside = { ...w.ctx, cwd: mkdtempSync(join(tmpdir(), "dpek-nogit-")) };
    const x = deps();
    expect(switchOnByDefault(outside, x.d, true)).toContain("first dpek command in a clone");
    expect(readChoice(w.ctx.env)?.state).toBe("pending");
    // another command soon after does not look again; in a clone an hour later it switches on
    expect(switchOnByDefault(outside, x.d)).toBeUndefined();
    w.ctx.now = () => NOW + 3_600_001;
    expect(switchOnByDefault(w.ctx, x.d)).toContain("notifications are on");
    expect(x.spawned).toEqual(["mine"]);
  });

  it("dpek skills install says it in one line (Windows), and nothing on this test machine", async () => {
    const w = world();
    writeChoice(w.ctx.env, { state: "off", at: NOW });
    expect(await main(["skills", "install", "--client", "opencode"], w.ctx)).toBe(0);
    expect(w.lines.join("\n")).not.toContain("notifications are on");
  });
});

describe("dpek watch status", () => {
  it("says whether the watcher runs, starts at logon, whether Windows lets dpek through, the language mode, Teams; the Do Not Disturb tip once", () => {
    const w = world();
    const s = watchStatus(w.ctx, { platform: "win32", check: () => "setting=DisabledForApplication;mode=ConstrainedLanguage", alive: () => false });
    expect(s[0]).toBe("watcher: not running (start: dpek watch --mine --notify)");
    expect(s[1]).toMatch(/^at logon: off/);
    expect(s.join("\n")).toContain("Windows notifications for dpek: OFF for dpek");
    expect(s.join("\n")).toContain("PowerShell language mode: ConstrainedLanguage");
    expect(s.join("\n")).toContain("Teams: off");
    expect(s.at(-1)).toContain("Set priority notifications > Add apps > dpek");
    const again = watchStatus(w.ctx, { platform: "win32", check: () => "setting=Enabled;mode=FullLanguage", alive: () => false });
    expect(again.join("\n")).not.toContain("priority");
    expect(again.join("\n")).toContain("Windows notifications for dpek: on");
  });
});
