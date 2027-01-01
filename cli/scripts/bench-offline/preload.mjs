// Runs before the actual bundled CLI. Network and non-fixture executables fail closed.
import cp from "node:child_process";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import dgram from "node:dgram";
import { syncBuiltinESMExports } from "node:module";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dispatch } from "./fixture.mjs";

const stateFile = process.env.DPEK_BENCH_STATE;
const traceFile = process.env.DPEK_BENCH_TRACE;
const set = process.env.DPEK_BENCH_SET === "1" ? await import("./set-fixture.mjs") : undefined;
const fixtureDispatch = set ? set.dispatchSet
  : process.env.DPEK_BENCH_DIAGNOSIS === "1" ? (await import("./diagnosis.mjs")).dispatchDiagnosis : dispatch;
if (!stateFile || !traceFile) throw new Error("Missing isolated benchmark state");
const record = event => appendFileSync(traceFile, JSON.stringify(event) + "\n", "utf8");
const blocked = reason => {
  record({ kind: "blocked", reason });
  throw new Error("Offline benchmark blocked " + reason);
};

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = (init.method ?? input?.method ?? "GET").toUpperCase();
  const start = performance.now();
  let route = "unhandled";
  let status = 0;
  let injected, phase, readOnly;
  try {
    await delay(Number(process.env.DPEK_BENCH_DELAY || 0));
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const readHead = (filter, bare = process.env.DPEK_BENCH_BARE) => {
      const sha = readFileSync(join(bare, "refs", ...filter.split("/")), "utf8").trim();
      if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new Error("Invalid synthetic bare ref");
      return sha;
    };
    const result = fixtureDispatch(state, method, url, body, readHead);
    ({ injected, phase, readOnly } = result);
    route = result.route;
    status = result.status;
    if (result.save || (method !== "GET" && !readOnly && status < 400)) writeFileSync(stateFile, JSON.stringify(state));
    return new Response(result.text ? result.body : JSON.stringify(result.body), { status, headers: { "content-type": result.text ? "text/plain" : "application/json" } });
  } finally {
    record({ kind: "request", method, route, status, ...(injected ? { injected } : {}), ...(phase ? { phase } : {}), ...(readOnly ? { readOnly } : {}), start, end: performance.now(), pid: process.pid });
  }
};

// Prevent alternative direct Node network access as well as native fetch.
for (const [object, keys] of [[net.Socket.prototype, ["connect"]], [net, ["connect", "createConnection"]], [http, ["request", "get"]], [https, ["request", "get"]], [tls, ["connect"]], [dgram, ["createSocket"]]]) {
  for (const key of keys) object[key] = () => blocked("network");
}

// Only Git and the exact fixed local Node test are ever needed. Git's environment
// also restricts transport to file, even if a future route tries to fetch a URL.
const originalSpawnSync = cp.spawnSync;
const originalSpawn = cp.spawn;
// Only the CLI's synchronous comparison may turn off split indexes for its private copy.
function privateIndexDiff(args, { cwd, env } = {}) {
  const root = dirname(stateFile);
  if (set ? !set.SET_REPOS.some(repo => cwd === join(root, repo, "work")) : cwd !== join(root, "work")) return false;
  const index = env?.GIT_INDEX_FILE;
  if (env?.GIT_OPTIONAL_LOCKS !== "0" || typeof index !== "string") return false;
  const folder = basename(dirname(index));
  if (!/^dpek-diff-[a-zA-Z0-9]{6}$/.test(folder) || index !== join(root, "tmp", folder, "index")) return false;
  const prefix = ["-c", "core.splitIndex=false", "-c", "core.quotepath=false",
    "diff", "--no-color", "-U0", "--raw", "-p"];
  if (!prefix.every((s, i) => args[i] === s)) return false;
  const ref = args.at(-1);
  if (ref !== "HEAD" && !(typeof ref === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref))) return false;
  const extra = args.slice(prefix.length, -1);
  return extra.length === 0 || (extra.length === 1 && extra[0] === "-M")
    || (extra.length === 3 && extra[0] === "--no-ext-diff" && extra[1] === "--src-prefix=a/" && extra[2] === "--dst-prefix=b/");
}
// The PR test selector disables external file monitors for a single cached index listing.
function selectionFiles(args, { cwd, env } = {}) {
  const listing = ["-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--sparse"];
  return !set && process.env.DPEK_BENCH_SELECTION === "1" && cwd === join(dirname(stateFile), "work") &&
    env?.GIT_OPTIONAL_LOCKS === "0" && env.GIT_NO_LAZY_FETCH === "1" && env.GIT_INDEX_FILE === undefined &&
    args.length === listing.length && listing.every((word, i) => args[i] === word);
}

function checkChild(file, args, options, sync = false) {
  const program = basename(String(file).replaceAll("\\", "/")).replace(/\.exe$/i, "").toLowerCase();
  if (!Array.isArray(args) || options?.shell) blocked("shell or opaque executable");
  if (program === "git") {
    const override = args.some((arg, i) => /^--config-env/.test(arg) || (arg === "-c" && args[i + 1]?.includes("=") && args[i + 1] !== "core.quotepath=false"));
    if (args.includes("credential") || (override && !(sync && file === "git" && (privateIndexDiff(args, options) || selectionFiles(args, options))))) blocked("git credentials or config override");
    const env = { ...(options?.env ?? process.env), GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
    record({ kind: "child", program: "git" });
    return { ...options, env };
  }
  if (program === "node" && args.join(" ").replaceAll("\\", "/") === "--test tests/export.test.js") {
    record({ kind: "child", program: "test" });
    return options;
  }
  return blocked("unexpected executable");
}
cp.spawnSync = (file, args, options) => {
  const checked = checkChild(file, args, options, true);
  const result = originalSpawnSync(file, args, checked);
  if (basename(String(file).replaceAll("\\", "/")).replace(/\.exe$/i, "").toLowerCase() === "node") {
    const output = (String(result.stdout ?? "") + "\n" + String(result.stderr ?? "")).replaceAll("\r\n", "\n");
    const count = key => Number(new RegExp("^# " + key + " (\\d+)$", "m").exec(output)?.[1] ?? -1);
    record({ kind: "test-result", exit: result.status, tests: count("tests"), pass: count("pass"), fail: count("fail"), skipped: count("skipped") });
  }
  return result;
};
cp.spawn = (file, args, options) => originalSpawn(file, args, checkChild(file, args, options));
for (const name of ["exec", "execSync", "execFile", "execFileSync", "fork"]) cp[name] = () => blocked("unapproved child process API");
syncBuiltinESMExports();
