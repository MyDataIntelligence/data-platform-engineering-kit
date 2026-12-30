import { presentation } from "../lib/personalOutput.js";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { resume } from "../lib/resume.js";
import { formatStatus, getStatus, setFoldersLine } from "../lib/status.js";
import { customSetPath, findSet, type SetInfo } from "../lib/setInfo.js";
import { isInside } from "../lib/gitx.js";
import { DpekError } from "../lib/errors.js";
import { otherChatsLine, otherChatsOnBranch } from "../lib/otherChats.js";
import { weeklyOn, weeklyTick } from "../lib/insightsWeekly.js";
import { idleChatsLine } from "../lib/idleChats.js";

export function statusArgs(argv: string[]) {
  const flags = parse(argv, { json: { type: "boolean" }, resume: { type: "boolean" }, delivery: { type: "boolean" } }).values;
  if (flags.resume && flags.delivery) throw new DpekError("--resume reads the local journal only. Use --delivery separately for live branch and PR status");
  return flags;
}

function localStatus(ctx: Ctx, json?: boolean) {
  const { text, target, ...data } = resume(ctx, json || ctx.poll ? undefined : presentation(ctx, "status"));
  return { text, target, data };
}

/** Reuse the local journal for each checkout, without an online follow-up or a write. */
export function resumeSet(ctx: Ctx, json: boolean, dirs: { name: string; dir: string }[], set?: SetInfo, story?: number): void {
  const repos = dirs.map(({ name: repo, dir }, i) => {
    const path = set && customSetPath(set.folder, set.repos[i]) ? dir : undefined;
    try {
      const { text, target, data } = localStatus({ ...ctx, cwd: dir, allRepos: {} }, json);
      if (!json) ctx.out(`${repo}${path ? ` (${path})` : ""}\n${text}`);
      return { repo, path, failed: false, resume: { ...data, target } };
    } catch (e) {
      const error = (e as Error).message;
      if (!json) ctx.out(`${repo}: ${error}`);
      return { repo, path, failed: true, error };
    }
  });
  const notes = set && set.total !== dirs.length ? [`Missing ${set.total - dirs.length} checkout(s). Check dpek worktree list.`] : [];
  if (json) ctx.out(JSON.stringify({ command: "status", mode: "resume", story, repos, notes }));
  else for (const note of notes) ctx.out(note);
  const failed = repos.filter(r => r.failed).map(r => r.repo);
  if (failed.length || notes.length)
    throw new DpekError(`local resume incomplete${failed.length ? ` for ${failed.join(", ")}` : ""}. Check the per-repository results.`);
}

/** dpek status [--json]: where this branch stands and the next step. --resume: the same from the local journal, without network (after a compaction or in a new chat). */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const v = statusArgs(argv);
  if (v.delivery) return (await import("../lib/delivery.js")).showDelivery(ctx, !!v.json, [{ name: "checkout", dir: ctx.cwd }]);
  if (v.resume) {
    const { text, data } = localStatus(ctx, v.json);
    ctx.out(v.json ? JSON.stringify(data) : text);
    return;
  }
  // the folder of a set (not a repository itself): name its repositories and their folders, the agent works in those
  const set = findSet(ctx.cwd);
  if (set && !set.repos.some((r) => isInside(ctx.cwd, r.path))) {
    const paths = Object.fromEntries(set.repos.map((r) => [r.name, r.path]));
    if (v.json) return void ctx.out(JSON.stringify({ set: { folder: set.folder, story: set.story, branch: set.branch, group: set.group, repos: set.repos } }));
    if (!set.repos.length) throw new DpekError(`the set in ${set.folder} has no repository folder left: dpek worktree repair`);
    ctx.out(`Set folder ${set.folder}: ${set.story ? `story-${set.story}` : (set.group ?? set.branch)}, ${set.repos.length} repository(ies) on ${set.branch}`);
    ctx.out(setFoldersLine(paths));
    ctx.out(`Status per repository: dpek status --all-repos (run in one of them), or cd <folder> && dpek status`);
    return;
  }
  let s: Awaited<ReturnType<typeof getStatus>>;
  try {
    s = await getStatus(ctx, { reviewTodos: true });
  } catch (e) {
    // outside a repository (the start of many chats) is a fact, not a failure: no error, no "same answer" count
    if (!/not a git repository/i.test((e as Error).message)) throw e;
    const next = "dpek repos local";
    ctx.out(v.json ? JSON.stringify({ repository: null, folder: ctx.cwd, next }) : `no repository here (${ctx.cwd}): fine for a question; for work in a repository go to its clone (${next} lists them) or name it`);
    return weeklyReportLine(v.json, ctx);
  }
  // another chat on this branch (another copy of the repository, or another chat here): one line, from the plugin's status files
  const others = otherChatsOnBranch(ctx.env, ctx.cwd, (ctx.now ?? Date.now)());
  // branches whose pull request is completed go by themselves: at most once a day per repository, only when signed in;
  // not for --json, which the editor's bar polls in the background (its process budget, and no deletes nobody reads about)
  const cleaned = s.signedIn && !v.json ? await (await import("../lib/branchCleanup.js")).autoBranchCleanup(ctx) : "";
  ctx.out(v.json ? JSON.stringify(others.length ? { ...s, otherChats: others } : s) : presentation(ctx, "status").summary(formatStatus(s).split("\n")));
  if (cleaned) ctx.out(cleaned);
  // fixes of merged pull requests to the team list and the wiki: only when one waits, at most once an hour
  if (s.signedIn && !v.json) for (const l of await (await import("../lib/errorsWiki.js")).maybePublish(ctx)) ctx.out(l);
  if (!v.json && others.length) ctx.out(otherChatsLine(ctx.env, ctx.cwd, (ctx.now ?? Date.now)()));
  // idle chats dpek closed: one line while it is fresh (one small file read)
  const idle = v.json ? "" : idleChatsLine(ctx.env, (ctx.now ?? Date.now)());
  if (idle) ctx.out(idle);
  // the agent's first line in the team's language (it does not read team.yaml)
  const hint = v.json ? undefined : (await import("../lib/language.js")).approachHint(ctx.cwd);
  if (hint) ctx.out(hint);
  weeklyReportLine(v.json, ctx);
}

/** The weekly report of dpek insights, only when the user turned it on: one line while a report waits to be opened. */
function weeklyReportLine(json: boolean | undefined, ctx: Ctx): void {
  const report = !json && weeklyOn(ctx.env) ? weeklyTick(ctx) : undefined;
  if (report) ctx.out(report);
}
