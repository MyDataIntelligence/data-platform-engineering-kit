import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lintSkills } from "../src/tools/lintSkills.js";
import { commands, main } from "../src/router.js";
import { mdToHtml } from "../src/lib/story.js";
import { STORY_LIMITS } from "../src/lib/storyBuildUp.js";
import { checkStory } from "../src/lib/storyCheck.js";
import { agentLookups, blocksOf, budgetOf, classify, dependsOnOpen, foundOf, kindOfPath, openOf, openQuestions, searchTermOf, summaryLine, verdictLine, type Found } from "../src/lib/refineFacts.js";
import type { Related } from "../src/lib/storyRelated.js";
import { ctxFor as helperCtx, fakeFetch, makeRepo, write, type Route } from "./helpers.js";

const ctxFor = (...a: Parameters<typeof helperCtx>) => {
  const r = helperCtx(...a);
  delete r.ctx.env.DPEK_STORY_BUILD_UP;
  return r;
};

const ORG = "https://dev.azure.com/ferron-org";
const story = (title: string, md: string, criteria = "") => ({ title, description: mdToHtml(md), criteria: mdToHtml(criteria) });
const none: Found = { repos: [], kinds: [] };

describe("refine met vragen: the class of a story (round 0)", () => {
  it("names one class A-E per story, with the words that decided it", () => {
    expect(classify(story("Fabric-adres op één plek", "Als CDP developer wil ik dat elk script het adres uit één config haalt, zodat een nieuwe omgeving één wijziging is.\n\n`url = \"x\"`"))).toEqual({ class: "A", why: 'names "één plek"' });
    expect(classify(story("Klant ontdubbelen", "Als analist wil ik elke klant één keer in silver.klant, zodat de omzet klopt."), 1).class).toBe("B");
    expect(classify(story("Klant ontdubbelen", "Als analist wil ik elke klant één keer in de tabel, zodat de omzet klopt.")).why).toBe('names "tabel"');
    expect(classify(story("Nachtrun later", "Als beheerder wil ik dat de load draait na de export om 02:00, zodat alles klaar is.")).class).toBe("C");
    expect(classify(story("Omzet per regio", "Als manager wil ik in het rapport de omzet per regio zien, zodat ik kan sturen.")).class).toBe("D");
    expect(classify(story("Onderzoek: kan Fabric dit?", "Dit willen we weten")).class).toBe("E");
    expect(classify(story("Iets beter maken", "Als gebruiker wil ik dat het beter werkt.")).class).toBe("E");
  });

  it("a table story stays B when its zodat names a report or a dashboard, or it names a run time", () => {
    const dedup = story("Dubbele klanten uit silver.klant", "Als analist wil ik dat silver.klant één rij per klant heeft, zodat rapporten niet dubbel tellen.\n\nNu: 412 klant_id's staan dubbel, append vanuit bronze.");
    expect(classify(dedup, 1)).toEqual({ class: "B", why: "names 1 table(s)" });
    expect(classify(dedup)).toEqual({ class: "B", why: 'names "silver"' });
    expect(classify(story("Ontdubbelen silver klant", "Als analist wil ik elke klant één keer, zodat het dashboard klopt.")).class).toBe("B");
    expect(classify(story("Klant ontdubbelen", "Als analist wil ik elke klant één keer in silver; de load draait na de bronze load om 06:00, zodat alles klopt.")).class).toBe("B");
    // the title names the object: a report or a schedule there still decides
    expect(classify(story("Rapport omzet toont gold.omzet", "Als manager wil ik de omzet per regio, zodat ik kan sturen."), 1).class).toBe("D");
    expect(classify(story("Schedule van de silver load naar 06:00", "Als beheerder wil ik dat het eerder klaar is, zodat de ochtend klopt."), 1).class).toBe("C");
  });

  it("does not read the shipped criterion 'Tests groen en één nachtrun' as a schedule or a table", () => {
    const s = story("Fabric-adres op één plek", "Als CDP developer wil ik één config, zodat een nieuwe omgeving één wijziging is.", "- [ ] Tests groen en één nachtrun in de testomgeving");
    expect(classify(s).class).toBe("A");
  });
});

