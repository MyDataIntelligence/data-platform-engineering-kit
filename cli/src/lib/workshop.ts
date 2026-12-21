// A workshop for the team's wiki (dpek workshop, docs/workshop.md): a hands-on tutorial in one fixed form, with
// screenshots of what the agent built in Fabric and the measured result. A short one is one page; a bigger one is a
// series: an overview page with the route, lessons 01..n below it and, when it helps, a guide. This file holds what has
// no side effects: the templates, the work folders, the register of screenshots, the check of the form, the images and
// their wiki names, the index and route rows, and the portal links.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configHome } from "./configHome.js";
import { DpekError } from "./errors.js";
import { packRoot } from "./pack.js";

export type Lang = "nl" | "en";
/** single: one page; lesson: a page of a series; overview: the series page with the route; guide: its handleiding. */
export type Kind = "single" | "lesson" | "overview" | "guide";

/** The labels and sections of the form, per language; "step" stands for one or more "Stap N: ..." sections. */
export const SECTIONS: Record<
  Lang,
  { build: string; learn: string; before: string; theory: string; step: string; expected: string; check: string; caution: string; result: string; extra: string; wrong: string; clean: string; next: string; tested: string; lesson: string; guide: string; route: string; ours: string }
> = {
  nl: { build: "Wat je bouwt", learn: "Wat je leert", before: "Vooraf nodig", theory: "De theorie in het kort", step: "Stap", expected: "Verwacht resultaat", check: "Controle", caution: "Let op", result: "Resultaat", extra: "Extra oefening", wrong: "Als het misgaat", clean: "Opruimen", next: "Verder", tested: "Laatst getest", lesson: "Les", guide: "Handleiding", route: "Je eindigt met", ours: "Zo werkt het bij ons" },
  en: { build: "What you build", learn: "What you learn", before: "Before you start", theory: "The theory in short", step: "Step", expected: "Expected result", check: "Check", caution: "Watch out", result: "Result", extra: "Extra exercise", wrong: "If it goes wrong", clean: "Clean up", next: "Next", tested: "Last tested", lesson: "Lesson", guide: "Guide", route: "You end with", ours: "How we work" },
};

/** The limits of the form: what a reader can follow in one sitting (docs/workshop.md says where they come from). */
export const LIMITS = { titleChars: 60, steps: 6, actionsPerStep: 7, wordsMin: 600, wordsMax: 1200, imagesMin: 4, imagesMax: 8, imageKb: 250, imageHardMb: 19, alt: 155, wrongRows: 5, nextLinks: 3, conceptsMin: 2, conceptsMax: 5, theoryWords: 200 };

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
  /** what the last retest ran with */
  testedWith?: { dbt?: string };
  /** a lesson made from a change: the pull request */
  pr?: string;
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
  if (k === "guide") return `${series}/${s.title}`;
  return `${root}/${s.title}`;
}

const asset = (name: string, lang: Lang) => readFileSync(join(packRoot(), "team-pack", ".agents", "skills", "_shared", "assets", lang === "en" ? name.replace(/\.md$/, ".en.md") : name), "utf8");

