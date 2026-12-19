import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { mdToHtml } from "../src/lib/story.js";
import { buildUpFrom, buildUpLang, buildUpLangNote, limitsOf, shippedBuildUp, STORY_LIMITS, withBuildUp } from "../src/lib/storyBuildUp.js";
import { checkStory, type StoredStory } from "../src/lib/storyCheck.js";
import { compareStories, factsOf, togetherLine, withTogether, type Related } from "../src/lib/storyRelated.js";
import { ctxFor as helperCtx, fakeFetch, makeRepo, write, type Route } from "./helpers.js";
// these tests choose the form themselves: the "team" pin of the shared helper is taken off
const ctxFor = (...a: Parameters<typeof helperCtx>) => {
  const r = helperCtx(...a);
  delete r.ctx.env.DPEK_STORY_BUILD_UP;
  return r;
};

const ORG = "https://dev.azure.com/ferron-org";
const ITEM = `${ORG}/test-project/_workitems/edit/55`;

/** A worked Dutch story in the build-up, as the agent writes the body file. */
const BODY_NL = `## Beschrijving
Als CDP developer wil ik dat elk script het Fabric-adres uit één config haalt, zodat een nieuwe omgeving één wijziging is. (in oktober: 2 notebooks)

| Nu · 1 van minstens 23 plekken (een script) | Straks · schets, mag anders |
| --- | --- |
| \`url = "https://api.fabric.microsoft.com/v1"\`<br>\`ws = "a1b2-prod"\` | \`cfg = load_config()\`<br>\`url, ws = cfg.fabric_url, cfg.workspace\` |

**Omvang:** 23 plekken · 3 soorten (scripts 14, notebooks 7, pipelines 2) · open: of pipelines een eigen config willen

---

**Details:** [Aanpak (comment)]({{comment:aanpak}}) · [plekken-fabric-adres.txt (bijlage, alle 23)]({{attachment:plekken-fabric-adres.txt}})
**Waar:** cdp-platform (scripts 14, pipelines 2) · cdp-notebooks (notebooks 7) · zoek op \`api.fabric.microsoft.com\`
**Zie ook:** [PR 812](${ORG}/test-project/_git/cdp-platform/pullrequest/812) · vraag Sanne

## Acceptatiecriteria
- [ ] Een nieuwe omgeving vraagt één wijziging in de config, niet 23
- [ ] Geen script of notebook noemt het Fabric-adres nog zelf
- [ ] Tests groen en één nachtrun in de testomgeving
`;

const AANPAK = `## Aanpak

1. Eén functie \`load_config()\` in cdp-platform.
2. Elke plek uit de bijlage gebruikt die.

**Nieuw bestand (voorstel):** \`config/fabric.yaml\`
**Standaard:** config in yaml, nooit in code.

Na de refinement: geschat op <X>. Het team zei: ...
`;

/** Azure DevOps for one story, kept between calls: its fields, relations, comments and attachments. */
function fakeAdo(o: { createdBy?: string; description?: string; type?: string } = {}) {
  const store = {
    fields: { "System.Id": 55, "System.WorkItemType": o.type ?? "User Story", "System.State": "Refine", "System.Title": "Fabric-adres op één plek", "System.TeamProject": "test-project", "System.AreaPath": "test-project\\Team", "System.CreatedBy": { id: o.createdBy ?? "me-id", displayName: o.createdBy ? "Sanne" : "Ik", uniqueName: o.createdBy ? "sanne@example.test" : "me@example.test" }, "System.Description": o.description ?? "<p>oud</p>" } as Record<string, unknown>,
    relations: [] as { rel: string; url: string; attributes?: Record<string, unknown> }[],
    comments: [] as { id: number; text: string; createdBy?: { id: string; uniqueName?: string } }[],
  };
  let next = 900;
  let att = 0;
  const routes: Route[] = [
    { match: /connectionData/, respond: () => ({ body: { authenticatedUser: { id: "me-id", properties: { Account: { $value: "me@example.test" } } } } }) },
    { match: /wit\/workItems\/55\/comments\?/i, respond: () => ({ body: { comments: store.comments } }) },
    { method: "POST", match: /wit\/workItems\/55\/comments\?/i, respond: (c) => (store.comments.push({ id: ++next, text: (c.body as { text: string }).text, createdBy: { id: "me-id", uniqueName: "me@example.test" } }), { body: { id: next } }) },
    {
      method: "PATCH",
      match: /wit\/workItems\/55\/comments\/(\d+)\?/i,
      respond: (c) => {
        const id = Number(/comments\/(\d+)/.exec(c.url)![1]);
        store.comments.find((x) => x.id === id)!.text = (c.body as { text: string }).text;
        return { body: { id } };
      },
    },
    { method: "POST", match: /wit\/attachments\?/, respond: (c) => ({ body: { url: `${ORG}/_apis/wit/attachments/0000000${++att}-aaaa-bbbb-cccc-dddddddddddd?fileName=${/fileName=([^&]+)/.exec(c.url)?.[1]}` } }) },
    {
      method: "PATCH",
      match: /wit\/workitems\/55\?/i,
      respond: (c) => {
        for (const op of c.body as { path: string; value: any }[]) {
          if (op.path.startsWith("/fields/")) store.fields[op.path.slice(8)] = op.value;
          if (op.path === "/relations/-") store.relations.push(op.value);
        }
        return { body: { id: 55, fields: store.fields } };
      },
    },
    { match: /wit\/workitems\/55\?/i, respond: () => ({ body: { id: 55, rev: 3, fields: store.fields, relations: store.relations } }) },
  ];
  return { store, routes };
}

