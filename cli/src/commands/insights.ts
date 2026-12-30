import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { DIGEST_VERSION, analyse, anonymise, digestSession, render, scrubber, userLanguage, type Digest, type RawSession } from "../lib/insights.js";
import { WEEKLY_EVENT, insightsDir, readWeekly, weeklyFile, writeWeekly } from "../lib/insightsWeekly.js";
import { apiRunner, createSession, isRunning, lastAnswer, opencodeApi, promptSession, sessionInfo, type ApiRunner } from "../lib/opencodeApi.js";

export const INSIGHTS_USAGE = `dpek insights [--days 7 | --since <2026-12-01|3d|48h>] [--share] [--summarize <provider/model>] [--from <folder of exported sessions>] [--lang nl|en] [--json]   (your own opencode conversations of the period, read from opencode and counted on this PC without a model: time, cost and context per day, the slowest tools, waiting, repeated attempts, what you had to repeat or correct, needless stops and questions, recurring errors, one proposal per point. --share also writes an anonymised copy to hand over; --summarize adds a summary by that model, which then reads the anonymised copy)
dpek insights effect [--days 90] [--split <date>] [--json]   (does work reach the target faster and better: per week, for the team's repositories, the median time a pull request was open, review rounds, comment threads, red PR-build runs before the first green one and the share whose first build was green; --split: before and after a date, such as the day dpek came in. Read from Azure DevOps, no model, no figure per person; also which commands that change something were not run on this PC)
dpek insights inbox [--json]   (local story sets ranked by next action)
dpek insights recall [words...] [--query <text>] [--page N] [--kind private|error|history|suggestion] [--json]   (private notes, recurring feedback, known errors and local journal)
dpek insights improve [--ignore <id> | --restore <id> | --applied <id>] [--json]   (local proposals and 14-day measurements)
dpek insights prevent [words...] [--query <story and symbols>] [--json]   (up to three local matches before editing)
dpek insights remember --error <id> --solution-file <json-file> [--json]   (private cause, fix and proof)
dpek insights remember --technical <json-file> [--error <id>] [--json]   (private technical solution)
dpek insights remember [--from <markdown-file>] [--error <id>] [--query <symptom>] [--cause <cause>] [--fix <solution>] [--proof <test>] [--json]   (private local note, never auto-published)
dpek insights show [--json]   (the last report again)
dpek insights weekly on|off|status   (on: one report a week, announced as one line in the bar and in dpek status; no timer or process of its own)`;

/** The title of the chat that writes a summary: such a chat is never counted itself. */
const SUMMARY_TITLE = "dpek insights summary";
const lastFile = (env: NodeJS.ProcessEnv) => join(insightsDir(env), "last.json");

interface Last {
  at: number;
  report: string;
  share?: string;
  summary: string[];
}

function sinceOf(v: { days?: string; since?: string }, now: number): number {
  if (v.since) {
    const span = /^(\d+)\s*([hdw])$/i.exec(v.since.trim());
    if (span) return now - Number(span[1]) * { h: 3_600_000, d: 86_400_000, w: 604_800_000 }[span[2].toLowerCase() as "h" | "d" | "w"];
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.since.trim());
    if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime();
    throw new DpekError(`--since ${v.since}: give a date (2026-12-01) or a span (3d, 48h, 2w)`);
  }
  const days = v.days === undefined ? 7 : Number(v.days);
  if (!Number.isFinite(days) || days <= 0) throw new DpekError("--days must be a number of days, e.g. --days 7");
  return now - days * 86_400_000;
}

const updatedOf = (info: Record<string, any>): number => Number(info?.time?.updated ?? info?.time?.created ?? 0);

