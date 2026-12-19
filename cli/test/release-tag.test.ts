import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { makeRepo, sh, tmp, write } from "./helpers.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..");
const version = (JSON.parse(readFileSync(join(cli, "package.json"), "utf8")) as { version: string }).version;

/** The check as the release workflow runs it: in a checkout that holds only the commit of the tag (actions/checkout). */
function check(bare: string, tag: string, env: Record<string, string> = { GITHUB_REF_NAME: tag }) {
  const at = join(tmp(), "checkout");
  sh(tmp(), ["clone", "--quiet", "--depth", "1", "--branch", tag, pathToFileURL(bare).href, at]);
  return spawnSync(process.execPath, [join(cli, "scripts", "check-release-tag.mjs")], { cwd: at, encoding: "utf8", env: { ...process.env, ...env } });
}

/** A remote with a release on main (tagged), one commit that is only on staging (tagged too), and main merged later. */
function remote() {
  const { dir, bare } = makeRepo();
  sh(dir, ["tag", `v${version}`]);
  sh(dir, ["tag", "v0.0.1"]);
  sh(dir, ["checkout", "-q", "-b", "staging"]);
  write(dir, "next.txt", "not released\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-q", "-m", "next"]);
  sh(dir, ["tag", `v${version}-staging`]);
  sh(dir, ["push", "-q", "origin", "staging", "--tags"]);
  return { dir, bare };
}

describe("scripts/check-release-tag.mjs (the release workflow, before a version tag is published)", () => {
  it("passes for the tag of the package.json version on a commit of main", () => {
    const { bare } = remote();
    const r = check(bare, `v${version}`);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(new RegExp(`^tag v${version.replace(/\./g, "\\.")} is the version in cli/package.json and its commit [0-9a-f]{8} is on main\\n$`));
  });

  it("stops a tag whose commit is not on main, and passes once main holds that commit", () => {
    const { dir, bare } = remote();
    const tag = `v${version}-staging`;
    // the name of the tag is right here (given as the version), only its commit is not released
    const early = check(bare, tag, { GITHUB_REF_NAME: `v${version}` });
    expect(early.status).toBe(1);
    expect(early.stderr).toMatch(new RegExp(`^tag v${version.replace(/\./g, "\\.")} is on commit [0-9a-f]{8}, which is not on main: merge the release into main and tag that commit; nothing is published\\n$`));

    sh(dir, ["checkout", "-q", "main"]);
    sh(dir, ["merge", "-q", "--no-ff", "-m", "release", "staging"]);
    sh(dir, ["push", "-q", "origin", "main"]);
    expect(check(bare, tag, { GITHUB_REF_NAME: `v${version}` }).status).toBe(0);
  });

  it("stops a tag that is not the version in package.json", () => {
    const { bare } = remote();
    const r = check(bare, "v0.0.1");
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`tag v0.0.1 is not the version in cli/package.json (${version}): tag the commit whose package.json says 0.0.1; nothing is published\n`);
  });

  it("main that cannot be fetched is 'not known', never 'on main'", () => {
    const { bare } = remote();
    const at = join(tmp(), "checkout");
    sh(tmp(), ["clone", "--quiet", "--depth", "1", "--branch", `v${version}`, pathToFileURL(bare).href, at]);
    sh(at, ["remote", "set-url", "origin", pathToFileURL(join(tmp(), "gone.git")).href]);
    const r = spawnSync(process.execPath, [join(cli, "scripts", "check-release-tag.mjs"), `v${version}`], { cwd: at, encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`whether tag v${version} is on main is not known; nothing is published`);
  });
});
