import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { appendJournal, isJournaled, readJournal } from "../src/lib/journal.js";
import { lastStep } from "../src/lib/resume.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp } from "./helpers.js";

const NL = String.fromCharCode(10);
const plugin = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "plugins", "opencode2", "dpek-watch.js");

/** A story branch with a goal of two criteria, the first one passed. */
async function withGoal() {
  const { dir } = makeRepo();
  sh(dir, ["switch", "-c", "feature/12-load"]);
  const c = ctxFor(dir, fakeFetch([]).fn);
  expect(await main(["goal", "set", "--text", "Load klant fixed", "--criterion", "tests green", "--criterion", "PR to staging"], c.ctx)).toBe(0);
  expect(await main(["goal", "criterion", "--n", "1", "--result", "pass", "--evidence", "dpek test changed --run: 4 passed"], c.ctx)).toBe(0);
  return { dir, env: c.ctx.env };
}

const hook = async (dir: string, env: NodeJS.ProcessEnv, args: string[], stdin = "{}") => {
  const c = ctxFor(dir, fakeFetch([]).fn);
  Object.assign(c.ctx.env, env);
  c.ctx.stdin = () => stdin;
  const code = await main(["hook", ...args], c.ctx);
  return { code, out: c.lines.join(NL), err: c.errs.join(NL) };
};

describe("dpek hook stop: the turn goes on while the goal is not reached", () => {
  it("an open goal blocks the stop with what is open and how to record it; six times without progress lets it end", async () => {
    const { dir, env } = await withGoal();
    const r = await hook(dir, env, ["stop", "--client", "claude"], JSON.stringify({ session_id: "s1", stop_hook_active: false }));
    expect(r.code).toBe(0);
    const answer = JSON.parse(r.out);
    expect(answer.decision).toBe("block");
    expect(answer.reason).toContain("the goal is not reached yet, go on: Load klant fixed");
    expect(answer.reason).toContain("2) PR to staging");
    expect(answer.reason).not.toContain("1) tests green");
    expect(answer.reason).toContain("dpek goal criterion");
    expect(answer.reason).toContain("dpek goal pause");
    for (let i = 0; i < 5; i++) expect(JSON.parse((await hook(dir, env, ["stop", "--client", "codex"], JSON.stringify({ session_id: "s1" }))).out).decision).toBe("block");
    const brake = await hook(dir, env, ["stop", "--client", "codex"], JSON.stringify({ session_id: "s1" }));
    expect(brake.out).toBe("");
    expect(brake.err).toContain("six times without progress");
  });

  it("no goal, a reached or a paused goal, or DPEK_HOOKS=off: no answer, the turn ends", async () => {
    const { dir } = makeRepo();
    expect((await hook(dir, {}, ["stop", "--client", "claude"])).out).toBe("");
    const g = await withGoal();
    expect((await hook(g.dir, { ...g.env, DPEK_HOOKS: "off" }, ["stop", "--client", "claude"])).out).toBe("");
    const c = ctxFor(g.dir, fakeFetch([]).fn);
    Object.assign(c.ctx.env, g.env);
    expect(await main(["goal", "pause"], c.ctx)).toBe(0);
    expect((await hook(g.dir, g.env, ["stop", "--client", "claude"])).out).toBe("");
  });
});

