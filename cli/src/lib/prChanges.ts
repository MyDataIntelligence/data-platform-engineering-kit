import { repoClient, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { freshRefSha, git, gitRaw } from "./git.js";
import { resolvePr } from "./pr.js";
import { shortBranch, type AdoClient } from "./ado.js";
import { parallelOf } from "./pool.js";
import { isBranchPr, matchesPrRepository, prIdIn, readPrPair } from "./prRef.js";

export interface ChangesOpts {
  pr?: string;
  sinceIteration?: number;
  paths?: string[];
  page?: number;
  filesOnly?: boolean;
  tests?: boolean;
  json?: boolean;
}

interface Iteration {
  id: number;
  sourceRefCommit?: { commitId: string };
  targetRefCommit?: { commitId: string };
  commonRefCommit?: { commitId: string };
}

export const PAGE_LINES = 300;

interface FileChange {
  status: string;
  path: string;
  added: number;
  deleted: number;
}

const short = (s: string) => s.slice(0, 7);

/** Only show and look up well-formed branch names in local test advice. */
function testBranch(ref: string): string {
  if (typeof ref !== "string" || !ref.startsWith("refs/heads/")) return "";
  const name = shortBranch(ref);
  return !/[\p{C}\p{Z}~^:?*\\[]/u.test(name) && !name.startsWith("-") && !name.includes("@{") &&
    !name.includes("..") && !name.endsWith(".") &&
    name.split("/").every(p => p && !p.startsWith(".") && !p.endsWith(".lock")) ? name : "";
}

function has(root: string, sha: string): boolean {
  return gitRaw(root, ["cat-file", "-e", `${sha}^{commit}`]).status === 0;
}

async function readIterations(ctx: Ctx, client: AdoClient, root: string, o: ChangesOpts) {
  const list = (c: AdoClient, id: number) => c.list<Iteration>(`${c.repoPath()}/pullrequests/${id}/iterations`);
  if ((o.filesOnly || o.tests) && o.pr) {
    const id = prIdIn(client, o.pr);
    const [pr, iterations] = await readPrPair(client, parallelOf(ctx.env.DPEK_PARALLEL), c => resolvePr(ctx, c, root, o.pr), c => list(c, id));
    return { pr, iterations };
  }
  const pr = await resolvePr(ctx, client, root, o.pr);
  return { pr, iterations: await list(client, pr.pullRequestId) };
}

/** Diff of a pull request against its real target, without touching the user's checkout. */
export async function prChanges(ctx: Ctx, o: ChangesOpts): Promise<string> {
  if (o.tests && (o.filesOnly || o.sinceIteration !== undefined || o.page !== undefined || o.paths?.length))
    throw new DpekError("--tests cannot be combined with --files-only, --since-iteration, --page or --paths");
  if (o.tests && !o.pr?.trim()) throw new DpekError("--tests requires --pr <number|url>");
  if (o.filesOnly && (o.sinceIteration !== undefined || o.page !== undefined || o.paths?.length))
    throw new DpekError("--files-only cannot be combined with --since-iteration, --page or --paths");
  const { root, client } = repoClient(ctx);
  const { pr, iterations } = await readIterations(ctx, client, root, o);
  const id = pr.pullRequestId;
  if (o.tests && !matchesPrRepository(client, pr)) throw new DpekError("PR repository differs from the checkout");
  const its = iterations.sort((a, b) => a.id - b.id);
  const last = its[its.length - 1];
  const branch = o.tests ? testBranch : shortBranch;
  const src = branch(pr.sourceRefName);
  const tgt = branch(pr.targetRefName);

  if (o.filesOnly || o.tests) {
    if (!last) throw new DpekError(`PR !${id} has no iteration to list`);
    const { changesOf } = await import("./review.js");
    const files = await changesOf(client, id, last);
    // A previous merge source need not identify this iteration. Never label it as the tested commit.
    const { headCommit, validSha } = await import("./pipeline.js");
    const source = last.sourceRefCommit?.commitId;
    const merged = pr.lastMergeSourceCommit?.commitId;
    const head = validSha(source) ? source : null;
    const lastMergeSource = !head && validSha(merged) ? merged : undefined;
    // The branch can already be ahead of the iteration. Keep this live comparison separate.
    const sourceHead = o.tests && !head && src && tgt && src !== tgt &&
      isBranchPr(client, pr, `refs/heads/${src}`) && matchesPrRepository(client, pr, true)
      ? await headCommit(client, { source: pr.sourceRefName, pr }) : undefined;
    const checkout = freshRefSha(root, "HEAD") ?? null;
    if (o.tests) {
      const { suggestPrTests } = await import("./prTestSelection.js");
      return suggestPrTests(root, { id, source: src, target: tgt, iteration: last.id, head, lastMergeSource, sourceHead, checkout, files }, o.json);
    }
    if (o.json) return JSON.stringify({ id, source: src, target: tgt, iteration: last.id, head, lastMergeSource, checkout, files });
    return [
      `PR !${id} ${src} -> ${tgt}  (iteration ${last.id})`,
      `head ${head ?? "unknown"}${lastMergeSource ? "  last merge source " + lastMergeSource : ""}  checkout ${checkout ?? "unknown"}`,
      `${files.length} file(s) changed`,
      ...files.map(f => `${f.type} ${f.path}`),
    ].join("\n");
  }

  // Hidden refs under refs/dpek/: nothing visible in the user's branch list changes.
  const srcRef = `refs/dpek/pr/${id}/source`;
  const tgtRef = `refs/dpek/pr/${id}/target`;
  const gotSrc = gitRaw(root, ["fetch", "--quiet", "origin", `+refs/heads/${src}:${srcRef}`]).status === 0;
  const gotTgt = gitRaw(root, ["fetch", "--quiet", "origin", `+refs/heads/${tgt}:${tgtRef}`]).status === 0;

  const headSha = last?.sourceRefCommit?.commitId ?? pr.lastMergeSourceCommit?.commitId ?? (gotSrc ? git(root, ["rev-parse", srcRef]) : "");
  if (!headSha) throw new DpekError(`cannot determine the source commit of PR !${id}`);
  if (!has(root, headSha)) gitRaw(root, ["fetch", "--quiet", "origin", headSha]);
  if (!has(root, headSha)) throw new DpekError(`source commit ${short(headSha)} of PR !${id} is not available; fetch '${src}' first`);

  let base: string | undefined;
  let sinceNote = "";
  if (o.sinceIteration !== undefined) {
    const it = its.find((x) => x.id === o.sinceIteration);
    if (!it) throw new DpekError(`PR !${id} has no iteration ${o.sinceIteration} (it has 1..${last?.id ?? 0})`);
    base = it.sourceRefCommit?.commitId;
    if (base && !has(root, base)) gitRaw(root, ["fetch", "--quiet", "origin", base]);
    if (!base || !has(root, base)) throw new DpekError(`iteration ${o.sinceIteration} commit is no longer available (force push); use the full diff`);
    sinceNote = `, since iteration ${o.sinceIteration}`;
  } else {
    const common = last?.commonRefCommit?.commitId;
    const mb = gotTgt ? gitRaw(root, ["merge-base", tgtRef, headSha]).stdout.trim() : "";
    base = pr.status === "active" ? mb || common : common || mb;
    if (base && !has(root, base)) base = mb || undefined;
    if (!base) throw new DpekError(`cannot determine the merge base of '${src}' and '${tgt}'`);
  }

  const spec = (o.paths ?? []).filter(Boolean).map((p) => `:(glob)${p}`);
  const tail = spec.length ? ["--", ...spec] : [];
  const nameStatus = git(root, ["diff", "--no-color", "-M", "--name-status", base, headSha, ...tail]).split("\n").filter(Boolean);
  const numstat = git(root, ["diff", "--no-color", "-M", "--numstat", base, headSha, ...tail]).split("\n").filter(Boolean);
  const files: FileChange[] = nameStatus.map((l, i) => {
    const parts = l.split("\t");
    const [a, d] = (numstat[i] ?? "0\t0").split("\t");
    return { status: parts[0].charAt(0), path: parts.slice(1).join(" -> "), added: Number(a) || 0, deleted: Number(d) || 0 };
  });
  const added = files.reduce((n, f) => n + f.added, 0);
  const deleted = files.reduce((n, f) => n + f.deleted, 0);
  const diffLines = files.length ? git(root, ["diff", "--no-color", "-M", base, headSha, ...tail]).split("\n") : [];
  const pages = Math.max(1, Math.ceil(diffLines.length / PAGE_LINES));
  const page = o.page ?? 1;
  if (page < 1 || page > pages) throw new DpekError(`page ${page} does not exist; this diff has ${pages} page(s)`);
  const slice = diffLines.slice((page - 1) * PAGE_LINES, page * PAGE_LINES);

  const head = `PR !${id} ${src} -> ${tgt}  base ${short(base)}  head ${short(headSha)}  (iteration ${last?.id ?? "?"}${sinceNote})`;
  if (o.json) {
    return JSON.stringify({ id, source: src, target: tgt, base, head: headSha, iteration: last?.id, files, added, deleted, page, pages, diff: slice.join("\n") });
  }
  const out = [head, `${files.length} file(s) changed, +${added} -${deleted}${spec.length ? ` (paths: ${(o.paths ?? []).join(", ")})` : ""}`];
  for (const f of files) out.push(`${f.status}  +${f.added} -${f.deleted}  ${f.path}`);
  if (!files.length) out.push("no changes");
  else {
    out.push(`--- diff, page ${page}/${pages}${page < pages ? ` (next: --page ${page + 1})` : ""} ---`);
    out.push(...slice);
  }
  return out.join("\n");
}
