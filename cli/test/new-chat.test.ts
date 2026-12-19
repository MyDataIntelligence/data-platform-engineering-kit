import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { folderKey, isNaturalPoint, newChatHint, passed, thresholds, DEFAULT_THRESHOLDS } from "../src/lib/newChat.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const plugin = join(repo, "plugins", "opencode2", "dpek-session-size.js");
/** What the plugin sends after a summary (saidAgain): the user's earlier messages, marked as history. */
const HISTORY =
  "dpek: EARLIER messages of the user in this chat, word for word, kept so the summary does not lose them. History, not a new request: each is already handled unless it is still open. Start nothing because of this list.";
const STILL_VALID = "Still valid (standing decisions, oldest first):";
const EARLIER = "Earlier, already handled unless still open (oldest first):";
/** The time of day differs per run and per PC: every `[09:41]` becomes `[hh:mm]`. */
const noTimes = (text: string) => text.replace(/\[\d\d:\d\d\] /g, "[hh:mm] ");

/** What the opencode 2.0 plugin writes for the chat in `dir`. */
function size(configHome: string, dir: string, s: { sessionID?: string; contextTokens?: number; costUsd?: number; compactions?: number; updatedAt?: string }) {
  const f = join(configHome, "sessions", `${folderKey(dir)}.json`);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify({ schema: 1, directory: dir, sessionID: "ses_1", contextTokens: 0, costUsd: 0, compactions: 0, turns: 3, updatedAt: new Date().toISOString(), ...s }));
}

function storyRepo() {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "team"]);
  sh(dir, ["checkout", "-b", "feature/4711-orderexport"]);
  return dir;
}

describe("thresholds for suggesting a new chat", () => {
  it("defaults to ~150K context tokens, €3 and the second compaction; settings.json overrides each, 0 switches one off", () => {
    const home = tmp("dpek-config-");
    expect(thresholds({ DPEK_CONFIG_HOME: home })).toEqual(DEFAULT_THRESHOLDS);
    writeFileSync(join(home, "settings.json"), JSON.stringify({ suggestNewChatAtContextTokens: 2000, suggestNewChatAtCostEuro: 0, suggestNewChatAfterCompactions: "x" }));
    expect(thresholds({ DPEK_CONFIG_HOME: home })).toEqual({ contextTokens: 2000, costEuro: 0, compactions: 2 });
    const s = { directory: "x", sessionID: "s", contextTokens: 160_000, costUsd: 4, compactions: 2, turns: 1, updatedAt: "" };
    expect(passed(s, DEFAULT_THRESHOLDS)).toEqual(["contextTokens", "costEuro", "compactions"]);
    expect(passed({ ...s, contextTokens: 10, costUsd: 0, compactions: 1 }, DEFAULT_THRESHOLDS)).toEqual([]);
  });

  it("only a finished step is a natural point (not status, not a read, not --json)", () => {
    expect(isNaturalPoint("commit", ["--type", "fix"])).toBe(true);
    expect(isNaturalPoint("pr", ["create"])).toBe(true);
    expect(isNaturalPoint("goal", ["done"])).toBe(true);
    expect(isNaturalPoint("status", [])).toBe(false);
    expect(isNaturalPoint("pr", ["show"])).toBe(false);
    expect(isNaturalPoint("pr", ["create", "--json"])).toBe(false);
  });
});

