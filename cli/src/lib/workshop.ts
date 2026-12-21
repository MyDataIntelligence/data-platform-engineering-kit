// A workshop for the team's wiki (dpek workshop, docs/workshop.md): a hands-on tutorial in one fixed form, with
// screenshots of what the agent built in Fabric and the measured result. This file holds what has no side effects: the
// template, the work folder, the check of the form, the images and their wiki names, the index row and the portal links.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { configHome } from "./configHome.js";
import { DpekError } from "./errors.js";
import { packRoot } from "./pack.js";

export type Lang = "nl" | "en";

/** The sections in their fixed order; "step" stands for one or more "Stap N: ..." sections. */
export const SECTIONS: Record<Lang, { build: string; learn: string; before: string; step: string; check: string; result: string; wrong: string; clean: string; next: string; tested: string }> = {
  nl: { build: "Wat je bouwt", learn: "Wat je leert", before: "Vooraf nodig", step: "Stap", check: "Controle", result: "Resultaat", wrong: "Als het misgaat", clean: "Opruimen", next: "Verder", tested: "Laatst getest" },
  en: { build: "What you build", learn: "What you learn", before: "Before you start", step: "Step", check: "Check", result: "Result", wrong: "If it goes wrong", clean: "Clean up", next: "Next", tested: "Last tested" },
};

/** The limits of the form: what a reader can follow in one sitting (docs/workshop.md says where they come from). */
export const LIMITS = { titleChars: 60, steps: 6, actionsPerStep: 7, wordsMin: 600, wordsMax: 1200, imagesMin: 4, imagesMax: 8, imageKb: 250, imageHardMb: 19, alt: 155, wrongRows: 5, nextLinks: 3 };

/** Items the agent makes for a workshop carry this prefix in the feature workspace, so clean up finds exactly them. */
export const prefixOf = (slug: string) => `ws_${slug.replace(/-/g, "_")}_`;

export const slugOf = (title: string): string =>
  title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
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
  /** the wiki page once it is published */
  page?: string;
}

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
  writeFileSync(join(folder, "workshop.json"), JSON.stringify(s, null, 2) + "\n", "utf8");
}

