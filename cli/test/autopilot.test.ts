import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assess, inspectPr, type PrCheck } from "../src/commands/autopilot.js";
import type { AdoClient } from "../src/lib/ado.js";
import type { ChangeImpact } from "../src/lib/changeImpact.js";
import { progress } from "../src/lib/e2e/run.js";
import type { CriteriaStatus } from "../src/lib/e2e/workitem.js";
import { mdToHtml } from "../src/lib/story.js";
import { main } from "../src/router.js";
import { sh } from "./helpers.js";
import { setup } from "./storiesWorld.js";

const impact = {
  unknown: [],
  blocking: [],
  repos: [{ name: "a", branch: "feature/101-export", head: "abc", files: ["one.sql"], deleted: [] }],
} as unknown as ChangeImpact;
const status = { total: 1, criteria: [{ n: 1, result: "pass", validity: "current" }] } as CriteriaStatus;
const ok: PrCheck = { repo: "a", branch: "feature/101-export", status: "active", head: "abc", pr: 12, verified: true, builds: [7] };
const tree = { a: "abc" };

describe("review readiness", () => {
  it("requires proof for every changed repo", () => {
    expect(assess(impact, status, tree, [ok]).missing).toEqual([]);
    expect(assess(impact, status, tree, []).missing).not.toEqual([]);
    expect(assess(impact, status, tree, [{ ...ok, head: "def" }]).missing).not.toEqual([]);
    expect(assess(impact, status, undefined, [ok]).missing).not.toEqual([]);
  });

  it("blocks on what makes the analysis unreliable; advice of the impact analysis is a note", () => {
    const advice = ["a: no targeted test identified: azure-pipelines.yml, load.py", "a: no path map for repo-b", "a: dbt demo: files newer than manifest"];
    const advised = assess({ ...impact, unknown: advice }, status, tree, [ok]);
    expect(advised.missing).toEqual([]);
    expect(advised.notes).toHaveLength(3);
    expect(advised.notes.join("\n")).toContain("no targeted test identified");
    const broken = assess({ ...impact, unknown: ["1 missing worktree(s)", ...advice], blocking: ["1 missing worktree(s)"] }, status, tree, [ok]);
    expect(broken.missing).toEqual(["1 missing worktree(s)"]);
  });

  it("names, without blocking, the linked pull requests that are not about this code", () => {
    const merged = { ...ok, pr: 8, status: "completed", head: "old" };
    const cherryPick = { ...ok, pr: 13, branch: "cherry-pick/12-to-release", head: "picked" };
    const elsewhere = { ...ok, pr: 14, repo: "repo-in-another-clone", head: "other", verified: false };
    const r = assess(impact, status, tree, [ok, merged, cherryPick, elsewhere]);
    expect(r.missing).toEqual([]);
    expect(r.notes.join("\n")).toMatch(/!8 .*earlier commit[\s\S]*!13 .*another branch \(cherry-pick\/12-to-release\)[\s\S]*!14 .*repo-in-another-clone outside this analysis/);
  });

  it("still blocks on the pull request of this branch when it is behind or not verified", () => {
    expect(assess(impact, status, tree, [ok, { ...ok, pr: 15, head: "before-the-push" }]).missing.join(" ")).toContain("!15 is not at the current commit");
    expect(assess(impact, status, tree, [{ ...ok, verified: false }]).missing.join(" ")).toContain("Verify linked PR !12");
  });

  it("writes its lines in the team's language", () => {
    expect(assess(impact, { total: 0, criteria: [] } as unknown as CriteriaStatus, undefined, [], "nl").missing).toEqual(expect.arrayContaining([
      "Leg acceptatiecriteria vast.",
      "a: een gekoppelde PR met een geslaagde build op abc is nodig",
    ]));
  });
});

/** A fake of the reads of inspectPr: the pull request, its policy evaluations and its builds. */
function prClient(o: { policies?: object[]; builds: Record<string, unknown>[]; pr?: object }) {
  const projects: string[] = [];
  const client = {
    forProject(project: string) {
      projects.push(project);
      return client;
    },
    list: async () => o.policies ?? [],
    get: async (path: string) => {
      if (path.startsWith("git/pullrequests/")) {
        return { status: "active", sourceRefName: "refs/heads/feature/101-export", repository: { name: "a", id: "r", project: { id: "p" } }, lastMergeSourceCommit: { commitId: "abc" }, ...o.pr };
      }
      if (path === "build/builds") return { value: o.builds };
      return o.builds.find((b) => "build/builds/" + b.id === path);
    },
  };
  return { client: client as unknown as AdoClient, projects };
}
const build = (over: Record<string, unknown> = {}) => ({
  id: 7, repository: { id: "r" }, sourceBranch: "refs/pull/12/merge", triggerInfo: { "pr.sourceSha": "abc" }, status: "completed", result: "succeeded", ...over,
});
const buildPolicy = (over: { status?: string; context?: object } = {}) => ({
  evaluationId: "e1", status: "approved", configuration: { type: { displayName: "Build" } }, context: { buildId: 7 }, ...over,
});

