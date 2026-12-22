import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { runner } from "../src/commands/workshop.js";
import { writePng } from "../src/lib/png.js";
import * as W from "../src/lib/workshop.js";
import type * as R from "../src/lib/workshopRetest.js";
import * as S from "../src/lib/workshopSession.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp, write } from "./helpers.js";

// The form of a workshop page since the steps fold (docs/workshop.md, "The form"): the shipped templates and examples,
// what the check says of a page, how a page is read, and what publish, the slides and a retest make of it. The pages of
// before that form (a step per heading) are in workshop.test.ts: they are still read, and checked as they were.

const realDpek = runner.dpek;
const realExec = runner.exec;
afterEach(() => {
  runner.dpek = realDpek;
  runner.exec = realExec;
});

const ASSETS = join(__dirname, "..", "..", "skills", "workshop", "assets");
const asset = (name: string) => readFileSync(join(ASSETS, name), "utf8");
const LESSON = asset("example-lesson.md");
const OVERVIEW = asset("example-overview.md");
const FILES = ["seeds/ritten.csv", "models/ritten_per_station.sql"];

/** The images of a page in a work folder, each in the register, and its practice files. */
function fill(folder: string, md: string, files: string[] = []): string {
  mkdirSync(join(folder, "images"), { recursive: true });
  for (const im of W.imagesOf(md)) {
    writeFileSync(join(folder, im.ref), Buffer.alloc(2048));
    W.setShot(folder, { shot: W.shotIdOf(im.ref), step: "stap", evidence: "DEV, gecontroleerde run" });
  }
  for (const f of files) {
    mkdirSync(join(folder, "solution", f, ".."), { recursive: true });
    writeFileSync(join(folder, "solution", f), "x");
  }
  return folder;
}

/** A replacement that must find its text: a test of a page that did not change proves nothing. */
function swap(md: string, from: string | RegExp, to: string): string {
  const next = md.replace(from, to);
  if (next === md) throw new Error(`nothing to replace: ${from}`);
  return next;
}

const check = (md: string, o: { nr?: string; files?: string[]; kind?: W.Kind; lang?: W.Lang } = {}) => {
  const r = W.checkWorkshop(md, o.lang ?? "nl", fill(tmp("dpek-form-"), md, o.files ?? FILES), o.kind ?? "lesson", undefined, "nr" in o ? o.nr : "02");
  return { text: r.lines.join("\n"), errors: r.errors, remarks: r.lines.filter((l) => /^\s*[✗!]/.test(l)) };
};

