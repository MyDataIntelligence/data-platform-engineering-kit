import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { nextStep, type StepInput } from "../src/lib/status.js";
import { registerAtLogon, removeAtLogon, startMine } from "../src/lib/watchMine.js";
import { ctxFor, fakeFetch, makeRepo, sh, write, type Route } from "./helpers.js";

const base: StepInput = {
  branch: "feature/7-x",
  story: { id: 7, title: "X", state: "Active" },
  pr: null,
  checks: "none",
  openThreads: 0,
  dirty: false,
  unpushed: 0,
  protectedBranch: false,
  prCompleted: false,
};
const withPr = { pr: { id: 5, draft: false } };

it("separates the resume sections without changing JSON or the unformatted agent context", async () => {
  const { dir } = makeRepo();
  const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
  const show = async (json = false) => {
    lines.length = 0;
    expect(await main(["status", "--resume", ...(json ? ["--json"] : [])], ctx)).toBe(0);
    return lines.join("\n");
  };
  const before = await show(true);
  const plain = await show();
  expect(await main(["prefs", "add", "Reply in Dutch. Use a numbered list.", "--for", "status"], ctx)).toBe(0);
  const after = await show();
  expect(after.split("\n").map((l) => l.split(":")[0])).toEqual(["1. Vorige keer", "2. Plan gedaan", "3. Volgende stap", "4. Branch"]);
  expect(await show(true)).toBe(before);
  ctx.poll = true;
  expect(await show()).toBe(plain);
});

