import { num, parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { changeImpact, formatChangeImpact } from "../lib/changeImpact.js";
import { outputLanguage } from "../lib/language.js";

export const IMPACT_USAGE = "dpek impact [--story N] [--base ref] [--json]";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const { values } = parse(argv, { story: { type: "string" }, base: { type: "string" }, json: { type: "boolean" } });
  const result = changeImpact(ctx, { story: num(values.story, "--story"), base: values.base });
  ctx.out(values.json ? JSON.stringify(result) : formatChangeImpact(result, outputLanguage(ctx.cwd)));
}
