import { describe, expect, it } from "vitest";
import { commands, main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write, type Route } from "./helpers.js";

// running the same command again is the repair: a branch an earlier run pushed is reused, a missing pull request is made

const commit = (dir: string, file: string, text: string, msg: string) => {
  write(dir, file, text);
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-m", msg]);
  return sh(dir, ["rev-parse", "HEAD"]);
};

/** main has a fix; release/1.2 takes it cleanly, release/1.3 changed the same line (conflict). */
function scenario() {
  const { dir, bare } = makeRepo();
  for (const b of ["release/1.2", "release/1.3"]) sh(dir, ["push", "origin", `main:refs/heads/${b}`]);
  sh(dir, ["checkout", "-q", "-b", "tmp", "main"]);
  commit(dir, "README.md", "release change\n", "release edit");
  sh(dir, ["push", "origin", "tmp:refs/heads/release/1.3", "--force"]);
  sh(dir, ["checkout", "-q", "main"]);
  sh(dir, ["branch", "-D", "tmp"]);
  const sha = commit(dir, "README.md", "main change\n", "fix: main change");
  sh(dir, ["push", "origin", "main"]);
  return { dir, bare, sha };
}

/** Pull requests that stay between runs: a search finds what an earlier POST made; `failPosts` POSTs fail first. */
function prWorld(failPosts = 0, extra: Route[] = []) {
  const prs: { pullRequestId: number; sourceRefName: string; targetRefName: string; title: string; status: string; lastMergeSourceCommit?: { commitId: string } }[] = [];
  let fail = failPosts;
  const f = fakeFetch([
    ...extra,
    {
      match: /\/pullrequests\?/,
      respond: (c) => {
        const q = new URL(c.url).searchParams;
        const src = q.get("searchCriteria.sourceRefName");
        const tgt = q.get("searchCriteria.targetRefName");
        const status = q.get("searchCriteria.status") ?? "active";
        return { body: { value: prs.filter((p) => (!src || p.sourceRefName === src) && (!tgt || p.targetRefName === tgt) && (status === "all" || p.status === status)) } };
      },
    },
    {
      method: "POST",
      match: /\/pullrequests\?/,
      respond: (c) => {
        if (fail > 0) {
          fail--;
          return { status: 503, body: { message: "Service Unavailable" } };
        }
        const pr = { pullRequestId: 200 + prs.length, sourceRefName: c.body.sourceRefName, targetRefName: c.body.targetRefName, title: c.body.title, status: "active" };
        prs.push(pr);
        return { body: pr };
      },
    },
  ]);
  /** The pull request completed with the branch at `tip` (merged; the source branch is kept). */
  const complete = (id: number, tip: string) => Object.assign(prs.find((p) => p.pullRequestId === id)!, { status: "completed", lastMergeSourceCommit: { commitId: tip } });
  return { ...f, prs, complete };
}

/** app.txt of three lines on main and release/1.2; main then fixes line 2. */
function threeLines() {
  const { dir, bare } = makeRepo();
  commit(dir, "app.txt", "1\n2\n3\n", "chore: base");
  sh(dir, ["push", "-q", "origin", "main"]);
  sh(dir, ["push", "-q", "origin", "main:refs/heads/release/1.2"]);
  const sha = commit(dir, "app.txt", "1\ntwo\n3\n", "fix: line two");
  sh(dir, ["push", "-q", "origin", "main"]);
  return { dir, bare, sha };
}

/** A commit on top of origin/release/1.2: new text for app.txt, or a merge (--no-ff) of `merge`. */
function onRelease(dir: string, msg: string, o: { text?: string; merge?: string }) {
  sh(dir, ["fetch", "-q", "origin"]);
  sh(dir, ["switch", "-q", "-c", "rel", "origin/release/1.2"]);
  if (o.merge) sh(dir, ["merge", "-q", "--no-ff", o.merge, "-m", msg]);
  else commit(dir, "app.txt", o.text!, msg);
  sh(dir, ["push", "-q", "origin", "rel:refs/heads/release/1.2"]);
  sh(dir, ["switch", "-q", "main"]);
  sh(dir, ["branch", "-D", "rel"]);
}

