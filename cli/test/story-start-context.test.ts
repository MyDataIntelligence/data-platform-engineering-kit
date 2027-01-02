import { renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { commands, main } from "../src/router.js";
import * as storyContext from "../src/lib/storyContext.js";
import { ctxFor, fakeFetch, sh, write, type Route } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";

const ID = 731;
const TITLE = "Zoekresultaten voor planners";
const BRANCH = "feature/731-zoekresultaten-voor-planners";
const DESCRIPTION = "Als planner wil ik de zoekresultaten controleren. " + "De zoekfunctie moet de juiste planning tonen. ".repeat(8) + "Behoud ook de laatste afspraak.";
const ACCEPTANCE = "<ul><li>[ ] Toon de planning in volgorde.</li><li>[ ] Behoud de zoekresultaten.</li></ul>";
const PR_LINK = { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/proj%2Frepo%2F12" };
const OLD_BRANCH = { rel: "ArtifactLink", url: "vstfs:///Git/Ref/proj%2Frepo%2FGBfeature%2F731-eerder" };

function setup(options: { state?: string; project?: string; routes?: Route[]; template?: string; relations?: typeof PR_LINK[] } = {}) {
  const parent = newParent();
  const { dir, bare } = makeNamedRepo(parent, "test-repo");
  write(dir, ".agents/skills/_shared/references/team.yaml", "language: nl\npullRequest:\n  language: nl\nworkItems:\n  states:\n    active: Active\n    finished: Done\n");
  write(dir, ".agents/skills/_shared/assets/story-template.md", options.template ?? "## Description\n\n## Acceptance criteria\n\n## Technical notes\n\n## Out of scope\n");
  write(dir, "src/planning/zoekresultaten.py", "def find_planning(): return []\n");
  write(dir, "src/legacy.py", "old = 1\n");
  write(dir, "src/unrelated.py", "weather = 1\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "fixture"]);
  sh(dir, ["push", "origin", "main"]);
  const patches: { ops: any[]; contentType: string }[] = [];
  const routes: Route[] = [
    ...(options.routes ?? []),
    { match: /\/_apis\/wit\/workitems\/731\?/, respond: () => ({ body: {
      id: ID,
      fields: {
        "System.Title": TITLE, "System.WorkItemType": "User Story", "System.State": options.state ?? "New",
        ...(options.project ? { "System.TeamProject": options.project } : {}),
        "System.Description": `<p>${DESCRIPTION}</p><h2>Technical notes</h2><p>Behoud het planning-contract.</p><h2>Out of scope</h2><p>Geen externe services.</p>`,
        "Microsoft.VSTS.Common.AcceptanceCriteria": ACCEPTANCE,
      },
      relations: options.relations ?? [PR_LINK, PR_LINK, OLD_BRANCH],
    } }) },
    { match: /wit\/workitemtypes\/User%20Story\/states/, respond: () => ({ body: { value: [
      { name: "New", category: "Proposed" }, { name: "Active", category: "InProgress" }, { name: "Done", category: "Completed" },
    ] } }) },
    { match: /pullrequests\/12\/iterations\/2\/changes/, respond: () => ({ body: { changeEntries: [{ item: { path: "/src/legacy.py" } }] } }) },
    { match: /pullrequests\/12\/iterations\?/, respond: () => ({ body: { value: [{ id: 2 }] } }) },
    { match: /pullrequests\/12\?/, respond: () => ({ body: {
      pullRequestId: 12, title: "Eerste planning", status: "completed", sourceRefName: "refs/heads/feature/731-eerder", targetRefName: "refs/heads/main",
    } }) },
    ...storyRoutes(ID, { title: TITLE }, patches),
  ];
  const f = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(dir, f.fn);
  const run = (flags: string[]) => main(["story", "start", "--id", String(ID), ...flags], ctx, commands);
  const storyReads = () => f.calls.filter((c) => c.method === "GET" && /\/_apis\/wit\/workitems\/731\?/.test(c.url));
  const prReads = () => f.calls.filter((c) => c.method === "GET" && /pullrequests\/12(?:\/|\?)/.test(c.url));
  const writes = () => f.calls.filter((c) => c.method === "PATCH" || c.method === "POST");
  return { parent, dir, bare, ctx, lines, errs, patches, run, storyReads, prReads, writes, calls: f.calls };
}

describe("linked PRs in a story start across repositories", () => {
  const project = "aaaa0000-0000-0000-0000-000000000001";
  const first = "bbbb0000-0000-0000-0000-000000000002";
  const second = "cccc0000-0000-0000-0000-000000000003";
  const link = (repo: string, id: number, proj = project) => ({
    rel: "ArtifactLink", url: `vstfs:///Git/PullRequestId/${proj}%2F${repo}%2F${id}`,
  });
  const repos = ["test-repo", "other-repo"];
  const flags = ["--json", "--repos", repos.join(","), "--base", "main", "--no-checkout"];
  function pair(relations: typeof PR_LINK[], extra: Route[] = [], other = second) {
    const repository = (name: string) => ({ id: name === repos[0] ? first : other, name, project: { id: project } });
    const t = setup({ relations, routes: [
      ...extra,
      { match: /git\/repositories\/[^/?]+\?/, respond: c => ({ body: repository(/repositories\/([^/?]+)/.exec(c.url)![1]) }) },
      { match: /\/pullrequests\/\d+/, respond: c => {
        const path = new URL(c.url).pathname;
        const [, name, number] = /repositories\/([^/]+)\/pullrequests\/(\d+)/.exec(path)!;
        const id = Number(number);
        if (name !== repos[id % 2]) return { status: 404 };
        if (path.endsWith("/changes")) return { body: { changeEntries: [{ item: { path: id % 2 ? "/README.md" : "/src/legacy.py" } }] } };
        if (path.endsWith("/iterations")) return { body: { value: [{ id: 2 }] } };
        return { body: { pullRequestId: id, title: `Change ${id}`, status: "completed", repository: repository(name) } };
      } },
    ] });
    const checkout = makeNamedRepo(t.parent, repos[1]);
    const paths = () => t.calls.filter(c => c.method === "GET" && c.url.includes("/pullrequests/"))
      .map(c => new URL(c.url).pathname.split("/repositories/")[1]);
    return { ...t, paths, checkout };
  }

  function changeRemote(t: ReturnType<typeof pair>, url: string) {
    const { dir, bare } = t.checkout;
    sh(dir, ["config", `url.${bare.replace(/\\/g, "/")}.insteadOf`, url]);
    sh(dir, ["config", "remote.origin.url", url]);
  }

  it("uses six PR reads instead of eight while preserving the original repository order and file ranking", async () => {
    const t = pair([link(second, 13), link(first.toUpperCase(), 12)]);
    expect(await t.run(["--work", ...flags])).toBe(0);
    const { context } = JSON.parse(t.lines[0]);
    const reads = t.paths();
    expect(reads.sort()).toEqual(["test-repo/pullrequests/12", "other-repo/pullrequests/13"]
      .flatMap(p => [p, p + "/iterations", p + "/iterations/2/changes"]).sort());
    expect(t.calls.filter(c => c.method === "GET" && /git\/repositories\/[^/?]+\?/.test(c.url))).toHaveLength(2);
    expect(t.storyReads()).toHaveLength(1);
    expect(t.patches.flatMap(p => p.ops.map(op => op.path))).toEqual(["/relations/-", "/relations/-", "/fields/System.State"]);
    expect(context.prs.map((pr: { id: number }) => pr.id)).toEqual([12, 13]);
    expect(context.files).toEqual(expect.arrayContaining([
      expect.objectContaining({ repo: repos[0], path: "src/legacy.py", reason: "touched by PR !12" }),
      expect.objectContaining({ repo: repos[1], path: "README.md", reason: "touched by PR !13" }),
    ]));
    const separate = JSON.parse(await storyContext.storyContext(t.ctx, { id: ID, repos, json: true }));
    expect(t.paths().slice(reads.length)).toHaveLength(8);
    expect(context.files).toEqual(separate.files);
    expect(context.prs).toEqual(separate.prs);
    expect(t.writes()).toHaveLength(3);
  });

  it("searches both repositories once per number for duplicate, conflicting, foreign and incomplete links", async () => {
    const t = pair([link(first, 12), link(first, 12), link(second, 13), link(first, 13),
      link(first, 14, second), link("other", 15), { ...PR_LINK, url: "vstfs:///Git/PullRequestId/16" }]);
    expect(await t.run(["--context", ...flags])).toBe(0);
    const details = t.paths().filter(path => /pullrequests\/\d+$/.test(path));
    expect(details.sort()).toEqual(repos.flatMap(r => [12, 13, 14, 15, 16].map(id => `${r}/pullrequests/${id}`)).sort());
    expect(t.paths()).toHaveLength(20);
    expect(JSON.parse(t.lines[0]).context.prs).toHaveLength(5);
    expect(t.writes()).toHaveLength(3);
  });

  it("ignores numbers in web addresses, queries and branch names while keeping valid artifact links", async () => {
    const t = pair([link(first, 12),
      { ...PR_LINK, url: "https://dev.azure.com/ferron-org/test-project/PullRequestId/7?tab=14" },
      { ...PR_LINK, url: "https://example.invalid/PullRequestId/16" },
      { ...PR_LINK, url: link(first, 12).url + "?tab=18" },
      { ...PR_LINK, url: "vstfs:///Git/Ref/proj%2Frepo%2FGBfeature%2FPullRequestId%2F20" },
    ]);
    expect(await t.run(["--context", ...flags])).toBe(0);
    const { context } = JSON.parse(t.lines[0]);
    expect(context.prs).toEqual([{ id: 12, title: "Change 12", status: "completed" }]);
    expect(context.branches).toContain("feature/PullRequestId/20");
    expect(t.paths()).toHaveLength(3);
    expect(t.writes()).toHaveLength(3);
  });

  it("prefers complete metadata from the wider search without moving the PR", async () => {
    const t = pair([link(first, 13), link(first, 12)], [
      { match: /test-repo\/pullrequests\/13\?/, respond: () => ({ body: {
        pullRequestId: 13, title: " ", status: "active", repository: { id: first, project: { id: project } },
      } }) },
      { match: /test-repo\/pullrequests\/13\/iterations\?/, respond: () => ({ body: { value: [{ id: 1 }] } }) },
      { match: /test-repo\/pullrequests\/13\/iterations\/1\/changes/, respond: () => ({
        body: { changeEntries: [{ item: { path: "/README.md" } }] },
      }) },
    ]);
    expect(await t.run(["--context", ...flags])).toBe(0);
    const { context } = JSON.parse(t.lines[0]);
    expect(context.prs).toEqual([13, 12].map(id => ({ id, title: `Change ${id}`, status: "completed" })));
    const separate = JSON.parse(await storyContext.storyContext(t.ctx, { id: ID, repos, json: true }));
    expect(context.prs).toEqual(separate.prs);
    expect(context.files).toEqual(separate.files);
  });

  it("checks the project and repository names against each checkout before trusting its IDs", async () => {
    const elsewhere = "dddd0000-0000-0000-0000-000000000004";
    const target = { id: second, name: repos[1], project: { id: elsewhere, name: "other-project" } };
    const t = pair([link(second, 12, elsewhere), link(first, 13), link(second, 15, elsewhere)], [
      { match: /other-project\/_apis\/git\/repositories\/other-repo\?/, respond: () => ({ body: target }) },
      { match: /other-repo\/pullrequests\/12\?/, respond: () => ({ body: {
        pullRequestId: 12, title: "Wrong project", status: "active",
        repository: { ...target, project: { id: elsewhere, name: "test-project" } },
      } }) },
      { match: /test-repo\/pullrequests\/13\?/, respond: () => ({ body: {
        pullRequestId: 13, title: "Wrong repository", status: "active", repository: { id: first, name: repos[1], project: { id: project } },
      } }) },
      { match: /other-repo\/pullrequests\/(13|15)\?/, respond: c => {
        const id = c.url.includes("/13?") ? 13 : 15;
        return { body: { pullRequestId: id, title: `Change ${id}`, status: "active", repository: target } };
      } },
    ]);
    changeRemote(t, "https://dev.azure.com/ferron-org/other-project/_git/other-repo");
    expect(await t.run(["--work", ...flags])).toBe(0);
    expect(t.paths()).not.toContain("other-repo/pullrequests/12/iterations");
    expect(t.paths()).not.toContain("test-repo/pullrequests/13/iterations");
    expect(t.paths()).not.toContain("test-repo/pullrequests/15");
    expect(JSON.parse(t.lines[0]).context.prs.map((pr: { title: string }) => pr.title)).toEqual(["Change 12", "Change 13", "Change 15"]);
    expect(t.writes()).toHaveLength(3);
  });

  it("keeps the PR and its files when a blank repository or project ID requires a wider search", async () => {
    const t = pair([link(first, 12), link(second, 13)], [
      { match: /test-repo\/pullrequests\/12\?/, respond: () => ({ body: {
        pullRequestId: 12, title: "Known 12", status: "completed", repository: { id: " ", project: { id: project } },
      } }) },
      { match: /other-repo\/pullrequests\/13\?/, respond: () => ({ body: {
        pullRequestId: 13, title: "Known 13", status: "active", repository: { id: second, project: { id: "" } },
      } }) },
    ]);
    expect(await t.run(["--work", ...flags])).toBe(0);
    const { context } = JSON.parse(t.lines[0]);
    expect(t.paths()).toHaveLength(8);
    expect(t.paths()).toEqual(expect.arrayContaining(["other-repo/pullrequests/12", "test-repo/pullrequests/13"]));
    expect(context.prs.map((pr: { title: string }) => pr.title)).toEqual(["Known 12", "Known 13"]);
    const separate = JSON.parse(await storyContext.storyContext(t.ctx, { id: ID, repos, json: true }));
    expect(context.prs).toEqual(separate.prs);
    expect(context.files).toEqual(separate.files);
    expect(t.writes()).toHaveLength(3);
  });

  it("rejects a conflicting repository or project ID before reading its iterations", async () => {
    const t = pair([link(second, 12), link(first, 13)], [
      { match: /other-repo\/pullrequests\/12\?/, respond: () => ({ body: {
        pullRequestId: 12, title: "Wrong project", status: "active", repository: { id: second, project: { id: first } },
      } }) },
      { match: /test-repo\/pullrequests\/13\?/, respond: () => ({ body: {
        pullRequestId: 13, title: "Wrong repository", status: "active", repository: { id: second, project: { id: project } },
      } }) },
    ]);
    expect(await t.run(["--context", ...flags])).toBe(0);
    expect(t.paths()).toHaveLength(8);
    expect(t.paths()).not.toContain("other-repo/pullrequests/12/iterations");
    expect(t.paths()).not.toContain("test-repo/pullrequests/13/iterations");
    expect(JSON.parse(t.lines[0]).context.prs.map((pr: { title: string }) => pr.title)).toEqual(["Change 12", "Change 13"]);
    expect(t.writes()).toHaveLength(3);
  });

  it("only narrows the search after every iteration page has a value array", async () => {
    const t = pair([link(second, 28), link(second, 13)], [
      { match: /other-repo\/pullrequests\/(28|13)\/iterations\?/, respond: c => {
        const url = new URL(c.url);
        if (!url.searchParams.has("continuationToken"))
          return { body: { value: [{ id: 1 }] }, headers: { "x-ms-continuationtoken": "next" } };
        return { body: url.pathname.includes("/28/") ? {} : { value: [{ id: 2 }] } };
      } },
      { match: /other-repo\/pullrequests\/28\?/, respond: () => ({ body: {
        pullRequestId: 28, title: "Partial", status: "active", repository: { id: second, project: { id: project } },
      } }) },
      { match: /other-repo\/pullrequests\/28\/iterations\/1\/changes/, respond: () => ({
        body: { changeEntries: [{ item: { path: "/README.md" } }] },
      }) },
    ]);
    expect(await t.run(["--work", ...flags])).toBe(0);
    const { context } = JSON.parse(t.lines[0]);
    const requests = t.calls.filter(c => c.method === "GET" && c.url.includes("/pullrequests/")).map(c => c.url);
    expect(requests).toHaveLength(10);
    expect(new Set(requests).size).toBe(10);
    expect(requests.filter(url => new URL(url).searchParams.get("continuationToken") === "next")).toHaveLength(2);
    expect(t.paths()).toEqual(expect.arrayContaining(["test-repo/pullrequests/28", "other-repo/pullrequests/13/iterations/2/changes"]));
    expect(t.paths()).not.toContain("other-repo/pullrequests/28/iterations/1/changes");
    expect(t.paths()).not.toContain("test-repo/pullrequests/13");
    expect(context.prs.map((pr: { title: string }) => pr.title)).toEqual(["Change 28", "Change 13"]);
    const separate = JSON.parse(await storyContext.storyContext(t.ctx, { id: ID, repos, json: true }));
    expect(t.paths()).toHaveLength(10 + 11);
    expect(context.prs).toEqual(separate.prs);
    expect(context.files).toEqual(separate.files);
    expect(t.writes()).toHaveLength(3);
  });

  it("keeps the cross-project search broad on partial PR responses, including incomplete iteration pages", async () => {
    const elsewhere = "dddd0000-0000-0000-0000-000000000004";
    const repository = { id: second, name: repos[1], project: { id: elsewhere, name: "other-project" } };
    const partial = [12, 14, 16, 18, 20, 22, 24];
    const t = pair([...partial, 13, 15].map(id => link(second, id, elsewhere)), [
      { match: /other-project\/.*\/repositories\/other-repo\?/, respond: () => ({ body: repository }) },
      { match: /other-project\/.*\/other-repo\/pullrequests\/(\d+)/, respond: (c): ReturnType<Route["respond"]> => {
        const url = new URL(c.url);
        const id = Number(/pullrequests\/(\d+)/.exec(url.pathname)![1]);
        if (url.pathname.endsWith("/iterations")) {
          const body = { count: 1, value: [{ id: 2 }] };
          if (id === 14 || id === 15) return { status: 206, body };
          if (id === 16) return { headers: { "content-range": "items 0-0/2" }, body };
          if (id === 18) return { body: { ...body, count: 2 } };
          if (id === 20) return { body: { ...body, continuationToken: "more" } };
          if (id === 13 && !url.searchParams.has("continuationToken"))
            return { headers: { "x-ms-continuationtoken": "next" }, body: { count: 1, value: [{ id: 1 }] } };
          return { body };
        }
        if (url.pathname.endsWith("/changes")) {
          const body = { changeEntries: [{ item: { path: "/README.md" } }] };
          if (id === 22) return { headers: { "x-ms-continuationtoken": "more" }, body };
          if (id === 24) return { headers: { "content-type": "multipart/byteranges" }, body };
          return { body };
        }
        return { status: id === 12 ? 206 : 200, body: { pullRequestId: id, title: `Change ${id}`, status: "completed", repository } };
      } },
    ]);
    changeRemote(t, "https://dev.azure.com/ferron-org/other-project/_git/other-repo");
    expect(await t.run(["--context", ...flags])).toBe(0);
    const paths = t.paths();
    for (const id of [...partial, 15]) expect(paths).toContain(`test-repo/pullrequests/${id}`);
    expect(paths).not.toContain("other-repo/pullrequests/12/iterations");
    for (const id of [14, 15, 16, 18, 20]) expect(paths).not.toContain(`other-repo/pullrequests/${id}/iterations/2/changes`);
    expect(paths).toContain("other-repo/pullrequests/13/iterations/2/changes");
    expect(paths).not.toContain("test-repo/pullrequests/13");
    const { context } = JSON.parse(t.lines[0]);
    expect(context.prs.map((pr: { id: number }) => pr.id)).toEqual([...partial, 13, 15]);
    expect(context.files).toContainEqual(expect.objectContaining({ repo: repos[1], path: "README.md", reason: "touched by PR !13" }));
    const separate = JSON.parse(await storyContext.storyContext(t.ctx, { id: ID, repos, json: true }));
    expect(context.files).toEqual(separate.files);
    expect(context.prs).toEqual(separate.prs);
    expect(t.writes()).toHaveLength(3);
  });

  it("never ranks the last visible iteration after a repeated token in either search", async () => {
    let pages = 0;
    const t = pair([link(second, 13)], [
      { match: /other-repo\/pullrequests\/13\/iterations\?/, respond: () => {
        if (++pages === 3) return { body: { value: [{ id: 3 }] } };
        return { body: { value: [{ id: pages }] }, headers: { "x-ms-continuationtoken": "again" } };
      } },
      { match: /other-repo\/pullrequests\/13\/iterations\/3\/changes/, respond: () => ({ body: { changeEntries: [] } }) },
    ]);
    expect(await t.run(["--context", ...flags])).toBe(0);
    expect(pages).toBe(2);
    expect(t.paths()).toHaveLength(4);
    expect(t.paths()).toContain("test-repo/pullrequests/13");
    pages = 0;
    const separate = JSON.parse(await storyContext.storyContext(t.ctx, { id: ID, repos, json: true }));
    expect(pages).toBe(2);
    expect(t.paths().some(path => path.endsWith("/changes"))).toBe(false);
    const { context } = JSON.parse(t.lines[0]);
    expect(context.prs).toEqual([{ id: 13, title: "Change 13", status: "completed" }]);
    expect(context.prs).toEqual(separate.prs);
    expect(context.files).toEqual(separate.files);
    expect(JSON.stringify(context.files)).not.toContain("PR !13");
    expect(t.writes()).toHaveLength(3);
  });

  it("keeps the broad ranking and order when a matching repository returns incomplete HTTP 200 data", async () => {
    const ids = [12, 14, 16, 18, 20, 22, 24, 26];
    const entry = { item: { path: "/README.md" } };
    const partial = ids.map((id): Route => ({
      match: new RegExp(`other-repo/pullrequests/${id}(?:/|\\?)`),
      respond: c => {
        const path = new URL(c.url).pathname;
        if (path.endsWith("/iterations")) {
          if (id === 16) return { body: {} };
          return { body: { value: id === 26 ? [{ id: 2 }, { id: 0 }] : [{ id: 2 }] } };
        }
        if (path.endsWith("/changes")) {
          if (id === 18) return { body: {} };
          if (id === 20) return { body: { changeEntries: [entry, {}] } };
          if (id === 22) return { body: { changeEntries: [entry], nextSkip: 1 } };
          return { body: { changeEntries: id === 24 ? [] : [entry] } };
        }
        return { body: { pullRequestId: id, title: id === 12 ? " " : "Partial", status: id === 14 ? undefined : "active",
          repository: { id: second, project: { id: project } } } };
      },
    }));
    const t = pair([link(second, 13), ...ids.map(id => link(second, id))], partial);
    expect(await t.run(["--work", ...flags])).toBe(0);
    const { context } = JSON.parse(t.lines[0]);
    const reads = t.paths();
    expect(new Set(reads).size).toBe(reads.length);
    for (const id of ids) expect(reads).toContain(`test-repo/pullrequests/${id}`);
    expect(reads).not.toContain("test-repo/pullrequests/13");
    expect(context.prs.map((pr: { id: number }) => pr.id)).toEqual([...ids, 13]);
    const separate = JSON.parse(await storyContext.storyContext(t.ctx, { id: ID, repos, json: true }));
    expect(context.prs).toEqual(separate.prs);
    expect(context.files).toEqual(separate.files);
    expect(t.writes()).toHaveLength(3);
  });

  it("searches both organizations even when each artifact matches a known repository", async () => {
    const t = pair([link(second, 13), link(first, 12)]);
    changeRemote(t, "https://dev.azure.com/other-org/test-project/_git/other-repo");
    expect(await t.run(["--context", ...flags])).toBe(0);
    expect(t.paths()).toHaveLength(8);
    expect(t.calls.some(c => c.url.includes("/other-org/test-project/_apis/git/repositories/other-repo/pullrequests/12?"))).toBe(true);
    expect(t.paths()).toContain("test-repo/pullrequests/13");
    expect(JSON.parse(t.lines[0]).context.prs.map((pr: { id: number }) => pr.id)).toEqual([12, 13]);
    expect(t.writes()).toHaveLength(3);
  });

  it("does not mix titles or file scores for the same PR number in two organizations", async () => {
    const t = pair([link(second, 13), link(first, 12)], [
      { match: /(?:other-repo\/pullrequests\/12|test-repo\/pullrequests\/13)(?:\/|\?)/, respond: c => {
        const path = new URL(c.url).pathname;
        if (path.endsWith("/iterations")) return { body: { value: [{ id: 2 }] } };
        if (path.endsWith("/changes")) return { body: { changeEntries: [{ item: { path: "/README.md" } }] } };
        const other = path.includes("/other-repo/");
        return { body: { pullRequestId: other ? 12 : 13, title: "Unrelated", status: "active",
          repository: { id: other ? second : first, project: { id: project } } } };
      } },
    ]);
    changeRemote(t, "https://dev.azure.com/other-org/test-project/_git/other-repo");
    expect(await t.run(["--context", ...flags])).toBe(0);
    const { context } = JSON.parse(t.lines[0]);
    expect(context.prs.map((pr: { title: string }) => pr.title)).toEqual(["Change 12", "Change 13"]);
    expect(context.files).toContainEqual(expect.objectContaining({ repo: repos[1], path: "README.md", reason: "touched by PR !13" }));
    expect(context.files).not.toContainEqual(expect.objectContaining({ repo: repos[0], path: "README.md", reason: expect.stringContaining("PR !13") }));
    const separate = JSON.parse(await storyContext.storyContext(t.ctx, { id: ID, repos, json: true }));
    expect(context.prs).toEqual(separate.prs);
    expect(context.files).toEqual(separate.files);
    expect(t.writes()).toHaveLength(3);
  });

  it("does not choose between two checkouts reporting the same repository ID", async () => {
    const t = pair([link(first, 12)], [], first);
    expect(await t.run(["--context", ...flags])).toBe(0);
    expect(t.paths()).toHaveLength(4);
    expect(t.paths()).toContain("other-repo/pullrequests/12");
    // Both branches point at the same artifact, so only one link is added.
    expect(t.writes()).toHaveLength(2);
  });

  it("tries the other repository on denied, mismatched or incomplete reads without repeating any request", async () => {
    const t = pair([link(second, 12), link(first, 13), link(second, 14), link(second, 15)], [
      { match: /other-repo\/pullrequests\/12\?/, respond: () => ({ status: 403 }) },
      { match: /test-repo\/pullrequests\/13\?/, respond: () => ({ body: { pullRequestId: 99, title: "Wrong PR" } }) },
      { match: /other-repo\/pullrequests\/14\?/, respond: () => ({ body: {
        pullRequestId: 14, repository: { id: second, project: { id: project } },
      } }) },
      { match: /other-repo\/pullrequests\/14\/iterations\?/, respond: () => ({ status: 403 }) },
      { match: /other-repo\/pullrequests\/15\?/, respond: () => ({ body: {
        pullRequestId: 15, title: "Change 15", status: "completed", repository: { id: second },
      } }) },
    ]);
    expect(await t.run(["--work", ...flags])).toBe(0);
    expect(t.paths()).toHaveLength(17);
    expect(new Set(t.paths()).size).toBe(17);
    expect(t.paths()).toContain("test-repo/pullrequests/15");
    expect(JSON.parse(t.lines[0]).context.prs.map((pr: { title: string }) => pr.title))
      .toEqual(["Change 12", "Change 14", "Change 13", "Change 15"]);
    expect(t.storyReads()).toHaveLength(1);
    expect(t.writes()).toHaveLength(3);
  });
});

describe("resuming local story work", () => {
  const branch = "feature/731-local";
  const published = (bare: string) => sh(bare, ["for-each-ref", "--format=%(refname)", `refs/heads/${branch}`]);

  it.each([[], ["--json"], ["--dry-run"]].map(flags => ({ flags })))("keeps local commits, edits and story state private with --work $flags", async ({ flags }) => {
    const t = setup();
    t.ctx.env.OPENCODE_SESSION_ID = "test";
    sh(t.dir, ["switch", "-c", branch]);
    sh(t.dir, ["commit", "--allow-empty", "-m", "private work"]);
    write(t.dir, "src/legacy.py", "changed = True\n");
    const head = sh(t.dir, ["rev-parse", "HEAD"]);
    const diff = sh(t.dir, ["diff"]);
    expect(await t.run(["--work", ...flags])).toBe(0);
    expect(published(t.bare)).toBe("");
    expect(t.writes()).toHaveLength(0);
    expect(t.storyReads()).toHaveLength(1);
    expect(t.calls).toHaveLength(1 + t.prReads().length);
    expect(sh(t.dir, ["branch", "--show-current"])).toBe(branch);
    expect(sh(t.dir, ["rev-parse", "HEAD"])).toBe(head);
    expect(sh(t.dir, ["diff"])).toBe(diff);
    const out = t.lines.join("\n");
    expect(out).toContain("Toon de planning in volgorde.");
    expect(out).not.toContain("dpek commit");
    if (flags.includes("--json")) {
      expect(JSON.parse(out)).toMatchObject({
        story: ID, state: "state stays New", readOnly: true,
        repos: [{ branch, resumed: true, created: false, pushed: false, linked: false, checkedOut: false }],
        context: { work: { onStoryBranch: true } },
      });
    } else {
      expect(out).toContain(`local branch '${branch}'`);
      expect(out).toContain("No push, link or state change");
      expect(out.includes("Implement locally")).toBe(!flags.includes("--dry-run"));
    }
  });

  it.each(["removed", "removed with local work", "ahead", "moved", "offline"])(
    "keeps the existing story private when the upstream is %s",
    async (state) => {
      const t = setup();
      t.ctx.env.OPENCODE_SESSION_ID = "test";
      const ref = `refs/heads/${branch}`;
      sh(t.dir, ["switch", "-c", branch]);
      sh(t.dir, ["commit", "--allow-empty", "-m", "published work"]);
      sh(t.dir, ["push", "origin", branch]);
      const tracked = sh(t.dir, ["rev-parse", `refs/remotes/origin/${branch}`]);
      if (state.startsWith("removed")) sh(t.bare, ["update-ref", "-d", ref]);
      if (state === "moved") sh(t.bare, ["update-ref", ref, "refs/heads/main"]);
      if (state === "ahead" || state === "removed with local work") sh(t.dir, ["commit", "--allow-empty", "-m", "private work"]);
      const head = sh(t.dir, ["rev-parse", "HEAD"]);
      const refs = ["for-each-ref", "--format=%(refname) %(objectname)"];
      const before = sh(t.bare, refs);
      const bare = state === "offline" ? t.bare + "-offline" : t.bare;
      if (bare !== t.bare) renameSync(t.bare, bare);

      expect(await t.run(["--work", "--json"])).toBe(0);
      expect(sh(bare, refs)).toBe(before);
      expect(t.writes()).toHaveLength(0);
      expect(t.storyReads()).toHaveLength(1);
      expect(sh(t.dir, ["rev-parse", "HEAD"])).toBe(head);
      expect(sh(t.dir, ["rev-parse", `refs/remotes/origin/${branch}`])).toBe(tracked);
      expect(JSON.parse(t.lines[0])).toMatchObject({
        readOnly: true, repos: [{ branch, resumed: true, created: false, pushed: false, linked: false }],
      });
    },
  );

  it("keeps an explicit start, a named setup and a terminal start available", async () => {
    for (const [agent, ...flags] of [["test"], ["test", "--work", "--branch", branch], ["", "--work"]]) {
      const t = setup();
      t.ctx.env.DPEK_AGENT = agent;
      sh(t.dir, ["switch", "-c", branch]);
      expect(await t.run(flags)).toBe(0);
      expect(published(t.bare)).toBe(`refs/heads/${branch}`);
      expect(t.writes().length).toBeGreaterThan(0);
    }
  });

  it.each([
    { checkout: "main", agent: "test", flags: [] },
    { checkout: "detached", agent: "test", flags: [] },
    { checkout: "main", agent: "", flags: [] },
    { checkout: "story", agent: "", flags: [] },
    { checkout: "story", agent: "test", flags: ["--no-checkout"] },
    { checkout: "main", agent: "test", flags: ["--checkout"] },
    { checkout: "main", agent: "test", flags: ["--dry-run"] },
  ])("never publishes private commits discovered by --work from $checkout ($agent, $flags)", async ({ checkout, agent, flags }) => {
    const t = setup();
    t.ctx.env.DPEK_AGENT = agent;
    sh(t.dir, ["switch", "-c", branch]);
    sh(t.dir, ["commit", "--allow-empty", "-m", "private work"]);
    const local = sh(t.dir, ["rev-parse", branch]);
    if (checkout === "main") sh(t.dir, ["switch", "main"]);
    if (checkout === "detached") sh(t.dir, ["switch", "--detach", "main"]);
    const head = sh(t.dir, ["branch", "--show-current"]);
    expect(await t.run(["--work", ...flags])).toBe(1);
    expect(t.errs.join("\n")).toMatch(/local work.*--branch/i);
    expect(published(t.bare)).toBe("");
    expect(t.writes()).toHaveLength(0);
    expect(sh(t.dir, ["rev-parse", branch])).toBe(local);
    expect(sh(t.dir, ["branch", "--show-current"])).toBe(head);
  });

  it("does not recreate a removed remote story from another checkout with --work", async () => {
    const t = setup();
    t.ctx.env.CODEX_SESSION_ID = "test";
    sh(t.dir, ["switch", "-c", branch]);
    sh(t.dir, ["commit", "--allow-empty", "-m", "previous work"]);
    sh(t.dir, ["push", "origin", branch]);
    sh(t.dir, ["switch", "main"]);
    sh(t.bare, ["update-ref", "-d", `refs/heads/${branch}`]);
    expect(await t.run(["--work"])).toBe(1);
    expect(t.errs.join("\n")).toMatch(/local work.*--branch/i);
    expect(published(t.bare)).toBe("");
    expect(t.writes()).toHaveLength(0);
  });

  it("still sets up a branch at the published base when no private commit would leave this checkout", async () => {
    const t = setup();
    t.ctx.env.CODEX_SESSION_ID = "test";
    sh(t.dir, ["branch", branch, "origin/main"]);
    expect(await t.run(["--work", "--json"]), t.errs.join("\n")).toBe(0);
    expect(JSON.parse(t.lines[0]).repos[0]).toMatchObject({ branch, created: false, pushed: true, linked: true });
    expect(sh(t.bare, ["rev-parse", branch])).toBe(sh(t.bare, ["rev-parse", "main"]));
  });

  it("does not create or publish a story branch from a local-only base during --work", async () => {
    const t = setup();
    t.ctx.env.DPEK_AGENT = "test";
    sh(t.dir, ["switch", "-c", "local-only"]);
    sh(t.dir, ["commit", "--allow-empty", "-m", "private work"]);
    const refs = ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/"];
    const remote = sh(t.bare, refs);
    const local = sh(t.dir, refs);
    expect(await t.run(["--work", "--base", "local-only"])).toBe(1);
    expect(t.errs.join("\n")).toContain("No published base");
    expect(sh(t.dir, refs)).toBe(local);
    expect(sh(t.bare, refs)).toBe(remote);
    expect(t.writes()).toHaveLength(0);
  });

  it("can preview a new branch at a published base while leaving it absent", async () => {
    const t = setup();
    t.ctx.env.DPEK_AGENT = "test";
    expect(await t.run(["--work", "--dry-run", "--json"]), t.errs.join("\n")).toBe(0);
    expect(JSON.parse(t.lines[0]).dryRun).toBe(true);
    expect(sh(t.dir, ["branch", "--list", BRANCH])).toBe("");
    expect(sh(t.bare, ["branch", "--list", BRANCH])).toBe("");
    expect(t.writes()).toHaveLength(0);
  });

  it("still starts a different story and can repair a missing link after a push", async () => {
    for (const same of [false, true]) {
      const t = setup();
      t.ctx.env.CODEX_SESSION_ID = "test";
      sh(t.dir, ["switch", "-c", same ? branch : "feature/7310-other"]);
      if (same) sh(t.dir, ["push", "origin", branch]);
      expect(await t.run(["--work", "--json"])).toBe(0);
      expect(JSON.parse(t.lines[0]).repos[0]).toMatchObject({ branch: same ? branch : BRANCH, created: !same, linked: true, pushed: !same });
    }
  });

  it("does not fall back to starting when the story cannot be read", async () => {
    const t = setup({ routes: [{ match: /wit\/workitems\/731\?/, respond: () => ({ status: 404 }) }] });
    t.ctx.env.DPEK_AGENT = "test";
    sh(t.dir, ["switch", "-c", branch]);
    expect(await t.run(["--work"])).not.toBe(0);
    expect(published(t.bare)).toBe("");
    expect(t.writes()).toHaveLength(0);
    expect(t.calls).toHaveLength(1);
  });

  it("does not resume a protected branch that happens to contain the number", async () => {
    const t = setup();
    t.ctx.env.CLAUDECODE = "1";
    sh(t.dir, ["switch", "-c", "release/731-rc"]);
    expect(await t.run(["--work"])).not.toBe(0);
    expect(t.errs.join("\n")).toContain("not a story branch");
    expect(t.calls).toHaveLength(0);
    expect(sh(t.bare, ["branch", "--list", "release/*"])).toBe("");
  });

  it("withholds edit guidance if the checkout moves during the story read", async () => {
    const t = setup({ routes: [{ match: /wit\/workitems\/731\?/, respond: () => {
      sh(t.dir, ["switch", "main"]);
      return { body: { id: ID, fields: { "System.Title": TITLE, "System.State": "Active" } } };
    } }] });
    t.ctx.env.OPENCODE = "1";
    sh(t.dir, ["switch", "-c", branch]);
    expect(await t.run(["--work"])).toBe(0);
    expect(t.lines.join("\n")).toContain("Verify the story branch before editing");
    expect(t.lines.join("\n")).not.toContain("Implement locally");
    expect(t.writes()).toHaveLength(0);
    expect(published(t.bare)).toBe("");
  });

  it.each(["branch", "commit"])("stops a link repair if the local %s changes after confirmation", async change => {
    const t = setup({ routes: [{ match: /wit\/workitems\/731\?/, respond: () => {
      sh(t.dir, change === "branch" ? ["switch", "main"] : ["commit", "--allow-empty", "-m", "unpublished"]);
      return { body: { id: ID, fields: { "System.Title": TITLE, "System.State": "Active" } } };
    } }] });
    t.ctx.env.OPENCODE = "1";
    sh(t.dir, ["switch", "-c", branch]);
    sh(t.dir, ["push", "origin", branch]);
    const pushed = sh(t.bare, ["rev-parse", `refs/heads/${branch}`]);
    expect(await t.run(["--work"])).not.toBe(0);
    expect(t.errs.join("\n")).toContain("checkout changed");
    expect(t.writes()).toHaveLength(0);
    expect(sh(t.bare, ["rev-parse", `refs/heads/${branch}`])).toBe(pushed);
    expect(sh(t.dir, ["branch", "--show-current"])).toBe(change === "branch" ? "main" : branch);
  });
});

describe("dpek story start --context", () => {
  it.each(["--work", "--context"])("suggests one prevention lookup for a known topic in %s", async flag => {
    const t = setup();
    write(t.ctx.env.DPEK_CONFIG_HOME!, "insights/private-notes/verified.md",
      "Zoekresultaten\nFix: private repair description\nVerified: sample passed");
    expect(await t.run([flag])).toBe(0);
    const out = t.lines.join("\n");
    expect(out).not.toContain("private repair description");
    expect(out.match(/dpek (?:guidelines show .*--prevent|insights prevent)/g)).toHaveLength(1);
    expect(out).toContain('dpek guidelines show --paths <files> --prevent "zoekresultaten"');
    if (flag === "--context") expect(out).toContain("1 local match");
    expect(t.storyReads()).toHaveLength(1);
  });

  it("rejects two output modes before starting the story", async () => {
    const t = setup();
    expect(await t.run(["--work", "--context"])).not.toBe(0);
    expect(t.errs.join("\n")).toContain("--work already includes the story context");
    expect(t.storyReads()).toHaveLength(0);
    expect(t.writes()).toHaveLength(0);
    expect(sh(t.dir, ["branch", "--show-current"])).toBe("main");
  });

  it("skips tracked files under a directory replaced locally by a link, including nested files", async () => {
    const t = setup();
    const source = join(t.dir, "src");
    const external = join(t.parent, "external");
    renameSync(source, external);
    symlinkSync(external, source, process.platform === "win32" ? "junction" : "dir");
    expect(await t.run(["--work", "--no-checkout", "--json"])).toBe(0);
    const paths = JSON.parse(t.lines[0]).context.files.map((file: { path: string }) => file.path);
    expect(paths.join("\n")).not.toContain("src/");
  });

  it("--work supplies local testing and template facts without repeating lookups, starting tests or creating a PR", async () => {
    const t = setup();
    write(t.dir, ".agents/skills/_shared/references/team.yaml", "language: nl\nworkItems:\n  states:\n    active: Active\ntests:\n  command: 'python3 -m unittest -q {tests}'\n");
    write(t.dir, ".azuredevops/pull_request_template.md", "## Wijzigingen\n\n## Functionele tests\n\n<!-- private text -->\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "test plan"]);
    sh(t.dir, ["push", "origin", "main"]);
    expect(await t.run(["--work"])).toBe(0);
    const out = t.lines.join("\n");
    expect(out).toContain("Behoud ook de laatste afspraak.");
    expect(out).toContain("Toon de planning in volgorde.");
    expect(out).toContain("src/planning/zoekresultaten.py");
    expect(out).toContain("src/legacy.py");
    expect(out).toContain("python3 -m unittest");
    const setupOnly = 'Setup only ("begin aan", "start", "klaarzetten")? STOP. Report branch and state. No file edits.';
    const implement = "Implement locally only if the user requested code changes. Read code and dpek guidelines show";
    expect(out).toContain(setupOnly);
    expect(out).toContain(implement);
    expect(out.indexOf(setupOnly)).toBeLessThan(out.indexOf(implement));
    expect(out).not.toContain("Implement locally.");
    expect(out).toContain("dpek test changed --run --brief --require-pass");
    expect(out).toContain("Fix failures and retest");
    expect(out).toContain("## Functionele tests");
    expect(out).toContain("dpek guidelines show");
    expect(out).toContain("Only on request for a PR");
    expect(out).toContain("first write a regular file outside the repo");
    expect(out).toContain("--body-file <path>");
    expect(out).toContain("one repo, same branch and target, all edits tested and in scope");
    expect(out).toContain("for dbt or custom options, use the pr skill");
    expect(out).toContain("Run exact examples inline on final code");
    expect(out).toContain("Print inputs and results.");
    expect(out).toContain("In one shell call, first write a regular file");
    expect(out).toContain("only for unchanged code");
    expect(out).toContain("Only if writing succeeded, run dpek commit --pr");
    expect(out).toContain("Exit 5? Ask for an explicit choice");
    expect(out).toContain("Check before retrying");
    expect(out.indexOf("first write a regular file")).toBeLessThan(out.indexOf("--body-file <path>"));
    expect(out).toContain("Separate comments need an explicit request");
    expect(out).toContain("Keep existing tests");
    expect(out).toContain("Verify required tests ran. Fix failures and retest.");
    expect(out).toContain("observed inputs and outputs only");
    expect(out).toContain("separate successful shell");
    expect(out).toMatch(/Read code and dpek guidelines show [^\n]+ in one shell call/);
    expect(out).toContain("Check Git status, staged and unstaged diffs together.");
    expect(out).not.toMatch(/private text|Keywords:|Done: story|tests passed|\{tests\}/);
    expect(t.storyReads()).toHaveLength(1);
    expect(t.prReads()).toHaveLength(3);
    expect(t.writes()).toHaveLength(2);
  });

  it("does not copy arbitrary shell options, template prose or ambiguous headings into work guidance", async () => {
    const t = setup();
    write(t.dir, ".agents/skills/_shared/references/team.yaml", "language: nl\nworkItems:\n  states:\n    active: Active\ntests:\n  command: 'custom-task --key secret-string'\n");
    write(t.dir, ".azuredevops/pull_request_template.md", "## Testen\n\nsecret-string\n\n## Tests (optional)\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "custom scripts"]);
    sh(t.dir, ["push", "origin", "main"]);
    expect(await t.run(["--work", "--json"])).toBe(0);
    const j = JSON.parse(t.lines[0]);
    expect(j.context.work).toEqual({ onStoryBranch: true });
    const text = storyContext.formatStoryContext({ context: j.context, description: "", language: "nl", multi: false }, { branches: [BRANCH] });
    expect(text).toContain("verify the test heading with the pr skill");
    expect(text).not.toMatch(/dpek commit|--body-file|secret-string/);
    expect(t.lines[0]).not.toMatch(/secret-string|custom-task/);
    expect(j.context.description).toContain("Behoud het planning-contract.");
    expect(j.context.acceptanceCriteria).toContain("Toon de planning in volgorde.");
  });

  it("uses the team's test selection without turning a runner name into a shortened command", async () => {
    const t = setup();
    write(t.dir, ".agents/skills/_shared/references/team.yaml", "language: nl\ntests:\n  command: 'npm test --workspace private-workspace -- {tests}'\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "workspace tests"]);
    sh(t.dir, ["push", "origin", "main"]);
    expect(await t.run(["--work"])).toBe(0);
    const out = t.lines.join("\n");
    expect(out).toContain("dpek test changed --run");
    expect(out).toContain("dpek test changed --run --brief");
    expect(out).toContain("runner: npm test");
    expect(out).not.toContain("--require-pass");
    expect(out).not.toMatch(/Run tests \(npm test\)|--workspace|private-workspace|\{tests\}/);
    expect(t.storyReads()).toHaveLength(1);
  });

  it("uses the configured PR target for the test heading even on a different starting base", async () => {
    const t = setup();
    write(t.dir, ".agents/skills/_shared/references/team.yaml", 'language: nl\nbranches:\n  targets:\n    "feature/*": staging\n');
    write(t.dir, ".azuredevops/pull_request_template.md", "## Wijzigingen\n\n## Validatie\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "template for staging"]);
    sh(t.dir, ["push", "origin", "HEAD:staging"]);
    write(t.dir, ".azuredevops/pull_request_template.md", "## Wijzigingen\n\n## Tests\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "template for main"]);
    sh(t.dir, ["push", "origin", "main"]);
    expect(await t.run(["--work", "--base", "main", "--json"])).toBe(0);
    expect(JSON.parse(t.lines[0]).context.work.testHeading).toBe("Validatie");
    const details = { context: JSON.parse(t.lines[0]).context, description: "", language: "nl", multi: false };
    const start = { branches: [BRANCH] };
    const output = storyContext.formatStoryContext(details, start);
    expect(output).toContain('start with "## Validatie"');
    expect(output).toContain("dpek commit --pr");
    for (const other of [
      storyContext.formatStoryContext({ ...details, multi: true }, start),
      storyContext.formatStoryContext(details, { branches: [BRANCH, "feature/other"] }),
      storyContext.formatStoryContext(details, { branches: [] }),
      storyContext.formatStoryContext(details),
    ]) {
      expect(other).toContain("verify the test heading with the pr skill");
      expect(other).not.toMatch(/dpek commit|--body-file/);
    }
    expect(t.prReads()).toHaveLength(3);
    expect(t.storyReads()).toHaveLength(1);
  });

  it("avoids guessing the PR heading from the starting base on a reused branch", async () => {
    const t = setup();
    write(t.dir, ".azuredevops/pull_request_template.md", "## Wijzigingen\n\n## Tests\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "base template"]);
    sh(t.dir, ["push", "origin", "main"]);
    sh(t.dir, ["switch", "-c", BRANCH]);
    sh(t.dir, ["push", "origin", BRANCH]);
    expect(await t.run(["--work"])).toBe(0);
    const out = t.lines.join("\n");
    expect(out).toContain("verify the test heading");
    expect(out).not.toContain('start with "## Tests"');
    expect(out).not.toMatch(/dpek commit|--body-file/);
    expect(t.prReads()).toHaveLength(3);
  });

  it("keeps local credentials and configuration out of suggested code paths", async () => {
    const t = setup();
    write(t.dir, "src/planning/credentials.json", '{"topic":"zoekresultaten"}\n');
    write(t.dir, "src/planning/.env.local", "TOPIC=zoekresultaten\n");
    write(t.dir, "src/planning/team.yaml", "topic: zoekresultaten\n");
    write(t.dir, "src/planning/.env.example", "TOPIC=zoekresultaten\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "synthetic path examples"]);
    sh(t.dir, ["push", "origin", "main"]);
    expect(await t.run(["--work", "--json"])).toBe(0);
    const paths = JSON.parse(t.lines[0]).context.files.map((file: { path: string }) => file.path);
    expect(paths).toContain("src/planning/.env.example");
    expect(paths.join("\n")).not.toMatch(/credentials\.json|team\.yaml|\.env\.local/);
  });

  it("does not encourage edits on a different branch or in dry runs", async () => {
    for (const flags of [["--dry-run"], ["--no-checkout"], []]) {
      const t = setup();
      if (!flags.length) write(t.dir, "src/legacy.py", "changed = True\n");
      expect(await t.run(["--work", ...flags])).toBe(0);
      expect(sh(t.dir, ["branch", "--show-current"])).toBe("main");
      expect(t.lines.join("\n")).not.toMatch(/dpek commit|dpek guidelines show|Implement locally/);
      if (flags.includes("--dry-run")) expect(t.writes()).toHaveLength(0);
      else expect(t.lines.join("\n")).toContain("Verify the story branch before editing");
    }
  });

  it("starts and reads implementation context from one work item, with no duplicate PR calls or repeated heading", async () => {
    const t = setup();
    expect(await t.run(["--context"])).toBe(0);
    expect(t.errs).toEqual([]);
    const out = t.lines.join("\n");
    expect(out).toContain(`created '${BRANCH}' from main, pushed, linked to the story, checked out`);
    expect(sh(t.dir, ["branch", "--show-current"])).toBe(BRANCH);
    expect(sh(t.bare, ["branch", "--list"])).toContain(BRANCH);
    expect(out).toContain("state New -> Active");
    expect(out).toContain("Implementation context:");
    expect(out).toContain("Behoud ook de laatste afspraak.");
    expect(out).toContain("Behoud het planning-contract.");
    expect(out).toContain("Geen externe services.");
    expect(out).toContain("- [ ] Toon de planning in volgorde.");
    expect(out).toContain("PR language: nl");
    expect(out).toContain("- !12 [completed] Eerste planning");
    expect(out).toContain("feature/731-eerder");
    expect(out).toContain("src/planning/zoekresultaten.py");
    expect(out).toContain("src/legacy.py");
    expect(out).not.toContain("src/unrelated.py");
    expect(out).not.toContain("Implementing is a separate request");
    expect(out.split(TITLE).length - 1).toBe(1);
    expect(out.split(BRANCH).length - 1).toBe(1);
    expect(t.storyReads()).toHaveLength(1);
    expect(t.prReads()).toHaveLength(3);
    expect(t.writes()).toHaveLength(2);
    expect(t.patches.flatMap((p) => p.ops).map((p) => p.path)).toEqual(["/relations/-", "/fields/System.State"]);
  });

  it("returns structured context, real preamble even without a Description heading, and the updated linked branch/state", async () => {
    const t = setup({ template: "## Context\n## Acceptatiecriteria\n## Technical notes\n" });
    expect(await t.run(["--context", "--json"])).toBe(0);
    expect(t.errs).toEqual([]);
    const j = JSON.parse(t.lines[0]);
    expect(j).toMatchObject({
      story: ID, title: TITLE, context: {
        story: { id: ID, state: "Active", title: TITLE },
        description: expect.stringContaining(DESCRIPTION),
        acceptanceCriteria: "- [ ] Toon de planning in volgorde.\n- [ ] Behoud de zoekresultaten.",
        prLanguage: "nl",
        branches: ["feature/731-eerder", BRANCH],
        prs: [{ id: 12, title: "Eerste planning", status: "completed" }],
      },
    });
    expect(j.context.description).toContain("Behoud het planning-contract.");
    expect(j.context.description).not.toContain("Toon de planning in volgorde.");
    expect(t.storyReads()).toHaveLength(1);
    expect(t.writes()).toHaveLength(2);
  });

  it("keeps context read-only in a dry run and reports actual state and links, not the planned writes", async () => {
    const t = setup();
    expect(await t.run(["--context", "--dry-run", "--json"])).toBe(0);
    const j = JSON.parse(t.lines.find((l) => l.startsWith("{"))!);
    expect(j).toMatchObject({ story: ID, dryRun: true, context: { story: { state: "New" }, branches: ["feature/731-eerder"] } });
    expect(j.context.description).toContain(DESCRIPTION);
    expect(t.storyReads()).toHaveLength(1);
    expect(t.writes()).toEqual([]);
    expect(sh(t.dir, ["branch", "--show-current"])).toBe("main");
    expect(sh(t.bare, ["branch", "--list"])).not.toContain(BRANCH);
  });

  it("does not change the default output or fetch related PRs without the flag", async () => {
    const t = setup();
    expect(await t.run([])).toBe(0);
    expect(t.lines.join("\n")).toContain("Implementing is a separate request");
    expect(t.lines.join("\n")).not.toContain("Implementation context:");
    expect(t.storyReads()).toHaveLength(1);
    expect(t.prReads()).toEqual([]);
    expect(t.writes()).toHaveLength(2);
    const j = setup();
    expect(await j.run(["--json"])).toBe(0);
    expect(JSON.parse(j.lines[0])).not.toHaveProperty("context");
    expect(j.prReads()).toEqual([]);
  });

  it("replaces the two work-item reads of separate start and context commands with one", async () => {
    const separate = setup();
    expect(await separate.run([])).toBe(0);
    expect(await main(["story", "context", "--id", String(ID)], separate.ctx, commands)).toBe(0);
    expect(separate.storyReads()).toHaveLength(2);
    expect(separate.prReads()).toHaveLength(3);
    expect(separate.writes()).toHaveLength(2);

    const combined = setup();
    expect(await combined.run(["--context"])).toBe(0);
    expect(combined.storyReads()).toHaveLength(1);
    expect(combined.prReads()).toHaveLength(3);
    expect(combined.writes()).toHaveLength(2);
    expect(await main(["story", "start", "--help"], combined.ctx, commands)).toBe(0);
    expect(combined.lines.join("\n")).toContain("[--context | --work]");
  });

  it("does not move the story with --no-state or check it out with --no-checkout", async () => {
    const t = setup();
    expect(await t.run(["--context", "--json", "--no-state", "--no-checkout"])).toBe(0);
    expect(JSON.parse(t.lines[0]).context.story.state).toBe("New");
    expect(sh(t.dir, ["branch", "--show-current"])).toBe("main");
    expect(sh(t.bare, ["branch", "--list"])).toContain(BRANCH);
    expect(t.writes()).toHaveLength(1);
    expect(t.patches[0].ops[0].path).toBe("/relations/-");
  });

  it("uses the story's own project in context without repeating the work item read", async () => {
    const t = setup({ project: "stories-project" });
    expect(await t.run(["--context", "--json"])).toBe(0);
    expect(JSON.parse(t.lines[0]).context.story.url).toContain("/stories-project/_workitems/edit/731");
    expect(t.storyReads()).toHaveLength(1);
    expect(t.writes()).toHaveLength(2);
  });

  it("ranks files in the same resolved repository set without making extra story writes", async () => {
    const t = setup();
    const other = makeNamedRepo(t.parent, "other-repo");
    write(other.dir, "src/planning/zoekresultaten.py", "def find_planning(): return []\n");
    sh(other.dir, ["add", "."]);
    sh(other.dir, ["commit", "-m", "fixture"]);
    sh(other.dir, ["push", "origin", "main"]);
    expect(await t.run(["--context", "--json", "--repos", "test-repo,other-repo", "--no-checkout"])).toBe(0);
    const j = JSON.parse(t.lines[0]);
    expect(j.context.files.map((file: { repo: string }) => file.repo)).toEqual(expect.arrayContaining(["test-repo", "other-repo"]));
    expect(t.storyReads()).toHaveLength(1);
    expect(t.writes()).toHaveLength(3);
    expect(sh(t.bare, ["branch", "--list"])).toContain(BRANCH);
    expect(sh(other.bare, ["branch", "--list"])).toContain(BRANCH);
  });

  it("a rejected state write preserves the existing partial-start error and never fetches context afterward", async () => {
    const t = setup({ routes: [{
      method: "PATCH", match: /\/wit\/workitems\/731\?/, respond: (call) =>
        (call.body as any[]).some((op) => op.path === "/fields/System.State")
          ? { status: 403, body: { message: "state write denied" } }
          : { body: { id: ID } },
    }] });
    expect(await t.run(["--context", "--json"])).toBe(1);
    expect(t.errs.join("\n")).toContain("state write denied");
    const j = JSON.parse(t.lines.find((l) => l.startsWith("{"))!);
    expect(j).toHaveProperty("error");
    expect(j).not.toHaveProperty("context");
    expect(t.storyReads()).toHaveLength(1);
    expect(t.prReads()).toEqual([]);
    expect(t.writes()).toHaveLength(2);
    expect(sh(t.bare, ["branch", "--list"])).toContain(BRANCH);
  });

  it("keeps the real story context if a linked PR is unavailable", async () => {
    const t = setup({ routes: [{ match: /pullrequests\/12\?/, respond: () => ({ status: 404 }) }] });
    expect(await t.run(["--context", "--json"])).toBe(0);
    const j = JSON.parse(t.lines[0]);
    expect(j.context.description).toContain(DESCRIPTION);
    expect(j.context.acceptanceCriteria).toContain("Toon de planning");
    expect(j.context.prs).toEqual([]);
    expect(t.storyReads()).toHaveLength(1);
    expect(t.prReads()).toHaveLength(1);
    expect(t.writes()).toHaveLength(2);
  });

  it("a context-only failure after a successful start is reported without retrying the writes", async () => {
    const spy = vi.spyOn(storyContext, "collectStoryContext").mockRejectedValueOnce(new Error("context unavailable"));
    try {
      const t = setup();
      expect(await t.run(["--context", "--json"])).toBe(0);
      expect(t.errs).toEqual([]);
      const j = JSON.parse(t.lines[0]);
      expect(j.contextError).toContain("context unavailable");
      expect(j.contextError).toContain("dpek story context --id 731");
      expect(j).not.toHaveProperty("context");
      expect(t.storyReads()).toHaveLength(1);
      expect(t.writes()).toHaveLength(2);
      expect(sh(t.bare, ["branch", "--list"])).toContain(BRANCH);
    } finally {
      spy.mockRestore();
    }
  });

  it("rejects --context for other story-flow subcommands and protected branches before writes", async () => {
    const t = setup();
    expect(await main(["story", "link", "--id", String(ID), "--context"], t.ctx, commands)).toBe(1);
    expect(t.errs.join("\n")).toContain("does not use --context");
    expect(await t.run(["--context", "--branch", "main"])).toBe(1);
    expect(t.errs.join("\n")).toContain("protected branch");
    expect(t.writes()).toEqual([]);
    expect(t.prReads()).toEqual([]);
  });
});
