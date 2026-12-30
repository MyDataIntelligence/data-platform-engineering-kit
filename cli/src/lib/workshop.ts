// A workshop for the team's wiki (dpek workshop, docs/workshop.md): a hands-on tutorial in one form, with
// screenshots of what the agent built in Fabric and the measured result. A short one is one page; a bigger one is a
// series: an overview page with the route, lessons 01..n below it and, when it helps, a guide. This file holds what has
// no side effects: the templates and the example, the work folders, the register of screenshots, the reading and the
// check of the form, the images and their wiki names, the index and route rows, and the portal links.
//
// The form of a lesson: a small line on top (part, lesson x of y, time), where the reader comes from and what they do, the
// expected result behind a green line, "Vooraf nodig", the assignments ("Opdracht N", each a closed fold in a frame, its
// parts numbered N.1, N.2) and "Verder". Its HTML is in workshopBlocks.ts. Two older forms are still read, and checked as
// they were then: steps that fold ("Stap N", the first one open), and before that steps as `## Stap N:` headings.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import { DpekError } from "./errors.js";
import { packRoot } from "./pack.js";
import { BLOCKS, iconNames, iconsIn, type IconUrls } from "./workshopBlocks.js";

export type Lang = "nl" | "en";
/** single: one page; lesson: a page of a series; overview: the page of the series; guide: its handleiding; extras: the page to choose what is optional from. */
export type Kind = "single" | "lesson" | "overview" | "guide" | "extras";

/** The labels and sections of the form, per language; "step" stands for one or more "Stap N: ..." sections. */
export const SECTIONS: Record<
  Lang,
  { build: string; learn: string; before: string; theory: string; step: string; expected: string; check: string; caution: string; result: string; extra: string; wrong: string; clean: string; next: string; tested: string; lesson: string; guide: string; route: string; ours: string; previous: string; done: string; after: string }
> = {
  nl: { build: "Wat je bouwt", learn: "Wat je leert", before: "Vooraf nodig", theory: "Begrippen", step: "Stap", expected: "Verwacht resultaat", check: "Controle", caution: "Let op", result: "Resultaat", extra: "Extra oefening", wrong: "Als het misgaat", clean: "Opruimen", next: "Verder", tested: "Laatst getest", lesson: "Les", guide: "Handleiding", route: "Je eindigt met", ours: "Werkwijze", previous: "Vorige les", done: "Je bent klaar als", after: "Dit gebruik je daarna" },
  en: { build: "What you build", learn: "What you learn", before: "Before you start", theory: "Key concepts", step: "Step", expected: "Expected result", check: "Check", caution: "Watch out", result: "Result", extra: "Extra exercise", wrong: "If it goes wrong", clean: "Clean up", next: "Next", tested: "Last tested", lesson: "Lesson", guide: "Guide", route: "You end with", ours: "Way of working", previous: "Previous lesson", done: "You are done when", after: "You use this next" },
};

/** The labels of a page of assignments, where they differ from the older forms. */
export const CARDS: Record<Lang, { task: string; extra: string; extras: string; learn: string; need: string; inTask: string }> = {
  nl: { task: "Opdracht", extra: "Extra opdracht", extras: "Extra’s", learn: "Wat ga je leren?", need: "Wat heb je nodig?", inTask: "In deze opdracht" },
  en: { task: "Assignment", extra: "Extra assignment", extras: "Extras", learn: "What will you learn?", need: "What do you need?", inTask: "In this assignment" },
};

/** How a page says on top what the reader does on it: "**In deze les:** ...". */
export const IN_THIS: Record<Lang, string[]> = { nl: ["In deze les", "In deze opdracht", "In deze workshop"], en: ["In this lesson", "In this assignment", "In this workshop"] };

/**
 * The limits of the form: what a reader can follow in one sitting (docs/workshop.md says where they come from). The
 * `folded` ones are for a page whose steps fold: the reader has one step open at a time, so the page holds more.
 */
export const LIMITS = { titleChars: 60, steps: 6, actionsPerStep: 7, wordsMin: 600, wordsMax: 1200, imagesMin: 4, imagesMax: 8, imageKb: 250, imageHardMb: 19, alt: 155, wrongRows: 5, nextLinks: 3, conceptsMin: 2, conceptsMax: 5, theoryWords: 200, foldedWordsMin: 300, foldedWordsMax: 2000, foldedImagesMin: 2, foldedImagesMax: 20, foldedWrongRows: 6, cardWordsMax: 3000, cardImagesMax: 24 };

/** The statuses of a screenshot in the register, in the order a screenshot goes through them. */
export const STATUSES = ["gepland", "gemaakt", "geplaatst", "gecontroleerd", "tekst", "geblokkeerd"] as const;
export type Status = (typeof STATUSES)[number];
/** A screenshot left out on purpose says why. */
export const NEEDS_REASON: Status[] = ["tekst", "geblokkeerd"];

/** Items the agent makes for a workshop carry this prefix in the feature workspace, so clean up finds exactly them. */
export const prefixOf = (slug: string) => `ws_${slug.replace(/-/g, "_")}_`;

export const slugOf = (title: string): string =>
  title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^workshop:?\s*/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40)
    .replace(/-$/, "");

export const workshopsHome = (env: NodeJS.ProcessEnv) => join(configHome(env), "workshops");

export interface WorkshopState {
  slug: string;
  title: string;
  lang: Lang;
  prefix: string;
  createdAt: string;
  /** absent in a workshop of 1.0.3: a single page */
  kind?: Kind;
  /** a lesson or guide: the slug and the title of its series */
  series?: string;
  seriesTitle?: string;
  /** a lesson: its two-digit number */
  nr?: string;
  /** the wiki page: an existing page taken over (--page), or where it was published */
  page?: string;
  /** a lesson or guide: the wiki page of its series, when the series has one of its own (taken over or published) */
  seriesPage?: string;
  /** the text dpek last published or pulled (normalized, sha256): a live page that differs was changed by someone else */
  publishedHash?: string;
  /** Local markdown at that point. On the wiki, icons and image paths have been replaced. */
  sourceHash?: string;
  /** what the last retest ran with */
  testedWith?: { dbt?: string };
  /** the day of the last retest that held (ISO): a lesson shows no date of its own, so it is kept here */
  testedAt?: string;
  /** a lesson made from a change: the pull request */
  pr?: string;
  /** where the icons are on the wiki; of a series: for all its pages */
  icons?: IconUrls;
}

export const kindOf = (s: Pick<WorkshopState, "kind">): Kind => s.kind ?? "single";
export const folderOf = (env: NodeJS.ProcessEnv, slug: string) => join(workshopsHome(env), slug);

export function readState(env: NodeJS.ProcessEnv, slug: string): WorkshopState & { folder: string } {
  const folder = folderOf(env, slug);
  const f = join(folder, "workshop.json");
  if (!existsSync(f)) throw new DpekError(`no workshop '${slug}' on this PC (dpek workshop list; a new one: dpek workshop start --title "<title>")`);
  return { ...(JSON.parse(readFileSync(f, "utf8")) as WorkshopState), folder };
}

export function writeState(env: NodeJS.ProcessEnv, s: WorkshopState): void {
  const folder = folderOf(env, s.slug);
  mkdirSync(folder, { recursive: true });
  const { folder: _f, ...clean } = s as WorkshopState & { folder?: string };
  writeFileSync(join(folder, "workshop.json"), JSON.stringify(clean, null, 2) + "\n", "utf8");
}

export function listStates(env: NodeJS.ProcessEnv): WorkshopState[] {
  const home = workshopsHome(env);
  if (!existsSync(home)) return [];
  return readdirSync(home)
    .filter((d) => existsSync(join(home, d, "workshop.json")))
    .map((d) => JSON.parse(readFileSync(join(home, d, "workshop.json"), "utf8")) as WorkshopState)
    .sort((a, b) => (a.series ?? a.slug).localeCompare(b.series ?? b.slug) || (a.nr ?? "").localeCompare(b.nr ?? "") || a.createdAt.localeCompare(b.createdAt));
}

/** The wiki path of a page: one workshop or a series under /Workshops, a lesson and the guide below their series. */
export function pagePath(s: WorkshopState, parent = "/Workshops"): string {
  if (s.page) return s.page;
  const root = parent.replace(/\/+$/, "");
  const k = kindOf(s);
  const series = s.seriesPage ?? `${root}/${s.seriesTitle}`;
  if (k === "lesson") return `${series}/${s.nr} ${s.title}`;
  if (k === "guide" || k === "extras") return `${series}/${s.title}`;
  return `${root}/${s.title}`;
}

/**
 * The templates and the examples are the assets of the workshop skill (skills/workshop/assets): one source for this CLI and
 * for an agent that has only the skill. `name.en.md` is the English variant of `name.md`.
 */
const asset = (name: string, lang: Lang) => readFileSync(join(packRoot(), "skills", "workshop", "assets", lang === "en" ? name.replace(/\.md$/, ".en.md") : name), "utf8");

/**
 * The shipped template of a page kind in the team language. A page has no title line: the wiki shows the page's name.
 * One workshop of one page is its own overview: its line on top has the level and the time, it looks back at no lesson,
 * and it ends with the day it was tested.
 */
export function templateFor(lang: Lang, kind: Kind = "single"): string {
  if (kind === "overview" || kind === "guide" || kind === "extras") return asset(`${kind}.md`, lang);
  const text = asset("lesson.md", lang);
  if (kind === "lesson") return text;
  const nl = lang === "nl";
  const [, ...blocks] = text.trimEnd().split("\n\n");
  blocks[0] = nl ? "<Wat je hier maakt en waarmee je begint, in twee of drie zinnen.>" : "<What you make here and what you start with, in two or three sentences.>";
  const need = blocks.findIndex((b) => b.startsWith(nl ? "<Wat je uit de vorige les gebruikt" : "<What you use from the previous lesson"));
  if (need >= 0) blocks[need] = blocks[need].replace(/^<[^,]*(?:\([^)]*\))?, (?:of|or) (\p{L})/u, (_a, c: string) => `<${c.toUpperCase()}`);
  // the end of a part is a lesson's
  const end = blocks.findIndex((b) => b.startsWith(nl ? "## Einde van" : "## End of"));
  if (end >= 0) blocks.splice(end, 2);
  return [nl ? "<small><Beginner|Gevorderd> · <NN> min</small>" : "<small><Beginner|Advanced> · <NN> min</small>", ...blocks, nl ? "<small>Laatst getest: <datum></small>" : "<small>Last tested: <date></small>"].join("\n\n") + "\n";
}

/** The shipped example of a finished page in the form, in the team language: a lesson, or the overview of a series. */
export function exampleFor(lang: Lang, kind: Kind = "single"): string | undefined {
  if (kind === "guide" || kind === "extras") return undefined;
  return asset(kind === "overview" ? "example-overview.md" : "example-lesson.md", lang);
}

