import { DpekError } from "./errors.js";
import { isTestPath, symbolsOf, type ChangeFacts, type FileChange, type Hunk } from "./learn.js";
import { saveCheck, type CheckQuestion } from "./learnCheck.js";

/**
 * A lesson file for iDiagram Learn (its docs/file-format.md, "Lesson files"): the change as blocks on levels to zoom
 * through, before and now side by side, and a guided tour. The CLI builds the blocks and a plain tour from the facts;
 * the explain skill writes the story (the sentences of the tour, the walk-throughs) and `applyStory` checks it against
 * the blocks. iDiagram only shows the file: it reads no repository and keeps no results.
 */

export type Lang = "nl" | "en";
type Status = "added" | "removed" | "changed" | "unchanged";

export interface LessonNode {
  id: string;
  parent: string;
  label: string;
  kind: string;
  group: string;
  status: Status;
  detail: string;
  path?: string;
  line?: number;
  source?: string;
  before?: string;
  after?: string;
  decision?: string;
  alternative?: string;
}

export interface TourStep {
  say: string;
  look?: string;
  after?: string;
  at?: string;
  show?: string[];
  code?: boolean;
  walk?: { walk?: number; case: number; reveal?: "before" | "ask" | "both" };
}

export interface Walk {
  node?: string;
  title: string;
  intro?: string;
  checks: { id: string; question: string; why?: string }[];
  results: { label: string; effect?: string; tone?: string }[];
  versions: { label: string; code?: string; checks?: string[]; lines?: Record<string, number> }[];
  cases: { label: string; note?: string; runs: { steps: [string, boolean][]; result: number }[] }[];
}

export interface LessonFile {
  kind: "lesson";
  version: 1;
  id: string;
  title: string;
  description: string;
  /** "facts": the tour is built from the facts only; "story": the sentences were written for this change. */
  narration: "facts" | "story";
  levels: string[];
  nodes: LessonNode[];
  edges: { from: string; to: string; label: string }[];
  commits: { id: string; label: string }[];
  tour: TourStep[];
  walks: Walk[];
}

/** What the explain skill writes on top of the blocks (references/tour.md of the skill). */
export interface LessonStory {
  title?: string;
  description?: string;
  /** Per block id: the sentence that explains it, and the choice that was made. */
  blocks?: Record<string, { detail?: string; decision?: string; alternative?: string }>;
  tour?: TourStep[];
  walks?: Walk[];
}

const MAX_CODE = 6000;
const MAX_CONTEXT = 12;
const MAX_TOUR_FOLDERS = 3;
const MAX_TOUR_FILES = 2;

