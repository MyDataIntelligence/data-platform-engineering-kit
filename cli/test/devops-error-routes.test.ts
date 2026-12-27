import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, type Route } from "./helpers.js";

const get = (match: RegExp, body: unknown): Route => ({ match, respond: () => ({ body }) });
const deny = (match: RegExp, method = "GET"): Route => ({
  method, match, respond: () => ({ status: 403, body: { message: "Synthetic refusal" } }),
});
function fixture(routes: Route[]) {
  const { dir } = makeRepo();
  const http = fakeFetch(routes);
  const c = ctxFor(dir, http.fn);
  c.ctx.env.HOME = c.ctx.env.USERPROFILE = c.ctx.env.DPEK_HOME;
  const run = async (...argv: string[]) => {
    c.lines.length = c.errs.length = 0;
    const code = await main([...argv, "--json"], c.ctx);
    return { code, text: c.lines.join("\n"), error: c.errs.join("\n") };
  };
  return { run, calls: http.calls, requests: () => http.calls.map(c => `${c.method} ${new URL(c.url).pathname.split("/_apis/").at(-1)}`) };
}

const repo = "git/repositories/test-repo";
const selectedPr = `${repo}/pullrequests/42`;
const build = get(/build\/builds\/12\?/, { id: 12, status: "completed", definition: { id: 3, name: "test-ci" } });
const branchPipeline = get(/build\/definitions\/3\?/, {
  id: 3, name: "test-ci", repository: { id: "test-repo", type: "TfsGit" }, process: { yamlFilename: "/ci.yml" },
});
it.each([
  { args: ["pipeline", "securefiles", "list"], path: "distributedtask/securefiles" },
  { args: ["pipeline", "connections", "show", "--name", "receipt-ci"], path: "serviceendpoint/endpoints" },
  { args: ["pipeline", "timeline", "--run", "12"], path: "build/builds/12/timeline", setup: [build], prior: ["GET build/builds/12"] },
  { args: ["pipeline", "tests", "--run", "12"], path: "test/runs", setup: [build], prior: ["GET build/builds/12"] },
  { args: ["pipeline", "vars", "--run", "12"], path: "build/definitions/3", setup: [build], prior: ["GET build/builds/12"] },
  { args: ["pipeline", "schedule", "list"], path: "build/definitions" },
  { args: ["pipeline", "trigger", "show", "--pipeline", "3"], path: `${repo}/items`, setup: [branchPipeline], prior: ["GET build/definitions/3"] },
  { args: ["pr", "reviewers", "list", "--pr", "42"], path: `${selectedPr}/reviewers` },
  { args: ["pr", "workitems", "list", "--pr", "42"], path: `${selectedPr}/workitems` },
  { args: ["pr", "iterations", "--pr", "42"], path: `${selectedPr}/iterations` },
  { args: ["pr", "autocomplete", "--cancel", "--pr", "42"], path: selectedPr, method: "PATCH" },
  { args: ["sonar", "learn", "--prs", "3"], path: `${repo}/pullrequests` },
])("$args reports denied access without returning an empty success or continuing", async ({ args, path, setup = [], prior = [], method = "GET" }) => {
  const w = fixture([...setup, deny(new RegExp(`/_apis/${path}\\?`), method)]);
  expect(await w.run(...args)).toMatchObject({ code: 1, text: "", error: expect.stringContaining("403") });
  expect(w.requests()).toEqual([...prior, `${method} ${path}`]);
});

it("comments threads preserves readable results and identifies only the denied PR", async () => {
  const w = fixture([
    get(/pullrequests\/41\?/, { pullRequestId: 41, status: "active", sourceRefName: "refs/heads/topic", targetRefName: "refs/heads/main" }),
    get(/pullrequests\/41\/threads\?/, { value: [] }),
    get(/pullrequests\/41\/iterations\?/, { value: [] }),
    deny(/pullrequests\/42\/iterations\?/),
  ]);
  const result = await w.run("comments", "threads", "--pr", "41", "--pr", "42");
  expect(result.code, result.error).toBe(0);
  expect(JSON.parse(result.text)).toMatchObject({
    prs: [expect.objectContaining({ pr: 41, threads: [] })],
    failed: [expect.objectContaining({ pr: 42, error: expect.stringContaining("403") })],
  });
  expect(w.calls.every(c => c.method === "GET")).toBe(true);
});

it("pr copy does not update the destination when the source description is denied", async () => {
  const w = fixture([
    deny(/pullrequests\/41\?/),
    get(/pullrequests\/42\?/, { pullRequestId: 42, status: "active", description: "Preserve the destination evidence." }),
  ]);
  expect(await w.run("pr", "copy", "--from", "41", "--to", "42")).toMatchObject({
    code: 1, text: "", error: expect.stringContaining("403"),
  });
  expect(w.calls.every(c => c.method === "GET")).toBe(true);
});

it("pipeline list labels an unreadable scope rather than claiming the empty rows are complete", async () => {
  const w = fixture([deny(/build\/builds\?/)]);
  const result = await w.run("pipeline", "list");
  expect(result.code, result.error).toBe(0);
  expect(JSON.parse(result.text)).toMatchObject({
    runs: [], errors: [expect.objectContaining({ error: expect.stringContaining("403") })],
  });
  expect(w.requests()).toEqual(["GET build/builds"]);
});

it("pipeline expand rejects an invalid preview and never queues a real run", async () => {
  const w = fixture([branchPipeline, {
    match: /pipelines\/3\/runs\?/, method: "POST",
    respond: () => ({ status: 400, body: { message: "Synthetic invalid YAML" } }),
  }]);
  const result = await w.run("pipeline", "expand", "--pipeline", "3");
  expect(result).toMatchObject({ code: 1, error: expect.stringContaining("Synthetic invalid YAML") });
  expect(JSON.parse(result.text)).toMatchObject({ pipeline: "test-ci", valid: false });
  expect(w.requests()).toEqual(["GET build/definitions/3", "POST pipelines/3/runs"]);
  expect(w.calls[1].body).toMatchObject({ previewRun: true });
});

it.each([[["pr", "threads", "--todo"]], [["sonar", "issues"]]])("%j refuses to interpret inaccessible review threads as resolved", async (args) => {
  const w = fixture([
    get(/pullrequests\/42\?/, { pullRequestId: 42, status: "active", sourceRefName: "refs/heads/topic", targetRefName: "refs/heads/main" }),
    deny(/pullrequests\/42\/threads\?/),
  ]);
  expect(await w.run(...args, "--pr", "42")).toMatchObject({ code: 1, text: "", error: expect.stringContaining("403") });
  expect(w.calls.every(c => c.method === "GET")).toBe(true);
});
