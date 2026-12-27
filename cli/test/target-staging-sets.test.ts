import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { matchLoosely } from "../src/lib/findClone.js";
import { rememberPrTarget } from "../src/lib/prTarget.js";
import { keepRepoNames } from "../src/lib/repoArgs.js";
import { resolveRepoDirs } from "../src/lib/repos.js";
import { storyBranchFor } from "../src/lib/story-flow.js";
import { fallbackTarget, targetOf } from "../src/lib/target.js";
import { ctxFor, fakeFetch, sh, write, type Route } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";

/**
 * The setup of the findings: repositories WITHOUT any team.yaml, origin's default branch is main, origin has a `staging`
 * branch (one commit ahead of main) and the team works feature -> staging.
 */
function stagingWorld(names: string[] = ["repo-a", "repo-b"]) {
  const parent = newParent();
  const repos = names.map((n) => {
    const r = makeNamedRepo(parent, n);
    sh(r.dir, ["switch", "-q", "-c", "staging"]);
    write(r.dir, "staging.txt", "only on staging\n");
    sh(r.dir, ["add", "."]);
    sh(r.dir, ["commit", "-m", "staging work"]);
    sh(r.dir, ["push", "origin", "staging"]);
    sh(r.dir, ["switch", "-q", "main"]);
    sh(r.dir, ["fetch", "origin"]);
    return { name: n, ...r };
  });
  return { parent, repos };
}

async function run(cwd: string, argv: string[], routes: Route[] = [], env: Record<string, string> = {}) {
  const { fn, calls } = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(cwd, fn);
  Object.assign(ctx.env, env);
  const code = await main(argv, ctx, commands);
  return { code, out: lines.join("\n"), err: errs.join("\n"), lines, errs, calls, env: ctx.env };
}

const tip = (dir: string, ref: string) => sh(dir, ["rev-parse", ref]);

