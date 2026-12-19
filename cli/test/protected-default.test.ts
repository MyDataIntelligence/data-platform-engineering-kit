import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { isProtected as browseProtects } from "../src/lib/browse/push.js";
import { nextStep } from "../src/lib/status.js";
import { isProtected } from "../src/lib/team.js";
import { isNeverStoryBranch } from "../src/lib/workitems.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";
import { makeNamedRepo, newParent, storyRoutes } from "./parity-helpers.js";

// The owner's decision: main and master are protected also when a repository has no team.yaml (dpek commit --push on main
// pushed straight to main), and so is the branch origin/HEAD names when it is main, master or staging. A team.yaml that sets
// branches.protected decides alone, also with an empty list (the team's way out).

const TEAM_FILE = ".agents/skills/_shared/references/team.yaml";

/** A clone on `branch` with one new file; `team` is the text of its team.yaml, undefined for none. */
function repoOn(branch: string, team?: string, defaultBranch?: string) {
  const { dir, bare } = makeRepo();
  if (team !== undefined) {
    write(dir, TEAM_FILE, team);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "chore: team"]);
    sh(dir, ["push", "origin", "main"]);
  }
  if (branch !== "main") {
    sh(dir, ["checkout", "-q", "-b", branch]);
    sh(dir, ["push", "-q", "origin", branch]);
  }
  if (defaultBranch) sh(dir, ["remote", "set-head", "origin", defaultBranch]);
  write(dir, "src/a.py", "x = 1\n");
  return { dir, bare };
}

async function commitPush(dir: string) {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  const code = await main(["commit", "--subject", "change a", "--push"], ctx);
  return { code, out: lines.join("\n"), err: errs.join("\n") };
}

describe("protected branches without branches.protected in team.yaml", () => {
  it("are main and master, and the default branch only when origin/HEAD names main, master or staging", () => {
    expect(isProtected({}, "main")).toBe(true);
    expect(isProtected({}, "master")).toBe(true);
    expect(isProtected({}, "feature/12-export")).toBe(false);
    // a team.yaml without the key: the same default
    expect(isProtected({ branches: { feature: "feature/{storyId}-{slug}" } }, "main")).toBe(true);
    const onStaging = repoOn("staging", undefined, "staging");
    expect(isProtected({}, "staging", onStaging.dir)).toBe(true);
    // staging that is not the default branch, and a default branch with another name, stay open
    expect(isProtected({}, "staging", repoOn("staging").dir)).toBe(false);
    expect(isProtected({}, "develop", repoOn("develop", undefined, "develop").dir)).toBe(false);
  });

  it("a team.yaml that sets the key decides alone: an empty list protects none, its own list only what it names", () => {
    expect(isProtected({ branches: { protected: [] } }, "main")).toBe(false);
    expect(isProtected({ branches: { protected: ["release/*"] } }, "main")).toBe(false);
    expect(isProtected({ branches: { protected: ["release/*"] } }, "release/1.3")).toBe(true);
    const onStaging = repoOn("staging", undefined, "staging");
    expect(isProtected({ branches: { protected: [] } }, "staging", onStaging.dir)).toBe(false);
  });
});

