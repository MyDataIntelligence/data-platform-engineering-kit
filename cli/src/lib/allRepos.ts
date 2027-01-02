import { resolve } from "node:path";
import type { CommandFn } from "../router.js";
import type { Ctx } from "./context.js";
import { CRITERIA_NOT_PROVEN_EXIT, DpekError, PrChoiceRequired } from "./errors.js";
import { branchRef, type PullRequest } from "./ado.js";
import { currentBranch, freshRefSha, repoRoot, workItemFromBranch } from "./git.js";
import { ARTIFACT_EXCLUDES, isInside, mustGit, tryGit, type RepoState } from "./gitx.js";
import { linkPrs } from "./crossRepoOps.js";
import { resolveRepoDirs } from "./repos.js";
import { appendJournal, tellingLine } from "./journal.js";
import { parallelRepos, perRepository } from "./parallel.js";
import { INCOMPLETE_BUILDS } from "./pipeline.js";
import { customSetPath, findSet, reposWithBranch, type SetInfo } from "./setInfo.js";
import { getStatus, setFoldersLine, type Status } from "./status.js";
import { isProtected, loadTeam, teamOrStop } from "./team.js";
import { targetHere } from "./baseBranch.js";
import { trace } from "./trace.js";

/** `--all-repos` is understood by these commands only (`search --all-repos` means something else). */
export function wantsAllRepos(name: string, args: string[]): boolean {
  if (!args.includes("--all-repos")) return false;
  const sub = args.find((a) => !a.startsWith("--"));
  if (name === "commit") return !args.includes("--preview");
  if (name === "status") return true;
  if (name === "pr") return sub === "create" || sub === "update";
  if (name === "pipeline") return sub === "follow";
  return false;
}

/** The repositories to work on: the set when there is one, else the repositories of team.yaml that are checked out next to this one on the same branch. */
export function repoDirsFor(ctx: Ctx): { dirs: { name: string; dir: string }[]; set?: SetInfo; story?: number } {
  const set = findSet(ctx.cwd);
  // a repository on its own branch (not the set's) is named with it in the table; git in its worktree uses its own branch
  if (set) return { dirs: set.repos.map((r) => ({ name: r.branch !== set.branch ? `${r.name} (${r.branch})` : r.name, dir: r.path })), set, story: set.story || undefined };
  const root = repoRoot(ctx.cwd);
  const team = loadTeam(root);
  const branch = currentBranch(root);
  const names = (team.repositories ?? []).map((r) => r.name).filter((n): n is string => !!n);
  const found = names.length ? resolveRepoDirs(names, root, team).filter((d) => tryGit(d.dir, ["rev-parse", "--abbrev-ref", "HEAD"]).out === branch) : [];
  if (found.length < 2) {
    throw new DpekError("--all-repos works inside a worktree set (dpek worktree create --story N --repos a,b) or when the repositories of team.yaml are checked out next to each other on the same branch");
  }
  return { dirs: found, story: workItemFromBranch(branch) ?? undefined };
}

interface Row {
  repo: string;
  changed: string;
  pushed: string;
  pr: string;
  pipeline: string;
  result: string;
  failed: boolean;
  /** Only blocked PRs need a user choice. Never retry completed repositories as a group. */
  exitCode?: typeof CRITERIA_NOT_PROVEN_EXIT;
  status?: Status;
  local?: Pick<RepoState, "branch" | "changed" | "dirty" | "unpushed">;
  prId?: number;
  uncertainCreate?: boolean;
  pushSkipped?: SkippedPush;
  /** Everything the command said in this repository, and the whole error when it failed (the table shows one short line). */
  said: string[];
  error?: string;
}

interface SkippedPush {
  state: "ahead" | "diverged" | "behind" | "same" | "noTrackingRef" | "noOrigin" | "unknown";
  ahead?: number;
  behind?: number;
  localOnly?: number;
  retry?: string;
  message: string;
}