describe("the target without team.yaml: staging when origin has it (one rule, target.ts)", () => {
  it("targetOf: flag, team.yaml, the set's target, staging, origin/HEAD, main, in that order", () => {
    const { repos } = stagingWorld(["repo-a"]);
    const a = repos[0].dir;
    expect(targetOf(a, { repo: "repo-a", branch: "feature/1-x" })).toEqual({ target: "staging", how: "staging" });
    expect(fallbackTarget(a)).toBe("staging");
    expect(targetOf(a, { flag: "main", repo: "repo-a" })).toEqual({ target: "main", how: "flag" });
    expect(targetOf(a, { repo: "repo-a", branch: "hotfix/2", team: { branches: { targets: { "hotfix/*": "main" } } } })).toEqual({ target: "main", how: "team.yaml" });
    expect(targetOf(a, { repo: "repo-a", team: { repositories: [{ name: "repo-a", defaultTarget: "main" }] } })).toEqual({ target: "main", how: "team.yaml" });
    // a sibling's target only when this repository has that branch
    expect(targetOf(a, { repo: "repo-a", siblings: ["develop", "main"] })).toEqual({ target: "main", how: "set" });
    // no staging branch: origin's default branch, as before
    const plain = makeNamedRepo(newParent(), "repo-c");
    expect(targetOf(plain.dir, { repo: "repo-c" })).toEqual({ target: "main", how: "default branch" });
    expect(fallbackTarget(plain.dir)).toBe("main");
  });

  it("story start --repos a,b: both branches start from staging and have ONE name", async () => {
    const { repos } = stagingWorld();
    const [a, b] = repos;
    const r = await run(a.dir, ["story", "start", "--id", "71", "--repos", "repo-a,repo-b"], storyRoutes(71, { title: "Twee repositories" }));
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("repo-a: created 'feature/71-twee-repositories' from staging");
    expect(r.out).toContain("repo-b: created 'feature/71-twee-repositories' from staging");
    expect(r.out).not.toContain("from main");
    for (const x of [a, b]) expect(tip(x.dir, "feature/71-twee-repositories")).toBe(tip(x.dir, "origin/staging"));
  });

  it("a repository without a staging branch still starts from origin/main", async () => {
    const parent = newParent();
    const c = makeNamedRepo(parent, "repo-c");
    const r = await run(c.dir, ["story", "start", "--id", "72", "--no-checkout"], storyRoutes(72, { title: "Alleen main" }));
    expect(r.err).toBe("");
    expect(r.out).toContain("created 'feature/72-alleen-main' from main");
    const open = await run(c.dir, ["worktree", "open", "--repos", "repo-c", "--branch", "feature/other", "--window", "none", "--json"]);
    expect(JSON.parse(open.out).repos[0]).toMatchObject({ state: "created", from: "origin/main" });
  });

  it("worktree open and worktree add create from origin/staging; branch switch too", async () => {
    const { repos } = stagingWorld();
    const [a, b] = repos;
    const open = await run(a.dir, ["worktree", "open", "--repos", "repo-a", "--branch", "feature/73-set", "--window", "none", "--json"]);
    expect(open.err).toBe("");
    const set = JSON.parse(open.out) as { folder: string; repos: { state: string; from?: string; path: string }[] };
    expect(set.repos[0]).toMatchObject({ state: "created", from: "origin/staging" });
    const add = await run(set.repos[0].path, ["worktree", "add", "--repos", "repo-b"]);
    expect(add.err).toBe("");
    expect(add.out).toContain("created from origin/staging");
    expect(add.out).not.toContain("origin/main");
    expect(tip(b.dir, "feature/73-set")).toBe(tip(b.dir, "origin/staging"));
    const sw = await run(b.dir, ["branch", "switch", "--branch", "feature/74-switch", "--json"]);
    expect(JSON.parse(sw.out).repos[0]).toMatchObject({ state: "switched", from: "origin/staging" });
  });

  it("pr create --dry-run, test changed, goal suggest and resume all name staging", async () => {
    const { repos } = stagingWorld(["repo-a"]);
    const a = repos[0];
    const routes = storyRoutes(75, { title: "Naar staging" });
    expect((await run(a.dir, ["story", "start", "--id", "75"], routes)).err).toBe("");
    write(a.dir, "work.txt", "work\n");
    sh(a.dir, ["add", "."]);
    sh(a.dir, ["commit", "-m", "feat: work"]);
    const pr = await run(a.dir, ["pr", "create", "--dry-run", "--json"], [...routes, { match: /_apis\/wit\/workitems\/75\?/, respond: () => ({ body: { fields: { "System.Title": "Naar staging" }, relations: [] } }) }]);
    // --json: the dry-run line is on stderr, stdout holds only the JSON
    expect(pr.err).toBe("dry-run: 0 planned write(s), nothing was changed");
    expect(JSON.parse(pr.lines[0])).toMatchObject({ dryRun: true, target: "staging", source: "feature/75-naar-staging", commits: 1 });
    const goal = await run(a.dir, ["goal", "suggest", "--json"]);
    expect(goal.err).toBe("");
    const g = JSON.parse(goal.lines[0]) as { target: string; text: string; slash: string };
    expect(g.target).toBe("staging");
    expect(g.text).toContain("the PR to staging");
    expect(g.slash).toContain("PR to staging, template filled");
    expect(`${g.text} ${g.slash}`).not.toMatch(/\bmain\b/);
    const res = await run(a.dir, ["resume"]);
    expect(res.out).toMatch(/^\s*feature\/75-naar-staging \(story 75\)[^\n]* · target: staging$/m);
  });

  it("a branch that carries staging's commits goes to staging, also when its reflog names main", async () => {
    const { repos } = stagingWorld(["repo-a"]);
    const a = repos[0].dir;
    // made by hand from main, then staging merged in (the branch of the findings: "48 of the 48 commits come from origin/staging")
    sh(a, ["switch", "-q", "-c", "feature/76-by-hand", "origin/main"]);
    sh(a, ["merge", "-q", "--ff-only", "origin/staging"]);
    write(a, "own.txt", "own\n");
    sh(a, ["add", "."]);
    sh(a, ["commit", "-m", "feat: own"]);
    const pr = await run(a, ["pr", "create", "--dry-run", "--json"], [{ match: /_apis\/wit\/workitems\/76\?/, respond: () => ({ body: { fields: { "System.Title": "Met de hand" }, relations: [] } }) }]);
    // --json: the dry-run line is on stderr, stdout holds only the JSON
    expect(pr.err).toBe("dry-run: 0 planned write(s), nothing was changed");
    expect(JSON.parse(pr.lines[0])).toMatchObject({ target: "staging", commits: 1 });
    // a hotfix cut from main, with nothing of staging in it, still goes to main
    sh(a, ["switch", "-q", "-c", "hotfix/77-main", "origin/main"]);
    write(a, "fix.txt", "fix\n");
    sh(a, ["add", "."]);
    sh(a, ["commit", "-m", "fix: main"]);
    const hot = await run(a, ["pr", "create", "--dry-run", "--json"], [{ match: /_apis\/wit\/workitems\/77\?/, respond: () => ({ body: { fields: { "System.Title": "Hotfix" }, relations: [] } }) }]);
    expect(JSON.parse(hot.lines[0])).toMatchObject({ target: "main" });
  });
});

