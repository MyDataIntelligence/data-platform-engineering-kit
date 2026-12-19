import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, inject, it } from "vitest";
import { ADO_URL, makeRepo, sh, write } from "./helpers.js";

describe("makeRepo(): a copy of the world of this run, no git process", () => {
  it("copies the world test/global-setup.ts built once for the run", () => {
    const world = inject("dpekWorld");
    expect(world, "no world was built for this run").toBeTruthy();
    const { dir } = makeRepo();
    expect(sh(dir, ["rev-parse", "HEAD"])).toBe(sh(join(world, "work"), ["rev-parse", "HEAD"]));
  });

  it("behaves like a clone of its own: origin is the Azure DevOps URL, a push lands in its own bare repository", () => {
    const first = makeRepo();
    const second = makeRepo();
    expect(sh(first.dir, ["config", "remote.origin.url"])).toBe(ADO_URL);
    expect(sh(first.dir, ["symbolic-ref", "refs/remotes/origin/HEAD"])).toBe("refs/remotes/origin/main");
    expect(spawnSync("git", ["status", "--porcelain"], { cwd: first.dir, encoding: "utf8" }).stdout).toBe("");
    write(first.dir, "new.txt", "x\n");
    sh(first.dir, ["add", "."]);
    sh(first.dir, ["commit", "-q", "-m", "second"]);
    sh(first.dir, ["push", "-q", "origin", "main"]);
    expect(sh(first.bare, ["log", "--format=%s", "-1", "main"])).toBe("second");
    // neither the other copy nor the world it came from sees that push
    expect(sh(second.bare, ["log", "--format=%s", "-1", "main"])).toBe("initial");
    expect(sh(join(inject("dpekWorld"), "remote.git"), ["log", "--format=%s", "-1", "main"])).toBe("initial");
  });
});
