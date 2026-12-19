import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { acceptRule, activeRules, contradictions, prefKey, prefsFile, readPrefs, syncAgentFiles, writePrefs, type Pref, type Prefs } from "../lib/prefs.js";

export const PREFS_USAGE = `dpek prefs list [--all] [--json]   (your own rules on this PC and the proposals from what you said in your chats)
dpek prefs accept <n>    (make proposal n one of your own rules: every agent gets it before it writes, in every repository)
dpek prefs reject <n>    (never propose it again)
dpek prefs add "<rule>"  (a rule of your own, directly)
dpek prefs edit <n> "<new words>"
dpek prefs remove <n>
dpek prefs share <n>     (propose it to the team: a pull request to the team's guideline file, run in the team repository)`;

const quote = (s: string) => `"${s}"`;
function line(r: Pref): string {
  const chats = new Set(r.said.map((s) => s.session)).size;
  const by = r.contradictedBy ? ` (overruled by your newer rule ${r.contradictedBy}: dpek prefs remove ${r.id})` : "";
  const where = chats ? `, said in ${chats} chat(s)` : "";
  const shared = r.sharedPr ? `, proposed to the team: ${r.sharedPr}` : "";
  return `${String(r.id).padStart(3)}  ${r.status.padEnd(8)} ${quote(r.text)}${where}${shared}${by}`;
}

function find(p: Prefs, id: string | undefined): Pref {
  const r = p.rules.find((x) => String(x.id) === String(id ?? "").replace(/^#/, ""));
  if (!r) throw new DpekError(`no rule or proposal ${id ?? ""} (dpek prefs list --all shows the numbers)`);
  return r;
}

/** dpek prefs: the user's own standing rules, learned from their chats; local, to the team only on request. */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const v = parse(rest, { all: { type: "boolean" }, json: { type: "boolean" } }, true);
  const pos = v.positionals.map(String);
  const at = new Date((ctx.now ?? Date.now)()).toISOString();
  const p = readPrefs(ctx.env);
  const save = (): string[] => (writePrefs(ctx.env, p), syncAgentFiles(ctx.env, p));

  if (sub === "list" || sub === undefined) {
    const rows = v.values.all ? p.rules : p.rules.filter((r) => r.status === "accepted" || r.status === "proposed");
    if (v.values.json) return void ctx.out(JSON.stringify({ file: prefsFile(ctx.env), rules: rows, active: activeRules(p).map((r) => r.text) }));
    if (!rows.length) return void ctx.out(`no rules of your own yet; a correction you give in two chats becomes a proposal (${prefsFile(ctx.env)})`);
    ctx.out("number, status, your words:");
    for (const r of rows) ctx.out(line(r));
    for (const [older, newer] of contradictions(p)) ctx.out(`rule ${older.id} and ${newer.id} say the opposite; the newer (${newer.id}) counts. Remove the old one: dpek prefs remove ${older.id}`);
    return;
  }
  if (sub === "accept") {
    const r = find(p, pos[0]);
    const older = acceptRule(p, r, at);
    r.told = true;
    save();
    ctx.out(`rule ${r.id} is one of your own rules now: ${quote(r.text)}. Every agent gets it before it writes (dpek guidelines show, and the global instruction file of opencode, Codex and Claude Code on this PC).`);
    if (older) ctx.out(`it says the opposite of your older rule ${older.id} (${quote(older.text)}); the newer one counts. Remove the old one: dpek prefs remove ${older.id}`);
    return;
  }
  if (sub === "reject") {
    const r = find(p, pos[0]);
    r.status = "rejected";
    r.told = true;
    save();
    return void ctx.out(`${quote(r.text)} will not be proposed again`);
  }
  if (sub === "add") {
    const text = pos.join(" ").replace(/\s+/g, " ").trim();
    if (!text) throw new DpekError('dpek prefs add needs the rule: dpek prefs add "geen unit tests toevoegen"');
    if (text.length > 300) throw new DpekError("a rule is one sentence (at most 300 characters)");
    const key = prefKey(text);
    let r = p.rules.find((x) => x.key === key);
    if (!r) p.rules.push((r = { id: p.nextId++, text, key, status: "seen", said: [] }));
    r.text = text;
    const older = acceptRule(p, r, at);
    save();
    ctx.out(`rule ${r.id} added: ${quote(text)}`);
    if (older) ctx.out(`it says the opposite of your older rule ${older.id} (${quote(older.text)}); the newer one counts. Remove the old one: dpek prefs remove ${older.id}`);
    return;
  }
  if (sub === "edit") {
    const r = find(p, pos[0]);
    const text = pos.slice(1).join(" ").replace(/\s+/g, " ").trim();
    if (!text) throw new DpekError(`dpek prefs edit needs the new words: dpek prefs edit ${r.id} "<rule>"`);
    r.text = text;
    r.key = prefKey(text);
    if (r.status === "accepted") acceptRule(p, r, at);
    save();
    return void ctx.out(`rule ${r.id} now reads: ${quote(text)}`);
  }
  if (sub === "remove") {
    const r = find(p, pos[0]);
    p.rules = p.rules.filter((x) => x !== r);
    for (const x of p.rules) if (x.contradictedBy === r.id) delete x.contradictedBy;
    save();
    return void ctx.out(`rule ${r.id} removed: ${quote(r.text)}`);
  }
  if (sub === "share") {
    const r = find(p, pos[0]);
    const out = await (await import("../lib/teamLearn.js")).teamLearn(ctx, { rule: r.text, json: true });
    const res = JSON.parse(out) as { file: string; changed: boolean; pr?: string };
    if (!res.changed) return void ctx.out(`that rule is already in the team's ${res.file}`);
    const pr = (r.sharedPr = res.pr ?? "");
    writePrefs(ctx.env, p);
    return void ctx.out(`proposed to the team in ${res.file}: ${pr} (it counts for the team once the pull request is merged; it stays one of your own rules)`);
  }
  throw new DpekError(`usage:\n${PREFS_USAGE}`);
}