describe("dpek hook start: a new chat starts with where the work stands", () => {
  it("keeps the previous work step through repeated starts and compaction, including journals from older versions", async () => {
    const { dir, env } = await withGoal();
    const at = Date.now();
    appendJournal(dir, "story", ["start", "--id", "12"], true, ["started story 12"], "", at);
    appendJournal(dir, "hook", ["start", "--client", "opencode"], true, ["earlier agent context"], "", at + 1);
    const before = readJournal(dir);
    expect(before.at(-1)?.command).toBe("dpek hook start --client opencode");
    const previous = (await hook(dir, env, ["start", "--client", "opencode"])).out;
    expect(previous).toContain("dpek story start --id 12");
    expect(previous).not.toContain("earlier agent context");
    expect((await hook(dir, env, ["start", "--client", "opencode"])).out).toContain("dpek story start --id 12");
    expect(lastStep(dir, "feature/12-load", 12)?.command).toBe("dpek story start --id 12");
    expect(readJournal(dir)).toEqual(before);
  });

  it("treats client callbacks separately from installing hooks or running a workflow", () => {
    for (const action of ["start", "prompt", "watch", "stop"]) expect(isJournaled("hook", [action])).toBe(false);
    expect(isJournaled("hooks", ["install"])).toBe(true);
    expect(isJournaled("story", ["start", "--id", "12"])).toBe(true);
  });

  it("skips an old watch that mentions another story and keeps the failed step to recover", () => {
    const { dir } = makeRepo();
    sh(dir, ["switch", "-c", "feature/12-load"]);
    const at = Date.now();
    appendJournal(dir, "hooks", ["install"], true, ["installed hooks"], "", at);
    appendJournal(dir, "hook", ["watch", "--command", "dpek commit --story 34 --push"], true, [], "", at + 1);
    expect(lastStep(dir, "feature/34-other", 34)).toBeUndefined();
    expect(lastStep(dir, "feature/12-load", 12)?.command).toBe("dpek hooks install");
    appendJournal(dir, "commit", ["--push"], false, [], "push failed", at + 2);
    appendJournal(dir, "hook", ["stop", "--client", "claude"], false, [], "stop blocked", at + 3);
    expect(lastStep(dir, "feature/12-load", 12)).toMatchObject({ command: "dpek commit --push", status: "failed" });
  });

  it("the goal and its open criteria, in the shape each client reads", async () => {
    const { dir, env } = await withGoal();
    const claude = JSON.parse((await hook(dir, env, ["start", "--client", "claude"])).out);
    expect(claude.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(claude.hookSpecificOutput.additionalContext).toContain("goal: Load klant fixed");
    expect(claude.hookSpecificOutput.additionalContext).toContain("open 2) PR to staging");
    expect(claude.hookSpecificOutput.additionalContext).not.toContain("open 1)");
    expect(JSON.parse((await hook(dir, env, ["start", "--client", "copilot"])).out).additionalContext).toContain("goal: Load klant fixed");
    expect((await hook(dir, env, ["start", "--client", "opencode"])).out).toMatch(/^dpek \(where this work stands/);
  });
});

describe("dpek hook watch: after a push the pipeline is waited for", () => {
  it("ignores examples, help and dry runs before looking up a branch or starting a delay", async () => {
    const { dir, env } = await withGoal();
    for (const command of ["dpek pr create --help", "dpek pr create --dry-run", "dpek commit --preview; echo --push"]) {
      const result = await hook(dir, env, ["watch", "--client", "claude"], JSON.stringify({ tool_input: { command } }));
      expect(result).toMatchObject({ code: 0, out: "" });
    }
  });

  it("a command that pushes nothing starts no wait; a wait that cannot run wakes no chat and leaves no lock", async () => {
    const { dir, env } = await withGoal();
    const none = await hook(dir, env, ["watch", "--client", "claude"], JSON.stringify({ tool_input: { command: "dpek status" } }));
    expect(none).toMatchObject({ code: 0, out: "" });
    // a push, but no Azure DevOps remote here: the wait fails, the chat is not woken
    const push = await hook(dir, env, ["watch", "--client", "claude"], JSON.stringify({ tool_input: { command: 'dpek commit --type fix --subject "x" --push' } }));
    expect(push.code).toBe(0);
    const sessions = join(env.DPEK_CONFIG_HOME!, "sessions");
    const locks = existsSync(sessions) ? readdirSync(sessions).filter(file => file.startsWith("watch-")) : [];
    expect(locks).toEqual([]);
  });
});

describe("dpek hooks install|remove|status", () => {
  it("adds dpek's hooks next to the user's own, takes only its own out again, and leaves a file with comments alone", async () => {
    const home = tmp();
    const claudeFile = join(home, ".claude", "settings.json");
    mkdirSync(dirname(claudeFile), { recursive: true });
    writeFileSync(claudeFile, JSON.stringify({ model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } }));
    const { dir } = makeRepo();
    const c = ctxFor(dir, fakeFetch([]).fn);
    Object.assign(c.ctx.env, { HOME: home, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "", COPILOT_HOME: "" });
    expect(await main(["hooks", "install"], c.ctx)).toBe(0);
    const s = JSON.parse(readFileSync(claudeFile, "utf8"));
    expect(s.model).toBe("opus");
    expect(s.hooks.Stop.map((g: any) => g.hooks[0].command)).toEqual(["say done", "dpek hook stop --client claude"]);
    expect(s.hooks.SessionStart[0]).toMatchObject({ matcher: "startup|resume|compact|clear" });
    expect(s.hooks.PostToolUse[0].hooks[0]).toMatchObject({ if: "Bash(dpek *)", command: "dpek hook watch --client claude", asyncRewake: true });
    expect(JSON.parse(readFileSync(join(home, ".codex", "hooks.json"), "utf8")).hooks.Stop[0].hooks[0]).toMatchObject({ command: "dpek hook stop --client codex", commandWindows: "dpek hook stop --client codex" });
    expect(JSON.parse(readFileSync(join(home, ".copilot", "hooks", "dpek.json"), "utf8")).hooks.agentStop[0]).toMatchObject({ bash: "dpek hook stop --client copilot", powershell: "dpek hook stop --client copilot" });
    // installing twice: once
    expect(await main(["hooks", "install", "--client", "claude"], c.ctx)).toBe(0);
    expect(JSON.parse(readFileSync(claudeFile, "utf8")).hooks.Stop).toHaveLength(2);
    c.lines.length = 0;
    expect(await main(["hooks", "status"], c.ctx)).toBe(0);
    expect(c.lines.join(NL)).toMatch(/claude: on .*\ncodex: on .*\ncopilot: on /);
    expect(await main(["hooks", "remove"], c.ctx)).toBe(0);
    expect(JSON.parse(readFileSync(claudeFile, "utf8"))).toEqual({ model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } });
    expect(existsSync(join(home, ".copilot", "hooks", "dpek.json"))).toBe(false);
    writeFileSync(claudeFile, '{ // mine\n "model": "opus" }');
    expect(await main(["hooks", "install", "--client", "claude"], c.ctx)).not.toBe(0);
    expect(readFileSync(claudeFile, "utf8")).toBe('{ // mine\n "model": "opus" }');
  });
});