function files(dir: string, body = BODY_NL) {
  const f = { body: join(dir, "refined.md"), aanpak: join(dir, "aanpak.md"), att: join(dir, "plekken-fabric-adres.txt") };
  writeFileSync(f.body, body);
  writeFileSync(f.aanpak, AANPAK);
  writeFileSync(f.att, "cdp-platform/scripts/a.py:12\n");
  return f;
}

const BU = (related: Related[] = [], replace = false) => ({ lang: "nl" as const, limits: STORY_LIMITS, related: async () => related, replace });

/** The section refine of story.ts, as the command calls it, against the fake. */
async function refineOnce(dir: string, ado: ReturnType<typeof fakeAdo>, f: ReturnType<typeof files>, bu = BU()) {
  const { ctx } = ctxFor(dir, fakeFetch(ado.routes).fn);
  const { refineWithExtras } = await import("../src/lib/refineExtras.js");
  const { devopsClient } = await import("../src/lib/devops.js");
  const { storyRefine } = await import("../src/lib/story.js");
  const { client } = devopsClient(ctx, {} as never);
  return refineWithExtras(client, 55, { attachments: [f.att], commentFiles: [f.aanpak] }, f.body, (b) => storyRefine(ctx, { id: 55, bodyFile: b }), bu);
}

function repo(team = "language: nl\nworkItems:\n  storyType: User Story\n  storyTemplate: nu-straks\n") {
  const { dir } = makeRepo();
  write(dir, ".agents/skills/_shared/references/team.yaml", team);
  return dir;
}

const stored = (description: string, extra: Partial<StoredStory> = {}): StoredStory => ({
  id: 55,
  url: ITEM,
  description: mdToHtml(description),
  criteria: mdToHtml("- [ ] Een nieuwe omgeving vraagt één wijziging\n- [ ] Tests groen en één nachtrun in de testomgeving"),
  comments: [{ id: 1, text: mdToHtml(AANPAK) }],
  attachments: [{ name: "plekken.txt", url: `${ORG}/_apis/wit/attachments/11111111-aaaa-bbbb-cccc-dddddddddddd?fileName=plekken.txt` }],
  ...extra,
});

const GOOD = `Als CDP developer wil ik één config voor het Fabric-adres, zodat een nieuwe omgeving één wijziging is.

| Nu · 1 van 23 plekken | Straks · schets, mag anders |
| --- | --- |
| \`url = "x"\` | \`url = cfg.url\` |

**Omvang:** 23 plekken · 2 soorten (scripts 14, notebooks 9) · open: niets groots

---

**Details:** [Aanpak (comment)](${ITEM}) · [plekken.txt (bijlage, alle 23)](${ORG}/_apis/wit/attachments/11111111-aaaa-bbbb-cccc-dddddddddddd?fileName=plekken.txt)
**Waar:** cdp-platform (scripts 14) · zoek op \`fabric_url\``;

describe("the nu-straks build-up: template and selection", () => {
  it("ships a Dutch and an English template with the parts in their fixed order and the criteria under their own heading", () => {
    for (const [lang, parts] of [
      ["nl", ["## Beschrijving", "Als <", "| Nu · ", "Straks · schets", "**Omvang:**", "\n---\n", "**Details:**", "**Waar:**", "**Zie ook:**", "## Acceptatiecriteria", "Tests groen"]],
      ["en", ["## Description", "As a <", "| Now · ", "Later · sketch", "**Size:**", "\n---\n", "**Details:**", "**Where:**", "**See also:**", "## Acceptance criteria", "Tests green"]],
    ] as const) {
      const t = shippedBuildUp(lang);
      const at = parts.map((p) => t.indexOf(p));
      expect(at.every((x) => x >= 0), `${lang}: ${parts.filter((_, i) => at[i] < 0)}`).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      // no "Waarom nu" and no "Niet" block, no estimate field
      expect(t).not.toMatch(/Waarom nu|Why now|\*\*Niet|punten|points/i);
    }
  });

  it("this PC's setting comes first, then team.yaml workItems.storyTemplate; a team without either keeps its template", () => {
    expect(buildUpFrom({ workItems: { storyTemplate: "docs/own.md" } }, { storyBuildUp: "nu-straks" })).toBe("personal");
    expect(buildUpFrom({ workItems: { storyTemplate: "nu-straks" } }, {})).toBe("team");
    expect(buildUpFrom({ workItems: { storyTemplate: ".agents/skills/_shared/assets/story-nu-straks.en.md" } }, { storyBuildUp: "team" })).toBe("team");
    expect(buildUpFrom({ workItems: { storyTemplate: ".agents/skills/_shared/assets/story-template.md" } }, {})).toBeUndefined();
    const team = { workItems: { storyTemplate: ".agents/skills/_shared/assets/story-template.md" } };
    expect(withBuildUp(team, { DPEK_CONFIG_HOME: "/nonexistent-dpek" })).toBe(team);
  });

  it("dpek story build-up nu-straks switches it on for this PC; story template then prints it in the team language; team switches back", async () => {
    const dir = repo("language: nl\nworkItems:\n  storyType: User Story\n");
    const f = fakeFetch([]);
    const a = ctxFor(dir, f.fn);
    expect(await main(["story", "template"], a.ctx, commands)).toBe(0);
    // on by default, from the first install
    expect(a.lines.join("\n")).toContain("| Nu · ");
    const env = a.ctx.env;
    const run = async (...argv: string[]) => {
      const c = ctxFor(dir, f.fn);
      c.ctx.env = env;
      expect(await main(argv, c.ctx, commands)).toBe(0);
      return c.lines.join("\n");
    };
    expect(await run("story", "build-up", "nu-straks")).toContain("nu-straks build-up: on, for the stories you refine on this PC");
    expect(JSON.parse(readFileSync(join(env.DPEK_CONFIG_HOME!, "settings.json"), "utf8"))).toEqual({ storyBuildUp: "nu-straks" });
    const shown = await run("story", "template");
    expect(shown).toContain("template: nu-straks build-up (Dutch, shipped with dpek)");
    expect(shown).toContain("| Nu · ");
    expect(await run("story", "build-up", "team")).toContain("off");
    expect(await run("story", "template")).not.toContain("Nu ·");
  });

  it("a team selects it in team.yaml; an English team gets English labels", async () => {
    const dir = repo("language: en\nworkItems:\n  storyType: User Story\n  storyTemplate: nu-straks\n");
    const a = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["story", "template"], a.ctx, commands)).toBe(0);
    expect(a.lines.join("\n")).toContain("| Now · ");
    const b = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["story", "build-up"], b.ctx, commands)).toBe(0);
    expect(b.lines.join("\n")).toContain("the team's story template (team.yaml workItems.storyTemplate)");
  });

  it("the limits are one table, overridable in team.yaml workItems.storyLimits", () => {
    expect(limitsOf({})).toEqual(STORY_LIMITS);
    expect(limitsOf({ workItems: { storyLimits: { sentence: 150, approach: "x" } } } as never)).toEqual({ ...STORY_LIMITS, sentence: 150 });
  });
});

