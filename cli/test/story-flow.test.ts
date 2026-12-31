import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withoutEndStops } from "../src/lib/story-flow.js";
import { commands, main } from "../src/router.js";
import { COMMANDS } from "../src/tools/lintSkills.js";
import { ctxFor, fakeFetch, sh, write, type Route } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";

const run = (dir: string, routes: Route[], argv: string[]) => {
  const { fn, calls } = fakeFetch(routes);
  const { ctx, lines, errs } = ctxFor(dir, fn);
  return main(argv, ctx, commands).then((code) => ({ code, lines, errs, calls }));
};

const branches = (dir: string) => sh(dir, ["branch", "--list"]).replace(/[*+ ]/g, "").split("\n").filter(Boolean);

describe("dpek story start", () => {
  it("creates feature/<id>-<slug> from the base, pushes, links and sets Active", async () => {
    const parent = newParent();
    const { dir, bare } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(dir, storyRoutes(1234, { title: "Zoekfunctie bouwen" }, patches), ["story", "start", "--id", "1234"]);
    expect(r.errs).toEqual([]);
    expect(r.code).toBe(0);
    expect(sh(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("feature/1234-zoekfunctie-bouwen");
    expect(sh(bare, ["branch", "--list"])).toContain("feature/1234-zoekfunctie-bouwen");
    const ops = patches.flatMap((p) => p.ops);
    expect(patches.every((p) => p.contentType === "application/json-patch+json")).toBe(true);
    const link = ops.find((o) => o.path === "/relations/-");
    expect(decodeURIComponent(link.value.url)).toBe("vstfs:///Git/Ref/proj-1/repo-test-repo/GBfeature/1234-zoekfunctie-bouwen");
    expect(ops.find((o) => o.path === "/fields/System.State").value).toBe("Active");
  });

  it("uses the branch pattern and states of team.yaml and reuses an existing branch", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    write(dir, ".agents/skills/_shared/references/team.yaml", "branches:\n  feature: 'story/{storyId}_{slug}'\n  allowedPrefixes: ['story/', 'hotfix/']\nworkItems:\n  states:\n    active: In Progress\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    sh(dir, ["push", "origin", "main"]);
    const patches: { ops: any[]; contentType: string }[] = [];
    const first = await run(dir, storyRoutes(7, { title: "Eén ding" }, patches), ["story", "start", "--id", "7", "--no-checkout"]);
    expect(first.errs).toEqual([]);
    expect(branches(dir)).toContain("story/7_een-ding");
    expect(patches.flatMap((p) => p.ops).find((o) => o.path === "/fields/System.State").value).toBe("In Progress");
    const again = await run(dir, storyRoutes(7, { title: "Eén ding", state: "In Progress" }, []), ["story", "start", "--id", "7", "--no-checkout"]);
    expect(again.lines.join("\n")).toContain("reused");
    expect(again.lines.join("\n")).toContain("state stays In Progress");
  });

  it("starts the story branch from its branches.targets rule, before defaultTarget; --base wins", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    write(dir, ".agents/skills/_shared/references/team.yaml", 'repositories:\n  - name: test-repo\n    defaultTarget: main\nbranches:\n  targets:\n    "feature/*": staging\n    "hotfix/*": main\n');
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    sh(dir, ["push", "origin", "main"]);
    // staging is one commit ahead of main
    sh(dir, ["switch", "-c", "staging"]);
    write(dir, "staging.txt", "only on staging\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "staging work"]);
    sh(dir, ["push", "origin", "staging"]);
    sh(dir, ["switch", "main"]);
    const r = await run(dir, storyRoutes(51, { title: "Naar staging" }, []), ["story", "start", "--id", "51", "--no-checkout"]);
    expect(r.errs).toEqual([]);
    expect(r.lines.join("\n")).toContain("created 'feature/51-naar-staging' from staging");
    expect(sh(dir, ["rev-parse", "feature/51-naar-staging"])).toBe(sh(dir, ["rev-parse", "origin/staging"]));
    const b = await run(dir, storyRoutes(52, { title: "Toch main" }, []), ["story", "start", "--id", "52", "--no-checkout", "--base", "main"]);
    expect(b.errs).toEqual([]);
    expect(b.lines.join("\n")).toContain("created 'feature/52-toch-main' from main");
    expect(sh(dir, ["rev-parse", "feature/52-toch-main"])).toBe(sh(dir, ["rev-parse", "origin/main"]));
  });

  it("takes the active state from the process when team.yaml names none, and accepts a positional id", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const states: Route = {
      match: /wit\/workitemtypes\/User%20Story\/states/,
      respond: () => ({ body: { value: [{ name: "To Do", category: "Proposed" }, { name: "Doing", category: "InProgress" }, { name: "Done", category: "Completed" }] } }),
    };
    const r = await run(dir, [states, ...storyRoutes(41, { title: "Basis proces", state: "To Do" }, patches)], ["story", "start", "41"]);
    expect(r.errs).toEqual([]);
    expect(patches.flatMap((p) => p.ops).find((o) => o.path === "/fields/System.State").value).toBe("Doing");
    expect(r.lines.join("\n")).toContain("state To Do -> Doing");
    expect(r.lines.join("\n")).toContain("Implementing is a separate request");
    // the same phrase as /start and the story skill: the one that starts the story run
    expect(r.lines.join("\n")).toContain('the user says "pak story 41 op"');
    expect(r.lines.join("\n")).toContain("Start only? Stop here.");
    expect(r.lines.join("\n")).toContain('"story 41 doen"');
    expect(r.lines.join("\n")).toContain("dpek story context --id 41");
    expect(COMMANDS.find((c) => c.name === "start")?.run).toContain("'pak story <id> op'");
  });

  it("two in-progress states and none in team.yaml: asks with exit 3 before anything is created", async () => {
    const parent = newParent();
    const { dir, bare } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const states: Route = {
      match: /wit\/workitemtypes\/User%20Story\/states/,
      respond: () => ({ body: { value: [{ name: "New", category: "Proposed" }, { name: "Doing", category: "InProgress" }, { name: "In Progress", category: "InProgress" }, { name: "Done", category: "Completed" }] } }),
    };
    const r = await run(dir, [states, ...storyRoutes(43, { title: "Twee states" }, patches)], ["story", "start", "--id", "43"]);
    expect(r.code).toBe(3);
    expect(r.errs.join("\n")).toContain("missing team setting workItems.states.active (found: Doing, In Progress)");
    expect(r.errs.join("\n")).toContain('dpek team set workItems.states.active "<value>"');
    expect(patches).toEqual([]);
    expect(sh(bare, ["branch", "--list"])).not.toContain("feature/43");
  });

  it("an Agile process lists Active and Resolved as in progress: Active is taken and said, no question", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const states: Route = {
      match: /wit\/workitemtypes\/User%20Story\/states/,
      respond: () => ({ body: { value: [{ name: "New", category: "Proposed" }, { name: "Active", category: "InProgress" }, { name: "Resolved", category: "InProgress" }, { name: "Closed", category: "Completed" }] } }),
    };
    const r = await run(dir, [states, ...storyRoutes(44, { title: "Agile", state: "New" }, patches)], ["story", "start", "--id", "44", "--no-checkout"]);
    expect(r.errs).toEqual([]);
    expect(patches.flatMap((p) => p.ops).find((o) => o.path === "/fields/System.State").value).toBe("Active");
    expect(r.lines.join("\n")).toContain('state New -> Active (the active state of the process; to choose another: dpek team set workItems.states.active "<state>")');
  });

  it("--active-state is the user's pick from the choice list; an unknown one stops before anything is made", async () => {
    const parent = newParent();
    const { dir, bare } = makeNamedRepo(parent, "test-repo");
    const states: Route = {
      match: /wit\/workitemtypes\/User%20Story\/states/,
      respond: () => ({ body: { value: [{ name: "New", category: "Proposed" }, { name: "Doing", category: "InProgress" }, { name: "In Progress", category: "InProgress" }, { name: "Done", category: "Completed" }] } }),
    };
    const picked: { ops: any[]; contentType: string }[] = [];
    const ok = await run(dir, [states, ...storyRoutes(45, { title: "Gekozen", state: "New" }, picked)], ["story", "start", "--id", "45", "--no-checkout", "--active-state", "in progress"]);
    expect(ok.errs).toEqual([]);
    expect(picked.flatMap((p) => p.ops).find((o) => o.path === "/fields/System.State").value).toBe("In Progress");
    const none: { ops: any[]; contentType: string }[] = [];
    const bad = await run(dir, [states, ...storyRoutes(46, { title: "Fout", state: "New" }, none)], ["story", "start", "--id", "46", "--active-state", "Bezig"]);
    expect(bad.code).not.toBe(0);
    expect(bad.errs.join("\n")).toContain("state 'Bezig' does not exist for User Story (this project uses: New, Doing, In Progress, Done); nothing was created");
    expect(none).toEqual([]);
    expect(sh(bare, ["branch", "--list"])).not.toContain("feature/46");
  });

  it("a story in another project of the organisation: started, with the states of its own project", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo"); // the repository's project: test-project
    const patches: { ops: any[]; contentType: string }[] = [];
    // the repository's project has a Basic-like process, the story's project an Agile one
    const repoStates: Route = { match: /\/test-project\/_apis\/wit\/workitemtypes\/User%20Story\/states/, respond: () => ({ body: { value: [{ name: "To Do", category: "Proposed" }, { name: "Doing", category: "InProgress" }, { name: "Done", category: "Completed" }] } }) };
    const itemStates: Route = {
      match: /\/story-project\/_apis\/wit\/workitemtypes\/User%20Story\/states/,
      respond: () => ({ body: { value: [{ name: "New", category: "Proposed" }, { name: "Active", category: "InProgress" }, { name: "Resolved", category: "InProgress" }, { name: "Closed", category: "Completed" }] } }),
    };
    const r = await run(dir, [itemStates, repoStates, ...storyRoutes(47, { title: "Ander project", state: "New", project: "story-project" }, patches)], ["story", "start", "--id", "47", "--no-checkout"]);
    expect(r.errs).toEqual([]);
    expect(patches.flatMap((p) => p.ops).find((o) => o.path === "/fields/System.State").value).toBe("Active");
    expect(r.lines.join("\n")).toContain("linked to the story");
    const states = r.calls.filter(c => /\/states\?/.test(c.url));
    expect(states).toHaveLength(1);
    expect(states[0].url).toMatch(itemStates.match);
  });

  it("retries unavailable process states, checks an explicit choice and reads the next story separately", async () => {
    const { dir } = makeNamedRepo(newParent(), "test-repo");
    let reads = 0;
    const states: Route = {
      match: /\/story-project\/_apis\/wit\/workitemtypes\/User%20Story\/states/,
      respond: () => ++reads === 1 ? { status: 403 } : { body: { value: [
        { name: "Working", category: "InProgress" }, { name: "Reviewing", category: "InProgress" }, { name: "Closed", category: "Completed" },
      ] } },
    };
    const patches: { ops: any[]; contentType: string }[] = [];
    const item = { title: "Across projects", state: "New", project: "story-project" };
    const start = ["story", "start", "--id", "48", "--no-checkout", "--active-state", "working"];
    const first = await run(dir, [states, ...storyRoutes(48, item, patches)], start);
    expect(first.code, first.errs.join("\n")).toBe(0);
    expect(patches.flatMap(p => p.ops).find(o => o.path === "/fields/System.State").value).toBe("Working");
    const second = await run(dir, [
      { ...states, respond: () => ({ body: { value: [{ name: "Doing", category: "InProgress" }] } }) },
      ...storyRoutes(48, item),
    ], start);
    expect(second.code).toBe(1);
    expect(second.errs.join("\n")).toContain("this project uses: Doing");
    expect(second.calls.every(c => c.method === "GET")).toBe(true);
    expect(reads).toBe(2);
    expect(second.calls.filter(c => states.match.test(c.url))).toHaveLength(1);
  });

  it("fails on an unknown team.yaml state before a branch is created, pushed or linked", async () => {
    const parent = newParent();
    const { dir, bare } = makeNamedRepo(parent, "test-repo");
    write(dir, ".agents/skills/_shared/references/team.yaml", "workItems:\n  states:\n    active: Bezig\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    sh(dir, ["push", "origin", "main"]);
    const patches: { ops: any[]; contentType: string }[] = [];
    const states: Route = { match: /wit\/workitemtypes\/User%20Story\/states/, respond: () => ({ body: { value: [{ name: "Doing", category: "InProgress" }, { name: "Done", category: "Completed" }] } }) };
    const r = await run(dir, [states, ...storyRoutes(42, { title: "Fout state" }, patches)], ["story", "start", "--id", "42"]);
    expect(r.code).not.toBe(0);
    expect(r.errs.join("\n")).toContain("this project uses: Doing, Done");
    expect(r.errs.join("\n")).toContain("nothing was created");
    expect(patches).toEqual([]);
    expect(branches(dir).some((b) => b.startsWith("feature/42"))).toBe(false);
    expect(sh(bare, ["branch", "--list"])).not.toContain("feature/42");
  });

  it("starts the story in several repositories next to the current one without switching them", async () => {
    const parent = newParent();
    const a = makeNamedRepo(parent, "repo-a");
    const b = makeNamedRepo(parent, "repo-b");
    const r = await run(a.dir, storyRoutes(9, { title: "Beide repos" }), ["story", "start", "--id", "9", "--repos", "repo-a,repo-b", "--base", "main"]);
    expect(r.errs).toEqual([]);
    expect(branches(a.dir)).toContain("feature/9-beide-repos");
    expect(branches(b.dir)).toContain("feature/9-beide-repos");
    expect(sh(a.dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(sh(b.bare, ["branch", "--list"])).toContain("feature/9-beide-repos");
  });

  it("does not switch a dirty checkout", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    write(dir, "wip.txt", "x\n");
    sh(dir, ["add", "wip.txt"]);
    const r = await run(dir, storyRoutes(5, { title: "Vuil" }), ["story", "start", "--id", "5"]);
    expect(r.lines.join("\n")).toContain("uncommitted changes");
    expect(sh(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
  });

  it("switches to the story branch when only untracked files are present (pycache, scratch files)", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    write(dir, "__pycache__/x.pyc", "x\n");
    const r = await run(dir, storyRoutes(6, { title: "Schoon genoeg" }), ["story", "start", "--id", "6"]);
    expect(r.lines.join("\n")).not.toContain("uncommitted changes");
    expect(sh(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("feature/6-schoon-genoeg");
  });
});

describe("dpek story link", () => {
  it("links only the branch when two active PRs share it", async () => {
    const { dir } = makeNamedRepo(newParent(), "test-repo");
    sh(dir, ["checkout", "-b", "feature/21-link"]);
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(dir, [
      { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [{ pullRequestId: 88 }, { pullRequestId: 89 }] } }) },
      ...storyRoutes(21, { title: "Link" }, patches),
    ], ["story", "link", "--id", "21"]);
    expect(r.code).toBe(0);
    expect(r.lines.join("\n")).toContain("PR link skipped");
    expect(r.lines.join("\n")).toContain("dpek pr workitems add --pr <number> --work-item 21");
    expect(patches.flatMap(p => p.ops).map(o => decodeURIComponent(o.value.url))).toEqual([
      "vstfs:///Git/Ref/proj-1/repo-test-repo/GBfeature/21-link",
    ]);
  });

  it("links the current branch and its active PR, once", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    sh(dir, ["checkout", "-b", "feature/21-link"]);
    const patches: { ops: any[]; contentType: string }[] = [];
    const routes: Route[] = [
      { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [{ pullRequestId: 88, title: "t", status: "active", sourceRefName: "refs/heads/feature/21-link", targetRefName: "refs/heads/main" }] } }) },
      ...storyRoutes(21, { title: "Link" }, patches),
    ];
    const r = await run(dir, routes, ["story", "link", "--id", "21"]);
    expect(r.errs).toEqual([]);
    expect(patches.flatMap((p) => p.ops).map((o) => decodeURIComponent(o.value.url))).toEqual([
      "vstfs:///Git/Ref/proj-1/repo-test-repo/GBfeature/21-link",
      "vstfs:///Git/PullRequestId/proj-1/repo-test-repo/88",
    ]);
    const had = [
      { rel: "ArtifactLink", url: "vstfs:///Git/Ref/proj-1%2Frepo-test-repo%2FGBfeature%2F21-link" },
      { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/proj-1%2Frepo-test-repo%2F88" },
    ];
    const again: { ops: any[]; contentType: string }[] = [];
    await run(dir, [routes[0], ...storyRoutes(21, { relations: had }, again)], ["story", "link", "--id", "21"]);
    expect(again).toEqual([]);
  });
});

