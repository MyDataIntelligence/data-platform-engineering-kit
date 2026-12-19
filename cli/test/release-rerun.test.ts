import { chmodSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, tmp, write } from "./helpers.js";

// release run with the same plan again is the repair: a target that is done stays done, a missing PR is made

const commit = (dir: string, file: string, text: string, msg: string) => {
  write(dir, file, text);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", msg]);
  return sh(dir, ["rev-parse", "HEAD"]);
};

/** acc takes the fix cleanly; prod changed the same line (conflict) unless `clean`. */
function setup(clean = false) {
  const { dir, bare } = makeRepo();
  commit(dir, "app.txt", "1\n2\n3\n", "chore: base");
  sh(dir, ["push", "-q", "origin", "main"]);
  sh(dir, ["push", "-q", "origin", "main:refs/heads/acc"]);
  if (clean) sh(dir, ["push", "-q", "origin", "main:refs/heads/prod"]);
  else {
    sh(dir, ["switch", "-q", "-c", "p", "main"]);
    commit(dir, "app.txt", "1\nprod\n3\n", "prod edit");
    sh(dir, ["push", "-q", "origin", "p:refs/heads/prod"]);
    sh(dir, ["switch", "-q", "main"]);
    sh(dir, ["branch", "-D", "p"]);
  }
  const fix = commit(dir, "app.txt", "1\ntwo\n3\n", "fix: line two");
  sh(dir, ["push", "-q", "origin", "main"]);
  const plan = join(tmp(), "plan.yaml");
  write(join(plan, ".."), "plan.yaml", `version: 1\nrepo: test-repo\nname: release/t1\ntargets: [acc, prod]\nitems:\n  - {pr: 41, title: "fix: line two", commit: ${fix}}\n`);
  return { dir, bare, fix, plan };
}

function prWorld(failPosts = 0) {
  const prs: { pullRequestId: number; sourceRefName: string; targetRefName: string; status: string; lastMergeSourceCommit?: { commitId: string } }[] = [];
  let fail = failPosts;
  const f = fakeFetch([
    {
      match: /\/pullrequests\?/,
      respond: (c) => {
        const q = new URL(c.url).searchParams;
        const status = q.get("searchCriteria.status") ?? "active";
        return { body: { value: prs.filter((p) => p.sourceRefName === q.get("searchCriteria.sourceRefName") && (!q.get("searchCriteria.targetRefName") || p.targetRefName === q.get("searchCriteria.targetRefName")) && (status === "all" || p.status === status)) } };
      },
    },
    {
      method: "POST",
      match: /\/pullrequests\?/,
      respond: (c) => {
        if (fail-- > 0) return { status: 503, body: { message: "Service Unavailable" } };
        const pr = { pullRequestId: 100 + prs.length, sourceRefName: c.body.sourceRefName, targetRefName: c.body.targetRefName, status: "active" };
        prs.push(pr);
        return { body: pr };
      },
    },
  ]);
  /** The pull request completed with the branch at `tip` (merged; the release branch is kept). */
  const complete = (id: number, tip: string) => Object.assign(prs.find((p) => p.pullRequestId === id)!, { status: "completed", lastMergeSourceCommit: { commitId: tip } });
  return { ...f, prs, complete };
}

