import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import {
  budgetLine, budgetState, changeBudget, checkBudget, dollars, monthlyBudget, monthLine, monthUsage,
  parseDollars, parsePercent, percentOfMonth, percentText, readUsage, setBudget, setMonthlyBudget, validBudgetSession,
} from "../lib/budget.js";
import { trace } from "../lib/trace.js";
import { where } from "../lib/newChat.js";

export const BUDGET_USAGE =
  "dpek budget check --session <id> --json   (OpenCode model request)\n" +
  "dpek budget show [--json]   (default, usage, limit and method)\n" +
  "dpek budget monthly [<USD>|off] [--json]   (personal monthly budget, no chat limit)\n" +
  "dpek budget convert <USD> [--json]   (share of the month, no changes)\n" +
  "dpek budget set <percent> [--json]   (this chat, e.g. 5%)\n" +
  "dpek budget set --usd <amount> [--json]   (or a quoted amount like '$5')\n" +
  "dpek budget edit <percent> | --usd <amount> [--session <id>] [--json]   (keep the original reading)\n" +
  "dpek budget raise [--json]   (add the same step)\n" +
  "dpek budget off [--json]   (this chat only)";

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const { positionals, values: v } = parse(argv, { json: { type: "boolean" }, usd: { type: "string", multiple: true }, session: { type: "string" } }, true);
  const [sub = "show", ...args] = positionals;
  const setting = sub === "set" || sub === "edit";
  if (v.session !== undefined) {
    if (!validBudgetSession(v.session) || !["set", "edit", "raise", "off", "show", "check"].includes(sub))
      throw new DpekError("--session needs an OpenCode session ID and a chat budget action");
    ctx = { ...ctx, budgetSession: v.session };
  }
  if (v.usd && (!setting || args.length || v.usd.length !== 1)) throw new DpekError("give one amount, e.g. dpek budget set --usd 5");
  if (args.length > 1 && !(args.length === 2 && /^(?:usd|\$)$/i.test(args[1]))) throw new DpekError(BUDGET_USAGE);
  const value = args.length ? args.join(" ") : undefined;
  if (sub === "check") {
    if (!v.session || !v.json || args.length) throw new DpekError("use dpek budget check --session <id> --json");
    if (trace.dryRun) return void trace.plan("would check the chat budget");
    return void ctx.out(JSON.stringify({ budget: (await checkBudget(ctx)) ?? null }));
  }
  let nl = false;
  try {
    nl = where(ctx).lang === "nl";
  } catch {
    /* English */
  }
  const preview = (limit?: unknown) => {
    trace.plan(`budget ${sub}${limit === undefined ? "" : ` ${JSON.stringify(limit)}`}`);
    if (v.json) ctx.out(JSON.stringify({ dryRun: true, action: sub, limit }));
  };
  if (sub === "monthly") {
    if (value !== undefined) {
      const proposed = value === "off" ? undefined : parseDollars(value);
      if (trace.dryRun) return preview({ monthlyBudgetUsd: proposed ?? null });
      setMonthlyBudget(ctx.env, proposed);
    }
    const monthlyBudgetUsd = monthlyBudget(ctx.env);
    if (v.json) return void ctx.out(JSON.stringify({ monthlyBudgetUsd: monthlyBudgetUsd ?? null }));
    const example = monthlyBudgetUsd && Number.isInteger(monthlyBudgetUsd) ? ` · 1% = ${dollars(monthlyBudgetUsd / 100, nl)}` : "";
    return void ctx.out(monthlyBudgetUsd === undefined
      ? (nl ? "Geen maandbudget in dollars." : "No monthly budget in dollars.")
      : `${nl ? "Maandbudget" : "Monthly budget"} ${dollars(monthlyBudgetUsd, nl)}${example}`);
  }
  let limit: number | { amountUsd: number; monthlyBudgetUsd: number } | undefined;
  if (sub === "convert" || (setting && (v.usd || /\$|usd/i.test(value ?? "")))) {
    const amountUsd = parseDollars(v.usd?.[0] ?? value ?? "", !!v.usd);
    const monthlyBudgetUsd = monthlyBudget(ctx.env);
    if (!monthlyBudgetUsd) throw new DpekError("set a personal monthly budget first, e.g. dpek budget monthly 100");
    if (sub === "convert") {
      const percent = percentOfMonth(amountUsd, monthlyBudgetUsd);
      return void ctx.out(v.json ? JSON.stringify({ amountUsd, monthlyBudgetUsd, percent })
        : `${dollars(amountUsd, nl)} = ${percentText(percent, nl)} ${nl ? "van" : "of"} ${dollars(monthlyBudgetUsd, nl)}`);
    }
    if (amountUsd > monthlyBudgetUsd) throw new DpekError("the chat limit exceeds the monthly budget");
    limit = { amountUsd, monthlyBudgetUsd };
  } else if (setting) {
    if (!value) throw new DpekError("give the limit, e.g. dpek budget set 5% or dpek budget set --usd 5");
    limit = parsePercent(value);
  } else if (value !== undefined || !["show", "raise", "off"].includes(sub)) throw new DpekError(BUDGET_USAGE);

  if (trace.dryRun && sub !== "show") return preview(limit);
  const r = limit !== undefined ? await setBudget(ctx, limit, sub === "edit")
    : sub === "raise" || sub === "off" ? await changeBudget(ctx, sub)
    : await budgetState(ctx, { fresh: true });
  const monthlyBudgetUsd = !r.b && monthlyBudget(ctx.env);
  if (monthlyBudgetUsd) {
    // A month alone never starts tracking every chat. Only an explicit show reads usage.
    const monthly = monthUsage(monthlyBudgetUsd, await readUsage(ctx, { fresh: true }));
    return void ctx.out(v.json ? JSON.stringify({ budget: null, state: null, monthly })
      : `${monthLine(monthly, nl)} · ${nl ? "geen grens voor deze chat" : "no chat limit"}`);
  }
  ctx.out(v.json ? JSON.stringify({ budget: r.b ?? null, state: r.s ?? null }) : budgetLine(r.s, nl));
}
