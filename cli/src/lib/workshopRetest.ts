// The commands of a workshop with what they gave, so it can be tested again (dpek workshop record, retest) and an old one is
// found (stale). "Laatst getest" then follows a run instead of someone's memory.
import { spawnSync } from "./proc.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DpekError } from "./errors.js";
import { SECTIONS, metaOf, testedLine, resultFacts, type Lang, type WorkshopState } from "./workshop.js";

export interface Recorded {
  /** the step of the page: "2", or "result" */
  step: string;
  run: string;
  /** what the output must hold, now and at every retest: a count, a status */
  expect: string[];
}

export interface Ran {
  code: number;
  out: string;
}

const file = (folder: string) => join(folder, "steps.json");

export function readSteps(folder: string): Recorded[] {
  if (!existsSync(file(folder))) return [];
  const raw = JSON.parse(readFileSync(file(folder), "utf8")) as unknown;
  return Array.isArray(raw) ? (raw as Recorded[]).filter((x) => x && typeof x.run === "string" && Array.isArray(x.expect)) : [];
}

/** One command of the workshop, in the shell and the folder the user works in; 15 minutes at most. */
export function execute(command: string, cwd: string, env: NodeJS.ProcessEnv): Ran {
  const r = spawnSync(command, { cwd, env, shell: true, encoding: "utf8", windowsHide: true, timeout: 900_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error && (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT") return { code: 124, out: `${r.stdout ?? ""}\nstopped after 15 minutes` };
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}` };
}

/** "1.204", "1,204" and "1204" are one number; a count is a whole number in the output, not a piece of a longer one. */
export function holds(out: string, want: string): boolean {
  if (/^\d[\d.,]*$/.test(want)) {
    const bare = (x: string) => x.replace(/[.,](?=\d{3}(?:\D|$))/g, "").replace(",", ".").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
    return (out.match(/\d+(?:[.,]\d+)*/g) ?? []).some((n) => bare(n) === bare(want));
  }
  return out.toLowerCase().includes(want.toLowerCase());
}

export const failuresOf = (r: Ran, expect: string[]): string[] => [...(r.code === 0 ? [] : [`exit code ${r.code}`]), ...expect.filter((e) => !holds(r.out, e)).map((e) => `'${e}' is not in the output`)];

/** Recorded only when it holds now; the same command for the same step is replaced. */
export function record(folder: string, x: Recorded, ran: Ran): Recorded[] {
  if (!x.expect.length) throw new DpekError('what does it prove? --expect "<a count or a status the output holds>" (once or more)');
  const bad = failuresOf(ran, x.expect);
  if (bad.length) throw new DpekError([`not recorded: ${bad.join("; ")}`, ran.out.trim().split("\n").slice(-8).join("\n")].join("\n"));
  const all = readSteps(folder);
  const at = all.findIndex((y) => y.step === x.step && y.run === x.run);
  const next = at < 0 ? [...all, x] : all.map((y, i) => (i === at ? x : y));
  writeFileSync(file(folder), JSON.stringify(next, null, 2) + "\n", "utf8");
  return next;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** Today as the page writes it: 21-12-2026, in English 2026-12-21. */
export const dateOf = (now: number, lang: Lang) => {
  const d = new Date(now);
  const [y, m, day] = [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())];
  return lang === "nl" ? `${day}-${m}-${y}` : `${y}-${m}-${day}`;
};

const MONTHS: Record<Lang, string[]> = {
  nl: ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
};
/** A day of dateOf as running text: 21 december 2026. */
const longDate = (date: string, lang: Lang) => {
  const [a, m, b] = date.split("-");
  return `${Number(lang === "nl" ? a : b)} ${MONTHS[lang][Number(m) - 1]} ${lang === "nl" ? b : a}`;
};

/** The page with the date of the test in its line that says so; a page without that line (a lesson) stays as it is. */
export function withTested(md: string, lang: Lang, date: string): string {
  const day = longDate(date, lang);
  return md.replace(testedLine(lang), (_a, head: string, _old: string, tail: string) => `${head}${day}${tail}`).replace(new RegExp(`^(>.*${SECTIONS[lang].tested}\\s*:\\s*)[^·|\\n]*?(\\s*(?:[·|].*)?)$`, "mi"), (_a, head: string, tail: string) => `${head}${date}${tail}`);
}

/**
 * Numbers of the end result that no recorded command proves: those in the expected result on top of the page, or in a
 * page of the older form those under Resultaat. Empty while nothing is recorded.
 */
export function unproven(md: string, lang: Lang, steps: Recorded[]): string[] {
  if (!steps.length) return [];
  const proven = steps.flatMap((s) => s.expect).join(" \n ");
  return [...new Set(resultFacts(md, lang).flatMap((r) => r.match(/\d+(?:[.,]\d+)*/g) ?? []))].filter((n) => !holds(proven, n));
}

// ---- which workshops are old ------------------------------------------------------------------------------------------------

/** The day in "Laatst getest", as the page writes it; undefined when it is no date. */
export function testedOn(md: string): number | undefined {
  const t = metaOf(md).tested;
  const nl = /^(\d{1,2})-(\d{1,2})-(\d{4})/.exec(t);
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  const long = /^(\d{1,2}) (\p{L}+) (\d{4})/u.exec(t);
  const month = long ? Object.values(MONTHS).map((x) => x.findIndex((n) => n.toLowerCase() === long[2].toLowerCase()) + 1).find((n) => n > 0) : undefined;
  const [y, m, d] = nl ? [nl[3], nl[2], nl[1]] : iso ? [iso[1], iso[2], iso[3]] : long && month ? [long[3], month, long[1]] : [];
  return y ? new Date(Number(y), Number(m) - 1, Number(d)).getTime() : undefined;
}

export const dbtVersion = (ran: Ran): string | undefined => (ran.code === 0 ? /(?:installed|core)[^\d\n]*(\d+\.\d+)/i.exec(ran.out.replace(/\n\s*-?\s*/g, " "))?.[1] : undefined);

/** Why a workshop needs a look; empty when it is fine. `live` undefined: the page is not on the wiki. */
export function staleness(s: WorkshopState, o: { live?: string; changed: boolean; steps: number; now: number; days: number; dbt?: string }): string[] {
  if (o.live === undefined) return ["the page is no longer on the wiki"];
  const why: string[] = [];
  if (s.kind !== "overview" && s.kind !== "guide") {
    // the day of the last retest on this PC; a page that shows its date (one workshop, the older form) says it itself
    const kept = s.testedAt ? new Date(`${s.testedAt}T00:00:00`).getTime() : undefined;
    const at = testedOn(o.live) ?? (kept !== undefined && !Number.isNaN(kept) ? kept : undefined);
    const age = at === undefined ? undefined : Math.floor((o.now - at) / 86_400_000);
    if (age === undefined) why.push("no date it was last tested");
    else if (age > o.days) why.push(`last tested ${age} days ago`);
    if (s.testedWith?.dbt && o.dbt && s.testedWith.dbt !== o.dbt) why.push(`tested with dbt ${s.testedWith.dbt}, now ${o.dbt}`);
    if (!o.steps) why.push("no recorded commands, so it cannot be retested");
  }
  if (o.changed) why.push("changed on the wiki outside dpek (dpek workshop pull)");
  return why;
}
