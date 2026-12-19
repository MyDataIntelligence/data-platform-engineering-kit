import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { resetNeverTouch } from "../src/lib/never-touch.js";
import { loadTeam, teamProblem } from "../src/lib/team.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

const FILE = ".agents/skills/_shared/references/team.yaml";
const TEAM = "branches:\n  protected: [main]\nfabric:\n  neverTouchWorkspaces: [orchestration-prd-test]\n";
// one character gone: the list is never closed
const BROKEN = TEAM.replace("[main]", "[main");

function setup() {
  const { dir, bare } = makeRepo();
  sh(dir, ["config", "user.name", "Test"]);
  sh(dir, ["config", "user.email", "test@example.invalid"]);
  write(dir, FILE, TEAM);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", "chore: team"]);
  sh(dir, ["push", "origin", "main"]);
  return { dir, bare };
}

const run = async (dir: string, argv: string[], env: NodeJS.ProcessEnv = {}) => {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([{ match: /.*/, respond: () => ({ body: { value: [] } }) }]).fn);
  ctx.env = { ...ctx.env, ...env };
  const code = await main(argv, ctx);
  return { code, out: lines.join("\n"), err: errs.join("\n") };
};

describe("a team.yaml that cannot be read never lifts the team's protection", () => {
  it("dpek commit stops, on the protected branch and on a feature branch, and names the file and the line; the repaired file commits", async () => {
    resetNeverTouch();
    const { dir, bare } = setup();
    const head = sh(dir, ["rev-parse", "HEAD"]);
    write(dir, FILE, BROKEN);
    write(dir, "src/a.py", "x = 1\n");
    const onMain = await run(dir, ["commit", "--subject", "straight to main", "--push"]);
    expect(onMain.code).toBe(1);
    expect(onMain.err).toMatch(/^dpek: not committed: \.agents\/skills\/_shared\/references\/team\.yaml cannot be read \(.*line 3.*\), so the team's protected branches and commit rules are unknown\. Repair the file \(dpek team validate names the lines\), then run the same command again$/);
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(head);
    expect(sh(bare, ["rev-parse", "main"])).toBe(head);

    sh(dir, ["checkout", "-q", "-b", "feature/77-export"]);
    const onFeature = await run(dir, ["commit", "--subject", "on a feature branch"]);
    expect(onFeature.code).toBe(1);
    expect(onFeature.err).toContain("team.yaml cannot be read");
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(head);

    // commit --pr makes no branch for a commit it will refuse
    sh(dir, ["checkout", "-q", "main"]);
    const asPr = await run(dir, ["commit", "--pr", "--subject", "a fix"]);
    expect(asPr.code).toBe(1);
    expect(asPr.err).toContain("team.yaml cannot be read");
    expect(sh(dir, ["branch", "--list", "feature/a-fix"])).toBe("");

    sh(dir, ["checkout", "-q", "feature/77-export"]);
    write(dir, FILE, TEAM);
    const repaired = await run(dir, ["commit", "--subject", "on a feature branch"]);
    expect(repaired.code).toBe(0);
    expect(sh(dir, ["log", "-1", "--format=%s"])).toBe("on a feature branch (AB#77)");
  });

  it("pr create and branch update stop too: the pull request's target and template, and the protected branches, are unknown", async () => {
    resetNeverTouch();
    const { dir, bare } = setup();
    sh(dir, ["checkout", "-q", "-b", "feature/77-export"]);
    write(dir, "src/a.py", "x = 1\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-qm", "feat: a"]);
    sh(dir, ["push", "-q", "origin", "feature/77-export"]);
    write(dir, FILE, BROKEN);
    const ado = fakeFetch([{ match: /.*/, respond: () => ({ body: { value: [] } }) }]);
    const pr = ctxFor(dir, ado.fn);
    expect(await main(["pr", "create"], pr.ctx)).toBe(1);
    expect(pr.errs.join("\n")).toMatch(/^dpek: no pull request made or changed: \.agents\/skills\/_shared\/references\/team\.yaml cannot be read \(.*line 3.*\), so the team's pull request targets and template are unknown\. Repair the file/);
    expect(ado.calls.filter((c) => c.method !== "GET")).toEqual([]);

    const head = sh(dir, ["rev-parse", "HEAD"]);
    const update = await run(dir, ["branch", "update", "--no-push"]);
    expect(update.code).toBe(1);
    expect(update.err).toMatch(/^dpek: not updated: .*team\.yaml cannot be read \(.*\), so the team's target branches and protected branches are unknown\./);
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(head);
    expect(sh(bare, ["rev-parse", "feature/77-export"])).toBe(head);
    resetNeverTouch();
  });

  it("the file's settings are unknown, not none: loadTeam keeps the reason; a missing or an empty file is no problem", () => {
    resetNeverTouch();
    const dir = tmp("dpek-team-unreadable-");
    expect(loadTeam(dir)).toEqual({});
    expect(teamProblem(dir)).toBeUndefined();
    write(dir, FILE, "");
    expect(loadTeam(dir)).toEqual({});
    expect(teamProblem(dir)).toBeUndefined();
    write(dir, FILE, BROKEN);
    expect(loadTeam(dir)).toEqual({});
    expect(teamProblem(dir)).toMatchObject({ file: FILE, message: expect.stringMatching(/line 3/) });
    // a merge conflict left in the file, and a file that is no mapping
    write(dir, FILE, `<<<<<<< HEAD\n${TEAM}=======\n${TEAM}>>>>>>> main\n`);
    loadTeam(dir);
    expect(teamProblem(dir)?.file).toBe(FILE);
    write(dir, FILE, "- just\n- a list\n");
    loadTeam(dir);
    expect(teamProblem(dir)?.message).toBe("not a mapping of settings");
    write(dir, FILE, TEAM);
    expect(loadTeam(dir).branches?.protected).toEqual(["main"]);
    expect(teamProblem(dir)).toBeUndefined();
    resetNeverTouch();
  });

  it("the never-touch list is unknown too: Fabric is refused before any call; doctor and team validate still name the problem", async () => {
    resetNeverTouch();
    const { dir } = setup();
    write(dir, FILE, BROKEN);
    const fabric = await run(dir, ["fabric", "items", "--workspace", "orchestration-prd-test"], { DPEK_FABRIC_TOKEN: "synthetic-token" });
    expect(fabric.code).toBe(1);
    expect(fabric.err).toMatch(/Refused: \.agents\/skills\/_shared\/references\/team\.yaml cannot be read \(.*\), so the Fabric workspaces dpek never touches \(fabric\.neverTouchWorkspaces\) are unknown\. Nothing was looked up or run\. Repair the file \(dpek team validate names the lines\), then run the same command again/);
    // a call that names no workspace (the workspace list) is refused too: the list would show the workspace it hides
    const list = fakeFetch([{ match: /.*/, respond: () => ({ body: { value: [{ id: "11111111-2222-3333-4444-555555555555", displayName: "orchestration-prd-test" }] } }) }]);
    const listed = ctxFor(dir, list.fn);
    listed.ctx.env = { ...listed.ctx.env, DPEK_FABRIC_TOKEN: "synthetic-token" };
    expect(await main(["fabric", "workspaces", "--json"], listed.ctx)).toBe(1);
    expect(listed.errs.join("\n")).toContain("so the Fabric workspaces dpek never touches (fabric.neverTouchWorkspaces) are unknown");
    expect(listed.lines.join("\n")).not.toContain("orchestration-prd-test");
    expect(list.calls).toEqual([]);

    const validate = await run(dir, ["team", "validate"]);
    expect(validate.out).toMatch(/team\.yaml:3:1 error: /);
    const doctor = await run(dir, ["doctor", "--offline", "--json"]);
    const check = (JSON.parse(doctor.out) as { checks: { name: string; status: string; detail: string }[] }).checks.find((c) => c.name === "team.yaml")!;
    expect(check).toMatchObject({ status: "FIX" });
    expect(check.detail).toContain("cannot be read");

    // repaired: the list holds again, by its own message
    write(dir, FILE, TEAM);
    const again = await run(dir, ["fabric", "items", "--workspace", "orchestration-prd-test"], { DPEK_FABRIC_TOKEN: "synthetic-token" });
    expect(again.err).toMatch(/is in team\.yaml fabric\.neverTouchWorkspaces/);
    resetNeverTouch();
  });
});
