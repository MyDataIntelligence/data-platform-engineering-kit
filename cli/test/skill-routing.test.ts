import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseFrontMatter } from "../src/tools/lintSkills.js";

/**
 * Where a sentence of the user lands: the skill whose description holds a quoted trigger phrase found in it. A sentence
 * that two descriptions catch, or none, is routed by guessing; the main agent's fallback is `start-here`. This checks the
 * texts only; how a model really routes is the benchmark's work (scripts/aihub-bench of the extensions repository, which still has the old name).
 */
const skillsDir = path.resolve(import.meta.dirname, "../../skills");
const descriptions = Object.fromEntries(
  fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("_"))
    .map((e) => [e.name, parseFrontMatter(fs.readFileSync(path.join(skillsDir, e.name, "SKILL.md"), "utf8"))!.data.description.replace(/\\"/g, '"')]),
);
const phrases = (d: string) => [...d.matchAll(/(?<=^|[\s(:])'([^']+)'(?=[,.;)\s]|$)/g)].map((m) => m[1]);
const words = (s: string) => s.replace(/\.\.\./g, " … ").match(/<[^>]*>|…|[\p{L}\p{N}/._#-]+/gu) ?? [];

/** A phrase found in a sentence, word by word: a number or X/Y stands for any one word, "<...>" or "..." for any words. */
function found(phrase: string, sentence: string): boolean {
  const p = words(phrase);
  const s = words(sentence).map((w) => w.toLowerCase());
  const at = (i: number, j: number): boolean => {
    if (i === p.length) return true;
    if (p[i] === "…" || /^<.*>$/.test(p[i])) {
      for (let k = j + 1; k <= s.length; k++) if (at(i + 1, k)) return true;
      return false;
    }
    if (j >= s.length) return false;
    return (/^\d+$/.test(p[i]) || /^[XY]$/.test(p[i]) || p[i].toLowerCase() === s[j]) && at(i + 1, j + 1);
  };
  return s.some((_, j) => at(0, j));
}

/** The skills a sentence reaches; none: the main agent's fallback. */
function routeOf(sentence: string): string[] {
  const hit = Object.entries(descriptions)
    .filter(([, d]) => phrases(d).some((p) => found(p, sentence)))
    .map(([s]) => s);
  return hit.length ? hit : ["start-here"];
}

// Dutch first: what the team types; English where a colleague writes it
const ROUTES: [string, string][] = [
  ["waar begin ik", "start-here"],
  ["ga verder", "start-here"],
  ["waar was ik gebleven", "start-here"],
  ["wat heb ik gisteren gedaan", "start-here"],
  ["draag mijn werk over", "start-here"],
  ["maak een story voor de export", "story"],
  ["verfijn deze bug", "story"],
  ["werk story 123 uit", "story"],
  ["start story 123", "story"],
  ["Begin aan story 731", "story"],
  ["start met de story", "story"],
  ["rond story 123 af", "story"],
  ["pak story 123 op", "story"],
  ["ik wil story 52 doen", "code"],
  ["verwerk mijn opname", "story"],
  ["commit mijn wijzigingen", "code"],
  ["commit en push", "code"],
  ["implementeer deze story", "code"],
  ["volg de richtlijnen", "code"],
  ["maak een PR", "pr"],
  ["werk de PR bij", "pr"],
  ["is de pipeline groen", "pr"],
  ["voeg bewijs toe", "pr"],
  ["verwerk de comments", "review"],
  ["Verwerk de review-comments op mijn PR", "review"],
  ["review PR 42", "review"],
  ["bekijk deze PR", "review"],
  ["waarom is de pipeline rood", "pipeline"],
  ["de build faalt", "pipeline"],
  ["schrijf een pipeline", "pipeline"],
  ["waar zag ik deze fout eerder", "pipeline"],
  ["test dit in Fabric", "test"],
  ["draai de Robot-tests", "test"],
  ["draai de CD lokaal", "test"],
  ["wat staat er in mijn workspace", "fabric"],
  ["draai notebook orders", "fabric"],
  ["waarom faalde de run", "fabric"],
  ["draai dbt", "dbt"],
  ["cherry-pick naar release", "repos"],
  ["werk de branch bij met main", "repos"],
  ["zoek in alle repos", "repos"],
  ["maak een release", "repos"],
  ["maak een worktree set voor story 123", "worktrees"],
  ["nieuwe branch vanaf staging", "worktrees"],
  ["ruim de worktrees op", "worktrees"],
  ["doe dit met subagents", "orchestrate"],
  ["welke branch policies", "admin"],
  ["maak een variable group", "admin"],
  ["pas team.yaml aan", "admin"],
  ["leg deze PR uit", "explain"],
  ["leer me deze repo", "explain"],
  ["documenteer dit in de wiki", "wiki"],
  ["update de wiki met de nieuwe zoekfunctie", "wiki"],
  ["maak een workshop van mijn code", "workshop"],
  ["maak een les van PR 42", "workshop"],
  ["maak een presentatie van de workshop", "powerpoint"],
  ["ik wil een PowerPoint", "powerpoint"],
  ["maak de sprint review", "sprint-review"],
  ["bereid de interne review voor", "interne-review"],
  ["teamreview van story 123", "interne-review"],
  ["kan ik in Fabric een notebook starten vanuit een pipeline", "research"],
  ["is het mogelijk om een notebook te starten", "research"],
  ["zoek uit of dit kan", "research"],
  ["where do I start", "start-here"],
  ["create a story", "story"],
  ["create a PR", "pr"],
  ["process the review", "review"],
  ["fix the build", "pipeline"],
  ["run the Robot tests", "test"],
  ["check before I push", "test"],
  ["what is in my workspace", "fabric"],
  ["run the dbt tests", "dbt"],
  ["cherry-pick to release", "repos"],
  ["explain this PR", "explain"],
  ["is it possible to start a notebook from a pipeline", "research"],
];

describe("skill routing: which skill a sentence reaches through the descriptions", () => {
  it.each(ROUTES)("%j reaches %s, and only that skill", (sentence, skill) => {
    expect(routeOf(sentence)).toEqual([skill]);
  });

  it("'maak een PR' is one command in start-here, the pr description and the pr skill's steps: pr create warns about the impact itself", () => {
    const body = (s: string) => fs.readFileSync(path.join(skillsDir, s, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
    const create = body("pr").split("### Create")[1].split("\n### ")[0];
    expect(descriptions.pr).toContain("one command: dpek pr create --summary-text");
    expect(body("start-here")).toContain("\"maak een PR\" -> `dpek pr create --summary-text");
    expect(create).toContain("dpek pr create --summary-text");
    expect(create).not.toMatch(/in parallel|dpek pr impact/);
  });
});
