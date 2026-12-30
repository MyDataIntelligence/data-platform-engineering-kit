import { branchRef, getWorkItemPrIds, shortBranch, type AdoClient, type PullRequest } from "./ado.js";
import { repoClient, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { fetchBranch, git, gitRaw, withTempWorktree } from "./git.js";
import { gitErrorLine } from "./gitError.js";
import { getRequestedPr, parsePrRef, prIdIn } from "./prRef.js";
import { branchPr, checkPrText, notMade, type BranchPr } from "./prOpen.js";
import { isProtected, loadTeam, protectedWhy, readUtf8, type TeamConfig } from "./team.js";
import { prefixFor } from "./branchPrefix.js";
import { sonarBeforePublish } from "./sonar.js";

export type Source = { kind: "pr"; id: number; ref?: string } | { kind: "story"; id: number } | { kind: "commit"; sha: string };

/**
 * `--from` items, comma separated: `42` / `pr:42` / a pullrequest URL = PR; `story:7` / `AB#7` / a _workitems URL = story;
 * a hex string with 7-40 characters = commit. Plain digits up to 6 characters are always a PR number.
 */
export function parseSources(from: string): Source[] {
  const out: Source[] = [];
  for (const raw of from.split(",").map((s) => s.trim()).filter(Boolean)) {
    let m: RegExpExecArray | null;
    if (/pullrequest\//i.test(raw)) out.push({ kind: "pr", id: parsePrRef(raw), ref: raw });
    else if ((m = /^(?:pr:|!)(\d+)$/i.exec(raw))) out.push({ kind: "pr", id: parsePrRef(m[1]) });
    else if ((m = /_workitems\/edit\/(\d+)/i.exec(raw)) || (m = /^(?:story:|AB#)(\d+)$/i.exec(raw))) out.push({ kind: "story", id: Number(m[1]) });
    else if (/^\d{1,6}$/.test(raw)) out.push({ kind: "pr", id: parsePrRef(raw) });
    else if (/^[0-9a-f]{7,40}$/i.test(raw)) out.push({ kind: "commit", sha: raw.toLowerCase() });
    else throw new DpekError(`--from '${raw}' is not a PR, story or commit (use 42, pr:42, story:7 or a commit sha)`);
  }
  if (!out.length) throw new DpekError("--from is empty");
  return out;
}

/** Validate all full links before any source is read or fetched. */
export function checkSourceLinks(client: AdoClient, sources: Source[]): void {
  for (const source of sources) if (source.kind === "pr" && source.ref) prIdIn(client, source.ref);
}

export interface PickCommit {
  sha: string;
  mainline: boolean;
  subject: string;
}
export interface Resolved {
  label: string;
  commits: PickCommit[];
  /** the source branch of the (first) pull request: a new branch keeps its type (hotfix stays hotfix) */
  sourceBranch?: string;
  story?: number;
  note?: string;
}

function commitInfo(root: string, sha: string): PickCommit {
  const line = git(root, ["rev-list", "--parents", "--format=%s", "-n1", sha]).split("\n");
  const parents = (line[0] ?? "").trim().split(/\s+/).length - 2; // "commit <sha> <parents..>"
  return { sha, mainline: parents > 1, subject: line[1] ?? "" };
}

async function resolvePrCommits(client: AdoClient, root: string, id: number, seen?: { source?: string }): Promise<PickCommit[]> {
  const pr = (await getRequestedPr(client, id)) as PullRequest & { lastMergeCommit?: { commitId: string } };
  const tgt = shortBranch(pr.targetRefName);
  const src = shortBranch(pr.sourceRefName);
  if (seen && !seen.source) seen.source = src;
  fetchBranch(root, tgt);
  if (pr.status === "completed" && pr.lastMergeCommit?.commitId) {
    if (gitRaw(root, ["cat-file", "-e", pr.lastMergeCommit.commitId]).status !== 0) gitRaw(root, ["fetch", "--quiet", "origin", pr.lastMergeCommit.commitId]);
    return [commitInfo(root, pr.lastMergeCommit.commitId)];
  }
  if (!fetchBranch(root, src)) throw new DpekError(`PR !${id} is not completed and its source branch '${src}' is gone`);
  const base = git(root, ["merge-base", `origin/${tgt}`, `origin/${src}`]);
  const shas = git(root, ["rev-list", "--reverse", "--no-merges", `${base}..origin/${src}`]).split("\n").filter(Boolean);
  return shas.map((s) => commitInfo(root, s));
}

/** The story a commit message names with AB#<id>. */
export function storyFromText(text: string): number | undefined {
  const m = /AB#(\d{1,9})/i.exec(text);
  return m ? Number(m[1]) : undefined;
}

export async function resolveSources(client: AdoClient, root: string, sources: Source[]): Promise<Resolved> {
  const commits: PickCommit[] = [];
  const labels: string[] = [];
  let story: number | undefined;
  const from: { source?: string } = {};
  for (const s of sources) {
    if (s.kind === "pr") {
      labels.push(`pr${s.id}`);
      commits.push(...(await resolvePrCommits(client, root, s.id, from)));
    } else if (s.kind === "story") {
      labels.push(`story${s.id}`);
      story = s.id;
      const ids = await getWorkItemPrIds(client, s.id);
      if (!ids.length) throw new DpekError(`story ${s.id} has no linked pull requests`);
      for (const id of ids) commits.push(...(await resolvePrCommits(client, root, id, from)));
    } else {
      labels.push(s.sha.slice(0, 7));
      gitRaw(root, ["fetch", "--quiet", "origin"]);
      if (gitRaw(root, ["cat-file", "-e", `${s.sha}^{commit}`]).status !== 0) throw new DpekError(`commit ${s.sha} not found; fetch it first`);
      const info = commitInfo(root, git(root, ["rev-parse", s.sha]));
      commits.push(info);
      story ??= storyFromText(git(root, ["log", "-1", "--format=%B", info.sha], { allowFail: true }));
    }
  }
  // de-duplicate, keep order
  const seen = new Set<string>();
  const uniq = commits.filter((c) => !seen.has(c.sha) && !!seen.add(c.sha));
  return { label: labels.join("+").slice(0, 40), commits: uniq, story, ...(from.source ? { sourceBranch: from.source } : {}) };
}

export interface TargetResult {
  target: string;
  result: "ok" | "conflict" | "already-applied" | "failed" | "refused";
  detail: string;
  branch?: string;
  pr?: BranchPr;
}

/** `feature/<label>-to-<target>`; a hotfix source keeps hotfix/. Never cherry-pick/: only the team's prefixes (branches.allowedPrefixes). */
export const pickBranchName = (label: string, target: string, team?: TeamConfig, source?: string) => `${prefixFor(team, source)}${label}-to-${target.replace(/[^A-Za-z0-9._-]+/g, "-")}`;

export interface CherryOpts {
  from: string;
  to: string[];
  toGroup?: string;
  /** Open a PR per target (the default); false = only push the cherry-pick branch (--no-pr). */
  pr?: boolean;
  direct?: boolean;
  bodyFile?: string;
  summaryText?: string;
  json?: boolean;
}

export async function cherryPick(ctx: Ctx, o: CherryOpts): Promise<void> {
  const { root, client } = repoClient(ctx);
  const team = loadTeam(root);
  const targets = [...o.to];
  if (o.toGroup) {
    const g = team.cherryPick?.groups?.[o.toGroup];
    if (!g?.length) throw new DpekError(`cherry-pick group '${o.toGroup}' is not in team.yaml (cherryPick.groups)`);
    targets.push(...g);
  }
  const uniqTargets = [...new Set(targets)];
  if (!uniqTargets.length) throw new DpekError("pass --to <branch> (repeatable) or --to-group <name>");
  if (o.direct && o.pr) throw new DpekError("--direct and --pr exclude each other");
  if (o.direct && o.summaryText) throw new DpekError("--summary-text belongs to the PR; --direct opens none");
  // the author's text is checked before anything is picked or pushed: a refused text is not fixed by running again
  if (!o.direct && o.pr !== false) checkPrText(team, o.summaryText, o.bodyFile ? readUtf8(o.bodyFile) : undefined);

  const sources = parseSources(o.from);
  checkSourceLinks(client, sources);
  const src = await resolveSources(client, root, sources);
  if (!src.commits.length) throw new DpekError("nothing to cherry-pick: the source has no commits");

  const results: TargetResult[] = [];
  for (const t of uniqTargets) results.push(await pickOne(ctx, client, root, team, src, t, o));

  const failed = results.filter((r) => r.result === "conflict" || r.result === "failed" || r.result === "refused");
  if (o.json) {
    ctx.out(JSON.stringify({ source: src.label, commits: src.commits.map((c) => c.sha), results }));
  } else {
    ctx.out(`cherry-pick ${src.label} (${src.commits.length} commit${src.commits.length === 1 ? "" : "s"}) -> ${uniqTargets.length} target(s)`);
    const w = Math.max(...results.map((r) => r.target.length));
    for (const r of results) {
      ctx.out(`${r.target.padEnd(w)}  ${r.result.padEnd(15)}  ${r.detail}${r.pr ? `  PR !${r.pr.id} ${r.pr.url}${r.pr.reused ? " (already open)" : ""}` : ""}`);
      for (const n of r.pr?.notes ?? []) ctx.out(`${" ".repeat(w + 2)}${n}`);
    }
  }
  if (failed.length) throw new DpekError(`${failed.length} of ${results.length} target(s) need attention (${failed.map((f) => f.target).join(", ")})`);
}

/** The files a range changes (`a...b`: what b adds since it left a), read with -z so no name comes back quoted. */
export const changedFiles = (dir: string, range: string): string[] => gitRaw(dir, ["diff", "--name-only", "-z", range]).stdout.split("\0").filter(Boolean);

/** The messages of a branch's own commits on origin, those the target does not have: the -x markers of what was picked there. */
export const ownMessages = (root: string, branch: string, target: string): string => gitRaw(root, ["log", "--format=%B", `origin/${target}..origin/${branch}`]).stdout;

/** True when origin has the branch with commits of its own (open, resolved by hand, or merged by squash): not merely behind the target. */
export function ownBranchOnOrigin(root: string, branch: string, target: string): boolean {
  return fetchBranch(root, branch) && gitRaw(root, ["merge-base", "--is-ancestor", `origin/${branch}`, `origin/${target}`]).status !== 0;
}

/**
 * A completed pull request of the branch whose commits the target does not have (merged by squash or rebase): a new pull
 * request from that branch would bring them again. Undefined when the branch has an open one, or none of that kind.
 */
export async function squashedPr(client: AdoClient, root: string, branch: string, target: string): Promise<number | undefined> {
  const prs = await client.list<PullRequest>(`${client.repoPath()}/pullrequests`, {
    "searchCriteria.sourceRefName": branchRef(branch),
    "searchCriteria.targetRefName": branchRef(target),
    "searchCriteria.status": "all",
  });
  if (prs.some((p) => p.status === "active")) return undefined;
  const within = (sha: string, ref: string) => gitRaw(root, ["merge-base", "--is-ancestor", sha, ref]).status === 0;
  return prs.find((p) => {
    const tip = p.status === "completed" ? p.lastMergeSourceCommit?.commitId : undefined;
    return !!tip && within(tip, `origin/${branch}`) && !within(tip, `origin/${target}`);
  })?.pullRequestId;
}

/** Picks the commits one by one; a commit that conflicts but `held` says is on the branch already (resolved by hand) is skipped. */
function pickAll(wt: string, commits: PickCommit[], held: (c: PickCommit) => boolean = () => false): { conflict?: { sha: string; files: string[] }; failed?: string } {
  for (const c of commits) {
    const r = gitRaw(wt, ["cherry-pick", ...(c.mainline ? ["-m", "1"] : []), c.sha]);
    if (r.status === 0) continue;
    const files = gitRaw(wt, ["diff", "--name-only", "--diff-filter=U"]).stdout.split("\n").filter(Boolean);
    if (!files.length && /empty|nothing to commit/i.test(r.stdout + r.stderr)) {
      gitRaw(wt, ["cherry-pick", "--skip"]);
      continue;
    }
    gitRaw(wt, ["cherry-pick", "--abort"]);
    if (files.length && held(c)) continue;
    return files.length ? { conflict: { sha: c.sha, files } } : { failed: gitErrorLine(r.stderr) || "cherry-pick failed" };
  }
  return {};
}

/** The git commands that pick these commits by hand, -x so the rerun sees what is there; -m 1 holds for every commit of one call. */
function pickCommands(cs: PickCommit[]): string {
  const one = (xs: PickCommit[]) => `git cherry-pick -x ${xs[0].mainline ? "-m 1 " : ""}${xs.map((x) => x.sha.slice(0, 12)).join(" ")}`;
  return cs.every((x) => x.mainline === cs[0].mainline) ? one(cs) : cs.map((x) => one([x])).join("; ");
}

/** The pull request of a pushed branch; a call that fails says the branch is there and what makes the pull request. */
async function withPr(res: TargetResult, make: () => Promise<BranchPr>): Promise<TargetResult> {
  try {
    return { ...res, pr: await make() };
  } catch (e) {
    return { ...res, result: "failed", detail: `branch ${res.branch} pushed, pull request not made: ${notMade(e, "rerun the same command")}` };
  }
}

async function pickOne(ctx: Ctx, client: AdoClient, root: string, team: TeamConfig, src: Resolved, target: string, o: CherryOpts): Promise<TargetResult> {
  try {
    if (o.direct && isProtected(team, target, root)) return { target, result: "refused", detail: `'${target}' is protected; use --pr (${protectedWhy(team)})` };
    if (!fetchBranch(root, target)) return { target, result: "failed", detail: `branch '${target}' not found on origin` };
    const branch = pickBranchName(src.label, target, team, src.sourceBranch);
    const wantPr = !o.direct && o.pr !== false;
    // a detached worktree: no local branch is made, so nothing is left behind for the next run
    return await withTempWorktree(root, `origin/${target}`, async (wt): Promise<TargetResult> => {
      const head = () => git(wt, ["rev-parse", "HEAD"]);
      const start = head();
      const conflict = (c: { sha: string; files: string[] }, how: string): TargetResult => ({ target, result: "conflict", detail: `conflict in ${c.files.join(", ")} (${c.sha.slice(0, 7)}); nothing pushed; ${how}` });
      const check = () => sonarBeforePublish(ctx, { root: wt, team, branch, target });
      const push = async (dest: string): Promise<string | undefined> => {
        await check();
        const r = gitRaw(wt, ["push", "--quiet", "origin", `HEAD:refs/heads/${dest}`]);
        return r.status === 0 ? undefined : `push of '${dest}' failed: ${gitErrorLine(r.stderr)}`;
      };
      const finish = (res: TargetResult): Promise<TargetResult> | TargetResult =>
        wantPr ? withPr(res, () => pickPr(ctx, client, root, team, src, target, branch, changedFiles(wt, `origin/${target}...HEAD`), o)) : res;

      const first = pickAll(wt, src.commits);
      if (first.failed) return { target, result: "failed", detail: first.failed };
      // what the target holds already is done, whatever an earlier run left on origin (a pick branch merged by squash)
      if (!first.conflict && head() === start) return { target, result: "already-applied", detail: "target already contains these changes" };
      if (o.direct) {
        if (first.conflict) return conflict(first.conflict, `resolve it on ${target} by hand`);
        const bad = await push(target);
        return bad ? { target, result: "failed", detail: bad } : { target, result: "ok", branch: target, detail: `pushed to ${target}` };
      }
      if (!ownBranchOnOrigin(root, branch, target)) {
        const how = `resolve it by hand: git switch -c ${branch} origin/${target}; ${pickCommands(src.commits)} (fix the files, git add, git cherry-pick --continue); git push -u origin ${branch}; then rerun the same command: it makes the PR`;
        if (first.conflict) return conflict(first.conflict, how);
        const bad = await push(branch);
        return bad ? { target, result: "failed", detail: bad } : finish({ target, result: "ok", branch, detail: `pushed ${branch}` });
      }
      // the branch an earlier run pushed, or the one resolved by hand: the picks go on top of it, what it holds is skipped
      const merged = await squashedPr(client, root, branch, target);
      if (merged) return { target, result: "failed", branch, detail: `branch ${branch} on origin was merged in PR !${merged} already (squash or rebase): a new pull request from it would bring its old commits again; nothing pushed; delete it on origin (git push origin --delete ${branch}) and rerun the same command` };
      git(wt, ["checkout", "-q", "--detach", `origin/${branch}`]);
      const tip = head();
      let own: string | undefined;
      const held = (c: PickCommit) => c.sha === first.conflict?.sha || (own ??= ownMessages(root, branch, target)).includes(`cherry picked from commit ${c.sha}`);
      const onto = pickAll(wt, src.commits, held);
      if (onto.failed) return { target, result: "failed", detail: onto.failed };
      if (onto.conflict) {
        const rest = src.commits.slice(src.commits.findIndex((c) => c.sha === onto.conflict!.sha));
        return conflict(onto.conflict, `branch ${branch} is on origin already and this commit does not apply to it; resolve it there by hand: git switch ${branch}; ${pickCommands(rest)} (fix the files, git add, git cherry-pick --continue); git push; then rerun the same command`);
      }
      const added = Number(git(wt, ["rev-list", "--count", `${tip}..HEAD`]));
      if (!added && wantPr) await check();
      if (added) {
        // a fast-forward: the commits of the branch stay, the ones it lacked (a source with a new commit) follow them
        const bad = await push(branch);
        if (bad) return { target, result: "failed", detail: bad };
      }
      return finish({ target, result: "ok", branch, detail: `branch ${branch} already on origin, ${added ? `${added} commit(s) added` : "reused"}` });
    });
  } catch (e) {
    return { target, result: "failed", detail: (e as Error).message };
  }
}

/** The branch's pull request through the PR engine (prOpen.ts): its open one when a run before made it, else a new one. */
async function pickPr(ctx: Ctx, client: AdoClient, root: string, team: TeamConfig, src: Resolved, target: string, branch: string, files: string[], o: CherryOpts): Promise<BranchPr> {
  return branchPr({
    ctx,
    client,
    root,
    team,
    branch,
    target,
    commits: src.commits,
    files,
    stories: src.story ? [src.story] : [],
    title: `Cherry-pick ${src.label} to ${target}: ${src.commits[0].subject}`.slice(0, 200),
    summaryText: o.summaryText,
    body: o.bodyFile ? readUtf8(o.bodyFile) : undefined,
  });
}
