import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh } from "./helpers.js";

const branch = "feature/7-board";
const listPath = /\/pullrequests\?/;
const detailPath = /\/pullrequests\/42\?/;
const policiesPath = /\/policy\/evaluations\?/;

function setup(status: "active" | "abandoned", listed: object = {}, detail: object = {}, onDetail?: (dir: string) => object | void) {
  const { dir } = makeRepo();
  sh(dir, ["switch", "-c", branch]);
  const repository = { id: "repo-id", name: "test-repo", project: { id: "project-id", name: "test-project" } };
  const pr = { pullRequestId: 42, status, title: "Test", description: "", repository, sourceRefName: "refs/heads/" + branch, targetRefName: "refs/heads/main" };
  const http = fakeFetch([
    { match: /\/git\/repositories\/test-repo\?/, respond: () => ({ body: repository }) },
    { match: listPath, respond: () => ({ body: { value: [{ ...pr, ...listed }] } }) },
    { match: detailPath, respond: () => {
      return { body: { ...pr, ...detail, ...onDetail?.(dir) } };
    } },
    { match: /\/pullrequests\/42\/threads\?/, respond: () => ({ body: { value: [] } }) },
    { method: "PATCH", match: detailPath, respond: () => ({ body: {} }) },
    { method: "POST", match: /\/pullrequests\/42\/(?:labels|statuses)\?/, respond: () => ({ body: {} }) },
    { match: policiesPath, respond: () => ({ body: { value: [{ evaluationId: "test-build", status: "rejected", configuration: { type: { displayName: "Build" } } }] } }) },
    { method: "PATCH", match: /\/policy\/evaluations\/test-build\?/, respond: () => ({ body: {} }) },
  ]);
  const { ctx, errs } = ctxFor(dir, http.fn);
  return { calls: http.calls, errs, run: (command: string) => main(["pr", ...command.split(" ")], ctx) };
}

it.each(["publish", "abandon", "requeue", "checks"])("%s refuses a list row from another source branch", async (command) => {
  const t = setup("active", { sourceRefName: "refs/heads/unrelated" });
  expect(await t.run(command)).toBe(1);
  expect(t.errs.join(" ")).toMatch(/cannot verify.*--pr/);
  expect(t.calls.map(c => c.method)).toEqual(["GET"]);
  expect(t.calls[0].url).toMatch(listPath);
});

it.each(["publish", "abandon", "requeue", "checks", "draft", "labels add --labels exact", "status post --state succeeded --name ci", "reactivate"])(
  "%s refuses a different target in the detail response", async (command) => {
    const t = setup(command === "reactivate" ? "abandoned" : "active", {}, { targetRefName: "refs/heads/staging" });
    expect(await t.run(command)).toBe(1);
    expect(t.errs.join(" ")).toMatch(/changed state or branches.*--pr/);
    expect(t.calls.map(c => c.method)).toEqual(["GET", "GET"]);
    expect(t.calls[1].url).toMatch(detailPath);
  }
);

it.each([
  ["reactivate", "abandoned", { status: "completed" }, /changed state/],
  ["publish", "active", { pullRequestId: 43 }, /did not return PR !42/],
  ["publish", "active", { repository: { name: "unrelated" } }, /cannot verify/],
] as const)("%s refuses changed detail metadata", async (command, status, detail, diagnostic) => {
  const t = setup(status, {}, detail);
  expect(await t.run(command)).toBe(1);
  expect(t.errs.join(" ")).toMatch(diagnostic);
  expect(t.calls.map(c => c.method)).toEqual(["GET", "GET"]);
});

it.each([
  ["publish", "active", ["GET", "GET", "PATCH"]],
  ["abandon", "active", ["GET", "GET", "PATCH"]],
  ["reactivate", "abandoned", ["GET", "GET", "PATCH"]],
  ["checks", "active", ["GET", "GET", "GET", "GET"]],
  ["requeue", "active", ["GET", "GET", "GET", "PATCH"]],
] as const)("%s verifies a valid implicit PR with one detail GET", async (command, status, methods) => {
  const t = setup(status);
  expect(await t.run(command)).toBe(0);
  expect(t.calls.map(c => c.method)).toEqual(methods);
  expect(t.calls.filter(c => c.method === "GET" && detailPath.test(c.url))).toHaveLength(1);
  expect(new URL(t.calls[0].url).searchParams.get("searchCriteria.status")).toBe(status);
});

it.each(["42", "https://dev.azure.com/ferron-test/test-project/_git/test-repo/pullrequest/42?commentId=7"])(
  "honors an explicit publish for %s without implicit selection", async (ref) => {
    const t = setup("active", { sourceRefName: "refs/heads/unrelated" });
    expect(await t.run("publish --pr " + ref)).toBe(0);
    expect(t.calls.map(c => c.method)).toEqual(["PATCH"]);
    expect(t.calls[0].url).toMatch(detailPath);
    expect(t.calls[0].body).toEqual({ isDraft: false });
  }
);

it("refuses an implicit write if the checkout switched during the detail read", async () => {
  const t = setup("active", {}, {}, dir => sh(dir, ["switch", "main"]));
  expect(await t.run("publish")).toBe(1);
  expect(t.errs.join(" ")).toMatch(/changed state or branches.*--pr/);
  expect(t.calls.map(c => c.method)).toEqual(["GET", "GET"]);
});

it("requeues an explicit PR without consulting the branch list", async () => {
  const t = setup("active", { sourceRefName: "refs/heads/unrelated" });
  expect(await t.run("requeue --pr 42")).toBe(0);
  expect(t.calls.some(c => listPath.test(c.url))).toBe(false);
  expect(t.calls.filter(c => c.method === "PATCH").map(c => c.url)).toEqual([
    expect.stringMatching(/\/policy\/evaluations\/test-build\?/),
  ]);
});

it("revalidates only the follow-up legacy TL;DR write if the target changes during requeue", async () => {
  let details = 0;
  const legacy = "> **TL;DR** The config applies to both inputs. Ready to merge.\n> ✅ pipeline green\n\n## Evidence\nOld note";
  const t = setup("active", {}, { description: legacy }, () =>
    ++details === 2 ? { targetRefName: "refs/heads/staging", description: legacy + "\nNew note" } : {});
  expect(await t.run("requeue")).toBe(0);
  expect(t.calls.map(c => c.method)).toEqual(["GET", "GET", "GET", "PATCH", "GET"]);
  expect(t.calls[3].url).toMatch(/\/policy\/evaluations\/test-build\?/);
  expect(t.calls[4].url).toMatch(detailPath);
});

it.each(["publish", "reactivate", "requeue", "checks"])("%s rejects an empty explicit PR before discovery", async (command) => {
  const t = setup(command === "reactivate" ? "abandoned" : "active");
  expect(await t.run(command + " --pr ")).toBe(1);
  expect(t.errs.join(" ")).toMatch(/pass a pull request number or a full Azure DevOps pull request URL/);
  expect(t.calls).toEqual([]);
});