describe("the Nu | Straks table as Azure DevOps stores it", () => {
  it("stays two columns, and the code in a cell keeps its lines", () => {
    const html = mdToHtml(["| Nu · 1 van 23 | Straks · schets, mag anders |", "| --- | --- |", "| `a = 1`<br>`b = 2` | `c = cfg()`<br>`d`<br>`e` |"].join("\n"));
    expect(html).toBe("<table><tr><td>Nu · 1 van 23</td><td>Straks · schets, mag anders</td></tr><tr><td><code>a = 1</code><br><code>b = 2</code></td><td><code>c = cfg()</code><br><code>d</code><br><code>e</code></td></tr></table>");
    // a flow drawing keeps its arrows
    expect(mdToHtml("| Nu · flow | Straks · schets |\n| --- | --- |\n| `01:00 bronze ─ok▶ silver ─ok▶ gold` | `x` |")).toContain("<code>01:00 bronze ─ok▶ silver ─ok▶ gold</code>");
  });
});

describe("story refine with the build-up", () => {
  it("writes the sentence first, the table, one Omvang line, the rule and Details with real links; the criteria in their own field; every check passes", async () => {
    const dir = repo();
    const f = files(dir);
    const ado = fakeAdo();
    const out = await refineOnce(dir, ado, f);
    const desc = String(ado.store.fields["System.Description"]);
    expect(desc.startsWith("<p>Als CDP developer wil ik")).toBe(true);
    expect(desc).toContain('<td><code>url = "https://api.fabric.microsoft.com/v1"</code><br><code>ws = "a1b2-prod"</code></td>');
    expect(desc).toMatch(/<p><strong>Omvang:<\/strong> 23 plekken[^<]*<\/p><hr>/);
    expect(desc).toContain(`<a href="${ORG}/_apis/wit/attachments/00000001-aaaa-bbbb-cccc-dddddddddddd?fileName=plekken-fabric-adres.txt">plekken-fabric-adres.txt (bijlage, alle 23)</a>`);
    expect(desc).toContain(`<a href="${ITEM}">Aanpak (comment)</a>`);
    expect(desc).not.toMatch(/Acceptatiecriteria|Beschrijving/);
    expect(String(ado.store.fields["Microsoft.VSTS.Common.AcceptanceCriteria"])).toBe("<ul><li>[ ] Een nieuwe omgeving vraagt één wijziging in de config, niet 23</li><li>[ ] Geen script of notebook noemt het Fabric-adres nog zelf</li><li>[ ] Tests groen en één nachtrun in de testomgeving</li></ul>");
    expect(ado.store.comments.map((c) => c.text.slice(0, 15))).toEqual(["<h2>Aanpak</h2>"]);
    for (const check of [
      "✓ de zin staat bovenaan",
      "✓ de tabel Nu | Straks heeft twee kolommen",
      "✓ Omvang staat er, op één regel",
      "✓ een streep (---) scheidt vertellen en naslaan",
      "✓ 5 regels boven de streep (hooguit 12)",
      "✓ geen punten, uren of dagen in de beschrijving",
      "✓ Details staat als eerste onder de streep",
      "✓ 1 bijlage(n) onder Details hangen aan de story",
      "✓ 2 link(s) onder Details wijzen naar de goede comment of bijlage",
      'i een link naar een comment is de werkitem-pagina met de comments; een adres van één comment is niet nagekeken',
      '✓ precies één comment "Aanpak"',
      "✓ 3 acceptatiecriteria in hun eigen veld",
      "✓ acceptance criteria in their own field",
    ])
      expect(out).toContain(check);
    expect(out).not.toContain("✗");
    expect(out).not.toMatch(/^\s*! /m);
  });

  it("a second refine updates the Aanpak comment in place: never a second one", async () => {
    const dir = repo();
    const f = files(dir);
    const ado = fakeAdo();
    await refineOnce(dir, ado, f);
    writeFileSync(f.aanpak, AANPAK.replace("Elke plek", "Iedere plek"));
    const out = await refineOnce(dir, ado, f);
    expect(ado.store.comments).toHaveLength(1);
    expect(ado.store.comments[0].text).toContain("Iedere plek");
    expect(out).toMatch(/comment aanpak: 901 \(.+\), updated in place/);
    expect(out).toContain('✓ precies één comment "Aanpak"');
  });

  it("the related stories become one Samen met line below the rule (at most 3, the rest in the Aanpak comment); none found: no line", async () => {
    const rel = (id: number, kind: "table" | "file", value: string): Related => ({ id, title: `Story ${id}`, state: "Refine", url: `${ORG}/test-project/_workitems/edit/${id}`, shared: [{ kind, value }], research: false, score: 3 });
    const dir = repo();
    const f = files(dir);
    const ado = fakeAdo();
    const out = await refineOnce(dir, ado, f, BU([rel(4720, "table", "silver.klant"), { ...rel(4713, "file", "x.py"), order: "after" }, rel(4741, "file", "a.py"), rel(4750, "file", "b.py")]));
    const desc = String(ado.store.fields["System.Description"]);
    expect(desc).toContain(`<strong>Samen met:</strong> <a href="${ORG}/test-project/_workitems/edit/4720">#4720</a> raakt dezelfde tabel silver.klant: samen oppakken? · volgt op <a`);
    expect(desc).not.toContain("#4750</a>");
    expect(ado.store.comments[0].text).toContain("#4750");
    expect(out).toContain("i overlap: #4720 (silver.klant)");

    const none = fakeAdo();
    await refineOnce(dir, none, f);
    expect(String(none.store.fields["System.Description"])).not.toMatch(/Samen met/);
  });

  it("someone else's story: the short version is a comment, the author's text stays untouched", async () => {
    const dir = repo();
    const f = files(dir);
    const ado = fakeAdo({ createdBy: "sanne-id", description: "<div>Sanne haar tekst</div>" });
    const out = await refineOnce(dir, ado, f);
    expect(ado.store.fields["System.Description"]).toBe("<div>Sanne haar tekst</div>");
    expect(ado.store.comments.map((c) => /<h2>([^<]+)<\/h2>/.exec(c.text)?.[1])).toEqual(["Aanpak", "Voorstel"]);
    expect(ado.store.comments[1].text).toContain("<p>Als CDP developer wil ik");
    expect(out).toContain("AB#55 is Sanne's story: the short version is comment 902, its text and title are untouched; to replace them: run it again with --replace");
  });

  it("--replace on someone else's story: the old text is kept verbatim in a comment, linked from Details", async () => {
    const dir = repo();
    const f = files(dir);
    const ado = fakeAdo({ createdBy: "sanne-id", description: "<div>Sanne haar <b>tekst</b></div>" });
    const out = await refineOnce(dir, ado, f, BU([], true));
    expect(ado.store.comments.find((c) => c.text.startsWith("<h2>Oorspronkelijke tekst</h2>"))!.text).toBe("<h2>Oorspronkelijke tekst</h2><div>Sanne haar <b>tekst</b></div>");
    const desc = String(ado.store.fields["System.Description"]);
    expect(desc).toMatch(/<p>Als CDP developer/);
    expect(desc).toContain(`<a href="${ITEM}">Oorspronkelijke tekst (comment)</a>`);
    expect(out).toContain("comment Oorspronkelijke tekst: 901 (the description before this refine, verbatim)");
    // a second replace keeps the first original, never the refined text
    await refineOnce(dir, ado, f, BU([], true));
    expect(ado.store.comments.filter((c) => c.text.startsWith("<h2>Oorspronkelijke tekst</h2>"))).toHaveLength(1);
  });

  it("through the command: the setting routes a plain refine through the read-back; without it nothing extra is read", async () => {
    const on = repo();
    const f = files(on);
    const ado = fakeAdo();
    const a = ctxFor(on, fakeFetch(ado.routes).fn);
    expect(await main(["story", "refine", "--id", "55", "--body-file", f.body, "--attachment", f.att, "--comment-file", f.aanpak], a.ctx, commands)).toBe(0);
    expect(a.lines.join("\n")).toContain("✓ de zin staat bovenaan");

    const off = repo("language: nl\nworkItems:\n  storyType: User Story\n");
    writeFileSync(join(off, "refined.md"), "## Acceptatiecriteria\n- [ ] x\n");
    const plain = fakeAdo();
    const ff = fakeFetch(plain.routes);
    const b = ctxFor(off, ff.fn);
    b.ctx.env.DPEK_STORY_BUILD_UP = "team";
    expect(await main(["story", "refine", "--id", "55", "--body-file", join(off, "refined.md")], b.ctx, commands)).toBe(0);
    expect(b.lines.join("\n")).not.toContain("check:");
    expect(ff.calls.some((c) => /comments|connectionData/.test(c.url))).toBe(false);
    const c = ctxFor(off, fakeFetch(plain.routes).fn);
    c.ctx.env.DPEK_STORY_BUILD_UP = "team";
    expect(await main(["story", "refine", "--id", "55", "--body-file", join(off, "refined.md"), "--replace"], c.ctx, commands)).not.toBe(0);
  });
});