/** The sessions of the service that changed since `since`, newest first (the list is paged with its own cursor). */
function listSessions(since: number, api: ApiRunner): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 80; page++) {
    const res = opencodeApi("GET", `/api/session${cursor ? `?cursor=${cursor}` : ""}`, undefined, api) as { data?: Record<string, any>[]; cursor?: { next?: string | null } } | undefined;
    const rows = Array.isArray(res?.data) ? res.data : [];
    out.push(...rows);
    const next = res?.cursor?.next ?? undefined;
    if (!rows.length || !next || next === cursor || Math.min(...rows.map(updatedOf)) < since) break;
    cursor = next;
  }
  const seen = new Set<string>();
  return out.filter((s) => s?.id && updatedOf(s) >= since && !seen.has(s.id) && seen.add(s.id) && s.title !== SUMMARY_TITLE);
}

/** One conversation with all its messages: the export of opencode 2.4, or the session and its message pages where there is no export. */
function readSession(info: Record<string, any>, api: ApiRunner): RawSession {
  const id = encodeURIComponent(String(info.id));
  try {
    const res = opencodeApi("GET", `/api/session/${id}/export`, undefined, api) as { data?: RawSession } & Partial<RawSession>;
    const d = res?.data ?? res;
    if (d && Array.isArray(d.messages)) return { info: { ...info, ...(d.info ?? {}) }, messages: d.messages };
  } catch (e) {
    if (!/HTTP 404|Not Found/i.test((e as Error).message)) throw e;
  }
  const messages: Record<string, any>[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 400; page++) {
    const res = opencodeApi("GET", `/api/session/${id}/message${cursor ? `?cursor=${cursor}` : ""}`, undefined, api) as { data?: Record<string, any>[]; cursor?: { next?: string | null } } | undefined;
    const rows = Array.isArray(res?.data) ? res.data : [];
    messages.push(...rows);
    const next = res?.cursor?.next ?? undefined;
    if (!rows.length || !next || next === cursor) break;
    cursor = next;
  }
  return { info, messages };
}

/** The digests of the conversations since `since`: read from opencode once, then kept on this PC until the conversation changes. */
/** A digest of a conversation is kept this long at least (longer when the period asked for is longer). */
export const DIGEST_KEEP_MS = 90 * 86_400_000;

/** Removes digests no period reaches any more: one file per conversation ever read, kept for ever before. */
function pruneDigests(cache: string, keepMs: number, now: number): void {
  try {
    for (const n of readdirSync(cache)) {
      if (!n.endsWith(".json")) continue;
      const f = join(cache, n);
      if (now - statSync(f).mtimeMs > keepMs) rmSync(f, { force: true });
    }
  } catch {
    /* a cache */
  }
}

function fromService(env: NodeJS.ProcessEnv, since: number, api: ApiRunner, now: number): { digests: Digest[]; unread: number } {
  let sessions: Record<string, any>[];
  try {
    sessions = listSessions(since, api);
  } catch (e) {
    throw new DpekError(`${(e as Error).message}; dpek insights reads the conversations from opencode 2.4 or later (its background service); a folder of exported sessions works too: dpek insights --from <folder>`);
  }
  const cache = join(insightsDir(env), "cache");
  mkdirSync(cache, { recursive: true });
  // a digest is written when its conversation changed: one older than the period holds no conversation of it
  pruneDigests(cache, Math.max(DIGEST_KEEP_MS, now - since), now);
  const digests: Digest[] = [];
  let unread = 0;
  for (const info of sessions) {
    const file = join(cache, `${String(info.id).replace(/[^A-Za-z0-9_-]/g, "")}.json`);
    try {
      const kept = JSON.parse(readFileSync(file, "utf8")) as Digest;
      if (kept.v === DIGEST_VERSION && kept.updated === updatedOf(info)) {
        digests.push(kept);
        continue;
      }
    } catch {
      /* not read before */
    }
    try {
      const d = digestSession(readSession(info, api));
      d.updated = updatedOf(info);
      writeFileSync(file, JSON.stringify(d), "utf8");
      digests.push(d);
    } catch {
      unread++;
    }
  }
  return { digests, unread };
}

