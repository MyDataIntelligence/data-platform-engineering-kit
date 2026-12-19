// The check before you approve: predict, look, explain back. Learning by testing yourself sticks; reading an explanation
// mostly gives the feeling of understanding. The CLI gives the facts and keeps the results; the explain skill (check mode)
// or the dpek panel asks the questions and grades them against the facts. What you miss goes into a review queue that comes
// back after 2 days, 1 week and 3 weeks. Everything stays in your personal Learn store: nothing goes to the team or a boss.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { withFileLock } from "./fileLock.js";
import type { ChangeFacts } from "./learn.js";
import { learnHome } from "./learnStore.js";

/** Where a change is risky enough for the full check: merge logic, incremental models, infrastructure, rights. */
const RISK: { re: RegExp; why: string }[] = [
  { re: /\bmerge\s+into\b|\.merge\(|whenMatched|upsert|dropDuplicates|row_number\(\)/i, why: "merge- of dedup-logica" },
  { re: /is_incremental\(\)|materialized\s*=\s*['"]incremental|unique_key/i, why: "incrementeel model" },
  { re: /\bpartition(By|ed by)?\b|overwrite|truncate|delete\s+from/i, why: "overschrijft of verwijdert data" },
  { re: /\bresource\s+"|\bmodule\s+"|role_assignment|permissions?:|serviceConnection|azureSubscription/i, why: "infrastructuur of rechten" },
];
const RISKY_PATH = /\.(sql|tf)$|(^|\/)(pipelines?|\.azure-pipelines?)\/|\.ya?ml$|notebook-content\.py$|\.Notebook\//i;

export interface CheckFacts {
  kind: "check-facts";
  title: string;
  source: ChangeFacts["source"];
  /** what you see before you look: the files, nothing of their content */
  files: { path: string; status: string; size: number }[];
  /** the pieces worth the full check, with why */
  risky: { path: string; why: string; line?: number }[];
  /** docs, a rename, or a small change without risk: the check may be skipped */
  skip: boolean;
  /** quick (3 questions, up to 5 minutes) or full (up to 10 minutes) */
  depth: "skip" | "quick" | "full";
  stats: ChangeFacts["stats"];
  /** changed Fabric notebooks: what each reads and writes (the picture with a gap is drawn from this) */
  lineage: { notebook: string; reads: string[]; writes: string[]; mermaid: string }[];
}

/** From the facts of a change: what to predict on, where the risk is, and how deep the check should go. */
export function checkFacts(f: ChangeFacts, lineageOf: (path: string) => { notebook: string; reads: string[]; writes: string[]; mermaid: string } | undefined = () => undefined): CheckFacts {
  const risky: CheckFacts["risky"] = [];
  for (const file of f.files) {
    for (const h of file.hunks) {
      const text = h.added.join("\n");
      for (const r of RISK) if (r.re.test(text) && !risky.some((x) => x.path === file.path && x.why === r.why)) risky.push({ path: file.path, why: r.why, line: h.newStart });
    }
  }
  const changed = f.stats.additions + f.stats.deletions;
  const onlyDocs = f.files.every((x) => /\.(md|txt|rst)$/i.test(x.path) || x.status === "renamed");
  const touchesRisk = risky.length > 0 || f.files.some((x) => RISKY_PATH.test(x.path));
  const skip = onlyDocs || (changed < 20 && !touchesRisk);
  const title = f.commits[0]?.subject ?? f.source.branch;
  return {
    kind: "check-facts",
    title: f.story ? `#${f.story.id} ${title}` : title,
    source: f.source,
    files: f.files.map((x) => ({ path: x.path, status: x.status, size: x.additions + x.deletions })),
    risky: risky.slice(0, 6),
    skip,
    depth: skip ? "skip" : risky.length ? "full" : "quick",
    stats: f.stats,
    lineage: f.files.map((x) => lineageOf(x.path)).filter((x): x is NonNullable<typeof x> => !!x && (x.reads.length > 0 || x.writes.length > 0)).slice(0, 4),
  };
}

/** One question of a check, as the skill or the panel graded it. */
export interface CheckQuestion {
  question: string;
  kind: "open" | "compute" | "gap";
  /** the answer from the facts */
  expected: string;
  given: string;
  correct: boolean;
  /** false when the facts could not settle it: it never counts as wrong and never goes into the queue */
  verified: boolean;
  concept?: string;
}

export interface CheckResult {
  kind: "check";
  title: string;
  source?: { pr?: number; branch?: string; range?: string };
  prediction: string;
  /** whether the prediction named what really changed */
  predictionHit: boolean;
  questions: CheckQuestion[];
  /** skipped on purpose: counted, never blocked */
  skipped?: boolean;
}

export function validateCheck(x: unknown): string[] {
  const e: string[] = [];
  const c = x as Partial<CheckResult>;
  if (!c || typeof c !== "object") return ["the check is not an object"];
  if (c.kind !== "check") e.push('kind must be "check"');
  if (!c.title || typeof c.title !== "string") e.push("title is missing");
  if (c.skipped) return e;
  if (typeof c.prediction !== "string" || !c.prediction.trim()) e.push("prediction is missing (the user's own sentence before looking)");
  if (typeof c.predictionHit !== "boolean") e.push("predictionHit must be true or false");
  if (!Array.isArray(c.questions) || c.questions.length < 1 || c.questions.length > 5) e.push("questions: 1 to 5");
  for (const [i, q] of (c.questions ?? []).entries()) {
    if (!q.question || !q.expected) e.push(`questions[${i}]: question and expected are needed`);
    if (!["open", "compute", "gap"].includes(q.kind)) e.push(`questions[${i}].kind: open, compute or gap`);
    if (typeof q.correct !== "boolean" || typeof q.verified !== "boolean") e.push(`questions[${i}]: correct and verified must be true or false`);
    if (q.correct && !q.verified) e.push(`questions[${i}]: an unverified answer cannot be correct; say niet geverifieerd`);
  }
  return e;
}

// ---- the review queue --------------------------------------------------------------------------------------------------

/** Days until the next time, per step: a miss comes back after 2 days, then 1 week, then 3 weeks; then it is learned. */
export const STEPS = [2, 7, 21];

export interface DueItem {
  id: string;
  question: string;
  expected: string;
  concept?: string;
  from: string;
  step: number;
  due: string;
  addedAt: string;
}

const checksDir = (env: NodeJS.ProcessEnv) => join(learnHome(env), "checks");
const queueFile = (env: NodeJS.ProcessEnv) => join(learnHome(env), "due.json");
/** one read-change-write of the queue at a time: the CLI of opencode, Claude Code and a subagent may save at once */
const withQueue = <T>(env: NodeJS.ProcessEnv, fn: () => T): T => withFileLock(join(learnHome(env), "due.lock"), "the review queue", fn);
const day = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function readQueue(env: NodeJS.ProcessEnv): DueItem[] {
  try {
    return JSON.parse(readFileSync(queueFile(env), "utf8")) as DueItem[];
  } catch {
    return [];
  }
}
function writeQueue(env: NodeJS.ProcessEnv, q: DueItem[]): void {
  mkdirSync(learnHome(env), { recursive: true });
  writeFileSync(queueFile(env), JSON.stringify(q, null, 2) + "\n", "utf8");
}

/** Keeps a check and puts what was missed (and verified) into the queue, due in two days. */
export function saveCheck(env: NodeJS.ProcessEnv, c: CheckResult, now: number): { id: string; added: number; score: string } {
  const errors = validateCheck(c);
  if (errors.length) throw new DpekError(`the check is not valid: ${errors.join("; ")}`);
  const base = `${isoDay(now)}-${c.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "check"}`;
  const missed = c.skipped ? [] : c.questions.filter((q) => q.verified && !q.correct);
  const id = withQueue(env, () => {
    mkdirSync(checksDir(env), { recursive: true });
    // the same title on the same day is a second check, not a replacement of the first
    let id = base;
    for (let n = 2; existsSync(join(checksDir(env), `${id}.json`)); n++) id = `${base}-${n}`;
    writeFileSync(join(checksDir(env), `${id}.json`), JSON.stringify({ ...c, savedAt: new Date(now).toISOString() }, null, 2) + "\n", "utf8");
    const q = readQueue(env);
    for (const [i, m] of missed.entries()) q.push({ id: `${id}-${i + 1}`, question: m.question, expected: m.expected, ...(m.concept ? { concept: m.concept } : {}), from: id, step: 0, due: isoDay(now + STEPS[0] * day), addedAt: new Date(now).toISOString() });
    writeQueue(env, q);
    return id;
  });
  const verified = c.skipped ? [] : c.questions.filter((x) => x.verified);
  return { id, added: missed.length, score: c.skipped ? "overgeslagen" : `${verified.filter((x) => x.correct).length} van ${verified.length} raak` };
}

/** The questions due today or earlier, oldest first. */
export const dueNow = (env: NodeJS.ProcessEnv, now: number) => readQueue(env).filter((x) => x.due <= isoDay(now)).sort((a, b) => a.due.localeCompare(b.due));

/** Right: the next step (after the last it is learned and leaves the queue). Wrong: back to the first step. */
export function answerDue(env: NodeJS.ProcessEnv, id: string, correct: boolean, now: number): { learned: boolean; next?: string } {
  return withQueue(env, () => answerDueLocked(env, id, correct, now));
}
function answerDueLocked(env: NodeJS.ProcessEnv, id: string, correct: boolean, now: number): { learned: boolean; next?: string } {
  const q = readQueue(env);
  const i = q.findIndex((x) => x.id === id);
  if (i < 0) throw new DpekError(`no question ${id} in your review queue: dpek learn due lists them`);
  const step = correct ? q[i].step + 1 : 0;
  if (step >= STEPS.length) {
    q.splice(i, 1);
    writeQueue(env, q);
    return { learned: true };
  }
  q[i] = { ...q[i], step, due: isoDay(now + STEPS[step] * day) };
  writeQueue(env, q);
  return { learned: false, next: q[i].due };
}

/** The checks kept, newest first. */
export function readChecks(env: NodeJS.ProcessEnv): (CheckResult & { savedAt: string })[] {
  const dir = checksDir(env);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(dir, f), "utf8")) as CheckResult & { savedAt: string };
      } catch {
        return undefined;
      }
    })
    .filter((x): x is CheckResult & { savedAt: string } => !!x)
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Whether it works: per week the share of predictions that hit and of first answers that were right; skipped checks counted apart. */
export function checkStats(checks: (CheckResult & { savedAt: string })[]): { week: string; checks: number; skipped: number; predictionHit: number | null; firstRight: number | null }[] {
  const weeks = new Map<string, (CheckResult & { savedAt: string })[]>();
  for (const c of checks) {
    const d = new Date(c.savedAt);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    const w = isoDay(d.getTime());
    weeks.set(w, [...(weeks.get(w) ?? []), c]);
  }
  const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : null);
  return [...weeks.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([week, list]) => {
      const done = list.filter((c) => !c.skipped);
      const qs = done.flatMap((c) => c.questions.filter((q) => q.verified));
      return { week, checks: list.length, skipped: list.length - done.length, predictionHit: pct(done.filter((c) => c.predictionHit).length, done.length), firstRight: pct(qs.filter((q) => q.correct).length, qs.length) };
    });
}

/** The ten minutes of the week: the review questions due, one change of a few weeks ago to explain cold, one thing to do by hand. */
export function practice(env: NodeJS.ProcessEnv, now: number): { due: DueItem[]; cold?: { title: string; savedAt: string }; byHand: string } {
  const checks = readChecks(env).filter((c) => !c.skipped);
  const old = checks.find((c) => now - Date.parse(c.savedAt) >= 14 * day && now - Date.parse(c.savedAt) <= 42 * day) ?? checks[checks.length - 1];
  const missedConcepts = readQueue(env).map((x) => x.concept).filter((x): x is string => !!x);
  const topic = missedConcepts[0];
  return {
    due: dueNow(env, now).slice(0, 5),
    ...(old ? { cold: { title: old.title, savedAt: old.savedAt.slice(0, 10) } } : {}),
    byHand: topic
      ? `20 minuten zonder agent: een klein stuk met ${topic}, of een rode test van deze week zelf debuggen`
      : "20 minuten zonder agent: een kleine wijziging of een rode test van deze week zelf debuggen",
  };
}
