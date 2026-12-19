// Wiki links: which wiki page belongs to which part of the work. Once the user confirms a page ("ja, dat is de juiste"),
// dpek keeps the link: files or folders (globs) and words it is about. Next time "werk de wiki bij" finds the page at once,
// a change that touches linked files names the page (and its goal gets "wiki bijgewerkt"), and refining a story whose text
// names the words proposes the criterion. Two places: this PC (`<config home>/wiki-links.json`, at once) and the team
// (`wiki.links` in team.yaml, via a pull request: `dpek wiki links share`).
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseDocument } from "yaml";
import { configHome } from "./configHome.js";
import { parseWikiLink, undoMsysPath } from "./wiki.js";
import { loadTeam, TEAM_FILE } from "./team.js";

export interface WikiLinkEntry {
  /** the page: a browser link (its project and wiki go along) or a path in the repository's project wiki */
  page: string;
  title?: string;
  /** files or folders the page is about: globs relative to the repository (`pipelines/integration_test*`, `tests/robot/**`) */
  paths?: string[];
  /** words the page is about ("integratietest", "scenario") */
  words?: string[];
  /** the repository the paths are in (its name); none: any repository */
  repo?: string;
}

export interface WikiMatch extends WikiLinkEntry {
  title: string;
  /** why it matches: the files or the words */
  because: string[];
  /** where the link is kept */
  from: "team" | "this PC";
}

const localFile = (env: NodeJS.ProcessEnv) => join(configHome(env), "wiki-links.json");

/**
 * The title of a page: the last part of its path.
 * @example titleOf("https://dev.azure.com/o/P/_wiki/wikis/w?pagePath=%2FA%2FReferentie%3A%20integratietest") // "Referentie: integratietest"
 */
export function titleOf(page: string): string {
  const path = parseWikiLink(page)?.path ?? page;
  return path.replace(/\/+$/, "").split("/").pop() || page;
}

const clean = (e: WikiLinkEntry): WikiLinkEntry => ({
  page: undoMsysPath(e.page.trim()),
  ...(e.title?.trim() ? { title: e.title.trim() } : {}),
  ...(e.paths?.length ? { paths: [...new Set(e.paths.map((p) => p.trim().replace(/\\/g, "/")).filter(Boolean))] } : {}),
  ...(e.words?.length ? { words: [...new Set(e.words.map((w) => w.trim().toLowerCase()).filter(Boolean))] } : {}),
  ...(e.repo?.trim() ? { repo: e.repo.trim() } : {}),
});

export function readLocalLinks(env: NodeJS.ProcessEnv): WikiLinkEntry[] {
  try {
    const v = JSON.parse(readFileSync(localFile(env), "utf8").replace(/^﻿/, "")) as { links?: WikiLinkEntry[] };
    return (v.links ?? []).filter((x) => typeof x?.page === "string").map(clean);
  } catch {
    return [];
  }
}

function writeLocalLinks(env: NodeJS.ProcessEnv, links: WikiLinkEntry[]): void {
  const f = localFile(env);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify({ links }, null, 2) + "\n", "utf8");
}

export function readTeamLinks(root: string | undefined): WikiLinkEntry[] {
  if (!root) return [];
  try {
    const links = (loadTeam(root) as { wiki?: { links?: WikiLinkEntry[] } }).wiki?.links;
    return Array.isArray(links) ? links.filter((x) => typeof x?.page === "string").map(clean) : [];
  } catch {
    return [];
  }
}

/** Every link, the team's first; a page on both keeps the team's entry with this PC's paths and words added. */
export function allLinks(env: NodeJS.ProcessEnv, root?: string): (WikiLinkEntry & { from: "team" | "this PC" })[] {
  const out: (WikiLinkEntry & { from: "team" | "this PC" })[] = readTeamLinks(root).map((x) => ({ ...x, from: "team" as const }));
  for (const l of readLocalLinks(env)) {
    const had = out.find((x) => x.page === l.page);
    if (had) Object.assign(had, merge(had, l), { from: had.from });
    else out.push({ ...l, from: "this PC" });
  }
  return out;
}