describe("the target of the branch's open pull request", () => {
  it("goal suggest and resume take the pull request's target as dpek last saw it, before every rule", async () => {
    const c = makeNamedRepo(newParent(), "repo-c");
    sh(c.dir, ["push", "origin", "main:refs/heads/release/1"]);
    sh(c.dir, ["fetch", "origin"]);
    sh(c.dir, ["switch", "-q", "-c", "feature/81-x"]);
    const before = JSON.parse((await run(c.dir, ["goal", "suggest", "--json"])).lines[0]) as { target: string };
    expect(before.target).toBe("main");
    rememberPrTarget(c.dir, "feature/81-x", "refs/heads/release/1", 12);
    const after = JSON.parse((await run(c.dir, ["goal", "suggest", "--json"])).lines[0]) as { target: string; text: string };
    expect(after.target).toBe("release/1");
    expect(after.text).toContain("the PR to release/1");
    expect((await run(c.dir, ["resume"])).out).toMatch(/^\s*feature\/81-x \(story 81\)[^\n]* · target: release\/1 \(PR !12\)$/m);
    expect((await run(c.dir, ["pr", "create", "--dry-run", "--json"], [{ match: /_apis\/wit\/workitems\/81\?/, respond: () => ({ body: { fields: { "System.Title": "X" }, relations: [] } }) }])).lines[0]).toContain('"target":"release/1"');
  });

  it("pr create on a branch that has its pull request: that pull request's target, and it is remembered", async () => {
    const { repos } = stagingWorld(["repo-a"]);
    const a = repos[0].dir;
    // cut from main (a hotfix by its branch point), but its open pull request goes to staging
    sh(a, ["switch", "-q", "-c", "feature/82-open", "origin/main"]);
    write(a, "own.txt", "own\n");
    sh(a, ["add", "."]);
    sh(a, ["commit", "-m", "feat: own"]);
    sh(a, ["push", "-q", "origin", "feature/82-open"]);
    const patched: unknown[] = [];
    const pr = { pullRequestId: 43, title: "Open", status: "active", sourceRefName: "refs/heads/feature/82-open", targetRefName: "refs/heads/staging" };
    const routes: Route[] = [
      { match: /_apis\/wit\/workitems\/82\?/, respond: () => ({ body: { fields: { "System.Title": "Open" }, relations: [] } }) },
      { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [pr] } }) },
      { match: /pullrequests\/43\?/, respond: () => ({ body: pr }) },
      { method: "PATCH", match: /pullrequests\/43/, respond: (c) => (patched.push(c.body), { body: { pullRequestId: 43, ...c.body } }) },
      { match: /.*/, respond: () => ({ body: { value: [] } }) },
    ];
    const r = await run(a, ["pr", "create", "--anyway", "--json"], routes);
    expect(r.err).toBe("");
    expect(JSON.parse(r.lines[r.lines.length - 1])).toMatchObject({ id: 43, action: "updated", target: "staging" });
    expect(patched).toHaveLength(1);
    // no call: the next goal names staging
    expect((JSON.parse((await run(a, ["goal", "suggest", "--json"])).lines[0]) as { target: string }).target).toBe("staging");
  });
});

