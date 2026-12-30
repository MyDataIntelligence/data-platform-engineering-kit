// dpek workshop: a hands-on workshop for the team's wiki, in one form (docs/workshop.md). The agent writes the page
// from the template, with a finished page in that form beside it (example.md, and the team's own pages that team.yaml
// workshop.examples names), builds what it describes in the branch's Fabric workspace under a prefix, takes the screenshots in the
// user's own signed-in browser, keeps the register of screenshots, checks the form and publishes. A bigger one is a series:
// an overview page with the route, lessons below it and a guide. Everything that reaches Fabric or the wiki goes through
// dpek's own fabric and wiki commands, with their guards (the workspace rules, the page the user confirmed).
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parse } from "../lib/args.js";
import type { Ctx } from "../lib/context.js";
import { DpekError } from "../lib/errors.js";
import { outputLanguage } from "../lib/language.js";
import { cleanUntrusted } from "../lib/untrusted.js";
import type { SessionText } from "../lib/workshopSession.js";
import { markShot } from "../lib/shotMark.js";
import { slidesTemplate, writeDeck } from "../lib/teamSlides.js";
import * as R from "../lib/workshopRetest.js";
import { iconFile, iconPng, iconsIn, withIcons, withoutIcons, type IconUrls } from "../lib/workshopBlocks.js";
import * as W from "../lib/workshop.js";

const NL = "\n";

export const WORKSHOP_USAGE = [
  'dpek workshop start --title "<what the reader builds>" [--page <existing wiki page>] [--lang nl|en] [--json]   one workshop of one page: a work folder outside the repository with page.md from the template, example.md (a finished page in the form), images/, the register and the prefix of its Fabric items; it names the example pages of the team (team.yaml workshop.examples)',
  'dpek workshop series --title "<the series>" [--page <existing wiki page>] [--lang nl|en] [--json]          a series: its overview page; lessons, a guide and a page with extras go below it',
  "    --page takes over a page that is on the wiki already (its path stays, so old links work): then dpek workshop pull first",
  'dpek workshop start --series <slug> --title "<lesson>" [--nr NN] [--page <existing wiki page>] [--json] | start --series <slug> --guide|--extras [--page <existing wiki page>] [--json]   a lesson of a series (next number when --nr is left out), its guide, or the page to choose what is optional from',
  'dpek workshop start --pr <N|url> --title "<what the reader does with it>" [--series <slug>] [--json]   a lesson about a change that was merged: its facts are kept in the work folder as change.json',
  "dpek workshop list [--json]                                                   the workshops and series on this PC, and where each was published",
  'dpek workshop shot --id <slug> --shot <id> [--step "<step>"] [--evidence "<source, environment, run>"] [--status gepland|gemaakt|geplaatst|gecontroleerd|tekst|geblokkeerd] [--reason "<why>"] [--replayed] [--json]   a screenshot in the register (its image is images/<id>.png); tekst and geblokkeerd say why; --replayed: real output shown again in a clean window, never a live capture',
  "dpek workshop mark --id <slug> --shot <id> [--mask x,y,w,h]... [--box x,y,w,h] [--crop x,y,w,h] [--json]   on images/<id>.png: a solid black box over each name (gone from the pixels, never blurred), one orange frame round what the reader clicks, and the crop; pixels of the original, which stays as <id>.orig.png on this PC so a mark can be redone",
  "dpek workshop register --id <slug> [--json]                                   the register: each screenshot with its step, evidence and status, and the count per status",
  "dpek workshop shots --id <slug> [--json]                                      the Fabric items of the workshop in the branch's workspace, each with its portal link, for the screenshots",
  "dpek workshop check --id <slug> [--json]                                      the form of the page: what it says on top, assignments in a frame with an expected result, the fixed HTML blocks and icons, an image with its caption, filled in, images present and in the register, Mermaid and folds the wiki shows, nothing personal. A ✗ line stops the publish; a ! line is where the page differs from the form",
  "dpek workshop check --series <slug> [--like <lesson slug or number>] [--live] [--parent /Workshops] [--wiki W] [--json]   the overview, lessons, guide and extras on this PC, their registers and gaps in lesson numbers. --like compares assignment structure. --live compares the page tree and the wiki text with the last pull or publish. No upload or retest.",
  "dpek workshop pull --id <slug> [--parent /Workshops] [--wiki W] [--json]      the live page into page.md (the old one kept as page.md.bak): work from what is on the wiki now",
  "dpek workshop publish --id <slug> [--parent /Workshops] [--wiki W] [--publish] [--overwrite] [--allow-removed] [--confirmed] [--json]   uploads the images and the icons, points the page at them, shows the diff; --publish writes it, with its row in the index or, when the series page has a route, in that. A live page changed since the last publish or pull stops it (--overwrite); so does a heading, anchor or link of the live page the new text drops (--allow-removed)",
  'dpek workshop record --id <slug> --step <N|result> --run "<command>" --expect "<count or status>"... [--json]   runs a command of the workshop and keeps it with what its output must hold; not kept when it does not hold now',
  "dpek workshop retest --id <slug> [--yes] [--json]                             the recorded commands; --yes runs them again in this folder, compares, and only when all hold keeps today as the day it was tested (in 'Laatst getest' of page.md when the page has that line; a lesson shows no date)",
  "dpek workshop stale [--days 90] [--wiki W] [--json]                           the published workshops that need a look: tested long ago, with another dbt version, changed on the wiki outside dpek, or gone",
  "dpek workshop session --series <slug> [--start 09:30] [--pause 15] [--slack 15] [--template <.pptx|.potx>] [--draft] [--wiki W] [--json]   a classroom session from the lessons on the wiki: a PowerPoint with the facilitator's notes under the slides, a run sheet with times, and the invitation. The first run makes session.json (a question per lesson and what to say); filled in, the same command makes the files. The slides are in the team's own PowerPoint when team.yaml workshop.slides or --template names it. --draft reads the work folders instead of the wiki",
  "dpek workshop cleanup --id <slug> [--yes] [--json]                           the Fabric items of the workshop (of a series: of the whole series); --yes deletes them (dpek fabric item delete, its guards apply)",
  "    The work folders are in <config home>/workshops; nothing goes into the repository.",
].join(NL);

type Sub = { code: number; out: string; err: string };

/** Another dpek command, its answer kept: the guards and rules of that command apply as they do when the user runs it. */
async function runDpek(ctx: Ctx, argv: string[]): Promise<Sub> {
  const out: string[] = [];
  const err: string[] = [];
  const { main } = await import("../router.js");
  const code = await main(argv, { ...ctx, out: (l: string) => out.push(l), err: (l: string) => err.push(l) });
  return { code, out: out.join(NL), err: err.join(NL) };
}

/** The runner of other dpek commands; a test puts its own in (it sees each command and gives its answer). */
export const runner: { dpek: (ctx: Ctx, argv: string[]) => Promise<Sub>; exec: typeof R.execute } = { dpek: runDpek, exec: R.execute };
const dpek = (ctx: Ctx, argv: string[]) => runner.dpek(ctx, argv);

