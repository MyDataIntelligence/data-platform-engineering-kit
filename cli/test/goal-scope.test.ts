import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { requestKind, smallRequest } from "../src/lib/goalSuggest.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp } from "./helpers.js";

const o = { branch: "feature/77-load", integration: { what: "integration", command: "dpek pipeline run --name full --branch feature/77-load" } };
const commit = 'dpek commit --type <type> --subject "<what changed>"';

describe("an action word in the request is not enough to recommend a write", () => {
  it.each([
    "nog geen integratietest starten aub. Mijn vraag is of de structuur klopt",
    "eerst ff overleggen, kun je dit oppakken?",
    "ja nee ff nadenken of dit slim is", "lees even de handleiding", "wacht ff tot ik klaar ben",
    "eerst ff checken of dit mag", "kun je even in de documentatie kijken of het klopt?",
    "waar kan ik dat even controleren", "die regel ook ff? wat moest ik invullen?",
    "moeten we dit niet gewoon doen op de brondata?",
    "niet uitvoeren, eerst bespreken", "don't push yet, explain the fix first",
    "ja even overleggen hoe de monitoring moet werken",
    "kun je even de code bekijken en uitleggen wat er nu gebeurt?",
    "ja en is het mogelijk om selectief te committen?",
    "moet je die pipeline ook starten?", "hoe maak ik een PR?",
    "laat eerst de tekst zien voordat je gaat pushen",
    "open de PR", "kun je de pr openen?", "en nu?", "status", "ik zie de PR niet?",
  ])("read or discuss %s", (text) => {
    expect(requestKind(text, o)).toMatchObject({ kind: "question", line: expect.stringMatching(/^question:/) });
    expect(smallRequest(text, o)).toBeUndefined();
  });

  it.each([
    "kan je ff een nieuwe branch aanmaken?", "wil even alle lessen aanpassen",
    "kun je ff screenshots voor de wiki maken?", "ik wil ff een nieuwe chat",
    "ik wil ff de tests uitzetten", "even de titel in deze PR bijwerken",
    "zet ff de variabele om en doe daarna ook de deployment", "we moeten ff het issue onderzoeken",
    "de instructie in de les is: fix even de typo in de README",
    "even niets aanpassen aub", "tijdelijk even die tabel verwijderen",
    "kan je even de README in zijn geheel herschrijven?", "ja ook ff README van die repo bijwerken",
    "geen commit of push", "niet pushen", "geen PR aanmaken", "never run the pipeline",
    "alleen de wiki aanpassen, geen CI, PR, story, commit of push.",
    "ik bedoel niet de hele integratietest starten, alleen een CD-run",
    "commit de wijziging in module A, de rest niet", "commit en push alleen dit bestand",
    'Het voorbeeld in de wiki is "start de pipeline".', "`commit en push` staat in de uitleg",
    "na deployment start de pipeline dagelijks", "Voor de les kies je je branch en push je de code",
    "De laatste commit moet van de juiste repo komen", "ja en als ik nu alles commit",
    "workshop uitleg bij de keuzes compile, run, test en build",
    "we controleren straks de git commit log", "PR maken na goedkeuring",
    "push beide branches", "maak een PR van main naar staging", "maak een draft PR",
    "commit en push, controleer daarna CI en stuur links", "daarna de PR maken of eerst testen?",
    "do not create a PR", "Geen PR. Doe gewoon de wiki.", "don't start the tests",
  ])("no guessed command or default end-to-end proposal for %s", (text) => {
    expect(smallRequest(text, o)).toBeUndefined();
    const k = requestKind(text, o);
    expect(["question", "task"]).toContain(k.kind);
    expect(k.line).toMatch(/^(scope|question):/);
    expect(k.line).not.toMatch(/dpek (?:commit|pipeline run|pr create)/);
  });

  it.each([
    ["comit en push", [commit + " --push"]],
    ["doe maar commpit en push", [commit + " --push"]],
    ["push ff branch", ["dpek commit --push"]],
    ["maak ook even een pull request aan", ["dpek pr create"]],
    ["ja commit en push aub", [commit + " --push"]],
    ["committen, maar niet pushen", [commit]],
    ["commit en push, geen PR", [commit + " --push"]],
    ["commit but do not push", [commit]],
    ["please commit and push without a PR", [commit + " --push"]],
    ["kun je alvast een PR maken?", ["dpek pr create"]],
    ["werk de PR bij", ["dpek pr update"]],
    ["update the pull request", ["dpek pr update"]],
    ["commit en maak pr.", [commit, "dpek pr create"]],
    ["push en draai de tests", ["dpek commit --push", "dpek test changed --run"]],
    ["kun je de pipeline starten?", [o.integration.command]],
  ] as const)("keeps the explicit steps of %s", (text, steps) => {
    expect(requestKind(text, o).steps).toEqual(steps);
  });

  it.each([
    ["de algemene PR beschrijving kort, uitleg als reactie", "comment"],
    ["alleen een cd run", "criteria plan"],
    ["pas even alle lessen aan in de workshop", "workshop check --series"],
    ["ik wil ff een nieuwe chat", "chat list --here"],
    ["en de rest van de pagina's?", "question:"],
    ["alleen lokaal wijzigen, niet pushen", "local"],
  ])("offers a scoped next step for %s", (text, hint) => {
    const k = requestKind(text, o);
    expect(k.steps).toBeUndefined();
    expect(k.line).toContain(hint);
  });

  it.each(["ja", "doe maar", "ja doe maar.", "akkoord", "prima", "oke", "yes", "go ahead"])("binds %s to the last proposal without guessing new work", text => {
    const k = requestKind(text, o);
    expect(k.steps).toBeUndefined();
    expect(k.line).toMatch(/^confirmation: .*last .*proposal.*limits/i);
    expect(k.line).not.toContain("dpek ");
  });

  it.each([
    ["waarom heb je geen PR's aangemaakt dan?", "status --delivery"],
    ["ik zie de PR niet?", "status --delivery"],
    ["open de pr", "status --delivery"],
    ["en de rest van de lessen?", "workshop check --series"],
    ["en de andere vragen?", "chat requests"],
    ["oke en mijn andere opmerking?", "chat requests"],
    ["ik zie het gesprek niet?", "chat list --here"],
    ["how can I find the previous chat?", "chat list --here"],
  ])("gives a read-only way to check a follow-up: %s", (text, hint) => {
    const k = requestKind(text, o);
    expect(k.kind).toBe("question");
    expect(k.line).toContain(hint);
    expect(k.line).not.toMatch(/dpek (?:commit|pipeline run|pr create|chat start|handoff|chat send)/);
    expect(k.steps).toBeUndefined();
  });

  it("separates a transfer note from an explicit request to start a new chat", () => {
    const line = requestKind("start een nieuw gesprek om dit af te maken", o).line;
    expect(line).toContain("dpek chat start");
    expect(line).toContain("dpek handoff --new-chat");
    expect(requestKind("hoe start ik een nieuwe chat?", o).line).not.toContain("dpek chat start");
    expect(requestKind("geen nieuwe chat starten", o).line).not.toContain("dpek chat start");
  });

  it.each([
    ["houd het bij minimale changes en update de wiki", "impact --scope"],
    ["zo klein mogelijk, graag dezelfde scripts gebruiken", "impact --scope"],
    ["gebruik bestaande scripts voor de nieuwe controle", "impact --scope"],
    ["hergebruik zoveel mogelijk", "impact --scope"],
    ["kan deze code kleiner?", "impact --scope"],
    ["waarom drie nieuwe bestanden?", "impact --scope"],
    ["README.md mag niet aangepast worden", "impact --scope"],
    ["de handleiding moet niet bijgewerkt worden", "impact --scope"],
    ["reuse existing code and leave documentation alone", "impact --scope"],
    ["use a minimal change to the validator", "impact --scope"],
    ["bewijsteller is verouderd, 1/5 acceptance criteria proven", "status --delivery"],
    ["toon de acceptatiecriteria met bewijs per PR", "criteria plan"],
    ["hoe kunnen we de acc criteria echt testen?", "criteria plan"],
    ["alleen in een reactie op de story", "story comment"],
    ["zet dit voorstel in de comments", "comment"],
    ["ik bedoel inline bij de bestanden", "comment"],
    ["top. is de rest klaar?", "chat requests"],
  ])("turns a short correction into a specific check: %s", (text, hint) => {
    const k = requestKind(text, o);
    expect(k.steps).toBeUndefined();
    expect(k.line).toContain(hint);
    expect(k.line).not.toMatch(/dpek (?:commit|pipeline run|pr create)/);
  });

  it.each([
    "nog niet wijzigen maar overleggen", "nog niet aanpassen, alleen bespreken",
    "heb je de hele suite gestart? dat hoeft niet", "vier nieuwe bestanden??/",
    "prima. is de rest af?", "hoe is het met de andere vragen?",
    "wwat is het resultaat>", "hhoe ver ben je", "huh waarom staat er al een commit",
    "ok, hoe zit het met die andere opmerkingen", "hè, wat bedoel je hiermee?",
    "ik wil dat eerst snappen... hoe werkt de teller",
  ])("still recognises a question surrounded by feedback: %s", text => {
    expect(requestKind(text, o).kind).toBe("question");
  });

  it.each(["minimaal 20 records", "de minimale versie is 3", "maak een tabel met 3 nieuwe velden", "change the minimum price"])("never treats a quantity as a source file preference: %s", text => {
    expect(requestKind(text, o).line ?? "").not.toContain("impact --scope");
  });

  it.each(["toon de afbeelding inline", "gebruik de bestanden bij de les", "er zit een fout in de bestaande code", "waarom is de PR niet bijgewerkt?", "wiki niet bijwerken"])("avoids a misplaced code or comment check for %s", text => {
    const line = requestKind(text, o).line ?? "";
    expect(line).not.toContain("impact --scope");
    expect(line).not.toContain("story comment");
    if (text.includes("PR")) expect(line).toContain("status --delivery");
  });

  it("uses the merge condition for a watch that explicitly asks for it", () => {
    expect(requestKind("monitor ff tot erin.", o).line).toContain("--until merged");
    expect(requestKind("watch until merged", o).line).toContain("--until merged");
    expect(requestKind("wacht tot de PR erin zit", o).line).toContain("--until merged");
    expect(requestKind("hou de PRs in de gaten tot de merge", o).line).toContain("--until merged");
    expect(requestKind("wacht tot de test erin zit", o).line ?? "").not.toContain("--until merged");
    expect(requestKind("volg de PR tot de build groen is", o).line ?? "").not.toContain("--until merged");
    expect(requestKind("niet monitoren tot de PR gemerged is", o).line).not.toContain("--until merged");
  });

  it("keeps an explicit restriction in plain and JSON advice, even on a branch with default goals", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    const args = ["goal", "suggest", "--text", "Direct alleen wiki. Geen CI, PR, story, commit of push."];
    expect(await main(args, ctx, commands)).toBe(0);
    expect(lines[0]).toMatch(/^scope:/);
    expect(await main([...args, "--json"], ctx, commands)).toBe(0);
    expect(JSON.parse(lines[1])).toMatchObject({ kind: "task", line: lines[0] });
  });

  it.each([
    ["Hoe werkt dit?", "question", "question:"],
    ["commit en push", "task", "dpek repos local"],
    ["Help met https://dev.azure.com/ferron-test/test-project/_git/test-repo/pullrequest/5", "task", "dpek pr explain"],
    ["Werk alleen de wiki bij", "task", "dpek wiki"],
  ])("can route an explicit request outside a clone without assuming a branch: %s", async (text, kind, hint) => {
    const { ctx, lines } = ctxFor(tmp(), fakeFetch([]).fn);
    const args = ["goal", "suggest", "--text", text];
    expect(await main([...args, "--json"], ctx, commands)).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ kind, story: null, target: null, branch: null, line: expect.stringContaining(hint) });
    expect(await main(args, ctx, commands)).toBe(0);
    expect(lines[1]).toBe(JSON.parse(lines[0]).line);
    expect(lines[1]).not.toMatch(/dpek (?:commit|pipeline run|pr create)/);
  });

  it.each(["fix het verslag... hoe ver ben je", "huh waarom is de test rood, los het op", "wwijzig de titel", "wat is er mis, kun je de fout herstellen?"])("a question prefix does not erase the task in %s", text => {
    expect(requestKind(text, o).kind).not.toBe("question");
  });

  it("can discuss a question before the first commit and never recommends writes in that checkout", async () => {
    const dir = tmp();
    sh(dir, ["init", "-b", "main"]);
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    for (const text of ["hoe werkt dit?", "commit en push"]) {
      expect(await main(["goal", "suggest", "--text", text, "--json"], ctx, commands)).toBe(0);
    }
    expect(JSON.parse(lines[0])).toMatchObject({ kind: "question", branch: null, target: null });
    expect(JSON.parse(lines[1])).toMatchObject({ kind: "task", branch: null, target: null, line: expect.stringMatching(/^scope: .*commit/i) });
    expect(lines[1]).not.toMatch(/dpek (?:commit|pipeline run|pr create)/);
  });
});