describe("the shipped templates and examples", () => {
  it("the example lesson and the example overview pass their own check without a remark, in both languages", () => {
    const nl = check(LESSON);
    expect(nl.remarks, nl.text).toEqual([]);
    expect(nl.text).toContain("✓ de regel bovenaan zegt het deel, de les en de duur");
    expect(nl.text).toContain("✓ 3 stap(pen)");
    expect(nl.text).toContain("i 1 begrip(pen) uitgelegd op de plek waar je ze nodig hebt");
    const en = check(asset("example-lesson.en.md"), { lang: "en", files: ["seeds/rides.csv", "models/rides_per_station.sql"] });
    expect(en.remarks, en.text).toEqual([]);
    for (const [file, lang] of [["example-overview.md", "nl"], ["example-overview.en.md", "en"]] as const) {
      const r = check(asset(file), { lang, kind: "overview", files: [] });
      expect(r.remarks, `${file}\n${r.text}`).toEqual([]);
    }
  });

  it("a page has no title line; one workshop has the line with time, level and date where a lesson has its bold line", () => {
    for (const lang of ["nl", "en"] as const) {
      const lesson = W.templateFor(lang, "lesson");
      const single = W.templateFor(lang, "single");
      const from = `## ${W.SECTIONS[lang].before}`;
      expect(lesson.startsWith("**<")).toBe(true);
      expect(lesson).toContain(`**${W.SECTIONS[lang].previous}:**`);
      expect(single.startsWith(lang === "nl" ? "> Duur: <30-45> min" : "> Time: <30-45> min")).toBe(true);
      expect(single).not.toContain(W.SECTIONS[lang].previous);
      expect(single).toContain(`**${W.IN_THIS[lang][2]}:**`);
      // below the top the two are the same page
      expect(single.slice(single.indexOf(from))).toBe(lesson.slice(lesson.indexOf(from)));
      expect(W.stepsOf(lesson, lang).map((s) => [s.nr, s.open])).toEqual([[1, true], [2, false], [3, false]]);
      for (const kind of ["lesson", "single", "overview", "guide"] as const) {
        expect(W.templateFor(lang, kind)).not.toMatch(/^#\s/m);
        expect(W.checkWorkshop(W.templateFor(lang, kind), lang, tmp(), kind).errors, `${lang} ${kind}`).toBeGreaterThan(0);
      }
      expect(W.exampleFor(lang, "guide")).toBeUndefined();
      expect(W.exampleFor(lang, "overview")).toBe(asset(lang === "nl" ? "example-overview.md" : "example-overview.en.md"));
    }
    expect(W.checkWorkshop(W.templateFor("nl", "lesson"), "nl", tmp(), "lesson").lines.join("\n")).toContain('✗ regel 27: het codeblok "<taal>" is nog niet ingevuld');
  });
});

describe("the form of a page whose steps fold (dpek workshop check)", () => {
  it("where a page differs from the form is a ! line, never a refusal", () => {
    const cases: [string, string, { nr?: string; files?: string[] }?][] = [
      [swap(LESSON, "**dbt in Fabric · Les 2 van 4 · 25 min**\n\n", ""), "! geen vette regel bovenaan met de duur"],
      [`# 02 · Bouw je eerste model\n\n${LESSON}`, "! de wiki toont de paginanaam al als titel"],
      [swap(LESSON, "**In deze les:**", "**Wat we doen:**"), '! geen regel "**In deze les:** ..." bovenaan'],
      [swap(LESSON, /^\*\*Verwacht resultaat:\*\* De tabel[^\n]*\n\n/m, ""), '! geen regel "**Verwacht resultaat:** ..." bovenaan'],
      [swap(LESSON, /^\*\*Vorige les:\*\*[^\n]*\n\n/m, ""), "! geen overgang vanaf de vorige les"],
      [swap(LESSON, "## Vooraf nodig\n", ""), '! sectie "## Vooraf nodig" ontbreekt'],
      [swap(LESSON, "## Verder\n", "## Tot slot\n"), '! sectie "## Verder" ontbreekt'],
      [swap(LESSON, "<details open>", "<details>"), "! alleen Stap 1 hoort open te staan"],
      [swap(LESSON, "Stap 3 · Bouw", "Stap 4 · Bouw"), "! de stappen zijn genummerd 1, 2, 4"],
      [swap(LESSON, /> \*\*Verwacht resultaat:\*\* `seeds\/ritten\.csv`[^\n]*\n/, ""), '! Stap 1: geen "> **Verwacht resultaat:**"'],
      [swap(LESSON, /   <small><em>Staat[^\n]*\n/, ""), "! 1 afbeelding(en) zonder bijschrift eronder"],
      [swap(LESSON, "(images/02-01.png =480x)", "(images/02-01.png)"), "! images/02-01.png: geen breedte"],
      [swap(swap(LESSON, "<details>\n<summary><strong>Toon het antwoord</strong></summary>\n\n", ""), "met drie ritten begint.\n\n</details>\n", "met drie ritten begint.\n"), "! het antwoord van de extra oefening staat niet ingeklapt"],
      [swap(swap(LESSON, /: \[03 · Test je data\]\([^)]*\)\./, "."), /^Naslag: [^\n]*\n/m, ""), '! "Verder" noemt het vervolg niet met een link'],
      [LESSON, "! solution/extra/ritten-park.csv wordt op de pagina niet genoemd", { files: [...FILES, "extra/ritten-park.csv"] }],
      // the actions are there, the folds are not
      [LESSON.replace(/^<details[^\n]*\n<summary>[^\n]*<\/summary>\n\n/gm, "").replace(/^<\/details>\n\n?/gm, ""), "! de handelingen staan niet in inklapbare stappen"],
    ];
    for (const [md, line, o] of cases) {
      const r = check(md, o);
      expect(r.text, line).toContain(line);
      expect(r.errors, `${line}\n${r.text}`).toBe(0);
    }
    // the first lesson has no lesson before it, and lesson 00 is the preparation itself
    expect(check(swap(LESSON, /^\*\*Vorige les:\*\*[^\n]*\n\n/m, ""), { nr: "01" }).text).not.toContain("vorige les");
    expect(check(swap(LESSON, "## Vooraf nodig\n", ""), { nr: "00" }).text).not.toContain("Vooraf nodig");
    expect(check(swap(LESSON, /   <small><em>Staat[^\n]*\n/, "")).text).toContain("02-01.png");
  });

  it("what would be broken, unfinished or unsafe on the wiki is refused", () => {
    const bare = "**dbt in Fabric · Les 2 van 4 · 25 min**\n\n**In deze les:** Je leest.\n\n**Verwacht resultaat:** Niets.\n\n## Vooraf nodig\nNiets.\n\n## Verder\n[Terug](/Workshops/dbt).\n";
    const cases: [string, string | RegExp][] = [
      [bare, "✗ geen stap:"],
      [swap(LESSON, "Stap 1 · Maak de invoer", "Stap 1 · <wat je doet>"), '"<wat je doet>" is nog niet ingevuld'],
      [swap(LESSON, "```csv", "```<taal>"), 'het codeblok "<taal>" is nog niet ingevuld'],
      [swap(LESSON, "<summary><strong>Stap 2 · Tel de ritten per station</strong></summary>\n\n", "<summary><strong>Stap 2 · Tel de ritten per station</strong></summary>\n"), "na </summary> hoort een lege regel"],
      [swap(LESSON, "dbt build --select ritten+", "dpek fabric run --item ritten"), /✗ regel \d+: een dpek-commando, maar de lezer heeft geen dpek/],
    ];
    for (const [md, line] of cases) {
      const r = check(md, { files: md === bare ? [] : FILES });
      typeof line === "string" ? expect(r.text).toContain(line) : expect(r.text).toMatch(line);
      expect(r.errors, r.text).toBeGreaterThan(0);
    }
    // the download and its files go together, whatever the form
    expect(check(LESSON, { files: [] }).text).toContain("✗ de pagina linkt naar solution.zip, maar solution/ in de werkmap is leeg");
    expect(check(swap(LESSON, /^\[Optioneel: download het oefenpakket\][^\n]*\n\n/m, "")).text).toContain('✗ solution/ heeft bestanden, maar de pagina linkt er niet naar: "[Optioneel: download het oefenpakket](solution.zip)" onder "Vooraf nodig"');
    expect(check(swap(LESSON, /^\[Optioneel: download het oefenpakket\][^\n]*\n\n/m, ""), { files: [] }).text).toContain("! geen oefenpakket als download");
  });

  it("a page of before the steps folded is told so, and is checked as it was", () => {
    const old = "# 02 · Tabel\n> Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026\n\nOp deze pagina ga je een tabel maken.\n\n## Stap 1: De tabel staat er\n1. Draai `dbt run`.\n\n> **Verwacht resultaat:** klaar.\n";
    expect(W.isHeaded(old, "nl")).toBe(true);
    expect(W.isHeaded(LESSON, "nl")).toBe(false);
    const r = check(old, { files: [] });
    expect(r.text).toContain("i de stappen staan als koppen (de vorm van vóór de inklapbare stappen)");
    expect(r.text).toContain('✗ sectie "Opruimen" ontbreekt');
    expect(r.text).not.toContain("inklapbare stappen:");
  });
});