describe("refine met vragen: the blocks of the build-up", () => {
  const GOOD = `Als CDP developer wil ik één config voor het Fabric-adres, zodat een nieuwe omgeving één wijziging is.

| Nu · 1 van 23 plekken | Straks · schets, mag anders |
| --- | --- |
| \`url = "x"\` | \`url = cfg.url\` |

**Omvang:** 23 plekken · 2 soorten (scripts 14, notebooks 9) · open: niets groots

---

**Waar:** cdp-platform (scripts 14) · zoek op \`fabric_url\``;
  const AANPAK = mdToHtml("## Aanpak\n\n1. Eén functie `load_config()` in cdp-platform.\n2. Elke plek gebruikt die.\n\nBuiten scope: de pipelines");

  it("a complete story is known everywhere: no questions, and the line says so", () => {
    const s = { ...story("Fabric-adres", GOOD, "- [ ] Een nieuwe omgeving is één wijziging\n- [ ] Tests groen"), comments: [AANPAK] };
    const blocks = blocksOf(s, none, []);
    expect(blocks.filter((b) => b.state !== "known")).toEqual([]);
    expect(blocks.find((b) => b.block === "role")).toEqual({ block: "role", state: "known", source: "story text", value: "CDP developer" });
    const budget = budgetOf("A", blocks, none, [], "nl");
    expect(budget.max).toBe(0);
    expect(budget.rounds.every((r) => !r.ask)).toBe(true);
    expect(summaryLine(none, [], budget, "nl")).toBe("Gevonden: niets te tellen. Alles wat het team straks wil weten staat er al: geen vragen.");
  });

  it("a thin story: open where nothing says it, a guess where the search or a vague zodat says it", () => {
    const s = { ...story("Adres", "Als gebruiker wil ik één adres, zodat het beter is."), comments: [] };
    const found: Found = { term: "fabric_url", places: 23, repos: [{ name: "cdp-platform", files: 16 }, { name: "cdp-notebooks", files: 7 }], kinds: [{ kind: "scripts", files: 14 }, { kind: "notebooks", files: 7 }, { kind: "yaml", files: 2 }] };
    const by = Object.fromEntries(blocksOf(s, found, []).map((b) => [b.block, `${b.state} (${b.source})`]));
    expect(by).toEqual({
      size: "guess (search code)",
      where: "guess (search code)",
      role: "guess (story text (generic role))",
      why: "guess (story text (vague))",
      table: "open (no table)",
      approach: "open (no Aanpak comment)",
      scope: "open (more than one repository, kind or story found)",
      criteria: "open (criteria field empty)",
      together: "known (story related: none)",
    });
    const budget = budgetOf("A", blocksOf(s, found, []), found, [], "nl");
    expect(budget.max).toBe(6);
    expect(budget.rounds.map((r) => `${r.round}${r.ask ? "+" : "-"}`)).toEqual(["1+", "2+", "3+", "4+", "5+", "6+"]);
    expect(budget.rounds[5].why).toBe("groot");
    expect(summaryLine(found, [], budget, "nl")).toBe("Gevonden: 23 plekken, 3 soorten, 2 repos. Ik vraag alleen wat het team straks wil weten en ik niet kon vinden: hooguit 6 vragen.");
  });

  it("budget: a small story 3, research or vague 5; an overlap without an order triggers round 6", () => {
    const s = { ...story("Adres", "Als gebruiker wil ik één adres."), comments: [] };
    const small: Found = { term: "x", places: 2, repos: [{ name: "a", files: 2 }], kinds: [{ kind: "scripts", files: 2 }] };
    expect(budgetOf("A", blocksOf(s, small, []), small, [], "nl").max).toBe(3);
    expect(budgetOf("E", blocksOf(s, none, []), none, [], "en")).toMatchObject({ max: 5, why: "research or vague: at most 5" });
    const research = budgetOf("E", blocksOf(s, none, []), none, [], "nl");
    expect(research.rounds.filter((r) => r.ask).map((r) => r.round)).toEqual([1, 2, 3]);
    const rel: Related[] = [{ id: 482, title: "Ander", state: "Define", url: "", shared: [{ kind: "file", value: "a.py" }], research: false, score: 3 }];
    const withRel = budgetOf("A", blocksOf(s, small, rel), small, rel, "nl");
    expect(withRel.max).toBe(6);
    expect(withRel.rounds[5]).toMatchObject({ ask: true, why: "overlap zonder volgorde" });
    expect(summaryLine(small, rel, withRel, "nl")).toContain("1 story die overlapt");
  });
});

