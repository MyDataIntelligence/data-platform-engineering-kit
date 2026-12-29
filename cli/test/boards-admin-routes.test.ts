import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

function world(routes: Route[]) {
  const { dir } = makeRepo();
  const api = fakeFetch(routes);
  const { ctx, errs, lines } = ctxFor(dir, api.fn);
  const execute = async (command: string[], code = 0) => {
    lines.length = 0;
    errs.length = 0;
    expect(await main([...command, "--json"], ctx), errs.join("\n")).toBe(code);
    return code === 0 ? JSON.parse(lines.join("\n")) : errs.join("\n");
  };
  return { dir, api, execute };
}

describe("board administration through the CLI router", () => {
  it("filters project tags and lists workflow states under both public entry points", async () => {
    const { api, execute } = world([
      { match: /test-project\/_apis\/wit\/tags\?/, respond: () => ({ body: { value: [{ name: "finance" }, { name: "Export" }, { name: "exports-v2" }] } }) },
      { match: /test-project\/_apis\/wit\/workitemtypes\?/, respond: () => ({ body: { value: [
        { name: "Bug", states: [{ name: "New" }, { name: "Closed" }] },
        { name: "Task", states: [{ name: "Active" }] },
      ] } }) },
    ]);
    expect(await execute(["boards", "tags", "--filter", "EXPORT"])).toEqual(["Export", "exports-v2"]);
    const types = [{ name: "Bug", states: ["New", "Closed"] }, { name: "Task", states: ["Active"] }];
    for (const command of ["boards", "workitem"]) expect(await execute([command, "types"])).toEqual(types);
    expect(api.calls.map(call => call.method)).toEqual(["GET", "GET", "GET"]);
  });

  it("reads a bug, updates its title, and sees comments and field history under boards", async () => {
    const fields = { "System.WorkItemType": "Bug", "System.Title": "Wrong total", "System.State": "Active",
      "Microsoft.VSTS.TCM.ReproSteps": "<p>Open the daily report</p>" };
    let comment = "";
    const { api, execute } = world([
      { match: /wit\/workitems\/12\?/i, respond: () => ({ body: { id: 12, fields } }) },
      { method: "PATCH", match: /wit\/workitems\/12\?/i, respond: ({ body }) => {
        fields["System.Title"] = body[0].value;
        return { body: { id: 12, fields } };
      } },
      { method: "POST", match: /wit\/workitems\/12\/comments\?/i, respond: ({ body }) => {
        comment = body.text;
        return { body: { id: 5 } };
      } },
      { match: /wit\/workitems\/12\/comments\?/i, respond: () => ({ body: { comments: [
        { id: 5, text: comment, createdBy: { displayName: "Test author" }, createdDate: "2026-11-11T09:00:00Z" },
      ] } }) },
      { match: /wit\/workitems\/12\/updates\?/i, respond: () => ({ body: { value: [
        { rev: 2, fields: { "System.Title": { oldValue: "Wrong total", newValue: fields["System.Title"] }, "System.Rev": { oldValue: 1, newValue: 2 } } },
      ] } }) },
    ]);
    expect(await execute(["boards", "get", "--id", "AB#12", "--full"])).toMatchObject({
      id: 12, type: "Bug", title: "Wrong total", reproSteps: "Open the daily report",
    });
    expect(await execute(["boards", "update", "--id", "12", "--field", "title=Daily report total"])).toMatchObject({ id: 12, changed: ["System.Title"] });
    expect(api.calls[1].body).toEqual([{ op: "add", path: "/fields/System.Title", value: "Daily report total" }]);
    expect(await execute(["boards", "comment", "--id", "12", "--text", "Checked **again**."])).toMatchObject({ id: 12, commented: true, commentId: 5 });
    expect(comment).toBe("<p>Checked <strong>again</strong>.</p>");
    expect(await execute(["boards", "comments", "--id", "12"])).toMatchObject([{ id: 5, text: "Checked again." }]);
    expect(await execute(["boards", "history", "--id", "12"])).toMatchObject([{ rev: 2, changes: ["Title: Wrong total -> Daily report total"] }]);
  });

  it("links and unlinks the requested item and guards stale indices and tags by revision", async () => {
    const { api, execute } = world([
      { match: /wit\/workitems\/12\?.*relations/i, respond: () => ({ body: { id: 12, rev: 8, relations: [
        { rel: "System.LinkTypes.Related", url: "https://dev.azure.com/other-org/_apis/wit/workItems/31" },
        { rel: "System.LinkTypes.Related", url: "https://dev.azure.com/ferron-org/test-project/_apis/wit/workItems/31" },
      ] } }) },
      { match: /wit\/workitems\/12\?.*fields=System\.Tags/i, respond: () => ({ body: { id: 12, rev: 9, fields: { "System.Tags": "Open; Review" } } }) },
      { method: "PATCH", match: /wit\/workitems\/12\?/i, respond: () => ({ body: { id: 12, rev: 9 } }) },
    ]);
    expect(await execute(["boards", "link", "--id", "12", "--type", "related", "--to", "31"])).toEqual({ id: 12, type: "related", to: 31, linked: true });
    expect(await execute(["boards", "unlink", "--id", "12", "--type", "related", "--to", "31"])).toEqual({ id: 12, type: "related", to: 31, linked: false });
    expect(await execute(["boards", "untag", "--id", "12", "--tags", "rEvIeW"])).toEqual({ id: 12, tags: ["Open"] });
    expect(api.calls.filter(call => call.method === "PATCH").map(call => call.body)).toEqual([
      [{ op: "add", path: "/relations/-", value: { rel: "System.LinkTypes.Related", url: expect.stringMatching(/\/workItems\/31$/), attributes: { comment: "" } } }],
      [{ op: "test", path: "/rev", value: 8 }, { op: "remove", path: "/relations/1" }],
      [{ op: "test", path: "/rev", value: 9 }, { op: "add", path: "/fields/System.Tags", value: "Open" }],
    ]);
  });

  it("uploads and saves attachment bytes, and gates recycle-bin changes", async () => {
    const url = "https://dev.azure.com/ferron-org/test-project/_apis/wit/attachments/fixture";
    const { dir, api, execute } = world([
      { method: "POST", match: /wit\/attachments\?/, respond: () => ({ body: { url } }) },
      { method: "PATCH", match: /wit\/workitems\/12\?/i, respond: () => ({ body: {} }) },
      { match: /wit\/workitems\/12\?/i, respond: () => ({ body: { fields: {}, relations: [
        { rel: "AttachedFile", url, attributes: { name: "evidence.txt", resourceSize: 9 } },
      ] } }) },
      { match: /wit\/workitems\/12\/comments\?/i, respond: () => ({ body: { comments: [] } }) },
      { match: /wit\/attachments\/fixture(?:\?|$)/, respond: () => ({ text: "inventory" }) },
      { method: "DELETE", match: /wit\/workitems\/12\?/i, respond: () => ({ body: {} }) },
      { method: "PATCH", match: /wit\/recyclebin\/12\?/i, respond: () => ({ body: {} }) },
    ]);
    const input = join(dir, "evidence.txt");
    writeFileSync(input, "inventory");
    expect(await execute(["boards", "attach", "--id", "12", "--file", input])).toEqual({ id: 12, name: "evidence.txt", bytes: 9, url });
    expect(api.calls[1].body).toEqual([{ op: "add", path: "/relations/-", value: {
      rel: "AttachedFile", url, attributes: { name: "evidence.txt", comment: "" },
    } }]);
    const download = join(dir, "download");
    expect(await execute(["boards", "attachments", "--id", "12", "--download", "evidence.txt", "--out", download])).toMatchObject({ name: "evidence.txt", bytes: 9 });
    expect(readFileSync(join(download, "evidence.txt"), "utf8")).toBe("inventory");
    const calls = api.calls.length;
    expect(await execute(["boards", "delete", "--id", "12", "--yes"], 1)).toMatch(/user's go/);
    expect(api.calls).toHaveLength(calls);
    expect(await execute(["boards", "delete", "--id", "12", "--override", "--yes"])).toEqual({ id: 12, deleted: true });
    expect(await execute(["boards", "restore", "--id", "12"])).toEqual({ id: 12, restored: true });
    expect(api.calls.slice(calls).map(call => [call.method, call.body])).toEqual([
      ["DELETE", undefined], ["PATCH", { IsDeleted: false }],
    ]);
  });
});
