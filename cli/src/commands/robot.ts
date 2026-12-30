import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { changedFiles } from "../lib/changes.js";
import { repoClient, repoClientAt, type Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { formatIntegrate, integrate } from "../lib/integrate.js";
import { currentBranch, git, repoRoot } from "../lib/git.js";
import { followBuild, formatNeeded, queueRobot, formatTargets, resolveTarget, robotConfig, robotDefinitionId, robotNeeded, summarize, targetsJson } from "../lib/robot.js";
import { INCOMPLETE_NOTE, environmentsOf, findRunner, findSuites, localCommand, readResult } from "../lib/robotLocal.js";
import { loadTeam } from "../lib/team.js";

/**
 * dpek robot local [--json]: the runner, the suites with their test cases and the test environments of this repository.
 * --command [--file f] [--test t] [--env e]: the exact local command (folder, program, arguments, environment variables).
 * dpek robot result [--since ms] [--dir d]: the newest Robot result written after --since (counts, failures, log.html).
 */
async function local(sub: string, argv: string[], ctx: Ctx): Promise<void> {
  let v: Record<string, string | boolean | undefined>;
  try {
    v = parseArgs({ args: argv, options: { json: { type: "boolean" }, command: { type: "boolean" }, file: { type: "string" }, test: { type: "string" }, env: { type: "string" }, since: { type: "string" }, dir: { type: "string" } } }).values;
  } catch (e) {
    throw new DpekError((e as Error).message);
  }
  const root = repoRoot(ctx.cwd);
  const team = loadTeam(root);
  if (sub === "result") {
    const dir = (v.dir as string | undefined) ?? findRunner(root, team)?.cwd ?? root;
    const r = readResult(dir, Number(v.since ?? 0) || 0);
    if (v.json) return void ctx.out(JSON.stringify(r ?? null));
    if (!r) return void ctx.out("no Robot result found");
    ctx.out(`${r.status}: ${r.pass} passed, ${r.fail} failed, ${r.skip} skipped${r.status === "incomplete" ? ` so far; ${INCOMPLETE_NOTE}` : ""}${r.log ? ` (log: ${r.log})` : ""}`);
    for (const f of r.failed) ctx.out(`  FAIL ${f.name}: ${f.message}`);
    return;
  }
  if (v.command) {
    const c = localCommand(root, team, { file: v.file as string | undefined, test: v.test as string | undefined, env: v.env as string | undefined });
    const shown = [c.exe, ...c.args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
    return void ctx.out(v.json ? JSON.stringify(c) : `cd "${c.cwd}"\n${Object.entries(c.env).map(([k, x]) => `set ${k}=${x}\n`).join("")}${shown}`);
  }
  const runner = findRunner(root, team);
  const suites = findSuites(root);
  const environments = environmentsOf(team);
  if (v.json) return void ctx.out(JSON.stringify({ root, runner: runner ?? null, suites, environments }));
  ctx.out(`runner: ${runner ? runner.script : "python -m robot (no rf-run.py and no team.yaml robot.runner)"}`);
  ctx.out(`environments: ${environments.join(", ") || "none (team.yaml robot.environments)"}`);
  for (const s of suites) ctx.out(`${s.rel}: ${s.tests.map((t) => t.name).join("; ") || "no test cases"}`);
}

/**
 * dpek robot logs --run <id|link> | --file <output.xml|folder> [--keywords] [--out <file>] [--json]: the failing Robot tests of a
 * pipeline run (test results, else output.xml) or of a local result, each with the path to its failing keyword; --keywords
 * lists the top-level keywords of every test with their status. The terminal gets at most 10 failing keywords and 60 keyword
 * rows; --out writes all of them to a file.
 */
async function logs(argv: string[], ctx: Ctx): Promise<void> {
  let v: Record<string, string | boolean | undefined>;
  try {
    v = parseArgs({ args: argv, options: { run: { type: "string" }, file: { type: "string" }, keywords: { type: "boolean" }, out: { type: "string" }, json: { type: "boolean" } } }).values;
  } catch (e) {
    throw new DpekError((e as Error).message);
  }
  if (!v.run && !v.file) throw new DpekError("usage: dpek robot logs --run <id|link> | --file <output.xml|folder> [--keywords] [--out <file>] [--json]");
  const { robotRunLog, robotFileLog, formatRobotRunLog, capRobotLog } = await import("../lib/robotLogs.js");
  const o = { keywords: !!v.keywords };
  const r = v.file ? robotFileLog(v.file as string, o) : await robotRunLog(repoClient(ctx).client, (await import("../lib/pipeline.js")).parseRunRef(v.run as string), o);
  // the work error log: a failing test whose message came by before gets its known cause and fix
  const ref = r.file ? `output.xml ${r.file}` : `run ${r.run}`;
  // a result file of this PC is of the branch checked out here: the commit reminder finds its open errors
  const W = await import("../lib/workErrors.js");
  const place = r.file ? W.placeOfFolder(ctx.cwd, ctx.env) : {};
  const known = r.failed.length ? await W.noteWorkErrors(ctx, r.failed.map((f) => ({ source: "robot" as const, message: f.message, ...place, ref: `${ref} ${f.name}` }))) : [];
  let whole: string | undefined;
  if (v.out) {
    whole = resolve(v.out as string);
    writeFileSync(whole, `${[formatRobotRunLog(r), ...known].join("\n")}\n`, "utf8");
  }
  const shown = capRobotLog(r);
  ctx.out(v.json ? JSON.stringify({ ...shown, ...(known.length ? { known } : {}), ...(whole ? { out: whole } : {}) }) : [formatRobotRunLog(shown), ...known, ...(whole ? [`whole result: ${whole}`] : [])].join("\n"));
}

/** The files of this folder that are not committed yet: changed, staged, deleted and new ones (one git call). */
function uncommittedFiles(root: string): string[] {
  const out: string[] = [];
  const parts = git(root, ["status", "--porcelain", "-z", "--untracked-files=all"], { allowFail: true }).split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    out.push(entry.slice(3).replace(/\\/g, "/"));
    if (/[RC]/.test(entry.slice(0, 2))) i++; // a rename or copy: the next part is the old path
  }
  return out;
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub === "local" || sub === "result") return local(sub, rest, ctx);
  if (sub === "logs") return logs(rest, ctx);
  let v: Record<string, string | boolean | undefined>;
  try {
    v = parseArgs({
      args: rest,
      options: {
        branch: { type: "string" },
        target: { type: "string" },
        suite: { type: "string" },
        include: { type: "string" },
        pipeline: { type: "string" },
        "no-wait": { type: "boolean" },
        "no-merge": { type: "boolean" },
        on: { type: "string" },
        json: { type: "boolean" },
      },
    }).values;
  } catch (e) {
    throw new DpekError((e as Error).message);
  }
  if (sub !== "needed" && sub !== "run" && sub !== "targets") throw new DpekError("usage: dpek robot needed [--branch B] [--target T] [--json] | run [flags] | targets [--json] | robot logs --run <id|link> | --file <output.xml|folder> [--keywords] [--out <file>] [--json] | robot local [--json] [--command --file f --test t --env e] | robot result [--since <epoch ms>] [--dir d] [--json]");
  if (sub === "run" && v.json) throw new DpekError("dpek robot run has no --json (it prints the build and its outcome); --json is for robot needed and robot targets");

  // needed and targets read this clone and team.yaml only: no Azure DevOps remote and no sign-in
  const root = repoRoot(ctx.cwd);
  const team = loadTeam(root);
  const cfg = robotConfig(team);

  if (sub === "targets") {
    ctx.out(v.json ? JSON.stringify(targetsJson(cfg)) : formatTargets(cfg));
    return;
  }

  if (sub === "needed") {
    const c = changedFiles(root, team, { branch: v.branch as string | undefined, target: v.target as string | undefined, env: ctx.env });
    // without --branch the work in this folder is meant: what is not committed yet counts too, as in dpek test changed
    const open = v.branch ? [] : uncommittedFiles(root);
    const needs = robotNeeded([...new Set([...c.files, ...open])], cfg);
    const uncommitted = open.filter((f) => needs.some((n) => n.flowFiles.includes(f) || n.testFiles.includes(f)));
    if (v.json) ctx.out(JSON.stringify({ branch: c.branch, target: c.target, needed: needs.length > 0, suites: needs, uncommitted, ...(needs.length ? { run: `dpek robot run --suite ${needs[0].suite}` } : {}), ...(cfg.suites.length ? {} : { note: "no suites in team.yaml robot.suites" }) }));
    else ctx.out(formatNeeded(needs, cfg, c.branch, uncommitted.length));
    return;
  }

  const { client } = repoClientAt(ctx, root);

  const pipeline = (v.pipeline as string | undefined) ?? cfg.pipeline;
  if (!pipeline) throw new DpekError("no Robot pipeline: set robot.pipeline in team.yaml or pass --pipeline <name>");
  const target = resolveTarget(cfg, client.remote.repo, v.on as string | undefined);
  if (!target) throw new DpekError("no Robot target: set robot.targets (and robot.defaultTarget) or robot.integrationBranch in team.yaml, or pass --on <name|branch>");
  const { branch, requires } = target;
  if (v.suite && cfg.suites.length && !cfg.suites.some((s) => s.name === v.suite)) {
    throw new DpekError(`unknown suite '${v.suite}'; team.yaml suites: ${cfg.suites.map((s) => s.name).join(", ")}`);
  }
  const definitionId = await robotDefinitionId(client, pipeline);
  if (target.merge && !v["no-merge"]) {
    const feature = currentBranch(root);
    if (feature === branch) throw new DpekError(`you are on the integration branch '${branch}'; check out the feature branch or pass --no-merge`);
    ctx.out(formatIntegrate(feature, await integrate(ctx, root, { feature, integration: branch, requires })));
  }
  const b = await queueRobot(client, { definitionId, branch, suite: v.suite as string | undefined, include: v.include as string | undefined });
  ctx.out(`queued ${pipeline} build ${b.id} on ${branch}${v.suite ? ` (suite ${v.suite})` : ""}${v.include ? ` (include ${v.include})` : ""}`);
  if (v["no-wait"]) return;
  const done = await followBuild(client, b.id, Number(ctx.env.DPEK_POLL_MS ?? 15000));
  ctx.out(await summarize(client, done));
  if (done.result !== "succeeded") throw new DpekError(`Robot build ${b.id} ended as ${done.result ?? done.status}`);
}
