import type { AdoClient, PullRequest } from "./ado.js";
import { DpekError } from "./errors.js";
import { headCommit } from "./pipeline.js";
import { getRequestedPr, matchesPrRepository, samePrRepositoryIds } from "./prRef.js";
import { changePages, fileAt, latestIteration } from "./review.js";

interface Thread {
  id: number;
  isDeleted?: boolean;
  comments?: { content?: string; isDeleted?: boolean }[];
  threadContext?: { filePath?: string; rightFileStart?: { line?: number }; leftFileStart?: unknown } | null;
}

export function samePosition(thread: Thread, file: string, line?: number) {
  const pos = thread.threadContext;
  return pos?.filePath === file && !pos.leftFileStart && pos.rightFileStart?.line === line;
}

/** Resolve one exact location on the right of the latest diff. No local checkout, basename or line-one fallback. */
export async function commentPosition(client: AdoClient, pr: PullRequest, path: string, rawLine: string | undefined, content: string) {
  const id = pr.pullRequestId;
  const file = "/" + path.replace(/\\/g, "/").replace(/^\//, "");
  const line = rawLine === undefined ? undefined : Number(rawLine);
  if (!path.trim() || /[:\x00-\x1f]/.test(file) || file.slice(1).split("/").some(part => !part || part === "." || part === ".."))
    throw new DpekError("--file needs a repository path in this pull request");
  if (line !== undefined && (!/^\d+$/.test(rawLine!) || !Number.isSafeInteger(line) || line < 1))
    throw new DpekError("--line needs a positive line number on the right of the diff");
  const head = pr.lastMergeSourceCommit?.commitId;
  if (pr.status !== "active" || !head || !pr.sourceRefName || !pr.targetRefName)
    throw new DpekError(`PR !${id}: an active pull request with a known source commit is required`);
  const it = await latestIteration(client, id);
  if (!it || !Number.isSafeInteger(it.id) || it.id < 1 || it.sourceRefCommit?.commitId !== head)
    throw new DpekError(`PR !${id}: cannot confirm the latest iteration at this commit. Refresh the diff`);
  let tracking: number | undefined;
  for await (const changes of changePages(client, id, it.id)) {
    const entry = changes.find(e => e.item?.path === file && !e.item.isFolder && !/delete/i.test(e.changeType ?? ""));
    if (entry) {
      tracking = entry.changeTrackingId;
      break;
    }
  }
  if (!tracking || !Number.isSafeInteger(tracking) || tracking < 1)
    throw new DpekError(`PR !${id}: ${file} could not be found on the right of the latest diff`);
  if (line !== undefined) {
    const text = await fileAt(client, file, head);
    if (!text || text.includes("\0") || text.replace(/\r?\n$/, "").split(/\r?\n/).length < line)
      throw new DpekError(`PR !${id}: cannot confirm ${file}:${line} on the source commit`);
  }
  const threads = await client.list<Thread>(`${client.repoPath()}/pullrequests/${id}/threads`);
  const existing = threads.find(t => !t.isDeleted && !t.comments?.[0]?.isDeleted &&
    t.comments?.[0]?.content?.trim() === content.trim() && samePosition(t, file, line));
  if (existing && (!Number.isSafeInteger(existing.id) || existing.id < 1)) throw new DpekError("cannot identify the matching thread");
  // The PR and its iteration can both still name the previous commit after a push.
  const [current, liveHead] = await Promise.all([
    getRequestedPr(client, id),
    headCommit(client, { source: pr.sourceRefName, pr }),
  ]);
  if (liveHead !== head || current.status !== "active" || current.lastMergeSourceCommit?.commitId !== head ||
      current.sourceRefName !== pr.sourceRefName || current.targetRefName !== pr.targetRefName ||
      !matchesPrRepository(client, current) || !samePrRepositoryIds(pr, current))
    throw new DpekError(`PR !${id} changed while checking the comment location. Read the diff again`);
  const pos = line === undefined ? undefined : { line, offset: 1 };
  return {
    file, line, existing: existing?.id, current,
    body: {
      threadContext: { filePath: file, ...(pos ? { rightFileStart: pos, rightFileEnd: pos } : {}) },
      pullRequestThreadContext: { changeTrackingId: tracking, iterationContext: { firstComparingIteration: it.id, secondComparingIteration: it.id } },
    },
  };
}