const checkTitle = (title: string) => {
  const clean = title.trim().replace(/^workshop:?\s*/i, "");
  if (!clean) throw new DpekError('which title? --title "<what the reader builds>", e.g. --title "Laad een CSV in het lakehouse"');
  if (/[\\/#]/.test(clean)) throw new DpekError(`--title '${clean}' holds / \\ or #, which a wiki page name cannot have`);
  if (!slugOf(clean)) throw new DpekError(`--title '${clean}' gives no name of letters or digits`);
  return clean;
};

/**
 * A new work folder: page.md from the template, example.md (a finished page in the form, to follow), images/, an empty
 * register, and its state. Refused when one is there.
 */
export function startWorkshop(env: NodeJS.ProcessEnv, title: string, lang: Lang, now: number, o: { kind?: Kind; series?: WorkshopState; nr?: string; page?: string; pr?: string } = {}): WorkshopState & { folder: string; pageFile: string; exampleFile?: string } {
  const kind = o.kind ?? "single";
  const clean = kind === "guide" ? SECTIONS[lang].guide : kind === "extras" ? CARDS[lang].extras : checkTitle(title);
  let slug = slugOf(clean);
  let nr: string | undefined;
  if (kind === "lesson" || kind === "guide" || kind === "extras") {
    if (!o.series || kindOf(o.series) !== "overview") throw new DpekError("a lesson or a guide belongs to a series: --series <slug of the series> (dpek workshop series --title \"<title>\" makes one)");
    if (kind === "lesson") {
      const taken = listStates(env).filter((x) => x.series === o.series!.slug && x.nr).map((x) => Number(x.nr));
      nr = o.nr ? o.nr.padStart(2, "0") : String((taken.length ? Math.max(...taken) : 0) + 1).padStart(2, "0");
      if (!/^\d{2}$/.test(nr)) throw new DpekError(`--nr '${o.nr}' is not a lesson number (01 to 99)`);
      if (taken.includes(Number(nr))) throw new DpekError(`lesson ${nr} of series ${o.series.slug} is there already: another --nr, or go on with that one`);
      slug = `${o.series.slug}--${nr}-${slug}`;
    } else slug = `${o.series.slug}--${slugOf(clean)}`;
  }
  const page = o.page?.trim().replace(/\/+$/, "");
  if (page !== undefined && !/^\/[^#\\]+$/.test(page)) throw new DpekError(`--page '${o.page}' is a wiki path: /Workshops/<series>/<page>`);
  const folder = folderOf(env, slug);
  if (existsSync(join(folder, "workshop.json"))) throw new DpekError(`a workshop '${slug}' is on this PC already: ${folder} (go on with it, or another title)`);
  mkdirSync(join(folder, "images"), { recursive: true });
  const pageFile = join(folder, "page.md");
  writeFileSync(pageFile, templateFor(lang, kind), "utf8");
  const example = exampleFor(lang, kind);
  const exampleFile = example === undefined ? undefined : join(folder, "example.md");
  if (exampleFile) writeFileSync(exampleFile, example!, "utf8");
  writeRegister(folder, []);
  const s: WorkshopState = {
    slug,
    title: clean,
    lang,
    // a series shares one prefix, so clean up of any page of it finds every item the series made
    prefix: prefixOf(o.series?.slug ?? slug),
    createdAt: new Date(now).toISOString(),
    kind,
    ...(o.series ? { series: o.series.slug, seriesTitle: o.series.title } : {}),
    ...(nr ? { nr } : {}),
    ...(o.series?.page ? { seriesPage: o.series.page } : {}),
    ...(page ? { page } : {}),
    ...(o.pr ? { pr: o.pr } : {}),
  };
  writeState(env, s);
  return { ...s, folder, pageFile, ...(exampleFile ? { exampleFile } : {}) };
}

// ---- the register of screenshots ------------------------------------------------------------------------------------------

export interface Shot {
  /** "<lesson>-<nr>", e.g. "02-07"; its image is images/<shot>.png */
  shot: string;
  /** the step of the page it belongs to */
  step: string;
  /** where it comes from: the screen, the environment, the run */
  evidence?: string;
  status: Status;
  /** why it is text or blocked, and the best real alternative */
  reason?: string;
  /** real output shown again in a clean window (paths and connection details out of view), not captured live */
  replayed?: boolean;
}

const registerFile = (folder: string) => join(folder, "shots.json");

export function readRegister(folder: string): Shot[] {
  const f = registerFile(folder);
  if (!existsSync(f)) return [];
  const raw = JSON.parse(readFileSync(f, "utf8")) as unknown;
  return Array.isArray(raw) ? (raw as Shot[]).filter((x) => x && typeof x.shot === "string") : [];
}

export function writeRegister(folder: string, shots: Shot[]): void {
  writeFileSync(registerFile(folder), JSON.stringify(shots, null, 2) + "\n", "utf8");
}

const SHOT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
export const shotFile = (shot: string) => `images/${shot}.png`;

/** A screenshot planned, or one updated: its step, evidence, status and reason. */
export function setShot(folder: string, o: { shot: string; step?: string; evidence?: string; status?: string; reason?: string; replayed?: boolean }): Shot {
  if (!SHOT_ID.test(o.shot)) throw new DpekError(`--shot '${o.shot}' is not a screenshot id: letters, digits, - . _ (e.g. 02-07)`);
  if (o.status !== undefined && !(STATUSES as readonly string[]).includes(o.status)) throw new DpekError(`--status '${o.status}': one of ${STATUSES.join(", ")}`);
  const all = readRegister(folder);
  const had = all.find((x) => x.shot === o.shot);
  if (!had && !o.step?.trim()) throw new DpekError(`a new screenshot needs --step "<the step it shows>"`);
  const next: Shot = {
    shot: o.shot,
    step: o.step?.trim() || had!.step,
    ...(o.evidence?.trim() ? { evidence: o.evidence.trim() } : had?.evidence ? { evidence: had.evidence } : {}),
    status: (o.status as Status | undefined) ?? had?.status ?? "gepland",
    ...(o.reason?.trim() ? { reason: o.reason.trim() } : had?.reason ? { reason: had.reason } : {}),
    ...(o.replayed || had?.replayed ? { replayed: true } : {}),
  };
  if (next.replayed && !next.evidence) throw new DpekError(`a replayed screenshot names the run its output came from: --evidence "<source, environment, run>"`);
  if (NEEDS_REASON.includes(next.status) && !next.reason) throw new DpekError(`status ${next.status} says why: --reason "<why, and the best real alternative>"`);
  writeRegister(folder, had ? all.map((x) => (x.shot === o.shot ? next : x)) : [...all, next]);
  return next;
}

/** The status as it stands: a planned screenshot whose file is there is made. */
export const statusOf = (folder: string, s: Shot): Status => (s.status === "gepland" && existsSync(join(folder, shotFile(s.shot))) ? "gemaakt" : s.status);

/** The register with each status as it stands, and the count per status. */
export function registerView(folder: string): { shots: (Shot & { now: Status })[]; counts: Record<Status, number> } {
  const shots = readRegister(folder).map((s) => ({ ...s, now: statusOf(folder, s) }));
  const counts = Object.fromEntries(STATUSES.map((st) => [st, shots.filter((s) => s.now === st).length])) as Record<Status, number>;
  return { shots, counts };
}

/**
 * The register as the user reads it at the end: how many screenshots are made, placed live, checked live, text on
 * purpose and blocked, and which are still open (planned, or not yet checked live). The steps are cumulative: a
 * screenshot checked live was also made and placed.
 */
export function reportOf(folder: string): { made: number; placed: number; checked: number; text: number; blocked: number; replayed: number; open: string[] } {
  const { shots } = registerView(folder);
  const n = (...st: Status[]) => shots.filter((s) => st.includes(s.now)).length;
  return {
    made: n("gemaakt", "geplaatst", "gecontroleerd"),
    placed: n("geplaatst", "gecontroleerd"),
    checked: n("gecontroleerd"),
    text: n("tekst"),
    blocked: n("geblokkeerd"),
    replayed: shots.filter((s) => s.replayed).length,
    open: shots.filter((s) => ["gepland", "gemaakt", "geplaatst"].includes(s.now)).map((s) => `${s.shot} (${s.now})`),
  };
}

export const reportLine = (r: ReturnType<typeof reportOf>, lang: Lang): string =>
  lang === "nl"
    ? `screenshots: ${r.made} gemaakt, ${r.placed} live geplaatst, ${r.checked} live gecontroleerd, ${r.text} bewust als tekst, ${r.blocked} geblokkeerd${r.replayed ? ` (${r.replayed} nagespeeld)` : ""}; open: ${r.open.length ? r.open.join(", ") : "niets"}`
    : `screenshots: ${r.made} made, ${r.placed} placed live, ${r.checked} checked live, ${r.text} text on purpose, ${r.blocked} blocked${r.replayed ? ` (${r.replayed} replayed)` : ""}; open: ${r.open.length ? r.open.join(", ") : "nothing"}`;

/**
 * What the live page has that the new text lost: headings (the wiki's anchors), explicit anchors and links. A page that
 * is taken over keeps them, so links from elsewhere and the exercise numbers people know still work.
 */
export function lostOf(live: string, next: string): string[] {
  const strip = (md: string) => md.replace(/```[\s\S]*?```/g, "");
  const marks = (md: string) => {
    const t = strip(md);
    const heads = [...t.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)].map((m) => `# ${m[1].trim()}`);
    const anchors = [...t.matchAll(/<a\s+(?:id|name)="([^"]+)"/gi)].map((m) => `<a id="${m[1]}">`);
    const links = [...t.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)].map((m) => (SOLUTION_LINK.test(`](${m[1]})`) ? "(solution.zip)" : `(${m[1]})`));
    return new Set([...heads, ...anchors, ...links]);
  };
  const now = marks(next);
  return [...marks(live)].filter((x) => !now.has(x));
}

/** After a publish: each uploaded screenshot is placed (one checked live already stays checked). */
export function markPlaced(folder: string, refs: string[]): void {
  const placed = new Set(refs.map((r) => shotIdOf(r)).filter(Boolean));
  writeRegister(
    folder,
    readRegister(folder).map((s) => (placed.has(s.shot) && s.status !== "gecontroleerd" ? { ...s, status: "geplaatst" as Status } : s)),
  );
}

/** The screenshot id of an image ref: images/02-07.png, or the attachment it became (ws-<slug>-02-07.png). */
export function shotIdOf(ref: string, slug?: string): string {
  const name = ref.split(/[\\/]/).pop()!.replace(/\.[a-z0-9]+$/i, "");
  return slug && name.startsWith(`ws-${slug}-`) ? name.slice(`ws-${slug}-`.length) : name;
}

// ---- the check --------------------------------------------------------------------------------------------------------

/**
 * The HTML the Azure DevOps wiki shows (its Markdown guidance: font, span style, u, del, ins, tt, center, sup, sub, small,
 * big, p, details/summary, video, br in table cells), and the plain tags it keeps (tables, lists, links, emphasis, kbd, mark).
 */
const HTML_TAG = /^<\/?(?:br|span|img|a|p|div|b|i|u|s|del|ins|tt|big|strong|em|code|pre|sub|sup|table|thead|tbody|tr|td|th|ul|ol|li|mark|details|summary|kbd|hr|font|small|center|video|source)\b[^>]*>$/i;
/** What the wiki does not run or show: scripts, styles, forms and embeds; an iframe only inside a `::: video` block. */
const BLOCKED_TAG = /^<\/?(script|style|iframe|object|embed|form|input|button|textarea|select|link|meta|svg|canvas|frame|frameset|base)\b/i;

export interface Image {
  alt: string;
  ref: string;
  /** the wiki's size, " =480x" or " =480x200", kept as written */
  size: string;
  line: number;
}

/** `![alt](ref)`, `![alt](ref =480x)` and `![alt](ref "title")`, outside code blocks: alt, ref, size. */
const IMAGE = /!\[([^\]]*)\]\(([^)\s]+)((?:\s+=\d*x\d*)?)(?:\s+"[^"]*")?\)/g;

/** The images of a page, outside code blocks. */
export function imagesOf(md: string): Image[] {
  const out: Image[] = [];
  let fence = false;
  md.split("\n").forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    for (const m of l.matchAll(IMAGE)) out.push({ alt: m[1], ref: m[2], size: m[3].trim(), line: i + 1 });
  });
  return out;
}

const words = (md: string) =>
  md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/:::\s*mermaid[\s\S]*?:::/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[#>*|`_\-[\]()]/g, " ")
    .split(/\s+/)
    .filter((w) => /\p{L}/u.test(w)).length;

/** The `## ` headings of a page, in order, outside code blocks. */
function headings(md: string): string[] {
  const out: string[] = [];
  let fence = false;
  for (const l of md.split("\n")) {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    else if (!fence && /^##\s+/.test(l)) out.push(l.replace(/^##\s+/, "").trim());
  }
  return out;
}

/** The text of one `## ` section: from its heading to the next. */
export function sectionText(md: string, heading: string): string {
  const lines = md.split("\n");
  const at = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, "").trim() === heading);
  if (at < 0) return "";
  let end = lines.findIndex((l, i) => i > at && /^##\s+/.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(at + 1, end).join("\n");
}

/** The rows of the first table in a text, without its head, cells as written. */
export function tableRows(text: string): string[][] {
  return text
    .split("\n")
    .filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*:?-/.test(l))
    .slice(1)
    .map((l) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|")));
}

/** The key concepts of a lesson: the rows of the table in "Begrippen". */
export const conceptsOf = (md: string, lang: Lang): string[][] => tableRows(sectionText(md, SECTIONS[lang].theory)).filter((c) => c.length >= 2 && c[0] && c[1]);

// ---- reading a page: its top, its steps, what folds ---------------------------------------------------------------------------

/** Markdown as plain text: for a slide, a note, a row of the route. */
export const plain = (md: string): string =>
  md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, " ")
    .trim();

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const firstSentence = (text: string) => /^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text;

/** A block that folds (`<details>` ... `</details>`): a step, an answer, more to read. */
export interface Fold {
  /** its summary as plain text: "Stap 1 · Maak de invoer" */
  summary: string;
  /** the text between the summary and the closing tag */
  body: string;
  /** `<details open>`: shown unfolded */
  open: boolean;
  /** 0: not inside another fold */
  depth: number;
  /** the lines of `<details>` and `</details>`, counted from 1 */
  line: number;
  end: number;
}

