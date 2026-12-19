import { dpekMarks } from "./aihubMarks.js";
import type { AdoClient } from "./ado.js";
import { DpekError } from "./errors.js";
import { hasOverflowPointer, overflowTitle, rehydrate, splitOverflow } from "./templates.js";
import { stripSignature } from "./noSignature.js";

/**
 * The one way a pull request description is read for a change and written back. Azure DevOps holds at most 4000 characters;
 * what does not fit lives in one closed PR comment (templates.ts splitOverflow). A change starts from the whole text
 * (`fullDescription`: the comment's text put back), is split again, and is written with `writeDescription` (the comment
 * first, then the description): a later write never drops what an earlier one moved, and a call that fails leaves the PR
 * as it was. `changeDescription` does all of it for one edit.
 */

interface Thread {
  id: number;
  comments?: { id: number; content?: string; isDeleted?: boolean }[];
}

// the comment of either language is dpek's own (a team can change its language)
const HEADS = ["nl", "en"].map((l) => `**${overflowTitle(l)}**`);
const threadsPath = (client: AdoClient, prId: number): string => `${client.repoPath()}/pullrequests/${prId}/threads`;
const overflowThread = (threads: Thread[]): Thread | undefined => threads.find((t) => !t.comments?.[0]?.isDeleted && HEADS.some((h) => t.comments?.[0]?.content?.startsWith(h)));
// the way out of a comment that could not be read; a caller with another way out leaves it off (linkNotAdded)
const AGAIN = "; run the command again";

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

/** The overflow comment written (the old one replaced, never a second one); `undo` takes that write back. */
async function putOverflow(client: AdoClient, prId: number, overflow: string, lang: string | undefined, threads: Thread[]): Promise<{ url: string; undo: () => Promise<unknown> }> {
  const content = `**${overflowTitle(lang)}**\n\n${overflow}`;
  const path = threadsPath(client, prId);
  const old = overflowThread(threads);
  if (old) {
    const comment = `${path}/${old.id}/comments/${old.comments![0].id}`;
    await client.patch(comment, { content });
    return { url: threadUrl(client.prUrl(prId), old.id), undo: () => client.patch(comment, { content: old.comments![0].content }) };
  }
  const thread = await client.post<Thread>(path, { comments: [{ parentCommentId: 0, content, commentType: 1 }], status: "closed" });
  return { url: threadUrl(client.prUrl(prId), thread.id), undo: () => client.del(`${path}/${thread.id}/comments/${thread.comments?.[0]?.id ?? 1}`) };
}

/** What did not fit in the description of a new pull request (templates.ts splitOverflow) as one closed PR comment. */
export async function postOverflow(client: AdoClient, prId: number, overflow: string, lang?: string): Promise<string> {
  return (await putOverflow(client, prId, overflow, lang, await client.list<Thread>(threadsPath(client, prId)).catch(() => []))).url;
}

/**
 * A description written to a pull request that exists: the overflow comment first, then the description (with `fields`: the
 * title, the draft state). A call that fails leaves the PR as it was: never a description that points to a comment that is
 * not there, and the comment gets its old text back when the description could not be written. Returns the comment's link.
 */
export async function writeDescription(client: AdoClient, prId: number, fitIn: { description: string; overflow?: string }, lang?: string, fields: Record<string, unknown> = {}): Promise<string | undefined> {
  // no "written by AI" line under the text (the user's rule; noSignature.ts)
  const fit = { description: stripSignature(fitIn.description), ...(fitIn.overflow ? { overflow: stripSignature(fitIn.overflow) } : {}) };
  const put = fit.overflow ? await putOverflow(client, prId, fit.overflow, lang, await client.list<Thread>(threadsPath(client, prId))) : undefined;
  try {
    await client.patch(`${client.repoPath()}/pullrequests/${prId}`, { ...fields, description: fit.description });
  } catch (e) {
    await put?.undo().catch(() => undefined);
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
