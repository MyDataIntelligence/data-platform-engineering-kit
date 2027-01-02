import type { SnapshotReads } from "./watch.js";
import { currentRuns, unconfirmed } from "./watch.js";
import { isOpenThread } from "./reviewTodos.js";
import { cleanUntrusted, untrustedBlock } from "./untrusted.js";
import { failedLogExcerpt } from "./pipeline.js";

type FailedLog = { run?: number; runUrl?: string; log?: number; stage?: string; step?: string; text?: string;
  lineNumbers?: (number | null)[]; untrusted?: true; unavailable?: string };

/** A log is optional evidence from a current failed build, addressed by the same snapshot's client and timeline. */
export async function reviewFailedLog(reads: SnapshotReads): Promise<FailedLog | undefined> {
  const snapshot = reads.snapshot;
  if (!snapshot || snapshot.prStatus !== "active" || !snapshot.builds.some((b) =>
    b.freshness === "current" && b.done && b.state === "failed")) return undefined;
  const target = reads.failedLogTarget;
  if (!target) return { unavailable: "no readable failed step log in the current run's timeline" };
  const { client, run, log, stage, step } = target;
  if (!snapshot.builds.some((b) => b.id === run && b.freshness === "current" && b.done && b.state === "failed")) return undefined;
  const lineNumbers: (number | null)[] = [];
  const text = await failedLogExcerpt(client, run, log, lineNumbers);
  if (!text) return { run, log, unavailable: "the failed step log was empty, incomplete or could not be displayed safely" };
  const { runUrl } = await import("./pipelineView.js");
  return { run, runUrl: runUrl(client, run), log, stage, step, text, untrusted: true, ...(lineNumbers.some(n => n !== null) ? { lineNumbers } : {}) };
}

const oneLine = (value: string) => cleanUntrusted(value).text.replace(/\s+/g, " ").trim();
const clip = (clean: string, limit: number) =>
  clean.length <= limit ? clean : clean.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
const MAX_THREADS = 10;
const PREVIEW = 360;

/** A foreground review is a read. No todo, notification, PR description or thread is written. */
export function reviewSummary(reads: SnapshotReads, prRef?: string, failedLog?: FailedLog) {
  const { snapshot, threads } = reads;
  if (!snapshot?.prId || !threads) return undefined;
  const runs = currentRuns(snapshot);
  const pipeline = snapshot.prStatus && snapshot.prStatus !== "active" ? "closed"
    : runs.some((b) => b.bad) ? "failed"
    : snapshot.policy?.state === "blocked" ? "blocked"
    : unconfirmed(snapshot) ? "unconfirmed"
    : runs.some((b) => !b.done) ? "running"
    : !runs.length ? "no-current-run"
    : runs.every((b) => b.state === "succeeded") ? "succeeded" : "check-result";
  const open = threads.filter(isOpenThread);
  const shown = open.slice(0, MAX_THREADS).map((t) => {
    const comment = t.comments.at(-1)!;
    return {
      threadId: t.threadId, ...(t.file ? { file: clip(oneLine(t.file), 160), line: t.line } : {}),
      ...(t.replyRef ? { replyRef: t.replyRef } : {}),
      author: clip(oneLine(comment.author), 80), text: clip(oneLine(comment.text), 900), comments: t.comments.length,
    };
  });
  // Spend unused preview space only if the entire discussion fits. Keep the
  // short previews if the reader will need the full thread history anyway.
  const more = open.length > shown.length || shown.some(t => t.comments > 1 || t.text.endsWith("…"))
    || shown.reduce((n, t) => n + t.text.length, 0) > MAX_THREADS * PREVIEW;
  if (more) for (const t of shown) {
    t.text = clip(t.text, PREVIEW);
    delete t.replyRef;
  }
  return {
    pr: snapshot.prId, ...(prRef ? { url: prRef } : {}), status: snapshot.prStatus, draft: snapshot.draft, head: snapshot.head, merge: snapshot.merge, target: snapshot.target, mergeTarget: snapshot.mergeTarget,
    pipeline, runs: runs.map((r) => ({ id: r.id, state: r.state })), open: open.length, threads: shown,
    ...(failedLog ? { failedLog } : {}),
    ...(more
      ? { more: `dpek comments get --pr ${prRef ? `"${prRef}"` : snapshot.prId}` } : {}),
  };
}

export function reviewText(r: NonNullable<ReturnType<typeof reviewSummary>>): string {
  const head = r.head ? ` at ${r.head.slice(0, 7)}` : "";
  const lines = [`PR !${r.pr}${head} (${r.status ?? "unknown"}${r.draft ? ", draft" : ""}): pipeline ${r.pipeline}, ${r.open} open review thread(s)${r.url ? ` (${r.url})` : ""}`];
  for (const t of r.threads) {
    const location = t.file ? ` ${t.file}${t.line ? `:${t.line}` : ""}` : "";
    lines.push(...untrustedBlock(`Thread ${t.threadId}${location}`, t.author, t.text));
    if (t.replyRef) lines.push(`Reply reference: ${t.replyRef}`);
  }
  if (r.more) lines.push(`Full discussion: ${r.more} --json`);
  const log = r.failedLog;
  if (log?.text) {
    const body = log.text.split("\n").map((line, i) => `${log.lineNumbers?.[i] ?? "?"} | ${line}`);
    if (log.step) body.unshift(`Step ${log.stage ? log.stage + " / " : ""}${log.step}`);
    if (log.runUrl) body.unshift(log.runUrl);
    lines.push(...untrustedBlock(`Failed log (run ${log.run}, log ${log.log})`, "pipeline", body.join("\n")));
  } else if (log?.unavailable) lines.push(`Failed log unavailable: ${log.unavailable}`);
  if (r.status === "active" && r.open) {
    lines.push("Monitoring is read-only. A build repair does not authorize review changes or replies.");
    if (!r.more && r.open === r.threads.length && r.threads.every(t => t.replyRef))
      lines.push("For an authorized review fix, reuse the reply references shown.");
    lines.push("Following a PR after fixing CI means reporting new feedback, then stopping.");
    lines.push("No user request to handle reviews? Report the feedback and stop. No edits, replies or resolution.");
  } else if (r.status === "active" && r.pipeline === "failed") {
    lines.push("Monitoring is read-only. Report findings unless the user requested action.");
  }
  return lines.join("\n");
}
