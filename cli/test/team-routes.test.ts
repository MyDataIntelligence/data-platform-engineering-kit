import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TEAM_FILE } from "../src/lib/team.js";
import { COMMIT_TEMPLATE } from "../src/lib/teamSettings.js";
import { readCopy, teamRepoFor } from "../src/lib/teamSource.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, sh, tmp, write } from "./helpers.js";
import { makeNamedRepo, newParent } from "./parity-helpers.js";
import { routeJson } from "./route-output.js";

const TEAM = "version: 1\nlanguage: en\n";
const org = "ferron-org";
const project = "test-project";
const repo = "team-settings";
const commit = "1".repeat(40);
const pushed = "2".repeat(40);
const localBranch = "feature/71-verify-orders";
const templatePath = ".azuredevops/pull_request_template.md";

function world() {
  const { dir } = makeNamedRepo(newParent(), "repo-a");
  const f = fakeFetch([
    { match: /\/_apis\/connectionData/, respond: () => ({ body: { authenticatedUser: { id: "me", providerDisplayName: "Test User" } } }) },
    { match: /\/_apis\/projects\?/, respond: () => ({ body: { value: [{ id: "p1", name: project }] } }) },
    { match: /\/_apis\/git\/repositories\?/, respond: () => ({ body: { value: [
      { id: "team-r", name: repo, defaultBranch: "refs/heads/main", project: { id: "p1", name: project } },
    ] } }) },
    { match: /\/team-settings\?/, respond: () => ({ body: { id: "team-r", name: repo, defaultBranch: "refs/heads/main" } }) },
    { match: /\/team-settings\/refs\?/, respond: (c) => ({ body: { value: new URL(c.url).searchParams.get("filter") === "heads/main"
      ? [{ name: "refs/heads/main", objectId: commit }] : [] } }) },
    { match: /\/team-settings\/items\?/, respond: (c) => {
      const path = new URL(c.url).searchParams.get("path");
      if (path === `/${TEAM_FILE}` || path === `/${templatePath}`)
        return { body: { path, gitObjectType: "blob", commitId: commit, objectId: path.includes("yaml") ? "blob-team" : "blob-pr",
          content: path.includes("yaml") ? TEAM : "## Changes\n\n## Tests\n" } };
      return { status: 404 };
    } },
    { method: "POST", match: /\/team-settings\/pushes\?/, respond: () => ({ body: { commits: [{ commitId: pushed }] } }) },
    { method: "POST", match: /\/team-settings\/pullrequests\?/, respond: () => ({ body: { pullRequestId: 31, title: "Configure team language" } }) },
  ]);
  return { ...ctxFor(dir, f.fn), calls: f.calls, dir };
}

describe("team show", () => {
  it.each([
    { args: [], message: expect.stringMatching(/^dpek: dpek team show needs a repository .*cd into a clone/) },
    { args: ["--json"], message: "dpek: not inside a repository or a worktree set: open a repository first" },
  ])("explains how to proceed outside a repository with $args", async ({ args, message }) => {
    const { ctx, lines, errs } = ctxFor(tmp(), fakeFetch([]).fn);
    expect(await main(["team", "show", ...args], ctx)).toBe(1);
    expect(lines).toEqual([]);
    expect(errs).toEqual([message]);
  });

  it("returns the settings for a local repository", async () => {
    const dir = tmp();
    sh(dir, ["init", "-q", "-b", "main"]);
    write(dir, TEAM_FILE, TEAM);
    const t = ctxFor(dir, fakeFetch([]).fn);
    expect(await routeJson(t, ["team", "show", "--json"])).toMatchObject({
      scope: { kind: "repo" },
      source: { kind: "repo", path: TEAM_FILE },
    });
    expect(t.errs).toEqual([]);
  });
});

