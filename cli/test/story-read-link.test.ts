import { describe, expect, it } from "vitest";
import { placeInArgs } from "../src/lib/repoHere.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const link = "https://dev.azure.com/ferron-org/test-project/_workitems/edit/7";
function world() {
  const { dir } = makeRepo();
  const api = fakeFetch([{ match: /\/wit\/workitems\/7\?/, respond: () => ({ body: { id: 7, fields: { "System.Title": "Invoices", "System.WorkItemType": "User Story", "System.State": "Active" }, relations: [] } }) }]);
  return { ...ctxFor(dir, api.fn), calls: api.calls };
}

describe("read a story by the link the user pasted", () => {
  it("rejects malformed or ambiguous project escapes before finding a local checkout", () => {
    for (const project of ["%", "%2f", "a%00", "..", "%20"]) {
      expect(() => placeInArgs([link.replace("test-project", project)])).toThrow(/invalid Azure DevOps link/);
    }
  });
  it.each([["context", link + "?view=edit"], ["recall", link + "#discussion"], ["context", "https://ferron-org.visualstudio.com/DefaultCollection/Test%20Board/_workitems/edit/7/"]])("%s %s", async (sub, url) => {
    const w = world();
    expect(await main(["story", sub, "--id", url, "--json"], w.ctx), w.errs.join()).toBe(0);
    expect(w.lines.join()).toContain("Invoices");
    expect(w.calls.every(c => c.method === "GET")).toBe(true);
    if (url.includes("Test%20Board")) expect(w.calls[0].url).toContain("/Test%20Board/");
  });
  it.each([
    ["context", link + "abc"], ["recall", link + "/8"], ["context", link.replace("ferron-org", "other")],
    ["context", link.replace("test-project", "%2Fbad")], ["recall", link.replace("test-project", "other")],
    ["context", link, "--project", "other"], ["context", link, "8"],
  ])("rejects malformed or conflicting targets %s %s", async (...args) => {
    const w = world();
    expect(await main(["story", args[0], "--id", ...args.slice(1)], w.ctx)).not.toBe(0);
    expect(w.calls).toHaveLength(0);
  });
});
