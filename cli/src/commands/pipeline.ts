import * as admin from "./pipeline-admin.js";
import { withLiveReads } from "../lib/adoCache.js";
import { num, parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { repoRoot } from "../lib/git.js";
import { loadTeam } from "../lib/team.js";
import { LOGS_BYTES, parseRunAddress, singleRunFlags, pipelineFailed, pipelineFollow, pipelineLogs, pipelineRerun, pipelineRetry, pipelineRun, pipelineRunMany, pipelineRuns, pipelineStatus } from "../lib/pipeline.js";
import { ensureProtocol } from "../lib/open.js";
import { startWatch } from "../lib/watch.js";
import { pipelineList, pipelineLog, pipelinePoll, pipelineRunAgain, pipelineShow, pipelineVerify } from "../lib/pipelineView.js";

// These actions share a parser with read-only commands. Never discard an option before queueing work.
const queueOptions: Record<string, string[]> = {
  run: ["name", "branch", "params-file", "repo-ref", "expect-refs"],
  rerun: ["run"],
  retry: ["run", "repo-dir", "org", "project", "stage"],
  "run-again": ["run", "repo-dir", "org", "project", "plan", "commit", "set", "changes-file"],
};

function checkQueueOptions(sub: string, args: string[], values: Record<string, unknown>) {
  if (!Object.hasOwn(queueOptions, sub)) return;
  for (const key of Object.keys(values)) {
    if (key === "json") continue;
    if (values.plan && sub === "run-again" && ["commit", "set", "changes-file", "allow-apply"].includes(key))
      throw new DpekError(`--${key} does not apply to --plan. Inspect the original run first.`);
    if (key === "allow-apply" || queueOptions[sub].includes(key)) continue;
    const hint = key === "plan" ? " Inspect an existing run with dpek pipeline run-again --run <id> --plan."
      : key === "set" && sub === "run" ? " Use --repo-ref and --expect-refs for reviewed branches."
      : sub === "rerun" ? " Run it in the repository and branch for the pushed fix." : "";
    throw new DpekError(`--${key} does not apply to dpek pipeline ${sub}.${hint}`);
  }
  for (const key of ["branch", "params-file", "expect-refs", "stage", "commit", "changes-file"]) {
    if (values[key] === undefined) continue;
    if (args.filter(a => a === `--${key}` || a.startsWith(`--${key}=`)).length > 1)
      throw new DpekError(`give --${key} only once`);
    if (!String(values[key]).trim()) throw new DpekError(`give --${key} a value`);
  }
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub === "refs") {
    const v = parse(rest, {
      file: { type: "string" }, branches: { type: "boolean" }, set: { type: "string", multiple: true },
      "no-fetch": { type: "boolean" }, expect: { type: "string" }, write: { type: "boolean" }, json: { type: "boolean" },
      preview: { type: "boolean" }, definition: { type: "string" }, run: { type: "string" },
    }).values;
    const { pipelineRefs, renderRefs, observedRefs, showRefs } = await import("../lib/pipelineRefs.js");
    try {
      if (v.run !== undefined) {
        const id = num(v.run, "--run");
        if (!id || id < 1 || Object.keys(v).some(k => k !== "run" && k !== "json"))
          throw new DpekError("Read actual revisions with dpek pipeline refs --run <id> [--json].");
        const data = await observedRefs(ctx, id);
        ctx.out(v.json ? JSON.stringify(data) : [...showRefs(data.refs), ...data.issues].join("\n"));
      } else {
        const data = await pipelineRefs(ctx, v.file ?? "", { ...v, noFetch: v["no-fetch"], definition: num(v.definition, "--definition") });
        ctx.out(v.json ? JSON.stringify(data) : renderRefs(data));
      }
    } catch (e) {
      const message = (await import("../lib/deploy/model.js")).problem(e);
      if (v.json) ctx.out(JSON.stringify({ error: message, issue: message }));
      throw Object.assign(new DpekError(message), { quiet: true });
    }
    return;
  }
  if (sub === "advise") {
    const v = parse(rest, { file: { type: "string" }, all: { type: "boolean" }, json: { type: "boolean" } }).values;
    const { advise, renderAdvice } = await import("../lib/pipelineAdvice.js");
    const report = advise(ctx.cwd, v.file, v.all);
    ctx.out(v.json ? JSON.stringify(report) : renderAdvice(report));
    return;
  }
  if (admin.PIPELINE_ADMIN_SUBS.includes(sub)) return admin.run(argv, ctx);
  const v = parse(rest, {
    pr: { type: "string" },
    branch: { type: "string" },
    run: { type: "string" },
    target: { type: "string" },
    definition: { type: "string" },
    name: { type: "string", multiple: true },
    top: { type: "string" },
    timeout: { type: "string" },
    step: { type: "string" },
    stage: { type: "string" },
    search: { type: "string", multiple: true },
    context: { type: "string" },
    out: { type: "string" },
    tail: { type: "string" },
    "params-file": { type: "string" },
    "repo-ref": { type: "string", multiple: true },
    "expect-refs": { type: "string" },
    failed: { type: "boolean" },
    json: { type: "boolean" },
    mine: { type: "boolean" },
    today: { type: "boolean" },
    status: { type: "string" },
    "repo-dir": { type: "string", multiple: true },
    "rows-repo-dir": { type: "string" },
    project: { type: "string" },
    org: { type: "string" },
    "from-line": { type: "string" },
    plan: { type: "boolean" },
    commit: { type: "string" },
    "changes-file": { type: "string" },
    set: { type: "string", multiple: true },
    "allow-apply": { type: "boolean" },
  }).values;
  checkQueueOptions(sub, rest, v);
  if ((v["repo-ref"] || v["expect-refs"] !== undefined) && (sub !== "run" || v.name?.length !== 1 ||
      Object.keys(v).some(k => !["name", "branch", "repo-ref", "expect-refs", "json"].includes(k))))
    throw new DpekError("Use --repo-ref or --expect-refs for one pipeline run with --name and --branch, without parameters or other selectors.");
  if (v.run !== undefined) singleRunFlags(rest);
  if (sub === "verify") {
    const allowed = ["run", "step", "branch", "commit", "repo-dir", "project", "org", "json"];
    if (!v.run || !v.step?.trim() || Object.keys(v).some(k => !allowed.includes(k)))
      throw new DpekError("dpek pipeline verify --run <id|link> --step <exact task name or id> [--commit HEAD|sha] [--branch B] [--json]");
    for (const flag of ["branch", "step", "commit"])
      if (rest.filter(a => a === `--${flag}` || a.startsWith(`--${flag}=`)).length > 1)
        throw new DpekError(`give --${flag} only once`);
    const { run, place } = parseRunAddress(v.run, { repoDir: v["repo-dir"]?.[0], org: v.org, project: v.project });
    const r = await withLiveReads(() => pipelineVerify(ctx, { run, ...place, step: v.step!, branch: v.branch, commit: v.commit }));
    ctx.out(v.json ? JSON.stringify(r) : [
      `${r.verified ? "verified" : "unverified"} · ${r.pipeline ?? "pipeline"} #${run} (${r.state})`,
      `${r.repo ?? "?"} @ ${r.branch ?? "?"} ${r.sourceCommit?.slice(0, 10) ?? "?"}`,
      `${r.step?.name ?? v.step} (${r.step?.state ?? "?"})`, ...r.reasons, r.step?.webUrl ?? r.webUrl,
    ].join(" · "));
    if (!r.verified) throw Object.assign(new DpekError("pipeline task not verified"), { quiet: true });
    return;
  }
  // after a pushed fix: the new run of the failed pipeline (started by the push, or queued now), followed in the background
  if (sub === "rerun") {
    const r = await pipelineRerun(ctx, { run: v.run, allowApply: v["allow-apply"] });
    const watch = startWatch(ctx, { run: String(r.id), notify: true }, undefined, undefined, () => ensureProtocol());
    return void ctx.out(v.json ? JSON.stringify({ ...r, watch }) : `run ${r.id} of ${r.pipeline} on ${r.branch} ${r.queued ? "queued" : "started by the push"}; ${watch}`);
  }
  const repoDir = v["repo-dir"]?.[0];
  if (v.run !== undefined && (sub === "run" || sub === "list"))
    throw new DpekError(`pipeline ${sub} does not take --run. Use dpek pipeline show to inspect a run.`);
  if (v.run !== undefined && (v.pr !== undefined || v.branch !== undefined || v.definition !== undefined))
    throw new DpekError("choose --run or a PR, branch or definition selector");
  // --project (and --org): a run outside every repository of this PC
  // a run link names its organisation and project: it works outside a repository and for a run of another project
  const flags = { repoDir, project: v.project, org: v.org };
  const addressed = v.run === undefined ? undefined : parseRunAddress(v.run, flags);
  const place = addressed?.place ?? flags;
  const sel = { pr: v.pr, branch: v.branch, run: addressed?.run, runPlace: addressed?.place, definition: v.definition, top: num(v.top, "--top") };
  const needRun = () => {
    if (!sel.run) throw new DpekError(`dpek pipeline ${sub} needs --run <id> (see 'dpek pipeline list')`);
    return sel.run;
  };
  // the reads behind the bar: always JSON
  if (sub === "list") return void ctx.out(JSON.stringify(await pipelineList(ctx, { mine: v.mine, today: v.today, status: v.status, branch: v.branch, top: sel.top, repoDirs: v["repo-dir"], rowsRepoDir: v["rows-repo-dir"] })));
  if (sub === "show") return void ctx.out(JSON.stringify(await pipelineShow(ctx, { run: needRun(), step: v.step, ...place })));
  if (sub === "poll") return void ctx.out(JSON.stringify(await pipelinePoll(ctx, { run: needRun(), ...place })));
  if (sub === "log") return void ctx.out(JSON.stringify(await pipelineLog(ctx, { run: needRun(), step: v.step, tail: num(v.tail, "--tail"), fromLine: num(v["from-line"], "--from-line"), ...place })));
  if (sub === "run-again") return void ctx.out(JSON.stringify(await pipelineRunAgain(ctx, { run: needRun(), plan: v.plan, commit: v.commit, changesFile: v["changes-file"], set: v.set as string[] | undefined, allowApply: v["allow-apply"], ...place })));
  if (sub === "since-green") {
    if (!v.run) throw new DpekError("dpek pipeline since-green needs --run <id|link> (the failed run)");
    const { pipelineSinceGreen, formatSinceGreen } = await import("../lib/pipelineSinceGreen.js");
    const d = await pipelineSinceGreen(ctx, { run: String(needRun()), ...place, target: v.target });
    // the parameters that differ from the green run: `pipeline run-again` warns when it copies one of them unchanged
    const { flaggedIn, noteFlagged } = await import("../lib/pipelineFlagged.js");
    noteFlagged(ctx.env, d.run.id, d.run.pipeline, flaggedIn([...(d.green?.differs ?? []), ...(d.proof?.differs ?? [])]), (ctx.now ?? Date.now)());
    return void ctx.out(v.json ? JSON.stringify(d) : formatSinceGreen(d));
  }
  if (sub === "follow") return pipelineFollow(ctx, { ...sel, timeout: v.timeout });
  if (sub === "status") return void ctx.out(await pipelineStatus(ctx, { ...sel, json: v.json }));
  if (sub === "runs") return void ctx.out(await pipelineRuns(ctx, { ...sel, json: v.json }));
  // logs on the terminal stay under LOGS_BYTES; --out <file> writes everything, an explicit --tail N is printed as asked
  if (sub === "logs" && v.failed && v.step?.startsWith("log:"))
    throw new DpekError("Omit --failed when selecting one task with --step log:<id>");
  if (sub === "logs" && v.failed) return void ctx.out(await pipelineFailed(ctx, { run: sel.run ? String(sel.run) : undefined, tail: num(v.tail, "--tail"), json: v.json, out: v.out, budget: LOGS_BYTES, ...place }, protectedOfTeam(ctx.cwd)));
  if (sub === "logs") {
    if (!sel.run) throw new DpekError("dpek pipeline logs needs --run <id> (see 'dpek pipeline runs')");
    if (v.context !== undefined && !/^\d+$/.test(v.context)) throw new DpekError("--context must be a number of lines (0 or more)");
    const context = Number(v.context ?? 0);
    return void ctx.out(await pipelineLogs(ctx, { run: sel.run, step: v.step, search: v.search, context, tail: num(v.tail, "--tail"), json: v.json, out: v.out, budget: LOGS_BYTES, ...place }));
  }
  if (sub === "run" && (v.name?.length ?? 0) > 1) return void ctx.out(await pipelineRunMany(ctx, { names: v.name!, branch: v.branch, paramsFile: v["params-file"], json: v.json, allowApply: v["allow-apply"] }));
  if (sub === "run") return void ctx.out(await pipelineRun(ctx, { name: v.name?.[0], branch: v.branch, paramsFile: v["params-file"], json: v.json, allowApply: v["allow-apply"], refs: v["repo-ref"], expectedRefs: v["expect-refs"] }));
  if (sub === "retry") {
    if (!sel.run) throw new DpekError("dpek pipeline retry needs --run <id> (see 'dpek pipeline runs')");
    return void ctx.out(await pipelineRetry(ctx, { run: sel.run, stage: v.stage, json: v.json, ...place, allowApply: v["allow-apply"] }));
  }
  throw new DpekError("usage: dpek pipeline follow|status|runs|logs|since-green|run|rerun|retry|list|show|verify|log|poll|run-again [flags]");
}

/** The team's protected branches; outside a repository (a run link from anywhere) only the defaults. */
function protectedOfTeam(cwd: string): string[] {
  try {
    return loadTeam(repoRoot(cwd)).branches?.protected ?? [];
  } catch {
    return [];
  }
}
