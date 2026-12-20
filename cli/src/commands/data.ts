import type { Ctx } from "../lib/context.js";
import { parseFlags } from "../lib/cliargs.js";
import { compareFiles } from "../lib/dataCompare.js";
import { DpekError } from "../lib/errors.js";

const usage = "usage: dpek data compare --before FILE --after FILE --key id[,id2] [--current col] [--from col --to col] [--watermark col] [--ignore col,...] [--idempotent] [--json]";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub === "--help" || rest.includes("--help")) return ctx.out(usage);
  if (sub !== "compare") throw new DpekError(usage);
  const str = { type: "string" } as const;
  const v = parseFlags(rest, {
    before: str, after: str, key: str, current: str, from: str, to: str, watermark: str, ignore: str,
    idempotent: { type: "boolean" }, json: { type: "boolean" },
  });
  if (!v.before || !v.after || !v.key) throw new DpekError(usage);
  const report = compareFiles(ctx.cwd, String(v.before), String(v.after), {
    key: String(v.key), current: v.current as string | undefined, from: v.from as string | undefined,
    to: v.to as string | undefined, watermark: v.watermark as string | undefined, ignore: v.ignore as string | undefined,
    idempotent: !!v.idempotent,
  });
  ctx.out(v.json ? JSON.stringify(report) : [
    "Data comparison " + (report.passed ? "passed" : "failed") + (report.identical ? " (identical)" : " (changed)"),
    ...Object.entries(report.metrics).map(([name, count]) => name + ": " + count),
  ].join("\n"));
  if (!report.passed) throw new DpekError("data comparison failed: " + report.failures.join(", "));
}