const T = {
  nl: {
    levels: ["Mappen", "Bestanden", "Functies"],
    root: "(hoofdmap)",
    usedBy: "gebruikt door",
    testedBy: "getest door",
    defines: "bevat",
    folder: (n: number, changed: number) => `${n} bestand(en) in deze les, waarvan ${changed} gewijzigd.`,
    file: (f: FileChange) => `${STATUS_NL[f.status]}: +${f.additions} −${f.deletions} regels. Voor en na tonen alleen de gewijzigde regels.`,
    symbol: (path: string) => `Gewijzigde naam in ${path}.`,
    mention: (name: string, line: number, text: string) => `Noemt ${name} op regel ${line}: ${text}`,
    description: (f: ChangeFacts) => `${f.stats.files} bestand(en), +${f.stats.additions} −${f.stats.deletions} regels. Wie een naam gebruikt komt uit een tekstzoekactie, geen aanroepgrafiek.`,
    tourAll: (files: number, folders: number) => `Deze wijziging raakt ${files} bestand(en) in ${folders} map(pen).`,
    tourAllLook: "De gemarkeerde mappen bevatten de wijziging.",
    tourFolder: (folder: string, n: number, biggest: string) => `In ${folder} ${n === 1 ? "is 1 bestand" : `zijn ${n} bestanden`} gewijzigd. Het meeste verandert in ${biggest}.`,
    tourFolderLook: (added: number, removed: number) => (added || removed ? `Links voor, rechts nu: ${added} nieuw, ${removed} verwijderd. Een gestippeld vak is een bestand dat er toen nog niet was, of nu weg is.` : "Oranje is gewijzigd."),
    tourCode: (path: string, f: FileChange) => `${path}: +${f.additions} −${f.deletions} regels.`,
    tourCodeLook: "Rood is weg, groen is nieuw. Alleen de gewijzigde regels staan er.",
    tourUse: (files: number, tests: number) => `De gewijzigde namen komen ook voor in ${files} ander(e) bestand(en), waarvan ${tests} test(s).`,
    tourUseLook: "Dit is een tekstzoekactie, geen bewijs dat ze elkaar aanroepen.",
  },
  en: {
    levels: ["Folders", "Files", "Functions"],
    root: "(root)",
    usedBy: "used by",
    testedBy: "tested by",
    defines: "defines",
    folder: (n: number, changed: number) => `${n} file(s) in this lesson, ${changed} of them changed.`,
    file: (f: FileChange) => `${f.status}: +${f.additions} −${f.deletions} lines. Before and after show the changed lines only.`,
    symbol: (path: string) => `Changed name in ${path}.`,
    mention: (name: string, line: number, text: string) => `Names ${name} on line ${line}: ${text}`,
    description: (f: ChangeFacts) => `${f.stats.files} file(s), +${f.stats.additions} −${f.stats.deletions} lines. Who uses a name comes from a text search, not a call graph.`,
    tourAll: (files: number, folders: number) => `This change touches ${files} file(s) in ${folders} folder(s).`,
    tourAllLook: "The marked folders hold the change.",
    tourFolder: (folder: string, n: number, biggest: string) => `In ${folder} ${n === 1 ? "1 file" : `${n} files`} changed. Most of it is in ${biggest}.`,
    tourFolderLook: (added: number, removed: number) => (added || removed ? `Left before, right now: ${added} new, ${removed} removed. A dashed box is a file that was not there yet, or is gone.` : "Orange is changed."),
    tourCode: (path: string, f: FileChange) => `${path}: +${f.additions} −${f.deletions} lines.`,
    tourCodeLook: "Red is gone, green is new. Only the changed lines are shown.",
    tourUse: (files: number, tests: number) => `The changed names also appear in ${files} other file(s), ${tests} of them tests.`,
    tourUseLook: "This is a text search, not proof that they call each other.",
  },
};
const STATUS_NL: Record<FileChange["status"], string> = { added: "nieuw", modified: "gewijzigd", deleted: "verwijderd", renamed: "hernoemd" };

const clip = (s: string) => (s.length > MAX_CODE ? `${s.slice(0, MAX_CODE)}\n…` : s);
const topOf = (path: string) => (path.includes("/") ? path.slice(0, path.indexOf("/")) : "");
const below = (path: string) => (path.includes("/") ? path.slice(path.indexOf("/") + 1) : path);
const kindOf = (path: string) => (isTestPath(path) ? "test" : /\.ya?ml$/i.test(path) && /(pipelines?|workflows?)/i.test(path) ? "pipeline" : "file");
const statusOf = (f: FileChange): Status => (f.status === "added" ? "added" : f.status === "deleted" ? "removed" : "changed");
const sides = (hunks: Hunk[]) => ({ before: clip(hunks.flatMap((h) => h.removed).join("\n")), after: clip(hunks.flatMap((h) => h.added).join("\n")) });

