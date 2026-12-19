import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { nextStep } from "../src/lib/status.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

/** feature/92-merge and main both changed the same line of README.md. */
function diverged() {
  const { dir } = makeRepo();
  sh(dir, ["config", "user.name", "Test"]);
  sh(dir, ["config", "user.email", "test@example.invalid"]);
  sh(dir, ["checkout", "-q", "-b", "feature/92-merge"]);
  write(dir, "README.md", "from the feature\n");
  sh(dir, ["commit", "-qam", "feature line"]);
  sh(dir, ["checkout", "-q", "main"]);
  write(dir, "README.md", "from main\n");
  sh(dir, ["commit", "-qam", "main line"]);
  sh(dir, ["checkout", "-q", "feature/92-merge"]);
  return dir;
}

/** Runs git and returns its exit status (a merge that stops on a conflict exits 1). */
const tryGit = (dir: string, args: string[]) => {
  try {
    sh(dir, args);
    return true;
  } catch {
    return false;
  }
};

const run = async (dir: string, argv: string[]) => {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  const code = await main(argv, ctx);
  return { code, out: lines.join("\n"), err: errs.join("\n") };
};
const COMMIT = ["commit", "--type", "fix", "--subject", "during the operation"];

describe("dpek commit while a git operation is under way", () => {
  it("an unresolved merge is not committed: the conflict stays as git left it; the resolved merge commits with both parents", async () => {
    const dir = diverged();
    expect(tryGit(dir, ["merge", "main"])).toBe(false);
    const head = sh(dir, ["rev-parse", "HEAD"]);
    const r = await run(dir, COMMIT);
    expect(r.code).toBe(1);
    expect(r.err).toBe("dpek: not committed: a merge is in progress and 1 file(s) still hold conflict markers (<<<<<<<, >>>>>>>): README.md. Resolve them in the files, then run the same command again (it commits the merge), or git merge --abort to go back");
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(head);
    expect(existsSync(join(dir, ".git", "MERGE_HEAD"))).toBe(true);
    expect(sh(dir, ["status", "--porcelain"])).toBe("UU README.md");

    // staged by hand with the markers still in it: the file git named as conflicted is read all the same
    sh(dir, ["add", "README.md"]);
    expect((await run(dir, COMMIT)).err).toContain("still hold conflict markers");
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(head);

    // status --resume no longer sends the agent into dpek commit --push
    const resume = await run(dir, ["status", "--resume"]);
    expect(resume.out).toContain("Next step: a merge is in progress: resolve any conflicts (git status names them), then dpek commit (it commits the merge), or git merge --abort to go back");
    expect(resume.out).not.toContain("there are uncommitted changes");
    // branch update names the merge, not "uncommitted changes; commit or stash them"
    const update = await run(dir, ["branch", "update"]);
    expect(update.code).toBe(1);
    expect(update.err).toBe("dpek: not updated: a merge is in progress: resolve any conflicts (git status names them), then dpek commit (it commits the merge), or git merge --abort to go back");

    write(dir, "README.md", "from both\n");
    const done = await run(dir, COMMIT);
    expect(done.code).toBe(0);
    expect(sh(dir, ["rev-list", "--parents", "-1", "HEAD"]).split(" ")).toHaveLength(3);
    expect(existsSync(join(dir, ".git", "MERGE_HEAD"))).toBe(false);
  });

  it("a rebase that stopped on a conflict is named as a rebase with the way out, not as a detached HEAD", async () => {
    const dir = diverged();
    expect(tryGit(dir, ["rebase", "main"])).toBe(false);
    const said = "a rebase of feature/92-merge is in progress: resolve any conflicts (git status names them), git add them, then git rebase --continue, or git rebase --abort to go back";
    const commit = await run(dir, COMMIT);
    expect(commit.code).toBe(1);
    expect(commit.err).toBe(`dpek: not committed: ${said}; dpek commit is for the work after it`);
    for (const argv of [["status", "--resume"], ["status"]]) {
      const r = await run(dir, argv);
      expect(r.code).toBe(1);
      expect(r.err.startsWith(`dpek: ${said}`)).toBe(true);
    }
    expect(sh(dir, ["status", "--porcelain"])).toBe("UU README.md");
    // branch update names the rebase too, not "detached HEAD; pass --branch"
    const update = await run(dir, ["branch", "update"]);
    expect(update.code).toBe(1);
    expect(update.err).toBe(`dpek: not updated: ${said}`);
    // a checkout of a commit is still a detached HEAD
    sh(dir, ["rebase", "--abort"]);
    sh(dir, ["checkout", "-q", "--detach", "HEAD"]);
    expect((await run(dir, COMMIT)).err).toBe("dpek: detached HEAD; check out a branch first");
  });

  it("a conflict left by git stash pop (no operation under way) is not committed either; the user can say the markers belong there", async () => {
    const dir = diverged();
    write(dir, "README.md", "my open change\n");
    sh(dir, ["stash", "-q"]);
    sh(dir, ["merge", "-q", "-X", "theirs", "main"]);
    expect(tryGit(dir, ["stash", "pop", "-q"])).toBe(false);
    const head = sh(dir, ["rev-parse", "HEAD"]);
    const r = await run(dir, COMMIT);
    expect(r.code).toBe(1);
    expect(r.err).toBe('dpek: not committed: 1 file(s) hold conflict markers (<<<<<<<, >>>>>>>) in the lines of this commit: README.md. Resolve them and run the same command again: dpek commit --type fix --subject "during the operation"; the markers belong in the file (only when the user says so): dpek commit --type fix --subject "during the operation" --skip-hooks conflict-markers');
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(head);
    expect((await run(dir, [...COMMIT, "--skip-hooks", "conflict-markers"])).code).toBe(0);
  });

  it("dpek status: the operation comes before 'commit the open changes'", () => {
    const step = nextStep({ branch: "feature/7-x", story: { id: 7, title: "X", state: "Active" }, pr: null, checks: "none", openThreads: 0, dirty: true, unpushed: 0, protectedBranch: false, prCompleted: false, operation: { op: "merge" } });
    expect(step.next).toBe("a merge is in progress: resolve any conflicts (git status names them), then dpek commit (it commits the merge), or git merge --abort to go back");
    // dpek commit never commits on a protected branch: git's own commit ends the merge there
    expect(nextStep({ branch: "main", pr: null, checks: "none", openThreads: 0, dirty: true, unpushed: 0, protectedBranch: true, prCompleted: false, operation: { op: "merge" } }).next).toBe(
      "a merge is in progress: resolve any conflicts (git status names them), then git commit --no-edit (dpek commit does not commit on a protected branch), or git merge --abort to go back",
    );
  });

  it("a conflict without markers (a binary file, a file deleted on one side) waits for the user's choice; then the merge commits", async () => {
    const dir = diverged();
    writeFileSync(join(dir, "model.bin"), Buffer.from([0, 1, 2, 0, 9]));
    write(dir, "gone.txt", "base\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-qm", "base files"]);
    sh(dir, ["checkout", "-q", "main"]);
    sh(dir, ["merge", "-q", "-X", "ours", "-m", "same base", "feature/92-merge"]);
    writeFileSync(join(dir, "model.bin"), Buffer.from([0, 1, 2, 0, 8, 8]));
    sh(dir, ["rm", "-q", "gone.txt"]);
    write(dir, "other.txt", "incoming\n");
    sh(dir, ["add", "-A"]);
    sh(dir, ["commit", "-qm", "main: new model, gone.txt removed"]);
    sh(dir, ["checkout", "-q", "feature/92-merge"]);
    writeFileSync(join(dir, "model.bin"), Buffer.from([0, 1, 2, 0, 7, 7, 7]));
    write(dir, "gone.txt", "changed here\n");
    sh(dir, ["commit", "-qam", "feature: own model, gone.txt changed"]);
    expect(tryGit(dir, ["merge", "main"])).toBe(false);
    const head = sh(dir, ["rev-parse", "HEAD"]);
    const r = await run(dir, COMMIT);
    expect(r.code).toBe(1);
    expect(r.err).toBe("dpek: not committed: a merge is in progress and 2 file(s) hold a conflict without markers (deleted on one side, or not text): gone.txt, model.bin. Choose for each: git add <file> keeps the one in the folder, git checkout --theirs <file> and then git add <file> takes the other branch's, git rm <file> deletes it; then run the same command again (it commits the merge), or git merge --abort to go back");
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(head);
    expect(sh(dir, ["status", "--porcelain"]).split("\n")).toEqual(expect.arrayContaining(["UU model.bin", "UD gone.txt"]));

    // the user's choice: the other branch's model, gone.txt removed as on main
    sh(dir, ["checkout", "--theirs", "model.bin"]);
    sh(dir, ["add", "model.bin"]);
    sh(dir, ["rm", "-q", "gone.txt"]);
    const done = await run(dir, COMMIT);
    expect(done.code).toBe(0);
    expect(sh(dir, ["rev-list", "--parents", "-1", "HEAD"]).split(" ")).toHaveLength(3);
    expect(sh(dir, ["cat-file", "-s", "HEAD:model.bin"])).toBe("6");
  });

  it("a merge that keeps this branch's files still ends with dpek commit; on a protected branch git's own commit is named", async () => {
    const dir = diverged();
    expect(tryGit(dir, ["merge", "main"])).toBe(false);
    write(dir, "README.md", "from the feature\n");
    const done = await run(dir, COMMIT);
    expect(done.code).toBe(0);
    expect(done.out).toContain("files (0): none differ from this branch; the commit ends the merge");
    expect(sh(dir, ["rev-list", "--parents", "-1", "HEAD"]).split(" ")).toHaveLength(3);
    expect(existsSync(join(dir, ".git", "MERGE_HEAD"))).toBe(false);

    // a git pull on the protected main that stopped on a conflict
    write(dir, ".agents/skills/_shared/references/team.yaml", "branches:\n  protected: [main]\n");
    sh(dir, ["checkout", "-q", "main"]);
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-qm", "team"]);
    write(dir, "README.md", "main again\n");
    sh(dir, ["commit", "-qam", "main again"]);
    expect(tryGit(dir, ["merge", "feature/92-merge"])).toBe(false);
    const resume = await run(dir, ["status", "--resume"]);
    expect(resume.out).toContain("Next step: a merge is in progress: resolve any conflicts (git status names them), then git commit --no-edit (dpek commit does not commit on a protected branch), or git merge --abort to go back");
    const marked = await run(dir, COMMIT);
    expect(marked.err).toContain("Resolve them in the files, then git commit --no-edit (dpek commit does not commit on a protected branch), or git merge --abort to go back");
    write(dir, "README.md", "resolved\n");
    const resolved = await run(dir, COMMIT);
    expect(resolved.err).toBe("dpek: not committed: 'main' is a protected branch and a merge is in progress on it: git commit --no-edit ends it (dpek commit does not commit on a protected branch), or git merge --abort to go back");
  });
});
