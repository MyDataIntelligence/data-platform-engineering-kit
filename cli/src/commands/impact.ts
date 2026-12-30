import { num, parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { changeImpact, changeScope, formatChangeImpact, referenceLines, yamlReferences } from "../lib/changeImpact.js";
import { DpekError } from "../lib/errors.js";
import { outputLanguage } from "../lib/language.js";

export const IMPACT_USAGE = "dpek impact [--story N] [--base ref] [--scope] [--references] [--no-new] [--no-docs] [--keep <glob>]... [--only <glob>]... [--max-files N] [--json]   (--scope: changed paths per repo from the merge base, including untracked files. Optional limits check the whole set. --keep leaves matching paths untouched, --only allows matching paths only. --references: find possible YAML references to removed paths)";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const { values: v } = parse(argv, {
    story: { type: "string" }, base: { type: "string" }, scope: { type: "boolean" }, json: { type: "boolean" },
    references: { type: "boolean" }, "no-new": { type: "boolean" }, "no-docs": { type: "boolean" }, keep: { type: "string", multiple: true },
    only: { type: "string", multiple: true }, "max-files": { type: "string" },
  });
  const rules = { noNew: v["no-new"], noDocs: v["no-docs"], keep: v.keep, only: v.only, maxFiles: num(v["max-files"], "--max-files") };
  const checking = Object.values(rules).some(Boolean);
  if (checking && !v.scope) throw new DpekError("file limits require dpek impact --scope");
  for (const pattern of [...(v.keep ?? []), ...(v.only ?? [])])
    if (!pattern.trim() || /^(?:[\\/]|[a-z]:)|(?:^|[\\/])\.{1,2}(?:[\\/]|$)/i.test(pattern))
      throw new DpekError("use a repository-relative glob with --keep or --only, e.g. 'src/**'");
  const result = changeImpact(ctx, { story: num(v.story, "--story"), base: v.base });
  const lang = outputLanguage(ctx.cwd);
  const scope = v.scope ? changeScope(result, lang, checking ? rules : undefined) : undefined;
  const references = v.references ? yamlReferences(result) : undefined;
  if (v.json) ctx.out(JSON.stringify({ ...(scope?.data ?? result), references }));
  else ctx.out([scope?.text ?? formatChangeImpact(result, lang), ...(references ? referenceLines(references) : [])].join("\n"));
  if (scope?.data.check?.ok === false) throw Object.assign(new DpekError("scope limits exceeded or comparison incomplete"), { quiet: true });
}
