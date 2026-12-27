import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as freshness from "../src/lib/e2e/freshness.js";
import { withEmptyValues } from "../src/commands/pr.js";
import { criteriaInDescription, withoutCriteria } from "../src/lib/e2e/prSection.js";
import { currentValue, emptyFields, fillDescription, resultLines, templateSpecs, withRules, type Facts } from "../src/lib/prFill.js";
import { ABOVE_SECTIONS, hasRealContent, keepFilled } from "../src/lib/prKeep.js";
import { mdToHtml } from "../src/lib/story.js";
import { LAST_MARK, parseSections, removeSection } from "../src/lib/templates.js";
import { TLDR_MARK } from "../src/lib/prTldr.js";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write, type Route } from "./helpers.js";

// What went wrong (2026-12-07): `pr create --summary-text` on a PR that existed reset filled sections; `pr fill --overwrite`
// reset "Change type: Fixed" and the release summary; `pr fill` said "nothing to write" while the validation failed on TODO
// placeholders; the criteria table and its "stays a draft" line could not be taken out; "title written by hand" on every update.

const BLOCK = "Release metadata (required for feature/* -> staging)";
// a branch template in the shape of the one that failed: TODO lines as placeholders, one field nothing can be derived for
const STAGING = `## ${BLOCK}

- Change type: TODO: Choose Added, Improved, Fixed, or Breaking
- Release summary: TODO: Explain what changed and why it matters to users
- Required user actions: TODO: List required actions, or write None
- Rollback plan: TODO: Describe how to roll back
`;
const DEFAULT = "## Samenvatting\n\n## Tests\n";
const SCRIPT = ['CHANGE_TYPES = {', '    "added": "Added",', '    "improved": "Improved",', '    "fixed": "Fixed",', '    "breaking": "Breaking",', "}"].join("\n");
const PR_BASE = "/ferron-org/test-project/_apis/git/repositories/test-repo/pullrequests";

const facts = (o: Partial<Facts> = {}): Facts => ({ branch: "bugfix/export-per-dag", commits: ["fix: export per dag"], files: ["src/export.py"], description: "", nl: false, ...o });
const specs = () => withRules(templateSpecs(STAGING, [BLOCK]), [{ path: "scripts/validate_release.py", text: SCRIPT }]);
const field = (n: string) => specs()[0].fields.find((f) => f.name === n)!;

describe("a TODO or the template's own text is an empty field", () => {
  it("currentValue: a TODO note, the template's text and <...> are empty; a real value and a default the validation accepts are not", () => {
    for (const v of ["TODO: Choose Added, Improved, Fixed, or Breaking", "todo", "todo later", "Todo: later", "TODO later", "**TODO** choose"]) expect(currentValue(`- Change type: ${v}`, field("Change type")), v).toBe("");
    expect(currentValue("- Change type: Fixed", field("Change type"))).toBe("Fixed");
    // a word that only starts with the letters, or a sentence about to-do items, is a value
    expect(currentValue("- Release summary: Todoist sync is faster.", field("Release summary"))).toBe("Todoist sync is faster.");
    expect(currentValue("- Release summary: Todo items are sorted by due date.", field("Release summary"))).toBe("Todo items are sorted by due date.");
    // the template's own text without TODO in it
    const plain = templateSpecs("## R (required)\n\n- Release summary: one sentence for the release notes\n- Required user actions: None\n")[0];
    expect(currentValue("- Release summary: One sentence for the  release notes", plain.fields[0])).toBe("");
    expect(currentValue("- Release summary: Export per day.", plain.fields[0])).toBe("Export per day.");
    // "None" in the template is a default, not a placeholder
    expect(currentValue("- Required user actions: None", plain.fields[1])).toBe("None");
    // a template text the validation lists as a value stays a value
    const ruled = withRules(templateSpecs("## R (required)\n\n- Change type: Added\n"), [{ path: "v.py", text: SCRIPT }])[0];
    expect(currentValue("- Change type: Added", ruled.fields[0])).toBe("Added");
  });

  it("fillDescription fills the TODO fields, names the one it cannot derive, and emptyFields lists what is still open", () => {
    const description = `## Samenvatting\n\nThe export writes one file per day.\n\n## ${BLOCK}\n\n${STAGING.split("\n").slice(2).join("\n")}`;
    expect(emptyFields(description, specs())).toEqual([`${BLOCK}: Change type`, `${BLOCK}: Release summary`, `${BLOCK}: Required user actions`, `${BLOCK}: Rollback plan`]);
    const r = fillDescription(description, specs(), facts({ description }));
    expect(r.description).toContain("- Change type: Fixed");
    expect(r.description).toContain("- Release summary: The export writes one file per day.");
    expect(r.description).toContain("- Required user actions: None");
    expect(r.description).toContain("- Rollback plan: TODO: Describe how to roll back");
    const lines = resultLines(r.results).join("\n");
    expect(lines).toContain('Change type: (empty: "TODO: Choose Added, Improved, Fixed, ...") -> Fixed (branch bugfix/export-per-dag, 1 of 1 commit(s) fix:; or: Added, Improved, Breaking)');
    expect(lines).toContain('Rollback plan: still empty ("TODO: Describe how to roll back" is a placeholder), no value to derive (free text); set it with --set "Rollback plan=<value>"');
    expect(emptyFields(r.description, specs())).toEqual([`${BLOCK}: Rollback plan`]);
  });

  it("overwrite changes only the fields named with --set: a filled field is never replaced by a new guess", () => {
    const description = `## Samenvatting\n\nThe export writes one file per day.\n\n## ${BLOCK}\n\n- Change type: Improved\n- Release summary: Written by hand for the release notes.\n- Required user actions: None\n- Rollback plan: Revert the PR.\n`;
    const same = fillDescription(description, specs(), facts({ description }), { overwrite: true });
    expect(same.description).toBe(description);
    expect(same.results.every((r) => r.after === undefined)).toBe(true);
    const one = fillDescription(description, specs(), facts({ description }), { overwrite: true, set: { "Change type": "fixed" } });
    expect(one.description).toContain("- Change type: Fixed");
    expect(one.description).toContain("- Release summary: Written by hand for the release notes.");
    expect(one.results.filter((r) => r.after !== undefined).map((r) => r.field)).toEqual(["Change type"]);
  });
});

