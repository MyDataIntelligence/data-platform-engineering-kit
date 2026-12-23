import { parseArgs } from "node:util";
import { commentsGet, commentsReply } from "../lib/comments.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { commentsThreads } from "../lib/prThreads.js";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  let v: Record<string, string | boolean | string[] | undefined>;
  try {
    v = parseArgs({
      args: rest,
      options: {
        pr: { type: "string", multiple: true },
        "include-resolved": { type: "boolean" },
        context: { type: "boolean" },
        "replies-file": { type: "string" },
        reply: { type: "string", multiple: true },
        "return-threads": { type: "boolean" },
        json: { type: "boolean" },
      },
    }).values;
  } catch (e) {
    throw new DpekError((e as Error).message);
  }
  const prs = v.pr as string[] | undefined;
  if (v.context && sub !== "get") throw new DpekError("--context belongs to dpek comments get");
  if (sub === "get") {
    ctx.out(await commentsGet(ctx, { pr: prs?.[0], includeResolved: !!v["include-resolved"], context: !!v.context, json: !!v.json }));
    return;
  }
  if (sub === "reply") {
    ctx.out(await commentsReply(ctx, { pr: prs?.[0], repliesFile: v["replies-file"] as string | undefined, replies: v.reply as string[] | undefined, json: !!v.json, returnThreads: !!v["return-threads"] }));
    return;
  }
  // the editor's read: every thread of one or more pull requests, positions, outdated, suggestions (always JSON)
  if (sub === "threads") {
    ctx.out(await commentsThreads(ctx, { prs }));
    return;
  }
  throw new DpekError("usage: dpek comments get|reply|threads [flags]");
}