describe("refine met vragen: the search, the open questions and the end", () => {
  it("the search term comes from 'zoek op' under Waar, else a code span or table; the kinds from the paths", () => {
    expect(searchTermOf(mdToHtml("**Waar:** a · zoek op `api.fabric.microsoft.com`"))).toBe("api.fabric.microsoft.com");
    expect(searchTermOf(mdToHtml("Leest silver.klant"))).toBe("silver.klant");
    expect(searchTermOf(mdToHtml("Niets"))).toBeUndefined();
    expect(["x/Laad.Notebook/notebook-content.py", "a.ipynb", "p/Run.DataPipeline/pipeline-content.json", "ci.yml", "s.py", "m.sql"].map(kindOfPath)).toEqual(["notebooks", "notebooks", "pipelines", "yaml", "scripts", "sql"]);
    const f = foundOf("t", [{ repository: "a", path: "/s.py", matches: 3 }, { repository: "b", path: "/n.ipynb", matches: 1 }], 2);
    expect(f).toEqual({ term: "t", places: 4, repos: [{ name: "a", files: 1 }, { name: "b", files: 1 }], kinds: [{ kind: "notebooks", files: 1 }, { kind: "scripts", files: 1 }] });
  });

  it("open questions, the verdict and a criterion that depends on one", () => {
    const text = "Open vraag: welke pipelines lezen de config nog (vraag: data engineer)\nStraks: Open vraag: grain van silver.klant";
    expect(openQuestions(text)).toEqual(["welke pipelines lezen de config nog (vraag: data engineer)", "grain van silver.klant"]);
    expect(verdictLine(1, "nl")).toBe("Open vragen: 1 · klaar om te schatten");
    expect(verdictLine(2, "nl")).toBe("Open vragen: 2 · nog niet te schatten");
    expect(verdictLine(2, "en")).toBe("Open questions: 2 · not ready to size yet");
    expect(dependsOnOpen(["Alle pipelines lezen de config", "Tests groen"], ["welke pipelines lezen de config nog"])).toEqual([{ criterion: 1, question: 1 }]);
    // the marker this change asks for is no question of its own; a label without a colon is no question either
    expect(openQuestions("Alle pipelines lezen de config (na open vraag)\nOpen vraag: x")).toEqual(["x"]);
    expect(openQuestions("Alle pipelines (after open question 1)\nOpen question: y")).toEqual(["y"]);
    expect(dependsOnOpen(["Alle pipelines lezen de config (na open vraag 1)"], ["welke pipelines lezen de config nog"])).toEqual([]);
    // the read-back names it as information, never as a refusal
    const html = mdToHtml("Als dev wil ik x, zodat y.\n\nOpen vraag: welke pipelines lezen de config nog");
    const lines = checkStory({ id: 1, url: "u", description: html, criteria: mdToHtml("- [ ] Alle pipelines lezen de config\n- [ ] Tests groen"), comments: [], attachments: [] }, "nl", STORY_LIMITS);
    expect(lines).toContain('  i criterium 1 lijkt af te hangen van open vraag 1: zet er "(na open vraag)" achter als dat zo is');
  });

  it("counts the open questions of the shipped vague format: the Straks cell, and never fewer than the Omvang line says", () => {
    const vague = mdToHtml(`Als analist wil ik één bron, zodat Open vraag: waarom gaat het nu mis?

| Nu | Straks |
| --- | --- |
| twee bronnen | Open vraag: welke bron is leidend? |

**Omvang:** nog niet te schatten: 3 open vragen · voorstel: eerst een onderzoek van hooguit 2 dagen`);
    const o = openOf(vague);
    expect(o.questions).toEqual(["waarom gaat het nu mis?", "welke bron is leidend?"]);
    expect(o.count).toBe(3);
    expect(verdictLine(o.count, "nl")).toBe("Open vragen: 3 · nog niet te schatten");
    // "3 open vragen" and "2 dagen" are no size
    const size = blocksOf({ title: "x", description: vague, criteria: "", comments: [] }, none, []).find((b) => b.block === "size");
    expect(size).toMatchObject({ block: "size", state: "open" });
    expect(checkStory({ id: 1, url: "u", description: vague, criteria: "", comments: [], attachments: [] }, "nl", STORY_LIMITS)).toContain("  i nog niet klaar om te schatten: 3 open vragen (stel eerst een onderzoek voor)");
  });

  it("round 1 without a search asks where it is; research keeps its 3 questions inside the budget of 5", () => {
    const s = { ...story("Datakwaliteit klantdata verbeteren", "De klantdata moet beter."), comments: [] };
    const b = budgetOf("E", blocksOf(s, none, []), none, [], "nl");
    expect(b.rounds[0]).toMatchObject({ round: 1, ask: true, most: 1, why: "niets gezocht of gevonden: vraag waar het zit" });
    const s2 = { ...story("Iets beter", "Als gebruiker wil ik dat het beter werkt, zodat het beter is."), comments: [] };
    const r = budgetOf("E", blocksOf(s2, none, []), none, [], "nl");
    expect(r.max).toBe(5);
    const asked = r.rounds.filter((x) => x.ask).reduce((n, x) => n + (x.most ?? 0), 0);
    expect(asked).toBeLessThanOrEqual(r.max);
    expect(r.rounds[1]).toMatchObject({ round: 2, ask: true, most: 1 });
    expect(r.rounds[2]).toMatchObject({ round: 3, ask: true, most: 3 });
  });

  it("names the lookups the agent does itself, with real dpek commands, per class", () => {
    expect(agentLookups("B", ["silver.klant"], []).map((l) => l.command)).toEqual([
      "dpek dbt lineage klant --json",
      "dpek fabric lakehouse columns --workspace <W> --lakehouse <L> --table silver.klant",
      'dpek fabric sql --workspace <W> --item <lakehouse> --query "select top 1 * from silver.klant"',
      'dpek fabric sql --workspace <W> --item <lakehouse> --query "select count(*) n from (select <key> from silver.klant group by <key> having count(*) > 1) d"',
      'dpek fabric sql --workspace <W> --item <lakehouse> --query "select top 5 <key>, count(*) n from silver.klant group by <key> having count(*) > 1 order by n desc"',
      "dpek refine context --id <n>",
    ]);
    // T-SQL for the SQL endpoint, never LIMIT (the Livy route turns TOP into LIMIT itself)
    expect(agentLookups("B", ["silver.klant"], []).every((l) => !/\blimit\b/i.test(l.command))).toBe(true);
    expect(agentLookups("C", [], ["a.py"]).map((l) => l.name)).toEqual(["pipelines", "fabric jobs", "learn item a.py", "refine context"]);
    expect(agentLookups("A", [], []).every((l) => l.state === "agent")).toBe(true);
  });
});