/** The blocks, the links and a plain tour of a change, from its facts alone. */
export function lessonFrom(facts: ChangeFacts, lang: Lang): LessonFile {
  const t = T[lang];
  const nodes: LessonNode[] = [];
  const edges: LessonFile["edges"] = [];
  const byId = new Map<string, LessonNode>();
  const add = (n: LessonNode) => {
    byId.set(n.id, n);
    nodes.push(n);
    return n;
  };
  const folder = (path: string) => {
    const top = topOf(path);
    const id = `d:${top}`;
    return byId.get(id) ?? add({ id, parent: "", label: top ? `${top}/` : t.root, kind: "repo", group: "", status: "unchanged", detail: "" });
  };
  const hasFull = facts.files.some((f) => f.hunks !== undefined);
  for (const f of facts.files) {
    const d = folder(f.path);
    const hunks = f.hunks ?? [];
    add({ id: `f:${f.path}`, parent: d.id, label: below(f.path), kind: kindOf(f.path), group: d.label, status: statusOf(f), detail: t.file(f), path: f.path, line: hunks[0]?.newStart ?? 1, source: `${f.path}:${hunks[0]?.newStart ?? 1}`, ...sides(hunks) });
  }
  const word = (name: string) => new RegExp(`(?<![A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_])`);
  const symbol = (file: LessonNode, change: FileChange, s: { name: string; kind: string; file: string; line: number }, status: Status, own: Hunk[]) =>
    add({ id: `s:${s.file}#${s.name}`, parent: file.id, label: s.kind === "function" ? `${s.name}()` : s.name, kind: s.kind === "model" ? "file" : "function", group: file.label, status, detail: t.symbol(s.file), path: s.file, line: s.line, source: `${s.file}:${s.line}`, ...sides(own) });
  for (const s of facts.symbols) {
    const file = byId.get(`f:${s.file}`);
    const change = facts.files.find((f) => f.path === s.file);
    if (!file || !change || byId.has(`s:${s.file}#${s.name}`)) continue;
    const hunks = change.hunks ?? [];
    // the hunks that touch this name: the one it was found in, and any that git puts under its heading
    const own = hunks.filter((h) => (s.line >= h.newStart && s.line <= h.newStart + Math.max(h.newLines, 1)) || h.header.includes(s.name));
    // a name no removed line and no hunk heading knows is new; the facts hold the changed lines only, so this is a reading of the diff
    const before = word(s.name);
    const isNew = change.status === "added" || (hunks.length > 0 && !hunks.some((h) => before.test(h.header) || h.removed.some((l) => before.test(l))));
    symbol(file, change, s, isNew ? "added" : change.status === "deleted" ? "removed" : "changed", own);
  }
  // a name that only the removed lines define, and that no added line still names, is gone
  const old = symbolsOf(facts.files.map((f) => ({ ...f, hunks: (f.hunks ?? []).map((h) => ({ ...h, header: "", added: h.removed, newStart: h.oldStart, newLines: h.oldLines })) })));
  for (const s of old) {
    const file = byId.get(`f:${s.file}`);
    const change = facts.files.find((f) => f.path === s.file);
    if (!file || !change || byId.has(`s:${s.file}#${s.name}`)) continue;
    const hunks = change.hunks ?? [];
    const now = word(s.name);
    // still defined or called in the new lines (name( or name =): changed or moved, not gone. A mention in a comment does not count
    const live = new RegExp(`${now.source}\\s*(\\(|=[^=])`);
    if (hunks.some((h) => now.test(h.header) || h.added.some((l) => live.test(l)))) continue;
    symbol(file, change, s, "removed", hunks.filter((h) => h.removed.some((l) => now.test(l))).map((h) => ({ ...h, added: [] })));
  }
  // who names a changed name: at most a handful of files, as context next to the change
  const context = new Set<string>();
  for (const [list, label] of [[facts.impact.callers, t.usedBy], [facts.impact.tests, t.testedBy]] as const) {
    for (const r of list) {
      const id = `f:${r.file}`;
      if (!byId.has(id)) {
        if (context.size >= MAX_CONTEXT) continue;
        context.add(r.file);
        const d = folder(r.file);
        add({ id, parent: d.id, label: below(r.file), kind: kindOf(r.file), group: d.label, status: "unchanged", detail: t.mention(r.symbol, r.line, r.text), path: r.file, line: r.line, source: `${r.file}:${r.line}` });
      }
      const from = nodes.find((n) => n.id.startsWith("s:") && n.id.endsWith(`#${r.symbol}`));
      const fromFile = from ? byId.get(from.parent) : undefined;
      // on the map a link shows between blocks of one level: file to file (and folder to folder)
      if (fromFile && fromFile.id !== id && !edges.some((e) => e.from === fromFile.id && e.to === id)) edges.push({ from: fromFile.id, to: id, label });
      const a = fromFile?.parent;
      const b = byId.get(id)?.parent;
      if (a && b && a !== b && !edges.some((e) => e.from === a && e.to === b)) edges.push({ from: a, to: b, label });
    }
  }
  for (const d of nodes.filter((n) => !n.parent)) {
    const inside = nodes.filter((n) => n.parent === d.id);
    d.detail = t.folder(inside.length, inside.filter((n) => n.status !== "unchanged").length);
  }
  const changed = (id: string) => nodes.filter((n) => n.parent === id && n.status !== "unchanged");
  const churn = (n: LessonNode) => {
    const f = facts.files.find((x) => x.path === n.path);
    return f ? f.additions + f.deletions : 0;
  };
  const folders = nodes.filter((n) => !n.parent && changed(n.id).length).sort((a, b) => changed(b.id).reduce((x, n) => x + churn(n), 0) - changed(a.id).reduce((x, n) => x + churn(n), 0));
  const tour: TourStep[] = [{ say: t.tourAll(facts.stats.files, folders.length), look: t.tourAllLook, show: folders.map((d) => d.id).slice(0, 12) }];
  for (const d of folders.slice(0, MAX_TOUR_FOLDERS)) {
    const files = changed(d.id).sort((a, b) => churn(b) - churn(a));
    tour.push({ at: d.id, show: files.slice(0, 6).map((n) => n.id), say: t.tourFolder(d.label, files.length, files[0].label), look: t.tourFolderLook(files.filter((n) => n.status === "added").length, files.filter((n) => n.status === "removed").length) });
  }
  if (hasFull) {
    for (const n of nodes.filter((x) => x.id.startsWith("f:") && x.status !== "unchanged" && (x.before || x.after)).sort((a, b) => churn(b) - churn(a)).slice(0, MAX_TOUR_FILES)) {
      const f = facts.files.find((x) => x.path === n.path) as FileChange;
      tour.push({ show: [n.id], code: true, say: t.tourCode(n.path as string, f), look: t.tourCodeLook });
    }
  }
  if (context.size) {
    const tests = [...context].filter(isTestPath).length;
    tour.push({ show: [...new Set([...context].map((p) => `d:${topOf(p)}`))], say: t.tourUse(context.size, tests), look: t.tourUseLook });
  }
  const levels = t.levels.slice(0, nodes.some((n) => n.id.startsWith("s:")) ? 3 : 2);
  const name = facts.source.pr ? `PR ${facts.source.pr}` : facts.source.branch;
  return {
    kind: "lesson",
    version: 1,
    // the head as the range names it (a commit or a branch): the same change gives the same file name
    id: `${facts.source.pr ? `pr-${facts.source.pr}` : facts.source.branch}-${facts.source.head.slice(0, 12)}`.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, ""),
    title: facts.commits.length === 1 ? `${name} · ${facts.commits[0].subject}` : name,
    description: t.description(facts),
    narration: "facts",
    levels,
    nodes: shownFirst(nodes, tour),
    edges,
    commits: facts.commits.map((c) => ({ id: c.sha, label: c.subject })),
    tour,
    walks: [],
  };
}

