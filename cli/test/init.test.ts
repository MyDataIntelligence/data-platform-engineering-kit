import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { requiredPaths, validateTeam } from "../src/lib/schema.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

const TEAM = ".agents/skills/_shared/references/team.yaml";

function repo() {
  const r = makeRepo();
  sh(r.dir, ["config", "user.name", "Test"]);
  sh(r.dir, ["config", "user.email", "test@example.com"]);
  sh(r.dir, ["config", "commit.gpgsign", "false"]);
  return r;
}

describe("dpek init --no-pr", () => {
  it("writes the team pack, prefilled from the remote", async () => {
    const { dir } = repo();
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["init", "--no-pr", "--language", "en"], ctx)).toBe(0);
    expect(errs).toEqual([]);
    const team = parse(readFileSync(join(dir, TEAM), "utf8"));
    expect(team.azureDevOps).toEqual({ organization: "ferron-org", project: "test-project" });
    expect(team.repositories[0]).toMatchObject({ name: "test-repo", defaultTarget: "main" });
    expect(existsSync(join(dir, ".azuredevops/pull_request_template.md"))).toBe(true);
    expect(existsSync(join(dir, ".agents/skills/_shared/assets/story-template.md"))).toBe(true);
    // only team knowledge goes into the repository: no skills, no slash commands
    expect(existsSync(join(dir, ".opencode"))).toBe(false);
    expect(existsSync(join(dir, ".github", "prompts"))).toBe(false); // slash commands only with --into-repo
    expect(lines.some((l) => l.startsWith("created  " + TEAM))).toBe(true);
    // the file we wrote passes our own doctor schema
    const schema = readFileSync(join(__dirname, "..", "..", "skills/_shared/references/team.schema.yaml"), "utf8");
    expect(validateTeam(team, requiredPaths(schema))).toEqual([]);
  });

  it("prefills workItems.states from the process of the project (live: Basic has Doing/Done, not Active)", async () => {
    const { dir } = repo();
    const f = fakeFetch([
      {
        match: /\/_apis\/wit\/workitemtypes\/User%20Story\/states\?/,
        respond: () => ({ body: { value: [{ name: "Todo", category: "Proposed" }, { name: "Doing", category: "InProgress" }, { name: "Done", category: "Completed" }] } }),
      },
    ]);
    const { ctx } = ctxFor(dir, f.fn);
    expect(await main(["init", "--no-pr", "--language", "en"], ctx)).toBe(0);
    const team = parse(readFileSync(join(dir, TEAM), "utf8"));
    expect(team.workItems.states).toEqual({ active: "Doing", finished: "Done" });
  });

  it("keeps the default states when Azure DevOps cannot be asked", async () => {
    const { dir } = repo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["init", "--no-pr", "--language", "en"], ctx)).toBe(0);
    const team = parse(readFileSync(join(dir, TEAM), "utf8"));
    expect(team.workItems.states).toEqual({ active: "Active", finished: "Done" });
  });

  it("never overwrites and reports existing files as skipped", async () => {
    const { dir } = repo();
    write(dir, TEAM, "mine: true\n");
    write(dir, "docs/pull_request_template.md", "## Eigen\n");
    write(dir, ".opencode/command/pr.md", "eigen\n");
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    await main(["init", "--no-pr", "--into-repo", "--language", "en"], ctx);
    expect(existsSync(join(dir, ".github/prompts/story.prompt.md"))).toBe(true);
    expect(readFileSync(join(dir, TEAM), "utf8")).toBe("mine: true\n");
    expect(readFileSync(join(dir, ".opencode/command/pr.md"), "utf8")).toBe("eigen\n");
    expect(existsSync(join(dir, ".azuredevops/pull_request_template.md"))).toBe(false);
    expect(lines).toContain("skipped  " + TEAM + " (exists)");
    expect(lines.join("\n")).toMatch(/skipped  .azuredevops\/pull_request_template.md \(a pull request template already exists \(docs\/pull_request_template.md\)\)/);
  });

  it("uses the Dutch templates with --language nl", async () => {
    const { dir } = repo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    await main(["init", "--no-pr", "--language", "nl"], ctx);
    expect(readFileSync(join(dir, ".agents/skills/_shared/assets/story-template.md"), "utf8")).toContain("Acceptatiecriteria");
    expect(parse(readFileSync(join(dir, TEAM), "utf8")).language).toBe("nl");
  });

  it("writes --language into the proposal of 'dpek team setup' (live: language null after team setup, then init --language nl)", async () => {
    const { dir } = repo();
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["team", "setup"], ctx)).toBe(0);
    expect(parse(readFileSync(join(dir, TEAM), "utf8")).language ?? null).toBeNull();
    const b = ctxFor(dir, fakeFetch([]).fn);
    b.ctx.env = ctx.env;
    expect(await main(["init", "--no-pr", "--language", "nl"], b.ctx)).toBe(0);
    expect(parse(readFileSync(join(dir, TEAM), "utf8")).language).toBe("nl");
    expect(readFileSync(join(dir, ".agents/skills/_shared/assets/story-template.md"), "utf8")).toContain("Acceptatiecriteria");
  });

  it("asks the language before it writes anything when nobody chose it", async () => {
    const { dir } = repo();
    write(dir, TEAM, "version: 1\nazureDevOps:\n  organization: ferron-org\n  project: test-project\nrepositories:\n  - name: test-repo\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["init", "--no-pr"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("Language of stories, PR text and comments? nl | en -> dpek team set language nl");
    expect(existsSync(join(dir, ".azuredevops/pull_request_template.md"))).toBe(false);
  });

  it("rejects an unknown language", async () => {
    const { dir } = repo();
    const { ctx, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["init", "--no-pr", "--language", "fr"], ctx)).toBe(1);
    expect(errs.join("")).toContain("--language");
  });
});

