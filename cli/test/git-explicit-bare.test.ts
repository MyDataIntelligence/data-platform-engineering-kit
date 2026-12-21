import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { workTreeFor } from "../src/lib/bareClone.js";
import { configValue, environmentConfigKeys, gitFolders } from "../src/lib/gitFiles.js";
import { makeRepo, sh, tmp } from "./helpers.js";

const EXPLICIT = "'safe.bareRepository'='explicit'";

describe("safe.bareRepository=explicit: git finds a bare repository only when it is named", () => {
  it("the keys git takes from its environment, in both forms of GIT_CONFIG_PARAMETERS and from GIT_CONFIG_COUNT", () => {
    expect(environmentConfigKeys({})).toEqual([]);
    expect(environmentConfigKeys({ GIT_CONFIG_PARAMETERS: EXPLICIT })).toEqual(["safe.barerepository"]);
    expect(environmentConfigKeys({ GIT_CONFIG_PARAMETERS: "'core.autocrlf=false' 'Remote.Origin.URL'='x'" })).toEqual(["core.autocrlf", "remote.Origin.url"]);
    // a quote inside a value, as git writes it
    expect(environmentConfigKeys({ GIT_CONFIG_PARAMETERS: "'user.name'='O'\\''Neil'" })).toEqual(["user.name"]);
    expect(environmentConfigKeys({ GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_KEY_1: "credential.helper" })).toEqual(["http.extraheader", "credential.helper"]);
    // what cannot be read the way git reads it: the caller asks git
    expect(environmentConfigKeys({ GIT_CONFIG_PARAMETERS: "not quoted" })).toBeUndefined();
    expect(environmentConfigKeys({ GIT_CONFIG_COUNT: "x" })).toBeUndefined();
    expect(environmentConfigKeys({ GIT_CONFIG_COUNT: "1" })).toBeUndefined();
  });

  it("a configuration key from the files still, when the environment sets another key; git when it sets this one or includes a file", () => {
    const { dir } = makeRepo();
    const f = gitFolders(dir)!;
    const url = sh(dir, ["config", "--get", "remote.origin.url"]);
    expect(configValue(f, "remote.origin.url", { GIT_CONFIG_PARAMETERS: EXPLICIT })).toEqual({ value: url });
    expect(configValue(f, "remote.origin.url", { GIT_CONFIG_PARAMETERS: "'remote.origin.url'='other'" })).toBeUndefined();
    expect(configValue(f, "remote.origin.url", { GIT_CONFIG_PARAMETERS: "'include.path'='/x'" })).toBeUndefined();
    expect(configValue(f, "remote.origin.url", { GIT_CONFIG_PARAMETERS: "unreadable" })).toBeUndefined();
  });

  it("dpek makes and finds the worktree of a bare main clone with the hardening on", () => {
    const { bare } = makeRepo();
    const group = join(tmp(), "Groep");
    mkdirSync(group);
    const clone = join(group, "repo");
    const made = spawnSync("git", ["clone", "--bare", "--quiet", bare, clone], { encoding: "utf8" });
    expect(made.status, made.stderr).toBe(0);
    const was = process.env.GIT_CONFIG_PARAMETERS;
    process.env.GIT_CONFIG_PARAMETERS = EXPLICIT;
    try {
      // git itself refuses the bare clone from its own folder: the setting is really on
      const refused = spawnSync("git", ["rev-parse", "HEAD"], { cwd: clone, encoding: "utf8" });
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("safe.bareRepository");
      const wt = workTreeFor(clone);
      expect(wt.made).toBe(true);
      expect(sh(wt.path, ["rev-parse", "--verify", "origin/main"])).toMatch(/^[0-9a-f]{40}$/);
      expect(workTreeFor(clone)).toEqual({ ...wt, made: false });
    } finally {
      if (was === undefined) delete process.env.GIT_CONFIG_PARAMETERS;
      else process.env.GIT_CONFIG_PARAMETERS = was;
    }
  });
});
