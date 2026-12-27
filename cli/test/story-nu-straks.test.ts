import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { htmlToMd, mdToHtml } from "../src/lib/story.js";
import { buildUpFrom, buildUpLang, buildUpLangNote, DEFAULT_DOD, dodOf, groupLines, limitsOf, shippedBuildUp, STORY_LIMITS, withBuildUp, withDod, withReference } from "../src/lib/storyBuildUp.js";
import { layoutFor } from "../src/lib/fieldLayout.js";
import { openOf } from "../src/lib/refineFacts.js";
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

/** A table as dpek writes one from markdown: visible lines and a header row. */
const mdTable = (rows: string[][]) => `<table border="1" cellpadding="6" style="border-collapse:collapse">${rows.map((r, k) => `<tr>${r.map((c) => (k === 0 ? `<th align="left" valign="top">${c}</th>` : `<td valign="top">${c}</td>`)).join("")}</tr>`).join("")}</table>`;
const MARK = (text: string) => `<span style="background-color:rgb(255, 255, 0)">${text}</span>`;

/** A worked Dutch story in the build-up, as the agent writes the body file. */
const BODY_NL = `## Beschrijving
**Als** CDP developer **wil ik** dat elk script het Fabric-adres uit één config haalt, **zodat** een nieuwe omgeving één wijziging is.

==In oktober stonden twee notebooks stil omdat het adres op 23 plekken stond.==

| Nu | Straks |
| --- | --- |
| Elk script noemt het Fabric-adres zelf.<br>\`url = "https://api.fabric.microsoft.com/v1"\` | Elk script haalt het adres uit één config.<br>\`url = load_config().fabric_url\` |

**Omvang:** 23 plekken in 2 repositories

**Open vragen**
1. Willen de pipelines een eigen config?

**Verwijzingen**

Code
- cdp-platform · scripts/ · 14 scripts en 2 pipelines
- cdp-notebooks · notebooks/ · 7 notebooks

Toelichting
- [Aanpak (reactie)]({{comment:aanpak}}): hoe we het doen, in twee stappen
- [plekken-fabric-adres.txt (bijlage)]({{attachment:plekken-fabric-adres.txt}}): alle 23 plekken

Gerelateerd
- [PR 812](${ORG}/test-project/_git/cdp-platform/pullrequest/812): hier is het eerder zo gedaan

## Acceptatiecriteria
1. Een nieuwe omgeving vraagt één wijziging in de config, niet 23
2. Geen script of notebook noemt het Fabric-adres nog zelf
3. Tests groen en één nachtrun in de testomgeving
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
  let rev = 3;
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
        const ops = c.body as { op: string; path: string; value: any }[];
        if (ops.some((op) => op.op === "test" && op.path === "/rev" && op.value !== rev))
          return { status: 412, body: { message: "Revision changed" } };
        for (const op of ops) {
          if (op.path.startsWith("/fields/")) store.fields[op.path.slice(8)] = op.value;
          if (op.path === "/relations/-") store.relations.push(op.value);
        }
        return { body: { id: 55, rev: ++rev, fields: store.fields } };
      },
    },
    { match: /wit\/workitems\/55\?/i, respond: () => ({ body: { id: 55, rev, fields: store.fields, relations: store.relations } }) },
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
  criteria: mdToHtml("1. Een nieuwe omgeving vraagt één wijziging\n2. Tests groen en één nachtrun in de testomgeving"),
  comments: [{ id: 1, text: mdToHtml(AANPAK) }],
  attachments: [{ name: "plekken.txt", url: `${ORG}/_apis/wit/attachments/11111111-aaaa-bbbb-cccc-dddddddddddd?fileName=plekken.txt` }],
  ...extra,
});

const ATT = `${ORG}/_apis/wit/attachments/11111111-aaaa-bbbb-cccc-dddddddddddd?fileName=plekken.txt`;
const GOOD = `**Als** CDP developer **wil ik** één config voor het Fabric-adres, **zodat** een nieuwe omgeving één wijziging is.

| Nu | Straks |
| --- | --- |
| Elk script noemt het adres zelf. | Elk script haalt het adres uit de config. |

**Omvang:** 23 plekken in 2 repositories

**Verwijzingen**

Code
- cdp-platform · scripts/ · 14 scripts