/** The blocks with those a tour step shows first among their siblings: a level shows nine blocks at a time. */
export function shownFirst(nodes: LessonNode[], tour: TourStep[]): LessonNode[] {
  const rank = new Map<string, number>();
  for (const step of tour) for (const id of step.show ?? []) if (!rank.has(id)) rank.set(id, rank.size);
  const at = (n: LessonNode) => rank.get(n.id) ?? Number.MAX_SAFE_INTEGER;
  return nodes.map((n, i) => ({ n, i })).sort((a, b) => at(a.n) - at(b.n) || a.i - b.i).map((x) => x.n);
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const isText = (x: unknown): x is string => typeof x === "string" && !!x.trim();

/** The problems of a walk-through, in the words of the file ("walks[0].cases[1]..."): [] when iDiagram will show all of it. */
function walkProblems(w: unknown, at: string, ids: Set<string>): string[] {
  const e: string[] = [];
  if (!isObj(w)) return [`${at}: not an object`];
  if (!isText(w.title)) e.push(`${at}.title is missing`);
  if (w.node !== undefined && !ids.has(String(w.node))) e.push(`${at}.node: no block "${String(w.node)}"`);
  const checks = Array.isArray(w.checks) ? w.checks : [];
  if (!checks.length || checks.length > 30) e.push(`${at}.checks: 1 to 30`);
  const known = new Set<string>();
  for (const [i, c] of checks.entries()) {
    if (!isObj(c) || !isText(c.id) || !isText(c.question)) e.push(`${at}.checks[${i}]: id and question are needed`);
    else if (known.has(c.id)) e.push(`${at}.checks[${i}]: id "${c.id}" twice`);
    else known.add(c.id);
  }
  const results = Array.isArray(w.results) ? w.results : [];
  if (results.length < 2 || results.length > 6 || results.some((r) => !isObj(r) || !isText(r.label))) e.push(`${at}.results: 2 to 6, each with a label`);
  const versions = Array.isArray(w.versions) ? w.versions : [];
  if (!versions.length || versions.length > 3) e.push(`${at}.versions: 1 to 3`);
  const asks = versions.map((v, i) => {
    const list = isObj(v) && Array.isArray(v.checks) ? v.checks.map(String) : [...known];
    for (const id of list) if (!known.has(id)) e.push(`${at}.versions[${i}].checks: no check "${id}"`);
    return new Set(list);
  });
  const cases = Array.isArray(w.cases) ? w.cases : [];
  if (!cases.length || cases.length > 40) e.push(`${at}.cases: 1 to 40`);
  for (const [i, c] of cases.entries()) {
    const here = `${at}.cases[${i}]`;
    if (!isObj(c) || !isText(c.label) || !Array.isArray(c.runs)) {
      e.push(`${here}: label and runs are needed`);
      continue;
    }
    if (c.runs.length !== versions.length) e.push(`${here}.runs: one per version (${versions.length}), found ${c.runs.length}`);
    for (const [k, r] of c.runs.entries()) {
      if (!isObj(r) || !Number.isInteger(r.result) || !results[r.result as number]) {
        e.push(`${here}.runs[${k}].result: the index of a result (0 to ${results.length - 1})`);
        continue;
      }
      for (const s of Array.isArray(r.steps) ? r.steps : []) {
        if (!Array.isArray(s) || typeof s[1] !== "boolean") e.push(`${here}.runs[${k}].steps: pairs of [check id, true or false]`);
        else if (asks[k] && !asks[k].has(String(s[0]))) e.push(`${here}.runs[${k}].steps: version ${k} does not ask "${String(s[0])}"`);
      }
    }
  }
  return e;
}

/** Check the saved file itself, without consulting the repository or regenerating its graph. */
export function validateLesson(raw: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw) || raw.kind !== "lesson" || raw.version !== 1) return { ok: false, errors: ['expected kind "lesson", version 1'] };
  for (const key of ["id", "title", "description"]) if (typeof raw[key] !== "string") errors.push(`${key}: expected a string`);
  if (!isText(raw.id)) errors.push("id: missing lesson id");
  if (raw.narration !== "facts" && raw.narration !== "story") errors.push("narration: facts or story");
  if (!Array.isArray(raw.levels) || raw.levels.some((x) => typeof x !== "string")) errors.push("levels: expected strings");
  for (const key of ["nodes", "edges", "commits", "tour", "walks"]) if (!Array.isArray(raw[key])) errors.push(`${key}: expected an array`);
  if (errors.length) return { ok: false, errors };
  const lesson = raw as unknown as LessonFile;
  const parents = new Map<string, string>();
  for (const [i, node] of lesson.nodes.entries()) {
    if (!isObj(node) || !isText(node.id) || typeof node.parent !== "string") {
      errors.push(`nodes[${i}]: expected a nonempty id and a string parent`);
      continue;
    }
    if (parents.has(node.id)) errors.push(`nodes[${i}].id: duplicate "${node.id}"`);
    parents.set(node.id, node.parent);
    for (const key of ["label", "kind", "group", "detail"]) if (typeof node[key as keyof LessonNode] !== "string") errors.push(`nodes[${i}].${key}: expected a string`);
    if (!["added", "removed", "changed", "unchanged"].includes(node.status)) errors.push(`nodes[${i}].status: invalid status`);
    for (const key of ["path", "source", "before", "after", "decision", "alternative"]) if (node[key as keyof LessonNode] !== undefined && typeof node[key as keyof LessonNode] !== "string") errors.push(`nodes[${i}].${key}: expected a string`);
  }
  if (!parents.size) errors.push("nodes: no blocks");
  for (const [id, parent] of parents) if (parent && !parents.has(parent)) errors.push(`node "${id}": no parent "${parent}"`);
  // Resolve each chain once; a parent cycle would make a block unreachable from the top level.
  const resolved = new Set<string>();
  for (const id of parents.keys()) {
    const chain = new Set<string>();
    let next = id;
    while (next && parents.has(next) && !resolved.has(next)) {
      if (chain.has(next)) {
        errors.push(`node "${next}": parent cycle`);
        break;
      }
      chain.add(next);
      next = parents.get(next)!;
    }
    for (const seen of chain) resolved.add(seen);
  }
  for (const [i, edge] of lesson.edges.entries()) {
    if (!isObj(edge) || typeof edge.from !== "string" || typeof edge.to !== "string" || typeof edge.label !== "string" || !parents.has(edge.from) || !parents.has(edge.to)) errors.push(`edges[${i}]: expected from and to block ids and a label`);
  }
  for (const [i, commit] of lesson.commits.entries()) if (!isObj(commit) || !isText(commit.id) || typeof commit.label !== "string") errors.push(`commits[${i}]: expected an id and label`);
  if (!lesson.tour.length) errors.push("tour: no steps");
  for (const [i, step] of lesson.tour.entries()) {
    if (!isObj(step)) { errors.push(`tour[${i}]: expected an object`); continue; }
    if (step.at !== undefined && typeof step.at !== "string") errors.push(`tour[${i}].at: expected a block id`);
    if (step.show !== undefined && (!Array.isArray(step.show) || step.show.some((id) => typeof id !== "string"))) errors.push(`tour[${i}].show: expected block ids`);
    if (step.code !== undefined && typeof step.code !== "boolean") errors.push(`tour[${i}].code: expected a boolean`);
    if (step.walk !== undefined && (!isObj(step.walk) || (step.walk.walk !== undefined && !Number.isInteger(step.walk.walk)))) errors.push(`tour[${i}].walk: expected a walk reference`);
  }
  // Reuse the narrative reference checks against the saved nodes, never against a new graph.
  if (!errors.length) errors.push(...applyStory(lesson, { tour: lesson.tour, walks: lesson.walks }).errors);
  return { ok: !errors.length, errors };
}