describe("what a section of an existing PR keeps", () => {
  const o = { template: DEFAULT + STAGING, specs: templateSpecs(STAGING, [BLOCK]), emptyText: "n.v.t." };

  it("real content: prose and a block with one filled field; empty: nothing, the empty text, TODO, 'not run yet', the template's own text", () => {
    expect(hasRealContent("Samenvatting", "De export maakt een bestand per dag.", o)).toBe(true);
    for (const body of ["", "n.v.t.", "-", "<!-- hint -->", "TODO: write this", "Nog niet uitgevoerd.", "Not run yet."]) expect(hasRealContent("Tests", body, o), body).toBe(false);
    expect(hasRealContent(BLOCK, STAGING.split("\n").slice(2).join("\n"), o)).toBe(false);
    expect(hasRealContent(BLOCK, `${LAST_MARK}\n- Change type: Fixed\n- Release summary: TODO: Explain what changed and why it matters to users`, o)).toBe(true);
  });

  it("keepFilled: filled sections come back, empty ones take the new text, code-written ones are written anew, an own section stays above the last block", () => {
    const existing = `> **Note: 1 criterion not proven** (0/1 proven): 1. This pull request stays a draft until that is proven.\n\n## Samenvatting\n\nOud, met de hand geschreven.\n\n## Acceptance criteria\n\n| Criterion | How tested | Outcome | Link |\n|---|---|---|---|\n| A | — | Not run yet | — |\n\n## Tests\n\nNog niet uitgevoerd.\n\n## Testresultaten run 12\n\n| Test | Uitkomst |\n|---|---|\n| export | geslaagd |\n\n## Commits\n\n- oud (abc)\n\n## ${BLOCK}\n\n${LAST_MARK}\n- Change type: Fixed\n`;
    const composed = `## Samenvatting\n\nNieuw.\n\n## Tests\n\nPipeline run 15 groen.\n\n## Commits\n\n- nieuw (def)\n\n## ${BLOCK}\n\n${LAST_MARK}\n- Change type: TODO: Choose Added, Improved, Fixed, or Breaking\n`;
    const r = keepFilled(existing, composed, o);
    const body = (h: string) => parseSections(r.description).sections.find((s) => s.heading === h)?.body;
    expect(body("Samenvatting")).toBe("Oud, met de hand geschreven.");
    expect(body("Tests")).toBe("Pipeline run 15 groen.");
    expect(body("Commits")).toBe("- nieuw (def)");
    expect(body(BLOCK)).toBe(`${LAST_MARK}\n- Change type: Fixed`);
    expect(body("Testresultaten run 12")).toContain("| export | geslaagd |");
    // the criteria table and its line are dpek's: not carried over when the new description has none
    expect(r.description).not.toContain("Acceptance criteria");
    expect(r.description).not.toContain("stays a draft");
    expect(parseSections(r.description).sections.map((s) => s.heading)).toEqual(["Samenvatting", "Tests", "Commits", "Testresultaten run 12", BLOCK]);
    expect(r.kept).toEqual(["Samenvatting", BLOCK, "Testresultaten run 12"]);
  });
});

describe("taking things out of a description", () => {
  const d = "> **Note: 2 criteria not proven** (0/2 proven): 1, 2. This pull request stays a draft until that is proven.\n\n## Summary\n\nText.\n\n## Acceptance criteria\n\n| Criterion | How tested | Outcome | Link |\n|---|---|---|---|\n| A | — | Not run yet | — |\n\n## Tests\n\nRun 15 green.\n";

  it("removeSection takes one section out and keeps the rest; a heading that is not there changes nothing", () => {
    const r = removeSection(d, "tests");
    expect(r.removed).toEqual(["Tests"]);
    expect(parseSections(r.description).sections.map((s) => s.heading)).toEqual(["Summary", "Acceptance criteria"]);
    expect(r.description).toContain("stays a draft");
    expect(removeSection(d, "Rollback")).toEqual({ description: d, removed: [] });
  });

  it("withoutCriteria takes the table and the line on top out, in both languages; a hand-written criteria section only when asked", () => {
    const r = withoutCriteria(d);
    expect(r.removed).toBe(true);
    expect(r.description).toBe("## Summary\n\nText.\n\n## Tests\n\nRun 15 green.\n");
    const nl = withoutCriteria("**2/2 acceptatiecriteria bewezen**\n\n## Samenvatting\n\nTekst.\n\n## Acceptatiecriteria\n\n| Criterium | Hoe getest | Uitkomst | Link |\n|---|---|---|---|\n| A | — | Geslaagd | — |\n");
    expect(nl.description).toBe("## Samenvatting\n\nTekst.\n");
    const own = "## Summary\n\nText.\n\n## Acceptance criteria\n\nThe team's own list.\n";
    expect(withoutCriteria(own)).toEqual({ description: own, removed: false });
    expect(withoutCriteria(own, true).description).toBe("## Summary\n\nText.\n");
  });

  it("criteriaInDescription: on by default; false in team.yaml or in the user's settings.json switches it off", () => {
    expect(criteriaInDescription({}, {})).toBe(true);
    expect(criteriaInDescription({ pullRequest: { criteriaInDescription: false } }, {})).toBe(false);
    expect(criteriaInDescription({}, { pullRequest: { criteriaInDescription: false } })).toBe(false);
    expect(criteriaInDescription({}, { "pullRequest.criteriaInDescription": false })).toBe(false);
    expect(criteriaInDescription({ pullRequest: { criteriaInDescription: true } }, { pullRequest: { criteriaInDescription: true } })).toBe(true);
  });

  it('--replace-text "" survives a shell that drops the empty argument (PowerShell)', () => {
    expect(withEmptyValues(["--section", "Tests", "--replace-text"], ["--replace-text"])).toEqual(["--section", "Tests", "--replace-text", ""]);
    expect(withEmptyValues(["--replace-text", "--section", "Tests"], ["--replace-text"])).toEqual(["--replace-text", "", "--section", "Tests"]);
    expect(withEmptyValues(["--replace-text", "", "--section", "Tests"], ["--replace-text"])).toEqual(["--replace-text", "", "--section", "Tests"]);
    expect(withEmptyValues(["--replace-text", "-- not a flag"], ["--replace-text"])).toEqual(["--replace-text", "-- not a flag"]);
  });
});

