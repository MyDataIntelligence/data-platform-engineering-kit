import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { targetHere } from "../src/lib/baseBranch.js";
import { changedFiles } from "../src/lib/changes.js";
import { teamFlow } from "../src/lib/learnMore.js";
import { rememberPrTarget } from "../src/lib/prTarget.js";
import { sonarCheck } from "../src/lib/sonar.js";
import type { SonarRunner } from "../src/lib/sonarCli.js";
import { loadTeam, TEAM_FILE } from "../src/lib/team.js";
import { listCleanup } from "../src/lib/worktreeCleanup.js";
import { ctxFor, fakeFetch, makeRepo, sh, write, type Route } from "./helpers.js";

/**
 * One repository, one target: every command that names, compares with or analyses against a target asks targetHere
 * (baseBranch.ts). The clone's folder ("work") is not the repository's name on origin (test-repo), team.yaml names two
 * repositories, and origin has main, staging and develop.
 */
function world(teamYaml: string) {
  const { dir } = makeRepo();
  write(dir, TEAM_FILE, teamYaml);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "team"]);
  sh(dir, ["push", "origin", "main"]);
  sh(dir, ["push", "origin", "main:refs/heads/develop"]);
  sh(dir, ["switch", "-q", "-c", "staging"]);
  write(dir, "staging.txt", "only on staging\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "staging work"]);
  sh(dir, ["push", "origin", "staging"]);
  sh(dir, ["switch", "-q", "main"]);
  sh(dir, ["branch", "-D", "staging"]);
  sh(dir, ["fetch", "origin"]);
  return dir;
}