describe("the builds of a linked pull request", () => {
  it.each([
    ["abc", "succeeded", true],
    ["old", "succeeded", false],
    ["abc", "failed", false],
    ["abc", "partiallySucceeded", false],
  ])("without build policies: a run at source %s with result %s", async (source, result, verified) => {
    const { client } = prClient({ builds: [build({ triggerInfo: { "pr.sourceSha": source }, result })] });
    expect((await inspectPr(client, 12))?.verified).toBe(verified);
  });

  it("with an approved build policy: the run it counted, of this commit", async () => {
    const { client } = prClient({ policies: [buildPolicy()], builds: [build()] });
    expect(await inspectPr(client, 12)).toMatchObject({ verified: true, builds: [7], branch: "feature/101-export", status: "active" });
  });

  it("an expired build policy proves nothing, whatever its run says", async () => {
    const { client } = prClient({ policies: [buildPolicy({ context: { buildId: 7, isExpired: true } })], builds: [build()] });
    expect(await inspectPr(client, 12)).toMatchObject({ verified: false, builds: [] });
  });

  it("a build policy that is not approved, or names no run, proves nothing", async () => {
    for (const policy of [buildPolicy({ status: "rejected" }), buildPolicy({ status: "queued" }), buildPolicy({ context: {} })]) {
      const { client } = prClient({ policies: [policy], builds: [build()] });
      expect((await inspectPr(client, 12))?.verified).toBe(false);
    }
  });

  it("a build of another repository does not count", async () => {
    const { client } = prClient({ builds: [build({ repository: { id: "another-repository" } })] });
    expect(await inspectPr(client, 12)).toMatchObject({ verified: false, builds: [7] });
  });

  it("one bad run among the latest per pipeline is enough to refuse", async () => {
    const two = [build({ definition: { id: 1, name: "ci" } }), build({ id: 8, definition: { id: 2, name: "deploy" }, result: "partiallySucceeded" })];
    expect((await inspectPr(prClient({ builds: two }).client, 12))?.verified).toBe(false);
    // an older failed run of the same pipeline is behind the newer green one
    const rerun = [build({ definition: { id: 1, name: "ci" } }), build({ id: 6, definition: { id: 1, name: "ci" }, result: "failed" })];
    expect(await inspectPr(prClient({ builds: rerun }).client, 12)).toMatchObject({ verified: true, builds: [7] });
  });

  it("reads a pull request through the project its link names, and skips an abandoned one", async () => {
    const other = prClient({ builds: [build()] });
    await inspectPr(other.client, 12, "other-project-id");
    expect(other.projects).toEqual(["other-project-id"]);
    expect(await inspectPr(prClient({ builds: [], pr: { status: "abandoned" } }).client, 12)).toBeUndefined();
  });
});