describe("dpek handoff --new-chat and dpek resume", () => {
  it("writes a handoff with the agent's words and prints one paste line; resume in the new chat gives it back with the live state", async () => {
    const dir = storyRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]));
    const notes = join(tmp(), "open.md");
    writeFileSync(notes, "Open: moet de export ook CSV met BOM?\nBesloten: datumformaat ISO.\n");
    expect(await main(["handoff", "--new-chat", "--text-file", notes], ctx)).toBe(0);
    expect(lines[0]).toBe('Ga verder met story 4711: draai eerst "dpek resume --id 4711" en ga door met de volgende stap.');
    const file = /^\((.*)\)$/.exec(lines[1])![1];
    const text = readFileSync(file, "utf8");
    expect(text).toMatch(/^# Overdracht story 4711/);
    expect(text).toContain("Besloten: datumformaat ISO.");
    expect(file).not.toContain(join(dir, "handoff")); // never in the work tree (no git status noise)

    write(dir, "src/export.ts", "export {}\n");
    lines.length = 0;
    expect(await main(["resume", "--id", "4711"], ctx)).toBe(0);
    const out = lines.join("\n");
    expect(out).toContain("Open: moet de export ook CSV met BOM?");
    expect(out).toMatch(/Nu:\n {2}.*\n {2}feature\/4711-orderexport \(story 4711\), uncommitted/);
    expect(out.match(/Vorige keer:/g)).toHaveLength(1); // the live line, not the handoff's copy again
    expect(out.length).toBeLessThan(1500); // few tokens for the first answer of the new chat
  });

  it("works without a repository (a loose task in a folder) and without a story (a branch)", async () => {
    const folder = tmp("dpek-task-");
    const { ctx, lines } = ctxFor(folder, fakeFetch([]));
    expect(await main(["handoff", "--new-chat", "--text", "Next: compare the two CSV files"], ctx)).toBe(0);
    expect(lines[0]).toMatch(/^Go on with folder dpek-task-\w+: first run "dpek resume"/);
    lines.length = 0;
    expect(await main(["resume"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("Next: compare the two CSV files");

    const { dir } = makeRepo();
    sh(dir, ["checkout", "-b", "chore/cleanup"]);
    const b = ctxFor(dir, fakeFetch([]));
    expect(await main(["handoff", "--new-chat"], b.ctx)).toBe(0);
    expect(b.lines[0]).toBe('Go on with branch chore/cleanup: first run "dpek resume" and go on with the next step.');
  });

  it("resume without a handoff and without a repository says what to do instead", async () => {
    const { ctx, errs } = ctxFor(tmp("dpek-empty-"), fakeFetch([]));
    expect(await main(["resume"], ctx)).toBe(1);
    expect(errs.join("\n")).toMatch(/no handoff and no repository here/);
  });
});

describe("the chat's own opencode /goal goes along to the new chat", () => {
  it("a big chat with a running goal: nothing while it runs (the work goes on); after the user's own next message the suggestion, with the /goal line", () => {
    const dir = storyRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]));
    const home = ctx.env.DPEK_CONFIG_HOME!;
    size(home, dir, { contextTokens: 351_000 });
    writeFileSync(join(home, "sessions", `${folderKey(dir)}.agent.json`), JSON.stringify({ goal: { text: "Integratietest groen voor de branch en de PR", setAt: "2026-12-04T07:00:00Z", status: "active" } }));
    const c = { ...ctx, env: { ...ctx.env, DPEK_AUTOPILOT: "", OPENCODE_SESSION_ID: "ses_1" }, now: () => Date.parse("2026-12-07T10:00:00Z") };
    // the goal runs: no suggestion at all, at every natural point
    expect(newChatHint(c)).toEqual([]);
    expect(newChatHint({ ...c, now: () => Date.parse("2026-12-07T10:30:00Z") })).toEqual([]);
    // a message of the user from before the chat got big does not count
    writeFileSync(join(home, "sessions", "asks-ses_1.json"), JSON.stringify({ asks: [{ at: "2026-12-07T09:00:00.000Z", text: "maak de integratietest groen" }] }));
    expect(newChatHint(c)).toEqual([]);
    // the user is back: their own message after it, then the suggestion
    writeFileSync(join(home, "sessions", "asks-ses_1.json"), JSON.stringify({ asks: [{ at: "2026-12-07T09:00:00.000Z", text: "maak de integratietest groen" }, { at: "2026-12-07T11:00:00.000Z", text: "hoe staat het?" }] }));
    // the size, once, and nothing to act on: no handoff file and no line to paste (the agent took "Overdracht: <file>" for an
    // order, ran dpek handoff --new-chat by itself and the run stopped)
    const hint = newChatHint({ ...c, now: () => Date.parse("2026-12-07T11:00:05Z") });
    expect(hint).toEqual([
      "Dit gesprek is groot (351K tokens). Het doel loopt door in dit gesprek; een nieuw gesprek alleen als jij erom vraagt.",
      "(agent: the goal is active: give the line above once in your next report and go on with the next task; no stop, no dpek handoff, never pause the goal for it)",
    ]);
    expect(hint.join("\n")).not.toMatch(/Overdracht:|Handoff:|dpek resume|\/goal /);
    // said once: the next natural point is quiet again
    expect(newChatHint({ ...c, now: () => Date.parse("2026-12-07T11:05:00Z") })).toEqual([]);
  });
});

describe("dpek handoff --new-chat while a goal runs: only on the user's word", () => {
  const world = () => {
    const dir = storyRepo();
    const c = ctxFor(dir, fakeFetch([]));
    c.ctx.env = { ...c.ctx.env, DPEK_AUTOPILOT: "", OPENCODE_SESSION_ID: "ses_1" };
    const home = c.ctx.env.DPEK_CONFIG_HOME!;
    size(home, dir, { contextTokens: 400_000 });
    const says = (...texts: string[]) => writeFileSync(join(home, "sessions", "asks-ses_1.json"), JSON.stringify({ asks: texts.map((text, i) => ({ at: `2026-12-07T0${i + 1}:00:00.000Z`, text })) }));
    const goalState = async () => {
      c.lines.length = 0;
      await main(["goal", "show", "--id", "4711", "--json"], c.ctx);
      return JSON.parse(c.lines[0]).goal.state as string;
    };
    return { dir, home, says, goalState, ...c };
  };

  it("the agent runs it by itself: nothing is written, the goal is not paused, one line says the goal goes on", async () => {
    const w = world();
    await main(["goal", "set", "--id", "4711", "--text", "PR with every criterion proven"], w.ctx);
    w.says("maak story 4711 af", "ja");
    w.lines.length = 0;
    expect(await main(["handoff", "--new-chat", "--text", "open: de integratietest"], w.ctx)).toBe(0);
    expect(w.lines).toEqual(["the goal goes on in this chat: no handoff written, the goal is not paused; go on with the next step (dpek goal check). A new chat only when the user asks for one in their own message"]);
    expect(existsSync(join(w.dir, ".git", "dpek", "handoff-4711.md"))).toBe(false);
    expect(existsSync(join(w.home, "sessions", "handed-off-ses_1.json"))).toBe(false);
    expect(await w.goalState()).toBe("active");
    // --json: the same, for a program
    w.lines.length = 0;
    expect(await main(["handoff", "--new-chat", "--json"], w.ctx)).toBe(0);
    expect(JSON.parse(w.lines[0])).toMatchObject({ file: null, pausedGoal: null, skipped: "goal-active" });
  });

  it("the user's last message asks for a new chat (or --user-asked): the handoff, and the goal paused for the new chat", async () => {
    const w = world();
    await main(["goal", "set", "--id", "4711", "--text", "PR with every criterion proven"], w.ctx);
    // an earlier wish does not count, and "geen nieuw gesprek" is no wish
    w.says("ga verder in een nieuw gesprek", "nee, geen nieuw gesprek, ga hier door");
    w.lines.length = 0;
    await main(["handoff", "--new-chat"], w.ctx);
    expect(w.lines[0]).toMatch(/^the goal goes on in this chat/);
    expect(await w.goalState()).toBe("active");
    for (const wish of ["dit wordt te groot, maak een overdracht voor een nieuw gesprek", "start a new chat please", "doe maar een handoff"]) {
      await main(["goal", "resume", "--id", "4711"], w.ctx);
      w.says("maak story 4711 af", wish);
      w.lines.length = 0;
      expect(await main(["handoff", "--new-chat"], w.ctx), wish).toBe(0);
      expect(w.lines[0], wish).toBe('Ga verder met story 4711: draai eerst "dpek resume --id 4711" en ga door met de volgende stap.');
      expect(await w.goalState(), wish).toBe("paused");
    }
    // a client without the plugin (the messages are not known): the flag, and the refusal names it
    const other = world();
    await main(["goal", "set", "--id", "4711", "--text", "PR with every criterion proven"], other.ctx);
    other.lines.length = 0;
    await main(["handoff", "--new-chat"], other.ctx);
    expect(other.lines[0]).toMatch(/^the goal goes on in this chat.*\(they did: dpek handoff --new-chat --user-asked\)$/);
    other.lines.length = 0;
    expect(await main(["handoff", "--new-chat", "--user-asked"], other.ctx)).toBe(0);
    expect(other.lines[0]).toMatch(/^Ga verder met story 4711/);
    expect(await other.goalState()).toBe("paused");
  });

  it("goal check on a goal such a handoff paused: one line with the way on (dpek goal resume)", async () => {
    const w = world();
    await main(["goal", "set", "--id", "4711", "--text", "PR with every criterion proven"], w.ctx);
    await main(["handoff", "--new-chat", "--user-asked"], w.ctx);
    w.lines.length = 0;
    expect(await main(["goal", "check", "--id", "4711"], w.ctx)).toBe(0);
    expect(w.lines[0].split("\n")).toEqual(["goal paused: PR with every criterion proven", "paused by dpek handoff --new-chat: nothing goes on by itself. To go on in this chat: dpek goal resume --id 4711"]);
    w.lines.length = 0;
    await main(["goal", "check", "--id", "4711", "--json"], w.ctx);
    expect(JSON.parse(w.lines[0])).toMatchObject({ reached: false, state: "paused", next: "dpek goal resume --id 4711" });
  });

  it("without a goal the handoff works as before", async () => {
    const w = world();
    expect(await main(["handoff", "--new-chat"], w.ctx)).toBe(0);
    expect(w.lines[0]).toBe('Ga verder met story 4711: draai eerst "dpek resume --id 4711" en ga door met de volgende stap.');
    expect(w.lines[2]).toMatch(/this chat is handed off: finish the step you are on/);
  });
});

