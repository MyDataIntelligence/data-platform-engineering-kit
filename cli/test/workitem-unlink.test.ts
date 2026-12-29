import { describe, expect, it } from "vitest";
import type { AdoClient } from "../src/lib/ado.js";
import { unlinkRelation } from "../src/lib/workitemUnlink.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

const project = "11111111-2222-3333-4444-555555555555";
const repo = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const pr = { rel: "ArtifactLink", url: `vstfs:///Git/PullRequestId/${project}%2F${repo}%2F7` };
const related = { rel: "System.LinkTypes.Related", url: "https://dev.azure.com/ferron-org/_apis/wit/workItems/31" };
const unlink = ["unlink", "--id", "12", "--type", "related", "--to", "31"];

describe("unlinking by relation index", () => {
  it("only reports absence on the requested item at a valid revision", async () => {
    const noWrites = {} as AdoClient;
    const item = { id: 12, rev: 8, relations: [related] };
    await expect(unlinkRelation(noWrites, 12, item, () => false)).resolves.toBe(false);
    for (const rev of [undefined, null, 0, -1, 1.5, "8", Number.MAX_SAFE_INTEGER + 1]) {
      const bad = { ...item, rev } as unknown as typeof item;
      await expect(unlinkRelation(noWrites, 12, bad, () => false)).rejects.toThrow(/revision/);
    }
    for (const relations of [null, {}, [null], [{ rel: "", url: related.url }], [{ ...related, url: " " }]]) {
      const bad = { ...item, relations } as unknown as typeof item;
      await expect(unlinkRelation(noWrites, 12, bad, () => false)).rejects.toThrow(/links/);
    }
    await expect(unlinkRelation(noWrites, 12, { ...item, id: 13 }, () => false)).rejects.toThrow(/work item/);
  });

  for (const [command, target] of [
    [["pr", "workitems", "remove", "--pr", "7", "--work-item", "12"], pr],
    [["boards", ...unlink], related],
    [["workitem", ...unlink], related],
  ] as const) {
    it(`refuses an unverified item, revision or relation before PATCH (${command[0]})`, async () => {
      const { dir } = makeRepo();
      const item = { id: 12, rev: 8, relations: [target] };
      const other = target === pr
        ? { ...pr, url: pr.url.replace(repo, project) }
        : { ...related, url: related.url.replace("ferron-org", "other-org") };
      for (const row of [
        { ...item, rev: undefined }, { ...item, rev: "8" },
        { ...item, id: 13 }, { ...item, id: undefined }, { ...item, relations: [target, target] },
        { ...item, relations: [other] }, { ...item, relations: [{ ...target, url: target.url + "suffix" }] },
        { ...item, relations: [{ ...target, rel: "Hyperlink" }] },
      ]) {
        const api = fakeFetch([
          { match: /git\/repositories\/test-repo\?/, respond: () => ({ body: { id: repo, project: { id: project } } }) },
          { match: /wit\/workitems\/12\?.*relations/i, respond: () => ({ body: row }) },
        ]);
        const { ctx } = ctxFor(dir, api.fn);
        expect(await main([...command], ctx)).toBe(1);
        expect(api.calls.some((c) => c.url.includes("/wit/workitems/12?"))).toBe(true);
        expect(api.calls.every((c) => c.method === "GET")).toBe(true);
      }
    });
  }

  it("reads a valid snapshot in dry-run without sending a patch", async () => {
    const { dir } = makeRepo();
    const api = fakeFetch([
      { match: /wit\/workitems\/12\?.*relations/i, respond: () => ({ body: { id: 12, rev: 8, relations: [related] } }) },
    ]);
    expect(await main(["boards", ...unlink, "--dry-run"], ctxFor(dir, api.fn).ctx)).toBe(0);
    expect(api.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it.each([
    { status: 409, body: { message: "conflict" } }, { status: 412, body: { message: "revision changed" } },
    { status: 200, body: {} }, { status: 200, body: { id: 13, rev: 9 } }, { status: 200, body: { id: 12, rev: 8 } },
    { status: 200, body: { id: 12, rev: "9" } }, { status: 200, body: { id: 12, rev: 7 } },
  ])("never retries a rejected or unconfirmed removal ($status, $body)", async (response) => {
    const { dir } = makeRepo();
    const api = fakeFetch([
      { match: /wit\/workitems\/12\?.*relations/i, respond: () => ({ body: { id: 12, rev: 8, relations: [related] } }) },
      { method: "PATCH", match: /wit\/workitems\/12\?/i, respond: () => response },
    ]);
    const { ctx, lines } = ctxFor(dir, api.fn);
    expect(await main(["workitem", ...unlink], ctx)).toBe(1);
    expect(lines.join("")).not.toContain("unlink AB#12");
    expect(api.calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
      [{ op: "test", path: "/rev", value: 8 }, { op: "remove", path: "/relations/0" }],
    ]);
  });
});