describe("dpek story link never links the branch you happen to be on, or one that does not exist", () => {
  const prs: Route = { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [] } }) };

  it("on main without --branch: refused, nothing linked", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(dir, [prs, ...storyRoutes(100, { title: "Link" }, patches)], ["story", "link", "--id", "100"]);
    expect(r.code).toBe(1);
    expect(r.errs.join("\n")).toContain("'main' is not a story branch: switch to the story branch or pass --branch <name>; nothing was linked");
    expect(patches).toEqual([]);
  });

  it("a branch that exists nowhere: refused, nothing linked", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(dir, [prs, ...storyRoutes(100, { title: "Link" }, patches)], ["story", "link", "--id", "100", "--branch", "does-not-exist"]);
    expect(r.code).toBe(1);
    expect(r.errs.join("\n")).toContain("branch 'does-not-exist' does not exist here or on origin");
    expect(r.errs.join("\n")).toContain("nothing was linked");
    expect(patches).toEqual([]);
  });

  it("a branch a colleague pushed that this clone has not fetched yet is linked with --branch", async () => {
    const parent = newParent();
    const { dir, bare } = makeNamedRepo(parent, "test-repo");
    sh(bare, ["branch", "feature/100-pushed", "main"]);
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(dir, [prs, ...storyRoutes(100, { title: "Link" }, patches)], ["story", "link", "--id", "100", "--branch", "feature/100-pushed"]);
    expect(r.errs).toEqual([]);
    expect(r.lines.join("\n")).toContain("branch 'feature/100-pushed' linked to story 100");
    expect(patches.length).toBe(1);
  });
});