describe("going on in a new chat stops the old chat softly", () => {
  it("'handoff --to nieuwe sessie' is the new chat: the goal is paused, and the plugin stops opencode's goal follow-up and restart resume of that chat only", async () => {
    const dir = storyRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]));
    const home = ctx.env.DPEK_CONFIG_HOME!;
    size(home, dir, { sessionID: "ses_old", contextTokens: 400_000 });
    expect(await main(["goal", "set", "--id", "4711", "--text", "PR with every criterion proven"], ctx)).toBe(0);
    // the user asked for it (their last message): a goal is paused for a new chat only on their word
    ctx.env.OPENCODE_SESSION_ID = "ses_old";
    writeFileSync(join(home, "sessions", "asks-ses_old.json"), JSON.stringify({ asks: [{ at: "2026-12-07T09:00:00.000Z", text: "ga verder in een nieuwe sessie" }] }));
    lines.length = 0;
    expect(await main(["handoff", "--to", "nieuwe sessie"], ctx)).toBe(0);
    expect(lines[0]).toBe('Ga verder met story 4711: draai eerst "dpek resume --id 4711" en ga door met de volgende stap.');
    expect(lines[2]).toMatch(/handed off and its goal is paused: finish the step you are on.*start no new work/);
    lines.length = 0;
    await main(["goal", "show", "--id", "4711"], ctx);
    expect(lines[0]).toMatch(/goal \(paused\)/);
    lines.length = 0;
    expect(await main(["resume", "--id", "4711"], ctx)).toBe(0);
    // the new chat: resume switches the goal on again, and the handoff carries the /goal line to paste
    expect(lines.join("\n")).toContain("Doel weer actief: PR with every criterion proven");
    expect(lines.join("\n")).toContain("/goal PR with every criterion proven");
    lines.length = 0;
    await main(["goal", "show", "--id", "4711"], ctx);
    expect(lines[0]).toMatch(/goal \(active\)/);

    const m = (await import(pathToFileURL(join(repo, "plugins", "opencode2", "dpek-run-state.js")).href)) as { onEvent: (d: string, s: Set<string>, e: unknown, a: unknown) => void };
    const stopped: string[] = [];
    const act = { send: () => {}, later: () => {}, interrupt: (id: string) => void stopped.push(id), env: ctx.env };
    const seen = new Set(["ses_old", "ses_new"]);
    const goalFollowUp = (sessionID: string) => ({ type: "session.synthetic", data: { sessionID, text: "Continue working toward the active goal.", metadata: { source: "goal" } } });
    m.onEvent(dir, seen, goalFollowUp("ses_old"), act);
    m.onEvent(dir, seen, { type: "session.execution.started", data: { sessionID: "ses_old" } }, act);
    m.onEvent(dir, seen, { type: "session.synthetic", data: { sessionID: "ses_old", description: "Continuing after restart", metadata: { notice: "restart" } } }, act);
    m.onEvent(dir, seen, goalFollowUp("ses_new"), act); // the new chat goes on
    m.onEvent(dir, seen, { type: "session.execution.started", data: { sessionID: "ses_new" } }, act);
    expect(stopped).toEqual(["ses_old", "ses_old", "ses_old"]);
  });

  it("the hint's line pasted in a new chat: dpek resume hands the chat that wrote it over, so the two do not both work on (analysis 4-12)", async () => {
    const dir = storyRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]));
    const home = ctx.env.DPEK_CONFIG_HOME!;
    // the old chat is big: the hint writes the handoff, nothing is handed over yet
    size(home, dir, { sessionID: "ses_old", contextTokens: 350_000 });
    const hint = newChatHint(ctx);
    expect(hint[0]).toMatch(/^Nieuw gesprek: dit gesprek is groot/);
    // the path is shown with forward slashes: a chat renders markdown, and "\." there loses its backslash
    expect(hint.find((l) => l.startsWith("Overdracht: "))).not.toContain("\\");
    expect(existsSync(join(home, "sessions", "handed-off-ses_old.json"))).toBe(false);
    // the new chat runs the pasted dpek resume
    lines.length = 0;
    expect(await main(["resume", "--id", "4711"], { ...ctx, env: { ...ctx.env, OPENCODE_SESSION_ID: "ses_new" } })).toBe(0);
    expect(lines.join("\n")).toContain("De vorige chat (ses_old) gaat niet meer vanzelf door (doel, herstart, achtergrondresultaten); typen daar kan nog.");
    expect(existsSync(join(home, "sessions", "handed-off-ses_old.json"))).toBe(true);
    // said once: a second resume says nothing more about it
    lines.length = 0;
    await main(["resume", "--id", "4711"], { ...ctx, env: { ...ctx.env, OPENCODE_SESSION_ID: "ses_new" } });
    expect(lines.join("\n")).not.toContain("De vorige chat");
    // the old chat's background result no longer wakes it; the new chat's does; the user's own message in the old chat is not touched
    const m = (await import(pathToFileURL(join(repo, "plugins", "opencode2", "dpek-run-state.js")).href)) as { onEvent: (d: string, s: Set<string>, e: unknown, a: unknown) => void };
    const stopped: string[] = [];
    const act = { send: () => {}, later: () => {}, interrupt: (id: string) => void stopped.push(id), env: ctx.env };
    const seen = new Set(["ses_old", "ses_new"]);
    const shellDone = (sessionID: string) => ({ type: "session.synthetic", data: { sessionID, text: '<background-result kind="shell" state="completed">run 12 failed</background-result>', metadata: { source: "shell", state: "completed" } } });
    m.onEvent(dir, seen, shellDone("ses_old"), act);
    m.onEvent(dir, seen, shellDone("ses_new"), act);
    m.onEvent(dir, seen, { type: "session.execution.started", data: { sessionID: "ses_new" } }, act);
    expect(stopped).toEqual(["ses_old"]);
  });
});