describe("dpek story refine-facts", () => {
  function repo() {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\nworkItems:\n  storyType: User Story\n  storyTemplate: nu-straks\n");
    return dir;
  }
  const fields = {
    "System.Id": 55,
    "System.WorkItemType": "User Story",
    "System.State": "Refine",
    "System.Title": "Fabric-adres op één plek",
    "System.TeamProject": "test-project",
    "System.AreaPath": "test-project\\Team",
    "System.CreatedBy": { id: "sanne-id", displayName: "Sanne", uniqueName: "sanne@example.test" },
    "System.Description": mdToHtml("Als gebruiker wil ik één config.\n\n**Waar:** zoek op `fabric_url`\n\nOpen vraag: welke pipelines lezen de config"),
  };
  const base = (search: Route): Route[] => [
    { match: /connectionData/, respond: () => ({ body: { authenticatedUser: { id: "me-id", properties: { Account: { $value: "me@example.test" } } } } }) },
    { match: /wit\/workItems\/55\/comments\?/i, respond: () => ({ body: { comments: [] } }) },
    { match: /wit\/workitems\/55\?/i, respond: () => ({ body: { id: 55, fields, relations: [] } }) },
    { match: /wit\/workitemtypes\/User%20Story\/states/, respond: () => ({ body: { value: [{ name: "Refine", category: "Proposed" }, { name: "Closed", category: "Completed" }] } }) },
    { method: "POST", match: /wit\/wiql/, respond: () => ({ body: { workItems: [{ id: 482 }] } }) },
    { method: "POST", match: /wit\/workitemsbatch/, respond: () => ({ body: { value: [{ id: 482, fields: { "System.Id": 482, "System.Title": "Fabric-adres in pipelines", "System.State": "Refine", "System.Description": "<p>zoek op <code>fabric_url</code></p>" } }] } }) },
    search,
  ];
  const hits: Route = {
    method: "POST",
    match: /codesearchresults/,
    respond: () => ({ body: { count: 3, results: [{ repository: { name: "cdp-platform" }, path: "/scripts/a.py", matches: { content: [1, 2] } }, { repository: { name: "cdp-platform" }, path: "/ci.yml", matches: { content: [1] } }, { repository: { name: "cdp-notebooks" }, path: "/Laad.Notebook/notebook-content.py", matches: { content: [1] } }] } }),
  };

  it("gives round 0 as JSON in one call: class, blocks, what the search found, related stories, budget, lookups; writes nothing", async () => {
    const f = fakeFetch(base(hits));
    const a = ctxFor(repo(), f.fn);
    expect(await main(["story", "refine-facts", "--id", "55", "--json"], a.ctx, commands)).toBe(0);
    const j = JSON.parse(a.lines.join("\n"));
    expect(j).toMatchObject({ id: 55, class: "A", language: "nl", buildUp: true, author: { name: "Sanne", mine: false } });
    expect(j.found).toEqual({ term: "fabric_url", places: 4, repos: [{ name: "cdp-platform", files: 2 }, { name: "cdp-notebooks", files: 1 }], kinds: [{ kind: "notebooks", files: 1 }, { kind: "scripts", files: 1 }, { kind: "yaml", files: 1 }] });
    expect(j.related.map((r: { id: number }) => r.id)).toEqual([482]);
    expect(j.openQuestions).toEqual(["welke pipelines lezen de config"]);
    expect(j.verdict).toBe("Open vragen: 1 · klaar om te schatten");
    expect(j.summary).toBe("Gevonden: 4 plekken, 3 soorten, 2 repos, 1 story die overlapt. Ik vraag alleen wat het team straks wil weten en ik niet kon vinden: hooguit 6 vragen.");
    expect(j.blocks.find((b: { block: string }) => b.block === "where")).toEqual({ block: "where", state: "known", source: "story text", value: "zoek op fabric_url" });
    expect(j.lookups.filter((l: { state: string }) => l.state !== "agent").map((l: { name: string; state: string }) => `${l.name}:${l.state}`)).toEqual(["story show:ok", "story check:ok", "story related:ok", "search code:ok", "team:ok"]);
    expect(f.calls.filter((c) => c.method === "PATCH" || (c.method === "POST" && !/wiql|workitemsbatch|codesearchresults/.test(c.url)))).toEqual([]);
  });

  it("a lookup that fails is named with why, and the rest still answers", async () => {
    const f = fakeFetch(base({ method: "POST", match: /codesearchresults/, respond: () => ({ status: 404, body: { message: "Code search is not installed" } }) }));
    const a = ctxFor(repo(), f.fn);
    expect(await main(["story", "refine-facts", "--id", "55"], a.ctx, commands)).toBe(0);
    const out = a.lines.join("\n");
    expect(out).toContain("AB#55 Fabric-adres op één plek: round 0 of a refine with questions (read only)");
    expect(out).toMatch(/failed {2}dpek search code --text "fabric_url" --all-repos {3}\(.+\)/);
    expect(out).toContain("someone else's story: Sanne");
    expect(out).toContain("Open vragen: 1 · klaar om te schatten");
  });

  it("story check ends with the verdict", async () => {
    const a = ctxFor(repo(), fakeFetch(base(hits)).fn);
    expect(await main(["story", "check", "--id", "55"], a.ctx, commands)).toBe(0);
    expect(a.lines.join("\n").split("\n").pop()).toBe("Open vragen: 1 · klaar om te schatten");
  });

  it("refuses a flag it does not use", async () => {
    const a = ctxFor(repo(), fakeFetch([]).fn);
    expect(await main(["story", "refine-facts", "--id", "55", "--title", "x"], a.ctx, commands)).not.toBe(0);
    expect(a.errs.join("\n")).toContain("dpek story refine-facts does not use --title");
  });
});
void ORG;