describe("release run again", () => {
  it("a target that is done keeps its branch and PR, --json exits 1 on a conflict, a conflict resolved by hand gets its PR", async () => {
    const { dir, plan, fix } = setup();
    const w = prWorld();
    const one = ctxFor(dir, w.fn);
    expect(await main(["release", "run", "--plan-file", plan, "--json"], one.ctx, commands)).toBe(1);
    const j = JSON.parse(one.lines[0]);
    expect(j.ok).toBe(false);
    expect(j.steps.join("\n")).toContain("acc: PR !100 created");
    expect(j.steps.join("\n")).toContain("git switch -c release/t1-to-prod origin/prod");
    expect(sh(dir, ["branch", "--list"]).trim()).toBe("* main");

    const two = ctxFor(dir, w.fn);
    expect(await main(["release", "run", "--plan-file", plan], two.ctx, commands)).toBe(1);
    const out = two.errs.join("\n");
    expect(out).toContain("acc: branch 'release/t1' already pushed, reused");
    expect(out).toContain("acc: PR !100 already open");
    expect(out).not.toMatch(/acc: FAILED|choose another --name/);
    expect(w.prs).toHaveLength(1);

    // prod resolved by hand with the commands the step gave
    sh(dir, ["switch", "-q", "-c", "release/t1-to-prod", "origin/prod"]);
    expect(() => sh(dir, ["cherry-pick", "-x", fix])).toThrow();
    write(dir, "app.txt", "1\ntwo (prod)\n3\n");
    sh(dir, ["add", "."]);
    sh(dir, ["-c", "core.editor=true", "cherry-pick", "--continue"]);
    sh(dir, ["push", "-q", "-u", "origin", "release/t1-to-prod"]);
    sh(dir, ["switch", "-q", "main"]);
    const three = ctxFor(dir, w.fn);
    expect(await main(["release", "run", "--plan-file", plan], three.ctx, commands)).toBe(0);
    expect(three.lines.join("\n")).toContain("prod: branch 'release/t1-to-prod' already pushed, reused");
    expect(three.lines.join("\n")).toContain("prod: PR !101 created");
    expect(w.prs.map((p) => p.targetRefName)).toEqual(["refs/heads/acc", "refs/heads/prod"]);
  });

  it("a pull request call that fails is said for that target, the next target goes on, and the rerun makes the PR", async () => {
    const { dir, bare, plan } = setup(true);
    const w = prWorld(1);
    const one = ctxFor(dir, w.fn);
    expect(await main(["release", "run", "--plan-file", plan], one.ctx, commands)).toBe(1);
    const out = one.errs.join("\n");
    expect(out).toContain("acc: branch 'release/t1' pushed");
    expect(out).toMatch(/acc: branch 'release\/t1' pushed, pull request not made: .*503.*; rerun the same plan/);
    expect(out).toContain("prod: PR !100 created");
    expect(sh(bare, ["branch", "--list"])).toContain("release/t1");
    const two = ctxFor(dir, w.fn);
    expect(await main(["release", "run", "--plan-file", plan], two.ctx, commands)).toBe(0);
    const again = two.lines.join("\n");
    expect(again).toContain("acc: PR !101 created");
    expect(again).toContain("prod: PR !100 already open");
    expect(w.prs).toHaveLength(2);
  });

  it("the same plan after a merge with a merge commit has nothing to do; a new plan with that branch name is refused", async () => {
    const { dir, bare, fix } = setup(true);
    const w = prWorld();
    const first = planOf("release/t1", [{ pr: 41, title: "fix: line two", commit: fix }]);
    expect(await main(["release", "run", "--plan-file", first], ctxFor(dir, w.fn).ctx, commands)).toBe(0);
    w.complete(100, sh(bare, ["rev-parse", "release/t1"]));
    onAcc(dir, "Merged PR 100", { merge: "origin/release/t1" });
    const again = ctxFor(dir, w.fn);
    expect(await main(["release", "run", "--plan-file", first], again.ctx, commands)).toBe(0);
    expect(again.lines.join("\n")).toContain("acc: nothing to release, everything is already in acc");
    // a second release the same day under the same (default) name
    const b = commit(dir, "b.txt", "b\n", "fix: b");
    sh(dir, ["push", "-q", "origin", "main"]);
    const second = ctxFor(dir, w.fn);
    expect(await main(["release", "run", "--plan-file", planOf("release/t1", [{ pr: 42, title: "fix: b", commit: b }])], second.ctx, commands)).toBe(1);
    expect(second.errs.join("\n")).toContain("acc: FAILED, branch 'release/t1' exists on origin already (merged into acc) without !42; choose another --name");
    expect(w.prs).toHaveLength(1);
  });

  it("a release branch on origin without an item of the plan is refused, and so is one merged by squash before", async () => {
    const { dir, bare, fix } = setup(true);
    const w = prWorld();
    const first = planOf("release/t1", [{ pr: 41, title: "fix: line two", commit: fix }]);
    expect(await main(["release", "run", "--plan-file", first], ctxFor(dir, w.fn).ctx, commands)).toBe(0);
    const b = commit(dir, "b.txt", "b\n", "fix: b");
    sh(dir, ["push", "-q", "origin", "main"]);
    const more = ctxFor(dir, w.fn);
    expect(await main(["release", "run", "--plan-file", planOf("release/t1", [{ pr: 41, title: "fix: line two", commit: fix }, { pr: 42, title: "fix: b", commit: b }])], more.ctx, commands)).toBe(1);
    expect(more.errs.join("\n")).toContain("acc: FAILED, branch 'release/t1' is on origin without !42; add them to it (git cherry-pick -x) and rerun the same plan, or choose another --name");
    // completed by squash, then acc changed the same line again: the first plan once more makes no second PR
    const tip = sh(bare, ["rev-parse", "release/t1"]);
    w.complete(100, tip);
    onAcc(dir, "Merged PR 100 (squash)", { text: "1\ntwo\n3\n" });
    onAcc(dir, "line two again", { text: "1\nTWO\n3\n" });
    const squashed = ctxFor(dir, w.fn);
    expect(await main(["release", "run", "--plan-file", first], squashed.ctx, commands)).toBe(1);
    expect(squashed.errs.join("\n")).toContain("acc: FAILED, branch 'release/t1' on origin was merged in PR !100 already (squash or rebase)");
    expect(sh(bare, ["rev-parse", "release/t1"])).toBe(tip);
    expect(w.prs).toHaveLength(1);
  });

  it("a refused push names git's own cause and makes no PR", async () => {
    const { dir, bare, fix } = setup(true);
    // the remote refuses every push with a hook; git ends its output with "error: failed to push some refs"
    write(bare, "hooks/pre-receive", "#!/bin/sh\necho checks did not pass >&2\nexit 1\n");
    chmodSync(join(bare, "hooks", "pre-receive"), 0o755);
    const w = prWorld();
    const r = ctxFor(dir, w.fn);
    expect(await main(["release", "run", "--plan-file", planOf("release/t1", [{ pr: 41, title: "fix: line two", commit: fix }])], r.ctx, commands)).toBe(1);
    expect(r.errs.join("\n")).toMatch(/acc: FAILED, push of 'release\/t1' failed: ! \[remote rejected\] .*pre-receive hook declined/);
    expect(w.prs).toHaveLength(0);
  });
});

/** A plan for the one target acc. */
function planOf(name: string, items: { pr: number; title: string; commit: string }[]): string {
  const file = join(tmp(), "plan.yaml");
  write(join(file, ".."), "plan.yaml", `version: 1\nrepo: test-repo\nname: ${name}\ntargets: [acc]\nitems:\n${items.map((i) => `  - {pr: ${i.pr}, title: "${i.title}", commit: ${i.commit}}`).join("\n")}\n`);
  return file;
}

/** A commit on top of origin/acc: new text for app.txt, or a merge (--no-ff) of `merge`. */
function onAcc(dir: string, msg: string, o: { text?: string; merge?: string }) {
  sh(dir, ["fetch", "-q", "origin"]);
  sh(dir, ["switch", "-q", "-c", "a", "origin/acc"]);
  if (o.merge) sh(dir, ["merge", "-q", "--no-ff", o.merge, "-m", msg]);
  else commit(dir, "app.txt", o.text!, msg);
  sh(dir, ["push", "-q", "origin", "a:refs/heads/acc"]);
  sh(dir, ["switch", "-q", "main"]);
  sh(dir, ["branch", "-D", "a"]);
}