/** Story 101 with one criterion, in a set of one repository on its feature branch. */
function storySet() {
  const t = setup();
  t.items[101].fields["Microsoft.VSTS.Common.AcceptanceCriteria"] = mdToHtml("1. Export every order.");
  const dir = join(t.empty, "orders"), repo = join(dir, "repo-a");
  mkdirSync(repo, { recursive: true });
  sh(repo, ["init", "-b", "main"]);
  sh(repo, ["commit", "--allow-empty", "-m", "base"]);
  sh(repo, ["remote", "add", "origin", "https://dev.azure.com/ferron-test/test-project/_git/repo-a"]);
  sh(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  sh(repo, ["checkout", "-b", "feature/101-export"]);
  writeFileSync(join(dir, ".dpek-set.json"), JSON.stringify({ story: 101, branch: "feature/101-export", repos: [{ name: "repo-a", path: repo, source: repo }] }));
  t.ctx.cwd = dir;
  const story = async (...args: string[]) => {
    const lines: string[] = [];
    const code = await main(["story", ...args, "--id", "101", "--json"], { ...t.ctx, out: (s) => lines.push(s) });
    return { code, report: lines[0] ? JSON.parse(lines[0]) : undefined };
  };
  return { ...t, dir, repo, story };
}

describe("dpek story plan, run, resume and proof through the router", () => {
  it("plans, starts, resumes and reports pending proof", async () => {
    const t = storySet();
    for (const action of ["plan", "run", "resume", "proof"]) {
      const { code, report } = await t.story(action);
      expect(report, JSON.stringify(t.errs)).toMatchObject({ action, id: 101, ready: false });
      expect(code === 0).toBe(action !== "proof");
      if (action === "run" || action === "resume") expect(report.instructions).toContain("101");
    }
  });

  it("run does not wipe a pending approval, question or plan: it refuses and names resume", async () => {
    const t = storySet();
    await t.story("run");
    progress(t.ctx, { id: 101, step: 2, label: "Implement and test repo-a" });
    progress(t.ctx, { id: 101, waiting: "approval" });
    for (const action of ["run", "resume"]) {
      const { code } = await t.story(action);
      expect(code).not.toBe(0);
    }
    expect(t.errs.join("\n")).toMatch(/waits for an approval[\s\S]*dpek story resume --id 101/);
    expect(progress(t.ctx, { id: 101 })).toMatchObject({ waiting: true, waitingFor: "approval", step: 2 });
  });

  it("run does not restart a run that is going: resume goes on at its step", async () => {
    const t = storySet();
    await t.story("run");
    progress(t.ctx, { id: 101, step: 2, label: "Implement and test repo-a" });
    expect((await t.story("run")).code).not.toBe(0);
    expect(t.errs.join("\n")).toMatch(/already has a run at step 2[\s\S]*dpek story resume --id 101/);
    expect(progress(t.ctx, { id: 101 }).step).toBe(2);
    expect((await t.story("resume")).report.progress.step).toBe(2);
    // a stopped run can be started again
    progress(t.ctx, { id: 101, stop: true });
    expect((await t.story("run")).report.progress.step).toBe(1);
  });

  it("is ready with advice left open, an earlier merged pull request and one that cannot be read; then closes the run", async () => {
    const t = storySet();
    // a pipeline file and a script without a test of the same name: the impact analysis can only advise
    writeFileSync(join(t.repo, "azure-pipelines.yml"), "trigger: none\n");
    writeFileSync(join(t.repo, "load.py"), "print('orders')\n");
    sh(t.repo, ["add", "."]);
    sh(t.repo, ["commit", "-m", "export"]);
    const head = sh(t.repo, ["rev-parse", "HEAD"]).trim();
    const link = (project: string, pr: number) => ({ rel: "ArtifactLink", url: `vstfs:///Git/PullRequestId/${project}%2Frepo-id%2F${pr}` });
    t.items[101].relations = [link("project-id", 12), link("project-id", 8), link("other-project-id", 99)];
    const pr = (status: string, commitId: string) => ({ body: { status, sourceRefName: "refs/heads/feature/101-export", repository: { name: "repo-a", id: "repo-id", project: { id: "project-id" } }, lastMergeSourceCommit: { commitId } } });
    t.routes.unshift(
      { match: /\/project-id\/_apis\/git\/pullrequests\/12\?/, respond: () => pr("active", head) },
      { match: /\/project-id\/_apis\/git\/pullrequests\/8\?/, respond: () => pr("completed", "an-earlier-commit") },
      { match: /\/_apis\/git\/pullrequests\/99\?/, respond: () => ({ status: 404, body: { message: "not found" } }) },
      { match: /\/_apis\/policy\/evaluations\?/, respond: () => ({ body: { value: [] } }) },
      { match: /\/_apis\/build\/builds\?/, respond: () => ({ body: { value: [build({ repository: { id: "repo-id" }, triggerInfo: { "pr.sourceSha": head } })] } }) },
    );

    expect((await t.story("run")).report).toMatchObject({ ready: false });
    expect(progress(t.ctx, { id: 101 }).running).toBe(true);
    expect(await main(["criteria", "record", "--id", "101", "--criterion", "1", "--result", "pass", "--evidence", "run 7, 1204 of 1204 orders"], t.ctx), t.errs.join("\n")).toBe(0);

    const proof = await t.story("proof");
    expect(proof.report, JSON.stringify(proof.report?.missing)).toMatchObject({ ready: true, missing: [], checks: [{ pr: 12, verified: true }, { pr: 8, verified: false }] });
    expect(proof.code).toBe(0);
    const notes = proof.report.notes.join("\n");
    expect(notes).toContain("no targeted test identified: azure-pipelines.yml, load.py");
    expect(notes).toContain("PR !8 was completed at an earlier commit");
    expect(notes).toContain("Could not verify linked PR !99");
    // proof only reads: the run is still open; the next run or resume closes it
    expect(progress(t.ctx, { id: 101 }).running).toBe(true);
    expect((await t.story("resume")).report).toMatchObject({ ready: true });
    expect(progress(t.ctx, { id: 101 })).toMatchObject({ running: false });
  });
});
