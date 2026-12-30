import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { setFolderOf, stateFile, writeState, type RunState } from "./e2e/state.js";
import { currentBranch, repoRoot, workItemFromBranch } from "./git.js";
import { gitCommonDir } from "./storyWorktrees.js";
import { boardFor } from "./jobs.js";
import { readSetFile, repoBranch } from "./setFile.js";
import { folderKey } from "./folderKey.js";

/**
 * The goal of a run: the user sets it (or Run End to End does) and the agent goes on until it is reached. A goal belongs to a
 * story (its id) or to a free task without a story (`task-<slug>`, the same id as a free task's set). While it is active dpek
 * runs on autopilot: a question that has a reversible default (draft PR, reuse a worktree, the default branch as base) is
 * answered with that default and a `chose:` line; only real blockers (sign-in, a real conflict, an irreversible step, a missing
 * team setting) still ask.
 */
export interface GoalCriterion {
  text: string;
  result?: "pass" | "fail";
  evidence?: string;
  reason?: string;
}
export interface Goal {
  text: string;
  state: "active" | "paused" | "done";
  setAt: string;
  by?: "user" | "run";
  /** a free task's own criteria (a story's criteria live in the story) */
  criteria?: GoalCriterion[];
  /** paused by `dpek handoff --new-chat`: `dpek resume` in the new chat switches it on again */
  pausedForNewChat?: boolean;
}

/** A story id (a number) or a free task's id (`task-<slug>`). */
export type GoalId = number | string;

const RUN_FILE = /^\.dpek-run-(\d+|task-[a-z0-9-]+)\.json$/;
const GIT_RUN_FILE = /^run-(\d+|task-[a-z0-9-]+)\.json$/;
const idFrom = (s: string): GoalId => (/^\d+$/.test(s) ? Number(s) : s);
export const isTaskId = (id: GoalId): id is string => typeof id === "string";

