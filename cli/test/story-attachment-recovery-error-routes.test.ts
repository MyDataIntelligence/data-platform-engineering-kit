import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";
import { routeJson } from "./route-output.js";
import { setup } from "./storiesWorld.js";

describe("criteria apply refuses invalid selections without a partial save", () => {
  it("uses the same proposal for validation and application, and protects repeats", async () => {
    const t = setup();
    const id = ["--id", "101", "--json"];
    const { proposalFile } = await routeJson<{ proposalFile: string }>(t, ["criteria", "proposal-file", ...id]);
    writeFileSync(proposalFile, "1. The export shows the date in its header.\n2. The report uses UTC.\n");
    const apply = (rev: string, take: string, code = 0) => routeJson(t, ["criteria", "apply", ...id, "--rev", rev, "--take", take], code);
    for (const take of ["99", "2,99", "0,1", "1,,2"]) {
      expect(await apply("4", take, 1)).toMatchObject({ error: { message: expect.stringMatching(/--take|not in the proposal/) } });
      expect(t.written).toEqual([]);
      expect(t.items[101].rev).toBe(4);
    }
    expect(await apply("4", "2")).toMatchObject({ status: "saved", criteria: 2, rev: 5 });
    expect(await apply("4", "2")).toMatchObject({ status: "conflict", rev: 5 });
    expect(await apply("5", "2")).toMatchObject({ status: "saved", rev: 5, changed: [] });
    expect(t.written).toHaveLength(1);
    expect(await routeJson(t, ["criteria", "show", ...id])).toMatchObject({ criteria: [
      { text: "The file has a header" }, { text: "The report uses UTC." },
    ] });
    writeFileSync(proposalFile, "-\n");
    expect(await apply("5", "1", 1)).toMatchObject({ error: { message: expect.stringContaining("0 rows") } });
    expect(t.written).toHaveLength(1);
  });
});

describe("attachment upload and relation recovery through the CLI router", () => {
  const url = "https://dev.azure.com/ferron-org/test-project/_apis/wit/attachments/fixture";
  const signedUrl = `${url}?sig=hidden-fixture-value#private-fragment`;
  const item = (project: string, relation: string) => ({
    id: 12, fields: { "System.TeamProject": project }, relations: [{ rel: "AttachedFile", url: relation }],
  });

  it.each([
    { title: "confirmed normal attachment", patch: 200, project: "", relation: "", expected: 0, methods: ["POST", "PATCH"] },
    { title: "definitive refusal", patch: 403, project: "", relation: "", expected: 1, methods: ["POST", "PATCH"] },
    { title: "accepted before gateway error", patch: 500, project: "test-project", relation: url, expected: 0, methods: ["POST", "PATCH", "GET"] },
    { title: "timeout with no matching relation", patch: 408, project: "test-project", relation: `${url}-other`, expected: 1, methods: ["POST", "PATCH", "GET"] },
    { title: "matching relation but wrong project", patch: 500, project: "other-project", relation: url, expected: 1, methods: ["POST", "PATCH", "GET"] },
    { title: "gateway error and unavailable readback", patch: 500, project: "", relation: "", expected: 1, methods: ["POST", "PATCH", "GET"] },
    { title: "transport reply lost after saving", patch: 0, project: "test-project", relation: url, expected: 0, methods: ["POST", "PATCH", "GET"] },
  ])("$title", async ({ patch, project, relation, expected, methods }) => {
    const f = fakeFetch([
      { method: "POST", match: /test-project\/_apis\/wit\/attachments\?/, respond: () => ({ body: { url: signedUrl } }) },
      { method: "PATCH", match: /test-project\/_apis\/wit\/workitems\/12\?/i, respond: () => {
        if (!patch) throw new DOMException("Synthetic write response lost", "TimeoutError");
        return { status: patch, body: { message: signedUrl } };
      } },
      { match: /test-project\/_apis\/wit\/workitems\/12\?/i, respond: () => project ? ({ body: item(project, relation) }) : ({ status: 403 }) },
    ]);
    const { dir } = makeRepo();
    const file = join(dir, "evidence.txt");
    writeFileSync(file, "Synthetic evidence");
    const { ctx, errs, lines } = ctxFor(dir, f.fn);
    expect(await main(["boards", "attach", "--id", "12", "--file", file, "--json"], ctx)).toBe(expected);
    expect(f.calls.map(c => c.method)).toEqual(methods);
    expect(f.calls[1].body).toMatchObject([{ op: "add", path: "/relations/-", value: { rel: "AttachedFile", url: signedUrl } }]);
    const output = [...lines, ...errs].join("\n");
    expect(output).not.toMatch(/hidden-fixture-value|private-fragment/);
    if (expected === 0) {
      expect(JSON.parse(lines[0])).toMatchObject({ id: 12, name: "evidence.txt", url });
    } else {
      expect(lines).toEqual([]);
      expect(output).toContain(`Uploaded 'evidence.txt' (${url}) for AB#12`);
      expect(output).toContain(patch === 403 ? "link refused (HTTP 403)" : "link not confirmed");
      expect(output).toContain('dpek workitem attachments --id 12 --org ferron-org --project "test-project"');
      expect(output).toContain("Do not upload it again");
    }
  });

  it.each([500, 200])("does not link or repeat an upload without a receipt (HTTP %i)", async (status) => {
    const f = fakeFetch([{ method: "POST", match: /wit\/attachments\?/, respond: () => ({ status, body: {} }) }]);
    const { dir } = makeRepo();
    const file = join(dir, "evidence.txt");
    writeFileSync(file, "Synthetic evidence");
    const t = ctxFor(dir, f.fn);
    expect(await main(["workitem", "attach", "--id", "12", "--file", file], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toMatch(/no link was attempted/i);
    expect(f.calls.map(c => c.method)).toEqual(["POST"]);
  });
});
