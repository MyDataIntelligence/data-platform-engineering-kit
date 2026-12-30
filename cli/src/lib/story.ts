import { join } from "node:path";
import { refinementPath } from "./storyNoRepo.js";
import { AdoHttpError, AdoWriteUncertain, type AdoClient } from "./ado.js";
import { trace } from "./trace.js";
import { repoClient, type Ctx } from "./context.js";
import { DpekError } from "./errors.js";
import { packRoot } from "./pack.js";
import { compose, DEFAULT_EMPTY, emptyFor, headingsMatch, isEmptyText, isTableRow, normHeading, parseSections, renderSections, tableCells, tableStarts, type Section } from "./templates.js";
import { DEFAULT_LAYOUT, typeLayout, type FieldLayout } from "./fieldLayout.js";
import { loadTeam, readUtf8, type TeamConfig } from "./team.js";
import { projectTypeNames, STORY_TYPES, storyTypeAmong, storyTypeFor } from "./storyType.js";
import { missingSetting } from "./team-guide.js";
import { findTypeTemplate, knownType } from "./workItemType.js";
import { findWorkItemTemplate, localTemplate, type FoundTemplate } from "./workItemTemplate.js";
import { stripSignature } from "./noSignature.js";
import { buildUpLang, buildUpLangNote, buildUpOn, buildUpTemplate, canonicalHeading, canonicalTemplate, withBuildUp, withDod } from "./storyBuildUp.js";

export const DEFAULT_STORY_TEMPLATE = `## Description
As a <role>, I want <goal>, so that <benefit>.

## Acceptance criteria
- [ ] <observable result 1>

## Technical notes
<constraints, affected components, open questions>

## Out of scope
<what this story deliberately does not do>
`;

/** The shipped English and Dutch names both denote the acceptance criteria. */
export const isAcceptanceHeading = (heading: string): boolean => canonicalHeading(heading) === "Acceptance criteria";

/** heading -> field. team.yaml `sectionFields` first; unmapped headings live inside the type's main text field (Description, or ReproSteps for a Bug) under their own `##` heading. */
export function fieldFor(team: TeamConfig, heading: string, layout: FieldLayout = DEFAULT_LAYOUT): string {
  const mapped = Object.entries(team.workItems?.sectionFields ?? {});
  for (const [h, f] of mapped) if (headingsMatch(h, heading)) return f;
  // the Definition of Done has a field of its own or none at all: it is never written into the description
  if (isDodHeading(heading)) return layout.dod ?? NO_FIELD;
  if (isAcceptanceHeading(heading)) return mapped.find(([h]) => isAcceptanceHeading(h))?.[1] ?? layout.acceptance;
  return layout.primary;
}

/** A section whose field the work item type does not have: it is left out. */
export const NO_FIELD = "";

export function isPrimaryDescription(heading: string) {
  return normHeading(heading) === "description";
}

let shipped: [string, string][] | undefined;

/** The section names of the two shipped story templates side by side: the Dutch file and its `.en` variant have the same order. */
function shippedNames(): [string, string][] {
  if (shipped) return shipped;
  try {
    const dir = join(packRoot(), "team-pack", ".agents", "skills", "_shared", "assets");
    const heads = (file: string) => parseSections(readUtf8(join(dir, file))).sections.map((s) => normHeading(s.heading));
    const [nl, en] = [heads(STORY_TEMPLATE_FILE), heads(STORY_TEMPLATE_FILE.replace(/\.md$/, ".en.md"))];
    shipped = nl.length === en.length ? nl.map((h, i) => [h, en[i]]) : [];
  } catch {
    shipped = []; // no pack to read: a heading then matches by its own words only
  }
  return shipped;
}

/** Is `heading` the other shipped language's name of the section `tpl` ("Acceptatiecriteria" for "Acceptance criteria")? */
export function otherLanguageOf(tpl: string, heading: string): boolean {
  const [a, b] = [normHeading(tpl), normHeading(heading)];
  return shippedNames().some(([nl, en]) => (nl === a && en === b) || (en === a && nl === b));
}

/**
 * The sections of a body file under the headings the work item uses: a heading in the other shipped language gets the name
 * `heads` has for that section, so its text fills the section instead of landing below an empty one. A section that `heads`
 * has itself, or that the body fills under its own name as well, keeps its heading.
 */
export function inTemplateHeadings(sections: Section[], heads: string[]): Section[] {
  return sections.map((s) => {
    if (heads.some((h) => headingsMatch(h, s.heading))) return s;
    const tpl = heads.find((h) => otherLanguageOf(h, s.heading) && !sections.some((x) => headingsMatch(x.heading, h)));
    return tpl ? { ...s, heading: tpl } : s;
  });
}

// ---- html <-> markdown ----------------------------------------------------

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * One line of markdown as html: `code`, **bold**, *italic* and _italic_, [text](https://...) links; everything else escaped.
 * Only http(s) links; code is never formatted further.
 */
function inline(line: string): string {
  const parts = line.split(/(`[^`]+`)/);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return `<code>${esc(part.slice(1, -1))}</code>`;
      let out = "";
      let at = 0;
      for (const m of part.matchAll(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)) {
        const k = m.index ?? 0;
        out += emphasis(esc(part.slice(at, k))) + `<a href="${esc(m[2]).replace(/"/g, "%22")}">${emphasis(esc(m[1]))}</a>`;
        at = k + m[0].length;
      }
      return highlight(out + emphasis(esc(part.slice(at))));
    })
    .join("");
}

/** The colour of the editor's own highlighter in Azure DevOps: one click there takes it off again. */
const HIGHLIGHT = "background-color:rgb(255, 255, 0)";
/** `==the sentence that names the problem==` is marked, as with the editor's highlighter. */
const highlight = (html: string): string => html.replace(/==(?=\S)([^=]+?)(?<=\S)==/g, `<span style="${HIGHLIGHT}">$1</span>`);

/** Is this heading the Definition of Done? */
export const isDodHeading = (heading: string): boolean => /^(definitionofdone|dod)$/.test(normHeading(heading));

