import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, write, type Call, type Route } from "./helpers.js";

// A project of the Scrum process without workItems.storyType in team.yaml: its stories are Product Backlog Items.
const SCRUM = ["Epic", "Feature", "Product Backlog Item", "Task", "Bug", "Impediment"];
const AGILE = ["Epic", "Feature", "User Story", "Task", "Bug", "Issue"];

function world(types: string[], extra: Route[] = []) {
  const { dir } = makeRepo(); // no team.yaml
  const wiql: string[] = [];
  const routes: Route[] = [
    ...extra,
    { match: /test-project\/_apis\/wit\/workitemtypes\?/, respond: () => ({ body: { value: types.map((name) => ({ name })) } }) },
    { method: "POST", match: /wit\/wiql/, respond: (c: Call) => (wiql.push(c.body.query), { body: { workItems: [] } }) },
    { match: /connectionData/, respond: () => ({ body: { authenticatedUser: { id: "me-id" } } }) },
    { match: /pullrequests/, respond: () => ({ body: { value: [] } }) },
    { match: /git\/repositories\?/, respond: () => ({ body: { value: [] } }) },
  ];
  const f = fakeFetch(routes);
  const run = async (args: string[], env: Record<string, string> = {}) => {
    const { ctx, lines, errs } = ctxFor(dir, f.fn);
    Object.assign(ctx.env, env);
    const code = await main(args, ctx, commands);
    return { code, out: lines.join("\n"), err: errs.join("\n") };
  };
  return { dir, f, wiql, run };
}

const typeReads = (calls: Call[]) => calls.filter((c) => /\/wit\/workitemtypes\?/.test(c.url)).length;

describe("without workItems.storyType, a story is the story type of the project's process", () => {
  it("story create, work, story search and story branches use Product Backlog Item in a Scrum project; the types are read once", async () => {
    const w = world(SCRUM, [{ method: "POST", match: /workitems\/\$Product%20Backlog%20Item\?/, respond: () => ({ body: { id: 601 } }) }]);
    write(w.dir, "body.md", "## Description\nExport the orders.\n");
    expect((await w.run(["story", "create", "--title", "Export", "--body-file", `${w.dir}/body.md`])).code).toBe(0);
    expect(w.f.calls.some((c) => c.method === "POST" && /workitems\/\$Product%20Backlog%20Item\?/.test(c.url))).toBe(true);
    expect((await w.run(["work"])).code).toBe(0);
    expect((await w.run(["story", "search", "export"])).code).toBe(0);
    expect((await w.run(["story", "branches"])).code).toBe(0);
    expect(w.wiql).toHaveLength(3);
    for (const q of w.wiql) expect(q).toContain("[System.WorkItemType] = 'Product Backlog Item'");
    expect(typeReads(w.f.calls)).toBe(1);
  });

  it("a types read that fails for the sign-in is not kept: signed out, then signed in, the next work uses the project's story type", async () => {
    const w = world(SCRUM);
    const out = await w.run(["work"], { DPEK_ADO_PAT: "" });
    expect(out.code).toBe(1);
    expect(out.err).toContain("not signed in to Azure DevOps");
    expect(w.wiql).toHaveLength(0); // no query with a guessed type
    expect((await w.run(["work"])).code).toBe(0);
    expect(w.wiql).toEqual([expect.stringContaining("[System.WorkItemType] = 'Product Backlog Item'")]);
  });

  it("a types read that fails for another reason guesses User Story for this command only", async () => {
    let broken = true;
    const w = world(SCRUM, [{ match: /test-project\/_apis\/wit\/workitemtypes\?/, respond: () => (broken ? { status: 500, body: { message: "server error" } } : { body: { value: SCRUM.map((name) => ({ name })) } }) }]);
    expect((await w.run(["work"])).code).toBe(0);
    expect(w.wiql[0]).toContain("[System.WorkItemType] = 'User Story'");
    broken = false;
    expect((await w.run(["work"])).code).toBe(0);
    expect(w.wiql[1]).toContain("[System.WorkItemType] = 'Product Backlog Item'");
  });

  it("an Agile project: User Story, its Issue type is no second choice", async () => {
    const w = world(AGILE, [{ method: "POST", match: /workitems\/\$User%20Story\?/, respond: () => ({ body: { id: 602 } }) }]);
    write(w.dir, "body.md", "## Description\nExport the orders.\n");
    expect((await w.run(["story", "create", "--title", "Export", "--body-file", `${w.dir}/body.md`])).code).toBe(0);
    expect((await w.run(["work"])).code).toBe(0);
    expect(w.wiql[0]).toContain("[System.WorkItemType] = 'User Story'");
  });

  it("a process with two story types: story create asks which one (nothing is created), a read takes the first", async () => {
    const w = world(["User Story", "Product Backlog Item", "Task", "Bug"]);
    write(w.dir, "body.md", "## Description\nExport the orders.\n");
    const r = await w.run(["story", "create", "--title", "Export", "--body-file", `${w.dir}/body.md`]);
    expect(r.code).toBe(3);
    expect(r.err).toContain('missing team setting workItems.storyType (found: User Story, Product Backlog Item): ask the user, then run: dpek team set workItems.storyType "<value>"');
    expect(w.f.calls.some((c) => c.method === "POST" && /wit\/workitems\//.test(c.url))).toBe(false);
    expect((await w.run(["work"])).code).toBe(0);
    expect(w.wiql[0]).toContain("[System.WorkItemType] = 'User Story'");
  });

  it("a story type the project does not have: the answer names the project's story type and the command that sets it", async () => {
    const w = world(SCRUM, [{ method: "POST", match: /workitems\/\$User%20Story\?/, respond: () => ({ status: 404, body: { message: "VS402323: Work item type User Story does not exist in project test-project or you do not have permission to access it." } }) }]);
    write(w.dir, ".agents/skills/_shared/references/team.yaml", "workItems:\n  storyType: User Story\n");
    write(w.dir, "body.md", "## Description\nExport the orders.\n");
    const r = await w.run(["story", "create", "--title", "Export", "--body-file", `${w.dir}/body.md`]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("project test-project has no work item type 'User Story' (its story type: Product Backlog Item): run dpek team set workItems.storyType \"Product Backlog Item\"");
  });
});
