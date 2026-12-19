import { countLineOf, criteriaHeading } from "./e2e/prSection.js";
import { currentValue, fieldLine, isTodo, type SectionSpec } from "./prFill.js";
import { isNothing } from "./prActions.js";
import { FROM_COMMITS_MARK } from "./prNoise.js";
import { codeKindOf, headingsMatch, LAST_MARK, normHeading, parseSections, renderSections, type Section } from "./templates.js";

/**
 * `dpek pr create` on a branch that has a pull request already: what someone wrote in that PR stays. The new description is
 * composed as for a new PR, and every section of the existing one that has real content replaces its newly composed twin;
 * only empty sections (nothing, the team's empty text, the template's own placeholder, a TODO, "not run yet") are filled, and
 * the sections code writes (commits, linked PRs, the criteria table, a Changes list dpek made from the commits) are written
 * again as before. Without this a second `pr create --summary-text` reset filled sections to the template. An existing
 * description without `##` sections (plain text typed in the web UI) is kept the same way, in the first section an author fills,
 * and so is text above the sections (a template without `##` sections is that text).
 */

export interface KeepOptions {
  /** the team template of the target (its section bodies are placeholders) */
  template?: string;
  /** the field sections of that template: a block whose fields are all empty is empty */
  specs?: SectionSpec[];
  emptyText?: string;
  /** headings of sections of the existing text that are not whole (shortened, their rest in no comment): never kept */
  incomplete?: string[];
}

const strip = (body: string) => body.replace(/<!--[\s\S]*?-->/g, "").split(LAST_MARK).join("").trim();
const flat = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** In `kept`: the text above the sections of the existing description (a ticked checklist, a line typed in the web UI). */
export const ABOVE_SECTIONS = "the text above the sections";

/** What an author wrote above the sections; "" when it is only the template's own text, the story link or the criteria count line. */
export function textAbove(preamble: string, template = ""): string {
  const text = countLineOf(strip(preamble)).rest;
  const own = strip(parseSections(template).preamble);
  const left = own && text.includes(own) ? text.replace(own, "") : text;
  return left.split("\n").some((l) => l.trim() && !/^AB#\d+$/i.test(l.trim())) ? text : "";
}

/** Sections dpek writes itself on every run: never kept from the old description. */
export function isCodeWritten(heading: string, body: string): boolean {
  return !!codeKindOf(heading) || criteriaHeading(heading) || body.includes(FROM_COMMITS_MARK);
}

/** Did someone fill this section: text that is not empty, not the empty-section text, not the template's own and no TODO. */
export function hasRealContent(heading: string, body: string, o: KeepOptions = {}): boolean {
  const text = strip(body);
  if (!text || isNothing(text, o.emptyText) || isTodo(text)) return false;
  if (/^(not run yet|nog niet uitgevoerd)\b/i.test(text) && !text.includes("|")) return false;
  const spec = o.specs?.find((s) => normHeading(s.heading) === normHeading(heading) || headingsMatch(s.heading, heading));
  const hasFields = !!spec && text.split("\n").some((l) => fieldLine(l) && spec.fields.some((f) => normHeading(f.name) === normHeading(fieldLine(l)!.name.replace(/[*_`]/g, ""))));
  if (spec && hasFields) return spec.fields.some((f) => !!currentValue(text, f, o.emptyText));
  const own = o.template ? parseSections(o.template).sections.find((s) => normHeading(s.heading) === normHeading(heading) || headingsMatch(s.heading, heading)) : undefined;
  return !(own && flat(strip(own.body)) === flat(text));
}

/** The composed description with the filled sections of the existing one put back; `kept` names them. */
export function keepFilled(existing: string, composed: string, o: KeepOptions = {}): { description: string; kept: string[] } {
  const old = parseSections(existing);
  const next = parseSections(composed);
  // a description someone wrote as plain text (in the web UI): it stays, as the text of the first section an author fills;
  // without one (a template without ## sections) as the text above the sections, below
  const first = old.sections.length ? undefined : next.sections.find((s) => !isCodeWritten(s.heading, s.body));
  if (first) {
    const prose = strip(existing);
    if (!hasRealContent(first.heading, prose, { emptyText: o.emptyText })) return { description: composed, kept: [] };
    const sections = next.sections.map((s) => (s === first ? { heading: s.heading, body: s.body.includes(LAST_MARK) ? `${LAST_MARK}\n${prose}` : prose } : s));
    return { description: (next.preamble ? `${next.preamble}\n\n` : "") + renderSections(sections), kept: [first.heading] };
  }
  const kept: string[] = [];
  const used = new Set<Section>();
  const twin = (h: string) => old.sections.find((s) => !used.has(s) && normHeading(s.heading) === normHeading(h)) ?? old.sections.find((s) => !used.has(s) && headingsMatch(s.heading, h));
  const sections = next.sections.map((s) => {
    const e = twin(s.heading);
    if (!e) return s;
    used.add(e);
    if (isCodeWritten(s.heading, e.body) || !hasRealContent(e.heading, e.body, o) || o.incomplete?.some((h) => normHeading(h) === normHeading(e.heading))) return s;
    kept.push(s.heading);
    // the marker of the block that stays last is the new description's to give
    const body = e.body.split(LAST_MARK).join("").trim();
    return { heading: s.heading, body: s.body.includes(LAST_MARK) ? `${LAST_MARK}\n${body}` : body };
  });
  // a section only the existing PR has (test results, fixed errors, an own heading): it stays, above the block that stays last
  const extra = old.sections.filter((s) => !used.has(s) && !isCodeWritten(s.heading, s.body) && hasRealContent(s.heading, s.body, o)).map((s) => ({ heading: s.heading, body: s.body.split(LAST_MARK).join("").trim() }));
  const last = sections.findIndex((s) => s.body.includes(LAST_MARK));
  if (extra.length) sections.splice(last >= 0 ? last : sections.length, 0, ...extra);
  kept.push(...extra.map((s) => s.heading));
  // the text above the sections someone wrote (boxes ticked, a test link) stays like a filled section; the count line of the
  // criteria on top is the new description's
  const mine = textAbove(old.preamble, o.template);
  const above = mine && flat(mine) !== flat(textAbove(next.preamble, o.template));
  if (!above && !old.sections.length) return { description: composed, kept: [] };
  if (above) kept.unshift(ABOVE_SECTIONS);
  const head = above ? [countLineOf(next.preamble).line, countLineOf(old.preamble).rest].filter(Boolean).join("\n\n") : next.preamble;
  if (!sections.length) return { description: `${head}\n`, kept };
  return { description: (head ? `${head}\n\n` : "") + renderSections(sections), kept };
}
