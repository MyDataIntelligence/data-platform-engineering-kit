import { dpekMarks } from "./aihubMarks.js";
import { AdoWriteUncertain, type AdoClient, type PullRequest } from "./ado.js";
import { readLiveState } from "./adoCache.js";
import { matchesPrRepository, samePrRepositoryIds } from "./prRef.js";
import { isDeepStrictEqual } from "node:util";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { MISSING_SETTING_EXIT } from "./team-guide.js";
import { agentOf, trace } from "./trace.js";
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

type CommentChoice = Pick<Ctx, "env" | "yesComment">;

export class CommentNeedsYes extends DpekError {
  readonly exitCode = MISSING_SETTING_EXIT;
}

/** A PR request alone never authorizes a separate comment. Check before writing even a pointer to it. */
export function requireYesComment(choice?: CommentChoice, kind: "overflow" | "detail" = "overflow"): void {
  // Parallel batch commands have their own environments even when another command has reset the trace.
  const agent = trace.agent ?? (choice && agentOf(choice.env));
  if (!agent || trace.dryRun || choice?.yesComment === true) return;
  throw new CommentNeedsYes(kind === "overflow"
    ? "Over 4000 characters. Shorten the text or get user approval for a separate PR comment (--yes-comment)."
    : "If the user requested a separate PR comment, add --yes-comment. Otherwise ask first.");
}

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
  const lost: string[] = [];
  const whole = rehydrateDescription(text, overflowThread(threads), lost);
  if (cut) cut.push(...lost);
  else if (lost.length) throw new DpekError(`PR !${prId}: ${lostRestLine(lost[0], prId)}; nothing written`);
  return whole;
}

function rehydrateDescription(text: string, thread: Thread | undefined, lost: string[]): string {
  const content = dpekMarks(thread?.comments?.[0]?.content ?? "");
  return rehydrate(text, content.replace(/^\*\*[^*\n]*\*\*/, ""), lost);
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
async function restoreOverflow(client: AdoClient, prId: number, written: Thread, content: string, oldContent: string | undefined, checkDescription?: () => Promise<void>): Promise<void> {
  const id = written.id;
  const commentId = written.comments![0].id;
  const read = async () => {
    const threads = await readThreads(client, prId);
    if (oldContent !== undefined) uniqueOverflow(threads);
    return threads.find((thread) => thread.id === id && !thread.isDeleted);
  };
  const restored = (thread: Thread | undefined) => {
    const root = thread?.comments?.find((c) => c.id === commentId);
    return oldContent === undefined ? !root || root.isDeleted === true : root?.content === oldContent && !root.isDeleted;
  };
  const current = await read();
  if (restored(current)) return;
  const root = current?.comments?.find((c) => c.id === commentId);
  if (!root || root.isDeleted || root.content !== content || (oldContent === undefined && current!.comments!.some((c) => c.id !== commentId && !c.isDeleted)))
    throw new DpekError("the overflow comment has changed since our write; its contents were left alone");
  await checkDescription?.();
  const path = `${threadsPath(client, prId)}/${id}/comments/${commentId}`;
  try {
    if (oldContent === undefined) await client.del(path);
    else {
      const receipt = await client.patch<{ id?: number; content?: string }>(path, { content: oldContent });
      if (receipt?.id !== commentId || receipt.content !== oldContent) {
        throw new AdoWriteUncertain("The restoration response did not confirm the original comment", "PATCH", path);
      }
    }
  } catch (e) {
    if (!(e instanceof AdoWriteUncertain)) throw e;
    // Unavailable readback is not proof of deletion.
    const observed = await read();
    if (!restored(observed)) throw e;
  }
}

interface OverflowWrite {
  changed: boolean;
  url: string;
  replacesExisting?: true;
  undo: (checkDescription?: () => Promise<void>) => Promise<void>;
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
      changed: false,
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
    changed: true,
    url: threadUrl(client.prUrl(prId), written.id),
    ...(oldContent !== undefined ? { replacesExisting: true } : {}),
    undo: checkDescription => restoreOverflow(client, prId, written, content, oldContent, checkDescription),
    verify: () => verify(written),
  };
}

/** What did not fit in the description of a new pull request (templates.ts splitOverflow) as one closed PR comment. */
export async function postOverflow(client: AdoClient, prId: number, overflow: string, lang?: string, choice?: CommentChoice): Promise<string> {
  requireYesComment(choice);
  return (await putOverflow(client, prId, overflow, lang, await readThreads(client, prId))).url;
}

interface DescriptionGuard {
  /** Check the late PR snapshot. A scoped edit may return an independently rebased description. */
  prepare: (current: PullRequest) => string | undefined;
  /** A description that was assembled with its original overflow comment. */
  previousWhole?: string;
}

interface DescriptionWrite {
  description: string;
  overflow?: string;
  comment?: CommentChoice;
  /** Check additional PR facts in a partial PATCH receipt or the full readback after an uncertain write. */
  confirm?: (current: PullRequest | undefined, partial: boolean) => void;
}

/**
 * Write the overflow first, then the description. If the second response is uncertain, read back its complete effect.
 * Restore the comment only when the PR PATCH was never sent or explicitly rejected, and the original
 * raw description and exact comment still belong to this operation. There is no server-side CAS.
 */
