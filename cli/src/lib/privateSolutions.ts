import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { configHome } from "./configHome.js";
import type { ErrorRow } from "./workErrors.js";

/** Only an exact current or migrated ID can join a private note to a failure. Never infer a fix from a similar message. */
type Identity = { id: string; oldId?: string };
type Solution = { cause: string; fix: string; proof: string };
export interface PrivateNote {
  id?: string;
  body: string;
  date: string;
  path: string;
  solution?: Solution;
}

function fields(body: string): Solution | undefined {
  const cause = /^Cause:[ \t]+(.+)$/m.exec(body)?.[1].trim();
  const fix = /^Fix:[ \t]+(.+)$/m.exec(body)?.[1].trim();
  const proof = /^Verified:[ \t]+(.+)$/m.exec(body)?.[1].trim();
  return cause && fix && proof ? { cause, fix, proof } : undefined;
}

/** One directory scan, newest first. Automatic hints read only candidate IDs, never the whole notebook. */
export function privateNotes(env: NodeJS.ProcessEnv, only?: Identity[]): PrivateNote[] {
  const dir = join(configHome(env), "insights", "private-notes");
  const ids = only && new Set(only.flatMap(row => row.oldId ? [row.id, row.oldId] : [row.id]));
  if (ids && !ids.size) return [];
  const notes: PrivateNote[] = [];
  try {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith(".md")) continue;
      const id = /^([a-f0-9]{10})-/.exec(f.name)?.[1];
      if (ids && (!id || !ids.has(id))) continue;
      const path = join(dir, f.name);
      try {
        const body = stripVTControlCharacters(readFileSync(path, "utf8")).trim();
        if (!body) continue;
        const date = f.name.slice(id ? 11 : 0, (id ? 11 : 0) + 23);
        notes.push({ id, body, date, path, solution: fields(body) });
      } catch {
        /* One inaccessible note must not hide the rest. */
      }
    }
  } catch {
    /* The notebook is optional. */
  }
  return notes.sort((a, b) => b.date.localeCompare(a.date));
}

/** The failure log and commit reminders need existence only. Private content stays out of logs, prompts and PRs. */
export function privateLinks(env: NodeJS.ProcessEnv, rows: Identity[]) {
  const links = new Map<string, "solution" | "note">();
  const byId = new Map(rows.map(row => [row.id, row.id]));
  for (const row of rows) if (row.oldId && !byId.has(row.oldId)) byId.set(row.oldId, row.id);
  for (const note of privateNotes(env, rows)) {
    const id = note.id && byId.get(note.id);
    if (id && (!links.has(id) || note.solution)) links.set(id, note.solution ? "solution" : "note");
  }
  return links;
}

export type KnowledgeEntry = {
  source: string;
  title: string;
  detail: string;
  errorId?: string;
  resolution?: "open" | "note" | "private" | "local" | "team";
  notes?: number;
  count?: number;
  status?: ErrorRow["status"];
  errorSource?: string;
};

const labels = { open: "Nog geen oplossing", note: "Privénotitie", private: "Privéoplossing", local: "Oplossing vastgelegd", team: "Teamoplossing" };

/** A local read model for Mijn kennis. Never change the publication state of a failure because a private note exists. */
export function errorEntry(r: ErrorRow, notes: PrivateNote[]): KnowledgeEntry {
  const solutions = notes.filter(n => n.solution);
  const resolution = r.fix ? r.status === "team" ? "team" : "local" : solutions.length ? "private" : notes.length ? "note" : "open";
  const label = labels[resolution];
  const message = stripVTControlCharacters(r.message).trim();
  const title = stripVTControlCharacters(r.title || message).trim() || "Melding zonder leesbare fouttekst";
  const location = [r.repo, r.branch].filter(Boolean).join(" · ");
  const sections = [
    `Fout ${r.id} · ${r.source} · ${r.count}x · laatst gezien ${r.last.slice(0, 10)}`,
    [title === message ? "" : message, location].filter(Boolean).join("\n"),
  ];
  if (r.fix) sections.push([label, r.when && `Wanneer · ${r.when}`, r.cause && `Oorzaak · ${r.cause}`, `Oplossing · ${r.fix}`, ...(r.links ?? [])].filter(Boolean).join("\n"));
  if (!r.fix && !solutions.length) sections.push("Nog geen oplossing vastgelegd. Leg na een geslaagde hertest de oorzaak, wijziging en uitkomst vast.");
  for (const note of solutions.slice(0, 3)) {
    const { cause, fix, proof } = note.solution!;
    sections.push(`Privéoplossing · ${note.date.slice(0, 10)}\nOorzaak · ${cause}\nOplossing · ${fix}\nTestbewijs · ${proof}`);
  }
  if (notes.length) {
    const text = notes.length === 1 ? "1 gekoppelde privénotitie" : `${notes.length} gekoppelde privénotities`;
    sections.push(`${text}. Bekijk alle details via ‘Oplossingen en privénotities’ met foutnummer ${r.id}.\ndpek insights recall ${r.id} --kind private`);
  }
  return {
    title: `${label} · ${title}`, source: `error · ${r.count}x · ${r.source}`, detail: sections.filter(Boolean).join("\n\n"),
    errorId: r.id, resolution, notes: notes.length, count: r.count, status: r.status, errorSource: r.source,
  };
}