/** A skipped push can be explained from cached Git refs, without contacting origin or changing upstream. */
function skippedPush(dir: string, local?: RepoState): SkippedPush {
  try {
    const branch = local?.branch ?? currentBranch(dir);
    if (!tryGit(dir, ["remote", "get-url", "origin"]).ok)
      return { state: "noOrigin", message: "push not attempted: no origin configured; verify the intended remote first" };
    const ref = `refs/remotes/origin/${branch}`;
    // The configured upstream can differ from the branch we would push to.
    const tracking = local?.tracking;
    let counts = tracking?.ref === `origin/${branch}` ? tracking : undefined;
    if (!counts) {
      const relation = tryGit(dir, ["rev-list", "--left-right", "--count", `${ref}...HEAD`]);
      const match = relation.ok && /^(\d+)\s+(\d+)$/.exec(relation.out.trim());
      if (match) counts = { ref, behind: Number(match[1]), ahead: Number(match[2]) };
    }
    const retry = (): string | undefined => {
      try {
        return isProtected(teamOrStop(dir, "not pushed"), branch, dir) ? undefined : "dpek commit --push";
      } catch {
        return undefined;
      }
    };
    const explain = (info: Omit<SkippedPush, "message">, detail: string, command?: string): SkippedPush => ({
      ...info, ...(command ? { retry: command } : {}),
      message: `push not attempted: ${detail}${command ? `; if publishing is intended, run in this repository only: ${command}` : ""}`,
    });
    if (counts) {
      const { behind, ahead } = counts;
      if (behind && ahead) return explain({ state: "diverged", ahead, behind }, `local branch is ${ahead} ahead and ${behind} behind cached origin; inspect and reconcile before pushing`);
      if (ahead) return explain({ state: "ahead", ahead, behind }, `${ahead} commit(s) ahead of cached origin`, retry());
      return explain({ state: behind ? "behind" : "same", ahead, behind }, behind ? `${behind} commit(s) behind cached origin` : "branch matches cached origin");
    }
    if (!tryGit(dir, ["show-ref", "--verify", "--quiet", ref]).ok) {
      const local = tryGit(dir, ["rev-list", "--count", "HEAD", "--not", "--remotes=origin"]);
      const localOnly = local.ok && /^\d+$/.test(local.out.trim()) ? Number(local.out.trim()) : undefined;
      return explain({ state: "noTrackingRef", ...(localOnly !== undefined ? { localOnly } : {}) },
        `no local tracking ref for origin/${branch}${localOnly ? `; ${localOnly} commit(s) absent from local origin refs` : ""}, remote state unknown`,
        localOnly ? retry() : undefined);
    }
  } catch {
    /* The original skip remains successful even if local Git facts are unavailable. */
  }
  return { state: "unknown", message: "push not attempted: local origin comparison unavailable; inspect the branch first" };
}

const changedFiles = (dir: string): number => mustGit(dir, ["status", "--porcelain", "--", ".", ...ARTIFACT_EXCLUDES]).split("\n").filter(Boolean).length;