describe("dpek story finish", () => {
  it("resolves the finished state from one list in the story project", async () => {
    const { dir } = makeNamedRepo(newParent(), "test-repo");
    const states: Route = {
      match: /\/story-project\/_apis\/wit\/workitemtypes\/User%20Story\/states/,
      respond: () => ({ body: { value: [{ name: "Closed", category: "Completed" }] } }),
    };
    const r = await run(dir, [states, ...storyRoutes(49, { state: "Working", project: "story-project" })], ["story", "finish", "--id", "49"]);
    expect(r.code, r.errs.join("\n")).toBe(0);
    expect(r.calls.every(c => c.method === "GET")).toBe(true);
    expect(r.calls.filter(c => states.match.test(c.url))).toHaveLength(1);
  });

  /** A merged story branch: pushed, PR completed with the branch tip as final source commit. */
  function merged(parent: string, id: number, slug = "klaar") {
    const repo = makeNamedRepo(parent, "test-repo");
    const branch = `feature/${id}-${slug}`;
    sh(repo.dir, ["checkout", "-b", branch]);
    write(repo.dir, "f.txt", "feature\n");
    sh(repo.dir, ["add", "."]);
    sh(repo.dir, ["commit", "-m", "feat: f"]);
    sh(repo.dir, ["push", "-u", "origin", branch]);
    const tip = sh(repo.dir, ["rev-parse", "HEAD"]);
    // squash merge on main (content equal, different commit)
    sh(repo.dir, ["checkout", "main"]);
    write(repo.dir, "f.txt", "feature\n");
    sh(repo.dir, ["add", "."]);
    sh(repo.dir, ["commit", "-m", "squash"]);
    sh(repo.dir, ["push", "origin", "main"]);
    return { ...repo, branch, tip };
  }
  const prRoutes = (branch: string, tip: string, patches: any[] = [], state = "Resolved"): Route[] => [
    {
      match: /pullrequests\?.*searchCriteria.status=active/,
      respond: () => ({ body: { value: [] } }),
    },
    {
      match: /pullrequests\?.*searchCriteria.status=completed/,
      respond: () => ({ body: { value: [{ pullRequestId: 50, title: "t", status: "completed", sourceRefName: `refs/heads/${branch}`, targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: tip } }] } }),
    },
    ...storyRoutes(30, { title: "Klaar", state }, patches),
  ];

  it("keeps local and remote branches and the current story state when there are two active PRs", async () => {
    const m = merged(newParent(), 30);
    const patches: any[] = [];
    const routes = prRoutes(m.branch, m.tip, patches);
    routes[0].respond = () => ({ body: { value: [{ pullRequestId: 88 }, { pullRequestId: 89 }] } });
    const r = await run(m.dir, routes, ["story", "finish", "--id", "30"]);
    expect(r.lines.join("\n")).toContain("kept, more than one active pull request");
    expect(branches(m.dir)).toContain(m.branch);
    expect(sh(m.bare, ["branch", "--list"])).toContain(m.branch);
    expect(patches).toEqual([]);
  });

  it("removes merged branches and its clean worktree, then sets Done", async () => {
    const parent = newParent();
    const m = merged(parent, 30);
    const wt = join(parent, "wt");
    sh(m.dir, ["worktree", "add", wt, m.branch]);
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(m.dir, prRoutes(m.branch, m.tip, patches), ["story", "finish", "--id", "30"]);
    expect(r.errs).toEqual([]);
    expect(existsSync(wt)).toBe(false);
    expect(branches(m.dir)).not.toContain(m.branch);
    expect(sh(m.bare, ["branch", "--list"])).not.toContain(m.branch);
    expect(patches.flatMap((p) => p.ops).find((o) => o.path === "/fields/System.State").value).toBe("Done");
  });

  it("keeps a worktree with uncommitted changes and does not set Done", async () => {
    const parent = newParent();
    const m = merged(parent, 30);
    const wt = join(parent, "wt");
    sh(m.dir, ["worktree", "add", wt, m.branch]);
    write(wt, "wip.txt", "unsaved\n");
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(m.dir, prRoutes(m.branch, m.tip, patches), ["story", "finish", "--id", "30"]);
    expect(existsSync(join(wt, "wip.txt"))).toBe(true);
    expect(r.lines.join("\n")).toContain("uncommitted changes");
    expect(branches(m.dir)).toContain(m.branch);
    expect(sh(m.bare, ["branch", "--list"])).toContain(m.branch);
    expect(patches).toEqual([]);
  });

  it("never deletes a branch whose PR is not merged", async () => {
    const parent = newParent();
    const m = merged(parent, 30);
    const patches: { ops: any[]; contentType: string }[] = [];
    const routes: Route[] = [
      { match: /pullrequests\?.*searchCriteria.status=active/, respond: () => ({ body: { value: [] } }) },
      { match: /pullrequests\?.*searchCriteria.status=completed/, respond: () => ({ body: { value: [] } }) },
      ...storyRoutes(30, { state: "Active" }, patches),
    ];
    const r = await run(m.dir, routes, ["story", "finish", "--id", "30"]);
    expect(r.lines.join("\n")).toContain("not merged");
    expect(branches(m.dir)).toContain(m.branch);
    expect(sh(m.bare, ["branch", "--list"])).toContain(m.branch);
    expect(patches).toEqual([]);
  });

  it("keeps a branch that has commits after the merged PR", async () => {
    const parent = newParent();
    const m = merged(parent, 30);
    sh(m.dir, ["checkout", m.branch]);
    write(m.dir, "extra.txt", "after the merge\n");
    sh(m.dir, ["add", "."]);
    sh(m.dir, ["commit", "-m", "late work"]);
    sh(m.dir, ["checkout", "main"]);
    const r = await run(m.dir, prRoutes(m.branch, m.tip), ["story", "finish", "--id", "30"]);
    expect(r.lines.join("\n")).toContain("local commits are not in the merged PR");
    expect(branches(m.dir)).toContain(m.branch);
  });

  it("--dry-run changes nothing", async () => {
    const parent = newParent();
    const m = merged(parent, 30);
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(m.dir, prRoutes(m.branch, m.tip, patches), ["story", "finish", "--id", "30", "--dry-run"]);
    expect(r.lines.join("\n")).toContain("would: deleted local branch");
    expect(branches(m.dir)).toContain(m.branch);
    expect(patches).toEqual([]);
  });

  it("switches off a clean checked-out merged branch before deleting it", async () => {
    const parent = newParent();
    const m = merged(parent, 30);
    sh(m.dir, ["checkout", m.branch]);
    const r = await run(m.dir, prRoutes(m.branch, m.tip), ["story", "finish", "--id", "30", "--no-state"]);
    expect(r.errs).toEqual([]);
    expect(sh(m.dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(branches(m.dir)).not.toContain(m.branch);
  });
});

describe("dpek story start and link with --dry-run", () => {
  it("start says what it would do, never 'Done' or 'created', and changes nothing: no branch, no link, no state, no star", async () => {
    const parent = newParent();
    const { dir, bare } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(dir, storyRoutes(60, { title: "Dry run" }, patches), ["story", "start", "--id", "60", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.lines.some((l) => l.startsWith("Done:"))).toBe(false);
    expect(r.lines.some((l) => /^(test-repo: (created|reused)|story 60 .*state New ->)/.test(l))).toBe(false);
    const out = r.lines.join("\n");
    expect(out).toContain("would: test-repo: created 'feature/60-dry-run' from main, pushed, linked to the story, checked out");
    expect(out).toContain("would: story 60 'Dry run': state New -> Active");
    expect(r.lines[r.lines.length - 1]).toMatch(/^dry-run: \d+ planned write\(s\), nothing was changed$/);
    expect(patches).toEqual([]);
    expect(branches(dir)).toEqual(["main"]);
    expect(sh(bare, ["branch", "--list"])).not.toContain("feature/60");
    expect(existsSync(join(dir, ".git", "dpek", "story-worktrees.json"))).toBe(false);
  });

  it("start --json carries dryRun: true", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    const r = await run(dir, storyRoutes(61, { title: "Dry run" }), ["story", "start", "--id", "61", "--dry-run", "--json"]);
    const j = JSON.parse(r.lines.find((l) => l.startsWith("{"))!);
    expect(j).toMatchObject({ story: 61, dryRun: true });
  });

  it("a dry run that stops on an error gives the cause only, never that its 'would' steps are done", async () => {
    const parent = newParent();
    const a = makeNamedRepo(parent, "repo-a");
    makeNamedRepo(parent, "repo-b");
    const noRepoB: Route = { match: /_apis\/git\/repositories\/repo-b\?/, respond: () => ({ status: 404, body: { message: "TF401019: The Git repository repo-b does not exist." } }) };
    const r = await run(a.dir, [noRepoB, ...storyRoutes(63, { title: "Dry fail" })], ["story", "start", "--id", "63", "--repos", "repo-a,repo-b", "--base", "main", "--dry-run"]);
    const last = r.lines[r.lines.length - 1];
    expect(last).toMatch(/^dry-run: stopped after the planned writes above.*TF401019/);
    expect(last).not.toMatch(/not finished|are done|would:/);
  });

  it("link says 'would', and links nothing", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    sh(dir, ["checkout", "-b", "feature/62-link"]);
    sh(dir, ["push", "-u", "origin", "feature/62-link"]);
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(dir, [{ match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [] } }) }, ...storyRoutes(62, { title: "Link" }, patches)], ["story", "link", "--id", "62", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.lines.join("\n")).toContain("would: branch 'feature/62-link' linked to story 62");
    expect(r.lines.some((l) => l.startsWith("branch "))).toBe(false);
    expect(patches).toEqual([]);
  });
});

