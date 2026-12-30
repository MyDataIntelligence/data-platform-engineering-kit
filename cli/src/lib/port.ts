import { spawnSync } from "./proc.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdoClient } from "./ado.js";
import { repoClient, repoClientAt, type Ctx } from "./context.js";
import { changedFiles, checkSourceLinks, ownBranchOnOrigin, ownMessages, parseSources, resolveSources, squashedPr, type Source } from "./cherryPick.js";
import { crossRepoConfig, mapPaths, parsePathMap, resolveRepo, slug, storyPrs, type PathMapping, type RepoHandle } from "./crossRepo.js";
import { DpekError } from "./errors.js";
import { fetchBranch, git, gitRaw, withTempWorktree } from "./git.js";
import { gitErrorLine } from "./gitError.js";
import { NOT_PORTED } from "./prNoise.js";
import { branchPr, checkPrText, notMade, type BranchPr } from "./prOpen.js";
import { loadTeam, readUtf8, teamTargetFor, type TeamConfig } from "./team.js";
import { prefixFor } from "./branchPrefix.js";
import { fallbackTarget } from "./target.js";
import { sonarBeforePublish } from "./sonar.js";

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

// ---- patch rewriting ---------------------------------------------------------

export interface FilePatch {
  path: string;
  text: string;
}

const fromLatin1 = (s: string) => Buffer.from(s, "latin1").toString("utf8");
const toLatin1 = (s: string) => Buffer.from(s, "utf8").toString("latin1");

/** Split a `git diff --no-renames` into per-file chunks (text is byte-exact in latin1). */
export function splitPatch(raw: string): FilePatch[] {
  const out: FilePatch[] = [];
  const starts: number[] = [];
  const re = /^diff --git /gm;
  for (let m = re.exec(raw); m; m = re.exec(raw)) starts.push(m.index);
  starts.forEach((s, i) => {
    const text = raw.slice(s, starts[i + 1] ?? raw.length);
    const head = text.slice(0, text.indexOf("\n")).slice("diff --git ".length);
    const path = fromLatin1(head.slice(2, 2 + (head.length - 5) / 2));
    out.push({ path, text });
  });
  return out;
}

/** Rewrite the paths in the header lines of one file chunk. */
export function rewritePatch(p: FilePatch, to: string): string {
  const lines = p.text.split("\n");
  const a = toLatin1(p.path);
  const b = toLatin1(to);
  let inHeader = true;
  return lines
    .map((l) => {
      if (!inHeader) return l;
      if (l.startsWith("@@") || l.startsWith("GIT binary patch") || l.startsWith("Binary files")) {
        inHeader = false;
        return l;
      }
      if (l === `diff --git a/${a} b/${a}`) return `diff --git a/${b} b/${b}`;
      // git ends this line with a TAB when the path holds a space, so `git apply` knows where the name stops
      const m = /^(--- a|\+\+\+ b)\/(.*?)\t?$/.exec(l);
      if (m && m[2] === a) return `${m[1]}/${b}${b.includes(" ") ? "\t" : ""}`;
      return l;
    })
    .join("\n");
}

function rawDiff(root: string, sha: string): string {
  const parent = git(root, ["rev-parse", "--verify", "--quiet", `${sha}^1`], { allowFail: true }).trim() || EMPTY_TREE;
  const r = spawnSync("git", ["-c", "core.quotepath=false", "diff", "--binary", "--full-index", "--no-renames", "--no-ext-diff", parent, sha], {
    cwd: root,
    encoding: "latin1",
    maxBuffer: 512 * 1024 * 1024,
  });
  if (r.status !== 0) throw new DpekError(`git diff of ${sha.slice(0, 7)} failed: ${gitErrorLine(r.stderr || "")}`);
  return r.stdout;
}

// ---- port --------------------------------------------------------------------

export interface PortOpts {
  fromRepo: string;
  from: string;
  toRepo: string;
  toBranch?: string;
  pathMaps?: string[];
  map?: string;
  strict?: boolean;
  pr?: boolean;
  bodyFile?: string;
  json?: boolean;
}

export interface PortResult {
  result: "ok" | "conflict" | "already-applied" | "nothing-to-port" | "failed" | "refused";
  detail: string;
  branch?: string;
  target: string;
  files: { from: string; to: string }[];
  unmapped: string[];
  pr?: BranchPr;
}

