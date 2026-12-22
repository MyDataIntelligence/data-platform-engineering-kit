// dpek wish: the user's wishes about the kit: kept, working at once on this PC, shared with the team, handed over as one file.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { outputLanguage } from "../lib/language.js";
import * as O from "../lib/own.js";
import { agentRuleFiles } from "../lib/prefs.js";
import * as W from "../lib/wish.js";
import * as T from "../lib/wishTeam.js";
import { failed, runner } from "./workshop.js";

export const WISH_USAGE = [
  'dpek wish add "<your words>" [--for me|kit] [--about <command or skill>] [--now "<what dpek does>"] [--want "<what you want to see>"] [--example "<text>"|--example-file <file>] [--rule] [--json]   what should be different in dpek; the same wish again counts, it is not a second one. --for kit: for everyone. --rule: a general rule for every agent on this PC, until dpek does it',
  'dpek wish build <n> --skill <name> --text "<instruction>"|--text-file <file>   works at once on this PC: an addition to that skill in every client, kept through updates, gone when the wish is done',
  'dpek wish build <n> --command <name> --description "<one line>" --text-file <file> | build <n> --undo   the same as a slash command of your own; --undo takes it out',
  "dpek wish list [--all] [--json]                             the open wishes; --all: the closed ones too",
  "dpek wish share [<n>[,<n>]] [--with <team number> | --separate] [--confirmed] [--json]   your wishes for the kit onto the team's wiki page (team.yaml wishes.wikiPage): one line per person who asks for it. --with: it is the same wish as that one of the page, in other words; --separate: it is not",
  "dpek wish team [--json]                                     the team's wishes, what most people ask for first; what is in dpek by now is closed on this PC as well",
  "dpek wish export [--mine] [--since day|week|<n>d] [--new] [--about <part>] [--out <file>] [--lang nl|en] [--json]   one markdown file with your wishes for the kit, what works already, and how to put them into dpek for good; --mine: the ones for you alone too; --new: only what was not handed over yet. Below them what dpek saw by itself (corrections in several chats, errors that come back)",
  "dpek wish export --team [--pick <n>[,<n>]] [--out <file>] [--lang nl|en] [--json]   the same from the team's page, all or the numbers you choose",
  'dpek wish done <n>[,<n>] --result "<version or what changed>" [--team] [--confirmed]   it is in dpek now; what was built or ruled on this PC goes away. --team: the numbers of the team\'s page',
  'dpek wish drop <n>[,<n>] [--result "<why>"]                  not wanted any more',
  "dpek wish mode [on|off]                                     developer mode: on a remark about dpek your agents ask \"only now, from now on for me, or in the kit for everyone\", and build it in at once",
  "    Kept on this PC (<config home>/wishes.json); only share and done --team write to the wiki. Secrets, e-mail addresses and your home folder are taken out of what leaves this PC: read it before you pass it on.",
].join("\n");

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const s = { type: "string" } as const;
  const b = { type: "boolean" } as const;
  const p = parse(rest, { for: s, about: s, now: s, want: s, example: s, "example-file": s, rule: b, skill: s, command: s, description: s, text: s, "text-file": s, undo: b, all: b, mine: b, since: s, new: b, team: b, pick: s, with: s, separate: b, out: s, lang: s, result: s, confirmed: b, json: b }, true);
  const v = p.values as Record<string, string | boolean | undefined>;
  const str = (k: string) => (typeof v[k] === "string" && (v[k] as string).trim() ? (v[k] as string).trim() : undefined);
  const out = (data: unknown, text: string) => ctx.out(v.json ? JSON.stringify(data) : text);
  const now = (ctx.now ?? Date.now)();
  const at = new Date(now).toISOString();
  const lang: W.Lang = str("lang") === "nl" ? "nl" : str("lang") === "en" ? "en" : outputLanguage(ctx.cwd);
  const numbers = (list: string | undefined) => (list ?? "").split(",").map((x) => x.trim().replace(/^#/, "")).filter(Boolean);
  const fileOf = (flag: string) => {
    const f = str(flag);
    if (!f) return undefined;
    if (!existsSync(resolve(ctx.cwd, f))) throw new DpekError(`file not found: ${f}`);
    return readFileSync(resolve(ctx.cwd, f), "utf8");
  };

  if (sub === "mode") {
    const want = p.positionals[0];
    if (want !== undefined && want !== "on" && want !== "off") throw new DpekError("dpek wish mode on, or off");
    const rule = W.developerRule(ctx.env);
    if (want === "on" && rule?.text !== W.DEVELOPER_RULE) {
      if (rule) W.dropRule(ctx.env, rule.id); // the text of an older dpek
      W.ruleNow(ctx.env, W.DEVELOPER_RULE, at);
    }
    if (want === "off" && rule) W.dropRule(ctx.env, rule.id);
    const on = !!W.developerRule(ctx.env);
    const files = agentRuleFiles(ctx.env);
    return out({ developerMode: on, files }, on ? `developer mode is on: from a new chat on, a remark about dpek gets the question what to do with it (${files.length ? files.join(", ") : "no agent folder found on this PC"}). Off: dpek wish mode off` : "developer mode is off; dpek wish add still works. On: dpek wish mode on");
  }

  const w = W.readWishes(ctx.env);
  /** What works on this PC follows the list: the skills and commands are written again. */
  const apply = async () => {
    W.writeWishes(ctx.env, w);
    const r = await O.applyOwn(ctx.env);
    return { ...r, line: r.clients.length ? `in ${r.clients.join(", ")}${r.kept.length ? `; NOT in ${r.kept.join(", ")}: you edited that file yourself (dpek skills diff)` : ""}` : "nowhere yet: dpek skills install puts it in your clients" };
  };
  /** Closes wishes; the rule goes unless another open wish shares it. */
  const close = (list: W.Wish[], status: "done" | "dropped", result?: string) => {
    for (const x of list) {
      Object.assign(x, { status, closed: at }, result ? { result } : {});
      if (x.rule && !w.wishes.some((y) => y !== x && y.status === "open" && y.rule === x.rule)) W.dropRule(ctx.env, x.rule);
      delete x.rule;
    }
    return list.some((x) => x.build);
  };

  // ---- the team's page ----
  const { loadTeamNear } = await import("../lib/team.js");
  const pageName = () => loadTeamNear(ctx.cwd).wishes?.wikiPage?.trim() || T.teamPage(lang);
  const readPage = async (): Promise<string | undefined> => {
    const dir = mkdtempSync(join(tmpdir(), "dpek-wish-"));
    try {
      const f = join(dir, "page.md");
      const r = await runner.dpek(ctx, ["wiki", "read", "--page", pageName(), "--out", f, "--json"]);
      if (r.code !== 0 && /404|not found|none of the wikis/i.test(r.err + r.out)) return undefined;
      if (r.code !== 0) throw failed(r, `reading ${pageName()}`);
      return readFileSync(f, "utf8").replace(/\r\n/g, "\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const writePage = async (md: string) => {
    const dir = mkdtempSync(join(tmpdir(), "dpek-wish-"));
    try {
      const f = join(dir, "page.md");
      writeFileSync(f, md, "utf8");
      const r = await runner.dpek(ctx, ["wiki", "update", "--page", pageName(), "--body-file", f, "--publish", ...(v.confirmed ? ["--confirmed"] : [])]);
      if (r.code !== 0) throw new DpekError((r.err || r.out).trim().replace(/--body-file \S+/g, "").replace(/dpek wiki update[^\n]*/g, `dpek wish ${argv.filter((x) => x !== "--confirmed").join(" ")} --confirmed`) || "the team's page was not written");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  /** A wish of this PC that the team's page says is in dpek: closed here too, so the local version makes room. */
  const follow = async (list: T.TeamWish[]) => {
    const hit = w.wishes.filter((x) => x.status === "open" && x.shared).map((x) => ({ x, t: T.placeOf(list, x) })).filter((y) => y.t?.done);
    if (!hit.length) return "";
    let built = false;
    for (const { x, t } of hit) built = close([x], "done", t!.done) || built;
    if (built) await apply();
    else W.writeWishes(ctx.env, w);
    return `in dpek by now, closed here: ${hit.map((y) => `${y.x.id} (${y.t!.done})`).join(", ")}`;
  };

  if (sub === "add") {
    const scope = str("for");
    if (scope && scope !== "me" && scope !== "kit") throw new DpekError("--for me (only you) or kit (everyone who has dpek)");
    const { wish, again } = W.addWish(w, { text: p.positionals.join(" "), scope: scope as "me" | "kit" | undefined, about: str("about"), now: str("now"), want: str("want"), example: fileOf("example-file") ?? str("example") }, at);
    if (v.rule && !wish.rule) wish.rule = W.ruleNow(ctx.env, wish.want ?? wish.said[0].text, at);
    W.writeWishes(ctx.env, w);
    return out(wish, `wish ${wish.id} (${wish.about}, ${wish.scope === "kit" ? "for the kit" : "for you"}) ${again ? `said ${wish.said.length} times now` : "kept"}${v.rule ? "; your agents do it from the next chat on" : ""}${wish.build ? "" : `; to have it work at once: dpek wish build ${wish.id} --skill <name> --text "..."`}`);
  }
  if (sub === "build") {
    const x = W.findWish(w, p.positionals[0] ?? "");
    if (x.status !== "open") throw new DpekError(`wish ${x.id} is ${x.status}`);
    if (v.undo) delete x.build;
    else x.build = O.checkBuild(ctx.env, x.id, { skill: str("skill"), command: str("command")?.replace(/^\//, ""), description: str("description"), text: fileOf("text-file") ?? str("text") ?? "" });
    const r = await apply();
    const what = x.build ? (x.build.skill ? `an addition to the skill ${x.build.skill}` : `/${x.build.command}`) : "taken out";
    return out({ ...x, clients: r.clients, kept: r.kept }, `wish ${x.id}: ${what}, ${r.line}; from a new chat on`);
  }
  if (sub === "list" || sub === undefined) {
    const list = w.wishes.filter((x) => v.all || x.status === "open");
    const how = (x: W.Wish) => [x.scope === "kit" ? "for the kit" : "for you", x.build ? `works here (${x.build.skill ? `skill ${x.build.skill}` : `/${x.build.command}`})` : x.rule ? "works here (rule)" : "", x.said.length > 1 ? `said ${x.said.length} times` : "", x.shared ? "on the team's page" : "", x.status !== "open" ? `${x.status}${x.result ? `: ${x.result}` : ""}` : x.handed ? `handed over ${x.handed.slice(0, 10)}` : ""].filter(Boolean).join(", ");
    return out(list, list.map((x) => `${String(x.id).padStart(3)}  ${x.about}: "${x.said[0].text.replace(/\s+/g, " ")}" (${how(x)})`).join("\n") || 'no open wishes: dpek wish add "<what should be different>"');
  }
  if (sub === "share") {
    const ids = numbers(p.positionals.join(","));
    const list = ids.length ? ids.map((x) => W.findWish(w, x)) : w.wishes.filter((x) => x.status === "open" && x.scope === "kit" && !x.shared);
    const closed = list.find((x) => x.status !== "open");
    if (closed) throw new DpekError(`wish ${closed.id} is ${closed.status}`);
    if (!list.length) return out({ shared: [] }, "nothing to share: every wish for the kit is on the team's page");
    const { browseOf, meOf } = await import("../lib/browse/core.js");
    const who = (await meOf(browseOf(ctx, {}))).name;
    if (!who) throw new DpekError("your name in Azure DevOps could not be read, and the page counts people: dpek doctor");
    const old = await readPage();
    const into = str("with") ? Number(str("with")!.replace(/^#/, "")) : undefined;
    if (into !== undefined && (list.length !== 1 || !T.readTeam(old ?? "").some((x) => x.n === into && !x.done))) throw new DpekError("--with joins one wish to an open one of the page: dpek wish share <n> --with <number> (dpek wish team)");
    // whether a colleague says the same in other words is seen by a reader, not by a word count: asked before a second section is made
    const before = T.readTeam(old ?? "");
    const near = into || v.separate ? [] : before.filter((t) => !t.done && list.some((x) => t.about.toLowerCase() === x.about && !T.placeOf(before, x)));
    if (near.length) throw new DpekError(`nothing was written: the page has other wishes about the same part. The same wish as one of these? dpek wish share <n> --with <number>; else --separate\n${near.map((t) => `  ${t.n}  ${t.title}`).join("\n")}`);
    let md = old;
    for (const x of list) {
      const r = T.withWish(md, x, who, lang, into);
      md = r.md;
      x.shared = r.title;
      x.scope = "kit";
    }
    if (md!.trim() !== (old ?? "").trim()) await writePage(md!);
    W.writeWishes(ctx.env, w);
    const page = T.readTeam(md!);
    const rows = list.map((x) => ({ id: x.id, title: x.shared!, people: T.people(T.placeOf(page, x)!) }));
    return out({ page: pageName(), shared: rows }, rows.map((r) => `wish ${r.id} is on ${pageName()}: ${r.people} ${r.people === 1 ? "person asks" : "people ask"} for it`).join("\n"));
  }
  if (sub === "team") {
    const md = await readPage();
    const list = md === undefined ? [] : T.readTeam(md);
    const note = await follow(list);
    const open = list.filter((x) => !x.done).sort((a, c) => T.people(c) - T.people(a) || a.n - c.n);
    return out(open.map((x) => ({ n: x.n, title: x.title, about: x.about, people: T.people(x) })), [...open.map((x) => `${String(x.n).padStart(3)}  ${T.people(x)} ${T.people(x) === 1 ? "person" : "people"}  ${x.about}: ${x.title}`), ...(open.length ? [] : [`no open wishes on ${pageName()}`]), ...(note ? [note] : [])].join("\n"));
  }
  if (sub === "export") {
    const name = `dpek-${lang === "nl" ? "wensen" : "wishes"}${v.team ? "-team" : ""}-${at.slice(0, 10)}.md`;
    const file = str("out") ? resolve(ctx.cwd, str("out")!) : join(W.wishFolder(ctx.env), name);
    const save = (md: string) => (mkdirSync(dirname(file), { recursive: true }), writeFileSync(file, md, "utf8"));
    if (v.team) {
      const all = T.readTeam((await readPage()) ?? "").filter((x) => !x.done);
      const pick = numbers(str("pick")).map(Number);
      const missing = pick.filter((n) => !all.some((x) => x.n === n));
      if (missing.length) throw new DpekError(`not an open wish on ${pageName()}: ${missing.join(", ")} (dpek wish team)`);
      const list = all.filter((x) => !pick.length || pick.includes(x.n));
      if (!list.length) return out({ file: null, wishes: 0 }, W.nothingOpen(lang));
      // names stay on the wiki: the file goes to the kit's repository, which is public
      save(W.wishesMd(list.map((x) => ({ id: x.n, said: [...x.said].sort((a, c) => c.at.localeCompare(a.at)).map(({ at: d, text }) => ({ at: d, text })).concat(x.said.length ? [] : [{ at, text: x.title }]), about: x.about || "algemeen", scope: "kit" as const, status: "open" as const, people: Math.max(1, T.people(x)), works: x.built })), lang, at, [], "dpek wish done --team"));
      return out({ file, wishes: list.length, ids: list.map((x) => x.n) }, `${list.length} ${list.length === 1 ? "wish" : "wishes"} of the team: ${file}`);
    }
    const since = str("since") ? W.sinceOf(str("since")!, now) : 0;
    const about = str("about")?.toLowerCase();
    const fits = w.wishes.filter((x) => x.status === "open" && Date.parse(x.said[0].at) >= since && (!about || x.about === about) && (!v.new || !x.handed));
    const list = fits.filter((x) => v.mine || x.scope === "kit");
    const only = fits.length - list.length;
    // a part, a period or --new asks for the user's own words only
    const seen = about || since || v.new ? [] : W.signals(ctx.env, lang, now);
    const rest = only ? `; ${only} for you alone left out (--mine)` : "";
    if (!list.length && !seen.length) return out({ file: null, wishes: 0, forMe: only }, `${W.nothingOpen(lang)}${rest}`);
    save(W.wishesMd(list.map((x) => ({ ...x, works: x.build ? [T.buildText(x.build)] : [] })), lang, at, seen));
    for (const x of list) x.handed = at;
    W.writeWishes(ctx.env, w);
    return out({ file, wishes: list.length, ids: list.map((x) => x.id), seen: seen.length, forMe: only }, `${list.length} ${list.length === 1 ? "wish" : "wishes"}${seen.length ? ` and ${seen.length} proposal(s) dpek saw by itself` : ""}${rest}: ${file}`);
  }
  if (sub === "done" || sub === "drop") {
    const ids = numbers(p.positionals.join(","));
    if (!ids.length) throw new DpekError(`which wish? dpek wish ${sub} <n>`);
    const result = str("result");
    if (sub === "done" && !result) throw new DpekError('what became of it? --result "<version or what changed>"');
    if (sub === "done" && v.team) {
      const old = await readPage();
      const r = T.withDone(old ?? "", ids.map(Number), result!, lang);
      if (old === undefined || r.unknown.length) throw new DpekError(`not on ${pageName()}: ${old === undefined ? ids.join(", ") : r.unknown.join(", ")} (dpek wish team)`);
      await writePage(r.md);
      const note = await follow(T.readTeam(r.md));
      return out({ page: pageName(), done: ids.map(Number) }, [`${ids.join(", ")} on ${pageName()}: in dpek since ${result}`, ...(note ? [note] : [])].join("\n"));
    }
    const list = ids.map((x) => W.findWish(w, x));
    const built = close(list, sub === "done" ? "done" : "dropped", result);
    if (built) await apply();
    else W.writeWishes(ctx.env, w);
    return out(list, `${list.map((x) => x.id).join(", ")} ${sub === "done" ? "done" : "dropped"}${built ? "; what was built in on this PC is gone" : ""}; ${w.wishes.filter((x) => x.status === "open").length} still open`);
  }
  throw new DpekError(`usage:\n${WISH_USAGE}`);
}
