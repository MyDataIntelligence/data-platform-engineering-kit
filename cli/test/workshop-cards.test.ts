import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runner } from "../src/commands/workshop.js";
import * as B from "../src/lib/workshopBlocks.js";
import { readPng } from "../src/lib/png.js";
import * as R from "../src/lib/workshopRetest.js";
import * as S from "../src/lib/workshopSession.js";
import * as W from "../src/lib/workshop.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

// The form of a workshop page (docs/workshop.md, "The form"): assignments in a frame, the fixed HTML blocks, the icons and
// the tooltips. The shipped templates and examples, the check, the reading, and what publish and pull do with the icons.

const realDpek = runner.dpek;
afterEach(() => {
  runner.dpek = realDpek;
});

/** The icons every page of the form uses; the others are there for a page that needs them. */
const BASE = ["info", "globe", "monitor", "image"];
const LESSON = W.exampleFor("nl", "lesson")!;
const OVERVIEW = W.exampleFor("nl", "overview")!;
const FILES = ["seeds/ritten.csv", "models/ritten_per_station.sql"];

function fill(folder: string, md: string, files: string[]): string {
  mkdirSync(join(folder, "images"), { recursive: true });
  for (const im of W.imagesOf(md)) {
    writeFileSync(join(folder, im.ref), Buffer.alloc(2048));
    W.setShot(folder, { shot: W.shotIdOf(im.ref), step: "opdracht", evidence: "DEV, gecontroleerde run" });
  }
  for (const f of files) {
    mkdirSync(join(folder, "solution", f, ".."), { recursive: true });
    writeFileSync(join(folder, "solution", f), "x");
  }
  return folder;
}

function swap(md: string, from: string | RegExp, to: string): string {
  const next = md.replace(from, to);
  if (next === md) throw new Error(`nothing to replace: ${from}`);
  return next;
}

const check = (md: string, o: { nr?: string; files?: string[]; kind?: W.Kind; lang?: W.Lang } = {}) => {
  const r = W.checkWorkshop(md, o.lang ?? "nl", fill(tmp("dpek-cards-"), md, o.files ?? FILES), o.kind ?? "lesson", undefined, o.nr ?? "02");
  return { text: r.lines.join("\n"), errors: r.errors, remarks: r.lines.filter((l) => /^\s*[✗!]/.test(l)) };
};

