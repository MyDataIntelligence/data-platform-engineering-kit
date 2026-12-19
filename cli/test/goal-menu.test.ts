import { describe, expect, it } from "vitest";
import { formatChoiceIntake, formatLaterRounds, formatRoundOne, goalFromChoice, guessKind, laterRounds, parseKind, recommendedWith, resolveWith, roundOne, type MenuFacts } from "../src/lib/goalMenu.js";

const facts = (o: Partial<MenuFacts> = {}): MenuFacts => ({ branch: "feature/12-x", target: "staging", fabric: false, preflight: false, dataChecks: false, robot: false, wiki: [], ...o });
const menu = (kind: Parameters<typeof laterRounds>[0], f: MenuFacts, request = "") => laterRounds(kind, f, true, request).map((r) => [r.question.header, r.question.options.map((o) => `${o.value}${o.recommended ? "*" : ""}`)]);

describe("goal suggest: the task, then one form with a tab per subject", () => {
  it("question 1 reads the kind from the request, its labels come back as kinds; resume first after earlier work", () => {
    expect(guessKind("waarom is de pipeline rood?", {})).toBe("diagnose");
    expect(guessKind("de load faalt op een lege datum, fix het", {})).toBe("bug");
    expect(guessKind("zoek uit of feature X handig is voor ons framework", {})).toBe("research");
    expect(guessKind("waar wordt tabel klant geladen?", {})).toBe("search");
    expect(guessKind(undefined, { story: 12, bug: true })).toBe("bug");
    expect(roundOne(facts({ story: 12 }), { nl: true }).question.options.map((o) => o.label)).toEqual(["Story (aanbevolen)", "Bug", "Snelle fix", "Fout uitzoeken", "Research", "Snel zoeken", "Vrije taak"]);
    expect(roundOne(facts({ story: 12, earlier: true }), { nl: true }).question.options[0]).toMatchObject({ value: "resume", label: "Hervatten (aanbevolen)" });
    expect(parseKind("Fout uitzoeken (aanbevolen)")).toBe("diagnose");
    expect(parseKind("Vrije taak")).toBe("free");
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
    expect(g.criteria[1]).toMatch(/^Minimale wijziging: .*geen nieuwe tests/);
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

  it("quick search and resume ask nothing more; 'direct' gets the advice at once; one call with every tab", () => {
    expect(formatLaterRounds("search", facts(), true)).toMatch(/^snel zoeken: geen vragen/);
    expect(formatLaterRounds("resume", facts(), true)).toMatch(/^hervatten: geen vragen/);
    const r = roundOne(facts({ story: 12 }), { nl: true });
    expect(formatRoundOne(r, facts({ story: 12 }), true)).toContain('"direct" in het verzoek: geen vragen, meteen: dpek goal suggest --id 12 --kind story --with plan-first,run-tests,integration,pr,pipeline,comments');
    const form = formatLaterRounds("story", facts({ story: 12 }), true);
    expect(form).toMatch(/^het formulier \(Story\): 6 vragen, in deze volgorde: Refinen, Bouwen, Testen, Pull request, Review, Afronden\./);
    expect(form).toContain("opencode: alle vragen in één aanroep (elke vraag een tab)");
    expect(form).toContain("Vink niets namens de gebruiker aan");
  });
});
