import { num, parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { prevention } from "../lib/prevent.js";

export const PREVENT_USAGE = "dpek prevent [--story N] [--json]";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const { values } = parse(argv, { story: { type: "string" }, json: { type: "boolean" } });
  const result = prevention(ctx, { story: num(values.story, "--story") });
  if (values.json) return ctx.out(JSON.stringify(result));
  ctx.out("Local suggestions for review only. No rules applied.");
  for (const warning of result.warnings) ctx.out("Warning: " + warning);
  if (!result.suggestions.length) ctx.out("No matching saved fixes or lessons. This does not establish test coverage.");
  for (const s of result.suggestions) ctx.out(`[${s.source} ${s.id}] ${s.reason}\n  ${s.prevention}\n  ${s.regression}`);
}
