import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runner } from "../src/commands/workshop.js";
import { attachmentName, checkWorkshop, imagesOf, metaOf, newIndex, ofWorkshop, portalUrl, prefixOf, slugOf, withAttachments, withIndexRow } from "../src/lib/workshop.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";

const real = runner.dpek;
afterEach(() => {
  runner.dpek = real;
});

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

/** A page in the form, with `n` steps and real images in the work folder. */
function goodPage(folder: string, o: { steps?: number; extraImages?: number } = {}): string {
  mkdirSync(join(folder, "images"), { recursive: true });
  const imgs = ["result.png", "lakehouse.png", "pipeline.png", "run.png", ...Array.from({ length: o.extraImages ?? 0 }, (_, i) => `extra-${i}.png`)];
  for (const f of imgs) writeFileSync(join(folder, "images", f), Buffer.alloc(2048));
  const words = (n: number) => Array.from({ length: n }, (_, i) => `woord${i}`).join(" ");
  const steps = Array.from({ length: o.steps ?? 3 }, (_, i) =>
    [`## Stap ${i + 1}: De tabel orders staat in bronze`, "1. Open de terminal in de repository.", "2. Draai `dpek fabric run --item ws_csv_load --wait`.", "", `**Controle:** de run is geslaagd. ${words(40)}`, i === 0 ? "\n![De lakehouse met de tabel orders](images/lakehouse.png)" : i === 1 ? "\n![De pipeline met drie activiteiten](images/pipeline.png)" : "\n![Een geslaagde run in de monitor](images/run.png)"].join("\n"),
  ).join("\n\n");
  return [
    "# Workshop: Laad een CSV in het lakehouse",
    "> Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026",
    "",
    "## Wat je bouwt",
    `Een pipeline die een CSV in bronze laadt. ${words(120)}`,
    "",
    "![De tabel orders met 1.204 rijen in de lakehouse](images/result.png)",
    "",
    "## Wat je leert",
    `- Je maakt een pipeline. ${words(60)}`,
    "",
    "## Vooraf nodig",
    `- Een feature-branch met een eigen workspace. ${words(60)}`,
    "",
    steps,
    "",
    "## Resultaat",
    "![De tabel orders met 1.204 rijen](images/result.png)",
    "",
    `De tabel orders heeft 1.204 rijen. ${words(80)}`,
    ...Array.from({ length: o.extraImages ?? 0 }, (_, i) => `\n![Extra ${i}](images/extra-${i}.png)`),
    "",
    "## Als het misgaat",
    "| Melding | Oorzaak | Oplossing |",
    "| --- | --- | --- |",
    "| 404 | Verkeerde map | Kies Files |",
    "",
    "## Opruimen",
    "`dpek workshop cleanup --id laad-een-csv-in-het-lakehouse --yes`",
    "",
    "## Verder",
    "- [dbt-workshop](/Workshops/dbt)",
  ].join("\n");
}