describe("the suggestion at a natural point", () => {
  it("a big chat gets one suggestion after a commit, in the team language, once per threshold", async () => {
    const dir = storyRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]));
    const home = ctx.env.DPEK_CONFIG_HOME!;
    size(home, dir, { contextTokens: 162_000, costUsd: 3.5 });
    const hint = newChatHint(ctx);
    expect(hint[0]).toBe('Nieuw gesprek: dit gesprek is groot (162K tokens, ongeveer €3,15). Een nieuw gesprek scheelt kosten. Plak daar: Ga verder met story 4711: draai eerst "dpek resume --id 4711" en ga door met de volgende stap.');
    expect(hint[2]).toMatch(/no stop/);
    expect(newChatHint(ctx)).toEqual([]); // told once
    size(home, dir, { contextTokens: 170_000, costUsd: 3.6, compactions: 2 });
    expect(newChatHint(ctx)[0]).toMatch(/2 keer samengevat/); // a new threshold: once more
    size(home, dir, { sessionID: "ses_2", contextTokens: 155_000 });
    expect(newChatHint(ctx)).toHaveLength(3); // another chat: told again

    // through the router: after a finished step, not after status
    size(home, dir, { sessionID: "ses_3", contextTokens: 200_000 });
    lines.length = 0;
    await main(["status", "--resume"], ctx);
    expect(lines.join("\n")).not.toMatch(/Nieuw gesprek/);
    await main(["note", "add", "x"], ctx);
    expect(lines.join("\n")).not.toMatch(/Nieuw gesprek/);
    await main(["goal", "set", "--id", "4711", "--text", "PR open"], ctx);
    expect(await main(["goal", "done", "--id", "4711"], ctx)).toBe(0);
    expect(lines.filter((l) => l.startsWith("Nieuw gesprek:"))).toHaveLength(1);
  });

  it("a subagent never gets the suggestion: it runs with DPEK_JOB, or opencode names a session that is not the big chat", () => {
    const dir = storyRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]));
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { contextTokens: 251_000 });
    expect(newChatHint({ ...ctx, env: { ...ctx.env, DPEK_JOB: "T1" } })).toEqual([]);
    expect(newChatHint({ ...ctx, env: { ...ctx.env, OPENCODE_SESSION_ID: "ses_kid" } })).toEqual([]);
    expect(newChatHint(ctx)[0]).toMatch(/251K tokens/); // the chat itself still does
  });

  it("a chat that goes on growing is told again at 300K, 450K and further, and again when it is big again after a summary", () => {
    const dir = storyRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]));
    const home = ctx.env.DPEK_CONFIG_HOME!;
    size(home, dir, { contextTokens: 251_000 });
    expect(newChatHint(ctx)[0]).toMatch(/251K tokens/);
    size(home, dir, { contextTokens: 290_000 });
    expect(newChatHint(ctx)).toEqual([]); // the same step
    size(home, dir, { contextTokens: 310_000 });
    expect(newChatHint(ctx)[0]).toMatch(/310K tokens/);
    size(home, dir, { contextTokens: 702_000 });
    expect(newChatHint(ctx)[0]).toMatch(/702K tokens/);
    // summarised, then big again: told again
    size(home, dir, { contextTokens: 40_000 });
    expect(newChatHint(ctx)).toEqual([]);
    size(home, dir, { contextTokens: 160_000 });
    expect(newChatHint(ctx)[0]).toMatch(/160K tokens/);
  });

  it("a small chat, a stale size or no size at all (another client) says nothing", () => {
    const dir = storyRepo();
    const { ctx } = ctxFor(dir, fakeFetch([]));
    expect(newChatHint(ctx)).toEqual([]);
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { contextTokens: 20_000, costUsd: 0.4 });
    expect(newChatHint(ctx)).toEqual([]);
    size(ctx.env.DPEK_CONFIG_HOME!, dir, { contextTokens: 900_000, updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString() });
    expect(newChatHint(ctx)).toEqual([]);
  });

  it("the size of the set folder counts for a repository inside it; with an active goal the run state carries the suggestion", async () => {
    const set = tmp("dpek-set-");
    const dir = join(set, "repo-a");
    mkdirSync(dir);
    sh(dir, ["init", "-b", "feature/101-orderexport"]);
    writeFileSync(join(set, ".dpek-set.json"), JSON.stringify({ story: 101, branch: "feature/101-orderexport", repos: [{ name: "repo-a", source: "x", path: dir }] }));
    writeFileSync(join(set, ".dpek-run-101.json"), JSON.stringify({ schema: 1, id: 101, running: true, step: 3, total: 8, label: "build", steps: [], goal: { text: "PR open", state: "active", setAt: "2026-11-29T08:00:00Z" } }));
    const { ctx } = ctxFor(dir, fakeFetch([]));
    size(ctx.env.DPEK_CONFIG_HOME!, set, { contextTokens: 151_000 });
    // the goal runs: the agent hears nothing and goes on; the bar (the run state) shows it for the user
    expect(newChatHint(ctx)).toEqual([]);
    expect(readFileSync(join(set, ".dpek-handoff-101.md"), "utf8")).toContain("/goal PR open");
    const run = JSON.parse(readFileSync(join(set, ".dpek-run-101.json"), "utf8"));
    expect(run.newChat).toMatchObject({ contextTokens: 151_000, line: 'Go on with story 101: first run "dpek resume --id 101" and go on with the next step.' });
    expect(existsSync(join(set, ".dpek-handoff-101.md"))).toBe(true);
    expect(run.goal.state).toBe("active"); // the goal goes on
  });
});

