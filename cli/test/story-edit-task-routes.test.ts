import { describe, expect, it } from "vitest";
import { routeJson } from "./route-output.js";
import { setup } from "./storiesWorld.js";

const estimate = "Microsoft.VSTS.Scheduling.StoryPoints";
const edit = ["stories", "edit", "--id", "101", "--rev", "4", "--points"];
const task = (id: string, ...args: string[]) => ["stories", "task", "--id", id, ...args];
const taskCategory = /\/wit\/workitemtypecategories\/Microsoft\.TaskCategory\?/;

describe("stories edit --points", () => {
  it.each(["three", "NaN", "Infinity", "1e309", "0x10", "0b10", "", "  "])("rejects invalid input %j without a PATCH", async (input) => {
    const t = setup();
    expect(await routeJson(t, [...edit, input], 1)).toMatchObject({
      error: { kind: "badInput", message: expect.stringContaining("--points") },
    });
    expect(t.written).toEqual([]);
    expect(t.items[101].fields[estimate]).toBe(5);
  });

  it.each([["1.5", 1.5], [".5", 0.5], ["0", 0]] as const)("writes the exact numeric value %s with the requested revision", async (input, value) => {
    const t = setup();
    expect(await routeJson(t, [...edit, input])).toMatchObject({ status: "saved", id: 101, rev: 5, changed: [estimate] });
    expect(t.written.map((c) => c.body)).toEqual([[
      { op: "test", path: "/rev", value: 4 },
      { op: "add", path: `/fields/${estimate}`, value },
    ]]);
    expect(t.items[101].fields[estimate]).toBe(value);
  });
});

describe("stories task", () => {
  it.each([["101", "User Story", "--done"], ["301", "Bug", "--undone"]])("does not tick or untick a %s (%s)", async (id, type, direction) => {
    const t = setup();
    t.routes.unshift({ match: taskCategory, respond: () => ({ body: { workItemTypes: [{ name: "Task" }] } }) });
    expect(await routeJson(t, task(id, direction), 1)).toMatchObject({
      error: { kind: "badInput", message: expect.stringContaining(type) },
    });
    expect(t.written).toEqual([]);
  });

  it("uses the project task category to support a translated custom task and its process states", async () => {
    const t = setup();
    t.items[202].fields["System.WorkItemType"] = "Validatietaak";
    t.items[202].fields["System.State"] = "Nieuw";
    t.routes.unshift(
      { match: taskCategory, respond: () => ({ body: { workItemTypes: [{ name: "Task" }, { name: "Validatietaak" }] } }) },
      { match: /\/workitemtypes\/Validatietaak\/states/, respond: () => ({ body: { value: [
        { name: "Nieuw", category: "Proposed" }, { name: "Gereed", category: "Completed" },
      ] } }) },
    );
    expect(await routeJson(t, task("202", "--done", "--rev", "3"))).toMatchObject({ status: "saved", rev: 4, state: "Gereed" });
    expect(t.written[0].body).toEqual([
      { op: "test", path: "/rev", value: 3 },
      { op: "add", path: "/fields/System.State", value: "Gereed" },
    ]);
    expect(t.calls.filter((c) => taskCategory.test(c.url))).toHaveLength(1);
  });

  it("leaves an unverified type untouched when the project task category cannot be read", async () => {
    const t = setup();
    t.items[202].fields["System.WorkItemType"] = "Unverified task";
    t.routes.unshift({ match: taskCategory, respond: () => ({ status: 403, body: { message: "Denied" } }) });
    expect(await routeJson(t, task("202", "--done"), 1)).toMatchObject({ error: { kind: "noAccess" } });
    expect(t.written).toEqual([]);
  });

  it("preserves auto revision and rejects an old revision even if the state matches", async () => {
    const t = setup();
    expect(await routeJson(t, task("202", "--done"))).toMatchObject({ status: "saved", id: 202, rev: 4, state: "Closed" });
    expect(t.written[0].body[0]).toEqual({ op: "test", path: "/rev", value: 3 });
    expect(await routeJson(t, task("202", "--done", "--rev", "3"))).toMatchObject({ status: "conflict", id: 202, yourRev: 3, rev: 4 });
    expect(await routeJson(t, task("202", "--undone", "--rev", "3"))).toMatchObject({ status: "conflict", id: 202, yourRev: 3, rev: 4 });
    expect(await routeJson(t, task("202", "--done", "--rev", "4"))).toMatchObject({ status: "saved", id: 202, rev: 4, changed: [] });
    expect(t.written).toHaveLength(1);
    expect(t.calls.some((c) => taskCategory.test(c.url))).toBe(false);
  });

  it("leaves a newer task untouched when the server rejects the revision test", async () => {
    const t = setup();
    const patch = t.routes.find((route) => route.method === "PATCH")!;
    const respond = patch.respond;
    patch.respond = (call) => {
      t.items[202].rev = 4;
      return respond(call);
    };
    expect(await routeJson(t, task("202", "--done", "--rev", "3"))).toMatchObject({ status: "conflict", id: 202, yourRev: 3, rev: 4 });
    expect(t.written).toHaveLength(1);
    expect(t.written[0].body[0]).toEqual({ op: "test", path: "/rev", value: 3 });
    expect(t.items[202].fields["System.State"]).toBe("New");
  });

  it("rejects a supplied blank revision instead of silently adopting the current revision", async () => {
    const t = setup();
    expect(await routeJson(t, task("202", "--done", "--rev", ""), 1)).toMatchObject({
      error: { kind: "badInput", message: expect.stringContaining("--rev") },
    });
    expect(t.written).toEqual([]);
  });
});
