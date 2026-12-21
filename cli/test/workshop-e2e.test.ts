import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import { expect, it } from "vitest";
import { writePng } from "../src/lib/png.js";
import * as W from "../src/lib/workshop.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, tmp, type Route } from "./helpers.js";

/**
 * The whole way with the real commands: only the network is replaced, by a wiki that behaves as Azure DevOps does (a page
 * needs its parent, a change needs the page's version, an attachment comes back from the wiki's repository). The other
 * workshop tests replace the wiki commands themselves, so only this one sees whether the commands fit each other.
 */
function azureDevOps() {
  const pages: Record<string, { content: string; etag: string }> = {};
  const files: Record<string, Buffer> = {};
  let n = 0;
  const tag = () => String(++n).padStart(40, "0");
  const wiki = { id: "w-team", name: "team.wiki", type: "projectWiki", projectId: "p1", repositoryId: "w-team", mappedPath: "/", versions: [{ version: "wikiMaster" }] };
  const at = (url: string, k: string) => new URL(url).searchParams.get(k) ?? "";
  const routes: Route[] = [
    { match: /\/_apis\/connectionData/, respond: () => ({ body: { authenticatedUser: { id: "me", providerDisplayName: "Test User" } } }) },
    { match: /\/_apis\/wiki\/wikis(\?|\/w-team\?|\/team\.wiki\?)/, respond: (c) => ({ body: /wikis\?/.test(c.url) ? { value: [wiki] } : wiki }) },
    { match: /\/_apis\/projects\?/, respond: () => ({ body: { value: [{ id: "p1", name: "test-project" }] } }) },
    {
      match: /wikis\/w-team\/pages\?/,
      respond: (c) => {
        const p = pages[at(c.url, "path")];
        return p ? { body: { id: 7, path: at(c.url, "path"), gitItemPath: "/x.md", content: p.content }, headers: { etag: `"${p.etag}"` } } : { status: 404, body: { message: "Wiki page could not be found (404)" } };
      },
    },
    {
      method: "PUT",
      match: /wikis\/w-team\/pages\?/,
      respond: (c) => {
        const path = at(c.url, "path");
        const parent = path.slice(0, path.lastIndexOf("/"));
        if (parent && !pages[parent]) return { status: 404, body: { message: `The parent page ${parent} does not exist` } };
        const cur = pages[path];
        if (cur && (c.headers as Record<string, string>)["If-Match"] !== `"${cur.etag}"`) return { status: 412, body: { message: "The page has been modified" } };
        pages[path] = { content: (c.body as { content: string }).content, etag: tag() };
        return { body: { path }, headers: { etag: `"${pages[path].etag}"` } };
      },
    },
    {
      method: "PUT",
      match: /wikis\/w-team\/attachments\?/,
      respond: (c) => {
        const raw = c.body as unknown;
        const text = typeof raw === "string" ? raw : Buffer.from(raw as Uint8Array).toString("latin1");
        files[at(c.url, "name")] = Buffer.from(text, "base64");
        return { body: { name: at(c.url, "name"), path: `/.attachments/${at(c.url, "name")}` } };
      },
    },
  ];
  const f = fakeFetch(routes);
  // the bytes of an attachment, as the wiki's repository gives them
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (/git\/repositories\/w-team\/items\?/.test(url)) {
      const file = files[at(url, "path").replace("/.attachments/", "")];
      return file ? new Response(new Uint8Array(file), { status: 200, headers: { "content-type": "application/octet-stream" } }) : new Response("{}", { status: 404 });
    }
    if (init?.body && typeof init.body !== "string") return f.fn(input as never, { ...init, body: Buffer.from(init.body as Uint8Array).toString("latin1") } as never);
    return f.fn(input as never, init as never);
  }) as typeof fetch;
  return { pages, files, fetchFn };
}

const lesson = (title: string) =>
  `# 01 · ${title}
> Duur: 30 min · Niveau: start · Laatst getest: 21-12-2026

Op deze pagina ga je een tabel maken.

## Wat je bouwt
Een tabel met 312 rijen.

![De tabel met 312 rijen](images/01-01.png =800x)

## Wat je leert
- Je maakt een model.

## Vooraf nodig
- \`dbt --version\` toont een versie.

## Begrippen
| Begrip | Wat het is | In deze les |
| --- | --- | --- |
| Model | Een SQL-bestand dat een tabel wordt | stap 1 |
| Test | Een controle op de tabel | stap 1 |

## Stap 1: De tabel staat er
1. Draai \`dbt run\`.

> **Verwacht resultaat:** de tabel heeft 312 rijen.

## Resultaat
| Meting | Waarde |
| --- | --- |
| rijen | 312 |

![De tabel met 312 rijen](images/01-01.png =800x)

## Extra oefening
Voeg een filter toe.

<details>
<summary>Toon het antwoord</summary>

Met \`where\`.

</details>

## Als het misgaat
| Melding | Oorzaak | Oplossing |
| --- | --- | --- |
| Not found | Naam klopt niet | Neem de naam over |

Niet af? [Download de uitwerking](solution.zip) en draai \`dbt run\`.

## Opruimen
Laat alles staan.

## Verder
In de volgende les gaan we aan de slag met tests: [02 · Tests](/Workshops).
`;