/** The folds of a text in the order they start, outside code blocks; one inside another has a depth of 1 or more. */
export function foldsOf(md: string): Fold[] {
  const lines = md.split("\n");
  const out: Fold[] = [];
  const stack: { line: number; open: boolean; depth: number; summary: string; body: number; inSummary: boolean }[] = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    // a tag named in the text (`<details>` between backticks) opens and closes nothing
    const tags = l.replace(/`[^`]*`/g, "");
    let rest = l;
    const start = /<details\b([^>]*)>/i.exec(tags);
    if (start) {
      stack.push({ line: i, open: /\bopen\b/i.test(start[1]), depth: stack.length, summary: "", body: i + 1, inSummary: false });
      rest = l.slice(l.indexOf(start[0]) + start[0].length);
    }
    const top = stack[stack.length - 1];
    if (top && (top.inSummary || (!top.summary && /<summary\b[^>]*>/i.test(rest)))) {
      const from = top.inSummary ? rest : rest.replace(/^[\s\S]*?<summary\b[^>]*>/i, "");
      const closed = /<\/summary>/i.test(from);
      top.summary = `${top.summary} ${from.replace(/<\/summary>[\s\S]*$/i, "")}`.trim();
      top.inSummary = !closed;
      if (closed) top.body = i + 1;
    }
    if (/<\/details>/i.test(tags) && stack.length) {
      const f = stack.pop()!;
      out.push({ summary: plain(f.summary), body: lines.slice(f.body, i).join("\n"), open: f.open, depth: f.depth, line: f.line + 1, end: i + 1 });
    }
  });
  return out.sort((a, b) => a.line - b.line);
}

/** A text without its folds (those not inside another): what the reader sees before opening anything. */
function withoutFolds(md: string): string {
  const hidden = foldsOf(md).filter((f) => f.depth === 0);
  return md
    .split("\n")
    .filter((_l, i) => !hidden.some((f) => i + 1 >= f.line && i + 1 <= f.end))
    .join("\n");
}

/** The top of a page: what stands above its first section (`## `) and its first fold. */
export function headOf(md: string): string {
  const lines = md.split("\n");
  let fence = false;
  const end = lines.findIndex((l) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    return !fence && (/^##\s+/.test(l) || /<details\b/i.test(l));
  });
  return (end < 0 ? lines : lines.slice(0, end)).join("\n");
}

/** The text after a bold label ("**In deze les:** ...", "> **Verwacht resultaat:** ..."), to the end of its paragraph. */
function labelled(text: string, labels: string[]): string {
  const m = new RegExp(`^\\s*>?\\s*\\*\\*(?:${labels.map(esc).join("|")})[^*\\n]*\\*\\*[ \\t]*:?[ \\t]*(.*)$`, "im").exec(text);
  if (!m) return "";
  const more: string[] = [];
  for (const l of text.slice(m.index + m[0].length).split("\n").slice(1)) {
    const t = l.replace(/^\s*>\s?/, "").trim();
    if (!t) break;
    more.push(t);
  }
  return [m[1].trim(), ...more].join(" ").trim();
}

/** The first paragraph that is running text: no heading, quote, table, list, label or HTML block. */
const firstParagraph = (md: string): string => md.split(/\n\s*\n/).map((b) => b.trim()).find((b) => b && !/^(?:[#>|<]|\*\*|[-*]\s|:::|!?\[)/.test(b) || /^\[[^\]]*\]\([^)]*\)\s+\p{L}/u.test(b)) ?? "";

const TIME_UNIT = /\d\s*(?:min(?:uten|utes)?|uur|uren|hours?|h)\b/i;

/** The small line on top of a page (in the older form a bold one): "Training 1 · Je eerste tabel · Les 2 van 3 · 15 min". */
export function contextOf(md: string): string {
  const line = headOf(md)
    .split("\n")
    .find((l) => /^\s*(?:\*\*[^*]+\*\*|<small>[^<]+<\/small>)\s*$/.test(l) && TIME_UNIT.test(l));
  return line ? plain(line) : "";
}

/** The small line with the day a page of assignments was tested: "<small>Laatst getest: 21 december 2026</small>". */
export const testedLine = (lang?: Lang): RegExp => new RegExp(`^(<small>\\s*(?:${(lang ? [lang] : (["nl", "en"] as const)).map((l) => SECTIONS[l].tested).join("|")})\\s*:\\s*)([^<(\\n]*?)(\\s*(?:\\([^<\\n]*)?</small>)`, "mi");

/** The line with time, level and date on top of one workshop or an overview: "Duur: 30 min · Niveau: start · ...". */
const metaLine = (md: string) => /^>\s*(.+)$/m.exec(headOf(md))?.[1] ?? "";

/** What the page says the reader does on it (in the older form after "**In deze les:**"), and what stands at the end ("**Verwacht resultaat:** ..."). */
export const introOf = (md: string, lang: Lang): string => labelled(headOf(md), IN_THIS[lang]) || firstParagraph(headOf(md));
export const goalOf = (md: string, lang: Lang): string => labelled(headOf(md), [SECTIONS[lang].expected]);

/** What a step says the reader sees now: after "Verwacht resultaat" (or the older "Controle"), to the end of the paragraph. */
export const expectedOf = (step: string, lang: Lang): string => {
  // an assignment may say it after a part as well: the last one closes it
  const last = step.lastIndexOf(`**${SECTIONS[lang].expected}:**`);
  return labelled(last < 0 ? step : step.slice(step.lastIndexOf("\n", last) + 1), [SECTIONS[lang].expected, SECTIONS[lang].check, SECTIONS[lang].done]);
};

/** One step of a page: a fold "Opdracht N · ..." (older: "Stap N · ..."), or in the oldest form a `## Stap N: ...` section. */
export interface Step {
  nr: number;
  /** how the page calls it: "Opdracht 2", "Stap 2" */
  label: string;
  /** what the reader does in it, without "Stap N" */
  title: string;
  body: string;
  /** false: a section with a heading (the older form) */
  folded: boolean;
  open: boolean;
  line: number;
  end: number;
}

const stepHeading = (lang: Lang) => new RegExp(`^${SECTIONS[lang].step}\\s+\\d+\\s*:`, "i");

/** Whether a page has its steps as headings: the form of before the steps folded. */
export const isHeaded = (md: string, lang: Lang): boolean => headings(md).some((h) => stepHeading(lang).test(h));

/** The steps of a page, in the order they stand. */
export function stepsOf(md: string, lang: Lang): Step[] {
  const S = SECTIONS[lang];
  if (isHeaded(md, lang)) {
    const lines = md.split("\n");
    return headings(md)
      .filter((h) => stepHeading(lang).test(h))
      .map((h) => {
        const at = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, "").trim() === h);
        const next = lines.findIndex((l, i) => i > at && /^##\s+/.test(l));
        const nr = Number(/\d+/.exec(h)![0]);
        return { nr, label: `${S.step} ${nr}`, title: h.replace(/^[^:]*:\s*/, ""), body: sectionText(md, h), folded: false, open: true, line: at + 1, end: next < 0 ? lines.length : next };
      });
  }
  const head = new RegExp(`^(${CARDS[lang].task}|${S.step})\\s+(\\d+)\\s*[·:.–-]\\s*(.*)$`, "i");
  return foldsOf(md)
    .filter((f) => f.depth === 0 && head.test(f.summary))
    .map((f) => {
      const m = head.exec(f.summary)!;
      return { nr: Number(m[2]), label: `${m[1]} ${m[2]}`, title: m[3].trim(), body: f.body, folded: true, open: f.open, line: f.line, end: f.end };
    });
}

/** Whether a page is one of assignments: not one of the two older forms, with a step per heading or "Stap N" in a fold. */
export const isCards = (md: string, lang: Lang): boolean => !isHeaded(md, lang) && !stepsOf(md, lang).some((s) => s.label.startsWith(SECTIONS[lang].step));

/** Whether the page of a series has its parts in a table and no row per lesson (the older form has the route of its lessons). */
export const hasRoute = (md: string, lang: Lang): boolean => new RegExp(`^\\|\\s*(?:${SECTIONS[lang].lesson}|Les|Lesson)\\s*\\|`, "mi").test(md);

/** An explanation behind a word: the info icon with the text in its title. */
const TIP = /<span title="[^"]*[^"\s][^"]*">\s*<img\b[^>]*\bsrc="icons\/info\.png"/;

/** Only visible structure of the sample is compared. The subject, wording and number of assignments may differ. */
export function lessonPattern(md: string, lang: Lang) {
  let fence = "";
  const visible = md.split("\n").map(line => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && !fence) fence = marker;
    else if (fence && marker?.startsWith(fence)) fence = "";
    return marker || fence ? "" : line;
  }).join("\n");
  return stepsOf(visible, lang).map(s => {
    const present: string[] = [];
    if (s.folded && !s.open) present.push("collapsed");
    if (TIP.test(s.body.replace(/`[^`]*`/g, ""))) present.push("tooltip");
    if (expectedOf(s.body, lang)) present.push("expected result");
    if (imagesOf(s.body).some(i => !i.ref.startsWith("icons/"))) present.push("image");
    if (foldsOf(s.body).some(f => /\b(?:antwoord|uitwerking|oplossing|answer|solution)\b/i.test(f.summary) && f.body.trim())) present.push("answer");
    return { label: s.label, present };
  });
}

type Pattern = ReturnType<typeof lessonPattern>;

/** A feature used on every assignment is checked on every assignment, an occasional one once per lesson. */
export function lessonGaps(reference: Pattern, lesson?: Pattern): string[] {
  if (!lesson) return ["page unavailable"];
  if (!lesson.length) return ["no assignments"];
  const gaps: string[] = [];
  for (const part of new Set(reference.flatMap(s => s.present))) {
    if (reference.every(s => s.present.includes(part))) {
      for (const s of lesson) if (!s.present.includes(part)) gaps.push(`${s.label}: ${part}`);
    } else if (!lesson.some(s => s.present.includes(part))) gaps.push(part);
  }
  return gaps;
}

/** A concept in a tooltip: "Een seed is een CSV-bestand ..." names it; one that only explains the line beside it does not. */
const NAMED: Record<Lang, RegExp> = { nl: /^(?:(?:een|de|het)\s+)?([\p{L}\p{N}_.()-]+(?:\s[\p{L}\p{N}-]+){0,2}?)\s+(?:is|zijn)\s+(?:een|de|het)\s/iu, en: /^(?:(?:an?|the)\s+)?([\p{L}\p{N}_.()-]+(?:\s[\p{L}\p{N}-]+){0,2}?)\s+(?:is|are)\s+(?:an?|the)\s/iu };

/** Whether publishing a lesson adds its row to the page of the series: not when that page has its parts in a table and no route. */
export const takesRow = (overview: string, lang: Lang): boolean => hasRoute(overview, lang) || !headings(overview).includes(CARDS[lang].learn);

const WHAT_IS: Record<Lang, RegExp> = { nl: /^\s*>\s*\*\*Wat (?:is|zijn)\s+(.+?)\?\*\*\s*(.*)$/i, en: /^\s*>\s*\*\*What (?:is|are)\s+(.+?)\?\*\*\s*(.*)$/i };

/**
 * The key concepts of a lesson with what each is and where the reader meets it: the table in "Begrippen" when the page
 * has one, else each concept explained where it is first needed: in a tooltip (`<span title="Een seed is ...">`), at
 * most as many as fit on a slide, or in the older form as a quote ("> **Wat is een seed?** ...").
 */
export function keyConceptsOf(md: string, lang: Lang): { name: string; what: string; where: string }[] {
  const rows = conceptsOf(md, lang);
  if (rows.length) return rows.map((c) => ({ name: plain(c[0]), what: plain(c[1]), where: plain(c[2] ?? "") }));
  const steps = stepsOf(md, lang);
  const lines = md.split("\n");
  const out: { name: string; what: string; where: string }[] = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const at = steps.find((s) => i + 1 >= s.line && i + 1 <= s.end)?.label ?? "";
    for (const tip of fence ? [] : l.matchAll(/<span title="([^"]+)">/g)) {
      const term = NAMED[lang].exec(plain(tip[1]))?.[1];
      if (term && !/^(?:dit|dat|this|that|it)$/i.test(term) && out.length < LIMITS.conceptsMax && !out.some((c) => c.name.toLowerCase() === term.toLowerCase())) out.push({ name: term[0].toUpperCase() + term.slice(1), what: firstSentence(plain(tip[1])), where: at });
    }
    const m = fence ? null : WHAT_IS[lang].exec(l);
    if (!m) return;
    const body = [m[2]];
    for (let j = i + 1; j < lines.length && /^\s*>/.test(lines[j]); j++) body.push(lines[j].replace(/^\s*>\s?/, ""));
    const name = plain(m[1]).replace(/^(?:een|de|het|a|an|the)\s+/i, "");
    if (name && !out.some((c) => c.name.toLowerCase() === name.toLowerCase()))
      out.push({ name: name[0].toUpperCase() + name.slice(1), what: firstSentence(plain(body.join(" "))), where: at });
  });
  return out;
}

/** A part of the page by its name: the `## ` section that starts with it, else the fold whose summary does. */
function partOf(md: string, name: string): string {
  const head = headings(md).find((h) => h.toLowerCase().startsWith(name.toLowerCase()));
  if (head) return sectionText(md, head);
  return foldsOf(md).find((f) => f.depth === 0 && f.summary.toLowerCase().startsWith(name.toLowerCase()))?.body ?? "";
}

/**
 * The extra exercise: the task, and its answer when that folds. In a page of the older form the section holds the task
 * and one fold (the answer); where the whole exercise folds, the answer is the fold inside it.
 */
export function extraOf(md: string, lang: Lang): { question: string; answer: string; folded: boolean } | undefined {
  const part = partOf(md, CARDS[lang].extra) || partOf(md, SECTIONS[lang].extra);
  if (!part.trim()) return undefined;
  const wrapper = foldsOf(part).find((f) => f.depth === 0 && foldsOf(f.body).length > 0);
  const scope = wrapper ? wrapper.body : part;
  const answer = foldsOf(scope)
    .filter((f) => f.depth === 0)
    .pop();
  const question = plain(withoutFolds(scope).replace(/^#{1,6}\s+.*$/gm, ""));
  return question || answer ? { question, answer: plain(answer?.body ?? ""), folded: !!answer } : undefined;
}

/** "Als het misgaat": the rows of its table, each with what the reader sees first. */
export const troubleOf = (md: string, lang: Lang): string[][] => tableRows(partOf(md, SECTIONS[lang].wrong)).filter((c) => c.length >= 2 && c[0]);

/**
 * The end result of a page as the text its numbers are in: the rows under "Resultaat" (the older form), else the
 * expected result on top. A recorded command proves each number (dpek workshop record).
 */
export function resultFacts(md: string, lang: Lang): string[] {
  const rows = sectionText(md, SECTIONS[lang].result)
    .split("\n")
    .filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*:?-/.test(l))
    .slice(1)
    .map((l) => l.trim().replace(/^\||\|$/g, "").split("|").slice(1).join(" "));
  if (rows.length) return rows;
  const goal = plain(goalOf(md, lang));
  return goal ? [goal] : [];
}

/** The Mermaid blocks of a page: `::: mermaid ... :::` (the wiki's form) and ```mermaid fences. */
function mermaidBlocks(md: string): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = [];
  const lines = md.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const colon = /^\s*:::\s*mermaid\s*$/i.test(lines[i]);
    const fence = /^\s*```\s*mermaid\s*$/i.test(lines[i]);
    if (!colon && !fence) continue;
    const start = i;
    const body: string[] = [];
    for (i++; i < lines.length && !(colon ? /^\s*:::\s*$/ : /^\s*```\s*$/).test(lines[i]); i++) body.push(lines[i]);
    out.push({ text: body.join("\n"), line: start + 1 });
  }
  return out;
}

const T = {
  nl: {
    title: (n: number, max: number) => `titel ${n} tekens, hooguit ${max}: kort hem in`,
    titleOk: "de titel zegt wat je bouwt",
    noTitle: (form: string) => `geen titel "${form}"`,
    meta: "de regel met duur, niveau en laatst getest staat onder de titel",
    noMeta: 'geen regel "> Duur: ... · Niveau: ... · Laatst getest: <datum>" onder de titel',
    order: "de secties staan in de vaste volgorde",
    missing: (x: string) => `sectie "${x}" ontbreekt`,
    wrongOrder: (x: string) => `sectie "${x}" staat niet op haar plek: volgorde Wat je bouwt, Wat je leert, Vooraf nodig, Begrippen, Stap 1..n, Resultaat, (Extra oefening), Als het misgaat, Opruimen, Verder`,
    steps: (n: number) => `${n} stap(pen)`,
    tooManySteps: (n: number, max: number) => `${n} stappen, hooguit ${max}: voeg stappen samen, of maak er een serie van (dpek workshop series)`,
    noSteps: 'geen stap: "## Stap 1: <wat er na deze stap staat>"',
    actions: (s: string, n: number, max: number) => `${s}: ${n} handelingen, hooguit ${max}: splits de stap`,
    noExpected: (s: string, l: string) => `${s}: geen "> **${l}:**" met wat de lezer nu ziet`,
    oldCheck: (n: number, l: string, c: string) => `${n} stap(pen) met "**${c}:**": het label is nu "> **${l}:**" (de oude vorm telt nog)`,
    placeholder: (x: string, line: number) => `regel ${line}: "${x}" is nog niet ingevuld`,
    words: (n: number) => `${n} woorden`,
    wordsOut: (n: number, a: number, b: number) => `${n} woorden; een les houdt het bij ${a} tot ${b}`,
    images: (n: number) => `${n} afbeelding(en), elk met alt-tekst en aanwezig`,
    imagesOut: (n: number, a: number, b: number) => `${n} afbeelding(en); ${a} tot ${b} is gangbaar: het eindresultaat, en wat de tekst alleen niet duidelijk maakt`,
    noAlt: (r: string) => `${r}: geen alt-tekst (zeg wat je ziet)`,
    longAlt: (r: string, n: number) => `${r}: alt-tekst ${n} tekens, hooguit 155`,
    altLead: (r: string) => `${r}: alt-tekst begint met "afbeelding van": zeg alleen wat je ziet`,
    missingImage: (r: string) => `${r} bestaat niet in images/`,
    notLocal: (r: string) => `${r}: een afbeelding staat in images/ van de workshop (publish zet haar op de wiki)`,
    heavy: (r: string, kb: number) => `${r}: ${kb} KB, liever onder 250 KB (bijsnijden, of 1000 px breed)`,
    tooHeavy: (r: string, mb: number) => `${r}: ${mb} MB, de wiki neemt hooguit 19 MB per bijlage`,
    svg: (r: string) => `${r}: de wiki toont geen SVG als bijlage: exporteer het diagram als PNG en bewaar de bron`,
    resultImage: 'onder "Resultaat" staat geen screenshot van het eindresultaat',
    wrongRows: (n: number) => `"Als het misgaat" heeft ${n} rijen, hooguit 5`,
    nextLinks: (n: number) => `"Verder" heeft ${n} links, hooguit 3`,
    personal: (x: string) => `"${x}" ziet eruit als een e-mailadres of id: zet er een neutrale naam voor in de plaats`,
    mermaidFlow: (line: number) => `regel ${line}: Mermaid "flowchart" toont de wiki niet: schrijf "graph TD" of "graph LR"`,
    mermaidArrow: (line: number) => `regel ${line}: Mermaid "---->" toont de wiki niet: schrijf "-->"`,
    mermaidOk: (n: number) => `${n} Mermaid-diagram(men) in de vorm die de wiki toont`,
    details: (line: number) => `regel ${line}: na </summary> hoort een lege regel, anders toont de wiki het antwoord niet goed`,
    detailsOk: (n: number) => `${n} inklapbaar antwoord, standaard dicht`,
    notRegistered: (r: string, id: string) => `${r} staat niet in het register: dpek workshop shot --id <slug> --shot ${id} --step "<de stap>"`,
    noReason: (id: string, st: string) => `screenshot ${id} staat op ${st} zonder reden: --reason "<waarom, en het beste echte alternatief>"`,
    unused: (id: string) => `screenshot ${id} is gemaakt maar staat niet in de pagina`,
    register: (c: string) => `register: ${c}`,
    route: "de routetabel met de lessen staat er",
    intro: 'geen zin "Op deze pagina ga je ..." onder de regel met duur en niveau',
    introOk: "de pagina zegt bovenaan wat je gaat doen",
    resultTable: 'onder "Resultaat" staan de gemeten waarden niet als tabel (een groene pipeline bewijst ze niet: meet ze)',
    detailsEnd: (line: number) => `regel ${line}: na </details> hoort een lege regel`,
    expectedLast: (s: string, l: string) => `${s}: na "> **${l}:**" staat nog iets; de stap eindigt met het verwachte resultaat`,
    noSize: (r: string) => `${r}: geen breedte; schrijf =480x (een uitsnede) of =800x (een heel scherm)`,
    noNext: 'een les die niet de laatste is, begint "Verder" met "In de volgende les gaan we aan de slag met ...: [NN · titel](pad)."',
    noToc: "de handleiding begint met [[_TOC_]]",
    noRouteDiagram: "de overzichtspagina heeft geen Mermaid-route (::: mermaid, graph LR)",
    blockedTag: (x: string, line: number) => `regel ${line}: <${x}> toont of draait de wiki niet (een iframe alleen in een ::: video-blok)`,
    hexColor: (line: number) => `regel ${line}: een kleur van alleen cijfers (#000000) wordt op de wiki een link naar een work item: schrijf \\#000000, een kleurnaam of rgb()`,
    origImage: (line: number) => `regel ${line}: <id>.orig.png is de opname zonder afdekking: verwijs naar images/<id>.png`,
    dpekForReader: (line: number) => `regel ${line}: een dpek-commando, maar de lezer heeft geen dpek: schrijf wat de lezer zelf doet (de portal, git, dbt, SQL)`,
    noOurs: 'geen "## Werkwijze" met een Mermaid-rij (van wat je aanpast tot wat de pipeline ervan maakt): de serie gaat over hoe jullie het gebruiken',
    concepts: (n: number) => `${n} kernbegrippen uitgelegd`,
    conceptsOut: (n: number, a: number, b: number) => `"Begrippen" heeft ${n} begrip(pen) in de tabel "| Begrip | Wat het is | In deze les |", het zijn er ${a} tot ${b}`,
    theoryLong: (n: number, max: number) => `"Begrippen" telt ${n} woorden, hooguit ${max}: de rest hoort in de handleiding`,
    solution: (n: number) => (n ? `de uitwerking staat klaar als download (${n} bestand(en))` : "de uitwerking staat als download op de wiki"),
    noSolutionFiles: "de pagina linkt naar solution.zip, maar solution/ in de werkmap is leeg: zet daar de bestanden zoals ze na de les zijn",
    noSolutionLink: 'solution/ heeft bestanden, maar de pagina linkt er niet naar: "[Download de uitwerking](solution.zip)" onder "Als het misgaat", met waar ze horen en welk commando je draait',
    noSolution: "geen uitwerking als download: wie niet klaar is, kan niet verder met de volgende les (bestanden in solution/, link naar solution.zip)",
    noRoute: 'geen routetabel "| Les | Duur | Je eindigt met |": publish vult hem per les',
    // a page whose steps fold
    olderForm: "de stappen staan als koppen (de vorm van vóór de inklapbare stappen): de pagina wordt gecontroleerd zoals toen; een nieuwe les heeft inklapbare stappen",
    titleLine: 'de wiki toont de paginanaam al als titel: laat de regel "# ..." weg',
    context: "de regel bovenaan zegt het deel, de les en de duur",
    metaTop: "de regel met duur, niveau en laatst getest staat bovenaan",
    foldsOk: (n: number) => `${n} inklapbare blok(ken) in de vorm die de wiki opent en sluit`,
    noContext: 'geen vette regel bovenaan met de duur ("**<serie of deel> · Les 2 van 3 · 15 min**"): de route en de planning lezen de duur daar',
    noMetaSoft: 'geen regel "> Duur: ... · Niveau: ... · Laatst getest: <datum>" bovenaan: de index leest ze daar',
    noIntro: 'geen regel "**In deze les:** ..." bovenaan: wat je doet, in één of twee zinnen',
    noGoal: 'geen regel "**Verwacht resultaat:** ..." bovenaan: wat er aan het eind staat, met de waarde of het aantal (de route leest het daar)',
    noPrevious: 'geen overgang vanaf de vorige les: "**Vorige les:** In [NN · titel](pad) ..." met wat je daar maakte en nu gebruikt',
    missingSoft: (x: string) => `sectie "## ${x}" ontbreekt`,
    orderSoft: (a: string, b: string) => `"${a}" hoort vóór de eerste stap, en "${b}" sluit de pagina af`,
    noFolds: 'de handelingen staan niet in inklapbare stappen: "<details open>" met "<summary><strong>Stap 1 · wat je doet</strong></summary>", elke volgende stap in "<details>"',
    noStepsFolded: 'geen stap: "<details open>" met "<summary><strong>Stap 1 · wat je doet</strong></summary>" en daarin genummerde handelingen',
    stepNumbers: (x: string) => `de stappen zijn genummerd ${x}: nummer ze vanaf 1, zonder gat`,
    firstOpen: 'alleen Stap 1 hoort open te staan ("<details open>"), de andere stappen dicht ("<details>")',
    noCaption: (n: number, x: string) => `${n} afbeelding(en) zonder bijschrift eronder ("<small><em>waar je op let</em></small>"): ${x}`,
    answerOpen: 'het antwoord van de extra oefening staat niet ingeklapt: "<details>" met "<summary><strong>Toon het antwoord</strong></summary>"',
    noNextLink: '"Verder" noemt het vervolg niet met een link: de volgende les ("In de volgende les gaan we aan de slag met ...: [NN · titel](pad)"), en bij de laatste les het overzicht',
    explained: (n: number) => `${n} begrip(pen) uitgelegd op de plek waar je ze nodig hebt`,
    unnamedFile: (f: string) => `solution/${f} wordt op de pagina niet genoemd: noem het bestand bij de stap die het gebruikt, met de inhoud als codeblok`,
    fencePlaceholder: (x: string, line: number) => `regel ${line}: het codeblok "${x}" is nog niet ingevuld`,
    wrongRowsMax: (n: number, max: number) => `"Als het misgaat" heeft ${n} rijen, hooguit ${max}`,
    noPack: 'geen oefenpakket als download: wie liever met bestanden werkt of niet klaar is, kan niet verder (bestanden in solution/, de link naar solution.zip onder "Vooraf nodig")',
    noPackLink: 'solution/ heeft bestanden, maar de pagina linkt er niet naar: "[Optioneel: download het oefenpakket](solution.zip)" onder "Vooraf nodig"',
    // a page of assignments
    emoji: (x: string, line: number) => `regel ${line}: "${x}" is een smiley: gebruik een icoon van de vorm (icons/<naam>.png) of alleen tekst`,
    noResultBar: (s: string) => `${s}: geen groene balk met "**Verwacht resultaat:**" (of "Controle:"): wat de lezer nu ziet`,
    noTip: (s: string) => `${s}: geen tooltip: geef elk moeilijk begrip bij het eerste gebruik een info-icoon met uitleg (<span title="Een ... is een ..."><img src="icons/info.png" .../></span>)`,
    emptyTip: (line: number) => `regel ${line}: een tooltip zonder uitleg: title="<wat het is, in één of twee zinnen>"`,
    foldForm: "de stappen heten Stap N (de vorm van vóór de opdrachten): de pagina wordt gecontroleerd zoals toen; een nieuwe les heeft opdrachten in een kader",
    tasks: (n: number) => `${n} opdracht(en)`,
    tooManyTasks: (n: number, max: number) => `${n} opdrachten, hooguit ${max}: voeg er samen, of maak er twee lessen van`,
    noTasks: 'geen opdracht: een kader met "<summary><strong>Opdracht 1 · wat je doet</strong></summary>" en daarin deelstappen "### 1.1 ..."',
    noTaskFolds: 'de handelingen staan niet in opdrachten: een kader met "<summary><strong>Opdracht 1 · wat je doet</strong></summary>" en daarin deelstappen "### 1.1 ..."',
    taskNumbers: (x: string) => `de opdrachten zijn genummerd ${x}: nummer ze vanaf 1, zonder gat`,
    allClosed: (x: string) => `${x} staat open: alle opdrachten staan dicht ("<details>")`,
    noSmall: 'geen kleine regel bovenaan met de duur ("<small><Training 1 · deel> · Les 2 van 3 · 15 min</small>"): de planning leest de duur daar',
    introCard: "de pagina begint met waar je vandaan komt en wat je gaat doen",
    noIntroCard: "geen inleiding onder de bovenste regel: waar de lezer vandaan komt en wat die nu doet, in twee of drie zinnen",
    noGoalCard: 'geen groene balk bovenaan met "**Verwacht resultaat:** ...": wat er aan het eind staat, met de waarde of het aantal',
    noPreviousCard: 'de inleiding of "Vooraf nodig" linkt niet naar de vorige les: "In [NN · titel](pad) maakte je ..."',
    noFrame: (s: string) => `${s}: staat niet in het kader (<div style="${BLOCKS.card}">) met de inspringing (<div style="${BLOCKS.body}">)`,
    noInTask: (s: string) => `${s}: begint niet met "In deze opdracht ..." (wat je maakt, in één zin)`,
    noParts: (s: string, n: number) => `${s}: geen deelstap "### ${n}.1 <wat je doet>"`,
    partNumber: (s: string, x: string) => `${s}: deelstap ${x} heeft het nummer van een andere opdracht`,
    notInBar: (s: string) => `${s}: "**Verwacht resultaat:**" staat niet in de groene balk (<div style="${BLOCKS.bar}">)`,
    otherStyle: (line: number) => `regel ${line}: een <div> met een eigen stijl: gebruik een van de blokken van de vorm (kader, inspringing, groene balk, routelabel, uitklapper)`,
    divs: (a: number, b: number) => `${a} keer <div> en ${b} keer </div>: de rest van de pagina valt in het verkeerde kader`,
    divBlank: (line: number) => `regel ${line}: na <div ...> hoort een lege regel, anders toont de wiki de Markdown erin als platte tekst`,
    divsOk: (n: number) => `${n} blok(ken) in de vaste opmaak`,
    unknownIcon: (x: string) => `icons/${x}.png bestaat niet: ${iconNames().join(", ")}`,
    iconsOk: (x: string) => `iconen: ${x}`,
    testedCard: "de dag van de laatste test staat onderaan",
    noTestedCard: 'geen regel "<small>Laatst getest: <datum></small>" onderaan: de index leest de dag daar',
    learnOk: "de tabel met de onderdelen en hun duur staat er",
    noLearn: 'geen "## Wat ga je leren?" met een tabel "| Onderdeel | Wat ga je doen? | Duur |"',
    noStart: "geen link naar de eerste les boven de eerste kop",
  },
  en: {
    title: (n: number, max: number) => `title ${n} characters, at most ${max}: shorten it`,
    titleOk: "the title says what you build",
    noTitle: (form: string) => `no title "${form}"`,
    meta: "the line with time, level and last tested is below the title",
    noMeta: 'no line "> Time: ... · Level: ... · Last tested: <date>" below the title',
    order: "the sections are in the fixed order",
    missing: (x: string) => `section "${x}" is missing`,
    wrongOrder: (x: string) => `section "${x}" is out of place: order What you build, What you learn, Before you start, Key concepts, Step 1..n, Result, (Extra exercise), If it goes wrong, Clean up, Next`,
    steps: (n: number) => `${n} step(s)`,
    tooManySteps: (n: number, max: number) => `${n} steps, at most ${max}: join steps, or make it a series (dpek workshop series)`,
    noSteps: 'no step: "## Step 1: <what stands after this step>"',
    actions: (s: string, n: number, max: number) => `${s}: ${n} actions, at most ${max}: split the step`,
    noExpected: (s: string, l: string) => `${s}: no "> **${l}:**" with what the reader sees now`,
    oldCheck: (n: number, l: string, c: string) => `${n} step(s) with "**${c}:**": the label is now "> **${l}:**" (the old form still counts)`,
    placeholder: (x: string, line: number) => `line ${line}: "${x}" is not filled in`,
    words: (n: number) => `${n} words`,
    wordsOut: (n: number, a: number, b: number) => `${n} words; a lesson keeps to ${a} to ${b}`,
    images: (n: number) => `${n} image(s), each with alt text and present`,
    imagesOut: (n: number, a: number, b: number) => `${n} image(s); ${a} to ${b} is usual: the end result, and what the text alone does not make clear`,
    noAlt: (r: string) => `${r}: no alt text (say what you see)`,
    longAlt: (r: string, n: number) => `${r}: alt text ${n} characters, at most 155`,
    altLead: (r: string) => `${r}: alt text starts with "image of": say only what you see`,
    missingImage: (r: string) => `${r} is not in images/`,
    notLocal: (r: string) => `${r}: an image goes in the workshop's images/ (publish puts it on the wiki)`,
    heavy: (r: string, kb: number) => `${r}: ${kb} KB, better below 250 KB (crop, or 1000 px wide)`,
    tooHeavy: (r: string, mb: number) => `${r}: ${mb} MB, the wiki takes at most 19 MB per attachment`,
    svg: (r: string) => `${r}: the wiki shows no SVG attachment: export the diagram as PNG and keep its source`,
    resultImage: 'no screenshot of the end result under "Result"',
    wrongRows: (n: number) => `"If it goes wrong" has ${n} rows, at most 5`,
    nextLinks: (n: number) => `"Next" has ${n} links, at most 3`,
    personal: (x: string) => `"${x}" looks like an e-mail address or an id: use a neutral name instead`,
    mermaidFlow: (line: number) => `line ${line}: the wiki does not show Mermaid "flowchart": write "graph TD" or "graph LR"`,
    mermaidArrow: (line: number) => `line ${line}: the wiki does not show Mermaid "---->": write "-->"`,
    mermaidOk: (n: number) => `${n} Mermaid diagram(s) in the form the wiki shows`,
    details: (line: number) => `line ${line}: an empty line belongs after </summary>, else the wiki shows the answer wrongly`,
    detailsOk: (n: number) => `${n} collapsible answer(s), closed by default`,
    notRegistered: (r: string, id: string) => `${r} is not in the register: dpek workshop shot --id <slug> --shot ${id} --step "<the step>"`,
    noReason: (id: string, st: string) => `screenshot ${id} is ${st} without a reason: --reason "<why, and the best real alternative>"`,
    unused: (id: string) => `screenshot ${id} is made but not in the page`,
    register: (c: string) => `register: ${c}`,
    route: "the route table of the lessons is there",
    intro: 'no sentence "On this page you ..." below the line with time and level',
    introOk: "the page says at the top what you are going to do",
    resultTable: 'the measured values under "Result" are not a table (a green pipeline does not prove them: measure them)',
    detailsEnd: (line: number) => `line ${line}: an empty line belongs after </details>`,
    expectedLast: (s: string, l: string) => `${s}: something follows "> **${l}:**"; the step ends with the expected result`,
    noSize: (r: string) => `${r}: no width; write =480x (a detail) or =800x (a whole screen)`,
    noNext: 'a lesson that is not the last starts "Next" with "In the next lesson we get to work on ...: [NN · title](path)."',
    noToc: "the guide starts with [[_TOC_]]",
    noRouteDiagram: "the overview page has no Mermaid route (::: mermaid, graph LR)",
    blockedTag: (x: string, line: number) => `line ${line}: the wiki does not show or run <${x}> (an iframe only inside a ::: video block)`,
    hexColor: (line: number) => `line ${line}: a colour of digits only (#000000) becomes a link to a work item on the wiki: write \\#000000, a colour name or rgb()`,
    origImage: (line: number) => `line ${line}: <id>.orig.png is the capture without covering: point at images/<id>.png`,
    dpekForReader: (line: number) => `line ${line}: a dpek command, but the reader has no dpek: write what the reader does (the portal, git, dbt, SQL)`,
    noOurs: 'no "## Way of working" with a Mermaid row (from what you change to what the pipeline makes of it): the series is about how the team uses it',
    concepts: (n: number) => `${n} key concepts explained`,
    conceptsOut: (n: number, a: number, b: number) => `"Key concepts" has ${n} concept(s) in the table "| Concept | What it is | In this lesson |", it takes ${a} to ${b}`,
    theoryLong: (n: number, max: number) => `"Key concepts" has ${n} words, at most ${max}: the rest belongs in the guide`,
    solution: (n: number) => (n ? `the solution is ready as a download (${n} file(s))` : "the solution is on the wiki as a download"),
    noSolutionFiles: "the page links to solution.zip, but solution/ in the work folder is empty: put the files there as they are after the lesson",
    noSolutionLink: 'solution/ has files, but the page does not link to them: "[Download the solution](solution.zip)" under "If it goes wrong", with where they go and which command to run',
    noSolution: "no solution to download: who is not done cannot go on with the next lesson (files in solution/, a link to solution.zip)",
    noRoute: 'no route table "| Lesson | Time | You end with |": publish fills it per lesson',
    // a page whose steps fold
    olderForm: "the steps are headings (the form of before the steps folded): the page is checked as it was then; a new lesson has steps that fold",
    titleLine: 'the wiki shows the page name as the title already: leave the line "# ..." out',
    context: "the line on top says the part, the lesson and the time",
    metaTop: "the line with time, level and last tested is on top",
    foldsOk: (n: number) => `${n} block(s) that fold, in the form the wiki opens and closes`,
    noContext: 'no bold line on top with the time ("**<series or part> · Lesson 2 of 3 · 15 min**"): the route and the schedule read the time there',
    noMetaSoft: 'no line "> Time: ... · Level: ... · Last tested: <date>" on top: the index reads them there',
    noIntro: 'no line "**In this lesson:** ..." on top: what you do, in one or two sentences',
    noGoal: 'no line "**Expected result:** ..." on top: what stands at the end, with the value or the count (the route reads it there)',
    noPrevious: 'no handover from the previous lesson: "**Previous lesson:** In [NN · title](path) ..." with what you made there and use now',
    missingSoft: (x: string) => `section "## ${x}" is missing`,
    orderSoft: (a: string, b: string) => `"${a}" belongs before the first step, and "${b}" closes the page`,
    noFolds: 'the actions are not in steps that fold: "<details open>" with "<summary><strong>Step 1 · what you do</strong></summary>", every next step in "<details>"',
    noStepsFolded: 'no step: "<details open>" with "<summary><strong>Step 1 · what you do</strong></summary>" and numbered actions in it',
    stepNumbers: (x: string) => `the steps are numbered ${x}: number them from 1, without a gap`,
    firstOpen: 'only Step 1 should be open ("<details open>"), the other steps closed ("<details>")',
    noCaption: (n: number, x: string) => `${n} image(s) without a caption below ("<small><em>what to look at</em></small>"): ${x}`,
    answerOpen: 'the answer of the extra exercise is not folded: "<details>" with "<summary><strong>Show the answer</strong></summary>"',
    noNextLink: '"Next" does not name what follows with a link: the next lesson ("In the next lesson we get to work on ...: [NN · title](path)"), and for the last lesson the overview',
    explained: (n: number) => `${n} concept(s) explained where you need them`,
    unnamedFile: (f: string) => `solution/${f} is not named on the page: name the file at the step that uses it, with its content as a code block`,
    fencePlaceholder: (x: string, line: number) => `line ${line}: the code block "${x}" is not filled in`,
    wrongRowsMax: (n: number, max: number) => `"If it goes wrong" has ${n} rows, at most ${max}`,
    noPack: 'no practice files to download: who prefers files or is not done cannot go on (files in solution/, the link to solution.zip under "Before you start")',
    noPackLink: 'solution/ has files, but the page does not link to them: "[Optional: download the practice files](solution.zip)" under "Before you start"',
    // a page of assignments
    emoji: (x: string, line: number) => `line ${line}: "${x}" is an emoji: use an icon of the form (icons/<name>.png) or only text`,
    noResultBar: (s: string) => `${s}: no green line with "**Expected result:**" (or "Check:"): what the reader sees now`,
    noTip: (s: string) => `${s}: no tooltip: give each difficult concept an info icon with its explanation where it is first used (<span title="A ... is a ..."><img src="icons/info.png" .../></span>)`,
    emptyTip: (line: number) => `line ${line}: a tooltip without an explanation: title="<what it is, in one or two sentences>"`,
    foldForm: "the steps are called Step N (the form of before the assignments): the page is checked as it was then; a new lesson has assignments in a frame",
    tasks: (n: number) => `${n} assignment(s)`,
    tooManyTasks: (n: number, max: number) => `${n} assignments, at most ${max}: join some, or make it two lessons`,
    noTasks: 'no assignment: a frame with "<summary><strong>Assignment 1 · what you do</strong></summary>" and in it the parts "### 1.1 ..."',
    noTaskFolds: 'the actions are not in assignments: a frame with "<summary><strong>Assignment 1 · what you do</strong></summary>" and in it the parts "### 1.1 ..."',
    taskNumbers: (x: string) => `the assignments are numbered ${x}: number them from 1, without a gap`,
    allClosed: (x: string) => `${x} is open: all assignments are closed ("<details>")`,
    noSmall: 'no small line on top with the time ("<small><Training 1 · part> · Lesson 2 of 3 · 15 min</small>"): the schedule reads the time there',
    introCard: "the page starts with where you come from and what you are going to do",
    noIntroCard: "no introduction below the line on top: where the reader comes from and what they do now, in two or three sentences",
    noGoalCard: 'no green line on top with "**Expected result:** ...": what stands at the end, with the value or the count',
    noPreviousCard: 'the introduction or "Before you start" does not link to the previous lesson: "In [NN · title](path) you made ..."',
    noFrame: (s: string) => `${s}: is not in the frame (<div style="${BLOCKS.card}">) with the indent (<div style="${BLOCKS.body}">)`,
    noInTask: (s: string) => `${s}: does not start with "In this assignment ..." (what you make, in one sentence)`,
    noParts: (s: string, n: number) => `${s}: no part "### ${n}.1 <what you do>"`,
    partNumber: (s: string, x: string) => `${s}: part ${x} has the number of another assignment`,
    notInBar: (s: string) => `${s}: "**Expected result:**" is not behind the green line (<div style="${BLOCKS.bar}">)`,
    otherStyle: (line: number) => `line ${line}: a <div> with a style of its own: use one of the blocks of the form (frame, indent, green line, route label, fold)`,
    divs: (a: number, b: number) => `${a} times <div> and ${b} times </div>: the rest of the page falls into the wrong frame`,
    divBlank: (line: number) => `line ${line}: an empty line belongs after <div ...>, else the wiki shows the Markdown in it as plain text`,
    divsOk: (n: number) => `${n} block(s) in the fixed layout`,
    unknownIcon: (x: string) => `icons/${x}.png does not exist: ${iconNames().join(", ")}`,
    iconsOk: (x: string) => `icons: ${x}`,
    testedCard: "the day of the last test is at the bottom",
    noTestedCard: 'no line "<small>Last tested: <date></small>" at the bottom: the index reads the day there',
    learnOk: "the table of the parts and their time is there",
    noLearn: 'no "## What will you learn?" with a table "| Part | What will you do? | Time |"',
    noStart: "no link to the first lesson above the first heading",
  },
};

/** The story line: what you do on this page, at the top; where the next lesson goes, under Verder. */
const INTRO: Record<Lang, RegExp> = { nl: /^Op deze pagina ga je\s+\S/m, en: /^On this page you\s+\S/m };
const NEXT_LESSON: Record<Lang, RegExp> = { nl: /In de volgende les gaan we aan de slag met/i, en: /In the next lesson we get to work on/i };

export interface CheckResult {
  lines: string[];
  /** ✗ lines: publish refuses while there is one */
  errors: number;
}

/**
 * Every check of the form of a page, one line each: ✓ holds, ✗ must be fixed before publishing, ! should be, i for
 * information. What is checked follows the kind of page: a single workshop and a lesson have the whole form, the
 * overview its route table, the guide only what every page has (filled in, images, diagrams, answers, the register).
 */
export function checkWorkshop(md: string, lang: Lang, folder: string, kind: Kind = "single", slug?: string, nr?: string): CheckResult {
  const t = T[lang];
  const S = SECTIONS[lang];
  const out: string[] = [];
  let errors = 0;
  const ok = (good: boolean, yes: string, no: string) => {
    out.push(good ? `  ✓ ${yes}` : `  ✗ ${no}`);
    if (!good) errors++;
  };
  const warn = (line: string) => out.push(`  ! ${line}`);
  const full = kind === "single" || kind === "lesson";
  // a page from before the steps folded has them as headings: it is checked as it was then, so it still passes
  const headed = full && isHeaded(md, lang);
  const folded = full && !headed;
  const cards = folded && isCards(md, lang);
  // the page of a series: with the route of its lessons (the older form), or with its parts in a table
  const parts = kind === "overview" && (headings(md).includes(CARDS[lang].learn) || !(hasRoute(md, lang) || headings(md).includes(S.ours) || metaLine(md)));
  const tested = new RegExp(`^>.*${S.tested}\\s*:\\s*\\S`, "mi");

  if (headed) {
    // the title, and the line below it
    out.push(`  i ${t.olderForm}`);
    const form = kind === "single" ? "# Workshop: <werkwoord + resultaat>" : "# NN · <werkwoord + resultaat>";
    const title = (kind === "single" ? /^#\s+Workshop:\s*(.+)$/m : /^#\s+\d{2}\s*·\s*(.+)$/m).exec(md)?.[1]?.trim();
    if (!title) ok(false, "", t.noTitle(form));
    else if ([...title].length > LIMITS.titleChars) warn(t.title([...title].length, LIMITS.titleChars));
    else ok(true, t.titleOk, "");
    ok(tested.test(md), t.meta, t.noMeta);
    ok(INTRO[lang].test(md), t.introOk, t.intro);
  }
  if (parts) {
    contextOf(md) ? out.push(`  ✓ ${t.context}`) : warn(t.noSmall);
    if (!/(?<!!)\[[^\]]+\]\([^)]+\)/.test(headOf(md))) warn(t.noStart);
    ok(tableRows(sectionText(md, CARDS[lang].learn)).length > 0, t.learnOk, t.noLearn);
    if (!headings(md).includes(CARDS[lang].need)) warn(t.missingSoft(CARDS[lang].need));
    ok(testedLine(lang).test(md), t.testedCard, t.noTestedCard);
  } else if (kind === "overview") ok(tested.test(md), /^#\s+\S/m.test(headOf(md)) ? t.meta : t.metaTop, t.noMeta);
  if (kind === "guide" && !/\[\[_TOC_\]\]/.test(md)) warn(t.noToc);
  if (kind === "overview" && !parts && !mermaidBlocks(md).length) warn(t.noRouteDiagram);
  if (kind === "overview" && !parts && !mermaidBlocks(sectionText(md, S.ours)).length) warn(t.noOurs);

  if (folded) {
    // the top: no title line, what this page is, where the reader comes from, what they do and end with
    const head = headOf(md);
    if (/^#\s+\S/m.test(head)) warn(t.titleLine);
    if (!cards) out.push(`  i ${t.foldForm}`);
    if (cards || kind === "lesson") contextOf(md) ? out.push(`  ✓ ${t.context}`) : warn(cards ? t.noSmall : t.noContext);
    else tested.test(head) ? out.push(`  ✓ ${t.metaTop}`) : warn(t.noMetaSoft);
    if (cards && kind === "single") testedLine(lang).test(md) ? out.push(`  ✓ ${t.testedCard}`) : warn(t.noTestedCard);
    introOf(md, lang) ? out.push(`  ✓ ${cards ? t.introCard : t.introOk}`) : warn(cards ? t.noIntroCard : t.noIntro);
    if (!goalOf(md, lang)) warn(cards ? t.noGoalCard : t.noGoal);
    // what stands above the first assignment
    const from = cards ? `${head}\n${sectionText(md, S.before).split(BLOCKS.card)[0]}` : head;
    const linked = /(?<!!)\[[^\]]+\]\([^)]+\)/.test(from.replace(new RegExp(SOLUTION_LINK, "g"), "]")) || new RegExp(`\\*\\*${esc(S.previous)}`, "i").test(head);
    if (kind === "lesson" && nr !== undefined && Number(nr) > 1 && !linked) warn(cards ? t.noPreviousCard : t.noPrevious);

    // the sections round the steps
    const lines = md.split("\n");
    const heads = headings(md);
    const lineOf = (h: string) => lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, "").trim() === h) + 1;
    // lesson 00 is the preparation itself
    if (!heads.includes(S.before) && nr !== "00") warn(t.missingSoft(S.before));
    if (!heads.includes(S.next)) warn(t.missingSoft(S.next));

    // the steps: folds, numbered from 1, the first one open, each with what the reader sees at its end
    const steps = stepsOf(md, lang);
    const numbered = (text: string) => {
      let fence = false;
      return text.split("\n").filter((l) => {
        if (/^\s*(```|~~~)/.test(l)) fence = !fence;
        return !fence && /^\s{0,3}\d+[.)]\s+/.test(l);
      }).length;
    };
    if (!steps.length) numbered(md) ? warn(t.noTaskFolds) : ok(false, "", t.noTasks);
    else if (cards) {
      out.push(`  ✓ ${t.tasks(steps.length)}`);
      if (steps.length > LIMITS.steps) warn(t.tooManyTasks(steps.length, LIMITS.steps));
      if (steps.some((s, i) => s.nr !== i + 1)) warn(t.taskNumbers(steps.map((s) => s.nr).join(", ")));
      const open = steps.filter((s) => s.open).map((s) => s.label);
      if (open.length) warn(t.allClosed(open.join(", ")));
      const before = heads.includes(S.before) ? lineOf(S.before) : 0;
      const next = heads.includes(S.next) ? lineOf(S.next) : Infinity;
      if (before > steps[0].line || next < steps[steps.length - 1].end) warn(t.orderSoft(S.before, S.next));
      for (const s of steps) {
        // the frame opens right above the fold, the indent right below its summary
        const above = lines.slice(0, s.line - 1).filter((l) => l.trim()).pop() ?? "";
        const inside = s.body.split("\n").filter((l) => l.trim());
        if (!above.includes(BLOCKS.card) || !(inside[0] ?? "").includes(BLOCKS.body)) warn(t.noFrame(s.label));
        const text = inside.filter((l) => !/^\s*<div\b[^>]*>\s*$/.test(l));
        if (!(text[0] ?? "").trim().startsWith(CARDS[lang].inTask)) warn(t.noInTask(s.label));
        const heading = [...s.body.replace(/```[\s\S]*?```/g, "").matchAll(/^###\s+(\d+)\.(\d+)\b/gm)];
        if (!heading.length) warn(t.noParts(s.label, s.nr));
        const other = heading.find((m) => Number(m[1]) !== s.nr);
        if (other) warn(t.partNumber(s.label, `${other[1]}.${other[2]}`));
        for (const part of s.body.split(/^(?=###\s)/m)) {
          const actions = numbered(part);
          if (actions > LIMITS.actionsPerStep) warn(t.actions(/^###\s+(\d+\.\d+)/.exec(part)?.[1] ?? s.label, actions, LIMITS.actionsPerStep));
        }
        if (!expectedOf(s.body, lang) && !new RegExp(`^\\s*${S.check}\\b[^\\n]*:`, "m").test(s.body)) warn(t.noResultBar(s.label));
        if (!TIP.test(s.body)) warn(t.noTip(s.label));
        for (const im of imagesOf(s.body)) if (/^images\//.test(im.ref) && !im.size.trim()) warn(t.noSize(im.ref));
      }
    } else {
      out.push(`  ✓ ${t.steps(steps.length)}`);
      if (steps.length > LIMITS.steps) warn(t.tooManySteps(steps.length, LIMITS.steps));
      if (steps.some((s, i) => s.nr !== i + 1)) warn(t.stepNumbers(steps.map((s) => s.nr).join(", ")));
      if (!steps[0].open || steps.slice(1).some((s) => s.open)) warn(t.firstOpen);
      const before = heads.includes(S.before) ? lineOf(S.before) : 0;
      const next = heads.includes(S.next) ? lineOf(S.next) : Infinity;
      if (before > steps[0].line || next < steps[steps.length - 1].end) warn(t.orderSoft(S.before, S.next));
      for (const s of steps) {
        const label = `${S.step} ${s.nr}`;
        const actions = numbered(s.body);
        if (actions > LIMITS.actionsPerStep) warn(t.actions(label, actions, LIMITS.actionsPerStep));
        if (!expectedOf(s.body, lang)) warn(t.noExpected(label, S.expected));
        for (const im of imagesOf(s.body)) if (/^images\//.test(im.ref) && !im.size.trim()) warn(t.noSize(im.ref));
      }
    }

    // an image says what to look at: its caption on the line below it
    const bare = imagesOf(md)
      .filter((im) => !/^\s*<small\b/i.test(lines.slice(im.line).find((l) => l.trim()) ?? ""))
      .map((im) => im.ref.split("/").pop()!);
    if (bare.length) warn(t.noCaption(bare.length, `${bare.slice(0, 4).join(", ")}${bare.length > 4 ? ", ..." : ""}`));

    const concepts = keyConceptsOf(md, lang).length;
    if (concepts) out.push(`  i ${t.explained(concepts)}`);
    if (extraOf(md, lang)?.folded === false) warn(t.answerOpen);
  }

  if (headed) {
    // the sections, in order; the steps between Vooraf nodig and Resultaat; an extra exercise after Resultaat
    const heads = headings(md);
    const isStep = (h: string) => new RegExp(`^${S.step}\\s+\\d+\\s*:`, "i").test(h);
    const steps = heads.filter(isStep);
    const fixed = [S.build, S.learn, S.before, S.theory, S.result, S.wrong, S.clean, S.next];
    const missing = fixed.filter((x) => !heads.includes(x));
    for (const m of missing) ok(false, "", t.missing(m));
    if (!steps.length) ok(false, "", t.noSteps);
    const order = heads.filter((h) => fixed.includes(h) || isStep(h)).map((h) => (isStep(h) ? S.step : h));
    const want = [S.build, S.learn, S.before, S.theory, S.step, S.result, S.wrong, S.clean, S.next];
    const seq = order.filter((h, i) => i === 0 || !(h === S.step && order[i - 1] === S.step));
    const misplaced = seq.find((h, i) => want.indexOf(h) < want.indexOf(seq[i - 1] ?? S.build));
    if (!missing.length && steps.length) ok(!misplaced, t.order, t.wrongOrder(misplaced ?? ""));
    if (steps.length) {
      if (steps.length > LIMITS.steps) ok(false, "", t.tooManySteps(steps.length, LIMITS.steps));
      else ok(true, t.steps(steps.length), "");
    }
    let old = 0;
    for (const s of steps) {
      const body = sectionText(md, s);
      const actions = body.split("\n").filter((l) => /^\s{0,3}\d+[.)]\s+/.test(l)).length;
      if (actions > LIMITS.actionsPerStep) warn(t.actions(s, actions, LIMITS.actionsPerStep));
      const expected = new RegExp(`\\*\\*${S.expected}\\s*:\\*\\*`, "i").test(body);
      const legacy = new RegExp(`\\*\\*${S.check}\\s*:\\*\\*`, "i").test(body);
      if (!expected && legacy) old++;
      if (!expected && !legacy) ok(false, "", t.noExpected(s, S.expected));
      // the expected result closes the step: after its quote only blank lines
      const rest = body.split("\n");
      const at = rest.findIndex((l) => new RegExp(`\\*\\*${S.expected}\\s*:\\*\\*`, "i").test(l));
      if (at >= 0 && rest.slice(at + 1).some((l) => l.trim() && !/^\s*>/.test(l))) warn(t.expectedLast(s, S.expected));
      for (const im of imagesOf(body)) if (/^images\//.test(im.ref) && !im.size.trim()) warn(t.noSize(im.ref));
    }
    if (heads.includes(S.theory)) {
      const n = conceptsOf(md, lang).length;
      const long = words(sectionText(md, S.theory));
      ok(n >= LIMITS.conceptsMin && n <= LIMITS.conceptsMax, t.concepts(n), t.conceptsOut(n, LIMITS.conceptsMin, LIMITS.conceptsMax));
      if (long > LIMITS.theoryWords) warn(t.theoryLong(long, LIMITS.theoryWords));
    }
    if (old) out.push(`  i ${t.oldCheck(old, S.expected, S.check)}`);
  }
  if (kind === "overview" && !parts) ok(hasRoute(md, lang), t.route, t.noRoute);

  // what is still the template's
  let fence = false;
  let video = false;
  md.split("\n").forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    // what is in a code block is the reader's own text; only the language of the block is the template's
    const language = /^\s*(?:```|~~~)\s*(<[^<>\n]{2,}>)/.exec(l)?.[1];
    if (language) ok(false, "", t.fencePlaceholder(language, i + 1));
    if (fence) return;
    if (/^\s*:::\s*video\s*$/i.test(l)) video = true;
    else if (video && /^\s*:::\s*$/.test(l)) video = false;
    const tags = [...l.replace(/`[^`]*`/g, "").matchAll(/<[^<>\n]{2,}>/g)].map((m) => m[0]);
    const blocked = tags.find((x) => BLOCKED_TAG.test(x) && !(video && /^<\/?iframe\b/i.test(x)));
    if (blocked) ok(false, "", t.blockedTag(blocked.replace(/^<\/?([A-Za-z]+).*$/s, "$1").toLowerCase(), i + 1));
    // a placeholder of the template ("<wat je ziet>"); an html tag (<br>, <span style=...>) is not one
    const p = tags.find((x) => !HTML_TAG.test(x) && !BLOCKED_TAG.test(x));
    if (p) ok(false, "", t.placeholder(p, i + 1));
    // a colour of digits only (#000000) becomes a link to a work item on the wiki
    if (/(?:color\s*[:=]\s*["']?)#\d{3,6}\b/i.test(l)) warn(t.hexColor(i + 1));
    if (/\.orig\.png\b/.test(l)) ok(false, "", t.origImage(i + 1));
  });

  // the HTML blocks: they open and close, Markdown in them renders, and their style is the form's
  const plainLines = md.replace(/^\s*(```|~~~)[\s\S]*?^\s*\1.*$/gm, (x) => x.replace(/[^\n]/g, "")).replace(/`[^`\n]*`/g, "").split("\n");
  const opens = plainLines.join("\n").match(/<div\b/gi)?.length ?? 0;
  const closes = plainLines.join("\n").match(/<\/div>/gi)?.length ?? 0;
  if (opens !== closes) ok(false, "", t.divs(opens, closes));
  let blocksOk = opens === closes;
  const styles: string[] = Object.values(BLOCKS);
  plainLines.forEach((l, i) => {
    if (/^\s*<div\b[^>]*>\s*$/i.test(l) && (plainLines[i + 1] ?? "").trim()) (ok(false, "", t.divBlank(i + 1)), (blocksOk = false));
    for (const m of l.matchAll(/<div\b([^>]*)>/gi)) if (!styles.includes(/\bstyle="([^"]*)"/i.exec(m[1])?.[1] ?? "")) (warn(t.otherStyle(i + 1)), (blocksOk = false));
  });
  if (cards && goalOf(md, lang)) {
    const inBar = (text: string) => new RegExp(`<div style="${esc(BLOCKS.bar)}">(?:(?!</div>)[\\s\\S])*\\*\\*${S.expected}:\\*\\*`).test(text);
    if (!inBar(headOf(md))) warn(t.noGoalCard);
    for (const s of stepsOf(md, lang)) if (expectedOf(s.body, lang) && !inBar(s.body)) warn(t.notInBar(s.label));
  }
  if (opens && blocksOk) out.push(`  ✓ ${t.divsOk(opens)}`);
  // icons are the form's own drawings, never emoji; a page in an older form is left as it is
  if (cards || parts || kind === "extras")
    plainLines.forEach((l, i) => {
      const emoji = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/u.exec(l)?.[0];
      if (emoji) ok(false, "", t.emoji(emoji, i + 1));
    });
  plainLines.forEach((l, i) => {
    if (/<span title="\s*"/.test(l)) ok(false, "", t.emptyTip(i + 1));
  });
  const icons = iconsIn(md);
  const drawn = icons.length ? iconNames() : [];
  for (const x of icons) if (!drawn.includes(x)) ok(false, "", t.unknownIcon(x));
  if (icons.length) out.push(`  i ${t.iconsOk(icons.join(", "))}`);

  // the wiki's own forms: Mermaid it renders, answers that open
  const diagrams = mermaidBlocks(md);
  let mermaidBad = 0;
  for (const d of diagrams) {
    if (/^\s*flowchart\b/m.test(d.text)) (ok(false, "", t.mermaidFlow(d.line)), mermaidBad++);
    if (/-{4,}>/.test(d.text)) (ok(false, "", t.mermaidArrow(d.line)), mermaidBad++);
  }
  if (diagrams.length && !mermaidBad) out.push(`  ✓ ${t.mermaidOk(diagrams.length)}`);
  const lines = md.split("\n");
  let answers = 0;
  lines.forEach((l, i) => {
    if (!/<\/summary>\s*$/i.test(l)) return;
    answers++;
    if ((lines[i + 1] ?? "").trim() !== "") ok(false, "", t.details(i + 1));
  });
  lines.forEach((l, i) => {
    if (/<\/details>\s*$/i.test(l) && i + 1 < lines.length && lines[i + 1].trim() !== "") ok(false, "", t.detailsEnd(i + 1));
  });
  if (answers && !out.some((l) => l.includes("</summary>"))) out.push(`  ✓ ${folded ? t.foldsOk(answers) : t.detailsOk(answers)}`);

  // length: a page whose steps fold holds more, the reader has one step open at a time
  if (full) {
    const n = words(md);
    const [least, most] = folded ? [LIMITS.foldedWordsMin, cards ? LIMITS.cardWordsMax : LIMITS.foldedWordsMax] : [LIMITS.wordsMin, LIMITS.wordsMax];
    if (n < least || n > most) warn(t.wordsOut(n, least, most));
    else out.push(`  ✓ ${t.words(n)}`);
  }

  // images: local, present, light, with alt text, each in the register
  const imgs = imagesOf(md);
  const register = readRegister(folder);
  const known = new Set(register.map((s) => s.shot));
  let imagesOk = true;
  for (const im of imgs) {
    const name = im.ref;
    if (/^\/\.attachments\//.test(name)) {
      // a page pulled from the wiki: its images are placed already; the register still names them
      const id = shotIdOf(name, slug);
      if (register.length && !known.has(id)) warn(t.notRegistered(name, id));
      continue;
    }
    if (!/^images\/[^/]+$/.test(name)) {
      ok(false, "", t.notLocal(name));
      continue;
    }
    if (/\.svg$/i.test(name)) ok(false, "", t.svg(name));
    const file = join(folder, name);
    if (!existsSync(file)) {
      ok(false, "", t.missingImage(name));
      imagesOk = false;
      continue;
    }
    const size = statSync(file).size;
    if (size > LIMITS.imageHardMb * 1024 * 1024) ok(false, "", t.tooHeavy(name, Math.round(size / 1024 / 1024)));
    else if (size > LIMITS.imageKb * 1024) warn(t.heavy(name, Math.round(size / 1024)));
    if (!im.alt.trim() || /^</.test(im.alt)) {
      ok(false, "", t.noAlt(name));
      imagesOk = false;
    } else if ([...im.alt].length > LIMITS.alt) warn(t.longAlt(name, [...im.alt].length));
    else if (/^(afbeelding|screenshot|image|picture)\s+(van|of)\b/i.test(im.alt)) warn(t.altLead(name));
    const id = shotIdOf(name);
    if (!known.has(id)) ok(false, "", t.notRegistered(name, id));
  }
  if (full) {
    const [least, most] = folded ? [LIMITS.foldedImagesMin, cards ? LIMITS.cardImagesMax : LIMITS.foldedImagesMax] : [LIMITS.imagesMin, LIMITS.imagesMax];
    if (imgs.length < least || imgs.length > most) out.push(`  i ${t.imagesOut(imgs.length, least, most)}`);
    else if (imagesOk) out.push(`  ✓ ${t.images(imgs.length)}`);
  }
  if (headed) {
    if (headings(md).includes(S.result) && !imagesOf(sectionText(md, S.result)).length) ok(false, "", t.resultImage);
    if (headings(md).includes(S.result) && !/^\s*\|.*\|\s*$/m.test(sectionText(md, S.result))) ok(false, "", t.resultTable);
  }

  // the register: a screenshot left out says why; one that is made belongs in the page
  const inPage = new Set(imgs.map((i) => shotIdOf(i.ref, slug)));
  for (const s of register) {
    const now = statusOf(folder, s);
    if (NEEDS_REASON.includes(now) && !s.reason) ok(false, "", t.noReason(s.shot, now));
    if (now === "gemaakt" && !inPage.has(s.shot)) warn(t.unused(s.shot));
  }
  if (register.length) {
    const { counts } = registerView(folder);
    out.push(`  i ${t.register(STATUSES.filter((st) => counts[st]).map((st) => `${counts[st]} ${st}`).join(", "))}`);
  }

  if (headed) {
    // the short sections stay short
    const rows = sectionText(md, S.wrong)
      .split("\n")
      .filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*-/.test(l));
    if (rows.length - 1 > LIMITS.wrongRows) warn(t.wrongRows(rows.length - 1));
    const links = (sectionText(md, S.next).match(/\]\(/g) ?? []).length;
    if (links > LIMITS.nextLinks) warn(t.nextLinks(links));
    if (kind === "lesson" && !NEXT_LESSON[lang].test(sectionText(md, S.next))) warn(t.noNext);
  }
  if (folded) {
    // the short parts stay short, and a lesson hands the reader on
    const rows = troubleOf(md, lang).length;
    if (rows > LIMITS.foldedWrongRows) warn(t.wrongRowsMax(rows, LIMITS.foldedWrongRows));
    const links = (sectionText(md, S.next).match(/(?<!!)\[[^\]]*\]\(/g) ?? []).length;
    if (links > LIMITS.nextLinks) warn(t.nextLinks(links));
    if (kind === "lesson" && headings(md).includes(S.next) && !links) warn(t.noNextLink);
  }

  // the reader has no dpek: every command on the page is one the reader has (git, dbt, SQL, the portal)
  md.split("\n").forEach((l, i) => {
    if (/(^|[\s`$>(])dpek\s+[a-z]/i.test(l)) ok(false, "", t.dpekForReader(i + 1));
  });

  // the solution: the link and the files go together
  const linked = SOLUTION_LINK.exec(md)?.[1];
  let files: string[] = [];
  try {
    files = solutionFiles(folder);
  } catch (e) {
    ok(false, "", (e as Error).message);
  }
  if (linked === "solution.zip" && !files.length) ok(false, "", t.noSolutionFiles);
  else if (files.length && !linked) ok(false, "", folded ? t.noPackLink : t.noSolutionLink);
  else if (linked) out.push(`  ✓ ${t.solution(files.length)}`);
  // a page of assignments may use the package of its training, or have none: all code is on the page
  else if (kind === "lesson" && !cards) warn(folded ? t.noPack : t.noSolution);
  // what is in the download is on the page too: the reader can copy every file from the step that uses it
  if (folded) for (const f of files) if (!md.includes(f.split("/").pop()!)) warn(t.unnamedFile(f));
  const leak = files.find((f) => /[\w.+-]+@[\w-]+\.[\w.-]+/.test(readFileSync(join(folder, "solution", f), "latin1")));
  if (leak) warn(t.personal(`solution/${leak}`));

  // nothing personal: an e-mail address or a GUID (a workspace or tenant id) in the text
  const personal = /[\w.+-]+@(?!example\.(?:com|org|net)\b)[\w-]+\.[\w.-]+|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.exec(md.replace(/```[\s\S]*?```/g, ""));
  if (personal) warn(t.personal(personal[0]));
  return { lines: out, errors };
}