describe("a command in the folder of a set runs for the set's repository", () => {
  it("goal suggest, team show and story link in the set folder: one note line, no 'needs a repository'", async () => {
    const { repos } = stagingWorld();
    const [a] = repos;
    const open = await run(a.dir, ["worktree", "open", "--repos", "repo-a,repo-b", "--branch", "feature/91-set", "--window", "none", "--json"]);
    const folder = (JSON.parse(open.out) as { folder: string }).folder;
    expect(existsSync(join(folder, "repo-a", ".git"))).toBe(true);
    const goal = await run(folder, ["goal", "suggest", "--json"]);
    expect(goal.code).toBe(0);
    expect(goal.errs).toEqual(["note: set folder: ran in repo-a (of repo-a, repo-b; another: cd into it)"]);
    expect(JSON.parse(goal.lines[0])).toMatchObject({ branch: "feature/91-set", target: "staging", story: 91 });
    const team = await run(folder, ["team", "show"]);
    expect(team.errs[0]).toBe("note: set folder: ran in repo-a (of repo-a, repo-b; another: cd into it)");
    expect(team.err).not.toContain("needs a repository");
    const link = await run(folder, ["story", "link", "--id", "91"], [...storyRoutes(91, { title: "Set" }), { match: /pullrequests\?/, respond: () => ({ body: { value: [] } }) }]);
    expect(link.err).toBe("note: set folder: ran in repo-a (of repo-a, repo-b; another: cd into it)");
    expect(link.out).toContain("branch 'feature/91-set' linked to story 91");
    // a folder that is no set and no repository keeps the plain answer
    const none = await run(newParent(), ["goal", "suggest"]);
    expect(none.code).toBe(1);
    expect(none.err).toContain("needs a repository of the project and this folder is none");
  });
});

