import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { matchLinks, titleOf } from "../src/lib/wikiLinks.js";
import { undoMsysPath } from "../src/lib/wiki.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const LINK = "https://dev.azure.com/o/Stedin/_wiki/wikis/5a38?pagePath=%2FRobot%20Framework%2FReferentie%3A%20integratietest%20cdp_central_repo";

describe("a wiki path through Git Bash", () => {
  it("gets its own form back (Git Bash makes /Team/Home into C:/Program Files/Git/Team/Home)", () => {
    expect(undoMsysPath("C:/Program Files/Git/Team/Kortingen")).toBe("/Team/Kortingen");
    expect(undoMsysPath("C:\\Program Files\\Git\\Team\\Home")).toBe("\\Team\\Home");
    expect(undoMsysPath("/Team/Home")).toBe("/Team/Home");
    expect(undoMsysPath(LINK)).toBe(LINK);
  });
});

describe("wiki links: which page belongs to which files and words", () => {
  it("a page matches a changed file under its paths, or one of its words in a text", () => {
    expect(titleOf(LINK)).toBe("Referentie: integratietest cdp_central_repo");
    const links = [{ page: LINK, paths: ["tests/robot/**", "pipelines/integration_test*"], words: ["integratietest", "scenario"] }];
    expect(matchLinks(links, { files: ["src/a.py"] })).toEqual([]);
    expect(matchLinks(links, { files: ["tests/robot/scenarios/a.robot", "src/a.py"] })[0].because).toEqual(["tests/robot/scenarios/a.robot"]);
    expect(matchLinks(links, { files: ["pipelines/integration_test.yml"] })).toHaveLength(1);
    expect(matchLinks(links, { text: "Pas de Integratietest aan voor dbt" })[0].because).toEqual(['"integratietest"']);
    expect(matchLinks(links, { text: "geen relatie" })).toEqual([]);
    // a link for another repository's paths is left out there
    expect(matchLinks([{ ...links[0], repo: "cdp_developers" }], { files: ["tests/robot/a.robot"], repo: "cdp_central_repo" })).toEqual([]);
  });

  it("add on this PC, match the branch, the goal and the commit name the page, share puts it in team.yaml", async () => {
    const { dir } = makeRepo();
    const name = dir.split(/[\\/]/).pop();
    write(dir, ".agents/skills/_shared/references/team.yaml", `language: nl\nrepositories:\n  - name: ${name}\n    defaultTarget: main\n`);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    sh(dir, ["push", "origin", "main"]);
    sh(dir, ["switch", "-c", "feature/12-robot"]);
    sh(dir, ["config", "user.email", "dev@example.com"]);
    sh(dir, ["config", "user.name", "Dev"]);
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    const run = async (...a: string[]) => {
      lines.length = 0;
      errs.length = 0;
      expect(await main(a, ctx, commands), `${a.join(" ")}: ${errs.join("\n")}`).toBe(0);
      return lines.join("\n");
    };
    expect(await run("wiki", "links", "add", "--page", LINK, "--paths", "tests/robot/**", "--words", "integratietest")).toContain('linked on this PC: "Referentie: integratietest cdp_central_repo" (tests/robot/**, "integratietest")');
    expect(await run("wiki", "links", "list")).toContain("this PC  Referentie: integratietest cdp_central_repo");

    write(dir, "tests/robot/a.robot", "*** Test Cases ***\n");
    // the end of a change: the commit names the page it touches
    expect(await run("commit", "--type", "test", "--subject", "robot scenario", "--no-verify")).toContain('wiki: this change touches "Referentie: integratietest cdp_central_repo" (tests/robot/a.robot)');
    expect(await run("wiki", "links", "match")).toContain(`wiki: this change touches "Referentie: integratietest cdp_central_repo" (tests/robot/a.robot); update it: dpek wiki update --page "${LINK}"`);
    // the goal: updating the page is a criterion, and the spec names it
    // the rounds tick the wiki by themselves; the goal names the page, and the check reads it first
    expect(await run("goal", "suggest", "--kind", "story")).toMatch(/Standaard \(aanbevolen\): [^|]*, Wiki bijwerken \| /);
    expect(await run("goal", "suggest", "--kind", "story", "--form")).toContain("Wiki bijwerken (aanbevolen): gekoppelde pagina bijwerken, link in het doel");
    const goal = await run("goal", "suggest", "--kind", "story", "--with", "pr,wiki");
    expect(goal).toContain(`--criterion "Wiki 'Referentie: integratietest cdp_central_repo' bijgewerkt (dpek wiki update --page '${LINK}'`);
    expect(goal).toContain(`Wiki bijwerken: dpek wiki read --page "${LINK}"`);
    expect(goal).toContain("wiki bijgewerkt;");

    // the team gets it through team.yaml (a pull request)
    expect(await run("wiki", "links", "share")).toContain("team.yaml: 1 link(s) added");
    const team = readFileSync(join(dir, ".agents/skills/_shared/references/team.yaml"), "utf8");
    expect(team).toContain("links:");
    expect(team).toContain("tests/robot/**");
    expect(await run("wiki", "links", "share")).toBe("team.yaml has every link of this PC already");
    expect(await run("wiki", "links", "remove", "--page", LINK)).toBe("removed from this PC");
    // still there, from the team
    expect(await run("wiki", "links", "list")).toContain("team     Referentie: integratietest cdp_central_repo");
  });
});
