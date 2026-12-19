import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { capped, MAX_NOTE_LINES } from "../src/lib/commit.js";
import { movedLines } from "../src/lib/guidelines.js";
import { switchedOff } from "../src/lib/testGuard.js";
import { main } from "../src/router.js";
import { ctxFor, fakeFetch, makeRepo, sh, write } from "./helpers.js";

/** A repository on a feature branch with one Python file on main that holds an error message without guidance. */
function repo() {
  const { dir } = makeRepo();
  sh(dir, ["config", "user.name", "Test"]);
  sh(dir, ["config", "user.email", "test@example.invalid"]);
  write(dir, "src/orders/load.py", ["def load(path):", "    if not path:", '        raise ValueError("path is empty")', "    return path", ""].join("\n"));
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-q", "-m", "base"]);
  sh(dir, ["push", "-q", "origin", "main"]);
  sh(dir, ["checkout", "-q", "-b", "feature/24-notes"]);
  return dir;
}

async function commit(dir: string, subject: string) {
  const { ctx, lines, errs } = ctxFor(dir, fakeFetch([]).fn);
  const code = await main(["commit", "--type", "fix", "--subject", subject], ctx);
  return { code, out: lines.join("\n"), err: errs.join("\n") };
}

describe("commit notes are about the lines of the commit (opencode chats 7-12: a note on an untouched message led to an unrequested change)", () => {
  it("a guideline note only for a line this commit added or changed, never for an untouched line of a touched file", async () => {
    const dir = repo();
    // another line of the file changes: the old message is not this commit's
    write(dir, "src/orders/load.py", ["def load(path):", "    if not path:", '        raise ValueError("path is empty")', "    return path.strip()", ""].join("\n"));
    const untouched = await commit(dir, "strip the path");
    expect(untouched.code, untouched.err).toBe(0);
    expect(untouched.out).not.toContain("guideline note");

    // a new message without guidance: its line, and only its line
    write(dir, "src/orders/load.py", ["def load(path):", "    if not path:", '        raise ValueError("path is empty")', '    if path == ".":', '        raise ValueError("path is a folder")', "    return path.strip()", ""].join("\n"));
    const added = await commit(dir, "refuse a folder");
    expect(added.code, added.err).toBe(0);
    expect(added.out).toContain("1 guideline note(s) on lines this commit added or changed (the commit goes on; no extra commit for them: name them in your report, the user decides):");
    expect(added.out).toContain('- errors: src/orders/load.py:5: the message "path is a folder" says what broke, not what to do');
    expect(added.out).not.toContain("path is empty");
    expect(added.out).not.toContain("fix them in the next commit");
  });

  it("a line that only moved (another file, another indent) is not a line of this commit", async () => {
    const dir = repo();
    write(dir, "src/orders/load.py", ["def load(path):", "    return path", ""].join("\n"));
    write(dir, "src/orders/checks.py", ["def check(path):", "    if True:", "        if not path:", '            raise ValueError("path is empty")', ""].join("\n"));
    const moved = await commit(dir, "move the check");
    expect(moved.code, moved.err).toBe(0);
    expect(moved.out).not.toContain("guideline note");

    expect(movedLines(['--- a/a.py', "+++ b/a.py", "@@ -3 +2,0 @@", '-    raise ValueError("bad")', "--- /dev/null", "+++ b/b.py", "@@ -0,0 +1,3 @@", "+def f():", '+        raise ValueError("bad")', '+    raise ValueError("new")'].join("\n"))).toEqual(new Map([["b.py", new Set([2])]]));
    expect(movedLines("+++ b/b.py\n@@ -0,0 +1 @@\n+x = 1")).toEqual(new Map());
  });

  it("string literals that follow each other are one message: the action in the second one counts", async () => {
    const dir = repo();
    write(dir, "src/orders/client.py", ["def send(error, conflict):", "    raise RuntimeError(", '        f"{error}: HTTP 409: {conflict}. Wait for the conflicting operation "', '        "to finish and run the deployment again."', "    )", ""].join("\n"));
    const r = await commit(dir, "say what to do on a conflict");
    expect(r.code, r.err).toBe(0);
    expect(r.out).not.toContain("guideline note");
  });

  it(`at most ${MAX_NOTE_LINES} note lines, then "and N more: <file>" with the file that holds them all`, async () => {
    const dir = repo();
    const body = ["def check(v):"];
    for (let i = 1; i <= 13; i++) body.push(`    if v == ${i}:`, `        raise ValueError("value ${i} is wrong")`);
    write(dir, "src/orders/many.py", body.join("\n") + "\n");
    const r = await commit(dir, "many checks");
    expect(r.code, r.err).toBe(0);
    const lines = r.out.split("\n");
    const head = lines.findIndex((l) => l.startsWith("13 guideline note(s) on lines this commit added or changed"));
    expect(head).toBeGreaterThanOrEqual(0);
    const items = lines.slice(head + 1).filter((l) => l.startsWith("- errors: "));
    expect(items).toHaveLength(10);
    const more = lines.find((l) => l.startsWith("and 3 more: "))!;
    expect(more).toMatch(/^and 3 more: .*commit-guideline-notes\.txt$/);
    const full = readFileSync(more.slice("and 3 more: ".length), "utf8").trim().split("\n");
    expect(full).toHaveLength(13);
    expect(full[12]).toContain('src/orders/many.py:27: the message "value 13 is wrong"');

    // ten fit: no file line
    expect(capped(dir, "x.txt", ["a", "b"])).toEqual(["a", "b"]);
    expect(capped(dir, "x.txt", Array.from({ length: 10 }, (_, i) => `n${i}`))).toHaveLength(10);
  });
});