describe("the shipped templates and examples", () => {
  it("the examples pass their own check without a remark, in both languages", () => {
    const nl = check(LESSON);
    expect(nl.remarks, nl.text).toEqual([]);
    for (const x of ["✓ 3 opdracht(en)", "i 3 begrip(pen) uitgelegd", "in de vaste opmaak", "i iconen: monitor, info, globe, image"]) expect(nl.text).toContain(x);
    const en = check(W.exampleFor("en", "lesson")!, { lang: "en", files: ["seeds/rides.csv", "models/rides_per_station.sql"] });
    expect(en.remarks, en.text).toEqual([]);
    for (const lang of ["nl", "en"] as const) {
      const r = check(W.exampleFor(lang, "overview")!, { lang, kind: "overview", files: [] });
      expect(r.remarks, r.text).toEqual([]);
    }
  });

  it("each template has the fixed blocks, closed assignments and no title line, and is not ready as it is", () => {
    for (const lang of ["nl", "en"] as const) {
      const lesson = W.templateFor(lang, "lesson");
      const single = W.templateFor(lang, "single");
      for (const style of Object.values(B.BLOCKS)) expect(lesson).toContain(`<div style="${style}">`);
      expect(B.iconsIn(lesson).sort()).toEqual([...BASE].sort());
      expect(W.stepsOf(lesson, lang).map((s) => [s.label, s.open])).toEqual([[`${W.CARDS[lang].task} 1`, false], [`${W.CARDS[lang].task} 2`, false]]);
      // one workshop of one page: its level and time on top, the day of the test at the end, no part that ends
      expect(single.startsWith(lang === "nl" ? "<small><Beginner|Gevorderd> · <NN> min</small>" : "<small><Beginner|Advanced> · <NN> min</small>")).toBe(true);
      expect(single.trimEnd().endsWith(lang === "nl" ? "<small>Laatst getest: <datum></small>" : "<small>Last tested: <date></small>")).toBe(true);
      expect(single).not.toMatch(/## (Einde van|End of)|vorige les|previous lesson\]/);
      for (const kind of ["lesson", "single", "overview", "guide", "extras"] as const) {
        const t = W.templateFor(lang, kind);
        expect(t).not.toMatch(/^#\s/m);
        const r = W.checkWorkshop(t, lang, tmp(), kind);
        expect(r.errors, `${lang} ${kind}`).toBeGreaterThan(0);
        // only what is to be filled in: the layout of the template itself is right
        expect(r.lines.filter((l) => /eigen stijl|style of its own|<div|kader|frame/.test(l)), `${lang} ${kind}`).toEqual([]);
      }
    }
  });
});

describe("the check of a page of assignments", () => {
  it("where a page differs from the form is a ! line, never a refusal", () => {
    const cases: [string, string][] = [
      [swap(LESSON, /^<small>Training[^\n]*\n\n/, ""), "! geen kleine regel bovenaan met de duur"],
      [swap(LESSON, /^In \[01 · [^\n]*\n\n/m, ""), "! geen inleiding onder de bovenste regel"],
      [swap(LESSON, "[01 · Maak je project klaar](/Workshops/dbt%20in%20Fabric/01%20Maak%20je%20project%20klaar)", "de vorige les"), '! de inleiding of "Vooraf nodig" linkt niet naar de vorige les'],
      [swap(LESSON, "<details>\n<summary><strong>Opdracht 1", "<details open>\n<summary><strong>Opdracht 1"), "! Opdracht 1 staat open"],
      [swap(LESSON, "Opdracht 3 · Bouw", "Opdracht 4 · Bouw"), "! de opdrachten zijn genummerd 1, 2, 4"],
      [swap(LESSON, "### 1.2 Vul", "### 2.2 Vul"), "! Opdracht 1: deelstap 2.2 heeft het nummer van een andere opdracht"],
      [swap(LESSON, "In deze opdracht maak je een seed", "Je maakt een seed"), '! Opdracht 1: begint niet met "In deze opdracht ..."'],
      // every assignment explains its difficult words behind an info icon
      [swap(LESSON, /<span title="Een seed[^>]*><img[^>]*><\/span> /, ""), "! Opdracht 1: geen tooltip"],
      [swap(LESSON, `<div style="${B.BLOCKS.card}">`, '<div style="border:1px solid red;">'), "een <div> met een eigen stijl"],
      [swap(LESSON, /<div style="border:1px[^>]*>\n\n(<details>\n<summary><strong>Opdracht 1[\s\S]*?<\/details>\n\n)<\/div>\n\n(?=<div style="border:1px)/, "$1"), "! Opdracht 1: staat niet in het kader"],
      [swap(LESSON, /<div style="border-left[^>]*>\n\n(\*\*Verwacht resultaat:\*\* `seeds[^\n]*)\n\n<\/div>/, "$1"), '! Opdracht 1: "**Verwacht resultaat:**" staat niet in de groene balk'],
    ];
    for (const [md, line] of cases) {
      const r = check(md);
      expect(r.text, line).toContain(line);
      expect(r.errors, `${line}\n${r.text}`).toBe(0);
    }
    // a check behind the green line closes an assignment too, and a lesson can do without a download of its own
    expect(check(swap(LESSON, "**Verwacht resultaat:** `seeds", "Controle: `seeds")).remarks).toEqual([]);
    expect(check(swap(LESSON, /^\[Optioneel: download[^\n]*\n\n/m, ""), { files: [] }).remarks).toEqual([]);
  });

  it("what the wiki would show broken is refused", () => {
    const cases: [string, string][] = [
      [swap(LESSON, "\n</div>\n\n## Einde", "\n## Einde"), "keer </div>: de rest van de pagina valt in het verkeerde kader"],
      [swap(LESSON, `<div style="${B.BLOCKS.bar}">\n\n`, `<div style="${B.BLOCKS.bar}">\n`), "na <div ...> hoort een lege regel"],
      [swap(LESSON, "icons/globe.png", "icons/rocket.png"), "✗ icons/rocket.png bestaat niet: info, globe, monitor, image, download"],
      [swap(LESSON, /<span title="Een seed[^"]*">/, '<span title="">'), "een tooltip zonder uitleg"],
      [swap(LESSON, "**Let op:** Bouw", "⚠️ Bouw"), "is een smiley: gebruik een icoon van de vorm"],
      [swap(LESSON, "Je tabel telt", "🎉 Je tabel telt"), "is een smiley"],
      [swap(LESSON, "Opdracht 1 · Maak de invoer", "Opdracht 1 · <wat je doet>"), '"<wat je doet>" is nog niet ingevuld'],
    ];
    for (const [md, line] of cases) {
      const r = check(md);
      expect(r.text).toContain(line);
      expect(r.errors, r.text).toBeGreaterThan(0);
    }
    // a <div> in a code block is the reader's text
    expect(check(swap(LESSON, "### 1.2 Vul", "```html\n<div>\n```\n\n### 1.2 Vul")).errors).toBe(0);
  });

  it("the page of a series needs its parts with their time, a start link and the day it was tested", () => {
    const o = { kind: "overview" as const, files: [] };
    expect(check(swap(OVERVIEW, "## Wat ga je leren?", "## Programma"), o).text).toContain('✗ geen "## Wat ga je leren?"');
    expect(check(swap(OVERVIEW, /<small>Laatst getest[^\n]*/, ""), o).text).toContain("✗ geen regel \"<small>Laatst getest");
    expect(check(swap(OVERVIEW, /^\[Start met[^\n]*\n\n/m, ""), o).text).toContain("! geen link naar de eerste les");
  });
});

describe("reading a page of assignments", () => {
  it("time, level, day, introduction, end result, concepts from the tooltips, extra assignment", () => {
    expect(W.metaOf(LESSON)).toEqual({ time: "25 min", level: "", tested: "" });
    expect(W.metaOf(OVERVIEW)).toEqual({ time: "Basisroute 70 minuten", level: "Beginner", tested: "14 december 2026" });
    expect(W.introOf(LESSON, "nl")).toMatch(/^In \[01 · Maak je project klaar\]/);
    expect(W.endsWith(LESSON, "nl")).toBe("De tabel ritten_per_station heeft twee rijen: Centrum met 2 ritten en 42 minuten, Haven met 1 rit en 18 minuten.");
    expect(W.keyConceptsOf(LESSON, "nl").map((c) => [c.name, c.where])).toEqual([["Seed", "Opdracht 1"], ["Build", "Opdracht 3"], ["Lakehouse", "Opdracht 3"]]);
    expect(W.extraOf(LESSON, "nl")).toMatchObject({ folded: true, question: expect.stringContaining("vierde rit"), answer: expect.stringMatching(/^Drie rijen\./) });
    // the last expected result of an assignment closes it
    const two = "**Verwacht resultaat:** eerst dit.\n\ntekst\n\n**Verwacht resultaat:** daarna dat.\n";
    expect(W.expectedOf(two, "nl")).toBe("daarna dat.");
  });

  it("the slides name the assignments as the page does", () => {
    const l = S.readLesson({ nr: "02", title: "Bouw je eerste model", md: LESSON, url: "https://wiki.test/02", imageFile: () => undefined }, "nl");
    expect(l).toMatchObject({ minutes: 25, steps: 3, stepName: "Opdracht", folded: true, doneWhen: "Twee rijen: Centrum met 2 ritten en 42 minuten, Haven met 1 rit en 18 minuten." });
  });

  it("a retest writes the day as the page writes it, and it reads back", () => {
    const at = new Date(2027, 2, 5).getTime();
    const next = R.withTested(OVERVIEW, "nl", R.dateOf(at, "nl"));
    expect(next).toContain("<small>Laatst getest: 5 maart 2027</small>");
    expect(R.testedOn(next)).toBe(at);
    const en = R.withTested(W.exampleFor("en", "overview")!, "en", R.dateOf(at, "en"));
    expect(en).toContain("<small>Last tested: 5 March 2027</small>");
    expect(R.testedOn(en)).toBe(at);
    // what was tested stays with the date
    expect(R.withTested("<small>Laatst getest: 1 mei 2026 (lessen 02-04)</small>\n", "nl", "05-03-2027")).toBe("<small>Laatst getest: 5 maart 2027 (lessen 02-04)</small>\n");
  });
});

describe("the icons", () => {
  it("are PNGs of one size with a use each and their licence, and a page comes back from the wiki as it was", () => {
    const names = B.iconNames();
    expect(names.slice(0, 4)).toEqual(BASE);
    expect(names.length).toBeGreaterThan(20);
    expect(new Set(names).size).toBe(names.length);
    // the form names each one, so nobody has to read the file with the drawings
    const form = readFileSync(join(__dirname, "..", "..", "skills", "workshop", "references", "form.md"), "utf8");
    for (const x of names) {
      expect(form, x).toContain(`| \`${x}\` |`);
      const file = join(tmp(), `${x}.png`);
      writeFileSync(file, B.iconPng(x));
      expect(readPng(readFileSync(file))).toMatchObject({ width: 64, height: 64 });
    }
    expect(B.iconLicence()).toMatch(/ISC License[\s\S]*The MIT License[\s\S]*-->$/);
    const urls = Object.fromEntries(BASE.map((x) => [x, `https://wiki.test/Items?path=%2F.attachments%2Fdbt-lucide-${x}-v1.png&amp;$format=octetStream`]));
    const live = B.withIcons(LESSON, urls);
    expect(live).not.toContain("icons/");
    expect(live.match(/<!-- Lucide/g)).toHaveLength(1);
    expect(B.withoutIcons(live)).toEqual({ md: LESSON, urls });
    expect(B.withIcons(B.withoutIcons(live).md, urls)).toBe(live);
    // an icon from the wider set goes the same way; a drawing dpek does not have keeps its address
    const more = '<img src="https://wiki.test/x-lucide-database-v1.png" alt=""/> <img src="https://wiki.test/x-lucide-rocket-v1.png" alt=""/>\n';
    expect(B.withoutIcons(more)).toEqual({ md: '<img src="icons/database.png" alt=""/> <img src="https://wiki.test/x-lucide-rocket-v1.png" alt=""/>\n', urls: { database: "https://wiki.test/x-lucide-database-v1.png" } });
    // a page without icons gets no licence and stays byte for byte
    expect(B.withIcons("tekst\n\n", urls)).toBe("tekst\n\n");
    expect(B.withoutIcons("tekst\n\n").md).toBe("tekst\n\n");
  });

  it("are uploaded once for a series, and a team's own icons are kept", async () => {
    const dir = tmp("dpek-cards-");
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    ctx.env.DPEK_CONFIG_HOME = join(dir, "config");
    const pages: Record<string, string> = {};
    const attached: string[] = [];
    runner.dpek = async (_c, argv) => {
      const of = (f: string) => argv[argv.indexOf(f) + 1];
      if (argv[1] === "read") {
        if (!(of("--page") in pages)) return { code: 1, out: "", err: "not found (404)" };
        writeFileSync(of("--out"), pages[of("--page")], "utf8");
      } else if (argv[1] === "update" && argv.includes("--publish")) pages[of("--page")] = readFileSync(of("--body-file"), "utf8");
      else if (argv[1] === "attach") {
        attached.push(of("--name"));
        return { code: 0, out: JSON.stringify({ path: `/.attachments/${of("--name")}`, url: `https://wiki.test/Items?path=%2F.attachments%2F${of("--name")}&$format=octetStream` }), err: "" };
      }
      return { code: 0, out: "{}", err: "" };
    };
    const go = async (...argv: string[]) => {
      lines.length = 0;
      errs.length = 0;
      expect(await main(["workshop", ...argv], ctx), `${argv.join(" ")}\n${lines.join("\n")}\n${errs.join("\n")}`).toBe(0);
      return lines.join("\n");
    };
    const series = JSON.parse(await go("series", "--title", "dbt in Fabric", "--lang", "nl", "--json"));
    writeFileSync(series.pageFile, OVERVIEW, "utf8");
    expect(await go("publish", "--id", series.slug)).toContain("icons/info.png -> /.attachments/dpek-lucide-info-v1.png");
    expect(attached).toEqual([]);
    await go("publish", "--id", series.slug, "--publish");
    expect(attached.sort()).toEqual(["dpek-lucide-globe-v1.png", "dpek-lucide-info-v1.png", "dpek-lucide-monitor-v1.png"]);
    expect(pages["/Workshops/dbt in Fabric"]).toContain('src="https://wiki.test/Items?path=%2F.attachments%2Fdpek-lucide-info-v1.png&amp;$format=octetStream"');
    expect(pages["/Workshops"]).toContain("| Basisroute 70 minuten | Beginner | 14 december 2026 |");

    const lesson = JSON.parse(await go("start", "--series", series.slug, "--nr", "02", "--title", "Bouw je eerste model", "--json"));
    writeFileSync(lesson.pageFile, LESSON, "utf8");
    fill(lesson.folder, LESSON, FILES);
    attached.length = 0;
    const before = pages["/Workshops/dbt in Fabric"];
    expect(await go("publish", "--id", lesson.slug, "--publish")).toContain("has its parts in a table, no row per lesson");
    expect(attached.filter((x) => x.includes("lucide"))).toEqual(["dpek-lucide-image-v1.png"]);
    expect(pages["/Workshops/dbt in Fabric"]).toBe(before);

    // pulled back it is the page of the work folder again, and nothing is uploaded for the next lesson
    await go("pull", "--id", lesson.slug);
    expect(readFileSync(lesson.pageFile, "utf8")).toContain('src="icons/image.png"');
    expect(W.readState(ctx.env, series.slug).icons).toHaveProperty("image");
    attached.length = 0;
    await go("publish", "--id", lesson.slug, "--publish");
    expect(attached.filter((x) => x.includes("lucide"))).toEqual([]);

    const extras = JSON.parse(await go("start", "--series", series.slug, "--extras", "--json"));
    expect(W.pagePath(extras)).toBe("/Workshops/dbt in Fabric/Extra’s");

    // a series that is on the wiki already, with icons under the team's own name: they stay
    pages["/Team/dbt"] = B.withIcons(OVERVIEW, { info: "https://team.test/dbt-lucide-info-v1.png", globe: "https://team.test/dbt-lucide-globe-v1.png", monitor: "https://team.test/dbt-lucide-monitor-v1.png" });
    const taken = JSON.parse(await go("series", "--title", "Bestaand", "--page", "/Team/dbt", "--lang", "nl", "--json"));
    await go("pull", "--id", taken.slug);
    await go("publish", "--id", taken.slug, "--publish");
    expect(attached.filter((x) => x.includes("lucide"))).toEqual([]);
    expect(pages["/Team/dbt"]).toContain("https://team.test/dbt-lucide-info-v1.png");
  });
});