describe("dpek story start --branch, and flags a sub-command does not use", () => {
  it("--branch names the branch: exactly that one is created, pushed, linked and checked out", async () => {
    const parent = newParent();
    const { dir, bare } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(dir, storyRoutes(40, { title: "Eigen branch" }, patches), ["story", "start", "--id", "40", "--branch", "feature/40-my-own-name"]);
    expect(r.errs).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.lines.join("\n")).toContain("test-repo: created 'feature/40-my-own-name' from main, pushed, linked to the story, checked out");
    expect(sh(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("feature/40-my-own-name");
    expect(sh(bare, ["branch", "--list"])).toContain("feature/40-my-own-name");
    expect(branches(dir).concat(sh(bare, ["branch", "--list"])).join(" ")).not.toContain("feature/40-eigen-branch");
    expect(decodeURIComponent(patches.flatMap((p) => p.ops).find((o) => o.path === "/relations/-").value.url)).toBe("vstfs:///Git/Ref/proj-1/repo-test-repo/GBfeature/40-my-own-name");
  });

  it("--branch with another story's number, a protected name or a prefix that is not allowed: refused before anything is made", async () => {
    const parent = newParent();
    const { dir, bare } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const start = (branch: string) => run(dir, storyRoutes(40, { title: "Eigen branch" }, patches), ["story", "start", "--id", "40", "--branch", branch]);
    const other = await start("feature/41-other-story");
    expect(other.code).toBe(1);
    expect(other.errs.join("\n")).toMatch(/'feature\/41-other-story' carries story number 41, not 40.*nothing was created/);
    const main = await start("main");
    expect(main.code).toBe(1);
    expect(main.errs.join("\n")).toMatch(/'main' is a protected branch.*nothing was created/);
    const prefix = await start("chore/40-tidy");
    expect(prefix.code).toBe(1);
    // release/ is an allowed prefix but a protected one: the answer does not name it as a way out
    expect(prefix.errs.join("\n")).toMatch(/'chore\/40-tidy' does not start with feature\/ or hotfix\/: name it feature\/40-tidy; nothing was created/);
    expect(patches).toEqual([]);
    expect(branches(dir)).toEqual(["main"]);
    expect(sh(bare, ["branch", "--list"]).replace(/[* ]/g, "")).toBe("main");
  });

  it("--branch origin/feature/N-x: the branch is feature/N-x, never a local branch named origin/...", async () => {
    const parent = newParent();
    const { dir, bare } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const r = await run(dir, storyRoutes(40, { title: "Eigen branch" }, patches), ["story", "start", "--id", "40", "--branch", "origin/feature/40-from-origin"]);
    expect(r.errs).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.lines.join("\n")).toContain("test-repo: created 'feature/40-from-origin' from main, pushed, linked to the story, checked out");
    expect(branches(dir).join(" ")).not.toContain("origin/");
    expect(sh(bare, ["branch", "--list"]).replace(/[* ]/g, "").split("\n").sort()).toEqual(["feature/40-from-origin", "main"]);
  });

  it("a flag the sub-command does not use is an error, never ignored; --checkout with --no-checkout too", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    const patches: { ops: any[]; contentType: string }[] = [];
    const routes = storyRoutes(1, { title: "Vlaggen" }, patches);
    const link = await run(dir, routes, ["story", "link", "--id", "1", "--repos", "a"]);
    expect(link.code).toBe(1);
    expect(link.errs.join("\n")).toContain("dpek story link does not use --repos");
    const finish = await run(dir, routes, ["story", "finish", "--id", "1", "--branch", "feature/1-x", "--base", "main"]);
    expect(finish.code).toBe(1);
    expect(finish.errs.join("\n")).toContain("dpek story finish does not use --base, --branch");
    const both = await run(dir, routes, ["story", "start", "--id", "1", "--checkout", "--no-checkout"]);
    expect(both.code).toBe(1);
    expect(both.errs.join("\n")).toContain("--checkout and --no-checkout");
    expect(patches).toEqual([]);
    expect(branches(dir)).toEqual(["main"]);
  });
});

