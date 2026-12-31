import { readFileSync } from "node:fs";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { trace } from "../lib/trace.js";
import { cleanUntrusted } from "../lib/untrusted.js";
import {
  opencodeRuleIds, acceptRule, activeRules, contradictions, explicit, knownScope, feedback, learning, matchesRule, observe, prefsFile, profile,
  question, readPrefs, releaseReplaced, ruleLine, scopeLabel, sessions, syncAgentFiles, withPrefs, writePrefs, type Pref, type Prefs,
} from "../lib/prefs.js";

export const PREFS_USAGE = `dpek prefs profile [--for <command>] [--project] [--json]   (your defaults and proposals, with the number of chats behind each)
dpek prefs mode [ask|auto|off] [--after <2-20>] [--json]   (ask first by default, auto for recognised styles only)
dpek prefs learn "<feedback>" [--session <id>] [--for <command>] [--json]   (one observation per chat)
dpek prefs list [--all] [--json]   (your own rules on this PC and the proposals from your chats)
dpek prefs accept <n> [--json]    (use it as a personal default)
dpek prefs once <n> [--json]      (only this time, forget the evidence)
dpek prefs reject <n> [--json]    (never propose it again)
dpek prefs context --session <id> [agents|skills|both on|off] --json   (OpenCode project context in this checkout)
dpek prefs scan --stdin --json   (preview a JSON list of user messages without learning)
dpek prefs add "<rule>"|--stdin [--for <command>] [--json]   (set a preference directly)
dpek prefs edit <n> "<new words>"|--stdin [--for <command>] [--json]
dpek prefs remove <n> [--json]
dpek prefs reset --yes [--json]   (forget observations, proposals, rejections and automatic choices, keep confirmed rules)
dpek prefs share <n>     (propose it to the team in a pull request)`;

function line(r: Pref): string {
  const chats = sessions(r);
  const by = r.contradictedBy ? ` (overruled by your newer rule ${r.contradictedBy}: dpek prefs remove ${r.id})` : "";
  const where = chats ? `, said in ${chats} chat(s)` : "";
  const shared = r.sharedPr ? `, proposed to the team: ${r.sharedPr}` : "";
  return `${String(r.id).padStart(3)}  ${r.status.padEnd(8)} "${ruleLine(r)}"${where}${shared}${by}`;
}

