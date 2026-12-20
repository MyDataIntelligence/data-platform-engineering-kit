import { num, parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { outputLanguage } from "../lib/language.js";
import { prevention } from "../lib/prevent.js";

export const PREVENT_USAGE = "dpek prevent [--story N] [--json]";

const TEXT = {
  en: { intro: "Local suggestions for review only. No rules applied.", warning: "Warning: ", none: "No matching saved fixes or lessons. This does not establish test coverage." },
  nl: { intro: "Lokale voorstellen, alleen ter beoordeling. Er zijn geen regels toegepast.", warning: "Waarschuwing: ", none: "Geen passende opgeslagen oplossingen of lessen. Dat zegt niets over de testdekking." },
} as const;

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const { values } = parse(argv, { story: { type: "string" }, json: { type: "boolean" } });
  const lang = outputLanguage(ctx.cwd);
  const result = prevention(ctx, { story: num(values.story, "--story"), lang });
  if (values.json) return ctx.out(JSON.stringify(result));
  const T = TEXT[lang];
  ctx.out(T.intro);
  for (const warning of result.warnings) ctx.out(T.warning + warning);
  if (!result.suggestions.length) ctx.out(T.none);
  for (const s of result.suggestions) ctx.out(`[${s.source} ${s.id}] ${s.reason}\n  ${s.prevention}\n  ${s.regression}`);
}