describe("team preview, init and edit routes", () => {
  it("renders a commit preview from the clone and the team's template without writes", async () => {
    const t = world();
    sh(t.dir, ["checkout", "-b", localBranch]);
    write(t.dir, TEAM_FILE, 'language: en\nrepositories:\n  - name: repo-a\n    defaultTarget: main\ncommits:\n  format: "{type}: {subject} (AB#{storyId})"\n  types: [fix]\n');
    write(t.dir, COMMIT_TEMPLATE, "Name what changed.");
    write(t.dir, "orders.py", "def valid(): return True\n");
    sh(t.dir, ["add", "."]);
    sh(t.dir, ["commit", "-m", "feat: Verify orders"]);
    const sha = sh(t.dir, ["rev-parse", "HEAD"]);
    expect(await routeJson(t, ["team", "preview", "--template", "commit", "--json"])).toMatchObject({
      kind: "commit", repo: "repo-a", branch: localBranch, story: 71,
      template: { path: COMMIT_TEMPLATE },
      title: { text: "fix: Verify orders (AB#71)" },
      markdown: expect.stringContaining("Name what changed."),
    });
    expect(sh(t.dir, ["rev-parse", "HEAD"])).toBe(sha);
    expect(sh(t.dir, ["status", "--porcelain"])).toBe("");
    expect(t.calls).toEqual([]);
  });

  it("registers the team source only in this config and opens no UI on edit lookup or save", async () => {
    const t = world();
    const source = { org, project, repo, branch: "main" };
    const env = t.ctx.env;
    const init = ["team", "init", "--team-repo", `${org}/${project}/${repo}@main`, "--everywhere", "--json"];
    expect(await routeJson(t, [...init, "--dry-run"])).toMatchObject({ teamRepo: source, commit, dryRun: true });
    expect(teamRepoFor(env, undefined)).toBeUndefined();
    expect(await routeJson(t, init)).toMatchObject({ teamRepo: source, commit, branch: "main", scope: "every repository on this PC" });
    expect(teamRepoFor(env, undefined)).toEqual(source);
    expect(readCopy(env, source)).toMatchObject({ content: TEAM, branch: "main", commit });
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);

    const edit = ["team", "edit", "--json"];
    expect(await routeJson(t, edit)).toMatchObject({ kind: "teamRepo", project, repo, path: TEAM_FILE, branch: "main" });
    const newText = "version: 1\nlanguage: nl\n";
    const dir = tmp();
    const input = join(dir, "edited.yml");
    write(dir, "edited.yml", newText);
    const save = [...edit, "--content-file", input, "--title", "Configure team language", "--base-commit", commit];
    const branch = "feature/review-team-language";
    expect(await main([...save, "--branch", "main"], t.ctx)).toBe(1);
    expect(t.errs.join("\n")).toContain("change goes to a new feature branch");
    expect(t.calls.every((c) => c.method === "GET")).toBe(true);
    expect(await routeJson(t, [...save, "--branch", branch])).toMatchObject({
      validation: { ok: true }, target: { kind: "teamRepo", repo, path: TEAM_FILE },
      push: { status: "pushed", branch, startedFrom: commit, commit: { id: pushed }, pr: { id: 31 }, prError: null },
    });
    const writes = t.calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => [c.method, new URL(c.url).pathname.split("/").slice(-2).join("/")])).toEqual([
      ["POST", "team-settings/pushes"], ["POST", "team-settings/pullrequests"],
    ]);
    expect(writes[0].body).toMatchObject({
      refUpdates: [{ name: `refs/heads/${branch}`, oldObjectId: "0".repeat(40) }],
      commits: [{ parents: [commit], changes: [{ changeType: "edit", item: { path: `/${TEAM_FILE}` }, newContent: { content: newText } }] }],
    });
    expect(writes[1].body).toMatchObject({ sourceRefName: `refs/heads/${branch}`, targetRefName: "refs/heads/main" });
    expect(readCopy(env, source)?.content).toBe(TEAM);
    expect(readFileSync(input, "utf8")).toBe(newText);
    expect(sh(t.dir, ["status", "--porcelain"])).toBe("");
  });
});
