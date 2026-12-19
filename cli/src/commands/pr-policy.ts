import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { parseFlags } from "../lib/cliargs.js";
import { prChecks, prRequeue } from "../lib/policy.js";
import { prRefOrBranch } from "../lib/prRef.js";

export const PR_POLICY_SUBS = ["checks", "requeue"];

/** dpek pr checks [--pr N] | pr requeue [--pr N] [--policy build]; no --pr: the open PR of the current branch */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const v = parseFlags(rest, { pr: { type: "string" }, policy: { type: "string" }, json: { type: "boolean" } });
  if (sub !== "checks" && sub !== "requeue") throw new DpekError("usage: dpek pr checks|requeue [--pr <n>]");
  const pr = await prRefOrBranch(ctx, typeof v.pr === "string" ? v.pr : undefined);
  if (sub === "checks") return void ctx.out(await prChecks(ctx, { pr, json: !!v.json }));
  ctx.out(await prRequeue(ctx, { pr, policy: v.policy as string | undefined, json: !!v.json }));
}
