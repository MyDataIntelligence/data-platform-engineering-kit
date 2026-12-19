import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { formatGoalSuggestion, requestKind, smallRequest, suggestGoal } from "../src/lib/goalSuggest.js";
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
    // question 1: read first, a short inventory, then one question (the task), the advice first
    expect(out.startsWith("vraag 1 (Taak): lees eerst zelf")).toBe(true);
    expect(out).toContain("[Taak] Wat wil je doen? [één] Story (aanbevolen): implementeren tot een groene PR | Bug: fixen, met een PR | Snelle fix: kleinste fix, tests groen, PR met groene pipeline | Fout uitzoeken");
    expect(out).toContain("dpek goal suggest --id 77 --kind <kind>");
    // then one form, grouped the way the work goes; the integration pipeline of team.yaml is offered and ticked for a story
    lines.length = 0;
    expect(await main(["goal", "suggest", "--kind", "story"], ctx, commands)).toBe(0);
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
    expect(out2).toContain('na "ja" (of "direct", dan zonder op antwoord te wachten): dpek goal set --id 77');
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

  it("dpek goal suggest --text: one line for a question, a light change and 'ga verder', never the intake", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    for (const [text, head] of [["wat doet dit?", "question: "], ["zet ff een komma", "light change: "], ["ga verder", "go on: "]]) {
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
    expect(lines.join("\n").startsWith("question 1 (Task): first read")).toBe(true);
  });

  it("dpek goal suggest --help names every kind of line it prints", async () => {
    const help = (await helpFor("goal", "suggest")) ?? "";
    for (const head of ["'question:'", "'go on:'", "'light change:'", "'small request: do it now'", "the intake"]) expect(help).toContain(head);
  });
});