export function listStates(env: NodeJS.ProcessEnv): WorkshopState[] {
  const home = workshopsHome(env);
  if (!existsSync(home)) return [];
  return readdirSync(home)
    .filter((d) => existsSync(join(home, d, "workshop.json")))
    .map((d) => JSON.parse(readFileSync(join(home, d, "workshop.json"), "utf8")) as WorkshopState)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The shipped template in the team language, with the title filled in. */
export function templateFor(lang: Lang, title: string): string {
  const file = join(packRoot(), "team-pack", ".agents", "skills", "_shared", "assets", lang === "en" ? "workshop.en.md" : "workshop.md");
  const text = readFileSync(file, "utf8");
  return text.replace(/^# Workshop: <[^>]*>/m, `# Workshop: ${title.replace(/^workshop:?\s*/i, "").trim()}`);
}

/** A new work folder: page.md from the template, images/, and its state. Refused when one of that name is there. */
export function startWorkshop(env: NodeJS.ProcessEnv, title: string, lang: Lang, now: number): WorkshopState & { folder: string; pageFile: string } {
  const clean = title.trim().replace(/^workshop:?\s*/i, "");
  if (!clean) throw new DpekError('dpek workshop start needs --title "<what the reader builds>", e.g. --title "Laad een CSV in het lakehouse"');
  if (/[\\/#]/.test(clean)) throw new DpekError(`--title '${clean}' holds / \\ or #, which a wiki page name cannot have`);
  const slug = slugOf(clean);
  if (!slug) throw new DpekError(`--title '${clean}' gives no name of letters or digits`);
  const folder = folderOf(env, slug);
  if (existsSync(join(folder, "workshop.json"))) throw new DpekError(`a workshop '${slug}' is on this PC already: ${folder} (go on with it, or another title)`);
  mkdirSync(join(folder, "images"), { recursive: true });
  const pageFile = join(folder, "page.md");
  writeFileSync(pageFile, templateFor(lang, clean), "utf8");
  const s: WorkshopState = { slug, title: clean, lang, prefix: prefixOf(slug), createdAt: new Date(now).toISOString() };
  writeState(env, s);
  return { ...s, folder, pageFile };
}

const HTML_TAG = /^<\/?(?:br|span|img|a|p|div|b|i|u|strong|em|code|sub|sup|table|thead|tbody|tr|td|th|mark|details|summary|kbd|hr)\b[^>]*>$/i;

// ---- the check --------------------------------------------------------------------------------------------------------

export interface Image {
  alt: string;
  ref: string;
  line: number;
}

/** The images of a page: `![alt](ref)`, outside code blocks. */
export function imagesOf(md: string): Image[] {
  const out: Image[] = [];
  let fence = false;
  md.split("\n").forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    for (const m of l.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) out.push({ alt: m[1], ref: m[2], line: i + 1 });
  });
  return out;
}

const words = (md: string) =>
  md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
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
function sectionText(md: string, heading: string): string {
  const lines = md.split("\n");
  const at = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, "").trim() === heading);
  if (at < 0) return "";
  let end = lines.findIndex((l, i) => i > at && /^##\s+/.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(at + 1, end).join("\n");
}

const T = {
  nl: {
    title: (n: number, max: number) => `titel ${n} tekens, hooguit ${max}: kort hem in`,
    titleOk: "de titel zegt wat je bouwt",
    noTitle: 'geen titel "# Workshop: <werkwoord + resultaat>"',
    meta: "de regel met duur, niveau en laatst getest staat onder de titel",
    noMeta: 'geen regel "> Duur: ... · Niveau: ... · Laatst getest: <datum>" onder de titel',
    order: "de secties staan in de vaste volgorde",
    missing: (x: string) => `sectie "${x}" ontbreekt`,
    wrongOrder: (x: string) => `sectie "${x}" staat niet op haar plek: volgorde Wat je bouwt, Wat je leert, Vooraf nodig, Stap 1..n, Resultaat, Als het misgaat, Opruimen, Verder`,
    steps: (n: number) => `${n} stap(pen)`,
    tooManySteps: (n: number, max: number) => `${n} stappen, hooguit ${max}: voeg stappen samen of maak er twee workshops van`,
    noSteps: 'geen stap: "## Stap 1: <wat er na deze stap staat>"',
    actions: (s: string, n: number, max: number) => `${s}: ${n} handelingen, hooguit ${max}: splits de stap`,
    noCheck: (s: string, l: string) => `${s}: geen "**${l}:**" met wat de lezer nu ziet`,
    placeholder: (x: string, line: number) => `regel ${line}: "${x}" is nog niet ingevuld`,
    words: (n: number) => `${n} woorden`,
    wordsOut: (n: number, a: number, b: number) => `${n} woorden; een workshop houdt het bij ${a} tot ${b}`,
    images: (n: number) => `${n} afbeelding(en), elk met alt-tekst en aanwezig`,
    imagesOut: (n: number, a: number, b: number) => `${n} afbeelding(en); ${a} tot ${b} is gangbaar: het eindresultaat, en wat de tekst alleen niet duidelijk maakt`,
    noAlt: (r: string) => `${r}: geen alt-tekst (zeg wat je ziet)`,
    longAlt: (r: string, n: number) => `${r}: alt-tekst ${n} tekens, hooguit 155`,
    altLead: (r: string) => `${r}: alt-tekst begint met "afbeelding van": zeg alleen wat je ziet`,
    missingImage: (r: string) => `${r} bestaat niet in images/`,
    notLocal: (r: string) => `${r}: een afbeelding staat in images/ van de workshop (publish zet haar op de wiki)`,
    heavy: (r: string, kb: number) => `${r}: ${kb} KB, liever onder 250 KB (bijsnijden, of 1000 px breed)`,
    tooHeavy: (r: string, mb: number) => `${r}: ${mb} MB, de wiki neemt hooguit 19 MB per bijlage`,
    resultImage: 'onder "Resultaat" staat geen screenshot van het eindresultaat',
    wrongRows: (n: number) => `"Als het misgaat" heeft ${n} rijen, hooguit 5`,
    nextLinks: (n: number) => `"Verder" heeft ${n} links, hooguit 3`,
    personal: (x: string) => `"${x}" ziet eruit als een e-mailadres of id: zet er een neutrale naam voor in de plaats`,
  },
  en: {
    title: (n: number, max: number) => `title ${n} characters, at most ${max}: shorten it`,
    titleOk: "the title says what you build",
    noTitle: 'no title "# Workshop: <verb + result>"',
    meta: "the line with time, level and last tested is below the title",
    noMeta: 'no line "> Time: ... · Level: ... · Last tested: <date>" below the title',
    order: "the sections are in the fixed order",
    missing: (x: string) => `section "${x}" is missing`,
    wrongOrder: (x: string) => `section "${x}" is out of place: order What you build, What you learn, Before you start, Step 1..n, Result, If it goes wrong, Clean up, Next`,
    steps: (n: number) => `${n} step(s)`,
    tooManySteps: (n: number, max: number) => `${n} steps, at most ${max}: join steps or make two workshops`,
    noSteps: 'no step: "## Step 1: <what stands after this step>"',
    actions: (s: string, n: number, max: number) => `${s}: ${n} actions, at most ${max}: split the step`,
    noCheck: (s: string, l: string) => `${s}: no "**${l}:**" with what the reader sees now`,
    placeholder: (x: string, line: number) => `line ${line}: "${x}" is not filled in`,
    words: (n: number) => `${n} words`,
    wordsOut: (n: number, a: number, b: number) => `${n} words; a workshop keeps to ${a} to ${b}`,
    images: (n: number) => `${n} image(s), each with alt text and present`,
    imagesOut: (n: number, a: number, b: number) => `${n} image(s); ${a} to ${b} is usual: the end result, and what the text alone does not make clear`,
    noAlt: (r: string) => `${r}: no alt text (say what you see)`,
    longAlt: (r: string, n: number) => `${r}: alt text ${n} characters, at most 155`,
    altLead: (r: string) => `${r}: alt text starts with "image of": say only what you see`,
    missingImage: (r: string) => `${r} is not in images/`,
    notLocal: (r: string) => `${r}: an image goes in the workshop's images/ (publish puts it on the wiki)`,
    heavy: (r: string, kb: number) => `${r}: ${kb} KB, better below 250 KB (crop, or 1000 px wide)`,
    tooHeavy: (r: string, mb: number) => `${r}: ${mb} MB, the wiki takes at most 19 MB per attachment`,
    resultImage: 'no screenshot of the end result under "Result"',
    wrongRows: (n: number) => `"If it goes wrong" has ${n} rows, at most 5`,
    nextLinks: (n: number) => `"Next" has ${n} links, at most 3`,
    personal: (x: string) => `"${x}" looks like an e-mail address or an id: use a neutral name instead`,
  },
};

export interface CheckResult {
  lines: string[];
  /** ✗ lines: publish refuses while there is one */
  errors: number;
}

/** Every check of the form, one line each: ✓ holds, ✗ must be fixed before publishing, ! should be, i for information. */
export function checkWorkshop(md: string, lang: Lang, folder: string): CheckResult {
  const t = T[lang];
  const S = SECTIONS[lang];
  const out: string[] = [];
  let errors = 0;
  const ok = (good: boolean, yes: string, no: string) => {
    out.push(good ? `  ✓ ${yes}` : `  ✗ ${no}`);
    if (!good) errors++;
  };
  const warn = (line: string) => out.push(`  ! ${line}`);

  const title = /^#\s+Workshop:\s*(.+)$/m.exec(md)?.[1]?.trim();
  if (!title) ok(false, "", t.noTitle);
  else if ([...title].length > LIMITS.titleChars) warn(t.title([...title].length, LIMITS.titleChars));
  else ok(true, t.titleOk, "");
  ok(new RegExp(`^>.*${S.tested}\\s*:\\s*\\S`, "mi").test(md), t.meta, t.noMeta);

  // the sections, in order; the steps between Vooraf nodig and Resultaat
  const heads = headings(md);
  const isStep = (h: string) => new RegExp(`^${S.step}\\s+\\d+\\s*:`, "i").test(h);
  const steps = heads.filter(isStep);
  const fixed = [S.build, S.learn, S.before, S.result, S.wrong, S.clean, S.next];
  const missing = fixed.filter((x) => !heads.includes(x));
  for (const m of missing) ok(false, "", t.missing(m));
  if (!steps.length) ok(false, "", t.noSteps);
  const order = heads.filter((h) => fixed.includes(h) || isStep(h)).map((h) => (isStep(h) ? S.step : h));
  const want = [S.build, S.learn, S.before, S.step, S.result, S.wrong, S.clean, S.next];
  const seq = order.filter((h, i) => i === 0 || !(h === S.step && order[i - 1] === S.step));
  const misplaced = seq.find((h, i) => want.indexOf(h) < want.indexOf(seq[i - 1] ?? S.build));
  if (!missing.length && steps.length) ok(!misplaced, t.order, t.wrongOrder(misplaced ?? ""));
  if (steps.length) {
    if (steps.length > LIMITS.steps) ok(false, "", t.tooManySteps(steps.length, LIMITS.steps));
    else ok(true, t.steps(steps.length), "");
  }
  for (const s of steps) {
    const body = sectionText(md, s);
    const actions = body.split("\n").filter((l) => /^\s{0,3}\d+[.)]\s+/.test(l)).length;
    if (actions > LIMITS.actionsPerStep) warn(t.actions(s, actions, LIMITS.actionsPerStep));
    if (!new RegExp(`\\*\\*${S.check}\\s*:\\*\\*`, "i").test(body)) ok(false, "", t.noCheck(s, S.check));
  }

  // what is still the template's
  let fence = false;
  md.split("\n").forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    // a placeholder of the template ("<wat je ziet>"); an html tag (<br>, <span style=...>) is not one
    const p = [...l.replace(/`[^`]*`/g, "").matchAll(/<[^<>\n]{2,}>/g)].map((m) => m[0]).find((x) => !HTML_TAG.test(x));
    if (p) ok(false, "", t.placeholder(p, i + 1));
  });

  // length
  const n = words(md);
  if (n < LIMITS.wordsMin || n > LIMITS.wordsMax) warn(t.wordsOut(n, LIMITS.wordsMin, LIMITS.wordsMax));
  else out.push(`  ✓ ${t.words(n)}`);

  // images: local, present, light, with alt text
  const imgs = imagesOf(md);
  let imagesOk = true;
  for (const im of imgs) {
    const name = im.ref;
    if (!/^images\/[^/]+$/.test(name)) {
      if (!/^\/\.attachments\//.test(name)) ok(false, "", t.notLocal(name));
      continue;
    }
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
  }
  if (imgs.length < LIMITS.imagesMin || imgs.length > LIMITS.imagesMax) out.push(`  i ${t.imagesOut(imgs.length, LIMITS.imagesMin, LIMITS.imagesMax)}`);
  else if (imagesOk) out.push(`  ✓ ${t.images(imgs.length)}`);
  if (!missing.includes(S.result) && !imagesOf(sectionText(md, S.result)).length) ok(false, "", t.resultImage);

  // the short sections stay short
  const rows = sectionText(md, S.wrong)
    .split("\n")
    .filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*-/.test(l));
  if (rows.length - 1 > LIMITS.wrongRows) warn(t.wrongRows(rows.length - 1));
  const links = (sectionText(md, S.next).match(/\]\(/g) ?? []).length;
  if (links > LIMITS.nextLinks) warn(t.nextLinks(links));

  // nothing personal: an e-mail address or a GUID (a workspace or tenant id) in the text
  const personal = /[\w.+-]+@[\w-]+\.[\w.-]+|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.exec(md.replace(/```[\s\S]*?```/g, ""));
  if (personal) warn(t.personal(personal[0]));
  return { lines: out, errors };
}

// ---- publishing ---------------------------------------------------------------------------------------------------------

/** The name an image gets in the wiki's .attachments: the workshop's slug first, so two workshops never share one. */
export const attachmentName = (slug: string, ref: string) => `ws-${slug}-${ref.replace(/^images\//, "").replace(/[^A-Za-z0-9._-]+/g, "-")}`;

/** The page with each local image pointed at its uploaded attachment; refs without an upload stay as they are. */
export function withAttachments(md: string, uploaded: Map<string, string>): string {
  return md.replace(/(!\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))/g, (all, open: string, ref: string, close: string) => (uploaded.has(ref) ? `${open}${uploaded.get(ref)!.replace(/ /g, "%20")}${close}` : all));
}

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

/**
 * The index page with the row of this workshop: added at the end of the table, or replaced when its link is there. A page
 * without the table gets one; the text around it stays as written.
 */
export function withIndexRow(index: string | undefined, lang: Lang, page: string, title: string, meta: { time: string; level: string; tested: string }): string {
  const row = `| [${title.replace(/\|/g, "\\|")}](${page.replace(/ /g, "%20")}) | ${meta.time || "-"} | ${meta.level || "-"} | ${meta.tested || "-"} |`;
  const text = index?.trim() ? index.replace(/\s+$/, "") + "\n" : INDEX_HEAD[lang];
  const lines = text.split("\n");
  const link = `](${page.replace(/ /g, "%20")})`;
  const at = lines.findIndex((l) => /^\s*\|/.test(l) && l.includes(link));
  if (at >= 0) {
    lines[at] = row;
    return lines.join("\n");
  }
  const sep = lines.findIndex((l) => /^\s*\|\s*-{3,}/.test(l));
  if (sep < 0) return `${text.replace(/\s+$/, "")}\n\n${INDEX_HEAD[lang].split("\n").slice(4).join("\n")}${row}\n`;
  let end = sep + 1;
  while (end < lines.length && /^\s*\|/.test(lines[end])) end++;
  lines.splice(end, 0, row);
  return lines.join("\n");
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

export const resolveIn = (folder: string, ref: string) => resolve(folder, ref);
export const ensureDir = (file: string) => mkdirSync(dirname(file), { recursive: true });