const merge = (a: WikiLinkEntry, b: WikiLinkEntry): WikiLinkEntry =>
  clean({ page: a.page, title: a.title ?? b.title, paths: [...(a.paths ?? []), ...(b.paths ?? [])], words: [...(a.words ?? []), ...(b.words ?? [])], repo: a.repo ?? b.repo });

/** Adds (or extends) a link on this PC; returns it. */
export function addLocalLink(env: NodeJS.ProcessEnv, e: WikiLinkEntry): WikiLinkEntry {
  const links = readLocalLinks(env);
  const i = links.findIndex((x) => x.page === e.page.trim());
  const next = i >= 0 ? merge(links[i], e) : clean(e);
  if (i >= 0) links[i] = next;
  else links.push(next);
  writeLocalLinks(env, links);
  return next;
}

export function removeLocalLink(env: NodeJS.ProcessEnv, page: string): boolean {
  const links = readLocalLinks(env);
  const left = links.filter((x) => x.page !== undoMsysPath(page.trim()));
  writeLocalLinks(env, left);
  return left.length !== links.length;
}

const globRe = (g: string) =>
  new RegExp(`^${g.replace(/[.+^${}()|[\]]/g, "\\$&").replace(/\*\*\/?/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*")}(/.*)?$`, "i");

/**
 * The links a change or a text touches: a changed file under one of its paths, or one of its words in the text.
 * @example matchLinks([{ page: "/Robot/Referentie", paths: ["tests/robot/**"], words: ["integratietest"] }], { files: ["tests/robot/a.robot"] })
 * // [{ page: "/Robot/Referentie", title: "Referentie", because: ["tests/robot/a.robot"], ... }]
 */
export function matchLinks(links: (WikiLinkEntry & { from?: "team" | "this PC" })[], o: { files?: string[]; text?: string; repo?: string }): WikiMatch[] {
  const text = (o.text ?? "").toLowerCase();
  const out: WikiMatch[] = [];
  for (const l of links) {
    if (l.repo && o.repo && l.repo.toLowerCase() !== o.repo.toLowerCase()) continue;
    const files = (o.files ?? []).filter((f) => (l.paths ?? []).some((p) => globRe(p).test(f.replace(/\\/g, "/"))));
    const words = text ? (l.words ?? []).filter((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "iu").test(text)) : [];
    if (files.length || words.length) out.push({ ...l, title: l.title ?? titleOf(l.page), because: [...files.slice(0, 3), ...words.map((w) => `"${w}"`)], from: l.from ?? "this PC" });
  }
  return out;
}

/** One line per match, for the commit answer, the goal and the story. */
export const matchLine = (m: WikiMatch, nl = false) =>
  nl ? `wiki: deze wijziging raakt "${m.title}" (${m.because.join(", ")}); werk die bij: dpek wiki update --page "${m.page}" --body-file <bestand>` : `wiki: this change touches "${m.title}" (${m.because.join(", ")}); update it: dpek wiki update --page "${m.page}" --body-file <file>`;

/** Puts this PC's links into the repository's team.yaml (wiki.links), for a pull request; returns how many were new. */
export function shareLinks(env: NodeJS.ProcessEnv, root: string): { file: string; added: number; extended: number } {
  const file = join(root, TEAM_FILE);
  if (!existsSync(file)) throw new Error(`no team.yaml in this repository (${TEAM_FILE})`);
  const doc = parseDocument(readFileSync(file, "utf8"));
  const team = (doc.getIn(["wiki", "links"]) as { toJSON?: () => unknown } | undefined)?.toJSON?.();
  const links = (Array.isArray(team) ? (team as WikiLinkEntry[]) : []).map(clean);
  let added = 0;
  let extended = 0;
  for (const l of readLocalLinks(env)) {
    const i = links.findIndex((x) => x.page === l.page);
    if (i < 0) {
      links.push(l);
      added++;
    } else {
      const m = merge(links[i], l);
      if (JSON.stringify(m) !== JSON.stringify(links[i])) {
        links[i] = m;
        extended++;
      }
    }
  }
  if (added || extended) {
    doc.setIn(["wiki", "links"], doc.createNode(links));
    writeFileSync(file, doc.toString(), "utf8");
  }
  return { file, added, extended };
}