/** `--id 123`, `--id AB#123` or `--id task-<slug>`. */
export function parseGoalId(v: string | undefined): GoalId | undefined {
  if (v === undefined || v === "") return undefined;
  const t = v.trim().replace(/^AB#/i, "");
  if (/^\d+$/.test(t) && Number(t) > 0) return Number(t);
  if (/^task-[a-z0-9-]+$/.test(t)) return t;
  throw new DpekError(`--id is a story number or a task id (task-<slug>), not "${v}"`);
}

/** The run file of a goal: a story's run state, or a free task's next to it (the set folder, else the repository's .git/dpek). */
export function goalFile(ctx: Ctx, id: GoalId): string {
  const here = goalFileHere(ctx, id);
  // a free task's id comes from its title: the same title in another repository is another task
  if (isTaskId(id) || readGoalFile(here)) return here;
  // no goal in this folder's run state: the goal of this story or task set from another repository or worktree of it
  const other = readPointer(ctx, id);
  return other && other !== here && readGoalFile(other) ? other : here;
}

function goalFileHere(ctx: Ctx, id: GoalId): string {
  if (!isTaskId(id)) return stateFile(ctx, id, "run");
  const set = setFolderOf(ctx.cwd);
  if (set) return join(set, `.dpek-run-${id}.json`);
  const common = gitCommonDir(ctx.cwd);
  if (common) return join(common, "dpek", `run-${id}.json`);
  return join(configHome(ctx.env), "stories", `run-${id}.json`);
}

/**
 * Where the goal of a story or task was set, per id, in the user's config folder. A story worked in plain worktrees of two
 * repositories (no set folder) keeps its run state in one repository's .git/dpek; from the other one `goal check` said "no goal".
 */
const pointerDir = (ctx: Ctx) => join(configHome(ctx.env), "goals");
const pointerFile = (ctx: Ctx, id: GoalId) => join(pointerDir(ctx), `${id}.json`);

function readPointer(ctx: Ctx, id: GoalId): string | undefined {
  try {
    const f = (JSON.parse(readFileSync(pointerFile(ctx, id), "utf8")) as { file?: unknown }).file;
    return typeof f === "string" && f ? f : undefined;
  } catch {
    return undefined;
  }
}

function writePointer(ctx: Ctx, id: GoalId, file: string | undefined): void {
  if (isTaskId(id)) return;
  try {
    if (!file) return void rmSync(pointerFile(ctx, id), { force: true });
    mkdirSync(pointerDir(ctx), { recursive: true });
    writeFileSync(pointerFile(ctx, id), JSON.stringify({ id, file }) + "\n", "utf8");
  } catch {
    /* the pointer is a convenience: the goal itself is written */
  }
}

/** An active story goal that was set in another repository or worktree of the story this branch belongs to. */
function activeElsewhere(ctx: Ctx): boolean {
  let active: number[] = [];
  try {
    active = readdirSync(pointerDir(ctx))
      .map((f) => /^(\d+)\.json$/.exec(f)?.[1])
      .filter((x): x is string => !!x)
      .map(Number)
      .filter((id) => {
        const f = readPointer(ctx, id);
        return !!f && readGoalFile(f)?.state === "active";
      });
  } catch {
    return false; // no goal was ever set on this PC
  }
  // the branch is read only when there is such a goal (one git process)
  return active.length > 0 && active.includes(storyOfBranch(ctx) ?? -1);
}

/** The run files with a goal here: the set folder's, else the repository's .git/dpek. */
function goalFilesHere(ctx: Ctx): { id: GoalId; file: string }[] {
  const set = setFolderOf(ctx.cwd);
  const common = set ? undefined : gitCommonDir(ctx.cwd);
  const dir = set ?? (common ? join(common, "dpek") : undefined);
  if (!dir || !existsSync(dir)) return [];
  const re = set ? RUN_FILE : GIT_RUN_FILE;
  try {
    return readdirSync(dir)
      .map((f) => ({ m: re.exec(f), f }))
      .filter((x) => x.m)
      .map((x) => ({ id: idFrom(x.m![1]), file: join(dir, x.f) }));
  } catch {
    return [];
  }
}

/**
 * The goal meant: --id; else the one active goal here (a story's or a free task's); else the only goal here; else the free task
 * of this set. `text` (goal set without --id): a new free task's id from the goal's text, also when the only goal here is closed
 * and had another text.
 */
export function goalStory(ctx: Ctx, id?: GoalId, text?: string): GoalId {
  if (id !== undefined) return id;
  const here = goalFilesHere(ctx).map((x) => ({ ...x, goal: readGoalFile(x.file) })).filter((x) => x.goal);
  const active = here.filter((x) => x.goal!.state === "active");
  if (active.length === 1) return active[0].id;
  // a closed goal answers show/check/done; a goal set with another text after it is a new goal, not that one again
  const only = here.length === 1 ? here[0] : undefined;
  if (only && !(text && only.goal!.state === "done" && only.goal!.text.trim() !== text.trim())) return only.id;
  const task = setTaskId(ctx);
  if (task) return task;
  const story = storyOfBranch(ctx);
  if (story) return story;
  if (text) return taskIdOf(text);
  if (active.length > 1 || here.length > 1) throw new DpekError(`several goals here (${here.map((x) => x.id).join(", ")}): pass --id`);
  throw new DpekError("no goal here: set one with dpek goal set --text \"<what is done when it is reached>\" (or --id <story>)");
}

/** The story of the current branch (`feature/123-x`), if any. */
function storyOfBranch(ctx: Ctx): number | undefined {
  try {
    return workItemFromBranch(currentBranch(ctx.cwd));
  } catch {
    return undefined; // not in a repository, or detached
  }
}

/** The free task of the set this runs in (its set file), if it is one. */
function setTaskId(ctx: Ctx): string | undefined {
  const set = setFolderOf(ctx.cwd);
  return set ? readSetFile(set)?.top.task?.id : undefined;
}

/** The id of a free task from its title: `task-` and its slug (the same rule as a free task's set). */
export function taskIdOf(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return `task-${slug || "untitled"}`;
}

type GoalRun = Partial<Omit<RunState, "id">> & { id?: GoalId; goal?: Goal; autopilot?: boolean };

function validGoal(g: Goal): boolean {
  if (!g || typeof g.text !== "string" || !["active", "paused", "done"].includes(g.state)) return false;
  if (g.criteria === undefined) return true;
  return Array.isArray(g.criteria) && g.criteria.every(c => c && typeof c.text === "string" &&
    (c.result === undefined || c.result === "fail" || (c.result === "pass" && typeof c.evidence === "string" && c.evidence.trim())));
}

/** Missing state may be initialized. A damaged run must remain available for recovery. */
function goalRun(file: string): GoalRun | undefined {
  try {
    const data = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as GoalRun;
    if (data && typeof data === "object" && !Array.isArray(data) && (data.goal === undefined || validGoal(data.goal))) return data;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
  }
  throw new DpekError(`could not read the goal in ${file}. Check the saved run file before retrying. Nothing was changed.`);
}

const readGoalFile = (file: string): Goal | undefined => goalRun(file)?.goal;

export function readGoal(ctx: Ctx, id: GoalId): Goal | undefined {
  return readGoalFile(goalFile(ctx, id));
}

export function writeGoal(ctx: Ctx, id: GoalId, change: (g: Goal | undefined) => Goal | undefined): Goal | undefined {
  const file = goalFile(ctx, id);
  const cur: GoalRun = { schema: 1, id, running: false, step: 0, total: 0, label: "", steps: [], updatedAt: "", ...goalRun(file) };
  const next = change(cur.goal);
  if (next === cur.goal) return next; // a stale check left the current goal alone
  if (next) cur.goal = next;
  else delete cur.goal;
  cur.autopilot = next?.state === "active";
  if (!cur.autopilot) delete cur.autopilot;
  cur.updatedAt = new Date((ctx.now ?? Date.now)()).toISOString();
  writeState(file, cur);
  writePointer(ctx, id, next ? file : undefined);
  return next;
}

/** Autopilot: DPEK_AUTOPILOT=1 (0 switches it off), else an active goal here (a story's, a free task's, or the chat's own opencode /goal). */
export function autopilotOn(ctx: Ctx): boolean {
  const v = ctx.env.DPEK_AUTOPILOT;
  if (v !== undefined && v !== "") return v !== "0";
  if (goalFilesHere(ctx).some((x) => {
    try { return readGoalFile(x.file)?.state === "active"; }
    catch { return false; } // an unreadable file cannot enable autopilot
  })) return true;
  const oc = opencodeGoal(ctx);
  if (oc && (oc.status ?? "active") === "active") return true;
  return activeElsewhere(ctx);
}

/** The opencode goal (`/goal`) of the chat in this folder, as the opencode 2.0 plugin notes it in the folder's agent status. */
export type OpencodeGoal = { id?: string; text: string; setAt: string; lastFollowUpAt?: string; status?: "active" | "paused" | "reached"; reachedAt?: string; reason?: string };
export function opencodeGoal(ctx: Ctx): OpencodeGoal | undefined {
  const folders = [ctx.cwd];
  try {
    folders.unshift(repoRoot(ctx.cwd));
  } catch {
    /* not in a repository: this folder only */
  }
  for (const f of folders) {
    try {
      const s = JSON.parse(readFileSync(join(configHome(ctx.env), "sessions", `${folderKey(f)}.agent.json`), "utf8").replace(/^﻿/, "")) as { goal?: OpencodeGoal };
      if (s.goal?.setAt) return s.goal;
    } catch {
      /* no status for this folder */
    }
  }
  return undefined;
}

/** Open on the job board (`dpek jobs`): queued, running, stale, waiting (the user), and failed until it is started again. */
const OPEN_JOB = new Set(["queued", "running", "stale", "waiting", "failed"]);

/** Open tasks on the board of a story (`.dpek-jobs-<id>/` next to its run state) or of a free task (`--board <task id>`). */
export function openJobs(ctx: Ctx, id: GoalId): number {
  const dir = boardFor(ctx, isTaskId(id) ? { board: id } : { id: String(id) }).dir;
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json") && !x.startsWith("_"))) {
    try {
      const s = String((JSON.parse(readFileSync(join(dir, f), "utf8").replace(/^\uFEFF/, "")) as { state?: string }).state ?? "").toLowerCase();
      if (OPEN_JOB.has(s)) n++;
    } catch {
      // a task file that cannot be read does not hold the goal open
    }
  }
  return n;
}

