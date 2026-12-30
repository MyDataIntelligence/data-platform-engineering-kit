import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { formatGoalSuggestion, noQuestions, requestKind, smallRequest, suggestGoal } from "../src/lib/goalSuggest.js";
import { helpFor } from "../src/lib/help.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

describe("goal suggest: the goal an end-to-end run starts with", () => {
  it("done = PR to the target with the template, the integration test green, functional tests in the PR", () => {
    const g = suggestGoal({ story: 123, branch: "feature/123-x", target: "staging", nl: true, integration: { what: "pipeline integration_test op deze branch", command: "dpek pipeline run --name integration_test --branch feature/123-x" } });
    expect(g.text).toBe("Story #123 af: integratietest groen voor feature/123-x en de PR naar staging, functionele tests in de PR, template ingevuld.");
    expect(g.criteria[0]).toContain("Pull request van feature/123-x naar staging, het teamtemplate volledig ingevuld");
    expect(g.criteria[1]).toContain("Pipeline integration_test groen voor deze branch en/of de PR (starten: dpek pipeline run --name integration_test");
    expect(g.criteria[1]).toContain("dpek pipeline since-green");
    expect(g.criteria).toContain("Elk acceptatiecriterium van story #123 bewezen");
    expect(g.slash.startsWith("/goal Story #123 af (feature/123-x). Klaar als: 1) PR naar staging, template ingevuld;")).toBe(true);
    expect(g.set).toContain('dpek goal set --id 123 --text "Story #123 af:');
    expect(g.set.match(/--criterion/g)).toHaveLength(5);
  });

  it("dpek goal suggest on a story branch: the story from the branch, the team's target and integration pipeline", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\nrepositories:\n  - name: test-repo\n    defaultTarget: staging\npipelines:\n  - name: integration_test\n    purpose: integratietest\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    sh(dir, ["switch", "-c", "feature/77-load"]);
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["goal", "suggest"], ctx, commands)).toBe(0);
    expect(errs).toEqual([]);
    const out = lines.join("\n");
    // question 1: read first, a short inventory, then one question (the task), three choices, the advice first
    expect(out.startsWith("vraag 1 (Taak): lees eerst zelf")).toBe(true);
    expect(out).toContain("[Taak] Wat wil je doen? [één] Bouwen tot een PR (aanbevolen): story, bug of fix: nog één vraag over de aanpak, eindigt met een groene PR | Gewoon doen: meteen uitvoeren: geen formulier, geen doel, geen PR tenzij je erom vraagt | Uitzoeken: ");
    expect(out).toContain("dpek goal suggest --id 77 --kind <soort>");
    expect(out).toContain("met voor <soort>: Bouwen tot een PR = story, Uitzoeken = research.");
    // question 2: one choice of a package (the label of question 1 will do as the kind); the integration pipeline of
    // team.yaml is in the standard package of a story
    lines.length = 0;
    expect(await main(["goal", "suggest", "--kind", "Bouwen tot een PR (aanbevolen)"], ctx, commands)).toBe(0);
    const two = lines.join("\n");
    expect(two.startsWith("vraag 2 (Story): nog één vraag, daarna het plan en het doel.")).toBe(true);
    expect(two).toContain("[Aanpak] Hoe wil je het? [één] Standaard (aanbevolen): Plan eerst, Tests draaien, Integratietest, PR maken, Pipeline groen, Reacties verwerken | Snel: de kortste route: ");
    expect(two).toContain("dpek goal suggest --id 77 --kind story --package <standard|quick|thorough>");
    // a package is enough for the plan and the goal
    lines.length = 0;
    expect(await main(["goal", "suggest", "--kind", "story", "--package", "Snel", "--extra", "de naam van de kolom blijft gelijk"], ctx, commands)).toBe(0);
    expect(lines.join("\n")).toContain("\n/goal Story #77 af (feature/77-load). Klaar als: 1) minimale diff; 2) tests groen; 3) PR met testbewijs; 4) PR-pipeline groen; 5) de naam van de kolom blijft gelijk; check: dpek goal check\n");
    // "Zelf kiezen": the form, grouped the way the work goes (--form, or the label as the package)
    lines.length = 0;
    expect(await main(["goal", "suggest", "--kind", "story", "--package", "Zelf kiezen"], ctx, commands)).toBe(0);
    expect(lines.join("\n").startsWith("het formulier (Story): 6 vragen")).toBe(true);
    lines.length = 0;
    expect(await main(["goal", "suggest", "--kind", "story", "--form"], ctx, commands)).toBe(0);
    const rounds = lines.join("\n");
    expect(rounds).toContain("[Refinen] Refinen: wat moet er gebeuren? [meerdere] Plan eerst (aanbevolen): eerst het uitvoeringsplan, pas na jouw OK beginnen | Story refinen: ");
    expect(rounds).toContain("Integratietest (aanbevolen): Robot- of integratiepipeline draaien tot groen");
    expect(rounds).toContain("--with plan-first,run-tests,integration,pr,pipeline,comments");
    expect(rounds).not.toContain("Fabric");
    // the plan and the goal: a criterion per tick (the labels the question tool gives back will do), "ja" sets it
    lines.length = 0;
    expect(await main(["goal", "suggest", "--kind", "story", "--with", "Tests draaien (aanbevolen),Integratietest (aanbevolen),PR maken,pipeline,comments"], ctx, commands)).toBe(0);
    const out2 = lines.join("\n");
    const msg = out2.split("\nBERICHT\n")[1].split("\nEINDE")[0];
    expect(msg.startsWith("**Wat er gaat gebeuren**\n- Taak: Story\n")).toBe(true);
    expect(msg).toContain("\n/goal Story #77 af (feature/77-load). Klaar als: 1) tests groen; 2) integratietest groen; 3) PR met testbewijs; 4) PR-pipeline groen; 5) reacties verwerkt; check: dpek goal check\n");
    expect(out2).toContain('--criterion "Pipeline integration_test groen voor deze branch en/of de PR');
    expect(msg).toContain("**Plan per stap**");
    expect(out2).toContain('na "ja" (of "direct" of "zonder vragen" in het verzoek, dan zonder op antwoord te wachten): dpek goal set --id 77');
  });

  it("just do it: the top choice without a work item, one line with --kind now, no question at all with the user's own words", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    const run = async (...args: string[]) => {
      lines.length = 0;
      expect(await main(["goal", "suggest", ...args], ctx, commands), args.join(" ")).toBe(0);
      return lines.join("\n");
    };
    // no story on this branch and nothing in the request that names a kind: the question at once, just doing it first
    const one = await run("--text", "zet de versie in de README");
    expect(one.startsWith("vraag 1 (Taak): stel meteen deze ene vraag.")).toBe(true);
    expect(one).toContain("[Taak] Wat wil je doen? [één] Gewoon doen (aanbevolen): meteen uitvoeren: geen formulier, geen doel, geen PR tenzij je erom vraagt | Bouwen tot een PR: ");
    // the answer needs no further call; with one, the same one line (the id or the label)
    expect(one).toContain('Antwoord "Gewoon doen", of een eigen antwoord dat zegt wat er moet gebeuren: geen aanroep meer. gewoon doen: geen vragen');
    for (const kind of ["now", "Gewoon doen (aanbevolen)"]) {
      const out = await run("--kind", kind);
      expect(out, kind).toMatch(/^gewoon doen: geen vragen, geen formulier, geen intake en geen doel\./);
      expect(out, kind).not.toMatch(/\n|BERICHT|\/goal /);
    }
    // the user's own words skip the menu: "vrij: ...", "gewoon doen"
    for (const text of ["vrij: zet de versie in de README", "zet de versie in de README, gewoon doen", "vrije keuze: zet de versie in de README"]) {
      const out = await run("--text", text);
      expect(out, text).toMatch(/^gewoon doen: /);
      expect(lines, text).toHaveLength(1);
    }
    expect(JSON.parse(await run("--text", "vrij: zet de versie in de README", "--json"))).toMatchObject({ kind: "now", request: "vrij: zet de versie in de README" });
    // "zonder vragen" and "direct" ask nothing and take the advice: here that is to just do it
    expect(await run("--text", "zet de versie in de README zonder vragen")).toMatch(/^gewoon doen: /);
    expect(await run("--text", "zet de versie in de README, direct")).toMatch(/^gewoon doen: /);
    // a bug to fix is built to a pull request, also without questions
    expect(await run("--text", "de load faalt op een lege datum, fix het zonder vragen")).toContain("- Taak: Bug\n");
    // a free task picks its steps itself: the form, no package
    expect(await run("--kind", "Vrije taak")).toMatch(/^het formulier \(Vrije taak\): /);
    expect(errs).toEqual([]);
  });

  it("an answer the question did not offer is refused in one line that names what is offered, never a goal without criteria", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    const refused = async (...args: string[]) => {
      lines.length = 0;
      errs.length = 0;
      expect(await main(["goal", "suggest", ...args], ctx, commands), args.join(" ")).toBe(1);
      expect(lines, args.join(" ")).toEqual([]);
      return errs.join("\n");
    };
    // finding a cause has no shortest route to a pull request: before, this gave "/goal ... Klaar als: ;"
    const quick = await refused("--kind", "diagnose", "--package", "Snel");
    expect(quick).toContain("dpek: --package quick is not offered for --kind diagnose here: standard, fix (every option: --form)");
    expect(await refused("--kind", "research", "--package", "fix")).toContain("--package fix is not offered for --kind research here: standard (every option: --form)");
    expect(await refused("--kind", "Vrije taak", "--package", "quick")).toContain("--kind free has no packages: its steps are picked in the form (--form)");
    // a value that is no package or no kind at all: the user's own mistake, said as one, not as an unexpected error
    const none = await refused("--kind", "story", "--package", "alles");
    expect(none).toContain('dpek: --package: standard, quick, thorough or fix (or their label; not "alles")');
    const kind = await refused("--kind", "iets anders");
    expect(kind).toContain("dpek: --kind: now, story, bug, quickfix, diagnose, research, search, free or resume");
    for (const said of [quick, none, kind]) expect(said).not.toContain("unexpected error");
    // what the question does offer still gives the plan and the goal, with its criteria
    lines.length = 0;
    expect(await main(["goal", "suggest", "--kind", "diagnose", "--package", "Ook oplossen"], ctx, commands)).toBe(0);
    expect(lines.join("\n")).toMatch(/\n\/goal \S+ oorzaak gevonden \(\S+\)\. Klaar als: 1\) /);
  });

  it("'zonder vragen' with a story: nothing is asked, the advice is the story built to a pull request", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    sh(dir, ["switch", "-c", "feature/77-load"]);
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["goal", "suggest", "--text", "bouw de export zonder vragen"], ctx, commands)).toBe(0);
    const out = lines.join("\n");
    expect(out).toContain("- Taak: Story\n");
    expect(out).toContain("\n/goal Story #77 af (feature/77-load). Klaar als: 1) tests groen; 2) integratietest groen; 3) PR met testbewijs; 4) PR-pipeline groen; 5) reacties verwerkt; check: dpek goal check\n");
  });

  it("a PR that exists already is updated, not made again: the intake and the goal say so", () => {
    const pr = "https://dev.azure.com/o/p/_git/r/pullrequest/82775";
    const g = suggestGoal({ branch: "feature/fix-scd2", target: "staging", nl: true, pr });
    expect(g.criteria[0]).toBe(`De bestaande pull request ${pr} bijgewerkt, het teamtemplate volledig ingevuld (dpek pr update)`);
    expect(g.text.startsWith("feature/fix-scd2 af:")).toBe(true);
    expect(formatGoalSuggestion(g, true, pr)).toContain(`- PR: ${pr} bestaat al en wordt bijgewerkt`);
    expect(g.set).not.toContain("--id");
  });
});