export async function writeDescription(client: AdoClient, prId: number, fitIn: DescriptionWrite, lang?: string, fields: Record<string, unknown> = {}, guard?: DescriptionGuard): Promise<string | undefined> {
  if (fitIn.overflow) requireYesComment(fitIn.comment);
  // no "written by AI" line under the text (the user's rule; noSignature.ts)
  const fit = { description: stripSignature(fitIn.description), ...(fitIn.overflow ? { overflow: stripSignature(fitIn.overflow) } : {}) };
  const path = `${client.repoPath()}/pullrequests/${prId}`;
  const read = async (): Promise<PullRequest & Record<string, unknown>> => {
    readLiveState();
    const pr = await client.get<PullRequest & Record<string, unknown>>(path);
    if (!pr || pr.pullRequestId !== prId || (pr.description !== undefined && typeof pr.description !== "string")) throw new DpekError("the PR description could not be read back");
    return pr;
  };
  // Only a guarded edit or overflow rollback needs a pre-write snapshot.
  // Read the overflow first so the PR detail is the last read before the first write.
  const guarded = trace.dryRun ? undefined : guard;
  const threads = guarded && (fit.overflow || guarded.previousWhole !== undefined) ? await readThreads(client, prId) : undefined;
  const before = fit.overflow || guarded ? await read().catch(e => {
    if (!guarded) throw e;
    throw new DpekError(`PR !${prId}: the current description could not be verified. Inspect the PR before retrying. Nothing written.`);
  }) : undefined;
  const replacement = before && guarded?.prepare(before);
  if (guarded?.previousWhole !== undefined &&
      rehydrateDescription(dpekMarks(before!.description ?? ""), uniqueOverflow(threads!), []) !== guarded.previousWhole)
    throw new DpekError(`PR !${prId}: the overflow text changed while preparing this update. Inspect the current PR and its overflow comment before retrying. Nothing written.`);
  const patch = { ...fields, description: replacement ?? fit.description };
  const put = fit.overflow ? await putOverflow(client, prId, fit.overflow, lang, threads ?? await readThreads(client, prId)) : undefined;
  const sameOriginalDescription = async () => {
    const current = await read();
    if (!before || current.description !== before.description ||
        !matchesPrRepository(client, current) || !samePrRepositoryIds(before, current))
      throw new DpekError("the original description could not be verified");
  };
  if (guarded && put?.changed) {
    // Separate mutations cannot be atomic. Never overwrite a description or
    // comment that visibly changed between these two writes.
    try {
      if (!await put.verify()) throw new DpekError("the overflow comment could not be verified");
      const latest = guarded.prepare(await read());
      if (latest !== replacement) throw new DpekError("the description changed after preparing the overflow");
    } catch {
      let restored = false;
      if (put.replacesExisting) {
        try {
          await put.undo(sameOriginalDescription);
          restored = true;
        } catch { /* the old pointer or our comment could not be verified */ }
      }
      const result = restored ? "The original overflow comment was restored." : "The overflow comment could not be restored safely.";
      throw new DpekError(`PR !${prId}: the description was not updated. ${result} Inspect both before retrying; do not reappend already saved text.`);
    }
  }
  const matchesPatch = (current: (PullRequest & Record<string, unknown>) | undefined): boolean =>
    current?.pullRequestId === prId && matchesPrRepository(client, current) && samePrRepositoryIds(before, current, true) &&
    Object.entries(patch).every(([key, value]) => value === undefined || isDeepStrictEqual(current[key], value));
  try {
    const receipt = await client.patch<PullRequest & Record<string, unknown>>(path, patch);
    if (!trace.dryRun && receipt) fitIn.confirm?.(receipt, true);
    if (!trace.dryRun && !matchesPatch(receipt))
      throw new AdoWriteUncertain("The PATCH response did not confirm the requested fields", "PATCH", path);
  } catch (e) {
    const uncertain = e instanceof AdoWriteUncertain;
    const current = uncertain || put ? await read().catch(() => undefined) : undefined;
    const confirmed = uncertain && matchesPatch(current);
    if (uncertain) fitIn.confirm?.(confirmed ? current : undefined, false);
    if (confirmed) {
      if (!put || await put.verify().catch(() => false)) return put?.url;
      throw new DpekError(`PR !${prId}: the requested description was read back, but its overflow comment could not be verified. The comment was left intact. Inspect the PR before retrying.`);
    }
    if (uncertain || (put && (!current || current.description !== before?.description)))
      throw new DpekError(`PR !${prId}: the description write could not be verified (${(e as Error).message}). ${put ? "The overflow comment was left intact. " : ""}Inspect the PR before retrying. Check for the requested text before repeating an append.`);
    try {
      await put?.undo(sameOriginalDescription);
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
export async function changeDescription(client: AdoClient, prId: number, description: string | undefined, edit: (whole: string) => string | Promise<string>, lang?: string, comment?: CommentChoice): Promise<{ written: boolean; overflow?: string }> {
  const whole = await fullDescription(client, prId, description);
  const next = await edit(whole);
  if (next.trim() === whole.trim()) return { written: false };
  return { written: true, overflow: await writeDescription(client, prId, { ...splitOverflow(next, lang), comment }, lang) };
}