/** The shipped template of a page kind in the team language, with the title filled in. */
export function templateFor(lang: Lang, title: string, kind: Kind = "single", nr = ""): string {
  if (kind === "overview") return asset("workshop-serie.md", lang).replace(/^# <[^>]*>/m, `# ${title}`);
  if (kind === "guide") return asset("workshop-handleiding.md", lang).replace(/^# <[^>]*>/m, `# ${title}`);
  const text = asset("workshop.md", lang);
  return kind === "lesson" ? text.replace(/^# Workshop: <[^>]*>/m, `# ${nr} · ${title}`) : text.replace(/^# Workshop: <[^>]*>/m, `# Workshop: ${title}`);
}

const checkTitle = (title: string) => {
  const clean = title.trim().replace(/^workshop:?\s*/i, "");
  if (!clean) throw new DpekError('which title? --title "<what the reader builds>", e.g. --title "Laad een CSV in het lakehouse"');
  if (/[\\/#]/.test(clean)) throw new DpekError(`--title '${clean}' holds / \\ or #, which a wiki page name cannot have`);
  if (!slugOf(clean)) throw new DpekError(`--title '${clean}' gives no name of letters or digits`);
  return clean;
};

/** A new work folder: page.md from the template, images/, an empty register, and its state. Refused when one is there. */
export function startWorkshop(env: NodeJS.ProcessEnv, title: string, lang: Lang, now: number, o: { kind?: Kind; series?: WorkshopState; nr?: string; page?: string; pr?: string } = {}): WorkshopState & { folder: string; pageFile: string } {
  const kind = o.kind ?? "single";
  const clean = kind === "guide" ? SECTIONS[lang].guide : checkTitle(title);
  let slug = slugOf(clean);
  let nr: string | undefined;
  if (kind === "lesson" || kind === "guide") {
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
  writeFileSync(pageFile, templateFor(lang, clean, kind, nr), "utf8");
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
  return { ...s, folder, pageFile };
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

/** The key concepts of a lesson: the rows of the table in "De theorie in het kort". */
export const conceptsOf = (md: string, lang: Lang): string[][] => tableRows(sectionText(md, SECTIONS[lang].theory)).filter((c) => c.length >= 2 && c[0] && c[1]);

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
    wrongOrder: (x: string) => `sectie "${x}" staat niet op haar plek: volgorde Wat je bouwt, Wat je leert, Vooraf nodig, De theorie in het kort, Stap 1..n, Resultaat, (Extra oefening), Als het misgaat, Opruimen, Verder`,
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
    noOurs: 'geen "## Zo werkt het bij ons" met een tabel (Wat, Jij doet, De pipeline doet): de serie gaat over hoe jullie het gebruiken, niet over het gereedschap',
    concepts: (n: number) => `${n} kernbegrippen uitgelegd`,
    conceptsOut: (n: number, a: number, b: number) => `"De theorie in het kort" heeft ${n} begrip(pen) in de tabel "| Begrip | Wat het is | In deze les |", het zijn er ${a} tot ${b}`,
    theoryLong: (n: number, max: number) => `"De theorie in het kort" telt ${n} woorden, hooguit ${max}: de rest hoort in de handleiding`,
    solution: (n: number) => (n ? `de uitwerking staat klaar als download (${n} bestand(en))` : "de uitwerking staat als download op de wiki"),
    noSolutionFiles: "de pagina linkt naar solution.zip, maar solution/ in de werkmap is leeg: zet daar de bestanden zoals ze na de les zijn",
    noSolutionLink: 'solution/ heeft bestanden, maar de pagina linkt er niet naar: "[Download de uitwerking](solution.zip)" onder "Als het misgaat", met waar ze horen en welk commando je draait',
    noSolution: "geen uitwerking als download: wie niet klaar is, kan niet verder met de volgende les (bestanden in solution/, link naar solution.zip)",
    noRoute: 'geen routetabel "| Les | Duur | Je eindigt met |": publish vult hem per les',
  },
  en: {
    title: (n: number, max: number) => `title ${n} characters, at most ${max}: shorten it`,
    titleOk: "the title says what you build",
    noTitle: (form: string) => `no title "${form}"`,
    meta: "the line with time, level and last tested is below the title",
    noMeta: 'no line "> Time: ... · Level: ... · Last tested: <date>" below the title',
    order: "the sections are in the fixed order",
    missing: (x: string) => `section "${x}" is missing`,
    wrongOrder: (x: string) => `section "${x}" is out of place: order What you build, What you learn, Before you start, The theory in short, Step 1..n, Result, (Extra exercise), If it goes wrong, Clean up, Next`,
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
    noOurs: 'no "## How we work" with a table (What, You do, The pipeline does): the series is about how the team uses it, not about the tool',
    concepts: (n: number) => `${n} key concepts explained`,
    conceptsOut: (n: number, a: number, b: number) => `"The theory in short" has ${n} concept(s) in the table "| Concept | What it is | In this lesson |", it takes ${a} to ${b}`,
    theoryLong: (n: number, max: number) => `"The theory in short" has ${n} words, at most ${max}: the rest belongs in the guide`,
    solution: (n: number) => (n ? `the solution is ready as a download (${n} file(s))` : "the solution is on the wiki as a download"),
    noSolutionFiles: "the page links to solution.zip, but solution/ in the work folder is empty: put the files there as they are after the lesson",
    noSolutionLink: 'solution/ has files, but the page does not link to them: "[Download the solution](solution.zip)" under "If it goes wrong", with where they go and which command to run',
    noSolution: "no solution to download: who is not done cannot go on with the next lesson (files in solution/, a link to solution.zip)",
    noRoute: 'no route table "| Lesson | Time | You end with |": publish fills it per lesson',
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
export function checkWorkshop(md: string, lang: Lang, folder: string, kind: Kind = "single", slug?: string): CheckResult {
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

  // the title, and the line below it
  const form = kind === "single" ? "# Workshop: <werkwoord + resultaat>" : kind === "lesson" ? "# NN · <werkwoord + resultaat>" : "# <titel>";
  const titleRe = kind === "single" ? /^#\s+Workshop:\s*(.+)$/m : kind === "lesson" ? /^#\s+\d{2}\s*·\s*(.+)$/m : /^#\s+(.+)$/m;
  const title = titleRe.exec(md)?.[1]?.trim();
  if (!title) ok(false, "", t.noTitle(form));
  else if ([...title].length > LIMITS.titleChars) warn(t.title([...title].length, LIMITS.titleChars));
  else ok(true, t.titleOk, "");
  if (kind !== "guide") ok(new RegExp(`^>.*${S.tested}\\s*:\\s*\\S`, "mi").test(md), t.meta, t.noMeta);
  if (kind === "single" || kind === "lesson") ok(INTRO[lang].test(md), t.introOk, t.intro);
  if (kind === "guide" && !/\[\[_TOC_\]\]/.test(md)) warn(t.noToc);
  if (kind === "overview" && !mermaidBlocks(md).length) warn(t.noRouteDiagram);
  if (kind === "overview" && !tableRows(sectionText(md, S.ours)).length) warn(t.noOurs);

  if (full) {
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
  if (kind === "overview") ok(new RegExp(`^\\|\\s*(?:${S.lesson}|Les|Lesson)\\s*\\|`, "mi").test(md), t.route, t.noRoute);

  // what is still the template's
  let fence = false;
  let video = false;
  md.split("\n").forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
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
  if (answers && !out.some((l) => l.includes("</summary>"))) out.push(`  ✓ ${t.detailsOk(answers)}`);

  // length
  if (full) {
    const n = words(md);
    if (n < LIMITS.wordsMin || n > LIMITS.wordsMax) warn(t.wordsOut(n, LIMITS.wordsMin, LIMITS.wordsMax));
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
    if (imgs.length < LIMITS.imagesMin || imgs.length > LIMITS.imagesMax) out.push(`  i ${t.imagesOut(imgs.length, LIMITS.imagesMin, LIMITS.imagesMax)}`);
    else if (imagesOk) out.push(`  ✓ ${t.images(imgs.length)}`);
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

  if (full) {
    // the short sections stay short
    const rows = sectionText(md, S.wrong)
      .split("\n")
      .filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*-/.test(l));
    if (rows.length - 1 > LIMITS.wrongRows) warn(t.wrongRows(rows.length - 1));
    const links = (sectionText(md, S.next).match(/\]\(/g) ?? []).length;
    if (links > LIMITS.nextLinks) warn(t.nextLinks(links));
    if (kind === "lesson" && !NEXT_LESSON[lang].test(sectionText(md, S.next))) warn(t.noNext);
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
  else if (files.length && !linked) ok(false, "", t.noSolutionLink);
  else if (linked) out.push(`  ✓ ${t.solution(files.length)}`);
  else if (kind === "lesson") warn(t.noSolution);
  const leak = files.find((f) => /[\w.+-]+@[\w-]+\.[\w.-]+/.test(readFileSync(join(folder, "solution", f), "latin1")));
  if (leak) warn(t.personal(`solution/${leak}`));

  // nothing personal: an e-mail address or a GUID (a workspace or tenant id) in the text
  const personal = /[\w.+-]+@[\w-]+\.[\w.-]+|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.exec(md.replace(/```[\s\S]*?```/g, ""));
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

/** "Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026" -> its three values. */
export function metaOf(md: string): { time: string; level: string; tested: string } {
  const line = /^>\s*(.+)$/m.exec(md)?.[1] ?? "";
  const part = (re: RegExp) => re.exec(line)?.[1]?.trim() ?? "";
  return { time: part(/(?:Duur|Time)\s*:\s*([^·|]+)/i), level: part(/(?:Niveau|Level)\s*:\s*([^·|]+)/i), tested: part(/(?:Laatst getest|Last tested)\s*:\s*([^·|]+)/i) };
}

/** The first sentence of "Wat je bouwt": what the reader ends with, for the route table of a series. */
export function endsWith(md: string, lang: Lang): string {
  const body = sectionText(md, SECTIONS[lang].build)
    .split("\n")
    .filter((l) => l.trim() && !/^\s*!\[/.test(l))
    .join(" ")
    .trim();
  const first = /^(.+?[.!?])(\s|$)/.exec(body)?.[1] ?? body;
  return first.length > 90 ? `${first.slice(0, 87)}...` : first;
}

const escCell = (x: string) => x.replace(/\|/g, "\\|");

/**
 * A table with a row of this page: added at the end of the first table, or replaced when its link is there. A page
 * without the table gets `head` (or the index head); the text around it stays as written.
 */
function withRow(text: string | undefined, head: string, page: string, cells: string[]): string {
  const link = `](${page.replace(/ /g, "%20")})`;
  const row = `| ${cells.map(escCell).join(" | ")} |`;
  const base = text?.trim() ? text.replace(/\s+$/, "") + "\n" : head;
  const lines = base.split("\n");
  const at = lines.findIndex((l) => /^\s*\|/.test(l) && l.includes(link));
  if (at >= 0) {
    lines[at] = row;
    return lines.join("\n");
  }
  // the table with this head: a page may have another one above it (the overview's "Zo werkt het bij ons")
  const first = /^\s*\|\s*([^|]+?)\s*\|/m.exec(head.split("\n").find((l) => /^\s*\|/.test(l)) ?? "")?.[1] ?? "";
  const own = lines.findIndex((l, i) => l.trim().toLowerCase().startsWith(`| ${first.toLowerCase()} |`) && /^\s*\|\s*:?-{3,}/.test(lines[i + 1] ?? ""));
  const sep = own >= 0 ? own + 1 : -1;
  if (sep < 0) {
    const table = head.split("\n").filter((l) => /^\s*\|/.test(l)).join("\n");
    return `${base.replace(/\s+$/, "")}\n\n${table}\n${row}\n`;
  }
  let end = sep + 1;
  while (end < lines.length && /^\s*\|/.test(lines[end])) end++;
  lines.splice(end, 0, row);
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
