import { describe, expect, it } from "vitest";
import { adviceKind, formatChoiceIntake, formatLaterRounds, formatPackages, formatRoundOne, goalFromChoice, guessKind, laterRounds, packageIds, packagesFor, packageTicks, parseKind, parsePackage, recommendedWith, resolveWith, roundOne, type MenuFacts } from "../src/lib/goalMenu.js";

const facts = (o: Partial<MenuFacts> = {}): MenuFacts => ({ branch: "feature/12-x", target: "staging", fabric: false, preflight: false, dataChecks: false, robot: false, wiki: [], ...o });
const menu = (kind: Parameters<typeof laterRounds>[0], f: MenuFacts, request = "") => laterRounds(kind, f, true, request).map((r) => [r.question.header, r.question.options.map((o) => `${o.value}${o.recommended ? "*" : ""}`)]);

describe("goal suggest: the task, then the approach (a package, or the form with a tab per subject)", () => {
  const choices = (f: MenuFacts, request?: string) => roundOne(f, { nl: true, request }).question.options.map((o) => [o.label, o.value]);

  it("the kind a request reads as; without a work item and with nothing that names a kind the advice is to just do it", () => {
    expect(guessKind("waarom is de pipeline rood?", {})).toBe("diagnose");
    expect(guessKind("de load faalt op een lege datum, fix het", {})).toBe("bug");
    expect(guessKind("zoek uit of feature X handig is voor ons framework", {})).toBe("research");
    expect(guessKind("waar wordt tabel klant geladen?", {})).toBe("search");
    expect(guessKind(undefined, { story: 12, bug: true })).toBe("bug");
    expect(adviceKind("zet de versie in de README", {})).toBe("now");
    expect(adviceKind(undefined, {})).toBe("now");
    // a work item, or words that ask for the route to a pull request: building stays the advice
    expect(adviceKind("zet de versie in de README", { story: 12 })).toBe("story");
    expect(adviceKind("maak story 77 af", {})).toBe("story");
    expect(adviceKind("voeg de kolom toe en maak een PR", {})).toBe("story");
    expect(adviceKind("de load faalt op een lege datum, fix het", {})).toBe("bug");
    expect(adviceKind("waarom is de pipeline rood?", {})).toBe("diagnose");
  });

  it("question 1 asks three things, the advice first; each choice stands for a kind; resume first after earlier work", () => {
    expect(choices(facts({ story: 12 }))).toEqual([["Bouwen tot een PR (aanbevolen)", "story"], ["Gewoon doen", "now"], ["Uitzoeken", "research"]]);
    expect(choices(facts(), "zet de versie in de README")).toEqual([["Gewoon doen (aanbevolen)", "now"], ["Bouwen tot een PR", "story"], ["Uitzoeken", "research"]]);
    // which kind of building or finding out it is, the request and the work item say
    expect(choices(facts(), "waarom is de pipeline rood?")).toEqual([["Uitzoeken (aanbevolen)", "diagnose"], ["Gewoon doen", "now"], ["Bouwen tot een PR", "story"]]);
    expect(choices(facts(), "de load faalt op een lege datum, fix het")).toEqual([["Bouwen tot een PR (aanbevolen)", "bug"], ["Gewoon doen", "now"], ["Uitzoeken", "research"]]);
    expect(choices(facts({ story: 12, bug: true }), "doe een snelle fix")[0]).toEqual(["Bouwen tot een PR (aanbevolen)", "quickfix"]);
    expect(choices(facts({ story: 12, earlier: true })).map((c) => c[0])).toEqual(["Hervatten (aanbevolen)", "Gewoon doen", "Bouwen tot een PR", "Uitzoeken"]);
    expect(roundOne(facts(), { nl: false }).question.options.map((o) => o.label)).toEqual(["Just do it (recommended)", "Build to a PR", "Find out"]);
  });

  it("the answer comes back as a kind, as the label of a kind, or as the label of a choice of question 1", () => {
    expect(parseKind("Fout uitzoeken (aanbevolen)")).toBe("diagnose");
    expect(parseKind("Vrije taak")).toBe("free");
    expect(parseKind("Gewoon doen (aanbevolen)")).toBe("now");
    expect(parseKind("now")).toBe("now");
    expect(parseKind("Bouwen tot een PR")).toBe("story");
    expect(parseKind("Bouwen tot een PR (aanbevolen)", { facts: { story: 12, bug: true } })).toBe("bug");
    expect(parseKind("Bouwen tot een PR", { request: "doe een snelle fix voor de typo" })).toBe("quickfix");
    expect(parseKind("Uitzoeken")).toBe("research");
    expect(parseKind("Uitzoeken", { request: "waarom is de pipeline rood?" })).toBe("diagnose");
    expect(parseKind("Find out", { request: "waar wordt tabel klant geladen?" })).toBe("search");
    expect(() => parseKind("iets anders")).toThrow(/--kind: now, story, bug/);
  });

  it("question 2 is one choice of a package; a package is a set of ticks of the form", () => {
    const f = facts({ story: 12 });
    expect(packagesFor("story", f).map((p) => [p.id, p.ids])).toEqual([
      ["standard", ["plan-first", "run-tests", "integration", "pr", "pipeline", "comments"]],
      ["quick", ["minimal", "fast", "run-tests", "pr", "pipeline"]],
      ["thorough", ["plan-first", "run-tests", "integration", "pr", "pipeline", "comments", "thorough", "unit-tests", "criteria"]],
    ]);
    // only what the repository can run: Fabric joins the standard and the thorough package where there is Fabric
    expect(packageIds("story", facts({ story: 12, fabric: true }), "standard")).toContain("fabric");
    expect(packageIds("bug", facts(), "thorough")).toEqual(["plan-first", "reproduce", "run-tests", "pr", "pipeline", "comments", "thorough", "unit-tests", "integration"]);
    // a quick fix is the shortest route already: no second one
    expect(packagesFor("quickfix", f).map((p) => p.id)).toEqual(["standard", "thorough"]);
    // finding a cause: the fix on top; research has its standard only
    expect(packagesFor("diagnose", facts()).map((p) => p.id)).toEqual(["standard", "fix"]);
    expect(packageIds("diagnose", facts(), "fix")).toEqual(["since-green", "pipeline-log", "known-errors", "recall", "cause", "fix"]);
    expect(packagesFor("research", facts()).map((p) => p.id)).toEqual(["standard"]);
    // a free task picks its steps itself; just doing it, a look in the code and resuming ask nothing more
    for (const k of ["free", "now", "search", "resume"] as const) expect(packagesFor(k, f), k).toEqual([]);
    expect(parsePackage("Standaard (aanbevolen)")).toBe("standard");
    expect(parsePackage("Snel")).toBe("quick");
    expect(parsePackage("Ook oplossen")).toBe("fix");
    expect(parsePackage("Zelf kiezen")).toBe("form");
    expect(() => parsePackage("alles")).toThrow(/--package: standard, quick, thorough or fix/);
  });

  it("a package this kind does not offer here is refused with the ones it does offer, never turned into an empty goal", () => {
    const f = facts({ story: 12 });
    // what question 2 offers is what comes back as ticks
    for (const kind of ["story", "bug", "quickfix", "diagnose", "research"] as const) for (const p of packagesFor(kind, f)) expect(packageTicks(kind, f, p.id), `${kind} ${p.id}`).toEqual(p.ids);
    // the shortest route to a pull request is no way to find a cause: it would tick nothing
    expect(packageIds("diagnose", facts(), "quick")).toEqual([]);
    expect(() => packageTicks("diagnose", facts(), "quick")).toThrow("--package quick is not offered for --kind diagnose here: standard, fix (every option: --form)");
    expect(() => packageTicks("research", facts(), "quick")).toThrow("--package quick is not offered for --kind research here: standard (every option: --form)");
    // research ends in a report: a fix after it is not a package, and is not quietly dropped
    expect(() => packageTicks("research", facts(), "fix")).toThrow("--package fix is not offered for --kind research here: standard");
    expect(() => packageTicks("story", f, "fix")).toThrow("--package fix is not offered for --kind story here: standard, quick, thorough");
    // a quick fix is the shortest route already
    expect(() => packageTicks("quickfix", f, "quick")).toThrow("--package quick is not offered for --kind quickfix here: standard, thorough");
    // a free task has no packages at all
    expect(() => packageTicks("free", f, "quick")).toThrow("--kind free has no packages: its steps are picked in the form (--form)");
  });

  it("question 2 as the agent gets it: the packages with what they tick, the command per answer, the form for 'Zelf kiezen'", () => {
    const f = facts({ story: 12 });
    const out = formatPackages("story", f, true);
    expect(out).toMatch(/^vraag 2 \(Story\): nog één vraag, daarna het plan en het doel\./);
    expect(out).toContain(
      "[Aanpak] Hoe wil je het? [één] Standaard (aanbevolen): Plan eerst, Tests draaien, Integratietest, PR maken, Pipeline groen, Reacties verwerken | Snel: de kortste route: Minimaal, Snel, Tests draaien, PR maken, Pipeline groen | Grondig: standaard, en ook: Grondig, Unittests schrijven, AC-bewijs | Zelf kiezen: het formulier met alle opties, per stap aan te vinken",
    );
    expect(out).toContain("dpek goal suggest --id 12 --kind story --package <standard|quick|thorough>");
    expect(out).toContain('"Zelf kiezen": dpek goal suggest --id 12 --kind story --form');
    expect(formatPackages("diagnose", facts(), false)).toContain("[Approach] How do you want it? [one] Standard (recommended): ");
    expect(formatPackages("diagnose", facts(), false)).toContain(" | Fix it too: standard, and also: Fix it too | Choose myself: ");
    // no package to choose from: the form at once (a free task), or the one line of the kind
    expect(formatPackages("free", f, true)).toMatch(/^het formulier \(Vrije taak\): /);
    expect(formatPackages("now", f, true)).toMatch(/^gewoon doen: /);
  });

  it("a story: the steps of the work (Refinen, Bouwen, Testen, Pull request, Review, Afronden); AC proof and new tests are not advised", () => {
    expect(menu("story", facts({ story: 12, fabric: true, preflight: true, dataChecks: true }))).toEqual([
      ["Refinen", ["plan-first*", "refine"]],
      ["Bouwen", ["minimal", "thorough", "fast", "subagents", "unit-tests", "integration-test", "preflight*"]],
      ["Testen", ["run-tests*", "fabric*", "data-diff", "integration*", "criteria"]],
      ["Pull request", ["pr*", "draft", "pipeline*"]],
      ["Review", ["comments*", "release"]],
      ["Afronden", ["wiki", "workitem", "remember"]],
    ]);
    // a short name with "(aanbevolen)" when advised, what it does under it
    expect(laterRounds("story", facts({ story: 12 }), true)[0].question.options[0]).toMatchObject({ label: "Plan eerst (aanbevolen)", description: "eerst het uitvoeringsplan, pas na jouw OK beginnen" });
  });

  it("finding the cause: Bronnen, Hulp, Daarna; the source the request names is advised", () => {
    expect(menu("diagnose", facts({ fabric: true, robot: true }), "de Fabric notebook faalt, waarom?")).toEqual([
      ["Bronnen", ["since-green*", "pipeline-log*", "fabric-run*", "robot-log"]],
      ["Hulp", ["known-errors*", "recall*", "diagnose-agents"]],
      ["Daarna", ["cause*", "fix", "bug-item", "remember"]],
    ]);
  });

  it("research and a free task; a bug reproduces first; options the repository lacks are not shown", () => {
    expect(menu("research", facts({ wiki: [{ title: "Laden", page: "/Laden" }] }))).toEqual([
      ["Aanpak", ["plan-first*", "subagents"]],
      ["Afronden", ["report*", "stories", "wiki*"]],
    ]);
    expect(recommendedWith("free", facts())).toEqual(["plan-first"]);
    expect(recommendedWith("bug", facts(), "fix het, minimaal")).toEqual(["plan-first", "reproduce", "minimal", "run-tests", "pr", "pipeline", "comments"]);
  });

  it("a quick fix: only Bouwen, Testen and Pull request; the smallest change, tests and a green pipeline advised", () => {
    expect(menu("quickfix", facts({ story: 12 }))).toEqual([
      ["Bouwen", ["minimal*", "fast*", "unit-tests"]],
      ["Testen", ["run-tests*", "integration"]],
      ["Pull request", ["pr*", "draft", "pipeline*"]],
    ]);
    expect(guessKind("doe even een snelle fix voor de typo", {})).toBe("quickfix");
    expect(parseKind("Snelle fix (aanbevolen)")).toBe("quickfix");
  });

  it("the ticks come back as labels or ids; text that names no option is the user's own and joins the goal", () => {
    expect(resolveWith(["PR maken (aanbevolen)", "pipeline", " Reacties verwerken ", "ook naar release 3.2 cherry-picken"])).toEqual({ ids: ["pr", "pipeline", "comments"], extra: ["ook naar release 3.2 cherry-picken"] });
    const g = goalFromChoice(facts({ story: 12, bug: true }), { kind: "bug", with: ["pr", "minimal", "reproduce", "plan-first"], extra: ["niet aan de tests komen"] }, true);
    // in the order of the work, whatever order the ticks came in; the own text last
    expect(g.slash).toBe("/goal Bug #12 gefixt (feature/12-x). Klaar als: 1) bug gereproduceerd en weg; 2) minimale diff; 3) PR met testbewijs; 4) niet aan de tests komen; check: dpek goal check");
    expect(g.criteria[1]).toMatch(/^Minimale wijziging: .*hergebruik/);
    expect(g.criteria[1]).not.toContain("geen nieuwe tests");
    expect(g.criteria).toContain("niet aan de tests komen");
    const out = formatChoiceIntake(g, { kind: "bug", with: ["pr", "minimal", "reproduce", "plan-first"] }, true);
    expect(out).toContain("daarna, na het OK op het plan, werk door tot het doel bereikt is");
    expect(out).toContain("PR maken: de doelbranch staging bestaat op origin");
  });

  it("the plan per tick: Fabric says what runs where, how the data is checked and what to do when red", () => {
    const c = { kind: "story" as const, with: ["fabric", "pr"] };
    const out = formatChoiceIntake(goalFromChoice(facts({ story: 12, fabric: true }), c, true), c, true);
    expect(out).toContain("**Plan per stap**\n- Fabric testen: ");
    expect(out).toContain("dpek fabric failures --item I --since-green");
    expect(out).toContain("en werk door tot het doel bereikt is, zonder te vragen");
  });

  it("finding the cause without a fix changes nothing: the message has an approach, no change", () => {
    const c = { kind: "diagnose" as const, with: ["since-green", "pipeline-log", "cause"] };
    const out = formatChoiceIntake(goalFromChoice(facts(), c, true), c, true);
    expect(out).toContain("- Taak: Fout uitzoeken");
    expect(out).toContain("- Aanpak: ");
    expect(out).toContain("dpek pipeline logs --failed");
  });

  it("just doing it, quick search and resume ask nothing more; 'direct' gets the advice at once; the form is one call with every tab", () => {
    expect(formatLaterRounds("now", facts(), true)).toMatch(/^gewoon doen: geen vragen, geen formulier, geen intake en geen doel\. Doe nu wat de gebruiker vroeg/);
    expect(formatLaterRounds("now", facts(), false)).toMatch(/^just do it: no questions, no form, no intake and no goal\./);
    expect(formatLaterRounds("search", facts(), true)).toMatch(/^snel zoeken: geen vragen/);
    expect(formatLaterRounds("resume", facts(), true)).toMatch(/^hervatten: geen vragen/);
    const r = roundOne(facts({ story: 12 }), { nl: true });
    const one = formatRoundOne(r, facts({ story: 12 }), true);
    expect(one).toMatch(/^vraag 1 \(Taak\): lees eerst zelf de story/);
    expect(one).toContain("dpek goal suggest --id 12 --kind <soort>");
    expect(one).toContain("met voor <soort>: Bouwen tot een PR = story, Uitzoeken = research.");
    expect(one).toContain('"direct" of "zonder vragen" in het verzoek: geen vragen, meteen: dpek goal suggest --id 12 --kind story --with plan-first,run-tests,integration,pr,pipeline,comments');
    // the advice is to just do it: the question comes at once, and that answer needs no further call
    const plain = formatRoundOne(roundOne(facts(), { nl: true, request: "zet de versie in de README" }), facts(), true, "zet de versie in de README");
    expect(plain).toMatch(/^vraag 1 \(Taak\): stel meteen deze ene vraag\. Lees en wijzig nog niets\./);
    expect(plain).toContain('Antwoord "Gewoon doen", of een eigen antwoord dat zegt wat er moet gebeuren: geen aanroep meer. gewoon doen: geen vragen');
    expect(plain).toContain('"direct" of "zonder vragen" in het verzoek: geen vragen, meteen: dpek goal suggest --kind now');
    // after earlier work resuming is the advice of the question; "direct" still takes what the request asks
    const again = facts({ story: 12, earlier: true });
    expect(formatRoundOne(roundOne(again, { nl: true }), again, true)).toContain("geen vragen, meteen: dpek goal suggest --id 12 --kind story --with plan-first");
    const form = formatLaterRounds("story", facts({ story: 12 }), true);
    expect(form).toMatch(/^het formulier \(Story\): 6 vragen, in deze volgorde: Refinen, Bouwen, Testen, Pull request, Review, Afronden\./);
    expect(form).toContain("opencode: alle vragen in één aanroep (elke vraag een tab)");
    expect(form).toContain("Vink niets namens de gebruiker aan");
  });
});