Toelichting
- [Aanpak (reactie)](${ITEM}): hoe we het doen
- [plekken.txt (bijlage)](${ATT}): alle 23 plekken`;

describe("the nu-straks build-up: template and selection", () => {
  it("ships a Dutch and an English template with the parts in their fixed order and the criteria under their own heading", () => {
    for (const [lang, parts] of [
      ["nl", ["## Beschrijving", "**Als** <", "**wil ik**", "**zodat**", "==<", "| Nu | Straks |", "**Omvang:**", "**Open vragen**", "**Afhankelijkheden**", "**Belanghebbenden**", "**Verwijzingen**", "\nCode\n", "\nToelichting\n", "({{comment:aanpak}})", "\nGerelateerd\n", "## Acceptatiecriteria", "1. <in gewone taal", "## Definition of Done", "1. Integratietest geslaagd", "2. Met de stakeholder gecommuniceerd dat het af is"]],
      ["en", ["## Description", "**As a** <", "**I want**", "**so that**", "==<", "| Now | Later |", "**Size:**", "**Open questions**", "**Dependencies**", "**Stakeholders**", "**References**", "\nCode\n", "\nExplanation\n", "({{comment:approach}})", "\nRelated\n", "## Acceptance criteria", "1. <in plain language", "## Definition of Done", "1. Integration test passed", "2. Told the stakeholder that it is done"]],
    ] as const) {
      const t = shippedBuildUp(lang);
      const at = parts.map((p) => t.indexOf(p));
      expect(at.every((x) => x >= 0), `${lang}: ${parts.filter((_, i) => at[i] < 0)}`).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      // no "Waarom nu" and no "Niet" block, no estimate field; no rule line, no check boxes, none of the old one-line labels
      expect(t).not.toMatch(/Waarom nu|Why now|\*\*Niet|punten|points/i);
      expect(t).not.toMatch(/^---$|\[ \]|\*\*(Details|Waar|Where|Zie ook|See also):/m);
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
    expect(a.lines.join("\n")).toContain("| Nu | Straks |");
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
    expect(shown).toContain("| Nu | Straks |");
    expect(await run("story", "build-up", "team")).toContain("off");
    expect(await run("story", "template")).not.toContain("| Nu | Straks |");
  });

  it("a team selects it in team.yaml; an English team gets English labels", async () => {
    const dir = repo("language: en\nworkItems:\n  storyType: User Story\n  storyTemplate: nu-straks\n");
    const a = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["story", "template"], a.ctx, commands)).toBe(0);
    expect(a.lines.join("\n")).toContain("| Now | Later |");
    const b = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["story", "build-up"], b.ctx, commands)).toBe(0);
    expect(b.lines.join("\n")).toContain("the team's story template (team.yaml workItems.storyTemplate)");
  });

  it("the limits are one table, overridable in team.yaml workItems.storyLimits", () => {
    expect(limitsOf({})).toEqual(STORY_LIMITS);
    expect(limitsOf({ workItems: { storyLimits: { sentence: 150, approach: "x" } } } as never)).toEqual({ ...STORY_LIMITS, sentence: 150 });
    // a cell holds plain sentences, so its lines may be longer than a line of code
    expect(STORY_LIMITS).toMatchObject({ cellLines: 3, cellChars: 160, size: 120, above: 900, below: 220 });
  });
});

describe("the Nu | Straks table as Azure DevOps stores it", () => {
  it("stays two columns with visible lines and a header row, and the code in a cell keeps its lines", () => {
    const html = mdToHtml(["| Nu | Straks |", "| --- | --- |", "| `a = 1`<br>`b = 2` | `c = cfg()`<br>`d`<br>`e` |"].join("\n"));
    expect(html).toBe(mdTable([["Nu", "Straks"], ["<code>a = 1</code><br><code>b = 2</code>", "<code>c = cfg()</code><br><code>d</code><br><code>e</code>"]]));
    // a flow drawing keeps its arrows
    expect(mdToHtml("| Nu | Straks |\n| --- | --- |\n| `01:00 bronze ─ok▶ silver ─ok▶ gold` | `x` |")).toContain("<code>01:00 bronze ─ok▶ silver ─ok▶ gold</code>");
    // through markdown and back it is the same table
    const md = "| Nu | Straks |\n| --- | --- |\n| Elke nacht alles | Elk uur wat wijzigt |";
    expect(htmlToMd(mdToHtml(md))).toBe(md);
    expect(mdToHtml(htmlToMd(mdToHtml(md)))).toBe(mdToHtml(md));
  });

  it("==text== is marked like the editor's highlighter, and a marked span or <mark> comes back as ==text==", () => {
    expect(mdToHtml("==De nachtrun duurt te lang.==")).toBe(`<p>${MARK("De nachtrun duurt te lang.")}</p>`);
    expect(mdToHtml("Eerst ==dit== en dan **vet**.")).toBe(`<p>Eerst ${MARK("dit")} en dan <strong>vet</strong>.</p>`);
    // inside code it stays as typed, and a lone == is no mark
    expect(mdToHtml("`a == b` en c == d")).toBe("<p><code>a == b</code> en c == d</p>");
    expect(htmlToMd(`<p>${MARK("De nachtrun duurt te lang.")}</p>`)).toBe("==De nachtrun duurt te lang.==");
    expect(htmlToMd('<p><span style="background-color: rgb(255, 255, 0);">Zo zet de editor het</span> en <mark>zo ook</mark>.</p>')).toBe("==Zo zet de editor het== en ==zo ook==.");
    // bold and the mark survive the way back (a paragraph comes back as a line, as before)
    expect(htmlToMd(mdToHtml("**Als** dev **wil ik** x, **zodat** y.\n\n==Het probleem.=="))).toBe("**Als** dev **wil ik** x, **zodat** y.\n==Het probleem.==");
  });
});

describe("story refine with the build-up", () => {
  it("writes the sentence in bold, the marked problem, the table, Omvang and Verwijzingen with real links; the criteria numbered in their own field; every check passes", async () => {
    const dir = repo();
    const f = files(dir);
    const ado = fakeAdo();
    const out = await refineOnce(dir, ado, f);
    const desc = String(ado.store.fields["System.Description"]);
    expect(desc.startsWith("<p><strong>Als</strong> CDP developer <strong>wil ik</strong> dat elk script")).toBe(true);
    expect(desc).toContain(`<p>${MARK("In oktober stonden twee notebooks stil omdat het adres op 23 plekken stond.")}</p>`);
    expect(desc).toContain('<th align="left" valign="top">Nu</th><th align="left" valign="top">Straks</th>');
    expect(desc).toContain('<td valign="top">Elk script noemt het Fabric-adres zelf.<br><code>url = "https://api.fabric.microsoft.com/v1"</code></td>');
    expect(desc).toContain("<p><strong>Omvang:</strong> 23 plekken in 2 repositories</p>");
    expect(desc).not.toContain("<hr>");
    expect(desc).toContain("<p><strong>Open vragen</strong></p><ol><li>Willen de pipelines een eigen config?</li></ol>");
    expect(desc).toContain("<p><strong>Verwijzingen</strong></p><p>Code</p><ul><li>cdp-platform · scripts/ · 14 scripts en 2 pipelines</li>");
    expect(desc).toContain(`<a href="${ORG}/_apis/wit/attachments/00000001-aaaa-bbbb-cccc-dddddddddddd?fileName=plekken-fabric-adres.txt">plekken-fabric-adres.txt (bijlage)</a>: alle 23 plekken`);
    expect(desc).toContain(`<a href="${ITEM}">Aanpak (reactie)</a>: hoe we het doen, in twee stappen`);
    expect(desc).not.toMatch(/Acceptatiecriteria|Beschrijving/);
    expect(String(ado.store.fields["Microsoft.VSTS.Common.AcceptanceCriteria"])).toBe("<ol><li>Een nieuwe omgeving vraagt één wijziging in de config, niet 23</li><li>Geen script of notebook noemt het Fabric-adres nog zelf</li><li>Tests groen en één nachtrun in de testomgeving</li></ol>");
    expect(ado.store.comments.map((c) => c.text.slice(0, 15))).toEqual(["<h2>Aanpak</h2>"]);
    for (const check of [
      "✓ de zin staat bovenaan",
      "✓ Als, wil ik en zodat staan vet",
      "✓ hooguit één zin is gemarkeerd",
      "✓ de tabel Nu | Straks heeft twee kolommen",
      "✓ Omvang staat er, op één regel",
      "✓ geen strepen in de beschrijving",
      "✓ 6 regels tot en met de tabel en Omvang (hooguit 12)",
      "✓ geen punten, uren of dagen in de beschrijving",
      "✓ 1 bijlage(n) onder Verwijzingen hangen aan de story",
      // the link to the pull request is not a comment or an attachment of this story: it is not counted
      "✓ 2 link(s) naar een reactie of bijlage wijzen naar de goede",
      'i een link naar een comment is de werkitem-pagina met de comments; een adres van één comment is niet nagekeken',
      '✓ precies één comment "Aanpak"',
      "✓ 3 acceptatiecriteria in hun eigen veld",
      "✓ de acceptatiecriteria zijn een genummerde lijst",
      "i geen Definition of Done in een eigen veld",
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

  it("the related stories come under Verwijzingen > Gerelateerd (at most 3, the rest in the Aanpak comment); none found: nothing added", async () => {
    const rel = (id: number, kind: "table" | "file", value: string): Related => ({ id, title: `Story ${id}`, state: "Refine", url: `${ORG}/test-project/_workitems/edit/${id}`, shared: [{ kind, value }], research: false, score: 3 });
    const dir = repo();
    const f = files(dir);
    const ado = fakeAdo();
    const out = await refineOnce(dir, ado, f, BU([rel(4720, "table", "silver.klant"), { ...rel(4713, "file", "x.py"), order: "after" }, rel(4741, "file", "a.py"), rel(4750, "file", "b.py")]));
    const desc = String(ado.store.fields["System.Description"]);
    // after the item the body already had, in the same list
    expect(desc).toContain(`hier is het eerder zo gedaan</li><li><a href="${ORG}/test-project/_workitems/edit/4720">#4720</a> raakt dezelfde tabel silver.klant: samen oppakken?</li><li>volgt op <a`);
    expect(desc.match(/<p>Gerelateerd<\/p>/g)).toHaveLength(1);
    expect(desc).not.toContain("#4750</a>");
    expect(ado.store.comments[0].text).toContain("<strong>Gerelateerd:</strong>");
    expect(ado.store.comments[0].text).toContain("#4750");
    expect(out).toContain("i overlap: #4720 (silver.klant)");
    expect(out).not.toContain("✗");

    const none = fakeAdo();
    await refineOnce(dir, none, f);
    expect(String(none.store.fields["System.Description"])).not.toMatch(/samen oppakken|Samen met/);
  });

  it("withReference: items go to the end of their group; the group and Verwijzingen are made when the body has none", () => {
    const body = "## Beschrijving\n**Als** dev **wil ik** x, **zodat** y.\n\n## Acceptatiecriteria\n1. z";
    expect(withReference(body, "related", ["- #1 hoort erbij"], "nl")).toBe("## Beschrijving\n**Als** dev **wil ik** x, **zodat** y.\n\n**Verwijzingen**\n\nGerelateerd\n- #1 hoort erbij\n\n## Acceptatiecriteria\n1. z");
    const withCode = "**Als** dev **wil ik** x, **zodat** y.\n\n**Verwijzingen**\n\nCode\n- repo · map\n\nGerelateerd\n- #1 a";
    expect(withReference(withCode, "related", ["- #2 b"], "nl")).toBe(`${withCode}\n- #2 b`);
    // the explanation comes before the related stories
    expect(withReference(withCode, "explanation", ["- [Aanpak (reactie)](u)"], "nl")).toBe("**Als** dev **wil ik** x, **zodat** y.\n\n**Verwijzingen**\n\nCode\n- repo · map\n\nToelichting\n- [Aanpak (reactie)](u)\n\nGerelateerd\n- #1 a");
    expect(withReference(body, "explanation", ["- x"], "en")).toContain("**References**\n\nExplanation\n- x\n\n## Acceptatiecriteria");
    // a body without a description (only the criteria) is left as it is; nothing to add: unchanged
    expect(withReference("## Acceptatiecriteria\n1. z", "related", ["- #1"], "nl")).toBe("## Acceptatiecriteria\n1. z");
    expect(withReference(body, "related", [], "nl")).toBe(body);
    expect(groupLines("Verwijzingen\nCode\nrepo-a · scripts/\nrepo-b · x.py\nToelichting\nAanpak (reactie)", "code")).toEqual(["repo-a · scripts/", "repo-b · x.py"]);
    expect(groupLines("geen groepen hier", "code")).toEqual([]);
  });

  it("someone else's story: the short version is a comment, the author's text stays untouched", async () => {
    const dir = repo();
    const f = files(dir);
    const ado = fakeAdo({ createdBy: "sanne-id", description: "<div>Sanne haar tekst</div>" });
    const out = await refineOnce(dir, ado, f);
    expect(ado.store.fields["System.Description"]).toBe("<div>Sanne haar tekst</div>");
    expect(ado.store.comments.map((c) => /<h2>([^<]+)<\/h2>/.exec(c.text)?.[1])).toEqual(["Aanpak", "Voorstel"]);
    expect(ado.store.comments[1].text).toContain("<p><strong>Als</strong> CDP developer <strong>wil ik</strong>");
    expect(out).toContain("AB#55 is Sanne's story: the short version is comment 902, its text and title are untouched; to replace them: run it again with --replace");
  });

  it("--replace on someone else's story: the old text is kept verbatim in a comment, linked from Verwijzingen > Toelichting", async () => {
    const dir = repo();
    const f = files(dir);
    const ado = fakeAdo({ createdBy: "sanne-id", description: "<div>Sanne haar <b>tekst</b></div>" });
    const out = await refineOnce(dir, ado, f, BU([], true));
    expect(ado.store.comments.find((c) => c.text.startsWith("<h2>Oorspronkelijke tekst</h2>"))!.text).toBe("<h2>Oorspronkelijke tekst</h2><div>Sanne haar <b>tekst</b></div>");
    const desc = String(ado.store.fields["System.Description"]);
    expect(desc).toMatch(/<p><strong>Als<\/strong> CDP developer/);
    // in the group that is there, after its own items
    expect(desc).toContain(`alle 23 plekken</li><li><a href="${ITEM}">Oorspronkelijke tekst (reactie)</a></li></ul><p>Gerelateerd</p>`);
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
    writeFileSync(join(off, "refined.md"), "## Acceptatiecriteria\n1. x\n");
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

==Het eerste probleem.== En ==het tweede.==

| Nu | Straks | Extra |
| --- | --- | --- |
| \`orders_integrationtest\` | b | c |

**Omvang:** 5 punten · open: of het klopt
en nog een regel

---

**Open vragen**

**Verwijzingen**

Toelichting
- [plekken.txt (bijlage)](${ORG}/_apis/wit/attachments/99999999-aaaa-bbbb-cccc-dddddddddddd?fileName=plekken.txt)
- [Aanpak (reactie)](${ORG}/other/_workitems/edit/77)

**Zie ook:** -

## Acceptatiecriteria

- [ ] in de beschrijving

## Definition of Done

1. hoort in zijn eigen veld`,
        { comments: [{ id: 1, text: "<h2>Aanpak</h2><p>a</p>" }, { id: 2, text: "<h2>Aanpak</h2><p>b</p>" }], criteria: "<ul><li>[ ] één</li></ul>" },
      ),
      "nl",
      STORY_LIMITS,
    );
    for (const l of [
      '✗ de beschrijving begint niet met de zin "Als <rol> wil ik <wat>, zodat <waarom>."',
      "✗ 2 zinnen gemarkeerd, hooguit 1: markeer alleen de zin die het probleem benoemt",
      "✗ de tabel Nu | Straks heeft 3 kolommen, niet 2",
      '✗ cel Nu: "orders_integrationtest" staat er zonder uitleg: schrijf een gewone zin, of zeg erbij wat het is',
      "✗ Omvang staat niet op één regel",
      '✗ "open:" in Omvang: wat nog uitgezocht moet worden hoort onder Open vragen',
      "✗ een streep (---) in de beschrijving: haal hem weg",
      '✗ "5 punten" in de beschrijving: geen punten, uren of dagen',
      '✗ "Zie ook" is leeg: laat het blok weg',
      '✗ "Open vragen" is leeg: laat het blok weg',
      "i Zie ook hoort nu onder Verwijzingen (Code, Toelichting, Gerelateerd)",
      "✗ onder Verwijzingen genoemd, maar niet aan de story gehangen: plekken.txt",
      '✗ de link "plekken.txt (bijlage)", "Aanpak (reactie)" wijst niet naar zijn reactie of bijlage',
      '✗ 2 comments "Aanpak": er hoort er één',
      "✗ acceptatiecriteria staan in de beschrijving",
      "✗ 1 acceptatiecriteria, het moeten er 2 tot 4 zijn",
      "✗ de acceptatiecriteria zijn geen genummerde lijst: schrijf 1. 2. 3., zonder [ ]",
      "✗ Definition of Done staat in de beschrijving: die hoort in zijn eigen veld",
      "i geen Definition of Done in een eigen veld",
    ])
      expect(bad.join("\n")).toContain(l);
  });

  it("the sentence without bold is said; a small drawing in code is fine, a bare code name is not", () => {
    const plain = checkStory(stored(GOOD.replace(/\*\*(Als|wil ik|zodat)\*\*/g, "$1")), "nl", STORY_LIMITS).join("\n");
    expect(plain).toContain("✓ de zin staat bovenaan");
    expect(plain).toContain("✗ Als, wil ik en zodat staan niet vet: schrijf **Als** ... **wil ik** ..., **zodat** ...");
    const drawing = checkStory(stored(GOOD.replace("Elk script noemt het adres zelf.", "Elke nacht alles.<br>`01:00 bron ─alles▶ bronze ─▶ gold`")), "nl", STORY_LIMITS).join("\n");
    expect(drawing).not.toContain("✗");
    const bare = checkStory(stored(GOOD.replace("Elk script haalt het adres uit de config.", "De test dekt het.<br>`orders_integrationtest`")), "nl", STORY_LIMITS).join("\n");
    expect(bare).toContain('✗ cel Straks: "orders_integrationtest" staat er zonder uitleg');
    // the same name inside a sentence says what it is
    expect(checkStory(stored(GOOD.replace("Elk script haalt het adres uit de config.", "De integratietest `orders_integrationtest` dekt het.")), "nl", STORY_LIMITS).join("\n")).not.toContain("✗");
    // one marked sentence is fine and said; none is fine and silent
    const marked = checkStory(stored(GOOD.replace("\n\n| Nu", "\n\n==De run duurt te lang.==\n\n| Nu")), "nl", STORY_LIMITS).join("\n");
    expect(marked).toContain("✓ hooguit één zin is gemarkeerd");
    expect(marked).not.toContain("✗");
    expect(checkStory(stored(GOOD), "nl", STORY_LIMITS).join("\n")).not.toContain("gemarkeerd");
  });

  it("Omvang, the Aanpak comment and the look-up blocks come only when they say something; a block that is only its name is said", () => {
    const short = "**Als** dev **wil ik** x, **zodat** het sneller gaat voor iedereen.\n\n| Nu | Straks |\n| --- | --- |\n| Het gaat met de hand. | Het gaat vanzelf. |";
    const out = checkStory(stored(short, { comments: [], attachments: [] }), "nl", STORY_LIMITS).join("\n");
    expect(out).not.toContain("✗");
    expect(out).not.toMatch(/Omvang staat|geen regel|Aanpak|bijlage|link\(s\)/);
    expect(out).toContain("✓ geen strepen in de beschrijving");
    // "open:" on the Omvang line belongs under Open vragen
    expect(checkStory(stored(GOOD.replace("in 2 repositories", "in 2 repositories · open: willen de pipelines dit")), "nl", STORY_LIMITS).join("\n")).toContain('✗ "open:" in Omvang');
    // a rule line
    const ruled = checkStory(stored(GOOD.replace("**Verwijzingen**", "---\n\n**Verwijzingen**")), "nl", STORY_LIMITS).join("\n");
    expect(ruled).toContain("✗ een streep (---) in de beschrijving: haal hem weg, de blokken hebben hun eigen naam");
    expect(ruled).toContain("✓ 4 regels tot en met de tabel en Omvang (hooguit 12)");
    // a group that is only its name; Verwijzingen followed by its first group is not empty
    const empty = checkStory(stored(GOOD.replace("Code\n- cdp-platform · scripts/ · 14 scripts\n\n", "Code\n\n")), "nl", STORY_LIMITS).join("\n");
    expect(empty).toContain('✗ "Code" is leeg: laat het blok weg');
    expect(empty).not.toContain('"Verwijzingen" is leeg');
    expect(checkStory(stored(`${short}\n\n**Afhankelijkheden**`, { comments: [], attachments: [] }), "nl", STORY_LIMITS).join("\n")).toContain('✗ "Afhankelijkheden" is leeg: laat het blok weg');
    const filled = checkStory(stored(`${short}\n\n**Afhankelijkheden**\n- Wacht op [story 4698](${ORG}/test-project/_workitems/edit/4698): dezelfde pipeline\n\n**Belanghebbenden**\n- Het team klantenservice: zij zien het rapport`, { comments: [], attachments: [] }), "nl", STORY_LIMITS).join("\n");
    expect(filled).not.toContain("✗");
    // the link to another story is not a comment or an attachment of this one: not checked
    expect(filled).not.toContain("link(s)");
  });

  it("the labels of before: one information line, and 'Geen extra bijlage' counts as empty", () => {
    const old = `**Als** dev **wil ik** x, **zodat** het sneller gaat voor iedereen.

| Nu | Straks |
| --- | --- |
| Het gaat met de hand. | Het gaat vanzelf. |

**Details:** Geen extra bijlage.
**Waar:** cdp-platform (scripts 14)
**Zie ook:** [PR 812](${ORG}/test-project/_git/cdp-platform/pullrequest/812)`;
    const out = checkStory(stored(old, { comments: [], attachments: [] }), "nl", STORY_LIMITS);
    expect(out.join("\n")).toContain('✗ "Details" is leeg: laat het blok weg');
    expect(out.filter((l) => l.includes("hoort nu onder Verwijzingen"))).toEqual(["  i Details, Waar, Zie ook hoort nu onder Verwijzingen (Code, Toelichting, Gerelateerd)"]);
    // what you tell still ends where these lines begin
    expect(out.join("\n")).toContain("✓ 3 regels tot en met de tabel en Omvang (hooguit 12)");
  });

  it("the criteria: a numbered list without check boxes; the Definition of Done in its own field", () => {
    const boxes = checkStory(stored(GOOD, { criteria: "<ol><li>[ ] één</li><li>[x] twee</li></ol>" }), "nl", STORY_LIMITS).join("\n");
    expect(boxes).toContain("✓ 2 acceptatiecriteria in hun eigen veld");
    expect(boxes).toContain("✗ de acceptatiecriteria zijn geen genummerde lijst");
    expect(checkStory(stored(GOOD, { criteria: "<ul><li>één</li><li>twee</li></ul>" }), "nl", STORY_LIMITS).join("\n")).toContain("✗ de acceptatiecriteria zijn geen genummerde lijst");
    const good = checkStory(stored(GOOD, { criteria: "<ol><li>één</li><li>twee</li></ol>", dod: "<ol><li>Integratietest geslaagd</li><li>Met de stakeholder gecommuniceerd dat het af is</li></ol>" }), "nl", STORY_LIMITS).join("\n");
    expect(good).toContain("✓ de acceptatiecriteria zijn een genummerde lijst");
    expect(good).toContain("✓ Definition of Done in zijn eigen veld (2 regels)");
    expect(good).not.toContain("✗");
    expect(checkStory(stored(GOOD, { dod: "" }), "nl", STORY_LIMITS).join("\n")).toContain("i geen Definition of Done in een eigen veld (het type heeft dat veld niet, of het is leeg)");
    expect(checkStory(stored(GOOD, { dod: "<div>Alles af</div>" }), "en", STORY_LIMITS).join("\n")).toContain("✓ Definition of Done in its own field (1 lines)");
  });

  it("too long: each overrun as '! te lang: <blok> <n> van <max> tekens' with what to do", () => {
    const long = "x".repeat(250);
    const out = checkStory(stored(GOOD.replace("één config voor het Fabric-adres", long).replace("Elk script noemt het adres zelf.", "y".repeat(170))), "nl", STORY_LIMITS).join("\n");
    expect(out).toMatch(/! te lang: de zin \d+ van 200 tekens; kort het in/);
    expect(out).toContain("! te lang: cel Nu 170 van 160 tekens; kort het in");
    expect(out).toMatch(/! te lang: tot en met de tabel en Omvang \d+ van 900 tekens|✓ \d+ regels/);
    const many = checkStory(stored(GOOD), "nl", { ...STORY_LIMITS, aboveLines: 2, approach: 10, criterion: 5, below: 20 }).join("\n");
    expect(many).toContain("✗ 4 regels tot en met de tabel en Omvang, hooguit 2: kort in, of zet het in de reactie Aanpak");
    expect(many).toMatch(/! te lang: reactie Aanpak \d+ van 10 tekens; zet de rest in een bijlage/);
    expect(many).toMatch(/! te lang: criterium 1 \d+ van 5 tekens/);
    expect(many).toMatch(/! te lang: regel cdp-platform · scripts\/ · 14 scripts \d+ van 20 tekens; kort het in of zet het in de comment/);
  });

  it("research: Dit zien we | Dit willen we weten, Tijd and Uitkomst instead of Omvang; a time box is no estimate", () => {
    const research = `**Als** product owner **wil ik** weten waarom de nachtrun faalt, **zodat** we kiezen tussen herstellen of vervangen.

| Dit zien we · 4 van de laatste 30 nachten | Dit willen we weten |
| --- | --- |
| \`01:00 bronze ─ok▶ silver ─✗ timeout\` | Open vraag: ligt het aan de bron of aan ons? |

**Tijd:** hooguit 2 dagen (voorstel, het team beslist) · al bekend: het gebeurt alleen op maandag
**Uitkomst:** één alinea antwoord + advies (herstellen of vervangen)

**Verwijzingen**

Toelichting
- [Aanpak (reactie)](${ITEM}): de stappen van het onderzoek`;
    const out = checkStory(stored(research, { attachments: [] }), "nl", STORY_LIMITS).join("\n");
    expect(out).toContain("✓ Tijd + Uitkomst staat er, op één regel");
    expect(out).toContain("✓ geen punten, uren of dagen in de beschrijving");
    expect(out).not.toContain("✗");
    // a research without its time box and outcome is said; a story without Omvang is not
    const bare = checkStory(stored(research.replace(/\*\*Tijd:[^\n]*\n\*\*Uitkomst:[^\n]*\n/, ""), { attachments: [] }), "nl", STORY_LIMITS).join("\n");
    expect(bare).toContain("✗ geen regel Tijd / Uitkomst");
  });

  it("vague: the open questions in their own block; two or more is said, never blocked", () => {
    const vague = `**Als** data-analist **wil ik** dat de klantentabel klopt, **zodat** de rapporten weer kloppen.

| Nu | Straks |
| --- | --- |
| "De aantallen kloppen niet", horen we. | De aantallen kloppen met de bron. |

**Open vragen**
1. Welk rapport is fout?
2. Welke aantallen wijken af?

**Verwijzingen**

Toelichting
- [Open vragen (reactie)](${ITEM}): de vragen met wie het weet`;
    const s = stored(vague, { attachments: [], comments: [{ id: 1, text: "<h2>Aanpak</h2>" }, { id: 2, text: "<h2>Open vragen</h2><ol><li>a</li><li>b</li></ol>" }] });
    const out = checkStory(s, "nl", STORY_LIMITS).join("\n");
    expect(out).toContain("i nog niet klaar om te schatten: 2 open vragen");
    expect(out).toContain("✓ geen punten, uren of dagen in de beschrijving");
    expect(out).toContain("✓ 1 link(s) naar een reactie of bijlage wijzen naar de goede");
    expect(out).not.toContain("✗");
    // the block with its numbered list counts, next to a line "Open vraag: ..." of a story written before
    expect(openOf(s.description)).toEqual({ questions: ["Welk rapport is fout?", "Welke aantallen wijken af?"], count: 2 });
    expect(openOf(mdToHtml("**Open questions**\n- Which report?\n\nOpen vraag: en deze?")).questions).toEqual(["Which report?", "en deze?"]);
    expect(openOf(mdToHtml("**Open vragen**\n\n**Verwijzingen**")).count).toBe(0);
  });

  it("an English story is checked with English words", () => {
    const en = `**As a** CDP developer, **I want** one config for the Fabric address, **so that** a new environment is one change.

| Now | Later |
| --- | --- |
| Every script names the address itself. | Every script reads the address from the config. |

**Size:** 23 places in 2 repositories

**References**

Code
- cdp-platform · scripts/ · 14 scripts

Explanation
- [Approach (comment)](${ITEM}): how we do it
- [plekken.txt (attachment)](${ATT}): all 23 places`;
    const out = checkStory(stored(en, { comments: [{ id: 1, text: "<h2>Approach</h2><p>1. a</p>" }] }), "en", STORY_LIMITS).join("\n");
    expect(out).toContain("✓ the sentence comes first");
    expect(out).toContain("✓ As a, I want and so that are bold");
    expect(out).toContain("✓ Size is there, on one line");
    expect(out).toContain("✓ no rule lines in the description");
    expect(out).toContain("✓ 2 link(s) to a comment or attachment point at the right one");
    expect(out).toContain('✓ exactly one "Approach" comment');
    expect(out).toContain("✓ the acceptance criteria are a numbered list");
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
    expect(togetherLine(found, "nl")).toBe("- #4720 raakt dezelfde tabel silver.klant: samen oppakken?");
    // the repository of a story in the groups: the first part of a line under Verwijzingen > Code
    expect([...factsOf(mdToHtml("Schrijft naar silver.klant.\n\n**Verwijzingen**\n\nCode\n- cdp-platform · scripts/ · 2 scripts\n- [cdp-notebooks](https://example.test/r) · notebooks/\n\nToelichting\n- een regel zonder repository"))]).toEqual([["silver.klant", "table"], ["cdp-platform", "repo"], ["cdp-notebooks", "repo"]]);
    expect(togetherLine([], "nl")).toBeUndefined();
    expect(withTogether("a\n\n## Acceptatiecriteria\n1. y", "- #1 hoort erbij\n- #2 ook")).toBe("a\n\n**Verwijzingen**\n\nGerelateerd\n- #1 hoort erbij\n- #2 ook\n\n## Acceptatiecriteria\n1. y");
    // a story the body names already is not added a second time
    expect(withTogether("a, zie #1\n\n## Acceptatiecriteria\n1. y", "- #1 hoort erbij\n- #12 ook")).toBe("a, zie #1\n\n**Verwijzingen**\n\nGerelateerd\n- #12 ook\n\n## Acceptatiecriteria\n1. y");
    expect(withTogether("a", undefined)).toBe("a");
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
    expect(out).toContain("under Verwijzingen > Gerelateerd:\n- [#4720](");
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

  it("definitionOfDone is a known list of lines", async () => {
    const { validateTeamText } = await import("../src/lib/teamValidate.js");
    const ok = validateTeamText("workItems:\n  definitionOfDone:\n    - Integratietest geslaagd\n    - Gereviewd door een collega\n", { fileExists: () => false });
    expect(ok.problems.filter((p) => /definitionOfDone/.test(p.key ?? ""))).toEqual([]);
    // a key that is not known is said, so the one above is known
    const typo = validateTeamText("workItems:\n  definitionOfDon:\n    - x\n", { fileExists: () => false });
    expect(typo.problems.filter((p) => /definitionOfDon$/.test(p.key ?? ""))).toHaveLength(1);
  });
});

