import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { parseSections } from "../src/lib/templates.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";

// cherry-pick, port and release run write their pull request the way pr create does: the team template with the
// block of the target's branch template filled and last, the team's title pattern, the commits as the changes

const BLOCK = "Release metadata (required for feature/* -> staging)";
const STAGING = `## ${BLOCK}\n- Change type: <feature | bugfix | hotfix | config>\n- Release summary: <one sentence>\n- Required user actions: None|<...>\n`;
const TEAM = 'language: en\npullRequest:\n  title: "{storyId}: {storyTitle}"\n';

const commit = (dir: string, file: string, text: string, msg: string) => {
  write(dir, file, text);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", msg]);
  return sh(dir, ["rev-parse", "HEAD"]);
};

function setup() {
  const { dir, bare } = makeRepo();
  write(dir, ".azuredevops/pull_request_template.md", "## Summary\n\n## Changes\n\n## Tests\n");
  write(dir, ".azuredevops/pull_request_template/branches/staging.md", STAGING);
  write(dir, ".agents/skills/_shared/references/team.yaml", TEAM);
  write(dir, "app.txt", "line 1\nline 2\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: base"]);
  sh(dir, ["push", "-q", "origin", "main"]);
  sh(dir, ["push", "-q", "origin", "main:refs/heads/staging"]);
  const fix = commit(dir, "app.txt", "line 1\nline 2 fixed\n", "fix: correct line 2 AB#77");
  sh(dir, ["push", "-q", "origin", "main"]);
  sh(dir, ["fetch", "-q", "origin"]);
  return { dir, bare, fix };
}

function routes(posted: any[]): Route[] {
  return [
    { match: /wit\/workitems\/77\?/, respond: () => ({ body: { id: 77, fields: { "System.Title": "Line 2 is wrong", "System.WorkItemType": "Bug" } } }) },
    { match: /\/pullrequests\?/, respond: () => ({ body: { value: [] } }) },
    { method: "POST", match: /\/pullrequests\?/, respond: (c) => (posted.push(c.body), { body: { pullRequestId: 90 + posted.length } }) },
  ];
}

function checkDescription(d: string) {
  const heads = parseSections(d).sections.map((s) => s.heading);
  expect(heads.slice(0, 3)).toEqual(["Summary", "Changes", "Tests"]);
  expect(heads.at(-1)).toBe(BLOCK);
  expect(d).toMatch(/## Changes\n+(<!--[^>]*-->\n)?- Correct line 2/);
  expect(d).toContain("Not run yet.");
  expect(d).toContain("- Change type: bugfix");
  expect(d).toContain("- Required user actions: None");
}

describe("pull requests of cherry-pick, port and release run go through the PR engine", () => {
  it("cherry-pick to a target with a block-only branch template: the default sections, the filled block last, the team title", async () => {
    const { dir, fix } = setup();
    const posted: any[] = [];
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["cherry-pick", "--from", fix, "--to", "staging", "--summary-text", "Corrects line 2 on staging too."], ctx, commands)).toBe(0);
    expect(posted).toHaveLength(1);
    const d: string = posted[0].description;
    checkDescription(d);
    expect(d).toMatch(/## Summary\n+Corrects line 2 on staging too\./);
    expect(d).toContain("- Release summary: Corrects line 2 on staging too.");
    expect(posted[0].title).toBe("77: Line 2 is wrong");
    expect(posted[0].workItemRefs).toEqual([{ id: "77" }]);
    expect(lines.join("\n")).toContain("template fields filled: Change type=bugfix");
  });

  it("a required prose section left empty names the command that writes it, not pr fill", async () => {
    const { dir, fix } = setup();
    const posted: any[] = [];
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["cherry-pick", "--from", fix, "--to", "staging"], ctx, commands)).toBe(0);
    expect(lines.join("\n")).toContain('required and empty: Summary (fill with: dpek pr update --pr 91 --section "Summary" --replace-file <file>)');
  });

  it("release run: the same description rules for the release branch's pull request", async () => {
    const { dir, fix } = setup();
    const plan = join(tmp(), "plan.yaml");
    write(join(plan, ".."), "plan.yaml", `version: 1\nrepo: test-repo\nname: release/r1\ntargets: [staging]\nitems:\n  - {pr: 41, title: "fix: correct line 2", commit: ${fix}, story: 77}\n`);
    const posted: any[] = [];
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes(posted)).fn);
    expect(await main(["release", "run", "--plan-file", plan], ctx, commands)).toBe(0);
    expect(posted).toHaveLength(1);
    checkDescription(posted[0].description);
    expect(posted[0].title).toBe("77: Line 2 is wrong");
    expect(lines.join("\n")).toContain("staging: PR !91 created");
  });
});