function aheadOfTarget(dir: string, ctx: Ctx, flag?: string): number {
  // the target pr create will use (baseBranch.ts), so a repository is never skipped against another branch
  const target = targetHere(ctx, dir, { flag }).target.replace(/^refs\/heads\//, "");
  const result = tryGit(dir, ["rev-list", "--count", `refs/remotes/origin/${target}..HEAD`]);
  if (!result.ok || !/^\d+$/.test(result.out.trim()))
    throw new DpekError(`cannot confirm commits ahead of target ${target} in ${dir}. Fetch the target and check the branch before publishing.`);
  return Number(result.out);
}

/** A clean checkout with an unused body can also be the result of a failed earlier publication. */
function skippedPrIssue(ctx: Ctx, branch: string | undefined, pr: PullRequest | undefined, target?: string): string | undefined {
  try {
    if (pr) {
      if (!branch || pr.sourceRefName !== branchRef(branch)) return "the active PR does not confirm the source branch";
      if (target && pr.targetRefName !== branchRef(target)) return "the active PR does not confirm the requested target";
      const sha = pr.lastMergeSourceCommit?.commitId;
      if (!sha || sha !== freshRefSha(ctx.cwd, "HEAD")) return "the active PR does not confirm the current HEAD";
      return;
    }
    // Unknown or missing refs must not be interpreted as a zero commit count.
    const base = targetHere(ctx, ctx.cwd, { flag: target, branch }).target.replace(/^refs\/heads\//, "");
    if (tryGit(ctx.cwd, ["merge-base", "--is-ancestor", "HEAD", `refs/remotes/origin/${base}`]).ok) return;
  } catch {
    // Preserve the results of other repositories if local branch detection fails.
  }
  return "no active PR confirmed and HEAD not verified on the target";
}

function table(rows: Row[], withNext: boolean): string[] {
  const head = ["repo", "changed", "pushed", "PR", "pipeline", withNext ? "next step" : "result"];
  const body = rows.map((r) => [r.repo, r.changed, r.pushed, r.pr, r.pipeline, r.result]);
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (c: string[]) => c.map((x, i) => x.padEnd(w[i])).join("  ").trimEnd();
  return [line(head), line(w.map((n) => "-".repeat(n))), ...body.map(line)];
}

function rowOf(name: string, dir: string, s: Status | undefined, local: RepoState | undefined, result: string, failed: boolean, said: string[], error?: string): Row {
  // the count of the status read just before; only without one git is asked again
  const n = s?.changed ?? local?.changed ?? (() => {
    try {
      return changedFiles(dir);
    } catch {
      return 0;
    }
  })();
  return {
    repo: name,
    changed: n ? `${n} file(s)` : "no",
    pushed: s?.unpushed ? `${s.unpushed} ahead` : local?.tracking?.ref === `origin/${s?.branch}` ? (local.tracking.behind ? `${local.tracking.behind} behind` : "tracked") : "?",
    pr: s?.pr ? `!${s.pr.id} ${s.pr.status}${s.pr.draft ? " (draft)" : ""}` : s?.activePrIds ? "ambiguous" : s?.signedIn && s.reachable !== false && !s.warnings.some(w => w.startsWith("pull request:")) ? "none" : "?",
    pipeline: s && !s.activePrIds ? s.checks : "?",
    result,
    failed,
    status: s,
    local: !s && local ? { branch: local.branch, changed: local.changed, dirty: local.dirty, unpushed: local.unpushed } : undefined,
    said,
    error,
  };
}

/** Run one command in every repository of the set and print one table: skips repositories without changes, continues after an error. */
export async function runAllRepos(name: string, args: string[], ctx: Ctx, registry: Record<string, CommandFn>): Promise<void> {
  if (name === "commit" && args.some(a => a === "--only" || a.startsWith("--only=")))
    throw new DpekError("--only selects files in a single repository. Omit --all-repos.");
  let rest = args.filter((a) => a !== "--all-repos");
  const sub = name === "pr" || name === "pipeline" ? rest.find((x) => !x.startsWith("--")) : undefined;
  const creating = name === "pr" && sub === "create";
  if ((name === "commit" || creating) && args.some((a) => a === "--body-file" || a.startsWith("--body-file=")))
    throw new DpekError("use --body-file per repository so each pull request gets its own evidence, or --body-dir <folder> with one <repository>.md per changed repo");
  if (name === "pr" && sub === "update")
    (await import("../commands/pr.js")).validateSetPrUpdate(rest.slice(1));
  // IDs are scoped to a project or organization. Following an explicit PR can also refresh its description.
  if (name === "pipeline" && rest.some(a => /^--(?:pr|run)(?:=|$)/.test(a)))
    throw new DpekError("--all-repos cannot select one --pr or --run. Use dpek pipeline follow in the intended repository, or omit the selector to check each repository's own branch.");
  const { dirs, set, story } = repoDirsFor(ctx);
  if (name === "status") {
    const { statusArgs, resumeSet } = await import("../commands/status.js");
    const flags = statusArgs(rest);
    if (flags.delivery) return (await import("./delivery.js")).showDelivery(ctx, !!flags.json, dirs, set, story);
    if (flags.resume) return resumeSet(ctx, !!flags.json, dirs, set, story);
  }
  const hasBodies = (name === "commit" || creating) && rest.some((arg) => arg === "--body-dir" || arg.startsWith("--body-dir="));
  if (hasBodies && set && set.total !== dirs.length) throw new DpekError("--body-dir requires all checkouts of the worktree set to be present");
  const bodies = hasBodies ? await import("./setPrBodies.js") : undefined;
  const parsed = bodies?.takeBodyDir(rest, creating ? "create" : "commit");
  if (parsed) rest = parsed.rest;
  let target: string | undefined;
  if (creating) {
    const { parseCreateArgs } = await import("../commands/pr.js");
    target = parseCreateArgs(rest.slice(1)).target as string | undefined;
  } else if (parsed) {
    const { parseCommitArgs } = await import("../commands/commit.js");
    target = parseCommitArgs(rest).values.target;
  }
  let inputs: ReturnType<typeof import("./setPrBodies.js").setPrBodies> | undefined;
  if (bodies && parsed) {
    const repos = dirs.map((d, i) => ({ dir: d.dir, name: set?.repos[i].name ?? d.name }));
    inputs = bodies.setPrBodies(resolve(ctx.cwd, parsed.dir), repos, creating ? (dir) => aheadOfTarget(dir, ctx, target) : changedFiles);
  }
  const json = rest.includes("--json");
  const commitPr = name === "commit" && rest.includes("--pr");
  if ((creating || (name === "commit" && (commitPr || rest.includes("--push")))) && !trace.dryRun) {
    const { pushCandidate, required, targetInfo } = await import("./deploy/push.js");
    const options = creating ? (await import("../commands/pr.js")).parseCreateArgs(rest.slice(1)) :
      (await import("../commands/commit.js")).parseCommitArgs(rest).values;
    const targets = [];
    for (const d of dirs) {
      if (inputs ? !inputs.bodies.has(d.dir) : creating ? aheadOfTarget(d.dir, ctx, target) === 0 : changedFiles(d.dir) === 0) continue;
      const planned = commitPr ? await (await import("./commit.js")).plannedFeature(d.dir, options.subject as string | undefined) : undefined;
      const t = pushCandidate(d.dir, planned);
      if (t) targets.push(targetInfo(t));
    }
    if (options.deploy === "cancel") {
      ctx.out(json ? JSON.stringify({ cancelled: true, pushed: false, targets }) : "Cancelled. No repositories changed.");
      return;
    }
    if (targets.length && (!["online", "local"].includes(String(options.deploy)) ||
        (options.deploy === "local" && targets.some(t => options["confirm-workspace"] !== t.workspace))))
      required(ctx, json, targets);
  }
  // pipeline follow prints its verdict last; the router reads its lines from the end too
  const said = (lines: string[]) => (name === "pipeline" && sub === "follow" ? [...lines].reverse() : lines);
  // the repositories at the same time (at most parallelRepos; worktrees of one clone one after the other); the table keeps their order
  const rows: Row[] = await perRepository(dirs, (d) => d.dir, parallelRepos(ctx.env), async (d) => {
    const lines: string[] = [];
    const body = inputs?.bodies.get(d.dir);
    const child: Ctx = { ...ctx, cwd: d.dir, allRepos: body ? { body } : {}, out: (l) => lines.push(l), err: (l) => lines.push(l) };
    let result = "";
    let failed = false;
    let choice = false;
    let error: string | undefined;
    let skipped = false;
    try {
      if (name === "status") {
        result = "";
      } else if (name === "commit" && (inputs ? !body : changedFiles(d.dir) === 0)) {
        skipped = true;
        result = "skipped: nothing to commit";
      } else if (creating && (inputs ? !body : aheadOfTarget(d.dir, ctx, target) === 0)) {
        skipped = true;
        result = "skipped: no commits ahead of the target";
      } else {
        await registry[name](body ? [...rest, "--body-file", body.file] : rest, child);
        // the line a single-repository run journals (the commit line, not a note printed before it)
        result = tellingLine(name, said(lines)).trim() || "ok";
      }
    } catch (e) {
      failed = true;
      choice = e instanceof PrChoiceRequired;
      error = (e as Error).message;
      result = `failed: ${error.split("\n")[0]}`;
    }
    let status: Status | undefined;
    let local: RepoState | undefined;
    let active: PullRequest | undefined;
    try {
      status = await getStatus(child, {
        onLocal: git => { local = git; },
        onActive: pr => { active = pr; },
        // Skipped checkouts still need live branch, PR, build and review data. Only JSON shows their story.
        omitStoryDetails: !json && !failed && (skipped || (commitPr && !!child.allRepos?.createdPr)),
      });
    } catch (e) {
      // An unavailable follow-up status must never turn a completed write into a failed write.
      if (name === "status" && local) {
        // A non-Azure checkout can still report local state. A remote URL can contain credentials.
        result = "local Git only, full status unavailable";
      } else if (name === "status") {
        failed = true;
        error = (e as Error).message;
        result = `failed: ${error.split("\n")[0]}`;
      }
    }
    // A previous attempt can leave a local commit and a clean tree after a
    // failed push. Never push it implicitly or imply that its PR was created.
    const unused = inputs?.unused.get(d.dir);
    if (unused && !failed) {
      const issue = status?.activePrIds
        ? `multiple active PRs (${status.activePrIds.map((id) => `!${id}`).join(", ")}) share its branch`
        : skippedPrIssue(child, local?.branch, active, target);
      if (issue) {
        failed = true;
        result = "skipped: publication not confirmed";
        const advice = status?.activePrIds
          ? "Pick the intended PR and inspect it with dpek pr checks --pr <id>."
          : `Check HEAD, the remote branch and the PR. If publication is still needed, run dpek ${creating ? "pr create" : "commit --pr"} in this repository only with the original options and --body-file pointing to ${unused}, without --all-repos or --body-dir.`;
        error = `${unused} was not used because ${issue}. ${advice}`;
      }
    }
    const pushSkipped = skipped && name === "commit" && rest.includes("--push") && !commitPr ? skippedPush(d.dir, local) : undefined;
    if (pushSkipped) result = `skipped: push not attempted (${pushSkipped.state})`;
    const row = rowOf(d.name, d.dir, status, local, name === "status" && status ? status.next : result.slice(0, 110), failed, lines, error);
    if (choice) row.exitCode = CRITERIA_NOT_PROVEN_EXIT;
    if (pushSkipped) {
      row.pushed = "not attempted";
      row.pushSkipped = pushSkipped;
    }
    row.prId = child.allRepos?.prId;
    row.uncertainCreate = child.allRepos?.uncertainCreate;
    // every repository keeps its own journal line, made as the router makes it for one repository
    if (name !== "status") appendJournal(d.dir, name, rest, !failed, lines.some((l) => l.trim()) ? said(lines) : [result || (status?.next ?? "")], failed ? (error ?? result) : "", (ctx.now ?? Date.now)());
    return row;
  });
  const notes: string[] = [];
  const report = (line: string) => {
    if (json) notes.push(line);
    else ctx.out(line);
  };
  const reportUnverified = (row: Row) => {
    if (row.status?.warnings.includes(`pipeline: ${INCOMPLETE_BUILDS}`)) ctx.out(`${row.repo}: ${INCOMPLETE_BUILDS}`);
  };
  // one repository: what the command itself says, in full (hook digest, choices, notes), no table
  if (!json && rows.length === 1 && name !== "status") {
    for (const l of rows[0].said) ctx.out(l);
    if (rows[0].error && rows[0].exitCode === CRITERIA_NOT_PROVEN_EXIT) throw new PrChoiceRequired(rows[0].error);
    if (rows[0].error) throw new DpekError(rows[0].error);
    if (!rows[0].said.length) ctx.out(`${rows[0].repo}: ${rows[0].pushSkipped?.message ?? rows[0].result}`);
    reportUnverified(rows[0]);
    return;
  }
  if (!json) {
    const short = (x: string) => (/^skipped|^failed/.test(x) ? x : x.replace(/ on \S+ and pushed/, " and pushed").split(": ")[0]).slice(0, 60);
    ctx.out(`${name}${sub ? ` ${sub}` : ""} --all-repos${set ? ` (set story-${set.story})` : ""}: ${rows.map((r) => `${r.repo} ${short(r.result) || "done"}`).join("; ")}`);
    for (const l of table(rows, name === "status")) ctx.out(l);
    if (name === "status" && set) {
      const custom = set.repos.filter(r => customSetPath(set.folder, r));
      if (custom.length) ctx.out(setFoldersLine(Object.fromEntries(custom.map(r => [r.name, r.path]))));
    }
    // under the table in full: each failure (which check, its lines, the choices, the file with the whole output) and the notes
    // about switched-off tests and about a branch cut from another branch than its target, which a short table cell would cut off
    for (const r of rows) {
      reportUnverified(r);
      for (const n of r.said.filter((l) => /^note: (Sonar:|.*(switch tests off|was cut from))/.test(l))) ctx.out(`${r.repo}: ${n}`);
      if (r.error) ctx.out([`${r.repo}:`, ...r.error.split("\n").map((l) => `  ${l}`)].join("\n"));
    }
  }
  for (const r of rows) if (r.pushSkipped) report(`${r.repo}: ${r.pushSkipped.message}`);
  // A story lookup can include the PR of a failed repository, even if its own status read failed.
  // Stop the whole cross-link step. Never derive write targets from the command's display text.
  const bad = rows.filter((r) => r.failed);
  const uncertain = rows.some((r) => r.uncertainCreate);
  const link = !trace.dryRun && !rest.includes("--dry-run") && !uncertain && !bad.length;
  if ((commitPr || creating) && (uncertain || bad.length))
    report(`PRs not cross-linked: ${uncertain ? "a PR create response was uncertain" : "a repository failed"}. Check the PRs before linking them.`);
  // dpek commit --pr in several repositories: the PRs list each other, and one line holds every link
  if (commitPr) {
    const made = rows.map((r, i) => ({ dir: dirs[i].dir, id: r.prId ?? 0 })).filter((x) => Number.isSafeInteger(x.id) && x.id > 0);
    if (link && made.length > 1) {
      try {
        const { linkPrsInDirs } = await import("./crossRepoOps.js");
        report(`PRs (linked to each other): ${(await linkPrsInDirs(ctx, made)).join("; ")}`);
      } catch (e) {
        report(`PRs not linked to each other: ${(e as Error).message.split("\n")[0]}`);
      }
    }
    for (const r of rows) {
      const last = [...r.said].reverse().find((l) => /^PR !\d+ /.test(l));
      if (last) report(`${r.repo}: ${last}`);
    }
  }
  if (link && name === "pr" && sub === "create" && story) {
    if (rows.filter((r) => r.status?.pr).length > 1) {
      try {
        const r = await linkPrs({ ...ctx, cwd: dirs[0].dir }, { story });
        report(`PRs cross-linked: ${r.results.filter((x) => !x.error).map((x) => `${x.repo} !${x.pr}`).join(", ")}`);
        const notLinked = r.results.filter((x) => x.error);
        if (notLinked.length) report(`PRs not cross-linked: ${notLinked.map((x) => `${x.repo} !${x.pr} (${x.error!.split("\n")[0]})`).join(", ")}`);
        // a repository with a PR that is not in the list: said, never left out in silence
        const missing = rows.filter((x) => x.status?.pr && !r.results.some((y) => y.repo === x.repo || y.pr === x.status!.pr!.id)).map((x) => `${x.repo} !${x.status!.pr!.id}`);
        if (missing.length) report(`not cross-linked (no link to story ${story} found): ${missing.join(", ")}; link it with dpek story link --id ${story}`);
      } catch (e) {
        report(`PRs not cross-linked: ${(e as Error).message}`);
      }
    }
  }
  if (json) ctx.out(JSON.stringify({ command: sub ? `${name} ${sub}` : name, story, repos: rows, notes }));
  if (bad.length && bad.every(r => r.exitCode === CRITERIA_NOT_PROVEN_EXIT))
    throw new PrChoiceRequired(`PR choice needed in ${bad.map(r => r.repo).join(", ")}. See the options above. After the user chooses, continue only in those repositories.`);
  if (bad.length) throw new DpekError(`${name}${sub ? ` ${sub}` : ""} failed in ${bad.map((r) => r.repo).join(", ")} (the other repositories were done; details per repository above: ${bad.map((r) => `${r.repo}: ${r.result}`).join("; ")})`);
}

/** A line for the end of a single-repository commit or pr create inside a worktree set: the other repositories are not forgotten. */
export function setHint(ctx: Pick<Ctx, "cwd" | "allRepos">, kind: "commit" | "pr create"): string {
  if (ctx.allRepos) return "";
  const cwd = ctx.cwd;
  const set = findSet(cwd);
  if (!set || set.repos.length < 2) return "";
  const others = set.repos.filter((r) => !isInside(cwd, r.path));
  const busy = kind === "commit" ? others.filter((r) => { try { return changedFiles(r.path) > 0; } catch { return false; } }) : others;
  if (!busy.length) return "";
  return kind === "commit"
    ? `note: set story-${set.story}: ${busy.map((r) => r.name).join(", ")} also ha${busy.length > 1 ? "ve" : "s"} uncommitted changes; dpek commit --all-repos does every repository at once`
    : `note: set story-${set.story} also has ${busy.map((r) => r.name).join(", ")}; dpek pr create --all-repos does every repository with commits and cross-links the PRs`;
}