/** PR !42 (open) from feature/42-x into main, which fixes line 2 of app.txt; cherry-picked with --from 42. */
function openPrSource() {
  const { dir, bare } = makeRepo();
  commit(dir, "app.txt", "1\n2\n3\n", "chore: base");
  sh(dir, ["push", "-q", "origin", "main"]);
  sh(dir, ["push", "-q", "origin", "main:refs/heads/release/1.2"]);
  sh(dir, ["switch", "-q", "-c", "feature/42-x"]);
  commit(dir, "app.txt", "1\ntwo\n3\n", "fix: line two");
  sh(dir, ["push", "-q", "origin", "feature/42-x"]);
  sh(dir, ["switch", "-q", "main"]);
  const pr42: Route = { match: /\/pullrequests\/42\?/, respond: () => ({ body: { pullRequestId: 42, status: "active", sourceRefName: "refs/heads/feature/42-x", targetRefName: "refs/heads/main" } }) };
  /** A second commit on the PR's branch, after the first cherry-pick. */
  const more = () => {
    sh(dir, ["switch", "-q", "feature/42-x"]);
    commit(dir, "app.txt", "1\ntwo\nthree\n", "fix: line three");
    sh(dir, ["push", "-q", "origin", "feature/42-x"]);
    sh(dir, ["switch", "-q", "main"]);
  };
  return { dir, bare, pr42, more, branch: "feature/pr42-to-release-1.2" };
}

const remoteHas = (bare: string, ref: string) => sh(bare, ["branch", "--list", ref]) !== "";