describe("dpek init (pull request)", () => {
  it("creates branch, commit, push and a pull request listing created and skipped files", async () => {
    const { dir, bare } = repo();
    write(dir, ".opencode/command/pr.md", "eigen\n");
    const { fn, calls } = fakeFetch([
      { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [] } }) },
      { method: "POST", match: /pullrequests\?/, respond: () => ({ body: { pullRequestId: 9 } }) },
    ]);
    const { ctx, lines, errs } = ctxFor(dir, fn);
    const code = await main(["init", "--language", "nl", "--into-repo"], ctx);
    expect(errs).toEqual([]);
    expect(code).toBe(0);
    expect(errs).toEqual([]);
    expect(sh(bare, ["rev-parse", "--verify", "feature/dpek-team-pack"])).toMatch(/^[0-9a-f]{40}$/);
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body.sourceRefName).toBe("refs/heads/feature/dpek-team-pack");
    expect(post.body.targetRefName).toBe("refs/heads/main");
    expect(post.body.description).toContain(TEAM);
    expect(post.body.description).toMatch(/Overgeslagen[\s\S]*\.opencode\/command\/pr\.md/);
    expect(lines.join("\n")).toContain("pullrequest/9");
    // back on the original branch; the user's own file is untouched and uncommitted work is not swept in
    expect(sh(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(readFileSync(join(dir, ".opencode/command/pr.md"), "utf8")).toBe("eigen\n");
  });

  it("leaves no temp folder for the PR body, also when the pull request fails (audit 2026-12-03)", async () => {
    const left = () => readdirSync(tmpdir()).filter((d) => d.startsWith("dpek-init-"));
    const before = new Set(left());
    for (const status of [200, 400]) {
      const { dir } = repo();
      const { fn } = fakeFetch([
        { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [] } }) },
        { method: "POST", match: /pullrequests\?/, respond: () => (status === 200 ? { body: { pullRequestId: 9 } } : { status, body: { message: "refused" } }) },
      ]);
      const { ctx } = ctxFor(dir, fn);
      expect(await main(["init", "--language", "en", "--into-repo"], ctx)).toBe(status === 200 ? 0 : 1);
    }
    expect(left().filter((d) => !before.has(d))).toEqual([]);
  });

  it("a pull request that fails after the push says the branch is pushed, and the rerun only opens the pull request (live: the rerun refused)", async () => {
    const { dir, bare } = repo();
    const routes = (post: number) =>
      fakeFetch([
        { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [] } }) },
        { method: "POST", match: /pullrequests\?/, respond: () => (post === 200 ? { body: { pullRequestId: 9 } } : { status: post, body: { message: "TF401027: You need the Git 'PullRequestContribute' permission" } }) },
      ]);
    const a = ctxFor(dir, routes(403).fn);
    expect(await main(["init", "--language", "en"], a.ctx)).toBe(1);
    expect(a.errs.join("\n")).toContain("the branch feature/dpek-team-pack with the team pack is pushed: run 'dpek init' again once that is fixed; it only opens the pull request");
    expect(sh(bare, ["rev-parse", "--verify", "feature/dpek-team-pack"])).toMatch(/^[0-9a-f]{40}$/);
    // only the pushed branch is left (another PC, or the local one deleted): a dry run reads it and makes nothing
    sh(dir, ["branch", "-D", "feature/dpek-team-pack"]);
    const dry = ctxFor(dir, routes(200).fn);
    expect(await main(["init", "--language", "en", "--dry-run"], dry.ctx)).toBe(0);
    expect(sh(dir, ["branch", "--list", "feature/dpek-team-pack"])).toBe("");
    const f = routes(200);
    const b = ctxFor(dir, f.fn);
    expect(await main(["init", "--language", "en"], b.ctx)).toBe(0);
    expect(b.errs).toEqual([]);
    const post = f.calls.find((c) => c.method === "POST")!;
    expect(post.body.sourceRefName).toBe("refs/heads/feature/dpek-team-pack");
    expect(post.body.description).toContain(TEAM);
    expect(b.lines.join("\n")).toContain("pullrequest/9");
    expect(sh(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
  });

  it("a rerun after the pull request was merged pushes nothing and opens no second pull request; it names the branch to delete", async () => {
    const { dir, bare } = repo();
    const routes = (prs: object[] = []) =>
      fakeFetch([
        { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: prs } }) },
        { method: "POST", match: /pullrequests\?/, respond: () => ({ body: { pullRequestId: 9 } }) },
      ]);
    expect(await main(["init", "--language", "en"], ctxFor(dir, routes().fn).ctx)).toBe(0);
    // live: the team squash-merges the pull request and deletes its branch; init keeps the local branch
    sh(dir, ["merge", "--squash", "feature/dpek-team-pack"]);
    sh(dir, ["commit", "-m", "Merged PR 9: chore: dpek team pack"]);
    sh(dir, ["push", "origin", "main"]);
    sh(dir, ["push", "origin", "--delete", "feature/dpek-team-pack"]);
    const f = routes();
    const b = ctxFor(dir, f.fn);
    expect(await main(["init"], b.ctx)).toBe(1);
    expect(b.errs.join("\n")).toContain("branch 'feature/dpek-team-pack' of an earlier 'dpek init' is merged into main already: delete it (git branch -D feature/dpek-team-pack), then run 'dpek init' again");
    expect(f.calls.filter((c) => c.method === "POST")).toEqual([]);
    expect(sh(bare, ["branch", "--list", "feature/dpek-team-pack"])).toBe("");
    // origin's main not fetched since the merge: the merged pull request of this very commit says it
    const c = repo();
    expect(await main(["init", "--language", "en"], ctxFor(c.dir, routes().fn).ctx)).toBe(0);
    const merged = routes([{ pullRequestId: 9, status: "completed", lastMergeSourceCommit: { commitId: sh(c.dir, ["rev-parse", "feature/dpek-team-pack"]) } }]);
    const d = ctxFor(c.dir, merged.fn);
    expect(await main(["init"], d.ctx)).toBe(1);
    expect(d.errs.join("\n")).toMatch(/branch 'feature\/dpek-team-pack' of an earlier 'dpek init' went through pull request \S+pullrequest\/9 already: delete it \(git branch -D feature\/dpek-team-pack\)/);
    expect(merged.calls.filter((x) => x.method === "POST")).toEqual([]);
  });

  it("stops before it makes a branch when the sign-in is refused or origin is not Azure DevOps", async () => {
    const { dir, bare } = repo();
    const refused = fakeFetch([{ match: /pullrequests/, respond: () => ({ status: 401, body: {} }) }]);
    const a = ctxFor(dir, refused.fn);
    expect(await main(["init", "--language", "en"], a.ctx)).toBe(1);
    expect(a.errs.join("\n")).toMatch(/not signed in|sign/i);
    expect(refused.calls.filter((c) => c.method === "POST")).toEqual([]);
    expect(sh(dir, ["branch", "--list", "feature/dpek-team-pack"])).toBe("");
    expect(sh(bare, ["branch", "--list", "feature/dpek-team-pack"])).toBe("");
    const other = repo();
    sh(other.dir, ["config", "remote.origin.url", "https://github.example.test/team/test-repo.git"]);
    const b = ctxFor(other.dir, fakeFetch([]).fn);
    expect(await main(["init", "--language", "en"], b.ctx)).toBe(1);
    expect(b.errs.join("\n")).toContain("run 'dpek init --no-pr' to write the files");
    expect(sh(other.dir, ["branch", "--list", "feature/dpek-team-pack"])).toBe("");
  });

  it("does nothing when everything exists", async () => {
    const { dir } = repo();
    const a = ctxFor(dir, fakeFetch([]).fn);
    await main(["init", "--no-pr", "--language", "en"], a.ctx);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "pack"]);
    sh(dir, ["push", "origin", "main"]);
    const { fn, calls } = fakeFetch([]);
    const b = ctxFor(dir, fn);
    expect(await main(["init"], b.ctx)).toBe(0);
    expect(calls).toEqual([]);
    expect(b.lines.join("\n")).toContain("nothing to create");
    expect(sh(dir, ["branch", "--list", "feature/dpek-team-pack"])).toBe("");
  });
});

describe("team schema", () => {
  it("lists required paths from the schema comments and reports missing ones", () => {
    const schema = readFileSync(join(__dirname, "..", "..", "skills/_shared/references/team.schema.yaml"), "utf8");
    const req = requiredPaths(schema);
    expect(req).toContain("azureDevOps.project");
    expect(req).toContain("repositories[].defaultTarget");
    expect(validateTeam({ version: 1, language: "nl", repositories: [{ name: "x" }] }, req)).toEqual(
      expect.arrayContaining(["missing azureDevOps.organization", "missing repositories[].defaultTarget", "missing branches.feature"]),
    );
  });
});
