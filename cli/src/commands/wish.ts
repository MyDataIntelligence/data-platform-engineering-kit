import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { outputLanguage } from "../lib/language.js";
import { agentRuleFiles } from "../lib/prefs.js";
import * as W from "../lib/wish.js";

export const WISH_USAGE = [
  'dpek wish add "<your words>" [--about <command or skill>] [--now "<what dpek does>"] [--want "<what you want to see>"] [--example "<text>"|--example-file <file>] [--rule] [--json]   what should be different in dpek itself; the same wish again counts, it is not a second one. --rule: every agent on this PC does it from now on, until dpek does',
  "dpek wish list [--all] [--json]                             the open wishes; --all: the closed ones too",
  "dpek wish export [--since day|week|<n>d] [--new] [--about <part>] [--out <file>] [--lang nl|en] [--json]   one markdown file with the open wishes and how to work through them, to hand over, and below them what dpek saw by itself (corrections in several chats, errors that come back); --new: only what was not handed over yet",
  'dpek wish done <n>[,<n>] --result "<version or what changed>"   it is in dpek now; its temporary rule goes away',
  'dpek wish drop <n>[,<n>] [--result "<why>"]                  not wanted any more',
  "dpek wish mode [on [--kit <folder>]|off]                    developer mode: your agents note such remarks by themselves while you work; only on 'voer dit door in de kit' they change dpek, in --kit (its repository), up to a draft pull request",
  "    Kept on this PC only (<config home>/wishes.json); nothing is sent. The file has secrets, e-mail addresses and your home folder taken out: read it before you pass it on.",
].join("\n");

/** dpek wish: the user's wishes about the kit, from a remark while working to one file to hand over. */
export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const p = parse(
    rest,
    { about: { type: "string" }, now: { type: "string" }, want: { type: "string" }, example: { type: "string" }, "example-file": { type: "string" }, rule: { type: "boolean" }, all: { type: "boolean" }, since: { type: "string" }, new: { type: "boolean" }, out: { type: "string" }, lang: { type: "string" }, kit: { type: "string" }, result: { type: "string" }, json: { type: "boolean" } },
    true,
  );
  const v = p.values as Record<string, string | boolean | undefined>;
  const str = (k: string) => (typeof v[k] === "string" && (v[k] as string).trim() ? (v[k] as string).trim() : undefined);
  const out = (data: unknown, text: string) => ctx.out(v.json ? JSON.stringify(data) : text);
  const now = (ctx.now ?? Date.now)();
  const at = new Date(now).toISOString();

  if (sub === "mode") {
    const want = p.positionals[0];
    if (want !== undefined && want !== "on" && want !== "off") throw new DpekError("dpek wish mode on, or off");
    const rule = W.developerRule(ctx.env);
    if (want === "on") {
      const text = W.developerText(str("kit") ? W.kitFolder(str("kit")!, ctx.cwd) : undefined);
      // on again without --kit keeps the folder that was set
      if (!rule || (str("kit") && rule.text !== text)) {
        if (rule) W.dropRule(ctx.env, rule.id);
        W.ruleNow(ctx.env, text, at);
      }
    }
    if (want === "off" && rule) W.dropRule(ctx.env, rule.id);
    const on = !!W.developerRule(ctx.env);
    const files = agentRuleFiles(ctx.env);
    return out({ developerMode: on, files }, on ? `developer mode is on: a new chat notes what you want different in dpek (${files.length ? files.join(", ") : "no agent folder found on this PC"}). Off: dpek wish mode off` : "developer mode is off; dpek wish add still works. On: dpek wish mode on");
  }

  const w = W.readWishes(ctx.env);
  if (sub === "add") {
    const file = str("example-file");
    if (file && !existsSync(resolve(ctx.cwd, file))) throw new DpekError(`file not found: ${file}`);
    const { wish, again } = W.addWish(w, { text: p.positionals.join(" "), about: str("about"), now: str("now"), want: str("want"), example: file ? readFileSync(resolve(ctx.cwd, file), "utf8") : str("example") }, at);
    if (v.rule && !wish.rule) wish.rule = W.ruleNow(ctx.env, wish.want ?? wish.said[0].text, at);
    W.writeWishes(ctx.env, w);
    return out(wish, `wish ${wish.id} (${wish.about}) ${again ? `said ${wish.said.length} times now` : "kept"}${v.rule ? "; your agents do it from the next chat on" : ""}`);
  }
  if (sub === "list" || sub === undefined) {
    const list = w.wishes.filter((x) => v.all || x.status === "open");
    return out(list, list.map((x) => `${String(x.id).padStart(3)}  ${x.about}: "${x.said[0].text.replace(/\s+/g, " ")}"${x.said.length > 1 ? `, said ${x.said.length} times` : ""}${x.status === "open" ? (x.handed ? `, handed over ${x.handed.slice(0, 10)}` : "") : `, ${x.status}${x.result ? `: ${x.result}` : ""}`}`).join("\n") || 'no open wishes: dpek wish add "<what should be different>"');
  }
  if (sub === "export") {
    const since = str("since") ? W.sinceOf(str("since")!, now) : 0;
    const about = str("about")?.toLowerCase();
    const list = w.wishes.filter((x) => x.status === "open" && Date.parse(x.said[0].at) >= since && (!about || x.about === about) && (!v.new || !x.handed));
    const lang: W.Lang = str("lang") === "nl" ? "nl" : str("lang") === "en" ? "en" : outputLanguage(ctx.cwd);
    // a part, a period or --new asks for the user's own words only
    const seen = about || since || v.new ? [] : W.signals(ctx.env, lang, now);
    if (!list.length && !seen.length) return out({ file: null, wishes: 0 }, W.nothingOpen(lang));
    const file = str("out") ? resolve(ctx.cwd, str("out")!) : join(W.wishFolder(ctx.env), `dpek-${lang === "nl" ? "wensen" : "wishes"}-${at.slice(0, 10)}.md`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, W.wishesMd(list, lang, at, seen), "utf8");
    for (const x of list) x.handed = at;
    W.writeWishes(ctx.env, w);
    return out({ file, wishes: list.length, ids: list.map((x) => x.id), seen: seen.length }, `${list.length} ${list.length === 1 ? "wish" : "wishes"}${seen.length ? ` and ${seen.length} proposal(s) dpek saw by itself` : ""}: ${file}`);
  }
  if (sub === "done" || sub === "drop") {
    const ids = p.positionals.join(",").split(",").map((x) => x.trim()).filter(Boolean);
    if (!ids.length) throw new DpekError(`which wish? dpek wish ${sub} <n>`);
    const result = str("result");
    if (sub === "done" && !result) throw new DpekError('what became of it? --result "<version or what changed>"');
    const list = ids.map((x) => W.findWish(w, x));
    const rules: number[] = [];
    for (const x of list) {
      x.status = sub === "done" ? "done" : "dropped";
      x.closed = at;
      if (result) x.result = result;
      // two wishes may share a rule: it stays while the other is open
      if (x.rule && !w.wishes.some((y) => y !== x && y.status === "open" && y.rule === x.rule) && W.dropRule(ctx.env, x.rule)) rules.push(x.rule);
      delete x.rule;
    }
    W.writeWishes(ctx.env, w);
    return out(list, `${list.map((x) => x.id).join(", ")} ${sub === "done" ? "done" : "dropped"}${rules.length ? `; its own rule ${rules.join(", ")} is gone` : ""}; ${w.wishes.filter((x) => x.status === "open").length} still open`);
  }
  throw new DpekError(`usage:\n${WISH_USAGE}`);
}