// ---- the solution of a lesson ---------------------------------------------------------------------------------------------

/** The download of the solution on a page: `solution.zip` in the work folder, or the attachment it became. */
export const SOLUTION_LINK = /\]\((solution\.zip|\/\.attachments\/ws-[a-z0-9-]+-solution-[0-9a-f]{8}\.zip)\)/;

/** The files of a lesson's solution (solution/ in its work folder), relative and sorted; a file with a sign-in is refused. */
export function solutionFiles(folder: string): string[] {
  const root = join(folder, "solution");
  if (!existsSync(root)) return [];
  const files = (readdirSync(root, { recursive: true }) as string[]).map((f) => f.replace(/\\/g, "/")).filter((f) => statSync(join(root, f)).isFile()).sort();
  const secret = files.find((f) => /(^|\/)(profiles\.ya?ml|\.env[^/]*|[^/]*\.(pem|pfx|key))$/i.test(f));
  if (secret) throw new DpekError(`solution/${secret} holds a sign-in: leave it out, every reader has their own`);
  return files;
}

/** The name of the solution on the wiki: it changes with the files, so nobody downloads an old one. */
export function solutionName(slug: string, folder: string, files: string[]): string {
  const h = createHash("sha256");
  for (const f of files) h.update(f).update("\0").update(readFileSync(join(folder, "solution", f))).update("\0");
  return `ws-${slug}-solution-${h.digest("hex").slice(0, 8)}.zip`;
}

