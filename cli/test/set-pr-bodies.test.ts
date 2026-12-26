import { linkSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setPrBodies, takeBodyDir } from "../src/lib/setPrBodies.js";
import { makeNamedRepo, newParent } from "./parity-helpers.js";

describe("choosing a PR text for each repository", () => {
  it.each([["--body-dir", "folder with spaces"], ["--body-dir=folder with spaces"]])("consumes only the directory in %s", (...option) => {
    const rest = ["--pr", "--subject", "a --body-dir example", "--draft"];
    expect(takeBodyDir([rest[0], ...option, ...rest.slice(1)])).toEqual({ dir: "folder with spaces", rest });
  });

  it.each([
    ["--body-dir=x"], ["--pr", "--body-dir"], ["--pr", "--body-dir", "--draft"],
    ["--pr", "--body-dir="], ["--pr", "--body-dir=x", "--body-dir", "y"], ["--pr", "--", "--body-dir=x"],
  ])("rejects incomplete or ambiguous input %s", (...args) => {
    expect(() => takeBodyDir(args)).toThrow(/--body-dir/);
  });

  it("uses the repository name from origin and refuses ambiguous, foreign or non-local names", () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "repo-a");
    const folder = join(parent, "pr");
    mkdirSync(folder);
    for (const name of ["repo-b", "../a", "a\\b", "a:b", ".", "..", ""]) {
      expect(() => setPrBodies(folder, [{ name, dir }], () => 0)).toThrow(/distinct repository names/);
    }
    const row = { dir, name: "repo-a" };
    expect(() => setPrBodies(folder, [row, row], () => 0)).toThrow(/distinct repository names/);
  });

  it("accepts a UTF-8 BOM and CRLF, and rejects a hard link and refused text", () => {
    const parent = newParent();
    const { dir } = makeNamedRepo(parent, "repo-a");
    const file = join(parent, "repo-a.md");
    const source = () => setPrBodies(parent, [{ name: "repo-a", dir }], () => 1);
    writeFileSync(file, "## Tests\n- 32 tests passed.\n");
    expect(source).toThrow(/process noise/);
    writeFileSync(file, "\ufeff## Tests\r\n\r\nInput café returned Café.\r\n");
    expect(source().bodies.get(dir)).toEqual({ file, text: "## Tests\n\nInput café returned Café.\n" });
    linkSync(file, join(parent, "copy.md"));
    expect(source).toThrow(/no links/);
  });
});