/** **bold**, *italic* and _italic_ in escaped text; a lone * or a snake_case word stays as it is. */
const emphasis = (t: string) =>
  t
    .replace(/\*\*(?=\S)([^*]*?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?![*\w])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1<em>$2</em>");

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

/**
 * Markdown as the html Azure DevOps shows (work item fields and comments): headings, paragraphs, fenced code blocks with
 * their indentation, `code`, **bold**, *italic*, links, bulleted, numbered and nested lists, tables,
 * quotes and rules. A line break inside a paragraph stays a line break. A table keeps the editor's own markup.
 */
export function mdToHtml(mdIn: string): string {
  const md = stripSignature(mdIn);
  const out: string[] = [];
  let para: string[] = [];
  // the open lists, innermost last: their tag and the indentation of their items
  const lists: { tag: "ul" | "ol"; indent: number }[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${para.map(inline).join("<br>")}</p>`);
    para = [];
  };
  const closeLists = (to = 0) => {
    while (lists.length > to) out.push(`</li></${lists.pop()!.tag}>`);
  };
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    let m: RegExpExecArray | null;
    if ((m = /^\s*(```|~~~)\s*([\w+-]*)\s*$/.exec(line))) {
      // a fenced code block: kept as it is, line breaks and indentation included
      flush();
      closeLists();
      const fence = m[1];
      const code: string[] = [];
      for (i++; i < lines.length && !new RegExp(`^\\s*${fence}\\s*$`).test(lines[i]); i++) code.push(lines[i].replace(/\s+$/, ""));
      out.push(`<pre><code${m[2] ? ` class="language-${esc(m[2])}"` : ""}>${esc(code.join("\n"))}</code></pre>`);
    } else if (tableStarts(line, lines[i + 1])) {
      // a table, as the editor makes one: its first row is the header
      flush();
      closeLists();
      // the same markup as the editor's, so a table that went through markdown and back is the same table
      const rows = [tableCells(line)];
      for (i += 2; isTableRow(lines[i]); i++) rows.push(tableCells(lines[i]));
      i--;
      // visible lines and a header row: a table reads as a table, and stays one the editor can edit
      out.push(`<table border="1" cellpadding="6" style="border-collapse:collapse">${rows.map((r, k) => `<tr>${r.map((c) => (k === 0 ? `<th align="left" valign="top">${cellHtml(c)}</th>` : `<td valign="top">${cellHtml(c)}</td>`)).join("")}</tr>`).join("")}</table>`);
    } else if ((m = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line))) {
      flush();
      closeLists();
      // level 1 and 2 are the sections of a work item: both <h2>, as Azure DevOps shows them
      const level = Math.max(2, m[1].length);
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
    } else if ((m = LIST_ITEM.exec(line))) {
      flush();
      const indent = m[1].replace(/\t/g, "    ").length;
      const tag = /\d/.test(m[2]) ? "ol" : "ul";
      while (lists.length && lists[lists.length - 1].indent > indent) out.push(`</li></${lists.pop()!.tag}>`);
      const top = lists[lists.length - 1];
      if (!top || indent > top.indent) {
        const start = tag === "ol" && !top && Number.parseInt(m[2], 10) > 1 ? ` start="${Number.parseInt(m[2], 10)}"` : "";
        out.push(`<${tag}${start}>`);
        lists.push({ tag, indent });
      } else if (top.tag !== tag) {
        out.push(`</li></${lists.pop()!.tag}><${tag}>`);
        lists.push({ tag, indent });
      } else out.push("</li>");
      out.push(`<li>${inline(m[3])}`);
    } else if (lists.length && /^\s{2,}\S/.test(lines[i]) && line.trim()) {
      // a continuation line of the last list item
      out.push(`<br>${inline(line.trim())}`);
    } else if ((m = /^\s*>\s?(.*)$/.exec(line))) {
      flush();
      closeLists();
      const quote = [m[1]];
      for (; i + 1 < lines.length && (m = /^\s*>\s?(.*)$/.exec(lines[i + 1])); i++) quote.push(m[1]);
      out.push(`<blockquote>${mdToHtml(quote.join("\n"))}</blockquote>`);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      closeLists();
      out.push("<hr>");
    } else if (line.trim() === "") {
      flush();
      // a blank line between two items keeps the list open; anything else after it closes the list
      if (lists.length && !LIST_ITEM.test(nextFilled(lines, i))) closeLists();
    } else {
      closeLists();
      para.push(line);
    }
  }
  flush();
  closeLists();
  return out.join("");
}

/**
 * A table cell: a markdown cell is one line, so `<br>` in it is where its lines break (code side by side in two cells). A
 * `<br>` inside one code span breaks the span too: `` `a<br>b` `` is read as `` `a`<br>`b` ``, so each line stays code.
 */
const cellHtml = (c: string) =>
  c
    .replace(/`([^`]*)`/g, (all, code: string) => (/<br\s*\/?>/i.test(code) ? code.split(/<br\s*\/?>/i).map((l) => (l.trim() ? `\`${l}\`` : "")).join("<br>") : all))
    .split(/<br\s*\/?>/i)
    .map(inline)
    .join("<br>");

const nextFilled = (lines: string[], i: number) => {
  for (let k = i + 1; k < lines.length; k++) if (lines[k].trim()) return lines[k];
  return "";
};

/** A table as a markdown table: a row per line, a cell per column (one line each), the first row as the header. */
function tableToMd(inner: string): string {
  const rows = [...inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)].map((r) =>
    [...r[1].matchAll(/<t([dh])\b[^>]*>([\s\S]*?)<\/t\1\s*>/gi)].map((c) =>
      c[2]
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/\|/g, "\\|"),
    ),
  );
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (!width) return "\n";
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
  return `\n\n${[line(rows[0]), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n")}\n\n`;
}

