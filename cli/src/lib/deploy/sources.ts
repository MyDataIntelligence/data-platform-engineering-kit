import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseRemote } from "../ado.js";
import { isProseForCli, looksLikeSecretFile } from "../commitLeftOut.js";
import type { Ctx } from "../context.js";
import { canReuseGitObjects, freshBranchRef, freshRefSha, git, gitRaw, remoteUrl } from "../git.js";
import { ARTIFACT_EXCLUDES } from "../gitx.js";
import { snapshotCommit, type Checkout } from "../preflight/sources.js";
import { resolveRepoDirs } from "../repos.js";
import { trace } from "../trace.js";
import { entry, fail, hash, inside, safeName, sha, type Target } from "./model.js";
import { base } from "./store.js";

export interface Resource { alias: string; project: string; name: string; ref: string; }
export interface Revision { head: string; commit: string; tree: string; }
export function branchName(raw: string) {
  const branch = raw.replace(/^refs\/heads\//, "");
  if (!branch || /^refs\//i.test(branch) || /^HEAD$/i.test(branch) || sha.test(branch) ||
      !/^[\p{L}\d_][\p{L}\d_./-]*$/u.test(branch) || /(?:\.\.|\/\/|\/\.|\.lock(?:\/|$)|[./]$)/.test(branch)) fail("Select a valid branch name. Tags, expressions and commits cannot be selected as branches.");
  return branch;
}

export function resource(alias: string, name: string, ref: string, t: Pick<Target, "remote">): Resource {
  const parts = name.split("/");
  if (!name || parts.length > 2 || !ref || /^refs\/(?!heads\/)/i.test(ref)) fail(`${entry}: unresolved repository or branch for ${alias}`);
  const branch = branchName(ref);
  return { alias: safeName(alias), name: safeName(parts.at(-1)!), ref: branch, project: safeName(parts.length === 2 ? parts[0] : t.remote.project) };
}

/** For private, local scratch only. Even a dry run needs a consistent tree to inspect. */
export function scratch<T>(fn: () => T): T {
  const saved = trace.dryRun;
  try { trace.dryRun = false; return fn(); }
  finally { trace.dryRun = saved; }
}
export function temp(root: string) {
  const dir = inside(base(root), "tmp");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return mkdtempSync(join(dir, "plan-"));
}

const excluded = (p: string) => looksLikeSecretFile(p) || /(^|\/)(?:\.npmrc|\.pypirc|\.azure|\.ssh|\.dpek|\.aws|secrets?(?:\.\w+)?)(\/|$)/i.test(p);
export function revision(t: Target, options: { commit?: string; staged?: boolean; only?: string[] } = {}): Revision {
  if (!canReuseGitObjects(t.root)) fail("A complete Git history without replace refs is required. Fetch the full history or use online CD.");
  let commit = options.commit;
  if (!commit) {
    const dir = temp(t.root);
    try {
      const untracked = git(t.root, ["ls-files", "-zo", "--exclude-standard", "--", ".", ...ARTIFACT_EXCLUDES]).split("\0").filter(Boolean);
      const omit = untracked.filter(p => excluded(p) || isProseForCli(p)).map(p => `:(exclude,literal)${p}`);
      const files = options.only?.map(file => {
        const path = resolve(t.root, file);
        inside(t.root, path);
        return relative(t.root, path).replace(/\\/g, "/");
      });
      const snap = scratch(() => snapshotCommit(t.root, dir, { exclude: [...ARTIFACT_EXCLUDES, ...omit], staged: options.staged, only: files }));
      if (snap.head !== t.head || freshRefSha(t.root, "HEAD") !== t.head || freshBranchRef(t.root) !== "refs/heads/" + t.branch) fail("Branch or HEAD changed while taking the deployment snapshot.");
      commit = snap.commit;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  if (!sha.test(commit) || freshRefSha(t.root, commit + "^{commit}") !== commit) fail("The pinned deployment snapshot is no longer available.");
  return { head: t.head, commit, tree: git(t.root, ["rev-parse", commit + "^{tree}"]) };
}

/** No source checkout is registered, reset or pruned in the original clone. No checkout hooks or smudge filters. */
function checkout(repo: string, dir: string, commit: string, consumer = false) {
  if (existsSync(dir) || !sha.test(commit)) fail("Invalid or duplicate deployment checkout");
  const files = git(repo, ["ls-tree", "-rz", commit]).split("\0").filter(Boolean);
  for (const line of files) {
    const file = line.slice(line.indexOf("\t") + 1);
    if (!/^100(?:644|755) blob /.test(line) || /[\x00-\x1f\\]|(?:^|\/)\.{1,2}(?:\/|$)/.test(file)) fail(`Unsupported symbolic link, submodule or path in ${file}`);
    if (consumer && excluded(file)) fail(`A tracked local secret file is part of this snapshot (${file}). Remove it before deployment.`);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const cleanGit = { GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_COUNT: "0" };
  const must = (args: string[]) => {
    const r = gitRaw(dir, ["-c", "core.autocrlf=false", "-c", "core.hooksPath=" + join(dir, ".git", "no-hooks"), ...args], cleanGit);
    if (r.status) fail(`Cannot prepare isolated Git snapshot (${args[0]}). Check paths, disk space and Git permissions.`);
  };
  must(["init", "--quiet", "--template="]);
  const objects = git(repo, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
  if (/[\n\r]/.test(objects)) fail("Unsafe Git object path");
  writeFileSync(join(dir, ".git", "objects", "info", "alternates"), objects.replace(/\\/g, "/") + "\n", { mode: 0o600 });
  must(["checkout", "--detach", "--quiet", commit]);
}

export function consumerAt(t: Target, sources: string, rev: Revision): Checkout {
  const dir = inside(sources, t.repo);
  scratch(() => checkout(t.root, dir, rev.commit, true));
  return { dir, name: t.repo, commit: rev.commit };
}

/** A dependency is selected by full resource identity. Offline reads use the exact cached ref.
 * Online fetches land only in this run's private clone. Never fall back after a failed fetch. */
export function dependencyAt(ctx: Ctx, t: Target, sources: string, r: Resource, folder: string, fetch: boolean): Checkout {
  const dir = inside(sources, safeName(folder));
  if (existsSync(dir)) fail(`Duplicate checkout: ${folder}`);
  return scratch(() => {
    if (!fetch) {
      const hit = r.name === t.repo && r.project === t.remote.project ? { dir: t.root } : resolveRepoDirs([r.name], t.root, t.team, [], ctx.env)[0];
      let actual;
      try { actual = parseRemote(remoteUrl(hit.dir)); } catch { return fail(`Cannot verify the origin of ${r.name}`); }
      if ([actual.org, actual.project, actual.repo].join("/").toLowerCase() !== [t.remote.org, r.project, r.name].join("/").toLowerCase())
        fail(`The directory for ${r.alias} belongs to another organisation, project or repository.`);
      const ref = `refs/remotes/origin/${r.ref}`;
      if (gitRaw(hit.dir, ["symbolic-ref", "--quiet", ref]).status === 0)
        fail(`${ref} is symbolic. Select a concrete branch or refresh the dependency.`);
      const commit = freshRefSha(hit.dir, ref);
      if (!commit) fail(`${r.name} has no ${ref}. Fetch this branch or use deploy doctor.`);
      if (git(hit.dir, ["cat-file", "-t", commit]) !== "commit") fail(`${ref} is not a commit.`);
      checkout(hit.dir, dir, commit);
      return { dir, commit, name: r.name };
    }
    const url = `${t.remote.orgUrl}/${encodeURIComponent(r.project)}/_git/${encodeURIComponent(r.name)}`;
    const cache = inside(dirname(sources), "git", hash(url + "#" + r.ref).slice(0, 20));
    if (existsSync(cache)) fail(`Duplicate git dependency ${r.name}`);
    mkdirSync(cache, { recursive: true, mode: 0o700 });
    git(cache, ["init", "--quiet", "--template=", "--bare"]);
    git(cache, ["remote", "add", "origin", url]);
    const fetched = gitRaw(cache, ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--depth=1", "origin", `refs/heads/${r.ref}`]);
    if (fetched.status) fail(`Cannot fetch ${r.project}/${r.name} at ${r.ref}. Check Git sign-in and the declared ref. No cached fallback.`);
    const commit = git(cache, ["rev-parse", "--verify", "FETCH_HEAD^{commit}"]);
    checkout(cache, dir, commit);
    return { dir, commit, name: r.name };
  });
}

export function changed(dir: string, baseline: string, commit: string): string[] {
  if (!sha.test(baseline) || !sha.test(commit)) fail("No reliable deployment range. Synchronise with a successful online deployment.");
  if (!freshRefSha(dir, baseline + "^{commit}")) fail("The last successful snapshot is unavailable. Synchronise online.");
  return git(dir, ["diff", "--name-status", "-z", "--no-renames", baseline, commit]).split("\0").reduce<string[]>((out, field, i, all) => {
    if (i % 2) out.push(`${all[i - 1]} ${field}`);
    return out;
  }, []);
}