describe("nextStep follows the story-run flow", () => {
  it.each<[string, Partial<StepInput>, RegExp]>([
    ["no story", { story: null }, /no story id in the branch name/],
    ["protected branch", { protectedBranch: true }, /no feature branch/],
    ["dirty tree", { dirty: true }, /commit the open changes/],
    ["unpushed, no PR", { unpushed: 2 }, /create the PR/],
    // the last push was refused because origin moved on: pushing again alone is refused again; the way out is the journal's own
    ["origin moved", { ...withPr, unpushed: 1, pushWayOut: 'dpek branch update, then dpek commit --type fix --subject "x" --pr' }, /^the last push was refused \(origin's branch and this checkout had gone apart\): dpek branch update, then dpek commit --type fix --subject "x" --pr$/],
    ["no PR", {}, /implement the story/],
    ["running", { ...withPr, checks: "running" }, /wait for the pipeline/],
    ["red", { ...withPr, checks: "red" }, /fix the failing pipeline/],
    ["threads", { ...withPr, checks: "green", openThreads: 2 }, /^2 open review thread.*Report only unless asked to address feedback\.$/],
    ["green", { ...withPr, checks: "green" }, /green and no open threads/],
    ["completed", { prCompleted: true }, /story-finish/],
  ])("%s", (_n, over, re) => {
    expect(nextStep({ ...base, ...over }).next).toMatch(re);
  });

  it("open changes and unpushed commits go through dpek commit (Ruff, the guideline and secret checks, the story id), never the agent's own git", () => {
    const dirty = nextStep({ ...base, dirty: true }).next;
    expect(dirty).toBe('commit the open changes: dpek commit --type <type> --subject "..." (add --push to publish), then continue (implement)');
    const unpushed = nextStep({ ...base, ...withPr, unpushed: 1 }).next;
    expect(unpushed).toBe("push the new commits: dpek commit --push (with nothing new to commit it only pushes), then watch the pipeline (dpek pipeline follow)");
    for (const next of [dirty, unpushed]) expect(next).not.toMatch(/your own git|git push/);
  });
});

describe("dpek status", () => {
  it("summarises story, PR, pipeline and open threads for a resumed session", async () => {
    const { dir } = makeRepo();
    sh(dir, ["checkout", "-b", "feature/7-csv"]);
    const merge = "a".repeat(40);
    const pr = { pullRequestId: 5, title: "7 CSV", status: "active", isDraft: false, sourceRefName: "refs/heads/feature/7-csv", targetRefName: "refs/heads/main",
      lastMergeCommit: { commitId: merge }, lastMergeSourceCommit: { commitId: "b".repeat(40) }, repository: { project: { id: "project" } } };
    const routes: Route[] = [
      { match: /\/refs\?/, respond: () => ({ body: { value: [{ name: pr.sourceRefName, objectId: pr.lastMergeSourceCommit.commitId }] } }) },
      { match: /policy\/evaluations/, respond: () => ({ body: { value: [] } }) },
      { match: /_apis\/wit\/workitems\/7\?/, respond: () => ({ body: { id: 7, fields: { "System.Title": "CSV export", "System.State": "Active", "System.WorkItemType": "User Story" } } }) },
      { match: /pullrequests\?.*searchCriteria/, respond: () => ({ body: { value: [pr] } }) },
      { match: /pullrequests\/5\/threads/, respond: () => ({ body: { value: [{ id: 1, status: "active", comments: [{ id: 1, author: { displayName: "Anna" }, content: "why?" }] }] } }) },
      { match: /pullrequests\/5\?/, respond: () => ({ body: pr }) },
      { match: /build\/builds\?/, respond: () => ({ body: { value: [{ id: 9, sourceVersion: merge, status: "completed", result: "succeeded", definition: { id: 1, name: "ci" } }] } }) },
    ];
    const { ctx, lines, errs } = ctxFor(dir, fakeFetch(routes).fn);
    expect(await main(["status"], ctx)).toBe(0);
    expect(errs).toEqual([]);
    const out = lines.join("\n");
    expect(out).toContain("Story: 7 CSV export [Active]");
    expect(out).toContain("PR: !5 7 CSV [active]");
    expect(out).toContain("Pipeline: ci succeeded");
    expect(out).toContain("Open threads: 1");
    expect(out).toContain("Next step: 1 open review thread(s) (dpek comments get). Report only unless asked to address feedback.");

    write(dir, "wip.txt", "x");
    lines.length = 0;
    await main(["status", "--json"], ctx);
    const j = JSON.parse(lines[0]);
    expect(j).toMatchObject({ branch: "feature/7-csv", checks: "green", openThreads: 1, dirty: true });
    expect(j.next).toMatch(/commit the open changes/);
  });

  it("says when watch --mine is set to start at logon but does not run, and nothing once it runs or the entry is removed", async () => {
    const { dir } = makeRepo();
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    const reg = () => ({ status: 0 });
    registerAtLogon(ctx, "2m", "win32", "node", "cli.js", reg);
    const line = "Watch: watch --mine is set to start at logon but does not run now: start it with dpek watch --mine --notify (or remove the entry: dpek watch --remove-at-logon)";
    await main(["status"], ctx);
    expect(lines.join("\n").split("\n")).toContain(line);
    startMine(ctx, {}, () => process.pid, () => true);
    lines.length = 0;
    await main(["status"], ctx);
    expect(lines.join("\n")).not.toContain("Watch:");
    removeAtLogon("win32", reg, ctx.env);
    rmSync(join(dir, ".git", "dpek", "watches"), { recursive: true, force: true });
    lines.length = 0;
    await main(["status"], ctx);
    expect(lines.join("\n")).not.toContain("Watch:");
  });

  it("in another clone it names the clone the logon entry starts the watch in (started here it may watch another project)", async () => {
    const one = makeRepo().dir;
    const c1 = ctxFor(one, fakeFetch([]).fn).ctx;
    registerAtLogon(c1, "2m", "win32", "node", "cli.js", () => ({ status: 0 }));
    const two = ctxFor(makeRepo().dir, fakeFetch([]).fn);
    await main(["status"], { ...two.ctx, env: c1.env });
    const line = two.lines.join("\n").split("\n").find((l) => l.startsWith("Watch:"));
    expect(line).toMatch(/^Watch: watch --mine is set to start at logon but does not run now: start it in \S.* with dpek watch --mine --notify \(or remove the entry: dpek watch --remove-at-logon\)$/);
  });

  it("still answers when Azure DevOps is unreachable", async () => {
    const { dir } = makeRepo();
    sh(dir, ["checkout", "-b", "feature/7-csv"]);
    const { ctx, lines } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["status"], ctx)).toBe(0);
    expect(lines.join("\n")).toContain("could not read story");
    expect(lines.join("\n")).toContain("Next step:");
  });
});
