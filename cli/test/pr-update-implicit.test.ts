import { join } from "node:path";
import { expect, it } from "vitest";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, sh, tmp, write } from "./helpers.js";

const branch = "refs/heads/topic";
const row = (id: number, target = "main") => ({
  pullRequestId: id, title: "Synthetic proof", status: "active",
  description: "## Verification\n\nPrior observation.\n",
  sourceRefName: branch, targetRefName: `refs/heads/${target}`,
  repository: { id: "own-repo", name: "test-repo", project: { id: "own-project", name: "test-project" } },
});

function world({ rows = [row(42)], detail = row(42), pages = false, stuck = false }: {
  rows?: ReturnType<typeof row>[];
  detail?: ReturnType<typeof row>;
  pages?: boolean;
  stuck?: boolean;
} = {}) {
  const dir = tmp(), input = tmp();
  sh(dir, ["init", "-b", "topic"]);
  sh(dir, ["commit", "--allow-empty", "-m", "Synthetic baseline"]);
  sh(dir, ["config", "remote.origin.url", "https://dev.azure.com/ferron-test/test-project/_git/test-repo"]);
  write(input, "observation.md", "Functional observation: one approved row.");
  const f = fakeFetch([
    { match: /pullrequests\?/, respond: (call) => {
      const more = new URL(call.url).searchParams.has("continuationToken");
      if (stuck) return { body: { value: more ? [] : rows }, headers: { "x-ms-continuationtoken": "repeat" } };
      return { body: { value: more ? [row(43, "release")] : rows },
        headers: pages && !more ? { "x-ms-continuationtoken": "next" } : {} };
    } },
    { match: /pullrequests\/42\?/, respond: () => ({ body: detail }) },
    { match: /pullrequests\/43\?/, respond: () => ({ body: row(43, "release") }) },
    { method: "PATCH", match: /pullrequests\/\d+\?/, respond: c => ({ body: { pullRequestId: Number(/pullrequests\/(\d+)/.exec(c.url)![1]), ...c.body } }) },
  ]);
  const { ctx, errs } = ctxFor(dir, f.fn);
  const run = (extra: string[] = []) => main([
    "pr", "update", "--evidence-file", join(input, "observation.md"), "--json", ...extra,
  ], ctx);
  return { run, errs, calls: f.calls };
}

it("updates the only active PR with one list and one detail read", async () => {
  const w = world();
  expect(await w.run(), w.errs.join("\n")).toBe(0);
  expect(w.calls.map(call => call.method)).toEqual(["GET", "GET", "PATCH"]);
  expect(w.calls.at(-1)?.url).toMatch(/pullrequests\/42\?/);
});

it("honors an explicit PR without making a branch selection", async () => {
  const w = world({ rows: [row(42), row(43, "release")] });
  expect(await w.run(["--pr", "43"]), w.errs.join("\n")).toBe(0);
  expect(w.calls.map(call => call.method)).toEqual(["GET", "PATCH"]);
  expect(w.calls.every(call => /pullrequests\/43\?/.test(call.url))).toBe(true);
});

it.each([{ rows: [row(42), row(43, "release")] }, { pages: true }])(
  "refuses to infer one PR when multiple are active (%j)", async options => {
    const w = world(options);
    expect(await w.run()).not.toBe(0);
    expect(w.errs.join("\n")).toContain("more than one active pull request");
    expect(w.calls.map(call => call.method)).toEqual(options.pages ? ["GET", "GET"] : ["GET"]);
  },
);

it.each([
  { sourceRefName: "refs/heads/different" }, { targetRefName: "refs/heads/different" }, { status: "abandoned" },
])("refuses if the selected PR changed before detail was read (%j)", async change => {
  const w = world({ detail: { ...row(42), ...change } });
  expect(await w.run()).not.toBe(0);
  expect(w.errs.join("\n")).toContain("changed state or branches");
  expect(w.calls.map(call => call.method)).toEqual(["GET", "GET"]);
});

it("cannot prove uniqueness from a repeated continuation token", async () => {
  const w = world({ stuck: true });
  expect(await w.run()).not.toBe(0);
  expect(w.errs.join("\n")).toContain("cannot verify");
  expect(w.calls.map(call => call.method)).toEqual(["GET", "GET"]);
});

it("refuses conflicting repository identity between list and detail", async () => {
  const valid = row(42);
  const w = world({ detail: { ...valid, repository: { ...valid.repository, id: "different-repo" } } });
  expect(await w.run()).not.toBe(0);
  expect(w.errs.join("\n")).toContain("cannot verify");
  expect(w.calls.map(call => call.method)).toEqual(["GET", "GET"]);
});

it.each(["list", "detail"])("refuses a matching branch in a fork reported by the %s", async phase => {
  const fork = { ...row(42), forkSource: { repository: { id: "another-repo" } } };
  const w = world(phase === "list" ? { rows: [fork] } : { detail: fork });
  expect(await w.run()).not.toBe(0);
  expect(w.errs.join("\n")).toContain("cannot verify");
  expect(w.calls.map(call => call.method)).toEqual(phase === "list" ? ["GET"] : ["GET", "GET"]);
});