/** A clone with the default and the staging template, a validation script, and a pushed bugfix branch (optionally of a story). */
function setup(o: { branch?: string; team?: string } = {}): string {
  const { dir } = makeRepo();
  write(dir, ".azuredevops/pull_request_template.md", DEFAULT);
  write(dir, ".azuredevops/pull_request_template/branches/staging.md", STAGING);
  write(dir, "scripts/validate_release.py", SCRIPT);
  write(dir, ".agents/skills/_shared/references/team.yaml", `language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: staging\n${o.team ?? ""}`);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: templates"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["checkout", "-b", "staging"]);
  sh(dir, ["push", "origin", "staging"]);
  const branch = o.branch ?? "bugfix/export-per-dag";
  sh(dir, ["checkout", "-b", branch]);
  write(dir, "src/export.py", "x = 1\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "fix: export per dag"]);
  sh(dir, ["push", "origin", branch]);
  sh(dir, ["fetch", "origin"]);
  return dir;
}

const prOf = (description: string, o: { title?: string; branch?: string } = {}) => ({ pullRequestId: 42, title: o.title ?? "Export per dag", status: "active", description, sourceRefName: `refs/heads/${o.branch ?? "bugfix/export-per-dag"}`, targetRefName: "refs/heads/staging" });
/** The routes of one existing PR: the branch's list, the PR itself, its patch and the properties dpek keeps on it. */
function prRoutes(pr: ReturnType<typeof prOf>, patched: any[], props: any[], stored: Record<string, string> = {}): Route[] {
  return [
    { match: new RegExp(PR_BASE + "\\?.*searchCriteria"), respond: () => ({ body: { value: [pr] } }) },
    { match: new RegExp(PR_BASE + "/42\\?"), respond: () => ({ body: pr }) },
    { method: "PATCH", match: new RegExp(PR_BASE + "/42\\?"), respond: (c) => (patched.push(c.body), { body: { pullRequestId: 42, ...c.body } }) },
    { match: /pullRequests\/42\/properties/, respond: () => ({ body: { value: Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, { $value: v }])) } }) },
    { method: "PATCH", match: /pullRequests\/42\/properties/, respond: (c) => (props.push(c.body), { body: {} }) },
    { match: /repositories\/test-repo\?/, respond: () => ({ body: { id: "repo-1", project: { id: "proj-1" } } }) },
    { match: /policy\/evaluations\?/, respond: () => ({ body: { value: [] } }) },
    { match: /pullRequests\/42\/commits/, respond: () => ({ body: { value: [{ commitId: "c1", comment: "fix: export per dag" }] } }) },
    { match: /pullrequests\/42\/threads/i, respond: () => ({ body: { value: [] } }) },
  ];
}

const FILLED = `## Samenvatting\n\nWritten by the author: the export writes one file per day.\n\n## Tests\n\n| Test | Outcome |\n|---|---|\n| integration run 15 | passed |\n\n## ${BLOCK}\n\n${LAST_MARK}\n- Change type: Improved\n- Release summary: TODO: Explain what changed and why it matters to users\n- Required user actions: None\n- Rollback plan: Revert the pull request.\n`;

describe("dpek pr create on a branch that has a pull request already", () => {
  it("keeps every filled section, fills only what is empty (a TODO field), and says what it kept", async () => {
    const dir = setup();
    const patched: any[] = [];
    const { ctx, lines } = ctxFor(dir, fakeFetch(prRoutes(prOf(FILLED), patched, [])).fn);
    expect(await main(["pr", "create", "--target", "staging", "--summary-text", "A new summary the agent typed."], ctx, commands)).toBe(0);
    const d: string = patched[0].description;
    expect(d).toContain("Written by the author: the export writes one file per day.");
    expect(d).not.toContain("A new summary the agent typed.");
    expect(d).toContain("| integration run 15 | passed |");
    // the block: the filled fields stay as they were (also the change type, which the branch name would guess differently)
    expect(d).toContain("- Change type: Improved");
    expect(d).toContain("- Rollback plan: Revert the pull request.");
    // the TODO field counts as empty and is filled
    expect(d).toContain("- Release summary: Written by the author: the export writes one file per day.");
    expect(d).not.toContain("TODO");
    expect(parseSections(d).sections.at(-1)!.heading).toBe(BLOCK);
    const out = lines.join("\n");
    expect(out).toContain("PR !42 updated");
    expect(out).toContain(`kept (already filled in the PR): Samenvatting, Tests, ${BLOCK}`);
    expect(out).toContain('your new text for "Samenvatting" was NOT written, the PR\'s own text stays (replace one: dpek pr update --section "Samenvatting" --replace-file <file>; all: dpek pr create --overwrite-sections)');
    expect(out).not.toContain("required and empty");
  });

  it("a field nothing can be derived for stays 'required and empty', named with the command; --overwrite-sections writes all sections anew", async () => {
    const dir = setup();
    const patched: any[] = [];
    const open = FILLED.replace("- Rollback plan: Revert the pull request.", "- Rollback plan: TODO: Describe how to roll back");
    const first = ctxFor(dir, fakeFetch(prRoutes(prOf(open), patched, [])).fn);
    expect(await main(["pr", "create", "--target", "staging"], first.ctx, commands)).toBe(0);
    expect(first.lines.join("\n")).toContain(`required and empty: ${BLOCK} (fill with: dpek pr fill --section "${BLOCK}"`);
    expect(patched[0].description).toContain("- Change type: Improved");
    const again = ctxFor(dir, fakeFetch(prRoutes(prOf(FILLED), patched, [])).fn);
    expect(await main(["pr", "create", "--target", "staging", "--summary-text", "A new summary the agent typed.", "--overwrite-sections"], again.ctx, commands)).toBe(0);
    const d: string = patched[1].description;
    expect(d).toContain("A new summary the agent typed.");
    expect(d).not.toContain("Written by the author");
    expect(d).toContain("- Change type: Fixed");
    expect(again.lines.join("\n")).not.toContain("kept (already filled");
  });
});