/**
 * The lesson with the written story on top. Every id the story names must be a block of this lesson and every walk must
 * be whole: iDiagram drops what it cannot read without a word, so a slip would show as a silent gap in the lesson.
 */
export function applyStory(lesson: LessonFile, story: unknown): { lesson: LessonFile; errors: string[] } {
  const e: string[] = [];
  if (!isObj(story)) return { lesson, errors: ["the story is not an object"] };
  const s = story as LessonStory;
  const ids = new Set(lesson.nodes.map((n) => n.id));
  const nodes = lesson.nodes.map((n) => ({ ...n }));
  for (const [id, b] of Object.entries(isObj(s.blocks) ? s.blocks : {})) {
    const n = nodes.find((x) => x.id === id);
    if (!n) {
      e.push(`blocks: no block "${id}"`);
      continue;
    }
    if (!isObj(b)) continue;
    if (isText(b.detail)) n.detail = b.detail;
    if (isText(b.decision)) n.decision = b.decision;
    if (isText(b.alternative)) n.alternative = b.alternative;
  }
  const walks = Array.isArray(s.walks) ? s.walks : [];
  if (walks.length > 20) e.push("walks: at most 20");
  for (const [i, w] of walks.entries()) e.push(...walkProblems(w, `walks[${i}]`, ids));
  const tour = Array.isArray(s.tour) ? s.tour : [];
  if (tour.length > 40) e.push("tour: at most 40 steps");
  for (const [i, step] of tour.entries()) {
    const here = `tour[${i}]`;
    if (!isObj(step) || !isText(step.say)) {
      e.push(`${here}.say is missing: the sentence that tells what you look at`);
      continue;
    }
    if (step.at !== undefined) {
      if (!ids.has(String(step.at))) e.push(`${here}.at: no block "${String(step.at)}"`);
      else if (!nodes.some((n) => n.parent === step.at)) e.push(`${here}.at: block "${String(step.at)}" has nothing inside to show`);
    }
    const show = Array.isArray(step.show) ? step.show.map(String) : [];
    for (const id of show) if (!ids.has(id)) e.push(`${here}.show: no block "${id}"`);
    if (step.code && !show.length) e.push(`${here}: code needs the block first in show`);
    if (step.code && show.length) {
      const n = nodes.find((x) => x.id === show[0]);
      if (n && !n.before && !n.after) e.push(`${here}: block "${show[0]}" has no before or after lines to compare`);
    }
    if (step.walk !== undefined) {
      const w: Record<string, unknown> = isObj(step.walk) ? step.walk : {};
      const target = walks[Number.isInteger(w.walk) ? (w.walk as number) : 0] as Walk | undefined;
      if (!target) e.push(`${here}.walk: no walk ${String(w.walk ?? 0)}`);
      else if (!Number.isInteger(w.case) || !target.cases?.[w.case as number]) e.push(`${here}.walk.case: the index of a case of that walk`);
      if (w.reveal !== undefined && !["before", "ask", "both"].includes(String(w.reveal))) e.push(`${here}.walk.reveal: before, ask or both`);
    }
  }
  if (e.length) return { lesson, errors: e };
  return {
    lesson: {
      ...lesson,
      ...(isText(s.title) ? { title: s.title } : {}),
      ...(isText(s.description) ? { description: s.description } : {}),
      nodes: tour.length ? shownFirst(nodes, tour as TourStep[]) : nodes,
      ...(tour.length ? { tour: tour as TourStep[], narration: "story" as const } : {}),
      walks: walks as Walk[],
    },
    errors: [],
  };
}

