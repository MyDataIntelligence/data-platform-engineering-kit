import { describe, expect, it } from "vitest";
import { msysRoot, undoMsysArgs } from "../src/lib/msysPath.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo } from "./helpers.js";

// Git Bash on Windows turns "/Team/Home" into "C:/Program Files/Git/Team/Home" before dpek starts. These tests set the
// environment Git Bash gives a program (MSYSTEM, EXEPATH), so they run the same on every system.

const BASH = { MSYSTEM: "MINGW64", EXEPATH: "C:\\Program Files\\Git\\bin" };
const never = () => false;

describe("where Git Bash is installed", () => {
  it("comes from the shell: EXEPATH (the folder of the launcher), else SHELL", () => {
    expect(msysRoot({ EXEPATH: "C:\\Program Files\\Git\\bin" })).toBe("C:/Program Files/Git");
    expect(msysRoot({ EXEPATH: "C:\\Program Files\\Git" })).toBe("C:/Program Files/Git");
    expect(msysRoot({ EXEPATH: "C:\\Users\\x\\AppData\\Local\\Programs\\Git\\usr\\bin" })).toBe("C:/Users/x/AppData/Local/Programs/Git");
    expect(msysRoot({ SHELL: "D:\\Tools\\PortableGit\\usr\\bin\\bash.exe" })).toBe("D:/Tools/PortableGit");
    expect(msysRoot({ SHELL: "/usr/bin/bash" })).toBeUndefined();
    expect(msysRoot({})).toBeUndefined();
  });

  it("closing slashes go, either way round; a long run of slashes inside the value is read at once", () => {
    expect(msysRoot({ EXEPATH: "C:\\Program Files\\Git\\" })).toBe("C:/Program Files/Git");
    expect(msysRoot({ EXEPATH: "C:\\Program Files\\Git\\bin\\\\" })).toBe("C:/Program Files/Git");
    expect(msysRoot({ EXEPATH: "C:/Program Files/Git//" })).toBe("C:/Program Files/Git");
    expect(msysRoot({ EXEPATH: "C:\\Program Files\\Git\\/\\" })).toBe("C:/Program Files/Git");
    // a regex for the closing slashes starts again at every slash of this run: seconds instead of a moment
    const start = performance.now();
    expect(msysRoot({ EXEPATH: `C:${"\\".repeat(200_000)}Git` })).toBe(`C:${"/".repeat(200_000)}Git`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("an argument Git Bash rewrote gets its own form back", () => {
  it("for any install folder, as a value, as --flag=value and as a positional", () => {
    expect(undoMsysArgs(["wiki", "read", "--page", "C:/Program Files/Git/Team/Home"], BASH, never)).toEqual(["wiki", "read", "--page", "/Team/Home"]);
    expect(undoMsysArgs(["browse", "file", "--path=C:/Program Files/Git/src/a.py"], BASH, never)).toEqual(["browse", "file", "--path=/src/a.py"]);
    expect(undoMsysArgs(["errors", "wiki", "set", "C:/Program Files/Git/Bekende fouten"], BASH, never)).toEqual(["errors", "wiki", "set", "/Bekende fouten"]);
    // a per-user install
    const own = { MSYSTEM: "MINGW64", EXEPATH: "C:\\Users\\x\\AppData\\Local\\Programs\\Git\\bin" };
    expect(undoMsysArgs(["wiki", "read", "--page", "C:/Users/x/AppData/Local/Programs/Git/Team/Home"], own, never)).toEqual(["wiki", "read", "--page", "/Team/Home"]);
    // "/" alone
    expect(undoMsysArgs(["repo", "tree", "--path", "C:/Program Files/Git/"], BASH, never)).toEqual(["repo", "tree", "--path", "/"]);
  });

  it("the shell does not say where it is installed: the folder above the value that holds Git Bash's own files", () => {
    const asked: string[] = [];
    const exists = (p: string) => (asked.push(p), p === "D:/Tools/PortableGit/usr/bin/msys-2.0.dll");
    expect(undoMsysArgs(["wiki", "browse", "page", "--path", "D:/Tools/PortableGit/Runbooks/Order export", "--to", "D:/Tools/PortableGit/Runbooks/New"], { MSYSTEM: "MINGW64" }, exists)).toEqual(["wiki", "browse", "page", "--path", "/Runbooks/Order export", "--to", "/Runbooks/New"]);
    // found once: the second value costs no more lookups
    expect(asked).toEqual(["D:/Tools/usr/bin/msys-2.0.dll", "D:/Tools/PortableGit/usr/bin/msys-2.0.dll"]);
  });

  it("stays as it is: outside Git Bash, a link, a path elsewhere, a path typed with backslashes, an existing file for a file flag", () => {
    const args = ["wiki", "read", "--page", "C:/Program Files/Git/Team/Home"];
    expect(undoMsysArgs(args, {}, never)).toBe(args);
    for (const value of ["https://dev.azure.com/ferron-test/test-project/_wiki/wikis/test-project.wiki/12/Home", "C:/Users/x/source/repos/test-repo/body.md", "C:/Program Files/GitHub CLI/gh.exe", "C:\\Program Files\\Git\\etc\\gitconfig", "/Team/Home", "//Team/Home"])
      expect(undoMsysArgs(["x", "--page", value], BASH, never)).toEqual(["x", "--page", value]);
    const there = (p: string) => p === "C:/Program Files/Git/etc/body.md";
    expect(undoMsysArgs(["pr", "create", "--body-file", "C:/Program Files/Git/etc/body.md"], BASH, there)).toEqual(["pr", "create", "--body-file", "C:/Program Files/Git/etc/body.md"]);
    expect(undoMsysArgs(["pr", "create", "--body-file=C:/Program Files/Git/etc/body.md"], BASH, there)).toEqual(["pr", "create", "--body-file=C:/Program Files/Git/etc/body.md"]);
    // the same name as a page or a folder of a repository is no file argument
    expect(undoMsysArgs(["repo", "tree", "--path", "C:/Program Files/Git/etc/body.md"], BASH, there)).toEqual(["repo", "tree", "--path", "/etc/body.md"]);
  });
});

describe("every command gets the path the user typed", () => {
  it("dpek repo file --path /src/a.py asks Azure DevOps for /src/a.py", async () => {
    const { dir } = makeRepo();
    const f = fakeFetch([{ match: /repositories\/test-repo\/items\?/, respond: () => ({ text: "l1\nl2" }) }]);
    const a = ctxFor(dir, f.fn);
    Object.assign(a.ctx.env, BASH);
    expect(await main(["repo", "file", "--path", "C:/Program Files/Git/src/a.py"], a.ctx)).toBe(0);
    const asked = f.calls.filter((c) => /items\?/.test(c.url)).map((c) => decodeURIComponent(/[?&]path=([^&]+)/.exec(c.url)?.[1] ?? ""));
    expect(asked).toEqual(["/src/a.py"]);
  });
});