// ---- publishing ---------------------------------------------------------------------------------------------------------

/** The name an image gets in the wiki's .attachments: the workshop's slug first, so two workshops never share one. */
export const attachmentName = (slug: string, ref: string) => `ws-${slug}-${ref.replace(/^images\//, "").replace(/[^A-Za-z0-9._-]+/g, "-")}`;

/** The page with each local image pointed at its uploaded attachment, its size kept; refs without an upload stay. */
export function withAttachments(md: string, uploaded: Map<string, string>): string {
  return md.replace(new RegExp(IMAGE.source, "g"), (all, alt: string, ref: string, size: string) => {
    if (!uploaded.has(ref)) return all;
    const title = /(\s+"[^"]*")\)$/.exec(all)?.[1] ?? "";
    return `![${alt}](${uploaded.get(ref)!.replace(/ /g, "%20")}${size}${title})`;
  });
}

/** The text as dpek compares it: line ends and the end of the text do not count. */
export const hashOf = (text: string) => createHash("sha256").update(text.replace(/\r\n/g, "\n").replace(/\s+$/, "")).digest("hex");

const INDEX_HEAD: Record<Lang, string> = {
  nl: "# Workshops\n\nHands-on workshops van het team: elk bouwt één ding in een eigen Fabric-workspace, stap voor stap, met een controle na elke stap.\n\n| Workshop | Duur | Niveau | Laatst getest |\n| --- | --- | --- | --- |\n",
  en: "# Workshops\n\nThe team's hands-on workshops: each builds one thing in a Fabric workspace of its own, step by step, with a check after each step.\n\n| Workshop | Time | Level | Last tested |\n| --- | --- | --- | --- |\n",
};

