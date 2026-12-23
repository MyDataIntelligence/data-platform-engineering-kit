import { dpekMarks } from "./aihubMarks.js";
import { AdoWriteUncertain, type AdoClient } from "./ado.js";
import { readLiveState } from "./adoCache.js";
import { isDeepStrictEqual } from "node:util";
import { DpekError } from "./errors.js";
import { hasOverflowPointer, overflowTitle, rehydrate, splitOverflow } from "./templates.js";
import { stripSignature } from "./noSignature.js";

/**
 * The one way a pull request description is read for a change and written back. Azure DevOps holds at most 4000 characters;
 * what does not fit lives in one closed PR comment (templates.ts splitOverflow). A change starts from the whole text
 * (`fullDescription`: the comment's text put back), is split again, and is written with `writeDescription` (the comment
 * first, then the description): a later write never drops what an earlier one moved, and a call that fails leaves the PR
 * as it was when a definitive failure can be rolled back. Uncertain writes are checked by reading their effects.
 * `changeDescription` does all of it for one edit.
 */

interface Thread {
  id: number;
  isDeleted?: boolean;
  comments?: { id: number; content?: string; isDeleted?: boolean }[];
}

// the comment of either language is dpek's own (a team can change its language)
const HEADS = ["nl", "en"].map((l) => `**${overflowTitle(l)}**`);
const threadsPath = (client: AdoClient, prId: number): string => `${client.repoPath()}/pullrequests/${prId}/threads`;
const isOverflow = (t: Thread): boolean => !t.isDeleted && !t.comments?.[0]?.isDeleted && HEADS.some((h) => t.comments?.[0]?.content?.startsWith(h));
const overflowThread = (threads: Thread[]): Thread | undefined => threads.find(isOverflow);
// the way out of a comment that could not be read; a caller with another way out leaves it off (linkNotAdded)
const AGAIN = "; run the command again";

/** A failed response does not establish whether the overflow comment exists. */
export const overflowNotVerified = (e: unknown): string =>
  `the rest of the description (over 4000 characters) could not be verified in a PR comment: ${(e as Error).message.split("\n")[0]}. Inspect the PR before retrying.`;

export const threadUrl = (prUrl: string, threadId: number): string => `${prUrl}?_a=overview&discussionId=${threadId}`;

/**
 * The description as its author wrote it: the text of the overflow comment put back where the description was shortened. One
 * read of the threads, and only when the description holds the pointer. A comment that cannot be read stops the command: a
 * write on the short text would drop the rest. A section whose rest is in no comment (a comment call that failed): with
 * `cut` its heading goes there and its pointer goes (pr create and pr update write it anew or say so); without `cut` the
 * command stops, so the pointer that pr create needs for the repair stays.
 */
export async function fullDescription(client: AdoClient, prId: number, description: string | undefined, cut?: string[]): Promise<string> {
  // a pull request opened with aihub: its markers are read as Data Platform Engineering Kit's own, and the next write carries Data Platform Engineering Kit's
  const text = dpekMarks(description ?? "");
  if (!hasOverflowPointer(text)) return text;
  let threads: Thread[];
  try {
    threads = await client.list<Thread>(threadsPath(client, prId));
  } catch (e) {
    throw new DpekError(`the rest of the description of PR !${prId} is in a PR comment, and that could not be read (${(e as Error).message.split("\n")[0]}): nothing written${AGAIN}`);
  }
  const content = dpekMarks(overflowThread(threads)?.comments?.[0]?.content ?? "");
  const lost: string[] = [];
  const whole = rehydrate(text, content.replace(/^\*\*[^*\n]*\*\*/, ""), lost);
  if (cut) cut.push(...lost);
  else if (lost.length) throw new DpekError(`PR !${prId}: ${lostRestLine(lost[0], prId)}; nothing written`);
  return whole;
}

/** For the answer: a section that ends with the pointer while no comment holds its rest (a comment call that failed), and the way out. */
export const lostRestLine = (heading: string, prId?: number): string => {
  const pr = prId ? ` --pr ${prId}` : "";
  return heading
    ? `"${heading}" was shortened earlier and its rest is in no PR comment: write the section again: dpek pr update${pr} --section "${heading}" --replace-file <file>`
    : `the description was shortened earlier and its rest is in no PR comment: write it again: dpek pr update${pr} --body-file <file>`;
};

/**
 * For the answer: a thread or image is there but its line could not be added to the description; the cause and the one way
 * out (running the command again would post it twice). A section the PR does not have yet needs --as-is there; a double
 * quote in the line would end the quoted text of the command, so it is given as a single one.
 */
