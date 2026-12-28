import { num, parse } from "../lib/args.js";
import { batch, type Runner } from "../lib/batch.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  if (ctx.batch) throw new DpekError("--run needs a dpek subcommand (not batch)");
  const v = parse(argv, {
    select: { type: "string" },
    run: { type: "string" },
    parallel: { type: "string" },
    "retry-failed": { type: "string" },
    json: { type: "boolean" },
  }).values;
  // In-process runner: every target runs one dpek command with its own captured output.
  const runner: Runner = async (args) => {
    const { main } = await import("../router.js");
    const lines: string[] = [];
    const code = await main(args, { ...ctx, batch: v["retry-failed"] ? "retry" : "run", out: (l) => lines.push(l), err: (l) => lines.push(l) });
    return { code, output: lines.join("\n") };
  };
  await batch(ctx, { select: v.select, run: v.run, parallel: num(v.parallel, "--parallel"), retryFailed: v["retry-failed"], json: v.json }, runner);
}