describe("reading a page", () => {
  it("the top, the steps, the concepts, the extra exercise and what goes wrong", () => {
    expect(W.stepsOf(LESSON, "nl").map((s) => [s.nr, s.title, s.open, s.folded])).toEqual([
      [1, "Maak de invoer", true, true],
      [2, "Tel de ritten per station", false, true],
      [3, "Bouw en controleer het resultaat", false, true],
    ]);
    expect(W.contextOf(LESSON)).toBe("dbt in Fabric · Les 2 van 4 · 25 min");
    expect(W.introOf(LESSON, "nl")).toMatch(/^Je zet drie fietsritten in een bestand/);
    expect(W.keyConceptsOf(LESSON, "nl")).toEqual([{ name: "Seed", what: "Een seed is een CSV-bestand in je project dat dbt als tabel laadt.", where: "Stap 1" }]);
    expect(W.extraOf(LESSON, "nl")).toMatchObject({ folded: true, question: expect.stringContaining("vierde rit"), answer: expect.stringMatching(/^Drie rijen\./) });
    expect(W.troubleOf(LESSON, "nl").map((c) => c.length)).toEqual([2, 2, 2]);
    const goal = "De tabel ritten_per_station heeft twee rijen: Centrum met 2 ritten en 42 minuten, Haven met 1 rit en 18 minuten.";
    expect(W.endsWith(LESSON, "nl")).toBe(goal);
    expect(W.resultFacts(LESSON, "nl")).toEqual([goal]);
    expect(W.expectedOf(W.stepsOf(LESSON, "nl")[0].body, "nl")).toBe("`seeds/ritten.csv` heeft vier regels: de kolomnamen en drie ritten.");
  });

  it("the time of a lesson is the part of its bold line that names a time, not its place in the series", () => {
    expect(W.metaOf(LESSON)).toEqual({ time: "25 min", level: "", tested: "" });
    expect(W.metaOf("**Deel 3 · Les 10 van 12 · 5 min**\n").time).toBe("5 min");
    expect(W.metaOf("**Werken in Fabric · 20 min, exclusief wachttijd · Optioneel: circa 20 min**\n").time).toBe("20 min, exclusief wachttijd");
    expect(W.metaOf("**Voorbereiding voor training 1**\n").time).toBe("");
    // a quote further down the page is not the line with time, level and date
    expect(W.metaOf("**Deel 1 · Les 1 van 2 · 15 min**\n\n## Vooraf nodig\n> Duur: 99 min · Laatst getest: 01-01-2026\n")).toEqual({ time: "15 min", level: "", tested: "" });
    expect(W.metaOf(OVERVIEW)).toEqual({ time: "4 lessen, 100 min", level: "start", tested: "14-12-2026" });
  });

  it("folds: one inside another, the open one, a tag in code is no fold", () => {
    const md = "<details open>\n<summary><strong>A</strong> · x</summary>\n\ntekst met `<details>` in code\n\n<details>\n<summary>B</summary>\n\nbinnen\n\n</details>\n\n```\n<details>\n```\n\n</details>\n";
    const f = W.foldsOf(md);
    expect(f.map((x) => [x.summary, x.depth, x.open, x.line, x.end])).toEqual([["A · x", 0, true, 1, 17], ["B", 1, false, 6, 11]]);
    expect(f[0].body).toContain("binnen");
    expect(W.headOf("**x · 5 min**\n\ntekst\n\n<details>\n")).toBe("**x · 5 min**\n\ntekst\n");
    expect(W.headOf("**x**\n\n## Vooraf nodig\nmeer\n")).toBe("**x**\n");
  });

  it("the extra exercise and what goes wrong are found as a section and as a fold", () => {
    const answer = "<details>\n<summary>Toon het antwoord</summary>\n\nIn een having.\n\n</details>\n";
    expect(W.extraOf(`## Extra oefening\nWaar zet je de voorwaarde?\n\n${answer}`, "nl")).toEqual({ question: "Waar zet je de voorwaarde?", answer: "In een having.", folded: true });
    const whole = `## Extra oefening (optioneel)\n\n<details>\n<summary><strong>Open de extra oefening</strong> · optioneel</summary>\n\nWaar zet je de voorwaarde?\n\n#### Antwoorden\n\n${answer}\n</details>\n`;
    expect(W.extraOf(whole, "nl")).toEqual({ question: "Waar zet je de voorwaarde?", answer: "In een having.", folded: true });
    expect(W.extraOf("## Extra oefening\nWaar? In een having.\n", "nl")).toEqual({ question: "Waar? In een having.", answer: "", folded: false });
    expect(W.extraOf("## Verder\nKlaar.\n", "nl")).toBeUndefined();
    expect(W.troubleOf("## Als het misgaat\n| Melding | Oorzaak | Oplossing |\n| --- | --- | --- |\n| 404 | Verkeerde map | Kies Files |\n", "nl")).toEqual([["404", "Verkeerde map", "Kies Files"]]);
  });

  it("the route of a series: a column the author fills in stays, and a new lesson goes into the table of the last part", () => {
    const head = "| Les | Duur | Je eindigt met | Dit gebruik je daarna |\n| --- | --- | --- | --- |\n";
    const one = W.withRouteRow(`## De route\n\n${head}`, "nl", "/W/s/01 A", "01 · A", "20 min", "Een werkruimte.");
    expect(one).toContain("| [01 · A](/W/s/01%20A) | 20 min | Een werkruimte. | - |");
    const filled = swap(one, "| - |", "| **Naar 02:** dezelfde branch. |");
    const again = W.withRouteRow(filled, "nl", "/W/s/01 A", "01 · A", "25 min", "Een werkruimte met een job.");
    expect(again).toContain("| [01 · A](/W/s/01%20A) | 25 min | Een werkruimte met een job. | **Naar 02:** dezelfde branch. |");
    expect(again.match(/01 · A/g)).toHaveLength(1);
    const parts = `### Deel 1\n\n${again.slice(again.indexOf("| Les"))}\n### Deel 2\n\n${head}`;
    const added = W.withRouteRow(parts, "nl", "/W/s/02 B", "02 · B", "10 min", "Een tabel.");
    expect(added.indexOf("02 · B")).toBeGreaterThan(added.indexOf("### Deel 2"));
    expect(added).toContain("| [02 · B](/W/s/02%20B) | 10 min | Een tabel. | - |");
  });
});