export const linkNotAdded = (prId: number, section: string, line: string, e: unknown, inPr: boolean): string =>
  `not linked from the '${section}' section: ${(e as Error).message.split("\n")[0].replace(AGAIN, "")}; add the line: dpek pr update --pr ${prId} --section "${section}"${inPr ? "" : " --as-is"} --append-text "${line.replace(/"/g, "'")}"`;

const validId = (id: unknown): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0;

/** A mutation requires a complete thread list. An empty/malformed response or interrupted pagination cannot prove absence. */
async function readThreads(client: AdoClient, prId: number): Promise<Thread[]> {
  readLiveState();
  const result: Thread[] = [];
  const tokens = new Set<string>();
  let token: string | undefined;
  for (let i = 0; i < 100; i++) {
    const { data, headers } = await client.request<{ value?: Thread[] }>("GET", threadsPath(client, prId), { query: token ? { continuationToken: token } : {} });
    if (!Array.isArray(data?.value) || data.value.some((t) => !t || !validId(t.id) || (!t.isDeleted && !Array.isArray(t.comments)))) throw new DpekError("the PR threads could not be read completely");
    result.push(...data.value);
    token = headers.get("x-ms-continuationtoken") ?? undefined;
    if (!token) return result;
    if (tokens.has(token)) break;
    tokens.add(token);
  }
  throw new DpekError("the PR threads could not be read completely");
}

function uniqueOverflow(threads: Thread[]): Thread | undefined {
  const found = threads.filter(isOverflow);
  if (found.length > 1) throw new DpekError("more than one overflow comment exists; inspect the PR before editing its description");
  return found[0];
}

function uncertainOverflow(prId: number, error: unknown): DpekError {
  return new DpekError(`PR !${prId}: the overflow comment write could not be verified (${(error as Error).message.split("\n")[0]}). No further comment or description write was sent. Inspect the PR before retrying.`);
}

/** Read back an uncertain comment write. Require its exact content and identity when known. */
async function verifyOverflow(client: AdoClient, prId: number, content: string, previous: Thread[], error: unknown, threadId?: number): Promise<Thread> {
  try {
    const found = uniqueOverflow(await readThreads(client, prId));
    if (found && found.comments?.[0]?.content === content && validId(found.comments[0].id) &&
        (threadId !== undefined ? found.id === threadId : !previous.some((t) => t.id === found.id))) return found;
  } catch { /* do not send a second mutation in order to discover the outcome */ }
  throw uncertainOverflow(prId, error);
}

/** Restore only our own comment, and verify any lost response rather than sending the undo again. */
async function restoreOverflow(client: AdoClient, prId: number, written: Thread, content: string, oldContent?: string): Promise<void> {
  const id = written.id;
  const commentId = written.comments![0].id;
  const read = async () => (await readThreads(client, prId)).find((t) => t.id === id);
  const restored = (thread: Thread | undefined) => {
    const root = thread?.comments?.find((c) => c.id === commentId);
    return oldContent === undefined ? !root || root.isDeleted === true : root?.content === oldContent && !root.isDeleted;
  };
  const current = await read();
  if (restored(current)) return;
  const root = current?.comments?.find((c) => c.id === commentId);
  if (!root || root.isDeleted || root.content !== content || (oldContent === undefined && current!.comments!.some((c) => c.id !== commentId && !c.isDeleted)))
    throw new DpekError("the overflow comment has changed since our write; its contents were left alone");
  const path = `${threadsPath(client, prId)}/${id}/comments/${commentId}`;
  try {
    if (oldContent === undefined) await client.del(path);
    else await client.patch(path, { content: oldContent });
  } catch (e) {
    if (!(e instanceof AdoWriteUncertain)) throw e;
    // Unavailable readback is not proof of deletion.
    const observed = await read();
    if (!restored(observed)) throw e;
  }
}

interface OverflowWrite {
  url: string;
  undo: () => Promise<void>;
  verify: () => Promise<boolean>;
}