/**
 * A story goal reached by the work itself: a pull request linked to the story is open (or completed) and every acceptance
 * criterion is proven. Then the agent ends without a manual `dpek goal done`. Undefined when it cannot tell (no story, no
 * criteria, Azure DevOps not reachable).
 */
export async function reachedByWork(ctx: Ctx, id: number): Promise<string | undefined> {
  return (await storyCheck(ctx, id)).by;
}

/**
 * A story goal without criteria of its own: what the story still misses, each with its command (the acceptance criteria that
 * are not proven, the pull request). `by` when the work reached it. When Azure DevOps cannot be read that is a fact with its
 * cause (never an error, and never "nothing missing"): what was read before it stays in `missing`.
 */
export async function storyCheck(ctx: Ctx, id: number): Promise<{ by?: string; missing: string[]; facts: string[] }> {
  const missing: string[] = [];
  const facts: string[] = [];
  // what is being read, and what stays unchecked when that read fails
  let reading = `story ${id}`;
  let unchecked = "its acceptance criteria and pull request were not checked";
  try {
    const { noRepoStories } = await import("./storyNoRepo.js");
    const s = await noRepoStories(ctx, {}, id);
    const { criteriaStatus } = await import("./e2e/workitem.js");
    // Both the criteria and the links must be from the same revision.
    const { getWorkItemFull, prLinksOf } = await import("./ado.js");
    const item = await getWorkItemFull(s.c, id);
    const st = await criteriaStatus(ctx, s, id, item);
    if (!st.total) facts.push(`story ${id} has no acceptance criteria and the goal has none of its own: when the work is done, run dpek goal done --id ${id}`);
    for (const c of st.criteria.filter((x) => x.result !== "pass")) missing.push(`acceptance criterion ${c.n} of story ${id} ${c.result === "fail" ? "failed" : "not proven"}: ${c.text.replace(/\s+/g, " ").slice(0, 160)} -> dpek criteria record --id ${id} --criterion ${c.n} --result pass --evidence "<test name, run link or query with its outcome>"`);
    reading = `the pull requests of story ${id}`;
    unchecked = "the pull request was not checked";
    // the linked pull requests side by side (one round trip, not one per PR); the first open or completed one in link order
    const { ADO_PARALLEL, pool } = await import("./pool.js");
    const links = [...new Map(prLinksOf(item.relations).map(link => [JSON.stringify(link), link])).values()];
    const ids = links.map(link => link.id);
    const prs = await pool(links, ADO_PARALLEL, async (link) => {
      const client = link.projectId ? s.c.forProject(link.projectId) : s.c;
      const pr = await client.get<import("./ado.js").PullRequest>(`git/pullrequests/${link.id}`).catch(() => undefined);
      if (pr?.pullRequestId !== link.id || !pr.status) return undefined;
      if (link.repoId && pr.repository?.id && link.repoId.toLowerCase() !== pr.repository.id.toLowerCase()) return undefined;
      const projectId = pr.repository?.project?.id;
      if (link.projectId && projectId && link.projectId.toLowerCase() !== projectId.toLowerCase()) return undefined;
      return pr;
    });
    const i = prs.findIndex((p) => p?.status === "active" || p?.status === "completed");
    // a linked pull request that could not be read is not "no pull request": it may be the open one
    const unread = ids.filter((_, k) => !prs[k]);
    if (i < 0 && unread.length) facts.push(`could not read the linked pull request${unread.length > 1 ? "s" : ""} ${unread.map((n) => `!${n}`).join(", ")} of story ${id} (another project, no access or no network): whether one is open was not checked`);
    else if (i < 0) missing.push(`no open pull request linked to story ${id} -> dpek pr create`);
    else if (st.total && !missing.length) return { by: `PR !${ids[i]} ${prs[i]!.status === "active" ? "open" : "completed"} and ${st.proven}/${st.total} criteria proven`, missing, facts };
  } catch (e) {
    facts.push(`could not read ${reading} from Azure DevOps (${String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200)}): ${unchecked}; solve that, then run dpek goal check --id ${id} again`);
  }
  return { missing, facts };
}