describe("daily follow-ups keep the requested scope", () => {
  it.each([
    ["welke pipeline heb je gerund?", "dpek pipeline verify"],
    ["welke stap is overgeslagen?", "dpek pipeline verify"],
    ["is dit écht getest?", "dpek pipeline verify"],
    ["which build ran for this commit?", "dpek pipeline verify"],
    ["waarom lokaal wel, 403 in de pipeline?", "dpek pipeline permissions"],
    ["wat moet ik na de merge nog controleren?", "dpek pr show --pr <id> --after-merge"],
    ["who needs to act on this PR?", "dpek status --delivery"],
    ["wie is aan zet?", "dpek status --delivery"],
    ["welke YAML gaat stuk als ik dit verwijder?", "dpek impact --references"],
    ["zijn alle andere lessen zoals les 03?", "--like"],
    ["wat vul ik hier in?", "one field"],
    ["hoeveel procent is $10?", "dpek budget convert 10"],
    ["what percentage is $2.50?", "dpek budget convert 2.50"],
  ])("read-only advice for %s", (text, hint) => {
    const k = requestKind(text, o);
    expect(k.kind).toBe("question");
    expect(k.line).toContain(hint);
    expect(k.steps).toBeUndefined();
    expect(k.line).not.toMatch(/dpek (?:budget (?:monthly|set)|pipeline run|pr create|commit)/);
  });

  it.each([
    ["geen nieuwe bestanden", "--no-new"],
    ["laat de documentatie met rust", "--no-docs"],
    ["maak alle pagina's net zoals les 03", "--like"],
    ["tijdelijk testen en daarna terugzetten", "restore"],
  ])("suggests the narrower check for %s", (text, hint) => {
    const k = requestKind(text, o);
    expect(k.kind).toBe("task");
    expect(k.line).toContain(hint);
    expect(k.steps).toBeUndefined();
  });

  it.each([
    ["maandbudget $120", "dpek budget monthly 120"],
    ["$2,50 voor deze chat", "dpek budget set --usd 2.50"],
    ["stel mijn maandbudget in op $100", "dpek budget monthly 100"],
  ])("direct budget request %s", (text, hint) => {
    expect(requestKind(text, o)).toMatchObject({ kind: "task", line: expect.stringContaining(hint) });
  });

  it.each(["voorbeeld: maandbudget $120", "geen maandbudget $50", "is mijn maandbudget $50?", "maandbudget $50 en push", "$0 voor deze chat", "$2,50 voor deze chat?", "maandbudget $2.000", "hoeveel % is $2 of $10?"])("never turns %s into a budget instruction", text => {
    expect(requestKind(text, o).line ?? "").not.toContain("dpek budget ");
  });
});
