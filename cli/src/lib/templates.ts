import { dpekMarks } from "./aihubMarks.js";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DpekError } from "./errors.js";
import { readUtf8 } from "./team.js";

export const TEMPLATE_DIRS = [".azuredevops", ".vsts", "docs", ""];
export const DEFAULT_EMPTY = "n.v.t.";

/** What an empty template section says: team.yaml `pullRequest.emptySection`, else "n.v.t." for a Dutch team and "-" otherwise. */
export function emptyFor(team: { language?: unknown; pullRequest?: { emptySection?: string } }, own?: string): string {
  return own || team.pullRequest?.emptySection || (String(team.language ?? "").toLowerCase() === "nl" ? DEFAULT_EMPTY : "-");
}

// letters and digits only, in any script (a text in another alphabet is not "nothing")
const bareWords = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const EMPTY_WORDS = new Set(["nvt", "na", "todo", "tbd", "empty"]);
// a line without words that still says nothing: dashes, dots, an empty check box ("-", "—", "...", "[ ]"); "✅" or "?" is a value
const NO_WORDS = /^[-–—_.…\s]*(?:\[[ xX]?\]\s*)?[-–—_.…\s]*$/;

/**
 * A note to fill something in ("TODO", "todo later", "**TODO** choose", "Todo: ask"), never a value; "Todo items are sorted",
 * "TODO-lijst" and "Todoist" are words.
 */
export const isTodo = (v: string): boolean => /^[\s*_`'"([]*(?:(?:TODO|todo)(?=$|[\s*_`'")\]:.!,;])|[Tt][Oo][Dd][Oo](?=\s*[:!]|[\s*_`'")\].,;]*$))/.test(v);

// a template's hint: "<one sentence>", never an HTML element with attributes, a closing tag or an autolink (<https://...>)
const HINT = String.raw`<(?![a-z][\w+.-]*:[^\s<>]*>|[^\s<>@]+@[^\s<>]+>)[^<>=/!][^<>=]*>`;
// ... on a line of its own ("<observable result 1>", "- [ ] <criterion>") or in an option list ("None|<...>")
const HINT_LINE = new RegExp(String.raw`^(?:[-*+]\s*(?:\[.\]\s*)?|\d+[.)]\s*)?${HINT}$`, "i");
const HINT_OPTION = new RegExp(String.raw`\|\s*${HINT}|^<[^<>=]*\|`, "i");
const isHintLine = (l: string): boolean => HINT_LINE.test(l) || (!l.startsWith("|") && HINT_OPTION.test(l));

/**
 * Text that only says a section or a field is empty, on every line: nothing (comments only), a lone dash, "n.v.t.", "N/A",
 * the team's empty-section text (`empty`), a TODO, or the hint of a template. The one rule of the criteria reader, the PR
 * filler and the story gap check.
 */
export function isEmptyText(text: string, empty?: string): boolean {
  const own = empty?.trim().toLowerCase();
  const said = (l: string): boolean => {
    const t = unmarked(l);
    const w = bareWords(t);
    return t.toLowerCase() === own || isTodo(t) || (w ? EMPTY_WORDS.has(w) || (!!own && w === bareWords(own)) : NO_WORDS.test(t));
  };
  return filledLines(text).every((l) => said(l) || isHintLine(l));
}

// the lines of a text that hold anything, without comments
const filledLines = (text: string): string[] =>
  text
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
// a line without its list mark or check box
const unmarked = (l: string): string => l.replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]?\]\s*)?/, "");

/** Text appended here takes its place: it only says it is empty, with no TODO that names what is left ("TODO: add the screenshots"). */
const holdsNothing = (text: string): boolean => isEmptyText(text) && !filledLines(text).some((l) => isTodo(unmarked(l)) && bareWords(l) !== "todo");

export const MAX_DESCRIPTION = 4000;

/** The title of the PR comment that holds what did not fit in the description. */
export const overflowTitle = (lang?: string): string => (String(lang ?? "").toLowerCase() === "nl" ? "Volledige beschrijving" : "Full description");

/** The line a shortened section ends with: its rest is in the PR comment with that title. */
export const overflowPointer = (lang?: string): string =>
  String(lang ?? "").toLowerCase() === "nl" ? `_(Vervolg in de PR-comment "${overflowTitle(lang)}".)_` : `_(Continued in the PR comment "${overflowTitle(lang)}".)_`;

