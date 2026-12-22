import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bugSections, imageUrls, inlineImages } from "../src/lib/bugFields.js";
import { bugGoal } from "../src/lib/goalBug.js";
import { suggestGoal } from "../src/lib/goalSuggest.js";
import { htmlToMd } from "../src/lib/story.js";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write, type Route } from "./helpers.js";
import { setup as storiesWorld } from "./storiesWorld.js";

// What went wrong (2026-12-07): a Bug's repro steps and its screenshot were invisible: `workitem attachments` said "has no
// attachments" (the picture was pasted into the text), `workitem get --full` left the repro steps out, `criteria status` only
// said "bugs have no acceptance criteria" while the suggested goal asked for every acceptance criterion proven.

const NL = "\n";
const REPRO = "Microsoft.VSTS.TCM.ReproSteps";
const SYSTEM = "Microsoft.VSTS.TCM.SystemInfo";
const IMG1 = "https://dev.azure.com/ferron-org/_apis/wit/attachments/img-1?fileName=image.png";
const IMG2 = "https://dev.azure.com/ferron-org/_apis/wit/attachments/img-2?fileName=image.png&download=true";
const IMG3 = "https://dev.azure.com/ferron-org/_apis/wit/attachments/img-3?fileName=after%20fix.png";
const FILE = "https://dev.azure.com/ferron-org/_apis/wit/attachments/file-1?fileName=export.log";

const bug = {
  id: 55,
  rev: 3,
  fields: {
    "System.Id": 55,
    "System.WorkItemType": "Bug",
    "System.State": "Active",
    "System.Title": "Totals are wrong",
    "System.AreaPath": "test-project",
    "System.IterationPath": "test-project\\Sprint 1",
    "System.Description": `<div>The daily export shows a wrong total.</div><img src="${IMG1}" alt="screen">`,
    [REPRO]: `<ol><li>Open the export of 24 November</li><li>Compare the total with the orders</li></ol><div>Expected: 120. Actual: 118.</div><img alt="x" src="${IMG2.replace(/&/g, "&amp;")}">`,
    [SYSTEM]: "<div>Workspace test, browser Edge</div>",
  },
  relations: [{ rel: "AttachedFile", url: FILE, attributes: { name: "export.log", resourceSize: 2048 } }],
};
const routes = (headers: Record<string, string>[] = []): Route[] => [
  { match: /wit\/workitems\/55\?/i, respond: () => ({ body: bug }) },
  { match: /wit\/workItems\/55\/comments/, respond: () => ({ body: { comments: [{ id: 4, text: `<div>After the fix:</div><img src='${IMG3}'>` }, { id: 5, text: "<div>no picture</div>" }] } }) },
  { match: /wit\/attachments\/img-/, respond: (c) => (headers.push(c.headers), { text: `PNG:${/img-\d/.exec(c.url)![0]}` }) },
];

describe("the parts of a Bug", () => {
  it("bugSections: repro steps and system info as text, only for a Bug, not what is shown already", () => {
    const s = bugSections(bug.fields, htmlToMd);
    expect(s.map((x) => x.heading)).toEqual(["Repro steps", "System info"]);
    // a numbered list stays numbered
    expect(s[0].body).toContain("1. Open the export of 24 November");
    expect(s[0].body).toContain("Expected: 120. Actual: 118.");
    expect(s[1].body).toBe("Workspace test, browser Edge");
    expect(bugSections({ ...bug.fields, "System.WorkItemType": "User Story" }, htmlToMd)).toEqual([]);
    expect(bugSections(bug.fields, htmlToMd, [], [REPRO]).map((x) => x.heading)).toEqual(["System info"]);
    expect(bugSections(bug.fields, htmlToMd, [{ heading: "Environment", body: "Workspace test,  browser Edge" }]).map((x) => x.heading)).toEqual(["Repro steps"]);
  });

  it("inlineImages: every pasted image once, with where it sits and a file name that is unique", () => {
    expect(imageUrls(`<img src="${IMG2.replace(/&/g, "&amp;")}"><img src="data:image/png;base64,AAAA">`)).toEqual([IMG2]);
    const list = inlineImages([
      { where: "description", html: String(bug.fields["System.Description"]) },
      { where: "repro steps", html: String(bug.fields[REPRO]) },
      { where: "comment #4", html: `<img src='${IMG3}'><img src="${IMG1}">` },
    ]);
    expect(list).toEqual([
      { name: "image.png", url: IMG1, in: "description" },
      { name: "image-2.png", url: IMG2, in: "repro steps" },
      { name: "after_fix.png", url: IMG3, in: "comment #4" },
    ]);
  });
});

