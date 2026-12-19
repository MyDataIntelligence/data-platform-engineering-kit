// The "nu-straks" story build-up: one fixed order for a story that is told from a shared screen. Above the rule what the
// presenter tells (the team's sentence, a Nu | Straks table, one Omvang line), below it what you look up (Details, Waar,
// Zie ook, Samen met). Switched on per PC (settings.json `storyBuildUp`) or per team (team.yaml workItems.storyTemplate).
// The agent's side: skills/story/references/nu-straks.md; the user's side: docs/story-nu-straks.md.
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { readUserSettings, writeUserSetting } from "./configHome.js";
import { guessLanguage } from "./language.js";
import { packRoot } from "./pack.js";
import { readUtf8, type TeamConfig } from "./team.js";
import { normHeading } from "./templates.js";

export const BUILD_UP = "nu-straks";
/**
 * The personal setting in `<config home>/settings.json`. The build-up is ON by default, from the first install: absent means
 * on, unless team.yaml names its own story template. "team" switches it off on this PC (team.yaml and the team's template
 * decide); "nu-straks" keeps it on even over a team template.
 */
export const BUILD_UP_SETTING = "storyBuildUp";
export const BUILD_UP_FILE = "story-nu-straks.md";

export type Lang = "nl" | "en";

/**
 * The most a part of the story may hold, counted on its visible text (no markdown marks, link addresses or html tags).
 * One table, overridable per team in team.yaml `workItems.storyLimits`; docs/story-nu-straks.md shows it.
 */
export const STORY_LIMITS = {
  sentence: 200,
  cellLines: 3,
  cellChars: 70,
  size: 160,
  above: 700,
  aboveLines: 12,
  below: 180,
  criterion: 140,
  criteriaMin: 2,
  criteriaMax: 4,
  approach: 1500,
};
export type StoryLimits = typeof STORY_LIMITS;

/** The table with team.yaml `workItems.storyLimits` over it; a value that is not a positive whole number is ignored. */
export function limitsOf(team: TeamConfig): StoryLimits {
  const own = (team.workItems as { storyLimits?: Record<string, unknown> } | undefined)?.storyLimits ?? {};
  const out = { ...STORY_LIMITS };
  for (const k of Object.keys(out) as (keyof StoryLimits)[]) {
    const v = Number(own[k]);
    if (Number.isInteger(v) && v > 0) out[k] = v;
  }
  return out;
}

/** Does this storyTemplate value select the build-up: the word "nu-straks", or a path to the shipped file (either language)? */
export const isBuildUpPath = (p: string | undefined): boolean => !!p && (p.trim().toLowerCase() === BUILD_UP || /^story-nu-straks(\.en)?\.md$/i.test(basename(p.trim())));

/** Where the build-up comes from: this PC's setting first (the user refines with it), then the team's story template. */
export function buildUpFrom(team: TeamConfig, settings: Record<string, unknown>, env: NodeJS.ProcessEnv = {}): "personal" | "team" | "default" | undefined {
  // DPEK_STORY_BUILD_UP (nu-straks|team) wins over settings.json: for a CI or a script that wants one fixed form
  const own = String((env.DPEK_STORY_BUILD_UP || settings[BUILD_UP_SETTING]) ?? "").trim().toLowerCase();
  if (own === BUILD_UP) return "personal";
  if (isBuildUpPath(team.workItems?.storyTemplate)) return "team";
  if (own === "team") return undefined;
  // on by default: only a team that chose its own story template in team.yaml keeps it
  return team.workItems?.storyTemplate?.trim() ? undefined : "default";
}

/**
 * The team config as this PC uses it: with the personal setting on, its story template is the build-up. One place, so
 * every reader of `workItems.storyTemplate` (story template, show, refine, the story browser) follows it.
 */
export function withBuildUp(team: TeamConfig, env: NodeJS.ProcessEnv): TeamConfig {
  const from = buildUpFrom(team, readUserSettings(env), env);
  if ((from !== "personal" && from !== "default") || isBuildUpPath(team.workItems?.storyTemplate)) return team;
  const out = { ...team, workItems: { ...(team.workItems ?? {}), storyTemplate: BUILD_UP } };
  // this PC chose it, or it is the default: Dutch when nothing tells the language (the build-up is a Dutch team's form)
  PERSONAL.add(out);
  return out;
}

/** The team configs that have the build-up from this PC's setting (not from team.yaml). */
const PERSONAL = new WeakSet<object>();

export const buildUpOn = (team: TeamConfig): boolean => isBuildUpPath(team.workItems?.storyTemplate);

/** Switch the personal setting: "nu-straks" on, "team" back to what team.yaml says. */
export function setBuildUp(env: NodeJS.ProcessEnv, value: "nu-straks" | "team"): void {
  // "team" is written, not removed: absent means the default, which is on
  writeUserSetting(env, BUILD_UP_SETTING, value);
}

