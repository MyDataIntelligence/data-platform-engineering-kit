import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { runner } from "../src/commands/workshop.js";
import { writePng } from "../src/lib/png.js";
import { contrastWithWhite, intoTemplate } from "../src/lib/sessionTemplate.js";
import * as W from "../src/lib/workshop.js";
import * as S from "../src/lib/workshopSession.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

const real = runner.dpek;
afterEach(() => {
  runner.dpek = real;
});

const lessonPage = (nr: string, title: string, o: { minutes?: number; mermaid?: string; solution?: string } = {}) =>
  [
    `# ${nr} · ${title}`,
    `> Duur: ${o.minutes ?? 30} min · Niveau: start · Laatst getest: 21-12-2026`,
    "",
    "Op deze pagina ga je iets bouwen.",
    "",
    "## Wat je bouwt",
    "Een model `klant_omzet` dat optelt per klant.",
    "",
    `![De tabel met 312 rijen](images/${nr}-01.png)`,
    "",
    "## Vooraf nodig",
    nr === "01" ? "- Je ziet je werkruimte onder **Workspaces**." : "- Les 01 af.",
    "",
    "## Begrippen",
    "dbt bepaalt de volgorde.",
    "",
    "| Begrip | Wat het is | In deze les |",
    "| --- | --- | --- |",
    "| Seed | Een CSV die dbt inlaadt. | `seeds/orders.csv` |",
    "| Macro | Een stukje SQL met een naam. | `macros/` |",
    "",
    "### Wat doet ref()?",
    "Het noemt een ander model.",
    "",
    "```sql",
    "from {{ ref('orders') }}",
    "```",
    "",
    "## Stap 1: Het model staat er",
    "1. Open **models**.",
    "",
    "> **Verwacht resultaat:** je ziet de map.",
    "",
    "## Stap 2: De tabel is gevuld",
    "1. Draai `dbt run`.",
    "",
    "> **Verwacht resultaat:** de query geeft **312** rijen.",
    "",
    ...(o.mermaid ? ["::: mermaid", o.mermaid, ":::", ""] : []),
    "## Extra oefening",
    "Waar zet je de voorwaarde neer?",
    "",
    "<details>",
    "<summary>Toon het antwoord</summary>",
    "",
    "In een `having`.",
    "",
    "</details>",
    "",
    "## Als het misgaat",
    "| Melding | Oorzaak | Oplossing |",
    "| --- | --- | --- |",
    "| Model not found | Typefout | Draai `dbt ls` |",
    "",
    o.solution ?? "Niet af? [Download de uitwerking](solution.zip) en draai `dbt run`.",
    "",
  ].join("\n");

const read = (md: string, nr = "02") => S.readLesson({ nr, title: "Model", md, url: "https://wiki.test/02", imageFile: () => undefined }, "nl");