describe("dpek workitem get / attachments on a Bug", () => {
  it("workitem get --full prints ## Repro steps and ## System info, and names the inline images with the command that saves them", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes()).fn);
    expect(await main(["workitem", "get", "--id", "55", "--full"], ctx, commands)).toBe(0);
    const out = lines.join(NL);
    expect(out).toContain("AB#55 Bug [Active] Totals are wrong");
    expect(out).toContain("The daily export shows a wrong total.");
    expect(out).toContain("## Repro steps\nOpen the export of 24 November\nCompare the total with the orders\nExpected: 120. Actual: 118.");
    expect(out).toContain("## System info\nWorkspace test, browser Edge");
    expect(out).toContain("inline images image.png (description), image-2.png (repro steps); save them: dpek workitem attachments --id 55 --inline --out <dir>");
    const j = ctxFor(dir, fakeFetch(routes()).fn);
    expect(await main(["workitem", "get", "--id", "55", "--json"], j.ctx, commands)).toBe(0);
    expect(JSON.parse(j.lines.join(NL))).toMatchObject({ type: "Bug", reproSteps: expect.stringContaining("Expected: 120"), systemInfo: "Workspace test, browser Edge", inlineImages: [{ name: "image.png", in: "description" }, { name: "image-2.png", in: "repro steps" }] });
  });

  it("a story has no such sections", async () => {
    const { dir } = makeRepo();
    const story: Route = { match: /wit\/workitems\/56\?/, respond: () => ({ body: { id: 56, fields: { ...bug.fields, "System.WorkItemType": "User Story", "System.Description": "<div>Plain</div>" }, relations: [] } }) };
    const { ctx, lines } = ctxFor(dir, fakeFetch([story]).fn);
    expect(await main(["workitem", "get", "--id", "56", "--full"], ctx, commands)).toBe(0);
    expect(lines.join(NL)).not.toContain("## Repro steps");
  });

  it("attachments lists the file and the pasted images (description, repro steps, a comment) as inline rows", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes()).fn);
    expect(await main(["workitem", "attachments", "--id", "55"], ctx, commands)).toBe(0);
    const out = lines.join(NL);
    expect(out).toMatch(/export\.log\s+attachment\s+2 KB/);
    expect(out).toMatch(/image\.png\s+inline\s+description/);
    expect(out).toMatch(/image-2\.png\s+inline\s+repro steps/);
    expect(out).toMatch(/after_fix\.png\s+inline\s+comment #4/);
    expect(out).toContain("save the inline image(s): dpek workitem attachments --id 55 --inline --out <dir>");
    const only = ctxFor(dir, fakeFetch(routes()).fn);
    expect(await main(["workitem", "attachments", "--id", "55", "--inline", "--json"], only.ctx, commands)).toBe(0);
    expect(JSON.parse(only.lines.join(NL)).map((x: { name: string; kind: string }) => [x.name, x.kind])).toEqual([["image.png", "inline"], ["image-2.png", "inline"], ["after_fix.png", "inline"]]);
  });

  it("--inline --out saves every pasted image, signed in; --download takes one by its name", async () => {
    const { dir } = makeRepo();
    const headers: Record<string, string>[] = [];
    const out = join(tmp(), "pictures");
    const { ctx, lines } = ctxFor(dir, fakeFetch(routes(headers)).fn);
    expect(await main(["workitem", "attachments", "--id", "55", "--inline", "--out", out], ctx, commands)).toBe(0);
    expect(readFileSync(join(out, "image.png"), "utf8")).toBe("PNG:img-1");
    expect(readFileSync(join(out, "image-2.png"), "utf8")).toBe("PNG:img-2");
    expect(readFileSync(join(out, "after_fix.png"), "utf8")).toBe("PNG:img-3");
    expect(headers).toHaveLength(3);
    expect(headers.every((h) => /^Basic /.test(h.Authorization ?? ""))).toBe(true);
    expect(lines.join(NL)).toContain("downloaded 3 inline image(s) of AB#55 to");
    const one = join(tmp(), "one");
    expect(await main(["workitem", "attachments", "--id", "55", "--download", "image-2.png", "--out", one], ctxFor(dir, fakeFetch(routes()).fn).ctx, commands)).toBe(0);
    expect(existsSync(join(one, "image-2.png"))).toBe(true);
  });

  it("a work item without files or pictures says so", async () => {
    const { dir } = makeRepo();
    const plain: Route = { match: /wit\/workitems\/57\?/, respond: () => ({ body: { id: 57, fields: { "System.WorkItemType": "Bug", "System.Title": "x" }, relations: [] } }) };
    const { ctx, lines } = ctxFor(dir, fakeFetch([plain]).fn);
    expect(await main(["workitem", "attachments", "--id", "57"], ctx, commands)).toBe(0);
    expect(lines.join(NL)).toBe("AB#57 has no attachments and no inline images");
  });
});