describe("dpek pr fill", () => {
  it("fills TODO placeholders; a field without a value is named with its command, never 'nothing to write'", async () => {
    const dir = setup();
    const patched: any[] = [];
    const todo = `## Samenvatting\n\nThe export writes one file per day.\n\n## Tests\n\nNot run yet.\n\n## ${BLOCK}\n\n${STAGING.split("\n").slice(2).join("\n")}`;
    const { ctx, lines } = ctxFor(dir, fakeFetch(prRoutes(prOf(todo), patched, [])).fn);
    expect(await main(["pr", "fill", "--pr", "42"], ctx, commands)).toBe(0);
    expect(patched[0].description).toContain("- Change type: Fixed");
    expect(patched[0].description).toContain("- Release summary: The export writes one file per day.");
    expect(lines.join("\n")).toContain('Rollback plan: still empty ("TODO: Describe how to roll back" is a placeholder)');
    // the same PR after that fill: only the field without a value is left, and the answer says how to set it
    const rest = ctxFor(dir, fakeFetch(prRoutes(prOf(patched[0].description), patched, [])).fn);
    expect(await main(["pr", "fill", "--pr", "42"], rest.ctx, commands)).toBe(0);
    const out = rest.lines.join("\n");
    expect(out).not.toContain("nothing to write");
    expect(out).toContain('1 field(s) still empty: Rollback plan; set each: dpek pr fill --pr 42 --set "Rollback plan=<value>"');
    expect(patched).toHaveLength(1);
  });

  it("--overwrite changes only the field named with --set; without --set it changes nothing and says so", async () => {
    const dir = setup();
    const patched: any[] = [];
    const full = FILLED.replace("TODO: Explain what changed and why it matters to users", "Written by hand for the release notes.");
    const one = ctxFor(dir, fakeFetch(prRoutes(prOf(full), patched, [])).fn);
    expect(await main(["pr", "fill", "--pr", "42", "--overwrite", "--set", "Change type=Fixed"], one.ctx, commands)).toBe(0);
    expect(patched[0].description).toContain("- Change type: Fixed");
    expect(patched[0].description).toContain("- Release summary: Written by hand for the release notes.");
    expect(patched[0].description).toContain("- Rollback plan: Revert the pull request.");
    const none = ctxFor(dir, fakeFetch(prRoutes(prOf(full), patched, [])).fn);
    expect(await main(["pr", "fill", "--pr", "42", "--overwrite"], none.ctx, commands)).toBe(0);
    expect(patched).toHaveLength(1);
    expect(none.lines.join("\n")).toContain('--overwrite changes only the fields you name: add --set "<field>=<value>" per field; the filled fields are kept');
  });

  it("pr checks and pr explain name the template fields that are still empty", async () => {
    const dir = setup();
    const open = FILLED.replace("- Rollback plan: Revert the pull request.", "- Rollback plan: TODO: Describe how to roll back");
    const routes = [...prRoutes(prOf(open), [], []), { match: /pullrequests\/42\/iterations/i, respond: () => ({ body: { value: [] } }) }, { match: /build\/builds/, respond: () => ({ body: { value: [] } }) }];
    const checks = ctxFor(dir, fakeFetch(routes).fn);
    expect(await main(["pr", "checks", "--pr", "42"], checks.ctx, commands)).toBe(0);
    const line = `Template fields still empty (2): ${BLOCK}: Release summary; ${BLOCK}: Rollback plan. Fill them: dpek pr fill --pr 42`;
    expect(checks.lines.join("\n")).toContain(line);
    const explain = ctxFor(dir, fakeFetch(routes).fn);
    expect(await main(["pr", "explain", "--pr", "42"], explain.ctx, commands)).toBe(0);
    expect(explain.lines.join("\n")).toContain(line);
  });
});

const CRITERIA_BLOCK = "## Acceptance criteria\n\n| Criterion | How tested | Outcome | Link |\n|---|---|---|---|\n| First criterion | — | Not run yet | — |\n| Second criterion | — | Not run yet | — |";
const BANNER = "> **Note: 2 criteria not proven** (0/2 proven): 1, 2. This pull request stays a draft until that is proven.";
const WITH_CRITERIA = `${BANNER}\n\n## Samenvatting\n\nThe export writes one file per day.\n\n${CRITERIA_BLOCK}\n\n## Tests\n\n| Test | Outcome |\n|---|---|\n| integration run 15 | passed |\n`;

describe("dpek pr update: sections and the criteria block out", () => {
  it("--remove-section removes the section (repeatable); a heading that is not there is one line and exit 0", async () => {
    const dir = setup();
    const patched: any[] = [];
    const { ctx, lines } = ctxFor(dir, fakeFetch(prRoutes(prOf(FILLED), patched, [])).fn);
    expect(await main(["pr", "update", "--pr", "42", "--remove-section", "Tests", "--remove-section", "Rollback"], ctx, commands)).toBe(0);
    expect(parseSections(patched[0].description).sections.map((s) => s.heading)).toEqual(["Samenvatting", BLOCK]);
    const out = lines.join("\n");
    expect(out).toContain("removed section Tests");
    expect(out).toContain(`section "Rollback" is not in PR !42: nothing removed (its sections: Samenvatting, ${BLOCK})`);
    const gone = ctxFor(dir, fakeFetch(prRoutes(prOf(FILLED), patched, [])).fn);
    expect(await main(["pr", "update", "--pr", "42", "--remove-section", "Rollback"], gone.ctx, commands)).toBe(0);
    expect(patched).toHaveLength(1);
    expect(gone.lines.join("\n")).toContain('PR !42: section "Rollback" is not in PR !42: nothing removed');
    expect(gone.errs).toEqual([]);
  });

  it('--replace-text "" empties the section: it gets the team\'s empty-section text', async () => {
    const dir = setup();
    const patched: any[] = [];
    const { ctx } = ctxFor(dir, fakeFetch(prRoutes(prOf(FILLED), patched, [])).fn);
    // as PowerShell passes it: the empty argument is gone
    expect(await main(["pr", "update", "--pr", "42", "--section", "Tests", "--replace-text"], ctx, commands)).toBe(0);
    expect(parseSections(patched[0].description).sections.find((s) => s.heading === "Tests")!.body).toBe("-");
    expect(patched[0].description).toContain("Written by the author");
  });

  it("--no-criteria takes the table and the 'stays a draft' line out and remembers it on the PR; naming the heading with --remove-section does the same", async () => {
    for (const args of [["--no-criteria"], ["--remove-section", "Acceptance criteria"]]) {
      const dir = setup();
      const patched: any[] = [];
      const props: any[] = [];
      const { ctx, lines } = ctxFor(dir, fakeFetch(prRoutes(prOf(WITH_CRITERIA), patched, props)).fn);
      expect(await main(["pr", "update", "--pr", "42", ...args], ctx, commands)).toBe(0);
      expect(patched[0].description).not.toContain("Acceptance criteria");
      expect(patched[0].description).not.toContain("stays a draft");
      expect(patched[0].description).toContain("| integration run 15 | passed |");
      expect(props.flat()).toContainEqual({ op: "add", path: "/dpek.criteria", value: "off" });
      expect(lines.join("\n")).toContain("criteria block removed (it stays out of this PR; back: dpek pr update --criteria)");
    }
  });

  it("team.yaml pullRequest.criteriaInDescription: false: any update takes an older criteria block out", async () => {
    const dir = setup({ team: "pullRequest:\n  criteriaInDescription: false\n" });
    const patched: any[] = [];
    const { ctx, lines } = ctxFor(dir, fakeFetch(prRoutes(prOf(WITH_CRITERIA), patched, [])).fn);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Samenvatting", "--replace-text", "The export writes one file per calendar day."], ctx, commands)).toBe(0);
    expect(patched[0].description).not.toContain("Acceptance criteria");
    expect(patched[0].description).not.toContain("stays a draft");
    expect(lines.join("\n")).toContain("criteria block removed (pullRequest.criteriaInDescription: false)");
  });
});