/** Decode one layer only. Editors also use decimal and hexadecimal quotes in examples. */
const entity = /&(?:nbsp|lt|gt|amp|quot|apos|#(?:0*(?:34|39)|[xX]0*(?:22|27)));/g;
const named: Record<string, string> = { "&nbsp;": " ", "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&apos;": "'" };
const decodeEntity = (e: string) => named[e] ?? (/(?:34|22);$/.test(e) ? '"' : "'");

/** A numbered list back to "1. " lines, so it stays numbered after a round trip. */
const olToMd = (inner: string) => {
  let n = 0;
  return `\n${inner.replace(/<li[^>]*>/gi, () => `\n${++n}. `)}\n\n`;
};

export function htmlToMd(html: string): string {
  // code blocks are set aside first: nothing in them is markdown or html, their line breaks stay
  const blocks: string[] = [];
  const kept = html.replace(/<pre\b[^>]*>\s*(?:<code\b([^>]*)>)?([\s\S]*?)(?:<\/code>)?\s*<\/pre>/gi, (_m, attrs: string | undefined, code: string) => {
    const lang = /language-([\w+-]+)/.exec(attrs ?? "")?.[1] ?? "";
    blocks.push(`\n\n\`\`\`${lang}\n${code.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(entity, decodeEntity)}\n\`\`\`\n\n`);
    return `\uE000${blocks.length - 1}\uE000`;
  });
  return kept
    .replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner: string) => olToMd(inner))
    .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, "\n\n## $1\n\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    // a link back to markdown (the entities of its address are undone below, with the rest)
    .replace(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, text: string) => `[${text.replace(/<[^>]+>/g, "")}](${href})`)
    // a table stays a markdown table: a row per line, the first row as its header (its cells as plain text)
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi, (_m, inner: string) => tableToMd(inner))
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    // marked text (the editor's highlighter, or <mark>) back to ==text==
    .replace(/<span\b[^>]*\bbackground(?:-color)?\s*:[^>]*>([\s\S]*?)<\/span>|<mark\b[^>]*>([\s\S]*?)<\/mark>/gi, (m, a: string | undefined, b: string | undefined) => {
      const t = (a ?? b ?? "").replace(/<[^>]+>/g, "").trim();
      return t ? `==${a ?? b}==` : m;
    })
    // bold and italic, unless the text is a heading typed in bold ("## Technical notes"): that stays a heading line
    .replace(/<(strong|b|em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (m, tag: string, text: string) => {
      const t = text.replace(/<[^>]+>/g, "").trim();
      if (!t || /^#/.test(t)) return m;
      const mark = /^(strong|b)$/i.test(tag) ? "**" : "*";
      return `${mark}${text}${mark}`;
    })
    // a list ends its paragraph: a line typed below it is not part of its last item
    .replace(/<\/(ul|ol)>/gi, "\n\n")
    .replace(/<\/(p|div|table)>|<br\s*\/?>/gi, "\n")
    .replace(/<\/(blockquote)>|<hr\s*\/?>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(entity, decodeEntity)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\uE000(\d+)\uE000/g, (_m, k: string) => blocks[Number(k)])
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---- sections <-> fields --------------------------------------------------

export function sectionsToFields(team: TeamConfig, sections: Section[], layout: FieldLayout = DEFAULT_LAYOUT): Record<string, string> {
  const out: Record<string, string> = {};
  let desc = "";
  for (const s of sections) {
    const f = fieldFor(team, s.heading, layout);
    if (f === NO_FIELD) continue;
    if (f !== layout.primary) {
      const html = mdToHtml(s.body);
      // A bilingual body can have both names of the criteria; keep both texts in the shared field.
      out[f] = isAcceptanceHeading(s.heading) && out[f] !== undefined ? out[f] + html : html;
      continue;
    }
    desc += isPrimaryDescription(s.heading) ? `${s.body}\n\n` : `## ${s.heading}\n\n${s.body}\n\n`;
  }
  if (desc.trim() || sections.some((s) => fieldFor(team, s.heading, layout) === layout.primary)) out[layout.primary] = mdToHtml(desc.trim());
  return out;
}

/** Older versions stored Dutch criteria in the main text. An explicit mapping for that heading is authoritative;
 * a mapping for the other language alone did not historically select the Dutch section. */
function legacyDutchCriteria(team: TeamConfig, sections: Section[], heading: string): Section | undefined {
  if (normHeading(heading) !== "acceptatiecriteria" ||
      Object.keys(team.workItems?.sectionFields ?? {}).some((h) => headingsMatch(h, heading))) return undefined;
  return sections.find((s) => s.heading === heading) ?? sections.find((s) => normHeading(s.heading) === normHeading(heading));
}

const hasEnglishCriteria = (heads: string[]): boolean =>
  heads.some((h) => isAcceptanceHeading(h) && normHeading(h) !== "acceptatiecriteria");

export function fieldsToSections(team: TeamConfig, fields: Record<string, any>, templateHeadings: string[], layout: FieldLayout = DEFAULT_LAYOUT): Section[] {
  const descMd = htmlToMd(String(fields[layout.primary] ?? ""));
  const parsed = parseSections(descMd);
  const sections: Section[] = [];
  const used = new Set<string>();
  const pushed = (h: string) => sections.some((s) => normHeading(s.heading) === normHeading(h));
  const take = (heading: string): string => {
    const f = fieldFor(team, heading, layout);
    if (f !== layout.primary) {
      const body = htmlToMd(String(fields[f] ?? ""));
      // Keep reading legacy criteria from their original field when the new field is empty, or when the
      // template exposes both languages separately. A dedicated populated field is otherwise preferred.
      const legacy = legacyDutchCriteria(team, parsed.sections, heading);
      if (legacy && (isEmptyText(body, emptyOf(team)) || hasEnglishCriteria(templateHeadings))) {
        used.add(legacy.heading);
        return legacy.body;
      }
      return body;
    }
    // the text above the first heading, else a section headed "Description" (a story written with that heading on top)
    const hit = isPrimaryDescription(heading) ? (parsed.preamble ? undefined : parsed.sections.find((s) => isPrimaryDescription(s.heading))) : parsed.sections.find((s) => headingsMatch(s.heading, heading));
    if (isPrimaryDescription(heading) && !hit) return parsed.preamble;
    if (hit) used.add(hit.heading);
    return hit?.body ?? "";
  };
  // a section whose field the type does not have (a Definition of Done without a field for it) is no section of this item
  for (const h of templateHeadings) if (fieldFor(team, h, layout) !== NO_FIELD) sections.push({ heading: h, body: take(h) });
  for (const s of parsed.sections) if (!used.has(s.heading) && !pushed(s.heading)) sections.push(s);
  return sections;
}

// ---- one section of a stored field ------------------------------------------

/**
 * The headings of stored HTML and where the text of each starts and ends: `<h1>`-`<h6>`, and a paragraph that is only
 * "## Heading" (also in bold, or ending in a line break).
 */
function htmlParts(html: string): { heading: string; start: number; body: number; end: number }[] {
  // one white space after "##", the text after it takes the rest: with `##\s+` a long run of spaces can be split between the
  // two in every way, which takes quadratic time on a paragraph that is no heading
  const re = /<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1\s*>|<(p|div)(?:\s[^>]*)?>\s*((?:<(?:b|strong|i|em|u|span)\b[^>]*>\s*)*##\s(?:(?!<\/?(?:p|div|br)\b)[\s\S])*?)(?:<br\s*\/?>\s*)?<\/\3\s*>/gi;
  const parts: { heading: string; start: number; body: number; end: number }[] = [];
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const heading = (m[2] !== undefined ? htmlToMd(m[2]) : htmlToMd(m[4] ?? "").replace(/^##\s+/, "")).replace(/\s+/g, " ");
    if (!heading) continue;
    if (parts.length) parts[parts.length - 1].end = m.index;
    parts.push({ heading, start: m.index, body: m.index + m[0].length, end: html.length });
  }
  return parts;
}

/** Does the split above find the headings that dpek reads in the field (htmlToMd, parseSections), in the same order? */
function partsAsRead(html: string, parts: { heading: string }[]): boolean {
  const read = parseSections(htmlToMd(html)).sections.map((s) => normHeading(s.heading));
  return read.length === parts.length && parts.every((p, i) => normHeading(p.heading) === read[i]);
}

// the pictures and tables of stored HTML: new text that does not have them never replaces them (a body file holds a table
// as a markdown table, never a picture)
const MEDIA_RE = /<table\b[\s\S]*?<\/table\s*>|<img\b[^>]*>/gi;
const IMG_RE = /<img\b[^>]*>/gi;
const asBlock = (el: string) => (/^<img/i.test(el) ? `<div>${el}</div>` : el);
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const BUILD_UP_TABLE = /^<table\b[^>]*>\s*(?:<tbody\b[^>]*>\s*)?<tr\b[^>]*>\s*<t[dh]\b[^>]*>\s*(?:<[^>]+>\s*)*(?:Nu|Now|Dit zien we|What we see)\s*·/i;
// the addresses of the pictures in HTML; Azure DevOps may store an attribute without quotes
const srcs = (html: string) => [...html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)].map((m) => m[1] ?? m[2] ?? m[3]);

/** The tables of markdown, each as its rows of cells. */
function tablesIn(md: string): string[][][] {
  const ls = md.split("\n");
  const out: string[][][] = [];
  for (let i = 0; i < ls.length; i++) {
    if (!tableStarts(ls[i], ls[i + 1])) continue;
    const rows = [tableCells(ls[i])];
    for (i += 2; isTableRow(ls[i]); i++) rows.push(tableCells(ls[i]));
    i--;
    out.push(rows.map((r) => r.map(flat)));
  }
  return out;
}
const rowsKey = (rows: string[][]) => `\n${rows.map((r) => r.join(" | ")).join("\n")}\n`;

/**
 * The pictures and tables of the old text that the new text (`now`) does not have. A table is there when `carried` (the
 * whole new field when the other sections were carried over, else the new text) holds the same rows, or when the new text
 * holds the text of its rows below the header (the criteria writer writes a table back as a list); the pictures in its
 * cells that the new text lacks are kept on their own.
 */
function mediaOf(old: string, now: string, carried = now): string[] {
  const text = flat(htmlToMd(now));
  const has = (line: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^\\p{L}\\p{N}])`, "u").test(text);
  const tables = tablesIn(htmlToMd(carried)).map(rowsKey);
  const lacks = (img: string) => !srcs(img).every((s) => now.includes(s) || carried.includes(s));
  const ownTable = (now.match(MEDIA_RE) ?? []).some((el) => BUILD_UP_TABLE.test(el));
  const out: string[] = [];
  for (const el of old.match(MEDIA_RE) ?? []) {
    // the Nu | Straks table of the nu-straks build-up: when the new text brings its own, the old one is not kept twice;
    // without one in the new text it is kept like any other table (a refine without the build-up loses nothing)
    if (ownTable && BUILD_UP_TABLE.test(el)) continue;
    if (/^<img/i.test(el)) {
      if (lacks(el)) out.push(el);
      continue;
    }
    const rows = tablesIn(htmlToMd(el))[0] ?? [];
    const cells = (rows.length > 1 ? rows.slice(1) : rows).flat().filter((c) => c && !isEmptyText(c));
    const there = tables.some((t) => t.includes(rowsKey(rows))) || (cells.length ? cells : rows.flat().filter(Boolean)).every(has);
    if (there) out.push(...(el.match(IMG_RE) ?? []).filter(lacks));
    else out.push(el);
  }
  return out;
}

/** "picture a.png" or "a table", for the answer. */
function mediaName(el: string): string {
  if (!/^<img/i.test(el)) return "a table";
  const src = srcs(el)[0] ?? "";
  let name = /[?&]fileName=([^&#]+)/i.exec(src)?.[1] ?? src.split(/[?#]/)[0].split("/").pop() ?? "";
  try {
    name = decodeURIComponent(name);
  } catch {
    // a name that is not encoded is used as it is
  }
  return name ? `picture ${name}` : "a picture";
}

/**
 * The stored HTML of the main text field with one section replaced: the text between its heading and the next heading, or
 * the text before the first heading for the description itself. Everything else stays byte for byte, so what a person made
 * in the Azure DevOps editor (a picture, a table, a numbered list) is never rewritten; the pictures and tables of the
 * replaced text itself go below the new text and are named in `kept`. A section that is not there yet goes before the first
 * section that comes later in `order` (the template's headings), else at the end.
 */
export function replaceHtmlSection(html: string, heading: string, bodyHtml: string, order: string[] = [], kept: string[] = []): string {
  const parts = htmlParts(html);
  const description = isPrimaryDescription(heading);
  // the same section dpek reads as the description: the text above the first heading, else a section headed "Description"
  const named = description ? parts.find((p) => isPrimaryDescription(p.heading)) : (parts.find((p) => normHeading(p.heading) === normHeading(heading)) ?? parts.find((p) => headingsMatch(p.heading, heading)));
  const opening = html.slice(0, parts[0]?.start ?? html.length);
  const put = (from: number, to: number) => {
    const media = mediaOf(html.slice(from, to), bodyHtml);
    kept.push(...media.map(mediaName));
    return html.slice(0, from) + bodyHtml + media.map(asBlock).join("") + html.slice(to);
  };
  if (description && (!named || htmlToMd(opening))) return put(0, opening.length);
  if (named) return put(named.body, named.end);
  const at = order.findIndex((h) => headingsMatch(h, heading));
  const later = at < 0 ? undefined : parts.find((p) => order.slice(at + 1).some((h) => headingsMatch(h, p.heading)));
  const pos = later?.start ?? html.length;
  return `${html.slice(0, pos)}<h2>${esc(heading)}</h2>${bodyHtml}${html.slice(pos)}`;
}

/**
 * The main text field written anew from the text dpek reads in it, with the sections of `patch` in it: for stored text whose
 * headings the HTML split cannot place (a "## " line inside a paragraph, plain text). Every section keeps its text and its
 * tables, the formatting goes; the pictures, and the tables of a replaced section, go to the end and are named in `kept`.
 */
function rewritePrimary(html: string, patch: Section[], order: string[], kept: string[]): string {
  const read = parseSections(htmlToMd(html.replace(IMG_RE, "")));
  let opening = read.preamble;
  const secs = read.sections.map((s) => ({ ...s }));
  for (const p of patch) {
    const own = isPrimaryDescription(p.heading) ? (opening ? undefined : secs.find((s) => isPrimaryDescription(s.heading))) : undefined;
    if (isPrimaryDescription(p.heading) && !own) {
      opening = p.body;
      continue;
    }
    const hit = own ?? secs.find((s) => normHeading(s.heading) === normHeading(p.heading)) ?? secs.find((s) => headingsMatch(s.heading, p.heading));
    if (hit) {
      hit.body = p.body;
      continue;
    }
    const at = order.findIndex((h) => headingsMatch(h, p.heading));
    const later = at < 0 ? -1 : secs.findIndex((s) => order.slice(at + 1).some((h) => headingsMatch(h, s.heading)));
    secs.splice(later < 0 ? secs.length : later, 0, { heading: p.heading, body: p.body });
  }
  const out = mdToHtml([opening, ...secs.map((s) => `## ${s.heading}\n\n${s.body}`)].filter((x) => x.trim()).join("\n\n"));
  // a replaced section's table is judged by the new text of the patch; elsewhere in the field only the same table counts
  const media = mediaOf(html, mdToHtml(patch.map((p) => p.body).join("\n\n")), out);
  kept.push(...media.map(mediaName));
  return out + media.map(asBlock).join("");
}

const listed = (xs: string[]) => xs.join(", ").replace(/, ([^,]*)$/, " and $1");

/**
 * What the sections of a body file write, per field. A section with a field of its own (acceptance criteria) replaces that
 * field; a section of the main text field replaces only its own part of the stored HTML. A field no section lives in is
 * not written. `changed` names the sections by the heading the work item uses; an empty section gets `empty`. `notes` says
 * what the answer must add: pictures and tables kept below new text, a main text field that had to be written anew.
 */
export function sectionWrites(team: TeamConfig, stored: Record<string, any>, heads: string[], layout: FieldLayout, patch: Section[], empty = ""): { fields: Record<string, string>; changed: string[]; notes: string[] } {
  const current = fieldsToSections(team, stored, heads, layout);
  // text written outside the template headings (a hand-written Description or Repro steps) is the opening text
  if (currentText(team, stored, heads, layout) && fieldFor(team, "Description", layout) === layout.primary) current.unshift({ heading: "Description", body: "" });
  const fields: Record<string, string> = {};
  const changed: string[] = [];
  const notes: string[] = [];
  const main: Section[] = [];
  const dedicated = new Map<string, { heading: string; html: string }>();
  const updates = inTemplateHeadings(patch, current.map((c) => c.heading));
  // Older Dutch sections can coexist physically with a dedicated English criteria field. Only inspect the
  // main field again for an acceptance-criteria edit, preserving the normal path for other refinements.
  const legacySections = updates.some((p) => normHeading(p.heading) === "acceptatiecriteria")
    ? parseSections(htmlToMd(String(stored[layout.primary] ?? ""))).sections : [];
  const bilingualPatch = hasEnglishCriteria(updates.map((p) => p.heading)) &&
    updates.some((p) => normHeading(p.heading) === "acceptatiecriteria");
  for (const p of updates) {
    const heading = current.find((c) => headingsMatch(c.heading, p.heading))?.heading ?? p.heading;
    const f = fieldFor(team, heading, layout);
    if (f === NO_FIELD) {
      // never a write to a field that is not there, and never into the description instead
      notes.push(`${heading} not written: the type has no field for it (another name: team.yaml workItems.sectionFields)`);
      continue;
    }
    const body = p.body.trim() ? p.body : empty;
    changed.push(heading);
    if (f === layout.primary) {
      main.push({ heading, body });
      fields[f] ??= String(stored[f] ?? ""); // written below; the fields keep the order of the body file
      continue;
    }
    const legacy = legacyDutchCriteria(team, legacySections, heading);
    if (legacy) {
      main.push({ heading: legacy.heading, body });
      fields[layout.primary] ??= String(stored[layout.primary] ?? "");
      // Legacy-only stories stay in their original field. When the two languages are explicitly separated,
      // keep them separate. Otherwise, a populated dedicated field must be updated too, so no concealed
      // obsolete Dutch criteria remain in the main field alongside a new version.
      if (isEmptyText(htmlToMd(String(stored[f] ?? "")), emptyOf(team)) ||
          bilingualPatch || hasEnglishCriteria(heads)) continue;
    }
    const html = mdToHtml(body);
    const prior = dedicated.get(f);
    dedicated.set(f, {
      heading,
      html: prior && isAcceptanceHeading(prior.heading) && isAcceptanceHeading(heading) ? prior.html + html : html,
    });
    fields[f] ??= "";
  }
  for (const [f, { heading, html }] of dedicated) {
    const media = mediaOf(String(stored[f] ?? ""), html);
    fields[f] = html + media.map(asBlock).join("");
    if (media.length) notes.push(`the old ${heading} held ${listed(media.map(mediaName))}: kept below the new text`);
  }
  if (main.length) {
    const html = String(stored[layout.primary] ?? "");
    const kept: string[] = [];
    if (partsAsRead(html, htmlParts(html))) {
      let out = html;
      for (const p of main) {
        const k: string[] = [];
        out = replaceHtmlSection(out, p.heading, mdToHtml(p.body), heads, k);
        if (k.length) notes.push(`the old ${p.heading} held ${listed(k)}: kept below the new text`);
      }
      fields[layout.primary] = out;
    } else {
      // headings that are not elements of their own: splitting the HTML would put text in the wrong section or lose it
      fields[layout.primary] = rewritePrimary(html, main, heads, kept);
      notes.push(`${layout.primary} was written anew from its text, since its headings are typed as text, not set as headings: the text of every section stays, its formatting does not${kept.length ? `; ${listed(kept)} kept at its end` : ""}`);
    }
  }
  return { fields, changed, notes };
}

/** Main-field text before the first `##` heading when no template heading holds it (a story written by hand). */
export function currentText(team: TeamConfig, fields: Record<string, any>, templateHeadings: string[], layout: FieldLayout = DEFAULT_LAYOUT): string {
  if (templateHeadings.some((h) => isPrimaryDescription(h) && fieldFor(team, h, layout) === layout.primary)) return "";
  return parseSections(htmlToMd(String(fields[layout.primary] ?? ""))).preamble.trim();
}

const STORY_TEMPLATE_FILE = "story-template.md";

/** The story template from the repository (team.yaml path, then the standard files), else the built-in one. No network. */
export function loadStoryTemplate(root: string, team: TeamConfig): string {
  if (buildUpOn(team)) return buildUpTemplate(root, team, buildUpLang(team, localTemplate(root, undefined, STORY_TEMPLATE_FILE)?.text)).text;
  return localTemplate(root, team.workItems?.storyTemplate, STORY_TEMPLATE_FILE)?.text ?? DEFAULT_STORY_TEMPLATE;
}

/** The story template in the fixed order, with its source: team.yaml path, repository files, the team's Azure DevOps template, built-in. */
export async function findStoryTemplate(root: string, client: AdoClient | undefined, team: TeamConfig, refresh = false, storyType?: string): Promise<FoundTemplate> {
  // the nu-straks build-up (this PC's setting or the team's choice): its own template, in the team language
  if (buildUpOn(team)) {
    const own = localTemplate(root, undefined, STORY_TEMPLATE_FILE)?.text;
    const b = buildUpTemplate(root, team, buildUpLang(team, own));
    return { text: b.text, source: b.source + buildUpLangNote(team, own), kind: "file", buildUp: true };
  }
  // a template of the repository needs no story type: Azure DevOps is not asked
  const local = localTemplate(root, team.workItems?.storyTemplate, STORY_TEMPLATE_FILE);
  if (local) return local;
  // a type that cannot be read here only costs the team's Azure DevOps template: the built-in one still answers
  const type = storyType ?? (client ? await storyTypeFor(root, client, team).then((s) => s.type, () => "User Story") : (team.workItems?.storyType ?? "User Story"));
  return findWorkItemTemplate({ root, client, team, refresh, type, configured: team.workItems?.storyTemplate, fileName: STORY_TEMPLATE_FILE, builtIn: DEFAULT_STORY_TEMPLATE });
}

const emptyOf = (team: TeamConfig) => emptyFor(team, team.workItems?.emptySection);

/** A section still to write: it only says it is empty (the same rule as the criteria reader and the PR filler). */
export const isGap = (body: string, empty: string): boolean => isEmptyText(body, empty);

// ---- ADO ------------------------------------------------------------------

export interface Story {
  id: number;
  rev?: number;
  type: string;
  state: string;
  title: string;
  parent?: number;
  url: string;
  fields: Record<string, any>;
}

export async function getStory(client: AdoClient, id: number): Promise<Story> {
  return storyOf(client, id, await client.get<{ id: number; rev?: number; fields: Record<string, any>; relations?: { rel: string; url: string }[] }>(`wit/workitems/${id}`, { $expand: "relations" }));
}

/** The story from a work item read with its relations (`wit/workitems/<id>?$expand=relations`). */
export function storyOf(client: AdoClient, id: number, r: { id?: number; rev?: number; fields: Record<string, any>; relations?: { rel: string; url: string }[] }): Story {
  const parentRel = (r.relations ?? []).find((x) => x.rel === "System.LinkTypes.Hierarchy-Reverse");
  const parent = parentRel ? Number(/(\d+)$/.exec(parentRel.url)?.[1]) : undefined;
  return {
    id: r.id ?? id,
    ...(typeof r.rev === "number" && Number.isSafeInteger(r.rev) && r.rev > 0 ? { rev: r.rev } : {}),
    type: r.fields["System.WorkItemType"] ?? "",
    state: r.fields["System.State"] ?? "",
    title: r.fields["System.Title"] ?? "",
    parent,
    url: client.workItemUrl(id),
    fields: r.fields,
  };
}

function templateHeadings(tpl: string): string[] {
  return parseSections(tpl).sections.map((s) => s.heading);
}

/** The template and the field layout of a work item by its type: Bug/Task use their own template, everything else the story template. */
async function forType(root: string, client: AdoClient, team: TeamConfig, type: string, refresh = false): Promise<{ found: FoundTemplate; layout: FieldLayout; story: string }> {
  // a User Story, Product Backlog Item or Requirement is the story of its process: no read (Issue is one only in Basic)
  const story = !team.workItems?.storyType && STORY_TYPES.includes(type) && type !== "Issue" ? type : (await storyTypeFor(root, client, team)).type;
  const own = type && type.toLowerCase() !== story.toLowerCase() ? knownType(team, type) : undefined;
  const shown = own ? await findTypeTemplate(root, client, team, own, refresh) : await findStoryTemplate(root, client, team, refresh, story);
  // the build-up's Dutch headings are read under the names that route the text: Description first, criteria in their field
  const found = shown.buildUp ? { ...shown, text: canonicalTemplate(shown.text) } : shown;
  return { found, layout: await typeLayout(root, client, type || story), story };
}

/** "Story" for the story type, otherwise the type itself ("Bug 123 refined"). */
const labelOf = (story: string, type: string) => (!type || type.toLowerCase() === story.toLowerCase() ? "Story" : type);

export async function storyShow(ctx: Ctx, o: { id: number; json?: boolean; refreshTemplate?: boolean; draftFile?: string }): Promise<string> {
  const { root, client } = repoClient(ctx);
  const team = withBuildUp(loadTeam(root), ctx.env);
  const s = await getStory(client, o.id);
  const { found, layout, story } = await forType(root, client, team, s.type, o.refreshTemplate);
  const heads = templateHeadings(found.text);
  const sections = fieldsToSections(team, s.fields, heads, layout);
  const current = currentText(team, s.fields, heads, layout);
  // linked wiki pages whose words this story names (dpek wiki links): their update is an acceptance criterion to propose
  const { allLinks, matchLinks } = await import("./wikiLinks.js");
  const wiki = matchLinks(allLinks(ctx.env, root), { text: [s.title, ...sections.map((x) => x.body), current ?? ""].join("\n") });
  // a Bug: its repro steps and system info (own fields, shown after the template sections) and the pictures pasted into its texts
  const { bugSections, imageTexts, inlineImages } = await import("./bugFields.js");
  const bug = bugSections(s.fields, htmlToMd, [...sections, { heading: "", body: current ?? "" }], [layout.primary]);
  const images = inlineImages([...imageTexts(s.fields), { where: "main text", html: String(s.fields[layout.primary] ?? "") }]);
  const imageText = images.length ? `\n\nInline images: ${images.map((i) => i.name).join(", ")}; save them to look at them: dpek workitem attachments --id ${s.id} --inline --out <dir>` : "";
  if (o.json) return JSON.stringify({ id: s.id, rev: s.rev, type: s.type, state: s.state, title: s.title, parent: s.parent, url: s.url, sections, draftFile: o.draftFile, ...(bug.length ? { bug } : {}), ...(images.length ? { inlineImages: images.map((i) => i.name) } : {}), ...(current ? { currentText: current } : {}), ...(wiki.length ? { wiki: wiki.map((w) => ({ title: w.title, page: w.page, because: w.because })) } : {}) });
  const head = `${labelOf(story, s.type)} ${s.id} [${s.type}, ${s.state}] ${s.title}\n${s.url}${s.parent ? `\nparent: ${s.parent}` : ""}`;
  // text outside the template headings would hide behind "(empty)" sections, yet it holds the only facts there are
  const text = current ? `\n\nCurrent text (not in template form; use it as the facts for the sections):\n${current}` : "";
  const wikiText = wiki.length ? `\n\nWiki (linked pages this story names; propose the criterion "Wiki bijgewerkt: <page>"):\n${wiki.map((w) => `  ${w.title}: ${w.page} (${w.because.join(", ")})`).join("\n")}` : "";
  return `${head}${refinementPath(o.draftFile)}${text}\n\n${renderSections([...sections.map((x) => ({ heading: x.heading, body: x.body || "(empty)" })), ...bug]).trimEnd()}${imageText}${wikiText}`.trimEnd();
}

export async function storyCreate(ctx: Ctx, o: { title?: string; bodyFile?: string; parent?: number; type?: string; json?: boolean; refreshTemplate?: boolean; project?: string }): Promise<string> {
  if (!o.title) throw new DpekError("dpek story create needs --title");
  if (!o.bodyFile) throw new DpekError("dpek story create needs --body-file <file.md>");
  const { root, client: here } = repoClient(ctx);
  // the team's stories may live in another project of the organisation than the repository (--project, team.yaml workItems.project)
  const client = o.project && o.project.toLowerCase() !== here.remote.project.toLowerCase() ? here.forProject(o.project) : here;
  const team = withBuildUp(loadTeam(root), ctx.env);
  const story = await storyTypeFor(root, client, team);
  // the project's process has more than one story type (or none dpek knows): which one is the team's to say
  if (!o.type && story.ask) throw missingSetting("workItems.storyType", story.choices);
  const shown = await findStoryTemplate(root, client, team, o.refreshTemplate, story.type);
  const found = shown.buildUp ? { ...shown, text: canonicalTemplate(shown.text) } : shown;
  const written = readUtf8(o.bodyFile);
  // the build-up: every new story carries the team's Definition of Done, in the field the type has for it
  const body = buildUpOn(team) ? withDod(written, team, buildUpLang(team, written)) : written;
  const given = parseSections(body).sections;
  const named = given.length ? renderSections(inTemplateHeadings(given, templateHeadings(found.text))) : body;
  const composed = compose({ template: found.text, body: named, code: {}, emptyText: emptyOf(team) });
  const type = o.type ?? story.type;
  const layout = await typeLayout(root, client, type);
  const fields = sectionsToFields(team, parseSections(composed.text).sections, layout);
  // a type without a Definition of Done field: the list is left out and said, never written into the description
  const noDod = buildUpOn(team) && !layout.dod && !Object.keys(team.workItems?.sectionFields ?? {}).some(isDodHeading);
  const wi = team.workItems ?? {};
  const ops: unknown[] = [{ op: "add", path: "/fields/System.Title", value: o.title }];
  for (const [f, v] of Object.entries(fields)) ops.push({ op: "add", path: `/fields/${f}`, value: v });
  // an area or iteration path starts with its project: one of another project is left out (the project's default applies)
  const inProject = (path: string) => path.split("\\")[0].toLowerCase() === client.remote.project.toLowerCase();
  if (wi.areaPath && inProject(wi.areaPath)) ops.push({ op: "add", path: "/fields/System.AreaPath", value: wi.areaPath });
  if (wi.iterationPath && inProject(wi.iterationPath)) ops.push({ op: "add", path: "/fields/System.IterationPath", value: wi.iterationPath });
  if (wi.tags?.length) ops.push({ op: "add", path: "/fields/System.Tags", value: wi.tags.join("; ") });
  if (o.parent) {
    ops.push({
      op: "add",
      path: "/relations/-",
      value: { rel: "System.LinkTypes.Hierarchy-Reverse", url: `${client.remote.orgUrl}/_apis/wit/workItems/${o.parent}` },
    });
  }
  const created = await client.jsonPatch<{ id: number; fields?: Record<string, unknown> }>("POST", `wit/workitems/$${encodeURIComponent(type)}`, ops).catch(async (e: Error) => {
    throw (await noSuchType(root, client, type, !!o.type, e)) ?? e;
  });
  const url = client.workItemUrl(created.id);
  const by = (k: string) => composed.filled.filter((f) => f.by === k).map((f) => f.heading);
  const empties = by("empty");
  // where it landed, as Azure DevOps answered: a story on another board than the team's shows at once
  const project = String(created.fields?.["System.TeamProject"] ?? client.remote.project);
  const areaPath = String(created.fields?.["System.AreaPath"] ?? "");
  // no project was named anywhere: the repository's was used, which is not every team's stories project
  const guessed = !o.project && !team.workItems?.project;
  return o.json
    ? JSON.stringify({ id: created.id, url, type, project, areaPath, ...(guessed ? { projectFrom: "repository" } : {}), emptySections: empties, template: found.source })
    : `Story ${created.id} created: ${url}${empties.length ? ` (${emptyOf(team)}: ${empties.join(", ")})` : ""}; template: ${found.source}${noDod ? NO_DOD_FIELD(type) : ""}\nproject ${project}${areaPath && areaPath !== project ? `, area ${areaPath}` : ""}${guessed ? movedHint(created.id) : ""}`;
}

/** The type has no field for the Definition of Done: said in one line, with how to name the field. */
export const NO_DOD_FIELD = (type: string) =>
  `\nno Definition of Done written: the type ${type} has no field for it. A field of another name: dpek team set workItems.sectionFields '{"Definition of Done": "<field reference name>"}'`;

/** What to do when the repository's project is not where the team's stories live. */
export const movedHint = (id: number) =>
  `\nthe project is the repository's (no --project, no team.yaml workItems.project). Not your team's board? Move it: dpek workitem move --id ${id} --to "<project>" --area "<area path>"; for next time: dpek team set workItems.project "<project>"`;

/** A 404 on creating a work item of `type`: when the project has no such type, the error names the one it has and how to set it. */
async function noSuchType(root: string, client: AdoClient, type: string, given: boolean, e: Error): Promise<DpekError | undefined> {
  if (!/\(404\)/.test(e.message)) return undefined;
  const names = await projectTypeNames(root, client, Date.now(), true).catch(() => undefined);
  if (!names || names.some((n) => n.toLowerCase() === type.toLowerCase())) return undefined;
  const where = `project ${client.remote.project} has no work item type '${type}'`;
  const theirs = storyTypeAmong(names);
  if (given || !theirs.type) return new DpekError(`${where}; its types: ${names.join(", ")}${given ? "" : `: run dpek team set workItems.storyType "<type>"`}`);
  return new DpekError(`${where} (its story type: ${theirs.choices.join(", ")}): run dpek team set workItems.storyType "${theirs.type}"`);
}

export function checkReviewedRevision(id: number, expected: number | undefined, current: { id?: number; rev?: number }) {
  if (expected !== undefined && (current.id !== id || current.rev !== expected))
    throw new DpekError(`Story ${id}: reviewed revision ${expected}, current ${current.id === id ? current.rev ?? "unknown" : "item differs"}. Read the story and compare the proposal before retrying.`);
}

export async function storyRefine(ctx: Ctx, o: { id: number; bodyFile?: string; rev?: number; json?: boolean; refreshTemplate?: boolean }): Promise<string> {
  const { root, client } = repoClient(ctx);
  const team = withBuildUp(loadTeam(root), ctx.env);
  const empty = emptyOf(team);
  const s = await getStory(client, o.id);
  checkReviewedRevision(o.id, o.rev, s);
  const { found, layout, story } = await forType(root, client, team, s.type, o.refreshTemplate);
  const label = labelOf(story, s.type);
  const heads = templateHeadings(found.text);
  const current = fieldsToSections(team, s.fields, heads, layout);

  if (!o.bodyFile) {
    const gaps = current.filter((x) => isGap(x.body, empty)).map((x) => x.heading);
    if (o.json) return JSON.stringify({ id: s.id, type: s.type, title: s.title, gaps, template: found.source });
    return gaps.length
      ? `${label} ${s.id} '${s.title}': ${gaps.length} gap(s): ${gaps.join(", ")}; template: ${found.source}\n(no changes written; pass --body-file with the missing sections to update)`
      : `${label} ${s.id} '${s.title}': no gaps; all template sections are filled; template: ${found.source}`;
  }

  if (s.id !== o.id) throw new DpekError(`Azure DevOps returned a different story for item ${o.id}. Check the story before retrying. Nothing written.`);
  const read = parseSections(readUtf8(o.bodyFile));
  // the build-up's Dutch headings: the description and the criteria field, whatever language the body is in
  const patch = found.buildUp ? { ...read, sections: read.sections.map((x) => ({ ...x, heading: canonicalHeading(x.heading) })) } : read;
  if (!patch.sections.length) throw new DpekError("the body file has no '## ' sections; write one section per template heading");
  // only the sections of the body file are written; the other sections and fields stay as they are stored, empty ones too
  const { fields, changed, notes } = sectionWrites(team, s.fields, heads, layout, patch.sections, empty);
  const written = Object.entries(fields).filter(([f, v]) => v !== String(s.fields[f] ?? "") && v !== "");
  let outcome = `refined: ${s.url} (${changed.join(", ")})`;
  if (written.length) {
    const ops: unknown[] = s.rev === undefined ? [] : [{ op: "test", path: "/rev", value: s.rev }];
    ops.push(...written.map(([f, v]) => ({ op: "add", path: `/fields/${f}`, value: v })));
    ops.push({ op: "add", path: "/fields/System.History", value: `Refined: ${changed.join(", ")}` });
    const path = `wit/workitems/${o.id}`;
    const inspect = `Read the current story and check its history or comments before retrying: ${s.url}`;
    type Receipt = { id?: number; rev?: number; fields?: Record<string, unknown> };
    let receipt: Receipt | undefined;
    let uncertain = "Azure DevOps did not confirm the refinement";
    try {
      receipt = await client.jsonPatch<Receipt>("PATCH", path, ops);
    } catch (e) {
      if (e instanceof AdoHttpError && [409, 412].includes(e.status))
        throw new DpekError(`${e.message}. The refinement was not accepted. ${inspect}`);
      if (!(e instanceof AdoWriteUncertain)) throw e;
      uncertain = e.message;
    }
    if (!trace.dryRun && typeof receipt?.id === "number" && receipt.id !== o.id)
      throw new DpekError(`Azure DevOps answered for a different story. The refinement is uncertain. ${inspect}`);
    const matches = (item: Receipt | undefined) => item?.id === o.id
      && written.every(([field, value]) => item.fields?.[field] === value)
      && (s.rev === undefined || (typeof item.rev === "number" && Number.isSafeInteger(item.rev) && item.rev > s.rev));
    // Older servers can acknowledge the item without revision metadata. A
    // missing identity still needs verification, even on that legacy path.
    const acknowledged = receipt?.id === o.id && (matches(receipt)
      || (s.rev === undefined && receipt.fields === undefined));
    if (!trace.dryRun && !acknowledged) {
      const current = await client.get<Receipt>(path).catch(() => undefined);
      if (!matches(current)) throw new DpekError(`${uncertain}. The requested values could not be verified. ${inspect}`);
      notes.push("requested values verified by reading the story after an uncertain update");
    }
  } else {
    outcome = "already up to date (nothing written)";
  }
  return o.json
    ? JSON.stringify({ id: o.id, type: s.type, url: s.url, changed: written.length ? changed : [], fields: written.map(([f]) => f), ...(notes.length ? { notes } : {}), template: found.source })
    : `${label} ${o.id} ${outcome}${notes.map((n) => `; ${n}`).join("")}; template: ${found.source}`;
}