describe("the read-back checks: passing and failing, always as lines, never a refusal", () => {
  it("a good story passes every check", () => {
    const out = checkStory(stored(GOOD), "nl", STORY_LIMITS);
    expect(out.filter((l) => /✗|^\s*!/.test(l))).toEqual([]);
  });

  it("each failure is its own line with what to do", () => {
    const bad = checkStory(
      stored(
        `Dit is een lange inleiding zonder de vaste zin.

| Nu · x | Straks · y | Extra |
| --- | --- | --- |
| a | b | c |

**Omvang:** 5 punten
en nog een regel

---

**Waar:** cdp-platform
**Details:** [plekken.txt (bijlage)](${ORG}/_apis/wit/attachments/99999999-aaaa-bbbb-cccc-dddddddddddd?fileName=plekken.txt) · [Aanpak (comment)](${ORG}/other/_workitems/edit/77)
**Zie ook:** -

## Acceptatiecriteria

- [ ] in de beschrijving`,
        { comments: [{ id: 1, text: "<h2>Aanpak</h2><p>a</p>" }, { id: 2, text: "<h2>Aanpak</h2><p>b</p>" }], criteria: "<ul><li>één</li></ul>" },
      ),
      "nl",
      STORY_LIMITS,
    );
    for (const l of [
      '✗ de beschrijving begint niet met de zin "Als <rol> wil ik <wat>, zodat <waarom>."',
      "✗ de tabel Nu | Straks heeft 3 kolommen, niet 2",
      "✗ Omvang staat niet op één regel",
      '✗ "5 punten" in de beschrijving: geen punten, uren of dagen',
      '✗ "Zie ook" is leeg: laat het blok weg',
      "✗ Details staat niet als eerste onder de streep",
      "✗ onder Details genoemd, maar niet aan de story gehangen: plekken.txt",
      '✗ de link "plekken.txt (bijlage)", "Aanpak (comment)" onder Details wijst niet naar zijn comment of bijlage',
      '✗ 2 comments "Aanpak": er hoort er één',
      "✗ acceptatiecriteria staan in de beschrijving",
      "✗ 1 acceptatiecriteria, het moeten er 2 tot 4 zijn",
    ])
      expect(bad.join("\n")).toContain(l);
  });

  it("too long: each overrun as '! te lang: <blok> <n> van <max> tekens' with what to do", () => {
    const long = "x".repeat(250);
    const out = checkStory(stored(GOOD.replace("één config voor het Fabric-adres", long).replace("`url = \"x\"`", `\`${"y".repeat(80)}\``)), "nl", STORY_LIMITS).join("\n");
    expect(out).toMatch(/! te lang: de zin \d+ van 200 tekens; kort het in/);
    expect(out).toContain("! te lang: cel Nu 80 van 70 tekens; kort het in");
    expect(out).toMatch(/! te lang: boven de streep \d+ van 700 tekens|✓ \d+ regels/);
    const many = checkStory(stored(GOOD), "nl", { ...STORY_LIMITS, aboveLines: 2, approach: 10, criterion: 5 }).join("\n");
    expect(many).toContain("✗ 4 regels boven de streep, hooguit 2");
    expect(many).toMatch(/! te lang: comment Aanpak \d+ van 10 tekens; zet de rest in een bijlage/);
    expect(many).toMatch(/! te lang: criterium 1 \d+ van 5 tekens/);
  });

  it("research: Dit zien we | Dit willen we weten, Tijd and Uitkomst instead of Omvang; a time box is no estimate", () => {
    const research = `Als product owner wil ik weten waarom de nachtrun faalt, zodat we kiezen tussen herstellen of vervangen.

| Dit zien we · 4 van de laatste 30 nachten | Dit willen we weten |
| --- | --- |
| \`01:00 bronze ─ok▶ silver ─✗ timeout\` | Open vraag: ligt het aan de bron of aan ons? |

**Tijd:** hooguit 2 dagen (voorstel, het team beslist) · al bekend: het gebeurt alleen op maandag
**Uitkomst:** één alinea antwoord + advies (herstellen of vervangen); 'we weten het niet' telt ook

---

**Details:** [Aanpak (comment)](${ITEM})`;
    const out = checkStory(stored(research, { attachments: [] }), "nl", STORY_LIMITS).join("\n");
    expect(out).toContain("✓ Tijd + Uitkomst staat er, op één regel");
    expect(out).toContain("✓ geen punten, uren of dagen in de beschrijving");
    expect(out).not.toContain("✗");
  });

  it("vague: open questions in their place, Omvang says it cannot be sized yet; two or more is said, never blocked", () => {
    const vague = `Als data-analist wil ik dat de klantentabel klopt, zodat Open vraag: welk rapport is fout?

| Nu · wat we horen | Straks · schets, mag anders |
| --- | --- |
| "de aantallen kloppen niet" | Open vraag: welke aantallen? |

**Omvang:** nog niet te schatten: 2 open vragen · voorstel: eerst een onderzoek van hooguit 1 dag

---

**Details:** [Open vragen (comment)](${ITEM})`;
    const out = checkStory(stored(vague, { attachments: [], comments: [{ id: 1, text: "<h2>Aanpak</h2>" }, { id: 2, text: "<h2>Open vragen</h2><ol><li>a</li><li>b</li></ol>" }] }), "nl", STORY_LIMITS).join("\n");
    expect(out).toContain("i nog niet klaar om te schatten: 2 open vragen");
    expect(out).toContain("✓ geen punten, uren of dagen in de beschrijving");
    expect(out).toContain("✓ 1 link(s) onder Details wijzen naar de goede comment of bijlage");
  });

  it("an English story is checked with English words", () => {
    const en = GOOD.replace("Als CDP developer wil ik één config voor het Fabric-adres, zodat", "As a CDP developer, I want one config for the Fabric address, so that").replace("Nu · 1 van 23 plekken", "Now · 1 of 23 places").replace("Straks · schets, mag anders", "Later · sketch, may differ").replace("**Omvang:**", "**Size:**").replace("Aanpak (comment)", "Approach (comment)");
    const out = checkStory(stored(en, { comments: [{ id: 1, text: "<h2>Approach</h2><p>1. a</p>" }] }), "en", STORY_LIMITS).join("\n");
    expect(out).toContain("✓ the sentence comes first");
    expect(out).toContain("✓ Size is there, on one line");
    expect(out).toContain('✓ exactly one "Approach" comment');
    expect(out).not.toContain("✗");
  });
});