/** A new index page: a short intro and the table, without rows. */
export const newIndex = (lang: Lang): string => INDEX_HEAD[lang];

/**
 * "Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026" -> its three values. A lesson has no such line: its time
 * is in the bold line on top ("... · Les 2 van 3 · 15 min"), its level and date are those of its series.
 */
export function metaOf(md: string): { time: string; level: string; tested: string } {
  const line = metaLine(md);
  const part = (re: RegExp) => re.exec(line)?.[1]?.trim() ?? "";
  const top = contextOf(md)
    .split("·")
    .map((x) => x.trim())
    .find((x) => TIME_UNIT.test(x));
  const level = contextOf(md).split("·")[0].trim();
  return {
    time: part(/(?:Duur|Time)\s*:\s*([^·|]+)/i) || (top ?? ""),
    level: part(/(?:Niveau|Level)\s*:\s*([^·|]+)/i) || (/^(?:beginner|start|gevorderd|expert|advanced)$/i.test(level) ? level : ""),
    tested: part(/(?:Laatst getest|Last tested)\s*:\s*([^·|]+)/i) || (testedLine().exec(md)?.[2].trim() ?? ""),
  };
}

/**
 * What the reader ends with, for the route table of a series: the first sentence of the expected result on top of the
 * page, else of the last step; in a page of the older form the first sentence of "Wat je bouwt".
 */
