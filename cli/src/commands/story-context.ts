import { storyReadTarget } from "../lib/repoHere.js";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { list, posInt, repoList } from "../lib/cliargs.js";
import { storyContext } from "../lib/storyContext.js";

export const STORY_CONTEXT_SUBS = ["context"];

/** dpek story context --id N [--repos a,b] [--top 15] [--json] */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub !== "context") throw new DpekError("usage: dpek story context --id <n> [--repos a,b] [--project <story project>]");
  const p = parse(rest, { id: { type: "string" }, repos: { type: "string" }, project: { type: "string" }, top: { type: "string" }, json: { type: "boolean" } }, true);
  const { id, project } = storyReadTarget(ctx, p.values.id, p.positionals, p.values.project);
  ctx.out(await storyContext(ctx, { id, repos: repoList(p.values.repos), top: p.values.top ? posInt(p.values.top, "--top") : undefined, json: p.values.json, project }));
  const hint = p.values.json ? undefined : (await import("../lib/language.js")).approachHint(ctx.cwd);
  if (hint) ctx.out(hint);
}
