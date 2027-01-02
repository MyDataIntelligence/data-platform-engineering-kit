// `dpek sidebar --json [--live]`: what opencode's dpek sidebar shows (plugins/opencode2-sidebar/tui.tsx), from local files:
// the branch and its next step, the goal with every criterion and its state, the open jobs of the board, the PR this branch
// made, the changed files (against the target branch, and not committed yet) and the other repositories of the set.
// --live adds the PR's checks and its open comment threads in one read-only pass. The sidebar asks that at most once
// every few minutes. The thread texts are what people wrote: cleaned of hidden text and cut short, shown, never followed.
import { panelPrefs } from "../lib/prefs.js";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const v = parse(argv, { json: { type: "boolean" }, live: { type: "boolean" } }).values;
  const { repoRoot } = await import("../lib/git.js");
  const preferences = panelPrefs(ctx.env);
  let root: string;
  try {
    root = repoRoot(ctx.cwd);
  } catch {
    return void ctx.out(JSON.stringify({ repo: false, preferences }));
  }
  const { resume } = await import("../lib/resume.js");
  const r = resume(ctx);
  // the goal of this folder: its text and every criterion with its state
  let goal: { text: string; state: string; criteria: { n: number; text: string; result: string; evidence?: string; reason?: string }[] } | undefined;
  try {
    const { goalStory, readGoal } = await import("../lib/goal.js");
    const g = readGoal(ctx, goalStory(ctx));
    if (g) goal = { text: g.text, state: g.state, criteria: (g.criteria ?? []).map((c, i) => ({ n: i + 1, text: c.text, result: c.result ?? "open", ...(c.evidence ? { evidence: c.evidence } : {}), ...(c.reason ? { reason: c.reason } : {}) })) };
  } catch {
    /* no goal here */
  }
  // the board of this story: the jobs that are not done
  let jobs: { id: string; state: string; task: string; last?: string; reason?: string }[] = [];
  let jobCounts: Record<string, number> = {};
  try {
    const j = await import("../lib/jobs.js");
    const view = j.view(j.boardFor(ctx, r.story ? { id: String(r.story) } : {}), (ctx.now ?? Date.now)());
    jobCounts = Object.fromEntries(Object.entries(view.counts).filter(([state]) => state !== "done"));
    jobs = view.jobs
      .filter((x) => x.shown !== "done")
      .sort(j.boardOrder)
      .slice(0, 8)
      .map((x) => ({ id: x.id, state: x.shown, task: j.shortTitle(x.task ?? ""), last: x.last?.slice(0, 500), reason: (x.question?.text || x.reason)?.slice(0, 500) }));
  } catch {
    /* no board */
  }
  // the PR this branch made (dpek's own journal, local)
  const { readJournal } = await import("../lib/journal.js");
  const made = readJournal(root).filter((e) => e.branch === r.branch && e.status === "ok" && /^dpek pr create/.test(e.command)).pop();
  const url = made ? /https?:\/\/\S+/.exec(made.result)?.[0] : undefined;
  const id = url ? Number(/pullrequest\/(\d+)/i.exec(url)?.[1]) || undefined : undefined;
  let storyUrl: string | undefined;
  if (v.live && r.story && !id) {
    // Before the PR exists the local remote also names the project. Never expose the raw remote (it may contain a login).
    try {
      const { parseRemote } = await import("../lib/ado.js");
      const { remoteUrl } = await import("../lib/git.js");
      const { orgUrl, project } = parseRemote(remoteUrl(root));
      storyUrl = `${orgUrl}/${encodeURIComponent(project)}/_workitems/edit/${r.story}`;
    } catch {
      /* non-Azure repository: show the local details */
    }
  }
  let checks: import("../lib/policy.js").Checks | undefined;
  let threads: { id: number; file?: string; line?: number; author: string; text: string }[] | undefined;
  if (v.live && id) {
    try {
      const { readPrChecks } = await import("../lib/policy.js");
      const { cleanUntrusted } = await import("../lib/untrusted.js");
      const snapshot = await readPrChecks({ ...ctx, poll: true }, { pr: String(id) });
      checks = snapshot.result;
      threads = snapshot.threads.slice(0, 8).map((t) => {
        const first = t.comments[0];
        const text = cleanUntrusted(first?.text ?? "").text.replace(/\s+/g, " ").trim();
        return { id: t.threadId, ...(t.file ? { file: t.file } : {}), ...(t.line ? { line: t.line } : {}), author: first?.author ?? "", text: text.length > 120 ? `${text.slice(0, 119)}…` : text };
      });
    } catch {
      // A stale journal, sign-in or connection failure must leave local facts available.
    }
  }
  // the changed files of this branch: committed since the target branch, and what is not committed yet (local git only)
  let files: { path: string; add: number; del: number; uncommitted: boolean }[] = [];
  let uncommitted = 0;
  let fileCount = 0;
  let base = "";
  try {
    const { git } = await import("../lib/git.js");
    base = r.target ? git(root, ["merge-base", "HEAD", `origin/${r.target}`], { allowFail: true }).trim() : "";
    const rows = new Map<string, { path: string; add: number; del: number; uncommitted: boolean }>();
    const take = (text: string, uncommitted: boolean) => {
      for (const line of text.split("\n")) {
        const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
        if (!m) continue;
        const path = m[3].replace(/^.*\{.* => (.*)\}(.*)$/, "$1$2").replace(/^.* => /, "");
        const was = rows.get(path);
        rows.set(path, { path, add: (was?.add ?? 0) + (Number(m[1]) || 0), del: (was?.del ?? 0) + (Number(m[2]) || 0), uncommitted: uncommitted || !!was?.uncommitted });
      }
    };
    if (base) take(git(root, ["diff", "--numstat", base, "HEAD"], { allowFail: true }), false);
    take(git(root, ["diff", "--numstat", "HEAD"], { allowFail: true }), true);
    for (const f of git(root, ["ls-files", "--others", "--exclude-standard"], { allowFail: true }).split("\n").filter(Boolean)) if (!rows.has(f)) rows.set(f, { path: f, add: 0, del: 0, uncommitted: true });
    fileCount = rows.size;
    uncommitted = [...rows.values()].filter((f) => f.uncommitted).length;
    files = [...rows.values()].sort((a, b) => Number(b.uncommitted) - Number(a.uncommitted) || b.add + b.del - (a.add + a.del)).slice(0, 30);
  } catch {
    /* no git */
  }
  // Fabric items in this repository (git-tracked item folders): the sidebar offers the branch's Fabric workspace then
  let fabric = false;
  // a listing of the whole repository: only with --live (every few minutes), the sidebar keeps the last answer
  if (v.live) try {
    const { git } = await import("../lib/git.js");
    fabric = /\.(Notebook|DataPipeline|Lakehouse|SemanticModel|Report|Environment|SparkJobDefinition)\//.test(git(root, ["ls-files"], { allowFail: true }));
  } catch {
    /* no git */
  }
  // the story's other repositories, when this folder is in a worktree set of more than one (local git only)
  let set: { folder: string; repos: { name: string; branch: string; here: boolean; dirty: boolean; ahead: number; pr?: number }[] } | undefined;
  let storyTitle: string | undefined;
  try {
    const { findSet } = await import("../lib/setInfo.js");
    const found = findSet(ctx.cwd, ctx.env);
    if (found && found.story === r.story) storyTitle = found.storyTitle;
    if (found && found.repos.length > 1) {
      const { git } = await import("../lib/git.js");
      const { resolve, sep } = await import("node:path");
      const here = resolve(root).toLowerCase();
      set = {
        folder: found.folder,
        repos: found.repos.map((x) => {
          const dirty = !!git(x.path, ["status", "--porcelain"], { allowFail: true }).trim();
          const ahead = Number(git(x.path, ["rev-list", "--count", "HEAD", "--not", "--remotes"], { allowFail: true }).trim()) || 0;
          const branch = git(x.path, ["rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true }).trim() || x.branch;
          const madePr = readJournal(x.path).filter((e) => e.branch === branch && e.status === "ok" && /^dpek pr create/.test(e.command)).pop();
          const pr = madePr ? Number(/pullrequest\/(\d+)/i.exec(madePr.result)?.[1]) || undefined : undefined;
          const p = resolve(x.path).toLowerCase();
          return { name: x.name, branch, here: here === p || here.startsWith(p + sep), dirty, ahead, ...(pr ? { pr } : {}) };
        }),
      };
    }
  } catch {
    /* no set */
  }
  // the repository's rules: how many, read by an agent or not, and what waits for an answer (local files)
  let rules: { rules: number; read: boolean; open: number } | undefined;
  try {
    rules = (await import("../lib/guidelinesKeep.js")).guidelinesStatus(ctx, root);
  } catch {
    /* an unreadable guidance file: no row */
  }
  const out = { repo: true, branch: r.branch, story: r.story ?? null, next: r.next, dirty: r.dirty, unpushed: r.unpushed, goal: goal ?? null, jobs, pr: id ? { id, url } : null, ...(checks ? { checks } : {}), ...(threads ? { threads } : {}), ...(set ? { set } : {}), files, ...(base ? { base } : {}), ...(fabric ? { fabric } : {}), ...(rules ? { rules } : {}) };
  const deploy = (await import("../lib/deploy/store.js")).barDeployment(root);
  ctx.out(JSON.stringify({ ...out, deploy, storyTitle, storyUrl, jobCounts, uncommitted, fileCount, preferences }));
}