/**
 * The team language dpek resolves (team.yaml `language`, else the team's template), else the story text itself. When none
 * of them says it: Dutch for this PC's own setting (outside a clone there is no team.yaml, and the build-up is the Dutch
 * user's choice), else English as everywhere in dpek. `buildUpLangNote` says when it was not known.
 */
export function buildUpLang(team: TeamConfig, ...texts: (string | undefined)[]): Lang {
  return knownLang(team, texts) ?? (PERSONAL.has(team) ? "nl" : "en");
}

function knownLang(team: TeamConfig, texts: (string | undefined)[]): Lang | undefined {
  const set = String((team as { language?: string }).language ?? "").toLowerCase();
  if (set) return set.startsWith("nl") ? "nl" : "en";
  for (const t of texts) {
    const g = guessLanguage(t);
    if (g) return g;
    if (/^\s*(?:<[^>]+>\s*)*Als\b[\s\S]*\bwil ik\b/i.test(String(t ?? ""))) return "nl";
    if (/^\s*(?:<[^>]+>\s*)*As an?\b[\s\S]*\bI want\b/i.test(String(t ?? ""))) return "en";
  }
  return undefined;
}

/** A note for the source line when the language was not known (no team.yaml language, template or text said it). */
export const buildUpLangNote = (team: TeamConfig, ...texts: (string | undefined)[]): string =>
  knownLang(team, texts) ? "" : `; no team language known here, so ${buildUpLang(team) === "nl" ? "Dutch" : "English"} (team.yaml language sets it)`;

/** The words of the build-up per language; an English team gets English labels. */
export const LABELS = {
  nl: {
    now: "Nu",
    later: "Straks",
    seen: "Dit zien we",
    want: "Dit willen we weten",
    size: "Omvang",
    time: "Tijd",
    outcome: "Uitkomst",
    details: "Details",
    where: "Waar",
    seeAlso: "Zie ook",
    together: "Samen met",
    approach: "Aanpak",
    openQuestions: "Open vragen",
    openQuestion: "Open vraag",
    original: "Oorspronkelijke tekst",
    proposal: "Voorstel",
  },
  en: {
    now: "Now",
    later: "Later",
    seen: "What we see",
    want: "What we want to know",
    size: "Size",
    time: "Time",
    outcome: "Outcome",
    details: "Details",
    where: "Where",
    seeAlso: "See also",
    together: "Together with",
    approach: "Approach",
    openQuestions: "Open questions",
    openQuestion: "Open question",
    original: "Original text",
    proposal: "Proposal",
  },
} as const;

/** The shipped template of the build-up in the team pack (Dutch, and its `.en` variant). */
export function shippedBuildUp(lang: Lang): string {
  const file = lang === "en" ? BUILD_UP_FILE.replace(/\.md$/, ".en.md") : BUILD_UP_FILE;
  return readUtf8(join(packRoot(), "team-pack", ".agents", "skills", "_shared", "assets", file));
}

/** The build-up template a repository holds at the configured path, else the shipped one in the team language. */
export function buildUpTemplate(root: string | undefined, team: TeamConfig, lang: Lang): { text: string; source: string } {
  const p = team.workItems?.storyTemplate?.trim() ?? "";
  if (root && p && p.toLowerCase() !== BUILD_UP && existsSync(join(root, p))) return { text: readUtf8(join(root, p)), source: `${p} (nu-straks build-up)` };
  return { text: shippedBuildUp(lang), source: `nu-straks build-up (${lang === "en" ? "English" : "Dutch"}, shipped with dpek)` };
}

/**
 * The headings dpek routes by: the description is the text above the first heading and the criteria have a field of
 * their own only under these names, so the Dutch headings of the build-up are read under them (both languages, own field).
 */
const CANONICAL: Record<string, string> = { beschrijving: "Description", description: "Description", acceptatiecriteria: "Acceptance criteria", acceptancecriteria: "Acceptance criteria" };
export const canonicalHeading = (h: string): string => CANONICAL[normHeading(h)] ?? h;
export const canonicalTemplate = (text: string): string => text.replace(/^(#{1,6})\s+(.+?)\s*$/gm, (_m, hashes: string, h: string) => `${hashes} ${canonicalHeading(h)}`);

// ---- what is visible ---------------------------------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { "&nbsp;": " ", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" };
export const unescapeHtml = (t: string): string => t.replace(/&nbsp;|&lt;|&gt;|&quot;|&#39;|&amp;/g, (e) => ENTITIES[e]);

/** The text a reader sees of a piece of html: tags out, line breaks as new lines, entities undone. */
export const htmlText = (html: string): string =>
  unescapeHtml(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|tr|h[1-6]|pre)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .trim();

/** The text a reader sees of markdown: no marks, link addresses, placeholders or html tags. */
export const mdText = (md: string): string =>
  md
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\{\{[^}]*\}\}/g, "")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*|__/g, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?/gm, "")
    .trim();

/** Characters as a reader counts them (an emoji or an arrow is one). */
export const chars = (t: string): number => [...t].length;