describe("repository names: case, spaces, - and _ do not count; a part that fits one repository is that repository", () => {
  it("resolveRepoDirs finds the clone by a loose or partial name; two that fit is no guess", () => {
    const parent = newParent();
    const cur = makeNamedRepo(parent, "repo-a").dir;
    const central = makeNamedRepo(parent, "test_central_repo").dir;
    makeNamedRepo(parent, "test-developers");
    const env = { DPEK_HOME: join(parent, "_home"), DPEK_CONFIG_HOME: join(parent, "_config") };
    const dirOf = (n: string) => resolveRepoDirs([n], cur, {}, [], env)[0];
    for (const n of ["TEST CENTRAL REPO", "test-central-repo", "TestCentralRepo"]) expect(dirOf(n)).toEqual({ name: n, dir: central });
    // a part of the name that only one repository has: found, under the repository's real name
    expect(dirOf("testcentral")).toEqual({ name: "test_central_repo", dir: central });
    expect(basename(dirOf("test_developers").dir)).toBe("test-developers");
    // "test" fits two repositories: the plain error with the command, never a guess
    expect(() => dirOf("test")).toThrow(/can't find the clone of 'test'/);
    expect(() => dirOf("tes")).toThrow(/can't find the clone/);
  });

  it("an alias of team.yaml is compared loosely too", () => {
    const parent = newParent();
    const cur = makeNamedRepo(parent, "repo-a").dir;
    const b = makeNamedRepo(parent, "repo-b").dir;
    const env = { DPEK_HOME: join(parent, "_home"), DPEK_CONFIG_HOME: join(parent, "_config") };
    const team = { repositories: [{ name: "repo-b", aliases: ["The Platform"] }] } as never;
    expect(resolveRepoDirs(["the_platform"], cur, team, [], env)[0].dir).toBe(b);
  });

  it("matchLoosely: the same name first, then the only one that holds it", () => {
    const items = [{ n: "test_central_repo" }, { n: "test-developers" }];
    const by = (x: { n: string }) => [x.n];
    expect(matchLoosely(items, "Test Central Repo", by)).toBe(items[0]);
    expect(matchLoosely(items, "developers", by)).toBe(items[1]);
    expect(matchLoosely(items, "test", by)).toBeUndefined();
    expect(matchLoosely(items, "dev", by)).toBeUndefined();
  });

  it('--repos "NAME WITH SPACES",other is not cut at the space (PowerShell hands it over as two arguments)', async () => {
    const parent = newParent();
    const a = makeNamedRepo(parent, "repo-a");
    makeNamedRepo(parent, "test_central_repo");
    // the shell split the list at its comma: the quoted name and the rest are one list again
    expect(keepRepoNames(["start", "--id", "5", "--repos", "TEST CENTRAL REPO", "repo-a"], a.dir, {})).toEqual(["start", "--id", "5", "--repos", "TEST CENTRAL REPO,repo-a"]);
    expect(keepRepoNames(["start", "--repos", "TEST CENTRAL REPO", "repo-a", "--id", "5"], a.dir, {})).toEqual(["start", "--repos", "TEST CENTRAL REPO,repo-a", "--id", "5"]);
    // one quoted name that is a repository here stays one name; two names joined by a space are still two
    expect(keepRepoNames(["open", "--repos", "TEST CENTRAL REPO"], a.dir, {})).toEqual(["open", "--repos", "TEST CENTRAL REPO,"]);
    expect(keepRepoNames(["open", "--repos", "repo-a repo-b"], a.dir, {})).toEqual(["open", "--repos", "repo-a repo-b"]);
    expect(keepRepoNames(["open", "--repos", "repo-a,repo-b"], a.dir, {})).toEqual(["open", "--repos", "repo-a,repo-b"]);
    const r = await run(a.dir, ["story", "start", "--id", "95", "--repos", "TEST CENTRAL REPO", "repo-a"], storyRoutes(95, { title: "Namen" }));
    expect(r.err).toBe("");
    expect(r.out).toContain("TEST CENTRAL REPO: created 'feature/95-namen' from main");
    expect(r.out).toContain("repo-a: created 'feature/95-namen' from main");
  });
});

describe("a story's set has one branch name", () => {
  it("storyBranchFor: the shared name unless the repository has its own story branch and no set says otherwise", () => {
    const fresh = "feature/7-a-long-title";
    expect(storyBranchFor([], { ofSet: false, fresh })).toBe(fresh);
    expect(storyBranchFor(["feature/7-x"], { ofSet: false, fresh })).toBe("feature/7-x");
    expect(storyBranchFor([], { shared: "feature/7-x", ofSet: false, fresh })).toBe("feature/7-x");
    expect(storyBranchFor(["feature/7-own"], { shared: "feature/7-x", ofSet: false, fresh })).toBe("feature/7-own");
    expect(storyBranchFor(["feature/7-own", "feature/7-x"], { shared: "feature/7-x", ofSet: false, fresh })).toBe("feature/7-x");
    expect(storyBranchFor(["feature/7-own"], { shared: "feature/7-x", ofSet: true, fresh })).toBe("feature/7-x");
  });

  it("story start --repos a,b in the story's set: the second repository gets the set's branch and joins the set; story open opens both", async () => {
    const { repos } = stagingWorld();
    const [a, b] = repos;
    // the set of story 55 has repo-a on a branch with a short name of its own
    const open = await run(a.dir, ["worktree", "open", "--repos", "repo-a", "--branch", "feature/55-short", "--window", "none", "--json"]);
    const set = JSON.parse(open.out) as { folder: string; repos: { path: string }[] };
    const routes = storyRoutes(55, { title: "Een veel langere titel van de story" });
    const r = await run(set.repos[0].path, ["story", "start", "--id", "55", "--repos", "repo-a,repo-b", "--no-checkout"], routes);
    expect(r.err).toBe("");
    expect(r.out).toContain("repo-a: reused 'feature/55-short'");
    // not a second slug cut from the title
    expect(r.out).toContain("repo-b: created 'feature/55-short' from staging");
    expect(sh(b.dir, ["branch", "--list", "feature/55-*"]).replace(/[*+ ]/g, "")).toBe("feature/55-short");
    expect(r.out).toContain(`repo-b: in the set of story 55 on feature/55-short (${join(set.folder, "repo-b")})`);
    expect(existsSync(join(set.folder, "repo-b", ".git"))).toBe(true);
    // the set file has both, so opening the story opens both (no second set, no second branch)
    const again = await run(set.repos[0].path, ["worktree", "add", "--repos", "REPO B"]);
    expect(again.out).toContain("already in this set");
    const opened = await run(set.folder, ["story", "open", "--id", "55", "--window", "none", "--json"], routes, { DPEK_LOOK_IN: "" });
    expect(opened.err).toBe("");
    const o = JSON.parse(opened.out) as { branch: string; repos: { repo: string; ok: boolean; branch: string }[] };
    expect(o.repos.map((x) => [x.repo, x.ok, x.branch])).toEqual([
      ["repo-a", true, "feature/55-short"],
      ["repo-b", true, "feature/55-short"],
    ]);
  });
});
