import { existsSync, mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runner } from "../src/commands/workshop.js";
import * as P from "../src/lib/png.js";
import * as W from "../src/lib/workshop.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

const real = runner.dpek;
afterEach(() => {
  runner.dpek = real;
});

const ASSETS = join(__dirname, "..", "..", "skills", "workshop", "assets");

/** A context with its own dpek homes; `calls` sees every other dpek command the workshop command starts. */
function world(answers: (argv: string[]) => { code?: number; out?: string; err?: string } = () => ({ out: "{}" })) {
  const dir = tmp("dpek-ws-");
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  ctx.env.DPEK_CONFIG_HOME = join(dir, "config");
  const calls: string[][] = [];
  runner.dpek = async (_c, argv) => {
    calls.push(argv);
    const a = answers(argv);
    return { code: a.code ?? 0, out: a.out ?? "", err: a.err ?? "" };
  };
  const go = async (argv: string[]) => {
    lines.length = 0;
    errs.length = 0;
    const code = await main(["workshop", ...argv], ctx);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  return { ctx, go, calls };
}

/** A wiki in memory for the fake: read --out writes the page, update --body-file stores it. */
function wiki(pages: Record<string, string> = {}) {
  return (argv: string[]) => {
    const page = argv[argv.indexOf("--page") + 1];
    if (argv[0] === "wiki" && argv[1] === "read") {
      if (!(page in pages)) return { code: 1, err: `page ${page} not found (404)` };
      writeFileSync(argv[argv.indexOf("--out") + 1], pages[page], "utf8");
      return { out: "{}" };
    }
    if (argv[0] === "wiki" && argv[1] === "update") {
      if (argv.includes("--publish")) pages[page] = readFileSync(argv[argv.indexOf("--body-file") + 1], "utf8");
      return { out: "ok" };
    }
    if (argv[0] === "wiki" && argv[1] === "attach") return { out: JSON.stringify({ path: `/.attachments/${argv[argv.indexOf("--name") + 1]}` }) };
    return { out: "{}" };
  };
}

const IMGS = ["02-01", "02-02", "02-03", "02-04"];

/** A lesson or single page in the form, with its images in images/ and each in the register. */
function goodPage(folder: string, o: { steps?: number; title?: string; register?: boolean } = {}): string {
  mkdirSync(join(folder, "images"), { recursive: true });
  for (const f of IMGS) writeFileSync(join(folder, "images", `${f}.png`), Buffer.alloc(2048));
  if (o.register !== false) for (const f of IMGS) W.setShot(folder, { shot: f, step: `stap ${f}`, evidence: "DEV, gecontroleerde run" });
  const words = (n: number) => Array.from({ length: n }, (_, i) => `woord${i}`).join(" ");
  const steps = Array.from({ length: o.steps ?? 3 }, (_, i) =>
    [
      `## Stap ${i + 1}: De tabel orders staat in bronze`,
      "1. Open **Pipelines** in de werkruimte.",
      "2. Draai `dbt run --select orders --target feature`.",
      i < 3 ? `\n   ![Een geslaagde stap ${i + 1}](images/${IMGS[i + 1]}.png =480x)\n` : "",
      i === 0 ? "> **Let op:** kies je eigen werkruimte.\n" : "",
      `> **Verwacht resultaat:** de run is geslaagd. ${words(40)}`,
    ].join("\n"),
  ).join("\n\n");
  return [
    o.title ?? "# Workshop: Laad een CSV in het lakehouse",
    "> Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026",
    "",
    "Op deze pagina ga je een CSV in bronze laden.",
    "",
    "## Wat je bouwt",
    `Een pipeline die een CSV in bronze laadt. ${words(120)}`,
    "",
    "![De tabel orders met 1.204 rijen in de lakehouse](images/02-01.png)",
    "",
    "## Wat je leert",
    `- Je maakt een pipeline. ${words(60)}`,
    "",
    "## Vooraf nodig",
    `- Een feature-branch met een eigen werkruimte. ${words(60)}`,
    "",
    "## Begrippen",
    "dbt bepaalt zelf de volgorde.",
    "",
    "| Begrip | Wat het is | In deze les |",
    "| --- | --- | --- |",
    "| Seed | Een CSV die dbt inlaadt. | `seeds/orders.csv` |",
    "| Model | Een `select` die een tabel wordt. | stap 1 |",
    "",
    steps,
    "",
    "## Resultaat",
    `De tabel orders heeft 1.204 rijen. ${words(80)}`,
    "",
    "| Meting | Waarde |",
    "| --- | --- |",
    "| rijen in orders | 1.204 |",
    "",
    "![De tabel orders met 1.204 rijen](images/02-01.png =800x)",
    "",
    "::: mermaid",
    "graph LR",
    "  A[Seed] --> B[Orderregels] --> C[Klantomzet]",
    ":::",
    "",
    "## Extra oefening",
    "Welk model gebruikt de orderregels?",
    "",
    "<details>",
    "<summary>Toon het antwoord</summary>",
    "",
    "`ws_klantomzet` via `ref()`.",
    "",
    "</details>",
    "",
    "## Als het misgaat",
    "| Melding | Oorzaak | Oplossing |",
    "| --- | --- | --- |",
    "| 404 | Verkeerde map | Kies Files |",
    "",
    "## Opruimen",
    "Verwijder in je werkruimte de lakehouse **ws_csv_lh** (**...** > **Delete**).",
    "",
    "## Verder",
    "In de volgende les gaan we aan de slag met tests: [03 · Klantomzet en tests](/Workshops/x/03).",
  ].join("\n");
}

describe("the form of a page (dpek workshop check)", () => {
  it("a page in the form passes every check: expected results, a warning, an answer that opens, Mermaid the wiki shows, sizes", () => {
    const folder = tmp();
    const r = W.checkWorkshop(goodPage(folder), "nl", folder);
    const text = r.lines.join("\n");
    expect(r.errors, text).toBe(0);
    expect(text).toContain("✓ de secties staan in de vaste volgorde");
    expect(text).toContain("✓ 1 Mermaid-diagram(men) in de vorm die de wiki toont");
    expect(text).toContain("✓ 1 inklapbaar antwoord, standaard dicht");
    expect(text).toContain("✓ 5 afbeelding(en)");
    expect(text).toContain("i register: 4 gemaakt");
  });

  it("each part that is off is its own line; the templates as shipped do not pass", () => {
    const folder = tmp();
    const page = goodPage(folder)
      .replace("> Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026\n", "")
      .replace("## Opruimen", "## Klaar")
      .replace(/> \*\*Verwacht resultaat:\*\*[^\n]*(?=\n\n## Stap 3)/, "geen resultaat")
      .replace("](images/02-04.png =480x)", "](images/missing.png)")
      .replace("![Een geslaagde stap 1](images/02-02.png", "![](images/02-02.png")
      .replace("graph LR", "flowchart LR")
      .replace("<summary>Toon het antwoord</summary>\n\n", "<summary>Toon het antwoord</summary>\n")
      .replace("## Verder", "## Verder\n<nog in te vullen>");
    const text = W.checkWorkshop(page, "nl", folder).lines.join("\n");
    expect(text).toContain('✗ geen regel "> Duur: ... · Niveau: ... · Laatst getest: <datum>" onder de titel');
    expect(text).toContain('✗ sectie "Opruimen" ontbreekt');
    expect(text).toContain('✗ Stap 2: De tabel orders staat in bronze: geen "> **Verwacht resultaat:**"');
    expect(text).toContain("✗ images/missing.png bestaat niet in images/");
    expect(text).toContain("✗ images/02-02.png: geen alt-tekst");
    expect(text).toContain('Mermaid "flowchart" toont de wiki niet');
    expect(text).toContain("na </summary> hoort een lege regel");
    expect(text).toContain('"<nog in te vullen>" is nog niet ingevuld');
    for (const [file, kind] of [["lesson.md", "single"], ["overview.md", "overview"], ["guide.md", "guide"], ["lesson.en.md", "single"]] as const) {
      const lang = file.includes(".en.") ? "en" : "nl";
      expect(W.checkWorkshop(readFileSync(join(ASSETS, file), "utf8"), lang, tmp(), kind).errors, file).toBeGreaterThan(0);
    }
  });

  it("the old label Controle still counts, and says the new one; too many steps points at a series", () => {
    const folder = tmp();
    const old = goodPage(folder).replaceAll("> **Verwacht resultaat:**", "**Controle:**");
    const r = W.checkWorkshop(old, "nl", folder);
    expect(r.errors).toBe(0);
    expect(r.lines.join("\n")).toContain('i 3 stap(pen) met "**Controle:**": het label is nu "> **Verwacht resultaat:**"');
    expect(W.checkWorkshop(goodPage(tmp(), { steps: 7 }), "nl", tmp()).lines.join("\n")).toContain("maak er een serie van (dpek workshop series)");
  });

  it("the register: an image without a line, a blocked screenshot without a reason, one made but not used", () => {
    const folder = tmp();
    const page = goodPage(folder, { register: false });
    expect(W.checkWorkshop(page, "nl", folder).lines.join("\n")).toContain("✗ images/02-01.png staat niet in het register");
    for (const f of IMGS) W.setShot(folder, { shot: f, step: f });
    W.setShot(folder, { shot: "02-09", step: "extra" });
    writeFileSync(join(folder, "images", "02-09.png"), Buffer.alloc(10));
    // a reason is asked when the status is set; a register written by hand without one is caught by the check
    expect(() => W.setShot(folder, { shot: "02-10", step: "geplande start", status: "geblokkeerd" })).toThrow("says why");
    writeFileSync(join(folder, "shots.json"), JSON.stringify([...W.readRegister(folder), { shot: "02-10", step: "x", status: "geblokkeerd" }]));
    const text = W.checkWorkshop(page, "nl", folder).lines.join("\n");
    expect(text).toContain("✗ screenshot 02-10 staat op geblokkeerd zonder reden");
    expect(text).toContain("! screenshot 02-09 is gemaakt maar staat niet in de pagina");
  });

  it("the story line and the proof: what you do on top, measured values as a table, the next lesson, answers and sizes the wiki shows", () => {
    const folder = tmp();
    const good = goodPage(folder, { title: "# 02 · Maak je eerste tabel" });
    expect(W.checkWorkshop(good, "nl", folder, "lesson").lines.join("\n")).toContain("✓ de pagina zegt bovenaan wat je gaat doen");
    const text = (md: string, kind: W.Kind = "lesson") => W.checkWorkshop(md, "nl", folder, kind).lines.join("\n");
    expect(text(good.replace("Op deze pagina ga je een CSV in bronze laden.", "Hier laden we een CSV."))).toContain('✗ geen zin "Op deze pagina ga je ..."');
    expect(text(good.replace(/\| Meting \| Waarde \|\n\| --- \| --- \|\n\| rijen in orders \| 1\.204 \|\n/, ""))).toContain('✗ onder "Resultaat" staan de gemeten waarden niet als tabel');
    expect(text(good.replace("</details>\n", "</details>\nNog meer tekst.\n"))).toMatch(/✗ regel \d+: na <\/details> hoort een lege regel/);
    expect(text(good.replace("(images/02-02.png =480x)", "(images/02-02.png)"))).toContain("! images/02-02.png: geen breedte");
    expect(text(good.replace("> **Verwacht resultaat:** de run is geslaagd.", "> **Verwacht resultaat:** de run is geslaagd.\n\nEn nog een handeling.\n\n> x"))).toContain('na "> **Verwacht resultaat:**" staat nog iets');
    const last = good.replace(/In de volgende les[^\n]*/, "- [De handleiding](/Workshops/x/Handleiding)");
    expect(text(last)).toContain('! een les die niet de laatste is, begint "Verder" met "In de volgende les');
    expect(text(last, "single")).not.toContain("In de volgende les gaan");
    expect(text("# Handleiding\n\n## Begrippen\nTekst.\n", "guide")).toContain("! de handleiding begint met [[_TOC_]]");
  });

  it("a lesson has its number in the title; an overview needs its route table; a guide only what every page has", () => {
    const folder = tmp();
    expect(W.checkWorkshop(goodPage(folder, { title: "# 02 · Maak je eerste tabel" }), "nl", folder, "lesson").errors).toBe(0);
    expect(W.checkWorkshop(goodPage(tmp(), { title: "# Workshop: X" }), "nl", tmp(), "lesson").lines.join("\n")).toContain('geen titel "# NN · <werkwoord + resultaat>"');
    const overview = "# dbt in Fabric\n> Duur: 3 × 30 min · Niveau: start · Laatst getest: 21-12-2026\n\nWat je kunt.\n";
    expect(W.checkWorkshop(overview, "nl", tmp(), "overview").lines.join("\n")).toContain("✗ geen routetabel");
    expect(W.checkWorkshop(`${overview}\n| Les | Duur | Je eindigt met |\n| --- | --- | --- |\n`, "nl", tmp(), "overview").errors).toBe(0);
    expect(W.checkWorkshop("# Handleiding\n\n[[_TOC_]]\n\n## Begrippen\nTekst.\n", "nl", tmp(), "guide").errors).toBe(0);
  });
});

describe("the parts without side effects", () => {
  it("images with the wiki's size are found, uploaded and keep their size", () => {
    const md = '![a](images/x.png =480x)\n```\n![not an image](images/code.png)\n```\n![b](images/y.png "titel") ![c](https://example.test/z.png)';
    expect(W.imagesOf(md).map((i) => [i.ref, i.size])).toEqual([["images/x.png", "=480x"], ["images/y.png", ""], ["https://example.test/z.png", ""]]);
    const up = new Map([["images/x.png", "/.attachments/ws-a-x.png"], ["images/y.png", "/.attachments/ws-a-y.png"]]);
    expect(W.withAttachments(md, up)).toContain("![a](/.attachments/ws-a-x.png =480x)");
    expect(W.withAttachments(md, up)).toContain('![b](/.attachments/ws-a-y.png "titel")');
    expect(W.shotIdOf("/.attachments/ws-dbt-02-07.png", "dbt")).toBe("02-07");
  });

  it("the index and the route of a series: a row added once, and replaced when published again", () => {
    const meta = W.metaOf("> Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026");
    const first = W.withIndexRow(undefined, "nl", "/Workshops/CSV", "CSV", meta);
    expect(first).toContain(W.newIndex("nl").trim());
    const again = W.withIndexRow(first, "nl", "/Workshops/CSV", "CSV", { ...meta, tested: "05-01-2027" });
    expect(again.split("\n").filter((l) => l.startsWith("| ["))).toEqual(["| [CSV](/Workshops/CSV) | 30 min | start | 05-01-2027 |"]);
    const overview = "# dbt\n\n| Les | Duur | Je eindigt met |\n| --- | --- | --- |\n\n## Extra's\n- x\n";
    const one = W.withRouteRow(overview, "nl", "/Workshops/dbt/01 Start", "01 · Start", "15 min", "Een werkruimte.");
    const two = W.withRouteRow(one, "nl", "/Workshops/dbt/02 Tabel", "02 · Tabel", "15 min", "Een tabel.");
    expect(two.split("\n").filter((l) => l.startsWith("| ["))).toEqual(["| [01 · Start](/Workshops/dbt/01%20Start) | 15 min | Een werkruimte. |", "| [02 · Tabel](/Workshops/dbt/02%20Tabel) | 15 min | Een tabel. |"]);
    expect(two).toContain("## Extra's");
    // a table above it is not the route
    const ours = "## Werkwijze\n| Wat | Jij doet |\n| --- | --- |\n| a | b |\n\n";
    expect(W.withRouteRow(ours + overview, "nl", "/W/01", "01", "5 min", "x.")).toContain("| --- | --- | --- |\n| [01](/W/01) | 5 min | x. |");
    expect(W.endsWith("## Wat je bouwt\nEen tabel met één order. En meer.\n", "nl")).toBe("Een tabel met één order.");
  });

  it("what a new text drops of the live page: headings, anchors and links, never an image or a code block", () => {
    const live = '# 02 · Tabel\n## Oefening 3: joins\n<a id="oef-3"></a>\nZie [les 1](/Workshops/dbt/01%20Start).\n![x](/.attachments/a.png)\n```\n## not a heading\n```\n';
    expect(W.lostOf(live, live)).toEqual([]);
    expect(W.lostOf(live, "# 02 · Tabel\n## Oefening 3: joins\n")).toEqual(['<a id="oef-3">', "(/Workshops/dbt/01%20Start)"]);
    expect(W.lostOf(live, live.replace("Oefening 3: joins", "Oefening 3: de joins"))).toEqual(["# Oefening 3: joins"]);
  });

  it("the report of the register counts each step a screenshot went through, and names what is open", () => {
    const folder = tmp();
    mkdirSync(join(folder, "images"), { recursive: true });
    W.writeRegister(folder, [
      { shot: "01-01", step: "a", status: "gecontroleerd" },
      { shot: "01-02", step: "b", status: "geplaatst" },
      { shot: "01-03", step: "c", status: "gepland" },
      { shot: "01-04", step: "d", status: "tekst", reason: "code" },
      { shot: "01-05", step: "e", status: "geblokkeerd", reason: "geen rechten; de configuratie als tekst" },
    ]);
    const r = W.reportOf(folder);
    expect(r).toEqual({ made: 2, placed: 2, checked: 1, text: 1, blocked: 1, replayed: 0, open: ["01-02 (geplaatst)", "01-03 (gepland)"] });
    expect(W.reportLine(r, "nl")).toBe("screenshots: 2 gemaakt, 2 live geplaatst, 1 live gecontroleerd, 1 bewust als tekst, 1 geblokkeerd; open: 01-02 (geplaatst), 01-03 (gepland)");
  });

  it("a PNG is read and written back pixel for pixel, in each colour type a screenshot tool saves", () => {
    const img: P.Image = { width: 5, height: 3, data: Buffer.alloc(5 * 3 * 4) };
    for (let i = 0; i < img.data.length; i++) img.data[i] = (i * 37) % 256;
    expect(P.readPng(P.writePng(img))).toEqual(img);
    expect(() => P.readPng(Buffer.from("not a png"))).toThrow("is not a PNG file");
  });

  it("every assignment has its theory: two to five key concepts, before the steps, and short", () => {
    const folder = tmp();
    const text = (md: string) => W.checkWorkshop(md, "nl", folder).lines.join("\n");
    const good = goodPage(folder);
    expect(text(good)).toContain("✓ 2 kernbegrippen uitgelegd");
    expect(text(good.replace(/## Begrippen[\s\S]*?(?=## Stap 1)/, ""))).toContain('✗ sectie "Begrippen" ontbreekt');
    expect(text(good.replace("| Model | Een `select` die een tabel wordt. | stap 1 |\n", ""))).toContain("heeft 1 begrip(pen)");
    expect(text(good.replace("dbt bepaalt zelf de volgorde.", "woord ".repeat(220)))).toContain("hooguit 200: de rest hoort in de handleiding");
    expect(W.conceptsOf(good, "nl")[0]).toEqual(["Seed", "Een CSV die dbt inlaadt.", "`seeds/orders.csv`"]);
  });

  it("the reader has no dpek: a dpek command anywhere on the page is refused, in a code block too", () => {
    const folder = tmp();
    const text = (md: string) => W.checkWorkshop(md, "nl", folder).lines.join("\n");
    expect(text(goodPage(folder))).not.toContain("de lezer heeft geen dpek");
    expect(text(goodPage(folder).replace("## Opruimen\n", "## Opruimen\n```\ndpek workshop cleanup --id csv --yes\n```\n"))).toMatch(/✗ regel \d+: een dpek-commando, maar de lezer heeft geen dpek/);
    expect(text(goodPage(folder).replace("## Vooraf nodig\n", "## Vooraf nodig\n- Na te gaan met `dpek fabric branch-workspace`.\n"))).toContain("de lezer heeft geen dpek");
  });

  it("the wiki's HTML: what it shows passes, a script, a style or a bare iframe is refused, an iframe in ::: video is fine", () => {
    const folder = tmp();
    const page = goodPage(folder);
    const text = (md: string) => W.checkWorkshop(md, "nl", folder).lines.join("\n");
    const ok = page.replace("Een pipeline die", 'Een <span style="color:green">pipeline</span> <kbd>Ctrl</kbd> <del>oud</del> die');
    expect(W.checkWorkshop(ok, "nl", folder).errors, text(ok)).toBe(0);
    expect(text(page + "\n<script>alert(1)</script>\n")).toContain("<script> toont of draait de wiki niet");
    expect(text(page + '\n<iframe src="x"></iframe>\n')).toContain("<iframe> toont of draait de wiki niet");
    expect(W.checkWorkshop(page + '\n::: video\n<iframe src="https://example.test/v" allowfullscreen></iframe>\n:::\n', "nl", folder).errors).toBe(0);
    expect(text(page.replace("Een pipeline die", '<font color="#000000">Een</font> pipeline die'))).toContain("wordt op de wiki een link naar een work item");
    expect(text(page.replace("images/02-01.png)", "images/02-01.orig.png)"))).toContain("is de opname zonder afdekking");
  });

  it("the hash ignores line ends; the portal links mark what is not verified", () => {
    expect(W.hashOf("a\r\nb\n\n")).toBe(W.hashOf("a\nb"));
    expect(W.portalUrl("ws1", { id: "n1", type: "Notebook" }).verified).toBe(true);
    expect(W.portalUrl("ws1", { id: "l1", type: "Lakehouse" }).verified).toBe(false);
  });
});

describe("dpek workshop", () => {
  it("start, series and lessons: work folders outside the repository, numbered lessons, a guide, one prefix per series", async () => {
    const w = world();
    const single = JSON.parse((await w.go(["start", "--title", "Laad een CSV in het lakehouse", "--lang", "nl", "--json"])).out);
    expect(single).toMatchObject({ slug: "laad-een-csv-in-het-lakehouse", kind: "single", prefix: "ws_laad_een_csv_in_het_lakehouse_" });
    expect(single.folder.startsWith(w.ctx.env.DPEK_CONFIG_HOME!)).toBe(true);
    // no title line (the wiki shows the page's name); one workshop of one page has the line with time, level and date
    const page = readFileSync(single.pageFile, "utf8");
    expect(page).toMatch(/^<small><Beginner\|Gevorderd> · <NN> min<\/small>\n\n<Wat je hier maakt/);
    expect(page).not.toMatch(/Vorige les|Les <x> van/);
    expect(page).toContain("<details>\n<summary><strong>Opdracht 1 · ");
    expect(existsSync(join(single.folder, "shots.json"))).toBe(true);
    // a finished lesson in the form lies beside it, to follow
    expect(single.exampleFile).toBe(join(single.folder, "example.md"));
    expect(readFileSync(single.exampleFile, "utf8")).toContain("<summary><strong>Opdracht 1 · Maak de invoer</strong></summary>");
    const series = JSON.parse((await w.go(["series", "--title", "dbt in Fabric", "--lang", "nl", "--json"])).out);
    expect(series).toMatchObject({ slug: "dbt-in-fabric", kind: "overview" });
    expect(readFileSync(series.pageFile, "utf8")).toMatch(/## Wat ga je leren\?\n\n\| Onderdeel \| Wat ga je doen\? \| Duur \|/);
    expect(readFileSync(series.exampleFile, "utf8")).toContain("## Direct aan de slag met je eigen job?");
    const l1 = JSON.parse((await w.go(["start", "--series", "dbt-in-fabric", "--title", "Voorbereiding", "--json"])).out);
    const l2 = JSON.parse((await w.go(["start", "--series", "dbt-in-fabric", "--title", "Maak je eerste tabel", "--json"])).out);
    expect([l1.nr, l2.nr]).toEqual(["01", "02"]);
    expect(l2).toMatchObject({ slug: "dbt-in-fabric--02-maak-je-eerste-tabel", kind: "lesson", prefix: "ws_dbt_in_fabric_", seriesTitle: "dbt in Fabric" });
    // a lesson: the small line with its part, its place and its time, then where the reader comes from
    expect(readFileSync(l2.pageFile, "utf8")).toMatch(/^<small><[^\n]*> · Les <x> van <y> · <NN> min<\/small>\n\n<In \[NN · titel van de vorige les\]/);
    expect(W.pagePath(l2)).toBe("/Workshops/dbt in Fabric/02 Maak je eerste tabel");
    const guide = JSON.parse((await w.go(["start", "--series", "dbt-in-fabric", "--guide", "--json"])).out);
    expect(W.pagePath(guide)).toBe("/Workshops/dbt in Fabric/Handleiding");
    expect(guide.exampleFile).toBeUndefined();
    expect(readFileSync(guide.pageFile, "utf8")).toMatch(/^\[\[_TOC_\]\]\n/);
    expect((await w.go(["start", "--series", "dbt-in-fabric", "--title", "Dubbel", "--nr", "2"])).err).toContain("lesson 02 of series dbt-in-fabric is there already");
    expect((await w.go(["start", "--series", "laad-een-csv-in-het-lakehouse", "--title", "X"])).err).toContain("belongs to a series");
    expect((await w.go(["list"])).out).toMatch(/dbt-in-fabric  overview[\s\S]*  dbt-in-fabric--01-voorbereiding  lesson/);
    expect(w.calls).toEqual([]);
  });

  it("shot and register: a line per screenshot, its status as it stands, a reason where it is left out", async () => {
    const w = world();
    const s = JSON.parse((await w.go(["start", "--title", "CSV", "--json"])).out);
    expect((await w.go(["shot", "--id", "csv", "--shot", "02-07", "--step", "Controleer de eerste tabel", "--evidence", "DEV-run, Spark SQL"])).out).toContain("02-07: gepland");
    writeFileSync(join(s.folder, "images", "02-07.png"), Buffer.alloc(10));
    expect((await w.go(["register", "--id", "csv"])).out).toContain("| 02-07 | Controleer de eerste tabel | DEV-run, Spark SQL | gemaakt | - |");
    expect((await w.go(["shot", "--id", "csv", "--shot", "08-05", "--step", "Geplande start", "--status", "geblokkeerd"])).err).toContain("says why");
    await w.go(["shot", "--id", "csv", "--shot", "08-05", "--step", "Geplande start", "--status", "geblokkeerd", "--reason", "geen bevestigde trigger; configuratie als tekst"]);
    const j = JSON.parse((await w.go(["register", "--id", "csv", "--json"])).out);
    expect(j.counts).toMatchObject({ gemaakt: 1, geblokkeerd: 1 });
    expect((await w.go(["shot", "--id", "csv", "--shot", "bad id"])).err).toContain("is not a screenshot id");
    // real output shown again in a clean terminal: marked, and it names the run it came from
    expect((await w.go(["shot", "--id", "csv", "--shot", "02-08", "--step", "dbt run", "--replayed"])).err).toContain("names the run its output came from");
    expect((await w.go(["shot", "--id", "csv", "--shot", "02-08", "--step", "dbt run", "--replayed", "--evidence", "dbt run 21-12, DEV"])).out).toContain("02-08: gepland (nagespeeld)");
    const reg = await w.go(["register", "--id", "csv"]);
    expect(reg.out).toContain("| 02-08 | dbt run | nagespeeld: dbt run 21-12, DEV | gepland | - |");
    expect(reg.out).toContain("(1 replayed)");
  });

  it("mark: names covered with a solid box, one frame, the crop; the original kept so a mark can be redone", async () => {
    const w = world();
    const s = JSON.parse((await w.go(["start", "--title", "CSV", "--lang", "nl", "--json"])).out);
    const shot = join(s.folder, "images", "02-03.png");
    expect((await w.go(["mark", "--id", "csv", "--shot", "02-03", "--mask", "0,0,2,2"])).err).toContain("is not there yet");
    writeFileSync(shot, P.writePng({ width: 40, height: 20, data: Buffer.alloc(40 * 20 * 4, 255) }));
    const r = JSON.parse((await w.go(["mark", "--id", "csv", "--shot", "02-03", "--mask", "2,2,6,4", "--box", "20,8,8,4", "--crop", "0,0,30,20", "--json"])).out);
    expect(r).toMatchObject({ width: 30, height: 20, masks: 1, box: true });
    const img = P.readPng(readFileSync(shot));
    const px = (x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
    expect(px(4, 4)).toEqual([0, 0, 0, 255]); // covered
    expect(px(18, 6)).toEqual([0xe8, 0x59, 0x0c, 255]); // the frame, outside the area
    expect(px(23, 10)).toEqual([255, 255, 255, 255]); // what the frame points at stays visible
    // again from the original: the earlier cover is not kept
    await w.go(["mark", "--id", "csv", "--shot", "02-03", "--crop", "0,0,40,20"]);
    expect(P.readPng(readFileSync(shot)).data.subarray((4 * 40 + 4) * 4, (4 * 40 + 4) * 4 + 3)).toEqual(Buffer.from([255, 255, 255]));
    expect(existsSync(join(s.folder, "images", "02-03.orig.png"))).toBe(true);
    expect((await w.go(["mark", "--id", "csv", "--shot", "02-03", "--box", "1,1,2,2", "--box", "5,5,2,2"])).err).toContain("one frame per screenshot");
    expect((await w.go(["mark", "--id", "csv", "--shot", "02-03", "--mask", "35,0,10,10"])).err).toContain("does not lie inside the image (40×20)");
    expect(w.calls).toEqual([]);
  });

  it("shots and cleanup: the branch's workspace, only the workshop's items; never another workspace", async () => {
    const w = world((argv) =>
      argv[1] === "branch-workspace"
        ? { out: JSON.stringify({ result: { status: "found", id: "ws-1", name: "DEV feature 77" } }) }
        : argv[1] === "items"
          ? { out: JSON.stringify({ result: [{ id: "n1", displayName: "ws_csv_load", type: "Notebook" }, { id: "x", displayName: "orders", type: "Lakehouse" }] }) }
          : { out: "deleted" },
    );
    await w.go(["start", "--title", "CSV"]);
    const j = JSON.parse((await w.go(["shots", "--id", "csv", "--json"])).out);
    expect(j.items).toEqual([{ name: "ws_csv_load", type: "Notebook", url: "https://app.fabric.microsoft.com/groups/ws-1/synapsenotebooks/n1?experience=data-engineering", verified: true }]);
    expect(j.mask).toEqual(["DEV feature 77"]);
    expect((await w.go(["shots", "--id", "csv"])).out).toContain("OpenCode Browse");
    expect((await w.go(["cleanup", "--id", "csv"])).out).toContain("1 item(s) of csv");
    expect(w.calls.some((c) => c[1] === "item")).toBe(false);
    await w.go(["cleanup", "--id", "csv", "--yes"]);
    expect(w.calls.filter((c) => c[1] === "item")).toEqual([["fabric", "item", "delete", "--workspace", "ws-1", "--item", "n1", "--yes"]]);
    const none = world(() => ({ out: JSON.stringify({ result: { status: "skip" } }) }));
    await none.go(["start", "--title", "CSV"]);
    expect((await none.go(["cleanup", "--id", "csv"])).err).toContain("no Fabric workspace for this branch (skip)");
  });

  it("publish: refused while the form is off; without --publish only the diff with the names the images will get", async () => {
    const w = world(wiki());
    const s = JSON.parse((await w.go(["start", "--title", "Laad een CSV in het lakehouse", "--lang", "nl", "--json"])).out);
    const bad = await w.go(["publish", "--id", s.slug]);
    expect(bad.code).not.toBe(0);
    expect(w.calls).toEqual([]);
    writeFileSync(s.pageFile, goodPage(s.folder), "utf8");
    const j = JSON.parse((await w.go(["publish", "--id", s.slug, "--json"])).out);
    expect(j).toMatchObject({ published: false, page: "/Workshops/Laad een CSV in het lakehouse" });
    expect(j.images).toContainEqual({ ref: "images/02-01.png", to: "/.attachments/ws-laad-een-csv-in-het-lakehouse-02-01.png" });
    expect(w.calls.map((c) => c.slice(0, 2).join(" "))).toEqual(["wiki read", "wiki update"]);
    expect(w.calls[1]).not.toContain("--publish");
  });

  it("publish --publish: index made when missing, the page with its images and sizes, its row, and the register placed", async () => {
    const pages: Record<string, string> = {};
    const w = world(wiki(pages));
    const s = JSON.parse((await w.go(["start", "--title", "Laad een CSV in het lakehouse", "--lang", "nl", "--json"])).out);
    writeFileSync(s.pageFile, goodPage(s.folder), "utf8");
    const r = await w.go(["publish", "--id", s.slug, "--publish", "--confirmed", "--json"]);
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ published: true, images: 4, register: { geplaatst: 4 } });
    const page = pages["/Workshops/Laad een CSV in het lakehouse"];
    expect(page).toContain("](/.attachments/ws-laad-een-csv-in-het-lakehouse-02-02.png =480x)");
    expect(page).not.toContain("](images/");
    expect(pages["/Workshops"]).toContain("| [Laad een CSV in het lakehouse](/Workshops/Laad%20een%20CSV%20in%20het%20lakehouse) | 30 min | start | 21-12-2026 |");
    expect(w.calls.filter((c) => c[1] === "update").every((c) => c.includes("--confirmed"))).toBe(true);
    // published again without a change on the wiki: no stop
    expect((await w.go(["publish", "--id", s.slug, "--publish"])).code).toBe(0);
  });

  it("publish stops when the live page changed since the last publish, or was never pulled; pull takes the live text", async () => {
    const pages: Record<string, string> = {};
    const w = world(wiki(pages));
    const s = JSON.parse((await w.go(["start", "--title", "CSV", "--lang", "nl", "--json"])).out);
    writeFileSync(s.pageFile, goodPage(s.folder), "utf8");
    pages["/Workshops/CSV"] = "a page someone made by hand";
    const never = await w.go(["publish", "--id", "csv", "--publish"]);
    expect(never.err).toContain("is on the wiki already and this work folder did not come from it: dpek workshop pull --id csv");
    expect(w.calls.some((c) => c[1] === "attach" || (c[1] === "update" && c.includes("--publish")))).toBe(false);
    const pulled = await w.go(["pull", "--id", "csv"]);
    expect(pulled.out).toContain("page.md.bak");
    expect(readFileSync(s.pageFile, "utf8")).toBe("a page someone made by hand");
    expect(readFileSync(`${s.pageFile}.bak`, "utf8")).toContain("# Workshop: ");
    // after a pull the work folder knows the live text: a later edit on the wiki stops the next publish
    writeFileSync(s.pageFile, goodPage(s.folder, { register: false }), "utf8");
    pages["/Workshops/CSV"] = "changed by a colleague";
    expect((await w.go(["publish", "--id", "csv", "--publish"])).err).toContain("was changed on the wiki since dpek last published or pulled it");
    expect((await w.go(["publish", "--id", "csv", "--publish", "--overwrite"])).code).toBe(0);
    expect(pages["/Workshops/CSV"]).toContain("# Workshop: ");
  });

  it("checks a whole local series, keeps going past missing drafts and includes skipped numbers and the register", async () => {
    const w = world();
    const series = W.startWorkshop(w.ctx.env, "Teams", "nl", 1, { kind: "overview" });
    const first = W.startWorkshop(w.ctx.env, "Start", "nl", 2, { kind: "lesson", series });
    const third = W.startWorkshop(w.ctx.env, "End", "nl", 3, { kind: "lesson", series, nr: "03" });
    W.startWorkshop(w.ctx.env, "", "nl", 4, { kind: "guide", series });
    W.startWorkshop(w.ctx.env, "", "nl", 5, { kind: "extras", series });
    W.startWorkshop(w.ctx.env, "Elsewhere", "nl", 6);
    rmSync(first.pageFile);
    expect((await w.go(["shot", "--id", third.slug, "--shot", "03-01", "--step", "open"])).code).toBe(0);
    const r = await w.go(["check", "--series", series.slug, "--json"]);
    expect(r.code).not.toBe(0);
    const result = JSON.parse(r.out);
    expect(result.gaps).toEqual(["02"]);
    expect(result.pages.map((x: W.WorkshopState) => x.kind)).toEqual(["overview", "lesson", "lesson", "guide", "extras"]);
    expect(result.pages[1]).toMatchObject({ id: first.slug, source: "missing", errors: 1 });
    expect(result.pages[2]).toMatchObject({ id: third.slug, live: "unchecked", report: { open: ["03-01 (gepland)"] } });
    expect(result.pages[2].lines.length).toBeGreaterThan(0);
    expect((await w.go(["check", "--series", series.slug])).out).toContain("03-01 (gepland)");
    expect((await w.go(["check", "--series", first.slug])).err).toContain("not a series");
    expect((await w.go(["check", "--series", series.slug, "--id", third.slug])).err).toContain("--id or --series");
    expect((await w.go(["check", "--live", "--id", first.slug])).err).toContain("--series");
    expect(w.calls).toEqual([]);
  });


  it("compares the other lessons with one chosen sample and flags specific gaps without publishing", async () => {
    const w = world();
    const series = W.startWorkshop(w.ctx.env, "Practice", "nl", 1, { kind: "overview" });
    const lessons = ["Intro", "Build", "Test"].map((title, i) => W.startWorkshop(w.ctx.env, title, "nl", 2+i, { kind: "lesson", series }));
    const sample = [
      "Een korte les.", "", "<details>", "<summary><strong>Opdracht 1 · Lees de bron</strong></summary>", "",
      '<span title="Een seed is een bestand"><img src="icons/info.png" /></span>', "![Invoer](images/a.png)",
      "<details>", "<summary>Bekijk het antwoord</summary>", "", "Het antwoord is 3.", "</details>", "",
      "**Verwacht resultaat:** Drie rijen.", "</details>",
    ];
    writeFileSync(lessons[0].pageFile, sample.join("\n"));
    writeFileSync(lessons[1].pageFile, sample.join("\n").replace("Lees de bron", "Lees iets anders"));
    const bad = sample.slice(0, 5).concat(["```html", ...sample.slice(5, -1), "```", "</details>"]).join("\n");
    writeFileSync(lessons[2].pageFile, bad);
    const args = ["check", "--series", series.slug, "--like"];
    const result = await w.go([...args, "01", "--json"]);
    const r = JSON.parse(result.out);
    expect(r.comparison).toMatchObject({ reference: lessons[0].slug, compared: 2, matching: 1 });
    expect(r.comparison.lessons[0]).toMatchObject({ id: lessons[1].slug, gaps: [] });
    expect(r.comparison.lessons[1]).toMatchObject({ id: lessons[2].slug,
      gaps: expect.arrayContaining(["Opdracht 1: tooltip", "Opdracht 1: answer", "Opdracht 1: expected result", "Opdracht 1: image"]) });
    expect(r.incomplete).toBe(true);
    const plain = await w.go([...args, lessons[0].slug]);
    expect(plain.out).toContain("1/2");
    expect(plain.out).toContain("Opdracht 1: answer");
    expect(readFileSync(lessons[2].pageFile, "utf8")).toEqual(bad);
    expect(w.calls).toEqual([]);
  });

  it("refuses an unknown or unusable reference, and never skips an unreadable lesson", async () => {
    const w = world();
    const series = W.startWorkshop(w.ctx.env, "Practice", "en", 1, { kind: "overview" });
    const one = W.startWorkshop(w.ctx.env, "One", "en", 2, { kind: "lesson", series });
    const two = W.startWorkshop(w.ctx.env, "Two", "en", 3, { kind: "lesson", series });
    const args = ["check", "--series", series.slug, "--like"];
    expect((await w.go([...args, "other", "--live"])).err).toContain("--like");
    expect((await w.go(["check", "--id", one.slug, "--like", "02"])).err).toContain("--series");
    writeFileSync(one.pageFile,"No tasks here.");
    expect((await w.go([...args, "01"])).err).toContain("no assignments");
    writeFileSync(one.pageFile, "## Step 1: Read\n\n**Expected result:** Yes");
    rmSync(two.pageFile);
    const r = JSON.parse((await w.go([...args, one.slug, "--json"])).out);
    expect(r.comparison).toMatchObject({ matching: 0, compared: 1, lessons: [{ id: two.slug, gaps: ["page unavailable"] }] });
    expect(w.calls).toEqual([]);
  });

  it("compares the live tree with the series, flags local edits, wiki edits, new pages and unknown reads, never publishes", async () => {
    const pages = { "/Team/Data": "## Data", "/Team/Data/A": "## Lesson", "/Team/Data/Extra": "# Extra" };
    const read = wiki(pages);
    const w = world((a) => a[1] === "pages" ? { out: JSON.stringify({ pages: Object.keys(pages) }) }
      : a.includes("/Team/Data/Denied") ? { code: 1, err: "403" } : read(a));
    const series = W.startWorkshop(w.ctx.env, "Data", "en", 1, { kind: "overview", page: "/Team/Data" });
    const a = W.startWorkshop(w.ctx.env, "One", "en", 2, { kind: "lesson", series, page: "/Team/Data/A" });
    W.startWorkshop(w.ctx.env, "Two", "en", 3, { kind: "lesson", series, page: "/Team/Data/Denied" });
    W.startWorkshop(w.ctx.env, "Three", "en", 4, { kind: "lesson", series, page: "/Team/Data/Gone" });
    for (const id of [series.slug, a.slug]) expect((await w.go(["pull", "--id", id])).code).toBe(0);
    writeFileSync(a.pageFile, "local edit");
    pages["/Team/Data"] = "changed";
    const r = await w.go(["check", "--series", series.slug, "--live", "--wiki", "sample", "--json"]);
    expect(r.code).not.toBe(0);
    const j = JSON.parse(r.out);
    expect(j.wikiOnly).toEqual(["/Team/Data/Extra"]);
    expect(j.pages[0]).toMatchObject({ source: "unchanged", live: "changed" });
    expect(j.pages[1]).toMatchObject({ source: "changed", live: "matches" });
    expect(j.pages[2].live).toBe("unknown");
    expect(j.pages[3].live).toBe("missing");
    expect(readFileSync(a.pageFile, "utf8")).toBe("local edit");
    expect(w.calls.slice(2)).toHaveLength(5);
    expect(w.calls.slice(2).every(a => a[0] === "wiki" && ["read", "pages"].includes(a[1]) && a.includes("sample"))).toBe(true);
    expect(w.calls.slice(2).filter(a => a.includes("--out")).every(a => !existsSync(a[a.indexOf("--out") + 1]))).toBe(true);
  });

  it("a lesson is published below its series, after the series page, and puts its row in the route of the series", async () => {
    const pages: Record<string, string> = {};
    const w = world(wiki(pages));
    const series = JSON.parse((await w.go(["series", "--title", "dbt in Fabric", "--lang", "nl", "--json"])).out);
    const lesson = JSON.parse((await w.go(["start", "--series", "dbt-in-fabric", "--title", "Maak je eerste tabel", "--json"])).out);
    writeFileSync(lesson.pageFile, goodPage(lesson.folder, { title: "# 01 · Maak je eerste tabel" }), "utf8");
    expect((await w.go(["publish", "--id", lesson.slug, "--publish"])).err).toContain("the series page /Workshops/dbt in Fabric is not on the wiki yet");
    writeFileSync(series.pageFile, "# dbt in Fabric\n> Duur: 3 × 30 min · Niveau: start · Laatst getest: 21-12-2026\n\nWat je kunt na de serie.\n\n| Les | Duur | Je eindigt met |\n| --- | --- | --- |\n", "utf8");
    expect((await w.go(["publish", "--id", "dbt-in-fabric", "--publish"])).code).toBe(0);
    expect(pages["/Workshops"]).toContain("[dbt in Fabric](/Workshops/dbt%20in%20Fabric)");
    const r = await w.go(["publish", "--id", lesson.slug, "--publish"]);
    expect(r.code, r.err).toBe(0);
    expect(pages["/Workshops/dbt in Fabric/01 Maak je eerste tabel"]).toContain("# 01 · Maak je eerste tabel");
    const row = "| [01 · Maak je eerste tabel](/Workshops/dbt%20in%20Fabric/01%20Maak%20je%20eerste%20tabel) | 30 min | Een pipeline die een CSV in bronze laadt. |";
    expect(pages["/Workshops/dbt in Fabric"]).toContain(row);
    const seriesCheck = JSON.parse((await w.go(["check", "--series", series.slug, "--json"])).out);
    expect(seriesCheck.pages.map((p: { source: string }) => p.source)).toEqual(["unchanged", "unchanged"]);
    // the solution goes along as one zip; publishing again without a change in it gives the same name
    mkdirSync(join(lesson.folder, "solution"), { recursive: true });
    writeFileSync(join(lesson.folder, "solution", "orders.sql"), "select 1");
    writeFileSync(lesson.pageFile, readFileSync(lesson.pageFile, "utf8").replace("## Opruimen", "Niet af? [Download de uitwerking](solution.zip) en draai `dbt run`.\n\n## Opruimen"), "utf8");
    expect((await w.go(["publish", "--id", lesson.slug, "--publish"])).code).toBe(0);
    const link = /\/\.attachments\/ws-dbt-in-fabric--01-maak-je-eerste-tabel-solution-[0-9a-f]{8}\.zip/.exec(pages["/Workshops/dbt in Fabric/01 Maak je eerste tabel"])?.[0];
    expect(link).toBeDefined();
    expect(w.calls.some((c) => c[1] === "attach" && link!.endsWith(c[c.indexOf("--name") + 1]))).toBe(true);
    expect((await w.go(["publish", "--id", lesson.slug, "--publish"])).code).toBe(0);
    expect(pages["/Workshops/dbt in Fabric/01 Maak je eerste tabel"]).toContain(link);
    // the series' own work folder has the row too, and its next publish is not stopped by the change the lesson made
    expect(readFileSync(series.pageFile, "utf8")).toContain(row);
    expect((await w.go(["publish", "--id", "dbt-in-fabric", "--publish"])).code).toBe(0);
    expect(pages["/Workshops"].match(/dbt in Fabric\]/g)).toHaveLength(1);
  });

  it("an existing series is taken over: its pages keep their paths, pull first, and publish keeps headings and links", async () => {
    const pages: Record<string, string> = {
      "/Workshops/dbt-workshop": "# dbt\n> Duur: 3 × 30 min · Niveau: start · Laatst getest: 01-12-2026\n\nOud.\n\n| Les | Duur | Je eindigt met |\n| --- | --- | --- |\n",
      "/Workshops/dbt-workshop/Les 2 - Tabel": '# Les 2\n## Oefening 3: joins\n<a id="oef-3"></a>\nTekst.\n',
    };
    const w = world(wiki(pages));
    const series = JSON.parse((await w.go(["series", "--title", "dbt", "--page", "/Workshops/dbt-workshop", "--lang", "nl", "--json"])).out);
    expect(W.pagePath(series)).toBe("/Workshops/dbt-workshop");
    expect((await w.go(["pull", "--id", "dbt"])).code).toBe(0);
    const lesson = JSON.parse((await w.go(["start", "--series", "dbt", "--nr", "02", "--title", "Maak je eerste tabel", "--page", "/Workshops/dbt-workshop/Les 2 - Tabel", "--json"])).out);
    const fresh = JSON.parse((await w.go(["start", "--series", "dbt", "--title", "Tests", "--json"])).out);
    expect(W.pagePath(fresh)).toBe("/Workshops/dbt-workshop/03 Tests");
    expect((await w.go(["pull", "--id", lesson.slug])).code).toBe(0);
    writeFileSync(lesson.pageFile, goodPage(lesson.folder, { title: "# 02 · Maak je eerste tabel" }), "utf8");
    const stop = await w.go(["publish", "--id", lesson.slug, "--publish"]);
    expect(stop.err + stop.out).toContain("drops 3 heading(s), anchor(s) or link(s)");
    expect(stop.err).toContain('<a id="oef-3">');
    expect(pages["/Workshops/dbt-workshop/Les 2 - Tabel"]).toContain("# Les 2");
    const diff = await w.go(["publish", "--id", lesson.slug]);
    expect(diff.out).toContain("! dropped from the live page: # Oefening 3: joins");
    writeFileSync(lesson.pageFile, `${goodPage(lesson.folder, { title: "# 02 · Maak je eerste tabel", register: false })}\n\n## Oefening 3: joins\n<a id="oef-3"></a>\n`.replace("# 02 · Maak je eerste tabel", "# 02 · Maak je eerste tabel\n\n# Les 2"), "utf8");
    const r = await w.go(["publish", "--id", lesson.slug, "--publish"]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/screenshots: 4 gemaakt, 4 live geplaatst, 0 live gecontroleerd, 0 bewust als tekst, 0 geblokkeerd; open: 02-01 \(geplaatst\)/);
    expect(pages["/Workshops/dbt-workshop"]).toContain("| [02 · Maak je eerste tabel](/Workshops/dbt-workshop/Les%202%20-%20Tabel) |");
  });

  it("publish --publish stops at the first refused write, and says which", async () => {
    const w = world((argv) => (argv[1] === "attach" ? { code: 1, err: "a code wiki cannot take attachments" } : argv[1] === "read" ? { code: 1, err: "not found (404)" } : { out: "{}" }));
    const s = JSON.parse((await w.go(["start", "--title", "CSV", "--lang", "nl", "--json"])).out);
    writeFileSync(s.pageFile, goodPage(s.folder), "utf8");
    const r = await w.go(["publish", "--id", s.slug, "--publish"]);
    expect(r.err).toContain("uploading images/02-01.png: a code wiki cannot take attachments");
    expect(w.calls.filter((c) => c[1] === "update")).toEqual([]);
  });
});
