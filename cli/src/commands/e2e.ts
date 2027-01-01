import { readFileSync } from "node:fs";
import { num as numOrThrow, parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { BrowseError, errorJson } from "../lib/browse/core.js";

/**
 * dpek prompt ... | dpek criteria ... | dpek story progress|yolo: Run End to End and the agent actions per story.
 * Text for the agent by default, JSON with --json (the bar always passes --json).
 */

export const PROMPT_USAGE = `usage: dpek prompt render <action> --id N [--json] [--soft] | list [--json] | save <action> --id N --text-file f | reset <action> --id N
  actions: story-start, story-run, story-criteria, story-refine, story-test-fabric, story-tests, story-pr, story-pr-review, story-fix-pipeline, story-explain, bug-reproduce, bug-run
  the team prompt (.agents/skills/_shared/prompts/<action>.md) wins over the default; placeholders come from the story, its set and team.yaml
  render without --json: the steps of the prompt (its "- [ ] <step> | <check>" lines) go onto the story's to-do list, once, and the list is printed in their place`;

export const CRITERIA_USAGE = `usage: dpek criteria show|status --id N [--json] | record --id N --criterion K --result pass|fail|notrun [--evidence <link>] [--reason <text>]
       dpek criteria plan --id N [--only local|ci|cd|fabric|integration|manual] [--json]   (read only: open checks by method, expected proof, current commits)\n       dpek criteria record --id N --results-file results.yaml [--json]
  YAML list or JSON array of {criterion: 1, result: pass|fail|notrun, evidence: "<proof>", reason: "<text>"}.
  Pass needs evidence and fail needs reason. One row per criterion.
  Work items only. Keep the file outside the worktrees or ignored (pass needs clean committed code).
       dpek criteria proposal-file --id N | proposal --id N [--json] | apply --id N --rev R --take 1,2,3
  criteria live in the criteria field of the work item, each with "Hoe getest:" and "Bewijs:" under it; the status is kept in the set or branch`;

export const STORY_E2E_SUBS = ["progress", "yolo", "plan-file", "answer"];

type V = Record<string, string | boolean | undefined>;

const str = (v: V, k: string) => (typeof v[k] === "string" && (v[k] as string).trim() ? (v[k] as string) : undefined);
const num = (x: unknown, flag: string) => {
  try {
    return numOrThrow(x, flag);
  } catch (e) {
    throw new BrowseError("badInput", (e as Error).message);
  }
};
const need = (v: V, k: string) => {
  const x = str(v, k);
  if (!x) throw new BrowseError("badInput", `--${k} is needed`);
  return x;
};
const idOf = (v: V) => num(need(v, "id"), "--id")!;
const fileText = (f: string) => readFileSync(f, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");

const enabled = (value: string | undefined) => /^(true|yes|1)$/i.test(value ?? "");

/** Check the whole dialog before reading the story or saving its options, including repeated flags. */
function dialogOptions(values: string[], flag: "--option" | "--options"): Record<string, string> {
  const entries = values.join(",").split(",").map((x) => x.trim()).filter(Boolean);
  const options: Record<string, string> = Object.create(null);
  for (const entry of entries) {
    const [key, value = "true", ...extra] = entry.split("=").map(x => x.trim());
    if (/^(draft|anyway)\s/i.test(key)) throw new BrowseError("badInput", `use ${flag} draft=false or ${flag} anyway=false`);
    if (key === "draft" || key === "anyway") {
      if (extra.length || !/^(?:true|yes|1|false|no|0)$/i.test(value))
        throw new BrowseError("badInput", `pass ${flag} ${key}=true or ${key}=false`);
      if (options[key] !== undefined && enabled(options[key]) !== enabled(value))
        throw new BrowseError("badInput", `conflicting ${flag} values for ${key}`);
      options[key] = String(enabled(value));
    } else options[key] = value;
  }
  if (enabled(options.draft) && enabled(options.anyway)) throw new BrowseError("badInput", `choose either ${flag} draft=true or ${flag} anyway=true`);
  return options;
}

const COMMON = { org: { type: "string" }, project: { type: "string" }, team: { type: "string" }, id: { type: "string" }, json: { type: "boolean" }, refresh: { type: "boolean" } } as const;

/** Runs one call: the answer as text or JSON; a failure as `{"error":...}` too when --json. */
async function answer(ctx: Ctx, json: boolean, work: () => Promise<{ data: unknown; text: string }>): Promise<void> {
  try {
    const r = await work();
    ctx.out(json ? JSON.stringify(r.data) : r.text);
  } catch (e) {
    if (json) {
      const k = (e as { kind?: string })?.kind;
      ctx.out(JSON.stringify(k === "criteriaNotProven" ? { error: { kind: k, message: String((e as Error).message) } } : errorJson(e)));
    }
    throw e instanceof DpekError ? e : new DpekError((e as Error).message);
  }
}

async function stories(ctx: Ctx, v: V, lookup = true) {
  const core = await import("../lib/stories/core.js");
  const id = str(v, "id");
  // with an id no project is needed up front: the item's own project is read (no git, no saved choice needed)
  const s = core.storiesOf(ctx, { org: str(v, "org"), project: str(v, "project"), team: str(v, "team"), refresh: !!v.refresh }, !id);
  // with an id: the item's own project (its link, area, iteration, template), never the saved or default project
  return lookup && id && /^(AB#)?\d+$/i.test(id) ? core.storiesForItem(ctx, s, Number(id.replace(/^AB#/i, ""))) : s;
}

export async function runPrompt(argv0: string[], ctx: Ctx): Promise<void> {
  // --soft (a slash command's !-line): an error is one line on stdout and exit 0, so the command goes on and the agent says it
  if (argv0.includes("--soft")) {
    try {
      return await runPrompt(argv0.filter((a) => a !== "--soft"), ctx);
    } catch (e) {
      return void ctx.out(`dpek: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  const argv = argv0;
  const [sub, ...rest] = argv;
  if (!["render", "list", "save", "reset"].includes(sub ?? "")) throw new DpekError(PROMPT_USAGE);
  const p = parse(rest, { ...COMMON, "text-file": { type: "string" }, option: { type: "string", multiple: true } }, true);
  const { option, ...v } = p.values;
  const json = !!v.json;
  await answer(ctx, json, async () => {
    if (sub === "render" && p.positionals.length > 1) throw new BrowseError("badInput", "one action only. Use --option name=value");
    const given = sub === "render" && option ? dialogOptions(option, "--option") : {};
    const pr = await import("../lib/e2e/prompts.js");
    const s = await stories(ctx, v);
    if (sub === "list") {
      const l = pr.listPrompts(ctx, s);
      return { data: l, text: l.prompts.map((x) => `${x.slash.padEnd(20)} ${x.title} (${x.source})`).join("\n") };
    }
    const action = pr.checkAction(p.positionals[0]);
    const id = idOf(v);
    if (sub === "save") return { data: { action, id, ...pr.savePrompt(s, id, action, fileText(need(v, "text-file"))) }, text: `prompt ${action} for ${id} saved` };
    if (sub === "reset") return { data: { action, id, ...pr.resetPrompt(s, id, action) }, text: `prompt ${action} for ${id} back to the team version` };
    const r = await pr.renderPrompt(ctx, s, action, id, given);
    // the bar's preview (--json) changes nothing; the agent's own render puts the steps of the run on the story's to-do list
    return { data: r, text: json ? r.text : pr.withStepsOnTodo(ctx, r.text) };
  });
}

export async function runCriteria(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (!["show", "status", "plan", "record", "proposal-file", "proposal", "apply"].includes(sub ?? "")) throw new DpekError(CRITERIA_USAGE);
  if (sub === "plan") {
    const flags = parse(rest, { ...COMMON, only: { type: "string" } }).values;
    return answer(ctx, !!flags.json, async () => {
      const { criteriaPlan } = await import("../lib/e2e/criteriaPlan.js");
      return criteriaPlan(ctx, await stories(ctx, flags, false), idOf(flags), flags.only);
    });
  }
  const v = parse(rest, { ...COMMON, "results-file": { type: "string" }, criterion: { type: "string" }, result: { type: "string" }, evidence: { type: "string" }, reason: { type: "string" }, rev: { type: "string" }, take: { type: "string" } }).values as V;
  const json = !!v.json;
  if (v["results-file"] !== undefined) {
    return answer(ctx, json, async () => {
      if (sub !== "record") throw new BrowseError("badInput", "--results-file is for criteria record");
      if (/^task-/.test(String(v.id ?? ""))) throw new BrowseError("badInput", "--results-file records work item criteria; for a free task use --criterion and --result");
      if (["criterion", "result", "evidence", "reason"].some((key) => v[key] !== undefined)) throw new BrowseError("badInput", "use --results-file or --criterion with --result, --evidence and --reason");
      const w = await import("../lib/e2e/workitem.js");
      const results = w.parseCriteriaResults(fileText(need(v, "results-file")));
      const id = idOf(v);
      const s = await stories(ctx, v, false);
      const st = await w.criteriaRecordBatch(ctx, s, id, results);
      return { data: st, text: `story ${id}: recorded ${results.length} result${results.length === 1 ? "" : "s"}; ${st.proven}/${st.total} proven` };
    });
  }
  // a free task's goal (task-<slug>) has its criteria in the goal itself: record and status go there
  if (typeof v.id === "string" && /^task-[a-z0-9-]+$/.test(v.id) && (sub === "record" || sub === "status")) {
    const { run: goal } = await import("./goal.js");
    return goal(sub === "record" ? ["criterion", "--id", v.id, "--n", String(v.criterion ?? ""), "--result", String(v.result ?? ""), ...(v.evidence ? ["--evidence", String(v.evidence)] : []), ...(v.reason ? ["--reason", String(v.reason)] : []), ...(json ? ["--json"] : [])] : ["show", "--id", v.id, ...(json ? ["--json"] : [])], ctx);
  }
  await answer(ctx, json, async () => {
    const w = await import("../lib/e2e/workitem.js");
    const s = await stories(ctx, v);
    const id = idOf(v);
    if (sub === "show") {
      const c = await w.readCriteria(s, id);
      return { data: c, text: c.criteria.length ? c.markdown : `story ${id} has no acceptance criteria yet (/story-criteria ${id})` };
    }
    if (sub === "proposal-file") {
      await w.readCriteria(s, id); // refuses a bug
      const f = w.proposalFileFor(s, id);
      return { data: { id, proposalFile: f }, text: f };
    }
    if (sub === "proposal") {
      const p = await w.criteriaProposal(s, id);
      return { data: p, text: p.rows.map((r) => `${r.n}. ${r.proposed}${r.vague ? `  [${r.vague}]` : ""}`).join("\n") };
    }
    if (sub === "apply") {
      const take = (need(v, "take").split(",").map((x) => num(x.trim(), "--take")) as number[]).filter(Boolean);
      const r = await w.criteriaApply(s, { id, rev: num(need(v, "rev"), "--rev")!, take });
      return { data: r, text: r.status === "saved" ? `criteria of ${id} saved (rev ${r.rev})` : `conflict: ${id} was changed by someone else (rev ${r.rev}); nothing written` };
    }
    // a Bug has no criteria to count: `criteria status` says what proves it instead, in one line, and is no error
    const read = sub === "record" ? undefined : await w.criteriaStatus(ctx, s, id).catch((e: Error) => (w.BUG_NO_CRITERIA.test(e.message) ? undefined : Promise.reject(e)));
    if (sub === "status" && !read) {
      const text = `AB#${id} is a Bug: it has no acceptance criteria. It is done when the bug no longer reproduces: read the repro steps (dpek workitem get --id ${id} --full), run them, and put the outcome in the PR (dpek pr tests add --checked "<the repro steps>" --actual "<what happens now>")`;
      return { data: { id, bug: true, proven: 0, total: 0, criteria: [], note: text }, text };
    }
    const st = read ?? (await w.criteriaRecord(ctx, s, { id, criterion: num(need(v, "criterion"), "--criterion")!, result: need(v, "result") as never, evidence: str(v, "evidence"), reason: str(v, "reason") }));
    const word = { pass: "passed", fail: "failed", notrun: "not run yet" } as const;
    const text = [`story ${id}: ${st.proven}/${st.total} proven`, ...st.criteria.map((c) => `${c.n}. [${word[c.result]}] ${c.text}${c.evidence ? ` -> ${c.evidence}` : ""}${c.reason ? ` (${c.reason})` : ""}`)].join("\n");
    return { data: st, text };
  });
}

/** dpek story progress --id N [--step k --total n --label t] [--steps a|b|c] [--done] [--stop] | dpek story yolo --on|--off [--folder F] */
export async function runStoryE2e(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const { options, ...v } = parse(rest, { ...COMMON, step: { type: "string" }, total: { type: "string" }, label: { type: "string" }, steps: { type: "string" }, done: { type: "boolean" }, stop: { type: "boolean" }, options: { type: "string", multiple: true }, action: { type: "string" }, waiting: { type: "string" }, "plan-file": { type: "string" }, resume: { type: "boolean" }, on: { type: "boolean" }, off: { type: "boolean" }, folder: { type: "string" }, question: { type: "string" }, choices: { type: "string" }, kind: { type: "string" }, session: { type: "string" }, choice: { type: "string" }, "text-file": { type: "string" }, "request-id": { type: "string" } }).values;
  const json = !!v.json;
  await answer(ctx, json, async () => {
    const run = await import("../lib/e2e/run.js");
    if (sub === "plan-file") {
      // the plan of a run goes next to the proposals: a folder opencode may write to without asking
      const { mkdirSync } = await import("node:fs");
      const { dirname } = await import("node:path");
      const { criteriaProposalFile } = await import("../lib/e2e/workitem.js");
      const s = await stories(ctx, v);
      const f = criteriaProposalFile(s, idOf(v)).replace(/-criteria\.md$/, "-plan.md");
      mkdirSync(dirname(f), { recursive: true });
      return { data: { id: idOf(v), planFile: f }, text: f };
    }
    if (sub === "answer") {
      // the bar (or a colleague's terminal) answers what the run waits for, in the run's own opencode session
      const { answerValue } = await import("./jobs.js");
      const { answerSession } = await import("../lib/opencodeApi.js");
      const id = idOf(v);
      const cur = run.progress(ctx, { id });
      if (!cur.session) throw new BrowseError("badInput", `story ${id}: the run has no session to answer in (dpek story progress --id ${id} --session <id>)`);
      if (!cur.waiting || cur.stopped || cur.waitingBy === "idle" || cur.waitingBy === "budget") {
        throw new BrowseError("badInput", `story ${id}: the run has no open question or plan to answer; check its current state (dpek story progress --id ${id})`);
      }
      const kind = cur.waitingFor === "approval" ? "permission" :
        cur.waitingFor === "input" && (cur.waitingBy === "opencode" || cur.question?.kind === "question") ? "form" : "chat";
      const requested = str(v, "request-id");
      if (requested !== undefined && (!/^[A-Za-z0-9_-]{1,160}$/.test(requested) || requested !== cur.waitingRequestId)) {
        throw new BrowseError("badInput", `story ${id}: the requested OpenCode question changed; check its current state (dpek story progress --id ${id})`);
      }
      const choice = str(v, "choice");
      const textFile = str(v, "text-file");
      if (kind === "chat" && choice) throw new BrowseError("badInput", "write your answer to the story's plan or input stop in a --text-file, or answer in the story chat");
      const a = answerValue(cur.question, choice, textFile);
      const r = answerSession(cur.session, a.value, { choice: a.choice, story: {
        kind,
        requestId: cur.waitingRequestId,
        question: kind === "form" ? cur.question?.text : undefined,
        choices: kind === "form" ? cur.question?.choices?.map((choice) => choice.label) : undefined,
        beforeSend: () => {
          const latest = run.progress(ctx, { id });
          if ((latest.rev ?? 0) !== (cur.rev ?? 0) || latest.session !== cur.session || latest.waitingRequestId !== cur.waitingRequestId || !latest.waiting) {
            throw new BrowseError("badInput", `story ${id}: the run changed before the answer was sent; check its current question`);
          }
        },
      } });
      // OpenCode may already have advanced the run after accepting the answer.
      run.progress(ctx, { id, resume: true, ifRev: cur.rev ?? 0 });
      return { data: { ...r, id }, text: `story ${id}: answered (${r.kind}) in ${r.sessionID}` };
    }
    if (sub === "yolo") {
      if (!v.on === !v.off) throw new BrowseError("badInput", "pass --on or --off");
      const r = run.yolo(ctx, { on: !!v.on, folder: str(v, "folder") });
      return { data: r, text: r.note ?? `YOLO ${r.yolo ? "on" : "off"} in ${r.folder}` };
    }
    const r = run.progress(ctx, {
      id: idOf(v),
      step: num(str(v, "step"), "--step"),
      total: num(str(v, "total"), "--total"),
      label: str(v, "label"),
      steps: str(v, "steps")?.split("|").map((x) => x.trim()).filter(Boolean),
      done: !!v.done,
      stop: !!v.stop,
      waiting: str(v, "waiting"),
      planFile: str(v, "plan-file"),
      resume: !!v.resume,
      session: str(v, "session"),
      question: (await import("./jobs.js")).questionOf(str(v, "question"), str(v, "choices"), str(v, "kind")),
      action: str(v, "action"),
      options: options?.some((x) => x.trim()) ? Object.fromEntries(Object.entries(dialogOptions(options, "--options")).map(([k, v]) => [k, enabled(v)])) : undefined,
    });
    const tv = run.timesView(r, (ctx.now ?? Date.now)());
    const data = { ...r, stepsView: run.stepsView(r), timesView: tv.rows };
    const took = tv.text ? ` | time per step: ${tv.text}` : "";
    const waits = r.error ? ` (error: ${r.error})` : r.waiting ? ` (waits for ${r.waitingFor}${r.planFile ? `: ${r.planFile}` : ""})` : "";
    return { data, text: r.running ? `story ${r.id}: step ${r.step}/${Math.max(r.total, r.step)} ${r.label}${waits}` : `story ${r.id}: ${r.stopped ? "stopped" : r.step ? `done (${r.total} steps)` : "no run"}${took}` };
  });
}