describe("opencode plugin dpek-watch.js", () => {
  it("an explicitly blank conversation skips only its initial project message", async () => {
    const m = await import(pathToFileURL(plugin).href);
    const blank = { dpekBlankChat: true };
    const created = (data: object) => m.contextWanted({ type: "session.created", data: { sessionID: "s", ...data } });
    expect(created({ metadata: blank })).toBe(false);
    expect(created({ info: { metadata: blank } })).toBe(false);
    expect(created({ metadata: { dpekBlankChat: false } })).toBe(true);
    expect(m.contextWanted({ type: "session.compaction.ended", data: { sessionID: "s", metadata: blank } })).toBe(true);
  });

  it("does not spawn for read-only commands or snippets in comments and arguments", async () => {
    const m = await import(pathToFileURL(plugin).href);
    for (const command of [
      "dpek pr create --help", "dpek pr create -h", "dpek pr create --help --full | head",
      "dpek pr create --summary-text sample --dry-run", "dpek --dry-run pr create", "dpek commit --preview; echo --push",
      "dpek commit --push --help", 'dpek commit --subject "uses --push"', "dpek commit --subject a | printf %s --push",
      "dpek pipeline run --help", "dpek pipeline run-again --run 2 --plan", "dpek pipeline runs --mine",
      "dpek commit --subject x --pr", "echo 'dpek pr create'", "printf '%s' 'dpek pipeline run'",
      "echo dpek pr create", "# dpek pr create", "dpek status # dpek pr create", "dpek pr create-old",
      "cat <<'EOF'\ndpek pr create --summary-text example\nEOF\n", "dpek hook watch --command 'dpek commit --push'",
    ]) {
      const event = { type: "session.tool.called", data: { sessionID: "test", input: { command } }, location: { directory: "/work/repo" } };
      const starts: string[] = [];
      expect(m.onWatchEvent("/work/repo", new Set(), event, (_: string, kind: string) => starts.push(kind), {}), command).toBe(false);
      expect(starts).toEqual([]);
    }
  });

  it.each([
    ["dpek pr create --help && dpek commit --push", "dpek commit --push"],
    ['dpek commit --subject "fix; example: dpek pr create --help" --push', "dpek commit --push"],
    ["git status && dpek pr create --draft --summary-text 'local check' >pr.log", "dpek pr create"],
    ["FOO=1 dpek --json pr create --body-file proof.md", "dpek pr create"],
    ["dpek pr create --dry-run\ndpek pipeline run --name processing", "dpek pipeline run"],
    ["# dpek pr create\ndpek commit --push # --help", "dpek commit --push"],
    ["bash -lc 'dpek commit --type fix --subject x --push'", "dpek commit --push"],
    ['& "C:\\Program Files\\dpek.cmd" pr create --draft', "dpek pr create"],
    ["cat <<'END'\ndpek pr create\nEND\ndpek pipeline run --name x", "dpek pipeline run"],
  ])("watches an actual command in %s", async (command, kind) => {
    const m = await import(pathToFileURL(plugin).href);
    expect(m.watched(command)).toBe(kind);
  });

  it("does not claim the session branch for commands with another or ambiguous target", async () => {
    const m = await import(pathToFileURL(plugin).href);
    for (const command of [
      "cd repo && dpek pr create", "pushd ..; dpek commit --push", "Set-Location other; dpek commit --push",
      "bash -lc 'cd /elsewhere && dpek commit --push'", "GIT_WORK_TREE=other dpek commit --push",
      "git switch release && dpek pr create", "dpek pr create --all-repos", "dpek commit --all-repos --push",
      "dpek pipeline run --name retention --branch bar", "dpek pipeline run --branch=release --name ci",
      "dpek pipeline run-again --run 21", "dpek pipeline run --name a --name=b",
    ]) expect(m.watched(command), command).toBeUndefined();
    const start = () => { throw new Error("unexpected watch"); };
    for (const dir of [{ workdir: "../other" }, { cwd: "second" }, { workdir: 1 }]) {
      const event = { type: "session.tool.called", data: { sessionID: "test", input: { command: "dpek commit --push", ...dir } }, location: { directory: "/work/repo" } };
      expect(m.onWatchEvent("/work/repo", new Set(), event, start, {})).toBe(false);
    }
  });

  it("a push, a new PR or a pipeline run of this folder's chats starts a watcher; a new chat or a summary gets the context", async () => {
    const m = await import(pathToFileURL(plugin).href);
    expect(m.watched('dpek commit --type fix --subject "x; y" --push')).toBe("dpek commit --push");
    expect(m.watched("dpek pr create --summary-text x")).toBe("dpek pr create");
    expect(m.watched("dpek status")).toBeUndefined();
    const started: string[] = [];
    const sessions = new Set<string>();
    const start = (s: string, kind: string) => void started.push(`${s}:${kind}`);
    const at = (type: string, data: object, directory = "/work/repo") => ({ type, data, location: { directory } });
    expect(m.onWatchEvent("/work/repo", sessions, at("session.tool.called", { sessionID: "a", input: { command: "dpek pr create" } }), start)).toBe(true);
    expect(m.onWatchEvent("/work/repo", sessions, at("session.tool.called", { sessionID: "b", input: { command: "dpek pr create" } }, "/other"), start)).toBe(false);
    expect(m.onWatchEvent("/work/repo", sessions, at("session.created", { sessionID: "c" }), start)).toBe(true);
    expect(m.onWatchEvent("/work/repo", sessions, at("session.created", { sessionID: "d", parentID: "c" }), start)).toBe(false);
    expect(m.onWatchEvent("/work/repo", sessions, at("session.compaction.ended", { sessionID: "c" }), start)).toBe(true);
    expect(m.onWatchEvent("/work/repo", sessions, at("session.tool.called", { sessionID: "a", input: { command: "dpek pr create" } }), start, { DPEK_HOOKS: "off" })).toBe(false);
    expect(started).toEqual(["a:dpek pr create", "c:context", "c:context"]);
    // what runs: the fixed text of the command, never the agent's own words
    const calls: unknown[][] = [];
    const fake = (...a: unknown[]) => (calls.push(a), { on: () => {}, stdout: { on: () => {} }, stderr: { on: () => {} } });
    m.startWatch("/work/repo", "dpek commit --push", () => {}, fake);
    expect(calls[0][1]).toEqual(["hook", "watch", "--client", "opencode", "--command", '"dpek commit --push"', "--delay", "60"]);
  });
});

it("ends automatic watches with the turn and drops late results without touching another session", async () => {
  const { turnWatches } = await import(pathToFileURL(plugin).href);
  for (const end of ["execution.succeeded", "execution.failed", "execution.interrupted", "archived", "deleted", "idle"]) {
    const ended: string[] = [], messages: string[] = [];
    const callbacks: ((code: number, text: string) => void)[] = [];
    const watches = turnWatches("/repo", (id: string) => messages.push(id),
      (_dir: string, _kind: string, callback: (code: number, text: string) => void, _spawn: unknown, id: string) => {
        callbacks.push(callback);
        return { stdin: { end: () => ended.push(id) } };
      });
    watches.start("a", "push");
    watches.start("a", "push");
    watches.start("b", "push");
    expect(callbacks).toHaveLength(2);
    watches.event({ type: "session." + end, data: { sessionID: "a" } });
    expect(ended).toEqual(["a"]);
    watches.start("a", "push");
    callbacks[0](2, "late");
    callbacks[1](2, "ready");
    expect(messages).toEqual(["b"]);
    watches.dispose();
    expect(ended).toEqual(["a", "a"]);
  }
});
