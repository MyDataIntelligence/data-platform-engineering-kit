import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { RepoClient } from "./context.js";
import { configHome } from "./configHome.js";
import { DpekError } from "./errors.js";
import { freshBranchRef, freshRefSha } from "./git.js";
import { teamOrStop } from "./team.js";

// Only a waiting writer needs an extra checkout and rules check.
function checkout(root: string) {
  const branch = freshBranchRef(root);
  const head = freshRefSha(root, "HEAD");
  if (!branch || !head || /^0+$/.test(head)) throw new DpekError("Cannot verify the local branch and HEAD while waiting for a PR update. Nothing written.");
  return { branch, head, team: teamOrStop(root, "PR not updated", "PR settings") };
}

/**
 * Serialize the live read, edit and write of one PR by local dpek processes. Use the organisation and number so
 * different checkouts and project/repo names or GUIDs share the same lock. This is not an Azure-side condition.
 * Unlike a short synchronous file edit, an HTTP request may outlive any stale threshold. Even a seemingly dead
 * PID can still be writing in another namespace. Never remove someone else's lock, including after a timeout.
 */
export async function withPrWriteLock<T>(env: NodeJS.ProcessEnv, { root, client }: RepoClient, id: number, update: (waited: boolean) => Promise<T>): Promise<T> {
  const directory = join(configHome(env), "pr-writes");
  const key = createHash("sha256").update(client.remote.org.toLowerCase()).digest("hex").slice(0, 20);
  const name = `${key}-${id}.lock`;
  const path = join(directory, name);
  const owner = randomUUID();
  const deadline = performance.now() + 5_000;
  const busy = () => new DpekError(`PR !${id} is busy or could not be locked. Nothing written. Inspect the PR and check pr-writes/${name} in the dpek config folder. Only remove it after confirming no update is running.`);
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  } catch {
    throw busy();
  }
  let before: ReturnType<typeof checkout> | undefined;
  for (;;) {
    if (before && performance.now() >= deadline) throw busy();
    try {
      writeFileSync(path, owner, { flag: "wx", mode: 0o600 });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw busy();
    }
    before ??= checkout(root);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  try {
    if (before && !isDeepStrictEqual(before, checkout(root)))
      throw new DpekError(`PR !${id}: local branch, HEAD or team settings changed while waiting. Check this checkout. Nothing written.`);
    return await update(!!before);
  } finally {
    try {
      if (readFileSync(path, "utf8") === owner) unlinkSync(path);
    } catch { /* Do not turn a completed remote write into a request to repeat it. */ }
  }
}