describe("dpek commit --push in a repository without team.yaml", () => {
  it("refuses main: nothing is committed or pushed, and one line says where the work goes and how a team opts out", async () => {
    const { dir, bare } = repoOn("main");
    const before = sh(bare, ["rev-parse", "main"]);
    const r = await commitPush(dir);
    expect(r.code).toBe(1);
    expect(r.err.split("\n")).toHaveLength(1);
    expect(r.err).toContain("'main' is a protected branch");
    expect(r.err).toContain("git switch -c feature/<topic>");
    expect(r.err).toContain("dpek story start --id <id>");
    expect(r.err).toContain('dpek team set branches.protected "[]"');
    expect(sh(bare, ["rev-parse", "main"])).toBe(before);
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(before);
    // nothing was staged either
    expect(sh(dir, ["diff", "--cached", "--name-only"])).toBe("");
  });

  it("refuses master", async () => {
    const { dir, bare } = repoOn("master");
    const before = sh(bare, ["rev-parse", "master"]);
    const r = await commitPush(dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("'master' is a protected branch");
    expect(sh(bare, ["rev-parse", "master"])).toBe(before);
  });

  it("refuses staging when origin/HEAD names it, and commits on a staging that is not the default branch", async () => {
    const asDefault = repoOn("staging", undefined, "staging");
    const before = sh(asDefault.bare, ["rev-parse", "staging"]);
    const r = await commitPush(asDefault.dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("'staging' is a protected branch");
    expect(sh(asDefault.bare, ["rev-parse", "staging"])).toBe(before);

    const notDefault = repoOn("staging");
    expect((await commitPush(notDefault.dir)).code).toBe(0);
    expect(sh(notDefault.bare, ["rev-parse", "staging"])).toBe(sh(notDefault.dir, ["rev-parse", "HEAD"]));
  });

  it("commits and pushes on a feature branch", async () => {
    const { dir, bare } = repoOn("feature/12-export");
    const r = await commitPush(dir);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(sh(bare, ["rev-parse", "feature/12-export"])).toBe(sh(dir, ["rev-parse", "HEAD"]));
  });
});

describe("the other writers ask the same rule", () => {
  it("dpek branch update on main without team.yaml: refused with the same line, main unchanged", async () => {
    const { dir, bare } = repoOn("main");
    sh(dir, ["push", "-q", "origin", "main:staging"]);
    sh(dir, ["fetch", "-q", "origin"]);
    const before = sh(bare, ["rev-parse", "main"]);
    const { ctx, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["branch", "update", "--target", "staging"], ctx)).toBe(1);
    expect(errs.join("\n")).toContain("not updated: 'main' is a protected branch: git pull on it updates it; dpek branch update is for a feature or story branch");
    expect(errs.join("\n")).toContain('dpek team set branches.protected "[]"');
    expect(sh(bare, ["rev-parse", "main"])).toBe(before);
  });

  it("dpek pr create on main with a commit of its own: refused before the push, main unchanged on origin", async () => {
    const { dir, bare } = repoOn("main");
    sh(dir, ["push", "-q", "origin", "main:staging"]);
    sh(dir, ["fetch", "-q", "origin"]);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-q", "-m", "feat: a"]);
    const before = sh(bare, ["rev-parse", "main"]);
    const f = fakeFetch([{ match: /\/pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [] } }) }]);
    const { ctx, errs } = ctxFor(dir, f.fn);
    expect(await main(["pr", "create", "--target", "staging"], ctx)).toBe(1);
    expect(errs.join("\n")).toContain("no pull request: 'main' is a protected branch: move the work to a new branch: git switch -c feature/<topic>");
    expect(sh(bare, ["rev-parse", "main"])).toBe(before);
    expect(f.calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("dpek pr create from staging, the default branch, with nothing to push: the release pull request still goes", async () => {
    const { dir } = repoOn("staging", undefined, "staging");
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["pr", "create", "--target", "main", "--dry-run", "--json"], ctx)).toBe(0);
    expect(errs.join("\n")).not.toContain("protected");
    expect(JSON.parse(lines.join(""))).toMatchObject({ dryRun: true, source: "staging", target: "main" });
  });

  it("dpek cherry-pick --direct to main without team.yaml: refused with the reason and the opt-out", async () => {
    const { dir, bare } = repoOn("feature/5-fix");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-q", "-m", "fix: a"]);
    const sha = sh(dir, ["rev-parse", "HEAD"]);
    sh(dir, ["push", "-q", "origin", "feature/5-fix"]);
    const before = sh(bare, ["rev-parse", "main"]);
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["cherry-pick", "--from", sha, "--to", "main", "--direct"], ctx)).toBe(1);
    const out = lines.join("\n");
    expect(out).toMatch(/main\s+refused\s+'main' is protected; use --pr \(without branches\.protected in team\.yaml main, master/);
    expect(out).toContain('dpek team set branches.protected "[]"');
    expect(sh(bare, ["rev-parse", "main"])).toBe(before);
  });
});

