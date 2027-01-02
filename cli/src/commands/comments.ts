import { parseArgs } from "node:util";
import { commentsGet, commentsReply } from "../lib/comments.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { commentsThreads } from "../lib/prThreads.js";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  let v: Record<string, string | boolean | string[] | undefined>;
  try {
    const parsed = parseArgs({
      args: rest,
      tokens: true,
      options: {
        pr: { type: "string", multiple: true },
        "include-resolved": { type: "boolean" },
        context: { type: "boolean" },
        "replies-file": { type: "string" },
        reply: { type: "string", multiple: true },
        "evidence-file": { type: "string" },
        "evidence-for": { type: "string" },
        "verify-head": { type: "boolean" },
        "tested-commit": { type: "string" },
        "return-threads": { type: "boolean" },
        json: { type: "boolean" },
      },
    });
    v = parsed.values;
    if (v["evidence-file"] !== undefined || v["evidence-for"] !== undefined || v["verify-head"] || v["tested-commit"] !== undefined) {
      if (sub !== "reply" || v["include-resolved"] || v["return-threads"] || ctx.batch || ctx.allRepos)
        throw new DpekError("use evidence only with comments reply for one PR in this checkout, without thread listing options");
      for (const name of ["pr", "evidence-file", "evidence-for", "tested-commit", "replies-file"])
        if (parsed.tokens.filter(t => t.kind === "option" && t.name === name).length > 1)
          throw new DpekError(`pass --${name} once for replies with evidence`);
      if (!v["evidence-file"] || (!v["verify-head"] && v["tested-commit"] === undefined) || v["replies-file"] === "")
        throw new DpekError("replies with evidence require --pr, --evidence-file and either --verify-head or --tested-commit");
    }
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
    ctx.out(await commentsReply(ctx, {
      pr: prs?.[0], repliesFile: v["replies-file"] as string | undefined, replies: v.reply as string[] | undefined,
      json: !!v.json, returnThreads: !!v["return-threads"],
      evidence: v["evidence-file"] ? {
        evidenceFile: v["evidence-file"] as string, evidenceFor: v["evidence-for"] as string | undefined,
        verifyHead: !!v["verify-head"], testedCommit: v["tested-commit"] as string | undefined,
      } : undefined,
    }));
    return;
  }
  // the editor's read: every thread of one or more pull requests, positions, outdated, suggestions (always JSON)
  if (sub === "threads") {
    ctx.out(await commentsThreads(ctx, { prs }));
    return;
  }
  throw new DpekError("usage: dpek comments get|reply|threads [flags]");
}
