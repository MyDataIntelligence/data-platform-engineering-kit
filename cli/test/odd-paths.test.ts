import { describe, expect, it } from "vitest";
import { main } from "../src/router.js";
import { inferScope } from "../src/lib/commit.js";
import { diffWithStatus } from "../src/lib/gitx.js";
import { diffOfWork } from "../src/lib/testChanged.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

describe("file names with letters outside ASCII (git quotes them unless asked not to)", () => {
  it("are read as they are: the staged diff, the changed files of the branch, the tests chosen and the commit scope", async () => {
    const { dir } = makeRepo();
    sh(dir, ["config", "user.name", "Test"]);
    sh(dir, ["config", "user.email", "test@example.invalid"]);
    write(dir, "données/café.py", "def prix():\n    return 1\n");
    write(dir, "tests/test_café.py", "from données import café\n\ndef test_prix():\n    assert café.prix()\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-qm", "base"]);
    sh(dir, ["push", "-q", "origin", "main"]);
    sh(dir, ["checkout", "-q", "-b", "feature/88-accent"]);
    write(dir, "données/café.py", "def prix():\n    return 2\n");

    expect(diffOfWork(dir, "main").names).toEqual(["données/café.py"]);
    const plan = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["test", "changed", "--base", "main"], plan.ctx)).toBe(0);
    expect(plan.lines.join("\n")).toContain("tests/test_café.py");

    sh(dir, ["add", "."]);
    expect(diffWithStatus(dir, ["--cached"]).files).toEqual([{ status: "M", path: "données/café.py" }]);
    const { ctx } = ctxFor(dir, fakeFetch([]).fn);
    expect(await main(["commit", "--type", "fix", "--subject", "prix"], ctx)).toBe(0);
    expect(sh(dir, ["log", "-1", "--format=%s"])).toBe("fix(donn-es): prix (AB#88)");
  });

  it("the scope never starts or ends with a dash, and is left out when nothing of the folder name is left", () => {
    expect(inferScope([".agents/skills/x.md"])).toBe("agents");
    expect(inferScope(["données/café.py"])).toBe("donn-es");
    expect(inferScope(["日本/a.py"])).toBeUndefined();
  });
});