describe("related stories: facts, not feelings", () => {
  const me = { id: 55, title: "Klanttabel ontdubbelen", parent: 10, facts: factsOf(mdToHtml("Schrijft naar silver.klant.\n\n**Waar:** cdp-platform (scripts 2) · zoek op `klant_id`")) };
  it("finds a shared table, leaves out unrelated stories and a shared repository alone", () => {
    expect([...me.facts]).toEqual([["silver.klant", "table"], ["cdp-platform", "repo"], ["klant_id", "term"]]);
    const others = [
      { id: 4720, title: "Adres per klant", state: "Refine", facts: factsOf(mdToHtml("Leest silver.klant")) },
      { id: 4800, title: "Dashboard kleuren", state: "New", facts: factsOf(mdToHtml("**Waar:** cdp-platform (rapport 1)")) },
      { id: 4801, title: "Iets anders", state: "New", facts: factsOf(mdToHtml("gold.omzet")) },
    ];
    const found = compareStories(me, others);
    expect(found.map((r) => r.id)).toEqual([4720]);
    expect(togetherLine(found, "nl")).toBe("**Samen met:** #4720 raakt dezelfde tabel silver.klant: samen oppakken?");
    expect(togetherLine([], "nl")).toBeUndefined();
    expect(withTogether("a\n\n---\n\n**Details:** x\n\n## Acceptatiecriteria\n- [ ] y", "**Samen met:** #1")).toBe("a\n\n---\n\n**Details:** x\n**Samen met:** #1\n\n## Acceptatiecriteria\n- [ ] y");
    // an order Azure DevOps holds counts, the same parent and a very similar title too
    expect(compareStories(me, [{ id: 4713, title: "Iets", facts: new Map() }], new Map([[4713, "after"]]))[0].order).toBe("after");
    expect(compareStories(me, [{ id: 4714, title: "Iets", parent: 10, facts: new Map() }])[0].shared).toEqual([{ kind: "parent", value: "10" }]);
    expect(compareStories(me, [{ id: 4715, title: "Klanttabel ontdubbelen in gold", facts: new Map() }]).map((r) => r.id)).toEqual([4715]);
  });

  /** The team's other stories: two before the work (one sharing a table), one done that shares it too. */
  const team: Route[] = [
    { match: /wit\/workitemtypes\/User%20Story\/states/, respond: () => ({ body: { value: [{ name: "New", category: "Proposed" }, { name: "Define", category: "Proposed" }, { name: "Refine", category: "Proposed" }, { name: "Active", category: "InProgress" }, { name: "Closed", category: "Completed" }] } }) },
    { method: "POST", match: /wit\/wiql/, respond: () => ({ body: { workItems: [{ id: 4720 }, { id: 4800 }, { id: 4900 }] } }) },
    {
      method: "POST",
      match: /wit\/workitemsbatch/,
      respond: () => ({
        body: {
          value: [
            { id: 4720, fields: { "System.Id": 4720, "System.Title": "Adres per klant", "System.State": "Define", "System.Description": "<p>Leest silver.klant</p>" } },
            { id: 4800, fields: { "System.Id": 4800, "System.Title": "Kleuren", "System.State": "New", "System.Description": "<p>gold.omzet</p>" } },
            { id: 4900, fields: { "System.Id": 4900, "System.Title": "Oud", "System.State": "Closed", "System.Description": "<p>silver.klant</p>" } },
          ],
        },
      }),
    },
  ];

  it("dpek story related reads the states before the work from the process, ignores done stories and writes nothing", async () => {
    const dir = repo();
    const ado = fakeAdo({ description: "<p>Schrijft naar silver.klant</p>" });
    const f = fakeFetch([...team, ...ado.routes]);
    const a = ctxFor(dir, f.fn);
    expect(await main(["story", "related", "--id", "55"], a.ctx, commands)).toBe(0);
    const out = a.lines.join("\n");
    expect(out).toContain("AB#55: 1 of 2 stories before the work (New, Define, Refine) share facts with it");
    expect(out).toContain("#4720 [Define] Adres per klant\n    table silver.klant");
    expect(out).not.toContain("#4900");
    expect(out).toContain("line: **Samen met:** [#4720](");
    const wiql = f.calls.find((c) => /wiql/.test(c.url))!.body as { query: string };
    expect(wiql.query).toContain("[System.State] IN ('New', 'Define', 'Refine')");
    expect(f.calls.filter((c) => c.method === "PATCH")).toEqual([]);
  });

  it("dpek story check is read only and prints the overlap as information", async () => {
    const dir = repo();
    const ado = fakeAdo({ description: mdToHtml("Schrijft naar silver.klant") });
    const f = fakeFetch([...team, ...ado.routes]);
    const a = ctxFor(dir, f.fn);
    expect(await main(["story", "check", "--id", "55"], a.ctx, commands)).toBe(0);
    const out = a.lines.join("\n");
    expect(out).toContain("AB#55 Fabric-adres op één plek: check of the nu-straks build-up (read only)");
    expect(out).toContain("✗ de beschrijving begint niet met de zin");
    expect(out).toContain("i overlap: #4720 (silver.klant)");
    expect(f.calls.filter((c) => c.method === "PATCH" || (c.method === "POST" && !/wiql|workitemsbatch/.test(c.url)))).toEqual([]);
  });

  it("dpek story order sets the Predecessor link only when asked; a second time it says it is there", async () => {
    const dir = repo();
    const ado = fakeAdo();
    const a = ctxFor(dir, fakeFetch(ado.routes).fn);
    expect(await main(["story", "order", "--id", "55", "--after", "4713"], a.ctx, commands)).toBe(0);
    expect(a.lines.join("\n")).toBe("linked: AB#55 follows AB#4713 (predecessor)");
    expect(ado.store.relations).toEqual([{ rel: "System.LinkTypes.Dependency-Reverse", url: `${ORG}/_apis/wit/workItems/4713`, attributes: { comment: "" } }]);
    const b = ctxFor(dir, fakeFetch(ado.routes).fn);
    expect(await main(["story", "order", "--id", "55", "--after", "4713"], b.ctx, commands)).toBe(0);
    expect(b.lines.join("\n")).toBe("already linked: AB#55 follows AB#4713 (predecessor)");
    const c = ctxFor(dir, fakeFetch(ado.routes).fn);
    expect(await main(["story", "order", "--id", "55"], c.ctx, commands)).not.toBe(0);
  });
});