/** A criterion that names `goal check` itself ("goal check confirms it is complete") can never pass before the check does. */
export const isSelfReferential = (criterion: string): boolean => /\bgoal[\s-]+check\b/i.test(criterion);

/** The command that records criterion `n` of goal `id` as passed. */
export const recordCommand = (id: GoalId, n: number): string => `dpek goal criterion --id ${id} --n ${n} --result pass --evidence "<run link, test name or query with its outcome>"`;

/**
 * `goal check`: every criterion of the goal with its state and, for one that is not passed, what is missing and the command.
 * @example criterionLines(7, [{ text: "pushed", result: "pass", evidence: "abc123" }, { text: "PR made" }])
 * // ["1. [pass] pushed -> abc123", "2. [open] PR made", "   missing: no result recorded; when it is proven: dpek goal criterion --id 7 --n 2 --result pass --evidence \"...\""]
 */
export function criterionLines(id: GoalId, criteria: GoalCriterion[]): string[] {
  return criteria.flatMap((c, i) => {
    const head = `${i + 1}. [${c.result ?? "open"}] ${c.text}${c.result === "pass" && c.evidence ? ` -> ${c.evidence}` : ""}${c.result === "fail" && c.reason ? ` (${c.reason})` : ""}`;
    if (c.result === "pass") return [head];
    return [head, `   missing: ${c.result === "fail" ? "it failed; fix it, then" : "no result recorded; when it is proven"}: ${recordCommand(id, i + 1)}`];
  });
}