describe("the new-chat suggestion comes in time, for the right chat", () => {
  it("a turn that ends above 150K says so in the chat once, again only after 50K more; dpek in a sister repo reads the size of the chat that started it; a new set of the story finds the handoff", async () => {
    const m = (await import(pathToFileURL(plugin).href)) as { tracker: (d: string, env: NodeJS.ProcessEnv, now?: () => number, notify?: (s: string, t: string) => void) => { onEvent: (e: unknown) => void } };
    const chatFolder = tmp("dpek-set-"); // opencode runs here
    const dir = storyRepo(); // dpek runs here: another folder, not below the chat's
    const { ctx, lines } = ctxFor(dir, fakeFetch([]));
    const env = { DPEK_CONFIG_HOME: ctx.env.DPEK_CONFIG_HOME! };
    const said: string[] = [];
    const t = m.tracker(chatFolder, env, () => Date.now(), (_s, text) => void said.push(text));
    const at = { location: { directory: chatFolder } };
    const turn = (context: number) => {
      t.onEvent({ type: "session.step.ended", ...at, data: { sessionID: "ses_a", tokens: { input: context, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } });
      t.onEvent({ type: "session.execution.succeeded", ...at, data: { sessionID: "ses_a" } });
    };
    t.onEvent({ type: "session.execution.started", ...at, data: { sessionID: "ses_a" } });
    turn(90_000);
    turn(160_000);
    turn(190_000);
    expect(said).toEqual([expect.stringMatching(/^dpek: this chat is big \(160K tokens\).*say "nieuw gesprek"/)]);
    turn(215_000);
    expect(said).toHaveLength(2);

    // the chat starts dpek in a repository outside its folder: the CLI takes that chat's size
    t.onEvent({ type: "session.tool.called", ...at, data: { sessionID: "ses_a", tool: "shell", input: { command: "dpek commit --type fix" } } });
    const hint = newChatHint(ctx);
    expect(hint[0]).toMatch(/^Nieuw gesprek: dit gesprek is groot \(215K tokens\)/);

    // the new chat runs in a new worktree of the same story (another folder): dpek resume finds the handoff
    const other = storyRepo();
    const b = ctxFor(other, fakeFetch([]));
    b.ctx.env.DPEK_CONFIG_HOME = env.DPEK_CONFIG_HOME;
    expect(await main(["resume", "--id", "4711"], b.ctx)).toBe(0);
    expect(b.lines.join("\n")).toMatch(/^# Overdracht story 4711/);
    expect(lines.length).toBe(0);
  });
});

describe("last-dpek-call.json: one write per turn, not one per dpek call", () => {
  it("ten dpek calls of one chat write it once; another chat or folder at once; the same chat again after 30 s; a file another process wrote is written again", async () => {
    const m = (await import(pathToFileURL(plugin).href)) as { lastCallFile: (env: NodeJS.ProcessEnv) => string; tracker: (d: string, env: NodeJS.ProcessEnv, now?: () => number) => { onEvent: (e: unknown) => void } };
    const env = { DPEK_CONFIG_HOME: tmp("dpek-cfg-call-") };
    const [folderA, folderB] = [tmp("dpek-chat-a-"), tmp("dpek-chat-b-")];
    let now = Date.parse("2026-12-01T10:00:00Z");
    const a = m.tracker(folderA, env, () => now);
    const b = m.tracker(folderB, env, () => now); // another folder: its own tracker, the same file
    const call = (t: typeof a, folder: string, sessionID: string) => t.onEvent({ type: "session.tool.called", location: { directory: folder }, data: { sessionID, tool: "shell", input: { command: "dpek jobs update --id 1 --job T1" } } });
    const note = () => JSON.parse(readFileSync(m.lastCallFile(env), "utf8")) as { sessionID: string; at: string };

    for (let i = 0; i < 10; i++, now += 2_000) call(a, folderA, "ses_a");
    expect(note()).toEqual(expect.objectContaining({ sessionID: "ses_a", at: "2026-12-01T10:00:00.000Z" })); // written once

    call(b, folderB, "ses_b"); // another chat in another folder: at once
    expect(note().sessionID).toBe("ses_b");
    call(a, folderA, "ses_a"); // back to the first chat: at once, its own memory does not hide the other write
    expect(note()).toEqual(expect.objectContaining({ sessionID: "ses_a", at: new Date(now).toISOString() }));

    now += 31_000; // the same chat 31 s later: written again, so the CLI never reads a note older than it accepts
    call(a, folderA, "ses_a");
    expect(note().at).toBe(new Date(now).toISOString());
  });
});

describe("opencode 2.4: the new-chat suggestion starts no model turn and leaves nothing waiting (live 2.4.2)", () => {
  it("no line in the chat on 2.4 and later (it would wait in the inbox and hang `opencode run`): the size file carries it", async () => {
    const m = (await import(pathToFileURL(plugin).href)) as {
      chatLineShows: (v: unknown) => boolean;
      sizeFile: (d: string, env: NodeJS.ProcessEnv) => string;
      tracker: (d: string, env: NodeJS.ProcessEnv, now?: () => number, notify?: (s: string, t: string) => void, opts?: { chatLine?: boolean }) => { onEvent: (e: unknown) => void };
    };
    expect([m.chatLineShows("2.4.2"), m.chatLineShows("2.5.0"), m.chatLineShows("3.0.1")]).toEqual([false, false, false]);
    expect([m.chatLineShows("2.3.2"), m.chatLineShows("0.0.0-beta-19271"), m.chatLineShows(undefined)]).toEqual([true, true, true]);
    const chatFolder = tmp("dpek-chat24-");
    const env = { DPEK_CONFIG_HOME: tmp("dpek-cfg24-") };
    const said: string[] = [];
    const t = m.tracker(chatFolder, env, () => Date.parse("2026-12-01T00:00:00Z"), (_s, text) => void said.push(text), { chatLine: false });
    const at = { location: { directory: chatFolder } };
    t.onEvent({ type: "session.execution.started", ...at, data: { sessionID: "ses_a" } });
    t.onEvent({ type: "session.step.ended", ...at, data: { sessionID: "ses_a", tokens: { input: 155_464, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } });
    t.onEvent({ type: "session.execution.succeeded", ...at, data: { sessionID: "ses_a" } });
    expect(said).toEqual([]);
    const size = JSON.parse(readFileSync(m.sizeFile(chatFolder, env), "utf8"));
    expect(size.newChat).toMatchObject({ contextTokens: 155_464, at: "2026-12-01T00:00:00.000Z", line: expect.stringMatching(/^dpek: this chat is big \(155K tokens\).*nieuw gesprek/) });
  });
});

describe("the user's own corrections survive a summary and a handoff", () => {
  it("'geen unit test' is kept verbatim: back in the chat after a compaction, and in the handoff for the new chat", async () => {
    const m = (await import(pathToFileURL(plugin).href)) as { tracker: (d: string, env: NodeJS.ProcessEnv, now?: () => number, notify?: (s: string, t: string) => void) => { onEvent: (e: unknown) => void } };
    const dir = storyRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]));
    const env = { DPEK_CONFIG_HOME: ctx.env.DPEK_CONFIG_HOME! };
    const said: string[] = [];
    const t = m.tracker(dir, env, () => Date.now(), (_s, text) => void said.push(text));
    const at = { location: { directory: dir } };
    const user = (text: string) => t.onEvent({ type: "session.inbox.enqueued", ...at, data: { sessionID: "ses_a", inboxID: "in_1", item: { type: "user", payload: { text }, delivery: "steer" } } });
    t.onEvent({ type: "session.execution.started", ...at, data: { sessionID: "ses_a" } });
    user("Bouw de integratietest voor de export. Geen unit tests toevoegen.");
    user("de pipeline werkt niet, kijk even"); // no rule
    user("kun je aub geen unit-testmodule meenemen? docs/source niet bijwerken");
    t.onEvent({ type: "session.compaction.ended", ...at, data: { sessionID: "ses_a", reason: "auto", text: "Geen grote set nieuwe unit tests" } });
    // marked as earlier messages (history), each with its time; the rules ("geen ...") first, the rest after them
    expect(said.map(noTimes)).toEqual([`${HISTORY}\n${STILL_VALID}\n- [hh:mm] Geen unit tests toevoegen.\n- [hh:mm] kun je aub geen unit-testmodule meenemen?\n${EARLIER}\n- [hh:mm] docs/source niet bijwerken`]);

    expect(await main(["handoff", "--new-chat"], ctx)).toBe(0);
    const text = readFileSync(/^\((.*)\)$/.exec(lines[1])![1], "utf8");
    expect(text).toContain("De gebruiker zei (letterlijk, geldt nog):\n  - Geen unit tests toevoegen.\n  - kun je aub geen unit-testmodule meenemen?");
  });
});

