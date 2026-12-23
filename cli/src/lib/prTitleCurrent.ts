import { dpekProps } from "./aihubMarks.js";
import type { AdoClient } from "./ado.js";
import type { Facts } from "./prFill.js";
import { titleWithLevel, withLevel, withoutLevel, type TitleLevelConfig } from "./prTitleLevel.js";

/**
 * The PR title follows what the PR does: on every pr create, update and fill dpek writes the title again from its rule
 * (the team pattern, the story, the PR summary) with the right release level. A title someone wrote by hand is never
 * overwritten: only its release level is added (a wrong one is said), and dpek shows the title it would give.
 * Which title is dpek's: the one it wrote last (the PR property `dpek.title`), or, on a PR from before that property,
 * a title dpek's own rule gives (story, summary, first commit, branch).
 */

export const TITLE_PROPERTY = "dpek.title";
const PREVIEW = { "api-version": "7.1-preview.1" };

/** Set once dpek said "title written by hand, kept; dpek would give ...": the line is not repeated on every update. */
export const TITLE_NOTE_PROPERTY = "dpek.titleNote";
/** "off": the user took the acceptance-criteria block out of this PR's description (dpek pr update --no-criteria); it stays out. */
export const CRITERIA_PROPERTY = "dpek.criteria";

/** One PR read. Only an actual stored key can make a later write redundant.
 * Legacy aliases still apply when deciding whose title it is. */
export async function readPrProps(client: AdoClient, id: number): Promise<{ stored: Record<string, string>; values: Record<string, string> }> {
  try {
    const r = await client.get<{ value?: Record<string, { $value?: unknown }> }>(`${client.repoPath()}/pullRequests/${id}/properties`, PREVIEW);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.value ?? {})) if (typeof v?.$value === "string") out[k] = v.$value;
    // a pull request opened with aihub: what it remembered there (its title, "criteria: off") still counts
    return { stored: out, values: dpekProps(out) };
  } catch {
    return { stored: {}, values: {} };
  }
}

/** What dpek remembers, including properties written by the previous CLI. */
export async function dpekPropsOf(client: AdoClient, id: number): Promise<Record<string, string>> {
  return (await readPrProps(client, id)).values;
}

/** Remembers values on the pull request in one call (a failure is no reason to fail the command: the next run goes without). */
export async function rememberProps(client: AdoClient, id: number, props: Record<string, string>, stored?: Readonly<Record<string, string>>): Promise<void> {
  const ops = Object.entries(props).filter(([k, value]) => stored?.[k] !== value).map(([k, value]) => ({ op: "add", path: `/${k}`, value }));
  if (!ops.length) return;
  try {
    await client.jsonPatch("PATCH", `${client.repoPath()}/pullRequests/${id}/properties`, ops, PREVIEW);
  } catch {
    /* best effort */
  }
}

/** The title dpek wrote last on this PR, or undefined (none yet, or the properties cannot be read). */
export async function dpekTitleOf(client: AdoClient, id: number): Promise<string | undefined> {
  return (await dpekPropsOf(client, id))[TITLE_PROPERTY];
}

/** Remembers the title dpek wrote (a failure is no reason to fail the command: the next run falls back on the rule). */
export async function rememberTitle(client: AdoClient, id: number, title: string): Promise<void> {
  return rememberProps(client, id, { [TITLE_PROPERTY]: title });
}

const norm = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();

/** Is the current title dpek's: the stored one, else one of the titles dpek's rule gives (level ignored). */
export function ownedByDpek(current: string, stored: string | undefined, candidates: string[], rule?: TitleLevelConfig): boolean {
  const bare = (t: string) => norm(rule ? withoutLevel(t, rule) : t);
  if (stored !== undefined) return bare(current) === bare(stored);
  return candidates.filter(Boolean).some((c) => bare(c) === bare(current));
}

export interface TitlePlan {
  before: string;
  title: string;
  changed: boolean;
  /** dpek's own title (it may write it next time too) */
  owned: boolean;
  /** one line for the answer: old -> new, or why a hand-written title stayed and what dpek would give */
  note?: string;
  /** the note says "title written by hand, kept; dpek would give ...": said once per PR, the caller remembers it (TITLE_NOTE_PROPERTY) */
  handNote?: boolean;
}

/** The title after this run. `functional` is the title dpek's rule gives now (without a level). */
export function planTitle(o: {
  current: string;
  stored?: string;
  candidates: string[];
  functional: string;
  rule?: TitleLevelConfig;
  facts: Facts;
  changeType?: string;
  labels?: string[];
  set?: string;
  prRef?: number;
  /** dpek said before on this PR that the title is written by hand: not said again */
  handNoteSaid?: boolean;
}): TitlePlan {
  const owned = ownedByDpek(o.current, o.stored, [...o.candidates, o.functional], o.rule);
  const level = (t: string) => (o.rule ? titleWithLevel(t, o.rule, o.facts, { changeType: o.changeType, labels: o.labels, set: o.set, prRef: o.prRef }) : undefined);
  if (owned) {
    const r = level(o.functional);
    const next = r?.after ?? o.functional;
    const why = r?.why ? ` (${o.rule ? `level: ${r.why}${r.alternatives?.length ? `; or: ${r.alternatives.join(", ")}` : ""}` : ""})` : "";
    if (next === o.current) return { before: o.current, title: next, changed: false, owned };
    return { before: o.current, title: next, changed: true, owned, note: `title: "${o.current}" -> "${next}"${why}` };
  }
  // written by hand: only the level (added when missing, or the one the user set); a proposal when dpek's title differs
  const r = level(o.current);
  const next = r?.after ?? o.current;
  const lvl = r?.level;
  const proposal = o.rule && lvl ? withLevel(o.functional, lvl, o.rule) : o.functional;
  const parts: string[] = [];
  if (next !== o.current) parts.push(`title: "${o.current}" -> "${next}" (level only: ${r?.why}${r?.alternatives?.length ? `; or: ${r.alternatives.join(", ")}` : ""})`);
  if (r?.mismatch) parts.push(`title: ${r.mismatch}`);
  const bare = (t: string) => norm(o.rule ? withoutLevel(t, o.rule) : t);
  const handNote = bare(proposal) !== bare(next) && !o.handNoteSaid;
  if (handNote) parts.push(`title written by hand, kept; dpek would give "${proposal}" (take it: dpek pr update${o.prRef ? ` --pr ${o.prRef}` : ""} --title "${proposal.replace(/"/g, "'")}")`);
  return { before: o.current, title: next, changed: next !== o.current, owned, ...(parts.length ? { note: parts.join("; ") } : {}), ...(handNote ? { handNote } : {}) };
}