// a team can change its language: the pointer of either language is dpek's own
const POINTERS = [overflowPointer("nl"), overflowPointer("en")];
export const hasOverflowPointer = (description: string): boolean => POINTERS.some((p) => description.includes(p));
const withoutPointers = (s: string): string => POINTERS.reduce((t, p) => t.replace(new RegExp(`\\n*${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "g"), ""), s);

const isRow = (line: string | undefined): boolean => !!line && line.trim().startsWith("|");
const isRule = (line: string | undefined): boolean => !!line && line.includes("-") && /^\|?[\s:|-]+\|?$/.test(line.trim());
const isItem = (line: string | undefined): boolean => !!line && /^\s*([-*+]|\d+[.)])\s/.test(line);
export { isRow as isTableRow };
/** A markdown table starts here: a row with a separator row ("| --- | --- |") below it. */
export const tableStarts = (line: string | undefined, next: string | undefined): boolean => isRow(line) && isRule(next) && next!.includes("|");
/** Keep spacing and escaped pipes when editing one cell in place. */
export const tableFields = (line: string): string[] => line.split(/(?<!\\)\|/);
/** The cells of a markdown table row: "| a | b \| c |" gives "a" and "b | c". */
export const tableCells = (line: string): string[] =>
  tableFields(line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, ""))
    .map((c) => c.trim().replace(/\\\|/g, "|"));
const isFence = (line: string | undefined): boolean => !!line && /^\s*(```|~~~)/.test(line);
/**
 * Does this text end inside a code block: an odd number of fence lines. Counted per line (split where a multiline `^`
 * matches): one `\s*` over the whole text runs on over line ends and is tried again from every blank line, which is
 * quadratic on a long run of blank lines.
 */
export const openFence = (s: string): boolean => s.split(/^/m).filter(isFence).length % 2 === 1;

/** The table these lines end in: where it starts, its header and separator line, and how many rows follow them. */
function tableAtEnd(lines: string[]): { start: number; head: string[]; rows: number } | undefined {
  let start = lines.length;
  while (start > 0 && isRow(lines[start - 1])) start--;
  if (start === lines.length || !isRule(lines[start + 1])) return undefined;
  return { start, head: [lines[start], lines[start + 1]], rows: lines.length - start - 2 };
}

/**
 * Where a body is cut so that at most `keep` characters stay: at the end of a line, where `rehydrate` can put the two halves
 * together again. Between two paragraphs, two list items, two rows of a table or two lines of a code block; not inside a
 * paragraph of wrapped lines and never between a table's header and its first row (those move as a whole). Only a first
 * paragraph that is too long itself is cut inside, at a word (`inLine`).
 */
function cutPoint(body: string, keep: number): { at: number; inLine?: boolean } {
  const first = body.lastIndexOf("\n", keep);
  let at = first;
  while (at > 0) {
    const prev = body.slice(body.lastIndexOf("\n", at - 1) + 1, at);
    const end = body.indexOf("\n", at + 1);
    const next = body.slice(at + 1, end < 0 ? body.length : end);
    let here: boolean;
    // between two lines of code: an empty line at the cut would be lost
    if (openFence(body.slice(0, at))) here = !!prev.trim() && !!next.trim() && !isFence(prev);
    else if (isRow(prev) && isRow(next)) {
      // a table keeps its header, its separator line and a row, or it moves as a whole
      const before = body.slice(0, at).split("\n");
      const table = tableAtEnd(isRule(next) ? [...before, next] : before);
      if (table && table.rows < 1) {
        at = before.slice(0, table.start).join("\n").length;
        if (at <= 0) return { at: 0 };
        continue;
      }
      here = true;
    } else if (!prev.trim() || !next.trim()) {
      // between two paragraphs, but not between two tables: the second would be taken for more rows of the first
      here = !(isRow(body.slice(0, at).trimEnd().split("\n").pop()) && isRow(body.slice(at).trimStart().split("\n", 1)[0]));
    } else here = isItem(next) || isFence(prev);
    if (here) return { at };
    at = body.lastIndexOf("\n", at - 1);
  }
  const word = Math.max(first, body.lastIndexOf(" ", keep));
  return word > 0 ? { at: word, inLine: true } : { at: 0 };
}

// a line that goes on in the comment ends with this in the description, and starts with it there
const GOES_ON = "\u2026";

/** The header and separator line of the table a cut at `at` goes through; "" when it is not between two rows of one table. */
function tableHeadAt(body: string, at: number): string {
  const before = body.slice(0, at).split("\n");
  const end = body.indexOf("\n", at + 1);
  if (!isRow(before[before.length - 1]) || !isRow(body.slice(at + 1, end < 0 ? body.length : end))) return "";
  return tableAtEnd(before)?.head.join("\n") ?? "";
}

/**
 * Azure DevOps refuses a description over 4000 characters; never an error here. Over it, the longest sections are cut at a
 * line until it fits, each cut section ends with a pointer, and the cut text (under its headings) is returned as `overflow`
 * for one PR comment. A cut code block is closed in the description and opened again in the comment; a cut table gets its
 * header again above the rows in the comment; a cut line ends and goes on with "…". `rehydrate` is the way back.
 */
export function splitOverflow(description: string, lang?: string): { description: string; overflow?: string } {
  if (description.length <= MAX_DESCRIPTION) return { description };
  const pointer = overflowPointer(lang);
  const parsed = parseSections(description);
  const parts = parsed.sections.length ? parsed.sections.map((s) => ({ ...s })) : [{ heading: "", body: description.trim() }];
  // per part the text that moved, exactly as it was in the body, and what the comment puts above it: the header of the
  // table the cut goes through, or the mark of a line that goes on
  const cut = parts.map(() => "");
  const lead = parts.map(() => "");
  const shown = (i: number) => (cut[i] ? `${parts[i].body}${lead[i] === GOES_ON ? ` ${GOES_ON}` : ""}${openFence(parts[i].body) ? "\n```" : ""}\n\n${pointer}`.trim() : parts[i].body);
  const render = () =>
    parsed.sections.length ? (parsed.preamble ? `${parsed.preamble}\n\n` : "") + renderSections(parts.map((p, i) => ({ heading: p.heading, body: shown(i) }))) : `${shown(0)}\n`;
  let text = render();
  while (text.length > MAX_DESCRIPTION) {
    const i = parts.reduce((best, p, j) => (p.body.length > (parts[best]?.body.length ?? 0) ? j : best), 0);
    const body = parts[i].body;
    if (!body) break;
    const { at, inLine } = cutPoint(body, Math.max(0, body.length - (text.length - MAX_DESCRIPTION) - (cut[i] ? 0 : pointer.length + 6)));
    lead[i] = inLine ? GOES_ON : tableHeadAt(body, at);
    cut[i] = body.slice(at) + cut[i];
    parts[i].body = body.slice(0, at).trimEnd();
    text = render();
  }
  // headings alone over the cap: the start of the text as it is, the whole text in the comment
  if (text.length > MAX_DESCRIPTION) return { description: `${description.slice(0, MAX_DESCRIPTION - pointer.length - 4).trimEnd()}\n\n${pointer}\n`, overflow: description };
  const moved = (i: number): string => {
    const rest = cut[i].trim();
    return rest ? `${openFence(parts[i].body) ? "```\n" : ""}${lead[i] === GOES_ON ? `${GOES_ON} ` : lead[i] && !openFence(parts[i].body) ? `${lead[i]}\n` : ""}${rest}` : "";
  };
  const overflow = parts
    .map((p, i) => (moved(i) ? (p.heading ? `## ${p.heading}\n\n${moved(i)}` : moved(i)) : ""))
    .filter(Boolean)
    .join("\n\n");
  return { description: text, overflow };
}

/** The two halves of a cut body as one text again: the inverse of the cut in `splitOverflow`. */
function joinCut(kept: string, more: string): string {
  if (!kept || !more) return kept || more;
  let k = kept.split("\n");
  let m = more.split("\n");
  // a cut code block: the fence that closes the first half and the one that opens the second were added by the split
  const code = k.length > 1 && /^\s*(```|~~~)\s*$/.test(k[k.length - 1]) && openFence(k.slice(0, -1).join("\n")) && isFence(m[0]);
  if (code) (k = k.slice(0, -1)), (m = m.slice(1));
  const last = k[k.length - 1] ?? "";
  // a cut line: one line again
  if (last.endsWith(` ${GOES_ON}`) && m[0]?.startsWith(`${GOES_ON} `)) return [...k.slice(0, -1), `${last.slice(0, -2)} ${m[0].slice(2)}`, ...m.slice(1)].join("\n");
  if (code) return [...k, ...m].join("\n");
  if (isRow(last) && isRow(m[0])) {
    // the same table (the comment repeats its header above the rows) or the next one, which has a header of its own
    const table = tableAtEnd(k);
    if (table && isRule(m[1]) && m[0].trim() === table.head[0].trim()) return [...k, ...m.slice(2)].join("\n");
    return `${kept}${isRule(m[1]) ? "\n\n" : "\n"}${more}`;
  }
  if (isItem(m[0]) && (isItem(last) || /^\s+\S/.test(last))) return `${kept}\n${more}`;
  return `${kept}\n\n${more}`;
}

/**
 * The description as it was before `splitOverflow` shortened it: every section that ends with the pointer gets the text back
 * that the overflow comment holds under the same heading (`overflow`: that comment without its title line). Text written
 * after the pointer stays after it. A pointer the comment has nothing for goes; `cut` gets the heading of that section.
 */
export function rehydrate(description: string, overflow: string, cut: string[] = []): string {
  if (!hasOverflowPointer(description)) return description;
  const rest = overflow.replace(/\r\n/g, "\n").trim();
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  // the comment holds the whole text (it could not be shortened per section): the description is its start and the pointer
  const last = Math.max(...POINTERS.map((p) => description.lastIndexOf(p)));
  const start = flat(description.slice(0, last));
  if (rest && start && !withoutPointers(description.slice(last)).trim() && flat(rest).startsWith(start)) return `${rest}\n`;
  const parsed = parseSections(description);
  const from = parseSections(rest);
  const used = new Set<Section>();
  const inPr = (h: string) => parsed.sections.some((s) => normHeading(s.heading) === normHeading(h));
  // a comment without headings holds the rest of the one section that was cut
  let loose = parsed.sections.length ? from.preamble : rest;
  const whole = (heading: string, body: string): string => {
    const at = Math.min(...POINTERS.map((p) => body.indexOf(p)).filter((i) => i >= 0));
    // the same heading; a heading that was renamed in the PR after the cut: the comment's section that is of no heading there
    const twin = heading ? from.sections.find((s) => !used.has(s) && normHeading(s.heading) === normHeading(heading)) ?? from.sections.find((s) => !used.has(s) && !inPr(s.heading)) : undefined;
    if (twin) used.add(twin);
    const more = withoutPointers(twin ? twin.body : loose).trim();
    if (!twin) loose = "";
    if (!more) cut.push(heading);
    return [joinCut(body.slice(0, at).trimEnd(), more), withoutPointers(body.slice(at)).trim()].filter(Boolean).join("\n\n");
  };
  if (!parsed.sections.length) return `${whole("", description.trim())}\n`;
  const sections = parsed.sections.map((s) => (hasOverflowPointer(s.body) ? { heading: s.heading, body: whole(s.heading, s.body) } : s));
  return (parsed.preamble ? `${parsed.preamble}\n\n` : "") + renderSections(sections);
}

export interface TemplateSource {
  /** Content of a file at origin/<target> (preferred), or undefined. */
  readRef?: (branch: string, path: string) => string | undefined;
  /** Working-tree root for the local fallback. */
  localRoot?: string;
  /** All file paths at origin/<target>: only asked when no candidate matches exactly, to find a case variant of the name. */
  listRef?: (branch: string) => string[] | undefined;
}

export interface ResolvedTemplate {
  path: string;
  content: string;
  from: "ref" | "local";
}

/** "template: <path> (origin/<target>)" for a result line; says so when there is none, or when it has no sections to fill. */
export function templateSourceText(t: ResolvedTemplate | undefined, target: string): string {
  if (!t) return "template: none (no pull_request_template.md in .azuredevops, .vsts, docs or the root; the body is used as is)";
  // a PR template that is a branch block after the default (lib/prTemplate.ts) names both; dpek's own default says so
  const source = (t as { source?: string }).source;
  if (source === "dpek default") return "template: dpek default (no pull request template in the repository)";
  return `template: ${source && source !== t.path ? source : t.path} (${t.from === "ref" ? `origin/${target}` : "working tree"}${!t.content.trim() || hasSections(t.content) ? "" : '; it has no "## " sections: used as it is, your text follows it'})`;
}

/** Does this template have `## ` sections to fill? One without (a checklist, `#` or bold headings) is used as it is. */
export const hasSections = (template: string): boolean => parseSections(template).sections.length > 0;

/** The same path in another case, from a list of existing paths. */
function caseVariant(paths: string[], candidate: string): string | undefined {
  const want = candidate.toLowerCase();
  return paths.find((p) => p.toLowerCase() === want);
}

/** Files under the template folders of a working tree (two levels: the folder and pull_request_template/branches). */
function localPaths(root: string): string[] {
  const out: string[] = [];
  const list = (rel: string) => {
    try {
      return readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return [];
    }
  };
  const walk = (rel: string, depth: number) => {
    for (const e of list(rel)) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isFile()) out.push(p);
      else if (e.isDirectory() && depth > 0 && (rel !== "" || TEMPLATE_DIRS.some((d) => d && d.toLowerCase() === e.name.toLowerCase()) || e.name.toLowerCase() === "pull_request_template")) walk(p, depth - 1);
    }
  };
  walk("", 3);
  return out;
}

/** Candidate paths in Azure DevOps order: branch-specific first, then the default template. */
export function templateCandidates(target: string): string[] {
  const join2 = (d: string, f: string) => (d ? `${d}/${f}` : f);
  const out: string[] = [];
  for (const d of TEMPLATE_DIRS) out.push(join2(d, `pull_request_template/branches/${target}.md`));
  for (const d of TEMPLATE_DIRS) out.push(join2(d, "pull_request_template.md"));
  return out;
}

export function resolveTemplate(target: string, src: TemplateSource): ResolvedTemplate | undefined {
  return findTemplate(templateCandidates(target), target, src);
}

/** The first of `cands` that exists at origin/<target> (also in another case), else in the working tree. */
export function findTemplate(cands: string[], target: string, src: TemplateSource): ResolvedTemplate | undefined {
  if (src.readRef) {
    for (const p of cands) {
      const c = src.readRef(target, p);
      if (c !== undefined) return { path: p, content: c.replace(/\r\n/g, "\n"), from: "ref" };
    }
  }
  if (src.readRef && src.listRef) {
    const paths = src.listRef(target);
    for (const p of paths ? cands : []) {
      const hit = caseVariant(paths!, p);
      const c = hit ? src.readRef(target, hit) : undefined;
      if (hit && c !== undefined) return { path: hit, content: c.replace(/\r\n/g, "\n"), from: "ref" };
    }
  }
  if (src.localRoot) {
    const readLocal = (file: string): string => {
      try {
        return readUtf8(file);
      } catch {
        throw new DpekError("Could not read the selected PR template. Check that the template is a readable file.");
      }
    };
    for (const p of cands) {
      const full = join(src.localRoot, p);
      if (existsSync(full)) return { path: p, content: readLocal(full), from: "local" };
    }
    const paths = localPaths(src.localRoot);
    for (const p of cands) {
      const hit = caseVariant(paths, p);
      if (hit) return { path: hit, content: readLocal(join(src.localRoot, hit)), from: "local" };
    }
  }
  return undefined;
}

// ---- sections --------------------------------------------------------------

export interface Section {
  heading: string;
  body: string;
}
export interface ParsedMarkdown {
  preamble: string;
  sections: Section[];
}

/** Line numbers also allow a single body to change without re-rendering the rest of the PR. */
function sectionLines(lines: string[]): { headings: { heading: string; line: number }[]; fence: boolean } {
  const headings: { heading: string; line: number }[] = [];
  const markup = evidenceMarkup(lines);
  for (const [i, line] of lines.entries()) {
    const m = !markup.insideLines.has(i) ? /^##\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (m && !line.startsWith("###")) headings.push({ heading: m[1].trim(), line: i });
  }
  return { headings, fence: markup.unfinished };
}

/** Split markdown at `## ` headings (outside code fences). */
export function parseSections(md: string): ParsedMarkdown {
  const lines = dpekMarks(md).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  const { headings } = sectionLines(lines);
  return {
    preamble: lines.slice(0, headings[0]?.line).join("\n").trim(),
    sections: headings.map(({ heading, line }, i) => ({ heading, body: lines.slice(line + 1, headings[i + 1]?.line).join("\n").trim() })),
  };
}

export function renderSections(sections: Section[]): string {
  return sections.map((s) => `## ${s.heading}\n\n${s.body}`.trimEnd()).join("\n\n") + "\n";
}

const stripComments = (s: string) => s.replace(/<!--[\s\S]*?-->/g, "").trim();

export function normHeading(h: string): string {
  return h
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)/g, "")
    .replace(/[^a-z0-9]+/g, "");
}

export function headingsMatch(a: string, b: string): boolean {
  const x = normHeading(a);
  const y = normHeading(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // the short form of a heading is its first whole words ("Beschrijving" for "Beschrijving van de wijziging"); a word inside
  // another word never matches ("Integratietests voor featurebranches" is not "Tests")
  const words = (h: string) => h.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\(.*?\)/g, "").split(/[^a-z0-9]+/).filter(Boolean);
  const [wa, wb] = [words(a), words(b)];
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  return short.length > 0 && short.every((w, i) => w === long[i]);
}

export type CodeKind = "story" | "commits" | "linked";

export function codeKindOf(heading: string): CodeKind | undefined {
  const words = heading.trim().split(/\s+/).length;
  if (/(gerelateerde|gekoppelde|linked|related)\W+(pr|prs|pull)|(pr|prs|pull requests?)\W+(link|gerelateerd)/i.test(heading)) return "linked";
  if (/commit/i.test(heading)) return "commits";
  if (words <= 4 && /(stor(y|ies)|work ?items?|werk ?items?|tickets?|ab#)/i.test(heading)) return "story";
  // The bundled templates end with a bare "Related" / "Gerelateerd" section holding the story link.
  if (/^(related|gerelateerd|gekoppeld)$/i.test(heading.trim())) return "story";
  return undefined;
}

/** Sections the CLI can fill from git when the agent left them empty. */
export function fallbackKindOf(heading: string): "changes" | "tests" | undefined {
  const h = heading.trim();
  if (/^(changes|changed|wijzigingen|what changed|wat is er gewijzigd)(?:\s|$)/i.test(h)) return "changes";
  if (/^(tests?|testen|testing|validatie|validation|verification)(?:\s|$)/i.test(h)) return "tests";
  return undefined;
}

/** A section about tests or about the changes, whatever its exact words ("Functionele tests", "Testresultaten", "Wat is er gewijzigd"). */
export function resultKindOf(heading: string): "changes" | "tests" | undefined {
  const h = heading.trim();
  if (fallbackKindOf(h)) return fallbackKindOf(h);
  if (/\b(functional tests?|functionele tests?|tests?|testen|testresultaten|test results|validatie|validation|verificatie|verification)\b/i.test(h)) return "tests";
  if (/\b(changes|wijzigingen)\b/i.test(h)) return "changes";
  return undefined;
}

export interface CodeValues {
  story?: string;
  commits?: string;
  linked?: string;
}

export interface ComposeInput {
  template: string;
  /** Markdown with `##` sections written by the agent. */
  body: string;
  code: CodeValues;
  emptyText?: string;
  optionalSections?: string[];
  /** Used only where the agent wrote nothing: a Changes section from the commits, an honest not-run line for Tests. */
  fallback?: { changes?: string; tests?: string };
  /** Sections of the body that the template does not have are left out (and listed in `dropped`) instead of appended. */
  dropExtra?: boolean;
  /** Template sections whose own text stays when nobody fills them (a branch template's block: "- Release: ", "- Rollback plan: "). */
  keepBody?: string[];
  /** a pull request description that `splitOverflow` fits later (the rest goes to a PR comment): not cut here */
  uncapped?: boolean;
}

/** In `dropped`: the body's text without a heading, when the template has no section for it. */
export const LOOSE_TEXT = "the text without a heading";

/**
 * The text above the first `##` heading of a body, as text for a section: without comments and without a `# ` title line (the
 * PR or story has a title of its own); "" when only heading or bold lines are left (a title, the criteria count line).
 */
export function looseText(preamble: string): string {
  const lines = stripComments(preamble)
    .split("\n")
    .filter((l) => !/^#\s/.test(l.trim()));
  const heading = (l: string) => /^#{1,6}\s/.test(l) || /^(\*\*|__)[^*_\n]+(\*\*|__):?$/.test(l);
  return lines.some((l) => l.trim() && !heading(l.trim())) ? lines.join("\n").trim() : "";
}

export interface Composed {
  text: string;
  /** heading -> how it was filled */
  filled: { heading: string; by: "body" | "code" | "empty" | "extra" }[];
  /** Headings of the body that the template does not have and that were left out (only with `dropExtra`). */
  dropped: string[];
}

export function compose(input: ComposeInput): Composed {
  const empty = input.emptyText || DEFAULT_EMPTY;
  const tpl = parseSections(input.template).sections;
  const body = parseSections(input.body);
  const pool = body.sections.map((s) => ({ ...s, used: false }));
  const filled: Composed["filled"] = [];
  const out: Section[] = [];

  // A body without any `##` heading is free text: it goes to the first non-code section. The text above the first heading of
  // a body with sections goes with the first section an author writes (below).
  const freeText = body.sections.length === 0 ? stripComments(input.body) : "";
  const preamble = body.sections.length ? looseText(body.preamble) : "";
  let freeUsed = false;

  const take = (heading: string): string | undefined => {
    const exact = pool.find((p) => !p.used && normHeading(p.heading) === normHeading(heading));
    // "Functionele tests" written by the agent fills the team's "Testen" (the same kind of section), instead of being left out
    // only a section that would be left out otherwise (no template heading of its own, not kept by --as-is)
    const kind = input.dropExtra ? resultKindOf(heading) : undefined;
    const orphan = (h: string) => !tpl.some((t) => normHeading(t.heading) === normHeading(h) || headingsMatch(t.heading, h));
    const hit = exact ?? pool.find((p) => !p.used && headingsMatch(p.heading, heading)) ?? (kind ? pool.find((p) => !p.used && orphan(p.heading) && resultKindOf(p.heading) === kind) : undefined);
    if (!hit) return undefined;
    hit.used = true;
    const t = stripComments(hit.body);
    return t || undefined;
  };

  for (const s of tpl) {
    const kind = codeKindOf(s.heading);
    const fromBody = take(s.heading);
    // the story section ("Related: AB#123"): the story is linked to the pull request as its work item, so the
    // description does not repeat it (the user: "kan dat related uit de pr")
    if (kind === "story") continue;
    let text: string | undefined;
    let by: Composed["filled"][number]["by"] = "empty";
    const codeVal = kind ? input.code[kind] : undefined;
    if (codeVal) {
      text = codeVal;
      by = "code";
    } else if (fromBody) {
      text = fromBody;
      by = "body";
    } else if (!kind && fallbackKindOf(s.heading) && input.fallback?.[fallbackKindOf(s.heading)!]) {
      text = input.fallback[fallbackKindOf(s.heading)!];
      by = "code";
    } else if (freeText && !freeUsed && !kind) {
      text = freeText;
      freeUsed = true;
      by = "body";
    }
    if (!text && s.body.split("\n").some((line) => line.trim() === "<!-- dpek:optional -->")) continue;
    // the block of a branch template keeps its own lines for the author to fill, never the empty-section text
    if (!text && input.keepBody?.some((h) => normHeading(h) === normHeading(s.heading)) && stripComments(s.body)) {
      out.push({ heading: s.heading, body: stripComments(s.body) });
      filled.push({ heading: s.heading, by: "empty" });
      continue;
    }
    out.push({ heading: s.heading, body: text ?? empty });
    filled.push({ heading: s.heading, by: text ? by : "empty" });
  }

  // Text without a section of its own is never dropped in silence. Free text that found no empty section takes the place of
  // the list made from the commits (the author's words over it), never of the honest not-run line of Tests.
  const dropped: string[] = [];
  if (freeText && !freeUsed) {
    const i = out.findIndex((s, j) => filled[j].by === "code" && !codeKindOf(s.heading) && fallbackKindOf(s.heading) === "changes");
    if (i >= 0) (out[i].body = freeText), (filled[i].by = "body");
    else dropped.push(LOOSE_TEXT);
  }
  // The text above the first heading goes with the first section an author writes, in the template's order: on top of the
  // author's text there, or as its text when the body leaves it empty. Never in a section code fills, a branch block or Tests.
  if (preamble) {
    const block = (h: string) => !!input.keepBody?.some((k) => normHeading(k) === normHeading(h));
    const i = out.findIndex((s, j) => filled[j].by !== "code" && !codeKindOf(s.heading) && resultKindOf(s.heading) !== "tests" && !block(s.heading));
    if (i < 0) dropped.push(LOOSE_TEXT);
    else if (filled[i].by === "body") out[i].body = `${preamble}\n\n${out[i].body}`;
    else (out[i].body = preamble), (filled[i].by = "body");
  }

  // Sections the template does not know: appended in order (never lose prose), or left out when the caller keeps to the team template.
  for (const p of pool) {
    const t = stripComments(p.body);
    if (p.used || !t) continue;
    if (input.dropExtra) {
      dropped.push(p.heading);
      continue;
    }
    out.push({ heading: p.heading, body: t });
    filled.push({ heading: p.heading, by: "extra" });
  }
  return { text: input.uncapped ? renderSections(out) : capLength(renderSections(out), input.code.commits), filled, dropped };
}

/** Azure DevOps caps descriptions at 4000 characters; shrink the commit list first. */
function capLength(text: string, commits?: string): string {
  if (text.length <= MAX_DESCRIPTION) return text;
  let t = text;
  if (commits) {
    const lines = commits.split("\n");
    while (t.length > MAX_DESCRIPTION && lines.length > 1) {
      const before = lines.join("\n");
      lines.pop();
      t = t.replace(before, lines.join("\n") + "\n- ...");
    }
  }
  return t.length > MAX_DESCRIPTION ? t.slice(0, MAX_DESCRIPTION - 4).trimEnd() + "\n..." : t;
}

/**
 * A replaced section keeps the team's HTML comments of its old text (template hints, markers a release pipeline looks for, such
 * as `<!-- AUTO_RELEASE_NOTES_START -->`): those before the text stay on top, the others at the end, a START...END pair with
 * what it holds as one block. Only the prose between them is replaced; a comment the new text has itself is not doubled.
 */
export function withTeamMarkers(oldIn: string, text: string): string {
  const old = dpekMarks(oldIn);
  const head: string[] = [];
  const tail: string[] = [];
  const re = /<!--([\s\S]*?)-->/g;
  for (let m = re.exec(old); m; m = re.exec(old)) {
    // dpek's own: the marker of the last block, and the commit behind the evidence link of a test row (prTestRows.ts),
    // which belongs to its row and to nothing else
    if (m[0] === LAST_MARK || /^\s*dpek:at\s/.test(m[1])) continue;
    let piece = m[0];
    const start = /^\s*([\w-]*?)[_-]?START\s*$/i.exec(m[1]);
    if (start) {
      const end = new RegExp(`<!--\\s*${start[1].replace(/[-]/g, "\\-")}[_-]?END\\s*-->`, "i").exec(old.slice(re.lastIndex));
      if (end) {
        piece = old.slice(m.index, re.lastIndex + end.index + end[0].length);
        re.lastIndex += end.index + end[0].length;
      }
    }
    if (text.includes(piece)) continue;
    (stripComments(old.slice(0, m.index)) ? tail : head).push(piece);
  }
  return [head.join("\n"), text, tail.join("\n\n")].filter(Boolean).join("\n\n");
}

/** A --section file sometimes includes its own heading. Never insert a second
 * top-level PR section by accident. Several sections belong in a body file. */
export function sectionInput(text: string, requested: string, actual: string): string {
  const parsed = parseSections(text);
  if (!parsed.sections.length) return text;
  const first = parsed.sections[0];
  if (parsed.sections.length === 1 && !parsed.preamble && [requested, actual].some((h) => h.trim().toLowerCase() === first.heading.toLowerCase())) {
    if (!first.body.trim()) throw new DpekError("the section file only contains its heading: nothing written");
    return first.body;
  }
  throw new DpekError("the text for one section contains other headings: use --body-file for several sections, or pass only this section's content");
}

/** Preserve every character outside one existing, unambiguous heading. Refuse an
 * overflow or broken fence instead of accidentally hiding or moving a later section. */
function inPlaceSection(description: string, heading: string) {
  const lines = description.split("\n");
  const { headings, fence } = sectionLines(lines.map((line, i) => (i ? line : line.replace(/^\uFEFF/, "")).replace(/\r$/, "")));
  const matches = headings.filter((h) => h.heading === heading);
  if (matches.length !== 1) throw new DpekError(`--keep-rest needs one existing section named "${heading}": nothing written`);
  const from = matches[0].line + 1;
  const until = headings[headings.indexOf(matches[0]) + 1]?.line ?? lines.length;
  return { lines, from, until, fence };
}

/** Compare the exact target section before rebasing a scoped edit onto a newer description. */
export function sameSectionInPlace(before: string, current: string, heading: string): boolean {
  const section = (text: string) => {
    const { lines, from, until } = inPlaceSection(text, heading);
    return lines.slice(from - 1, until).join("\n");
  };
  return section(before) === section(current);
}

export function editSectionInPlace(description: string, heading: string, change: { append?: string; replace?: string }): string {
  const { lines, from, until, fence } = inPlaceSection(description, heading);
  const original = lines.slice(from, until).join("\n");
  const text = (change.replace ?? change.append ?? "").trim();
  if (fence || sectionLines(text.split(/\r?\n/)).fence) throw new DpekError("--keep-rest needs closed code fences and comments: nothing written");
  if (!text) throw new DpekError("--keep-rest needs text: nothing written");
  const nl = lines[from - 1].endsWith("\r") || (from === lines.length && description.includes("\r\n")) ? "\r\n" : "\n";
  const old = original.trim();
  const added = text.replace(/\r?\n/g, nl);
  let body: string;
  if (change.replace === undefined && !holdsNothing(old)) {
    body = old + nl + nl + added;
  } else {
    body = withTeamMarkers(old, text).replace(/\r?\n/g, nl);
    if (old.includes(LAST_MARK) && !body.includes(LAST_MARK)) body = LAST_MARK + nl + body;
  }
  const prefix = lines.slice(0, from).join("\n") + (from === lines.length ? nl : "\n");
  const suffix = until < lines.length ? nl + nl + lines.slice(until).join("\n") : description.endsWith("\n") ? nl : "";
  const result = prefix + nl + body + suffix;
  if (result.length > MAX_DESCRIPTION || hasOverflowPointer(result))
    throw new DpekError("--keep-rest cannot move text into a PR comment: shorten the new text or use a regular update");
  return result;
}

/** Lines in code blocks or comments must not be interpreted as headings or pending-test markers.
 * A line can have an inline remark (e.g. a test row's commit marker) without being inside a longer block. */
export function evidenceMarkup(lines: string[]): { protectedLines: Set<number>; insideLines: Set<number>; unfinished: boolean } {
  const protectedLines = new Set<number>();
  const insideLines = new Set<number>();
  let fence: string | undefined;
  let comment = false;
  let pre = false;
  let code = false;
  for (const [i, raw] of lines.entries()) {
    const line = raw.replace(/\r$/, "");
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence || comment || pre || code) insideLines.add(i);
    if (fence) {
      protectedLines.add(i);
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (comment || pre || code || /<!--|<(?:pre|code)(?:\s|>)/i.test(line)) {
      protectedLines.add(i);
      for (const token of line.match(/<!--|-->|<(?:pre|code)(?:\s[^>]*|)>|<\/(?:pre|code)>/gi) ?? []) {
        if (token === "<!--") comment = true;
        else if (token === "-->") comment = false;
        else if (!comment) {
          if (/^<\/?pre\b/i.test(token)) pre = !/^<\//.test(token);
          else code = !/^<\//.test(token);
        }
      }
      continue;
    }
    if (marker) {
      fence = marker[1];
      protectedLines.add(i);
    }
  }
  return { protectedLines, insideLines, unfinished: !!fence || comment || pre || code };
}

/** Add to a single existing plain label without interpreting the test's status
 * or replacing any earlier observation. Preserve even its trailing whitespace. */
function appendLabelledEvidence(lines: string[], clean: string[], protectedLines: Set<number>, from: number, until: number, requested: string, text: string): string {
  const selector = requested.trim();
  const delimiter = selector.indexOf(":");
  const label = delimiter < 0 ? selector : selector.slice(0, delimiter);
  const full = delimiter >= 0 && delimiter < selector.length - 1 ? selector : undefined;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u.test(label) || /\s$/.test(label) || /[\r\n\u2028\u2029]/.test(full ? requested : selector))
    throw new DpekError('--evidence-for needs one plain label before the colon (e.g. --evidence-for "AC-12"): nothing written');
  if (/[\r\n\u2028\u2029|]|\\$|<(?:!--|\/?[a-z][\w:-]*(?:\s|>))|-->/i.test(text) || evidenceMarkup([text]).protectedLines.size)
    throw new DpekError("--evidence-for needs one plain line of evidence, without table, code block or HTML markup: nothing written");
  const matches = clean.slice(from, until).flatMap((raw, offset) => {
    const i = from + offset;
    if (protectedLines.has(i)) return [];
    const plain = /^ {0,3}((?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?(\S.*)$/.exec(raw.trimEnd());
    if (!plain) return [];
    const content = plain[2];
    if (content.startsWith(label + ":")) return [{ i, content, body: content.slice(label.length + 1).trim(), colon: true }];
    return plain[1] && content === label ? [{ i, content, body: "", colon: false }] : [];
  });
  if (matches.length !== 1) {
    const hint = matches.length === 0
      ? ". Use the exact label before ':' or a whole bullet. Only for a general observation, omit --evidence-for."
      : "";
    throw new DpekError(`--evidence-for needs one existing line labelled "${label}" (found ${matches.length}): nothing written${hint}`);
  }
  const { i, content, body, colon } = matches[0];
  const tableLabel = clean.slice(from, until).some((raw, offset) => !protectedLines.has(from + offset) && raw.includes("|")
    && raw.split("|").some((cell) => cell.trim() === label || cell.trim().startsWith(label + ":")));
  if (tableLabel || /\||\\$/.test(clean[i].trimEnd()) || /^\s*(?:[-=:|]+)\s*$/.test(clean[i + 1] ?? ""))
    throw new DpekError("--evidence-for cannot edit table rows or headings: nothing written");
  const separator = " — ";
  // A copied criterion is just a stricter form of the same unique label. Match the complete visible line,
  // or its exact first append of this observation on retry. Never silently discard a different criterion.
  if (full && content !== full && content !== full + separator + text)
    throw new DpekError(`--evidence-for criterion text does not exactly match the existing line: use --evidence-for "${label}" after checking the intended test; nothing written`);
  if ((separator + body + separator).includes(separator + text + separator)) return lines.join("\n");
  const base = lines[i].trimEnd();
  const addition = (!colon ? ": " : body ? separator : " ") + text;
  return [...lines.slice(0, i), base + addition + lines[i].slice(base.length), ...lines.slice(i + 1)].join("\n");
}

export const FUNCTIONAL = {
  en: ["Functional test", "Observed result", "Evidence"],
  nl: ["Functionele test", "Waargenomen resultaat", "Bewijs"],
};

export function functionalHeader(cells: string[]): boolean {
  return Object.values(FUNCTIONAL).some(h => cells.length === h.length && h.every((key, i) => cells[i].toLowerCase() === key.toLowerCase()));
}

/** A local observation is deliberately a raw, one-section addition. It preserves
 * named pending tests, author prose, the title and generated sections. */
export function appendEvidenceInPlace(description: string, input: string, genericPendingLines: readonly string[], label?: string,
  proofRows?: (lines: string[]) => Map<number, { key: string; text: string }>): { description: string; heading: string; present?: string[] } {
  const help = 'use --section "<heading>" --keep-rest --append-file for an explicit section';
  if (/\r(?!\n)/.test(description)) throw new DpekError("--evidence-file needs unambiguous PR line endings: nothing written");
  const lines = description.split("\n");
  const clean = lines.map((line, i) => (i ? line : line.replace(/^\uFEFF/, "")).replace(/\r$/, ""));
  const markup = evidenceMarkup(clean);
  const text = input.replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "");
  const addedLines = text.split("\n");
  const addedMarkup = evidenceMarkup(addedLines);
  if (!text.trim() || isEmptyText(text) || genericPendingLines.includes(text.trim())) throw new DpekError("--evidence-file needs a concrete observation, not an empty or pending result: nothing written");
  if (markup.unfinished || addedMarkup.unfinished) throw new DpekError("--evidence-file needs closed code fences and comments: nothing written");
  if (addedLines.some((line, i) => !addedMarkup.protectedLines.has(i) && /^ {0,3}#{1,6}\s+/.test(line))) throw new DpekError("--evidence-file needs only the evidence text without headings: nothing written");
  const headings = clean.flatMap((line, i) => {
    if (markup.protectedLines.has(i)) return [];
    const match = /^ {0,3}(#{1,2})\s+(.+?)\s*#*\s*$/.exec(line);
    if (match) return [{ heading: match[2].trim(), line: i, testLevel: match[1] === "##" }];
    // A setext heading ends the section too; the existing evidence route has
    // always required an explicit level-two heading for a test section.
    if (i > 0 && !markup.protectedLines.has(i - 1) && clean[i - 1].trim()
        && !/^(?: {4}|\t| {0,3}(?:#{1,6}\s|[-+*]\s|\d+[.)]\s|>|\|))/.test(clean[i - 1])
        && /^ {0,3}(?:-+|=+)[ \t]*$/.test(line))
      return [{ heading: clean[i - 1].trim(), line: i - 1, testLevel: false }];
    return [];
  });
  const tests = headings.filter((h) => resultKindOf(h.heading) === "tests");
  const general = /^(?:tests?|testen|testing|(?:functional|functionele) tests?|test results|testresultaten|verification|verificatie|validation|validatie)(?:\s*\((?:optional|optioneel)\))?$/i;
  if (tests.length !== 1 || !tests[0].testLevel || !general.test(tests[0].heading)) throw new DpekError(`--evidence-file needs exactly one clear existing test section (${tests.map((h) => h.heading).join(", ") || "none found"}); ${help}: nothing written`);
  const heading = tests[0].heading;
  const from = tests[0].line + 1;
  const until = headings[headings.indexOf(tests[0]) + 1]?.line ?? lines.length;
  if (hasOverflowPointer(description)) throw new DpekError("--evidence-file cannot edit a description split over a PR comment: nothing written");
  if (label !== undefined) {
    const result = appendLabelledEvidence(lines, clean, markup.protectedLines, from, until, label, text.trim());
    if (result.length > MAX_DESCRIPTION || hasOverflowPointer(result)) throw new DpekError("--evidence-file cannot move evidence into a PR comment: shorten the new text or use an explicit update");
    return { description: result, heading };
  }
  // Only the added rows receive markers. A retry must also match the same handwritten row without a marker.
  const submitted = proofRows?.(addedLines);
  const existing = submitted?.size ? proofRows?.(clean) : undefined;
  const added = addedLines.map((line, i) => submitted?.get(i)?.text ?? line);
  // A file can mix an earlier observation with new rows. Do not silently restore a row withdrawn during verification.
  const known = new Set([...(existing ?? [])].filter(([i]) => i >= from && i < until).map(([, row]) => row.key.trim()));
  const present = submitted?.size ? [...submitted.values()].map(row => row.key.trim()).filter(key => known.has(key)) : undefined;
  const finish = (description: string) => ({ description, heading, ...(present ? { present } : {}) });
  // An exact submitted block (including its own fences/comments) counts once. Text inside a pre-existing
  // protected block is not an earlier visible observation, even when its bytes happen to match.
  for (let i = from; i + addedLines.length <= until; i++) {
    if (!markup.insideLines.has(i) && addedLines.every((line, j) => clean[i + j] === line ||
        (submitted?.has(j) && submitted.get(j)!.key === existing?.get(i + j)?.key))) return finish(description);
  }
  // Evidence files from the PR skill carry a whole table. Append only new rows when the layout already exists.
  if (addedLines.length > 2 && tableStarts(addedLines[0], addedLines[1]) && functionalHeader(tableCells(addedLines[0]))
      && addedLines.slice(2).every(line => isRow(line) && tableCells(line).length === 3)) {
    const key = (line: string) => tableCells(line).join("\0").toLowerCase();
    const tables = clean.flatMap((line, i) => i >= from && i + 1 < until && !markup.protectedLines.has(i) && tableStarts(line, clean[i + 1])
      && key(line) === key(addedLines[0]) ? [i] : []);
    if (tables.length === 1) {
      const first = tables[0] + 2;
      let end = first;
      while (end < until && isRow(clean[end]) && !markup.insideLines.has(end) && !markup.insideLines.has(end + 1) && !tableStarts(clean[end], clean[end + 1])) end++;
      const seen = new Set(clean.slice(first, end).map((line, i) => (existing?.get(first + i)?.key ?? line).trim()));
      const extra: string[] = [];
      for (let i = 2; i < added.length; i++) {
        const row = (submitted?.get(i)?.key ?? addedLines[i]).trim();
        if (!seen.has(row)) extra.push(added[i].trim());
        seen.add(row);
      }
      if (!extra.length) return finish(description);
      const eol = lines[first - 1].endsWith("\r") ? "\r\n" : "\n";
      const result = [...lines.slice(0, end - 1), clean[end - 1] + eol + extra.join(eol) + (lines[end - 1].endsWith("\r") ? "\r" : ""), ...lines.slice(end)].join("\n");
      if (result.length > MAX_DESCRIPTION || hasOverflowPointer(result)) throw new DpekError("--evidence-file cannot move evidence into a PR comment: shorten the new text or use an explicit update");
      return finish(result);
    }
  }
  const pending = clean.flatMap((line, i) => i >= from && i < until && !markup.protectedLines.has(i) && genericPendingLines.includes(line)
    && (i === from || !clean[i - 1].trim()) && (i + 1 === until || !clean[i + 1].trim()) ? [i] : []);
  // A generic line after existing content can refer to a named test, even
  // if its label is plain prose rather than a Markdown subsection. Only the
  // initial placeholder without any preceding content is removed.
  const drop = pending.length === 1 && clean.slice(from, pending[0]).every((line) => !line.trim()) ? pending[0] : -1;
  const body = lines.slice(from, until).filter((_, i) => from + i !== drop);
  // Preserve all old bytes, including whitespace after the last result and before the next heading.
  let last = body.length - 1;
  while (last >= 0 && !body[last].trim()) last--;
  const cr = lines[from - 1].endsWith("\r") ? "\r" : "";
  const newLines = added.map((line) => line + cr);
  const before = body.slice(0, last + 1);
  const after = body.slice(last + 1);
  const finalSentinel = until === lines.length && description.endsWith("\n") && after.length === 1 && after[0] === "";
  if (last < 0 && after.length && !finalSentinel) before.push(after.shift()!);
  if (last >= 0 && cr && until === lines.length && !after.length && !description.endsWith("\n")) before[before.length - 1] += cr;
  if (!before.length || before.at(-1)?.trim()) before.push(cr);
  // The final physical line has no newline when the original document lacked one.
  if (!after.length) {
    if (until < lines.length) after.push(cr);
    else if (description.endsWith("\n")) after.push("");
    else newLines[newLines.length - 1] = added[added.length - 1];
  }
  const result = [...lines.slice(0, from), ...before, ...newLines, ...after, ...lines.slice(until)].join("\n");
  if (result.length > MAX_DESCRIPTION || hasOverflowPointer(result)) throw new DpekError("--evidence-file cannot move evidence into a PR comment: shorten the new text or use an explicit update");
  return finish(result);
}

/** Replace/append content of one section in an existing description; other sections stay intact. */
export function editSection(
  description: string,
  heading: string,
  change: { append?: string; replace?: string; exactHeading?: boolean },
): string {
  const parsed = parseSections(description);
  const exact = parsed.sections.findIndex((s) => change.exactHeading ? s.heading === heading : normHeading(s.heading) === normHeading(heading));
  const idx = exact >= 0 || change.exactHeading ? exact : parsed.sections.findIndex((s) => headingsMatch(s.heading, heading));
  if (idx < 0) {
    // a new section goes above the block that stays last (a branch template's block, see LAST_MARK)
    const last = parsed.sections.findIndex((s) => s.body.includes(LAST_MARK));
    const sec = { heading, body: (change.replace ?? change.append ?? "").trim() };
    if (last >= 0) parsed.sections.splice(last, 0, sec);
    else parsed.sections.push(sec);
  } else {
    const cur = parsed.sections[idx];
    const placeholder = holdsNothing(cur.body);
    const marked = cur.body.includes(LAST_MARK);
    cur.body =
      change.replace !== undefined
        ? withTeamMarkers(cur.body, change.replace.trim())
        : placeholder
          ? (change.append ?? "").trim()
          : `${cur.body}\n\n${(change.append ?? "").trim()}`;
    if (marked && !cur.body.includes(LAST_MARK)) cur.body = `${LAST_MARK}\n${cur.body}`;
  }
  const head = parsed.preamble ? `${parsed.preamble}\n\n` : "";
  return keepMarkedLast(head + renderSections(parsed.sections));
}

/**
 * The description without the section with this heading (the exact heading, else its short form); the other sections and the
 * text above them stay. `removed` names what went: empty when the description has no such section.
 */
export function removeSection(description: string, heading: string): { description: string; removed: string[] } {
  const parsed = parseSections(description);
  const exact = parsed.sections.filter((s) => normHeading(s.heading) === normHeading(heading));
  const gone = exact.length ? exact : parsed.sections.filter((s) => headingsMatch(s.heading, heading));
  if (!gone.length) return { description, removed: [] };
  const rest = parsed.sections.filter((s) => !gone.includes(s));
  const head = parsed.preamble ? `${parsed.preamble}\n\n` : "";
  return { description: rest.length ? head + renderSections(rest) : `${parsed.preamble}\n`.trimStart(), removed: gone.map((s) => s.heading) };
}

/**
 * The block of a branch template (e.g. "Release metadata" of `pull_request_template/branches/staging.md`) stays the last part
 * of a PR description, below every result dpek or the agent adds later. Each of its sections carries this invisible marker.
 */
export const LAST_MARK = "<!-- dpek: this block stays last -->";

const unmark = (body: string) => body.split(LAST_MARK).join("").trim();

/** Marks the sections with these headings as the block that stays last, and moves them to the end. */
export function markLast(description: string, headings: string[]): string {
  const parsed = parseSections(description);
  const isBlock = (h: string) => headings.some((b) => normHeading(b) === normHeading(h) || headingsMatch(b, h));
  if (!parsed.sections.some((s) => isBlock(s.heading))) return keepMarkedLast(description);
  const sections = parsed.sections.map((s) => (isBlock(s.heading) ? { ...s, body: `${LAST_MARK}\n${unmark(s.body)}`.trim() } : s));
  const head = parsed.preamble ? `${parsed.preamble}\n\n` : "";
  return keepMarkedLast(head + renderSections(sections));
}

/** The marked sections go to the end, in their order; nothing marked: unchanged. */
export function keepMarkedLast(descriptionIn: string): string {
  const description = dpekMarks(descriptionIn);
  if (!description.includes(LAST_MARK)) return description;
  const parsed = parseSections(description);
  const marked = parsed.sections.filter((s) => s.body.includes(LAST_MARK));
  if (!marked.length) return description;
  const rest = parsed.sections.filter((s) => !s.body.includes(LAST_MARK));
  const head = parsed.preamble ? `${parsed.preamble}\n\n` : "";
  return head + renderSections([...rest, ...marked]);
}

/** Merge sections of `patch` into `description` (matching headings replace, new ones append). */
export function mergeSections(description: string, patch: string): string {
  const p = parseSections(patch);
  if (p.sections.length === 0) return patch.trim() + "\n";
  let out = description;
  const have = parseSections(description).sections;
  for (const s of p.sections) {
    // story link, commit list and related PRs belong to the CLI: a body written from the bare template must not wipe them
    if (codeKindOf(s.heading) && have.some((h) => headingsMatch(h.heading, s.heading))) continue;
    out = editSection(out, s.heading, { replace: s.body });
  }
  return out;
}