export function endsWith(md: string, lang: Lang): string {
  const built = sectionText(md, SECTIONS[lang].build)
    .split("\n")
    .filter((l) => l.trim() && !/^\s*!\[/.test(l))
    .join(" ")
    .trim();
  const steps = stepsOf(md, lang);
  const body = built || plain(goalOf(md, lang)) || plain(expectedOf(steps[steps.length - 1]?.body ?? "", lang));
  const first = firstSentence(body);
  return first.length > 160 ? `${first.slice(0, 157)}...` : first;
}

const escCell = (x: string) => x.replace(/\|/g, "\\|");
const cellsOf = (row: string) => row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());

/**
 * A table with a row of this page: added at the end of the table, or replaced when its link is there. Cells the author
 * wrote beyond the ones given here stay ("Dit gebruik je daarna" of a route). A series in parts has a table per part:
 * a new row goes into the last one. A page without the table gets `head` (or the index head); the text around it stays
 * as written.
 */
function withRow(text: string | undefined, head: string, page: string, cells: string[]): string {
  const link = `](${page.replace(/ /g, "%20")})`;
  const mine = cells.map(escCell);
  const rowOf = (all: string[]) => `| ${all.join(" | ")} |`;
  const base = text?.trim() ? text.replace(/\s+$/, "") + "\n" : head;
  const lines = base.split("\n");
  const at = lines.findIndex((l) => /^\s*\|/.test(l) && l.includes(link));
  if (at >= 0) {
    lines[at] = rowOf([...mine, ...cellsOf(lines[at]).slice(mine.length)]);
    return lines.join("\n");
  }
  // the table with this head: a page may have another one above it (the overview's "Werkwijze")
  const first = /^\s*\|\s*([^|]+?)\s*\|/m.exec(head.split("\n").find((l) => /^\s*\|/.test(l)) ?? "")?.[1] ?? "";
  let own = -1;
  lines.forEach((l, i) => {
    if (l.trim().toLowerCase().startsWith(`| ${first.toLowerCase()} |`) && /^\s*\|\s*:?-{3,}/.test(lines[i + 1] ?? "")) own = i;
  });
  if (own < 0) {
    const table = head.split("\n").filter((l) => /^\s*\|/.test(l)).join("\n");
    return `${base.replace(/\s+$/, "")}\n\n${table}\n${rowOf(mine)}\n`;
  }
  let end = own + 2;
  while (end < lines.length && /^\s*\|/.test(lines[end])) end++;
  // a column the author fills in ("Dit gebruik je daarna") starts empty
  const more = Math.max(0, cellsOf(lines[own]).length - mine.length);
  lines.splice(end, 0, rowOf([...mine, ...Array.from({ length: more }, () => "-")]));
  return lines.join("\n");
}