describe("goal suggest for a small request: do it now, no intake message and no 'ja'", () => {
  const o = { branch: "feature/77-load", integration: { what: "pipeline integration_test", command: "dpek pipeline run --name integration_test --branch feature/77-load" } };

  it("a request that only names commit, push, starting a test or the PR: the steps as commands", () => {
    expect(smallRequest("kun je committen en pushen en integratietest hierop starten?", o)?.steps).toEqual(['dpek commit --type <type> --subject "<what changed>" --push', "dpek pipeline run --name integration_test --branch feature/77-load"]);
    expect(smallRequest("push de fix en maak de PR", o)?.steps).toEqual(["dpek commit --push", "dpek pr create"]);
    expect(smallRequest("commit this and update the pull request", { ...o, pr: "https://dev.azure.com/ferron-org/test-project/_git/test-repo/pullrequest/5" })?.steps).toEqual(['dpek commit --type <type> --subject "<what changed>"', "dpek pr update"]);
    expect(smallRequest("start de pipeline opnieuw", { branch: "feature/77-load" })?.steps).toEqual(['dpek pipeline run --name "<pipeline>" --branch feature/77-load']);
    expect(smallRequest("draai de tests", o)?.steps).toEqual(["dpek test changed --run"]);
    expect(smallRequest("commit en push", o)?.line).toBe('small request: do it now (no message, no question): dpek commit --type <type> --subject "<what changed>" --push');
  });

  it("a story, 'maak af', a fix whose cause is not known, a question or no request at all is no small request", () => {
    for (const big of ["maak story 77 af", "rond dit af en push", "fix de falende integratietest en push", "waarom faalt de pipeline? start hem opnieuw", "implementeer de export en commit", "ga door tot de PR groen is", "hoe staat de PR ervoor?", "ja", "", undefined]) {
      expect(smallRequest(big, o), String(big)).toBeUndefined();
    }
  });

  async function suggestWorld() {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\nrepositories:\n  - name: test-repo\n    defaultTarget: staging\npipelines:\n  - name: integration_test\n    purpose: integration test\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    sh(dir, ["switch", "-c", "feature/77-load"]);
    return { dir, ...ctxFor(dir, fakeFetch([]).fn) };
  }

  it("dpek goal suggest --text: one line for the small request, the intake for the big one", async () => {
    const w = await suggestWorld();
    expect(await main(["goal", "suggest", "--text", "kun je committen en pushen en integratietest hierop starten?"], w.ctx, commands)).toBe(0);
    expect(w.lines).toHaveLength(1);
    expect(w.lines[0]).toMatch(/^small request: do it now \(no message, no question\): dpek commit --type <type> --subject "<what changed>" --push; dpek pipeline run --name integration_test/);
    expect(w.lines[0]).not.toMatch(/BERICHT|EINDE|\n/);
    w.lines.length = 0;
    expect(await main(["goal", "suggest", "--text", "kun je committen en pushen?", "--json"], w.ctx, commands)).toBe(0);
    expect(JSON.parse(w.lines[0])).toMatchObject({ small: true, steps: ['dpek commit --type <type> --subject "<what changed>" --push'], branch: "feature/77-load" });
    w.lines.length = 0;
    expect(await main(["goal", "suggest", "--text", "maak story 77 af"], w.ctx, commands)).toBe(0);
    expect(w.lines.join("\n")).toContain("vraag 1 (Taak)");
  });

  it("without --text the request is the user's last message in this chat (the plugin's asks file)", async () => {
    const w = await suggestWorld();
    w.ctx.env.OPENCODE_SESSION_ID = "ses_1";
    const asks = (...texts: string[]) => write(w.ctx.env.DPEK_CONFIG_HOME!, "sessions/asks-ses_1.json", JSON.stringify({ asks: texts.map((text, i) => ({ at: `2026-12-07T0${i + 1}:00:00.000Z`, text })) }));
    asks("maak story 77 af", "kun je committen en pushen?");
    expect(await main(["goal", "suggest"], w.ctx, commands)).toBe(0);
    expect(w.lines[0]).toBe('small request: do it now (no message, no question): dpek commit --type <type> --subject "<what changed>" --push');
    // A previous small request cannot direct a new story run.
    w.lines.length = 0;
    expect(await main(["goal", "suggest", "--id", "77"], w.ctx, commands)).toBe(0);
    expect(w.lines.join("\n")).toContain("vraag 1 (Taak)");
    // the last message decides: a bigger one after it gets the intake again
    asks("kun je committen en pushen?", "en maak daarna de story af");
    w.lines.length = 0;
    expect(await main(["goal", "suggest"], w.ctx, commands)).toBe(0);
    expect(w.lines.join("\n")).toContain("vraag 1 (Taak)");
    // a question as the last message is answered; the story run asks for its story's goal with --id and still gets the intake
    asks("hoe staat het ervoor?");
    w.lines.length = 0;
    expect(await main(["goal", "suggest"], w.ctx, commands)).toBe(0);
    expect(w.lines[0]).toMatch(/^question: /);
    w.lines.length = 0;
    expect(await main(["goal", "suggest", "--id", "77"], w.ctx, commands)).toBe(0);
    expect(w.lines.join("\n")).toContain("vraag 1 (Taak)");
  });
});