describe("the facts of a session come from the wiki pages", () => {
  it("time, end result, extra exercise with its answer apart, what goes wrong, the solution; a missing picture is named", () => {
    const l = read(lessonPage("02", "Model"));
    expect(l).toMatchObject({
      minutes: 30,
      builds: "Een model klant_omzet dat optelt per klant.",
      doneWhen: "De query geeft 312 rijen.",
      extra: { question: "Waar zet je de voorwaarde neer?", answer: "In een having." },
      trouble: [{ message: "Model not found", cause: "Typefout", fix: "Draai dbt ls" }],
      solution: { url: "https://wiki.test/02", how: "Niet af? Download de uitwerking en draai dbt run." },
      steps: 2,
      theory: {
        idea: "dbt bepaalt de volgorde.",
        concepts: [{ name: "Seed", what: "Een CSV die dbt inlaadt.", where: "seeds/orders.csv" }, { name: "Macro", what: "Een stukje SQL met een naam.", where: "macros/" }],
        hard: { title: "Wat doet ref()?", text: "Het noemt een ander model.", code: "from {{ ref('orders') }}" },
      },
    });
    expect(l.missing).toEqual(["images/02-01.png"]);
    expect(() => read("# 02 · X\n> Niveau: start · Laatst getest: x\n")).toThrow("no time in the line below its title");
  });

  it("minutes and diagrams: a range counts as its longest, an hour as 60; only one row of boxes becomes a diagram", () => {
    expect([S.minutesOf("30 min"), S.minutesOf("30-45 min"), S.minutesOf("1,5 uur"), S.minutesOf("kort")]).toEqual([30, 45, 90, undefined]);
    const g = (body: string) => S.diagramOf(`::: mermaid\n${body}\n:::`);
    expect(g("graph LR\n  A[Bron] --> B[orders]\n  B --> C[(klant_omzet)]")).toEqual(["Bron", "orders", "klant_omzet"]);
    expect(g("graph LR\n  A[Seed] --> B[Orders] --> C[Omzet]")).toEqual(["Seed", "Orders", "Omzet"]);
    expect(g("graph LR\n  A --> B\n  A --> C")).toBeUndefined();
    expect(g("sequenceDiagram\n  A->>B: hoi")).toBeUndefined();
  });

  it("the schedule: explanation and discussion round each lesson, one break after 75 minutes, never after the last lesson", () => {
    const l = (nr: string, minutes: number) => ({ nr, title: nr, minutes, doneWhen: "x" });
    const slots = S.schedule([l("01", 20), l("02", 30), l("03", 30)], { start: S.startOf("09:30"), pause: 15, slack: 15, lang: "nl" });
    expect(slots.filter((s) => s.kind !== "together").map((s) => `${s.from} ${s.what}`)).toEqual(["09:45 Les 01 · 01", "10:15 Les 02 · 02", "10:55 Pauze", "11:15 Les 03 · 03", "11:55 Uitloop"]);
    expect(S.clock(570 + S.totalOf(slots))).toBe("12:20");
    expect(S.schedule([l("01", 90)], { start: 570, pause: 15, slack: 0, lang: "nl" }).some((s) => s.kind === "pause")).toBe(false);
    expect(() => S.startOf("half tien")).toThrow("is a time: 09:30");
  });

  it("session.json: filled in, short, no made-up number, no dpek for the participants", () => {
    const lessons = [read(lessonPage("02", "Model"))];
    const good: S.SessionText = {
      lessons: [{ nr: "02", concepts: [{ name: "Seed", what: "CSV → tabel" }, { name: "Macro", what: "herbruikbare SQL" }], steps: ["Model aanmaken", "dbt run"], done: ["312 rijen"], extra: "Filter op aantal orders", question: "Groene run: waarom toch tellen?", answer: "Groen zegt niets over 312 rijen.", say: ["Laat eerst het resultaat zien."] }],
    };
    expect(S.checkText(good, lessons)).toEqual([]);
    expect(S.checkText(S.skeleton(lessons, "nl"), lessons).join("\n")).toContain("lesson 02 steps 1: '<steekwoorden>' is not filled in");
    const bad = structuredClone(good);
    bad.lessons[0].answer = "Er zijn 999 rijen.";
    bad.lessons[0].question = "Wat doet dpek workshop?";
    bad.lessons[0].say = [];
    bad.lessons[0].done = ["Je maakt een tabel met één rij per klant."];
    bad.lessons[0].steps = ["dbt run"];
    bad.lessons[0].concepts.pop();
    const text = S.checkText(bad, lessons).join("\n");
    for (const x of ["the number 999 is not on the wiki page", "the participants have no dpek", "say: 1 to 4 points, not 0", "done: 9 words, at most 6: keywords, no sentence", "done: no full stop", "steps: 2 line(s), not 1", "the concept 'Macro' of the page is not in session.json"]) expect(text).toContain(x);
    const flow = S.flowOf("## Werkwijze\n### Van bestand naar tabel\n\n::: mermaid\ngraph LR\n  A[Bestand aanpassen<br/>.sql of .yml] --> B[Tabel]\n:::\n\nDe pipeline bouwt.\n\n| Onderdeel | Zelf |\n| --- | --- |\n| Model | `.sql` |\n", "nl");
    expect(flow).toEqual({ title: "Van bestand naar tabel", steps: [{ name: "Bestand aanpassen", detail: ".sql of .yml" }, { name: "Tabel", detail: "" }], notes: ["De pipeline bouwt.", "Model · .sql"] });
    expect(S.wordyFlow({ ...flow!, steps: [{ name: "Jij vult altijd eerst het bestand in", detail: "job.yaml" }] })).toEqual(["Jij vult altijd eerst het bestand in"]);
    expect(S.flowOf("## Werkwijze\nTekst.\n", "nl")).toBeUndefined();
    expect(S.checkText({ lessons: [] }, lessons)).toEqual(["lesson 02: not in session.json"]);
  });
});