describe("the Definition of Done: the team's list, in the field the type has for it", () => {
  it("dodOf: the team's own list from team.yaml, else the default in the team language", () => {
    expect(dodOf({}, "nl")).toEqual(["Integratietest geslaagd", "Met de stakeholder gecommuniceerd dat het af is"]);
    expect(dodOf({}, "en")).toEqual(DEFAULT_DOD.en);
    expect(dodOf({ workItems: { definitionOfDone: ["Gereviewd", " ", "Uitgerold naar acceptatie"] } } as never, "nl")).toEqual(["Gereviewd", "Uitgerold naar acceptatie"]);
    expect(dodOf({ workItems: { definitionOfDone: [] } } as never, "nl")).toEqual(DEFAULT_DOD.nl);
  });

  it("withDod: the list as the last section when the text has none; a Definition of Done of its own stays", () => {
    expect(withDod("## Beschrijving\nx\n", {}, "nl")).toBe("## Beschrijving\nx\n\n## Definition of Done\n1. Integratietest geslaagd\n2. Met de stakeholder gecommuniceerd dat het af is\n");
    expect(withDod("x", { workItems: { definitionOfDone: ["Gereviewd"] } } as never, "en")).toBe("x\n\n## Definition of Done\n1. Gereviewd\n");
    const own = "## Beschrijving\nx\n\n## Definition of Done\n1. eigen regel\n";
    expect(withDod(own, {}, "nl")).toBe(own);
    expect(withDod("x\n\n## DoD\n1. kort\n", {}, "nl")).toBe("x\n\n## DoD\n1. kort\n");
  });

  it("layoutFor finds the field by its reference name, whatever the process called it", () => {
    const base = ["System.Title", "System.Description", "Microsoft.VSTS.Common.AcceptanceCriteria"];
    expect(layoutFor("User Story", [...base, "Custom.DefinitionofDone"]).dod).toBe("Custom.DefinitionofDone");
    expect(layoutFor("User Story", [...base, "Example.Definition_Of_Done"]).dod).toBe("Example.Definition_Of_Done");
    expect(layoutFor("User Story", [...base, "Custom.DoD"]).dod).toBe("Custom.DoD");
    expect(layoutFor("User Story", [...base, "Custom.Dodecahedron", "Custom.Done"]).dod).toBeUndefined();
    expect(layoutFor("User Story", undefined).dod).toBeUndefined();
  });

  const BODY = "## Beschrijving\n**Als** dev **wil ik** x, **zodat** het sneller gaat.\n\n| Nu | Straks |\n| --- | --- |\n| Met de hand. | Vanzelf. |\n\n## Acceptatiecriteria\n1. Het gaat vanzelf\n2. Tests groen\n";
  /** dpek story create with the build-up on, against a type with these fields; what was sent and what was said. */
  async function create(typeFields: string[] | undefined, team = "language: nl\nworkItems:\n  storyType: User Story\n  storyTemplate: nu-straks\n", body = BODY) {
    const dir = repo(team);
    const file = join(dir, "story.md");
    writeFileSync(file, body);
    const f = fakeFetch([
      ...(typeFields ? [{ match: /wit\/workitemtypes\/User%20Story\/fields/, respond: () => ({ body: { value: typeFields.map((referenceName) => ({ referenceName })) } }) } as Route] : []),
      { method: "POST", match: /workitems\/\$User%20Story\?/, respond: () => ({ body: { id: 77, fields: { "System.TeamProject": "test-project" } } }) },
    ]);
    const a = ctxFor(dir, f.fn);
    expect(await main(["story", "create", "--title", "Vanzelf", "--body-file", file], a.ctx, commands)).toBe(0);
    const ops = f.calls.find((c) => c.method === "POST")!.body as { path: string; value: unknown }[];
    return { val: (field: string) => ops.find((o) => o.path === `/fields/${field}`)?.value as string | undefined, paths: ops.map((o) => o.path), out: a.lines.join("\n") };
  }
  const FIELDS = ["System.Title", "System.Description", "Microsoft.VSTS.Common.AcceptanceCriteria"];

  it("story create writes the list into the type's Definition of Done field, numbered; never into the description", async () => {
    const r = await create([...FIELDS, "Custom.DefinitionofDone"]);
    expect(r.val("Custom.DefinitionofDone")).toBe("<ol><li>Integratietest geslaagd</li><li>Met de stakeholder gecommuniceerd dat het af is</li></ol>");
    expect(r.val("Microsoft.VSTS.Common.AcceptanceCriteria")).toBe("<ol><li>Het gaat vanzelf</li><li>Tests groen</li></ol>");
    expect(r.val("System.Description")).not.toMatch(/Definition of Done|Integratietest geslaagd/);
    expect(r.out).not.toContain("no Definition of Done written");
    // the team's own list, and a Definition of Done the body brings itself
    const own = await create([...FIELDS, "Custom.DefinitionofDone"], "language: nl\nworkItems:\n  storyType: User Story\n  storyTemplate: nu-straks\n  definitionOfDone:\n    - Gereviewd door een collega\n");
    expect(own.val("Custom.DefinitionofDone")).toBe("<ol><li>Gereviewd door een collega</li></ol>");
    const given = await create([...FIELDS, "Custom.DefinitionofDone"], undefined, `${BODY}\n## Definition of Done\n1. Alleen voor deze story\n`);
    expect(given.val("Custom.DefinitionofDone")).toBe("<ol><li>Alleen voor deze story</li></ol>");
  });

  it("a type without that field: no Definition of Done is written anywhere, and the answer says so", async () => {
    const r = await create(FIELDS);
    expect(r.paths.filter((p) => /done|dod/i.test(p))).toEqual([]);
    expect(r.val("System.Description")).not.toMatch(/Definition of Done|Integratietest geslaagd/);
    expect(r.out).toContain("no Definition of Done written: the type User Story has no field for it.");
    expect(r.out).toContain("dpek team set workItems.sectionFields");
  });

  it("team.yaml sectionFields names the field when it has another name", async () => {
    const r = await create(FIELDS, 'language: nl\nworkItems:\n  storyType: User Story\n  storyTemplate: nu-straks\n  sectionFields:\n    "Definition of Done": Custom.KlaarAls\n');
    expect(r.val("Custom.KlaarAls")).toBe("<ol><li>Integratietest geslaagd</li><li>Met de stakeholder gecommuniceerd dat het af is</li></ol>");
    expect(r.out).not.toContain("no Definition of Done written");
  });

  it("story refine: a Definition of Done goes into its field; without that field nothing is written for it, and the answer says so", async () => {
    const body = "## Definition of Done\n1. Integratietest geslaagd\n2. Gereviewd\n";
    // no field: never a write to an empty field name, never into the description
    const dir = repo();
    writeFileSync(join(dir, "dod.md"), body);
    const none = fakeAdo({ description: "<p>tekst</p>" });
    const f = fakeFetch(none.routes);
    const a = ctxFor(dir, f.fn);
    a.ctx.env.DPEK_STORY_BUILD_UP = "team";
    expect(await main(["story", "refine", "--id", "55", "--body-file", join(dir, "dod.md")], a.ctx, commands)).toBe(0);
    const sent = f.calls.filter((c) => c.method === "PATCH").flatMap((c) => (c.body as { path: string }[]).map((o) => o.path));
    expect(sent.filter((x) => x === "/fields/" || /done|description/i.test(x))).toEqual([]);
    expect(none.store.fields["System.Description"]).toBe("<p>tekst</p>");
    expect(a.lines.join("\n")).toContain("Definition of Done not written: the type has no field for it");
    // with the field: written there, and the check finds it
    const dir2 = repo();
    writeFileSync(join(dir2, "dod.md"), body);
    const ado = fakeAdo({ description: "<p>tekst</p>" });
    const fields: Route = { match: /wit\/workitemtypes\/User%20Story\/fields/, respond: () => ({ body: { value: [...FIELDS, "Custom.DefinitionofDone"].map((referenceName) => ({ referenceName })) } }) };
    const b = ctxFor(dir2, fakeFetch([fields, ...ado.routes]).fn);
    b.ctx.env.DPEK_STORY_BUILD_UP = "team";
    expect(await main(["story", "refine", "--id", "55", "--body-file", join(dir2, "dod.md")], b.ctx, commands)).toBe(0);
    expect(ado.store.fields["Custom.DefinitionofDone"]).toBe("<ol><li>Integratietest geslaagd</li><li>Gereviewd</li></ol>");
    const c = ctxFor(dir2, fakeFetch([fields, ...ado.routes]).fn);
    expect(await main(["story", "check", "--id", "55"], c.ctx, commands)).toBe(0);
    expect(c.lines.join("\n")).toContain("✓ Definition of Done in zijn eigen veld (2 regels)");
  });

  it("with the build-up off no Definition of Done is added", async () => {
    const dir = repo("language: nl\nworkItems:\n  storyType: User Story\n");
    const file = join(dir, "story.md");
    writeFileSync(file, "## Description\nAls dev wil ik x.\n");
    const f = fakeFetch([
      { match: /wit\/workitemtypes\/User%20Story\/fields/, respond: () => ({ body: { value: [...FIELDS, "Custom.DefinitionofDone"].map((referenceName) => ({ referenceName })) } }) },
      { method: "POST", match: /workitems\/\$User%20Story\?/, respond: () => ({ body: { id: 78 } }) },
    ]);
    const a = ctxFor(dir, f.fn);
    a.ctx.env.DPEK_STORY_BUILD_UP = "team";
    expect(await main(["story", "create", "--title", "Zonder", "--body-file", file], a.ctx, commands)).toBe(0);
    const ops = f.calls.find((c) => c.method === "POST")!.body as { path: string }[];
    expect(ops.map((o) => o.path).filter((p) => /done/i.test(p))).toEqual([]);
    expect(a.lines.join("\n")).not.toContain("Definition of Done");
  });
});

