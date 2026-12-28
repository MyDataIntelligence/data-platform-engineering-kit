import { parse } from "../lib/args.js";
import { cherryPick } from "../lib/cherryPick.js";
import { withCommentChoice, type Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const v = parse(argv, {
    from: { type: "string" },
    to: { type: "string", multiple: true },
    "to-group": { type: "string" },
    pr: { type: "boolean" },
    "yes-comment": { type: "boolean" },
    "no-pr": { type: "boolean" },
    "summary-text": { type: "string" },
    direct: { type: "boolean" },
    "body-file": { type: "string" },
    json: { type: "boolean" },
  }).values;
  if (!v.from) throw new DpekError("dpek cherry-pick needs --from <pr N|url|commit sha,...|story id>");
  await cherryPick(withCommentChoice(ctx, v), {
    from: v.from,
    to: v.to ?? [],
    toGroup: v["to-group"],
    pr: v["no-pr"] ? false : v.pr,
    summaryText: v["summary-text"],
    direct: v.direct,
    bodyFile: v["body-file"],
    json: v.json,
  });
}
