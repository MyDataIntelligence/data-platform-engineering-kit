import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gitFolders } from "./dpekDir.js";
import { spawnSync } from "./proc.js";

/**
 * Lighter clones: a new clone dpek makes (`repos clone`, a clone outside a repository, the clones of a set or story, the
 * temporary clone of a cross-repo step) is a partial clone, `git clone --filter=blob:none`: all commits and folders, but only
 * the file contents of the version that is checked out. An older version of a file comes from the server the first time a
 * command needs it. Existing clones are never changed.
 *
 * Off for a team with `clones.fetchOldFileVersionsOnlyWhenNeeded: false` in team.yaml (`newCloneOptions` in team.ts).
 *
 * Git fetches a missing file version one at a time in some commands (`git blame`, `git show <rev>:<file>` in a loop): measured on a
 * file with 80 versions, `git blame` started 73 fetches and 376 git processes (and on Azure DevOps each fetch also starts the
 * credential manager). Where dpek reads old versions itself it first fetches all missing ones in ONE fetch
 * (`fetchMissingFileVersions`).
 */
/** True when `dir` is in a partial clone (its config has a promisor remote); read from the file, no git process. */
export function isPartialClone(dir: string): boolean {
  const where = gitFolders(dir);
  if (!where) return false;
  try {
    return /^\s*(promisor\s*=\s*true|partialclonefilter\s*=)/im.test(readFileSync(join(where.commonDir, "config"), "utf8"));
  } catch {
    return false;
  }
}

const run = (dir: string, args: string[], input?: string) => spawnSync("git", args, { cwd: dir, encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });

// A missing blob is printed as "?<id>". Only pass object IDs to the batch fetch.
const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const missingIds = (out: string) => out.split(/\r?\n/).filter((line) => line.startsWith("?") && objectId.test(line.slice(1))).map((line) => line.slice(1));
const listObjects = (dir: string, objects: string[]) =>
  run(dir, ["rev-list", "--objects", "--no-object-names", "--no-walk", "--missing=print", "--stdin"], `${objects.join("\n")}\n`);

function fetchListedMissing(dir: string, ids: string[]): number {
  const missing = [...new Set(ids)];
  if (!missing.length) return 0;
  // the same fetch git itself runs for a missing object, with all of them at once
  const f = run(dir, ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "origin", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin"], `${missing.join("\n")}\n`);
  return f.status === 0 ? missing.length : 0;
}

/** Older Git cannot use a missing blob itself as a rev-list starting point. Its containing tree can still be walked. */
function missingFromTrees(dir: string, objects: string[]): string[] {
  const byRev = new Map<string, string[]>();
  const rawIds: string[] = [];
  for (const object of objects) {
    if (objectId.test(object)) {
      rawIds.push(object);
      continue;
    }
    const colon = object.indexOf(":");
    const rev = object.slice(0, colon);
    const path = object.slice(colon + 1);
    const paths = byRev.get(rev) ?? [];
    paths.push(path);
    byRev.set(rev, paths);
  }
  const missing: string[] = [];
  for (const [rev, paths] of byRev) {
    // Start from the tree (not the commit): a file unchanged in this commit is still included. No history walk.
    const list = run(dir, ["--literal-pathspecs", "rev-list", "--objects", "--no-object-names", "--no-walk", "--missing=print", `${rev}^{tree}`, "--", ...paths]);
    if (list.status === 0) missing.push(...missingIds(String(list.stdout)));
  }
  if (rawIds.length) {
    // A caller supplying hashes alone has no tree context. Retry just those hashes (a mixed list could have failed on
    // an invalid path). On older Git only, intersect with the reachable missing objects, never fetch unrelated blobs.
    const list = rawIds.length === objects.length ? undefined : listObjects(dir, rawIds);
    if (list?.status === 0) missing.push(...missingIds(String(list.stdout)));
    else {
      const reachable = run(dir, ["rev-list", "--objects", "--no-object-names", "--missing=print", "--all"]);
      if (reachable.status === 0) {
        const wanted = new Set(rawIds.map((id) => id.toLowerCase()));
        missing.push(...missingIds(String(reachable.stdout)).filter((id) => wanted.has(id)));
      }
    }
  }
  return missing;
}

/**
 * Fetches the missing file versions among `objects` (object ids or `<rev>:<path>`) in ONE fetch, so the command after it does
 * not fetch them one by one. Does nothing outside a partial clone or when nothing is missing; a failure is left to git (the
 * command then fetches as before). Returns how many were fetched.
 */
export function fetchMissingFileVersions(dir: string, objects: string[]): number {
  const wanted = [...new Set(objects.filter((object) => !/[\r\n\0]/.test(object) && !object.startsWith("-") &&
    (objectId.test(object) || (object.indexOf(":") > 0 && object.indexOf(":") < object.length - 1))))];
  if (!wanted.length || !isPartialClone(dir)) return 0;
  // Modern Git lists missing blob IDs directly, without walking a tree or history.
  const list = listObjects(dir, wanted);
  const missing = list.status === 0 ? missingIds(String(list.stdout)) : missingFromTrees(dir, wanted);
  return fetchListedMissing(dir, missing);
}

/** Before `git blame <rev> -- <path>`: every version of the file in the history of `rev`, fetched in one go. */
export function fetchFileHistory(dir: string, rev: string, path: string): number {
  if (!rev || rev.startsWith("-") || !path || !isPartialClone(dir)) return 0;
  const list = run(dir, ["--literal-pathspecs", "rev-list", "--objects", "--no-object-names", "--missing=print", rev, "--", path]);
  return list.status === 0 ? fetchListedMissing(dir, missingIds(String(list.stdout))) : 0;
}
