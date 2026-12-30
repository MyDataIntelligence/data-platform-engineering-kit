import { storyReadTarget } from "../lib/repoHere.js";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { recallStory, searchStories } from "../lib/storyMemory.js";

export const STORY_MEMORY_SUBS = ["recall", "search"];

/** dpek story recall --id N [--json] | dpek story search "<words>" [--json]: what happened to a story, and finding one by words. */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const p = parse(rest, { id: { type: "string" }, json: { type: "boolean" } }, true);
  if (sub === "recall") return void ctx.out(await recallStory(ctx, { id: storyReadTarget(ctx, p.values.id, p.positionals, undefined, true).id, json: p.values.json }));
  if (sub === "search") return void ctx.out(await searchStories(ctx, { text: p.positionals.join(" "), json: p.values.json }));
  throw new DpekError('usage: dpek story recall --id <n> | dpek story search "<words>"');
}
