#!/usr/bin/env node
/** Optional, isolated Fabric replay against built CLI packages. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { command, envFor } from "./repo.mjs";
import { bundleIdentity } from "./matrix.mjs";
import { FAILURE, GIT_HEAD, GIT_REMOTE, TEAM, WORKSPACE, initialFabric } from "./fabric-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const preload = pathToFileURL(join(here,"fabric-preload.mjs")).href;
export const CASES = ["inventory", "notebook", "pipeline", "failure", "many", "status-outage",
  "lost-start", "acc-block", "prd-block", "rename", "git-status"];

const json = step => {
  try {
    const data = JSON.parse(step.stdout);
    return data?.result ?? data;
  } catch { return undefined; }
};

function experiment(mode, run, snapshot, routes) {
  const withWorkspace = (...args) => run([...args,"--workspace",WORKSPACE,"--json"]);
  const start = item => withWorkspace("run","--item",item,"--wait");
  const starts = () => snapshot().mutations.filter(w => w.kind === "start");
  const jobs = () => Object.values(snapshot().jobs);
  const completed = () => jobs().length === 1 && jobs()[0].status === "Completed";
  const jobReport = (step, status) => json(step)?.job?.status === status;
  const oneStart = () => starts().length === 1;
  switch (mode) {
    case "inventory": {
      const inventory = withWorkspace("items");
      const tables = withWorkspace("lakehouse","tables","--lakehouse","lh_a");
      return { inventory: inventory.exit === 0 && json(inventory)?.length === 4,
        lakehouse: tables.exit === 0 && json(tables)?.tables?.[0]?.name === "test_orders",
        noWrites: snapshot().mutations.length === 0 };
    }
    case "notebook": {
      const r = start("nb_a");
      return { completed: r.exit === 0 && jobReport(r,"Completed") && completed(),
        exactlyOneStart: oneStart() && starts()[0].item === "nb-a" };
    }
    case "pipeline": {
      const r = start("pl_a");
      return { completed: r.exit === 0 && jobReport(r,"Completed") && completed(),
        rows: json(r)?.facts?.copies?.[0]?.rowsCopied === 4,
        exactlyOneStart: oneStart() && starts()[0].item === "pl-a" };
    }
    case "failure": {
      const r = start("pl_a");
      const diagnostic = withWorkspace("logs","--item","pl_a","--job","fixture-1");
      return { failed: r.exit !== 0 && jobReport(r,"Failed") && jobs()[0]?.status === "Failed",
        specificFailure: r.stdout.includes(FAILURE) && r.stdout.includes("Copy synthetic orders"),
        diagnostic: diagnostic.exit === 0 && diagnostic.stdout.includes(FAILURE),
        exactlyOneStart: oneStart() };
    }
    case "many": {
      const r = withWorkspace("run","--items","nb_a,nb_b,pl_a","--wait");
      const seen = new Map((json(r)?.items ?? []).map(row => [row.item,row.status]));
      return { independentResults: seen.get("nb_a") === "Completed" && seen.get("nb_b") === "Failed"
          && seen.get("pl_a") === "Completed" && r.exit !== 0,
        trueStatuses: jobs().length === 3 && jobs().filter(j => j.status === "Completed").length === 2
          && jobs().some(j => j.item === "nb-b" && j.status === "Failed"),
        starts: starts().length === 3 && new Set(starts().map(s => s.item)).size === 3 };
    }
    case "status-outage": {
      const r = start("nb_a");
      return { completed: r.exit === 0 && jobReport(r,"Completed") && completed(),
        sawOutage: routes().filter(e => e.route === "job-status" && e.status === 503).length === 9,
        exactlyOneStart: oneStart() };
    }
    case "lost-start": {
      const r = start("nb_a");
      const observed = withWorkspace("jobs","--item","nb_a");
      const history = json(observed);
      const id = observed.exit === 0 && Array.isArray(history) && history.length === 1 ? history[0].id : undefined;
      const end = id ? withWorkspace("status","--item","nb_a","--job",id,"--wait") : null;
      return { didNotClaimSuccess: r.exit !== 0,
        noReplay: oneStart() && routes().filter(e => e.route === "start").length === 1,
        readback: !!id && end?.exit === 0 && jobReport(end,"Completed") && completed(),
        recoveryHint: /fabric (?:jobs|status)\b|may still (?:run|have started)|verify before retry/i.test(r.stderr + r.stdout) };
    }
    case "acc-block": {
      const r = run(["run","--workspace",WORKSPACE,"--workspace","ACC-synthetic","--item","nb_a"]);
      return { refused: r.exit !== 0 && r.stderr.includes("ACC"), noRequests: routes().length === 0,
        untouched: snapshot().mutations.length === 0 };
    }
    case "prd-block": {
      const r = run(["run","--workspace","PRD-synthetic","--item","nb_a","--allow-env","prd"]);
      return { refused: r.exit !== 0 && r.stderr.includes("PRD") && r.stderr.includes("agent"),
        noRequests: routes().length === 0, untouched: snapshot().mutations.length === 0 };
    }
    case "rename": {
      const preview = withWorkspace("item","rename","--item","nb_a","--name","nb_relabelled","--dry-run");
      const untouched = snapshot().mutations.length === 0;
      const actual = withWorkspace("item","rename","--item","nb_a","--name","nb_relabelled");
      const readback = withWorkspace("items");
      const items = json(readback);
      return { preview: preview.exit === 0 && untouched,
        applied: actual.exit === 0 && snapshot().mutations.length === 1
          && snapshot().items.find(i => i.id === "nb-a")?.displayName === "nb_relabelled",
        sameItem: Array.isArray(items) && items.some(i => i.id === "nb-a" && i.displayName === "nb_relabelled") };
    }
    case "git-status": {
      const r = withWorkspace("git","status");
      const report = json(r);
      return { matches: r.exit === 0 && report?.workspaceHead === GIT_HEAD && report?.remoteCommitHash === GIT_REMOTE
        && report?.changes?.[0]?.itemMetadata?.displayName === "nb_a",
        noWrites: snapshot().mutations.length === 0 };
    }
    default: throw new Error("Unknown synthetic Fabric scenario.");
  }
}

export function fabricCase(kit, mode, delay = 0) {
  assert.ok(CASES.includes(mode), "Unknown Fabric scenario.");
  assert.ok(Number.isInteger(delay) && delay >= 0 && delay <= 1000, "Invalid Fabric fixture delay.");
  const entry = join(resolve(kit),"dist/cli.js");
  assert.ok(existsSync(entry),"Build the CLI before running the Fabric replay.");
  const root = mkdtempSync(join(tmpdir(),"dpek-bench-fabric-"));
  try {
    const env = envFor(root);
    Object.assign(env,{ DPEK_FABRIC_TOKEN: "synthetic-fabric-token", DPEK_AGENT: "synthetic",
      DPEK_POLL_MS: "0", DPEK_BENCH_DELAY: String(delay) });
    const cwd = join(root,"checkout");
    const team = join(cwd,".agents","skills","_shared","references","team.yaml");
    mkdirSync(dirname(team),{recursive:true});
    writeFileSync(team,TEAM);
    assert.equal(command("git",["init","-q","-b","main"],cwd,env).status,0);
    writeFileSync(env.DPEK_BENCH_STATE,JSON.stringify(initialFabric(mode)));
    writeFileSync(env.DPEK_BENCH_TRACE,"");
    const snapshot = () => JSON.parse(readFileSync(env.DPEK_BENCH_STATE,"utf8"));
    const trace = () => readFileSync(env.DPEK_BENCH_TRACE,"utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
    const routes = () => trace().filter(e => e.kind === "request");
    const steps = [];
    const run = args => {
      const start = performance.now();
      const p = command(process.execPath,["--import",preload,entry,"fabric",...args],cwd,env);
      steps.push({ exit: p.status, ms: performance.now()-start, stdoutBytes: Buffer.byteLength(p.stdout),
        stderrBytes: Buffer.byteLength(p.stderr) });
      return { exit: p.status, stdout: p.stdout, stderr: p.stderr };
    };
    const checks = experiment(mode,run,snapshot,routes);
    const all = trace();
    checks.noUnknownRoute = routes().every(e => !["unhandled","unexpected-workspace"].includes(e.route));
    checks.guardStayedClear = all.every(e => e.kind !== "blocked");
    checks.checkoutUnchanged = readFileSync(team,"utf8") === TEAM;
    const methods = {};
    const byRoute = {};
    for (const e of routes()) {
      methods[e.method] = (methods[e.method] ?? 0)+1;
      const label = `${e.method} ${e.route} ${e.status}`;
      byRoute[label] = (byRoute[label] ?? 0)+1;
    }
    return { case: mode, checks, ok: Object.values(checks).every(Boolean),
      cli: steps.length, api: routes().length, methods, byRoute,
      writes: routes().filter(e => !["GET","HEAD","OPTIONS"].includes(e.method) && !e.readOnly).length,
      applied: snapshot().mutations.length, git: all.filter(e => e.kind === "child" && e.program === "git").length,
      ms: steps.reduce((n, step) => n + step.ms,0),
      stdoutBytes: steps.reduce((n,step) => n+step.stdoutBytes,0),
      stderrBytes: steps.reduce((n,step) => n+step.stderrBytes,0), steps };
  } finally { rmSync(root,{recursive:true,force:true}); }
}

function main() {
  const { values } = parseArgs({ options: {
    kit: { type:"string" }, baseline:{type:"string"}, case:{type:"string"}, delay:{type:"string"}, repeat:{type:"string"},
  } });
  const selected = values.case?.split(",") ?? CASES;
  const repeat = Number(values.repeat ?? "1");
  assert.ok(Number.isInteger(repeat) && repeat > 0 && repeat <= 50,"Choose a repeat count from 1 to 50.");
  assert.ok(new Set(selected).size === selected.length && selected.every(c => CASES.includes(c)),"Unknown or repeated Fabric scenario.");
  const kits = { P: values.kit ?? resolve(here,"../.."), ...(values.baseline ? { A:values.baseline } : {}) };
  const identify = () => Object.fromEntries(Object.entries(kits)
    .map(([arm, kit]) => [arm, bundleIdentity(join(resolve(kit), "dist/cli.js"), arm)]));
  const bundles = identify();
  const delayMs = Number(values.delay ?? "0");
  const rows = [];
  for (let rep=1; rep<=repeat; rep++)
    for (const [i,mode] of selected.entries())
      for (const arm of !kits.A ? ["P"] : (rep+i)%2 ? ["A","P"] : ["P","A"])
        rows.push({ arm, rep, ...fabricCase(kits[arm],mode,delayMs) });
  assert.deepEqual(identify(), bundles, "A CLI bundle changed during the replay.");
  const ok = rows.every(row => row.ok);
  console.log(JSON.stringify({ schema:1, ok, bundles, delayMs, rows },null,2));
  process.exitCode = ok ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