describe("dpek pr create: the criteria in the PR text", () => {
  const BRANCH = "feature/77-export";
  const story: Route = { match: /wit\/workitems\/77/i, respond: () => ({ body: { id: 77, rev: 1, fields: { "System.Title": "Export per day", "System.WorkItemType": "User Story", "System.State": "Active", "Microsoft.VSTS.Common.AcceptanceCriteria": mdToHtml("1. First criterion\n\n2. Second criterion") }, relations: [] } }) };
  const old = `## Samenvatting\n\nThe export writes one file per day.\n\n## Tests\n\nNot run yet.\n`;
  const routes = (patched: any[], stored: Record<string, string> = {}) => [story, { match: /pullRequests\/42\/workitems/, respond: () => ({ body: { value: [{ id: "77" }] } }) }, ...prRoutes(prOf(old, { branch: BRANCH }), patched, [], stored)];

  it("unproven criteria: a valid table and one neutral count in the PR, the open ones named in the answer; no stop and no draft for it", async () => {
    const dir = setup({ branch: BRANCH });
    const patched: any[] = [];
    const t = ctxFor(dir, fakeFetch(routes(patched)).fn);
    expect(await main(["pr", "create", "--target", "staging"], t.ctx, commands)).toBe(0);
    const d: string = patched[0].description;
    // on top the TL;DR (lib/prTldr.ts) with the same count as a check, then the count line of the criteria
    expect(d.split("\n\n").slice(0, 2)).toEqual([`${TLDR_MARK}\n> **TL;DR** The export writes one file per day.\n> \u23f3 0 of 2 criteria proven`, "**0/2 acceptance criteria proven**"]);
    expect(d).toContain("## Acceptance criteria\n\n| Criterion | How tested | Outcome | Link |\n|---|---|---|---|\n| First criterion |");
    expect(d).toContain("\n| Second criterion |");
    // nothing in the PR text warns or says it stays a draft, and dpek does not make it one
    expect(d).not.toMatch(/not proven|stays a draft|Note:/);
    expect(patched[0].isDraft).toBeUndefined();
    const out = t.lines.join("\n");
    expect(out).toContain("criteria 0/2 proven");
    expect(out).toContain('criteria not proven yet: 1, 2 (said here only, not in the PR text; record one: dpek criteria record --id 77 --criterion <n> --result pass --evidence "<link>")');
  });

  it("a story without criteria: no criteria section and no line at all (never a header without rows)", async () => {
    const dir = setup({ branch: BRANCH });
    const patched: any[] = [];
    const bare: Route = { match: /wit\/workitems\/77/i, respond: () => ({ body: { id: 77, rev: 1, fields: { "System.Title": "Export per day", "System.WorkItemType": "User Story", "System.State": "Active" }, relations: [] } }) };
    // the PR has the broken section of an older version: only the header line
    const broken = `## Samenvatting\n\nThe export writes one file per day.\n\n## Acceptance criteria\n\n| Criterion |\n\n## Tests\n\nNot run yet.\n`;
    const t = ctxFor(dir, fakeFetch([bare, ...prRoutes(prOf(broken, { branch: BRANCH }), patched, [])]).fn);
    expect(await main(["pr", "create", "--target", "staging"], t.ctx, commands)).toBe(0);
    expect(patched[0].description).not.toMatch(/Acceptance criteria|Criterion|proven/);
    expect(patched[0].description).toContain("The export writes one file per day.");
    // and an update of such a PR takes the broken section out as well
    const u = ctxFor(dir, fakeFetch([bare, ...prRoutes(prOf(broken, { branch: BRANCH }), patched, [])]).fn);
    expect(await main(["pr", "update", "--pr", "42", "--section", "Samenvatting", "--replace-text", "The export writes one file per calendar day."], u.ctx, commands)).toBe(0);
    expect(patched[1].description).not.toMatch(/Acceptance criteria|Criterion/);
  });

  it("commit --pr respects the same criteria gate as pr create and accepts an explicit draft", async () => {
    const dir = setup({ branch: BRANCH, team: "pullRequest:\n  draftUntilCriteriaProven: true\n" });
    const patched: any[] = [];
    const gate = ctxFor(dir, fakeFetch(routes(patched)).fn);
    const args = ["commit", "--pr", "--target", "staging", "--subject", "export per dag"];
    write(dir, "pending.txt", "not yet published\n");
    const state = () => [sh(dir, ["show-ref"]), sh(dir, ["status", "--porcelain"]), sh(dir, ["ls-remote", "--heads", "origin"])];
    const before = state();
    expect(await main(args, gate.ctx, commands)).toBe(5);
    expect(state()).toEqual(before);
    expect(patched).toEqual([]);
    const draft = ctxFor(dir, fakeFetch(routes(patched)).fn);
    expect(await main([...args, "--draft"], draft.ctx, commands)).toBe(0);
    expect(patched[0].isDraft).toBe(true);
  });

  it("keeps the existing draft on a retry without repeating --draft, including the manual-test hint", async () => {
    const dir = setup({ branch: BRANCH, team: "pullRequest:\n  draftUntilCriteriaProven: true\n" });
    const patched: any[] = [];
    const pr = { ...prOf(old, { branch: BRANCH }), isDraft: true };
    const f = fakeFetch([story, { match: /pullRequests\/42\/workitems/, respond: () => ({ body: { value: [{ id: "77" }] } }) }, ...prRoutes(pr, patched, [])]);
    const draft = ctxFor(dir, f.fn);
    expect(await main(["commit", "--pr", "--target", "staging", "--subject", "export per dag"], draft.ctx, commands)).toBe(0);
    expect(patched.every((patch) => patch.isDraft === undefined)).toBe(true);
    expect(draft.lines.join("\n")).toContain("after a manual check");
    expect(draft.lines.join("\n")).not.toContain("--from-run");
  });

  const gateTeam = "pullRequest:\n  draftUntilCriteriaProven: true\n";
  const denied: Route = { match: /wit\/workitems\/77/i, respond: () => ({ status: 403, body: { message: "no access" } }) };

  it("uses the same story snapshot for the pending test and the criteria table", async () => {
    const dir = setup({ branch: BRANCH });
    const patched: any[] = [];
    const t = ctxFor(dir, fakeFetch(routes(patched)).fn);
    const reads = vi.spyOn(freshness, "snapshot");
    try {
      expect(await main(["pr", "create", "--target", "staging"], t.ctx, commands)).toBe(0);
      expect(patched[0].description).toContain("0/2 acceptance criteria proven");
      expect(t.lines.join("\n")).toContain("after a manual check");
      expect(reads).toHaveBeenCalledTimes(1);
    } finally { reads.mockRestore(); }
  });

  it("a failed or malformed work-item read is not proof of an empty story, even when the PR hides its table", async () => {
    const dir = setup({ branch: BRANCH, team: gateTeam + "  criteriaInDescription: false\n" });
    const state = () => [sh(dir, ["show-ref"]), sh(dir, ["status", "--porcelain"]), sh(dir, ["ls-remote", "--heads", "origin"])];
    write(dir, "pending.txt", "not yet published\n");
    const before = state();
    for (const r of [denied, { match: denied.match, respond: () => ({ body: {} }) }]) {
      for (const args of [["pr", "create"], ["commit", "--pr", "--subject", "export per dag"]]) {
        const patched: any[] = [];
        const f = fakeFetch([r, ...routes(patched)]);
        const t = ctxFor(dir, f.fn);
        expect(await main([...args, "--target", "staging"], t.ctx, commands)).toBe(1);
        expect(t.errs.join("\n")).toContain("Could not verify the acceptance criteria of story 77");
        expect(patched).toEqual([]);
        expect(state()).toEqual(before);
      }
    }
  });

  it("an unreadable story still permits previews, drafts, explicit choices and teams without the check", async () => {
    const dir = setup({ branch: BRANCH, team: gateTeam });
    const ungated = setup({ branch: BRANCH });
    for (const [cwd, choice] of [[dir, "--dry-run"], [dir, "--draft"], [dir, "--anyway"], [ungated, ""]]) {
      const patched: any[] = [];
      const t = ctxFor(cwd, fakeFetch([denied, ...routes(patched)]).fn);
      expect(await main(["pr", "create", "--target", "staging", ...choice ? [choice] : []], t.ctx, commands), t.errs.join("\n")).toBe(0);
      if (choice === "--dry-run") expect(patched).toEqual([]);
      else {
        expect(patched).toHaveLength(1);
        expect(!!patched[0].isDraft).toBe(choice === "--draft");
      }
    }
  });

  it("an existing draft stays a draft on commit --pr even when proof cannot be read", async () => {
    const dir = setup({ branch: BRANCH, team: gateTeam });
    const patched: any[] = [];
    const pr = { ...prOf(old, { branch: BRANCH }), isDraft: true };
    const t = ctxFor(dir, fakeFetch([denied, ...prRoutes(pr, patched, []), ...routes(patched)]).fn);
    expect(await main(["commit", "--pr", "--target", "staging", "--subject", "export per dag"], t.ctx, commands), t.errs.join("\n")).toBe(0);
    expect(patched.length).toBeGreaterThan(0);
    expect(patched.every((p) => p.isDraft !== false)).toBe(true);
  });

  it("commit --pr takes an explicit --anyway after exit 5, keeps the true count and rejects conflicting choices", async () => {
    const dir = setup({ branch: BRANCH, team: gateTeam });
    const patched: any[] = [];
    write(dir, "pending.txt", "pending change\n");
    const before = sh(dir, ["rev-parse", "HEAD"]);
    const run = async (...flags: string[]) => {
      const t = ctxFor(dir, fakeFetch(routes(patched)).fn);
      const code = await main(["commit", "--subject", "export per dag", ...flags], t.ctx, commands);
      return { code, err: t.errs.join("\n") };
    };
    expect(await run("--anyway")).toMatchObject({ code: 1, err: expect.stringContaining("--anyway") });
    expect(await run("--pr", "--draft", "--anyway")).toMatchObject({ code: 1, err: expect.stringContaining("either") });
    expect(await run("--pr")).toMatchObject({ code: 5, err: expect.stringContaining("--anyway") });
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(before);
    expect(patched).toEqual([]);
    expect(await run("--pr", "--anyway")).toMatchObject({ code: 0 });
    expect(sh(dir, ["rev-parse", "HEAD"])).not.toBe(before);
    expect(patched[0].isDraft).not.toBe(true);
    expect(patched[0].description).toContain("0/2 acceptance criteria proven");
  });

  it("refuses contradictory draft and publish-anyway choices before contacting Azure or changing Git", async () => {
    const dir = setup({ branch: BRANCH, team: gateTeam });
    const before = sh(dir, ["ls-remote", "--heads", "origin"]);
    const patched: any[] = [];
    const http = fakeFetch(routes(patched));
    const t = ctxFor(dir, http.fn);
    expect(await main(["pr", "create", "--target", "staging", "--draft", "--anyway"], t.ctx, commands)).toBe(1);
    expect(t.errs.join("\n")).toContain("choose either --draft or --anyway");
    expect(sh(dir, ["ls-remote", "--heads", "origin"])).toBe(before);
    expect(http.calls).toEqual([]);
  });

  it("honors a first explicit --anyway without converting missing criteria or body prose into proof", async () => {
    const dir = setup({ branch: BRANCH, team: gateTeam });
    const body = join(dir, "proof.md");
    writeFileSync(body, "## Tests\n\nInput: Monday. Observed: one output row.\n");
    const patched: any[] = [];
    const run = async (...choice: string[]) => {
      const t = ctxFor(dir, fakeFetch(routes(patched)).fn);
      return main(["pr", "create", "--target", "staging", "--body-file", body, ...choice], t.ctx, commands);
    };
    expect(await run("--anyway")).toBe(0);
    expect(patched[0].isDraft).not.toBe(true);
    expect(patched[0].description).toContain("0/2 acceptance criteria proven");
    expect(await run()).toBe(5);
    expect(patched).toHaveLength(1);
  });

  it("team.yaml pullRequest.draftUntilCriteriaProven: true brings the stop back (exit 5; --draft makes the draft)", async () => {
    const dir = setup({ branch: BRANCH, team: "pullRequest:\n  draftUntilCriteriaProven: true\n" });
    const patched: any[] = [];
    const gate = ctxFor(dir, fakeFetch(routes(patched)).fn);
    expect(await main(["pr", "create", "--target", "staging"], gate.ctx, commands)).toBe(5);
    expect(patched).toEqual([]);
    const draft = ctxFor(dir, fakeFetch(routes(patched)).fn);
    expect(await main(["pr", "create", "--target", "staging", "--draft"], draft.ctx, commands)).toBe(0);
    expect(patched[0].isDraft).toBe(true);
    expect(patched[0].description).not.toMatch(/stays a draft/);
  });

  it("a PR that remembers --no-criteria, the team's setting and the user's setting each keep the block out; the count stays in the answer", async () => {
    const cases: { name: string; team?: string; stored?: Record<string, string>; settings?: string }[] = [
      { name: "PR property", stored: { "dpek.criteria": "off" } },
      { name: "team.yaml", team: "pullRequest:\n  criteriaInDescription: false\n" },
      { name: "settings.json", settings: JSON.stringify({ pullRequest: { criteriaInDescription: false } }) },
    ];
    for (const c of cases) {
      const dir = setup({ branch: BRANCH, team: c.team });
      const patched: any[] = [];
      const t = ctxFor(dir, fakeFetch(routes(patched, c.stored)).fn);
      if (c.settings) writeFileSync(join(t.ctx.env.DPEK_CONFIG_HOME!, "settings.json"), c.settings);
      expect(await main(["pr", "create", "--target", "staging"], t.ctx, commands), c.name).toBe(0);
      expect(patched[0].description, c.name).not.toContain("First criterion");
      expect(patched[0].description, c.name).not.toMatch(/proven|Acceptance criteria/);
      expect(t.lines.join("\n"), c.name).toContain("criteria 0/2 proven");
    }
  });
});

