import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";
import { routeJson } from "./route-output.js";

const refusal = { status: 403, body: { message: "Synthetic board access refused" } };

describe("Boards and workitem failures through the public router", () => {
  it.each([
    ["sprint", "items"], ["capacity", "show"], ["capacity", "set", "--member", "Fixture member", "--per-day", "6"],
  ])("stops %j when the named sprint does not exist in this team", async (...args) => {
    const f = fakeFetch([{ match: /work\/teamsettings\/iterations\?/, respond: () => ({ body: { value: [
      { id: "current", name: "Sprint 2", attributes: { timeFrame: "current" } },
    ] } }) }]);
    const t = ctxFor(makeRepo().dir, f.fn);
    expect(await main(["boards", ...args, "--sprint", "Sprint 7", "--json"], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("sprint 'Sprint 7' not found");
    expect(t.errs.join("\n")).toContain("dpek boards sprint list");
    expect(t.lines).toEqual([]);
    expect(f.calls.map(c => c.method)).toEqual(["GET"]);
  });

  it.each([
    { args: ["boards", "update", "--id", "12", "--field", "title=Pending change"], method: "PATCH", path: /wit\/workitems\/12\?/i },
    { args: ["boards", "link", "--id", "12", "--type", "related", "--to", "31"], method: "PATCH", path: /wit\/workitems\/12\?/i },
    { args: ["boards", "restore", "--id", "12"], method: "PATCH", path: /wit\/recyclebin\/12\?/i },
    { args: ["workitem", "comment-update", "--id", "12", "--comment-id", "29", "--text", "Updated fixture comment"],
      method: "PATCH", path: /wit\/workitems\/12\/comments\/29\?/i },
    { args: ["workitem", "comment", "--id", "12", "--text", "Fixture comment"], method: "POST", path: /wit\/workitems\/12\/comments\?/i },
    { args: ["boards", "get", "--id", "12"], method: "GET", path: /wit\/workitems\/12\?/i },
    { args: ["workitem", "types"], method: "GET", path: /wit\/workitemtypes\?/i },
    { args: ["boards", "tags"], method: "GET", path: /wit\/tags\?/i },
    { args: ["boards", "history", "--id", "12"], method: "GET", path: /wit\/workitems\/12\/updates\?/i },
    { args: ["boards", "comments", "--id", "12"], method: "GET", path: /wit\/workitems\/12\/comments\?/i },
  ])("preserves the service rejection without reporting success ($args)", async ({ args, method, path }) => {
    const f = fakeFetch([{ method, match: path, respond: () => refusal }]);
    const { ctx, errs, lines } = ctxFor(makeRepo().dir, f.fn);
    expect(await main([...args, "--json"], ctx)).toBe(1);
    expect(errs.join("\n")).toMatch(/403.*Synthetic board access refused/s);
    expect(lines).toEqual([]);
    expect(f.calls.map(c => c.method)).toEqual([method]);
    expect(f.calls[0].url).toMatch(path);
  });

  it.each([
    ["workitem", "tag", "New", "Review; External; New"], ["boards", "untag", "review", "External"],
  ])("%s %s rejects a stale tag snapshot and preserves the external edit on retry", async (entry, sub, selected, expected) => {
    let tags = "Review";
    let rev = 8;
    let first = true;
    const f = fakeFetch([
      { match: /wit\/workitems\/12\?.*fields=System\.Tags/i, respond: () => ({ body: { id: 12, rev, fields: { "System.Tags": tags } } }) },
      { method: "PATCH", match: /wit\/workitems\/12\?/i, respond: ({ body }) => {
        if (first) {
          first = false;
          tags += "; External";
          rev++;
        }
        if (body[0]?.value !== rev) return { status: 412, body: { message: "Revision changed" } };
        expect(body[1].path).toBe("/fields/System.Tags");
        tags = body[1].value;
        return { body: { id: 12 } };
      } },
    ]);
    const t = ctxFor(makeRepo().dir, f.fn);
    const command = [entry, sub, "--id", "12", "--tags", selected, "--json"];
    expect(await main(command, t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("Revision changed");
    expect(t.lines).toEqual([]);
    expect(tags).toBe("Review; External");
    expect(await routeJson(t, command)).toEqual({ id: 12, tags: expected.split("; ") });
    expect(tags).toBe(expected);
    expect(f.calls.map(c => c.method)).toEqual(["GET", "PATCH", "GET", "PATCH"]);
    expect(f.calls[3].body[0]).toEqual({ op: "test", path: "/rev", value: 9 });
  });

  it("does not link a rejected upload and does not replace a local file on a failed download", async () => {
    const url = "https://dev.azure.com/ferron-org/test-project/_apis/wit/attachments/fixture";
    const f = fakeFetch([
      { method: "POST", match: /wit\/attachments\?/, respond: () => refusal },
      { match: /wit\/attachments\/fixture(?:\?|$)/, respond: () => ({ status: 404 }) },
      { match: /wit\/workitems\/12\/comments\?/i, respond: () => ({ body: { comments: [] } }) },
      { match: /wit\/workitems\/12\?/i, respond: () => ({ body: { relations: [
        { rel: "AttachedFile", url, attributes: { name: "evidence.txt" } },
      ] } }) },
    ]);
    const { dir } = makeRepo();
    const t = ctxFor(dir, f.fn);
    const file = join(dir, "evidence.txt");
    writeFileSync(file, "existing local evidence");
    expect(await main(["boards", "attach", "--id", "12", "--file", file, "--json"], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("Synthetic board access refused");
    expect(f.calls.map(c => c.method)).toEqual(["POST"]);
    expect(await main(["workitem", "attachments", "--id", "12", "--download", "evidence.txt", "--out", dir, "--json"], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("download failed (404)");
    expect(t.lines).toEqual([]);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("existing local evidence");
  });
});