/** A context with its own dpek homes, a wiki in memory, and the commands of a retest answered by `output`. */
function world() {
  const dir = tmp("dpek-form-");
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  ctx.env.DPEK_CONFIG_HOME = join(dir, "config");
  ctx.now = () => new Date(2026, 11, 21, 12).getTime();
  const pages: Record<string, string> = {};
  const calls: string[][] = [];
  const output: Record<string, R.Ran> = {};
  runner.exec = (command) => output[command] ?? { code: 127, out: "not found" };
  runner.dpek = async (_c, argv) => {
    calls.push(argv);
    const of = (f: string) => argv[argv.indexOf(f) + 1];
    if (argv[0] === "wiki" && argv[1] === "read") {
      if (!(of("--page") in pages)) return { code: 1, out: "", err: `page ${of("--page")} not found (404)` };
      writeFileSync(of("--out"), pages[of("--page")], "utf8");
      return { code: 0, out: "{}", err: "" };
    }
    if (argv[0] === "wiki" && argv[1] === "update") {
      if (argv.includes("--publish")) pages[of("--page")] = readFileSync(of("--body-file"), "utf8");
      return { code: 0, out: "ok", err: "" };
    }
    if (argv[0] === "wiki" && argv[1] === "attach") return { code: 0, out: JSON.stringify({ path: `/.attachments/${of("--name")}` }), err: "" };
    return { code: 0, out: "{}", err: "" };
  };
  const go = async (...argv: string[]) => {
    lines.length = 0;
    errs.length = 0;
    const code = await main(["workshop", ...argv], ctx);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  return { ctx, go, pages, calls, output };
}

describe("dpek workshop with a page whose steps fold", () => {
  it("start gives the example to follow and names the team's own pages; it reads nothing itself", async () => {
    const w = world();
    mkdirSync(join(w.ctx.cwd, ".git"));
    const link = "https://dev.azure.com/ferron-test/test-project/_wiki/wikis/test-project.wiki/12/dbt-in-Fabric";
    write(w.ctx.cwd, ".agents/skills/_shared/references/team.yaml", `workshop:\n  examples:\n    - ${link}\n    - "/Workshops/dbt in Fabric/02 Bouw je eerste model"\n    - 'not "one" line'\n`);
    const series = await w.go("series", "--title", "dbt in Fabric", "--lang", "nl");
    expect(series.out).toContain("example.md is a finished overview page in it: follow its build-up, never its content");
    expect(series.out).toContain(`dpek wiki read --page "${link}" --out "`);
    expect(series.out).toContain('dpek wiki read --page "/Workshops/dbt in Fabric/02 Bouw je eerste model" --out "');
    const lesson = JSON.parse((await w.go("start", "--series", "dbt-in-fabric", "--title", "Bouw je eerste model", "--json")).out);
    expect(lesson.examples).toEqual([link, "/Workshops/dbt in Fabric/02 Bouw je eerste model"]);
    expect(readFileSync(lesson.exampleFile, "utf8")).toBe(LESSON);
    expect((await w.go("start", "--series", "dbt-in-fabric", "--guide")).out).not.toContain("example.md");
    expect(w.calls).toEqual([]);
    // a team without the setting: the shipped example only
    const none = world();
    expect((await none.go("start", "--title", "CSV", "--lang", "nl")).out).not.toContain("workshop.examples");
  });

  it("a lesson is published below its series: its time and end result go into the route, the author's column stays", async () => {
    const w = world();
    const series = JSON.parse((await w.go("series", "--title", "dbt in Fabric", "--lang", "nl", "--json")).out);
    const lesson = JSON.parse((await w.go("start", "--series", "dbt-in-fabric", "--nr", "02", "--title", "Bouw je eerste model", "--json")).out);
    writeFileSync(series.pageFile, OVERVIEW, "utf8");
    writeFileSync(lesson.pageFile, LESSON, "utf8");
    fill(lesson.folder, LESSON, FILES);
    const checked = await w.go("check", "--id", lesson.slug);
    expect(checked.out, checked.err).toContain(`${lesson.slug}: ready to publish`);
    expect((await w.go("publish", "--id", "dbt-in-fabric", "--publish")).code).toBe(0);
    const r = await w.go("publish", "--id", lesson.slug, "--publish");
    expect(r.code, r.err).toBe(0);
    const page = w.pages["/Workshops/dbt in Fabric/02 Bouw je eerste model"];
    expect(page).toMatch(/^\*\*dbt in Fabric · Les 2 van 4 · 25 min\*\*\n/);
    expect(page).toContain("](/.attachments/ws-dbt-in-fabric--02-bouw-je-eerste-model-02-01.png =480x)");
    expect(page).toMatch(/\[Optioneel: download het oefenpakket\]\(\/\.attachments\/ws-dbt-in-fabric--02-bouw-je-eerste-model-solution-[0-9a-f]{8}\.zip\)/);
    const row =
      "| [02 · Bouw je eerste model](/Workshops/dbt%20in%20Fabric/02%20Bouw%20je%20eerste%20model) | 25 min | De tabel ritten_per_station heeft twee rijen: Centrum met 2 ritten en 42 minuten, Haven met 1 rit en 18 minuten. | **Naar 03:** de seed en het model krijgen tests. |";
    expect(w.pages["/Workshops/dbt in Fabric"]).toContain(row);
    expect(readFileSync(series.pageFile, "utf8")).toContain(row);
    expect(w.pages["/Workshops"]).toContain("| [dbt in Fabric](/Workshops/dbt%20in%20Fabric) | 4 lessen, 100 min | start | 14-12-2026 |");
    // a remark is no refusal: the check says how many, and the page can still be published
    writeFileSync(lesson.pageFile, swap(LESSON, "<details open>", "<details>"), "utf8");
    const soft = await w.go("check", "--id", lesson.slug);
    expect(soft.code).toBe(0);
    expect(soft.out).toContain("can be published; 1 ! line(s) differ from the form: fix them, or say in one line why one stays");
  });

  it("a number of the end result needs a recorded command; a retest keeps its day with the work folder, and stale reads it", async () => {
    const w = world();
    await w.go("series", "--title", "dbt in Fabric", "--lang", "nl");
    const lesson = JSON.parse((await w.go("start", "--series", "dbt-in-fabric", "--nr", "02", "--title", "Bouw je eerste model", "--json")).out);
    writeFileSync(lesson.pageFile, LESSON, "utf8");
    fill(lesson.folder, LESSON, FILES);
    w.output["dbt show"] = { code: 0, out: "Centrum 2 42\nHaven 1 18" };
    expect((await w.go("record", "--id", lesson.slug, "--step", "result", "--run", "dbt show", "--expect", "42", "--expect", "2", "--expect", "1")).code).toBe(0);
    expect((await w.go("check", "--id", lesson.slug)).out).toContain("geen vastgelegd commando bewijst dit getal van het eindresultaat: 18");
    await w.go("record", "--id", lesson.slug, "--step", "result", "--run", "dbt show", "--expect", "42", "--expect", "2", "--expect", "1", "--expect", "18");
    expect((await w.go("check", "--id", lesson.slug)).out).not.toContain("bewijst dit getal");

    const done = await w.go("retest", "--id", lesson.slug, "--yes");
    expect(done.code, done.err).toBe(0);
    expect(done.out).toContain('tested 21-12-2026: kept with the work folder (the page shows no date of its own; "Laatst getest" is on the page of the series)');
    expect(readFileSync(lesson.pageFile, "utf8")).toBe(LESSON);
    expect(W.readState(w.ctx.env, lesson.slug).testedAt).toBe("2026-12-21");

    const s = W.readState(w.ctx.env, lesson.slug);
    const page = W.pagePath(s);
    w.pages[page] = LESSON;
    W.writeState(w.ctx.env, { ...s, publishedHash: W.hashOf(LESSON) });
    expect((await w.go("stale")).out).toContain("0 of 1 published page(s) need a look");
    W.writeState(w.ctx.env, { ...W.readState(w.ctx.env, lesson.slug), testedAt: "2026-01-01" });
    expect((await w.go("stale")).out).toContain(`${lesson.slug}: last tested 354 days ago`);
  });

  it("the slides read the same facts from a page whose steps fold", () => {
    const l = S.readLesson({ nr: "02", title: "Bouw je eerste model", md: LESSON, url: "https://wiki.test/02", imageFile: (ref) => (ref.endsWith("02-02.png") ? "/x/02-02.png" : undefined) }, "nl");
    expect(l).toMatchObject({
      minutes: 25,
      folded: true,
      steps: 3,
      builds: "Je zet drie fietsritten in een bestand en laat dbt per station tellen hoeveel ritten er waren en hoe lang ze samen duurden.",
      doneWhen: "Twee rijen: Centrum met 2 ritten en 42 minuten, Haven met 1 rit en 18 minuten.",
      // the end result: the last picture of the steps
      picture: { file: "/x/02-02.png", alt: "De tabel ritten_per_station met twee rijen: Centrum 2 en 42, Haven 1 en 18" },
      theory: { idea: "", concepts: [{ name: "Seed", what: "Een seed is een CSV-bestand in je project dat dbt als tabel laadt.", where: "Stap 1" }] },
      extra: { question: expect.stringContaining("vierde rit"), answer: expect.stringMatching(/^Drie rijen\./) },
      solution: { url: "https://wiki.test/02", how: expect.stringContaining("Optioneel: download het oefenpakket") },
    });
    expect(l.trouble[0]).toEqual({ message: "Compilation Error met ritten", cause: "", fix: "Staat het bestand in seeds en heet het ritten.csv? In ref() staat de naam zonder .csv." });
    expect(l.missing).toEqual(["images/02-01.png"]);
    const text: S.SessionText = { lessons: [{ nr: "02", concepts: [{ name: "Seed", what: "CSV als tabel" }], steps: ["Invoer maken", "Ritten tellen", "Bouwen en controleren"], done: ["Twee rijen"], extra: "Vierde rit", question: "Waarom ref()?", answer: "dbt kent dan de volgorde.", say: ["Dezelfde map als les 01."] }] };
    expect(S.checkText(text, [l])).toEqual([]);
    const session: S.Session = { title: "dbt in Fabric", goal: "", lang: "nl", lessons: [l], text, slots: S.schedule([l], { start: 570, pause: 15, slack: 15, lang: "nl" }) };
    expect(S.notesOf(session, "02").trouble[0]).toBe("Compilation Error met ritten: Staat het bestand in seeds en heet het ritten.csv? In ref() staat de naam zonder .csv.");
  });

  it("a session of a series whose lessons fold: the slides show the page as the reader sees it", async () => {
    const w = world();
    const series = JSON.parse((await w.go("series", "--title", "dbt in Fabric", "--lang", "nl", "--json")).out);
    const lesson = JSON.parse((await w.go("start", "--series", "dbt-in-fabric", "--nr", "02", "--title", "Bouw je eerste model", "--json")).out);
    for (const id of ["02-01", "02-02"]) writeFileSync(join(lesson.folder, "images", `${id}.png`), writePng({ width: 40, height: 20, data: Buffer.alloc(40 * 20 * 4, 200) }));
    w.pages["/Workshops/dbt in Fabric"] = OVERVIEW;
    w.pages["/Workshops/dbt in Fabric/02 Bouw je eerste model"] = LESSON;
    const first = await w.go("session", "--series", "dbt-in-fabric");
    expect(first.code, first.err).toBe(0);
    const file = join(series.folder, "session", "session.json");
    const skeleton = JSON.parse(readFileSync(file, "utf8"));
    // the key concept is the one the page explains where it is needed; a line per step that folds
    expect(skeleton.lessons[0]).toMatchObject({ nr: "02", concepts: [{ name: "Seed" }] });
    expect(skeleton.lessons[0].steps).toHaveLength(3);
    writeFileSync(file, JSON.stringify({ lessons: [{ nr: "02", concepts: [{ name: "Seed", what: "CSV als tabel" }], steps: ["Invoer maken", "Ritten tellen", "Bouwen en controleren"], done: ["Twee rijen"], extra: "Vierde rit", question: "Waarom ref()?", answer: "HET-ANTWOORD", say: ["Dezelfde map als les 01."] }] }));
    const made = await w.go("session", "--series", "dbt-in-fabric", "--start", "09:30", "--json");
    expect(made.code, made.err).toBe(0);
    const r = JSON.parse(made.out);
    expect(r).toMatchObject({ ready: true, from: "09:30", notes: [] });
    const zip = await JSZip.loadAsync(readFileSync(r.files.slides));
    const all = async (re: RegExp) => (await Promise.all(Object.keys(zip.files).filter((n) => re.test(n)).map((n) => zip.file(n)!.async("string")))).join("\n");
    const slides = await all(/^ppt\/slides\/slide\d+\.xml$/);
    const notes = await all(/^ppt\/notesSlides\/notesSlide\d+\.xml$/);
    // the page of a lesson: what you need first with the download, then the steps, the extra exercise and its answer
    for (const x of ["Vooraf nodig", "Download het oefenpakket", "▸ Stap 1", "▸ Extra oefening", "Toon het antwoord", "CSV als tabel", "Van bestand naar tabel", "Opdracht: Bouw je eerste model"]) expect(slides, x).toContain(x);
    expect(slides).not.toContain("Download de uitwerking");
    for (const x of ["HET-ANTWOORD", "Drie rijen.", "Een seed is een CSV-bestand in je project dat dbt als tabel laadt."]) {
      expect(slides, x).not.toContain(x);
      expect(notes, x).toContain(x);
    }
    // the end result is the picture on the assignment slide, and the time of the lesson is its bold line
    expect(Object.keys(zip.files).filter((n) => /^ppt\/media\/.*\.png$/.test(n))).toHaveLength(1);
    expect(readFileSync(r.files.runSheet, "utf8")).toContain("Les 02 · Bouw je eerste model (25 min)");
  });
});