describe("after review", () => {
  it("one code span with <br> inside a cell is split into one code span per line; the shipped templates hold plain sentences", () => {
    expect(mdToHtml('| Nu | Straks |\n| --- | --- |\n| `url = "a"<br>ws = "b"` | `c` |')).toBe(mdTable([["Nu", "Straks"], ['<code>url = "a"</code><br><code>ws = "b"</code>', "<code>c</code>"]]));
    for (const lang of ["nl", "en"] as const) {
      const html = mdToHtml(shippedBuildUp(lang));
      // no code in the cells of the template: a cell is a plain sentence, a drawing only where it helps
      expect(html).not.toMatch(/<t[dh][^>]*>[^<]*(?:`|<code>)/);
      expect(html).toContain('<table border="1" cellpadding="6" style="border-collapse:collapse"><tr><th align="left" valign="top">');
      expect(html).not.toContain("<hr>");
    }
    // a | inside a cell, written \\|, keeps the table at two columns
    const data = checkStory(stored(GOOD.replace("Elk script noemt het adres zelf.", "Eén rij per klant: `klant_id \\| naam`")), "nl", STORY_LIMITS).join("\n");
    expect(data).toContain("✓ de tabel Nu | Straks heeft twee kolommen");
    const wide = checkStory(stored(GOOD.replace("Elk script noemt het adres zelf.", "Eén rij per klant: `klant_id | naam`")), "nl", STORY_LIMITS).join("\n");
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
    const urgent = GOOD.replace("een nieuwe omgeving één wijziging is.", "een nieuwe omgeving één wijziging is. (in oktober: 3 dagen geen data)").replace("Elk script noemt het adres zelf.", "Het ververst zo: `elke 2 uur ─▶ refresh`");
    expect(checkStory(stored(urgent), "nl", STORY_LIMITS).join("\n")).toContain("✓ geen punten, uren of dagen in de beschrijving");
    const sized = GOOD.replace("in 2 repositories", "in 2 repositories · 5 dagen");
    expect(checkStory(stored(sized), "nl", STORY_LIMITS).join("\n")).toContain('✗ "5 dagen" in de beschrijving');
    const guessed = GOOD.replace("**Verwijzingen**", "Geschat op 3 dagen.\n\n**Verwijzingen**");
    expect(checkStory(stored(guessed), "nl", STORY_LIMITS).join("\n")).toContain('✗ "3 dagen" in de beschrijving');
    const points = GOOD.replace("14 scripts", "14 scripts, 8 punten");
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
    const table = mdToHtml("| Nu | Straks |\n| --- | --- |\n| `a` | `b` |");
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