/** A folder of exported sessions (`{ data: { info, messages } }` per file; an `index.json` may name the parents). */
function fromFolder(folder: string): { digests: Digest[]; unread: number } {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new DpekError(`--from ${folder}: no such folder; give the folder with the exported sessions (one .json per conversation)`);
  const files: string[] = [];
  const walk = (dir: string, depth: number) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && depth < 2) walk(join(dir, e.name), depth + 1);
      else if (e.isFile() && e.name.endsWith(".json")) files.push(join(dir, e.name));
    }
  };
  walk(folder, 0);
  const parents = new Map<string, string>();
  const digests: Digest[] = [];
  let unread = 0;
  for (const f of files) {
    try {
      const j = JSON.parse(readFileSync(f, "utf8"));
      if (Array.isArray(j)) {
        for (const row of j) if (row?.id && row?.parentID) parents.set(String(row.id), String(row.parentID));
        continue;
      }
      const d = (j?.data ?? j) as RawSession;
      if (d?.info?.id && Array.isArray(d.messages)) digests.push(digestSession(d));
    } catch {
      unread++;
    }
  }
  if (!digests.length) throw new DpekError(`--from ${folder}: no exported session in it (a .json file with info and messages per conversation)`);
  for (const d of digests) if (!d.parent && parents.has(d.id)) d.parent = parents.get(d.id);
  return { digests: digests.filter((d) => d.title !== SUMMARY_TITLE), unread };
}

/** The known cause and fix of an error line, from the work error log on this PC. */
async function knownErrors(env: NodeJS.ProcessEnv): Promise<(line: string) => { id: string; cause?: string; fix?: string } | undefined> {
  try {
    const { allRows, matchWorkErrors } = await import("../lib/workErrors.js");
    const rows = allRows(env);
    if (!rows.length) return () => undefined;
    const fixes = rows.map((r) => ({ error: r.message, fix: r.id }));
    return (line) => {
      // by the rule of the ids: a 403 line is the 403's row, not the 401's that was seen more often
      const id = matchWorkErrors(fixes, line)[0]?.fix.fix;
      const row = id ? rows.find((r) => r.id === id) : undefined;
      return row ? { id: row.id, ...(row.cause ? { cause: row.cause } : {}), ...(row.fix ? { fix: row.fix } : {}) } : undefined;
    };
  } catch {
    return () => undefined;
  }
}

/** One model turn in a chat of its own: the model reads the anonymised report and answers with a short summary. */
async function modelSummary(ctx: Ctx, model: string, file: string, lang: "nl" | "en", api: ApiRunner | undefined): Promise<string> {
  const made = createSession({ title: SUMMARY_TITLE, directory: insightsDir(ctx.env), model }, api);
  const ask =
    lang === "nl"
      ? "Lees het bijgevoegde rapport. Antwoord alleen met een samenvatting in gewone taal van hooguit zes zinnen: wat kostte de meeste tijd, wat moet de gebruiker als eerste veranderen. Gebruik geen tools en verzin geen cijfers."
      : "Read the attached report. Answer only with a summary in plain words of at most six sentences: what cost the most time, what should the user change first. Use no tools and invent no numbers.";
  promptSession(made.id, ask, [{ path: file, name: basename(file) }], api);
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < 45; i++) {
    await sleep(4000);
    const info = sessionInfo(made.id, api);
    if (!isRunning(info) && (info.time?.idle || info.outcome)) break;
  }
  const answer = lastAnswer(made.id, api);
  if (!answer) throw new DpekError(`${model} gave no summary within three minutes; the report without it is written (leave --summarize out, or name another model: opencode models lists them)`);
  return answer;
}