describe("the form of a workshop (dpek workshop check)", () => {
  it("a page in the form passes every check", () => {
    const folder = tmp();
    const r = checkWorkshop(goodPage(folder), "nl", folder);
    expect(r.errors, r.lines.join("\n")).toBe(0);
    expect(r.lines.join("\n")).toContain("✓ de secties staan in de vaste volgorde");
    expect(r.lines.join("\n")).toContain("✓ 3 stap(pen)");
  });

  it("each part of the form that is off is its own line, and the template as shipped does not pass", () => {
    const folder = tmp();
    const page = goodPage(folder)
      .replace("> Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026\n", "")
      .replace("## Opruimen", "## Klaar")
      .replace(/\*\*Controle:\*\*[^\n]*\n\n!\[De pipeline[^\n]*/, "geen controle")
      .replace("](images/run.png)", "](images/missing.png)")
      .replace("![De lakehouse met de tabel orders](images/lakehouse.png)", "![](images/lakehouse.png)")
      .replace("## Verder", "## Verder\n<nog in te vullen>");
    const r = checkWorkshop(page, "nl", folder);
    const text = r.lines.join("\n");
    expect(text).toContain('✗ geen regel "> Duur: ... · Niveau: ... · Laatst getest: <datum>" onder de titel');
    expect(text).toContain('✗ sectie "Opruimen" ontbreekt');
    expect(text).toContain('✗ Stap 2: De tabel orders staat in bronze: geen "**Controle:**"');
    expect(text).toContain("✗ images/missing.png bestaat niet in images/");
    expect(text).toContain("✗ images/lakehouse.png: geen alt-tekst");
    expect(text).toContain('"<nog in te vullen>" is nog niet ingevuld');
    expect(r.errors).toBeGreaterThanOrEqual(6);
    // the template itself: placeholders and no images are never "ready"
    const tpl = readFileSync(join(__dirname, "..", "..", "team-pack", ".agents", "skills", "_shared", "assets", "workshop.md"), "utf8");
    expect(checkWorkshop(tpl, "nl", tmp()).errors).toBeGreaterThan(0);
  });

  it("too many steps or actions, heavy images, a long page and personal ids are said; an English page in English", () => {
    const folder = tmp();
    const page = goodPage(folder, { steps: 7 }).replace("2. Draai", "2. a\n3. b\n4. c\n5. d\n6. e\n7. f\n8. Draai") + "\nmail: someone@example.com";
    writeFileSync(join(folder, "images", "result.png"), Buffer.alloc(400 * 1024));
    const text = checkWorkshop(page, "nl", folder).lines.join("\n");
    expect(text).toContain("✗ 7 stappen, hooguit 6");
    expect(text).toContain("! Stap 1: De tabel orders staat in bronze: 8 handelingen, hooguit 7");
    expect(text).toContain("! images/result.png: 400 KB");
    expect(text).toContain('"someone@example.com" ziet eruit als een e-mailadres');
    // a page that is too short to teach anything is said, never refused
    const short = checkWorkshop(goodPage(tmp()).replace(/woord\d+ ?/g, ""), "nl", folder).lines.join("\n");
    expect(short).toMatch(/! \d+ woorden; een workshop houdt het bij 600 tot 1200/);
    const en = readFileSync(join(__dirname, "..", "..", "team-pack", ".agents", "skills", "_shared", "assets", "workshop.en.md"), "utf8");
    expect(checkWorkshop(en, "en", tmp()).lines.join("\n")).toContain("is not filled in");
  });
});

describe("the parts without side effects", () => {
  it("slug, prefix, images, attachment names and the page pointed at them", () => {
    expect(slugOf("Workshop: Laad een CSV in het lakehouse")).toBe("laad-een-csv-in-het-lakehouse");
    expect(slugOf("dbt: incrementele modellen ✓")).toBe("dbt-incrementele-modellen");
    expect(prefixOf("dbt-basis")).toBe("ws_dbt_basis_");
    const md = "![a](images/x.png)\n```\n![not an image](images/code.png)\n```\n![b](https://example.test/y.png)";
    expect(imagesOf(md).map((i) => i.ref)).toEqual(["images/x.png", "https://example.test/y.png"]);
    expect(attachmentName("dbt-basis", "images/stap 1.png")).toBe("ws-dbt-basis-stap-1.png");
    expect(withAttachments("![a](images/x.png) ![b](images/z.png)", new Map([["images/x.png", "/.attachments/ws-a-x.png"]]))).toBe("![a](/.attachments/ws-a-x.png) ![b](images/z.png)");
  });

  it("the index: a new one gets the table, a row is added once and replaced when the workshop is published again", () => {
    const meta = metaOf("> Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026");
    expect(meta).toEqual({ time: "30 min", level: "start", tested: "21-12-2026" });
    const first = withIndexRow(undefined, "nl", "/Workshops/Laad een CSV", "Laad een CSV", meta);
    expect(first).toContain(newIndex("nl").trim());
    expect(first).toContain("| [Laad een CSV](/Workshops/Laad%20een%20CSV) | 30 min | start | 21-12-2026 |");
    const second = withIndexRow(first, "nl", "/Workshops/dbt", "dbt", { time: "45 min", level: "gevorderd", tested: "22-12-2026" });
    const again = withIndexRow(second, "nl", "/Workshops/Laad een CSV", "Laad een CSV", { ...meta, tested: "05-01-2027" });
    const rows = again.split("\n").filter((l) => l.startsWith("| ["));
    expect(rows).toEqual(["| [Laad een CSV](/Workshops/Laad%20een%20CSV) | 30 min | start | 05-01-2027 |", "| [dbt](/Workshops/dbt) | 45 min | gevorderd | 22-12-2026 |"]);
    // an index the team wrote itself keeps its text; a table is added when it has none
    expect(withIndexRow("# Onze workshops\n\nZie hieronder.", "nl", "/Workshops/x", "x", meta)).toMatch(/^# Onze workshops\n\nZie hieronder\.\n\n\| Workshop \| Duur/);
  });

  it("portal links: the notebook form is the one dpek knows, the others are marked, and the workspace list always works", () => {
    expect(portalUrl("ws1", { id: "n1", type: "Notebook" })).toEqual({ url: "https://app.fabric.microsoft.com/groups/ws1/synapsenotebooks/n1?experience=data-engineering", verified: true });
    expect(portalUrl("ws1", { id: "l1", type: "Lakehouse" }).verified).toBe(false);
    expect(portalUrl("ws1", { id: "x", type: "Eventstream" })).toEqual({ url: "https://app.fabric.microsoft.com/groups/ws1/list?experience=data-engineering", verified: true });
    expect(ofWorkshop([{ displayName: "WS_CSV_load" }, { displayName: "orders" }, { displayName: "ws_csvx" }], "ws_csv_").map((i) => i.displayName)).toEqual(["WS_CSV_load"]);
  });
});

describe("dpek workshop", () => {
  it("start: a work folder outside the repository from the template in the team language; a second one of that name is refused", async () => {
    const w = world();
    const r = await w.go(["start", "--title", "Laad een CSV in het lakehouse", "--lang", "nl", "--json"]);
    expect(r.code, r.err).toBe(0);
    const s = JSON.parse(r.out);
    expect(s).toMatchObject({ slug: "laad-een-csv-in-het-lakehouse", prefix: "ws_laad_een_csv_in_het_lakehouse_", lang: "nl" });
    expect(s.folder.startsWith(w.ctx.env.DPEK_CONFIG_HOME!)).toBe(true);
    expect(readFileSync(s.pageFile, "utf8")).toMatch(/^# Workshop: Laad een CSV in het lakehouse\n/);
    expect(existsSync(join(s.folder, "images"))).toBe(true);
    expect((await w.go(["start", "--title", "Laad een CSV in het lakehouse"])).err).toContain("is on this PC already");
    expect((await w.go(["start", "--title", "a/b"])).err).toContain("cannot have");
    expect((await w.go(["list"])).out).toContain("laad-een-csv-in-het-lakehouse");
    expect(w.calls).toEqual([]);
  });

  it("shots: the branch's workspace, only the workshop's items, each with its link and file name, and what to cover", async () => {
    const w = world((argv) =>
      argv[1] === "branch-workspace"
        ? { out: JSON.stringify({ result: { status: "found", id: "ws-1", name: "DEV feature 77" } }) }
        : { out: JSON.stringify({ result: [{ id: "n1", displayName: "ws_csv_load", type: "Notebook" }, { id: "x", displayName: "orders", type: "Lakehouse" }] }) },
    );
    await w.go(["start", "--title", "CSV"]);
    const r = await w.go(["shots", "--id", "csv", "--json"]);
    expect(r.code, r.err).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.items).toEqual([{ name: "ws_csv_load", type: "Notebook", url: "https://app.fabric.microsoft.com/groups/ws-1/synapsenotebooks/n1?experience=data-engineering", verified: true, file: "images/notebook-load.png" }]);
    expect(j.mask).toEqual(["DEV feature 77"]);
    expect(w.calls).toEqual([["fabric", "branch-workspace", "--json"], ["fabric", "items", "--workspace", "ws-1", "--json"]]);
    expect((await w.go(["shots", "--id", "csv"])).out).toContain("never sign in yourself");
  });

  it("shots and cleanup refuse a branch without a workspace of its own: never another workspace", async () => {
    const w = world(() => ({ out: JSON.stringify({ result: { status: "skip" } }) }));
    await w.go(["start", "--title", "CSV"]);
    const r = await w.go(["cleanup", "--id", "csv"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("no Fabric workspace for this branch (skip)");
    expect(w.calls.some((c) => c[1] === "items" || c[1] === "item")).toBe(false);
  });

  it("publish: refused while the form is off; without --publish only the diff with the names the images will get", async () => {
    const w = world((argv) => (argv[0] === "wiki" && argv[1] === "update" ? { out: "diff of the page" } : { out: "{}" }));
    const s = JSON.parse((await w.go(["start", "--title", "Laad een CSV in het lakehouse", "--lang", "nl", "--json"])).out);
    const bad = await w.go(["publish", "--id", s.slug]);
    expect(bad.code).not.toBe(0);
    expect(bad.out).toContain("not published");
    expect(w.calls).toEqual([]);
    writeFileSync(s.pageFile, goodPage(s.folder), "utf8");
    const r = await w.go(["publish", "--id", s.slug, "--json"]);
    expect(r.code, r.err).toBe(0);
    const j = JSON.parse(r.out);
    expect(j).toMatchObject({ published: false, page: "/Workshops/Laad een CSV in het lakehouse" });
    expect(j.images).toContainEqual({ ref: "images/result.png", to: "/.attachments/ws-laad-een-csv-in-het-lakehouse-result.png" });
    // nothing uploaded, nothing written: one diff
    expect(w.calls.map((c) => c.slice(0, 2).join(" "))).toEqual(["wiki update"]);
    expect(w.calls[0]).not.toContain("--publish");
  });

  it("publish --publish: the images, the index page made when it is missing, the page, then its row in the index", async () => {
    const bodies: Record<string, string> = {};
    const w = world((argv) => {
      if (argv[1] === "attach") return { out: JSON.stringify({ path: `/.attachments/${argv[argv.indexOf("--name") + 1]}` }) };
      if (argv[1] === "read") return { code: 1, err: "page /Workshops not found (404)" };
      if (argv[1] === "update") bodies[`${argv[argv.indexOf("--page") + 1]}#${Object.keys(bodies).length}`] = readFileSync(argv[argv.indexOf("--body-file") + 1], "utf8");
      return { out: "ok" };
    });
    const s = JSON.parse((await w.go(["start", "--title", "Laad een CSV in het lakehouse", "--lang", "nl", "--json"])).out);
    writeFileSync(s.pageFile, goodPage(s.folder), "utf8");
    const r = await w.go(["publish", "--id", s.slug, "--publish", "--confirmed", "--json"]);
    expect(r.code, r.err).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ published: true, images: 4, index: true });
    const order = w.calls.map((c) => `${c[1]} ${c[c.indexOf("--page") + 1]}`);
    expect(order).toEqual([
      ...["result", "lakehouse", "pipeline", "run"].map(() => "attach /Workshops"),
      "read /Workshops",
      "update /Workshops",
      "update /Workshops/Laad een CSV in het lakehouse",
      "update /Workshops",
    ]);
    // the user's confirmation goes along to every write; the page points at the uploaded images only
    expect(w.calls.filter((c) => c[1] === "update").every((c) => c.includes("--confirmed") && c.includes("--publish"))).toBe(true);
    const page = Object.entries(bodies).find(([k]) => k.startsWith("/Workshops/Laad"))![1];
    expect(page).toContain("](/.attachments/ws-laad-een-csv-in-het-lakehouse-result.png)");
    expect(page).not.toContain("](images/");
    const [made, row] = Object.entries(bodies).filter(([k]) => k.startsWith("/Workshops#")).map(([, v]) => v);
    expect(made).toBe(newIndex("nl"));
    expect(row).toContain("| [Laad een CSV in het lakehouse](/Workshops/Laad%20een%20CSV%20in%20het%20lakehouse) | 30 min | start | 21-12-2026 |");
    expect((await w.go(["list"])).out).toContain("(published: /Workshops/Laad een CSV in het lakehouse)");
  });

  it("publish --publish stops at the first refused write, and says which", async () => {
    const w = world((argv) => (argv[1] === "attach" ? { code: 1, err: "a code wiki cannot take attachments" } : { out: "{}" }));
    const s = JSON.parse((await w.go(["start", "--title", "CSV", "--lang", "nl", "--json"])).out);
    writeFileSync(s.pageFile, goodPage(s.folder), "utf8");
    const r = await w.go(["publish", "--id", s.slug, "--publish"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("uploading images/result.png: a code wiki cannot take attachments");
    expect(w.calls.filter((c) => c[1] === "update")).toEqual([]);
  });

  it("cleanup: lists the workshop's items; --yes deletes only those, through dpek fabric item delete, and says what was refused", async () => {
    const w = world((argv) => {
      if (argv[1] === "branch-workspace") return { out: JSON.stringify({ result: { status: "found", id: "ws-1", name: "DEV feature 77" } }) };
      if (argv[1] === "items") return { out: JSON.stringify({ result: [{ id: "n1", displayName: "ws_csv_load", type: "Notebook" }, { id: "l1", displayName: "ws_csv_lh", type: "Lakehouse" }, { id: "o", displayName: "orders", type: "Notebook" }] }) };
      return argv.includes("l1") ? { code: 1, err: "refused: a lakehouse with tables" } : { out: "deleted" };
    });
    await w.go(["start", "--title", "CSV"]);
    const list = await w.go(["cleanup", "--id", "csv"]);
    expect(list.out).toContain("2 item(s) of workshop csv");
    expect(list.out).not.toContain("orders");
    expect(w.calls.some((c) => c[1] === "item")).toBe(false);
    const r = await w.go(["cleanup", "--id", "csv", "--yes"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("1 of 2 item(s) of workshop csv deleted");
    expect(r.out).toContain("not deleted: ws_csv_lh: refused: a lakehouse with tables");
    expect(w.calls.filter((c) => c[1] === "item")).toEqual([
      ["fabric", "item", "delete", "--workspace", "ws-1", "--item", "n1", "--yes"],
      ["fabric", "item", "delete", "--workspace", "ws-1", "--item", "l1", "--yes"],
    ]);
  });
});
