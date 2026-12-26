/**
 * `dpek <command> [<sub>] --help`: short usage for every command, so an agent that asks for help gets the one line it needs
 * (one agent step costs ~50k cached input tokens; a 7 KB help text on top of that is waste). Loaded only for --help and errors.
 *
 * The lines come from the table of commands (commandTable.ts). `formatHelp` turns them into a short answer: one subcommand's
 * lines, or the list of subcommands with an example.
 */

import { actionsOf, deeperOf, EXAMPLES, rowsFor, rowsOf, splitTop, SUB_EXAMPLES, SUBS, type Row } from "./commandTable.js";

export const HELP_MAX_BYTES = 600;

const bytes = (s: string) => Buffer.byteLength(s, "utf8");

function cap(lines: string[], max = HELP_MAX_BYTES): string {
  const out: string[] = [];
  for (const l of lines) {
    if (bytes([...out, l].join("\n")) > max) break;
    out.push(l);
  }
  return (out.length ? out : [lines[0].slice(0, max)]).join("\n");
}

/** Rows that share an explanation (one usage line with " | ") show it once, after the last of them. */
const once = (rows: { line: string; more: string[] }[]) => rows.map((r, i) => ({ line: r.line, more: rows.slice(i + 1).some((x) => x.more === r.more) ? [] : r.more }));

/** The usage part of a line, without its explanation ("dpek x list   (lists them)" -> "dpek x list"); flag lines stay. */
const usageOnly = (line: string) => line.replace(/(?<=\S) {3,}\S.*$/gm, "");

/**
 * Usage lines are never dropped (an agent that misses a flag guesses one): explanations fill what the size limit leaves, those
 * on a usage line first, and a cut is named with the call that shows it all. undefined: not even the usage lines fit.
 */
function fit(rows: { line: string; more: string[] }[], tail: string[], full: string): string | undefined {
  rows = once(rows);
  const all = [...rows.flatMap((r) => [r.line, ...r.more]), ...tail];
  if (bytes(all.join("\n")) <= HELP_MAX_BYTES) return all.join("\n");
  const pointer = `(more: ${full})`;
  const lines = rows.map((r) => usageOnly(r.line));
  let left = HELP_MAX_BYTES - bytes([...lines, ...tail, pointer].join("\n"));
  if (left < 0) return undefined;
  rows.forEach((r, i) => {
    const extra = bytes(r.line) - bytes(lines[i]);
    if (extra <= left) (lines[i] = r.line), (left -= extra);
  });
  const out: string[] = [];
  rows.forEach((r, i) => {
    out.push(lines[i]);
    for (const m of r.more) if (bytes(m) + 1 <= left) (out.push(m), (left -= bytes(m) + 1));
  });
  return [...out, ...tail, pointer].join("\n");
}

/** A common row in the help of one subcommand: a shared "<a|b>" line names that subcommand. */
const commonLine = (r: Row, sub: string) => usageOnly(r.shallow ? r.line.replace(/^(dpek \S+ )<[^>\s]+>/, `$1${sub}`) : r.line);

/**
 * The help for `dpek <cmd> [sub [sub2]]`: the lines of that subcommand, or (without a sub) the whole usage when it is short,
 * else the subcommand names, the flag-only lines and the example. `full`: everything, without the size limit. undefined: the
 * sub has no line in the usage.
 */
export function formatHelp(cmd: string, rows: Row[], o: { sub?: string; sub2?: string; example?: string; full?: boolean } = {}): string | undefined {
  const ex = o.example ? [`example: ${o.example}`] : [];
  if (o.sub) {
    const hit = rowsFor(rows, o.sub, o.sub2);
    const own = hit.filter((r) => !r.common);
    if (!own.length) return undefined;
    const narrowed = !!o.sub2 && own.length < rowsFor(rows, o.sub).filter((r) => !r.common).length;
    const at = `dpek ${cmd} ${o.sub}${narrowed ? ` ${o.sub2}` : ""}`;
    // a row for "a|b" explains both: its explanation only when it is the one row
    const shown = own.map((e) => ({ line: e.line, more: own.length === 1 || e.subs.length === 1 ? e.more : [] }));
    const tail = [...hit.filter((r) => r.common).map((r) => commonLine(r, o.sub!)), ...(o.example?.startsWith(`dpek ${cmd} ${o.sub}`) ? ex : [])];
    if (o.full) return [...once(shown).flatMap((r) => [r.line, ...r.more]), ...tail].join("\n");
    const text = fit(shown, tail, `${at} --help --full`);
    if (text) return text;
    // deeper actions that do not fit: their names (each one's --help has its flags), the other rows with what fits of their text
    const deeper = narrowed ? [] : deeperOf(own);
    if (deeper.length > 1) {
      const flat = [...shown.filter((r) => !actionsOf(r)), { line: `${at} <${deeper.join("|")}> [flags]`, more: [] }];
      const ones = `flags of one: ${at} <sub> --help`;
      return fit(flat, [...tail, ones], `${at} --help --full`) ?? [...flat.map((r) => usageOnly(r.line)), ...tail, ones, `(more: ${at} --help --full)`].join("\n");
    }
    return [...own.map((r) => usageOnly(r.line)), ...tail, `(more: ${at} --help --full)`].join("\n");
  }
  if (o.full) return [...once(rows).flatMap((e) => [e.line, ...e.more]), ...ex].join("\n");
  const subs = SUBS[cmd] ?? [];
  const text = fit(rows, ex, subs.length ? `dpek ${cmd} <sub> --help` : `dpek ${cmd} --help --full`);
  if (text) return text;
  if (!subs.length) return [...rows.map((r) => usageOnly(r.line)), ...ex, `(more: dpek ${cmd} --help --full)`].join("\n");
  const flagOnly = rows.filter((e) => e.subs[0] === "").map((e) => usageOnly(e.line));
  return [`dpek ${cmd} <${subs.join("|")}> [flags]`, ...flagOnly, ...ex, `flags of one: dpek ${cmd} <sub> --help`].join("\n");
}