function branchFrom(dir: string, branch: string, from: string) {
  sh(dir, ["switch", "-q", "-c", branch, from]);
  write(dir, `${branch.replace(/\W/g, "-")}.txt`, "work\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "feat: work"]);
}

async function run(cwd: string, argv: string[], routes: Route[] = []) {
  const { ctx, lines, errs } = ctxFor(cwd, fakeFetch(routes).fn);
  const code = await main(argv, ctx, commands);
  return { code, out: lines.join("\n"), err: errs.join("\n"), lines };
}

const NAMED = "repositories:\n  - name: other-repo\n    defaultTarget: develop\n  - name: test-repo\n    defaultTarget: main\n";

const sonarBase = async (dir: string): Promise<string> => {
  const calls: string[][] = [];
  const cli: SonarRunner = (args) => {
    calls.push(args);
    return { status: 0, stdout: '{ "secrets": { "issues": [] }, "agentic": null, "messages": [] }', stderr: "" };
  };
  await sonarCheck(ctxFor(dir, fakeFetch([]).fn).ctx, { cli });
  return calls[0][calls[0].indexOf("--base") + 1];
};

describe("targetHere: the one rule for the target of the branch checked out here", () => {
  it("the cases in order: flag, an open pull request, team.yaml by the name on origin, the branch point, staging on origin", () => {
    const dir = world(NAMED);
    branchFrom(dir, "feature/1-export", "origin/staging");
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    // team.yaml by the repository's name on origin, not by the folder or the first entry
    expect(targetHere(ctx, dir)).toMatchObject({ target: "main", how: "team.yaml" });
    expect(targetHere(ctx, dir, { flag: "develop" })).toEqual({ target: "develop", how: "flag" });
    // the open pull request goes where it goes
    rememberPrTarget(dir, "feature/1-export", "refs/heads/develop", 12);
    expect(targetHere(ctx, dir)).toEqual({ target: "develop", how: "pull request" });

    // no entry for this repository: the branch point (cut from develop), else staging on origin
    const plain = world("repositories:\n  - name: other-repo\n    defaultTarget: develop\n");
    branchFrom(plain, "feature/2-dev", "origin/develop");
    const p = ctxFor(plain, fakeFetch([]).fn).ctx;
    expect(targetHere(p, plain)).toMatchObject({ target: "develop", how: "branch point" });
    expect(targetHere(p, plain, { branch: "" })).toMatchObject({ target: "staging", how: "staging" });
    // a branches.targets rule for the branch name
    expect(targetHere(p, plain, { branch: "hotfix/9-x", team: { branches: { targets: { "hotfix/*": "main" } } } })).toMatchObject({ target: "main", how: "team.yaml" });
  });

  it("pr create, test changed, goal, resume, sonar check, robot/fabric changes, the team flow and both cleanups name the same target", async () => {
    const dir = world(NAMED);
    branchFrom(dir, "feature/1-export", "origin/staging");
    sh(dir, ["worktree", "add", "-q", "-b", "feature/3-wt", join(dir, "..", "wt-3"), "origin/staging"]);
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const team = loadTeam(dir);
    const story = [{ match: /_apis\/wit\/workitems\/1\?/, respond: () => ({ body: { fields: { "System.Title": "Export" }, relations: [] } }) }];
    expect(JSON.parse((await run(dir, ["pr", "create", "--dry-run", "--json"], story)).lines[0]).target).toBe("main");
    expect((await run(dir, ["test", "changed"])).out).toContain("changed vs main");
    expect(JSON.parse((await run(dir, ["goal", "suggest", "--json"])).lines[0]).target).toBe("main");
    expect((await run(dir, ["resume"])).out).toMatch(/feature\/1-export[^\n]* · target: main$/m);
    expect(await sonarBase(dir)).toBe("origin/main");
    expect(changedFiles(dir, team, { env: ctx.env }).target).toBe("main");
    expect(teamFlow(ctx).steps.find((s) => s.name === "Pull request")?.detail).toContain("into main");
    const { branches } = JSON.parse((await run(dir, ["branch", "cleanup", "--dry-run", "--offline", "--json"])).lines[0]) as { branches: { branch: string; target: string }[] };
    expect(branches.find((r) => r.branch === "feature/3-wt")?.target).toBe("main");
    const wt = await listCleanup(ctx, { offline: true, sizes: false });
    expect(wt.find((r) => r.branch === "feature/3-wt")?.target).toBe("main");
  });

  it("--branch of a branch that is not checked out: its PR or the rule, never a branch point measured from HEAD", () => {
    const { dir } = makeRepo();
    write(dir, TEAM_FILE, "branches:\n  protected: [main, develop]\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "team"]);
    sh(dir, ["push", "origin", "main", "main:refs/heads/develop"]);
    write(dir, "main-only.txt", "main moved on\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "main only"]);
    sh(dir, ["push", "origin", "main"]);
    sh(dir, ["fetch", "origin"]);
    branchFrom(dir, "feature/9-main", "origin/main");
    branchFrom(dir, "feature/2-dev", "origin/develop");
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    const team = loadTeam(dir);
    // HEAD (feature/2-dev) was cut from develop; feature/9-main was not
    expect(targetHere(ctx, dir)).toMatchObject({ target: "develop", how: "branch point" });
    const c = changedFiles(dir, team, { branch: "feature/9-main", env: ctx.env });
    expect(c.target).toBe("main");
    expect(c.files).toEqual(["feature-9-main.txt"]);
    rememberPrTarget(dir, "feature/9-main", "refs/heads/develop", 13);
    expect(targetHere(ctx, dir, { branch: "feature/9-main" })).toEqual({ target: "develop", how: "pull request" });
  });

  it("a branches.targets rule reaches sonar check: hotfix/* to main while origin has staging", async () => {
    const dir = world("branches:\n  targets:\n    \"hotfix/*\": main\n");
    branchFrom(dir, "hotfix/9-x", "origin/staging");
    expect(await sonarBase(dir)).toBe("origin/main");
  });
});

describe("no second chain for the target", () => {
  it("no command reads the first repository's defaultTarget, or looks up team.yaml by the folder's name", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
    const files = (function walk(d: string): string[] {
      return readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : n.endsWith(".ts") ? [join(d, n)] : []));
    })(src);
    const allowed = ["lib/team.ts", "lib/target.ts", "lib/team-detect.ts", "lib/team-guide.ts"];
    const bad: string[] = [];
    for (const f of files) {
      const rel = relative(src, f).replace(/\\/g, "/");
      if (allowed.includes(rel)) continue;
      readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        // a team.yaml key in a text ("repositories[0].defaultTarget") is not a read
        const l = line.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '""');
        if (/\[0\]\??\.defaultTarget/.test(l) || /\b(defaultTargetFor|teamTargetFor|targetFor|targetOfBranch)\([^;]*\bbasename\(/.test(l) || /\btargetOf\(\w+\)\.target\b/.test(l)) bad.push(`${rel}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
