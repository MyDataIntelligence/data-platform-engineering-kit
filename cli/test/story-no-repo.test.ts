import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp } from "./helpers.js";
import { saveSettings } from "../src/lib/stories/core.js";
import { setup } from "./storiesWorld.js";

/** Commands that only need Azure DevOps run from any folder: an empty folder, no git repository. */
describe("story commands without a git repository", () => {
  it("story show from an empty folder: the work item's own project, no git", async () => {
    const t = setup(); // cwd is an empty temporary folder
    t.lines.length = 0;
    expect(await main(["story", "show", "--id", "101"], t.ctx)).toBe(0);
    const text = t.lines.join("\n");
    expect(text).toContain("Story 101 [User Story, Active] bench-a1b2c3 Export the orders report");
    expect(text).toContain("https://dev.azure.com/ferron-test/test-project/_workitems/edit/101");
    expect(text).toContain("## Acceptance criteria");
    t.lines.length = 0;
    expect(await main(["story", "show", "--id", "401", "--json"], t.ctx)).toBe(0);
    expect(JSON.parse(t.lines[0])).toMatchObject({ id: 401, project: "test-project-agile", url: "https://dev.azure.com/ferron-test/test-project-agile/_workitems/edit/401" });
  });

  it("shows the reviewed revision outside a checkout and refuses a superseded proposal", async () => {
    const t = setup();
    t.lines.length = 0;
    expect(await main(["story", "show", "--id", "101", "--json"], t.ctx)).toBe(0);
    expect(JSON.parse(t.lines[0]).rev).toBe(4);
    const file = join(tmp(), "draft.md");
    writeFileSync(file, "## Out of scope\\nReturns.\\n");
    const cmd = ["story", "refine", "--id", "101", "--body-file", file, "--rev"];
    expect(await main([...cmd, "3"], t.ctx)).not.toBe(0);
    expect(t.written).toHaveLength(0);
    expect(await main([...cmd, "4"], t.ctx)).toBe(0);
    expect(t.written[0].body[0]).toEqual({ op: "test", path: "/rev", value: 4 });
  });

  it("story refine and template work too; refine writes with the revision test", async () => {
    const t = setup();
    t.lines.length = 0;
    expect(await main(["story", "refine", "--id", "101"], t.ctx)).toBe(0);
    expect(t.lines.join("\n")).toMatch(/gap\(s\): Out of scope/);
    const body = join(tmp(), "refine.md");
    writeFileSync(body, "## Out of scope\n\nImporting returns.\n");
    t.lines.length = 0;
    expect(await main(["story", "refine", "--id", "101", "--body-file", body], t.ctx)).toBe(0);
    expect(t.lines.join("\n")).toContain("Story 101 refined");
    expect(t.written[0].body[0]).toEqual({ op: "test", path: "/rev", value: 4 });
    t.lines.length = 0;
    expect(await main(["story", "template"], t.ctx)).toBe(0);
    expect(t.lines.join("\n")).toContain("## Acceptance criteria");
  });

  it("refine of one section leaves the rest of the stored text as it is: a picture and a table of the description are still there", async () => {
    const t = setup();
    const rich = '<div>Intro <b>x</b></div><div><img src="https://dev.azure.com/ferron-test/_apis/wit/attachments/1?fileName=a.png"></div><table><tr><td>a</td></tr></table><h2>Technical notes</h2><p>keep</p>';
    t.items[101].fields["System.Description"] = rich;
    const body = join(tmp(), "refine.md");
    writeFileSync(body, "## Out of scope\n\nImporting returns.\n");
    t.lines.length = 0;
    expect(await main(["story", "refine", "--id", "101", "--body-file", body], t.ctx)).toBe(0);
    const ops = t.written[0].body as { op: string; path: string; value: string }[];
    expect(ops.map((o) => o.path)).toEqual(["/rev", "/fields/System.Description"]);
    expect(ops[1].value).toBe(`${rich}<h2>Out of scope</h2><p>Importing returns.</p>`);
  });

  it("refine of the description itself: its picture and table stay below the new text, and the answer says so as in a repository", async () => {
    const t = setup();
    const img = '<img src="https://dev.azure.com/ferron-test/_apis/wit/attachments/1?fileName=a.png">';
    t.items[101].fields["System.Description"] = `<div>Intro</div><div>${img}</div><table><tr><td>order_id</td><td>int</td></tr></table><h2>Technical notes</h2><p>keep</p>`;
    const body = join(tmp(), "refine.md");
    writeFileSync(body, "## Description\n\nAs a planner, I want a CSV export.\n");
    t.lines.length = 0;
    expect(await main(["story", "refine", "--id", "101", "--body-file", body], t.ctx)).toBe(0);
    const ops = t.written[0].body as { op: string; path: string; value: string }[];
    expect(ops[1].value).toBe(`<p>As a planner, I want a CSV export.</p><div>${img}</div><table><tr><td>order_id</td><td>int</td></tr></table><h2>Technical notes</h2><p>keep</p>`);
    expect(t.lines.join("\n")).toContain("(Description); the old Description held picture a.png and a table: kept below the new text; template:");
  });

  it("workitem state from an empty folder", async () => {
    const t = setup();
    t.lines.length = 0;
    expect(await main(["workitem", "state", "--id", "301", "--to", "Active"], t.ctx)).toBe(0);
    expect(t.lines.join("\n")).toBe("work item 301: New -> Active");
  });

  it("prompt render, criteria and stories show with an id need no saved project either", async () => {
    const t = setup();
    saveSettings(t.ctx.env, "ferron-test", {}); // nothing chosen in the story browser
    t.lines.length = 0;
    expect(await main(["prompt", "render", "story-explain", "--id", "401"], t.ctx)).toBe(0);
    expect(t.lines.join("\n")).toContain("#401");
    t.lines.length = 0;
    expect(await main(["stories", "show", "--id", "401"], t.ctx)).toBe(0);
    expect(JSON.parse(t.lines[0]).url).toContain("/test-project-agile/");
    t.lines.length = 0;
    expect(await main(["criteria", "status", "--id", "101", "--json"], t.ctx)).toBe(0);
    expect(JSON.parse(t.lines[0]).total).toBe(1);
  });

  it("story create --project makes the story in that project; show --project of another project says so", async () => {
    const t = setup();
    const body = join(tmp(), "story.md");
    writeFileSync(body, "## Description\n\nExport the returns.\n");
    t.lines.length = 0;
    expect(await main(["story", "create", "--title", "bench-d4e5f6 Returns", "--body-file", body, "--project", "test-project-agile"], t.ctx)).toBe(0);
    expect(t.written.at(-1)!.url).toContain("/test-project-agile/_apis/wit/workitems/$");
    expect(t.lines.join("\n")).toContain("/test-project-agile/_workitems/edit/");
    t.errs.length = 0;
    t.lines.length = 0;
    expect(await main(["story", "show", "--id", "401", "--project", "test-project"], t.ctx)).toBe(0);
    expect(t.errs.join("\n")).toBe("note: work item 401 is in project test-project-agile, not test-project; shown from test-project-agile");
    expect(t.lines.join("\n")).toContain("/test-project-agile/_workitems/edit/401");
  });

  it("a flag the sub-command does not use is an error, never ignored", async () => {
    const t = setup();
    expect(await main(["story", "show", "--id", "101", "--title", "x"], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("dpek story show does not use --title");
  });

  it("story draft-file: a draft goes into dpek's own stories folder, never the working folder", async () => {
    const t = setup();
    t.lines.length = 0;
    expect(await main(["story", "draft-file", "--name", "refined.md"], t.ctx)).toBe(0);
    const f = t.lines[0];
    expect(f.replace(/\\/g, "/")).toMatch(/\/stories\/drafts\/refined\.md$/);
    expect(f.startsWith(t.ctx.cwd)).toBe(false);
  });

  it("story start outside a repository, signed out: the sign-in line, never 'was not found'", async () => {
    const t = setup();
    delete t.ctx.env.DPEK_ADO_PAT;
    t.ctx.env.AZURE_CONFIG_DIR = tmp();
    t.ctx.tokenCache = join(tmp(), "tok.json");
    t.ctx.exec = () => {
      throw new Error("az: not signed in");
    };
    expect(await main(["story", "start", "--id", "123"], t.ctx)).toBe(1);
    const msg = t.errs.join("\n");
    expect(msg).toContain("not signed in to Azure DevOps");
    expect(msg).not.toContain("was not found");
  });

  it("story start outside a repository, no network: it could not be looked up, never 'was not found'", async () => {
    const t = setup();
    t.ctx.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await main(["story", "start", "--id", "123"], t.ctx)).toBe(1);
    const msg = t.errs.join("\n");
    expect(msg).toContain("story 123 could not be looked up in ferron-test:");
    expect(msg).not.toContain("was not found");
  });

  it("story start outside a repository for a story the organisation does not have: not found, with the link form", async () => {
    const t = setup();
    expect(await main(["story", "start", "--id", "123"], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("story 123 was not found in ferron-test: run it with the story link");
  });

  it("no organisation known: one clear sentence what to do, never a git error", async () => {
    const { ctx, errs } = ctxFor(tmp(), fakeFetch([]).fn);
    expect(await main(["story", "show", "--id", "40"], ctx)).toBe(1);
    const msg = errs.join("\n");
    expect(msg).not.toMatch(/git rev-parse|not a git repository/);
    expect(msg).toMatch(/pass --org|--project/);
  });
});