describe("following the refusal on main", () => {
  it("with a tracked file changed: the new branch takes the change, story start links it, the same command commits there", async () => {
    const { dir, bare } = makeNamedRepo(newParent(), "test-repo");
    write(dir, "README.md", "changed\n"); // tracked: dpek story start alone would keep main checked out
    const before = sh(bare, ["rev-parse", "main"]);
    const refused = await commitPush(dir);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("git switch -c feature/<topic> (your changes come along; for a story name it feature/<id>-<topic>, dpek story start --id <id> then links it), then run the same command again");

    sh(dir, ["switch", "-q", "-c", "feature/1234-zoek"]);
    const patches: { ops: any[]; contentType: string }[] = [];
    const { ctx, errs } = ctxFor(dir, fakeFetch(storyRoutes(1234, {}, patches)).fn);
    expect(await main(["story", "start", "--id", "1234"], ctx)).toBe(0);
    expect(errs).toEqual([]);
    const link = patches.flatMap((p) => p.ops).find((o) => o.path === "/relations/-");
    expect(decodeURIComponent(link.value.url)).toMatch(/GBfeature\/1234-zoek$/);
    expect(sh(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("feature/1234-zoek");

    const again = await commitPush(dir);
    expect(again.err).toBe("");
    expect(again.code).toBe(0);
    expect(sh(bare, ["show", "feature/1234-zoek:README.md"])).toBe("changed");
    expect(sh(bare, ["rev-parse", "main"])).toBe(before);
  });
});

describe("one rule, read the same everywhere", () => {
  it("the story checks add the integration branches to it; an opt-out lifts the writers' rule only", () => {
    const optOut = { branches: { protected: [] } };
    expect(isProtected(optOut, "main")).toBe(false);
    expect(isNeverStoryBranch(optOut, "main")).toBe(true);
    expect(isNeverStoryBranch({}, "release/1.3")).toBe(true);
    expect(isNeverStoryBranch({ branches: { protected: ["hotfix/*"] } }, "hotfix/9-x")).toBe(true);
    expect(isNeverStoryBranch({}, "feature/12-export")).toBe(false);
  });

  it("status ends a merge the way dpek commit would: on an opted-out main, dpek commit takes it", () => {
    const base = { branch: "main", story: null, pr: null, checks: "none" as const, openThreads: 0, dirty: true, unpushed: 0, prCompleted: false, operation: { op: "merge" as const } };
    expect(nextStep({ ...base, protectedBranch: true, commitRefused: false }).next).toContain("then dpek commit (it commits the merge)");
    expect(nextStep({ ...base, protectedBranch: true, commitRefused: true }).next).toContain("then git commit --no-edit");
  });

  it("browse push reads a protected value that is no list as none, not as its letters", () => {
    const team = { branches: { protected: "main" as unknown as string[] } };
    expect(browseProtects("m", team)).toBe(false);
    expect(browseProtects("main", team)).toBe(true);
    expect(browseProtects("release/1.3", { branches: { protected: ["release/*"] } })).toBe(true);
  });
});

describe("dpek commit --push with branches.protected in team.yaml", () => {
  it("an empty list: the team opted out, main takes the commit", async () => {
    const { dir, bare } = repoOn("main", "branches:\n  protected: []\n");
    const r = await commitPush(dir);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(sh(bare, ["rev-parse", "main"])).toBe(sh(dir, ["rev-parse", "HEAD"]));
  });

  it("its own list: only the branches it names are refused, and the line names the team's list", async () => {
    const onMain = repoOn("main", "branches:\n  protected: [release/*]\n");
    expect((await commitPush(onMain.dir)).code).toBe(0);
    expect(sh(onMain.bare, ["rev-parse", "main"])).toBe(sh(onMain.dir, ["rev-parse", "HEAD"]));

    const onRelease = repoOn("release/1.3", "branches:\n  protected: [release/*]\n");
    const before = sh(onRelease.bare, ["rev-parse", "release/1.3"]);
    const r = await commitPush(onRelease.dir);
    expect(r.code).toBe(1);
    expect(r.err).toContain("'release/1.3' is a protected branch");
    expect(r.err).toContain("team.yaml branches.protected names it");
    expect(sh(onRelease.bare, ["rev-parse", "release/1.3"])).toBe(before);
  });
});