/** The usage line of one subcommand, for a parse error ("Unknown option ..."): one line, not the whole text. */
export function usageLine(rows: Row[], sub?: string, sub2?: string): string | undefined {
  const own = rows.filter((e) => !e.common);
  if (sub !== undefined) {
    const one = rowsFor(rows, sub, sub2).find((e) => !e.common);
    if (one) return one.line;
  }
  return own.length === 1 || own.every((e) => e.subs[0] === "") ? own[0]?.line : undefined;
}

/** At most `max` names close to `word`: a prefix, a contained name or a small edit distance (two letters swapped is one edit). */
export function suggest(word: string, candidates: string[], max = 3): string[] {
  const w = word.toLowerCase();
  const dist = (a: string, b: string): number => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    return d[a.length][b.length];
  };
  return candidates
    .map((c) => {
      const l = c.toLowerCase();
      const score = l.startsWith(w) || w.startsWith(l) ? 0 : l.includes(w) || w.includes(l) ? 1 : dist(w, l) <= Math.max(1, Math.floor(l.length / 3)) ? 2 + dist(w, l) : 99;
      return { c, score };
    })
    .filter((x) => x.score < 99)
    .sort((a, b) => a.score - b.score || a.c.localeCompare(b.c))
    .slice(0, max)
    .map((x) => x.c);
}

const PARSE_ERROR = /^(Unknown option|Option '[^']+' argument (missing|ambiguous)|Unexpected argument)/;

/** The first word of `args` when the command has subcommands (else it is a value: dpek explain pr), and the word after it. */
function subWords(cmd: string, args: string[]): { sub?: string; sub2?: string } {
  const word = (a: string | undefined) => (a && !a.startsWith("-") ? a : undefined);
  const sub = SUBS[cmd]?.length ? word(args[0]) : undefined;
  return { sub, sub2: sub ? word(args[1]) : undefined };
}

/**
 * A known option may identify the selected form of a command with several
 * usage lines (commit --pr and pr update --evidence-file, for example).
 * Choose only when all distinguishing options point to the same form.
 */
function optionUsage(rows: Row[], args: string[], sub?: string, sub2?: string): string | undefined {
  const forms = (sub ? rowsFor(rows, sub, sub2) : rows.filter((r) => r.subs[0] === "")).filter((r) => !r.common);
  if (forms.length < 2) return undefined;
  const separator = args.indexOf("--");
  const flags = args.slice(0, separator < 0 ? args.length : separator)
    .map((arg) => /^--([a-z][a-z0-9-]*)(?:=|$)/.exec(arg)?.[1])
    .filter((flag): flag is string => !!flag && flag !== "json");
  const byForm = forms.map((form) => new Set(usageOnly(form.line).match(/--[a-z][a-z0-9-]*/g) ?? []));
  let selected: Row | undefined;
  for (const flag of flags) {
    const owners = forms.filter((_, index) => byForm[index].has(`--${flag}`));
    if (owners.length !== 1) continue;
    if (selected && selected !== owners[0]) return undefined;
    selected = owners[0];
  }
  return selected?.line;
}

/**
 * A usage error made short: a parse error gets the one usage line of its subcommand (not node's advice about '--'),
 * a whole usage text becomes "did you mean" for an unknown subcommand, or the lines of the one it was for.
 */