describe("dpek story start that stops half-way says what it did, and --no-state leaves the state alone", () => {
  /** storyRoutes, with the PATCH of the work item answered by `patch` (the link, or the state). */
  const withPatch = (id: number, title: string, patch: Route["respond"]): Route[] => [{ method: "PATCH", match: new RegExp(`/_apis/wit/workitems/${id}\\?`), respond: patch }, ...storyRoutes(id, { title })];

  it("the link fails: the error names the branch that is made and pushed, and that the same command goes on", async () => {
    const parent = newParent();
    const { dir, bare } = makeNamedRepo(parent, "test-repo");
    const r = await run(dir, withPatch(20, "Half done", () => ({ status: 500, body: { message: "TF400898: An Internal Error Occurred." } })), ["story", "start", "--id", "20"]);
    expect(r.code).toBe(1);
    const err = r.errs.join("\n");
    expect(err).toContain("test-repo: created 'feature/20-half-done' from main, pushed; not finished:");
    expect(err).toContain("TF400898");
    expect(err).toContain(`the steps before "not finished" are done; run the same command again, it goes on where it stopped`);
    expect(r.lines.some((l) => l.startsWith("Done:"))).toBe(false);
    expect(sh(bare, ["branch", "--list"])).toContain("feature/20-half-done");
  });

  it("the state is refused by a rule: the error says the branch is ready and names --no-state; with it the start ends well", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    const patches: any[][] = [];
    const rule: Route["respond"] = (c) => {
      patches.push(c.body);
      return c.body.some((o: any) => o.path === "/fields/System.State") ? { status: 400, body: { message: "TF401320: Rule Error for field Team. Error code: Required, HasValues, InvalidEmpty." } } : { body: { id: 21 } };
    };
    const r = await run(dir, withPatch(21, "State rule", rule), ["story", "start", "--id", "21"]);
    expect(r.code).toBe(1);
    const err = r.errs.join("\n");
    expect(err).toContain("test-repo: created 'feature/21-state-rule' from main, pushed, linked to the story, checked out; not finished:");
    expect(err).toContain("TF401320: Rule Error for field Team");
    expect(err).toContain("the branch is ready, only the state of story 21 was not set");
    expect(err).toContain("--no-state");

    patches.length = 0;
    const again = await run(dir, withPatch(21, "State rule", rule), ["story", "start", "--id", "21", "--no-state"]);
    expect(again.errs).toEqual([]);
    expect(again.code).toBe(0);
    expect(again.lines.join("\n")).toContain("story 21 'State rule': state stays New (--no-state)");
    expect(again.lines.join("\n")).toContain("Done: story 21 is started");
    expect(patches.flat().some((o: any) => o.path === "/fields/System.State")).toBe(false);
  });

  it("the second repository fails: what the first one got is said, in the error and in --json", async () => {
    const parent = newParent();
    const a = makeNamedRepo(parent, "repo-a");
    makeNamedRepo(parent, "repo-b");
    const noRepoB: Route = { match: /_apis\/git\/repositories\/repo-b\?/, respond: () => ({ status: 404, body: { message: "TF401019: The Git repository repo-b does not exist." } }) };
    const r = await run(a.dir, [noRepoB, ...storyRoutes(9, { title: "Beide repos" })], ["story", "start", "--id", "9", "--repos", "repo-a,repo-b", "--base", "main"]);
    expect(r.code).toBe(1);
    const err = r.errs.join("\n");
    expect(err).toContain("repo-a: created 'feature/9-beide-repos' from main, pushed, linked to the story; repo-b: created 'feature/9-beide-repos' from main, pushed; not finished:");
    expect(err).toContain("TF401019");
    const j = await run(a.dir, [noRepoB, ...storyRoutes(9, { title: "Beide repos" })], ["story", "start", "--id", "9", "--repos", "repo-a,repo-b", "--base", "main", "--json"]);
    expect(j.code).toBe(1);
    const out = JSON.parse(j.lines.find((l) => l.startsWith("{"))!);
    expect(out).toMatchObject({ story: 9, repos: [{ repo: "repo-a", branch: "feature/9-beide-repos" }] });
    expect(out.error).toContain("TF401019");
    expect(out.done.join("\n")).toContain("repo-b: reused 'feature/9-beide-repos' from main");
  });

  it("a failure before anything is made keeps its own words", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    const r = await run(dir, storyRoutes(22, { title: "No base" }), ["story", "start", "--id", "22", "--base", "does-not-exist"]);
    expect(r.code).toBe(1);
    expect(r.errs.join("\n")).toMatch(/^dpek: base branch 'does-not-exist' not found/);
    expect(r.errs.join("\n")).not.toContain("not finished");
  });

  it("the cause loses the full stops and white space it ends in, also after a long run of them inside it", () => {
    expect(withoutEndStops("TF400898: An Internal Error Occurred.")).toBe("TF400898: An Internal Error Occurred");
    expect(withoutEndStops("rejected . . .\n\t ")).toBe("rejected");
    expect(withoutEndStops("v1.2 failed")).toBe("v1.2 failed");
    expect(withoutEndStops(" ..\n")).toBe("");
    expect(withoutEndStops("")).toBe("");
    const long = `a${". ".repeat(100_000)}b`;
    const t = Date.now();
    expect(withoutEndStops(`${long}. `)).toBe(long);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

describe("dpek story start with a process that has other state names", () => {
  it("names the states of the project instead of the bare 400 (live: Basic process To do/Doing/Done)", async () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "test-repo");
    const routes: Route[] = [
      {
        method: "PATCH",
        match: /\/_apis\/wit\/workitems\/1234\?/,
        respond: (c) =>
          c.body?.some((o: any) => o.path === "/fields/System.State")
            ? { status: 400, body: { message: "The field 'State' contains the value 'Active' that is not in the list of supported values" } }
            : { body: { id: 1234 } },
      },
      { match: /\/_apis\/wit\/workitemtypes\/User%20Story\/states\?/, respond: () => ({ body: { value: [{ name: "To do" }, { name: "Doing" }, { name: "Done" }] } }) },
      ...storyRoutes(1234, { title: "Zoekfunctie bouwen" }),
    ];
    const r = await run(dir, routes, ["story", "start", "--id", "1234"]);
    expect(r.code).not.toBe(0);
    expect(r.errs.join("\n")).toMatch(/state 'Active' does not exist.*To do, Doing, Done.*workItems\.states/);
  });
});
