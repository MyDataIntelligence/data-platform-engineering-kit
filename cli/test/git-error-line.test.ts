import { describe, expect, it } from "vitest";
import { gitErrorLine } from "../src/lib/gitError.js";
import { git } from "../src/lib/git.js";
import { mustGit, tryGit } from "../src/lib/gitx.js";
import { gitAsync } from "../src/lib/parallel.js";
import { join } from "node:path";
import { makeRepo, sh, tmp, write } from "./helpers.js";

// what git printed on a Windows laptop: the cause is never the first line
const LOCKED = [
  "warning: in the working copy of 'aaa_lf_file.txt', LF will be replaced by CRLF the next time Git touches it",
  "warning: in the working copy of 'bbb.txt', LF will be replaced by CRLF the next time Git touches it",
  'error: open("report.xlsx"): Permission denied',
  "error: unable to index file 'report.xlsx'",
  "fatal: adding files failed",
].join("\n");
const TOO_LONG = ["Preparing worktree (new branch 'feature/9-long')", "fatal: cannot create directory at 'workspace/Orders.Notebook': Filename too long"].join("\n");
const IN_THE_WAY = ["error: The following untracked working tree files would be overwritten by merge:", "\tincoming.txt", "\tdocs/other file.md", "Please move or remove them before you merge.", "Aborting"].join("\n");
const REJECTED = [
  "remote: Analyzing objects... (3/3) (5 ms)",
  "remote: Storing packfile... done (33 ms)",
  "To https://dev.azure.com/ferron-org/test-project/_git/test-repo",
  " ! [remote rejected] main -> main (TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch.)",
  "error: failed to push some refs to 'https://dev.azure.com/ferron-org/test-project/_git/test-repo'",
].join("\n");

describe("the line of git's error output a failed call shows", () => {
  it("is the cause: not a line-ending warning, a progress line or a hint", () => {
    expect(gitErrorLine(LOCKED)).toBe('error: open("report.xlsx"): Permission denied (often: the file is open in another program)');
    expect(gitErrorLine(TOO_LONG)).toBe("fatal: cannot create directory at 'workspace/Orders.Notebook': Filename too long (the Windows path limit; git config core.longpaths true lifts it)");
    expect(gitErrorLine(REJECTED)).toBe("! [remote rejected] main -> main (TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch.)");
    expect(gitErrorLine("hint: use --force\nfatal: Unable to create 'C:/x/.git/index.lock': File exists.\n\nAnother git process seems to be running")).toBe("fatal: Unable to create 'C:/x/.git/index.lock': File exists. (another git process is running in this repository, or left its lock behind)");
  });

  it("a line that announces a list comes with the names of the list, on one line", () => {
    expect(gitErrorLine(IN_THE_WAY)).toBe("error: The following untracked working tree files would be overwritten by merge: incoming.txt, docs/other file.md");
    const many = ["error: Your local changes to the following files would be overwritten by checkout:", ...Array.from({ length: 8 }, (_, i) => `\tsrc/f${i}.py`), "Aborting"].join("\r\n");
    expect(gitErrorLine(many)).toBe("error: Your local changes to the following files would be overwritten by checkout: src/f0.py, src/f1.py, src/f2.py, src/f3.py, src/f4.py, +3 more");
  });

  it("what git said stays when nothing looks like a cause; never empty for output that was not empty", () => {
    expect(gitErrorLine("fatal: not a git repository (or any of the parent directories): .git")).toBe("fatal: not a git repository (or any of the parent directories): .git");
    expect(gitErrorLine("something unusual\nmore")).toBe("something unusual");
    expect(gitErrorLine("warning: only a warning\n")).toBe("warning: only a warning");
    expect(gitErrorLine("")).toBe("");
  });

  it("git(), mustGit() and gitAsync() show it: a file in the way of a checkout is named", async () => {
    const { dir } = makeRepo();
    sh(dir, ["checkout", "-q", "-b", "other"]);
    write(dir, "incoming.txt", "theirs\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-qm", "incoming"]);
    sh(dir, ["checkout", "-q", "main"]);
    write(dir, "incoming.txt", "mine, not tracked\n");
    const said = /^git checkout other failed: error: The following untracked working tree files would be overwritten by checkout: incoming\.txt$/;
    expect(() => git(dir, ["checkout", "other"])).toThrow(said);
    expect(() => mustGit(dir, ["checkout", "other"])).toThrow(said);
    await expect(gitAsync(dir, ["checkout", "other"])).rejects.toThrow(said);
  });

  it("a folder that is not there is named as such, not as 'git is not available'", async () => {
    const gone = join(tmp(), "removed-worktree");
    const said = /^the folder .*removed-worktree does not exist; git cannot run there$/;
    expect(() => git(gone, ["status"])).toThrow(said);
    expect(() => tryGit(gone, ["status"])).toThrow(said);
    await expect(gitAsync(gone, ["status"])).rejects.toThrow(said);
    const base = tmp();
    write(base, "a-file", "");
    expect(() => git(join(base, "a-file"), ["status"])).toThrow(/a-file is a file, not a folder; git cannot run there$/);
  });
});