export async function shortenUsageError(cmd: string, args: string[], message: string): Promise<string> {
  const rows = await rowsOf(cmd);
  if (!rows) return message;
  const { sub, sub2 } = subWords(cmd, args);
  if (PARSE_ERROR.test(message)) {
    const line = optionUsage(rows, args, sub, sub2) ?? usageLine(rows, sub, sub2);
    const ex = sub ? SUB_EXAMPLES[`${cmd} ${sub}`] : undefined;
    return `${message.replace(/\. To specify a positional argument[\s\S]*$/, "")}${line ? `\nusage: ${line}` : ""}${ex ? `\nexample: ${ex}` : ""}`;
  }
  if (!/^usage:/.test(message)) return message;
  const subs = SUBS[cmd] ?? [];
  if (sub && !subs.includes(sub)) return unknownSub(`dpek ${cmd}`, sub, subs, (s) => usageLine(rows, s));
  // a known subcommand whose own one-line usage names what is missing: 'usage: dpek preflight accept "<read step name>"',
  // 'usage: dpek worktree groups remove <name>'
  const own = message.replace(/^usage:\s*/, "");
  if (sub && !own.includes("\n") && own.startsWith(`dpek ${cmd} ${sub}`) && splitTop(own).length === 1) return message;
  // the action list of a usage text can be incomplete: a word the command's own message names is never "unknown"
  const deeper = sub && sub2 ? deeperOf(rowsFor(rows, sub)) : [];
  if (sub && sub2 && deeper.length && !deeper.includes(sub2) && !own.split(/[^\w-]+/).includes(sub2)) return unknownSub(`dpek ${cmd} ${sub}`, sub2, deeper, (s) => usageLine(rows, sub, s));
  if (!sub && LISTED[cmd]) return `usage: ${await LISTED[cmd]()}`;
  return `usage: ${formatHelp(cmd, rows, { sub, sub2 }) ?? formatHelp(cmd, rows)}`;
}

function unknownSub(of: string, word: string, subs: string[], lineOf: (s: string) => string | undefined): string {
  const near = suggest(word, subs);
  const line = near.length ? lineOf(near[0]) : undefined;
  return `unknown subcommand '${word}' of ${of}${near.length ? `; did you mean: ${near.join(", ")}?` : `; subcommands: ${subs.join(", ")}`}${line ? `\nusage: ${line}` : ""}`;
}

/**
 * Commands whose help is a list, one short line per subcommand with what it does (still under the size limit): an agent
 * that got only "dpek wiki <list|pages|...> [flags]" tried subcommand after subcommand to find the one that reads a page
 * by its link.
 */
const LISTED: Record<string, () => Promise<string>> = {
  wiki: async () => (await import("../commands/wiki.js")).WIKI_HELP,
};

/** Subcommands that are a command of their own: their list of subcommands, and the usage line of one of those. */
const NESTED: Record<string, () => Promise<{ list: string; usage: string }>> = {
  "wiki browse": async () => {
    const m = await import("../commands/wiki-browse.js");
    return { list: m.WIKI_BROWSE_HELP, usage: m.WIKI_BROWSE_USAGE };
  },
};

/** The line of one subcommand in a nested usage text ("  page   --project P ..."), as a full command. */
function nestedLine(prefix: string, usage: string, sub: string): string | undefined {
  const line = usage.split("\n").find((l) => l.trim().split(/\s+/)[0] === sub);
  return line ? `${prefix} ${line.trim().replace(/\s{2,}/g, " ")}` : undefined;
}

/** The help text for `dpek <cmd> [sub] --help [--full]`, or undefined when the command has none here. `sub2`: the word after the sub. */
export async function helpFor(cmd: string, sub?: string, sub2?: string, full = false): Promise<string | undefined> {
  const rows = await rowsOf(cmd);
  if (!rows) return undefined;
  const { sub: s, sub2: s2 } = subWords(cmd, [sub ?? "", sub2 ?? ""]);
  const nested = s ? NESTED[`${cmd} ${s}`] : undefined;
  if (nested) {
    const n = await nested();
    const one = s2 ? nestedLine(`dpek ${cmd} ${s}`, n.usage, s2) : undefined;
    return cap([one ?? n.list]);
  }
  if (!s && LISTED[cmd] && !full) return LISTED[cmd]();
  const top = () => formatHelp(cmd, rows, { example: EXAMPLES[cmd], full })!;
  if (!s) return top();
  const subs = SUBS[cmd] ?? [];
  if (subs.includes(s)) return formatHelp(cmd, rows, { sub: s, sub2: s2, example: SUB_EXAMPLES[`${cmd} ${s}`] || EXAMPLES[cmd], full }) ?? top();
  const near = suggest(s, subs);
  return `dpek ${cmd}: no subcommand '${s}'${near.length ? `; did you mean: ${near.join(", ")}?` : ""}\n${top()}`;
}
