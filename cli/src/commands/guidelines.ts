import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "../lib/args.js";
import { withCommentChoice, type Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { guidelinesCheck, guidelinesLint, guidelinesShow } from "../lib/guidelines.js";
import { reportInit, runGuidelinesInit } from "../lib/init.js";

export const USAGE = "usage: dpek guidelines show --paths <file>[,<file>...] [--prevent <topic>] [--full] [--json] | guidelines check [--base <branch>] [--full] [--json] | guidelines lint [--json] | guidelines init [--only python,logging,...] [--language nl|en] [--no-pr] [--yes-comment]\n" +
  "dpek guidelines keep '<one sentence>' --topic <architecture|python|...> [--applies-to <glob>] [--check 'forbid \"<regex>\" in <glob>'] [--answers <id>] [--separate] | keep '<new text>' --replaces <id|file:line>[,<id>...]   (a principle the user decided, into .github/guidelines/<topic>.md of this repository; at most 8 per topic, --replaces with several ids merges them; it goes with the next commit. --stdin or --text-file <file> instead of the text)\n" +
  "dpek guidelines drop <id|file:line>   (a rule that no longer holds)\n" +
  "dpek guidelines review [--yes <id>,...] [--no <id>,...] [--json]   (what is worth a question: rules that no longer fit the code, corrections said in several chats; --yes writes the proposed text, --no never asks again)\n" +
  "dpek guidelines status [--line] [--json]   (how many rules, read by an agent or not, what waits for an answer; --line: one line for a status bar)";

/** Exit code 1 after the findings were printed: the check found violations on the changed lines. */
class Violations extends DpekError {
  readonly exitCode = 1;
}

/**
 * dpek guidelines show: the rules for the files you are about to change (AGENTS.md nearest first, CLAUDE.md, copilot
 * instructions, .instructions.md with applyTo, team.yaml guidelines). dpek guidelines check: the changed files and lines of
 * the branch against its target, the team's linters on them, and the rules for those files; exit 1 on violations.
 */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const p = parse(rest, { stdin: { type: "boolean" }, prevent: { type: "string" }, paths: { type: "string", multiple: true }, base: { type: "string" }, json: { type: "boolean" }, full: { type: "boolean" }, only: { type: "string" }, language: { type: "string" }, "no-pr": { type: "boolean" }, "yes-comment": { type: "boolean" }, repo: { type: "string" }, topic: { type: "string" }, "applies-to": { type: "string" }, replaces: { type: "string" }, check: { type: "string" }, answers: { type: "string" }, separate: { type: "boolean" }, "text-file": { type: "string" }, yes: { type: "string" }, no: { type: "string" }, line: { type: "boolean" } }, true);
  const query = p.values.prevent;
  if (query !== undefined && sub !== "show") throw new DpekError("--prevent belongs to dpek guidelines show");
  if (sub === "show") {
    const paths = [...(p.values.paths ?? []), ...p.positionals].flatMap((s) => String(s).split(",")).map((s) => s.trim()).filter(Boolean);
    const options = { paths, json: p.values.json, full: !!p.values.full };
    if (query === undefined) return void ctx.out(guidelinesShow(ctx, options));
    // Keep private evidence separate from the rule cache, including on repeated reads.
    const { preventionReport, formatPrevention } = await import("../lib/prevention.js");
    const prevention = preventionReport(ctx.env, query);
    const rules = guidelinesShow(ctx, options);
    return void ctx.out(options.json ? JSON.stringify({ ...JSON.parse(rules), prevention }) : rules + "\n\n" + formatPrevention(prevention, !options.full));
  }
  if (sub === "check") {
    const r = await guidelinesCheck(ctx, { base: p.values.base, json: p.values.json, full: !!p.values.full });
    ctx.out(r.text);
    // a test switched off to get green: one fact line next to the findings (it does not change the exit code)
    // against the same branch point as the check (from the same diff): only tests this branch switched off, never those it inherited
    if (!p.values.json) {
      const note = (await import("../lib/testGuard.js")).switchedOffNote(r.switchedOff);
      if (note) ctx.out(note);
    }
    if (r.code !== 0 && !p.values.json) throw new Violations("guideline violations on the changed lines: fix them, then run dpek guidelines check again");
    return;
  }
  if (sub === "init") {
    const only = String(p.values.only ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const r = await runGuidelinesInit(withCommentChoice(ctx, p.values), { repo: p.values.repo as string | undefined, noPr: !!p.values["no-pr"], language: p.values.language as string | undefined, only: only.length ? only : undefined });
    for (const l of reportInit(r)) ctx.out(l);
    return;
  }
  if (sub === "keep" || sub === "drop" || sub === "review" || sub === "status") {
    const K = await import("../lib/guidelinesKeep.js");
    const v = p.values as Record<string, string | boolean | undefined>;
    const str = (k: string) => (typeof v[k] === "string" ? (v[k] as string) : undefined);
    const out = (data: unknown, text: string) => ctx.out(v.json ? JSON.stringify(data) : text);
    if (sub === "keep") {
      const file = str("text-file");
      if (v.stdin && (file || p.positionals.length)) throw new DpekError("use only --stdin for the rule");
      const input = v.stdin ? (ctx.stdin ? ctx.stdin() : process.stdin.isTTY ? "" : readFileSync(0, "utf8")) : undefined;
      if (file && !existsSync(resolve(ctx.cwd, file))) throw new DpekError(`file not found: ${file}`);
      const r = K.keepRule(ctx, { text: input ?? (file ? readFileSync(resolve(ctx.cwd, file), "utf8") : p.positionals.join(" ")), topic: str("topic"), appliesTo: str("applies-to"), replaces: str("replaces"), check: str("check"), answers: str("answers"), separate: !!v.separate });
      return out(r, `${r.was ? "changed" : "kept"}: ${r.file}:${r.line}: ${r.text}${r.written.length > 1 ? `\nnew: ${r.written.slice(1).join(", ")} (so agents get it)` : ""}\nIt goes with the next commit; agents get it from now on (dpek guidelines show).`);
    }
    if (sub === "drop") {
      if (!p.positionals[0]) throw new DpekError("dpek guidelines drop <id|file:line>");
      const r = K.dropRepoRule(ctx, String(p.positionals[0]));
      return out(r, `taken out of ${r.file}: ${r.text}\nIt goes with the next commit.`);
    }
    if (sub === "status") {
      const s = K.guidelinesStatus(ctx);
      return out(s, v.line ? K.statusText(ctx) : `${s.rules} rule(s) of this repository; ${s.read ? "read by an agent in the last 8 hours" : "not read by an agent in the last 8 hours (dpek guidelines show)"}; ${s.open} thing(s) to settle${s.open ? ": dpek guidelines review" : ""}`);
    }
    const ids = (k: string) => (str(k) ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (ids("yes").length || ids("no").length) {
      const done = K.settle(ctx, { yes: ids("yes"), no: ids("no") });
      return out({ done }, done.join("\n"));
    }
    const r = await K.reviewItems(ctx);
    return out(r, K.formatReview(r));
  }
  if (sub === "lint") {
    const r = guidelinesLint(ctx, { json: p.values.json });
    ctx.out(r.text);
    if (r.code !== 0 && !p.values.json) throw new Violations("fix the guidance files so their rules reach the agent, then run dpek guidelines lint again");
    return;
  }
  throw new DpekError(USAGE);
}