/** A wiki in memory: read gives the page and its address, update stores it, attach keeps the bytes. */
function world() {
  const dir = tmp("dpek-ses-");
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  ctx.env.DPEK_CONFIG_HOME = join(dir, "config");
  const pages: Record<string, string> = {};
  const files: Record<string, Buffer> = {};
  runner.dpek = async (_c, argv) => {
    const of = (f: string) => argv[argv.indexOf(f) + 1];
    if (argv[1] === "read") {
      if (!(of("--page") in pages)) return { code: 1, out: "", err: "not found (404)" };
      writeFileSync(of("--out"), pages[of("--page")]);
      return { code: 0, out: JSON.stringify({ project: "P", wikiId: "w1", url: `https://wiki.test/w?pagePath=${encodeURIComponent(of("--page"))}` }), err: "" };
    }
    if (argv[2] === "attachment") {
      const f = join(dir, "fetched.png");
      writeFileSync(f, writePng({ width: 30, height: 30, data: Buffer.alloc(3600, 90) }));
      return { code: 0, out: JSON.stringify({ file: f }), err: "" };
    }
    if (argv[1] === "attach") {
      files[of("--name")] = readFileSync(of("--file"));
      return { code: 0, out: JSON.stringify({ path: `/.attachments/${of("--name")}` }), err: "" };
    }
    if (argv[1] === "update" && argv.includes("--publish")) pages[of("--page")] = readFileSync(of("--body-file"), "utf8");
    return { code: 0, out: "{}", err: "" };
  };
  const go = async (...argv: string[]) => {
    lines.length = 0;
    errs.length = 0;
    const code = await main(["workshop", ...argv], ctx);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  return { ctx, go, pages, files };
}

describe("dpek workshop session", () => {
  it("makes the slides with the wiki's pictures and links, answers only in the notes, a run sheet and an invitation", async () => {
    const w = world();
    const series = JSON.parse((await w.go("series", "--title", "dbt", "--lang", "nl", "--json")).out);
    const a = JSON.parse((await w.go("start", "--series", "dbt", "--title", "Klaarzetten", "--json")).out);
    const b = JSON.parse((await w.go("start", "--series", "dbt", "--title", "Eerste model", "--json")).out);
    // the picture of lesson 01 is on the wiki only: it is fetched from there
    for (const [s, nr] of [[b, "02"]] as const) writeFileSync(join(s.folder, "images", `${nr}-01.png`), writePng({ width: 40, height: 20, data: Buffer.alloc(40 * 20 * 4, 200) }));
    expect((await w.go("session", "--series", "dbt")).err).toContain("not on the wiki yet");
    w.pages["/Workshops/dbt"] = "# dbt\n> Duur: 2 × 30 min\n\nNa deze serie bouw je zelf een model.\n\n## Werkwijze\n### Van bestand naar tabel\n\n::: mermaid\ngraph LR\n  A[Bestand aanpassen<br/>job.yaml] --> B[Pipeline] --> C[Tabel]\n:::\n\n## De route\n\n| Les | Duur | Je eindigt met |\n| --- | --- | --- |\n";
    w.pages["/Workshops/dbt/01 Klaarzetten"] = lessonPage("01", "Klaarzetten").replace("images/01-01.png", `/.attachments/ws-${a.slug}-01-01.png`);
    w.pages["/Workshops/dbt/02 Eerste model"] = lessonPage("02", "Eerste model");
    const first = await w.go("session", "--series", "dbt");
    expect(first.code, first.err).toBe(0);
    const file = join(series.folder, "session", "session.json");
    expect(first.out).toContain(file);
    expect((await w.go("session", "--series", "dbt")).err).toContain("is not filled in");
    const row = (nr: string) => ({ nr, concepts: [{ name: "Seed", what: "CSV → tabel" }, { name: "Macro", what: "herbruikbare SQL" }], steps: ["Model aanmaken", "dbt run"], done: ["312 rijen"], extra: "Filter toevoegen", question: `Vraag ${nr}?`, answer: "HET-ANTWOORD", say: ["Vertel dit."] });
    writeFileSync(file, JSON.stringify({ lessons: [row("01"), row("02")] }));
    const r = JSON.parse((await w.go("session", "--series", "dbt", "--start", "13:00", "--json")).out);
    expect(r).toMatchObject({ ready: true, from: "13:00", to: "15:15", notes: [] });

    const zip = await JSZip.loadAsync(readFileSync(r.files.slides));
    const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    expect(names).toHaveLength(11);
    const all = async (re: RegExp) => (await Promise.all(Object.keys(zip.files).filter((n) => re.test(n)).map((n) => zip.file(n)!.async("string")))).join("\n");
    const slides = await all(/^ppt\/slides\/slide\d+\.xml$/);
    const notes = await all(/^ppt\/notesSlides\/notesSlide\d+\.xml$/);
    for (const x of ["Stappen op de wiki", "Extra opdracht", "Filter toevoegen", "Uitwerking", "Bespreking", "Opdracht: Eerste model", "Van bestand naar tabel", "job.yaml", "Programma", "Einde workshop", "Workshop: dbt", "Opbouw van de workshop", "Antwoord: openklikken", "Uitwerking: bestanden downloaden", "Download op de wiki", "Begrippen", "herbruikbare SQL", "Wat doet ref()?"]) expect(slides).toContain(x);
    // the sentences of the wiki are for the facilitator
    for (const x of ["Een model klant_omzet dat optelt per klant.", "Waar zet je de voorwaarde neer?", "Een stukje SQL met een naam.", "De query geeft 312 rijen."]) {
      expect(slides).not.toContain(x);
      expect(notes).toContain(x);
    }
    for (const x of ["HET-ANTWOORD", "In een having."]) {
      expect(slides).not.toContain(x);
      expect(notes).toContain(x);
    }
    expect(await all(/^ppt\/slides\/_rels\/.*\.rels$/)).toContain("https://wiki.test/w?pagePath=%2FWorkshops%2Fdbt%2F02%20Eerste%20model");
    expect(Object.keys(zip.files).filter((n) => /^ppt\/media\/.*\.png$/.test(n))).toHaveLength(2);
    expect(Object.values(zip.files).some((f) => f.dir)).toBe(false);

    // in the team's own PowerPoint: its master and media stay, its slides go, every part is named and every relation leads somewhere
    const template = join(w.ctx.cwd, "huisstijl.potx");
    const own = await JSZip.loadAsync(readFileSync(r.files.slides));
    // a logo its master uses, and a picture only an example slide used
    own.file("ppt/media/logo.png", "LOGO");
    own.file("ppt/media/voorbeeld.png", "WEG");
    const master = "ppt/slideMasters/_rels/slideMaster1.xml.rels";
    own.file(master, (await own.file(master)!.async("string")).replace("</Relationships>", '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/logo.png"/></Relationships>'));
    own.file("[Content_Types].xml", (await own.file("[Content_Types].xml")!.async("string")).replace("presentationml.presentation.main+xml", "presentationml.template.main+xml"));
    writeFileSync(template, await own.generateAsync({ type: "nodebuffer" }));
    const styled = await w.go("session", "--series", "dbt", "--start", "13:00", "--template", "huisstijl.potx");
    expect(styled.code, styled.err).toBe(0);
    expect(styled.out).toContain("11 slides in huisstijl.potx");
    const house = await JSZip.loadAsync(readFileSync(r.files.slides));
    const types = await house.file("[Content_Types].xml")!.async("string");
    expect(types).toContain("presentationml.presentation.main+xml");
    expect(await house.file("ppt/media/logo.png")!.async("string")).toBe("LOGO");
    expect(house.file("ppt/media/voorbeeld.png")).toBeNull();
    expect(Object.keys(house.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))).toHaveLength(11);
    for (const m of types.matchAll(/PartName="\/([^"]+)"/g)) expect(house.file(m[1]), m[1]).not.toBeNull();
    for (const n of Object.keys(house.files).filter((x) => x.endsWith(".rels"))) {
      const base = n.replace(/_rels\/[^/]+$/, "");
      for (const m of (await house.file(n)!.async("string")).matchAll(/<Relationship\b[^>]*>/g)) {
        const to = /Target="([^"]+)"/.exec(m[0])![1];
        if (m[0].includes('TargetMode="External"')) continue;
        const path = to.startsWith("/") ? to.slice(1) : join(base, to).replace(/\\/g, "/");
        expect(house.file(path), `${n} -> ${to}`).not.toBeNull();
      }
    }
    expect((await w.go("session", "--series", "dbt", "--template", "weg.pptx")).err).toContain("is not there (--template)");
    // a light house colour is an area with dark letters on it, never a letter
    expect([contrastWithWhite("FFD100") < 3, contrastWithWhite("0B6E7C") < 3]).toEqual([true, false]);
    own.file("ppt/theme/theme1.xml", (await own.file("ppt/theme/theme1.xml")!.async("string")).replace(/<a:accent1>[\s\S]*?<\/a:accent1>/, '<a:accent1><a:srgbClr val="FFD100"/></a:accent1>'));
    writeFileSync(template, await own.generateAsync({ type: "nodebuffer" }));
    expect((await w.go("session", "--series", "dbt", "--start", "13:00", "--template", "huisstijl.potx")).code).toBe(0);
    const yellow = await JSZip.loadAsync(readFileSync(r.files.slides));
    const drawn = (await Promise.all(Object.keys(yellow.files).filter((n) => /slides\/slide\d+\.xml$/.test(n)).map((n) => yellow.file(n)!.async("string")))).join("");
    expect(drawn).toContain('<a:schemeClr val="accent1"/>');
    expect(drawn).not.toMatch(/<a:rPr[^>]*><a:solidFill><a:schemeClr val="accent1"\/>/);
    await expect(intoTemplate(Buffer.from("old ppt"), Buffer.alloc(0), "oud.ppt")).rejects.toThrow("is not a .pptx or .potx file");

    expect(readFileSync(r.files.runSheet, "utf8")).toContain("| 13:20 | [Les 01 · Klaarzetten](https://wiki.test/");
    const invite = readFileSync(r.files.invitation, "utf8");
    expect(invite).toContain("- [ ] Je ziet je werkruimte onder Workspaces.");
    expect(invite).not.toMatch(/Les 01 af|ANTWOORD|dpek/);
  });

  it("the solution of a lesson: checked, uploaded as one zip under a name that follows the files, and never with a sign-in", async () => {
    const w = world();
    await w.go("series", "--title", "dbt", "--lang", "nl");
    const s = JSON.parse((await w.go("start", "--series", "dbt", "--title", "Model", "--json")).out);
    const check = async () => (await w.go("check", "--id", s.slug)).out;
    writeFileSync(s.pageFile, lessonPage("01", "Model"));
    expect(await check()).toContain("maar solution/ in de werkmap is leeg");
    mkdirSync(join(s.folder, "solution", "models"), { recursive: true });
    writeFileSync(join(s.folder, "solution", "models", "klant.sql"), "select 1");
    expect(await check()).toContain("✓ de uitwerking staat klaar als download (1 bestand(en))");
    writeFileSync(s.pageFile, lessonPage("01", "Model", { solution: "Niets." }));
    expect(await check()).toContain("maar de pagina linkt er niet naar");
    const files = W.solutionFiles(s.folder);
    const name = W.solutionName(s.slug, s.folder, files);
    expect(files).toEqual(["models/klant.sql"]);
    writeFileSync(join(s.folder, "solution", "models", "klant.sql"), "select 2");
    expect(W.solutionName(s.slug, s.folder, files)).not.toBe(name);
    // a new download is no dropped link; the page itself keeps pointing at the one that fits its files
    expect(W.lostOf(`[x](/.attachments/${name})`, "[x](solution.zip)")).toEqual([]);
    writeFileSync(join(s.folder, "solution", "profiles.yml"), "password: x");
    expect(await check()).toContain("holds a sign-in");
    expect(existsSync(s.pageFile)).toBe(true);
  });
});