describe("refine met vragen: the skill text", () => {
  const skills = join(__dirname, "..", "..", "skills");
  const ref = readFileSync(join(skills, "story", "references", "vragen.md"), "utf8");
  it("is linked from the story skill in one line, and the pack still passes the lint", () => {
    expect(readFileSync(join(skills, "story", "SKILL.md"), "utf8")).toContain("[vragen](references/vragen.md)");
    expect(lintSkills(skills)).toEqual([]);
  });
  it("holds round 0, the six rounds in order, the exit and the end; questions for the team, never against the user", () => {
    expect(ref).toContain("dpek story refine-facts --id 123 --json");
    const at = ["1. Klopt dit", "2. Waarom", "3. Techniek", "4. Wat hoort erbij", "5. Bewijs", "6. Grootte en volgorde"].map((r) => ref.indexOf(r));
    expect(at.every((x) => x > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const s of ["Weet ik nog niet", "Het team gaat vragen", "Toepassen | Eerst aanpassen | Niet", "(na open vraag)", "Overgeslagen (geen aanleiding)", "Niet gevraagd (budget op)", "<n> dingen weten we nog niet", "Dit moet je eerst navragen bij <naam>", "Het team gaat vragen waar dit zit", "round 2 at most 1"]) expect(ref).toContain(s);
    expect(ref).not.toContain("Twee dingen weten we nog niet");
    expect(ref).not.toMatch(/zwakste aanname|advocaat van de duivel/i);
    expect(ref).toMatch(/no devil's\s+advocate, no counter-question/);
  });
});