describe("goal suggest tells a question, a light change and 'ga verder' from a task", () => {
  const o = { branch: "feature/77-load" };
  const KINDS: [string | undefined, string][] = [
    ["wat doet dit?", "question"],
    ["hoe staat de PR ervoor?", "question"],
    ["wat ging er mis met de build?", "question"],
    ["waarom is de pipeline rood", "question"],
    ["welke tests draaien er?", "question"],
    ["kun je uitleggen wat deze branch doet?", "question"],
    ["hoe maak ik een PR?", "question"],
    ["vb?", "question"],
    ["what does this function do?", "question"],
    ["kun je even uitleggen wat dit doet?", "question"],
    ["draait de pipeline nog?", "question"],
    ["does the pipeline run again?", "question"],
    // the research skill's "is het mogelijk om" and "kan een pipeline ...": a question, nothing is started
    ["kan een pipeline een notebook starten?", "question"],
    ["Is het mogelijk om de PR te maken?", "question"],
    // the user's own sign for a free task: no menu, no goal, no pull request unless asked
    ["vrij: zet de versie in de README", "now"],
    ["vrij pas de README aan", "now"],
    ["Vrije keuze, pas de README aan", "now"],
    ["vrije taak: ruim de imports op", "now"],
    ["gewoon doen", "now"],
    ["ok, gewoon doen", "now"],
    ["zet de versie in de README, gewoon doen", "now"],
    ["doe het maar gewoon", "now"],
    ["gewoon de README aanpassen", "now"],
    ["kun je dit gewoon even doen", "now"],
    ["just do it: bump the version", "now"],
    ["vrij: fix de falende integratietest", "now"],
    // "vrij" as an adverb is no such sign; a question and a small request stay what they are
    ["vrij veel tests falen, fix ze", "task"],
    ["de vrije dagen ontbreken in de export, voeg ze toe", "task"],
    ["vrij: wat doet dit?", "question"],
    ["vrij: commit en push", "small"],
    ["zet ff een komma", "light"],
    ["fix even de typo in de README", "light"],
    ["ff de variabelenaam aanpassen in app.py", "light"],
    ["fix the typo quickly", "light"],
    ["even de README bijwerken?", "light"],
    ["ga verder", "resume"],
    ["ga door", "resume"],
    ["ok, ga verder", "resume"],
    ["ga verder met waar je mee bezig was", "resume"],
    ["waar was ik gebleven?", "resume"],
    ["continue", "resume"],
    ["maak een PR", "small"],
    ["maak even een PR", "small"],
    ["commit en push", "small"],
    ["kun je committen en pushen en integratietest hierop starten?", "small"],
    // a request in a question's form is still the request
    ["pushen?", "small"],
    ["committen en pushen?", "small"],
    ["PR maken?", "small"],
    ["tests draaien?", "small"],
    ["kunnen we de PR maken?", "small"],
    ["zullen we committen en pushen?", "small"],
    ["hoe staat het, kun je pushen?", "small"],
    ["waarom faalt de pipeline? start hem opnieuw", "task"],
    ["waarom faalt de build, fix het", "task"],
    ["waarom faalt de build en kun je het fixen?", "task"],
    ["Waarom zie ik een fout bij de export, kun je dat oplossen?", "task"],
    ["Wat doet dit en kun je het opschonen", "task"],
    ["de pipeline is rood, kun je even kijken?", "task"],
    ["ga door tot de PR groen is", "task"],
    ["ga door met story 88", "task"],
    ["Verder graag de README bijwerken", "task"],
    ["verder wil ik een nieuwe kolom in de export", "task"],
    ["kunnen we verder met story 77?", "task"],
    ["maak story 77 af", "task"],
    ["fix de falende integratietest en push", "task"],
    ["even de story bijwerken", "task"],
    ["implementeer de export en commit", "task"],
    // "even" is the polite word of a Dutch request: a deploy, a merge, a cause to find or new code keeps the intake
    ["ff deployen naar ACC", "task"],
    ["ff de branch mergen naar main", "task"],
    ["kun je even de export implementeren", "task"],
    ["kun je even uitzoeken waarom de Fabric-run faalt", "task"],
    ["kun je even debuggen waarom de build faalt", "task"],
    ["kun je even de falende integratietest fixen en pushen", "task"],
    ["even refactoren: alle modules naar async", "task"],
    ["", "task"],
    [undefined, "task"],
  ];

  it.each(KINDS)("%j is a %s", (text, kind) => {
    expect(requestKind(text, o).kind).toBe(kind);
  });

  it("a long request is a task, unless its first words ask for a free task", () => {
    const long = "pas de README aan en ".repeat(20);
    expect(long.length).toBeGreaterThan(300);
    expect(requestKind(long, o).kind).toBe("task");
    expect(requestKind(`vrij: ${long}`, o).kind).toBe("now");
    expect(requestKind(`${long} gewoon doen`, o).kind).toBe("task");
    // the line of a free task is in the team's language
    expect(requestKind("gewoon doen", { ...o, nl: true }).line).toMatch(/^gewoon doen: geen vragen/);
    expect(requestKind("gewoon doen", o).line).toMatch(/^just do it: no questions/);
  });

  it("'direct', 'zonder vragen' or 'sla het menu over' in the request: nothing is asked", () => {
    for (const yes of ["pak story 12 op zonder vragen", "bouw de export, direct", "geen vragen, begin maar", "sla het keuzemenu over en bouw de export", "zonder het formulier graag", "skip the questions", "build it, no questions", "without the intake"]) expect(noQuestions(yes), yes).toBe(true);
    for (const no of ["bouw de export", "er is geen menu in de app, voeg er een toe", "hoeveel vragen zijn er nog?", "", undefined]) expect(noQuestions(no), String(no)).toBe(false);
  });

  it("dpek goal suggest --text: one line for a question, a light change, a free task and 'ga verder', never the intake", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    for (const [text, head] of [["wat doet dit?", "question: "], ["zet ff een komma", "light change: "], ["ga verder", "go on: "], ["vrij: zet de versie in de README", "just do it: "]]) {
      lines.length = 0;
      expect(await main(["goal", "suggest", "--text", text], ctx, commands)).toBe(0);
      expect(lines, text).toHaveLength(1);
      expect(lines[0].startsWith(head), lines[0]).toBe(true);
      expect(lines[0]).not.toMatch(/^intake|BERICHT|MESSAGE|\/goal /);
    }
    lines.length = 0;
    expect(await main(["goal", "suggest", "--text", "wat doet dit?", "--json"], ctx, commands)).toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ kind: "question", request: "wat doet dit?" });
  });

  it("without a language in team.yaml the intake is English, like dpek team show says", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["goal", "suggest", "--text", "implementeer de export"], ctx, commands)).toBe(0);
    const out = lines.join("\n");
    expect(out.startsWith("question 1 (Task): ask this one question at once.")).toBe(true);
    expect(out).toContain("[Task] What do you want to do? [one] Just do it (recommended): ");
    expect(out).toContain("with for <kind>: Build to a PR = story, Find out = research.");
  });

  it("dpek goal suggest --help names every kind of line it prints", async () => {
    const help = (await helpFor("goal", "suggest")) ?? "";
    for (const head of ["'question:'", "'go on:'", "'just do it:'", "'light change:'", "'small request: do it now'", "'scope:'", "'confirmation:'", "'watch:'", "the intake", "--package", "--form", "'zonder vragen'"]) expect(help).toContain(head);
  });
});