/** What iDiagram's "Copy results" gives (its docs/file-format.md). */
export interface LessonResults {
  kind: "lesson-results";
  version: 1;
  lesson: string;
  results: { kind: string; walk?: string; case?: string; version?: string; predicted?: string; actual?: string; ok?: boolean }[];
}

/**
 * The predictions of a lesson, kept as a check: what was missed goes into the review queue (dpek learn due). The misses
 * first, at most five (a check holds five questions).
 */
export function saveLessonResults(env: NodeJS.ProcessEnv, raw: unknown, now: number): { id: string; added: number; score: string; predictions: number } {
  const r = raw as Partial<LessonResults>;
  if (!isObj(raw) || r.kind !== "lesson-results" || !Array.isArray(r.results)) throw new DpekError('not a results file: expected kind "lesson-results" with results (iDiagram Learn, Copy results)');
  const walks = r.results.filter((x) => isObj(x) && x.kind === "walk" && isText(x.case) && isText(x.actual) && typeof x.ok === "boolean");
  if (!walks.length) throw new DpekError("no predictions in this file: predict an outcome in the lesson first, then Copy results");
  const questions: CheckQuestion[] = [...walks.filter((x) => !x.ok), ...walks.filter((x) => x.ok)].slice(0, 5).map((x) => ({
    question: `${x.walk ?? "lesson"}: ${x.case}${x.version ? ` (${x.version})` : ""}`,
    kind: "open",
    expected: String(x.actual),
    given: String(x.predicted ?? ""),
    correct: !!x.ok,
    verified: true,
  }));
  const saved = saveCheck(env, { kind: "check", title: `lesson ${isText(r.lesson) ? r.lesson : ""}`.trim(), prediction: `${walks.length} prediction(s) in the lesson`, predictionHit: walks.every((x) => x.ok), questions }, now);
  return { ...saved, predictions: walks.length };
}
