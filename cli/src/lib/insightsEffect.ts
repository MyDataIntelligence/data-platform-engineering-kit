// `dpek insights effect`: does the work reach the target faster and better? Read from Azure DevOps itself, per week, for the
// team as a whole: how long a pull request was open, how many review rounds and comment threads it took, how many runs of its
// PR build were red before the first green one. No model call, no figure per person (in a small team that is a ranking), and
// no conclusion under about twenty pull requests. With --split <date> the same before and after that date (when dpek came in).
// A second part lists the dpek commands that change something and were not run on this PC in the period: what could go.
import type { AdoClient } from "./ado.js";
import { repoClient, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { loadTeam } from "./team.js";

/** One completed pull request, as far as the figures need it. */
export interface PrFacts {
  id: number;
  repo: string;
  created: string;
  closed: string;
  /** pushes after the first one: the review rounds */
  iterations: number;
  /** comment threads people wrote (not the system's) */
  threads: number;
  /** finished PR-build runs that were not green before the first green one */
  redBeforeGreen: number;
  /** the first finished PR-build run was green */
  firstGreen: boolean | null;
}

export interface Bucket {
  label: string;
  prs: number;
  leadHours: number | null;
  iterations: number | null;
  threads: number | null;
  redBeforeGreen: number | null;
  /** share of pull requests whose first build was green, 0..100; null without builds */
  firstGreenPct: number | null;
}

/** Under this many pull requests a bucket says nothing yet. */
export const ENOUGH = 20;

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The Monday (UTC) of a date's week, as yyyy-mm-dd. */
export function weekOf(iso: string): string {
  const d = new Date(iso);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

export function bucket(label: string, prs: PrFacts[]): Bucket {
  const withBuild = prs.filter((p) => p.firstGreen !== null);
  return {
    label,
    prs: prs.length,
    leadHours: median(prs.map((p) => (Date.parse(p.closed) - Date.parse(p.created)) / 3_600_000)),
    iterations: median(prs.map((p) => p.iterations)),
    threads: median(prs.map((p) => p.threads)),
    redBeforeGreen: median(withBuild.map((p) => p.redBeforeGreen)),
    firstGreenPct: withBuild.length ? Math.round((100 * withBuild.filter((p) => p.firstGreen).length) / withBuild.length) : null,
  };
}

/** Per week (newest first), and before/after a date when asked. */
export function summarize(prs: PrFacts[], split?: string): { weeks: Bucket[]; split?: [Bucket, Bucket]; total: Bucket } {
  const byWeek = new Map<string, PrFacts[]>();
  for (const p of prs) byWeek.set(weekOf(p.closed), [...(byWeek.get(weekOf(p.closed)) ?? []), p]);
  const weeks = [...byWeek.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([w, list]) => bucket(w, list));
  const total = bucket("totaal", prs);
  if (!split) return { weeks, total };
  const at = Date.parse(split);
  if (Number.isNaN(at)) throw new DpekError(`--split: not a date: ${split}`);
  return { weeks, total, split: [bucket(`voor ${split}`, prs.filter((p) => Date.parse(p.closed) < at)), bucket(`vanaf ${split}`, prs.filter((p) => Date.parse(p.closed) >= at))] };
}

/** Red runs before the first green one, and whether the first finished run was green; builds oldest first. */
export function buildFacts(builds: { result?: string; status?: string }[]): { redBeforeGreen: number; firstGreen: boolean | null } {
  const done = builds.filter((b) => (b.status ?? "completed") === "completed" && b.result && b.result !== "canceled");
  if (!done.length) return { redBeforeGreen: 0, firstGreen: null };
  const green = done.findIndex((b) => b.result === "succeeded");
  return { redBeforeGreen: green < 0 ? done.length : green, firstGreen: done[0].result === "succeeded" };
}

const fmt = (n: number | null, unit = "") => (n === null ? "–" : `${Number.isInteger(n) ? n : n.toFixed(1)}${unit}`);
const hours = (h: number | null) => (h === null ? "–" : h >= 48 ? `${(h / 24).toFixed(1)}d` : `${Math.round(h)}u`);

/** The table, one row per bucket, and the honest notes under it. */
export function effectLines(s: ReturnType<typeof summarize>, days: number, unused: string[]): string[] {
  const head = "| periode | PR's | doorlooptijd (mediaan) | review-rondes | threads | rood vóór groen | eerste build groen |";
  const row = (b: Bucket) => `| ${b.label} | ${b.prs} | ${hours(b.leadHours)} | ${fmt(b.iterations)} | ${fmt(b.threads)} | ${fmt(b.redBeforeGreen)} | ${b.firstGreenPct === null ? "–" : `${b.firstGreenPct}%`} |`;
  const lines = [`Effect, laatste ${days} dagen: afgeronde pull requests van de repositories van het team (Azure DevOps, geen model, geen cijfers per persoon)`, "", head, "|---|---|---|---|---|---|---|"];
  lines.push(...(s.split ?? []).map(row), ...(s.split ? [] : [row(s.total)]), ...s.weeks.map(row));
  const few = [...(s.split ?? [s.total])].filter((b) => b.prs < ENOUGH);
  lines.push("");
  if (few.length) lines.push(`Te weinig om iets te concluderen: ${few.map((b) => `${b.label} (${b.prs})`).join(", ")}; trek pas een conclusie vanaf ongeveer ${ENOUGH} pull requests per periode.`);
  lines.push("Lager is beter, behalve 'eerste build groen'. Vergelijk voor en na met --split <datum waarop dpek in gebruik kwam>; met of zonder dpek is niet te zien aan een pull request.");
  if (unused.length) lines.push("", `Niet gebruikt op deze pc in ${days} dagen (commando's die iets veranderen; lezende commando's houdt dpek niet bij): ${unused.join(", ")}`);
  return lines;
}

/** Commands that change something and appear in none of the journals of the repositories dpek knows on this PC. */
export async function unusedCommands(ctx: Ctx, since: number): Promise<string[]> {
  const { SUBS } = await import("./commandTable.js");
  const { READ_ONLY, readJournal } = await import("./journal.js");
  const { scanThisPc } = await import("./machineFolders.js");
  const used = new Set<string>();
  let roots: string[] = [];
  try {
    roots = scanThisPc(ctx.env, ctx.cwd, { now: (ctx.now ?? Date.now)() }).repos.map((r) => r.path);
  } catch {
    roots = [ctx.cwd];
  }
  for (const root of roots)
    for (const e of readJournal(root)) if (Date.parse(e.at) >= since) used.add(/^dpek (\S+)/.exec(e.command)?.[1] ?? "");
  return Object.keys(SUBS)
    .filter((c) => !READ_ONLY.has(c) && !used.has(c))
    .sort((a, b) => a.localeCompare(b));
}

interface RawPr {
  pullRequestId: number;
  repository?: { id?: string; name?: string };
  creationDate?: string;
  closedDate?: string;
}

/** A few requests at a time: the figures cost three reads per pull request. */
async function pooled<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function factsOf(client: AdoClient, p: RawPr): Promise<PrFacts> {
  const repo = p.repository?.id ?? p.repository?.name ?? "";
  const base = `git/repositories/${encodeURIComponent(repo)}/pullRequests/${p.pullRequestId}`;
  const [iterations, threads, builds] = await Promise.all([
    client.list<{ id: number }>(`${base}/iterations`).catch(() => []),
    client.list<{ isDeleted?: boolean; comments?: { commentType?: string }[] }>(`${base}/threads`).catch(() => []),
    client.list<{ result?: string; status?: string }>("build/builds", { branchName: `refs/pull/${p.pullRequestId}/merge`, queryOrder: "queueTimeAscending", $top: 50 }).catch(() => []),
  ]);
  return {
    id: p.pullRequestId,
    repo: p.repository?.name ?? "",
    created: p.creationDate ?? p.closedDate ?? "",
    closed: p.closedDate ?? "",
    iterations: Math.max(0, iterations.length - 1),
    threads: threads.filter((t) => !t.isDeleted && t.comments?.[0]?.commentType !== "system").length,
    ...buildFacts(builds),
  };
}

export async function insightsEffect(ctx: Ctx, o: { days?: number; split?: string; json?: boolean }): Promise<string> {
  const days = o.days ?? 90;
  if (!Number.isInteger(days) || days < 1 || days > 730) throw new DpekError("--days: a whole number from 1 to 730");
  const now = (ctx.now ?? Date.now)();
  const since = now - days * 86_400_000;
  const { root, client } = repoClient(ctx);
  const raw = await client.list<RawPr>("git/pullrequests", {
    "searchCriteria.status": "completed",
    "searchCriteria.queryTimeRangeType": "closed",
    "searchCriteria.minTime": new Date(since).toISOString(),
    $top: 1000,
  });
  const team = ((loadTeam(root).repositories ?? []) as { name?: string }[]).map((r) => r.name?.toLowerCase()).filter((n): n is string => !!n);
  const mine = raw.filter((p) => p.closedDate && Date.parse(p.closedDate) >= since && (!team.length || team.includes((p.repository?.name ?? "").toLowerCase())));
  const prs = await pooled(mine, 6, (p) => factsOf(client, p));
  const s = summarize(prs, o.split);
  const unused = await unusedCommands(ctx, since);
  if (o.json) return JSON.stringify({ days, ...s, unused });
  if (!prs.length) return `geen afgeronde pull requests in de laatste ${days} dagen${team.length ? ` in ${team.join(", ")}` : ""} (ruimer: --days 180)`;
  return effectLines(s, days, unused).join("\n");
}
