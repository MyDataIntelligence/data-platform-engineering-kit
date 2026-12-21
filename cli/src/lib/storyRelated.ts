// Other stories of the team that are still before the work, and what they share with this one: the same tables, files,
// repositories or search terms, the same parent feature, a very similar title, or an order Azure DevOps already holds.
// Facts, no model: one read of those stories, a comparison of what their texts name. Used by `dpek story related` and,
// with the nu-straks build-up, by every refine (the "Samen met" line and the "i overlap" lines of the check).
// A suggestion is only text; the real Predecessor/Successor link is set by `dpek story order`, after the user's yes.
import { LABELS, groupLines, htmlText, withReference, type Lang } from "./storyBuildUp.js";

export type FactKind = "table" | "file" | "repo" | "term" | "tag";

export interface StoryFacts {
  id: number;
  title: string;
  state?: string;
  url?: string;
  parent?: number;
  facts: Map<string, FactKind>;
}

export interface Related {
  id: number;
  title: string;
  state: string;
  url: string;
  shared: { kind: FactKind | "parent" | "title"; value: string }[];
  /** an order Azure DevOps holds: this story comes "after" the other, or "before" it */
  order?: "after" | "before";
  research: boolean;
  score: number;
}

const EXT = "py|sql|ipynb|ya?ml|json|ps1|sh|ts|js|csv|txt|md|bicep|tf|scala|r|dbx|pbix|bim";
const FILE = new RegExp(`(?:^|[\\s(\`'"/])([\\w.-]*[\\w-]\\.(?:${EXT}))(?=$|[\\s)\`'",.;:])`, "gi");
// schema.table: two identifiers, the second no file extension, not inside an address
const TABLE = /(?<![\w/@.-])([a-z][a-z0-9_]*)\.([a-z_][a-z0-9_]{2,})(?![\w/(-]|\.\w)/gi;
const NOT_SCHEMA = new Set(["www", "e", "i", "bv", "eg", "ie", "dev", "docs", "nl", "en", "com", "azure", "microsoft", "system"]);
const STOP = new Set(["de", "het", "een", "en", "van", "voor", "met", "in", "op", "te", "naar", "bij", "the", "a", "an", "and", "of", "for", "with", "to", "on", "at", "by", "onderzoek", "research", "story"]);

/** What a story text names: tables, files, the repositories of its Waar line, the terms it says to search for or puts in code. */
export function factsOf(html: string): Map<string, FactKind> {
  const out = new Map<string, FactKind>();
  const text = htmlText(html);
  for (const m of text.matchAll(FILE)) out.set(m[1].split("/").pop()!.toLowerCase(), "file");
  for (const m of text.matchAll(TABLE)) {
    if (NOT_SCHEMA.has(m[1].toLowerCase()) || new RegExp(`^(?:${EXT})$`, "i").test(m[2])) continue;
    out.set(`${m[1]}.${m[2]}`.toLowerCase(), "table");
  }
  // Verwijzingen > Code: "<repository> · <folder> · <file>, <what it is>" per line; the first part is the repository
  for (const line of groupLines(text, "code")) {
    const name = line.split("·")[0].replace(/\s*\(.*$/, "").trim();
    if (name && !/\s/.test(name) && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), "repo");
  }
  for (const line of text.split("\n")) {
    // a story written before the groups: its line "Waar: ..."
    const where = /^\s*(?:waar|where)\s*:\s*(.*)$/i.exec(line)?.[1];
    if (!where) continue;
    for (const part of where.split("·").map((p) => p.trim())) {
      const search = /^(?:zoek op|search for)\s+(.+)$/i.exec(part)?.[1];
      if (search) for (const term of search.split(/,|\s+(?:en|and|of|or)\s+/)) addTerm(out, term);
      else {
        const name = part.replace(/\s*\(.*$/, "").trim();
        if (name && !/\s/.test(name) && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), "repo");
      }
    }
  }
  for (const m of html.matchAll(/<code\b[^>]*>([^<]{3,40})<\/code>/gi)) addTerm(out, m[1]);
  return out;
}

const addTerm = (out: Map<string, FactKind>, raw: string) => {
  const t = raw.replace(/[`'"]/g, "").trim().toLowerCase();
  if (t.length >= 3 && !/\s/.test(t) && !out.has(t)) out.set(t, "term");
};

const words = (t: string) => new Set(t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9_]+/).filter((w) => w.length > 2 && !STOP.has(w)));

/** How much two titles say the same (shared words over all words); 1 is the same title. */
export function titleLikeness(a: string, b: string): number {
  const [x, y] = [words(a), words(b)];
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / (x.size + y.size - n);
}

const WEIGHT: Record<Related["shared"][number]["kind"], number> = { table: 3, file: 3, term: 2, parent: 2, title: 2, repo: 1, tag: 1 };
const isResearch = (title: string) => /^\s*(onderzoek|research|spike)\b/i.test(title);

/**
 * The other stories that share something with `me`, the strongest first. One shared repository or one shared tag alone is
 * no overlap (most stories of a team are in the same repository and carry the team's tags); an order Azure DevOps holds
 * always counts.
 */
export function compareStories(me: StoryFacts, others: StoryFacts[], order: Map<number, "after" | "before"> = new Map()): Related[] {
  const out: Related[] = [];
  for (const o of others) {
    if (o.id === me.id) continue;
    const shared: Related["shared"] = [];
    for (const [k, kind] of me.facts) if (o.facts.get(k) === kind) shared.push({ kind, value: k });
    if (me.parent && o.parent === me.parent) shared.push({ kind: "parent", value: String(me.parent) });
    if (titleLikeness(me.title, o.title) >= 0.5) shared.push({ kind: "title", value: o.title });
    const score = shared.reduce((n, x) => n + WEIGHT[x.kind], 0) + (order.has(o.id) ? 10 : 0);
    if (score < 2) continue;
    out.push({ id: o.id, title: o.title, state: o.state ?? "", url: o.url ?? "", shared: shared.sort((a, b) => WEIGHT[b.kind] - WEIGHT[a.kind]), order: order.get(o.id), research: isResearch(o.title), score });
  }
  return out.sort((a, b) => b.score - a.score || a.id - b.id);
}

const PHRASE = {
  nl: {
    table: (x: string) => `raakt dezelfde tabel ${x}: samen oppakken?`,
    file: (x: string) => `raakt hetzelfde bestand ${x}: samen oppakken?`,
    term: (x: string) => `noemt ook ${x}: samen oppakken?`,
    repo: (x: string) => `werkt ook in ${x}`,
    tag: (x: string) => `heeft ook het label ${x}`,
    parent: () => "zelfde feature: samen oppakken?",
    title: () => "lijkt op deze story: dubbel?",
    after: "volgt op",
    before: "volgt hierop",
    research: "is een onderzoek naar hetzelfde: eerst dat?",
  },
  en: {
    table: (x: string) => `touches the same table ${x}: take them together?`,
    file: (x: string) => `touches the same file ${x}: take them together?`,
    term: (x: string) => `also names ${x}: take them together?`,
    repo: (x: string) => `also works in ${x}`,
    tag: (x: string) => `also has the tag ${x}`,
    parent: () => "same feature: take them together?",
    title: () => "looks like this story: a duplicate?",
    after: "follows",
    before: "follows this one",
    research: "is a research into the same: that first?",
  },
};

/** One story of the "Samen met" line in plain words: "#4720 raakt dezelfde tabel silver.klant: samen oppakken?". */
export function relationText(r: Related, lang: Lang): string {
  const p = PHRASE[lang];
  const ref = r.url ? `[#${r.id}](${r.url})` : `#${r.id}`;
  if (r.order === "after") return `${p.after} ${ref}`;
  if (r.order === "before") return `${ref} ${p.before}`;
  if (r.research) return `${ref} ${p.research}`;
  const top = r.shared[0];
  return `${ref} ${top.kind === "parent" || top.kind === "title" ? p[top.kind]() : p[top.kind](top.value)}`;
}

/**
 * The related stories as the items of Verwijzingen > Gerelateerd (at most `max`), one per line, or undefined when nothing
 * was found: an empty group is left out.
 */
export function togetherLine(found: Related[], lang: Lang, max = 3): string | undefined {
  if (!found.length) return undefined;
  return found.slice(0, max).map((r) => `- ${relationText(r, lang)}`).join("\n");
}

/** The check's information line: "i overlap: #4720 (silver.klant)". */
export const overlapLine = (r: Related): string => `  i overlap: #${r.id} (${r.order ? (r.order === "after" ? "predecessor" : "successor") : r.shared.map((s) => (s.kind === "parent" ? `feature #${s.value}` : s.kind === "title" ? "title" : s.value)).slice(0, 3).join(", ")})`;

/** The text of a related story for `dpek story related`: its state, title and the facts it shares. */
export const relatedRow = (r: Related): string => `#${r.id} [${r.state}] ${r.title}${r.order ? ` (${r.order === "after" ? "predecessor" : "successor"})` : ""}\n    ${r.shared.map((s) => `${s.kind} ${s.kind === "parent" ? `#${s.value}` : s.value}`).join(", ") || "-"}${r.url ? `\n    ${r.url}` : ""}`;

/**
 * Puts the related stories in a body file, under Verwijzingen > Gerelateerd of its description (the group is made when the
 * body has none). A story the body names already (#4720) is not added a second time.
 */
export function withTogether(body: string, items: string | undefined, lang: Lang = "nl"): string {
  if (!items) return body;
  const fresh = items.split("\n").filter((item) => {
    const id = /#(\d+)/.exec(item)?.[1];
    return item.trim() && !(id && new RegExp(`#${id}(?!\\d)`).test(body));
  });
  return withReference(body, "related", fresh, lang);
}

// ---- Azure DevOps: one read of the stories before the work --------------------------------------------------------------

type Stories = import("./stories/core.js").Stories;

const DESC = "System.Description";
const AC = "Microsoft.VSTS.Common.AcceptanceCriteria";

/** The states the team uses before the work (category Proposed in the process: New, Define, Refine, Ready, Approved, ...). */
export async function statesBeforeWork(s: Stories, type: string): Promise<string[]> {
  const { statesOf } = await import("./stories/core.js");
  return (await statesOf(s, type)).filter((x) => x.category === "Proposed").map((x) => x.name);
}

const factsOfFields = (id: number, f: Record<string, any>, url?: string): StoryFacts => {
  const tags = String(f["System.Tags"] ?? "")
    .split(";")
    .map((t) => t.trim())
    .filter(Boolean);
  const facts = factsOf(`${String(f[DESC] ?? "")}\n${String(f[AC] ?? "")}`);
  for (const t of tags) if (!facts.has(t.toLowerCase())) facts.set(t.toLowerCase(), "tag");
  return { id, title: String(f["System.Title"] ?? ""), state: String(f["System.State"] ?? ""), url, parent: f["System.Parent"] ? Number(f["System.Parent"]) : undefined, facts };
};

/**
 * The stories of the team that share facts with story `id`: the same type, a state before the work, under the same area
 * path. Done, closed and removed stories are never read. `notes` says what could not be read (then the list may be short).
 */
export async function findRelated(s: Stories, id: number): Promise<{ found: Related[]; states: string[]; read: number; notes: string[] }> {
  const core = await import("./stories/core.js");
  const w = await s.c.get<{ fields?: Record<string, any>; relations?: { rel: string; url: string }[] }>(`wit/workitems/${id}`, { $expand: "relations" });
  const f = w.fields ?? {};
  const type = String(f["System.WorkItemType"] ?? "") || (await core.storyTypeOf(s));
  const notes: string[] = [];
  let states: string[] = [];
  try {
    states = await statesBeforeWork(s, type);
  } catch (e) {
    notes.push(`the states of ${type} could not be read (${(e as Error).message.split("\n")[0]})`);
  }
  if (!states.length) return { found: [], states, read: 0, notes: [...notes, `no state of ${type} is before the work (category Proposed): nothing compared`] };
  // an order Azure DevOps holds already (Predecessor / Successor)
  const order = new Map<number, "after" | "before">();
  for (const r of w.relations ?? []) {
    const other = Number(/workItems\/(\d+)/i.exec(r.url)?.[1]);
    if (r.rel === "System.LinkTypes.Dependency-Reverse") order.set(other, "after");
    if (r.rel === "System.LinkTypes.Dependency-Forward") order.set(other, "before");
  }
  const area = String(f["System.AreaPath"] ?? "");
  const query = [
    "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project",
    `AND [System.WorkItemType] = ${core.q(type)}`,
    `AND [System.State] IN (${states.map(core.q).join(", ")})`,
    `AND [System.Id] <> ${id}`,
    area ? `AND [System.AreaPath] UNDER ${core.q(area)}` : "",
    "ORDER BY [System.ChangedDate] DESC",
  ].filter(Boolean).join(" ");
  const ids = await core.wiql(s, query, 200);
  const fields = ["System.Id", "System.Title", "System.State", "System.WorkItemType", "System.Tags", "System.Parent", DESC, AC];
  const rows = ids.length ? await core.fetchFields(s, ids, fields) : [];
  // a story whose state is no longer before the work (moved since the query) is left out
  const before = new Set(states.map((x) => x.toLowerCase()));
  const others = rows.filter((r) => before.has(String(r["System.State"] ?? "").toLowerCase())).map((r) => factsOfFields(Number(r["System.Id"]), r, s.c.workItemUrl(Number(r["System.Id"]))));
  return { found: compareStories(factsOfFields(id, f), others, order), states, read: others.length, notes };
}