describe("a question is no correction, and a rule the user takes back does not come back", () => {
  it("'kun je niet gewoon even een schedule maken?' is not kept; 'geen schedule maken' is gone after 'dat schedule hoeft niet meer'", async () => {
    const m = (await import(pathToFileURL(plugin).href)) as { tracker: (d: string, env: NodeJS.ProcessEnv, now?: () => number, notify?: (s: string, t: string) => void) => { onEvent: (e: unknown) => void } };
    const dir = tmp("dpek-work-");
    const env = { DPEK_CONFIG_HOME: tmp("dpek-cfg-") };
    const said: string[] = [];
    const t = m.tracker(dir, env, () => Date.now(), (_s, text) => void said.push(text));
    const at = { location: { directory: dir } };
    const user = (text: string) => t.onEvent({ type: "session.inbox.enqueued", ...at, data: { sessionID: "ses_a", item: { type: "user", payload: { text } } } });
    const compaction = () => t.onEvent({ type: "session.compaction.ended", ...at, data: { sessionID: "ses_a" } });
    t.onEvent({ type: "session.execution.started", ...at, data: { sessionID: "ses_a" } });
    user("kun je niet gewoon even een .schedule maken?");
    user("Geen unit tests toevoegen. Geen schedule maken voor de export.");
    compaction();
    expect(said.map(noTimes)).toEqual([`${HISTORY}\n${STILL_VALID}\n- [hh:mm] Geen unit tests toevoegen.\n- [hh:mm] Geen schedule maken voor de export.`]);
    user("dat schedule hoeft niet meer, het gaat nu om de tags");
    user("voeg toch unit tests toe");
    compaction();
    expect(noTimes(said[1])).toBe(`${HISTORY}\n${STILL_VALID}\n- [hh:mm] dat schedule hoeft niet meer, het gaat nu om de tags`);
  });
});

