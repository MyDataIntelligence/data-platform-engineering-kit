import { parseArgs } from "node:util";
import { refreshTokenNow } from "../lib/auth.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";

/** dpek token refresh --resource <r> --cache <file> [--subscription <id> | --tenant <id>]: renews a cached az token (started detached by dpek itself). */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const v = parseArgs({ args: argv.slice(1), options: { resource: { type: "string" }, cache: { type: "string" }, subscription: { type: "string" }, tenant: { type: "string" } } }).values;
  if (argv[0] !== "refresh" || !v.resource || !v.cache) throw new DpekError("usage: dpek token refresh --resource <resource> --cache <file>");
  refreshTokenNow(ctx.env, v.resource, v.cache, Date.now, { subscription: v.subscription, tenant: v.tenant });
}