/** The overflow comment written (the old one replaced, never a second one); `undo` takes that write back when safe. */
async function putOverflow(client: AdoClient, prId: number, overflow: string, lang: string | undefined, threads: Thread[]): Promise<OverflowWrite> {
  const content = `**${overflowTitle(lang)}**\n\n${overflow}`;
  const path = threadsPath(client, prId);
  const old = uniqueOverflow(threads);
  const oldContent = old?.comments?.[0]?.content;
  const verify = async (thread: Thread) => {
    const found = uniqueOverflow(await readThreads(client, prId));
    return found?.id === thread.id && found.comments?.[0]?.id === thread.comments![0].id && found.comments[0].content === content;
  };
  let written: Thread;
  if (old) {
    const root = old.comments![0];
    if (!validId(root.id)) throw new DpekError("the overflow comment has no readable identity; nothing written");
    if (oldContent === content) return {
      url: threadUrl(client.prUrl(prId), old.id),
      undo: async () => {},
      verify: () => verify(old),
    };
    try {
      await client.patch(`${path}/${old.id}/comments/${root.id}`, { content });
      written = old;
    } catch (e) {
      if (!(e instanceof AdoWriteUncertain)) throw e;
      written = await verifyOverflow(client, prId, content, threads, e, old.id);
      if (written.comments![0].id !== root.id) throw uncertainOverflow(prId, e);
    }
  } else {
    try {
      written = await client.post<Thread>(path, { comments: [{ parentCommentId: 0, content, commentType: 1 }], status: "closed" });
      if (!written || !validId(written.id) || !validId(written.comments?.[0]?.id)) {
        const receivedId = validId(written?.id) ? written.id : undefined;
        written = await verifyOverflow(client, prId, content, threads, new Error("the comment reply had no complete identity"), receivedId);
      }
      if (threads.some((t) => t.id === written.id)) throw uncertainOverflow(prId, new Error("the comment reply reused an existing thread id"));
    } catch (e) {
      if (!(e instanceof AdoWriteUncertain)) throw e;
      written = await verifyOverflow(client, prId, content, threads, e);
    }
  }
  return {
    url: threadUrl(client.prUrl(prId), written.id),
    undo: () => restoreOverflow(client, prId, written, content, oldContent),
    verify: () => verify(written),
  };
}

/** What did not fit in the description of a new pull request (templates.ts splitOverflow) as one closed PR comment. */
export async function postOverflow(client: AdoClient, prId: number, overflow: string, lang?: string): Promise<string> {
  return (await putOverflow(client, prId, overflow, lang, await readThreads(client, prId))).url;
}

/**
 * Write the overflow first, then the description. If the second response is uncertain, read back its complete effect.
 * Restore the comment only on a definite rejection and unchanged description. A stale read after
 * a timeout cannot rule out a delayed write that still needs the new evidence.
 */
export async function writeDescription(client: AdoClient, prId: number, fitIn: { description: string; overflow?: string }, lang?: string, fields: Record<string, unknown> = {}): Promise<string | undefined> {
  // no "written by AI" line under the text (the user's rule; noSignature.ts)
  const fit = { description: stripSignature(fitIn.description), ...(fitIn.overflow ? { overflow: stripSignature(fitIn.overflow) } : {}) };
  const path = `${client.repoPath()}/pullrequests/${prId}`;
  const read = async (): Promise<Record<string, unknown> & { description: string }> => {
    readLiveState();
    const pr = await client.get<Record<string, unknown>>(path);
    if (!pr || pr.pullRequestId !== prId || (pr.description !== undefined && typeof pr.description !== "string")) throw new DpekError("the PR description could not be read back");
    return { ...pr, description: typeof pr.description === "string" ? pr.description : "" };
  };
  const patch = { ...fields, description: fit.description };
  // Only an overflowing update needs the old description to decide whether rollback is safe.
  const before = fit.overflow ? await read() : undefined;
  const put = fit.overflow ? await putOverflow(client, prId, fit.overflow, lang, await readThreads(client, prId)) : undefined;
  try {
    await client.patch(path, patch);
  } catch (e) {
    const uncertain = e instanceof AdoWriteUncertain;
    const current = uncertain || put ? await read().catch(() => undefined) : undefined;
    if (uncertain && current && Object.entries(patch).every(([key, value]) => value === undefined || isDeepStrictEqual(current[key], value))) {
      if (!put || await put.verify().catch(() => false)) return put?.url;
      throw new DpekError(`PR !${prId}: the requested description was read back, but its overflow comment could not be verified. The comment was left intact. Inspect the PR before retrying.`);
    }
    if (uncertain || (put && (!current || current.description !== before?.description)))
      throw new DpekError(`PR !${prId}: the description write could not be verified (${(e as Error).message}). ${put ? "The overflow comment was left intact. " : ""}Inspect the PR before retrying.`);
    try {
      await put?.undo();
    } catch (undo) {
      throw new DpekError(`${(e as Error).message}\nThe overflow comment could not be restored safely (${(undo as Error).message}). Inspect PR !${prId} before retrying.`);
    }
    throw e;
  }
  return put?.url;
}

/**
 * One edit of the description of a pull request that exists (a link, an image, a section of facts): `edit` gets the whole
 * text, the result is split again and written with `writeDescription`. Nothing is written when `edit` changes nothing.
 */
export async function changeDescription(client: AdoClient, prId: number, description: string | undefined, edit: (whole: string) => string, lang?: string): Promise<{ written: boolean; overflow?: string }> {
  const whole = await fullDescription(client, prId, description);
  const next = edit(whole);
  if (next.trim() === whole.trim()) return { written: false };
  return { written: true, overflow: await writeDescription(client, prId, splitOverflow(next, lang), lang) };
}
