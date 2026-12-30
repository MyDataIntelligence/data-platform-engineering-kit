import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { getPr, getWorkItemPrIds, shortBranch, type AdoClient, type PullRequest } from "./ado.js";
import { repoClient, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { changedFiles, squashedPr } from "./cherryPick.js";
import { gitErrorLine } from "./gitError.js";
import { isAncestor, mustGit, refSha, tryGit } from "./gitx.js";
import { fetchOrigin } from "./repos.js";
import { releaseEnvPlan } from "./releaseEnv.js";
import { baseFor } from "./story-flow.js";
import { branchPr, notMade } from "./prOpen.js";
import { loadTeam, readUtf8 } from "./team.js";
import { slugify } from "./workitems.js";
import { sonarBeforePublish } from "./sonar.js";
import { ADO_PARALLEL, pool } from "./pool.js";

export interface PlanItem {
  pr?: number;
  title: string;
  commit: string;
  story?: number;
}

export interface ReleasePlan {
  version: 1;
  repo: string;
  name: string;
  targets: string[];
  items: PlanItem[];
  notes?: string[];
}

interface DonePr extends PullRequest {
  closedDate?: string;
  lastMergeCommit?: { commitId: string };
  workItemRefs?: { id: string }[];
}

export interface PlanOpts {
  stories?: number[];
  commits?: string[];
  tags?: string[];
  version?: string;
  prs?: number[];
  target?: string;
  also?: string[];
  name?: string;
  out?: string;
  /** --from/--to: compare two environments (git and Fabric deployment pipeline stages) instead of naming stories or PRs */
  from?: string;
  to?: string;
  notesOut?: string;
  json?: boolean;
}

export async function releasePlan(ctx: Ctx, o: PlanOpts): Promise<string> {
  if (o.from || o.to) return releaseEnvPlan(ctx, o);
  if (!o.stories?.length && !o.prs?.length && !o.commits?.length && !o.tags?.length) throw new DpekError("pass --prs a,b, --stories a,b, --commits sha,sha or --tags v1,v2");
  const { root, client } = repoClient(ctx);
  const team = loadTeam(root);
  const target = o.target ?? (await baseFor(root, client, team));
  const notes: string[] = [];
  const prIds = new Set<number>(o.prs ?? []);
  const storyOf = new Map<number, number>();
  // the stories' pull requests at the same time; handled in the order of --stories
  const linked = await pool(o.stories ?? [], ADO_PARALLEL, (s) => getWorkItemPrIds(client, s));
  for (const [i, s] of (o.stories ?? []).entries()) {
    const ids = linked[i];
    if (!ids.length) notes.push(`story ${s}: no linked pull request found`);
    for (const id of ids) {
      prIds.add(id);
      storyOf.set(id, s);
    }
  }
  const items: (PlanItem & { closed: string })[] = [];
  for (const id of prIds) {
    let pr: DonePr;
    try {
      pr = (await getPr(client, id)) as DonePr;
    } catch (e) {
      if (storyOf.has(id)) {
        notes.push(`!${id}: skipped, not a pull request of this repository`);
        continue;
      }
      throw e;
    }
    if (pr.status !== "completed" || !pr.lastMergeCommit?.commitId) {
      notes.push(`!${id}: skipped, it is ${pr.status} (only merged PRs can be released)`);
      continue;
    }
    const story = storyOf.get(id) ?? (pr.workItemRefs?.[0] ? Number(pr.workItemRefs[0].id) : undefined);
    items.push({ pr: id, title: pr.title, commit: pr.lastMergeCommit.commitId, story, closed: pr.closedDate ?? "" });
  }
  items.sort((a, b) => a.closed.localeCompare(b.closed) || (a.pr ?? 0) - (b.pr ?? 0));
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const plan: ReleasePlan = {
    version: 1,
    repo: client.remote.repo,
    name: o.name ?? `release/${o.version ?? date}`,
    targets: [target, ...(o.also ?? []).filter((t) => t !== target)],
    items: [...items.map(({ closed: _c, ...rest }) => rest), ...commitItems(root, o, notes).filter((ci) => !items.some((i) => i.commit === ci.commit))],
    ...(notes.length ? { notes } : {}),
  };
  const text = stringify(plan);
  if (o.out) writeFileSync(o.out, text, "utf8");
  if (o.json) return JSON.stringify(plan);
  return `${text}${o.out ? `\nplan written to ${o.out}` : ""}`;
}

function readPlan(file: string): ReleasePlan {
  const p = parse(readUtf8(file)) as Partial<ReleasePlan> | null;
  if (!p || !Array.isArray(p.items) || !Array.isArray(p.targets) || !p.name) throw new DpekError("plan file must have name, targets and items (create it with 'dpek release plan')");
  for (const [i, it] of p.items.entries()) if (!it.commit) throw new DpekError(`items[${i}] needs a commit`);
  return p as ReleasePlan;
}

const lab = (i: PlanItem): string => (i.pr ? `!${i.pr}` : i.commit.slice(0, 8));
const isMerge = (dir: string, commit: string): boolean => tryGit(dir, ["rev-list", "--parents", "-n", "1", commit]).out.split(" ").length > 2;

/** Commits named directly (--commits) or through tags (--tags: one tag = that commit, two tags = the range between them). */
function commitItems(root: string, o: PlanOpts, notes: string[]): PlanItem[] {
  const out: PlanItem[] = [];
  const add = (sha: string) => {
    if (out.some((x) => x.commit === sha)) return;
    out.push({ commit: sha, title: tryGit(root, ["log", "-1", "--format=%s", sha]).out.trim() || sha.slice(0, 8) });
  };
  const resolve = (ref: string): string => {
    const r = tryGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (!r.ok || !r.out.trim()) throw new DpekError(`'${ref}' is not a commit or tag in this clone (fetch tags first)`);
    return r.out.trim();
  };
  for (const c of o.commits ?? []) add(resolve(c));
  const tags = o.tags ?? [];
  if (tags.length > 2) throw new DpekError("--tags takes one tag (that commit) or two tags (the commits between them)");
  if (tags.length === 1) add(resolve(tags[0]));
  if (tags.length === 2) {
    const range = tryGit(root, ["rev-list", "--reverse", "--first-parent", `${resolve(tags[0])}..${resolve(tags[1])}`]);
    const shas = range.out.split("\n").filter(Boolean);
    if (!shas.length) notes.push(`tags ${tags[0]}..${tags[1]}: no commits in between`);
    shas.forEach(add);
  }
  return out;
}

export const releaseBranch = (plan: ReleasePlan, index: number): string =>
  index === 0 ? plan.name : `${plan.name}-to-${slugify(plan.targets[index], 30)}`;

/**
 * Why the release branch on origin is not this release, or undefined when it is: its own commits name (cherry-pick -x)
 * every item still to release and none another plan named, and it was not merged by squash before.
 */
async function notThisRelease(root: string, client: AdoClient, branch: string, target: string, targetRef: string, need: PlanItem[], items: PlanItem[]): Promise<string | undefined> {
  const marks = [...tryGit(root, ["log", "--format=%B", `${targetRef}..origin/${branch}`]).out.matchAll(/cherry picked from commit ([0-9a-f]{40})/g)].map((m) => m[1]);
  const names = (it: PlanItem) => (m: string) => m.startsWith(it.commit);
  const missing = need.filter((it) => !marks.some(names(it)));
  if (missing.length && isAncestor(root, `origin/${branch}`, targetRef)) return `branch '${branch}' exists on origin already (merged into ${target}) without ${missing.map(lab).join(", ")}; choose another --name`;
  if (missing.length) return `branch '${branch}' is on origin without ${missing.map(lab).join(", ")}; add them to it (git cherry-pick -x) and rerun the same plan, or choose another --name`;
  const other = [...new Set(marks.filter((m) => !items.some((it) => names(it)(m))))];
  if (other.length) return `branch '${branch}' on origin holds ${other.map((s) => s.slice(0, 8)).join(", ")}, which this plan does not name; choose another --name`;
  const merged = await squashedPr(client, root, branch, target);
  if (merged) return `branch '${branch}' on origin was merged in PR !${merged} already (squash or rebase): a new pull request from it would bring its old commits again; choose another --name`;
  return undefined;
}

export async function releaseRun(ctx: Ctx, o: { planFile: string; json?: boolean }): Promise<string> {
  const plan = readPlan(o.planFile);
  const { root, client } = repoClient(ctx);
  const team = loadTeam(root);
  if (plan.repo && plan.repo.toLowerCase() !== client.remote.repo.toLowerCase()) {
    throw new DpekError(`the plan is for repository '${plan.repo}', you are in '${client.remote.repo}'`);
  }
  fetchOrigin(root);
  const steps: string[] = [];
  const failed: string[] = [];
  for (const [ti, target] of plan.targets.entries()) {
    const branch = releaseBranch(plan, ti);
    const tag = `${target}`;
    const targetRef = refSha(root, `refs/remotes/origin/${target}`) ? `origin/${target}` : "";
    if (!targetRef) {
      steps.push(`${tag}: FAILED, branch origin/${target} not found`);
      failed.push(tag);
      continue;
    }
    // the pull request of a pushed branch: a call that fails is said for this target and the next target goes on
    const makePr = async (applied: PlanItem[], files: string[]): Promise<void> => {
      try {
        // through the PR engine (prOpen.ts): the team template with its block fields, title pattern and story links
        const pr = await branchPr({
          ctx,
          client,
          root,
          team,
          branch,
          target,
          commits: applied.map((a) => ({ sha: a.commit, subject: a.title })),
          files,
          stories: [...new Set(applied.map((a) => a.story).filter((s): s is number => !!s))],
          title: `Release ${shortBranch(plan.name)} -> ${target}`,
          // what the release holds, also when the template has no section for commits or linked PRs
          extra: `Release ${shortBranch(plan.name)} to ${target}:\n${applied.map((a) => `- ${a.title} (${lab(a)})`).join("\n")}`,
          linked: applied.some((a) => a.pr) ? applied.filter((a) => a.pr).map((a) => `- !${a.pr}`).join("\n") : undefined,
        });
        steps.push(`${tag}: PR !${pr.id} ${pr.reused ? "already open" : "created"} ${pr.url}`, ...(pr.notes ?? []).map((n) => `${tag}: ${n}`));
      } catch (e) {
        steps.push(`${tag}: branch '${branch}' pushed, pull request not made: ${notMade(e, "rerun the same plan", "the item titles of the plan")}`);
        failed.push(tag);
      }
    };
    const tmp = mkdtempSync(join(tmpdir(), "dpek-release-"));
    const wt = join(tmp, "wt");
    const checked = async (sourceRef?: string) => {
      try {
        await sonarBeforePublish(ctx, { root: sourceRef ? root : wt, team, branch, target, sourceRef });
        return true;
      } catch (e) {
        steps.push(`${tag}: FAILED, ${(e as Error).message}`);
        failed.push(tag);
        return false;
      }
    };
    try {
      // detached: no local branch is made, so none is in the way of the next run
      mustGit(root, ["worktree", "add", "--detach", wt, targetRef]);
      // the items picked on the target first: what it holds already is done, whatever branch an earlier run left on origin
      const applied: PlanItem[] = [];
      const picked: string[] = [];
      let conflict: { it: PlanItem; files: string[]; rest: PlanItem[] } | undefined;
      let broke = false;
      for (const [k, it] of plan.items.entries()) {
        if (!refSha(wt, it.commit)) {
          steps.push(`${tag}: ${lab(it)} FAILED, commit ${it.commit.slice(0, 8)} is not in this clone (fetch it first)`);
          broke = true;
          break;
        }
        if (isAncestor(wt, it.commit, "HEAD")) {
          steps.push(`${tag}: ${lab(it)} already in ${target}, skipped`);
          continue;
        }
        const r = tryGit(wt, ["-c", "user.name=dpek", "-c", "user.email=dpek@localhost", "cherry-pick", "-x", ...(isMerge(wt, it.commit) ? ["-m", "1"] : []), it.commit]);
        if (!r.ok) {
          const files = tryGit(wt, ["diff", "--name-only", "--diff-filter=U"]).out.split("\n").filter(Boolean);
          // the same change reached the target another way (a cherry-pick before): nothing to release for this item
          if (!files.length && /empty|nothing to commit/i.test(r.out + r.err)) {
            tryGit(wt, ["cherry-pick", "--skip"]);
            steps.push(`${tag}: ${lab(it)} already in ${target} (the same change), skipped`);
            continue;
          }
          tryGit(wt, ["cherry-pick", "--abort"]);
          conflict = { it, files, rest: plan.items.slice(k).filter((p) => !isAncestor(wt, p.commit, "HEAD")) };
          break;
        }
        applied.push(it);
        picked.push(`${tag}: ${lab(it)} cherry-picked`);
      }
      if (broke) {
        failed.push(tag);
        continue;
      }
      if (!conflict && !applied.length) {
        steps.push(`${tag}: nothing to release, everything is already in ${target}`);
        continue;
      }
      // what the release branch must hold: the items picked here and, after a conflict, every item from that one on
      const need = conflict ? [...applied, ...conflict.rest] : applied;
      if (refSha(root, `refs/remotes/origin/${branch}`)) {
        // a branch a run before pushed (or a conflict resolved by hand): reused only when it holds exactly these items
        const why = await notThisRelease(root, client, branch, target, targetRef, need, plan.items);
        if (why) {
          steps.push(`${tag}: FAILED, ${why}`);
          failed.push(tag);
          continue;
        }
        if (!await checked(`refs/remotes/origin/${branch}`)) continue;
        steps.push(`${tag}: branch '${branch}' already pushed, reused`);
        await makePr(need, changedFiles(root, `${targetRef}...origin/${branch}`));
        continue;
      }
      if (conflict) {
        // the commands that make the branch this plan looks for; the rerun reuses it and makes the PR
        const picks = need.map((p) => `git cherry-pick -x ${isMerge(wt, p.commit) ? "-m 1 " : ""}${p.commit.slice(0, 12)}`).join("; ");
        const files = conflict.files.length ? ` in ${conflict.files.join(", ")}` : "";
        steps.push(`${tag}: ${lab(conflict.it)} FAILED, conflict${files}; nothing pushed for ${target}; resolve it by hand: git switch -c ${branch} ${targetRef}; ${picks} (fix the files, git add, git cherry-pick --continue); git push -u origin ${branch}; then rerun the same plan: it makes the PR`);
        failed.push(tag);
        continue;
      }
      steps.push(...picked);
      if (!await checked()) continue;
      const push = tryGit(wt, ["push", "origin", `HEAD:refs/heads/${branch}`]);
      if (!push.ok) {
        steps.push(`${tag}: FAILED, push of '${branch}' failed: ${gitErrorLine(push.err)}`);
        failed.push(tag);
        continue;
      }
      steps.push(`${tag}: branch '${branch}' pushed`);
      await makePr(applied, changedFiles(wt, `${targetRef}...HEAD`));
    } finally {
      tryGit(root, ["worktree", "remove", "--force", wt]);
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  const ok = failed.length === 0;
  if (!ok) steps.push(`release incomplete: ${failed.join(", ")} failed; the other targets are done`);
  // --json: the object first, then the same exit code as without it
  if (!ok && o.json) {
    ctx.out(JSON.stringify({ ok, steps, failed }));
    throw new DpekError(steps[steps.length - 1]);
  }
  if (!ok) throw new DpekError(steps.join("\n"));
  return o.json ? JSON.stringify({ ok, steps }) : steps.join("\n");
}