describe("text without ## headings never takes the place of a description that has sections", () => {
  const PROSE = "Deze PR zet de export om naar een dagelijkse run.\n\nGetest in DEV op 10 december: 100 rijen, gelijk aan de bron. Zie https://example.com/run/9.\n";
  const bodyFile = (dir: string, text: string): string => {
    write(dir, "../body.md", text);
    return join(dir, "..", "body.md");
  };

  it("pr update --body-file without a ## section: refused before anything is written, with the PR's headings and the way out", async () => {
    const dir = setup();
    for (const text of ["De export gaat voortaan per dag.\n", "### Samenvatting\n\nDe export gaat voortaan per dag.\n\n### Tests\n\nRun 16.\n"]) {
      const patched: any[] = [];
      const { ctx, errs } = ctxFor(dir, fakeFetch(prRoutes(prOf(FILLED), patched, [])).fn);
      expect(await main(["pr", "update", "--pr", "42", "--body-file", bodyFile(dir, text)], ctx, commands)).toBe(1);
      expect(patched).toEqual([]);
      expect(errs.join("\n")).toMatch(/has no "## <heading>" section.*Samenvatting, Tests.*nothing written.*dpek pr update --section "Samenvatting" --replace-file/i);
    }
  });

  it("pr update --body-file without a ## section still replaces a description that has no sections itself, and --as-is replaces any", async () => {
    const dir = setup();
    const plain: any[] = [];
    const a = ctxFor(dir, fakeFetch(prRoutes(prOf(PROSE), plain, [])).fn);
    expect(await main(["pr", "update", "--pr", "42", "--body-file", bodyFile(dir, "De export gaat voortaan per dag.\n")], a.ctx, commands)).toBe(0);
    expect(plain[0].description).toBe(`${TLDR_MARK}\n> **TL;DR** De export gaat voortaan per dag.\n\nDe export gaat voortaan per dag.\n`);
    const asIs: any[] = [];
    const b = ctxFor(dir, fakeFetch(prRoutes(prOf(FILLED), asIs, [])).fn);
    expect(await main(["pr", "update", "--pr", "42", "--as-is", "--body-file", bodyFile(dir, "De export gaat voortaan per dag.\n")], b.ctx, commands)).toBe(0);
    expect(asIs[0].description).toBe(`${TLDR_MARK}\n> **TL;DR** De export gaat voortaan per dag.\n\nDe export gaat voortaan per dag.\n`);
  });

  it("pr update --body-file with a paragraph above its first heading: the sections are merged and the paragraph is named as not written", async () => {
    const dir = setup();
    const patched: any[] = [];
    const { ctx, errs } = ctxFor(dir, fakeFetch(prRoutes(prOf(FILLED), patched, [])).fn);
    expect(await main(["pr", "update", "--pr", "42", "--body-file", bodyFile(dir, "Een inleiding zonder kop.\n\n## Tests\n\nRun 16 passed.\n")], ctx, commands)).toBe(0);
    expect(patched[0].description).toContain("Run 16 passed.");
    expect(patched[0].description).toContain("Written by the author: the export writes one file per day.");
    expect(errs.join("\n")).toContain('warning: the text above the first "## " heading of the body file belongs to no section and was not written');
  });

  it("pr update --body-file with a paragraph above its first heading goes where pr create puts it: on top of the first section of the body an author writes", async () => {
    const dir = setup();
    const patched: any[] = [];
    const { ctx, errs } = ctxFor(dir, fakeFetch(prRoutes(prOf(FILLED), patched, [])).fn);
    const body = "# Export per dag\n\nEen inleiding zonder kop.\n\n## Tests\n\nRun 16 passed.\n\n## Samenvatting\n\nDe export schrijft een bestand per dag.\n";
    expect(await main(["pr", "update", "--pr", "42", "--body-file", bodyFile(dir, body)], ctx, commands)).toBe(0);
    expect(parseSections(patched[0].description).sections.find((s) => s.heading === "Samenvatting")?.body).toBe("Een inleiding zonder kop.\n\nDe export schrijft een bestand per dag.");
    expect(parseSections(patched[0].description).sections.find((s) => s.heading === "Tests")?.body).toBe("Run 16 passed.");
    // a title line above it is no text of a section (the PR has a title of its own)
    expect(patched[0].description).not.toContain("Export per dag");
    expect(errs.join("\n")).not.toContain("belongs to no section");
  });

  it("keepFilled: a description written as plain text stays, as the text of the first section an author fills", () => {
    const composed = `## Commits\n\n- fix: export per dag (abc)\n\n## Samenvatting\n\nNieuw.\n\n## Tests\n\nNot run yet.\n`;
    const r = keepFilled(PROSE, composed, { emptyText: "-" });
    expect(parseSections(r.description).sections.map((x) => x.heading)).toEqual(["Commits", "Samenvatting", "Tests"]);
    expect(parseSections(r.description).sections[1].body).toBe(PROSE.trim());
    expect(r.kept).toEqual(["Samenvatting"]);
    // nothing written there, or only the empty text: nothing to keep
    for (const empty of ["", "\n", "-", "<!-- hint -->"]) expect(keepFilled(empty, composed, { emptyText: "-" })).toEqual({ description: composed, kept: [] });
  });

  it("pr create on a branch whose PR someone described in plain text: that text stays and the answer says the new text was not written", async () => {
    const dir = setup();
    const patched: any[] = [];
    const { ctx, lines } = ctxFor(dir, fakeFetch(prRoutes(prOf(PROSE), patched, [])).fn);
    expect(await main(["pr", "create", "--target", "staging", "--summary-text", "De export gaat voortaan per dag."], ctx, commands)).toBe(0);
    const d: string = patched[0].description;
    expect(d).toContain("Zie https://example.com/run/9.");
    expect(d).toContain("## Samenvatting\n\nDeze PR zet de export om naar een dagelijkse run.");
    expect(d).not.toContain("De export gaat voortaan per dag.");
    const out = lines.join("\n");
    expect(out).toContain("kept (already filled in the PR): Samenvatting");
    expect(out).toContain('your new text for "Samenvatting" was NOT written');
  });

  it("pr update --body-file without a ## section names only sections an author fills, and on a PR with only sections dpek writes it is the text above them", async () => {
    const dir = setup();
    const refused: any[] = [];
    const a = ctxFor(dir, fakeFetch(prRoutes(prOf("## Commits\n\n- fix: export per dag (abc1234)\n\n## Samenvatting\n\nWritten by the author.\n"), refused, [])).fn);
    expect(await main(["pr", "update", "--pr", "42", "--body-file", bodyFile(dir, "De export gaat voortaan per dag.\n")], a.ctx, commands)).toBe(1);
    expect(refused).toEqual([]);
    expect(a.errs.join("\n")).toContain('(its sections: Samenvatting): nothing written. One section: dpek pr update --section "Samenvatting"');
    // a PR made from a template without ## sections: the checklist and the text above, the commit list dpek writes
    const patched: any[] = [];
    const b = ctxFor(dir, fakeFetch(prRoutes(prOf(CHECKED), patched, [])).fn);
    expect(await main(["pr", "update", "--pr", "42", "--body-file", bodyFile(dir, "De export gaat voortaan per dag.\n")], b.ctx, commands)).toBe(0);
    expect(patched[0].description).toBe(`${TLDR_MARK}\n> **TL;DR** De export gaat voortaan per dag.\n\nDe export gaat voortaan per dag.\n\n## Commits\n\n- fix: export per dag (abc1234)\n`);
    expect(b.lines.join("\n")).toContain("text above the sections");
  });

  it("keepFilled: the text above the sections someone wrote stays (boxes ticked, a test link); the criteria count line on top is the new one", () => {
    const composed = `**1/2 acceptance criteria proven**\n\n${CHECKLIST}\nThe export runs per day.\n\nAB#1234\n\n## Commits\n\n- fix: export per dag (abc1234)\n- fix: header (def5678)\n`;
    const r = keepFilled(`**0/2 acceptance criteria proven**\n\n${CHECKED}`, composed, { template: CHECKLIST });
    expect(r.kept).toEqual([ABOVE_SECTIONS]);
    expect(r.description).toBe(`**1/2 acceptance criteria proven**\n\n${CHECKED.split("\n\n## Commits")[0]}\n\n## Commits\n\n- fix: export per dag (abc1234)\n- fix: header (def5678)\n`);
    // only the template's own text, the story link and the count line: nothing to keep
    const plain = keepFilled(`**0/2 acceptance criteria proven**\n\n${CHECKLIST}\nAB#1234\n\n## Commits\n\n- fix: a (abc1234)\n`, composed, { template: CHECKLIST });
    expect(plain).toEqual({ description: composed, kept: [] });
    // a line typed above the sections of a PR with ## sections stays too
    const typed = keepFilled("Let op: pas na de migratie mergen.\n\n## Samenvatting\n\nX.\n", "## Samenvatting\n\nY.\n", { template: DEFAULT });
    expect(typed.description).toBe("Let op: pas na de migratie mergen.\n\n## Samenvatting\n\nX.\n");
    expect(typed.kept).toEqual([ABOVE_SECTIONS, "Samenvatting"]);
  });

  it("pr create again on a PR made from a template without ## sections: the ticked boxes and the author's lines stay, and the answer says the new text was not written", async () => {
    const { dir } = makeRepo();
    write(dir, ".azuredevops/pull_request_template.md", CHECKLIST);
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: main\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "chore: checklist template"]);
    sh(dir, ["push", "origin", "main"]);
    sh(dir, ["checkout", "-b", "bugfix/export-per-dag"]);
    write(dir, "src/export.py", "x = 1\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "fix: export per dag"]);
    const patched: any[] = [];
    const { ctx, lines } = ctxFor(dir, fakeFetch(prRoutes({ ...prOf(CHECKED), targetRefName: "refs/heads/main" }, patched, [])).fn);
    expect(await main(["pr", "create", "--summary-text", "A new summary the agent typed."], ctx, commands)).toBe(0);
    const d: string = patched[0].description;
    expect(d).toContain("- [x] Tested on DEV\n- [x] Documentation updated");
    expect(d).toContain("Tested with run 15, see https://example.com/run/15");
    expect(d).not.toContain("A new summary the agent typed.");
    expect(d).toMatch(/## Commits\n\n- fix: export per dag/);
    const out = lines.join("\n");
    expect(out).toContain(`kept (already filled in the PR): ${ABOVE_SECTIONS}`);
    expect(out).toContain("your new text above the sections was NOT written, the PR's own text stays (replace it: dpek pr update --body-file");
  });
});

const CHECKLIST = "- [ ] Tested on DEV\n- [ ] Documentation updated\n";
// what pr create wrote from that template, after the author ticked the boxes and added a line in the web UI
const CHECKED = "- [x] Tested on DEV\n- [x] Documentation updated\n\nThe export runs per day.\n\nTested with run 15, see https://example.com/run/15\n\n## Commits\n\n- fix: export per dag (abc1234)\n";
