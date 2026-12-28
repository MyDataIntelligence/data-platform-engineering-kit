import { parse } from "../lib/args.js";
import { withCommentChoice, type Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { fixKnown, fixRemember } from "../lib/knownFixes.js";

const USAGE = 'dpek fix known [--run <id|link> | --error "<text>"] [--json] | dpek fix remember --error "<error line>" --fix "<1-3 lines>"  (proposes a pull request; nothing is stored silently)';

/** dpek fix known|remember: the team's memory of errors it has fixed (known-fixes.md in the team pack). */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const v = parse(rest, { run: { type: "string" }, error: { type: "string" }, fix: { type: "string" }, "yes-comment": { type: "boolean" }, by: { type: "string" }, json: { type: "boolean" } }).values;
  if (sub === "known") return void ctx.out(await fixKnown(ctx, { run: v.run, error: v.error, json: v.json }));
  if (sub === "remember") return void ctx.out(await fixRemember(withCommentChoice(ctx, v), { error: v.error, fix: v.fix, who: v.by, json: v.json }));
  throw new DpekError(USAGE);
}