/** The index page /Workshops with the row of one workshop or series. */
export function withIndexRow(index: string | undefined, lang: Lang, page: string, title: string, meta: { time: string; level: string; tested: string }): string {
  return withRow(index, INDEX_HEAD[lang], page, [`[${title}](${page.replace(/ /g, "%20")})`, meta.time || "-", meta.level || "-", meta.tested || "-"]);
}

/** The overview page of a series with the row of one lesson in its route table. */
export function withRouteRow(overview: string, lang: Lang, page: string, label: string, time: string, ends: string): string {
  const S = SECTIONS[lang];
  const head = `| ${S.lesson} | ${lang === "en" ? "Time" : "Duur"} | ${S.route} |\n| --- | --- | --- |\n`;
  return withRow(overview, head, page, [`[${label}](${page.replace(/ /g, "%20")})`, time || "-", ends || "-"]);
}

// ---- Fabric -------------------------------------------------------------------------------------------------------------

/**
 * The portal page of an item, for a screenshot. Only the notebook form is used by dpek elsewhere; the others follow the
 * same pattern and are marked unverified, with the workspace list as the page that always works.
 */
const ITEM_PATHS: Record<string, { path: string; verified: boolean }> = {
  Notebook: { path: "synapsenotebooks", verified: true },
  Lakehouse: { path: "lakehouses", verified: false },
  DataPipeline: { path: "pipelines", verified: false },
  Warehouse: { path: "datawarehouses", verified: false },
  SemanticModel: { path: "datasets", verified: false },
  Report: { path: "reports", verified: false },
};

export function portalUrl(workspaceId: string, item?: { id: string; type: string }): { url: string; verified: boolean } {
  const list = `https://app.fabric.microsoft.com/groups/${workspaceId}/list?experience=data-engineering`;
  const p = item && ITEM_PATHS[item.type];
  return p ? { url: `https://app.fabric.microsoft.com/groups/${workspaceId}/${p.path}/${item.id}?experience=data-engineering`, verified: p.verified } : { url: list, verified: true };
}

/** The items of this workshop: their name starts with its prefix (case does not matter). */
export const ofWorkshop = <T extends { displayName: string }>(items: T[], prefix: string): T[] => items.filter((i) => i.displayName.toLowerCase().startsWith(prefix.toLowerCase()));
