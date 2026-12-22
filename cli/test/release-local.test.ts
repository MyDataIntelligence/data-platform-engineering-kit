import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script module without types
import { parseArgs, problemsOf, testVerdict } from "../scripts/release-local-plan.mjs";

const HEAD = "a".repeat(40);
const good = { branch: "main", dirty: [], head: HEAD, main: HEAD, version: "1.2.3", published: false, tagAt: "", distTag: "latest" };

describe("a release from a PC: what stops it before anything is published", () => {
  it("a clean checkout of main at origin/main with a new version may be released", () => {
    expect(problemsOf(good)).toEqual([]);
    // the tag on this very commit (a second run after a publish that failed half-way) is fine
    expect(problemsOf({ ...good, tagAt: HEAD })).toEqual([]);
  });

  it("each rule of the workflow is its own line with what to do", () => {
    const line = (f: object) => problemsOf({ ...good, ...f }).join(" | ");
    expect(line({ branch: "feat/x" })).toContain("is on feat/x, not on main");
    expect(line({ dirty: [" M a.ts", "?? b.ts"] })).toContain("2 changed or untracked file(s)");
    expect(line({ main: "b".repeat(40) })).toContain("origin/main at bbbbbbbb: pull first");
    expect(line({ main: "" })).toContain("origin/main could not be fetched");
    expect(line({ published: true })).toContain("data-platform-engineering-kit@1.2.3 is on npm already");
    expect(line({ tagAt: "c".repeat(40) })).toContain("the tag v1.2.3 exists on origin at cccccccc, another commit");
    expect(line({ version: "" })).toContain("holds no version to release");
    // a pre-release never becomes what everybody installs
    expect(line({ version: "1.2.3-next.4" })).toContain("publish it under another dist-tag");
    expect(problemsOf({ ...good, version: "1.2.3-next.4", distTag: "next" })).toEqual([]);
    // all of them at once: nothing is hidden behind the first
    expect(problemsOf({ ...good, branch: "x", dirty: ["?? a"], published: true })).toHaveLength(3);
  });

  it("a failed test file stops the release unless it was named; a named one that passed is said", () => {
    const report = { testResults: [{ name: "/repo/cli/test/a.test.ts", status: "passed" }, { name: "C:\\repo\\cli\\test\\b.test.ts", status: "failed" }, { name: "/repo/cli/test/c.test.ts", status: "failed" }] };
    expect(testVerdict(report, [])).toMatchObject({ files: 3, blocking: ["b.test.ts", "c.test.ts"] });
    expect(testVerdict(report, ["test/b.test.ts"])).toMatchObject({ blocking: ["c.test.ts"], allowedAndFailed: ["b.test.ts"], allowedButPassed: [] });
    expect(testVerdict(report, ["b.test.ts", "c.test.ts", "a.test.ts"])).toMatchObject({ blocking: [], allowedButPassed: ["a.test.ts"] });
    expect(testVerdict({}, [])).toMatchObject({ files: 0, failed: [], blocking: [] });
  });

  it("the flags; an unknown one is named and never ignored", () => {
    expect(parseArgs([])).toMatchObject({ dryRun: false, github: true, distTag: "latest", allow: [], unknown: [] });
    expect(parseArgs(["--dry-run", "--no-github", "--tag", "next", "--allow-test-failure", "a.test.ts", "--allow-test-failure", "b.test.ts"])).toMatchObject({
      dryRun: true, github: false, distTag: "next", allow: ["a.test.ts", "b.test.ts"], unknown: [],
    });
    // the live smoke gate is gone, and so is the flag that skipped it: an old command line is told so
    expect(parseArgs(["--skip-smoke"]).unknown).toEqual(["--skip-smoke"]);
    expect(parseArgs(["--publish-anyway", "--tag"]).unknown).toEqual(["--publish-anyway", "--tag"]);
  });

  it("the script holds the order of the workflow: nothing is published before the checks and the packed package", () => {
    const src = readFileSync(join(__dirname, "..", "scripts", "release-local.mjs"), "utf8");
    const at = (needle: string) => {
      const i = src.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    const publish = at('["publish", "--access", "public", "--tag", o.distTag]');
    for (const before of ["problemsOf(facts)", '["ci", "--ignore-scripts"]', '["run", "build"]', "testVerdict(", '["run", "lint:skills"]', '"--engine-strict"', '["whoami"]']) expect(at(before)).toBeLessThan(publish);
    // the tag and the release come after the publish, so a tag never names a version that is not on npm
    expect(at('["push", "origin", tag]')).toBeGreaterThan(publish);
    // a dry run leaves before it signs in or publishes
    expect(at("dry run done")).toBeLessThan(at('["whoami"]'));
  });
});