describe("an assert whose text changed is a changed assert, not a removed one (opencode chat 7-12: the note fired on 8 commits that edited assert texts)", () => {
  const diff = (file: string, hunks: string[][]) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, ...hunks.flatMap((h, i) => [`@@ -${i * 10 + 1},3 +${i * 10 + 1},3 @@`, ...h])].join("\n");

  it("counts per hunk only the asserts it removes beyond the ones it adds", () => {
    // every assert replaced by one: nothing switched off
    expect(switchedOff(diff("tests/test_ingest.py", [['-    assert str(e) == "HTTP 409"', '+    assert str(e) == "HTTP 409: retry later"'], ["-    assert a == 1", "-    assert b == 2", "+    assert (a, b) == (1, 2)", "+    assert c"]]))).toEqual([]);
    // two removed, one added in the same hunk: one removed; a hunk that only removes: all of them
    expect(switchedOff(diff("tests/test_ingest.py", [["-    assert a == 1", "-    assert b == 2", "+    assert a"], ["-    self.assertEqual(x, 1)"]]))).toEqual([{ file: "tests/test_ingest.py", what: "2 assert(s) removed" }]);
    // an assert added elsewhere does not pay for one removed in another hunk
    expect(switchedOff(diff("tests/test_ingest.py", [["-    assert a == 1"], ["+    assert b == 2"]]))).toEqual([{ file: "tests/test_ingest.py", what: "1 assert(s) removed" }]);
    // a skipped or removed test as before
    expect(switchedOff(diff("src/app.test.ts", [["-it('adds', () => {", "-  expect(add(1, 2)).toBe(3);", "+it.skip('adds', () => {", "+  expect(add(1, 2)).toBe(3);"]])).map((x) => x.what.split(":")[0])).toEqual(["test removed", ".skip test"]);
  });

  it("dpek commit: an edited assert text gives no note, a removed assert does", async () => {
    const dir = repo();
    write(dir, "tests/test_load.py", ["def test_load():", '    assert load("a") == "a"', '    assert load("b") == "b"', ""].join("\n"));
    expect((await commit(dir, "tests")).code).toBe(0);
    write(dir, "tests/test_load.py", ["def test_load():", '    assert load("a") == "a", "the path comes back as it is"', '    assert load("b") == "b"', ""].join("\n"));
    const edited = await commit(dir, "say why");
    expect(edited.code, edited.err).toBe(0);
    expect(edited.out).not.toContain("switch tests off");
    write(dir, "tests/test_load.py", ["def test_load():", '    assert load("a") == "a", "the path comes back as it is"', ""].join("\n"));
    const removed = await commit(dir, "one check less");
    expect(removed.out).toContain("note: 1 test change(s) that switch tests off: tests/test_load.py: 1 assert(s) removed.");
  });
});