function find(p: Prefs, id: string | undefined): Pref {
  const r = p.rules.find((x) => String(x.id) === String(id ?? "").replace(/^#/, ""));
  if (!r) throw new DpekError(`no rule or proposal ${id ?? ""} (dpek prefs list --all shows the numbers)`);
  return r;
}

function checkScope(scope?: string) {
  if (scope !== undefined && !knownScope(scope)) throw new DpekError("choose a dpek command or slash command, e.g. --for standup or --for /story-start");
  return scope;
}

function showProfile(ctx: Ctx, p: Prefs, scope?: string) {
  const view = profile(ctx.env, p, scope);
  const where = scope && scopeLabel(scope);
  const mode = view.mode === "auto" ? "automatic after " + view.after + " chats" : view.mode === "ask" ? "ask first" : "learning off";
  ctx.out(`Personal preferences${where ? " for " + (where === scope ? "dpek " + where : where) : ""} · ${mode} · local only`);
  if (view.proposed.length) {
    const [first, ...others] = view.proposed;
    ctx.out(`Suggestions · ${view.proposed.length}`);
    ctx.out(question(p, find(p, String(first.id))));
    for (const r of others) ctx.out(`  #${r.id}  ${r.scopeLabel ?? "general"} · ${r.text}  (${r.chats} chats)`);
  }
  ctx.out(`Active · ${view.active.length}`);
  for (const r of view.active) ctx.out(`  #${r.id}  ${r.scopeLabel ?? "general"} · ${r.text}  (${r.source === "auto" ? "automatic" : "confirmed"}${r.chats ? ", " + r.chats + " chats" : ""})`);
  if (view.seen) ctx.out(`Observed · ${view.seen} inactive (dpek prefs list --all)`);
  for (const r of view.observed) ctx.out(`  #${r.id}  ${r.scopeLabel ?? "general"} · ${r.text}  (${r.chats}/${r.needed} chats)`);
  if (!view.active.length && !view.proposed.length && !view.seen && view.mode !== "off") ctx.out('Say what you prefer in two chats or set it now with dpek prefs add "Use bullet points."');
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub = "list", ...rest] = argv;
  const { positionals, values: v } = parse(rest, {
    project: { type: "boolean" }, all: { type: "boolean" }, json: { type: "boolean" }, yes: { type: "boolean" }, for: { type: "string" }, stdin: { type: "boolean" },
    session: { type: "string" }, after: { type: "string" },
  }, true);
  const pos: string[] = [...positionals];
  const scope = checkScope(v.for?.toLowerCase().trim().replace(/^\//, ""));
  if (v.project && (sub !== "profile" || !v.json || scope)) throw new DpekError("use dpek prefs profile --project --json");
  if (sub === "context") {
    const [target, choice] = pos;
    if (!v.json || !v.session || v.stdin || v.after || v.all || v.yes || scope || (pos.length &&
        (pos.length !== 2 || !["agents", "skills", "both"].includes(target) || !["on", "off"].includes(choice)))) {
      throw new DpekError("use dpek prefs context --session <id> [agents|skills|both on|off] --json");
    }
    const { projectContext } = await import("../lib/projectContext.js");
    const enabled = choice === "on";
    ctx.out(JSON.stringify(projectContext(ctx, v.session, {
      ...(target === "agents" || target === "both" ? { agents: enabled } : {}),
      ...(target === "skills" || target === "both" ? { skills: enabled } : {}),
    })));
    return;
  }
  const singleId = ["accept", "once", "reject", "remove", "share"].includes(sub);
  if ((singleId && pos.length !== 1) || (["profile", "list", "reset"].includes(sub) && pos.length) ||
      (v.all && sub !== "list") || (v.yes && sub !== "reset") ||
      (scope && !["profile", "learn", "add", "edit"].includes(sub)) ||
      (v.after !== undefined && sub !== "mode") || (v.session !== undefined && sub !== "learn")) throw new DpekError(`usage:\n${PREFS_USAGE}`);
  const at = new Date((ctx.now ?? Date.now)()).toISOString();
  if (sub === "scan") {
    if (!v.stdin || !v.json || pos.length) throw new DpekError("use dpek prefs scan --stdin --json");
    const { scanChat } = await import("../lib/chatPreferences.js");
    const input = ctx.stdin ? ctx.stdin() : process.stdin.isTTY ? "" : readFileSync(0, "utf8");
    return ctx.out(JSON.stringify(scanChat(input, readPrefs(ctx.env, true), ctx.cwd)));
  }
  if (v.stdin) {
    if (sub === "add" ? pos.length > 0 : sub !== "edit" || pos.length !== 1) throw new DpekError("use dpek prefs add --stdin or dpek prefs edit <n> --stdin");
    pos.push(ctx.stdin ? ctx.stdin() : process.stdin.isTTY ? "" : readFileSync(0, "utf8"));
  }
  const json = (value: unknown) => ctx.out(JSON.stringify(value));
  const read = () => readPrefs(ctx.env, true);

  if (sub === "profile") {
    const p = read();
    if (v.project) {
      const { projectPreferences } = await import("../lib/guidelinesKeep.js");
      const data = profile(ctx.env, p);
      const included = new Set(opencodeRuleIds(ctx.env, p));
      const active = data.active.map((r) => ({ ...r, included: included.has(r.id) }));
      return json({ ...data, active, project: projectPreferences(ctx.cwd) });
    }
    return v.json ? json(profile(ctx.env, p, scope)) : showProfile(ctx, p, scope);
  }
  if (sub === "list") {
    const p = read();
    const rows = v.all ? p.rules : p.rules.filter((r) => r.status === "accepted" || r.status === "proposed");
    if (v.json) return json({ file: prefsFile(ctx.env), rules: rows, active: activeRules(p).map(ruleLine) });
    if (!rows.length) return ctx.out(`no rules of your own yet (dpek prefs profile, ${prefsFile(ctx.env)})`);
    ctx.out("number, status, your words:");
    for (const r of rows) ctx.out(line(r));
    for (const [older, newer] of contradictions(p)) ctx.out(`rule ${older.id} and ${newer.id} say the opposite; the newer (${newer.id}) counts. Remove the old one: dpek prefs remove ${older.id}`);
    return;
  }
  if (sub === "mode" && !pos.length && !v.after) {
    const l = learning(ctx.env, read());
    return v.json ? json(l) : ctx.out(`Learning mode · ${l.mode}${l.mode === "auto" ? " after " + l.after + " chats" : ""}`);
  }
  if (sub === "share") {
    const r = find(read(), pos[0]);
    if (r.status !== "accepted" || r.contradictedBy) throw new DpekError("only an active preference can be shared");
    const out = await (await import("../lib/teamLearn.js")).teamLearn(ctx, { rule: ruleLine(r), json: true });
    const res = JSON.parse(out) as { file: string; changed: boolean; pr?: string };
    if (res.changed && !trace.dryRun) withPrefs(ctx.env, (p) => {
      const current = p.rules.find((x) => x.id === r.id && x.key === r.key);
      if (current) {
        current.sharedPr = res.pr;
        writePrefs(ctx.env, p);
      }
    });
    if (v.json) return json(res);
    return ctx.out(res.changed ? `proposed to the team in ${res.file}: ${res.pr} (it counts for the team once the pull request is merged; it stays one of your own rules)` : `that rule is already in the team's ${res.file}`);
  }
  const modify = (p: Prefs) => {
    const hidden = new Set(p.rules.filter((r) => r.contradictedBy));
    const before = activeRules(p).map(ruleLine).join("\n");
    const save = (message: string, fallback?: number) => {
      const restored = activeRules(p).filter((r) => hidden.has(r) || r.id === fallback);
      for (const r of restored) message += `\nRule ${r.id} applies again: "${ruleLine(r)}"`;
      if (!trace.dryRun) {
        writePrefs(ctx.env, p);
        if (before !== activeRules(p).map(ruleLine).join("\n")) syncAgentFiles(ctx.env, p);
      }
      return v.json ? json({ ...profile(ctx.env, p), message, ...(restored.length ? { restored: restored.map((r) => r.id) } : {}) }) : ctx.out(message);
    };
    if (sub === "mode") {
      const mode = pos[0];
      if ((mode !== "auto" && mode !== "ask" && mode !== "off") || pos.length !== 1 || (v.after && mode !== "auto")) throw new DpekError("use dpek prefs mode ask|auto|off, optionally --after 3 with auto");
      const after = Number(v.after ?? 2);
      if (!Number.isInteger(after) || after < 2 || after > 20) throw new DpekError("--after needs a whole number from 2 to 20");
      p.mode = mode;
      p.after = after;
      return save(mode === "auto" ? `Automatically apply recognised style choices after ${after} chats. Guidelines and conflicts still need your approval.` : mode === "off" ? "Learning off. Active preferences still apply." : "Ask before applying a preference.");
    }
    if (sub === "learn") {
      const session = (v.session || ctx.env.OPENCODE_SESSION_ID || ctx.env.CODEX_THREAD_ID || ctx.env.CODEX_SESSION_ID || "").trim();
      if (!/^[a-zA-Z0-9._:-]{1,160}$/.test(session)) throw new DpekError('use dpek prefs learn "..." --session <chat id> or dpek prefs add to set a rule directly');
      if (!pos.length) throw new DpekError('give feedback, e.g. dpek prefs learn "I like short replies" --session chat-1');
      const items = feedback(pos.join(" "), scope);
      for (const item of items) checkScope(item.scope);
      if (!p.mode) Object.assign(p, learning(ctx.env, p));
      if (!observe(p, items, session, at, ctx.cwd)) return v.json ? json(profile(ctx.env, p, scope)) : ctx.out(p.mode === "off" ? "Learning off." : "No new preference observed.");
      const rows = p.rules.filter((r) => items.some((x) => matchesRule(x, r)));
      const ask = rows.find((r) => r.status === "proposed" && !r.told);
      const message = rows.map((r) => r === ask ? question(p, r) : line(r)).join("\n");
      if (ask && !v.json) ask.told = true;
      return save(message);
    }
    if (sub === "reset") {
      if (!v.yes) throw new DpekError("use dpek prefs reset --yes to forget learned choices and recorded feedback. Confirmed preferences stay.");
      p.rules = p.rules.filter((r) => r.status === "accepted" && r.source !== "auto");
      for (const r of p.rules) {
        r.said = [];
        if (r.contradictedBy && !p.rules.some((x) => x.id === r.contradictedBy)) delete r.contradictedBy;
      }
      return save("Forgot learned preferences and evidence. Kept confirmed rules.");
    }
    if (sub === "add" || sub === "edit") {
      const edit = sub === "edit" ? find(p, pos[0]) : undefined;
      const text = pos.slice(edit ? 1 : 0).join(" ").replace(/\s+/g, " ").trim();
      if (!text || text.length > 300 || cleanUntrusted(text).removed || text.includes("<!--")) throw new DpekError("use one visible sentence with at most 300 characters");
      const items = explicit(text, scope ?? edit?.scope);
      if (sub === "add" && v.stdin && (items.length !== 1 || items[0].scope !== scope)) throw new DpekError("use one preference matching the selected command scope");
      if (!items.length || (edit && items.length !== 1)) throw new DpekError("use one unambiguous preference per edit");
      const messages = [];
      for (const item of items) {
        checkScope(item.scope);
        let r = p.rules.find((x) => x.scope === item.scope && x.key === item.key);
        if (edit) {
          if (r && r !== edit) throw new DpekError(`this preference already exists as #${r.id}`);
          r = edit;
          releaseReplaced(p, r);
          delete r.field;
          delete r.value;
          delete r.avoid;
          delete r.sharedPr;
          if (r.status === "accepted") r.said = [];
        }
        if (!r) p.rules.push((r = { id: p.nextId++, ...item, status: "seen", said: [] }));
        Object.assign(r, item);
        if (edit && r.status !== "accepted") {
          messages.push(`rule ${r.id} now reads: "${ruleLine(r)}" (still ${r.status}, use dpek prefs accept ${r.id} to apply)`);
          continue;
        }
        const older = acceptRule(p, r, at);
        r.told = true;
        messages.push(`rule ${r.id} ${edit ? "now reads" : "added"}: "${ruleLine(r)}"`);
        if (older) messages.push(`it says the opposite of your older rule ${older.id} ("${older.text}"); the newer one counts. Remove the old one: dpek prefs remove ${older.id}`);
      }
      return save(messages.join("\n"));
    }
    if (["accept", "reject", "remove", "once"].includes(sub)) {
      const r = find(p, pos[0]);
      if (sub === "accept") {
        const older = acceptRule(p, r, at);
        r.told = true;
        return save(`rule ${r.id} is one of your own rules now: "${ruleLine(r)}".${older ? " It replaces rule " + older.id + "." : ""}`);
      }
      if (sub === "once" && r.status !== "proposed") throw new DpekError("only a proposal can be used just once");
      const exception = r.scope && r.status === "accepted" && !r.contradictedBy;
      releaseReplaced(p, r);
      if (sub === "reject") {
        r.status = "rejected";
        r.told = true;
        r.said = [];
        delete r.contradictedBy;
        return save(`"${ruleLine(r)}" will not be proposed again`);
      }
      p.rules = p.rules.filter((x) => x !== r);
      const fallback = exception ? profile(ctx.env, p, r.scope).active.find((x) => !x.scope && x.field === r.field) : undefined;
      return save(sub === "once" ? "This time only. Forgot the proposal." : `rule ${r.id} removed: "${ruleLine(r)}"`, fallback?.id);
    }
    throw new DpekError(`usage:\n${PREFS_USAGE}`);
  };
  return trace.dryRun ? modify(read()) : withPrefs(ctx.env, modify);
}
