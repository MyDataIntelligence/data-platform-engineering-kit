import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { chatFile } from "../src/commands/chat.js";
import { agentStatusFile } from "../src/commands/session.js";
import { main } from "../src/router.js";
import { readSpecs, writeSpec } from "../src/lib/watch.js";
import { ctxFor, fakeFetch, makeRepo, tmp, write } from "./helpers.js";

const proc = vi.hoisted(() => ({ sync: vi.fn(), launch: vi.fn() }));
vi.mock("../src/lib/proc.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/lib/proc.js")>(),
  spawnSync: proc.sync,
  spawn: proc.launch,
}));

const session = "ses_testchat";
const now = Date.parse("2026-12-01T10:00:00Z");
const reply = (data: unknown) => ({ status: 0, stdout: JSON.stringify({ data }), stderr: "" });

function world(dir = tmp()) {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  ctx.env.HOME = ctx.env.USERPROFILE = ctx.env.DPEK_HOME;
  ctx.env.AZURE_CONFIG_DIR = join(dir, ".az");
  ctx.env.DPEK_CODE_BIN = "synthetic-editor";
  ctx.env.DPEK_COMMON_ROOTS = dir;
  let time = now;
  ctx.now = () => time;
  const run = async (...argv: string[]) => {
    lines.length = errs.length = 0;
    const code = await main(argv, ctx);
    return { code, text: lines.join("\n"), error: errs.join("\n") };
  };
  const json = async (...argv: string[]) => {
    const { code, text, error } = await run(...argv, "--json");
    expect(code, error || text).toBe(0);
    return JSON.parse(text);
  };
  return { ctx, dir, run, json, moveTo: (at: number) => { time = at; } };
}