describe("dpek story show on a Bug", () => {
  it("shows the repro steps (its main text), the system info and the pasted images", async () => {
    const { dir } = makeRepo();
    const fields: Route = { match: /wit\/workitemtypes\/Bug\/fields/, respond: () => ({ body: { value: [{ referenceName: "System.Title" }, { referenceName: REPRO }, { referenceName: SYSTEM }] } }) };
    const { ctx, lines } = ctxFor(dir, fakeFetch([fields, ...routes()]).fn);
    expect(await main(["story", "show", "55"], ctx, commands)).toBe(0);
    const out = lines.join(NL);
    expect(out).toContain("Bug 55 [Bug, Active] Totals are wrong");
    expect(out).toContain("Expected: 120. Actual: 118.");
    expect(out).toContain("## System info\n\nWorkspace test, browser Edge");
    // the repro steps are the Bug's main text: not printed a second time
    expect(out.split("Expected: 120. Actual: 118.")).toHaveLength(2);
    // the same names as `workitem attachments` gives them
    expect(out).toContain("Inline images: image.png, image-2.png; save them to look at them: dpek workitem attachments --id 55 --inline --out <dir>");
  });
});

describe("a Bug has no acceptance criteria", () => {
  it("dpek criteria status on a Bug says what to use instead, in one line, and is no error", async () => {
    const t = storiesWorld();
    expect(await main(["criteria", "status", "--id", "301"], t.ctx, commands)).toBe(0);
    expect(t.errs).toEqual([]);
    expect(t.lines).toEqual([
      'AB#301 is a Bug: it has no acceptance criteria. It is done when the bug no longer reproduces: read the repro steps (dpek workitem get --id 301 --full), run them, and put the outcome in the PR (dpek pr tests add --checked "<the repro steps>" --actual "<what happens now>")',
    ]);
    const j = storiesWorld();
    expect(await main(["criteria", "status", "--id", "301", "--json"], j.ctx, commands)).toBe(0);
    expect(JSON.parse(j.lines[0])).toMatchObject({ id: 301, bug: true, total: 0, criteria: [] });
    // a story still gets its list; recording a criterion on a Bug is still refused
    const s = storiesWorld();
    expect(await main(["criteria", "status", "--id", "101"], s.ctx, commands)).toBe(0);
    expect(s.lines[0]).toMatch(/^story 101: \d+\/\d+ proven/);
    const r = storiesWorld();
    expect(await main(["criteria", "record", "--id", "301", "--criterion", "1", "--result", "pass", "--evidence", "x"], r.ctx, commands)).toBe(1);
    expect(r.errs.join(NL)).toContain("bugs have no acceptance criteria");
  });

  it("bugGoal: the criteria sentence becomes 'the bug no longer reproduces', in both languages; the rest of the goal stays", () => {
    const en = suggestGoal({ story: 77, branch: "bugfix/77-totals", target: "staging", nl: false });
    const b = bugGoal(en);
    expect(en.criteria).toContain("Every acceptance criterion of story #77 proven");
    expect(b.criteria).toContain("The bug no longer reproduces: the repro steps give the expected result (bug #77; the steps: dpek workitem get --id 77 --full)");
    expect(b.criteria.join(NL)).not.toMatch(/acceptance criterion/i);
    expect(b.criteria).toHaveLength(en.criteria.length);
    expect(b.criteria.filter((c, i) => c !== en.criteria[i])).toHaveLength(1);
    expect(b.set).toContain('--criterion "The bug no longer reproduces: the repro steps give the expected result (bug #77;');
    expect(b.set).not.toContain("Every acceptance criterion");
    expect(b.slash).toContain("the bug no longer reproduces");
    expect(b.slash).not.toContain("criteria proven");
    expect(b.text).toBe(en.text);
    const nl = bugGoal(suggestGoal({ story: 77, branch: "bugfix/77-totals", target: "staging", nl: true }));
    expect(nl.criteria).toContain("De bug reproduceert niet meer: de reprostappen geven het verwachte resultaat (bug #77; de stappen: dpek workitem get --id 77 --full)");
    expect(nl.slash).toContain("de bug reproduceert niet meer");
    expect(nl.slash).not.toContain("criteria bewezen");
  });

  it("dpek goal suggest on the branch of a Bug proposes that goal; on a story (or when the type cannot be read) the story goal", async () => {
    const { dir } = makeRepo();
    write(dir, ".agents/skills/_shared/references/team.yaml", "language: en\nrepositories:\n  - name: test-repo\n    defaultTarget: staging\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    sh(dir, ["switch", "-c", "bugfix/77-totals"]);
    const type = (t: string): Route => ({ match: /wit\/workitems\/77\?.*System\.WorkItemType/, respond: () => ({ body: { id: 77, fields: { "System.WorkItemType": t } } }) });
    const asBug = ctxFor(dir, fakeFetch([type("Bug")]).fn);
    // question 1 advises building for a Bug work item, and that choice stands for a bug; the bug's goal: reproduced first,
    // red, then green after the fix
    expect(await main(["goal", "suggest"], asBug.ctx, commands)).toBe(0);
    expect(asBug.lines.join(NL)).toContain("What do you want to do? [one] Build to a PR (recommended)");
    expect(asBug.lines.join(NL)).toContain("with for <kind>: Build to a PR = bug, ");
    asBug.lines.length = 0;
    expect(await main(["goal", "suggest", "--kind", "bug", "--with", "reproduce,pr"], asBug.ctx, commands)).toBe(0);
    const out = asBug.lines.join(NL);
    expect(out).toContain('--criterion "The bug reproduced first with a test that is red and green after the fix (#77)"');
    expect(out).toContain("/goal Bug #77 fixed (bugfix/77-totals). Done when: 1) bug reproduced and gone;");
    expect(out).not.toMatch(/acceptance criterion|criteria proven/);
    for (const r of [[type("User Story")], []]) {
      const story = ctxFor(dir, fakeFetch(r).fn);
      expect(await main(["goal", "suggest"], story.ctx, commands)).toBe(0);
      expect(story.lines.join(NL)).toContain("What do you want to do? [one] Build to a PR (recommended)");
      expect(story.lines.join(NL)).toContain("with for <kind>: Build to a PR = story, ");
      story.lines.length = 0;
      expect(await main(["goal", "suggest", "--kind", "story", "--with", "criteria"], story.ctx, commands)).toBe(0);
      expect(story.lines.join(NL)).toContain('--criterion "Every acceptance criterion of story #77 proven (dpek criteria record)"');
    }
  });
});