it("a series from nothing to slides: made, published, its picture and solution uploaded, read back from the wiki, presented", async () => {
  const ado = azureDevOps();
  const { dir } = makeRepo();
  const { ctx, lines, errs } = ctxFor(dir, ado.fetchFn);
  ctx.env.DPEK_ADO_ORG = "ferron-test";
  ctx.env.DPEK_CONFIG_HOME = tmp("dpek-e2e-");
  const go = async (...argv: string[]) => {
    lines.length = 0;
    errs.length = 0;
    const code = await main(["workshop", ...argv], ctx);
    expect(code, `${argv.join(" ")}\n${lines.join("\n")}\n${errs.join("\n")}`).toBe(0);
    return lines.join("\n");
  };

  const series = JSON.parse(await go("series", "--title", "dbt", "--lang", "nl", "--json"));
  writeFileSync(series.pageFile, "# dbt\n> Duur: 1 × 30 min · Niveau: start · Laatst getest: 21-12-2026\n\nZo werken wij met dbt.\n\n## Werkwijze\n### Van bestand naar tabel\n\n::: mermaid\ngraph LR\n  A[Bestand aanpassen<br/>.sql of .yml] --> B[Pull request] --> C[Tabel]\n:::\n\n## De route\n\n| Les | Duur | Je eindigt met |\n| --- | --- | --- |\n");
  await go("publish", "--id", "dbt", "--publish", "--confirmed");
  const s = JSON.parse(await go("start", "--series", "dbt", "--title", "Model maken", "--json"));
  writeFileSync(s.pageFile, lesson("Model maken"));
  const png = writePng({ width: 60, height: 30, data: Buffer.alloc(60 * 30 * 4, 180) });
  writeFileSync(join(s.folder, "images", "01-01.png"), png);
  await go("shot", "--id", s.slug, "--shot", "01-01", "--step", "Resultaat");
  mkdirSync(join(s.folder, "solution"), { recursive: true });
  writeFileSync(join(s.folder, "solution", "model.sql"), "select 1");
  await go("check", "--id", s.slug);
  await go("publish", "--id", s.slug, "--publish", "--confirmed");

  // on the wiki: the pages, the row in the route, the picture byte for byte, the solution as a zip that opens
  expect(Object.keys(ado.pages).sort()).toEqual(["/Workshops", "/Workshops/dbt", "/Workshops/dbt/01 Model maken"]);
  expect(ado.pages["/Workshops/dbt"].content).toMatch(/## De route\n\n\| Les \| Duur \| Je eindigt met \|\n\| --- \| --- \| --- \|\n\| \[01 · Model maken\]/);
  const live = ado.pages["/Workshops/dbt/01 Model maken"].content;
  const names = Object.keys(ado.files);
  expect(names).toHaveLength(2);
  for (const name of names) expect(live).toContain(`/.attachments/${name}`);
  expect(ado.files[names.find((x) => x.endsWith(".png"))!].equals(png)).toBe(true);
  expect(Object.keys((await JSZip.loadAsync(ado.files[names.find((x) => x.endsWith(".zip"))!])).files)).toEqual(["model.sql"]);

  // a colleague changes the page: pull takes it, and it is published again without a stop
  ado.pages["/Workshops/dbt/01 Model maken"].content = live.replace("Een tabel met 312 rijen.", "Een tabel met 312 rijen, voor een rapport.");
  await go("pull", "--id", s.slug);
  await go("publish", "--id", s.slug, "--publish", "--confirmed");
  expect(await go("stale")).not.toContain("changed on the wiki outside dpek");

  // the session reads the wiki; the picture is no longer on this PC, so it comes from there too
  writeFileSync(join(s.folder, "images", "01-01.png"), "not a picture any more");
  await go("session", "--series", "dbt");
  const file = join(series.folder, "session", "session.json");
  const text = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(text.lessons[0], { concepts: [{ name: "Model", what: "SQL → tabel" }, { name: "Test", what: "controle op tabel" }], steps: ["dbt run draaien"], done: ["312 rijen"], extra: "Filter toevoegen", question: "Waarom natellen?", answer: "Groen zegt niets over aantallen.", say: ["Begin bij het resultaat."] });
  writeFileSync(file, JSON.stringify(text));
  const made = JSON.parse(await go("session", "--series", "dbt", "--json"));
  expect(made.notes).toEqual([]);
  const deck = await JSZip.loadAsync(readFileSync(made.files.slides));
  expect(Object.keys(deck.files).filter((x) => /^ppt\/slides\/slide\d+\.xml$/.test(x))).toHaveLength(8);
  expect(Object.keys(deck.files).some((x) => x.startsWith("ppt/media/"))).toBe(true);
  const rels = (await Promise.all(Object.keys(deck.files).filter((x) => /slides\/_rels\/.*\.rels$/.test(x)).map((x) => deck.file(x)!.async("string")))).join("");
  expect(rels).toMatch(/https:\/\/dev\.azure\.com\/ferron-org\/[^"]*_wiki\/wikis\/[^"]*01%20Model%20maken/);
  expect(W.statusOf(s.folder, W.readRegister(s.folder)[0])).toBe("geplaatst");
});