function api(handler: (method: string, route: string, body?: unknown) => unknown) {
  proc.sync.mockImplementation((bin: string, argv: string[]) => {
    if (bin === "opencode" && argv[0] === "api") {
      const [, method, route, flag, data] = argv;
      return handler(method, route, flag === "--data" ? JSON.parse(data) : undefined);
    }
    const windows = /^opencode api (GET|POST) (\S+)(?: --data "(.+)")?$/.exec(bin);
    if (windows) return handler(windows[1], windows[2], windows[3] && JSON.parse(windows[3].replace(/\\"/g, '"')));
    throw Error(`Unexpected subprocess: ${bin}`);
  });
}

afterEach(() => {
  proc.sync.mockReset();
  proc.launch.mockReset();
  vi.restoreAllMocks();
});

it("starts, lists, steers and reads a chat, then opens the exact session through the launch double", async () => {
  const w = world();
  const title = "Verify test receipt";
  const userText = "Check that the receipt dates are preserved.";
  const answer = "Dates are preserved.\nOne fixture checked.";
  const seen: { method: string; route: string; body: unknown }[] = [];
  let finished = false;
  api((method, route, body) => {
    seen.push({ method, route, body });
    if (route === "/api/session" && method === "POST") return reply({ id: session });
    if (route === `/api/session/${session}`) return reply({
      id: session, title, time: finished ? { created: now, busy: now + 2000, idle: now + 3000 } : { created: now, busy: now },
    });
    if (route.endsWith("/message")) return reply([{ type: "assistant", content: [{ type: "text", text: answer }] }]);
    if (route.endsWith("/form") || route.endsWith("/permission")) return reply([]);
    if (route.endsWith("/prompt") && method === "POST") return reply({});
    throw Error(`Unexpected session request: ${method} ${route}`);
  });
  const launched = { on: vi.fn(), unref: vi.fn() };
  proc.launch.mockReturnValue(launched);
  expect(await w.run("chat", "start", "--folder", w.dir, "--task", userText, "--title", title)).toMatchObject({
    code: 0, text: expect.stringContaining(session),
  });
  expect(seen).toContainEqual({ method: "POST", route: "/api/session", body: expect.objectContaining({ title, location: { directory: w.dir } }) });
  expect(seen.find(r => r.route.endsWith("/prompt"))?.body).toMatchObject({ text: expect.stringContaining(userText) });
  expect(await w.json("chat", "list")).toEqual([expect.objectContaining({ session, title, folder: w.dir })]);
  expect(await w.run("chat", "wait", "--max", "2s")).toMatchObject({ code: 6, error: expect.stringContaining("still runs") });
  w.moveTo(now + 1000);
  expect(await w.run("chat", "send", "--text", "Check time zones too")).toMatchObject({ code: 0, text: expect.stringContaining(session) });
  expect(seen.at(-1)).toMatchObject({ method: "POST", route: `/api/session/${session}/prompt`, body: { text: "Check time zones too" } });
  expect(JSON.parse(readFileSync(chatFile(w.ctx.env, session), "utf8")).promptAt).toBe(now + 1000);
  finished = true;
  expect(await w.json("chat", "status")).toMatchObject({ session, state: "done", last: "Dates are preserved. One fixture checked." });
  expect(await w.json("chat", "result")).toMatchObject({ session, state: "done", answer });
  expect(await w.run("chat", "wait")).toMatchObject({ code: 0, text: expect.stringContaining(answer) });
  expect(await w.run("chat", "open")).toMatchObject({ code: 0, text: expect.stringContaining(`shows the chat ${session}`) });
  expect(proc.launch).toHaveBeenLastCalledWith("synthetic-editor", ["-n", w.dir], expect.anything());
  expect(await w.run("open", "vscode", "--folder", w.dir)).toMatchObject({ code: 0, text: expect.stringContaining(w.dir) });
  expect(proc.launch).toHaveBeenCalledTimes(2);
  expect(launched.unref).toHaveBeenCalledTimes(2);
});

it("routes a session answer to the expected question, and retains waiting state on a refused service reply", async () => {
  const w = world();
  const status = agentStatusFile(w.ctx.env, w.dir);
  const started = { schema: 1, session, directory: w.dir, state: "waiting", waitingFor: "input",
    updatedAt: new Date(now).toISOString(), question: { text: "Which date?", choices: [{ label: "Order" }, { label: "Invoice" }] } };
  write(dirname(status), status.split(/[\\/]/).at(-1)!, JSON.stringify(started));
  let refused = true;
  const sent = vi.fn();
  api((method, route, body) => {
    if (route === `/api/session/${session}/form` && method === "GET") return reply([{ id: "form1", sessionID: session }]);
    if (route === `/api/session/${session}/form/form1/reply` && method === "POST") {
      sent(body);
      return refused ? { status: 1, stdout: "", stderr: "service unavailable" } : reply({});
    }
    throw Error(`Unexpected session request: ${method} ${route}`);
  });
  const argv = ["session", "answer", "--folder", w.dir, "--choice", "2"];
  expect(await w.run(...argv)).toMatchObject({ code: 1, error: expect.stringContaining("service unavailable") });
  expect(JSON.parse(readFileSync(status, "utf8"))).toEqual(started);
  refused = false;
  expect(await w.json(...argv)).toMatchObject({ ok: true, sessionID: session, kind: "question" });
  expect(sent).toHaveBeenLastCalledWith({ answer: { q0: "Invoice" } });
  expect(JSON.parse(readFileSync(status, "utf8"))).toMatchObject({ state: "working" });
  expect(JSON.parse(readFileSync(status, "utf8"))).not.toHaveProperty("question");
});

it("answers the chosen job and resumes only that job on its board", async () => {
  const w = world();
  const sent = vi.fn();
  api((method, route, body) => {
    if (route === `/api/session/${session}/form` && method === "GET") return reply([{ id: "form1", sessionID: session, fields: [{ id: "date" }] }]);
    if (route === `/api/session/${session}/form/form1/reply` && method === "POST") { sent(body); return reply({}); }
    throw Error(`Unexpected session request: ${method} ${route}`);
  });
  const board = ["--board", "receipt-review"];
  const created = await w.json("jobs", "add", ...board, "--task", "Confirm date");
  const job = ["--job", created.job.id];
  await w.json("jobs", "update", ...board, ...job, "--session", session, "--state", "waiting", "--question", "Which date?", "--choices", "Order|Invoice");
  expect(await w.json("jobs", "answer", ...board, ...job, "--choice", "2")).toMatchObject({ ok: true, sessionID: session, job: created.job.id });
  expect(sent).toHaveBeenLastCalledWith({ answer: { date: "Invoice" } });
  expect(await w.json("jobs", "list", ...board)).toMatchObject({ jobs: [expect.objectContaining({ state: "running", last: "answered: Invoice" })] });
});

it("lists idle and occupied chats and closes only the idle chat through a process double", async () => {
  const w = world();
  w.ctx.env.OPENCODE_SESSION_ID = "ses_occupied";
  const idlePid = 1001001;
  const signal = vi.spyOn(process, "kill").mockImplementation((pid, name) => {
    expect([pid, name]).toEqual([idlePid, "SIGTERM"]);
    return true;
  });
  const taskkill = vi.fn();
  proc.sync.mockImplementation((bin: string, args: string[]) => {
    if (bin === "ps" || bin === "powershell.exe") {
      const row = (pid: number, id: string, dir: string) => {
        const command = `opencode --session ${id} "${dir}"`;
        return bin === "ps" ? `${pid} 1 40000 02:00:00 ${command}` : `P|${pid}|1|40960000|${now - 7200000}|${command}`;
      };
      return { status: 0, stdout: [row(idlePid, "ses_idle", join(w.dir, "idle")), row(1001002, "ses_occupied", w.dir)].join("\n"), stderr: "" };
    }
    if (bin === "taskkill.exe") {
      taskkill(args);
      return { status: 0, stdout: "", stderr: "" };
    }
    const route = Array.isArray(args) ? args[2] : bin.split(" ")[3];
    if (route === "/api/session") return reply([
      { id: "ses_idle", title: "Idle", location: { directory: join(w.dir, "idle") }, time: { created: now - 7_200_000, idle: now - 7_100_000 } },
      { id: "ses_occupied", title: "Occupied", location: { directory: w.dir }, time: { created: now - 7_200_000, busy: now - 1000 } },
    ]);
    if (route === "/api/session/active") return reply({ ses_occupied: {} });
    throw Error(`Unexpected subprocess: ${bin}`);
  });
  const list = await w.json("chats", "list", "--minutes", "30");
  expect(list).toMatchObject({ chats: expect.arrayContaining([
    expect.objectContaining({ session: "ses_idle", close: true, why: "idle" }),
    expect.objectContaining({ session: "ses_occupied", close: false }),
  ]), closed: [] });
  expect(await w.json("chats", "close-idle", "--minutes", "30", "--dry-run")).toMatchObject({ dryRun: true, chats: list.chats, closed: [] });
  expect(signal).not.toHaveBeenCalled();
  expect(taskkill).not.toHaveBeenCalled();
  const closed = await w.json("chats", "close-idle", "--minutes", "30");
  expect(closed.closed).toEqual([expect.objectContaining({ session: "ses_idle", reopen: expect.stringContaining("--session ses_idle") })]);
  if (process.platform === "win32") {
    expect(taskkill).toHaveBeenCalledTimes(1);
    expect(taskkill).toHaveBeenCalledWith(["/T", "/F", "/FI", `PID eq ${idlePid}`, "/FI", "IMAGENAME eq opencode*"]);
    expect(signal).not.toHaveBeenCalled();
  } else {
    expect(signal).toHaveBeenCalledTimes(1);
    expect(signal).toHaveBeenCalledWith(idlePid, "SIGTERM");
    expect(taskkill).not.toHaveBeenCalled();
  }
  expect((await w.json("chats", "list")).closed).toEqual(closed.closed);
  expect(proc.launch).not.toHaveBeenCalled();
});

it("reports watch settings and removes only a stale entry without signalling a process", async () => {
  const { dir } = makeRepo();
  const w = world(dir);
  const signal = vi.spyOn(process, "kill").mockImplementation(() => { throw Error("No process signalling"); });
  proc.sync.mockImplementation((bin: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
    if (bin === "git") return spawnSync(bin, args, { ...options, env: { ...process.env, ...options?.env, GIT_ALLOW_PROTOCOL: "file" } });
    if (bin === "powershell.exe") return { status: 0, stdout: "", stderr: "" };
    throw Error(`Unexpected subprocess: ${bin}`);
  });
  const watch = { started: now - 7_200_000, timeoutMs: 300_000, intervalMs: 15_000, until: "done" as const, notify: false };
  writeSpec(dir, { ...watch, id: "expired", pr: 7 });
  writeSpec(dir, { ...watch, id: "kept", pr: 8 });
  expect((await w.json("watch", "status")).lines).toEqual(expect.arrayContaining([
    expect.stringContaining("watcher: not running"),
    expect.stringContaining("at logon: off"),
  ]));
  expect(await w.json("watch", "stop", "--id", "expired")).toEqual({ stopped: [], removed: ["expired"] });
  expect(readSpecs(dir).map(s => s.id)).toEqual(["kept"]);
  expect(signal).not.toHaveBeenCalled();
});
