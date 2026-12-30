import type { Ctx } from "../lib/context.js";
import { parseFlags } from "../lib/cliargs.js";
import { compareFiles } from "../lib/dataCompare.js";
import { DpekError } from "../lib/errors.js";
import { outputLanguage } from "../lib/language.js";

export const DATA_USAGE = "dpek data compare --before FILE --after FILE --key id[,id2] [--current col] [--from col --to col] [--watermark col] [--ignore col,...] [--idempotent] [--json]";

// the metric and check names are fixed identifiers (the same in the JSON report); only the sentences follow the team
const TEXT = {
  en: {
    title: "Data comparison", passed: "passed", failed: "failed", identical: "identical", changed: "changed", error: "data comparison failed",
    columns: "Distinct affected columns", pairs: "Key/column pairs with a higher null share",
  },
  nl: {
    title: "Datavergelijking", passed: "geslaagd", failed: "mislukt", identical: "identiek", changed: "gewijzigd", error: "datavergelijking mislukt",
    columns: "Verschillende getroffen kolommen", pairs: "Combinaties van sleutel en kolom met een hoger aandeel nulls",
  },
} as const;

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub === "--help" || rest.includes("--help")) return ctx.out("usage: " + DATA_USAGE);
  if (sub !== "compare") throw new DpekError("usage: " + DATA_USAGE);
  const str = { type: "string" } as const;
  const v = parseFlags(rest, {
    before: str, after: str, key: str, current: str, from: str, to: str, watermark: str, ignore: str,
    idempotent: { type: "boolean" }, json: { type: "boolean" },
  });
  if (!v.before || !v.after || !v.key) throw new DpekError("usage: " + DATA_USAGE);
  const report = compareFiles(ctx.cwd, String(v.before), String(v.after), {
    key: String(v.key), current: v.current as string | undefined, from: v.from as string | undefined,
    to: v.to as string | undefined, watermark: v.watermark as string | undefined, ignore: v.ignore as string | undefined,
    idempotent: !!v.idempotent,
  });
  const T = TEXT[outputLanguage(ctx.cwd)];
  ctx.out(v.json ? JSON.stringify(report) : [
    `${T.title} ${report.passed ? T.passed : T.failed} (${report.identical ? T.identical : T.changed})`,
    ...Object.entries(report.metrics)
      .filter(([name, count]) => name === "beforeRows" || name === "afterRows" || count > 0)
      .map(([name, count]) => name + ": " + count),
  ].join("\n"));
  if (!report.passed) {
    const { nullRegressions, nullRegressionPairs } = report.metrics;
    if (nullRegressionPairs > nullRegressions)
      ctx.err(`dpek: ${T.columns} (nullRegressions) = ${nullRegressions}. ${T.pairs} (nullRegressionPairs) = ${nullRegressionPairs}.`);
    throw new DpekError(T.error + ": " + report.failures.join(", "));
  }
}