describe("team.yaml for the build-up", () => {
  it("storyTemplate: nu-straks needs no file, and storyLimits are known whole numbers", async () => {
    const { validateTeamText } = await import("../src/lib/teamValidate.js");
    const r = validateTeamText("workItems:\n  storyTemplate: nu-straks\n  storyLimits:\n    sentence: 180\n    approach: x\n", { fileExists: () => false });
    const mine = r.problems.filter((p) => /storyTemplate|storyLimits/.test(p.key ?? ""));
    expect(mine.map((p) => `${p.key}: ${p.code}`)).toEqual(["workItems.storyLimits.approach: type"]);
  });
});

describe("after review", () => {
  it("one code span with <br> inside a cell is split into one code span per line; the shipped templates show that form", () => {
    expect(mdToHtml('| Nu · x | Straks · y |\n| --- | --- |\n| `url = "a"<br>ws = "b"` | `c` |')).toBe('<table><tr><td>Nu · x</td><td>Straks · y</td></tr><tr><td><code>url = "a"</code><br><code>ws = "b"</code></td><td><code>c</code></td></tr></table>');
    for (const lang of ["nl", "en"] as const) {
      const html = mdToHtml(shippedBuildUp(lang));
      expect(html).not.toMatch(/<td>[^<]*`/);
      expect(html).toMatch(/<td><code>[^<]+<\/code><br><code>[^<]+<\/code><\/td>/);
    }
    // a | inside a cell, written \\|, keeps the table at two columns
    const data = checkStory(stored(GOOD.replace('`url = "x"`', "`klant_id \\| naam`")), "nl", STORY_LIMITS).join("\n");
    expect(data).toContain("✓ de tabel Nu | Straks heeft twee kolommen");
    const wide = checkStory(stored(GOOD.replace('`url = "x"`', "`klant_id | naam`")), "nl", STORY_LIMITS).join("\n");
    expect(wide).toContain("✗ de tabel Nu | Straks heeft 3 kolommen, niet 2: schrijf een | in een cel als \\|");
  });

  it("two stories that share only a tag are not listed; a tag next to a table still counts", () => {
    const tagged = (id: number, title: string, text: string) => ({ id, title, facts: new Map([...factsOf(mdToHtml(text)), ["cdp", "tag" as const]]) });
    const me = tagged(1, "Fabric adres config", "Leest silver.klant");
    expect(compareStories(me, [tagged(2, "Dashboard kleuren", "gold.omzet")])).toEqual([]);
    expect(compareStories(me, [tagged(3, "Adres", "silver.klant")]).map((r) => r.id)).toEqual([3]);
  });

  it("a teammate's Aanpak comment is never edited: yours is posted next to it, and the check counts yours", async () => {
    const dir = repo();
    const f = files(dir);
    const ado = fakeAdo();
    ado.store.comments.push({ id: 700, text: "<b>Aanpak</b><br>eerst met Sanne afstemmen", createdBy: { id: "sanne-id", uniqueName: "sanne@example.test" } });
    const fetch = fakeFetch(ado.routes);
    const { ctx } = ctxFor(dir, fetch.fn);
    const { refineWithExtras } = await import("../src/lib/refineExtras.js");
    const { devopsClient } = await import("../src/lib/devops.js");
    const { storyRefine } = await import("../src/lib/story.js");
    const { client } = devopsClient(ctx, {} as never);
    const out = await refineWithExtras(client, 55, { attachments: [f.att], commentFiles: [f.aanpak] }, f.body, (b) => storyRefine(ctx, { id: 55, bodyFile: b }), BU());
    expect(fetch.calls.filter((c) => /comments\/700/.test(c.url))).toEqual([]);
    expect(ado.store.comments[0].text).toBe("<b>Aanpak</b><br>eerst met Sanne afstemmen");
    expect(ado.store.comments).toHaveLength(2);
    expect(out).toContain("1 comment(s) of that name by someone else left as they are");
    expect(out).toContain('✓ precies één comment "Aanpak"');
    expect(out).toContain('i 1 comment(s) "Aanpak" van iemand anders niet meegeteld');
    // a second refine updates your own, still not theirs
    await refineOnce(dir, ado, f);
    expect(ado.store.comments).toHaveLength(2);
  });

  it("hours and days are an estimate only where they size the work; points anywhere", () => {
    const urgent = GOOD.replace("zodat een nieuwe omgeving één wijziging is.", "zodat een nieuwe omgeving één wijziging is. (in oktober: 3 dagen geen data)").replace('`url = "x"`', "`elke 2 uur ─▶ refresh`");
    expect(checkStory(stored(urgent), "nl", STORY_LIMITS).join("\n")).toContain("✓ geen punten, uren of dagen in de beschrijving");
    const sized = GOOD.replace("open: niets groots", "open: niets groots · 5 dagen");
    expect(checkStory(stored(sized), "nl", STORY_LIMITS).join("\n")).toContain('✗ "5 dagen" in de beschrijving');
    const guessed = GOOD.replace("**Waar:**", "Geschat op 3 dagen.\n**Waar:**");
    expect(checkStory(stored(guessed), "nl", STORY_LIMITS).join("\n")).toContain('✗ "3 dagen" in de beschrijving');
    const points = GOOD.replace("(scripts 14)", "(scripts 14, 8 punten)");
    expect(checkStory(stored(points), "nl", STORY_LIMITS).join("\n")).toContain('✗ "8 punten" in de beschrijving');
  });

  it("a Bug with the build-up on is refined as before: its steps written, no Voorstel comment, no build-up checks", async () => {
    for (const createdBy of [undefined, "sanne-id"]) {
      const dir = repo();
      const ado = fakeAdo({ type: "Bug", createdBy, description: "" });
      writeFileSync(join(dir, "bug.md"), "## Repro steps\n1. open het rapport\n2. zie de fout\n");
      const fetch = fakeFetch(ado.routes);
      const a = ctxFor(dir, fetch.fn);
      expect(await main(["story", "refine", "--id", "55", "--body-file", join(dir, "bug.md")], a.ctx, commands)).toBe(0);
      const out = a.lines.join("\n");
      expect(ado.store.comments).toEqual([]);
      expect(out).not.toMatch(/Voorstel|de zin staat|Nu \| Straks/);
      expect(Object.values(ado.store.fields).some((v) => typeof v === "string" && v.includes("open het rapport"))).toBe(true);
      expect(fetch.calls.some((c) => /comments|connectionData/.test(c.url))).toBe(false);
    }
    const dir = repo();
    writeFileSync(join(dir, "bug.md"), "## Repro steps\n1. x\n");
    const b = ctxFor(dir, fakeFetch(fakeAdo({ type: "Bug" }).routes).fn);
    expect(await main(["story", "refine", "--id", "55", "--body-file", join(dir, "bug.md"), "--replace"], b.ctx, commands)).not.toBe(0);
  });

  it("with the build-up off, a stored 'Nu · x | Straks · y' table the new text lacks is kept like any table", async () => {
    const dir = repo("language: nl\nworkItems:\n  storyType: User Story\n");
    const table = mdToHtml("| Nu · x | Straks · y |\n| --- | --- |\n| `a` | `b` |");
    const ado = fakeAdo({ description: `<p>oude tekst</p>${table}` });
    writeFileSync(join(dir, "refined.md"), "## Description\nNieuwe tekst zonder tabel.\n");
    const a = ctxFor(dir, fakeFetch(ado.routes).fn);
    expect(await main(["story", "refine", "--id", "55", "--body-file", join(dir, "refined.md")], a.ctx, commands)).toBe(0);
    const desc = String(ado.store.fields["System.Description"]);
    expect(desc).toContain("Nieuwe tekst zonder tabel.");
    expect(desc).toContain(table);
  });

  it("outside a clone this PC's setting gets the Dutch build-up, and says the language was not known", () => {
    const env = { DPEK_CONFIG_HOME: "/nonexistent-dpek" } as NodeJS.ProcessEnv;
    // on by default: outside a clone too, and Dutch when nothing tells the language
    const byDefault = withBuildUp({}, env);
    expect(byDefault).toEqual({ workItems: { storyTemplate: "nu-straks" } });
    expect(buildUpLang(byDefault)).toBe("nl");
    const home = mkdtempSync(join(tmpdir(), "dpek-cfg-"));
    writeFileSync(join(home, "settings.json"), JSON.stringify({ storyBuildUp: "nu-straks" }));
    const on = withBuildUp({}, { DPEK_CONFIG_HOME: home } as NodeJS.ProcessEnv);
    expect(buildUpLang(on)).toBe("nl");
    expect(buildUpLangNote(on)).toBe("; no team language known here, so Dutch (team.yaml language sets it)");
    expect(buildUpLang(on, "## Description\nAs a dev, I want x, so that y.")).toBe("en");
    expect(buildUpLang({ language: "en", workItems: { storyTemplate: "nu-straks" } } as never)).toBe("en");
    expect(buildUpLang({ workItems: { storyTemplate: "nu-straks" } })).toBe("en");
  });
});

describe("the build-up is on by default", () => {
  it("absent setting: on; a team that names its own story template keeps it; 'team' switches it off on this PC", async () => {
    const { buildUpFrom } = await import("../src/lib/storyBuildUp.js");
    expect(buildUpFrom({}, {})).toBe("default");
    expect(buildUpFrom({ workItems: { storyTemplate: "docs/our-story.md" } }, {})).toBeUndefined();
    expect(buildUpFrom({ workItems: { storyTemplate: "docs/our-story.md" } }, { storyBuildUp: "nu-straks" })).toBe("personal");
    expect(buildUpFrom({}, { storyBuildUp: "team" })).toBeUndefined();
    expect(buildUpFrom({ workItems: { storyTemplate: "nu-straks" } }, { storyBuildUp: "team" })).toBe("team");
    expect(buildUpFrom({}, { storyBuildUp: "nu-straks" }, { DPEK_STORY_BUILD_UP: "team" })).toBeUndefined();
  });
});
