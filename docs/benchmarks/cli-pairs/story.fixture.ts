// Copied to cli/test in a disposable, offline checkout.
import { createHash } from "node:crypto";
import { appendFileSync, rmSync } from "node:fs";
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
function setup(options: {
  state?: string;
  project?: string;
  routes?: Route[];
  template?: string;
  relations?: typeof PR_LINK[];
} = {}) {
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
  const patches: {
    ops: any[];
    contentType: string;
  }[] = [];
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
  const third = "dddd0000-0000-0000-0000-000000000004";
  const repos = ["test-repo", "other-repo"];
  function pair(relations: typeof PR_LINK[], extra: Route[] = [], other = second) {
    const repository = (name: string) => ({ id: name === repos[0] ? first : name === repos[1] ? other : third, name, project: { id: project } });
    const t = setup({ relations, routes: [
        ...extra,
        { match: /git\/repositories\/[^/?]+\?/, respond: c => ({ body: repository(/repositories\/([^/?]+)/.exec(c.url)![1]) }) },
        { match: /\/pullrequests\/\d+/, respond: c => {
            const path = new URL(c.url).pathname;
            const [, name, number] = /repositories\/([^/]+)\/pullrequests\/(\d+)/.exec(path)!;
            const id = Number(number);
            if (name !== repos[id % repos.length])
              return { status: 404 };
            if (path.endsWith("/changes"))
              return { body: { changeEntries: [{ item: { path: id !== 12 ? "/README.md" : "/src/legacy.py" } }] } };
            if (path.endsWith("/iterations"))
              return { body: { value: [{ id: 2 }] } };
            return { body: { pullRequestId: id, title: `Change ${id}`, status: "completed", repository: repository(name) } };
          } },
      ] });
    for (const name of repos.slice(1))
      makeNamedRepo(t.parent, name);
    const paths = () => t.calls.filter(c => c.method === "GET" && c.url.includes("/pullrequests/"))
      .map(c => new URL(c.url).pathname.split("/repositories/")[1]);
    return { ...t, paths };
  }
  for (const kind of ["none", "two", "three", "duplicate", "unknown", "denied"]) {
    it("preserves the story context and writes for " + kind, async () => {
      const newer = process.env.SIDE === "candidate";
      const small = process.env.DPEK_BENCH_MODE === "pilot";
      expect(["base", "candidate"]).toContain(process.env.SIDE);
      expect(["pilot", "full"]).toContain(process.env.DPEK_BENCH_MODE);
      repos.splice(2, 1);
      if (kind === "three")
        repos.push("third-repo");
      const flags = ["--json", "--repos", repos.join(","), "--base", "main", "--no-checkout"];
      const deny = kind === "denied";
      const extra: Route[] = deny ? [{ match: /other-repo\/pullrequests\/13\?/, respond: () => ({ status: 403 }) }] : [];
      const links = kind === "none" ? [] : kind === "unknown" ? [PR_LINK] : kind === "duplicate"
        ? [link(first, 12), link(first, 12)] : deny ? [link(second, 13)]
        : [...(kind === "three" ? [link(third, 14)] : []), link(second, 13), link(first.toUpperCase(), 12)];
      const ids = kind === "none" || deny ? [] : kind === "three" ? [12, 13, 14] : kind === "two" ? [12, 13] : [12];
      for (const delay of small ? [0] : [0, 25, 100]) {
        for (let i = 0; i <= (small ? 1 : 3); i++) {
          const t = pair(links, extra);
          t.ctx.env.DPEK_ADO_CACHE = "0";
          t.ctx.env.DPEK_PARALLEL = "15";
          t.ctx.env.HOME = t.ctx.env.USERPROFILE = t.ctx.env.DPEK_HOME;
          let peak = 0, active = 0, prPeak = 0, prActive = 0;
          const original = t.ctx.fetch;
          t.ctx.fetch = async (...args) => {
            const pr = String(args[0]).includes("/pullrequests/");
            peak = Math.max(peak, ++active);
            if (pr)
              prPeak = Math.max(prPeak, ++prActive);
            try {
              if (delay)
                await new Promise(resolve => setTimeout(resolve, delay));
              return await original(...args);
            }
            finally {
              active--;
              if (pr)
                prActive--;
            }
          };
          try {
            const start = performance.now();
            const status = await t.run(["--work", ...flags]);
            const ms = performance.now() - start;
            expect(status, t.errs.join("\n")).toBe(0);
            expect(active).toBe(0);
            expect(t.lines).toHaveLength(1);
            const { context } = JSON.parse(t.lines[0]);
            expect(context.prs.map((pr: {
              id: number;
            }) => pr.id)).toEqual(ids);
            if (ids.length)
              expect(context.files).toContainEqual(expect.objectContaining({
                repo: repos[0], path: "src/legacy.py", reason: "touched by PR !12",
              }));
            for (const id of ids.slice(1))
              expect(context.files).toContainEqual(expect.objectContaining({
                repo: repos[id - 12], path: "README.md", reason: "touched by PR !" + id,
              }));
            expect(t.storyReads()).toHaveLength(1);
            expect(t.writes()).toHaveLength(repos.length + 1);
            expect(t.patches.flatMap(p => p.ops.map(op => op.path))).toEqual([...repos.map(() => "/relations/-"), "/fields/System.State"]);
            const linksRead = t.paths();
            const expectedReads = kind === "two" ? (newer ? 6 : 8) : kind === "three" ? (newer ? 9 : 15) : deny ? 2 : 4 * ids.length;
            expect(linksRead).toHaveLength(expectedReads);
            expect(new Set(linksRead).size).toBe(expectedReads);
            const expected = ids.flatMap(id => [repos[id - 12] + "/pullrequests/" + id]).flatMap(p => [p, p + "/iterations", p + "/iterations/2/changes"]);
            for (const path of expected)
              expect(linksRead).toContain(path);
            const calls = t.calls.length;
            const writes = t.writes().length;
            const content = JSON.stringify([context.prs, context.files, t.patches, t.errs]);
            const hash = createHash("sha256").update(content).digest("hex");
            const bytes = Buffer.byteLength(content);
            const pr = linksRead.length;
            if (i)
              appendFileSync(process.env.RECORD!, JSON.stringify({ kind, i, delay, ms, hash, bytes, pr, calls, writes, peak, prPeak }) + "\n");
          }
          finally {
            rmSync(t.parent, { recursive: true, force: true });
          }
        }
      }
    }, 180000);
  }
});