describe("after a summary the user's earlier messages come back as history, not as a new request", () => {
  type Said = {
    tracker: (d: string, env: NodeJS.ProcessEnv, now?: () => number, notify?: (s: string, t: string, description?: string) => void) => { onEvent: (e: unknown) => void };
    saidFile: (session: string, env: NodeJS.ProcessEnv) => string;
    saidAgain: (said: string[], at?: Record<string, string>) => string;
    standing: (line: string) => boolean;
    hhmm: (iso?: string) => string;
  };
  const local = (iso: string) => {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  it("the first line says so, every quote has its time, the standing decisions come first and a message for that moment after them", async () => {
    const m = (await import(pathToFileURL(plugin).href)) as Said;
    const dir = tmp("dpek-work-");
    const env = { DPEK_CONFIG_HOME: tmp("dpek-cfg-") };
    const sent: Array<{ text: string; description?: string }> = [];
    let clock = Date.parse("2026-12-01T09:05:00Z");
    const t = m.tracker(dir, env, () => clock, (_s, text, description) => void sent.push({ text, description }));
    const at = { location: { directory: dir } };
    const user = (text: string, time: string) => {
      clock = Date.parse(time);
      t.onEvent({ type: "session.inbox.enqueued", ...at, data: { sessionID: "ses_a", item: { type: "user", payload: { text } } } });
    };
    t.onEvent({ type: "session.execution.started", ...at, data: { sessionID: "ses_a" } });
    user("ff geen integratietest starten", "2026-12-01T09:05:00Z");
    user("nee doel is staging", "2026-12-01T09:40:00Z");
    user("de foutmelding niet aanpassen", "2026-12-01T10:15:00Z");
    user("nooit zelf een workspace aanmaken", "2026-12-01T11:30:00Z");
    // the time of each line is kept in the file, next to the lines the CLI reads for the handoff
    const file = JSON.parse(readFileSync(m.saidFile("ses_a", env), "utf8")) as { said: string[]; at: Record<string, string> };
    expect(file.said).toEqual(["ff geen integratietest starten", "nee doel is staging", "de foutmelding niet aanpassen", "nooit zelf een workspace aanmaken"]);
    expect(file.at["nee doel is staging"]).toBe("2026-12-01T09:40:00.000Z");

    clock = Date.parse("2026-12-01T12:00:00Z");
    t.onEvent({ type: "session.compaction.ended", ...at, data: { sessionID: "ses_a" } });
    expect(sent).toHaveLength(1);
    expect(sent[0].description).toBe("dpek: earlier messages of the user (history)");
    expect(sent[0].text.split("\n")).toEqual([
      "dpek: EARLIER messages of the user in this chat, word for word, kept so the summary does not lose them. History, not a new request: each is already handled unless it is still open. Start nothing because of this list.",
      "Still valid (standing decisions, oldest first):",
      `- [${local("2026-12-01T09:40:00Z")}] nee doel is staging`,
      `- [${local("2026-12-01T11:30:00Z")}] nooit zelf een workspace aanmaken`,
      "Earlier, already handled unless still open (oldest first):",
      `- [${local("2026-12-01T09:05:00Z")}] ff geen integratietest starten`,
      `- [${local("2026-12-01T10:15:00Z")}] de foutmelding niet aanpassen`,
    ]);
  });

  it("at most the last 8 come back, and a file of before the time was kept is still read (its lines without a time)", async () => {
    const m = (await import(pathToFileURL(plugin).href)) as Said;
    const dir = tmp("dpek-work-");
    const env = { DPEK_CONFIG_HOME: tmp("dpek-cfg-") };
    const sent: string[] = [];
    const t = m.tracker(dir, env, () => Date.parse("2026-12-01T12:00:00Z"), (_s, text) => void sent.push(text));
    const at = { location: { directory: dir } };
    // an old file: the lines only
    mkdirSync(dirname(m.saidFile("ses_old", env)), { recursive: true });
    writeFileSync(m.saidFile("ses_old", env), JSON.stringify({ sessionID: "ses_old", said: Array.from({ length: 10 }, (_, i) => `geen stap ${i + 1} overslaan`) }));
    t.onEvent({ type: "session.execution.started", ...at, data: { sessionID: "ses_old" } });
    t.onEvent({ type: "session.inbox.enqueued", ...at, data: { sessionID: "ses_old", item: { type: "user", payload: { text: "de docs niet bijwerken" } } } });
    t.onEvent({ type: "session.compaction.ended", ...at, data: { sessionID: "ses_old" } });
    const rows = sent[0].split("\n").filter((l) => l.startsWith("- "));
    expect(rows).toEqual([
      ...[4, 5, 6, 7, 8, 9, 10].map((n) => `- geen stap ${n} overslaan`),
      `- [${local("2026-12-01T12:00:00Z")}] de docs niet bijwerken`,
    ]);
    expect(m.hhmm(undefined)).toBe("");
    expect(m.hhmm("not a time")).toBe("");
  });

  it("a rule for the rest of the chat is a standing decision; an order for that moment is not", async () => {
    const m = (await import(pathToFileURL(plugin).href)) as Said;
    expect(["altijd eerst de tekst tonen", "nooit pushen zonder te vragen", "geen unit tests", "dat hoeft niet meer", "doel is staging", "de pr moet naar staging"].map(m.standing)).toEqual([true, true, true, true, true, true]);
    expect(["ff geen integratietest starten", "deze keer geen push", "de foutmelding niet aanpassen"].map(m.standing)).toEqual([false, false, false]);
    expect(m.saidAgain(["de foutmelding niet aanpassen"])).toBe(`${HISTORY}\n${EARLIER}\n- de foutmelding niet aanpassen`);
  });
});

describe("the opencode 2.0 plugin dpek-session-size", () => {
  type Tracker = { onEvent: (e: unknown) => void; file: string };
  const load = async () => (await import(pathToFileURL(plugin).href)) as { default: { id: string; setup: unknown }; tracker: (d: string, env: NodeJS.ProcessEnv, now?: () => number) => Tracker; folderKey: (d: string) => string };
  const loc = (directory: string) => ({ location: { directory } });

  it("uses the same folder key as the CLI", async () => {
    const m = await load();
    expect(m.default.id).toBe("dpek-session-size");
    const d = tmp("dpek-key-");
    expect(m.folderKey(d)).toBe(folderKey(d));
    expect(m.folderKey(`${d}/`)).toBe(folderKey(d));
  });

  it("counts context tokens, cost and compactions of this folder's top-level chat; subagents and other folders are left out", async () => {
    const m = await load();
    const dir = tmp("dpek-set-");
    const home = tmp("dpek-config-");
    const t = m.tracker(dir, { DPEK_CONFIG_HOME: home });
    const read = () => JSON.parse(readFileSync(t.file, "utf8"));
    t.onEvent({ type: "session.execution.started", ...loc(dir), data: { sessionID: "ses_a" } });
    expect(read()).toMatchObject({ sessionID: "ses_a", contextTokens: 0 }); // a new chat starts at zero
    t.onEvent({ type: "session.step.ended", ...loc(dir), data: { sessionID: "ses_a", cost: 0.1, tokens: { input: 1200, output: 300, reasoning: 0, cache: { read: 98_000, write: 800 } } } });
    expect(read().contextTokens).toBe(100_000); // within a long turn: written when it passed another 10K
    t.onEvent({ type: "session.usage.updated", data: { sessionID: "ses_a", cost: 2.4, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } });
    // a subagent: created with a parent, its big steps do not count
    t.onEvent({ type: "session.created", ...loc(dir), data: { sessionID: "ses_child", parentID: "ses_a" } });
    t.onEvent({ type: "session.execution.started", ...loc(dir), data: { sessionID: "ses_child" } });
    t.onEvent({ type: "session.step.ended", ...loc(dir), data: { sessionID: "ses_child", tokens: { input: 900_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } });
    // another folder
    t.onEvent({ type: "session.step.ended", ...loc(tmp("other-")), data: { sessionID: "ses_x", tokens: { input: 5, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } } });
    t.onEvent({ type: "session.compaction.ended", data: { sessionID: "ses_a", reason: "auto" } });
    t.onEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_a" } });
    expect(read()).toMatchObject({ sessionID: "ses_a", contextTokens: 100_000, costUsd: 2.4, compactions: 1, turns: 1 });
    // the next chat in the same folder starts at zero
    t.onEvent({ type: "session.execution.started", ...loc(dir), data: { sessionID: "ses_b" } });
    expect(read()).toMatchObject({ sessionID: "ses_b", contextTokens: 0, compactions: 0 });
  });

  it("the cost of this chat's subagents (and theirs) counts for the chat budget; another chat's subagents do not", async () => {
    const m = await load();
    const dir = tmp("dpek-set-");
    const home = tmp("dpek-config-");
    const t = m.tracker(dir, { DPEK_CONFIG_HOME: home });
    const read = () => JSON.parse(readFileSync(t.file, "utf8"));
    t.onEvent({ type: "session.execution.started", ...loc(dir), data: { sessionID: "ses_a" } });
    t.onEvent({ type: "session.usage.updated", data: { sessionID: "ses_a", cost: 0.3 } });
    t.onEvent({ type: "session.created", ...loc(dir), data: { sessionID: "ses_kid", parentID: "ses_a" } });
    t.onEvent({ type: "session.created", ...loc(dir), data: { sessionID: "ses_grandkid", parentID: "ses_kid" } });
    t.onEvent({ type: "session.created", ...loc(dir), data: { sessionID: "ses_other_kid", parentID: "ses_other" } });
    t.onEvent({ type: "session.usage.updated", data: { sessionID: "ses_kid", cost: 0.05 } });
    t.onEvent({ type: "session.usage.updated", data: { sessionID: "ses_kid", cost: 0.1 } }); // the session's total so far, not an increment
    t.onEvent({ type: "session.usage.updated", data: { sessionID: "ses_grandkid", cost: 0.02 } });
    t.onEvent({ type: "session.usage.updated", data: { sessionID: "ses_other_kid", cost: 9 } });
    t.onEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_a" } });
    const s = read();
    expect(s.costUsd).toBe(0.3);
    expect(s.subagentCostUsd).toBeCloseTo(0.12, 10);
    // the next chat starts without the old subagents' cost
    t.onEvent({ type: "session.execution.started", ...loc(dir), data: { sessionID: "ses_b" } });
    expect(read().subagentCostUsd ?? 0).toBe(0);
  });
});

describe("the plugin puts no new-chat line in a chat whose goal runs", () => {
  it("goalRuns: an active /goal of this chat (or of the folder without a session) holds the line back; paused, reached or another chat's: not", async () => {
    const m = (await import(pathToFileURL(plugin).href)) as { goalRuns: (d: string, s: string, env: NodeJS.ProcessEnv) => boolean };
    const dir = tmp("dpek-goal-");
    const home = tmp("dpek-home-");
    const env = { DPEK_CONFIG_HOME: home };
    const agent = join(home, "sessions", `${folderKey(dir)}.agent.json`);
    mkdirSync(dirname(agent), { recursive: true });
    expect(m.goalRuns(dir, "ses_1", env)).toBe(false);
    writeFileSync(agent, JSON.stringify({ goal: { text: "PR groen", setAt: "2026-12-07T08:00:00Z", status: "active", sessionID: "ses_1" } }));
    expect(m.goalRuns(dir, "ses_1", env)).toBe(true);
    expect(m.goalRuns(dir, "ses_2", env)).toBe(false);
    writeFileSync(agent, JSON.stringify({ goal: { text: "PR groen", setAt: "2026-12-07T08:00:00Z", status: "paused" } }));
    expect(m.goalRuns(dir, "ses_1", env)).toBe(false);
  });
});