export function resolveMaps(team: TeamConfig, o: Pick<PortOpts, "pathMaps" | "map">): PathMapping[] {
  const maps: PathMapping[] = [];
  if (o.map) {
    const named = crossRepoConfig(team).pathMaps?.[o.map];
    if (!named?.length) throw new DpekError(`path map '${o.map}' is not in team.yaml (crossRepo.pathMaps)`);
    maps.push(...named);
  }
  for (const s of o.pathMaps ?? []) maps.push(parsePathMap(s));
  return maps;
}

/** `feature/<label>-from-<repo>`; a hotfix source keeps hotfix/. Never port/: only the team's prefixes (branches.allowedPrefixes). */
export const portBranchName = (label: string, fromRepo: string, team?: TeamConfig, source?: string) => `${prefixFor(team, source)}${slug(label)}-from-${slug(fromRepo)}`;

/** Story sources become the story's merged PRs of repository A (a story may span several repositories). */
async function expandStories(base: AdoClient, repoA: string, sources: Source[]): Promise<Source[]> {
  const out: Source[] = [];
  for (const s of sources) {
    if (s.kind !== "story") {
      out.push(s);
      continue;
    }
    const prs = (await storyPrs(base, s.id)).filter((p) => p.repository?.name?.toLowerCase() === repoA.toLowerCase());
    if (!prs.length) throw new DpekError(`story ${s.id} has no linked pull requests in ${repoA}`);
    out.push(...prs.map((p) => ({ kind: "pr" as const, id: p.pullRequestId })));
  }
  return out;
}

export async function port(ctx: Ctx, o: PortOpts): Promise<PortResult> {
  const { root, client } = repoClient(ctx);
  const team = loadTeam(root);
  const maps = resolveMaps(team, o);
  // the author's text is checked before anything is ported or pushed: a refused text is not fixed by running again
  if (o.pr && o.bodyFile) checkPrText(team, undefined, readUtf8(o.bodyFile), "--body-file");
  const input = parseSources(o.from);
  const a = resolveRepo(ctx, team, o.fromRepo);
  let b: RepoHandle | undefined;
  try {
    if (input.some((s) => s.kind === "pr" && s.ref)) {
      // The selected clone supplies Git objects, and the selected API client supplies the PR.
      checkSourceLinks(a.client, input);
      checkSourceLinks(repoClientAt(ctx, a.root).client, input);
    }
    b = resolveRepo(ctx, team, o.toRepo);
    if (a.root === b.root) throw new DpekError("--from-repo and --to-repo are the same repository; use dpek cherry-pick for branches");
    const sources = await expandStories(client, a.name, input);
    const src = await resolveSources(a.client, a.root, sources);
    if (!src.commits.length) throw new DpekError("nothing to port: the source has no commits");
    const label = src.label;
    // --to-branch, else team.yaml (the branches.targets rule for the port branch, then defaultTarget), else the default branch
    const target = o.toBranch ?? teamTargetFor(team, b.name, portBranchName(label, a.name, team, src.sourceBranch)) ?? fallbackTarget(b.root);
    const res = await portInto(ctx, a, b, team, src.commits, label, target, maps, o, src.sourceBranch);
    if (res.result === "ok" && o.pr) {
      const prIds = sources.filter((s): s is { kind: "pr"; id: number } => s.kind === "pr").map((s) => s.id);
      try {
        res.pr = await portPr(ctx, a, b, team, { label, target, branch: res.branch!, commits: src.commits, story: src.story, prIds, bodyFile: o.bodyFile, unmapped: res.unmapped, files: res.files.map((f) => f.to) });
      } catch (e) {
        return { ...res, result: "failed", detail: `branch ${res.branch} pushed to ${b.name}, pull request not made: ${notMade(e, "rerun the same command", "--body-file")}` };
      }
    }
    return res;
  } finally {
    a.release();
    b?.release();
  }
}

