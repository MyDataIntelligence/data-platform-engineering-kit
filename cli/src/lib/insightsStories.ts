// `dpek insights`: what each story cost, not each turn. A conversation belongs to the story it worked on: the id its dpek
// commands name (`--id 123`, `AB#123`), a story branch (`feature/123-...`) or worktree folder, else its title (`#123`); the
// most named one wins. A subagent's conversation counts for the story of the conversation that started it.
import type { Digest } from "./insights.js";

const IN_COMMAND = [/\bdpek\b[^\n]*?--id\s+(\d{2,7})\b/g, /\bAB#(\d{2,7})\b/g, /\b(?:feature|bugfix|fix|story|bug)[/_-](\d{2,7})(?=[-_/]|\b)/g];
const IN_DIR = /[\\/](?:feature|bugfix|fix|story|bug)[-_\\/](\d{2,7})(?=[-_\\/]|$)/;
const IN_TITLE = /(?:#|\b(?:story|bug|AB#)\s*)(\d{3,7})\b/i;

/** The story a conversation worked on, by its own commands, folders and title; undefined when none says so. */
export function storyOf(d: Digest): string | undefined {
  const count = new Map<string, number>();
  const add = (id: string | undefined, n = 1) => id && count.set(id, (count.get(id) ?? 0) + n);
  for (const t of d.tools ?? []) for (const re of IN_COMMAND) for (const m of (t.command ?? "").matchAll(re)) add(m[1]);
  for (const p of d.places ?? []) add(IN_DIR.exec(p.dir)?.[1]);
  add(IN_DIR.exec(d.folder ?? "")?.[1]);
  if (!count.size) add(IN_TITLE.exec(d.title ?? "")?.[1]);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export interface StoryCost {
  story: string;
  chats: number;
  steps: number;
  cost: number;
}

/** Cost and steps per story in the period, the most expensive first; conversations without a story as "-". */
export function costPerStory(digests: Digest[], since: number, until: number): StoryCost[] {
  const byId = new Map(digests.map((d) => [d.id, d]));
  const own = new Map<string, string | undefined>();
  const story = (d: Digest, depth = 0): string | undefined => {
    if (own.has(d.id)) return own.get(d.id);
    const s = storyOf(d) ?? (d.parent && depth < 5 && byId.has(d.parent) ? story(byId.get(d.parent)!, depth + 1) : undefined);
    own.set(d.id, s);
    return s;
  };
  const rows = new Map<string, StoryCost>();
  for (const d of digests) {
    const steps = (d.steps ?? []).filter((s) => s.at >= since && s.at <= until);
    if (!steps.length) continue;
    const key = story(d) ?? "-";
    const row = rows.get(key) ?? { story: key, chats: 0, steps: 0, cost: 0 };
    row.chats += d.parent ? 0 : 1;
    row.steps += steps.length;
    row.cost += steps.reduce((sum, s) => sum + (s.cost || 0), 0);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.cost - a.cost || b.steps - a.steps);
}

/** One line for the report: the five most expensive stories, and what had no story. */
export function storyCostLine(rows: StoryCost[], nl: boolean): string | undefined {
  const total = rows.reduce((s, r) => s + r.cost, 0);
  if (total <= 0) return undefined;
  const named = rows.filter((r) => r.story !== "-").slice(0, 5);
  const none = rows.find((r) => r.story === "-");
  const chats = (n: number) => `${n} ${n === 1 ? "chat" : "chats"}`;
  const parts = named.map((r) => `#${r.story} $${r.cost.toFixed(2)} (${chats(Math.max(1, r.chats))}, ${r.steps} ${nl ? "stappen" : "steps"})`);
  if (none && none.cost > 0) parts.push(`${nl ? "zonder story" : "no story"} $${none.cost.toFixed(2)}`);
  return parts.length ? `${nl ? "kosten per story" : "cost per story"}: ${parts.join(", ")}` : undefined;
}