function stamp(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/**
 * dpek insights: the user's own opencode conversations of a period, counted on this PC. Reads only; writes only into the
 * dpek config folder. Nothing leaves the PC: the anonymised copy of --share is a file the user hands over himself.
 */
export async function run(argv: string[], ctx: Ctx, api?: ApiRunner): Promise<void> {
  const p = parse(
    argv,
    { ignore:{type:"string"}, restore:{type:"string"}, applied:{type:"string"}, technical:{type:"string"}, "solution-file":{type:"string"}, page:{type:"string"}, kind:{type:"string"}, cause:{type:"string"}, fix:{type:"string"}, proof:{type:"string"}, query: { type: "string" }, error: { type: "string" }, days: { type: "string" }, since: { type: "string" }, from: { type: "string" }, share: { type: "boolean" }, summarize: { type: "string" }, lang: { type: "string" }, json: { type: "boolean" }, weekly: { type: "boolean" }, split: { type: "string" } },
    true,
  );
  const v = p.values;
  const [sub, arg] = p.positionals;
  const env = ctx.env;
  const now = (ctx.now ?? Date.now)();
  if (v["solution-file"] !== undefined) {
    if (sub !== "remember" || !v.error || p.positionals.length !== 1 || [v.query, v.technical, v.cause, v.fix, v.proof, v.from].some(x => x !== undefined))
      throw new DpekError("Use insights remember --error <id> --solution-file <json-file>");
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(readFileSync(resolve(ctx.cwd, v["solution-file"]), "utf8"));
    } catch {
      throw new DpekError("Cannot read the private solution file");
    }
    for (const k of ["cause", "fix", "proof"] as const) {
      const field = data?.[k];
      if (typeof field !== "string" || !field.trim() || /[\r\n]/.test(field))
        throw new DpekError(`Expected one line for ${k} in the private solution file`);
      v[k] = field.trim();
    }
  }

  if (sub === "effect") {
    const { insightsEffect } = await import("../lib/insightsEffect.js");
    return void ctx.out(await insightsEffect(ctx, { days: v.days ? Number(v.days) : undefined, split: v.split, json: !!v.json }));
  }
  if(sub==="improve"){
    const {improve}=await import("../lib/improve.js");
    const result=improve(env,now,v);
    if(v.json) return void ctx.out(JSON.stringify(result));
    return void ctx.out(result.items.map(p=>[
      p.id+" · "+p.state+" · "+p.title,p.summary,p.advice,...p.evidence,
      p.measurement ? "Ingevoerd op "+p.measurement.at+" · Alleen geregistreerde fouten, zonder correctie voor werkvolume." : ""
    ].filter(Boolean).join("\n")).join("\n\n") || "Nog geen terugkerend patroon gevonden.");
  }
  if (sub === "prevent") {
    const {preventionReport,formatPrevention}=await import("../lib/prevention.js");
    const query=v.query ?? p.positionals.slice(1).join(" ");
    const report=preventionReport(env,query);
    return void ctx.out(v.json ? JSON.stringify(report) : formatPrevention(report));
  }
  if (sub === "inbox" || sub === "remember" || sub === "recall") {
    const m=await import("../lib/attention.js");
    if (sub==="inbox") {
      const result=m.inbox(ctx);
      return void ctx.out(v.json?JSON.stringify(result):result.items.map(i=>"#"+i.id+" "+i.next+" · "+i.reason+" · "+i.branch).join("\n")||"No local story sets");
    }
    const result=m.knowledge(ctx,sub,v.query ?? p.positionals.slice(1).join(" "),v.from ? resolve(ctx.cwd,v.from) : undefined,v.error,v);
    return void ctx.out(v.json?JSON.stringify(result):result.entries.map(e=>e.source+" · "+e.title+"\n"+e.detail).join("\n\n")||"No matches");
  }
  if (sub === "weekly") {
    const w = readWeekly(env);
    if (arg === "on") {
      writeWeekly(env, { ...w, on: true });
      return void ctx.out("weekly report on: once a week the report is made when the bar or `dpek status` runs anyway (no timer, no process of its own); it shows as one line (\"weekly report ready\") and opens with: dpek insights show. Off again: dpek insights weekly off");
    }
    if (arg === "off") {
      rmSync(weeklyFile(env), { force: true });
      await clearEvent(env);
      return void ctx.out("weekly report off: nothing runs and nothing is checked any more; dpek insights still makes a report when you ask");
    }
    if (arg === "status" || arg === undefined) return void ctx.out(w.on ? `weekly report on${w.lastRun ? `, last made ${stamp(w.lastRun)}` : ", not made yet"}${w.ready ? `; ready: ${w.ready.report}` : ""}` : "weekly report off (dpek insights weekly on)");
    throw new DpekError("dpek insights weekly on|off|status");
  }
  if (sub === "show") {
    let last: Last;
    try {
      last = JSON.parse(readFileSync(lastFile(env), "utf8")) as Last;
    } catch {
      throw new DpekError("no report made yet; make one: dpek insights --days 7");
    }
    const w = readWeekly(env);
    if (w.ready) {
      writeWeekly(env, { ...w, ready: undefined });
      await clearEvent(env);
    }
    if (v.json) return void ctx.out(JSON.stringify(last));
    for (const l of last.summary) ctx.out(l);
    ctx.out(`report (${stamp(last.at)}): ${last.report}${last.share ? `\nanonymised copy to hand over: ${last.share}` : ""}`);
    return;
  }
  if (sub) throw new DpekError(`usage:\n${INSIGHTS_USAGE}`);

  const since = sinceOf(v, now);
  const read = v.from ? fromFolder(resolve(ctx.cwd, v.from)) : fromService(env, since, api ?? apiRunner(120_000), now);
  // an export folder is read as a whole when no period is asked: its conversations may be older than a week
  const from = v.from && !v.since && !v.days ? Math.min(...read.digests.map((d) => d.created || d.updated)) : since;
  const until = v.from ? Math.max(now, ...read.digests.map((d) => d.updated)) : now;
  const lang = v.lang === "nl" || v.lang === "en" ? v.lang : userLanguage(read.digests);
  const report = analyse(read.digests, { since: from, until, known: await knownErrors(env) });
  if (!report.conversations && !report.subagents) {
    if (v.json) return void ctx.out(JSON.stringify({ conversations: 0 }));
    if (read.unread) throw new DpekError(`opencode gave none of the ${read.unread} conversation(s) of this period (is its service running? opencode 2.4 or later is needed); a folder of exported sessions works too: dpek insights --from <folder>`);
    return void ctx.out(lang === "nl" ? "geen gesprekken in deze periode (ruimer: dpek insights --days 30)" : "no conversations in this period (wider: dpek insights --days 30)");
  }

  const dir = insightsDir(env);
  mkdirSync(dir, { recursive: true });
  const name = `insights-${stamp(until)}`;
  const persons = [env.USERNAME, env.USER, basename(env.USERPROFILE || env.HOME || homedir())].filter((x): x is string => !!x);
  const shared = v.share || v.summarize ? anonymise(report, scrubber(read.digests, persons)) : undefined;
  const ideas=report.repeated.filter(r=>r.conversations>=2).map(r=>r.text);
  writeFileSync(join(dir,"ideas.json"),JSON.stringify({ideas,at:now,repeated:report.repeated.filter(r=>r.conversations>=2)}),{mode:0o600});
  let summaryText: string | undefined;
  let summaryFailed: string | undefined;
  const shareFile = join(dir, `${name}-share.md`);
  if (shared) writeFileSync(shareFile, `${render(shared, lang, { shared: true }).markdown}\n`, "utf8");
  if (shared && v.summarize) {
    try {
      summaryText = await modelSummary(ctx, v.summarize, shareFile, lang, api);
    } catch (e) {
      summaryFailed = (e as Error).message;
    }
    if (summaryText) writeFileSync(shareFile, `${render(shared, lang, { shared: true, modelSummary: summaryText }).markdown}\n`, "utf8");
    if (!v.share) rmSync(shareFile, { force: true });
  }
  const out = render(report, lang, { modelSummary: summaryText });
  // what each story cost (its conversations and their subagents), not each turn
  {
    const st = await import("../lib/insightsStories.js");
    const line = st.storyCostLine(st.costPerStory(read.digests, from, until), lang === "nl");
    if (line) {
      // the summary stays at most eight lines (room kept for the improvement line and the report path): only with room; the report always has it
      if (out.summary.length < 6) out.summary.push(line);
      out.markdown += `\n\n- ${line}`;
    }
  }
  // what opencode counted itself for the same period: use, cost, failing tools, models (one process; none: nothing; not
  // with an export folder, nor when a test gives its own opencode)
  if (!v.from && !api) {
    const st = await import("../lib/opencodeStats.js");
    const stats = st.readOpencodeStats(env, (until - from) / 86_400_000);
    if (stats) {
      const lines = st.statsLines(stats, lang === "nl");
      out.summary.push(...lines.slice(0, Math.max(0, 6 - out.summary.length)));
      out.markdown += `\n\n${lines.map((l) => `- ${l}`).join("\n")}`;
    }
  }
  let openCount=0;
  // No proposal text in the shared report or in model input.
  try {
    const {open}= (await import("../lib/improve.js")).improve(env,now);
    openCount=open;
    if(open) {
      const hint=(lang==="nl" ? "Verbetervoorstellen: " : "Improvement suggestions: ")+open+" · dpek insights improve";
      out.summary.push(hint);
      out.markdown+="\n\n"+hint;
    }
  } catch { /* a local read failure should not prevent the regular report */ }
  const file = join(dir, `${name}.md`);
  writeFileSync(file, `${out.markdown}\n`, "utf8");
  const last: Last = { at: now, report: file, ...(v.share ? { share: shareFile } : {}), summary: out.summary };
  writeFileSync(lastFile(env), JSON.stringify(last), "utf8");

  if (v.weekly) {
    // the detached weekly run: one line for the bar (an event like those of dpek watch) and for dpek status
    const line = (lang === "nl" ? "weekrapport klaar: dpek insights show" : "weekly report ready: dpek insights show")
      + (openCount ? (lang==="nl"?" · verbetervoorstellen: ":" · improvement suggestions: ")+openCount : "");
    writeWeekly(env, { ...readWeekly(env), lastRun: now, startedAt: undefined, ready: { report: file, at: now, line } });
    (await import("../lib/open.js")).storeEvent(env, { id: WEEKLY_EVENT, repo: dir, message: line, prompt: "dpek insights show", at: now });
    return;
  }
  if (v.json) return void ctx.out(JSON.stringify({ report, file, ...(v.share ? { shareFile } : {}), summary: out.summary, unread: read.unread, ...(summaryText ? { modelSummary: summaryText } : {}) }));
  if (summaryText) ctx.out(summaryText.trim());
  for (const l of out.summary) ctx.out(l);
  const nl = lang === "nl";
  ctx.out(nl ? `rapport (blijft op deze pc): ${file}` : `report (stays on this PC): ${file}`);
  if (v.share) ctx.out(nl ? `geanonimiseerde kopie om door te geven (lees hem eerst na): ${shareFile}` : `anonymised copy to hand over (read it first): ${shareFile}`);
  if (read.unread) ctx.out(nl ? `${read.unread} gesprek(ken) niet gelezen (opencode gaf ze niet)` : `${read.unread} conversation(s) not read (opencode did not give them)`);
  if (summaryFailed) ctx.out(summaryFailed);
}

/** Takes the bar line of the weekly report away (the report was opened, or weekly went off). */
async function clearEvent(env: NodeJS.ProcessEnv): Promise<void> {
  rmSync(join((await import("../lib/open.js")).openHome(env), `${WEEKLY_EVENT}.json`), { force: true });
}