async function portInto(
  ctx: Ctx,
  a: RepoHandle,
  b: RepoHandle,
  team: TeamConfig,
  commits: { sha: string; subject: string }[],
  label: string,
  target: string,
  maps: PathMapping[],
  o: PortOpts,
  source?: string,
): Promise<PortResult> {
  const res: PortResult = { result: "ok", detail: "", target, files: [], unmapped: [] };
  const done = (r: Partial<PortResult>): PortResult => ({ ...res, ...r });
  if (!fetchBranch(b.root, target)) return done({ result: "failed", detail: `branch '${target}' not found on origin of ${b.name}` });
  const branch = portBranchName(label, a.name, team, source);
  const unmapped = new Set<string>();
  const outcome = await withTempWorktree(b.root, `origin/${target}`, async (wt): Promise<PortResult> => {
    const head = () => git(wt, ["rev-parse", "HEAD"]);
    const start = head();
    const tmp = mkdtempSync(join(tmpdir(), "dpek-port-"));
    let n = 0;
    /** Applies every commit's mapped diff on HEAD; one that is there already is skipped, also one `held` says was resolved by hand there. */
    const applyAll = (held: (sha: string) => boolean): { stop?: PortResult; conflict?: { sha: string; where: string }; files: { from: string; to: string }[]; skipped: number } => {
      const files: { from: string; to: string }[] = [];
      let skipped = 0;
      for (const c of commits) {
        const chunks = splitPatch(rawDiff(a.root, c.sha));
        const m = mapPaths(chunks.map((x) => x.path), maps);
        m.unmapped.forEach((f) => unmapped.add(f));
        if (!m.mapped.length) continue;
        const to = new Map(m.mapped.map((x) => [x.from, x.to]));
        const patch = chunks.filter((x) => to.has(x.path)).map((x) => rewritePatch(x, to.get(x.path)!)).join("");
        const file = join(tmp, `${n++}.patch`);
        writeFileSync(file, patch.endsWith("\n") ? patch : `${patch}\n`, "latin1");
        if (gitRaw(wt, ["apply", "--check", "--reverse", file]).status === 0) {
          skipped++;
          continue;
        }
        const r = gitRaw(wt, ["apply", "--index", "--whitespace=nowarn", file]);
        if (r.status !== 0) {
          // a file the target does not have under the mapped path: the map to check, not a conflict
          const missing = [...new Set([...r.stderr.matchAll(/^error: (.+?): (?:does not exist in index|No such file or directory)\r?$/gm)].map((x) => x[1]))];
          if (missing.length) return { stop: { ...res, result: "failed", detail: `${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} not in ${b.name} (origin/${target}): check --path-map; nothing pushed`, unmapped: [...unmapped] }, files, skipped };
          if (held(c.sha)) {
            skipped++;
            continue;
          }
          const bad = [...new Set([...r.stderr.matchAll(/^error: (?:patch failed: )?(.+?)(?::\d+|: [^\n]*)$/gm)].map((x) => x[1]))];
          return { conflict: { sha: c.sha, where: bad.length ? bad.join(", ") : m.mapped.map((x) => x.to).join(", ") }, files, skipped };
        }
        files.push(...m.mapped.map((x) => ({ from: x.from, to: x.to })));
        const msg = `${c.subject || `Port ${label}`}\n\nPorted from ${a.name} ${c.sha.slice(0, 12)} (${label}).`;
        const cr = gitRaw(wt, ["commit", "-q", "-m", msg]);
        if (cr.status !== 0) return { stop: { ...res, result: "failed", detail: `commit failed: ${gitErrorLine(cr.stderr)}`, unmapped: [...unmapped] }, files, skipped };
      }
      return { files, skipped };
    };
    const conflict = (c: { sha: string; where: string }, how: string): PortResult => ({ ...res, result: "conflict", detail: `conflict in ${c.where} (${c.sha.slice(0, 7)}); nothing pushed; ${how}`, unmapped: [...unmapped] });
    const check = () => sonarBeforePublish(ctx, { root: wt, branch, target });
    const push = async (): Promise<string | undefined> => {
      await check();
      const r = gitRaw(wt, ["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`]);
      return r.status === 0 ? undefined : `push of '${branch}' failed: ${gitErrorLine(r.stderr)}`;
    };
    try {
      const first = applyAll(() => false);
      if (first.stop) return first.stop;
      const un = [...unmapped];
      if (!first.conflict) {
        if (o.strict && un.length) return { ...res, result: "refused", detail: `${un.length} file(s) are outside the path mapping and --strict is set`, unmapped: un };
        // what the target holds already is done, whatever an earlier run left on origin (a port branch merged by squash)
        if (head() === start) {
          const detail = first.skipped ? "target already contains these changes" : "no file of the source is inside the path mapping";
          return { ...res, result: first.skipped ? "already-applied" : "nothing-to-port", detail, unmapped: un };
        }
      }
      if (!ownBranchOnOrigin(b.root, branch, target)) {
        if (first.conflict) return conflict(first.conflict, `resolve it by hand on a branch ${branch} from origin/${target} of ${b.name}, push it, then rerun the same command: it reuses that branch`);
        const bad = await push();
        return bad ? { ...res, result: "failed", detail: bad, unmapped: un } : { ...res, result: "ok", branch, detail: `pushed ${branch} to ${b.name}`, files: first.files, unmapped: un };
      }
      // the branch an earlier run pushed, or the one resolved by hand: the ports go on top of it, what it holds is skipped
      const merged = await squashedPr(b.client, b.root, branch, target);
      if (merged) return { ...res, result: "failed", branch, detail: `branch ${branch} on origin of ${b.name} was merged in PR !${merged} already (squash or rebase): a new pull request from it would bring its old commits again; nothing pushed; delete it on origin and rerun the same command`, unmapped: un };
      git(wt, ["checkout", "-q", "--detach", `origin/${branch}`]);
      const tip = head();
      let own: string | undefined;
      const onto = applyAll((sha) => sha === first.conflict?.sha || (own ??= ownMessages(b.root, branch, target)).includes(`Ported from ${a.name} ${sha.slice(0, 12)}`));
      if (onto.stop) return onto.stop;
      if (onto.conflict) return conflict(onto.conflict, `branch ${branch} is on origin of ${b.name} already and this commit does not apply to it; resolve it there by hand, push it, then rerun the same command`);
      if (o.strict && unmapped.size) return { ...res, result: "refused", detail: `${unmapped.size} file(s) are outside the path mapping and --strict is set`, unmapped: [...unmapped] };
      const added = Number(git(wt, ["rev-list", "--count", `${tip}..HEAD`]));
      if (!added && o.pr) await check();
      if (added) {
        // a fast-forward: the commits of the branch stay, the ones it lacked (a source with a new commit) follow them
        const bad = await push();
        if (bad) return { ...res, result: "failed", detail: bad, unmapped: [...unmapped] };
      }
      const files = changedFiles(wt, `origin/${target}...HEAD`).map((f) => ({ from: f, to: f }));
      return { ...res, result: "ok", branch, detail: `branch ${branch} already on origin of ${b.name}, ${added ? `${added} commit(s) added` : "reused"}`, files, unmapped: [...unmapped] };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
  return outcome;
}

/** The pull request in repository B through the PR engine (prOpen.ts): its open one when a run before made it, else a new one. */
async function portPr(
  ctx: Ctx,
  a: RepoHandle,
  b: RepoHandle,
  team: TeamConfig,
  i: { label: string; target: string; branch: string; commits: { sha: string; subject: string }[]; story?: number; prIds: number[]; bodyFile?: string; unmapped: string[]; files: string[] },
): Promise<BranchPr> {
  const linked = i.prIds.map((id) => `- [${a.name} !${id}](${a.client.prUrl(id)})`).join("\n") || undefined;
  return branchPr({
    ctx,
    client: b.client,
    root: b.root,
    team,
    branch: i.branch,
    target: i.target,
    commits: i.commits,
    files: i.files,
    stories: i.story ? [i.story] : [],
    title: `Port ${i.label} from ${a.name}: ${i.commits[0].subject}`.slice(0, 200),
    body: i.bodyFile ? readUtf8(i.bodyFile) : undefined,
    extra: i.unmapped.length ? `${NOT_PORTED} ${i.unmapped.join(", ")}` : undefined,
    linked,
  });
}

export function formatPort(r: PortResult, from: string, to: string): string[] {
  const lines = [`port ${from} -> ${to}/${r.target}: ${r.result}  ${r.detail}${r.pr ? `  PR !${r.pr.id} ${r.pr.url}${r.pr.reused ? " (already open)" : ""}` : ""}`];
  for (const n of r.pr?.notes ?? []) lines.push(`  ${n}`);
  for (const f of r.files.slice(0, 50)) lines.push(`  ${f.from === f.to ? f.to : `${f.from} -> ${f.to}`}`);
  if (r.unmapped.length) {
    lines.push(`not ported (outside the path mapping, ${r.unmapped.length}):`);
    for (const f of r.unmapped) lines.push(`  ${f}`);
  }
  return lines;
}