/** The wiki page of a work folder; a lesson or guide below where its series is now (taken over or published). */
const pageOf = (ctx: Ctx, s: W.WorkshopState, root: string) =>
  s.series && !s.page ? W.pagePath({ ...s, seriesPage: W.readState(ctx.env, s.series).page ?? s.seriesPage }, root) : W.pagePath(s, root);

const clockOf = (slots: { from: string }[]) => slots[0].from;

export const jsonOf = <T>(s: Sub, what: string): T => {
  const at = s.out.search(/[[{]/);
  try {
    return JSON.parse(s.out.slice(at)) as T;
  } catch {
    throw new DpekError(`${what}: ${(s.err || s.out).trim().split(NL).pop() || "no answer"}`);
  }
};
export const failed = (s: Sub, what: string) => new DpekError(`${what}: ${(s.err || s.out).trim().split(NL).slice(-3).join(" ") || `exit ${s.code}`}`);
const notFound = (s: Sub) => s.code !== 0 && /404|not found/i.test(s.err + s.out);

/** Where the icons are on the wiki, for this page: its own, else those of its series. */
const iconsOf = (ctx: Ctx, s: W.WorkshopState): IconUrls => ({ ...(s.series ? W.readState(ctx.env, s.series).icons : {}), ...s.icons });

/** The icons of a lesson are those of its series: the next lesson uses them too. */
function shareIcons(ctx: Ctx, s: W.WorkshopState, icons: IconUrls): void {
  if (!s.series || !Object.keys(icons).length) return;
  const series = W.readState(ctx.env, s.series);
  W.writeState(ctx.env, { ...series, icons: { ...icons, ...series.icons } });
}

type Item = { id: string; displayName: string; type: string };

/** The wiki pages the team names as examples of its form (team.yaml workshop.examples): links or wiki paths, at most 8. */
async function teamExamples(ctx: Ctx): Promise<string[]> {
  try {
    const { loadTeamNear } = await import("../lib/team.js");
    const named = loadTeamNear(ctx.cwd).workshop?.examples;
    return (Array.isArray(named) ? named : []).filter((x): x is string => typeof x === "string" && !!x.trim() && !/["\r\n]/.test(x)).map((x) => x.trim()).slice(0, 8);
  } catch {
    return [];
  }
}

/** The branch's Fabric workspace, as dpek fabric finds it (team.yaml prefixes, the integration branch when none is linked). */
async function branchWorkspace(ctx: Ctx): Promise<{ id: string; name: string }> {
  const r = await dpek(ctx, ["fabric", "branch-workspace", "--json"]);
  const j = jsonOf<{ result?: { status?: string; id?: string; name?: string } }>(r, "the branch's Fabric workspace");
  const w = j.result ?? (j as { status?: string; id?: string; name?: string });
  if (w.status !== "found" || !w.id) throw new DpekError(`no Fabric workspace for this branch (${w.status ?? "unknown"}): a workshop builds in the workspace of its feature branch; dpek fabric branch-workspace says why`);
  return { id: w.id, name: w.name ?? w.id };
}

async function itemsOf(ctx: Ctx, wsId: string, prefix: string): Promise<Item[]> {
  const r = await dpek(ctx, ["fabric", "items", "--workspace", wsId, "--json"]);
  if (r.code !== 0) throw failed(r, "the items of the workspace");
  const j = jsonOf<{ result?: Item[] } | Item[]>(r, "the items of the workspace");
  return W.ofWorkshop(Array.isArray(j) ? j : (j.result ?? []), prefix);
}

function checkPage(s: W.WorkshopState & { folder: string }, md: string) {
  const r = W.checkWorkshop(md, s.lang, s.folder, W.kindOf(s), s.slug, s.nr);
  const loose = R.unproven(md, s.lang, R.readSteps(s.folder));
  if (loose.length) r.lines.push(`  ! ${s.lang === "nl" ? `geen vastgelegd commando bewijst dit getal van het eindresultaat: ${loose.join(", ")}` : `no recorded command proves this number of the end result: ${loose.join(", ")}`} (dpek workshop record)`);
  const remarks = r.lines.filter((l) => /^\s*!/.test(l)).length;
  return { errors: r.errors, lines: r.lines, remarks };
}

/** Work folders define which pages we can check. The tree catches pages a local loop would silently miss. */
async function checkSeries(ctx: Ctx, series: W.WorkshopState, parent: string, wikiFlags?: string[], like?: string) {
  const members = W.listStates(ctx.env).filter(s => s.series === series.slug);
  const lessons = members.filter(s => W.kindOf(s) === "lesson");
  const samples = like === undefined ? [] : lessons.filter(s => s.slug === like || s.nr === like.padStart(2, "0"));
  if (like !== undefined && (!like || samples.length !== 1)) throw new DpekError("--like needs one lesson of this series, by slug or number");
  const sample = samples[0];
  const patterns = new Map<string, ReturnType<typeof W.lessonPattern>>();
  const order = [series, ...lessons, ...members.filter(s => W.kindOf(s) !== "lesson")];
  const numbers = lessons.map(s => Number(s.nr)).filter(n => Number.isInteger(n) && n > 0 && n < 100);
  const gaps: string[] = [];
  for (let n = 1; n <= Math.max(0, ...numbers); n++) if (!numbers.includes(n)) gaps.push(String(n).padStart(2, "0"));
  const paths = order.map(s => pageOf(ctx, s, parent));
  const pages = [];
  const tmp = wikiFlags ? mkdtempSync(join(tmpdir(), "dpek-workshop-")) : undefined;
  let wikiOnly: string[] | null = null;
  try {
    if (wikiFlags) {
      const tree = await dpek(ctx, ["wiki", "pages", "--path", paths[0], ...wikiFlags, "--json"]);
      if (tree.code === 0) {
        const pathsOnWiki = jsonOf<{ pages?: string[] }>(tree, "wiki pages").pages;
        if (Array.isArray(pathsOnWiki) && pathsOnWiki.includes(paths[0]))
          wikiOnly = pathsOnWiki.filter(p => p.startsWith(paths[0] + "/") && !paths.includes(p)).map(p => cleanUntrusted(p).text);
      }
    }
    for (const [i, s] of order.entries()) {
      const folder = W.folderOf(ctx.env, s.slug);
      const file = join(folder, "page.md");
      const page = paths[i];
      let live = "unchecked";
      if (wikiFlags && tmp) {
        const target = join(tmp, `live-${i}.md`);
        const r = await dpek(ctx, ["wiki", "read", "--page", page, "--out", target, ...wikiFlags, "--json"]);
        live = r.code !== 0 || !existsSync(target) ? notFound(r) ? "missing" : "unknown"
          : !s.publishedHash ? "untracked" : W.hashOf(readFileSync(target, "utf8")) === s.publishedHash ? "matches" : "changed";
      }
      const base = { id: s.slug, kind: W.kindOf(s), nr: s.nr, page, live };
      try {
        const md = readFileSync(file, "utf8");
        const source = !s.sourceHash ? "untracked" : W.hashOf(md) === s.sourceHash ? "unchanged" : "changed";
        pages.push({ ...base, source, ...checkPage({ ...s, folder }, md), report: W.reportOf(folder) });
        if (sample && W.kindOf(s) === "lesson") patterns.set(s.slug, W.lessonPattern(md, s.lang));
      } catch (e) {
        pages.push({ ...base, source: existsSync(file) ? "unknown" : "missing", report: undefined, errors: 1, remarks: 0, lines: [`✗ ${(e as Error).message}`] });
      }
    }
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
  const pattern = sample && patterns.get(sample.slug);
  if (sample && !pattern?.length) throw new DpekError("--like reference page unavailable or has no assignments");
  const others = sample && pattern ? lessons.filter(s => s.slug !== sample.slug).map(s => ({
    id: s.slug, gaps: W.lessonGaps(pattern, patterns.get(s.slug)),
  })) : [];
  const comparison = sample && {
    reference: sample.slug, compared: others.length, matching: others.filter(l => !l.gaps.length).length, lessons: others,
  };
  const errors = pages.reduce((n, p) => n + p.errors, 0);
  const incomplete = !!comparison && comparison.matching !== comparison.compared || !lessons.length || gaps.length > 0 || errors > 0 ||
    (!!wikiFlags && (wikiOnly?.length !== 0 || pages.some(p => p.source !== "unchanged" || p.live !== "matches")));
  const text = [
    `${series.slug}: ${pages.length} local pages, ${lessons.length} lessons, ${errors} errors. ${wikiFlags ? "Wiki text compared with the last pull or publish. Screenshots from the register." : "Wiki not checked."}`,
    ...(comparison ? [
      `Like ${comparison.reference}: ${comparison.matching}/${comparison.compared} other lessons match the sample structure. Content and screenshots need separate review.`,
      ...others.filter(l => l.gaps.length).map(l => `  ! ${l.id}: ${l.gaps.join(", ")}`),
    ] : []),
    ...(!lessons.length ? ["! No lessons on this PC"] : []),
    ...(gaps.length ? [`! Missing lesson numbers: ${gaps.join(", ")}`] : []),
    ...(wikiFlags && !wikiOnly ? ["! Wiki tree unavailable"] : []),
    ...(wikiOnly ?? []).map(path => `! Wiki page without a local work folder (data): ${path}`),
    ...pages.flatMap(p => [
      `${p.id}: ${p.errors} errors, ${p.remarks} remarks, local ${p.source}, wiki ${p.live} (${p.page})`,
      ...(p.report ? [`  ${W.reportLine(p.report, series.lang)}`] : []),
      ...p.lines.filter(l => l.includes("✗")),
    ]),
  ].join(NL);
  return { data: { series: series.slug, pages, gaps, errors, incomplete, live: !!wikiFlags, wikiOnly, comparison }, text, incomplete };
}

export async function run(argv: string[], ctx: Ctx): Promise<void> {
  const [sub, ...rest] = argv;
  const p = parse(
    rest,
    {
      title: { type: "string" },
      lang: { type: "string" },
      id: { type: "string" },
      series: { type: "string" },
      like: { type: "string" },
      live: { type: "boolean" },
      nr: { type: "string" },
      guide: { type: "boolean" },
      extras: { type: "boolean" },
      shot: { type: "string" },
      step: { type: "string" },
      evidence: { type: "string" },
      status: { type: "string" },
      reason: { type: "string" },
      parent: { type: "string" },
      wiki: { type: "string" },
      publish: { type: "boolean" },
      overwrite: { type: "boolean" },
      replayed: { type: "boolean" },
      crop: { type: "string" },
      box: { type: "string", multiple: true },
      mask: { type: "string", multiple: true },
      page: { type: "string" },
      start: { type: "string" },
      pause: { type: "string" },
      slack: { type: "string" },
      draft: { type: "boolean" },
      template: { type: "string" },
      run: { type: "string" },
      expect: { type: "string", multiple: true },
      days: { type: "string" },
      pr: { type: "string" },
      "allow-removed": { type: "boolean" },
      confirmed: { type: "boolean" },
      yes: { type: "boolean" },
      json: { type: "boolean" },
    },
    false,
  );
  const v = p.values as Record<string, string | boolean | undefined>;
  if (v.like !== undefined && (sub !== "check" || typeof v.series !== "string"))
    throw new DpekError("--like is for workshop check --series <slug>");
  const out = (data: unknown, text: string) => ctx.out(v.json ? JSON.stringify(data) : text);
  const now = (ctx.now ?? Date.now)();
  const lang = (): W.Lang => (v.lang === "en" || v.lang === "nl" ? v.lang : outputLanguage(ctx.cwd));
  const id = () => {
    if (typeof v.id !== "string" || !v.id.trim()) throw new DpekError("which workshop? --id <slug> (dpek workshop list)");
    return W.readState(ctx.env, v.id.trim());
  };
  const parent = () => {
    const x = (typeof v.parent === "string" && v.parent.trim() ? v.parent.trim() : "/Workshops").replace(/\/+$/, "");
    if (!x.startsWith("/")) throw new DpekError(`--parent '${x}' is a wiki path: /Workshops, or /Team/Workshops`);
    return x;
  };
  const wikiFlags = typeof v.wiki === "string" ? ["--wiki", v.wiki] : [];
  const confirmed = v.confirmed ? ["--confirmed"] : [];

  if (sub === "start" || sub === "series") {
    const kind: W.Kind = sub === "series" ? "overview" : typeof v.series === "string" ? (v.guide ? "guide" : v.extras ? "extras" : "lesson") : "single";
    const series = typeof v.series === "string" ? W.readState(ctx.env, v.series.trim()) : undefined;
    if (v.guide && v.extras) throw new DpekError("--guide or --extras: one page at a time");
    if ((v.guide || v.extras) && !series) throw new DpekError(`${v.guide ? "a guide belongs" : "the extras belong"} to a series: --series <slug> ${v.guide ? "--guide" : "--extras"}`);
    // a lesson about a change: its facts first, so nothing is made for a pull request that cannot be read
    const pr = typeof v.pr === "string" ? v.pr.trim() : undefined;
    let facts: string | undefined;
    if (pr !== undefined) {
      if (kind !== "lesson" && kind !== "single") throw new DpekError("--pr makes a lesson or a single workshop, not a series or a guide, nor the extras");
      const r = await dpek(ctx, ["learn", "change", "--pr", pr, "--json", "--full"]);
      if (r.code !== 0) throw failed(r, `the facts of pull request ${pr}`);
      facts = JSON.stringify(jsonOf<unknown>(r, `the facts of pull request ${pr}`), null, 2);
    }
    const s = W.startWorkshop(ctx.env, String(v.title ?? ""), series?.lang ?? lang(), now, { kind, series, nr: typeof v.nr === "string" ? v.nr : undefined, page: typeof v.page === "string" ? v.page : undefined, pr });
    if (facts) writeFileSync(join(s.folder, "change.json"), facts + NL, "utf8");
    const what = { single: "workshop", overview: "series", lesson: `lesson ${s.nr} of ${s.seriesTitle}`, guide: `guide of ${s.seriesTitle}`, extras: `extras of ${s.seriesTitle}` }[kind];
    // the team's own pages in the form (team.yaml workshop.examples): the agent reads them before it writes
    const examples = kind === "guide" || kind === "extras" ? [] : await teamExamples(ctx);
    return out({ ...s, examples }, [
      `${what} ${s.slug}: ${s.pageFile}`,
      s.page ? `  takes over ${s.page}: dpek workshop pull --id ${s.slug} first, then work from the live text` : `  will be published as ${W.pagePath(s)} (the page has no title line: the wiki shows its name)`,
      ...(s.exampleFile ? [`  the form: ${s.exampleFile} is a finished ${kind === "overview" ? "overview page" : "lesson"} in it: follow its build-up, never its content`] : []),
      ...(examples.length ? ["  the team's own pages in the form (team.yaml workshop.examples): read them before you write", ...examples.map((x, i) => `    dpek wiki read --page "${x}" --out "${join(s.folder, "examples", `${String(i + 1).padStart(2, "0")}.md`)}"`)] : []),
      `  images: ${join(s.folder, "images")} as <id>.png, each in the register first (dpek workshop shot --id ${s.slug} --shot <id> --step "<step>")`,
      `  Fabric items you make for it start with ${s.prefix}, in the branch's workspace`,
      ...(pr ? [`  the change: ${join(s.folder, "change.json")}: teach the one thing a colleague does differently now, not the diff`] : []),
      kind === "overview" ? `  lessons: dpek workshop start --series ${s.slug} --title "<lesson>"; a guide: --series ${s.slug} --guide; what is optional: --series ${s.slug} --extras` : `  next: build it, dpek workshop shots --id ${s.slug}, write the page, dpek workshop check --id ${s.slug}`,
    ].join(NL));
  }

  if (sub === "list") {
    const all = W.listStates(ctx.env);
    const line = (s: W.WorkshopState) => `${s.series ? "  " : ""}${s.slug}  ${W.kindOf(s)}  ${s.title}${s.page ? `  (published: ${s.page})` : ""}`;
    return out(all, all.length ? all.map(line).join(NL) : 'no workshops on this PC (dpek workshop start --title "<title>", or a series: dpek workshop series --title "<title>")');
  }

  if (sub === "shot") {
    const s = id();
    if (typeof v.shot !== "string") throw new DpekError("which screenshot? --shot <id>, e.g. 02-07 (its image is images/<id>.png)");
    const shot = W.setShot(s.folder, { shot: v.shot, step: v.step as string | undefined, evidence: v.evidence as string | undefined, status: v.status as string | undefined, reason: v.reason as string | undefined, replayed: v.replayed === true });
    return out({ id: s.slug, ...shot, now: W.statusOf(s.folder, shot), file: W.shotFile(shot.shot) }, `${s.slug} ${shot.shot}: ${W.statusOf(s.folder, shot)}${shot.replayed ? " (nagespeeld)" : ""} · ${shot.step}${shot.reason ? ` · ${shot.reason}` : ""}  (${W.shotFile(shot.shot)})`);
  }

  if (sub === "mark") {
    const s = id();
    if (typeof v.shot !== "string") throw new DpekError("which screenshot? --shot <id> (its image is images/<id>.png)");
    const file = join(s.folder, W.shotFile(v.shot));
    const masks = (p.values.mask as string[] | undefined) ?? [];
    const boxes = (p.values.box as string[] | undefined) ?? [];
    const { original: orig, kb, ...done } = markShot(file, W.shotFile(v.shot), { masks, boxes, crop: typeof v.crop === "string" ? v.crop : undefined });
    const notes = [
      done.width > 1600 ? `  ! ${done.width} px wide: crop to what the step shows (--crop), the wiki shows it at =480x or =800x` : "",
      kb > W.LIMITS.imageKb ? `  ! ${kb} KB: crop tighter` : "",
    ].filter(Boolean);
    return out(
      { id: s.slug, shot: v.shot, file, original: orig, width: done.width, height: done.height, kb, masks: masks.length, box: boxes.length > 0 },
      [`${W.shotFile(v.shot)}: ${done.width}×${done.height}, ${kb} KB, ${masks.length} name(s) covered${boxes.length ? ", one frame" : ""}`, ...notes, `  the original stays as ${orig} (on this PC only, never uploaded): look at the image before you publish it`].join(NL),
    );
  }

  if (sub === "register") {
    const s = id();
    const r = W.registerView(s.folder);
    const counts = W.STATUSES.filter((st) => r.counts[st]).map((st) => `${r.counts[st]} ${st}`).join(", ");
    return out(
      { id: s.slug, shots: r.shots, counts: r.counts, report: W.reportOf(s.folder) },
      r.shots.length
        ? [`register of ${s.slug}: ${counts}`, W.reportLine(W.reportOf(s.folder), s.lang), "| id | step | evidence | status | reason |", "| --- | --- | --- | --- | --- |", ...r.shots.map((x) => `| ${x.shot} | ${x.step} | ${x.replayed ? "nagespeeld: " : ""}${x.evidence ?? "-"} | ${x.now} | ${x.reason ?? "-"} |`)].join(NL)
        : `no screenshots in the register of ${s.slug} yet: dpek workshop shot --id ${s.slug} --shot <id> --step "<step>"`,
    );
  }

  if (v.live && (sub !== "check" || typeof v.series !== "string")) throw new DpekError("--live is for workshop check --series <slug>");
  if (sub === "check" && typeof v.series === "string") {
    if (v.id !== undefined) throw new DpekError("choose --id or --series");
    const series = W.readState(ctx.env, v.series.trim());
    if (W.kindOf(series) !== "overview") throw new DpekError(`${series.slug} is not a series`);
    const result = await checkSeries(ctx, series, parent(), v.live ? wikiFlags : undefined, typeof v.like === "string" ? v.like.trim() : undefined);
    out(result.data, result.text);
    if (result.incomplete) throw new DpekError("check the missing or changed pages and the ✗ lines (dpek workshop check --id <slug>)");
    return;
  }

  if (sub === "check") {
    const s = id();
    const r = checkPage(s, readFileSync(join(s.folder, "page.md"), "utf8"));
    const remarks = r.remarks;
    out({ id: s.slug, errors: r.errors, remarks, lines: r.lines }, [`${s.slug}: ${r.errors ? `${r.errors} thing(s) to fix before it can be published` : remarks ? `can be published; ${remarks} ! line(s) differ from the form: fix them, or say in one line why one stays` : "ready to publish"}`, ...r.lines].join(NL));
    if (r.errors) throw new DpekError(`fix the ✗ lines in ${join(s.folder, "page.md")} and check again`);
    return;
  }

  if (sub === "shots") {
    const s = id();
    const ws = await branchWorkspace(ctx);
    const items = await itemsOf(ctx, ws.id, s.prefix);
    const list = W.portalUrl(ws.id);
    const rows = items.map((i) => ({ name: i.displayName, type: i.type, ...W.portalUrl(ws.id, i) }));
    return out(
      { id: s.slug, workspace: ws, workspaceUrl: list.url, items: rows, mask: [ws.name] },
      [
        `${items.length} item(s) of ${s.slug} in workspace ${ws.name}${items.length ? "" : ` (none starts with ${s.prefix} yet: dpek fabric item create --name ${s.prefix}<name>)`}`,
        ...rows.map((r) => `  ${r.type} ${r.name}: ${r.url}${r.verified ? "" : "  (link not verified: else the workspace list)"}`),
        `  the workspace: ${list.url}`,
        "Open each link in the browser the user is signed in with (OpenCode Browse, or the client's own browser; never sign",
        "in yourself: hand the tab to the user), wait until the page has loaded, take the screenshot cropped to what the step shows, and save it as",
        `${join(s.folder, "images")}/<id>.png after its line in the register (dpek workshop shot). Cover the workspace name "${ws.name}",`,
        "the tenant and every personal name with a solid box, never blur; when that cannot be done: --status geblokkeerd --reason.",
        "No browser at hand: write the workshop without UI screenshots and say so; the facts under the expected results and Result",
        "come from dpek (fabric jobs, lakehouse tables, sql), never from a picture.",
      ].join(NL),
    );
  }

  if (sub === "pull") {
    const s = id();
    const page = pageOf(ctx, s, parent());
    const tmp = mkdtempSync(join(tmpdir(), "dpek-workshop-"));
    try {
      const file = join(tmp, "live.md");
      const r = await dpek(ctx, ["wiki", "read", "--page", page, "--out", file, ...wikiFlags, "--json"]);
      if (notFound(r)) throw new DpekError(`${page} is not on the wiki: nothing to pull (publish it first)`);
      if (r.code !== 0) throw failed(r, `reading ${page}`);
      const live = readFileSync(file, "utf8");
      // the page as a work folder has it: icons/<name>.png; where they are on the wiki is kept, so publish uses the same ones
      const { md, urls } = withoutIcons(live);
      const pageFile = join(s.folder, "page.md");
      if (existsSync(pageFile)) copyFileSync(pageFile, `${pageFile}.bak`);
      writeFileSync(pageFile, md, "utf8");
      const icons = { ...urls, ...iconsOf(ctx, s) };
      W.writeState(ctx.env, { ...s, page, sourceHash: W.hashOf(md), publishedHash: W.hashOf(live), ...(Object.keys(icons).length ? { icons } : {}) });
      shareIcons(ctx, s, icons);
      return out({ id: s.slug, page, file: pageFile, backup: `${pageFile}.bak` }, `${page} -> ${pageFile} (the old page.md is page.md.bak); edit it, then dpek workshop check --id ${s.slug}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  if (sub === "publish") {
    const s = id();
    const kind = W.kindOf(s);
    const md = readFileSync(join(s.folder, "page.md"), "utf8");
    const check = W.checkWorkshop(md, s.lang, s.folder, kind, s.slug, s.nr);
    if (check.errors) {
      ctx.out([`${s.slug}: not published, ${check.errors} thing(s) to fix first`, ...check.lines].join(NL));
      throw new DpekError(`fix the ✗ lines in ${join(s.folder, "page.md")}; dpek workshop check --id ${s.slug}`);
    }
    const root = parent();
    const page = pageOf(ctx, s, root);
    const local = [...new Set(W.imagesOf(md).map((i) => i.ref).filter((r) => /^images\/[^/]+$/.test(r)))];
    const tmp = mkdtempSync(join(tmpdir(), "dpek-workshop-"));
    try {
      // the live page first: one that changed since dpek last published or pulled it is someone else's work
      const liveFile = join(tmp, "live.md");
      const live = await dpek(ctx, ["wiki", "read", "--page", page, "--out", liveFile, ...wikiFlags, "--json"]);
      if (live.code !== 0 && !notFound(live)) throw failed(live, `reading ${page}`);
      if (live.code === 0 && !v.overwrite) {
        const text = readFileSync(liveFile, "utf8");
        if (!s.publishedHash) throw new DpekError(`${page} is on the wiki already and this work folder did not come from it: dpek workshop pull --id ${s.slug} first, merge, then publish (or --overwrite after the user's yes)`);
        if (W.hashOf(text) !== s.publishedHash) throw new DpekError(`${page} was changed on the wiki since dpek last published or pulled it: dpek workshop pull --id ${s.slug}, merge your changes in, then publish (or --overwrite after the user's yes)`);
      }
      // headings (the anchors), explicit anchors and links of the live page stay, so links from elsewhere keep working
      const lost = live.code === 0 ? W.lostOf(readFileSync(liveFile, "utf8"), md) : [];
      if (lost.length && v.publish && !v["allow-removed"])
        throw new DpekError([`${page}: the new text drops ${lost.length} heading(s), anchor(s) or link(s) of the live page, which links from elsewhere may use:`, ...lost.map((x) => `  ${x}`), `keep them (a renamed heading: keep the old one as <a id="..."></a>), or --allow-removed after the user's yes`].join(NL));
      // a lesson or a guide goes below its series: the overview page must be there
      const seriesPage = s.series ? W.pagePath(W.readState(ctx.env, s.series), root) : undefined;
      const overviewFile = join(tmp, "overview.md");
      if (seriesPage && v.publish) {
        const r = await dpek(ctx, ["wiki", "read", "--page", seriesPage, "--out", overviewFile, ...wikiFlags, "--json"]);
        if (notFound(r)) throw new DpekError(`the series page ${seriesPage} is not on the wiki yet: dpek workshop publish --id ${s.series} --publish first`);
        if (r.code !== 0) throw failed(r, `reading ${seriesPage}`);
      }

      // the images: uploaded only with --publish; before that the page shows the names they will get
      const uploaded = new Map<string, string>();
      for (const ref of local) {
        const name = W.attachmentName(s.slug, ref);
        if (!v.publish) {
          uploaded.set(ref, `/.attachments/${name}`);
          continue;
        }
        const r = await dpek(ctx, ["wiki", "attach", "--file", join(s.folder, ref), "--name", name, "--page", root, ...wikiFlags, "--json"]);
        if (r.code !== 0) throw failed(r, `uploading ${ref}`);
        const j = jsonOf<{ path?: string; name?: string }>(r, `uploading ${ref}`);
        uploaded.set(ref, j.path ?? `/.attachments/${j.name ?? name}`);
      }
      // the icons: one upload for the whole series, after that every page points at the same files
      const icons = iconsOf(ctx, s);
      const newIcons = iconsIn(md).filter((x) => !icons[x]);
      if (v.publish)
        for (const x of newIcons) {
          const file = join(tmp, iconFile(x));
          writeFileSync(file, iconPng(x));
          const r = await dpek(ctx, ["wiki", "attach", "--file", file, "--name", iconFile(x), "--page", root, "--keep", ...wikiFlags, "--json"]);
          if (r.code !== 0) throw failed(r, `uploading the icon ${x}`);
          const url = jsonOf<{ url?: string }>(r, `uploading the icon ${x}`).url;
          if (!url) throw new DpekError(`uploading the icon ${x}: the wiki gave no address for it`);
          icons[x] = url.replace(/&/g, "&amp;");
        }
      let content = withIcons(W.withAttachments(md, uploaded), icons);
      // the solution of the lesson: its files as one zip, under a name that changes with them
      const solution = W.solutionFiles(s.folder);
      if (solution.length && W.SOLUTION_LINK.test(md)) {
        const name = W.solutionName(s.slug, s.folder, solution);
        let to = `/.attachments/${name}`;
        if (v.publish && !md.includes(to)) {
          const { default: JSZip } = await import("jszip");
          const zip = new JSZip();
          for (const f of solution) zip.file(f, readFileSync(join(s.folder, "solution", f)));
          const file = join(tmp, name);
          writeFileSync(file, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
          const r = await dpek(ctx, ["wiki", "attach", "--file", file, "--name", name, "--page", root, ...wikiFlags, "--json"]);
          if (r.code !== 0) throw failed(r, "uploading the solution");
          to = jsonOf<{ path?: string }>(r, "uploading the solution").path ?? to;
        }
        content = content.replace(W.SOLUTION_LINK, `](${to})`);
      }
      const body = join(tmp, "page.md");
      writeFileSync(body, content, "utf8");

      if (!v.publish) {
        const d = await dpek(ctx, ["wiki", "update", "--page", page, "--body-file", body, ...wikiFlags, ...confirmed]);
        if (d.code !== 0) throw failed(d, `the diff of ${page}`);
        return out(
          { id: s.slug, page, published: false, images: [...uploaded].map(([ref, to]) => ({ ref, to })), lost, diff: d.out },
          [`${s.slug} -> ${page} (not published, pass --publish)`, ...[...uploaded].map(([ref, to]) => `  ${ref} -> ${to}`), ...newIcons.map((x) => `  icons/${x}.png -> /.attachments/${iconFile(x)}`), ...lost.map((x) => `  ! dropped from the live page: ${x}`), d.out].join(NL),
        );
      }

      const write = async (path: string, file: string, what: string) => {
        const r = await dpek(ctx, ["wiki", "update", "--page", path, "--body-file", file, "--publish", ...wikiFlags, ...confirmed]);
        if (r.code !== 0) throw failed(r, what);
        return r;
      };
      // a page of its own (one workshop, a series): the index /Workshops first when it is not there yet
      const indexFile = join(tmp, "index.md");
      let index: string | undefined;
      if (!seriesPage) {
        const read = await dpek(ctx, ["wiki", "read", "--page", root, "--out", indexFile, ...wikiFlags, "--json"]);
        if (read.code !== 0 && !notFound(read)) throw failed(read, `reading ${root}`);
        index = read.code === 0 ? readFileSync(indexFile, "utf8") : undefined;
        if (index === undefined) {
          writeFileSync(indexFile, W.newIndex(s.lang), "utf8");
          await write(root, indexFile, `making the index page ${root}`);
        }
      }
      const pub = await write(page, body, `publishing ${page}`);
      W.writeState(ctx.env, { ...s, page, sourceHash: W.hashOf(md), publishedHash: W.hashOf(content), ...(Object.keys(icons).length ? { icons } : {}) });
      shareIcons(ctx, s, icons);
      W.markPlaced(s.folder, local);

      // its row: in the index, or in the route of its series (the series' own work folder follows, so its next publish keeps it)
      let row = "";
      if (!seriesPage) {
        writeFileSync(indexFile, W.withIndexRow(index, s.lang, page, s.title, W.metaOf(md)), "utf8");
        const r = await dpek(ctx, ["wiki", "update", "--page", root, "--body-file", indexFile, "--publish", ...wikiFlags, ...confirmed]);
        row = r.code === 0 ? `index ${root}: row for ${s.title}` : `the index ${root} was not updated: ${(r.err || r.out).trim().split(NL).pop()}`;
      } else if (kind === "lesson" && !W.takesRow(readFileSync(overviewFile, "utf8"), s.lang)) {
        row = `${seriesPage} has its parts in a table, no row per lesson: check that the time of this part there still holds`;
      } else if (kind === "lesson") {
        const label = `${s.nr} · ${s.title}`;
        const ends = W.endsWith(md, s.lang);
        const time = W.metaOf(md).time;
        const previous = readFileSync(overviewFile, "utf8");
        const next = W.withRouteRow(previous, s.lang, page, label, time, ends);
        writeFileSync(overviewFile, next, "utf8");
        const r = await dpek(ctx, ["wiki", "update", "--page", seriesPage, "--body-file", overviewFile, "--publish", ...wikiFlags, ...confirmed]);
        if (r.code === 0) {
          const series = W.readState(ctx.env, s.series!);
          const seriesFile = join(series.folder, "page.md");
          const source = readFileSync(seriesFile, "utf8");
          const updated = W.withRouteRow(source, s.lang, page, label, time, ends);
          writeFileSync(seriesFile, updated, "utf8");
          // Updating a row does not publish other local edits or pull unrelated wiki edits.
          const synced = series.sourceHash === W.hashOf(source) && series.publishedHash === W.hashOf(previous);
          W.writeState(ctx.env, { ...series, publishedHash: W.hashOf(next), sourceHash: synced ? W.hashOf(updated) : undefined });
          row = `route of ${seriesPage}: row for ${label}`;
        } else row = `the route of ${seriesPage} was not updated: ${(r.err || r.out).trim().split(NL).pop()}`;
      }
      const reg = W.registerView(s.folder);
      const report = W.reportOf(s.folder);
      return out(
        { id: s.slug, page, published: true, images: uploaded.size, row, register: reg.counts, report },
        [
          `published ${page} with ${uploaded.size} image(s)`,
          pub.out,
          row,
          reg.shots.length ? W.reportLine(report, s.lang) : "",
          "now check it live (1280 px and 360-390 px): images load, steps in order, answers open with Enter and close with Space, code copies,",
          `links work; then dpek workshop shot --id ${s.slug} --shot <id> --status gecontroleerd for each screenshot you saw live`,
        ]
          .filter(Boolean)
          .join(NL),
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  if (sub === "record") {
    const s = id();
    if (typeof v.run !== "string" || !v.run.trim()) throw new DpekError('which command? --run "<command>"');
    if (typeof v.step !== "string" || !/^(\d|result)$/.test(v.step)) throw new DpekError("which step of the page? --step 1 to 6, or --step result");
    const x = { step: v.step, run: v.run.trim(), expect: ((p.values.expect as string[] | undefined) ?? []).map((e) => e.trim()).filter(Boolean) };
    if (!x.expect.length) throw new DpekError('what does it prove? --expect "<a count or a status the output holds>" (once or more)');
    const all = R.record(s.folder, x, runner.exec(x.run, ctx.cwd, ctx.env));
    return out({ id: s.slug, recorded: x, commands: all.length }, `${s.slug}: recorded for step ${x.step}, ${x.expect.length} fact(s) hold; ${all.length} command(s) in all`);
  }

  if (sub === "retest") {
    const s = id();
    const steps = R.readSteps(s.folder);
    if (!steps.length) throw new DpekError(`nothing is recorded for ${s.slug}: dpek workshop record --id ${s.slug} --step <N> --run "<command>" --expect "<count>"`);
    if (!v.yes) return out({ id: s.slug, steps, ran: false }, [`${steps.length} command(s) of ${s.slug}, to run in ${ctx.cwd}:`, ...steps.map((x) => `  step ${x.step}: ${x.run}  (expects ${x.expect.join(", ")})`), `run them: dpek workshop retest --id ${s.slug} --yes`].join(NL));
    const results: (R.Recorded & { failures: string[]; tail?: string })[] = [];
    for (const x of steps) {
      const ran = runner.exec(x.run, ctx.cwd, ctx.env);
      const failures = R.failuresOf(ran, x.expect);
      results.push({ ...x, failures, ...(failures.length ? { tail: ran.out.trim().split(NL).slice(-8).join(NL) } : {}) });
      if (failures.length) break; // the next step builds on this one
    }
    const bad = results.find((r) => r.failures.length);
    const lines = results.map((r) => `  ${r.failures.length ? "✗" : "✓"} step ${r.step}: ${r.run}${r.failures.length ? `: ${r.failures.join("; ")}${NL}${r.tail}` : ""}`);
    if (bad) {
      out({ id: s.slug, ran: true, passed: false, results }, [`${s.slug}: the workshop no longer works as written`, ...lines, ...(results.length < steps.length ? [`  ${steps.length - results.length} command(s) after it did not run`] : [])].join(NL));
      throw new DpekError(`${s.slug} step ${bad.step} fails: correct the page or the platform; the date on the page stays as it was`);
    }
    const pageFile = join(s.folder, "page.md");
    const date = R.dateOf(now, s.lang);
    const before = readFileSync(pageFile, "utf8");
    const dated = R.withTested(before, s.lang, date);
    if (dated !== before) writeFileSync(pageFile, dated, "utf8");
    const dbt = steps.some((x) => /\bdbt\b/.test(x.run)) ? R.dbtVersion(runner.exec("dbt --version", ctx.cwd, ctx.env)) : undefined;
    const { folder: _folder, ...state } = s;
    W.writeState(ctx.env, { ...state, testedWith: dbt ? { dbt } : {}, testedAt: new Date(now).toISOString().slice(0, 10) });
    // a lesson shows no date of its own: the day is kept with the work folder, and the series page has the date of the series
    const where = R.testedOn(dated) !== undefined ? `  page.md now says tested ${date}: dpek workshop publish --id ${s.slug} --publish` : `  tested ${date}: kept with the work folder (the page shows no date of its own; "${W.SECTIONS[s.lang].tested}" is on the page of the series)`;
    return out({ id: s.slug, ran: true, passed: true, date, dbt, results }, [`${s.slug}: all ${results.length} command(s) hold`, ...lines, where].join(NL));
  }

  if (sub === "stale") {
    const days = v.days === undefined ? 90 : Number(v.days);
    if (!Number.isInteger(days) || days < 1) throw new DpekError("--days is a number of days, e.g. 90");
    const all = W.listStates(ctx.env).filter((x) => x.publishedHash);
    if (!all.length) return out({ days, workshops: [] }, "no workshop was published from this PC");
    const dbt = all.some((x) => x.testedWith?.dbt) ? R.dbtVersion(runner.exec("dbt --version", ctx.cwd, ctx.env)) : undefined;
    const tmp = mkdtempSync(join(tmpdir(), "dpek-workshop-"));
    try {
      const rows: { id: string; page: string; why: string[] }[] = [];
      for (const x of all) {
        const page = pageOf(ctx, x, parent());
        const file = join(tmp, "live.md");
        const r = await dpek(ctx, ["wiki", "read", "--page", page, "--out", file, ...wikiFlags, "--json"]);
        if (r.code !== 0 && !notFound(r)) throw failed(r, `reading ${page}`);
        const live = r.code === 0 ? readFileSync(file, "utf8") : undefined;
        rows.push({ id: x.slug, page, why: R.staleness(x, { live, changed: live !== undefined && W.hashOf(live) !== x.publishedHash, steps: R.readSteps(W.folderOf(ctx.env, x.slug)).length, now, days, dbt }) });
      }
      const old = rows.filter((r) => r.why.length);
      return out({ days, workshops: rows }, [`${old.length} of ${rows.length} published page(s) need a look`, ...old.map((r) => `  ${r.id}: ${r.why.join("; ")}`), ...(old.length ? ["test one again: dpek workshop retest --id <slug>"] : [])].join(NL));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  if (sub === "session") {
    if (typeof v.series !== "string") throw new DpekError("which series? --series <slug> (dpek workshop list)");
    const series = W.readState(ctx.env, v.series.trim());
    if (W.kindOf(series) !== "overview") throw new DpekError(`${series.slug} is not a series: a session is made of the lessons of one`);
    const S = await import("../lib/workshopSession.js");
    const mins = (x: unknown, flag: string, or: number) => {
      if (x === undefined) return or;
      const n = Number(x);
      if (!Number.isInteger(n) || n < 0 || n > 120) throw new DpekError(`${flag} is minutes, 0 to 120`);
      return n;
    };
    const o = { start: S.startOf(typeof v.start === "string" ? v.start : "09:30"), pause: mins(v.pause, "--pause", 15), slack: mins(v.slack, "--slack", 15), lang: series.lang };
    const states = W.listStates(ctx.env).filter((x) => x.series === series.slug);
    const lessonStates = states.filter((x) => W.kindOf(x) === "lesson");
    if (!lessonStates.length) throw new DpekError(`series ${series.slug} has no lessons on this PC: dpek workshop start --series ${series.slug} --title "<lesson>"`);
    const root = parent();
    const tmp = mkdtempSync(join(tmpdir(), "dpek-workshop-"));
    try {
      // the text on the wiki is what the participants read; a draft is for looking at the slides before publishing
      const absent: string[] = [];
      const read = async (x: W.WorkshopState): Promise<{ md: string; url?: string; project?: string; wikiId?: string }> => {
        const page = pageOf(ctx, x, root);
        if (v.draft) return { md: readFileSync(join(W.folderOf(ctx.env, x.slug), "page.md"), "utf8") };
        const file = join(tmp, `${x.slug}.md`);
        const r = await dpek(ctx, ["wiki", "read", "--page", page, "--out", file, ...wikiFlags, "--json"]);
        if (notFound(r)) {
          absent.push(`${page} (dpek workshop publish --id ${x.slug})`);
          return { md: "" };
        }
        if (r.code !== 0) throw failed(r, `reading ${page}`);
        const j = jsonOf<{ url?: string; project?: string; wikiId?: string }>(r, `reading ${page}`);
        return { md: readFileSync(file, "utf8"), url: j.url, project: j.project, wikiId: j.wikiId };
      };
      const overview = await read(series);
      const pages: (Awaited<ReturnType<typeof read>> & { s: W.WorkshopState })[] = [];
      for (const x of lessonStates) pages.push({ ...(await read(x)), s: x });
      const guide = states.find((x) => W.kindOf(x) === "guide" && x.page);
      const guideUrl = guide && !v.draft ? (await read(guide)).url : undefined;
      if (absent.length) throw new DpekError([`not on the wiki yet, so there is nothing for the participants to follow:`, ...absent.map((a) => `  ${a}`), "or --draft to see the slides from the work folders"].join(NL));
      // the real screenshots: from the work folder, else from the wiki itself
      const isPng = (f: string) => existsSync(f) && readFileSync(f).subarray(1, 4).toString("latin1") === "PNG";
      const local = (x: W.WorkshopState, ref: string) => join(W.folderOf(ctx.env, x.slug), "images", `${W.shotIdOf(decodeURIComponent(ref), x.slug)}.png`);
      const fetched = new Map<string, string>();
      for (const x of pages)
        for (const { ref } of W.imagesOf(x.md)) {
          if (!ref.startsWith("/.attachments/") || fetched.has(ref) || isPng(local(x.s, ref)) || !x.project || !x.wikiId) continue;
          const r = await dpek(ctx, ["wiki", "browse", "attachment", "--project", x.project, "--wiki", x.wikiId, "--ref", decodeURIComponent(ref)]);
          const f = r.code === 0 ? jsonOf<{ file?: string }>(r, ref).file : undefined;
          if (f && isPng(f)) fetched.set(ref, f);
        }
      const lessons = pages.map((x) =>
        S.readLesson(
          {
            nr: x.s.nr ?? "",
            title: x.s.title,
            md: x.md,
            url: x.url,
            imageFile: (ref) => {
              const f = local(x.s, ref);
              return isPng(f) ? f : fetched.get(ref);
            },
          },
          series.lang,
        ),
      );
      const dir = join(series.folder, "session");
      const file = join(dir, "session.json");
      mkdirSync(dir, { recursive: true });
      if (!existsSync(file)) {
        writeFileSync(file, JSON.stringify(S.skeleton(lessons, series.lang), null, 2) + NL, "utf8");
        return out({ id: series.slug, file, ready: false }, [`${file} is ready to fill in: keywords for the slides (at most ${S.WORDS.line} words a line, no sentences), a question with its answer, and what the facilitator says`, "everything else (times, pictures, assignments, links, what goes wrong) comes from the wiki", `then again: dpek workshop session --series ${series.slug}`].join(NL));
      }
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(file, "utf8"));
      } catch (e) {
        throw new DpekError(`${file} is not JSON: ${(e as Error).message}`);
      }
      const errors = S.checkText(raw, lessons);
      const wordy = S.wordyFlow(S.flowOf(overview.md, series.lang));
      if (wordy.length) errors.push(...wordy.map((c) => `the overview page, "${W.SECTIONS[series.lang].ours}": '${c}' is a sentence: at most ${S.WORDS.line} words`));
      if (errors.length) throw new DpekError([`fix ${file}:`, ...errors.map((e) => `  ✗ ${e}`)].join(NL));
      const slots = S.schedule(lessons, o);
      const goal = S.plain((overview.md.replace(/\r\n/g, "\n").split(/\n\s*\n/).find((b) => b.trim() && !/^\s*(#|>|\||:::|!\[|\[\[|<)/.test(b)) ?? "").trim());
      const session = { title: series.title, goal, lang: series.lang, flow: S.flowOf(overview.md, series.lang), url: overview.url, guideUrl, lessons, text: raw as SessionText, slots };
      const nl = series.lang === "nl";
      const files = { slides: join(dir, nl ? "dias.pptx" : "slides.pptx"), runSheet: join(dir, nl ? "draaiboek.md" : "run-sheet.md"), invitation: join(dir, nl ? "uitnodiging.md" : "invitation.md") };
      // the team's own PowerPoint: --template, else team.yaml workshop.slides, a path in the repository
      const template = await slidesTemplate(ctx, typeof v.template === "string" ? v.template : undefined);
      const { deck } = await import("../lib/sessionDeck.js");
      await writeDeck(files.slides, template, (house) => deck(session, house));
      writeFileSync(files.runSheet, S.runSheet(session), "utf8");
      writeFileSync(files.invitation, S.invitation(session), "utf8");
      const total = S.totalOf(slots);
      const end = S.clock(o.start + total);
      const notes = [
        ...lessons.flatMap((l) => l.missing.map((m) => `lesson ${l.nr}: no picture for ${m}: it is not on this PC or the wiki, or not a PNG`)),
        ...lessons.filter((l, i) => !l.solution && i < lessons.length - 1).map((l) => `lesson ${l.nr} has no files to download: who is not done in time cannot go on`),
        ...lessons.filter((l) => !l.picture).map((l) => `lesson ${l.nr} has no screenshot of the environment: the slides show none`),
        ...lessons.filter((l) => !l.theory.concepts.length).map((l) => `lesson ${l.nr} explains no key concept (${series.lang === "nl" ? '<span title="Een ... is een ..."> met het info-icoon, waar je het nodig hebt' : '<span title="A ... is a ..."> with the info icon, where it is needed'}): its theory slide is left out`),
        ...lessons.filter((l) => !l.extra).map((l) => `lesson ${l.nr} has no extra exercise for who is done early`),
        ...(session.flow || !W.takesRow(overview.md, series.lang) ? [] : [`the overview page has no "${W.SECTIONS[series.lang].ours}" with a Mermaid row: the session shows the tool, not how the team uses it`]),
        ...(total > 240 ? [`${Math.round(total / 6) / 10} hours is long for one session: two sessions, or fewer lessons`] : []),
        ...(v.draft ? ["a draft: no links to the wiki yet; run it again without --draft after publishing"] : []),
      ];
      return out(
        { id: series.slug, ready: true, from: clockOf(slots), to: end, minutes: total, files, slots, notes },
        [`session ${series.title}: ${clockOf(slots)} - ${end}, ${lessons.length} lesson(s), ${lessons.length * 2 + 4 + (session.flow ? 1 : 0) + lessons.filter((l) => l.theory.concepts.length).length} slides${template ? ` in ${basename(template)}` : ""}`, `  slides      ${files.slides}`, `  run sheet   ${files.runSheet}  (for the facilitator: the answers are in it)`, `  invitation  ${files.invitation}`, ...notes.map((n) => `  ! ${n}`)].join(NL),
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  if (sub === "cleanup") {
    const s = id();
    const ws = await branchWorkspace(ctx);
    const items = await itemsOf(ctx, ws.id, s.prefix);
    if (!v.yes)
      return out(
        { id: s.slug, workspace: ws, items: items.map((i) => ({ name: i.displayName, type: i.type, id: i.id })), deleted: false },
        items.length ? [`${items.length} item(s) of ${s.slug} in ${ws.name}:`, ...items.map((i) => `  ${i.type} ${i.displayName}`), `delete them after the user's yes: dpek workshop cleanup --id ${s.slug} --yes`].join(NL) : `no item of ${s.slug} (prefix ${s.prefix}) in ${ws.name}`,
      );
    const done: { name: string; ok: boolean; why?: string }[] = [];
    for (const i of items) {
      const r = await dpek(ctx, ["fabric", "item", "delete", "--workspace", ws.id, "--item", i.id, "--yes"]);
      done.push({ name: i.displayName, ok: r.code === 0, ...(r.code === 0 ? {} : { why: (r.err || r.out).trim().split(NL).pop() }) });
    }
    const bad = done.filter((d) => !d.ok);
    out({ id: s.slug, workspace: ws, deleted: done }, [`${done.length - bad.length} of ${done.length} item(s) of ${s.slug} deleted in ${ws.name}`, ...bad.map((b) => `  not deleted: ${b.name}: ${b.why}`)].join(NL));
    if (bad.length) throw new DpekError(`${bad.length} item(s) were not deleted (above)`);
    return;
  }

  throw new DpekError(`usage:${NL}${WORKSHOP_USAGE}`);
}