describe("cherry-pick run again", () => {
  it("reuses the branch an earlier run pushed and its pull request; no local branch is left behind", async () => {
    const { dir, bare, sha } = scenario();
    const w = prWorld();
    const one = ctxFor(dir, w.fn);
    expect(await main(["cherry-pick", "--from", sha, "--to", "release/1.2", "--to", "release/1.3"], one.ctx, commands)).toBe(1);
    expect(one.lines.join("\n")).toMatch(/release\/1\.2\s+ok.*PR !200/);
    expect(one.lines.join("\n")).toMatch(/release\/1\.3\s+conflict/);
    // the conflict line names the branch the rerun looks for and how to make it
    const branch13 = `feature/${sha.slice(0, 7)}-to-release-1.3`;
    expect(one.lines.join("\n")).toContain(`git switch -c ${branch13} origin/release/1.3`);
    expect(sh(dir, ["branch", "--list"]).split("\n").map((l) => l.replace(/^[*+]?\s+/, ""))).toEqual(["main"]);

    const two = ctxFor(dir, w.fn);
    expect(await main(["cherry-pick", "--from", sha, "--to", "release/1.2", "--to", "release/1.3"], two.ctx, commands)).toBe(1);
    const out = two.lines.join("\n");
    expect(out).toMatch(/release\/1\.2\s+ok\s+.*already on origin.*PR !200/);
    expect(out).not.toMatch(/already exists|rejected/);
    expect(w.prs).toHaveLength(1);

    // the conflict resolved by hand on the named branch and pushed: the rerun makes its pull request
    sh(dir, ["switch", "-q", "-c", branch13, "origin/release/1.3"]);
    write(dir, "README.md", "resolved\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "fix: main change (resolved)"]);
    sh(dir, ["push", "-q", "origin", branch13]);
    sh(dir, ["switch", "-q", "main"]);
    const three = ctxFor(dir, w.fn);
    expect(await main(["cherry-pick", "--from", sha, "--to", "release/1.2", "--to", "release/1.3"], three.ctx, commands)).toBe(0);
    expect(three.lines.join("\n")).toMatch(/release\/1\.3\s+ok\s+.*already on origin.*PR !201/);
    expect(w.prs.map((p) => p.sourceRefName)).toEqual([`refs/heads/feature/${sha.slice(0, 7)}-to-release-1.2`, `refs/heads/${branch13}`]);
    expect(remoteHas(bare, branch13)).toBe(true);
  });

  it("a pull request call that fails after the push says the branch is pushed, and the rerun makes the pull request", async () => {
    const { dir, sha } = scenario();
    const w = prWorld(1);
    const one = ctxFor(dir, w.fn);
    expect(await main(["cherry-pick", "--from", sha, "--to", "release/1.2"], one.ctx, commands)).toBe(1);
    expect(one.lines.join("\n")).toMatch(/release\/1\.2\s+failed\s+branch feature\/\S+-to-release-1\.2 pushed, pull request not made: .*503.*; rerun/);
    const two = ctxFor(dir, w.fn);
    expect(await main(["cherry-pick", "--from", sha, "--to", "release/1.2"], two.ctx, commands)).toBe(0);
    expect(two.lines.join("\n")).toMatch(/release\/1\.2\s+ok\s+.*already on origin.*PR !200/);
    expect(w.prs).toHaveLength(1);
  });

  it("a branch whose changes the target has already is said as already applied, not picked or pushed again", async () => {
    const { dir, bare, sha } = scenario();
    const w = prWorld();
    expect(await main(["cherry-pick", "--from", sha, "--to", "release/1.2", "--no-pr"], ctxFor(dir, w.fn).ctx, commands)).toBe(0);
    const branch = `feature/${sha.slice(0, 7)}-to-release-1.2`;
    // merged by squash: the target holds the change, the branch is still there
    sh(dir, ["fetch", "-q", "origin"]);
    sh(dir, ["switch", "-q", "-c", "rel", "origin/release/1.2"]);
    write(dir, "README.md", "main change\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-m", "squash"]);
    sh(dir, ["push", "-q", "origin", "rel:refs/heads/release/1.2"]);
    sh(dir, ["switch", "-q", "main"]);
    const before = sh(bare, ["rev-parse", branch]);
    const two = ctxFor(dir, w.fn);
    expect(await main(["cherry-pick", "--from", sha, "--to", "release/1.2"], two.ctx, commands)).toBe(0);
    expect(two.lines.join("\n")).toMatch(/release\/1\.2\s+already-applied/);
    expect(sh(bare, ["rev-parse", branch])).toBe(before);
    expect(w.prs).toHaveLength(0);
  });

  it("after a squash merge and a later change of the target's file, the rerun is already-applied: no second PR from the merged branch", async () => {
    const { dir, bare, sha } = threeLines();
    const w = prWorld();
    const args = ["cherry-pick", "--from", sha, "--to", "release/1.2"];
    expect(await main(args, ctxFor(dir, w.fn).ctx, commands)).toBe(0);
    const branch = `feature/${sha.slice(0, 7)}-to-release-1.2`;
    w.complete(200, sh(bare, ["rev-parse", branch]));
    onRelease(dir, "Merged PR 200: line two (squash)", { text: "1\ntwo\n3\n" });
    onRelease(dir, "later change", { text: "1\ntwo\n3\n4\n" });
    const two = ctxFor(dir, w.fn);
    expect(await main(args, two.ctx, commands)).toBe(0);
    expect(two.lines.join("\n")).toMatch(/release\/1\.2\s+already-applied\s+target already contains these changes/);
    expect(w.prs).toHaveLength(1);
  });

  it("a squash-merged branch whose target changed the same line since is refused with its PR, nothing pushed", async () => {
    const { dir, bare, sha } = threeLines();
    const w = prWorld();
    const args = ["cherry-pick", "--from", sha, "--to", "release/1.2"];
    expect(await main(args, ctxFor(dir, w.fn).ctx, commands)).toBe(0);
    const branch = `feature/${sha.slice(0, 7)}-to-release-1.2`;
    const tip = sh(bare, ["rev-parse", branch]);
    w.complete(200, tip);
    onRelease(dir, "Merged PR 200: line two (squash)", { text: "1\ntwo\n3\n" });
    onRelease(dir, "line two again", { text: "1\nTWO\n3\n" });
    const two = ctxFor(dir, w.fn);
    expect(await main(args, two.ctx, commands)).toBe(1);
    expect(two.lines.join("\n")).toMatch(/release\/1\.2\s+failed\s+branch \S+ on origin was merged in PR !200 already \(squash or rebase\).*nothing pushed; delete it on origin \(git push origin --delete \S+\) and rerun/);
    expect(sh(bare, ["rev-parse", branch])).toBe(tip);
    expect(w.prs).toHaveLength(1);
  });

  it("a source with a commit the open branch lacks: the rerun adds it on top (fast-forward) and keeps the PR", async () => {
    const s = openPrSource();
    const w = prWorld(0, [s.pr42]);
    const args = ["cherry-pick", "--from", "42", "--to", "release/1.2"];
    expect(await main(args, ctxFor(s.dir, w.fn).ctx, commands)).toBe(0);
    const tip = sh(s.bare, ["rev-parse", s.branch]);
    s.more();
    const two = ctxFor(s.dir, w.fn);
    expect(await main(args, two.ctx, commands)).toBe(0);
    expect(two.lines.join("\n")).toMatch(/release\/1\.2\s+ok\s+branch feature\/pr42-to-release-1\.2 already on origin, 1 commit\(s\) added\s+PR !200 \S+ \(already open\)/);
    expect(sh(s.bare, ["merge-base", "--is-ancestor", tip, s.branch])).toBe("");
    expect(sh(s.bare, ["show", `${s.branch}:app.txt`])).toBe("1\ntwo\nthree");
    expect(w.prs).toHaveLength(1);
  });

  it("a branch merged with a merge commit and a source with a new commit: the commit follows the branch and gets a new PR", async () => {
    const s = openPrSource();
    const w = prWorld(0, [s.pr42]);
    const args = ["cherry-pick", "--from", "42", "--to", "release/1.2"];
    expect(await main(args, ctxFor(s.dir, w.fn).ctx, commands)).toBe(0);
    const tip = sh(s.bare, ["rev-parse", s.branch]);
    w.complete(200, tip);
    onRelease(s.dir, "Merged PR 200", { merge: `origin/${s.branch}` });
    s.more();
    const two = ctxFor(s.dir, w.fn);
    expect(await main(args, two.ctx, commands)).toBe(0);
    expect(two.lines.join("\n")).toMatch(/release\/1\.2\s+ok\s+pushed feature\/pr42-to-release-1\.2\s+PR !201/);
    expect(sh(s.bare, ["merge-base", "--is-ancestor", tip, s.branch])).toBe("");
    expect(sh(s.bare, ["rev-list", "--count", `release/1.2..${s.branch}`])).toBe("1");
    expect(w.prs.map((p) => p.status)).toEqual(["completed", "active"]);
  });

  it("a text the PR engine refuses is refused before anything is picked or pushed, with the way to change it", async () => {
    const { dir, bare, sha } = threeLines();
    const w = prWorld();
    const one = ctxFor(dir, w.fn);
    expect(await main(["cherry-pick", "--from", sha, "--to", "release/1.2", "--summary-text", "Zet de lint-fix ook op release 1.2."], one.ctx, commands)).toBe(4);
    const err = one.errs.join("\n");
    expect(err).toContain("Change the text in --summary-text or --body-file and run the same command again; nothing was picked or pushed");
    expect(err).not.toContain("--as-is");
    expect(sh(bare, ["branch", "--list"])).not.toContain("feature/");
    expect(w.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });
});