// Suppress an invented delivery step only for an explicit, standalone exclusion. A separate PR request still counts.
const EXCLUDE_PR = /\b(?:geen|zonder|no|without) (?:een |a )?(?:pr|pull[ -]request)(?: (?:aanmaken|te maken|aan te maken|maken|yet))?(?=\s*(?:$|[.,;!]))/gi;
const NO_PUSH = /\b(?:alleen lokaal|local only|locally only|(?:niet|zonder|geen|no|without|don't|do not) (?:te )?push(?:en|ing)?)\b/i;

/** What to run for a thing `taskCheck` misses (one command), when there is one. */
export function missingHint(m: string, goal = ""): string {
  if (NO_PUSH.test(goal)) return "";
  if (/commit\(s\) not pushed$/.test(m)) return " -> dpek commit --push";
  if (/uncommitted changes$/.test(m)) return ' -> dpek commit --type <type> --subject "<what changed>" --push';
  if (/^no open pull request for this branch$/.test(m)) return " -> dpek pr create";
  return "";
}

/**
 * A free task's goal, from what can be seen here: its own criteria (all passed), the branch pushed (no commit only here), a PR
 * open when the goal asks for one. What cannot be checked is a fact in the answer, never an error and never a pause.
 * A story goal with criteria of its own is checked the same way.
 */
export async function taskCheck(ctx: Ctx, g: Goal): Promise<{ reached: boolean; missing: string[]; facts: string[]; pushed: boolean }> {
  const missing: string[] = [];
  const facts: string[] = [];
  const crit = g.criteria ?? [];
  const open = crit.map((c, i) => ({ c, n: i + 1 })).filter((x) => x.c.result !== "pass");
  for (const x of open) missing.push(`criterion ${x.n} ${x.c.result === "fail" ? "failed" : "not proven"}: ${x.c.text}`);
  const set = setFolderOf(ctx.cwd);
  const meta = set && readSetFile(set, { requireAllRepos: true })?.top;
  if (set && !meta) return { reached: false, missing: [...missing, `could not read the repository set at ${set}`], facts, pushed: false };
  const repos = meta ? meta.repos.map((r) => r.path) : gitCommonDir(ctx.cwd) ? [ctx.cwd] : [];
  let pushed = repos.length > 0;
  const { isInside, tryGit } = await import("./gitx.js");
  const prRepos = repos.length > 1 ? repos.filter((r) => isInside(ctx.cwd, r)) : repos;
  let branch: string | undefined;
  for (const [i, r] of repos.entries()) {
    if (meta && !existsSync(join(r, ".git"))) {
      pushed = false;
      missing.push(`${r}: repository missing from this set`);
      continue;
    }
    // one git status per repository gives the branch, how far it is ahead of its upstream and the uncommitted changes (it was
    // three or four processes per repository, on every goal check)
    const st = tryGit(r, ["status", "--porcelain=v2", "--branch"]);
    const lines = st.out.split("\n");
    const head = lines.find((l) => l.startsWith("# branch.head "))?.slice(14).trim() ?? "";
    const expected = meta && repoBranch(meta, meta.repos[i]).replace(/^refs\/heads\//, "");
    if (expected && head !== expected) {
      pushed = false;
      missing.push(`${r}: expected branch ${expected}, found ${head || "unknown"}`);
      continue;
    }
    if (st.ok && head && head !== "(detached)" && prRepos.length === 1 && prRepos[0] === r) branch = head;
    const ab = lines.find((l) => l.startsWith("# branch.ab "));
    // the upstream, else origin/<the branch> (a branch pushed without -u)
    let ahead = ab ? { ok: true, out: String(Number(/\+(\d+)/.exec(ab)?.[1] ?? 0)) } : { ok: false, out: "" };
    if (!ahead.ok && head && head !== "(detached)") ahead = tryGit(r, ["rev-list", "--count", `origin/${head}..HEAD`]);
    if (!st.ok || !ahead.ok) {
      pushed = false;
      missing.push(`${r}: ${st.ok ? "could not verify the branch on origin" : "could not read git status"}`);
    }
    else if (Number(ahead.out) > 0) missing.push(`${r}: ${ahead.out} commit(s) not pushed`);
    if (lines.some((l) => l && !l.startsWith("#"))) missing.push(`${r}: uncommitted changes`);
  }
  if (NO_PUSH.test(g.text) && missing.length)
    facts.push("No automatic push advice for a local goal. Once the requested scope is verified, close it explicitly with dpek goal done.");
  if (/\b(pr|pull request|pull-request)\b/i.test(g.text.replace(EXCLUDE_PR, ""))) {
    try {
      if (!branch) throw new DpekError("run the check in the repository of the PR on its source branch");
      const { repoClient, repoClientAt } = await import("./context.js");
      const { branchRef, findActivePr } = await import("./ado.js");
      const { client } = meta ? repoClientAt(ctx, prRepos[0]) : repoClient(ctx);
      const source = branchRef(branch);
      const pr = await findActivePr(client, branch, { verify: (p) => p.status === "active" && p.sourceRefName === source });
      if (!pr) missing.push("no open pull request for this branch");
    } catch (e) {
      missing.push("the required pull request could not be verified");
      facts.push(`could not check the pull request (${String((e as Error).message).split("\n")[0].slice(0, 80)})`);
    }
  }
  if (!crit.length) facts.push("the goal has no criteria of its own: when it is done, run dpek goal done");
  return { reached: crit.length > 0 && !missing.length, missing, facts, pushed: pushed && !missing.some((m) => /not pushed/.test(m)) };
}
