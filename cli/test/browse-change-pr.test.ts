import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { browseOf, errorJson } from "../src/lib/browse/core.js";
import { changePush, changeStart, changeSummary, changeWrite, titleLine } from "../src/lib/browse/change.js";
import { verifyTests } from "../src/lib/browse/push.js";
import { mdToHtml } from "../src/lib/story.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, tmp, type Route } from "./helpers.js";

const C1 = "1".repeat(40);
const C3 = "3".repeat(40);
const TEAM_NL = 'version: 1\nlanguage: nl\npullRequest:\n  title: "{storyId}: {storyTitle}"\n  emptySection: n.v.t.\n';
const GATED_TEAM = TEAM_NL + "  draftUntilCriteriaProven: true\n";
const TEMPLATE = "## Samenvatting\n<wat en waarom>\n\n## Wijzigingen\n\n## Tests\n\n## Story\n";
const CRIT = "1. Een lege export heeft alleen de kopregel.\n   Hoe getest: Unit-test: test_lege_export\n   Bewijs: groen in de pipeline";

function world(o: { team?: string; criteria?: boolean; routes?: Route[] } = {}) {
  const files: Record<string, string> = {
    "/src/load.py": "orders = read()\nwrite(orders)\n",
    "/.agents/skills/_shared/references/team.yaml": o.team ?? TEAM_NL,
    "/.azuredevops/pull_request_template.md": TEMPLATE,
  };
  const prs: any[] = [];
  const pushes: any[] = [];
  const routes: Route[] = [
    ...(o.routes ?? []),
    { match: /\/_apis\/connectionData/, respond: () => ({ body: { authenticatedUser: { id: "me" } } }) },
    { match: /^https:\/\/dev\.azure\.com\/ferron-test\/_apis\/projects\?/, respond: () => ({ body: { value: [{ id: "p1", name: "test-project" }] } }) },
    { match: /^https:\/\/dev\.azure\.com\/ferron-test\/_apis\/git\/repositories\?/, respond: () => ({ body: { value: [{ id: "r1", name: "repo-a", defaultBranch: "refs/heads/main", project: { id: "p1", name: "test-project" } }] } }) },
    { match: /repo-a\?api-version/, respond: () => ({ body: { defaultBranch: "refs/heads/main" } }) },
    { match: /refs\?filter=heads%2Fmain/, respond: () => ({ body: { value: [{ name: "refs/heads/main", objectId: C1 }] } }) },
    { match: /refs\?filter=heads%2Ffeature/, respond: () => ({ body: { value: [] } }) },
    { match: /blobs\//, respond: () => ({ status: 404, body: { message: "not found" } }) },
    {
      match: /repo-a\/items\?path=/,
      respond: (c) => {
        const path = decodeURIComponent(/path=([^&]+)/.exec(c.url)![1]);
        const content = files[path];
        if (content === undefined) return { status: 404, body: { message: `TF401174: The item '${path}' could not be found` } };
        return { body: { objectId: `o${path}`, gitObjectType: "blob", commitId: C1, path, ...(c.url.includes("includeContent=true") ? { content } : {}) } };
      },
    },
    { match: /wit\/workitems\/4711/, respond: () => ({ body: { id: 4711, fields: { "System.Title": "Orderexport", "System.WorkItemType": "User Story", ...(o.criteria ? { "Microsoft.VSTS.Common.AcceptanceCriteria": mdToHtml(CRIT) } : {}) } } }) },
    { method: "POST", match: /repo-a\/pushes/, respond: (c) => (pushes.push(c.body), { status: 201, body: { commits: [{ commitId: C3 }] } }) },
    { method: "POST", match: /repo-a\/pullrequests/, respond: (c) => (prs.push(c.body), { status: 201, body: { pullRequestId: 77, title: c.body.title } }) },
  ];
  const f = fakeFetch(routes);
  const { ctx, lines } = ctxFor(tmp(), f.fn);
  ctx.env.DPEK_ADO_ORG = "ferron-test";
  ctx.env.DPEK_COMMON_ROOTS = "none";
  return { ctx, lines, prs, pushes, calls: f.calls, b: () => browseOf(ctx, {}) };
}

describe("Create Pull Request from a change: the description by the one rule of pr create", () => {
  it("title from team.yaml, the agent's summary without process noise, the changed files, the checks of verify, the story; Dutch", async () => {
    const w = world();
    const s = await changeStart(w.b(), { project: "test-project", repo: "repo-a", story: 4711, paths: ["/src/load.py"], prompt: "Filter actieve klanten" });
    await changeWrite(w.b(), s.id, "/src/load.py", { content: "orders = [o for o in read() if o.active]\nwrite(orders)\n" });
    await changeWrite(w.b(), s.id, "/tests/test_load.py", { content: "def test_x():\n    assert True\n" });
    changeSummary(w.ctx.env, s.id, "Alleen orders van actieve klanten worden geladen.\n12 unit tests passed\n");
    writeFileSync(
      join(s.dir, "verify.json"),
      JSON.stringify({ checks: [{ name: "guidelines", kind: "lint", status: "passed", errors: [] }, { name: "tests", kind: "test", status: "failed", command: "python -m pytest tests/test_load.py", errors: [{ path: "/tests/test_load.py", line: 2, message: "AssertionError" }] }] }),
    );
    const r = await changePush(w.b(), s.id, { pr: true });
    expect(r).toMatchObject({ status: "pushed", pr: { id: 77, title: "4711: Orderexport", draft: false } });
    const body = w.prs[0];
    expect(body.title).toBe("4711: Orderexport");
    expect(body.workItemRefs).toEqual([{ id: "4711" }]);
    const d: string = body.description;
    expect(d).toContain("## Samenvatting\n\nAlleen orders van actieve klanten worden geladen.");
    expect(d).not.toContain("12 unit tests passed");
    expect(d).toContain("## Wijzigingen\n\n- src/load.py\n- tests/test_load.py (nieuw)");
    expect(d).toContain("## Tests\n\n- Lint (guidelines): geslaagd\n- Tests (tests, python -m pytest tests/test_load.py): gefaald: /tests/test_load.py:2 AssertionError");
    expect(d).not.toContain("AB#4711"); // the story is the linked work item, not a section
    expect(d).not.toMatch(/Not run yet|<wat en waarom>/);
    // on top the TL;DR (lib/prTldr.ts), also for a pull request made without a clone: the first sentence of the summary; the
    // lint and unit-test lines of verify are in the Tests section only, never a check of the block
    expect(d.split("\n\n")[0]).toBe("<!-- dpek:tldr -->\n> **TL;DR** Alleen orders van actieve klanten worden geladen.");
    expect(w.calls.filter(c => /wit\/workitems\/4711/.test(c.url))).toHaveLength(1);
    const afterPush = w.calls.slice(w.calls.findIndex(c => c.method === "POST" && /\/pushes\?/.test(c.url)) + 1);
    expect(afterPush.filter(c => /policy\/configurations|repositories\/repo-a\?/.test(c.url))).toHaveLength(0);
  });

  it("unproven criteria hold nothing back unless the team asks for it: the PR is made, not as a draft", async () => {
    const w = world({ criteria: true });
    const s = await changeStart(w.b(), { project: "test-project", repo: "repo-a", story: 4711, paths: ["/src/load.py"], prompt: "x" });
    await changeWrite(w.b(), s.id, "/src/load.py", { content: "orders = []\n" });
    const r = await changePush(w.b(), s.id, { pr: true });
    expect(r).toMatchObject({ status: "pushed", pr: { draft: false, criteria: { proven: 0, total: 1 } } });
    expect(w.prs[0].isDraft).toBe(false);
    expect(w.prs[0].description).toContain("**0/1 acceptatiecriteria bewezen**");
    expect(w.prs[0].description).not.toMatch(/concept|Let op/);
  });

  it("team.yaml draftUntilCriteriaProven: without a choice nothing is pushed (exit 5, the three choices); --draft makes a draft, --anyway a normal PR", async () => {
    const w = world({ criteria: true, team: GATED_TEAM });
    const s = await changeStart(w.b(), { project: "test-project", repo: "repo-a", story: 4711, paths: ["/src/load.py"], prompt: "x" });
    await changeWrite(w.b(), s.id, "/src/load.py", { content: "orders = []\n" });
    const refused = await changePush(w.b(), s.id, { pr: true }).catch((e) => e);
    expect(refused).toMatchObject({ kind: "criteriaNotProven", exitCode: 5, proven: 0, total: 1 });
    expect(refused.message).toMatch(/Er is niets gepusht\. Wil je eerst testen.*--draft.*--anyway.*\?$/);
    expect(errorJson(refused).error).toMatchObject({ kind: "criteriaNotProven", proven: 0, total: 1, choices: ["testFirst", "draft", "anyway"] });
    expect(w.pushes).toEqual([]);
    expect(w.prs).toEqual([]);
    const r = await changePush(w.b(), s.id, { pr: true, draft: true });
    expect(r).toMatchObject({ status: "pushed", pr: { draft: true, criteria: { proven: 0, total: 1 } } });
    expect((r as { pr: { draftReason?: string } }).pr.draftReason).toBe("0/1 acceptatiecriteria bewezen: een concept tot ze bewezen zijn");
    expect(w.prs[0].isDraft).toBe(true);
    const d: string = w.prs[0].description;
    expect(d).toContain("## Tests\n\nNog niet uitgevoerd.");
    expect(d).toContain("Acceptatiecriteria");
    expect(d).toContain("Een lege export heeft alleen de kopregel.");

    const w2 = world({ criteria: true, team: GATED_TEAM });
    const s2 = await changeStart(w2.b(), { project: "test-project", repo: "repo-a", story: 4711, paths: ["/src/load.py"], prompt: "x" });
    await changeWrite(w2.b(), s2.id, "/src/load.py", { content: "orders = []\n" });
    const r2 = await changePush(w2.b(), s2.id, { pr: true, anyway: true });
    expect(r2).toMatchObject({ status: "pushed", pr: { draft: false } });
    expect((r2 as { pr: { draftReason?: string } }).pr.draftReason).toBeUndefined();
    expect(w2.prs[0].isDraft).toBe(false);
    expect(w2.prs[0].description).toContain("Acceptatiecriteria");
  });

  it("CLI browse change push refuses conflicting PR choices before any request or write", async () => {
    const w = world({ criteria: true, team: GATED_TEAM });
    const s = await changeStart(w.b(), { project: "test-project", repo: "repo-a", story: 4711, paths: ["/src/load.py"] });
    await changeWrite(w.b(), s.id, "/src/load.py", { content: "orders = []\n" });
    const reads = w.calls.length;
    const args = ["browse", "change", "push", "--id", s.id, "--draft", "--anyway"];
    const code = await main([...args, "--pr"], w.ctx);
    expect({ code, pushes: w.pushes.length, prs: w.prs.map(p => p.isDraft) }).toEqual({ code: 1, pushes: 0, prs: [] });
    expect(w.calls).toHaveLength(reads);
    expect(JSON.parse(w.lines[0])).toEqual({ error: { kind: "badInput", message: "choose either --draft or --anyway" } });

    // The switches are ignored by a push that does not request a PR, as before.
    expect(await main(args, w.ctx)).toBe(0);
    expect(w.pushes).toHaveLength(1);
    expect(w.prs).toEqual([]);
  });

  it.each([{ status: 403, body: { message: "No access" } }, { body: {} }])("requires readable criteria before pushing a gated change (%j)", async response => {
    const routes: Route[] = [{ match: /wit\/workitems\/4711/, respond: () => response }];
    const w = world({ team: GATED_TEAM, routes });
    const s = await changeStart(w.b(), { project: "test-project", repo: "repo-a", story: 4711, paths: ["/src/load.py"] });
    await changeWrite(w.b(), s.id, "/src/load.py", { content: "orders = []\n" });
    await expect(changePush(w.b(), s.id, { pr: true })).rejects.toThrow("Kan de acceptatiecriteria van story 4711 niet controleren.");
    expect(w.pushes).toEqual([]);
    expect(w.prs).toEqual([]);
  });

  it.each([["draft", GATED_TEAM, { draft: true }], ["anyway", GATED_TEAM, { anyway: true }], ["ungated", TEAM_NL, {}]] as const)(
    "keeps the explicit %s choice or usual ungated behaviour when criteria cannot be read", async (name, team, choice) => {
      const w = world({ team, routes: [{ match: /wit\/workitems\/4711/, respond: () => ({ status: 403, body: { message: "No access" } }) }] });
      const s = await changeStart(w.b(), { project: "test-project", repo: "repo-a", story: 4711, paths: ["/src/load.py"] });
      await changeWrite(w.b(), s.id, "/src/load.py", { content: "orders = []\n" });
      const r = await changePush(w.b(), s.id, { pr: true, ...choice });
      expect(r).toMatchObject({ status: "pushed", prError: null, pr: { draft: name === "draft" } });
      expect(w.pushes).toHaveLength(1);
      expect(w.prs).toHaveLength(1);
      expect(w.prs[0].isDraft).toBe(name === "draft");
    },
  );

  it.each(["unavailable", "new criterion"] as const)("checks criteria again before creating a PR after the push (%s)", async mode => {
    let w: ReturnType<typeof world>;
    w = world({
      team: GATED_TEAM,
      routes: [{
        match: /wit\/workitems\/4711/, respond: () => w.pushes.length && mode === "unavailable"
          ? { status: 403, body: { message: "No access" } }
          : { body: { id: 4711, fields: { "System.Title": "Orderexport", "System.WorkItemType": "User Story", ...(w.pushes.length ? { "Microsoft.VSTS.Common.AcceptanceCriteria": mdToHtml(CRIT) } : {}) } } },
      }],
    });
    const s = await changeStart(w.b(), { project: "test-project", repo: "repo-a", story: 4711, paths: ["/src/load.py"] });
    await changeWrite(w.b(), s.id, "/src/load.py", { content: "orders = []\n" });
    const r = await changePush(w.b(), s.id, { pr: true });
    expect(r).toMatchObject({ status: "pushed", pr: null, prError: expect.stringMatching(mode === "unavailable" ? /Kan de acceptatiecriteria van story 4711 niet controleren\./ : /--draft.*--anyway/) });
    expect(w.pushes).toHaveLength(1);
    expect(w.prs).toEqual([]);
  });
  it("an English team: English words, the title pattern's default when team.yaml has none", async () => {
    const w = world({ team: "version: 1\nlanguage: en\n" });
    const s = await changeStart(w.b(), { project: "test-project", repo: "repo-a", paths: ["/src/load.py"], prompt: "x" });
    await changeWrite(w.b(), s.id, "/src/load.py", { content: "orders = []\n" });
    await changePush(w.b(), s.id, { pr: true, message: "Keep only active orders" });
    expect(w.prs[0].description).toContain("## Tests\n\nNot run yet.");
    expect(w.prs[0].title).toBe("Keep only active orders");
    expect(verifyTests({ checks: [{ name: "ruff", kind: "lint", status: "skipped", reason: "not installed", errors: [] }] }, "en")).toBe("- Lint (ruff): not run (not installed)");
    expect(verifyTests({ checks: [{ name: "tests", kind: "test", status: "couldNotRun", command: "python -m pytest tests/test_report.py", missing: ["context_fixture_a"], errors: [] } as never] }, "nl")).toBe("- Tests (tests, python -m pytest tests/test_report.py): niet uitgevoerd (ontbrekende afhankelijkheid context_fixture_a)");
  });
  it("the title from the summary is plain text, cut at a word boundary, never inside `code`", async () => {
    const w = world({ team: "version: 1\nlanguage: en\n" });
    const s = await changeStart(w.b(), { project: "test-project", repo: "repo-a", paths: ["/src/load.py"], prompt: "x" });
    await changeWrite(w.b(), s.id, "/src/load.py", { content: "orders = []\n" });
    changeSummary(w.ctx.env, s.id, "Filter inactive customers in `load_orders_from_the_staging_area()` before the merge\n");
    await changePush(w.b(), s.id, { pr: true });
    expect(w.prs[0].title).toBe("Filter inactive customers in load_orders_from_the_staging_area()...");
    expect(w.prs[0].title).not.toContain("`");
    expect(titleLine("Use `x` here")).toBe("Use x here");
    expect(titleLine("a ".repeat(50))).toMatch(/^(a )*a\.\.\.$/);
    expect(titleLine("`" + "y".repeat(100) + "`")).toBe("y".repeat(69) + "...");
  });
  it("the PR comment with the rest of a long description cannot be written: the new PR is still returned, with what is missing", async () => {
    const threads: Route[] = [
      { match: /pullrequests\/77\/threads/, respond: () => ({ body: { value: [] } }) },
      { method: "POST", match: /pullrequests\/77\/threads/, respond: () => ({ status: 503, body: { message: "TF400733: Service Unavailable" } }) },
    ];
    const w = world({ routes: threads });
    const s = await changeStart(w.b(), { project: "test-project", repo: "repo-a", paths: ["/src/load.py"], prompt: "x" });
    await changeWrite(w.b(), s.id, "/src/load.py", { content: "orders = []\n" });
    changeSummary(w.ctx.env, s.id, Array.from({ length: 60 }, (_, i) => `Alinea ${i + 1}: de export van de orders gaat voortaan per dag in plaats van per week.`).join("\n\n"));
    const r = await changePush(w.b(), s.id, { pr: true });
    expect(r).toMatchObject({ status: "pushed", prError: null, pr: { id: 77 } });
    expect((r as { pr: { restError?: string } }).pr.restError).toMatch(/could not be verified in a PR comment: .*\(503\)/);
    expect(w.prs[0].description.length).toBeLessThanOrEqual(4000);
  });
});
