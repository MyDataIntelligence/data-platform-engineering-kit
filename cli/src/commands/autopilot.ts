import { num, parse } from "../lib/args.js";
import { getWorkItemFull, prIdsOf, type AdoClient } from "../lib/ado.js";
import { changeImpact, type ChangeImpact } from "../lib/changeImpact.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { noRepoStories } from "../lib/storyNoRepo.js";
import { prevention } from "../lib/prevent.js";
import { readCriteria, statusOf, type CriteriaStatus } from "../lib/e2e/workitem.js";
import { stateFile } from "../lib/e2e/state.js";
import { snapshot, validity, type Snapshot } from "../lib/e2e/freshness.js";
import { progress } from "../lib/e2e/run.js";
import { renderPrompt } from "../lib/e2e/prompts.js";
import { evaluations } from "../lib/policy.js";
import { runCommit, type Build } from "../lib/pipeline.js";

interface Linked {
  status: string;
  repository?: { name: string; id: string; project?: { id: string } };
  lastMergeSourceCommit?: { commitId: string };
  sourceRefName?: string;
}
interface Check { pr: number; repo: string; head: string; builds: number[]; verified: boolean }

/** A run for an earlier source commit can never satisfy a currently linked PR. */
export async function inspectPr(c: AdoClient, pr: number): Promise<Check | undefined> {
  const item = await c.get<Linked>("git/pullrequests/" + pr);
  if (item.status === "abandoned") return;
  const repo = item.repository;
  const head = item.lastMergeSourceCommit?.commitId ?? "";
  const check: Check = { pr, repo: repo?.name ?? "", head, builds: [], verified: false };
  if (!repo?.id || !head || !["active","completed"].includes(item.status)) return check;
  const policies = (await evaluations(c, pr, repo.project?.id)).filter(p => p.kind === "build" && p.status !== "notApplicable");
  if (policies.some(p => p.expired || p.status !== "approved" || !p.buildId)) return check;
  const builds = policies.length
    ? await Promise.all(policies.map(p => c.get<Build>("build/builds/" + p.buildId)))
    : (await c.get<{value: Build[]}>("build/builds", { branchName: "refs/pull/" + pr + "/merge", repositoryId: repo.id, repositoryType: "TfsGit", queryOrder: "queueTimeDescending", $top: 100 })).value;
  const seen = new Set<number>();
  for (const b of builds) {
    if (!policies.length && b.definition && seen.has(b.definition.id)) continue;
    if (b.definition) seen.add(b.definition.id);
    check.builds.push(b.id);
    if (b.repository?.id !== repo.id || b.status !== "completed" || b.result !== "succeeded" || await runCommit(c,b) !== head) return check;
  }
  check.verified = check.builds.length > 0;
  return check;
}

export function blockers(impact: ChangeImpact, st: CriteriaStatus, tree: Snapshot | undefined, checks: Check[]) {
  const missing = [...impact.unknown];
  if (!tree) missing.push("Commit changes and check all story worktrees before recording proof.");
  if (!st.total) missing.push("Define acceptance criteria.");
  for (const c of st.criteria) if (c.result !== "pass" || c.validity !== "current") missing.push("Criterion " + c.n + ": " + (c.validity ?? c.result));
  const changed = impact.repos.filter(r => r.files.length || r.deleted.length);
  if (!changed.length) missing.push("No changed repository verified.");
  for (const r of changed) {
    if ((tree?.[r.name] ?? tree?.["."]) !== r.head) missing.push(r.name + ": snapshot differs from plan.");
    if (!checks.some(p => p.repo.toLowerCase() === r.name.toLowerCase() && p.head === r.head && p.verified))
      missing.push(r.name + ": need a linked PR with a successful build at " + r.head);
  }
  for (const p of checks) if (!p.verified || !changed.some(r => r.name.toLowerCase() === p.repo.toLowerCase() && r.head === p.head))
    missing.push("Verify linked PR !" + p.pr + " and its source commit.");
  return missing;
}

export async function run(argv: string[], ctx: Ctx) {
  const [action, ...args] = argv;
  const { values: v } = parse(args, { id: { type: "string" }, json: { type: "boolean" } });
  const id = num(v.id, "--id");
  if (!id) throw new DpekError("--id is required");
  const s = await noRepoStories(ctx, {}, id);
  const story = await readCriteria(s,id);
  const tree = snapshot(ctx,id);
  const impact = changeImpact(ctx,{ story:id });
  const st = statusOf(stateFile(ctx,id,"criteria"),id,story.criteria,tree);
  const checks: Check[] = [];
  const errors: string[] = [];
  if (action !== "plan") {
    const item = await getWorkItemFull(s.c,id);
    if (item.rev !== story.rev) errors.push("Story changed while reading. Refresh the plan.");
    for (const pr of prIdsOf(item.relations)) {
      try {
        const check = await inspectPr(s.c,pr);
        if (check) checks.push(check);
      } catch { errors.push("Could not verify linked PR !" + pr); }
    }
  }
  const missing = [...errors, ...blockers(impact,st,tree,checks)];
  if (tree && validity(tree,snapshot(ctx,id)) !== "current") missing.push("Worktrees changed while checking.");
  const ready = action !== "plan" && !missing.length;
  const advice = action === "proof" ? undefined : prevention(ctx,{story:id,title:story.title,paths:impact.repos.flatMap(r=>r.files)});
  const steps = ["Check impact and preventive suggestions", ...impact.order.map(r=>"Implement and test " + r), ...story.criteria.map(c=>"Verify criterion " + c.n), "Check linked PR builds"];
  let instructions: string | undefined;
  let state = progress(ctx,{id});
  if (action === "run" || action === "resume") {
    if (action === "resume" && state.action !== "story-run") throw new DpekError("No story run to resume. Start with dpek story run --id " + id);
    if (!ready) {
      instructions = (await renderPrompt(ctx,s,"story-run",id)).text;
      if (action === "resume" && state.waiting) throw new DpekError("Resolve the pending plan, question or approval before resuming.");
      const step = action === "resume" ? Math.max(1, Math.min(state.step,steps.length)) : 1;
      state = progress(ctx,{id,action:"story-run",steps,total:steps.length,step,label:steps[step-1],options:action==="resume"?state.options:undefined});
    } else if (state.running) state = progress(ctx,{id,done:true});
  }
  const report = {id,action,revision:story.rev,title:story.title,ready,missing,steps,impact,advice,tree,criteria:st.criteria,checks,progress:{step:state.step,label:state.label},instructions};
  ctx.out(v.json ? JSON.stringify(report) : [
    "#" + id + " " + story.title + " — " + (ready?"review-ready":action==="plan"?"plan":"pending"),
    "Risk: " + impact.risk, ...steps.map((x,i)=>(i+1)+". "+x), ...impact.tests,
    ...(advice?.warnings ?? []), ...(advice?.suggestions.map(x=>"Local advice only: "+x.prevention+" / "+x.regression) ?? []),
    ...st.criteria.map(c=>c.n+". "+c.text+" ["+c.result+"] "+(c.evidence??"")),
    ...checks.map(c=>"!"+c.pr+" "+c.repo+" "+c.head+" builds "+c.builds.join(", ")),
    ...missing.map(m=>"- "+m), instructions ?? ""
  ].join("\n"));
  if (action==="proof" && !ready) throw new DpekError("Story proof incomplete");
}
